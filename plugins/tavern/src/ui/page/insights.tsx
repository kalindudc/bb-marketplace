import { experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useState } from "react";
import { INSIGHT_RANGES, INSIGHT_TABS, insightRange, insightTab, type InsightOverview, type InsightView } from "../../core/insights.ts";
import { LEDGER_PAGE_SIZE } from "../../core/ledger.ts";
import { surfacesRpc } from "../../core/surfaces-rpc.ts";
import { QuestCrest } from "../kit/crest.tsx";
import { Glyph } from "../kit/glyphs.tsx";
import { useViewValue } from "../view-state.ts";
import { AttentionChart, Facts, InsightTable, Kpi, OpenTimeChart, Panel, SpendChart, duration, money } from "./insight-parts.tsx";
import { ReadMore } from "./read-more.tsx";
import { PageLink, questPath } from "./sidebar.tsx";
import "./insights.css";

const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
const moment = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function Segment<Key extends string>({ label, values, value, change }: { label: string; values: Record<Key, string>; value: Key; change(next: Key): void }) {
  return <div className="tv-insight-segment" role="group" aria-label={label}>
    {(Object.keys(values) as Key[]).map(key => <button key={key} type="button" className="btn" aria-pressed={key === value}
      onClick={() => change(key)}>{values[key]}</button>)}
  </div>;
}

function Pages({ label, offset, next, change }: { label: string; offset: number; next: number | null; change(offset: number): void }) {
  if (!offset && next === null) return null;
  return <nav className="tv-inline-actions" aria-label={label}>
    <button type="button" className="btn" disabled={!offset} onClick={() => change(Math.max(0, offset - LEDGER_PAGE_SIZE))}>Previous page</button>
    <button type="button" className="btn" disabled={next === null} onClick={() => { if (next !== null) change(next); }}>Next page</button>
  </nav>;
}

type Paging = Pick<Parameters<typeof Pages>[0], "offset" | "change">;
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

function RecordedWork({ work, range }: { work: NonNullable<InsightOverview["workChain"]>; range: string }) {
  const facts: [string, string][] = [];
  if (work.firstMs !== null) facts.push(["Median time to first verified step", duration(work.firstMs)]);
  if (work.lastMs !== null) facts.push(["Median time to latest verified step", duration(work.lastMs)]);
  if (work.rounds !== null) facts.push(["Median checks to verify a step", number.format(work.rounds)]);
  if (work.reworkRate !== null) facts.push(["Verified after more than one check", percent.format(work.reworkRate)]);
  if (work.costPerStep !== null) facts.push(["Warden cost per verified step", money(work.costPerStep)]);
  if (work.handoffShare !== null) facts.push(["Hires and tells with attached reports", percent.format(work.handoffShare)]);
  if (!facts.length && !work.rejects.length) return null;
  return <Panel title="Work and re-checks" caption={`Recorded work in the last ${range}. Older quests may not have these records.`}>
    {!!facts.length && <Facts rows={facts} />}
    {!!work.rejects.length && <InsightTable label="Warden verdicts by maker job" columns={["Maker job", "Checked", "Rejected", "Reject rate"]}
      rows={work.rejects.map(row => ({ key: row.job, cells: [row.job, row.checked, row.rejected, percent.format(row.rate)] }))} />}
  </Panel>;
}

