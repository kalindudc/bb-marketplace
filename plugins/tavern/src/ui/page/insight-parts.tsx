import type { ReactNode } from "react";
import { DAY_MS, type InsightOverview, type InsightView } from "../../core/insights.ts";

const dollars = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
export const money = (value: number | null) => value === null ? "Unknown" : dollars.format(value);
const utc = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const chartDate = (value: string) => utc.format(new Date(value));
const color = (index: number) => `var(--chart-${index + 1}, var(--ansi-${[4, 3, 2, 5, 6][index]}, var(--foreground)))`;
const percent = (share: number) => new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 }).format(share);

export function duration(ms: number | null) {
  if (ms === null) return "Not recorded";
  if (ms < 60_000) return "Under a minute";
  const minutes = Math.round(ms / 60_000);
  const unit = (n: number, name: string) => `${n} ${name}${n === 1 ? "" : "s"}`;
  if (minutes < 60) return unit(minutes, "minute");
  if (minutes < 1440) return [unit(Math.floor(minutes / 60), "hour"), minutes % 60 ? unit(minutes % 60, "minute") : ""].filter(Boolean).join(" ");
  return [unit(Math.floor(minutes / 1440), "day"), Math.floor(minutes % 1440 / 60) ? unit(Math.floor(minutes % 1440 / 60), "hour") : ""].filter(Boolean).join(" ");
}

export function Panel({ title, caption, children }: { title: string; caption: string; children: ReactNode }) {
  return <section className="tv-insight-panel tv-surface-section" aria-label={title}>
    <header><h2>{title}</h2><p className="m">{caption}</p></header>{children}
  </section>;
}

export function Kpi({ label, value, sub }: { label: string; value: ReactNode; sub: string }) {
  return <div className="tv-insight-kpi"><dt>{label}</dt><dd>{value}</dd><div className="m">{sub}</div></div>;
}

function Legend({ parts }: { parts: { label: string; color: string; value?: string }[] }) {
  return <ul className="tv-insight-legend">{parts.map(({ label, color, value }) => <li key={label}>
    <i aria-hidden="true" style={{ background: color }} />{label}{value && <strong>{value}</strong>}
  </li>)}</ul>;
}

export function OpenTimeChart({ time }: { time: InsightOverview["time"] }) {
  const parts = [
    { label: "Working or idle", amount: time.working }, { label: "Waiting on you", amount: time.waiting },
    { label: "Held by the guard", amount: time.held }, { label: "Paused", amount: time.paused },
  ].map((part, i) => ({ ...part, color: color(i) }));
  const total = parts.reduce((sum, part) => sum + part.amount, 0);
  if (!total) return <p className="m">No recorded open quest time in this range.</p>;
  let x = 0;
  return <>
    <svg className="tv-insight-share" viewBox="0 0 1000 14" preserveAspectRatio="none" role="img" aria-label="Recorded quest open time">
      <title>{parts.map(({ label, amount }) => `${label}: ${percent(amount / total)}`).join(", ")}</title>
      {parts.map(({ label, amount, color }) => {
        const width = amount * 1000 / total;
        const start = x;
        x += width;
        return width > 0 ? <rect key={label} x={start} width={width} height={14} fill={color}><title>{label}: {duration(amount)}</title></rect> : null;
      })}
    </svg>
    <Legend parts={parts.map(part => ({ ...part, value: percent(part.amount / total) }))} />
  </>;
}

const W = 460, H = 150, INSET = 44, BODY = H - 34;
const dateTicks = (i: number, size: number) => i === 0 || i === size - 1 || (i > 1 && i < size - 2 && i % Math.ceil(size / 5) === 0);

