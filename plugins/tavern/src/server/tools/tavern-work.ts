import { z } from "zod";
import type { QuestId } from "../../core/ids.ts";
import { autoClose, workId } from "../../core/work.ts";
import { readSlot } from "../../store/slots.ts";
import { appendHistory } from "../../store/history.ts";
import { setDoneWhenEvidence } from "../../store/progress.ts";
import { readQuest } from "../../store/quests.ts";
import type { Database } from "../../store/db.ts";
import type { Home } from "../home.ts";
import type { QuestService } from "../quests.ts";
import type { Work, WorkDraft } from "../work.ts";
import { directive } from "./tavern-ask.ts";
import type { createToolRegistry } from "./registry.ts";

const text = z.string().trim().min(1);
const workDraft = z.strictObject({
  id: workId, kind: z.enum(["pr", "deploy", "rollback"]).optional(), title: text.optional(), track: text.optional(),
  step: workId.nullable().optional(), owner: text.nullable().optional(), forge: text.optional(), url: text.optional(),
  command: text.optional(), undo: text.optional(), reverts: workId.optional(),
  dependsOn: z.array(z.string().regex(/^[\w.-]+(?::deployed)?$/)).optional(),
});
const params = z.strictObject({
  action: z.enum(["plan", "update", "register", "open", "refresh", "back", "auto-close", "rollback"]),
  questId: z.string().optional(), id: z.string().optional(), forge: z.string().optional(), url: z.string().optional(),
  value: z.string().nullable().optional(), items: z.array(workDraft).optional(),
  command: z.string().min(1).refine(s => !!s.trim() && !s.includes("\0")).optional(), undo: text.optional(),
});

export function registerWorkTool(registry: ReturnType<typeof createToolRegistry>, quests?: QuestService,
  home?: Home, work?: Work, db?: Database) {
  registry.register("work", ["questKeeper", "homeKeeper"], {
    description: "Plan/update items (dependsOn: ID or ID:deployed; reverts: PR ID); register id/forge/url (no plan); open id/value (base), forge if unplanned; refresh id; back id/value; auto-close value; rollback id/command/undo (value: environment).",
    parameters: params,
    async execute({ action, questId: target, id, forge, url, value, items, command, undo }, { threadId, signal }) {
      if (!quests || !work || !db) throw new Error("Tavern work is not loaded.");
      const local = quests.keeperQuest(threadId);
      const questId = target && home?.isCurrent(threadId) ? target as QuestId : local;
      if (target && target !== questId) throw new Error("Choose your own quest.");
      const quest = readQuest(db, questId);
      if (!quest || quest.state !== "open" || quest.kind === "home") throw new Error("Choose an open quest.");
      const drafts: WorkDraft[] = items?.map(({ dependsOn, ...item }) => ({ ...item,
        dependsOn: dependsOn?.map(ref => ref.endsWith(":deployed") ? { item: ref.split(":")[0], needs: "deployed" } : ref) })) ?? [];
      if (action === "plan") {
        const [draft] = items ?? [];
        if (items?.length === 1 && draft && (!draft.kind || draft.kind === "pr") && !draft.reverts && draft.forge && draft.url) {
          const { forge, url, ...metadata } = draft;
          const next = { action: "register", ...(target && { questId: target }), id: draft.id, forge, url, items: [metadata] };
          throw new Error(`Call this tool with ${JSON.stringify(next)}`);
        }
        return JSON.stringify(work.plan(questId, drafts));
      }
      if (action === "update" && drafts.length === 1) return JSON.stringify(work.update(questId, drafts[0]));
      if (action === "auto-close" && questId === local) {
        if (value === undefined) throw new Error("Provide all-done-when or null.");
        return directive(quests.proposeAutoClose(threadId, autoClose.nullable().parse(value)));
      }
      const entry = workId.parse(id ?? drafts[0]?.id);
      if (action === "register" && forge && url && drafts.length <= 1) {
        const keeper = readSlot(db, questId)!.threadId;
        return JSON.stringify(await work.register(questId, keeper, { ...drafts[0], id: entry, forge, url }, signal));
      }
      if (action === "open" && value && questId === local) return JSON.stringify(await work.open(questId, threadId, entry, forge, value, "", signal));
      if (action === "refresh") return JSON.stringify(await work.refresh(questId, entry, signal));
      if (action === "rollback" && questId === local && command && undo) return JSON.stringify(work.rollback(questId, entry, command, undo, value ?? undefined));
      if (action === "back" && value) {
        if (setDoneWhenEvidence(db, questId, entry, value)) {
          appendHistory(db, { questId, at: Date.now(), kind: "done-when-evidence", detail: { id: entry, evidence: value } });
        }
        return "Done-when evidence recorded.";
      }
      throw new Error("Read the work tool's fields and provide the inputs for this action.");
    },
  });
}
