import { definePluginApp, useRpc, type PluginRpcClient } from "@get-bb/plugin-sdk/app";
import { useEffect } from "react";
import { ASK_DIRECTIVE } from "./src/core/ask.ts";
import { journalRpc } from "./src/server/journal-rpc.ts";
import { AskDirectiveCard, HeldAskCard } from "./src/ui/ask-card.tsx";
import { ThreadSettingsAsks } from "./src/ui/settings-card.tsx";
import { TavernSettings } from "./src/ui/settings.tsx";
import { JournalTab } from "./src/ui/thread/journal.tsx";
import { JournalCardSection, JournalSegmentSummary, useJournalSegmentVisible } from "./src/ui/thread/journal-segment.tsx";
import { JOURNAL_TAB } from "./src/ui/thread/tabs.ts";
import "./src/ui/kit/tavern.css";
import "./src/ui/kit/components.css";

export default definePluginApp((app) => {
  let journalClient: PluginRpcClient<typeof journalRpc> | null = null;
  function JournalClient() {
    const rpc = useRpc<typeof journalRpc>();
    useEffect(() => { journalClient = rpc; return () => { journalClient = null; }; }, [rpc]);
    return null;
  }

  app.slots.messageDirective({ id: ASK_DIRECTIVE, component: AskDirectiveCard });
  app.slots.experimental_threadHeaderRow({ id: "held-act", component: HeldAskCard });
  app.slots.experimental_threadHeaderRow({ id: "settings-confirmation", component: ThreadSettingsAsks });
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
});