export function AttentionChart({ weeks }: { weeks: InsightOverview["attention"] }) {
  const modes = [{ key: "card", label: "Tavern card" }, { key: "slack", label: "Slack raven" },
    { key: "thread", label: "Thread reply" }, { key: "other", label: "Place not recorded" }] as const;
  const shown = modes.filter(({ key }) => key !== "other" || weeks.some(week => week.other));
  const total = (row: typeof weeks[number]) => shown.reduce((sum, { key }) => sum + row[key], 0);
  if (!weeks.some(row => row.opened || total(row))) return <p className="m">No asks opened or answered in this range.</p>;
  const top = Math.max(1, ...weeks.map(row => Math.max(row.opened, total(row))));
  const group = (W - INSET) / weeks.length;
  const bar = Math.min(group * 0.33, 23);
  const answers = shown.map((item, i) => ({ ...item, color: color(i) }));
  return <>
    <svg className="tv-insight-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Asks and answers by week">
      <title>Each week shows asks opened and answers by place.</title>
      <line x1={INSET} x2={W} y1={BODY + 8} y2={BODY + 8} />
      {weeks.map((row, i) => {
        const x = INSET + group * (i + 0.5);
        let y = BODY + 8;
        return <g key={row.week}>
          <rect x={x - bar - 1} y={y - row.opened / top * BODY} width={bar} height={row.opened / top * BODY} fill="none" stroke="currentColor">
            <title>Week of {chartDate(row.week)}: {row.opened} opened</title></rect>
          {answers.map(({ key, label, color }) => {
            const height = row[key] / top * BODY;
            y -= height;
            return row[key] ? <rect key={key} x={x + 1} y={y} width={bar} height={height} fill={color}>
              <title>Week of {chartDate(row.week)}: {row[key]} from {label}</title></rect> : null;
          })}
          {dateTicks(i, weeks.length) && <text x={x} y={H - 4} textAnchor="middle">{chartDate(row.week)}</text>}
        </g>;
      })}
      <text x={34} y={16} textAnchor="end">{top}</text><text x={34} y={BODY + 8} textAnchor="end">0</text>
    </svg>
    <Legend parts={[{ label: "Opened", color: "transparent" }, ...answers]} />
  </>;
}

export function SpendChart({ days }: { days: NonNullable<InsightView["spend"]>["days"] }) {
  if (!days.length) return <p className="m">No dated spend is available from the cost source in this range.</p>;
  const top = Math.max(0.01, ...days.map(row => row.usd));
  const at = (day: string) => new Date(day).valueOf();
  const start = at(days[0].day);
  const span = Math.max(DAY_MS, at(days.at(-1)!.day) - start);
  const x = (day: string) => INSET + (W - INSET - 28) * (at(day) - start) / span;
  const y = (cost: number) => 8 + BODY - cost / top * BODY;
  return <svg className="tv-insight-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Recorded spend by day">
    <title>Recorded turn costs by UTC day in US dollars.</title>
    {[0, top].map(value => <g key={value}><line x1={INSET} x2={W} y1={y(value)} y2={y(value)} />
      <text x={INSET - 4} y={y(value) + 4} textAnchor="end">{dollars.format(value)}</text></g>)}
    <polyline points={days.map(({ day, usd }) => `${x(day)},${y(usd)}`).join(" ")} fill="none" stroke={color(0)} strokeWidth={2} />
    {days.map(({ day, usd }, i) => <g key={day}>
      <circle cx={x(day)} cy={y(usd)} r={3} fill={color(0)}><title>{chartDate(day)}: {money(usd)}</title></circle>
      {dateTicks(i, days.length) && <text x={x(day)} y={H - 4} textAnchor="middle">{chartDate(day)}</text>}
    </g>)}
  </svg>;
}

export function InsightTable({ label, columns, rows }: { label: string; columns: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
  return <table className="tv-insight-table" role="table" aria-label={label}>
    <thead role="rowgroup"><tr role="row">{columns.map(column => <th key={column} role="columnheader" scope="col">{column}</th>)}</tr></thead>
    <tbody role="rowgroup">{rows.map(({ key, cells }) => <tr key={key} role="row">
      <th role="rowheader" scope="row">{cells[0]}</th>
      {cells.slice(1).map((cell, i) => <td key={columns[i + 1]} role="cell"><span className="tv-insight-cell-label" aria-hidden="true">{columns[i + 1]}</span>{cell}</td>)}
    </tr>)}</tbody>
  </table>;
}

export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="tv-insight-facts">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
