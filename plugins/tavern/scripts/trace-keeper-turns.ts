import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { firstLedgerHeading } from "../src/core/ledger.ts";
import type { QuestId } from "../src/core/ids.ts";

type Turn = {
  at: number; turn: string; request?: string; origin?: string; source?: string; initiator?: string; text: string;
};
type Dispatch = { id: string; at: number; text: string | null };
type Wake = { id: string; kind: string; at: number; text: string; target: string | null };
type Holder = { thread: string; revision: number; started: number; ended: number | null };
type Receipt = { id: number; at: number; kind: string; thread: string };
type Block = { type: string; text?: string };

function textOf(input: string | Block[] | null | undefined): string {
  return typeof input === "string" ? input : (input ?? [])
    .filter(({ type }) => type === "text").map(({ text }) => text ?? "").join("\n");
}

export function traceTurns(
  quest: QuestId, holder: Holder, turns: Turn[], dispatches: Dispatch[], wakes: Wake[], receipts: Receipt[],
) {
  const used = new Set<string>();
  return turns.map(({ at, turn, request, origin, source, initiator, text }) => {
    const mark = (id: string, label: string) => { used.add(id); return `${label}: ${id}`; };
    const eligible = (id: string, time: number) => !used.has(id) && time <= at;
    let provenance: string | undefined;
    if (!origin) {
      const dispatch = dispatches.filter(({ id, at: time, text: body }) => eligible(id, time) && body !== null && body === text);
      if (dispatch.length === 1) provenance = mark(dispatch[0].id, "dispatch");
      else if (dispatch.length > 1 && source === "tell" && request && text.trim() && !used.has(request)) {
        // BB can record both an inline and a queued dispatch for one accepted request.
        provenance = mark(request, "message");
      }
    }
    if (!provenance && !used.has("replacement") && text.startsWith(firstLedgerHeading(quest))) {
      const receipt = receipts.find(({ kind, at: time, thread }) => kind === "keeper-replaced" && thread === holder.thread && time <= at);
      if (receipt && (source === "spawn" || source === undefined)) {
        const queued = dispatches.find(({ id, at: time, text: body }) => body === null && eligible(id, time) && time <= receipt.at);
        used.add("replacement");
        provenance = queued
          ? mark(queued.id, "replacement dispatch")
          : mark(`history:${receipt.id}`, "replacement");
      }
    }
    const tavernOrigin = origin === "tavern" || origin === "tavern-lab";
    const pointer = `Tavern quest ${quest}.`;
    const separator = text.lastIndexOf(`\n\n${pointer}`);
    const event = separator < 0 ? null : text.slice(0, separator);
    if (!provenance && (tavernOrigin || origin === undefined) && (event !== null || text.startsWith(pointer))) {
      const matching = wakes.filter((wake) => (!wake.target || wake.target === holder.thread) &&
        at >= holder.started && (holder.ended === null || at <= holder.ended) &&
        wake.at <= at && wake.text && (wake.kind === "wake"
          ? eligible(`outbox:${wake.id}`, wake.at) && wake.id.startsWith("wake:") &&
            (event === wake.text || text.includes(`\n\nYour wake ${wake.id.slice(5).replace(":", " #")} (approves nothing):`))
          : (event ?? text).endsWith(wake.text)));
      if (matching.length === 1) {
        const { id, kind } = matching[0];
        used.add(`outbox:${id}`);
        provenance = `outbox/${kind}: ${id}`;
      }
    }
    if (!provenance && (source === "spawn" && tavernOrigin || source === undefined && turn === turns[0]?.turn)) {
      const receipt = receipts.find(({ id, kind, thread, at: time }) => kind.endsWith("-started") && thread === holder.thread && eligible(`history:${id}`, time));
      if (receipt) provenance = mark(`history:${receipt.id}`, receipt.kind.replace("-started", " start"));
    }
    return { at: new Date(at).toISOString(), turn, request, initiator, provenance: provenance ?? "UNMATCHED" };
  });
}

