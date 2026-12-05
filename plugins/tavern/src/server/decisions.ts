import { createHash, randomUUID } from "node:crypto";
import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { decisionActionLabel, decisionsRpc, type DecisionFailure } from "../core/decisions-rpc.ts";
import type { HeldMatch } from "../core/held-acts.ts";
import type { Settings } from "../core/settings.ts";
import { withinBytes } from "../core/text.ts";
import { latestHeldAsk, readAsk } from "../store/asks.ts";
import type { Database } from "../store/db.ts";
import { readHeld } from "../store/held-acts.ts";
import { setupAsk } from "../store/setup-asks.ts";
import { enqueueWake } from "../store/outbox.ts";
import { readQuest } from "../store/quests.ts";
import { sendAgentMessage } from "./agent-message.ts";
import { exact, exactDecision } from "./guard/card-reply.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { staleSettingsReason } from "./settings/store.ts";

type SettingDecision = { threadId: string | null; keys: string; state: "pending" | "applied" | "declined" | "stale" | "withdrawn" };

const validationIssues = z.array(z.object({ code: z.string(), message: z.string(),
  path: z.array(z.union([z.string(), z.number()])), errors: z.array(z.array(z.unknown())).optional(),
}));

function validationDetail(message: string): string {
  if (!message.startsWith("[")) return message;
  let raw: unknown;
  try { raw = JSON.parse(message); } catch { return message; }
  let best: { path: (string | number)[]; detail: string } | undefined;
  function visit(values: unknown, parent: (string | number)[]) {
    const parsed = validationIssues.safeParse(values);
    if (!parsed.success) return;
    for (const issue of parsed.data) {
      const path = [...parent, ...issue.path];
      for (const branch of issue.errors ?? []) visit(branch, path);
      if (!best || path.length > best.path.length) best = { path, detail: issue.message };
    }
  }
  visit(raw, []);
  if (!best) return message;
  return best.path.length ? `Invalid input at ${best.path.join(".")}: ${best.detail.replace(/^Invalid input: /, "")}` : best.detail;
}