function Overview({ data, range, paging }: { data: InsightOverview; range: string; paging: Paging }) {
  const { keepers, guard, settingsCards, ravens, outposts, ended } = data;
  const [open, setOpen] = useViewValue("ended-work", false);
  const ends = [data.started && `${data.started} started`, data.dropped && `${data.dropped} dropped`,
    data.retired && `${data.retired} ${data.retired === 1 ? "outpost" : "outposts"} retired`].filter(Boolean).join(" · ");
  const unavailable = [data.closeMs === null && "time to close", data.answerMs === null && "time to answer",
    data.costPerQuest === null && "spend per completed quest"].filter((label): label is string => !!label);
  const measured = Object.values(data.time).some(Boolean) || data.opened > 0 || data.answered > 0;
  return <>
    <dl className="tv-insight-kpis" aria-label={`Highlights in the last ${range}`}>
      <Kpi label="Quests completed" value={number.format(data.completed)} sub={ends} />
      {data.closeMs !== null && <Kpi label="Median time to close" value={duration(data.closeMs)} sub="From the start of a completed quest" />}
      {data.answerMs !== null && <Kpi label="Median time to answer" value={duration(data.answerMs)} sub="From opening an ask to your answer" />}
      {data.costPerQuest !== null && <Kpi label="Spend per completed quest" value={money(data.costPerQuest)} sub="Lifetime spend for quests completed in this range" />}
    </dl>
    {!!unavailable.length && <p className="m">Not available: {unavailable.join(", ")}.</p>}
    {data.ideas.length > 0 && <Panel title="Ideas" caption={`Suggestions from the last ${range}. Nothing changes until you act.`}>
      <ul className="tv-insight-ideas">{data.ideas.map(idea => <li key={idea.id}>
        <Glyph name="seal" /><div><strong>{idea.title}</strong><p className="m">{idea.detail}</p></div>
        <PageLink className="btn" path={idea.path}>{idea.label}</PageLink>
      </li>)}</ul>
    </Panel>}
    {measured && <div className="tv-insight-grid">
      {Object.values(data.time).some(Boolean) && <Panel title="Where quests spend their time" caption={`Shares of recorded open time in the last ${range}. Idle time is included; this does not time model turns.`}>
        <OpenTimeChart time={data.time} />
      </Panel>}
      {Boolean(data.opened || data.answered) && <Panel title="Your attention" caption={`Asks opened and answers you gave, by week, in the last ${range}.`}>
        <AttentionChart weeks={data.attention} />
        {data.withdrawn > 0 && <p className="m">{data.withdrawn} withdrawn before you answered.</p>}
      </Panel>}
    </div>}
    {data.party.length > 0 && <Panel title="The party" caption={`Hires, retained journal steps marked done, and recorded checks of each job’s work in the last ${range}.`}>
      <InsightTable label="Work by job" columns={["Job", "Hires", "Steps done", "Verified checks", "Rejected checks", "Model recorded"]}
        rows={data.party.map(row => ({ key: row.job, cells: [row.job, row.hires, row.done, row.verified, row.rejected, row.models.join(", ") || "Not recorded"] }))} />
    </Panel>}
    {data.workChain && <RecordedWork work={data.workChain} range={range} />}
    {(guard.length > 0 || settingsCards.applied > 0 || settingsCards.declined > 0) &&
      <Panel title="Guardrails" caption={`Recorded command holds and outcomes, and delivered settings card results in the last ${range}. Outcomes can follow earlier holds.`}>
        {guard.length > 0 && <InsightTable label="Command holds" columns={["Command kind", "Held", "Approved", "Declined", "Used", "Expired"]}
          rows={guard.map(row => ({ key: row.label, cells: [row.label, row.held, row.approved, row.declined, row.used, row.expired] }))} />}
        {Boolean(settingsCards.applied || settingsCards.declined) && <Facts rows={[["Settings cards applied", settingsCards.applied], ["Settings cards declined", settingsCards.declined]]} />}
      </Panel>}
    <div className="tv-insight-grid">
      {Boolean(keepers.failed || keepers.replaced) && <Panel title="Keeper reliability" caption={`Recorded failures and handoffs in the last ${range}. A handoff can be planned.`}>
        <Facts rows={[["Errors", keepers.failed], ["Keeper changes", keepers.replaced]]} />
      </Panel>}
      {Boolean(ravens.received || ravens.sent || ravens.failed || ravens.unconfirmed || ravens.routeMs !== null) && <Panel title="Ravens" caption={`Intake and recorded reply deliveries in the last ${range}. Intake shows where ravens stand now.`}>
        <Facts rows={[["Received", ravens.received], ["Routed to existing work", ravens.routed], ["Started a quest", ravens.started],
          ["Set aside", ravens.aside], ["Waiting", ravens.waiting], ["Median from receipt to routing", duration(ravens.routeMs)],
          ["Replies sent", ravens.sent], ["Replies failed", ravens.failed], ...(ravens.unconfirmed ? [["Delivery not confirmed", ravens.unconfirmed] as [string, number]] : [])]} />
      </Panel>}
      {Object.values(outposts).some(Boolean) && <Panel title="Outposts" caption={`Model checks, scripted probes, scheduled checks, and reports recorded in the last ${range}.`}>
        <Facts rows={[["Model checks", outposts.rounds], ["Probe runs", outposts.probes], ["Probe status changes", outposts.changed],
          ["Scheduled checks started", outposts.wakes], ["Reports with findings", outposts.findings]]} />
      </Panel>}
    </div>
    {(ended.rows.length > 0 || paging.offset > 0) && <Panel title="Cost and time per quest"
      caption={`Work that ended in the last ${range}, newest first. Spend covers the whole quest.`} fold={{ open, setOpen }}>
      {ended.rows.length ? <InsightTable label="Ended work" columns={["Quest or outpost", "Ending", "Ended", "Elapsed", "Spend"]}
        rows={ended.rows.map(row => ({ key: row.questId, cells: [
          <PageLink path={questPath(row.questId)} className="tv-crest-label"><QuestCrest questId={row.questId} kind={row.kind} size={16} />{row.name}</PageLink>,
          row.ending === "Done" ? "Completed" : row.ending, date.format(row.at), duration(row.durationMs), money(row.usd),
        ] }))} /> : <p className="m">No more ended work on this page.</p>}
      <Pages label="Ended work pages" {...paging} next={ended.next} />
    </Panel>}
  </>;
}

