import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { DAY_MS, type InsightOverview, type InsightView } from "../../core/insights.ts";

const dollars = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
const chartDollars = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" });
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
    <svg className="tv-insight-share" viewBox="0 0 1000 14" preserveAspectRatio="none" role="img"
      aria-label={`Recorded quest open time: ${parts.map(({ label, amount }) => `${label}: ${percent(amount / total)}`).join(", ")}`}>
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

const HEIGHT = 150, TOP = 12, BASELINE = 124, BODY = BASELINE - TOP;

export function chartInset(labels: string[], measure: (label: string) => number) {
  return Math.ceil(Math.max(...labels.map(measure))) + 12;
}

function TimeChart({ top, zero, dates, offsets, label, children }: {
  top: string; zero: string; dates: string[]; offsets?: number[]; label: string;
  children: (positions: number[], step: number) => ReactNode;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [frame, setFrame] = useState({ width: 460, inset: 48, dateWidth: 44 });
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const canvas = document.createElement("canvas").getContext("2d");
    const measure = () => {
      const { fontWeight, fontSize, fontFamily } = getComputedStyle(svg);
      if (canvas) canvas.font = `${fontWeight} ${fontSize} ${fontFamily}`;
      const textWidth = (text: string) => canvas ? canvas.measureText(text).width : text.length * 12;
      const width = svg.clientWidth, inset = chartInset([top, zero], textWidth);
      const dateWidth = Math.ceil(Math.max(...dates.map(textWidth)));
      setFrame(previous => previous.width === width && previous.inset === inset && previous.dateWidth === dateWidth
        ? previous : { width, inset, dateWidth });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(svg);
    document.fonts.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener("loadingdone", measure);
    };
  }, [top, zero, dates]);

  const { width, inset, dateWidth } = frame;
  const count = dates.length;
  const sparse = count < 3;
  const right = Math.max(inset, Math.min(width - 2, sparse ? inset + count * (dateWidth + 20) : width));
  const step = (right - inset) / (sparse ? count : (offsets?.[count - 1] ?? count - 1) + 1);
  const positions = dates.map((_, i) => inset + step * ((sparse ? i : offsets?.[i] ?? i) + 0.5));
  const pad = dateWidth / 2 + 2;
  const labelX = (x: number) => Math.min(width - pad, Math.max(pad, x));
  const gap = dateWidth + 8;
  const last = count - 1, end = labelX(positions[last]);
  let previous = -Infinity;

  // Without a viewBox, chart coordinates stay in CSS pixels even while the container resizes.
  return <svg ref={ref} className="tv-insight-chart" height={HEIGHT} role="img" aria-label={label}>
    {([[top, TOP], [zero, BASELINE]] as const).map(([text, y]) => <g key={y}>
      <line x1={inset} x2={right} y1={y} y2={y} />
      <text x={inset - 8} y={y + 4} textAnchor="end">{text}</text>
    </g>)}
    {children(positions, step)}
    {dates.map((date, i) => {
      const x = labelX(positions[i]);
      if (x - previous < gap) return null;
      if (i > 0 && i < last && (i % Math.ceil(count / 5) !== 0 || end - x < gap)) return null;
      previous = x;
      return <text key={i} x={x} y={HEIGHT - 5} textAnchor="middle">{date}</text>;
    })}
  </svg>;
}

const askCounts = (opened: number, answered: number) => `${opened} opened, ${answered} answered`;

export function AttentionChart({ weeks }: { weeks: InsightOverview["attention"] }) {
  const modes = [{ key: "card", label: "Tavern card" }, { key: "slack", label: "Slack raven" },
    { key: "thread", label: "Thread reply" }, { key: "other", label: "Place not recorded" }] as const;
  const rows = weeks.map(row => ({ ...row, answered: row.card + row.slack + row.thread + row.other, date: chartDate(row.week) }));
  const active = rows.filter(row => row.opened || row.answered);
  if (!active.length) return <p className="m">No asks opened or answered in this range.</p>;
  const top = Math.max(...active.map(row => Math.max(row.opened, row.answered)));
  const totals = askCounts(active.reduce((sum, row) => sum + row.opened, 0), active.reduce((sum, row) => sum + row.answered, 0));
  const answers = modes.filter(({ key }) => key !== "other" || weeks.some(week => week.other)).map((item, i) => ({ ...item, color: color(i) }));
  return <>
    {active.length < 3 && <p>{active.map(row => `Week of ${row.date}: ${askCounts(row.opened, row.answered)}`).join(" · ")}</p>}
    <TimeChart top={String(top)} zero="0" dates={rows.map(row => row.date)} label={`Asks and answers by week: ${totals}`}>
      {(positions, step) => {
        const bar = Math.min(step * 0.33, 23);
        const gap = Math.min(1, step * 0.1);
        return rows.map((row, i) => {
          const x = positions[i];
          const opened = row.opened / top * BODY;
          let y = BASELINE;
          return <g key={row.week}>
            {opened > 0 && <rect x={x - bar - gap} y={BASELINE - opened} width={bar} height={opened} fill="none" stroke="currentColor">
              <title>Week of {row.date}: {row.opened} opened</title></rect>}
            {answers.map(({ key, label, color }) => {
              const height = row[key] / top * BODY;
              y -= height;
              return row[key] ? <rect key={key} x={x + gap} y={y} width={bar} height={height} fill={color}>
                <title>Week of {row.date}: {row[key]} from {label}</title></rect> : null;
            })}
          </g>;
        });
      }}
    </TimeChart>
    <Legend parts={[{ label: "Opened", color: "transparent" }, ...answers]} />
  </>;
}

export function SpendChart({ days }: { days: NonNullable<InsightView["spend"]>["days"] }) {
  if (!days.length) return <p className="m">No dated spend is available from the cost source in this range.</p>;
  const top = Math.max(0.01, ...days.map(row => row.usd));
  const total = days.reduce((sum, row) => sum + row.usd, 0);
  const start = Date.parse(days[0].day);
  const dates = days.map(row => chartDate(row.day));
  const offsets = days.map(row => (Date.parse(row.day) - start) / DAY_MS);
  return <>
    {days.length < 3 && <p>{days.map(({ usd }, i) => `${money(usd)} on ${dates[i]}`).join(" · ")}</p>}
    <TimeChart top={chartDollars.format(top)} zero={chartDollars.format(0)} dates={dates} offsets={offsets}
      label={`Recorded spend by day: ${money(total)} across ${days.length} ${days.length === 1 ? "day" : "days"}`}>
      {(positions, step) => {
        const bar = Math.min(step * 0.68, 24);
        return days.map(({ day, usd }, i) => {
          const height = usd / top * BODY;
          return <rect key={day} x={positions[i] - bar / 2} y={BASELINE - height} width={bar} height={height} fill={color(0)}>
            <title>{dates[i]}: {money(usd)}</title></rect>;
        });
      }}
    </TimeChart>
  </>;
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