export function registerDecisionNotices(bb: BbPluginApi, db: Database, settings: () => Readonly<Settings>) {
  const settingsCard = db.prepare<[string, string], SettingDecision>(`
    SELECT thread_id AS threadId, (SELECT json_group_array(json_extract(value, '$.key')) FROM json_each(changes)) AS keys,
      'pending' AS state FROM settings_pending WHERE id = ?
    UNION ALL SELECT thread_id, keys, state FROM settings_decided WHERE id = ?
  `);
  const setupCard = db.prepare<[string], { threadId: string; state: "waiting" | "approved" | "declined"; act: string }>(
    "SELECT thread_id AS threadId, state, exact_act AS act FROM setup_holds WHERE id = ?",
  );
  const purge = db.prepare("DELETE FROM decision_failure_reports WHERE at <= ?");
  const claim = db.prepare("INSERT INTO decision_failure_reports (fingerprint, at) VALUES (?, ?) ON CONFLICT DO NOTHING");
  const decideMessage = (id: string, keys: string) => `settings card ${id} (${keys})`;
  const keysOf = (card: SettingDecision) => (JSON.parse(card.keys) as string[]).join(", ");

  function queue(threadId: string, id: string, text: string, at: number): boolean {
    const owner = resolveThreadIdentity(db, threadId);
    if (!owner) return false;
    enqueueWake(db, { id, questId: owner.questId, threadId: owner.job === "keeper" ? undefined : threadId,
      kind: "decision-notice", event: text }, at);
    return true;
  }

  async function send(threadId: string, text: string) {
    await sendAgentMessage((input) => bb.sdk.threads.send(input), threadId, [text],
      () => bb.log.warn(`Tavern is trying the queue for a decision notice to ${threadId} because bb refused to steer it.`));
  }

  async function outcome(id: string, threadId: string, text: string) {
    try {
      if (!queue(threadId, id, text, Date.now())) await send(threadId, text);
    } catch (error) {
      bb.log.warn(`Tavern could not send decision notice ${id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function requester({ id, kind }: DecisionFailure) {
    if (kind === "settings") {
      const row = settingsCard.get(id, id);
      if (row?.threadId) return { threadId: row.threadId, subject: decideMessage(id, keysOf(row)), pending: row.state === "pending", state: row.state };
      return;
    }
    if (kind === "setup") {
      const row = setupCard.get(id);
      if (row) return { threadId: row.threadId, subject: `held setup call (${exact({ match: JSON.parse(row.act) as HeldMatch })})`, pending: row.state === "waiting", state: row.state };
      return;
    }
    const ask = readAsk(db, id);
    if (!ask) {
      const setup = setupAsk(db, id);
      return setup && { threadId: setup.threadId, subject: setup.question, pending: setup.status === "open", state: setup.status };
    }
    const held = ask.heldActId ? readHeld(db, ask.heldActId) : undefined;
    const quest = readQuest(db, ask.questId);
    return { threadId: held?.actor ?? ask.threadId, subject: `${held ? "exact-act card" : "ask"} ${id}`,
      pending: !ask.answer && !ask.withdrawnReason && quest?.state === "open" &&
        (!ask.heldActId || !!held && (held.state === "waiting" || held.state === "escalated") && latestHeldAsk(db, held.id)?.id === id),
      state: ask.answer ? "answered" : held?.state };
  }

  bb.rpc.register(decisionsRpc, {
    async "decisions.reportFailure"(failure, { experimental_caller }) {
      if (experimental_caller.kind !== "client") throw new experimental_PluginRpcRefusal({
        code: "forbidden", message: "Only the Tavern client can report a card action failure.",
      });
      const card = requester(failure);
      if (!card || card.state === "stale" && failure.action === "apply" && failure.message === staleSettingsReason) return null;
      const message = failure.message.replace(/\s+/gu, " ");
      const fingerprint = createHash("sha256").update(JSON.stringify([failure.kind, failure.id, failure.action, message])).digest("hex");
      const at = Date.now();
      const { askTextBytes, decisionFailureWindowSeconds } = settings();
      const detail = withinBytes(validationDetail(message).replace(/\s+/gu, " "), askTextBytes);
      const status = card.pending ? "Nothing was applied; the card is still pending."
        : card.state === "stale" || card.state === "withdrawn" || card.state === "declined" || card.state === "expired"
          ? "Nothing was applied; the card is no longer pending." : "The card is no longer pending; check its recorded decision.";
      const text = `Your ${card.subject}: the user's ${decisionActionLabel[failure.action]} failed: ${detail}${/[.!?…]$/.test(detail) ? "" : "."} ${status}`;
      const direct = db.transaction(() => {
        purge.run(at - decisionFailureWindowSeconds * 1000);
        if (!claim.run(fingerprint, at).changes) return false;
        return !queue(card.threadId, `decision-failure:${randomUUID()}`, text, at);
      }).immediate();
      if (direct) await send(card.threadId, text);
      return null;
    },
  });

  return {
    async settingsOutcome(id: string) {
      const card = settingsCard.get(id, id);
      if (!card?.threadId || card.state === "pending" || card.state === "withdrawn") return;
      const keys = keysOf(card);
      const text = card.state === "stale" ? `The user's Apply changes for your ${decideMessage(id, keys)} failed: ${staleSettingsReason} The card is no longer pending.`
        : `The user ${card.state} your settings card ${id}: ${keys}.${card.state === "declined" ? " Nothing was applied." : ""}`;
      await outcome(`settings-outcome:${id}`, card.threadId, text);
    },
    async setupOutcome(id: string, threadId: string, approved: boolean) {
      const row = setupCard.get(id);
      if (row?.threadId === threadId) await outcome(`setup-outcome:${id}`, threadId, exactDecision(JSON.parse(row.act) as HeldMatch, approved));
    },
  };
}

export type DecisionNotices = ReturnType<typeof registerDecisionNotices>;
