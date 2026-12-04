import { cliCommand, defineCli, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId } from "../core/ids.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { PauseControl } from "./guard/pause.ts";
import { journalOrder, progress } from "../core/journal.ts";
import type { JournalStore } from "../store/journal.ts";

export function registerTavernCli(bb: BbPluginApi, identity: PluginIdentity, pause: PauseControl, journal: JournalStore) {
  const command = (action: "pause" | "resume" | "status", summary: string) => cliCommand({
    summary,
    options: { quest: { type: "string", description: "The quest ID, or omit for all of Tavern" } },
    async run({ options: { quest } }, context) {
      if (action === "resume" && context.threadId) {
        throw new PluginCliError("Only you can resume work in Tavern.", { code: "forbidden" });
      }
      if (quest !== undefined && !/^qst_.+$/.test(quest)) {
        throw new PluginCliError("--quest must be a Tavern quest ID.", { code: "invalid_quest" });
      }
      try {
        const result = await pause[action](quest as QuestId | undefined);
        return { exitCode: 0, stdout: [result.label, result.detail, ...result.stopping].join("\n") };
      } catch (error) {
        if (error instanceof Error && "code" in error && typeof error.code === "string") {
          throw new PluginCliError(error.message, { code: error.code });
        }
        throw error;
      }
    },
  });
  bb.cli.register(defineCli({
    name: identity.pluginId,
    summary: "Read the journal or manage Tavern work",
    commands: {
      pause: command("pause", "Pause work"),
      resume: command("resume", "Resume work (user only)"),
      status: command("status", "Show what is paused and what is still stopping"),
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
