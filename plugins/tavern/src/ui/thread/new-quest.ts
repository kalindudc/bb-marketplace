import type { PluginAppBuilder, PluginComposerApi } from "@get-bb/plugin-sdk/app";

function requireGoal(composer: PluginComposerApi) {
  const goal = composer.text.trim();
  if (!goal) throw new Error("Write a goal first.");
  return goal;
}

export function registerNewQuest(app: PluginAppBuilder, sendHome: (goal: string) => Promise<unknown>) {
  let sendingHome = false;
  app.composer.customize({
    id: "tavern-new-thread", scopes: ["new-thread"], sendMenu: [
      {
        id: "start-quest", label: "Start as a Tavern quest", icon: "tavern/board-quest",
        description: "Make this thread the Keeper of a new quest",
        async run({ composer }) {
          const projectId = composer.selection?.projectId;
          if (!projectId || projectId === "proj_personal") throw new Error("Pick a project first.");
          requireGoal(composer);
          if (composer.selection?.providerId !== "pi") {
            const selection = await composer.setSelection({ providerId: "pi" }).catch(() => null);
            if (selection?.providerId !== "pi") throw new Error("Tavern couldn't switch to Pi. Select Pi to start the quest.");
            if (selection.projectId !== projectId) throw new Error("The project changed. Check the selection and try again.");
            requireGoal(composer);
          }
          await composer.submit({ experimental_data: { action: "start-quest" } });
        },
      },
      {
        id: "send-home", label: "Send to the home Keeper", icon: "tavern/home-keeper",
        description: "Send this goal to home instead of starting a new thread",
        async run({ composer }) {
          if (sendingHome) throw new Error("This goal is already being sent.");
          const goal = requireGoal(composer);
          const draft = composer.draft;
          if (draft.attachments.length || draft.mentions.length) {
            throw new Error("This action sends text only. Open the home Keeper's thread to send attachments or mentions.");
          }
          sendingHome = true;
          try {
            await sendHome(goal);
            composer.replace(current => current.text === draft.text && !current.mentions.length && !current.attachments.length
              ? { text: "", mentions: [] } : current);
          } finally {
            sendingHome = false;
          }
        },
      },
    ],
  });
}