function Spend({ data, range, paging }: { data: NonNullable<InsightView["spend"]>; range: string; paging: Paging }) {
  const { quests, days, jobs, models, partial } = data;
  const [open, setOpen] = useViewValue("unmeasured-spend", false);
  const nothingMeasured = paging.offset === 0 && quests.next === null && quests.rows.length > 0 && quests.rows.every(row => row.usd === null && !row.cap);
  return <>
    <Panel title="Spend by day" caption={`Recorded model turns in the last ${range}, by UTC day and in US dollars.`}>
      {partial && <p className="m">Some recorded costs are missing. The daily, job and model totals may be incomplete.</p>}
      <SpendChart days={days} />
    </Panel>
    <Panel title="Spend by quest" caption={`Lifetime spend and current caps for quests and outposts in the last ${range}.`}
      fold={nothingMeasured ? { open, setOpen, note: "No spend or caps recorded for these quests." } : undefined}>
      {quests.rows.length ? <InsightTable label="Quest spend and caps" columns={["Quest or outpost", "Spend", "Cap"]}
        rows={quests.rows.map(row => ({ key: row.questId, cells: [<PageLink path={questPath(row.questId)}>{row.name}</PageLink>,
          money(row.usd), row.cap ? money(row.cap) : "No cap"] }))} /> : <p className="m">No quest spend to show on this page.</p>}
      <Pages label="Quest spend pages" {...paging} next={quests.next} />
    </Panel>
    <div className="tv-insight-grid">{([["Spend by job", "Job", jobs], ["Spend by model", "Model", models]] as const).map(([title, column, rows]) =>
      rows.length > 0 && <Panel key={title} title={title} caption={`Recorded model turn costs in the last ${range}.`}>
        <InsightTable label={title} columns={[column, "Spend"]} rows={rows.map(row => ({ key: row.name, cells: [row.name, money(row.usd)] }))} />
      </Panel>)}</div>
  </>;
}

function Activity({ data, range, paging }: { data: NonNullable<InsightView["activity"]>; range: string; paging: Paging }) {
  return <Panel title="Automatic activity" caption={`What Tavern did by itself in the last ${range}, newest first.`}>
    {data.rows.length ? <ol className="tv-insight-activity">{data.rows.map(row => <li key={row.key}>
      <div className="tv-insight-event-title"><strong>{row.label}</strong><time className="m" dateTime={new Date(row.at).toISOString()}>{moment.format(row.at)}</time></div>
      {row.questId && <PageLink path={questPath(row.questId)}>{row.title}</PageLink>}
      {row.text && <ReadMore text={row.text} label={row.title ? `${row.label} for ${row.title}` : row.label} viewKey={`activity:${row.key}`} />}
    </li>)}</ol> : <p className="m">No automatic actions were recorded in this range.</p>}
    <Pages label="Activity pages" {...paging} next={data.next} />
  </Panel>;
}

const ranges = { "7d": "7d", "30d": "30d", "90d": "90d" } as const;
export function InsightsPage() {
  const [savedRange, setRange] = useViewValue("range", "30d" as keyof typeof INSIGHT_RANGES);
  const [savedTab, setTab] = useViewValue("tab", "overview" as keyof typeof INSIGHT_TABS);
  const [offset, change] = useState(0);
  const range = insightRange.safeParse(savedRange).data ?? "30d";
  const tab = insightTab.safeParse(savedTab).data ?? "overview";
  const { data, error, refetch } = experimental_useRpcQuery({ contract: surfacesRpc, method: "insights", input: { range, tab, offset } });
  const paging = { offset, change };
  const period = `${INSIGHT_RANGES[range]} days`;
  return <div className="tv-insights">
    <header className="tv-surface-heading">
      <div className="tv-title-row"><h1>Insights</h1><div className="tv-title-actions">
        <Segment label="Insights tabs" values={INSIGHT_TABS} value={tab} change={value => { setTab(value); change(0); }} />
        <Segment label="Range" values={ranges} value={range} change={value => { setRange(value); change(0); }} />
      </div></div>
      {data?.collectingSince != null && data.collectingSince > data.from &&
        <p className="m">Records start on <time dateTime={new Date(data.collectingSince).toISOString()}>{date.format(data.collectingSince)}</time>.</p>}
    </header>
    {error && <div className="tv-inline-actions" role="alert">Tavern could not load Insights. <button type="button" className="btn" onClick={() => refetch()}>Retry</button></div>}
    {!error && !data && <p className="m" role="status">Loading Insights…</p>}
    {data?.collectingSince === null && <p className="m">Tavern has not recorded any activity yet.</p>}
    {data?.overview && <Overview data={data.overview} range={period} paging={paging} />}
    {data?.spend && <Spend data={data.spend} range={period} paging={paging} />}
    {data?.activity && <Activity data={data.activity} range={period} paging={paging} />}
  </div>;
}
