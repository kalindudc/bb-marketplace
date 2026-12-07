import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { answerInput, AskRefusal, askId, askVersion, askView } from "../core/ask.ts";
import type { Asks } from "./asks.ts";
import { cardTag } from "./authority-rpc.ts";
import type { Authority } from "./guard/route.ts";
import type { QuestId } from "../core/ids.ts";
import { questName } from "../core/quest-name.ts";
import { spendView } from "../core/spend.ts";
import { STANDINGS } from "../core/standing.ts";
import { ASKS_TAG, SURFACES_TAG } from "../core/surfaces-rpc.ts";
export { ASKS_TAG } from "../core/surfaces-rpc.ts";
import type { QuestService } from "./quests.ts";
import type { Home } from "./home.ts";
import type { KeeperReplacement } from "./replace.ts";
import { autoClose, closeFields, workStates } from "../core/work.ts";
import type { completionProofs } from "../store/progress.ts";
import type { PauseControl } from "./guard/pause.ts";
import { ravenRpc } from "../core/raven-rpc.ts";
import type { Ravens } from "./ravens/reader.ts";
import type { Work } from "./work.ts";
import type { Spend } from "./spend.ts";
import { setupRpc } from "../core/setup-rpc.ts";
import type { Setup } from "./setup.ts";
import type { createSetupHolds } from "./guard/setup-holds.ts";

import type { DecisionNotices } from "./decisions.ts";

export function registerSetupRpc(bb: BbPluginApi, setup: Setup, holds: ReturnType<typeof createSetupHolds>, notices: DecisionNotices) {
  function setupClientOnly(kind: string) {
    if (kind !== "client") throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Only you can manage Tavern setup." });
  }
  bb.rpc.register(setupRpc, {
    "setup.status": (_input, { experimental_caller }) => {
      setupClientOnly(experimental_caller.kind);
      return setup.status();
    },
    "setup.start": (_input, { experimental_caller }) => {
      setupClientOnly(experimental_caller.kind);
      return setup.start();
    },
    "setup.notNow": (_input, { experimental_caller }) => {
      setupClientOnly(experimental_caller.kind);
      return setup.notNow();
    },
    "setup.hold": ({ threadId }, { experimental_caller }) => {
      setupClientOnly(experimental_caller.kind);
      return holds.card(threadId);
    },
    async "setup.answerHold"({ threadId, id, approve }, { experimental_caller }) {
      setupClientOnly(experimental_caller.kind);
      const result = holds.answer(threadId, id, approve);
      await notices.setupOutcome(id, threadId, result.approved);
      return result;
    },
  });
}
import type { createStandingAccess, liveStanding } from "./live-standing.ts";

const standingRpc = defineRpcContract({
  "standing.get": {
    input: z.strictObject({ threadId: z.string().min(1).max(128), token: z.string().regex(/^[0-9a-f]{64}$/) }),
    output: z.strictObject({ text: z.string() }),
  },
});

export function registerStandingRpc(bb: BbPluginApi, standing: ReturnType<typeof liveStanding>, access: ReturnType<typeof createStandingAccess>) {
  bb.rpc.register(standingRpc, {
    async "standing.get"({ threadId, token }, { experimental_caller }) {
      const text = experimental_caller.kind === "client" && await access.permits(threadId, token) && await standing(threadId);
      if (!text) throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Live standing is only for the calling Tavern member." });
      return { text };
    },
  });
}

export function registerWorkGuardRpc(bb: BbPluginApi, work: Work, access: ReturnType<typeof createStandingAccess>,
  ownReceipt: (threadId: string, receiptId: string, at: number) => void,
) {
  const contract = defineRpcContract({
    "work.guard": {
      input: z.strictObject({ threadId: z.string(), token: z.string().regex(/^[0-9a-f]{64}$/),
        argv: z.array(z.string()), draftUrl: z.string().optional(), receiptId: z.uuid().optional() }),
      output: z.strictObject({ allowed: z.boolean() }),
    },
  });
  bb.rpc.register(contract, {
    async "work.guard"({ threadId, token, argv, draftUrl, receiptId }, { experimental_caller }) {
      if (experimental_caller.kind !== "client" || !await access.permits(threadId, token)) return { allowed: false };
      let allowed: boolean;
      const at = Date.now();
      try {
        allowed = draftUrl ? await work.registerDraftReceipt(threadId, argv, draftUrl) : await work.reviewAllowed(threadId, argv);
      } catch { return { allowed: false }; }
      if (allowed && !draftUrl && receiptId) {
        try {
          ownReceipt(threadId, receiptId, at);
        } catch { bb.log.warn(`Tavern could not record the own-PR receipt in ${threadId}.`); }
      }
      return { allowed };
    },
  });
}

