import { definePluginApp, experimental_useRpcQuery, useBbNavigate, useRpc, type PluginRpcClient } from "@get-bb/plugin-sdk/app";
import { useEffect, useState } from "react";
import { ravenRpc } from "./src/core/raven-rpc.ts";
import { ASK_DIRECTIVE } from "./src/core/ask.ts";
import { journalRpc } from "./src/server/journal-rpc.ts";
import { homeRpc, pauseRpc } from "./src/server/rpc.ts";
import { surfacesRpc, type NeedsView } from "./src/core/surfaces-rpc.ts";
import { AskDirectiveCard } from "./src/ui/ask-card.tsx";
import { registerDecisionBanners } from "./src/ui/thread/ask-pointer.tsx";
import { askTab } from "./src/ui/thread/ask-tab.tsx";
import { registerNewQuest } from "./src/ui/thread/new-quest.ts";
import { registerQuestSwitch } from "./src/ui/thread/new-quest-view.tsx";
import { TavernHomepage } from "./src/ui/page/homepage.tsx";
import { ThreadProvenance } from "./src/ui/thread/provenance.tsx";
import { QuestSegment, QuestSegmentDetails, useQuestSegmentVisible } from "./src/ui/thread/quest-segment.tsx";
import { questTab, registerQuestLedgerActions } from "./src/ui/thread/quest-tab.tsx";
import { TavernSettings } from "./src/ui/settings.tsx";
import { JournalTab } from "./src/ui/thread/journal.tsx";
import { JournalCardSection, JournalSegmentSummary, useJournalSegmentVisible } from "./src/ui/thread/journal-segment.tsx";
import { JOURNAL_TAB } from "./src/ui/thread/tabs.ts";
import { registerRows } from "./src/ui/rows.tsx";
import { registerPages } from "./src/ui/page/page.tsx";
import { PalettePicker, registerPalette, type PaletteAction } from "./src/ui/page/palette.tsx";
import { PANEL_PATH } from "./src/ui/page/sidebar.tsx";
import { motion } from "./src/ui/kit/motion.ts";
import { TavernHeraldry } from "./src/ui/kit/heraldry.tsx";
import { iconSheen } from "./src/ui/kit/icon-motion.ts";
import "./src/ui/kit/tavern.css";
import "./src/ui/kit/components.css";

export default definePluginApp((app) => {
  let journalClient: PluginRpcClient<typeof journalRpc> | null = null;
  let homeClient: PluginRpcClient<typeof homeRpc> | null = null;
  let ravenClient: PluginRpcClient<typeof ravenRpc> | null = null;
  let reportNotice: ((status: string) => void) | undefined;
  let needs: NeedsView | undefined;
  let runPageCommand: ((command: "pause.pause" | "pause.resume" | PaletteAction) => Promise<void>) | undefined;
  function JournalClient() {
    const rpc = useRpc<typeof journalRpc>();
    const home = useRpc<typeof homeRpc>();
    const raven = useRpc<typeof ravenRpc>();
    const pause = useRpc<typeof pauseRpc>();
    const surfaces = useRpc<typeof surfacesRpc>();
    const navigate = useBbNavigate();
    const query = experimental_useRpcQuery({ contract: surfacesRpc, method: "needs.list", input: {} });
    const [status, setStatus] = useState("");
    const [picker, setPicker] = useState<"quest" | "keeper" | null>(null);
    useEffect(() => { journalClient = rpc; return () => { journalClient = null; }; }, [rpc]);
    useEffect(() => {
      ravenClient = raven;
      reportNotice = setStatus;
      return () => { ravenClient = null; reportNotice = undefined; };
    }, [raven]);
    useEffect(() => { homeClient = home; return () => { homeClient = null; }; }, [home]);
    useEffect(() => {
      needs = query.error ? undefined : query.data;
      return () => { needs = undefined; };
    }, [query.data, query.error]);
    useEffect(() => {
      runPageCommand = async command => {
        setStatus("");
        try {
          if (command === "next-ask") {
            const { queue } = await surfaces.call("needs.list", {});
            const next = queue[0];
            if (next) navigate.toPluginPanel(PANEL_PATH, { subPath: `needs/ask/${next.item.id}` });
            else setStatus("No asks need you.");
          } else if (command === "quest" || command === "keeper") {
            setPicker(command);
          } else if (command === "open-room" || command === "open-home" || command === "open-insights") {
            navigate.toPluginPanel(PANEL_PATH, { subPath: command.slice("open-".length) });
          } else {
            const result = await pause.call(command, {});
            if (command === "pause.resume") setStatus(result.detail);
          }
        } catch (error) {
          setStatus(error instanceof Error ? error.message : "Tavern could not run this command.");
        }
      };
      return () => { runPageCommand = undefined; };
    }, [navigate, pause, surfaces]);
    return <>
      {status && <div className="tavern tavern-raven-notice">
        <span role="status">{status}</span>
        <button type="button" className="btn" onClick={() => setStatus("")}>Dismiss</button>
      </div>}
      {picker && <PalettePicker key={picker} picker={picker} view={query.error ? undefined : query.data} close={() => setPicker(null)} />}
    </>;
  }

  app.contentScripts?.register({ id: "tavern-motion", mount: () => {
    const stop = motion.activate(document);
    const stopSheen = iconSheen.activate(document);
    return () => { stopSheen(); stop(); };
  } });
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
  registerDecisionBanners(app);
  app.slots.settingsSection({ id: "tavern-settings", title: "Tavern settings", component: () => <TavernSettings /> });
  app.slots.experimental_appOverlay({ id: "journal-client", component: JournalClient });
  app.slots.experimental_appOverlay({ id: "tavern-heraldry", component: TavernHeraldry });
  for (const [id, title, method] of [
    ["pause-all", "Tavern: Pause all", "pause.pause"],
    ["resume-all", "Tavern: Resume all", "pause.resume"],
  ] as const) {
    app.commands.register({ id, title, isAvailable: () => !!runPageCommand, run: () => runPageCommand?.(method) });
  }
  registerPalette(app, () => needs, command => runPageCommand?.(command), () => !!runPageCommand);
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
        reportNotice?.(`Sent raven ${id}.`);
      } catch (error) {
        reportNotice?.(error instanceof Error ? error.message : "Tavern could not accept the raven.");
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
  const sendHome = registerNewQuest(app, (goal, expectedThreadId) => {
    if (!homeClient) throw new Error("Tavern is still loading. Try again.");
    return homeClient.call("home.sendGoal", { goal, ...(expectedThreadId ? { expectedThreadId } : {}) });
  });
  registerQuestSwitch(app, sendHome);
  app.slots.homepageSection({ id: "tavern", title: "Tavern", component: TavernHomepage });
});
