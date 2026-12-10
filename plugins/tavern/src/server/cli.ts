import { cliCommand, defineCli, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId } from "../core/ids.ts";
import { autoClose } from "../core/work.ts";
import { usd } from "../core/spend.ts";
import type { Spend } from "./spend.ts";
import { parseCharterText } from "../core/charter.ts";
import { questName } from "../core/quest-name.ts";
import type { Database } from "../store/db.ts";
import { displayName, readQuest } from "../store/quests.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { PauseControl } from "./guard/pause.ts";
import type { Asks } from "./asks.ts";
import type { QuestService } from "./quests.ts";
import type { Home } from "./home.ts";
import type { KeeperReplacement } from "./replace.ts";
import { WORKER_JOBS } from "../core/jobs.ts";
import { placementFor } from "../core/placement.ts";
import { resolvePlacement } from "./placement.ts";
import { journalOrder, progress } from "../core/journal.ts";
import type { JournalStore } from "../store/journal.ts";
import { settingsCommands } from "./settings/cli.ts";
import type { SettingsStore } from "./settings/store.ts";
import type { ForgeService } from "./forges/state.ts";
import type { ForgePoller } from "./forges/poller.ts";
import type { Wakes } from "./wakes.ts";
import type { Ravens } from "./ravens/reader.ts";
import { setupCommands, type Setup } from "./setup.ts";
import type { reviewPrograms } from "./settings/programs.ts";
import { setupHint, setupOffered } from "../core/setup-rpc.ts";
import { firstStartSetupHint } from "../store/setup.ts";
import { createQuestRecord } from "./quest-record.ts";
import { nextWake } from "../store/wakes.ts";

const detailOption = { type: "boolean", description: "Include internal references and full details" } as const;
const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

function dropReason(summary: string) {
  const line = summary.split("\n", 1)[0].replace(/\s+/gu, " ").trim();
  const sentence = sentences.segment(line).containing(0)?.segment.trim() ?? "";
  const clip = sentence.match(/^.{1,96}(?= |$)/u)?.[0];
  return clip === sentence ? sentence : clip ? `${clip}…` : "Reason recorded in Tavern.";
}

