import { experimental_useAppPanel, useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useId, useRef, useState } from "react";
import type { ThreadContext } from "../../core/thread-rpc.ts";
import { ExpandsMark } from "../kit/glyphs.tsx";
import { PANEL_PATH, questPath } from "../page/sidebar.tsx";
import { OpenAsksContent, WidgetMarks, WidgetProgress, WidgetState, askWords, useOpenAsks, widgetLabel, widgetNames } from "./quest-segment.tsx";
import { StatusLine } from "../status-line.tsx";
import { QUEST_TAB } from "./tabs.ts";

export function QuestRow({ context, threadId, hide, busy }: {
  context: ThreadContext; threadId: string; hide: () => void; busy: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  const asks = useOpenAsks(context, threadId);
  const { name, full, report } = widgetNames(context);
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const label = widgetLabel(context, 0, "Show quest ledger");
  return <section className="tavern tv-quest-row" aria-label="Tavern quest">
    <div className="tv-row-line">
      <button type="button" className="tv-row-main" aria-label={label} title={label} onClick={() => {
        if (!panel.openTab({ tab: QUEST_TAB })) navigate.toPluginPanel(PANEL_PATH, { subPath: context.kind === "home" ? "home" : questPath(context.questId) });
      }}>
        <WidgetMarks context={context} askCount={asks.count} threadId={threadId} />
        <span className="tv-thread-name" title={full}>{name}</span>
        {report && <span className="tv-widget-report">{report}</span>}
        <WidgetState context={context} askCount={asks.count} showWords />
        <WidgetProgress context={context} askCount={asks.count} />
      </button>
      {(asks.count > 0 || expanded || asks.decisions.error) && <button ref={toggle} type="button" className="tv-row-asks"
        aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className="tv-widget-asks" aria-hidden="true">◆</span>
        {asks.count > 0 ? askWords(asks.count) : "Asks"}<ExpandsMark open={expanded} />
      </button>}
      <button type="button" className="tv-row-dismiss" onClick={hide} disabled={busy} aria-label="Hide Tavern row" title="Hide Tavern row (⌥⌘T)">
        <span aria-hidden="true">×</span>
      </button>
    </div>
    <StatusLine update={context.update} announce scope={threadId} />
    <div id={id} className="tv-row-body" hidden={!expanded}>
      {expanded && <>
        <OpenAsksContent context={context} asks={asks} composerThread={threadId} />
        <button type="button" className="btn tv-row-fold" onClick={() => { toggle.current?.focus(); setExpanded(false); }}>Fold asks</button>
      </>}
    </div>
  </section>;
}
