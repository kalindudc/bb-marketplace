import type { QuestId } from "../core/ids.ts";
import { ledgerPage, LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import { KEEPER_NOTE_OWNER } from "../core/notes.ts";
import { plainWords } from "../core/plain-words.ts";
import type { DecisionRow, QuestOutcomeView, SinceRow } from "../core/surfaces-rpc.ts";
import { readAsk } from "../store/asks.ts";
import type { Database } from "../store/db.ts";
import { readBoundary } from "../store/looked.ts";
import { getNote } from "../store/notes.ts";
import { readPlan } from "../store/plans.ts";
import { readRaven } from "../store/ravens.ts";
import { settledDecisions } from "../store/surface-ledger.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { sourceLink } from "./surface-data.ts";

type Event = { id: number; at: number; kind: string; detail: string };
const surfaceNames = { card: "Tavern", thread: "Thread reply", timer: "Timed default", slack: "Slack" };
const surfaceName = (key: string | null) => surfaceNames[key as keyof typeof surfaceNames] ?? null;
const answerBy = (key: string | null) => key === "user" ? "You" : key === "default" || key === "tavern" ? "Tavern" : null;
const planLabels = { doneWhen: "Done when", deliverables: "Deliverables", notes: "Plan notes", rules: "Rules" };
const emptyRemainder = /^(?:none(?: in the done-when list)?|nothing(?: (?:left|outstanding|remaining|not done))?|n\/?a|quest dropped without claiming completion)[.!]?$/i;
const words = (value: string) => value.replaceAll("-", " ").replace(/^./, c => c.toUpperCase());
const detail = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): string | null => typeof value === "string" ? value : null;