export function registerTavernCli(bb: BbPluginApi, db: Database, identity: PluginIdentity, pause: PauseControl, journal: JournalStore,
  quests: QuestService, asks: Asks, replacement: KeeperReplacement, settings: SettingsStore, home: Home,
  ravens: Ravens, forges: ForgeService, wakes: Wakes, forgePoller: ForgePoller, spend: Spend, setup: Setup, review: ReturnType<typeof reviewPrograms>) {
  const record = createQuestRecord(db);
  const format = (text: string) => record.formatter()(text);
  const nameOf = (id: QuestId) => format(displayName(db, id) ?? "the quest");
  const command = (action: "pause" | "resume" | "status", summary: string) => cliCommand({
    summary,
    options: { quest: { type: "string", description: "The quest ID, or omit for all of Tavern" }, detail: detailOption },
    async run({ options: { quest, detail } }, context) {
      if (action === "resume" && context.threadId) {
        throw new PluginCliError("Only you can resume work in Tavern.", { code: "forbidden" });
      }
      if (quest !== undefined && !/^qst_.+$/.test(quest)) {
        throw new PluginCliError("--quest must be a Tavern quest ID.", { code: "invalid_quest" });
      }
      try {
        const result = await pause[action](quest as QuestId | undefined);
        return { exitCode: 0, stdout: [result.label, detail ? result.detail : format(result.detail), ...(detail ? result.stopping : [])].join("\n") };
      } catch (error) {
        if (error instanceof Error && "code" in error && typeof error.code === "string") {
          throw new PluginCliError(error.message, { code: error.code });
        }
        throw error;
      }
    },
  });
  const standings = cliCommand({
    summary: "Show the standing of your quests and outposts",
    options: {
      quest: { type: "string", description: "Show just this quest ID" },
      json: { type: "boolean", description: "Return structured standings" }, detail: detailOption,
    },
    async run({ options: { quest, json, detail } }) {
      if (quest !== undefined && !/^qst_.+$/.test(quest)) {
        throw new PluginCliError("--quest must be a Tavern quest ID.", { code: "invalid_quest" });
      }
      const scope = quest as QuestId | undefined;
      if (json) return { exitCode: 0, stdout: JSON.stringify(await spend.standings(quests.status(scope))) };
      const rows = await spend.standings(quests.standing(scope));
      const lines = rows.map(({ state, quest, keeper, label, paused, closed, openAsks, keeperFailed, spend }) => {
        const end = state === "Dropped" ? record.outcome(quest.questId, true, keeper.name) : undefined;
        const wake = quest.kind === "outpost" && !closed ? nextWake(db, { questId: quest.questId, ownerThreadId: null }) : undefined;
        const next = end?.summary ? (detail ? end.summary : dropReason(end.summary))
          : (closed ? detail && "Read the quest’s outcome in Tavern."
          : openAsks ? "Open Tavern to answer."
          : state === "Keeper archived" || keeperFailed ? "Open Tavern to review the Keeper."
          : paused ? "Resume when you’re ready."
          : wake && wake.kind !== "condition" ? `Next check: ${new Date(wake.nextAt).toLocaleString()}.`
          : quest.kind === "home" ? "Send a goal or open the Home Keeper space."
          : "Open the quest in Tavern for progress.");
        const standing = state === "Done" ? "Completed" : state;
        const line = `${standing}${paused && state !== "Paused" && !closed ? " (paused)" : ""} · ${quest.kind === "outpost" ? "Outpost: " : ""}${format(label)} · Keeper ${format(keeper.name)}${next ? ` · ${next}` : ""}`;
        return detail ? `${line}\n  ${quest.questId} · ${keeper.threadId} · ${spend.line}\n  Goal: ${quest.mandate}` : `${line} · ${spend.line}`;
      });
      const hold = await pause.status(scope, "observe", true);
      if (hold.global || (hold.quest && rows.some(row => !row.closed))) lines.unshift(hold.label, detail ? hold.detail : format(hold.detail), ...(detail ? hold.stopping : []));
      if (!lines.length) lines.push("No Tavern quests yet.");
      if (setupOffered(setup.status().state)) lines.push(setupHint);
      return { exitCode: 0, stdout: lines.join("\n") };
    },
  });
  bb.cli.register(defineCli({
    name: identity.pluginId,
    summary: "Manage Tavern quests, work and settings",
    commands: {
      ...settingsCommands(bb, settings),
      ...setupCommands(bb, setup, settings.read, asks, review),
      ...forges.commandsFor(settings.read),
      "forges status": cliCommand({
        summary: "Show background forge reads, retry times and hourly call counts",
        options: { json: { type: "boolean", description: "Return background reads as JSON" }, detail: detailOption },
        run({ options: { json, detail } }, { threadId }) {
          if (threadId) throw new PluginCliError("Run forge status outside an agent thread.");
          const rows = forgePoller.status();
          if (json || detail) return { exitCode: 0, stdout: JSON.stringify(rows) };
          const lines = rows.map(row => `${format(row.forge)} · ${row.watched} watched · ${row.callsThisHour} requests this hour · ` +
            (row.lastGood ? `Last successful read: ${new Date(row.lastGood).toLocaleString()}.` : "No successful read yet.") +
            (row.lastError ? ` ${format(row.lastError)} ${row.retryAt ? `Next try: ${new Date(row.retryAt).toLocaleString()}.` : ""}` : ""));
          return { exitCode: 0, stdout: lines.join("\n") || "No forge reads are configured." };
        },
      }),
      wakes: cliCommand({
        summary: "List pending Tavern wakes",
        options: {
          quest: { type: "string", description: "Filter by quest ID" },
          offset: { type: "integer", min: 0, max: Number.MAX_SAFE_INTEGER, description: "Continue from nextOffset" },
          json: { type: "boolean", description: "Return wake records as JSON" }, detail: detailOption,
        },
        run({ options: { quest, offset, json, detail } }, { threadId }) {
          if (quest !== undefined && !/^qst_.+$/.test(quest)) throw new PluginCliError("Pass a Tavern quest ID.");
          if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) throw new PluginCliError("Use a nonnegative offset.");
          if (threadId && quest) throw new PluginCliError("Use tavern_wake to list wakes in your quest.", { code: "forbidden" });
          const result = threadId ? wakes.list(threadId, offset) : wakes.page(quest as QuestId | undefined, offset);
          if (json || detail) return { exitCode: 0, stdout: JSON.stringify(result) };
          const lines = result.items.map(wake => `${nameOf(wake.questId)} · ${format(wake.note) || "Scheduled check"} · ` +
            (wake.state === "fired" ? "Waiting for delivery." : wake.kind === "condition" ? "Waiting for its condition."
              : `Next check: ${new Date(wake.nextAt).toLocaleString()}.`));
          if (result.nextOffset !== null) lines.push("More scheduled checks are available.");
          return { exitCode: 0, stdout: lines.join("\n") || "No pending checks." };
        },
      }),
      "wakes cancel": cliCommand({
        summary: "Cancel a pending Tavern wake (user only)",
        positionals: [{ name: "id", description: "Wake ID", required: true }],
        run({ positionals: { id } }, { threadId }) {
          if (threadId) throw new PluginCliError("Only you can cancel another member's wake.", { code: "forbidden" });
          try { wakes.cancelForUser(id); }
          catch (error) { throw new PluginCliError((error as Error).message); }
          return { exitCode: 0, stdout: "Wake cancelled." };
        },
      }),
      "placement check": cliCommand({
        summary: "Preview a worker's placement without spawning",
        options: {
          job: { type: "string", description: "Worker job", required: true },
          project: { type: "string", description: "Project ID", required: true },
          quest: { type: "string", description: "Quest ID for the branch template" },
          name: { type: "string", description: "Worker name for the branch template" },
          base: { type: "string", description: "Placed maker's branch for a Warden" },
          json: { type: "boolean", description: "Return placement as JSON" }, detail: detailOption,
        },
        async run({ options: { job, project, quest, name, base, json, detail } }) {
          const workerJob = WORKER_JOBS.find(candidate => candidate === job);
          if (!workerJob) throw new PluginCliError(`Choose a worker job: ${WORKER_JOBS.join(", ")}.`);
          if (quest && !/^qst_[A-Za-z0-9_-]+$/.test(quest)) throw new PluginCliError("Pass a Tavern quest ID.");
          if (base && workerJob !== "warden") throw new PluginCliError("Only a Warden can start from a placed maker's branch.");
          try {
            const rule = await resolvePlacement(bb, settings.read().placementRules, workerJob, project);
            if (!rule) {
              const message = "No placement rule matched; normal local hiring applies.";
              return { exitCode: 0, stdout: json || detail ? JSON.stringify({ rule: null, message }) : message };
            }
            const primaryHostId = rule.machineProvider ? null : (await bb.sdk.system.config()).primaryHostId;
            const questShortName = quest ? readQuest(db, quest as QuestId)?.shortName : undefined;
            const placement = placementFor(rule, { primaryHostId, questId: quest ?? "qst_preview", questShortName: questShortName ?? "quest",
              name: name ?? workerJob, makerBranch: base });
            return { exitCode: 0, stdout: json || detail ? JSON.stringify(placement, null, 2)
              : `A rule matches ${workerJob} hires. Tavern would ${rule.machineProvider ? "use the configured machine provider" : "use the primary host"}.` };
          } catch (error) {
            throw new PluginCliError(error instanceof Error ? error.message : String(error));
          }
        },
      }),
      home: cliCommand({
        summary: "Show the home Keeper",
        options: { json: { type: "boolean", description: "Return the home status as JSON" }, detail: detailOption },
        async run({ options: { json, detail } }) {
          const row = await home.status();
          return { exitCode: 0, stdout: json ? JSON.stringify(row) : row
            ? `Home Keeper: ${record.formatter()(row.name)}. ${row.failed ? "Keeper unavailable. Open Tavern to start a new Keeper." : "Open the Home Keeper space to send a goal."}` +
              (detail ? `\n${row.threadId} · ${row.questId}` : "")
            : "No home Keeper yet. Start one in Tavern." };
        },
      }),
      "home start": cliCommand({
        summary: "Start the home Keeper in a project (user only)",
        options: { project: { type: "string", description: "Project ID", required: true },
          json: { type: "boolean", description: "Return the new home as JSON" }, detail: detailOption },
        async run({ options: { project, json, detail } }, { threadId }) {
          if (threadId) throw new PluginCliError("Start the home Keeper from outside an agent thread.", { code: "forbidden" });
          const result = await home.start(project);
          return { exitCode: 0, stdout: json ? JSON.stringify(result) : `Started home Keeper ${result.keeper.name}.${detail ? ` ${result.keeper.threadId}` : " Open the Home Keeper space to send a goal."}` };
        },
      }),
      "home replace": cliCommand({
        summary: "Replace the home Keeper (user only)",
        options: { reason: { type: "string", description: "Why the home Keeper is being replaced", required: true }, detail: detailOption },
        async run({ options: { reason, detail } }, { threadId }) {
          if (threadId) throw new PluginCliError("Replace the home Keeper from outside an agent thread.", { code: "forbidden" });
          const keeper = await home.replaceHome(reason);
          return { exitCode: 0, stdout: `${keeper.name} is now the home Keeper.${detail ? ` ${keeper.threadId}` : " Open the Home Keeper space to send a goal."}` };
        },
      }),
      raven: cliCommand({
        summary: "Send an unverified note to the home Keeper",
        positionals: [{ name: "text", description: "Note for the home Keeper", required: true }],
        options: { link: { type: "string", description: "Optional HTTPS context link" }, detail: detailOption },
        async run({ positionals: { text }, options: { link, detail } }, context) {
          try {
            const { id } = await ravens.send({ text, link, threadId: context.threadId ?? undefined }, "CLI");
            return { exitCode: 0, stdout: detail ? `Sent raven ${id}.` : "Tavern accepted your note for the home Keeper. Open Intake to follow it." };
          } catch (error) {
            throw new PluginCliError(error instanceof Error ? error.message : "Tavern could not accept the raven.");
          }
        },
      }),
      ravens: cliCommand({
        summary: "Show the Raven reader’s state",
        options: { json: { type: "boolean", description: "Return the reader state as JSON" } },
        run({ options: { json } }) {
          const state = ravens.status();
          return { exitCode: 0, stdout: json ? JSON.stringify(state) : [
            state.paused ? "Reader paused." : state.enabled ? "Reader enabled." : "Reader off.",
            state.lastGoodRead === null ? "No successful read." : `Last read: ${new Date(state.lastGoodRead).toISOString()}`,
            `${state.itemsToday} messages read today.`, state.lastError && "Tavern could not read or send a raven. Open Settings to check how ravens connect to chat.",
          ].filter(Boolean).join("\n") };
        },
      }),
      start: cliCommand({
        summary: "Start a quest on Pi or adopt an existing Pi thread",
        positionals: [{ name: "goal", description: "The quest goal", required: true }],
        options: {
          project: { type: "string", description: "Project ID for a new Keeper thread" },
          thread: { type: "string", description: "Existing Pi thread ID to adopt, instead of spawning" },
          name: { type: "string", description: "Short quest or outpost name: plain words, at most 32 characters" },
          "auto-close": { type: "string", description: "Optional condition: all-done-when" },
          outpost: { type: "boolean", description: "Start an outpost with standing instructions or a JSON charter" },
          json: { type: "boolean", description: "Return the quest and Keeper as JSON" }, detail: detailOption,
        },
        async run({ positionals: { goal }, options }, context) {
          if (context.threadId) throw new PluginCliError("Start a quest from outside an agent thread.", { code: "forbidden" });
          const name = questName.optional().safeParse(options.name);
          if (!name.success) throw new PluginCliError(name.error.issues[0].message, { code: "invalid_name" });
          const projectId = options.project ?? (options.thread ? undefined : context.projectId);
          if (options.outpost && options.thread) throw new PluginCliError("An outpost needs a new Keeper thread. Omit --thread.");
          if (options.outpost && options["auto-close"]) throw new PluginCliError("An outpost stays open until you retire it. Omit --auto-close.");
          if (options.outpost && !projectId) throw new PluginCliError("Choose a project for the outpost with --project.");
          const charter = options.outpost ? parseCharterText(goal) : undefined;
          const { quest, keeper } = charter
            ? await quests.startManaged({ kind: "outpost", goal: charter.instructions, charter, name: name.data, projectId: projectId! })
            : await quests.start({
              goal, name: name.data, autoClose: autoClose.optional().parse(options["auto-close"]), threadId: options.thread, projectId,
            });
          return { exitCode: 0, stdout: options.json ? JSON.stringify({ quest, keeper })
            : [`Started ${displayName(db, quest.questId) ?? quest.name} with Keeper ${keeper.name}.`,
              options.detail ? `${quest.questId} · ${keeper.threadId}` : "Open the quest in Tavern to follow its progress.",
              ...(firstStartSetupHint(db) ? [setupHint] : [])].join("\n") };
        },
      }),
      retire: cliCommand({
        summary: "Retire an outpost and release its workers (user only)",
        positionals: [{ name: "quest", description: "Outpost ID", required: true }],
        async run({ positionals: { quest } }, { threadId }) {
          if (threadId) throw new PluginCliError("Only you can retire an outpost.", { code: "forbidden" });
          if (!/^qst_.+$/.test(quest)) throw new PluginCliError("Pass a Tavern outpost ID.", { code: "invalid_quest" });
          await quests.retire(quest as QuestId);
          return { exitCode: 0, stdout: `Retired ${nameOf(quest as QuestId)}. Its history stays in Tavern.` };
        },
      }),
      "auto-close": cliCommand({
        summary: "Set a quest's auto-close condition (user only)",
        positionals: [
          { name: "quest", description: "Quest ID", required: true },
          { name: "condition", description: "all-done-when or off", required: true },
        ],
        run({ positionals: { quest, condition } }, { threadId }) {
          if (threadId) throw new PluginCliError("Only the user can set auto-close directly.", { code: "forbidden" });
          if (!/^qst_.+$/.test(quest)) throw new PluginCliError("Pass a Tavern quest ID.", { code: "invalid_quest" });
          const { condition: applied } = quests.configureAutoClose(quest as QuestId, condition === "off" ? null : autoClose.parse(condition), "user setting");
          return { exitCode: 0, stdout: applied ? "Auto-close is on when every done-when item is met." : "Auto-close is off." };
        },
      }),
      replace: cliCommand({
        summary: "Replace the Keeper without losing the quest (user only)",
        positionals: [{ name: "quest", description: "Quest ID", required: true }],
        options: { reason: { type: "string", description: "Why you are replacing the Keeper", required: true }, detail: detailOption },
        async run({ positionals: { quest }, options: { reason, detail } }, context) {
          if (context.threadId) throw new PluginCliError("Replace a Keeper from outside an agent thread.", { code: "forbidden" });
          if (!/^qst_.+$/.test(quest)) throw new PluginCliError("Pass a Tavern quest ID.", { code: "invalid_quest" });
          const keeper = await replacement.replace(quest as QuestId, reason);
          return { exitCode: 0, stdout: `${keeper.name} now holds ${nameOf(quest as QuestId)}.${detail ? ` ${quest} · ${keeper.threadId}` : " Open the quest to follow the handoff."}` };
        },
      }),
      pause: command("pause", "Pause work"),
      resume: command("resume", "Resume work (user only)"),
      status: standings,
      quests: standings,
      "quest cap": cliCommand({
        summary: "Set a quest's spend cap in USD (0 for none; user only)",
        positionals: [
          { name: "quest", description: "The quest ID", required: true },
          { name: "usd", description: "The spend cap in USD", required: true },
        ],
        async run({ positionals: { quest, usd: value } }, { threadId }) {
          if (threadId) throw new PluginCliError("Only you can set a spend cap. Run this outside an agent thread.", { code: "forbidden" });
          if (!/^qst_.+$/.test(quest) || readQuest(db, quest as QuestId)?.state !== "open") {
            throw new PluginCliError("Choose an open Tavern quest.", { code: "invalid_quest" });
          }
          const cap = usd.safeParse(value.trim() ? Number(value) : NaN);
          if (!cap.success) throw new PluginCliError("Enter a non-negative amount in USD (0 means no cap).");
          await spend.setCap(quest as QuestId, cap.data);
          return { exitCode: 0, stdout: cap.data ? `Spend cap for ${nameOf(quest as QuestId)}: $${cap.data}.` : `No spend cap for ${nameOf(quest as QuestId)}.` };
        },
      }),
      asks: cliCommand({
        summary: "List open asks and link to their cards",
        options: { detail: detailOption },
        async run({ options: { detail } }) {
          const rows = asks.list();
          if (!rows.length) return { exitCode: 0, stdout: "No open asks." };
          const base = bb.server.experimental_appUrl ?? bb.server.loopbackBaseUrl;
          const projects = new Map<string, string>();
          const lines: string[] = [];
          for (const [index, { id, version, question, asker, threadId }] of rows.entries()) {
            if (!detail) {
              lines.push(`${index + 1}. ${format(asker)} · ${format(question)} · Open the Common room to answer.`);
              continue;
            }
            if (!projects.has(threadId)) {
              const thread = await bb.sdk.threads.get({ threadId });
              projects.set(threadId, thread.projectId ?? "");
            }
            const projectId = projects.get(threadId);
            const path = projectId ? `/projects/${encodeURIComponent(projectId)}` : "";
            const link = new URL(`${path}/threads/${encodeURIComponent(threadId)}#ask-${id}`, base);
            lines.push(`${asker} · ${question.replace(/\p{Cc}/gu, " ")} · v${version} · ${link}`);
          }
          return { exitCode: 0, stdout: lines.join("\n") };
        },
      }),
      "pause status": command("status", "Show what is paused and what is still stopping"),
      journal: cliCommand({
        summary: "Read a thread's journal",
        options: { thread: { type: "string", description: "Thread ID (defaults to the calling thread)" } },
        async run({ options: { thread } }, context) {
          const threadId = thread ?? context.threadId;
          if (!threadId?.trim() || threadId.length > 128) {
            throw new PluginCliError("Pass --thread with the thread ID.", { code: "invalid_thread" });
          }
          const entries = journal.read(threadId);
          const { done, total, blocked } = progress(entries);
          const lines = journalOrder(entries).map((entry) =>
            `${entry.parent ? "  " : ""}[${entry.id}] ${entry.status}: ${entry.text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")}${entry.owner ? ` (owner: ${entry.owner})` : ""}`
          );
          return { exitCode: 0, stdout: [`${done} of ${total} complete, ${blocked} blocked`, ...lines].join("\n") };
        },
      }),
    },
  }));
}
