import { cliCommand, defineCli, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId } from "../core/ids.ts";
import type { PluginIdentity } from "../plugin-id.ts";
import type { PauseControl } from "./guard/pause.ts";

export function registerPauseCli(bb: BbPluginApi, identity: PluginIdentity, pause: PauseControl) {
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
    summary: "Pause, resume, or check Tavern work",
    commands: {
      pause: command("pause", "Pause work"),
      resume: command("resume", "Resume work (user only)"),
      status: command("status", "Show what is paused and what is still stopping"),
    },
  }));
}