export function createQuestRecord(db: Database) {
  const title = db.prepare<[string], string>("SELECT name FROM quests WHERE quest_id = ?").pluck();
  const question = db.prepare<[string], string>("SELECT question FROM asks WHERE id = ?").pluck();
  const workerName = db.prepare<[string], string>("SELECT name FROM workers WHERE thread_id = ?").pluck();
  const work = db.prepare<[QuestId, string], { title: string; url: string | null }>("SELECT title, url FROM work_items WHERE quest_id = ? AND id = ?");
  const deployment = db.prepare<[number], { environment: string; url: string | null }>("SELECT environment, url FROM deployments WHERE id = ?");
  const latest = db.prepare<[QuestId], Event>(`SELECT id, at, kind, detail FROM history WHERE quest_id = ?
    AND kind IN ('keeper-check', 'keeper-tell', 'raven-reply')
    AND COALESCE(json_extract(detail, '$.sent'), 1) <> 0
    AND COALESCE(json_extract(detail, '$.push'), '') <> 'new'
    AND TRIM(COALESCE(json_extract(detail, '$.summary'), json_extract(detail, '$.message'), json_extract(detail, '$.body'), '')) <> ''
    ORDER BY at DESC, id DESC LIMIT 1`);
  const close = db.prepare<[QuestId], Event>(`SELECT id, at, kind, detail FROM history
    WHERE quest_id = ? AND kind = 'quest-closed' ORDER BY id DESC LIMIT 1`);
  const newest = db.prepare<[QuestId], number>("SELECT COALESCE(MAX(id), 0) FROM history WHERE quest_id = ?").pluck();
  const countNew = db.prepare<[QuestId, number, number], number>("SELECT COUNT(*) FROM history WHERE quest_id = ? AND id > ? AND id <= ?").pluck();
  const events = db.prepare<[QuestId, number, number, number], Event>(`SELECT id, at, kind, detail FROM history
    WHERE quest_id = ? AND id <= ? ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`);
  const target = db.prepare<[QuestId, string], string>("SELECT target FROM held_acts WHERE quest_id = ? AND id = ?").pluck();

  function member(threadId: string, descendant = true): string | undefined {
    const identity = resolveThreadIdentity(db, threadId);
    return identity?.job === "descendant" ? descendant ? member(identity.rootThreadId, false) : undefined
      : identity?.job === "keeper" ? identity.name : workerName.get(threadId);
  }

  function formatter() {
    const labels = new Map<string, string | undefined>();
    return (text: string | null) => text === null ? "" : plainWords(text, id => {
      if (labels.has(id)) return labels.get(id);
      const label = id.startsWith("qst_") ? title.get(id) : id.startsWith("thr_") ? member(id) : question.get(id);
      labels.set(id, label);
      return label;
    });
  }

  function outcome(questId: QuestId, closed: boolean, keeper: string): QuestOutcomeView | undefined {
    const format = formatter();
    if (!closed) {
      const row = latest.get(questId);
      if (!row) return;
      const data = detail(JSON.parse(row.detail));
      const summary = format(string(data.summary ?? data.message ?? data.body));
      const thread = string(data.threadId ?? data.sender);
      if (summary) return { kind: "latest", at: row.at, keeper: format(thread && member(thread) || keeper), summary };
      return;
    }
    const row = close.get(questId);
    const data = row ? detail(JSON.parse(row.detail)) : {};
    const kind = data.dropped ? "dropped" : "closed";
    const claims = detail(data.claims);
    const approval = detail(data.approval);
    const askId = string(approval.askId);
    const answer = askId ? readAsk(db, askId)?.answer : null;
    const answerSurface = answer?.surface === "thread" ? "a thread reply" : surfaceName(answer?.surface ?? null);
    const answerText = format(answer?.text ?? null);
    const decidedBy = answer && answerText
      ? `${answerBy(answer.by) ?? "You"} chose “${answerText}”${answerSurface ? ` in ${answerSurface}` : ""}`
      : approval.source === "auto-close" ? "Your automatic close rule" : approval.source === "user" ? "You in Tavern" : null;
    const evidence = new Map((Array.isArray(claims.doneWhen) ? claims.doneWhen : []).map(value => {
      const claim = detail(value);
      return [string(claim.id), string(claim.evidence)];
    }));
    const notDone = format(string(claims.notDone));
    return { kind, at: row?.at ?? null, decidedBy, summary: format(string(claims.summary)) || null,
      notDone: notDone && !emptyRemainder.test(notDone) ? notDone : null,
      note: !!getNote(db, questId, KEEPER_NOTE_OWNER, "close"),
      criteria: readPlan(db, questId).doneWhen.map(({ id, text }) => {
        const reference = evidence.get(id)?.trim();
        return { id, text: format(text), met: kind === "closed" && !!reference && !/^not met$/i.test(reference) };
      }),
    };
  }

  function decisions(questId: QuestId, offset: number) {
    const { rows, ...page } = settledDecisions(db, questId, offset);
    const format = formatter();
    return { ...page, rows: rows.map(({ target, by, surface, ...row }): DecisionRow => ({ ...row,
      question: format(row.question) + (target ? ` — ${format(target)}` : ""),
      result: format(row.result) || null, note: format(row.note) || null,
      by: by === "keeper" ? format(row.threadId && member(row.threadId) || "Keeper") : answerBy(by),
      surface: surfaceName(surface),
    })) };
  }

  function history(questId: QuestId, snapshot: number | undefined, offset: number) {
    const { through: seen } = readBoundary(db, questId);
    const last = newest.get(questId)!;
    const through = Math.min(snapshot ?? last, last);
    const page = ledgerPage(events.all(questId, through, LEDGER_PAGE_SIZE + 1, offset), offset, LEDGER_PAGE_SIZE);
    const format = formatter();
    const questName = format(title.get(questId) ?? "Quest");
    return { through, count: countNew.get(questId, seen, through)!, next: page.nextOffset,
      rows: page.items.map(row => {
        const data = detail(JSON.parse(row.detail));
        const get = (key: string) => string(data[key]);
        const origin = get("ravenId") ?? (row.kind.startsWith("raven") ? get("id") : null);
        const raven = origin ? readRaven(db, origin) : undefined;
        const askId = get("askId") ?? (row.kind.startsWith("ask-") ? get("id") : null);
        const ask = askId ? question.get(askId) : undefined;
        const act = row.kind.startsWith("held-act-") && get("id") ? target.get(questId, get("id")!) : undefined;
        const workItem = (row.kind.startsWith("work-") || row.kind === "forge-event") && get("id") ? work.get(questId, get("id")!) : undefined;
        const deploy = typeof data.deployment === "number" ? deployment.get(data.deployment) : undefined;
        const source = { id: row.id, at: row.at, questId, title: questName, unread: row.id > seen,
          threadId: get("threadId") ?? get("sender") ?? get("sourceThreadId") ?? get("issuer") ?? get("actor") };
        const actor = source.threadId ? member(source.threadId) : undefined;
        const link = sourceLink(raven?.link ?? deploy?.url ?? workItem?.url ?? get("url"));
        function shown(label: string, text: string | null = null, extras: Partial<SinceRow> = {}) {
          return { ...source, label: format(label), text: format(text), ...(link && { link }), ...(askId && ask && { askId }), ...extras };
        }
        switch (row.kind) {
          case "quest-started": case "quest-adopted": case "outpost-started": case "home-started": {
            const who = get("name") ?? actor;
            const starter = get("startedBy");
            const identifiedStarter = starter && member(starter);
            return shown("Started", `${who ?? "The Keeper"} started this ${row.kind === "outpost-started" ? "outpost" : "quest"}` +
              (origin ? " from a raven." : identifiedStarter ? ` from ${identifiedStarter}’s thread.` : "."),
              starter?.startsWith("thr_") && !origin ? { threadId: starter } : {});
          }
          case "quest-closed": return shown(data.dropped ? "Dropped" : "Closed", string(detail(data.claims).summary));
          case "quest-renamed": return shown("Quest renamed", [get("from"), get("name")].filter(Boolean).join(" to "));
          case "quest-paused": return shown("Paused", "Work on this quest was paused.");
          case "quest-resumed": return shown("Resumed", "Work on this quest resumed.");
          case "keeper-replaced": return shown("Keeper replaced", [get("line"), get("reason")].filter(Boolean).join(": "), { threadId: get("oldThreadId") });
          case "plan-changed": {
            const section = planLabels[get("section") as keyof typeof planLabels] ?? "Plan";
            return shown("Plan changed", get("reason") ?? `${section}: ${get("text") ?? (data.removed ? "item removed" : "item updated")}`);
          }
          case "worker-hired": return shown("Worker hired", get("name") ?? actor ?? null);
          case "worker-released": return shown("Worker released", actor ?? null);
          case "worker-report": case "keeper-check": {
            const verdict = string(detail(data.verdict).result);
            const label = row.kind === "keeper-check" ? "Keeper check" : verdict ? `Warden ${verdict}` : "Worker report";
            return shown(actor ? `${label} · ${actor}` : label, get("summary"));
          }
          case "keeper-tell": return shown(actor ? `Keeper message · ${actor}` : "Keeper message", get("message"));
          case "raven": return shown("Raven received", raven?.line ?? get("text"));
          case "raven-outcome": return shown(data.action === "aside" ? "Raven set aside" : "Raven routed", get("text") ?? raven?.line ?? null);
          case "raven-reply": return shown(data.sent === false ? "Raven reply failed" : "Raven reply", get("body"));
          case "ask-answered": {
            const answer = detail(data.answer);
            const where = surfaceName(string(answer.surface));
            return shown(where ? `Answered · ${where}` : "Ask answered", [ask, string(answer.text), string(answer.note)].filter(Boolean).join(" · "));
          }
          case "ask-opened": case "ask-withdrawn": case "ask-effect-applied": case "ask-effect-superseded": case "ask-effect-failed":
            return shown(words(row.kind.replace("ask-effect-", "decision-")), [ask, get("reason")].filter(Boolean).join(" · "));
          case "held-act-approved": case "held-act-declined": case "held-act-refused-at-use":
            return shown(words(row.kind), [act, get("check"), get("reason")].filter(Boolean).join(" · "), { decision: true });
          case "work-state": return shown(words(get("to") ?? "Work changed"), workItem?.title ?? null);
          case "forge-event": return shown(words(get("event") ?? "Forge update"), [workItem?.title, deploy?.environment].filter(Boolean).join(" · "));
          case "work-planned": return shown("Work planned", (Array.isArray(data.items) ? data.items : [])
            .flatMap(id => typeof id === "string" ? work.get(questId, id)?.title ?? [] : []).join(" · "));
          case "work-unblocked": return shown("Work unblocked", (Array.isArray(data.items) ? data.items : []).flatMap(item => {
            const id = string(detail(item).id);
            return id ? work.get(questId, id)?.title ?? [] : [];
          }).join(" · "));
          case "done-when-evidence": return shown("Done-when evidence updated", readPlan(db, questId).doneWhen.find(item => item.id === data.id)?.text ?? null);
          case "outpost-quest-started": case "outpost-quest-closed": return shown(words(row.kind), title.get(get("questId") ?? "") ?? null);
          default: return shown(words(row.kind), workItem?.title ?? act ?? get("summary") ?? get("reason") ?? get("error"));
        }
      }),
    };
  }

  return { outcome, decisions, history, formatter };
}
