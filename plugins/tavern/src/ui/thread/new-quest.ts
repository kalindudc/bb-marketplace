import type { ComposerDraftSnapshot, ComposerMention, PluginAppBuilder, PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { draftChoice, draftGoal, draftItem, QUEST_DRAFT_LABEL, QUEST_DRAFT_PROVIDER, type DraftChoice } from "../../core/quest-draft.ts";

type TavernPill = Extract<ComposerMention, { kind: "plugin" }>;
const isPill = (mention: ComposerMention): mention is TavernPill =>
  mention.kind === "plugin" && mention.pluginId === "tavern" && mention.provider === QUEST_DRAFT_PROVIDER;

export function questDraft(draft: ComposerDraftSnapshot) {
  const pills = draft.mentions.filter(isPill);
  const first = pills.find(mention => draftChoice(`${mention.provider}:${mention.id}`));
  return {
    choice: first && draftChoice(`${first.provider}:${first.id}`),
    goal: draftGoal(draft.text, pills),
    textOnly: draft.attachments.length === 0 && pills.length === draft.mentions.length,
  };
}

export function changeQuestDraft(composer: PluginComposerApi, choice?: DraftChoice) {
  composer.replace(current => {
    let { text } = current;
    let mentions = [...current.mentions];
    const first = mentions.find(isPill);
    if (!first) {
      if (!choice) return current;
      const token = `@${QUEST_DRAFT_LABEL}`;
      const prefix = text ? `${token} ` : token;
      return {
        text: prefix + text,
        mentions: [{ kind: "plugin", pluginId: "tavern", provider: QUEST_DRAFT_PROVIDER, id: draftItem(choice),
          label: QUEST_DRAFT_LABEL, from: 0, to: token.length },
        ...mentions.map(mention => ({ ...mention, from: mention.from + prefix.length, to: mention.to + prefix.length }))],
      };
    }
    for (const pill of mentions.filter(isPill).sort((a, b) => b.from - a.from)) {
      if (pill === first && choice) {
        mentions = mentions.map(mention => mention === pill ? { ...pill, id: draftItem(choice) } : mention);
        continue;
      }
      const to = pill.from === 0 && text[pill.to] === " " ? pill.to + 1 : pill.to;
      text = text.slice(0, pill.from) + text.slice(to);
      mentions = mentions.filter(mention => mention !== pill).map(mention =>
        mention.from < to ? mention : { ...mention, from: mention.from - (to - pill.from), to: mention.to - (to - pill.from) });
    }
    return { text, mentions };
  });
}

export function armQuest(composer: PluginComposerApi) {
  if (composer.scope.kind !== "new-thread" || questDraft(composer.draft).choice) return;
  changeQuestDraft(composer, { mode: "quest", seed: crypto.getRandomValues(new Uint32Array(1))[0] });
  composer.focus();
}

export function toggleNewQuest(composer: PluginComposerApi) {
  if (composer.scope.kind !== "new-thread") return;
  if (questDraft(composer.draft).choice) changeQuestDraft(composer);
  else armQuest(composer);
}

function requireGoal(composer: PluginComposerApi) {
  const { goal } = questDraft(composer.draft);
  if (!goal) throw new Error("Write a goal first.");
  return goal;
}

export type SendHome = (goal: string, expectedThreadId?: string) => Promise<unknown>;

export function registerNewQuest(app: PluginAppBuilder, sendHome: SendHome) {
  let sendingHome = false;
  const sendDraftHome = async (composer: PluginComposerApi, expectedThreadId?: string) => {
    if (sendingHome) throw new Error("This goal is already being sent.");
    const goal = requireGoal(composer);
    const draft = composer.draft;
    const { choice, textOnly } = questDraft(draft);
    if (expectedThreadId && choice?.mode !== "home") throw new Error("Choose the home Keeper in the preview before sending.");
    if (!textOnly) {
      throw new Error("This action sends text only. Open the home Keeper's thread to send attachments or mentions.");
    }
    sendingHome = true;
    try {
      await (expectedThreadId ? sendHome(goal, expectedThreadId) : sendHome(goal));
      composer.replace(current => current.text === draft.text && current.mentions.length === draft.mentions.length &&
        current.mentions.every((mention, i) => isPill(mention) && isPill(draft.mentions[i]) && mention.id === draft.mentions[i].id) &&
        !current.attachments.length ? { text: "", mentions: [] } : current);
    } finally {
      sendingHome = false;
    }
  };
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
        run: ({ composer }) => sendDraftHome(composer),
      },
    ],
  });
  return sendDraftHome;
}