const questId = z.custom<QuestId>((value) => typeof value === "string" && /^qst_.+$/.test(value));
const scope = z.strictObject({ questId: questId.optional() });
const questState = z.enum(["open", "closed"]);
const started = {
  quest: z.object({
    questId, kind: z.enum(["home", "quest", "outpost"]), name: z.string(), shortName: z.string(), title: z.string(),
    mandate: z.string(), outpostId: questId.nullable(), state: questState,
  }),
  keeper: z.object({ questId, threadId: z.string(), name: z.string(), revision: z.number() }),
};

const proofRef = { id: z.string(), threadId: z.string() };
const completionProof = z.discriminatedUnion("kind", [
  z.object({ ...proofRef, kind: z.literal("verdict"), checker: z.string().nullable(), number: z.int().positive() }),
  z.object({ ...proofRef, kind: z.literal("work"), title: z.string(), state: z.enum(workStates), url: z.string().nullable() }),
]);
export type CompletionProof = z.output<typeof completionProof>;

export const questRpc = defineRpcContract({
    "quest.completionProofs": { input: z.strictObject({ questId }), output: z.array(completionProof), tags: () => [SURFACES_TAG] },
    "quest.retire": { input: z.strictObject({ questId }), output: z.object({ questId, state: questState }) },
    "quest.start": {
      input: z.strictObject({ goal: z.string().trim().min(1), name: questName.optional(), projectId: z.string().min(1).optional(), threadId: z.string().min(1).optional(), autoClose: autoClose.optional() }),
      output: z.object(started),
    },
    "quest.replaceKeeper": {
      input: z.strictObject({ questId, reason: z.string().trim().min(1), revision: z.number().int().positive().optional() }), output: started.keeper,
    },
    "quest.close": { input: z.strictObject({ questId, ...closeFields }), output: z.object({ questId, state: questState, noteWarning: z.string().optional() }) },
    "quest.rename": { input: z.strictObject({ questId, name: questName }), output: z.object({ questId }) },
    "quest.drop": { input: z.strictObject({ questId, reason: z.string().trim().min(1) }), output: z.object({ questId, state: questState, noteWarning: z.string().optional() }) },
    "quest.status": { input: scope, output: z.array(z.object({
      ...started, state: z.enum(STANDINGS), closed: z.boolean(), paused: z.boolean(), openAsks: z.number(),
      keeperFailed: z.boolean(), keeperActive: z.boolean(), openSteps: z.boolean(), blockedSteps: z.number(),
      lastActivityAt: z.number(), quiet: z.boolean(), reason: z.string(), changedAt: z.number().nullable(), spend: spendView,
    })), tags: () => [ASKS_TAG, SURFACES_TAG] },
});

export function registerQuestRpc(bb: BbPluginApi, quests: QuestService, replacement: KeeperReplacement, spend: Spend,
  readCompletionProofs: (questId: QuestId) => ReturnType<typeof completionProofs>) {
  const clientOnly = (kind: string) => {
    if (kind !== "client") {
      throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Use the Tavern client to start, close or replace a quest's Keeper." });
    }
  };
  bb.rpc.register(questRpc, {
    "quest.completionProofs": ({ questId }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return readCompletionProofs(questId);
    },
    "quest.retire": ({ questId }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return quests.retire(questId);
    },
    "quest.start": (input, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return quests.start(input);
    },
    "quest.replaceKeeper": ({ questId, reason, revision }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return replacement.replace(questId, reason, { expectedRevision: revision, fromClient: true });
    },
    "quest.close": ({ questId, ...claims }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return quests.close(questId, claims);
    },
    "quest.rename": ({ questId, name }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return quests.rename(questId, name);
    },
    "quest.drop": ({ questId, reason }, { experimental_caller }) => {
      clientOnly(experimental_caller.kind);
      return quests.drop(questId, reason);
    },
    "quest.status": ({ questId }) => spend.standings(quests.status(questId)),
  });
}
export const homeRpc = defineRpcContract({
    "home.start": { input: z.strictObject({ projectId: z.string().trim().min(1) }), output: z.object(started) },
    "home.replace": { input: z.strictObject({ revision: z.int().positive() }), output: started.keeper },
    "home.status": { input: z.strictObject({}), output: started.keeper.extend({ failed: z.boolean() }).nullable(), tags: () => [SURFACES_TAG] },
    "home.sendGoal": { input: z.strictObject({ goal: z.string().trim().min(1), expectedThreadId: z.string().min(1).optional() }), output: z.null() },
});

