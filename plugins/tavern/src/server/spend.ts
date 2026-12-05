import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { QuestId } from "../core/ids.ts";
import type { Settings } from "../core/settings.ts";
import { usd, type SpendView } from "../core/spend.ts";
import { insertAsk, readAsk, withdrawAsk } from "../store/asks.ts";
import type { Database } from "../store/db.ts";
import { appendHistory } from "../store/history.ts";
import { readSlot } from "../store/slots.ts";
import { clearSpendHold, readSpendHold, writeSpendCap } from "../store/spend.ts";

const batchSize = 200;
const cacheMs = 60_000;
const costs = z.object({ threads: z.array(z.object({ threadId: z.string(), cost: usd.nullable() })) });
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const capLabel = (cap: number) => `$${cap}`;
type Sample = { key: string; expiresAt: number; result: Promise<number | null> };

export function createSpend(bb: BbPluginApi, db: Database, settings: () => Readonly<Settings>, askChanged: (id: string) => void,
  changed: () => void, now = Date.now) {
  const members = db.prepare<[QuestId, QuestId, QuestId], string>(`
    SELECT thread_id FROM slot_holders WHERE quest_id = ?
    UNION SELECT thread_id FROM workers WHERE quest_id = ?
    UNION SELECT d.thread_id FROM guard_descendants d WHERE d.quest_id = ?
      AND NOT EXISTS (SELECT 1 FROM slot_holders h WHERE h.thread_id = d.thread_id)
      AND NOT EXISTS (SELECT 1 FROM workers w WHERE w.thread_id = d.thread_id)
    ORDER BY thread_id
  `).pluck();
  const quest = db.prepare<[QuestId], { cap: number | null; name: string; state: string }>(
    "SELECT spend_cap_usd AS cap, name, CASE WHEN retired_at IS NULL THEN state ELSE 'closed' END AS state FROM quests WHERE quest_id = ?");
  const capped = db.prepare<[number], QuestId>(`
    SELECT quest_id FROM quests WHERE state = 'open' AND retired_at IS NULL AND COALESCE(spend_cap_usd, ?) > 0
    UNION SELECT quest_id FROM spend_holds
  `).pluck();
  const cache = new Map<QuestId, Sample>();

  async function total(pluginId: string, ids: string[]) {
    if (!pluginId || !ids.length) return null;
    try {
      let sum = 0, correction = 0;
      for (let i = 0; i < ids.length; i += batchSize) {
        const threadIds = ids.slice(i, i + batchSize);
        const { threads } = await bb.sdk.plugins.callRpc({ pluginId, method: "costs", input: { threadIds }, outputSchema: costs });
        const own = new Map(threads.map(({ threadId, cost }) => [threadId, cost]));
        if (threads.length !== threadIds.length || own.size !== threads.length) return null;
        for (const id of threadIds) {
          const cost = own.get(id);
          if (cost == null) return null;
          // Keep fractional-cent costs when adding them to a large total.
          const adjusted = cost - correction;
          const next = sum + adjusted;
          correction = (next - sum) - adjusted;
          sum = next;
        }
      }
      return Number.isFinite(sum) ? sum : null;
    } catch {
      return null;
    }
  }

  function sample(questId: QuestId): Sample {
    const source = settings().costSourcePlugin.trim();
    const ids = members.all(questId, questId, questId);
    const key = JSON.stringify([source, ...ids]);
    const previous = cache.get(questId);
    if (previous?.key === key && now() < previous.expiresAt) return previous;
    const next: Sample = { key, expiresAt: Infinity, result: total(source, ids) };
    cache.set(questId, next);
    void next.result.then(async amount => {
      next.expiresAt = now() + cacheMs;
      if (cache.get(questId) === next && previous && amount !== await previous.result && cache.get(questId) === next) changed();
    });
    return next;
  }

  async function measure(questId: QuestId) {
    for (;;) {
      const current = sample(questId);
      const amount = await current.result;
      if (current === sample(questId)) return amount;
    }
  }

  function release(questId: QuestId, at: number) {
    const hold = clearSpendHold(db, questId, at);
    const ask = hold && readAsk(db, hold.askId);
    if (ask && !ask.answer && !ask.withdrawnReason) withdrawAsk(db, ask, "The spend cap is no longer holding this quest.", at);
    return ask?.id;
  }

  function reconcile(questId: QuestId, amount: number | null) {
    const ids = db.transaction(() => {
      const row = quest.get(questId);
      const cap = row?.cap ?? settings().spendCapPerQuestUsd;
      const at = now();
      if (!row || row.state !== "open" || !cap || amount === null || amount < cap - cap * Number.EPSILON) {
        return [release(questId, at)];
      }
      const hold = readSpendHold(db, questId);
      if (hold?.cap === cap) return [];
      const old = release(questId, at);
      const slot = readSlot(db, questId);
      if (!slot) throw new Error("An open Tavern quest needs a Keeper slot.");
      const next = Math.min(Number.MAX_VALUE, Math.ceil(Math.max(cap, amount) * 1.5));
      const canRaise = next > Math.max(cap, amount);
      const ask = insertAsk(db, {
        questId, threadId: slot.threadId, asker: "Tavern", createdAt: at, version: 1, defaultAt: null, heldActId: null,
        question: `${row.name} reached its ${capLabel(cap)} cap`,
        why: `This quest has spent ${dollars.format(amount)}.`,
        meanwhile: "Running turns can finish. Wakes and hires wait.",
        options: [
          ...(canRaise ? [{ label: `Raise to ${capLabel(next)}`, detail: "Raise the cap and release waiting deliveries." }] : []),
          { label: "Keep it stopped", detail: "Leave the quest on its spend hold." },
        ],
        recommendation: canRaise ? 2 : 1,
        ...(canRaise && { effect: { kind: "raise-cap", usd: next } }),
      });
      db.prepare("INSERT INTO spend_holds (quest_id, cap_usd, ask_id) VALUES (?, ?, ?)").run(questId, cap, ask.id);
      appendHistory(db, { questId, at, kind: "spend-held", detail: { usd: amount, cap, askId: ask.id } });
      return [old, ask.id];
    }).immediate();
    for (const id of ids) if (id) askChanged(id);
  }

  async function checkCap(questId: QuestId) {
    const row = quest.get(questId);
    reconcile(questId, row?.state === "open" && (row.cap ?? settings().spendCapPerQuestUsd) > 0 ? await measure(questId) : null);
  }

  async function view(questId: QuestId): Promise<SpendView> {
    const amount = await measure(questId);
    if (amount === null) return { usd: null, cap: null, held: false, line: "spend unknown; cap not enforced" };
    const cap = quest.get(questId)?.cap ?? settings().spendCapPerQuestUsd;
    const held = readSpendHold(db, questId)?.cap === cap;
    return { usd: amount, cap, held,
      line: `Spend: ${dollars.format(amount)}${cap ? ` of ${capLabel(cap)} cap` : " (no cap)"}${held ? " · Held at spend cap" : ""}` };
  }

  return {
    checkCap,
    async sweep(signal?: AbortSignal) {
      if (signal?.aborted) return;
      await Promise.all(capped.all(settings().spendCapPerQuestUsd).map(async id => {
        const amount = await measure(id);
        if (!signal?.aborted) reconcile(id, amount);
      }));
    },
    view,
    async standings<Row extends { quest: { questId: QuestId } }>(rows: Promise<Row[]>) {
      return Promise.all((await rows).map(async row => ({ ...row, spend: await view(row.quest.questId) })));
    },
    clearInheritedHolds() {
      const inherited = db.prepare<[], QuestId>(`
        SELECT h.quest_id FROM spend_holds h JOIN quests q USING (quest_id) WHERE q.spend_cap_usd IS NULL
      `).pluck().all();
      for (const id of inherited) {
        const askId = release(id, now());
        if (askId) askChanged(askId);
      }
      changed();
    },
    async setCap(questId: QuestId, raw: number) {
      const cap = usd.parse(raw);
      const old = db.transaction(() => {
        const row = quest.get(questId);
        if (row?.state !== "open") throw new Error("Choose an open Tavern quest.");
        if (row.cap === cap) return;
        const at = now();
        const old = release(questId, at);
        writeSpendCap(db, questId, cap, at);
        return old;
      }).immediate();
      if (old) askChanged(old);
      await checkCap(questId);
    },
  };
}

export type Spend = ReturnType<typeof createSpend>;