export function bbTurns(db: DatabaseSync, thread: string): Turn[] {
  const rows = db.prepare(`
    SELECT s.created_at AS at, s.turn_id AS turn, json_extract(a.data, '$.clientRequestId') AS request,
      json_extract(r.data, '$.originPluginId') AS origin, json_extract(r.data, '$.source') AS source,
      json_extract(r.data, '$.initiator') AS initiator, json_extract(r.data, '$.input') AS input
    FROM events s
    LEFT JOIN events a ON a.id = (
      SELECT id FROM events WHERE thread_id = s.thread_id AND turn_id = s.turn_id AND type = 'turn/input/accepted'
      ORDER BY sequence LIMIT 1
    )
    LEFT JOIN events r ON r.id = (
      SELECT id FROM events WHERE thread_id = s.thread_id AND type = 'client/turn/requested'
        AND json_extract(data, '$.requestId') = json_extract(a.data, '$.clientRequestId')
      ORDER BY sequence DESC LIMIT 1
    )
    WHERE s.thread_id = ? AND s.type = 'turn/started'
    ORDER BY s.sequence
  `).all(thread) as unknown as (Omit<Turn, "text"> & { input: string | null })[];
  return rows.map(({ input, ...turn }) => ({ ...turn, text: textOf(input === null ? null : JSON.parse(input)) }));
}

function piInputs(path: string): Turn[] {
  return readFileSync(path, "utf8").trim().split("\n").flatMap((line) => {
    const row = JSON.parse(line);
    if (row.type !== "message" || row.message?.role !== "user") return [];
    const at = Date.parse(row.timestamp);
    if (!Number.isFinite(at) || typeof row.id !== "string") throw new Error("Pi input is missing its ID or timestamp.");
    return [{ at, turn: `pi-input:${row.id}`, text: textOf(row.message.content) }];
  });
}

export function main(args: string[]): void {
  const [tavernPath, quest, ...options] = args;
  if (!tavernPath || !quest?.startsWith("qst_")) {
    throw new Error("Usage: node scripts/trace-keeper-turns.ts TAVERN_COPY QUEST_ID [--bb-db BB_COPY] [--pi THREAD_ID=SESSION_JSONL]...");
  }
  let bbPath: string | undefined;
  const sessions = new Map<string, string>();
  for (let i = 0; i < options.length; i += 2) {
    const [flag, value] = options.slice(i, i + 2);
    if (flag === "--bb-db" && value && !bbPath) bbPath = value;
    else if (flag === "--pi" && value?.includes("=")) {
      const index = value.indexOf("=");
      sessions.set(value.slice(0, index), value.slice(index + 1));
    } else throw new Error(`Invalid trace option: ${flag}`);
  }
  using tavern = new DatabaseSync(tavernPath, { readOnly: true });
  using bb = bbPath ? new DatabaseSync(bbPath, { readOnly: true }) : undefined;
  const holders = tavern.prepare(`
    SELECT thread_id AS thread, revision, started_at AS started, ended_at AS ended
    FROM slot_holders WHERE quest_id = ? ORDER BY revision
  `).all(quest) as unknown as Holder[];
  if (!holders.length) throw new Error("No Keepers found for that quest.");
  const dispatch = tavern.prepare(`
    SELECT s.row_id AS id, s.at, t.text FROM seen_dispatch_rows s
    LEFT JOIN typed_messages t USING (thread_id, row_id)
    WHERE s.quest_id = ? AND s.thread_id = ? ORDER BY s.at
  `);
  const wakes = tavern.prepare(`
    SELECT id, kind, not_before AS at, payload AS text, target_thread_id AS target
    FROM outbox WHERE quest_id = ? AND state = 'sent' ORDER BY not_before
  `).all(quest) as unknown as Wake[];
  const receipts = tavern.prepare(`
    SELECT id, at, kind, coalesce(json_extract(detail, '$.newThreadId'), json_extract(detail, '$.threadId')) AS thread
    FROM history WHERE quest_id = ? AND kind IN ('quest-started', 'home-started', 'outpost-started', 'keeper-replaced')
  `).all(quest) as unknown as Receipt[];
  for (const holder of holders) {
    const authoritative = bb ? bbTurns(bb, holder.thread) : [];
    const session = sessions.get(holder.thread);
    const turns = authoritative.length ? authoritative : session ? piInputs(session) : [];
    const rows = dispatch.all(quest, holder.thread) as unknown as Dispatch[];
    const evidence = authoritative.length ? "BB turn starts" : session
      ? "Pi prompt arrivals; not necessarily separate BB starts" : "missing turn log";
    console.log(JSON.stringify({ quest, ...holder, evidence, savedDispatchRows: rows.length,
      possibleWakeRows: wakes.filter(({ target }) => !target || target === holder.thread).map(({ id }) => id),
      turns: traceTurns(quest as QuestId, holder, turns, rows, wakes, receipts) }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
