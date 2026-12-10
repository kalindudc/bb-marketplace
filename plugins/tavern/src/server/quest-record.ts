import type { QuestId } from "../core/ids.ts";
import { ledgerPage, LEDGER_PAGE_SIZE } from "../core/ledger.ts";
import { KEEPER_NOTE_OWNER } from "../core/notes.ts";
import { looksLikeWorkingState, plainWords } from "../core/plain-words.ts";
import { formatChatText } from "../core/chat-text.ts";
import type { DecisionRow, QuestOutcomeView, SinceRow } from "../core/surfaces-rpc.ts";
import { readAsk } from "../store/asks.ts";
import type { Database } from "../store/db.ts";
import { readBoundary } from "../store/looked.ts";
import { getNote } from "../store/notes.ts";
import { readPlan } from "../store/plans.ts";
import { readRaven } from "../store/ravens.ts";
import { reportAt } from "../store/reports.ts";
import { ravenOfferForAsk } from "../store/raven-asks.ts";
import { displayName } from "../store/quests.ts";
import { presentStatus } from "../store/status.ts";
import { settledDecisions } from "../store/surface-ledger.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { sourceLink } from "./surface-data.ts";

type Event = { id: number; at: number; kind: string; detail: string };
export function takeoverWords(line: string, reason: string | null) {
  const message = plainWords(line).replace(/[.!?]$/, "");
  if (!message) return "";
  const cause = reason?.trim();
  if (cause === "Replaced from Tavern") return `${message} when you replaced the Keeper.`;
  if (cause === "Restarted the unavailable home Keeper" || /^(?:the )?(?:home )?keeper (?:stopped responding|failed)\.?$/i.test(cause ?? ""))
    return `${message} after the previous Keeper stopped responding.`;
  const explanation = cause && plainWords(cause).replace(/[.!?]$/, "");
  return `${message}.${explanation ? ` Reason: ${explanation}.` : ""}`;
}

const failedDelivery = "Check the source chat before sending again, or open the Keeper’s thread to read the update.";
const safeNoteTitle = (text: string) => looksLikeWorkingState(text) ? "" : plainWords(text);

export function presentPlanNote({ id, title, text }: { id: string; title?: string; text: string }) {
  return { id, title: title && safeNoteTitle(title) || "Keeper’s note", text: "", source: text };
}
const surfaceNames = { card: "Tavern", thread: "Thread reply", timer: "Timed default", slack: "Slack" };
const surfaceName = (key: string | null) => surfaceNames[key as keyof typeof surfaceNames] ?? null;
const answerBy = (key: string | null) => key === "user" ? "You" : key === "default" || key === "tavern" ? "Tavern" : null;
const planLabels = { doneWhen: "Done when", deliverables: "Deliverables", notes: "Plan notes", rules: "Rules" };
const emptyRemainder = /^(?:none(?: in the done-when list)?|nothing(?: (?:left|outstanding|remaining|not done))?|n\/?a|quest dropped without claiming completion)[.!]?$/i;
const words = (value: string) => value.replaceAll("-", " ").replace(/^./, c => c.toUpperCase());
const detail = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): string | null => typeof value === "string" ? value : null;

