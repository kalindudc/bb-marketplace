import { memberDetails } from "../member-engagement";
import { wasReleased } from "../../shared/member-engagement";
import { preapprovalWords } from "../../shared/quest-authority";
import { z } from "zod";
import { placementPickSchema } from "../placement/picks";
import { localClock } from "../clock";
import { taleResultsSchema } from "../../shared/tale-results";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  askFields,
  askSchema,
  checkerHandoffHoldDraftSchema,
  briefFields,
  planToolFields,
  settleWaypointFields,
  reportFields,
  reportSchema,
  ROUTE_KINDS,
  noteDraftSchema,
  summaryDraftSchema,
  gateInputSchema,
  questNamesSchema,
  scheduleControlSchema,
  schedulesInputSchema,
  waypointSchema,
} from "../../shared/schema";
import type { TavernRuntime } from "../runtime";
import { LIMITS } from "../limits";
import { readStatus, statusInput } from "../status";
import { keeperRecoveryOptions } from "../ask-effects";
import { readRequestSources } from "../request-sources";
import { requestSourceReadSchema } from "../../shared/request-source";
import { piLoadoutSchema, scopeOverrideSchema } from "../../scope/schema";
import { sparseTunablesSchema } from "../../shared/settings";
import { DetectionApprovalRequired } from "../guard-hire";
import { PlacementHireBlocked } from "../placement/controller";
import { agentData } from "../agent-data";
import { registerReady } from "./ready";
import { managePullRequest, pullRequestActionSchema } from "../pull-request-rules";
import { refreshQuestPullRequests } from "../conclude-pull-requests";
import { memoryToolInput } from "../../shared/memory";
import { ravenId } from "../../shared/raven";
import { SpawnedHireNeedsRecovery } from "../hires";
import { argumentError, askArgumentError, askOptionsInput, decideInput, judgeInput, memberInput, reportInput } from "./arguments";
import { toolInput, type ToolModes } from "./parameters";
import { IntakeLimits, limitMessage } from "../../shared/limits";

const id = z.string().min(1).max(120);
const optionalQuest = id.nullish();
const noteExamples = [
  '{"op":"add","kind":"fact","text":"A fact verbatim"}',
  '{"op":"add","kind":"commitment","text":"Test it","dueAt":4102444800000}',
  '{"op":"add","kind":"waiting-on-user","text":"Access","action":"Approve access","need":"Approve access."}',
] as const;
const closeNoteExample = '{"op":"done","noteId":"ID"}';
const keeperCallAsk = (id: string) => `This kind now waits for the user. No decision has been applied. Write on its own line:\n::tavern-ask{id="${id}"}`;