export function registerHomeRpc(bb: BbPluginApi, home: Home) {
  bb.rpc.register(homeRpc, {
    "home.start": ({ projectId }, { experimental_caller }) => {
      if (experimental_caller.kind !== "client") throw new experimental_PluginRpcRefusal({
        code: "forbidden", message: "Use the Tavern client to start the home Keeper.",
      });
      return home.start(projectId);
    },
    "home.replace": ({ revision }, { experimental_caller }) => {
      if (experimental_caller.kind !== "client") throw new experimental_PluginRpcRefusal({
        code: "forbidden", message: "Use the Tavern client to replace the home Keeper.",
      });
      return home.replaceHome("Replaced from Tavern", revision);
    },
    "home.status": () => home.status(),
    "home.sendGoal": async ({ goal, expectedThreadId }, { experimental_caller }) => {
      if (experimental_caller.kind !== "client") throw new experimental_PluginRpcRefusal({
        code: "forbidden", message: "Use the Tavern client to send a goal to home.",
      });
      const keeper = await home.status();
      if (!keeper) throw new experimental_PluginRpcRefusal({ code: "not_found", message: "Start the home Keeper first." });
      if (expectedThreadId && expectedThreadId !== keeper.threadId) throw new experimental_PluginRpcRefusal({
        code: "conflict", message: "The home Keeper changed. Check the preview and try again.",
      });
      const { generalSettings } = await bb.sdk.system.config();
      if (keeper.failed || !home.isCurrent(keeper.threadId)) throw new experimental_PluginRpcRefusal({
        code: "conflict", message: "The home Keeper is unavailable. Open the Home Keeper page to check its status.",
      });
      await bb.sdk.threads.send({ threadId: keeper.threadId,
        mode: generalSettings.steerActiveThreadOnEnter ? "steer-if-active" : "queue-if-active",
        input: [{ type: "text", text: goal, mentions: [] }] });
      return null;
    },
  });
}

export function registerRavenRpc(bb: BbPluginApi, ravens: Ravens) {
  bb.rpc.register(ravenRpc, {
    async "raven.send"(input, { experimental_caller }) {
      if (experimental_caller.kind !== "client")
        throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Use the Tavern client or the raven CLI." });
      try { return await ravens.send(input, "bb message"); }
      catch (error) {
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: error instanceof Error ? error.message : "Tavern could not accept the raven." });
      }
    },
    "ravens.status": () => ravens.status(),
  });
}

export const askTag = (id: string) => `ask:${id}`;
export const askRpc = defineRpcContract({
  "ask.list": {
    input: scope,
    output: z.array(askView), tags: () => [ASKS_TAG],
  },
  "ask.get": {
    input: z.union([z.strictObject({ id: askId, threadId: z.string().optional() }), z.strictObject({ heldThreadId: z.string().min(1) })]),
    output: askView.nullable(), tags: (input) => "id" in input ? [askTag(input.id)] : [cardTag(input.heldThreadId)],
  },
  "ask.answer": {
    input: z.strictObject({ id: askId, version: askVersion, answer: answerInput }),
    output: askView,
  },
});

type AskViewResult = ReturnType<Asks["get"]>;
export function registerAskRpc(bb: BbPluginApi, asks: Asks, authority: Authority,
  showForgeCheck?: (view: AskViewResult) => Promise<AskViewResult>) {
  const client = (kind: string) => {
    if (kind !== "client") throw new experimental_PluginRpcRefusal({
      code: "forbidden", message: "Use the Tavern client to view or answer an ask.",
    });
  };
  bb.rpc.register(askRpc, {
    "ask.list": ({ questId }, { experimental_caller }) => {
      client(experimental_caller.kind);
      return asks.list(questId);
    },
    "ask.get": (input, { experimental_caller }) => {
      client(experimental_caller.kind);
      const view = "id" in input ? asks.get(input.id, input.threadId) : asks.heldCard(input.heldThreadId);
      return showForgeCheck ? showForgeCheck(view) : view;
    },
    "ask.answer": ({ id, version, answer }, { experimental_caller }) => {
      client(experimental_caller.kind);
      try {
        if (answer.action === "approve" || answer.action === "decline") {
          authority.answerAsk(id, version, answer.action, answer.note);
          return asks.get(id)!;
        }
        return asks.answer(id, version, answer);
      } catch (error) {
        if (!(error instanceof AskRefusal)) throw error;
        throw new experimental_PluginRpcRefusal({ code: "conflict", message: error.message });
      }
    },
  });
}

const hold = z.object({ since: z.number().nullable() }).nullable();
const state = z.object({
  global: hold, quest: hold, stopping: z.array(z.string()), heldThreads: z.number(),
  label: z.string(), detail: z.string(),
});
export const pauseRpc = defineRpcContract({
  "pause.status": { input: scope, output: state, tags: () => [SURFACES_TAG] },
  "pause.pause": { input: scope, output: state },
  "pause.resume": { input: scope, output: state },
});

export function registerPauseRpc(bb: BbPluginApi, pause: PauseControl) {
  bb.rpc.register(pauseRpc, {
    "pause.status": ({ questId }) => pause.status(questId),
    "pause.pause": ({ questId }) => pause.pause(questId),
    "pause.resume": ({ questId }, { experimental_caller }) => {
      if (experimental_caller.kind !== "client") {
        throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Only you can resume work in Tavern." });
      }
      return pause.resume(questId);
    },
  });
}