export function createQuestRecord(db: Database) {
  const title = (id: string) => displayName(db, id as QuestId);
  const question = db.prepare<[string], string>("SELECT question FROM asks WHERE id = ?").pluck();
  const workerName = db.prepare<[string], string>("SELECT name FROM workers WHERE thread_id = ?").pluck();
  const work = db.prepare<[QuestId, string], { title: string; url: string | null }>("SELECT title, url FROM work_items WHERE quest_id = ? AND id = ?");
  const deployment = db.prepare<[number], { environment: string; url: string | null }>("SELECT environment, url FROM deployments WHERE id = ?");
  const latest = db.prepare<[QuestId], Event & { summary: string | null; author: string | null }>(`SELECT h.id, h.at, h.kind, h.detail,
    r.summary, r.thread_id AS author FROM history h LEFT JOIN report_records r ON r.history_id = h.id WHERE h.quest_id = ?
    AND (h.kind IN ('keeper-check', 'keeper-tell') OR h.kind = 'raven-reply'
      AND json_extract(h.detail, '$.delivery') = 'sent' AND json_extract(h.detail, '$.report') = 1)
    AND TRIM(COALESCE(r.summary, json_extract(h.detail, '$.summary'), json_extract(h.detail, '$.message'), json_extract(h.detail, '$.body'), '')) <> ''
    ORDER BY h.at DESC, h.id DESC`);
  const close = db.prepare<[QuestId], Event>(`SELECT id, at, kind, detail FROM history
    WHERE quest_id = ? AND kind = 'quest-closed' ORDER BY id DESC LIMIT 1`);
  const newest = db.prepare<[QuestId], number>("SELECT COALESCE(MAX(id), 0) FROM history WHERE quest_id = ?").pluck();
  const countNew = db.prepare<[QuestId, number, number, string | null, string | null], number>(`SELECT COUNT(*) FROM history
    WHERE quest_id = ? AND id > ? AND id <= ? AND (? IS NULL OR kind = ?)`).pluck();
  const kinds = db.prepare<[QuestId, number], string>("SELECT DISTINCT kind FROM history WHERE quest_id = ? AND id <= ? ORDER BY kind").pluck();
  const events = db.prepare<[QuestId, number, string | null, string | null, number, number], Event>(`SELECT id, at, kind, detail FROM history
    WHERE quest_id = ? AND id <= ? AND (? IS NULL OR kind = ?) ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`);
  const target = db.prepare<[QuestId, string], string>("SELECT target FROM held_acts WHERE quest_id = ? AND id = ?").pluck();
  const starterThread = db.prepare<[QuestId], string>(`SELECT json_extract(detail, '$.startedBy') FROM history WHERE quest_id = ?
    AND kind IN ('quest-started', 'outpost-started', 'quest-adopted') ORDER BY id LIMIT 1`).pluck();

  function member(threadId: string, descendant = true): string | undefined {
    const identity = resolveThreadIdentity(db, threadId);
    return identity?.job === "descendant" ? descendant ? member(identity.rootThreadId, false) : undefined
      : identity?.job === "keeper" ? identity.name : workerName.get(threadId);
  }

  function formatter(ravenThread?: string | null) {
    const labels = new Map<string, string | undefined>();
    const label = (id: string) => {
      if (labels.has(id)) return labels.get(id);
      const offer = ravenThread && ravenOfferForAsk(db, id);
      const resolved = id.startsWith("qst_") ? title(id) : id.startsWith("thr_") ? member(id)
        : offer && offer.handle > 0 && offer.thread === ravenThread ? `card ${offer.handle}` : question.get(id);
      labels.set(id, resolved);
      return resolved;
    };
    return (text: string | null) => text === null ? "" : (ravenThread ? formatChatText : plainWords)(text, label);
  }

  function startedBy(questId: QuestId) {
    const thread = starterThread.get(questId);
    return thread ? formatter()(member(thread) ?? "A former Keeper") : "Not recorded";
  }

  function outcome(questId: QuestId, closed: boolean, keeper: string): QuestOutcomeView | undefined {
    const format = formatter();
    if (!closed) {
      for (const row of latest.iterate(questId)) {
        const data = detail(JSON.parse(row.detail));
        const raw = row.summary ?? string(data.summary ?? data.message ?? data.body);
        const summary = raw && !looksLikeWorkingState(raw) && format(raw);
        const thread = row.author ?? string(data.threadId ?? data.sender);
        if (summary) return { kind: "latest", at: row.at, keeper: format(thread && member(thread) || keeper), summary };
      }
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

  function history(questId: QuestId, snapshot: number | undefined, offset: number, kind: string | null = null) {
    const { through: seen } = readBoundary(db, questId);
    const last = newest.get(questId)!;
    const through = Math.min(snapshot ?? last, last);
    const page = ledgerPage(events.all(questId, through, kind, kind, LEDGER_PAGE_SIZE + 1, offset), offset, LEDGER_PAGE_SIZE);
    const rows: ReturnType<typeof presentEvent>[] = [];
    let previousTurn: string | undefined;
    for (const event of page.items) {
      const shown = presentEvent({ ...event, questId }, event.id > seen);
      const turn = event.kind === "status" ? JSON.parse(event.detail).turnId as string : undefined;
      const run = rows.at(-1);
      if (shown.status && run?.status && turn === previousTurn && shown.threadId === run.threadId) {
        (run.earlier ??= []).push(shown.status);
        run.unread ||= shown.unread;
      } else rows.push(shown);
      previousTurn = turn;
    }
    return { through, count: countNew.get(questId, seen, through, kind, kind)!, next: page.nextOffset, kinds: kinds.all(questId, through), rows };
  }

  function presentEvent(row: Event & { questId: QuestId }, unread = false): SinceRow & { unread: boolean } {
    const { questId } = row;
    const data = detail(JSON.parse(row.detail));
    const report = row.kind === "keeper-check" || row.kind === "worker-report" ? reportAt(db, row.id) : undefined;
    const get = (key: string) => string(data[key]);
    const origin = get("ravenId") ?? (row.kind.startsWith("raven") ? get("id") : null);
    const raven = origin ? readRaven(db, origin) : undefined;
    const format = formatter(row.kind === "raven-reply" ? raven?.thread : undefined);
    const questName = format(title(questId) ?? "Quest");
    const askId = get("askId") ?? (row.kind.startsWith("ask-") ? get("id") : null);
    const ask = askId ? question.get(askId) : undefined;
    const act = row.kind.startsWith("held-act-") && get("id") ? target.get(questId, get("id")!) : undefined;
    const workItem = (row.kind.startsWith("work-") || row.kind === "forge-event") && get("id") ? work.get(questId, get("id")!) : undefined;
    const deploy = typeof data.deployment === "number" ? deployment.get(data.deployment) : undefined;
    const source = { id: row.id, at: row.at, questId, title: questName, unread,
      threadId: report?.threadId ?? get("threadId") ?? get("sender") ?? get("sourceThreadId") ?? get("issuer") ?? get("actor") };
    const actor = source.threadId ? member(source.threadId) : undefined;
    const link = sourceLink(raven?.link ?? deploy?.url ?? workItem?.url ?? get("url"));
    function shown(label: string, text: string | null = null, extras: Partial<SinceRow> = {}) {
      const diagnostic = text && looksLikeWorkingState(text) ? text : undefined;
      return { ...source, label: format(label), text: diagnostic ? "Open the saved details to read more." : format(text),
        ...(diagnostic && { source: diagnostic }), ...(link && { link }), ...(askId && ask && { askId }), ...extras };
    }
    switch (row.kind) {
      case "status": {
        const status = presentStatus(row, JSON.parse(row.detail));
        const caption = status.automatic && typeof data.waited === "number"
          ? `Tavern wrote this after ${data.waited} minutes with no update from ${format(get("keeper")) || "the Keeper"}.` : undefined;
        return { ...source, label: "", text: status.text, status: { ...status, ...(caption && { caption }) } };
      }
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
      case "wake-scheduled": case "wake-fired": {
        const nextAt = typeof data.nextAt === "number" ? data.nextAt : undefined;
        return shown(row.kind === "wake-scheduled" ? "Check scheduled" : "Scheduled check started",
          nextAt === undefined ? null : `Scheduled for ${new Date(nextAt).toLocaleString()}.`);
      }
      case "quest-paused": return shown("Paused", "Work on this quest was paused.");
      case "quest-resumed": return shown("Resumed", "Work on this quest resumed.");
      case "standing-changed": return shown(get("label") ?? "Standing changed", get("reason"));
      case "keeper-replaced": return shown("Keeper replaced", takeoverWords(get("line") ?? "A new Keeper took over", get("reason")), { threadId: get("oldThreadId") });
      case "plan-changed": {
        const section = planLabels[get("section") as keyof typeof planLabels] ?? "Plan";
        const raw = get("text") ?? get("reason");
        if (section !== "Plan notes") return shown("Plan changed", get("reason") ?? `${section}: ${get("text") ?? (data.removed ? "item removed" : "item updated")}`);
        const titles = Array.isArray(data.noteTitles) ? data.noteTitles.flatMap(value => {
          const name = string(value);
          return name ? safeNoteTitle(name) || [] : [];
        }) : [];
        const verb = data.removed ? "removed" : "updated";
        const notes = titles.length ? `${titles.length} plan ${titles.length === 1 ? "note" : "notes"}: ${titles.join(", ")}` : "the Keeper’s plan notes.";
        return shown("Plan changed", `${actor ?? "The Keeper"} ${verb} ${notes}`, { ...(raw && { source: raw }) });
      }
      case "worker-hired": return shown("Worker hired", get("name") ?? actor ?? null);
      case "worker-released": return shown("Worker released", actor ?? null);
      case "worker-archived": return shown("Worker archived", get("text"));
      case "worker-archive-blocked": return shown("Worker kept", get("text"));
      case "keeper-delegation-redirected":
        return shown("Keeper redirected to Tavern", `${get("name") ?? actor ?? "The Keeper"} tried to start a helper outside Tavern. Tavern pointed them to ${get("tool") ?? "its own tools"}.`);
      case "keeper-schedule-wake-redirected":
        return shown("Keeper redirected to Tavern", `${get("name") ?? actor ?? "The Keeper"} tried to schedule a wake outside Tavern. Tavern pointed them to its own wakes.`);
      case "keeper-cancel-wake-redirected":
        return shown("Keeper redirected to Tavern", `${get("name") ?? actor ?? "The Keeper"} tried to cancel a wake outside Tavern. Tavern pointed them to its own wakes.`);
      case "keeper-ask-redirected":
        return shown("Keeper redirected to Tavern", `${get("name") ?? actor ?? "The Keeper"} tried to ask a question outside Tavern. Tavern pointed them to its own ask cards.`);
      case "keeper-committed-without-smith":
        return shown("Keeper made a commit", `${get("name") ?? actor ?? "The Keeper"} made a commit without a Smith on the quest.`);
      case "worker-report": case "keeper-check": {
        const verdict = report?.result ?? string(detail(data.verdict).result);
        const label = row.kind === "keeper-check" ? "Keeper check" : verdict ? `Warden ${verdict}` : "Worker report";
        return shown(label, report?.summary ?? get("summary"), { ...(actor && { caption: format(actor) }) });
      }
      case "worker-told": return shown(data.recheck ? "Re-check requested" : "Worker message", get("text"), { caption: actor });
      case "keeper-commit": case "worker-commit": return shown("Commit recorded", `${actor ?? "A member"} made commit ${get("sha")?.slice(0, 9) ?? ""}.`);
      case "handoff": return shown("Reports handed off", actor ? `Tavern attached reports for ${actor}.` : "Tavern attached reports for a worker.");
      case "decision": case "risk": {
        const saved = typeof data.historyId === "number" && db.prepare<[number, QuestId], string>("SELECT detail FROM history WHERE id = ? AND quest_id = ?").pluck().get(data.historyId, questId);
        const note = saved ? detail(JSON.parse(saved)) : {};
        const titles = Array.isArray(note.noteTitles) ? note.noteTitles : [];
        return shown(row.kind === "decision" ? "Decision recorded" : "Risk recorded",
          string(note.text) ?? string(titles[0]) ?? null, { decision: row.kind === "decision" });
      }
      case "keeper-tell": return shown(actor ? `Keeper message · ${actor}` : "Keeper message", get("message"));
      case "thread-failed": case "delivery-failed": return shown("Failed", get("error") ?? "Tavern could not deliver an update.");
      case "delivery-sent": {
        const count = Array.isArray(data.ids) ? data.ids.length : 0;
        return shown(count > 1 ? "Tavern combined and sent updates" : "Tavern sent an update", count > 1 ? `${count} updates were delivered together.` : null);
      }
      case "delivery-held": return shown("Thread update held", "Tavern could not send the update to its thread.");
      case "delivery-retry": return shown("Thread update will retry", "Tavern could not send the update and will try again.");
      case "delivery-steer-fallback": return shown("Update queued for the next turn", "The thread could not take the update during this turn.");
      case "held-act-waiting": return shown("Command awaiting approval");
      case "held-act-used": return shown("One-time approval used");
      case "held-act-expired": return shown("One-time approval expired");
      case "raven": case "raven-outcome": {
        const text = get("text") ?? (row.kind === "raven-outcome" ? null : raven?.line ?? null);
        return shown(row.kind === "raven" ? "Raven received" : data.action === "aside" ? "Raven set aside" : "Raven routed",
          row.kind === "raven-outcome" ? text : null, { ...(row.kind === "raven" && text && { source: text }), ...(origin && { intakeId: origin }) });
      }
      case "raven-reply": {
        switch (data.delivery ?? (data.sent === false ? "failed" : undefined)) {
          case "sent": return shown("Raven reply sent", get("body"));
          case "failed": return shown("Raven reply failed", get("body"), { caption: failedDelivery });
          case "attempted": return shown("Raven reply attempted", get("body"), { caption: `No delivery result yet. ${failedDelivery}` });
          case "unconfirmed": return shown("Raven delivery not confirmed", get("body"), { caption: failedDelivery });
          default: return shown("Raven reply · delivery not recorded", get("body"));
        }
      }
      case "ask-answered": {
        const answer = detail(data.answer);
        const where = string(answer.surface);
        const label = where === "timer" ? "Default applied" : where === "slack" ? "Answered from Slack" : where === "thread" ? "Answered in thread" : "Ask answered";
        return shown(label, [ask, string(answer.text), string(answer.note)].filter(Boolean).join(" · "));
      }
      case "ask-opened": case "ask-withdrawn": case "ask-effect-applied": case "ask-effect-superseded": case "ask-effect-failed":
        return shown(words(row.kind.replace("ask-effect-", "decision-")), [ask, get("reason")].filter(Boolean).join(" · "));
      case "held-act-approved": case "held-act-declined": case "held-act-refused-at-use":
        return shown(get("issuer") && !data.rowId ? "Decided alone" : words(row.kind),
          [act && `${row.kind === "held-act-approved" ? "Approved" : row.kind === "held-act-declined" ? "Declined" : "Refused"}: ${act}`, get("check"), get("reason")].filter(Boolean).join(" · "), { decision: true });
      case "work-state": return shown(words(get("to") ?? "Work changed"), workItem?.title ?? null);
      case "forge-event": {
        const event = get("event");
        const label = event === "check-success" ? "Check passed" : event === "check-failure" ? "Check failed" : words(event ?? "Forge update");
        return shown(label, [workItem?.title, deploy?.environment].filter(Boolean).join(" · "),
          typeof data.count === "number" && data.count > 1 ? { count: data.count } : {});
      }
      case "work-planned": return shown("Work planned", (Array.isArray(data.items) ? data.items : [])
        .flatMap(id => typeof id === "string" ? work.get(questId, id)?.title ?? [] : []).join(" · "));
      case "work-unblocked": return shown("Work unblocked", (Array.isArray(data.items) ? data.items : []).flatMap(item => {
        const id = string(detail(item).id);
        const track = string(detail(item).track);
        return (id && work.get(questId, id)?.title) || track || [];
      }).filter((value, index, items) => items.indexOf(value) === index).join(" · "));
      case "done-when-evidence": return shown("Done-when evidence updated", readPlan(db, questId).doneWhen.find(item => item.id === data.id)?.text ?? null);
      case "spend-held": return shown("Spend held", `Spend $${data.usd} of $${data.cap}`);
      case "outpost-quest-started": case "outpost-quest-closed": {
        const childId = get("questId") as QuestId | null;
        const childName = childId && title(childId);
        return shown(words(row.kind), childName || null, childId && childName ? { questId: childId } : {});
      }
      default: return shown(words(row.kind), workItem?.title ?? act ?? get("summary") ?? get("reason") ?? get("error"));
    }
  }

  return { outcome, decisions, history, formatter, presentEvent, startedBy };
}
