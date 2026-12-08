import {
  experimental_useRpcQuery, experimental_useSidebarThreads, useSidebarThreadDraftIds,
  type PluginAppBuilder, type PluginContentScriptContext,
} from "@get-bb/plugin-sdk/app";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { CLASS_ICON, STATE_MARK, standingLabel } from "../core/marks.ts";
import { ROW_BATCH_SIZE, surfacesRpc, type RowIdentity } from "../core/surfaces-rpc.ts";
import { registerClassIcons, rowIcon } from "./kit/class-icon.tsx";
import { useMinute } from "./surface-clock.ts";

type Write = NonNullable<PluginContentScriptContext["experimental_setThreadRowStatus"]>;
const changes = new Set<() => void>();
const subscribers = (fn: () => void) => { changes.add(fn); return () => { changes.delete(fn); }; };
const publish = () => changes.forEach(fn => fn());
let writer: Write | null = null;
let metadata: ReadonlyMap<string, { label: string; text: string }> = new Map();

export function rowMark(row: RowIdentity, now: number) {
  const { job, standing, former, descendant } = row;
  const lead = !descendant && (job === "keeper" || job === "home-keeper");
  const { title } = standing.quest;
  const name = standing.label ?? standing.quest.name;
  const label = [
    `${former ? "Former " : ""}${CLASS_ICON[job].label}${lead ? ` ${row.formerName ?? standing.keeper.name}` : ""}${descendant ? " subthread" : ""}`,
    name,
    !lead && title !== name ? title : "",
    !former ? standingLabel(standing, standing.oldestAt, now) : "",
  ].filter(Boolean).join(" · ");
  const mark = !lead ? undefined : former ? "former"
    : standing.state === "Needs you" ? (standing.paused ? "needs-held" : "needs")
    : standing.state === "Blocked" ? (standing.paused ? "blocked-held" : "blocked")
    : standing.state === "Paused" ? "paused"
    : standing.state === "Done" ? "done" : undefined;
  // A calm standing says nothing the row icon doesn't, so the row line stays empty; the label still names it.
  const glyph = former ? "Former" : standing.state === "On track" || standing.state === "Idle" ? ""
    : `${STATE_MARK[standing.state].glyph}${standing.openAsks ? ` ${standing.openAsks}` : ""}`;
  const held = !former && standing.paused && standing.state !== "Paused" && !standing.closed ? "‖" : "";
  const state = [glyph, held].filter(Boolean).join(" ");
  const suffix = state ? ` · ${state}` : "";
  const room = 24 - suffix.length;
  const characters = [...name];
  const compact = characters.length > room ? `${characters.slice(0, room - 1).join("").trimEnd()}…` : name;
  return { icon: rowIcon(job, mark), label, text: lead ? state : `${compact}${suffix}` };
}

function RowBatch({ ids, write }: { ids: string[]; write: Write }) {
  const now = useMinute();
  const drafts = useSidebarThreadDraftIds();
  const rows = experimental_useRpcQuery({ contract: surfacesRpc, method: "rows.identity", input: { threadIds: ids } });
  const previous = useRef(new Map<string, ReturnType<typeof rowMark>>());
  useEffect(() => {
    const old = previous.current;
    const next = new Map((rows.data ?? []).map(row => [row.threadId, rowMark(row, now)]));
    const merged = new Map(metadata);
    let metaChanged = false;
    for (const id of old.keys()) {
      if (next.has(id)) continue;
      write(id, null);
      metaChanged = merged.delete(id) || metaChanged;
    }
    for (const [id, { icon, label, text }] of next) {
      const before = old.get(id);
      if (drafts.has(id)) write(id, null);
      else if (icon !== before?.icon || label !== before?.label) write(id, { icon, label });
      if (merged.get(id)?.label !== label || merged.get(id)?.text !== text) {
        merged.set(id, { label, text });
        metaChanged = true;
      }
      if (drafts.has(id)) next.set(id, { icon: "", label, text });
    }
    previous.current = next;
    if (metaChanged) { metadata = merged; publish(); }
  }, [rows.data, drafts, now, write]);

  useEffect(() => () => {
    const merged = new Map(metadata);
    let changed = false;
    for (const id of previous.current.keys()) {
      write(id, null);
      changed = merged.delete(id) || changed;
    }
    previous.current.clear();
    if (changed) { metadata = merged; publish(); }
  }, [write]);
  return null;
}

function RowOverlay() {
  const write = useSyncExternalStore(subscribers, () => writer, () => null);
  const { threads } = experimental_useSidebarThreads();
  if (!write) return null;
  const ids = threads.map(({ id }) => id).sort();
  const batches = [];
  for (let start = 0; start < ids.length; start += ROW_BATCH_SIZE) {
    const slice = ids.slice(start, start + ROW_BATCH_SIZE);
    batches.push(<RowBatch key={JSON.stringify(slice)} ids={slice} write={write} />);
  }
  return <>{batches}</>;
}

export function registerRows(app: PluginAppBuilder) {
  if (!app.contentScripts || !app.experimental_icons) return;
  registerClassIcons(app);
  app.contentScripts.register({ id: "tavern-row-marks", mount(context) {
    const current = context.experimental_setThreadRowStatus ?? null;
    writer = current;
    publish();
    return () => { if (writer === current) { writer = null; publish(); } };
  } });
  app.slots.experimental_appOverlay({ id: "tavern-row-marks", component: RowOverlay });
  app.slots.experimental_threadRowMetadata({
    id: "tavern-standing", useData: () => useSyncExternalStore(subscribers, () => metadata, () => metadata),
    component: ({ thread, data }) => {
      const row = data.get(thread.id);
      return row?.text ? <span title={row.label} aria-label={row.label} style={{
        display: "inline-block", minWidth: 0, maxWidth: "min(24ch, 100%)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
      }}>{row.text}</span> : null;
    },
  });
}
