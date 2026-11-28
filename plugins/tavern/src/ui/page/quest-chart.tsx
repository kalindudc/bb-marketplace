import { useId, useLayoutEffect, useMemo, useRef } from "react";
import type { BoardQuestSummary } from "../../shared/contract";
import { settled } from "../../shared/waypoint";
import { QuestMap, glowVars } from "../kit";
import { shortQuestFrontier } from "../kit/quest-map-layout";
import { PageGlyph } from "./glyphs";
import { usePanelState } from "./panel-state";
import type { OpenQuestTarget } from "./quest-progress";

export function QuestChart({ quest, working, finished, onOpen, onWalked }: {
  quest: BoardQuestSummary; working: BoardQuestSummary["members"]; finished: boolean; onOpen: OpenQuestTarget; onWalked: () => void;
}) {
  const heading = useId();
  const body = useId();
  const chart = useRef<HTMLElement>(null);
  const restoreFocus = useRef(false);
  const [expanded, setExpanded] = usePanelState(finished ? "quest.map.record" : "quest.map.full", false);
  const total = quest.waypoints.length;
  const walked = quest.waypoints.filter(settled).length;
  const open = total - walked;
  const short = shortQuestFrontier(open);
  const canExpand = total > 0 && (finished || !short || walked > 0);
  const full = canExpand && expanded;
  const active = useMemo(() => new Set(working.flatMap(member => member.checkerWaypointId ?? member.waypointId ?? [])), [working]);
  useLayoutEffect(() => {
    if (full || !restoreFocus.current) return;
    restoreFocus.current = false;
    const next = chart.current?.querySelector<HTMLElement>(".next-waypoint .qm-title-button") ?? chart.current?.querySelector<HTMLElement>(".tv-qchart-head button");
    next?.focus();
  }, [full]);
  const toggle = finished ? full ? "Hide quest map" : "Show quest map" : full ? "Back to the frontier" : `Full map · ${total}`;
  return <section ref={chart} className="tv-card tv-qchart glow" style={glowVars(`quest-map:${quest.id}`)} aria-labelledby={heading}>
    <header className="tv-qchart-head">
      <h2 id={heading}><PageGlyph name="map" className="tv-qmark" />Quest map</h2>
      {canExpand && <button type="button" className="btn sm" aria-expanded={full} aria-controls={body} onClick={() => setExpanded(!full)}>
        <PageGlyph name={full ? "fit" : "map"} className="tv-qmark" />{toggle}
      </button>}
    </header>
    <div hidden={finished && canExpand && !full} id={body} className="tv-qchart-body">
      {!finished && !full && !short && walked > 0 && <button type="button" className="lnk-btn act tv-qmilestone" data-tone="good" onClick={onWalked}>
        <PageGlyph name="done" className="tv-qmark" />Walked road folded
      </button>}
      {total === 0 ? <p className="tv-empty" data-empty>No quest map yet.</p> : !finished && !full && !open ? <p className="tv-empty">Every step is settled.</p> : (full || !finished) &&
        <QuestMap quest={quest} mode={finished ? "tale" : "live"} stretch drawn frontier={!full} working={active}
          onOpenAsk={finished ? undefined : id => onOpen("ask", id)} onOpenWaypoint={id => onOpen("waypoint", id)} />}
      {full && <footer className="tv-qchart-foot"><button type="button" className="btn sm" onClick={() => { restoreFocus.current = true; setExpanded(false); }}>
        <PageGlyph name="fit" className="tv-qmark" />{finished ? "Hide quest map" : open > 0 ? "Back to the next step" : "Back to the map header"}
      </button></footer>}
    </div>
  </section>;
}
