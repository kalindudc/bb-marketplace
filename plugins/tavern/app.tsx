import { definePluginApp, useRpc, type PluginRpcClient } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { ravenRpc } from "./src/core/raven-rpc.ts";
import { ASK_DIRECTIVE } from "./src/core/ask.ts";
import { journalRpc } from "./src/server/journal-rpc.ts";
import { homeRpc } from "./src/server/rpc.ts";
import { AskDirectiveCard } from "./src/ui/ask-card.tsx";
import { KeeperBanner, ThreadDecisionBanner } from "./src/ui/thread/ask-pointer.tsx";
import { askTab } from "./src/ui/thread/ask-tab.tsx";
import { registerNewQuest } from "./src/ui/thread/new-quest.ts";
import { ThreadProvenance } from "./src/ui/thread/provenance.tsx";
import { QuestSegment, QuestSegmentDetails, useQuestSegmentVisible } from "./src/ui/thread/quest-segment.tsx";
import { questTab, registerQuestLedgerActions } from "./src/ui/thread/quest-tab.tsx";
import { TavernSettings } from "./src/ui/settings.tsx";
import { JournalTab } from "./src/ui/thread/journal.tsx";
import { JournalCardSection, JournalSegmentSummary, useJournalSegmentVisible } from "./src/ui/thread/journal-segment.tsx";
import { JOURNAL_TAB } from "./src/ui/thread/tabs.ts";
import { registerRows } from "./src/ui/rows.tsx";
import { registerPages } from "./src/ui/page/page.tsx";
import "./src/ui/kit/tavern.css";
import "./src/ui/kit/components.css";

export default definePluginApp((app) => {
  let journalClient: PluginRpcClient<typeof journalRpc> | null = null;
  let homeClient: PluginRpcClient<typeof homeRpc> | null = null;
  let ravenClient: PluginRpcClient<typeof ravenRpc> | null = null;
  let reportRaven: ((status: string) => void) | undefined;
  function JournalClient() {
    const rpc = useRpc<typeof journalRpc>();
    const home = useRpc<typeof homeRpc>();
    const raven = useRpc<typeof ravenRpc>();
    const [status, setStatus] = useState("");
    useEffect(() => { journalClient = rpc; return () => { journalClient = null; }; }, [rpc]);
    useEffect(() => {
      ravenClient = raven;
      reportRaven = setStatus;
      return () => { ravenClient = null; reportRaven = undefined; };
    }, [raven]);
    useEffect(() => { homeClient = home; return () => { homeClient = null; }; }, [home]);
    return status && <div className="tavern-raven-notice">
      <span role="status">{status}</span>
      <button type="button" onClick={() => setStatus("")}>Dismiss</button>
    </div>;
  }

  registerRows(app);
  registerPages(app);
  app.slots.messageDirective({ id: ASK_DIRECTIVE, component: AskDirectiveCard });
  app.slots.experimental_messageMetadata({ id: "tavern-provenance", component: ThreadProvenance });
  app.slots.experimental_tab(askTab);
  app.slots.experimental_tab(questTab);
  registerQuestLedgerActions(app);
  app.slots.experimental_threadContextSegment({
    id: "quest", title: "Tavern quest", group: "2_tavern-journal", order: 0,
    summary: QuestSegment, details: QuestSegmentDetails, useVisible: useQuestSegmentVisible,
  });
  app.composer.customize({ id: "tavern-decisions", scopes: ["thread"], banners: [
    { id: "keeper-state", chrome: "bare", component: KeeperBanner },
    { id: "ask-pointer", chrome: "bare", component: ThreadDecisionBanner },
  ] });
  app.slots.settingsSection({ id: "tavern-settings", title: "Tavern settings", component: TavernSettings });
  app.slots.experimental_appOverlay({ id: "journal-client", component: JournalClient });
  app.commands.register({
    id: "open-journal", title: "Open the journal", defaultShortcut: { key: "l", mod: true, shift: true },
    isAvailable: ctx => ctx.threadId !== null,
    run: ctx => { ctx.experimental_panel.openTab({ tab: JOURNAL_TAB }); },
  });
  app.slots.experimental_tab({ ...JOURNAL_TAB, title: "Journal (checklist)", icon: "tavern/journal", layout: "flush", component: JournalTab });
  app.slots.experimental_threadContextSegment({
    id: "journal", title: "Journal (checklist)", group: "2_tavern-journal",
    summary: JournalSegmentSummary, useVisible: useJournalSegmentVisible,
  });
  app.slots.experimental_threadContextCardSection({
    id: "journal", title: "Journal", group: "1_related", order: 10, component: JournalCardSection,
  });
  app.slots.messageAction({
    id: "add-to-journal", title: "Add to journal (checklist)", icon: "tavern/journal",
    run: ctx => { ctx.experimental_panel.openTab({
      tab: JOURNAL_TAB, params: { text: [...(ctx.selectedText ?? ctx.message.text)].slice(0, 500).join("") },
    }); },
  });
  app.slots.messageAction({
    id: "send-to-tavern", title: "Send to Tavern", icon: "tavern/raven",
    async run({ selectedText, message, threadId }) {
      try {
        if (!ravenClient) throw new Error("Tavern is still loading. Try again.");
        const { id } = await ravenClient.call("raven.send", {
          text: selectedText ?? message.text, threadId, messageSeq: message.experimental_messageSeq,
        });
        reportRaven?.(`Sent raven ${id}.`);
      } catch (error) {
        reportRaven?.(error instanceof Error ? error.message : "Tavern could not accept the raven.");
      }
    },
  });
  app.composer.customize({
    id: "tavern-journal", scopes: ["thread"], sendMenu: [{
      id: "add-journal", label: "Add to journal (checklist)", icon: "tavern/journal",
      description: "Adds this draft to this thread’s own checklist without sending it",
      disabled: composer => !composer.text.trim(),
      run: async ({ composer }) => {
        if (composer.scope.kind !== "thread") return;
        const text = composer.text.trim();
        if ([...text].length > 500) throw new Error("Journal entry descriptions are limited to 500 characters. Shorten the draft first.");
        if (!journalClient) throw new Error("Tavern is still loading. Try again in a moment.");
        await journalClient.call("journal.edit", { threadId: composer.scope.threadId, action: "add", text });
        composer.replace(draft => draft.text.trim() === text ? { ...draft, text: "", mentions: [] } : draft);
      },
    }],
  });
  registerNewQuest(app, goal => {
    if (!homeClient) throw new Error("Tavern is still loading. Try again.");
    return homeClient.call("home.sendGoal", { goal });
  });
});