export function registerTools(bb: BbPluginApi, runtime: TavernRuntime) {
  const k = runtime.keeper;
  const sourceReads = new Map<string, number>();
  const register = <S extends z.ZodType>(
    name: string,
    label: string,
    description: string,
    parameters: S | ((limit: IntakeLimits) => S),
    action: (
      input: z.output<S>,
      threadId: string,
      projectId: string,
      signal: AbortSignal,
      limit: IntakeLimits,
      refused: (ruleId: string) => void,
    ) => unknown | Promise<unknown>,
    role: "keeper" | "member" | ((input: z.output<S>, threadId: string) => void) = "keeper",
    inputError?: (error: z.ZodError, input: unknown) => Error,
    operations?: ToolModes,
  ) => {
    const inputSpec = toolInput(typeof parameters === "function" ? parameters(new IntakeLimits()) : parameters, operations);
    bb.agents.registerTool({
      name,
      description,
      parameters: inputSpec.parameters,
      presentation: { label: { pending: label, completed: label } },
      execute: (input, ctx) => runtime.study.tool(name, ctx.threadId, input, async refused => {
        if (ctx.signal.aborted) {
          refused("tool.cancelled");
          throw new Error(`${name} was cancelled or stopped before it began; no change was applied.`);
        }
        const recordReportRefusal = runtime.beginMemberTavernCall(ctx.threadId, name);
        const done = runtime.succession.track(ctx.threadId);
        let result: unknown;
        const notices = new Set<string>();
        const values = runtime.config().limits;
        try {
          if (typeof role === "string") {
            try { k.require(ctx.threadId, role); }
            catch (error) { refused("tool.role"); throw error; }
          }
          const limit = new IntakeLimits(values, notices);
          const parsed = inputSpec.parse(input, typeof parameters === "function" ? parameters(limit) : parameters);
          if (!parsed.success) {
            refused("tool.arguments");
            throw inputError?.(parsed.error, input) ?? parsed.error;
          }
          if (typeof role === "function") role(parsed.data, ctx.threadId);
          result = await action(parsed.data, ctx.threadId, ctx.projectId, ctx.signal, limit, refused);
        } catch (error) {
          if (ctx.signal.aborted)
            throw new Error(`${name} failed while its turn was cancelled or stopped; its outcome is not confirmed. Read tavern_status before retrying. Cause: ${String(error)}`, { cause: error });
          recordReportRefusal?.(error);
          throw error;
        } finally { done(); }
        const visible = agentData(result);
        const text =
          typeof visible === "string" ? visible : JSON.stringify(visible);
        const output = notices.size ? `${[...notices].join("\n")}\n${text}` : text;
        const max = values.transport.toolResultChars;
        if (output.length <= max) return output;
        const end = `\nOutput truncated. Call tavern_status with a narrower section, reportId or page. ${limitMessage("limits.transport.toolResultChars", max)}`;
        return output.slice(0, max - end.length).replace(/[\uD800-\uDBFF]$/, "") + end;
      }),
    });
  };
  register(
    "tavern_memory",
    "Used durable memory",
    "Find or save project notes as data. Keepers: use unreviewed, read and curate. Never use raw shell.",
    memoryToolInput,
    (input, thread, project, signal) => runtime.memory.tool(input, thread, project, signal),
    () => {},
  );
  register(
    "tavern_refresh_keeper",
    "Requested Keeper refresh",
    "Carry your charge into a fresh Keeper. Request this only as your last tool call, after outstanding effects settle.",
    z.object({ why: z.string().trim().min(1).max(500) }).strict(),
    ({ why }, threadId) => {
      runtime.succession.request(threadId, { kind: "agent", threadId }, why);
      return "Keeper refresh requested. This charge stays here until it can move safely. The Ledger will show the result. End this turn without more tool calls.";
    },
  );
  register(
    "tavern_tune",
    "Adjusted quest pacing",
    "Set staleMinutes and reportBatchSeconds until this active quest ends. Requires tuning apply mode; respects user pins. Thread pacing and memory use Settings. Ranger check-in is a user-only budget.",
    z.object({ boardQuestId: id, values: sparseTunablesSchema, why: z.string().trim().min(1).max(2000) }).strict(),
    (input, threadId) => {
      k.guard(threadId, input.boardQuestId);
      const quest = k.quest(input.boardQuestId);
      if (quest.endedAt !== null) throw new Error("Only an active quest may have a pacing override.");
      if (!runtime.settings) throw new Error("Tavern settings are not registered.");
      const decision = runtime.settings.override(quest.id, threadId, input.values, input.why);
      return { boardQuestId: quest.id, values: runtime.config(quest.id).knobs, decisionId: decision?.id ?? null, until: "Quest ends" };
    },
  );
  register(
    "tavern_route",
    "Read the user's message",
    "Route queued user messages oldest first, before quest writes. notes is REQUIRED on every route kind: facts, promises (dueAt in Unix ms), hand-backs (need), or []. The goal itself is never a note. Explicit checker hold: checkerHandoffHold:{reason}; only a user control releases it, not a promise. steer: apply to boardQuestId or all boardQuestIds; if unclear, ask and change nothing. A still-applicable steer or new-quest route lasts until the following Keeper turn ends; never re-route for authority. question: answer from ledger or knowledge without quest writes. For a quest question, name its boardQuestId; this grants no authority. aside: asks for no work; no quest IDs. A rule, question or aside alone doesn't block work. new-quest: open the first goal; use a choice card for work outside the current quest's goal, however small. Greetings and class choices aren't goals. rule: quote verbatim via tavern_rule source:message; this Keeper unless the user explicitly names all Keepers or all Tavern threads. Keeper proposals await the user's confirmation in the Ledger. See tavern-keeper.",
    limit => z.object({
      kind: z.enum(ROUTE_KINDS),
      boardQuestId: optionalQuest,
      boardQuestIds: z.array(id).default([]),
      summary: limit.prose(z.string()),
      notes: z.array(noteDraftSchema),
      checkerHandoffHold: checkerHandoffHoldDraftSchema.optional(),
    }),
    async (input, threadId) => {
      const route = k.route(threadId, input);
      const quests = [...new Set(input.notes.flatMap(note => note.kind === "waiting-on-user" && note.boardQuestId ? [note.boardQuestId] : []))];
      await Promise.all(quests.map(id => refreshQuestPullRequests(runtime, id)));
      return route;
    },
    "keeper", argumentError,
  );
  register(
    "tavern_summary",
    "Posted a Keeper summary",
    "Record quest answers, results or requests, not progress. For questions and completed steers, put tavern_route IDs in answers; keep those IDs on corrections. For a side result, add childQuestId. Link asks, hand-backs and evidence.",
    summaryDraftSchema,
    (input, threadId) => {
      const summary = k.postSummary(threadId, input);
      void runtime.push(threadId, "New Keeper answer", summary.title, undefined, "answer");
      return `Posted. Put this card on its own line in your reply:\n::tavern-summary{id="${summary.id}"}`;
    },
  );
  register(
    "tavern_note",
    "Recorded Keeper memory",
    "Add flat JSON: record a fact verbatim, a commitment with dueAt (Unix ms), or waiting-on-user with action and need (≤120 chars). Close with op:done and noteId. Do not make promises only in chat. Examples: tavern-keeper.",
    z.discriminatedUnion("op", [
      z.discriminatedUnion("kind", [
        noteDraftSchema.options[0].safeExtend({ op: z.literal("add") }),
        noteDraftSchema.options[1].safeExtend({ op: z.literal("add"), dueAt: noteDraftSchema.options[1].shape.dueAt.unwrap().unwrap() }),
        noteDraftSchema.options[2].safeExtend({ op: z.literal("add"), action: noteDraftSchema.options[2].shape.action.unwrap() }),
      ]),
      z.object({ op: z.literal("done"), noteId: id }).strict(),
    ]).meta({ type: "object" }),
    async (input, threadId) => {
      if (input.op === "done") return k.memory.complete(threadId, input.noteId);
      const { op, ...draft } = input;
      const note = k.memory.note(threadId, draft);
      if (note.kind !== "waiting-on-user" || !note.boardQuestId) return note;
      await refreshQuestPullRequests(runtime, note.boardQuestId);
      return { ...note, pullRequests: k.store.pullRequestsForQuest(note.boardQuestId) };
    },
    "keeper",
    (error, input) => {
      const fields = input && typeof input === "object" ? input as Record<string, unknown> : {};
      const example = fields.op === "done" ? closeNoteExample : noteExamples[fields.kind === "commitment" ? 1 : fields.kind === "waiting-on-user" ? 2 : 0];
      const detail = error.issues[0];
      const message = fields.kind === "commitment" && detail.path[0] === "dueAt" && fields.dueAt == null
        ? "A commitment needs a deadline (dueAt)" : detail.message.replace(/\.$/, "");
      return new Error(`tavern_note: ${detail.path.length ? detail.path.join(".") + ": " : ""}${message}. Use ${example}.`);
    },
  );
  register(
    "tavern_gate",
    "Recorded outside-gate contact",
    "Record actual contact on an outside waypoint in the current plan: who, when, how, answer. It never contacts a person, sends as the user or grants approval. After greenlight, ticks repeat unasked gates until contact is recorded; repetition is not consent to contact anyone.",
    gateInputSchema,
    (input, threadId) => k.memory.gate(threadId, input),
  );
  register("tavern_raven", "Handled a raven", "Home accepts, sets aside, or hands on using match hints. Receivers only hand back home. Reply with text. Ravens are not approval.",
    limit => z.object({ ravenId, action: z.enum(["accept", "set-aside", "reply", "hand"]),
      ...questNamesSchema.partial().shape, boardQuestId: id.optional(), keeperThreadId: id.optional(),
      reason: limit.prose(z.string().trim().min(1)).optional(), text: limit.prose(z.string().trim().min(1)).optional(), replyTo: id.optional(),
    }).strict().refine(input => {
      if (input.replyTo && input.action !== "reply") return false;
      if (input.action === "hand") return !!input.keeperThreadId && !!input.reason && !input.title && !input.short && !input.text;
      if (input.keeperThreadId) return false;
      if (input.action === "accept") return !input.reason && !input.text && (input.boardQuestId ? !input.title && !input.short : !!input.title && !!input.short);
      return !input.boardQuestId && !input.title && !input.short && (input.action === "set-aside" ? !!input.reason && !input.text : !!input.text && !input.reason);
    }, "Accept with a quest ID or title and short name; set aside with reason; reply with text; hand with keeperThreadId, reason and optional boardQuestId."),
    async (input, threadId, _project, signal) => {
      const card = `::tavern-raven{id="${input.ravenId}"}`;
      if (input.action === "set-aside") { runtime.ravens.dismiss(threadId, input.ravenId, input.reason!); return card; }
      if (input.action === "reply") return runtime.ravens.reply(threadId, input.ravenId, input.text!, signal, input.replyTo);
      if (input.action === "hand") {
        runtime.ravens.hand(threadId, input.ravenId, input.keeperThreadId!, input.reason!, input.boardQuestId);
        return { keeperThreadId: input.keeperThreadId, card };
      }
      const quest = await runtime.ravens.takeUp(threadId, input.ravenId, input.boardQuestId ? { boardQuestId: input.boardQuestId } : { title: input.title!, short: input.short! });
      return { boardQuestId: quest.id, card, greenlight: "User greenlight required." };
    });
  register(
    "tavern_quest",
    "Named a board quest",
    "Open one quest in scout phase (title, short, optional routeId); use journal. Side Keeper: open from your hire, no route. Outside goal: op: choice with its new-quest routeId; add parent boardQuestId if ambiguous. Never answer it yourself. Rename: op: rename, boardQuestId, title and short.",
    questNamesSchema.partial().extend({ op: z.enum(["open", "rename", "choice"]).default("open"), boardQuestId: id.optional(), routeId: id.optional() }).strict()
      .refine(({ op, boardQuestId, routeId, title, short }) => op === "choice"
        ? !!routeId && title === undefined && short === undefined
        : !!title && !!short && (op === "rename" ? !!boardQuestId && routeId === undefined : boardQuestId === undefined), {
        message: "Open: title, short and optional routeId. Rename: boardQuestId, title and short. Choice: routeId and optional parent boardQuestId.",
      }),
    (input, threadId) => {
      if (input.op === "choice") {
        const ask = k.offerQuestStart(threadId, input.routeId!, input.boardQuestId);
        return `Quest placement card ${ask.id}. Do not start work from the route alone. Put this on its own line:\n::tavern-ask{id="${ask.id}"}`;
      }
      const names = questNamesSchema.parse(input);
      return input.op === "rename"
        ? runtime.renameKeeperQuest(threadId, input.boardQuestId!, names)
        : k.openQuest(threadId, names.title, names.short, input.routeId);
    },
  );
  register(
    "tavern_reopen",
    "Re-opened a board quest",
    "Reopen your returned or stopped quest for deviations. Cite messageId of the user's uncancelled, unused routed message after the last phase change; its text is the receipt. Keep the plan and greenlight: build with a greenlit plan, or scout without one. Refuses live or archived quests; have the user restore archived work first. A Warden still verifies deviations before wrap.",
    z.object({ boardQuestId: id, messageId: id }),
    async (input, threadId) => {
      const quest = k.owned(threadId, input.boardQuestId);
      const reopened = k.reopenQuest(quest.id, { kind: "agent", threadId }, input.messageId);
      await k.migrateWaypointJournal(message => bb.log.warn(message), reopened.id);
      const retry = k.quest(reopened.id).waypointJournal ? "" : " Its journal upgrade did not finish; Tavern will retry at the next startup.";
      return `Re-opened ${reopened.title} for deviations; it is back in ${reopened.phase} at plan v${reopened.planVersion}.${retry}`;
    },
  );
  register(
    "tavern_placements",
    "Read a repo's placement choices",
    "For repo (a bb project id), read provider input schemas, New machine per thread information, earlier Tavern picks and the matching rule recommendation. Pass a matching rule id or the Keeper's location for its own repo only. classId defaults to smith; boardQuestId includes quest rules. Consent, inputs, models and forge come from that rule. This allocates nothing.",
    z.object({ repo: id, classId: id.optional(), boardQuestId: optionalQuest }).strict(),
    (input, threadId) => runtime.placementChoices(threadId, input.repo, input.classId, input.boardQuestId),
  );
  register(
    "tavern_hire",
    "Hired a party member",
    "Use a bounded brief: outcome, mode, bounds, done-when, context. Side Keeper: own greenlit waypoint; cite sideQuestAskId for an accepted outside goal. Side Keepers cannot hire Keepers. Rangers: numbered questions and check-in interval; evidence, not the deliverable. Widening opens a never-timed scope ask; the brief stays queued until approval. Only the user lifts the review budget. Reversible tavern_decide exceeds:rangers permits one hire within keepers.partyMax. Scouts and errands can precede greenlight; staffing needs recorded greenlight, by default the user's explicit approval. A waypoint Warden needs a known maker journal entry, trusted root and exact checks. Do not request commands as tool names; quote custom commands. Share Wardens only for independent checks; retain limitations. Never widen for a missing maker root. Prefer Pi for scoped hires. Loadout needs exact installed names and grants nothing. requestDetectionOnly:true asks without hiring. After the user approves, repeat with detectionOnlyAskId. Remote and scoped non-Pi only detect; never claim hooks are installed. Unknown model refuses before allocation; no fallback model. Report substitutions now. Stay within party and per-slot, per-plan-version replacement limits. Resting, released and stopped free slots; retry or release failed/unbriefed hires first. No re-plan for scouts. Call tavern_placements with repo and classId; repo defaults to your project (maker's repo for Wardens). placement is {ruleId} or {kind:\"current\"} for your repo only. Only the rule sets consent, inputs, models and forge. No pick: matching rule or stay in own repo; leads take no automatic rule. Cross-repo carries only pushed default-branch tip. See tavern-keeper for placement and recovery.",
    limit => z.object({
      classId: id,
      brief: briefFields(limit),
      boardQuestId: optionalQuest,
      waypointId: id.nullish(),
      sideQuestAskId: id.optional(),
      errand: z.boolean().default(false),
      characterId: id.nullish(),
      title: limit.prose(z.string().min(1)),
      scope: scopeOverrideSchema.optional(),
      loadout: piLoadoutSchema.optional(),
      requestDetectionOnly: z.boolean().default(false),
      detectionOnlyAskId: id.optional(),
      placementRuleId: id.optional(),
      repo: id.optional(),
      placement: placementPickSchema.optional(),
    }),
    async (input, threadId, projectId, _signal, _limit, refused) => {
      let m: Awaited<ReturnType<TavernRuntime["hire"]>>;
      try {
        m = await runtime.hire(threadId, projectId, input);
      } catch (error) {
        if (error instanceof SpawnedHireNeedsRecovery) return error.message;
        if (error instanceof PlacementHireBlocked) refused("hire.placement-blocked");
        if (error instanceof DetectionApprovalRequired) refused("hire.detection-approval");
        if (error instanceof PlacementHireBlocked && error.outcome === "unknown") return error.message;
        if (error instanceof PlacementHireBlocked && input.boardQuestId) {
          const ask = k.ask(threadId, { boardQuestId: input.boardQuestId, kind: "blocker", effect: { type: "placement-blocker" }, question: "Placement blocked this hire", why: error.message.slice(0, 200), options: [{ id: "retry", label: "Retry once", detail: "Repeat this exact hire without changing its placement.", recommended: false }, { id: "stop", label: "Stop the quest", detail: "Stop rather than bypass placement.", recommended: false }], meanwhile: "No alternate placement is approved.", holds: input.waypointId ? [input.waypointId] : [] }, {}, true);
          return `Not hired. ${error.message}\nRecovery ${ask.id} is in tavern_status. Fix placement before retrying; ask the user only for a decision you cannot make.`;
        }
        if (error instanceof PlacementHireBlocked)
          return `Not hired. ${error.message}\n${error.placement ? `Do not hire again; the user can press Retry on placement ${error.placement.placementId}.` : "Retry this exact hire after the blocker is resolved; no machine was allocated."}`;
        if (error instanceof DetectionApprovalRequired)
          return `Not hired. ${error.message}\nAsk the user, then repeat the exact hire with detectionOnlyAskId: "${error.askId}" only if approved.\n::tavern-ask{id="${error.askId}"}`;
        throw error;
      }
      const substitutions = m.executionNotes.filter(note => /^(?:provider|model|permission|reasoning) .+ -> /.test(note));
      const firstLine = m.placementSummary + (substitutions.length ? ` Execution substitutions: ${substitutions.join(" ")} Tell the user in this turn.` : "") + "\n";
      const adjustments = m.executionNotes.length
        ? `\nExecution adjustments:\n${m.executionNotes.map((note) => `- ${note}`).join("\n")}\n`
        : "\n";
      if (m.pendingScopeAsk)
        return `${firstLine}Created ${runtime.keeper.name(m)}: ${m.threadId}. Awaiting scope approval; the original brief is queued and the member has not started.${adjustments}::tavern-ask{id="${m.pendingScopeAsk}"}`;
      return `${firstLine}Hired ${runtime.keeper.name(m)}: ${m.threadId}.${m.briefPending ? " Hired, brief pending; Tavern will retry delivery. Do not hire a second member for this slot." : ""}${adjustments}Write on its own line:\n${m.errand ? `::tavern-errand{member="${m.threadId}"}` : `::tavern-party{quest="${m.boardQuestId}"}`}`;
    },
    "keeper", argumentError,
  );
  register(
    "tavern_keep",
    "Kept a party member",
    "Keep a quest member by name or id until Unix ms within the Keep limit in Settings, or mark permanent:true. closingExempt needs a guard. For an active permanent member, schedules asks for approval (server time; weekly uses 0=Sun). Pause or remove by schedule id.",
    memberInput({ until: z.number().int().nonnegative().optional(), why: z.string().trim().min(1).max(500), permanent: z.literal(true).optional(), closingExempt: z.literal(true).optional(),
      schedules: schedulesInputSchema.optional(), schedule: scheduleControlSchema.optional() })
      .refine(input => input.schedule ? !input.schedules && !input.permanent && !input.closingExempt && input.until === undefined
        : input.permanent ? input.until === undefined && !(input.schedules && input.closingExempt) : input.until !== undefined && !input.closingExempt && !input.schedules,
      "Use either until, permanent:true (optionally closingExempt or schedules), or one schedule control"),
    (input, threadId) => {
      if (input.schedule) {
        runtime.narrowSchedule(threadId, input.member, input.schedule);
        return `Schedule ${input.schedule.action === "pause" ? "paused" : "removed"}.`;
      }
      if (input.schedules) return keeperCallAsk(runtime.keepSchedules(threadId, input.member, input.why, input.schedules).id);
      const decision = runtime.keep(threadId, input.member, input.until, input.why, input.permanent, input.closingExempt);
      return input.permanent ? `${decision.text}: ${decision.why}` : `Kept ${input.member} until ${localClock(input.until!)}: ${input.why}`;
    },
  );
  register(
    "tavern_release",
    "Released a party member",
    "Release one member of your own party with member (name or id) and reason. replace:true rehires for the same waypoint. Undo a reversible release in Decided for you. Limits and credit stay. Leads call confirmRetirement:true after releasing their party and handing off PRs, then end the turn.",
    z.union([memberInput({ reason: z.string().trim().min(1).max(500), replace: z.boolean().optional() }), z.object({ confirmRetirement: z.literal(true) }).strict()]),
    async (input, threadId, projectId) => {
      if ("confirmRetirement" in input) {
        runtime.confirmLeadRetirement(threadId);
        return "Retirement confirmed. End your turn; Tavern will free the seat after cleanup.";
      }
      const member = k.resolvePartyMember(threadId, input.member);
      if (member.leadLinkId) {
        if (input.replace) throw new Error("A lead must retire before its seat can be filled. Request retirement without replace:true.");
        const state = runtime.requestLeadRetirement(threadId, member, input.reason);
        return state === "retired" ? "This lead has retired." : "Retirement requested. Tavern waits for the lead's own confirmation.";
      }
      const alreadyReleased = wasReleased(member);
      const replacement = input.replace ? await runtime.replaceMember(threadId, projectId, member.threadId, input.reason) : null;
      const released = replacement ? replacement.state !== "releasing" : await runtime.release(threadId, member.threadId, input.reason);
      if (released) {
        const { preservation } = runtime.placements().store.byMember(member.threadId) ?? {};
        const loss = preservation && ["lost", "unknown", "unpreserved"].includes(preservation.source)
          ? `its work was not saved: ${preservation.reason}`
          : preservation?.source === "saved" && preservation.artifacts === "unknown"
            ? `its source was saved; declared artifacts are unknown: ${preservation.reason?.replace(/^Declared artifacts are unknown\. /, "")}`
            : null;
        const work = loss ? `; ${loss}` : preservation?.artifacts === "unpreserved" ? `. ${preservation.reason}` : ".";
        if (replacement?.state === "replaced")
          return `Replaced ${k.name(member)} with ${replacement.threadId}${work}${replacement.briefPending ? " Check tavern_status for brief delivery." : ""}`;
        if (replacement?.state === "hiring") return `Released ${member.threadId}${work} The replacement hire is pending. Do not hire another for this slot.`;
        if (replacement?.state === "blocked") return `Released ${member.threadId}${work} Replacement not confirmed: ${replacement.message} Read tavern_status before retrying with replace:true and the same thread id.`;
        if (alreadyReleased && k.member(member.threadId)?.engagement === "archived")
          return `${member.engagement === "archived" ? "Already archived:" : "Archived"} ${k.name(member)}${work}`;
        return loss ? `Released ${k.name(member)}${work}` : `Released ${input.member}; its allocation is free${work}`;
      }
      const blocker = memberDetails(k.store, member.threadId).operation?.error;
      const pending = k.member(member.threadId)?.engagement === "archiving"
        ? `Archive pending for ${input.member}${blocker ? `: ${blocker}` : ""}. The allocation is free. Tavern will retry the archive.`
        : blocker
          ? `Release pending for ${input.member}: ${blocker} The thread and its allocation stay held. Retry release after resolving the blocker.`
          : `Stop requested for ${input.member}; its allocation stays held until the stop is confirmed. Tavern will retry confirmation.`;
      return replacement ? `${pending} Retry with replace:true and thread id ${member.threadId}; no replacement was hired yet.` : pending;
    },
    (input, threadId) => { if ("member" in input) k.require(threadId, "keeper"); },
    (error, input) => input && typeof input === "object" && "confirmRetirement" in input
      ? argumentError(error) : new Error("Give member (name or thread id) and reason, or confirmRetirement:true."),
    ["release", "confirm-retirement"],
  );
  register(
    "tavern_scope",
    "Updated a member scope",
    "Narrow or request scope for your own member by name or ID with reason. Do not request tool or path grants for ordinary work. Saved tool lists don't hide or block; path rules bind Warden checks and Smith checkouts. tools.allow takes names/patterns, not commands. Widening beyond policy needs an explicit, never-timed scope answer; dependent briefs wait, never send them elsewhere. Use typed asks for held acts: scope is not approval for a merge, deploy, delete, send or production action. Only the user's remember-for-this-repo answer persists a remote-qualified Git push rule. repairGuard:true only for a local Pi guard needing user restart.",
    z.union([
      memberInput({ override: scopeOverrideSchema, reason: z.string().trim().min(1).max(500) }),
      memberInput({ repairGuard: z.literal(true) }),
    ]).meta({ type: "object" }),
    (input, threadId) => {
      if (!runtime.scopes) throw new Error("Tavern scopes are not registered");
      if ("repairGuard" in input) {
        const ask = runtime.scopes.requestGuardRepair(threadId, input.member);
        return `Only the user can restart the Pi session.\n::tavern-ask{id="${ask.id}"}`;
      }
      return runtime.scopes.override(
        threadId,
        input.member,
        input.override,
        input.reason,
      );
    },
    "keeper", undefined, ["override", "repair-guard"],
  );
  register(
    "tavern_tell",
    "Member brief",
    "Brief your own members by name or id; never steer into a running tool. Side Keeper: give parent sourceRouteId, no waypointIds. Otherwise name changed waypointIds or all linked work reopens. Wardens rebind with one waypointIds entry. State delivered, queued, retrying or blocked accurately. To replace an unconfirmed brief, give supersedeBriefId.",
    memberInput({ text: z.string().min(1).max(8000), supersedeBriefId: id.optional(), waypointIds: z.array(waypointSchema.shape.id).optional(), sourceRouteId: id.optional() }),
    async (input, threadId) => {
      const delivery = await runtime.tell(threadId, input.member, input.text, input.supersedeBriefId, undefined, input.waypointIds, input.sourceRouteId);
      const note = delivery.checkerProblem ? `\n${delivery.checkerProblem}` : "";
      switch (delivery.status) {
        case "delivered":
          return `Brief delivered to ${delivery.memberName}.${note}`;
        case "queued":
          return `Brief queued in bb for ${delivery.memberName}; delivery is not confirmed. Do not send it again.${note}`;
        case "retrying":
          return `Brief delivery to ${delivery.memberName} failed on attempt ${delivery.attempts} of ${runtime.config().keepers.briefRetryAttempts}; Tavern will reconcile and retry it. Do not send it again.${note}`;
        case "blocked":
          return `Brief delivery to ${delivery.memberName} is blocked. Automatic retries have stopped; answer the brief blocker to retry or release the member, or replace it with supersedeBriefId: "${delivery.pendingBriefId}".${note}`;
        case "unconfirmed":
          return `bb has not confirmed the brief for ${delivery.memberName}; Tavern will check for a receipt. Do not send it again.${note}`;
        case "pending":
          return `Brief is pending in Tavern for ${delivery.memberName}; delivery is not confirmed. Do not send it again.${note}`;
        case "cancelled":
          return `The pending brief for ${delivery.memberName} was cleared before Tavern could confirm delivery. Read tavern_status before sending fresh work.${note}`;
      }
    },
    "keeper", argumentError,
  );
  register(
    "tavern_judge",
    "Judged a Ranger report",
    "Use reportId and action: accept, or continue with minutes, reason and optional questionNumbers. Stop or replace with tavern_release.",
    judgeInput,
    (input, threadId) => input.action === "accept" ? runtime.acceptRangerReport(threadId, input.reportId, input.reason)
      : runtime.continueRangerReport(threadId, input.reportId, input.minutes, input.reason, input.questionNumbers),
    "keeper", argumentError,
  );
  register("tavern_hold", "Held the quest", "Hold only by citing messageId of the user’s uncancelled, unused message routed to this quest, newer than its last phase transition; its quoted text is the receipt.", z.object({ boardQuestId: id, messageId: id }), (input, threadId) => runtime.setQuestHeld(input.boardQuestId, true, { kind: "agent", threadId }, input.messageId));
  register("tavern_resume", "Resumed the quest", "Resume only by citing messageId of the user’s uncancelled, unused message routed to this quest, newer than its last phase transition; its quoted text is the receipt.", z.object({ boardQuestId: id, messageId: id }), (input, threadId) => runtime.setQuestHeld(input.boardQuestId, false, { kind: "agent", threadId }, input.messageId));
  register(
    "tavern_plan",
    "Wrote the quest map",
    "Map owners, done-when, dependencies, lead times, review load, party and questions. Prefer changes for small revisions. Set reversible:true only for fully reversible work. Acts for pre-approval: read/workspace-write by relative path, check by recognised command. Check: warden/keeper/none for agent, you for user, keeper (tavern_gate) for outside. Warden slots name waypoints. Use explicit greenlight, Ranger exception or by-size for one party slot. Side seat: one agent waypoint, member/Ranger limits. Hiring Keeper approves fitting child plans; user approves wider or user-only plans. Schedules: server time, 0=Sun to 6=Sat. Reversible check change: fromSteer cites the user's routed steer. Give revision cause; emit quest-map directive verbatim.",
    planToolFields,
    async (input, threadId) => {
      const plan = await runtime.plan(threadId, input);
      const quest = k.quest(plan.boardQuestId);
      const standing = k.store.query("asks", "boardQuestId", quest.id, 500).find(ask => ask.effect?.type === "greenlight" && ask.effect.planVersion === plan.version && ask.answer?.preapproval)?.answer?.preapproval;
      const lead = k.store.get("leadPlans", `${quest.id}:${plan.version}`);
      const approval = lead ? lead.lane === "keeper" ? " The hiring Keeper decides on this exact version. Do not staff it yet." : " This exact plan waits for the user's answer." :
        standing ? ` ${preapprovalWords(standing)}.` :
        quest.phase === "greenlight"
          ? " Await the user's explicit greenlight for this plan."
          : quest.greenlitVersion === plan.version
          ? " Automatically greenlit by the configured by-size policy; Undo is in Decided for you."
          : quest.greenlitVersion !== null
            ? ` Staffing remains within approved plan v${quest.greenlitVersion}.`
            : quest.checkPlanVersion === plan.version
              ? " No staffing greenlight is needed for this Ranger-only plan."
              : " Await the user’s explicit greenlight before staffing.";
      return `Plan v${plan.version} saved.${approval} Write on its own line:\n::tavern-questmap{quest="${plan.boardQuestId}" version="${plan.version}"}${plan.fromSteer ? `\n::tavern-ledger{quest="${plan.boardQuestId}" version="${plan.version}"}` : ""}`;
    },
    "keeper", argumentError, {
      labels: ["whole plan", "revision"],
      select: input => Object.hasOwn(input, "changes") || Object.hasOwn(input, "basedOn") ? 1 : 0,
    },
  );
  register(
    "tavern_settle",
    "Redirected a retired tool",
    "Retired. Use the journal to check, skip or reopen waypoint work.",
    settleWaypointFields,
    () => { throw new Error("tavern_settle is retired. Use journal verify for a Keeper check, skip for optional work, or reopen with the linked entry ID and reason. For an existing call, use Undo in Decided for you."); },
    "keeper",
    () => new Error("tavern_settle is retired. Use journal verify, skip or reopen, or Undo in Decided for you."),
  );
  register(
    "tavern_ask",
    "Opened an ask",
    "Use this, not native question tools. Only kind decision with explicit reversible: true may carry a timed default. Merge, destructive, production, sends-as-you, credential, blocker, greenlight and cluster-write asks require an explicit answer. Cluster write: exact command, change, undo, member runThreadId, one exact run approval. Held act: shellGrant.heldEventId; held message: heldCommunicationAskId (dismiss:true discards). Checker hold: blocker with releaseCheckerHandoff:true. Merge: mergeAskId, action ask-user or withdraw, reason. Open with replaces (stale ask IDs); withdraw with askId and reason. Chat and timers cannot approve; answers never execute acts or supply credentials.",
    limit => {
      const ask = askFields(limit);
      return z.union([ask.pick({
        question: true,
        why: true,
        kind: true,
        meanwhile: true,
        holds: true,
      })
      .extend({
        options: askOptionsInput(ask.shape.options),
        boardQuestId: optionalQuest,
        replaces: z.array(id).optional(),
        releaseCheckerHandoff: z.literal(true).optional(),
        waypointId: id.optional(),
        completeOn: z.array(askSchema.shape.options.element.shape.id).min(1).optional(),
        proceedInMinutes: z.number().int().min(1).nullish(),
        reversible: z.boolean().optional(),
        unsure: z.boolean().optional(),
        target: askSchema.shape.target,
        change: askSchema.shape.change,
        runThreadId: askSchema.shape.runThreadId,
        undo: askSchema.shape.undo,
        draft: ask.shape.draft.optional(),
        shellGrant: z.union([
          z.object({ heldEventId: z.string().min(1).max(420) }).strict(),
          z.object({ memberThreadId: z.string().min(1).max(200), command: z.string().min(1).max(8000) }).strict(),
        ]).optional(),
      }).strict(),
      z.object({ heldCommunicationAskId: id, dismiss: z.literal(true).optional() }).strict(),
      z.object({ mergeAskId: id, action: z.enum(["ask-user", "withdraw"]), reason: z.string().trim().min(1).max(500) }).strict(),
      z.object({ askId: id, reason: limit.prose(z.string().trim().min(1).regex(/^[^\r\n\u2028\u2029]+$/, "Give a one-line reason.")) }).strict(),
      ]).meta({ type: "object" });
    },
    (input, threadId) => {
      if ("askId" in input) {
        const ask = k.withdrawKeeperAsk(threadId, input.askId, input.reason);
        return `Ask ${ask.id} withdrawn. No answer was recorded.`;
      }
      if ("mergeAskId" in input) {
        const ask = k.changeMergeAsk(threadId, input.mergeAskId, input.action, input.reason);
        return input.action === "withdraw" ? `Merge ask ${ask.id} withdrawn; no run is authorized.` : `Merge ask ${ask.id} now waits for the user.\n::tavern-ask{id="${ask.id}"}`;
      }
      if ("heldCommunicationAskId" in input) {
        const ask = k.reviewHeldCommunication(threadId, input.heldCommunicationAskId, input.dismiss);
        if (!ask) return "Held message dismissed. Nothing was sent or drafted.";
        return ask.lane === "user" ? `Held message reviewed.\n::tavern-ask{id="${ask.id}"}` : `Held message ${ask.id} reviewed; use tavern_decide in your lane.`;
      }
      if (input.shellGrant) {
        if (input.waypointId || input.completeOn) throw new Error("A shell grant cannot close a user waypoint.");
        if (!runtime.scopes) throw new Error("Shell grants are unavailable.");
        if (input.proceedInMinutes != null) throw new Error("Shell grant asks never default.");
        const ask = runtime.scopes.askAct(threadId, { ...input.shellGrant, why: input.why, unsure: input.unsure, draft: input.draft, replaces: input.replaces });
        if (ask.lane === "keeper") return `Shell grant ask ${ask.id} is in your lane. Use tavern_decide to answer and record your check.`;
        return `Ask recorded. Continue unrelated work. Write on its own line:\n::tavern-ask{id="${ask.id}"}`;
      }
      if (input.kind === "scope")
        throw new Error(
          "Scope asks are created by tavern_hire or tavern_scope and bind the exact requested grants or detection-only hire",
        );
      if (input.kind === "greenlight")
        throw new Error(
          "Greenlight asks are created by tavern_plan so they bind to a specific plan version",
        );
      if (input.kind === "blocker" && !input.releaseCheckerHandoff)
        throw new Error("Handle the block first. If only the user can decide, use an untimed decision with the choices that would unblock it.");
      const ask = k.ask(threadId, { ...input, effect: { type: "decision" } });
      if (ask.kind === "cluster-write" && ask.lane === "keeper")
        return `Cluster ask ${ask.id} is in your lane. Use tavern_decide with source keeper and optionId ${JSON.stringify(ask.options[0]!.id)} or "deny"; record your check.`;
      if (ask.kind === "merge" && ask.lane === "keeper")
        return `Merge ask ${ask.id} is in the Keeper lane, not shown to the user. Use tavern_decide with source keeper after the Warden verdict, or hand it to the user with tavern_ask: mergeAskId "${ask.id}", action "ask-user", and reason.`;
      return `Ask recorded. Continue the work that does not depend on it. Write on its own line:\n::tavern-ask{id="${ask.id}"}`;
    },
    "keeper", askArgumentError, ["open", "held-message", "merge", "withdraw"],
  );
  register(
    "tavern_decide",
    "Recorded a decision",
    "Record a reversible decision with Undo: text, why, reversible, unsure:false, change, audience, undo. Own call: boardQuestId, options, coverageKind with coverageId (route/rule/answer) or planVersion and waypointId (plan in effect, or greenlit with an unchanged waypoint). For source steer, give the accepted steer route as sourceRef or route coverageId. Answer: askId and optionId; source keeper for your lane, ask for the user's exact answer. Never claim the user's consent without an answered ask. leadPlan for linked plan; exceeds:rangers permits one hire within the party ceiling.",
    decideInput,
    async (input, threadId) => {
      if (input.askId && input.optionId !== undefined && input.source === "keeper") {
        const ask = k.store.get("asks", input.askId), effect = ask?.effect;
        if (ask && effect && keeperRecoveryOptions(effect)) {
          if (input.source !== "keeper" || input.unsure || !input.reversible || ask.boardQuestId !== (input.boardQuestId ?? null) || (input.kind && input.kind !== ask.kind))
            throw new Error("Keeper recovery needs the exact quest and option, source keeper, reversible:true and unsure:false.");
          await runtime.resolveKeeperBlocker(threadId, input.askId, input.optionId, input.why);
          return "Keeper recovery recorded. Check tavern_status for the outcome.";
        }
        if (effect?.type === "conclude" && effect.draft.lead) {
          if (input.source !== "keeper") throw new Error("The hiring Keeper receives the child outcome as its own call.");
          return runtime.answerLeadConclude(threadId, input.askId, input.boardQuestId, input.optionId, input.why, input.consequence, input.unsure);
        }
        if (ask?.kind === "cluster-write") return runtime.decideCluster(threadId, input);
        if (!input.unsure) await runtime.prepareActDecision(input.askId);
      }
      const result = k.decideOrAsk(threadId, input);
      return "question" in result ? keeperCallAsk(result.id) : result;
    },
    "keeper", argumentError,
  );
  register("tavern_act_verdict", "Verified an exact act", "An assigned Warden records a verdict for a delegated merge or production change from a verified maker journal entry whose review evidence names the exact commit or command.", z.object({ askId: id, entryId: id, target: askSchema.shape.target.unwrap() }), (input, threadId) => { k.authority.recordVerdict(threadId, input.askId, input.entryId, input.target); return "Exact act verdict recorded."; }, "member");
  register(
    "tavern_rule",
    "Proposed a standing rule",
    "Rules quoted verbatim are active immediately. Cite sourceMessageId from a routed message here or user.told-member. Corrections use supersedesRuleId in the same scope. Default to this Keeper; global needs explicit words. Proposals stay inactive until the user confirms.",
    z.object({
      scope: z.enum(["global", "project", "keeper", "quest"]).default("keeper"),
      boardQuestId: optionalQuest,
      text: z.string().min(1).max(500),
      source: z.enum(["message", "keeper-proposed"]).default("keeper-proposed"),
      sourceMessageId: id.optional(),
      supersedesRuleId: id.optional(),
    }).strict(),
    (input, threadId, projectId) => {
      if (input.scope === "quest") {
        if (!input.boardQuestId)
          throw new Error("Quest rules require boardQuestId");
        k.owned(threadId, input.boardQuestId);
        if (input.source !== "message") k.guard(threadId, input.boardQuestId);
      }
      return k.addRule(
        {
          scope: input.scope,
          scopeId:
            input.scope === "global"
              ? null
              : input.scope === "project"
                ? projectId
                : input.scope === "keeper"
                  ? threadId
                  : input.boardQuestId!,
          text: input.text,
          source: input.source,
        },
        threadId,
        { sourceMessageId: input.sourceMessageId, supersedesRuleId: input.supersedesRuleId },
      );
    },
  );
  register(
    "tavern_request_sources",
    "Read the user\'s exact request",
    "Read your own frozen user-request manifest. Use the manifestId from your brief; follow nextOffset on the same sourceIndex, then nextSourceIndex with offset 0. Read every source before editing or checking when the brief omitted inline sources. Missing sources are explicit, never a paraphrase. This read grants no tools or scope.",
    requestSourceReadSchema,
    (input, threadId) => {
      const key = JSON.stringify([threadId, input.manifestId, input.sourceIndex, input.offset]), now = k.now();
      const last = sourceReads.get(key);
      if (last !== undefined && now - last < 60_000)
        throw new Error(`Request ${input.manifestId} sourceIndex=${input.sourceIndex} offset=${input.offset} was already read or refused. Use the previous result instead of repeating this request.`);
      sourceReads.delete(key);
      if (sourceReads.size >= 512) sourceReads.delete(sourceReads.keys().next().value!);
      sourceReads.set(key, now);
      return readRequestSources(k, threadId, input);
    },
    (_input, threadId) => { k.require(threadId, k.member(threadId)?.leadLinkId ? "keeper" : "member"); },
  );
  register(
    "tavern_unarchive",
    "Brought back a member",
    "Unarchive one member in your own party using member (name or id). Deleted threads are refused. A released member stays released; this does not rehire or restart it.",
    memberInput({}),
    (input, threadId) => runtime.unarchiveMember(threadId, input.member),
  );
  register(
    "tavern_status",
    "Read the party\'s status",
    "Read bounded board state. reportId and character offset fetch full reports. Sections: plan (boardQuestId, version, offset), brief (own/member, offset), requests (frozen sources, sourceIndex, offset), pending (unrouted messages/briefs), placement (rules/slots). Page reports/asks/events/rules. member: unique live name or thread ID. Summary lists released threads for tavern_release. Re-read after re-anchor.",
    statusInput,
    ({ member, memberThreadId, ...input }, threadId, _project, _signal, _limit, refused) => {
      if (input.section === "plan") return readStatus(runtime, threadId, { ...input, memberThreadId: null });
      const reference = member ?? memberThreadId;
      const ownBrief = input.section === "brief" && (!reference || reference === threadId);
      try {
        if (!ownBrief) k.require(threadId, "keeper");
        else if (!k.member(threadId)) k.require(threadId, "member");
      } catch (error) { refused("tool.role"); throw error; }
      return readStatus(runtime, threadId, { ...input, memberThreadId: ownBrief ? threadId : reference ? k.resolvePartyMember(threadId, reference).threadId : null });
    },
    () => {}, argumentError,
  );
  register("tavern_pull_request", "Recorded a pull request action",
    "Own PR by id: ready needs a Warden-verified head, close needs a reason, comment posts, reply takes a commentId, resolve takes threadId and resolved. No merge. For other PRs, draft the URL, operation and text; a literal gh or dt command with full URL can be granted once. unsure:true asks the user.",
    pullRequestActionSchema, (input, threadId) => managePullRequest(runtime, threadId, input),
  );
  register(
    "tavern_wrap",
    "Reported the final summary",
    "A quest NEVER concludes itself. Open a never-timed conclude ask: Conclude for a settled map, Close early otherwise. Explain unfinished work; cite fromSteer for chat requests. Use outcome for changes and proof, left for remaining work, next for actions. Don't repeat next. Summarize with results.figures and results.chart. Fix renderer errors with check_ui; without it keep blocks simple, never ask for it. End with the ask directive. Do not write the tale directive or archive anyone before the user answers.",
    limit => z.object({
      boardQuestId: id,
      outcome: limit.prose(z.string().min(1)),
      next: z.array(limit.prose(z.string().trim().min(1))),
      results: taleResultsSchema.optional(),
      left: limit.prose(z.string()),
      reason: limit.prose(z.string().trim().min(1)).optional(),
      unmerged: z.object({ reason: limit.prose(z.string().trim().min(1)) }).strict().optional(),
      fromSteer: id.optional(),
    }).strict(),
    async (input, threadId) => {
      const result = await runtime.proposeWrap(
        threadId,
        input.boardQuestId,
        input.outcome,
        input.left,
        input.next,
        input.results,
        { reason: input.reason, fromSteer: input.fromSteer, unmerged: input.unmerged },
      );
      if (!result.askId)
        return `Retold the returned quest.${result.pendingArchives.length ? ` Archiving ${result.pendingArchives.length} member(s) remains pending and will retry automatically.` : ""} Keep results.figures and results.chart as the short summary. Rich visuals are welcome in the final message: check each renderer block with its check tool when available (for example check_ui), and fix every error before sending. If the check tool is absent, keep the block simple; do not ask the user for it. Your final message is only the tale: lead with the answer, use Markdown lists or tables if useful. Do not repeat the next list; Tavern shows What to do now. Include no notes about your process or tools, and end on its own line:\n::tavern-tale{quest="${input.boardQuestId}"}`;
      if ("hiringKeeper" in result && result.hiringKeeper) return "Summary recorded. The hiring Keeper has the child’s conclusion request. Do not tell the tale or archive the party before it answers.";
      return `Summary recorded. The quest has NOT concluded.\nReport that summary and let the returned Conclude or Close early card carry the decision. Keep results.figures and results.chart as the short summary. Do not say the quest returned, do not archive the party and do not write the tale directive until the user answers the ask. Rich visuals are welcome: check each renderer block with its check tool when available (for example check_ui), and fix every error before sending. Lead with the answer, use Markdown lists or tables if useful, and end on its own line:\n::tavern-ask{id="${result.askId}"}`;
    },
  );
  register(
    "tavern_report",
    "Filed a report",
    "Give a short headline and end your turn. Warden: state result, never a claim of independence; retain limitations. A report does not change waypoint progress; submit work and evidence in journal. Side Keeper: report to lead, cite sourceRouteId for a forwarded steer. wait:{condition,dueAt} sets a reminder.",
    reportInput,
    async (input, threadId, _project, _signal, limit) => {
      const report = k.report(threadId, input, limit);
      const member = k.member(threadId)!;
      if (report.childQuestId) return `Report written to your hiring Keeper.\nReport id: ${report.id}`;
      if (member.rangerCheckpointReportId === report.id)
        return `Report written. End your turn and wait for the Keeper to accept, continue or release you.\nReport id: ${report.id}`;
      let archiveBlocker: string | null = null;
      if (member.errand && member.classId !== "ranger" && report.status === "done") {
        archiveBlocker = await runtime.archiveMember(threadId, report.id);
      }
      const warning = report.status === "done" ? await runtime.uncommittedWarning(threadId) : null;
      return `Report written. End your turn.\nReport id: ${report.id}${archiveBlocker ? `\nArchive pending: ${archiveBlocker} The thread and its allocation stay held. Tavern will retry preservation before cleanup.` : ""}${warning ? `\n${warning}` : ""}`;
    },
    (_input, threadId) => { k.require(threadId, k.member(threadId)?.leadLinkId ? "keeper" : "member"); },
  );
  registerReady(bb, runtime);
}
