import { createHash, randomInt, randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { createHostPort } from "../../host/client";
import type { HostInput } from "../../host-contract";
import { LIMIT_FIELDS, limitMessage, ravenCommandLimits, type LimitValues } from "../../shared/limits";
import { RAVEN_COMMAND_KEYS, RAVEN_ID_CHARS, RAVEN_ID_PATTERN, type Raven, type RavenAnswer, type RavenCommandKey, type RavenInput, type RavenRead, type RavenProgramPins } from "../../shared/raven";
import { questNamesSchema, type Ask } from "../../shared/schema";
import { tags } from "../../shared/contract";
import type { TavernSettings } from "../../shared/settings";
import type { Keeper } from "../keeper/service";
import { isLiveKeeper, isOpenQuest } from "../liveness";
import type { TavernRuntime } from "../runtime";
import { questLinks, ravenMatchReason, routeRaven } from "./links";
import { cleanRavenDiagnostic, validateRavenRead } from "./source";
import { assertRavenAskCurrent, canOfferRavenAsk, describeRavenAsk, ravenCardContent, ravenAskLabel, ravenAskVersion, ravenOptions, type RavenAskOffers } from "./asks";
import { ravenAnswerReceipt } from "../authority";

const hour = 3_600_000, day = 24 * hour;
const address = /^[\t ]*raven@tavern(?=$|[\t ])/i;
const lineBreak = /\r\n|[\r\n\v\f\u0085\u2028\u2029]/;
const firstLine = (text: string) => text.normalize("NFKC").split(lineBreak).find(line => address.test(line));
const clipped = (text: string, limit: number) => Array.from(text.trim()).slice(0, limit).join("");
function replyBody(text: string) {
  return text.split(lineBreak).map(raw => {
    const line = raw.replaceAll("\t", " ").replace(/[\p{Cc}\p{Cf}]/gu, "");
    return line.normalize("NFKC").trimStart().toLowerCase().startsWith("raven@tavern") ? `> ${line}` : line;
  }).join("\n");
}
export function ravenLine(text: string, limit = LIMIT_FIELDS.ravens.lineChars.default) {
  const line = firstLine(text);
  return line === undefined ? null : clipped(line.replace(address, ""), limit);
}
type AnswerPart = { id: string; line: string; handle?: string };
export function splitRavenAnswer(text: string, ids: string[]): AnswerPart[] {
  const lines = text.normalize("NFKC").split(lineBreak);
  const start = lines.findIndex(line => address.test(line));
  const line = start < 0 ? "" : lines.slice(start).join("\n").replace(address, "").trim();
  if (!line) return [];
  const markers = [...line.matchAll(new RegExp(`(?:^|[,;]\\s*)(${RAVEN_ID_PATTERN})(?:\\.([1-9]\\d*))?(?=\\s|$)`, "g"))];
  if (!markers.length || markers[0]!.index !== 0) {
    const numbers = [...line.matchAll(new RegExp("(?<![\\w])(" + RAVEN_ID_PATTERN + ")(?:\\.([1-9]\\d*))?(?=$|[\\s,;!?]|\\.(?!\\d))", "g"))];
    if (numbers.length === 1) {
      const match = numbers[0]!;
      const choice = [line.slice(0, match.index), line.slice(match.index + match[0].length)].join(" ").trim();
      if (choice) return [{ id: match[1]!, ...(match[2] && { handle: match[2] }), line: choice }];
    }
    return !markers.length && !numbers.length && ids.length === 1 ? [{ id: ids[0]!, line }] : [];
  }
  return markers.map((m, i) => ({ id: m[1]!, ...(m[2] ? { handle: m[2] } : {}), line: line.slice(m.index + m[0].length, markers[i + 1]?.index).trim() }));
}

type RavenPush = { ask: Ask; mode: "new" | "updated"; replyTo?: string };
type RavenOperation = { kind: "help" } | { kind: "read"; cursor: string } | { kind: "reply"; id: string; text: string; threadLink?: string } | { kind: "ack"; id: string; link: string };
type IncomingAskAnswer = { answer: RavenAnswer; part: AnswerPart; input: RavenInput; source: string; me: string; offer: RavenAskOffers | undefined; handoffs?: number; single: boolean };

export type RavenSourceState = { cursor: string; at: number | null; error: string | null; failures: number; day: number; count: number };
const emptyState: RavenSourceState = { cursor: "", at: null, error: null, failures: 0, day: 0, count: 0 };
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const commandLimits = ravenCommandLimits.strip();

function ravenAppUrl(server: BbPluginApi["server"]) {
  if (!server) return null;
  for (const get of [() => server.experimental_appUrl, () => server.loopbackBaseUrl]) {
    try {
      const base = get();
      if (!base) continue;
      const url = new URL(base);
      if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) return url;
    } catch { /* The loopback URL may not be bound. */ }
  }
  return null;
}

export class Ravens {
  private readonly replying = new Set<string>();
  private ackBrake = new AbortController();
  private pushBrake = new AbortController();
  private pushWake: ReturnType<typeof setTimeout> | undefined;
  private pushingAsks = false;
  private askPushesChanged = false;
  constructor(private readonly runtime: TavernRuntime) {}
  private get k() { return this.runtime.keeper; }
  private get store() { return this.k.store; }
  private config() { return this.runtime.config().ravens; }
  private pin(key: RavenCommandKey) { return this.store.get("ravenProgramPins", "active")?.[key]; }
  private applyMessage(key: RavenCommandKey) {
    const label = key === "source" ? "reader" : key === "ack" ? "acknowledgement command" : "reply command";
    return `The raven ${label} needs approval. Apply it again in Settings, Ravens.`;
  }
  controlPaths() { const config = this.config(); return [...new Set(RAVEN_COMMAND_KEYS.map(key => config[key]).filter(Boolean))]; }
  cancelAcks(reason: string) {
    this.ackBrake.abort(new Error(reason));
    this.ackBrake = new AbortController();
  }
  cancelAskPushes(reason: string) {
    clearTimeout(this.pushWake);
    this.pushWake = undefined;
    this.pushBrake.abort(new Error(reason));
    this.pushBrake = new AbortController();
  }
  clearAskPushes() {
    for (const job of this.store.all("ravenAskPushes")) this.store.remove("ravenAskPushes", job.askId);
  }
  private limits() { return this.runtime.config().limits.ravens; }
  private invalidate() { this.runtime.bb.rpc.experimental_invalidate([tags.ravens(), tags.room(), tags.attentionCount()]); }
  private topKeeper(threadId: string) {
    const member = this.k.member(threadId);
    return member?.role === "keeper" && !member.leadLinkId ? member : null;
  }
  home(charge = this.config().home) {
    if (!charge) return null;
    const threadId = this.k.succession.current(charge);
    return isLiveKeeper(this.store, this.topKeeper(threadId), "present") ? threadId : null;
  }
  private keeperFacts(member: NonNullable<ReturnType<Ravens["topKeeper"]>>, charge: string) {
    return { charge, name: this.k.name(member), threadId: member.threadId, threadTitle: this.store.runtime(member.threadId).threadTitle?.trim() || null };
  }
  keepers() {
    return this.store.all("members").flatMap(member => {
      const charge = this.store.get("successionThreads", member.threadId)?.chargeId ?? member.threadId;
      return this.home(charge) === member.threadId ? [this.keeperFacts(member, charge)] : [];
    });
  }
  private sourceState(path: string) { return this.store.get("ravenSources", digest(path)) ?? emptyState; }
  cursor(path: string) { return this.sourceState(path).cursor; }
  facts() {
    const state = this.sourceState(this.config().source);
    const undelivered = this.store.all("ravens").flatMap(r => r.state === "undelivered" ? [{ link: r.link, reason: r.outcome ?? r.reason }] : []);
    const answers = this.store.all("ravenAnswers").flatMap(a => a.problem ? [{ link: a.link, reason: a.problem }] : []);
    const { source, reply, ack, home } = this.config();
    const selected = home ? this.topKeeper(this.k.succession.current(home)) : null;
    return { lastGoodRead: state.at, itemsToday: state.day === Math.floor(this.k.now() / day) ? state.count : 0,
      lastError: source && this.pin("source")?.path !== source ? this.applyMessage("source") : state.error,
      replyError: !reply ? null : this.pin("reply")?.path !== reply ? this.applyMessage("reply") : this.store.get("ravenReplyErrors", digest(reply))?.error ?? null,
      ackError: !ack ? null : this.pin("ack")?.path !== ack ? this.applyMessage("ack") : this.store.get("ravenAckErrors", digest(ack))?.error ?? null,
      undelivered: [...undelivered, ...answers].reverse(), keepers: this.keepers(), home: selected ? this.keeperFacts(selected, home) : null };
  }
  ledger(threadId: string) {
    const today = Math.floor(this.k.now() / day) * day;
    return this.store.query("ravens", "keeperThreadId", threadId, -1)
      .filter(r => r.state === "waiting" || r.arrivedAt >= today)
      .sort((a, b) => Number(b.state === "waiting") - Number(a.state === "waiting") || b.arrivedAt - a.arrivedAt);
  }
  private event(type: string, raven: Raven, body: string, actor?: { kind: "agent"; threadId: string }) {
    this.store.event(this.k.now(), raven.keeperThreadId, null, type, body, { ravenId: raven.id }, actor);
  }
  private nextId() {
    const chars = RAVEN_ID_CHARS, size = chars.length ** 4;
    const first = randomInt(size);
    for (let offset = 0; offset < size; offset++) {
      let n = (first + offset) % size, id = "";
      for (let i = 0; i < 4; i++) { id += chars[n % chars.length]; n = Math.floor(n / chars.length); }
      if (/[2-9]/.test(id) && !this.store.get("ravens", id)) return id;
    }
    throw new Error("No unused raven IDs are left.");
  }
  private deliveryProblem(keeper: string) {
    const owners = JSON.stringify(this.store.keeperEventOwners(keeper));
    const row = this.store.db.prepare(`SELECT count(*) AS n FROM tavern_events WHERE type IN ('raven.arrived','raven.assigned')
      AND keeper_thread_id IN (SELECT value FROM json_each(?)) AND at>?`).get(owners, this.k.now() - hour) as { n: number };
    const limit = this.limits().keeperRavensPerHour;
    return row.n < limit ? null : `Too many ravens reached this Keeper in the last hour. ${limitMessage("limits.ravens.keeperRavensPerHour", limit)}`;
  }
  private assign(raven: Raven, keeper: string, alreadyRecorded = false) {
    const outcome = this.deliveryProblem(keeper);
    const next: Raven = { ...raven, keeperThreadId: keeper, assignedAt: outcome ? null : this.k.now(),
      state: outcome ? "undelivered" : "waiting", outcome };
    this.store.put("ravens", next.id, next);
    this.event(next.state === "waiting" ? (alreadyRecorded ? "raven.assigned" : "raven.arrived") : "raven.undelivered", next, next.outcome ?? `Raven ${next.id} is waiting (unverified).`);
    return next;
  }
  deliverHome() {
    const home = this.home();
    if (!home || this.runtime.stopAll.reason() || this.runtime.config().tavern.paused) return;
    const waiting = waitingForRavenHome(this.store);
    if (!waiting.length) return;
    this.store.atomic(() => {
      for (const raven of waiting) {
        const reason = raven.matches ? ravenMatchReason(raven.matches) : raven.reason;
        this.assign({ ...raven, reason }, home, true);
      }
    });
    this.invalidate();
  }
  dropWaiting(id: string) {
    const raven = this.store.get("ravens", id);
    if (raven?.state !== "waiting-home") throw new Error("This raven is no longer waiting for a home thread.");
    this.setAside(raven, "You set this raven aside.");
  }
  private setAside(raven: Raven, reason: string, threadId?: string) {
    this.store.atomic(() => {
      this.store.put("ravens", raven.id, { ...raven, state: "set-aside", outcome: reason });
      const quest = raven.questId && this.store.get("quests", raven.questId);
      if (quest && quest.pendingRavenId === raven.id) {
        const { pendingRavenId: _, ...next } = quest;
        this.store.put("quests", quest.id, next);
      }
      this.event("raven.set-aside", raven, reason, threadId ? { kind: "agent", threadId } : undefined);
    });
    this.invalidate();
  }
  dismiss(threadId: string, id: string, reason: string) { this.setAside(this.owned(threadId, id), reason, threadId); }
  private owned(threadId: string, id: string, reply = false) {
    this.runtime.stopAll.assertRunning();
    this.k.require(threadId, "keeper");
    const raven = this.store.get("ravens", id);
    if (!raven || raven.keeperThreadId !== threadId || (reply ? raven.assignedAt === null : !isOpenRaven(this.k, raven))) throw new Error("Only the Keeper holding this open raven can act on it.");
    return raven;
  }
  async takeUp(threadId: string, id: string, target: { boardQuestId: string } | { title: string; short: string }) {
    const raven = this.owned(threadId, id);
    if (raven.state !== "waiting") throw new Error("This raven was already taken up.");
    if (!("boardQuestId" in target)) {
      const names = questNamesSchema.parse(target);
      const quest = await this.k.openQuestFromRaven(threadId, id, names.title, names.short, () => this.runtime.stopAll.assertRunning());
      this.invalidate();
      return quest;
    }
    const quest = this.k.liveQuest(threadId, target.boardQuestId);
    if (quest.keeperThreadId !== threadId || this.k.member(threadId)?.leadLinkId) throw new Error("Take the raven up only on one of your own top-level quests.");
    if (quest.phase === "closing") throw new Error("Wait for the user to settle the closing card before changing this quest.");
    if (quest.pendingRavenId) throw new Error("Propose the plan for the current raven, or set that raven aside first.");
    this.store.atomic(() => {
      this.store.put("quests", quest.id, { ...quest, pendingRavenId: id });
      this.store.put("ravens", id, { ...raven, state: "accepted", questId: quest.id, outcome: `Taken up for the next plan of ${quest.title}.` });
      this.event("raven.accepted", raven, `Taken up for ${quest.title}.`, { kind: "agent", threadId });
    });
    this.runtime.bb.rpc.experimental_invalidate([tags.boardQuest(quest.id), tags.thread(threadId)]);
    this.invalidate();
    return this.k.quest(quest.id);
  }
  hand(threadId: string, id: string, target: string, reason: string, questId?: string) {
    const raven = this.owned(threadId, id);
    if (this.runtime.config().tavern.paused) throw new Error("Tavern is paused; resume it before handing off a raven.");
    const home = this.home();
    if (!home || (threadId !== home && (target !== home || !raven.handoffs))) throw new Error("Only the home thread can hand a raven out. A receiving Keeper can only hand it back home.");
    if (threadId === target || !isLiveKeeper(this.store, this.topKeeper(target), "present") ||
      this.k.succession.current(target) !== target) throw new Error("Choose another live top-level Keeper by its current thread ID.");
    if (this.replying.has(threadId)) throw new Error("Wait for the reply in flight before handing off a raven.");
    this.runtime.succession.state.assertMutable(target);
    if (questId) {
      const quest = this.store.get("quests", questId);
      if (!isOpenQuest(quest) || quest.keeperThreadId !== target) throw new Error("The quest must be open and belong to the receiving Keeper.");
    }
    const handoffs = (raven.handoffs ?? 0) + 1;
    const { handoffsPerRaven, lineChars } = this.limits();
    if (handoffs > handoffsPerRaven) throw new Error(`This raven has reached its hand-off limit. ${limitMessage("limits.ravens.handoffsPerRaven", handoffsPerRaven)}`);
    const problem = this.deliveryProblem(target);
    if (problem) throw new Error(problem);
    const at = this.k.now();
    const offer = this.store.get("ravenAskOffers", id);
    const next: Raven = { ...raven, keeperThreadId: target, assignedAt: at, state: "waiting", questId: questId ?? null, handoffs, outcome: null,
      nextAskHandle: Math.max(raven.nextAskHandle ?? 1, offer?.nextHandle ?? 1) };
    const data = { ravenId: id, fromKeeperThreadId: threadId, toKeeperThreadId: target, handoffs, reason: clipped(reason, lineChars) };
    const actor = { kind: "agent" as const, threadId };
    this.store.atomic(() => {
      const oldQuest = raven.questId && this.store.get("quests", raven.questId);
      if (oldQuest && oldQuest.pendingRavenId === id) {
        const { pendingRavenId: _, ...rest } = oldQuest;
        this.store.put("quests", rest.id, rest);
      }
      // Never reuse a handle that was visible to the sender before the transfer.
      if (offer) this.store.put("ravenAskOffers", id, { ...offer, entries: [] });
      this.store.put("ravens", id, next);
      this.store.event(at, threadId, raven.questId, "raven.handed", `Handed raven ${id} to another Keeper thread.`, data, actor);
      this.store.event(at, target, next.questId, "raven.assigned", `Received raven ${id} from another Keeper thread (unverified).`, data, actor);
    });
    this.runtime.bb.rpc.experimental_invalidate([tags.thread(threadId), tags.thread(target), ...(raven.questId ? [tags.boardQuest(raven.questId)] : [])]);
    this.invalidate();
    return next;
  }
  private askQuest(raven: Raven) {
    const id = raven.questId ?? (raven.matchedQuestIds.length === 1 ? raven.matchedQuestIds[0] : undefined);
    const quest = id && this.store.get("quests", id);
    return quest && isOpenQuest(quest) && quest.keeperThreadId === raven.keeperThreadId ? quest.id : null;
  }
  private openAsks(raven: Raven) {
    const id = this.askQuest(raven);
    return id && raven.keeperThreadId ? this.store.openAsks(raven.keeperThreadId, id).filter(canOfferRavenAsk) : [];
  }
  private addAnswer(source: string, me: string, input: RavenInput, { lineChars }: LimitValues["ravens"], pending: IncomingAskAnswer[]) {
    const parts = input.line === null ? [] : splitRavenAnswer(input.line, input.ravenIds);
    const distinct = new Set<string>();
    for (const part of parts.length ? parts : [{ id: null, line: null, handle: undefined }]) {
      if (part.id && distinct.has(part.id)) continue;
      if (part.id) distinct.add(part.id);
      const id = digest(source, me, input.id, part.id ?? "");
      if (this.store.get("ravenAnswers", id)) continue;
      const raven = part.id && this.store.get("ravens", part.id);
      const owner = raven && isOpenRaven(this.k, raven) ? raven.keeperThreadId : null;
      const keeperThreadId = owner && isLiveKeeper(this.store, this.k.member(owner), "present") ? owner : null;
      const problem = keeperThreadId ? null : part.id ? `Raven ${part.id} is closed, unknown or has no receiving Keeper.` : "The answer did not name a raven ID.";
      const thread = input.typed && input.replyThread && input.ravenIds.length === 1 && input.ravenIds[0] === part.id
        ? { url: input.replyThread, source: digest(source), handles: input.ravenAskHandles ?? [] } : undefined;
      const answer: RavenAnswer = { id, ravenId: part.id, keeperThreadId, at: input.at, link: input.link, line: keeperThreadId && part.line !== null ? clipped(part.line, lineChars) : null, problem,
        ...(thread && { replyThread: thread }) };
      const offer = part.id ? this.store.get("ravenAskOffers", part.id) ?? undefined : undefined;
      if (keeperThreadId && part.id && part.line !== null && input.typed === true && source === this.config().source && this.config().answerAsks && (offer || part.handle)) {
        this.store.put("ravenAnswers", id, answer);
        pending.push({ answer, part: { ...part, id: part.id, line: part.line }, input, source, me, offer,
          handoffs: raven ? raven.handoffs : undefined, single: parts.filter(p => p.id === part.id).length === 1 });
      } else this.contextAnswer(answer);
    }
  }
  private contextAnswer(answer: RavenAnswer) {
    if (answer.keeperThreadId && answer.ravenId && !answer.applied) {
      const now = this.k.now(), { contextAnswersPerRavenPerHour: limit } = this.limits();
      const { n } = this.store.db.prepare(`SELECT count(*) AS n FROM tavern_records WHERE kind='ravenAnswers'
        AND json_extract(data,'$.ravenId')=? AND json_extract(data,'$.contextDeliveredAt')>?`).get(answer.ravenId, now - hour) as { n: number };
      if (n >= limit) {
        this.store.put("ravenAnswers", answer.id, { ...answer, line: null,
          problem: answer.problem ?? `Too many context answers reached this raven in the last hour. ${limitMessage("limits.ravens.contextAnswersPerRavenPerHour", limit)}` });
        return;
      }
      answer = { ...answer, contextDeliveredAt: now };
    }
    this.store.put("ravenAnswers", answer.id, answer);
    this.answerNews(answer);
  }
  private answerNews(answer: RavenAnswer) {
    this.store.event(this.k.now(), answer.keeperThreadId ?? this.home(), null,
      answer.keeperThreadId ? "raven.answer" : "raven.undelivered", answer.feedback ?? answer.problem ?? `Unverified answer for raven ${answer.ravenId}.`, { ravenAnswerId: answer.id });
  }
  private async applyAskAnswers(pending: IncomingAskAnswer[]) {
    for (const { answer, part, input, source, me, offer, handoffs, single } of pending) {
      try {
        this.runtime.stopAll.assertRunning();
        if (this.config().source !== source || !this.config().answerAsks) throw new Error("The raven source or ask setting changed. Open the Tavern card.");
        const raven = this.store.get("ravens", part.id);
        if (!raven || !isOpenRaven(this.k, raven) || raven.keeperThreadId !== answer.keeperThreadId || raven.handoffs !== handoffs)
          throw new Error("This raven is no longer open with that Keeper.");
        const asks = new Map(this.openAsks(raven).map(ask => [ask.id, ask]));
        const entries = offer?.source === source ? offer.entries : [];
        const anchored = input.ravenIds.length === 1 && input.ravenIds[0] === part.id ? input.ravenAskHandles : undefined;
        const current = entries.flatMap(entry => {
          const ask = asks.get(entry.askId);
          if (!ask || input.at <= entry.sentAt) return [];
          try { assertRavenAskCurrent(ask, entry.version, input.at, this.k.now()); }
          catch { return []; }
          return [{ ask, entry }];
        });
        if (!single || Array.from(input.line!).length > this.limits().lineChars) {
          answer.choiceHint = true;
          throw new Error("Give one short choice for this raven.");
        }
        const candidates = part.handle ? current.filter(({ entry }) => String(entry.handle) === part.handle) :
          raven.handoffs ? [] : current.filter(({ entry }) => !anchored || anchored.includes(entry.handle));
        const matches = candidates.flatMap(({ ask, entry }) => ravenOptions(ask, part.line).map(option => ({ ask, entry, option })));
        if (matches.length !== 1) {
          answer.choiceHint = true;
          throw new Error(matches.length ? "That answer matches more than one choice." : "No choice was applied.");
        }
        const { ask, entry, option } = matches[0]!;
        const receipt = ravenAnswerReceipt(input, me, ask.id, raven.id, entry.version);
        if (!receipt) throw new Error("Only your own typed reply can answer an ask.");
        const { answersPerRaven } = this.limits();
        const { n } = this.store.db.prepare(`SELECT count(*) AS n FROM tavern_records WHERE kind='ravenAnswers'
          AND json_extract(data,'$.ravenId')=? AND json_extract(data,'$.applied')=1`).get(raven.id) as { n: number };
        if (n >= answersPerRaven) throw new Error(`Raven ${raven.id} has reached its ask answer limit. ${limitMessage("limits.ravens.answersPerRaven", answersPerRaven)}`);
        const result = await this.runtime.answerAsk(ask.id, option.id, null, "raven", true, receipt.surface, receipt);
        answer.applied = true;
        if (!result.clusterGrantError) {
          const { lineChars } = this.limits();
          answer.feedback = `Applied “${clipped(option.label, lineChars)}” to “${clipped(ask.question, lineChars)}”`;
        }
        this.store.put("ravenAnswers", answer.id, answer);
        this.queueAskPush(ask.id, answer.replyThread ? answer.id : undefined);
        if (result.clusterGrantError) throw new Error(result.clusterGrantError);
        void this.runtime.wakeKeeper(ask.keeperThreadId, "user answered via raven");
      } catch (error) {
        const problem = cleanRavenDiagnostic(error instanceof Error ? error.message : "The ask could not be answered.", this.limits().stderrBytes);
        this.contextAnswer({ ...answer, problem });
      }
    }
    this.invalidate();
  }
  ingest(path: string, read: RavenRead, signal?: AbortSignal) {
    if (this.runtime.stopAll.reason()) return;
    const limits = this.limits();
    const result = validateRavenRead(read, limits);
    const now = this.k.now(), date = Math.floor(now / day), prior = this.sourceState(path);
    const alreadyWaiting = this.store.db.prepare(`SELECT 1 FROM tavern_records WHERE kind='ravens' AND json_extract(data,'$.state')='waiting-home' LIMIT 1`).get();
    let firstWaiting: string | undefined, hasRaven = false;
    const { home: charge, ack } = this.config(), home = this.home(charge);
    const pending: IncomingAskAnswer[] = [], toAck: Raven[] = [];
    let count = prior.day === date ? prior.count : 0;
    this.store.atomic(() => {
      const expired = this.store.db.prepare(`SELECT id FROM tavern_records WHERE kind='ravenSeen' AND json_extract(data,'$.at')<=?`).all(now - limits.dedupeHours * hour) as { id: string }[];
      for (const row of expired) this.store.remove("ravenSeen", row.id);
      let index: ReturnType<typeof questLinks> | undefined;
      for (const input of result.items) {
        if (input.by !== result.me) continue;
        const seen = digest(path, result.me, input.id);
        if (this.store.get("ravenSeen", seen)) continue;
        this.store.put("ravenSeen", seen, { at: now });
        count++;
        if (input.kind === "answer") { this.addAnswer(path, result.me, input, limits, pending); continue; }
        const line = input.line === null ? null : ravenLine(input.line, limits.lineChars);
        if (input.line !== null && line === null) continue;
        hasRaven = true;
        const links = [...new Set(input.links)].slice(0, limits.linksPerRaven);
        const route = routeRaven([input.link, ...links], index ??= questLinks(this.k), home, !!charge);
        const keeper = route.keeper && isLiveKeeper(this.store, this.k.member(route.keeper), "present") ? route.keeper : null;
        const raven: Raven = { id: this.nextId(), keeperThreadId: null, assignedAt: null, at: input.at, arrivedAt: now, link: input.link,
          links, line, matchedQuestIds: route.questIds, matches: route.matches,
          reason: keeper ? route.reason : charge ? "The home thread is unavailable." : "No home thread is set.",
          state: "waiting-home", outcome: null, questId: null, reply: null,
          ...(input.typed && line !== null && input.replyThread && { sourceThread: { url: input.replyThread, source: digest(path) } }) };
        if (keeper) {
          const assigned = this.assign(raven, keeper);
          if (ack && assigned.state === "waiting") toAck.push(assigned);
        } else {
          this.store.put("ravens", raven.id, raven);
          this.event("raven.arrived", raven, `Waiting for a home thread. ${raven.reason}`);
          firstWaiting ??= raven.id;
          if (ack) toAck.push(raven);
        }
      }
      this.store.put("ravenSources", digest(path), { cursor: result.cursor, at: now, error: null, failures: 0, day: date, count });
    });
    if (hasRaven) this.invalidate();
    else this.runtime.bb.rpc.experimental_invalidate([tags.ravens()]);
    if (!alreadyWaiting && firstWaiting)
      void this.runtime.push(null, "A raven is waiting for a home thread", "Choose a home thread or set the raven aside in Tavern's common room.", `raven-home:${firstWaiting}`)
        .catch(error => this.runtime.bb.log.warn(`Tavern raven alert: ${String(error)}`));
    if (toAck.length) {
      const brake = this.ackBrake.signal;
      void this.acknowledge(path, ack, toAck, signal ? AbortSignal.any([brake, signal]) : brake)
        .catch(error => this.runtime.bb.log.warn(`Tavern could not record a raven acknowledgement: ${String(error)}`));
    }
    if (pending.length) return this.applyAskAnswers(pending);
  }
  private async acknowledge(source: string, path: string, ravens: Raven[], signal: AbortSignal) {
    const sourceKey = digest(source), ackKey = digest(path);
    const attempts = this.store.db.prepare(`SELECT count(*) AS n FROM tavern_events
      WHERE at>? AND type='raven.ack-attempted' AND json_extract(data,'$.source')=?`);
    for (const { id, link } of ravens) {
      let result: Pick<Raven, "ackError" | "ackedAt">;
      try {
        signal.throwIfAborted();
        this.runtime.stopAll.assertRunning();
        if (this.runtime.config().tavern.paused) throw new Error("Acknowledgement held because Tavern is paused.");
        const config = this.config();
        if (source !== config.source || path !== config.ack) throw new Error("The raven source or acknowledgement command changed before it ran.");
        const now = this.k.now(), { acksPerSourcePerHour: limit } = this.limits();
        const { n } = attempts.get(now - hour, sourceKey) as { n: number };
        if (n >= limit) throw new Error(`This raven source has reached its hourly acknowledgement limit. ${limitMessage("limits.ravens.acksPerSourcePerHour", limit)}`);
        this.store.event(now, null, null, "raven.ack-attempted", "Raven acknowledgement attempted.", { ravenId: id, source: sourceKey });
        await this.command(path, { kind: "ack", id, link }, signal);
        result = { ackedAt: this.k.now() };
      } catch (error) {
        const fallback = "The raven acknowledgement failed.";
        const message = signal.aborted ? signal.reason : error;
        result = { ackError: cleanRavenDiagnostic(message instanceof Error ? message.message : fallback, this.limits().stderrBytes) || fallback };
      }
      this.store.atomic(() => {
        const current = this.store.get("ravens", id);
        if (!current) return;
        this.store.put("ravens", id, { ...current, ...result });
        if (result.ackError) this.store.put("ravenAckErrors", ackKey, { error: result.ackError });
        else this.store.remove("ravenAckErrors", ackKey);
      });
      this.runtime.bb.rpc.experimental_invalidate([tags.ravens()]);
    }
  }
  private async command(path: string, operation: RavenOperation, signal?: AbortSignal) {
    const { bb } = this.runtime, settings = this.limits();
    const key = operation.kind === "help" ? null : operation.kind === "read" ? "source" : operation.kind;
    const pinned = key ? this.pin(key) : null;
    if (key && pinned?.path !== path) throw new Error(this.applyMessage(key));
    const limits = commandLimits.parse(settings);
    const timeoutMs = settings.commandTimeoutMs + settings.hostGraceMs;
    const deadline = AbortSignal.timeout(timeoutMs);
    const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const { primaryHostId: hostId } = await bb.sdk.system.config({ signal: bounded });
    if (!hostId) throw new Error("No primary host is available for the raven command.");
    const [host, projects] = await Promise.all([bb.sdk.hosts.get({ hostId, signal: bounded }), bb.sdk.projects.list({ includePersonal: true, signal: bounded })]);
    const blockedRoots = projects.flatMap(project => project.sources.filter(src => src.hostId === hostId).map(src => src.path));
    if (host.threadStorageRootPath) blockedRoots.push(host.threadStorageRootPath);
    const limit = 100;
    for (let offset = 0; ; offset += limit) {
      const batch = await bb.sdk.environments.list({ hostId, limit, offset, signal: bounded });
      for (const env of batch) if (env.path) blockedRoots.push(env.path);
      if (batch.length < limit) break;
    }
    bounded.throwIfAborted();
    if (operation.kind !== "help" && this.runtime.stopAll.reason()) throw new Error("Stop all is active.");
    if (operation.kind === "ack" && this.runtime.config().tavern.paused) throw new Error("Acknowledgement held because Tavern is paused.");
    if (key && this.config()[key] !== path) throw new Error("The raven command changed before it ran.");
    if (key && JSON.stringify(pinned) !== JSON.stringify(this.pin(key))) throw new Error("The raven command approval changed before it ran.");
    let wire: HostInput<"ravenCommand">["operation"];
    if (operation.kind === "help") wire = operation;
    else {
      if (!pinned || pinned.path !== path || pinned.hostId !== hostId) throw new Error(this.applyMessage(key!));
      wire = { ...operation, pin: pinned.pin };
    }
    const result = await createHostPort(bb).call(hostId, "ravenCommand", { path, operation: wire, blockedRoots, limits }, { signal: bounded, timeoutMs });
    if (key && JSON.stringify(pinned) !== JSON.stringify(this.pin(key))) throw new Error("The raven command approval changed while it was running.");
    return { ...result, hostId };
  }
  async preflight(next: TavernSettings["ravens"], patch: Partial<TavernSettings["ravens"]>, signal?: AbortSignal): Promise<RavenProgramPins> {
    if (patch.home !== undefined && next.home && !this.keepers().some(keeper => keeper.charge === next.home)) throw new Error("Choose a live top-level Keeper thread for the home.");
    const pins: RavenProgramPins = {};
    const checked = new Map<string, NonNullable<RavenProgramPins["source"]>>();
    for (const key of RAVEN_COMMAND_KEYS) {
      if (patch[key] === undefined) continue;
      const path = next[key];
      if (!path) { pins[key] = null; continue; }
      let value = checked.get(path);
      if (!value) {
        const { hostId, pin, replyFormat } = await this.command(path, { kind: "help" }, signal);
        if (!pin) throw new Error("The host did not return a raven command fingerprint.");
        checked.set(path, value = { path, hostId, pin, ...(replyFormat && { replyFormat }) });
      }
      pins[key] = key === "reply" ? value : { path: value.path, hostId: value.hostId, pin: value.pin };
    }
    return pins;
  }
  async poll(signal: AbortSignal) {
    const path = this.config().source;
    const { readIntervalMs, readJitterMs, backoffMinMs, backoffMaxMs, stderrBytes } = this.limits();
    if (signal.aborted || this.runtime.stopAll.reason()) return readIntervalMs;
    this.deliverHome();
    this.startAskPushes(signal);
    if (!path) return readIntervalMs;
    try {
      const output = await this.command(path, { kind: "read", cursor: this.cursor(path) }, signal);
      if (!output.read) throw new Error("The raven reader did not return a result.");
      if (!signal.aborted && path === this.config().source) await this.ingest(path, output.read, signal);
      const jitter = Math.min(readJitterMs, readIntervalMs - 1);
      return readIntervalMs + randomInt(-jitter, jitter + 1);
    } catch (error) {
      if (signal.aborted || path !== this.config().source || this.runtime.stopAll.reason()) return readIntervalMs;
      const prior = this.sourceState(path), failures = prior.failures + 1;
      const message = error instanceof Error ? error.message : "The raven reader failed.";
      this.store.put("ravenSources", digest(path), { ...prior, failures, error: cleanRavenDiagnostic(message, stderrBytes) || "The raven reader failed." });
      this.runtime.bb.rpc.experimental_invalidate([tags.ravens()]);
      return Math.min(backoffMaxMs, backoffMinMs * 2 ** (failures - 1));
    }
  }
  private pushConnection() {
    const { pushAsks, answerAsks, source, reply } = this.config();
    return pushAsks === "raven-quests" && answerAsks && source && reply ? digest(source, reply) : null;
  }
  private latestQuestRaven(ask: Ask) {
    const quest = ask.boardQuestId ? this.store.get("quests", ask.boardQuestId) : null;
    if (!quest || quest.keeperThreadId !== ask.keeperThreadId) return null;
    const latest = this.store.db.prepare(`SELECT id FROM tavern_records WHERE kind='ravens'
      AND json_extract(data,'$.keeperThreadId')=? AND json_extract(data,'$.state')='accepted'
      AND (json_extract(data,'$.questId')=? OR id=?) ORDER BY json_extract(data,'$.arrivedAt') DESC, rowid DESC LIMIT 1`)
      .get(ask.keeperThreadId, quest.id, quest.originRavenId ?? "") as { id: string } | undefined;
    return latest ? this.store.get("ravens", latest.id) : null;
  }
  private offeredRaven(ask: Ask) {
    const found = this.store.db.prepare(`SELECT r.id FROM tavern_records o
      JOIN json_each(o.data,'$.entries') e
      JOIN tavern_records r ON r.kind='ravens' AND r.id=o.id
      WHERE o.kind='ravenAskOffers' AND json_extract(o.data,'$.source')=?
        AND json_extract(e.value,'$.askId')=? AND json_extract(r.data,'$.keeperThreadId')=?
      ORDER BY r.rowid DESC LIMIT 1`).get(this.config().source, ask.id, ask.keeperThreadId) as { id: string } | undefined;
    return found ? this.store.get("ravens", found.id) : null;
  }
  queueAskPush(askId: string, replyTo?: string) {
    const connection = this.pushConnection();
    if (!connection) return;
    const ask = this.store.get("asks", askId);
    if (!ask?.boardQuestId) return;
    if (canOfferRavenAsk(ask) ? !this.latestQuestRaven(ask) :
      !this.store.get("ravenAskPushes", askId) && !this.offeredRaven(ask)) return;
    this.store.put("ravenAskPushes", askId, { askId, connection, token: randomUUID(), ...(replyTo && { replyTo }) });
    queueMicrotask(() => this.startAskPushes());
  }
  keeperWentIdle() {
    if (this.pushWake) this.startAskPushes();
  }
  private startAskPushes(signal?: AbortSignal) {
    if (this.runtime.stopAll.reason() || this.runtime.config().tavern.paused || !this.pushConnection() || signal?.aborted) return;
    if (this.pushingAsks) { this.askPushesChanged = true; return; }
    clearTimeout(this.pushWake);
    this.pushWake = undefined;
    const brake = this.pushBrake.signal;
    void this.pushAsks(signal ? AbortSignal.any([brake, signal]) : brake)
      .catch(error => this.runtime.bb.log.warn(`Tavern raven ask push: ${String(error)}`));
  }
  private keeperHandlingRaven(threadId: string, raven: Raven) {
    return this.k.member(threadId)?.state === "working" || !raven.reply ||
      !this.store.db.prepare(`SELECT 1 FROM tavern_events WHERE type='raven.replied' AND keeper_thread_id=? AND at>=?
        AND json_extract(data,'$.ravenId')=? AND json_extract(actor,'$.kind')='agent' LIMIT 1`)
        .get(threadId, raven.assignedAt, raven.id);
  }
  private async pushAsks(signal: AbortSignal) {
    this.pushingAsks = true;
    let wakeAt = Infinity;
    try {
      do {
        wakeAt = Infinity;
        this.askPushesChanged = false;
        for (const job of this.store.all("ravenAskPushes")) {
          if (signal.aborted || this.runtime.stopAll.reason() || this.runtime.config().tavern.paused) return;
          if (this.store.get("ravenAskPushes", job.askId)?.token !== job.token) continue;
          const ask = job.connection === this.pushConnection() ? this.store.get("asks", job.askId) : null;
          const fresh = ask && canOfferRavenAsk(ask) && (ask.proceedAt === null || ask.proceedAt > this.k.now());
          const raven = ask && (fresh ? this.latestQuestRaven(ask) : this.offeredRaven(ask));
          if (ask && raven && this.replying.has(ask.keeperThreadId)) continue;
          if (ask && raven && (!fresh || isOpenRaven(this.k, raven)) && isLiveKeeper(this.store, this.k.member(ask.keeperThreadId), "present")) {
            const prior = this.store.get("ravenAskOffers", raven.id);
            const alreadyOffered = fresh && prior?.source === this.config().source && prior.entries.some(entry => entry.version === ravenAskVersion(ask));
            if (!alreadyOffered) {
              const mode = !fresh || this.offeredRaven(ask) ? "updated" : "new";
              const holdUntil = ask.createdAt + this.limits().pushHoldSeconds * 1000;
              if (mode === "new" && holdUntil > this.k.now() && this.keeperHandlingRaven(ask.keeperThreadId, raven)) {
                wakeAt = Math.min(wakeAt, holdUntil);
                continue;
              }
              const quest = ask.boardQuestId ? this.store.get("quests", ask.boardQuestId) : null;
              const previous = prior?.entries.find(entry => entry.askId === ask.id);
              const oldLine = previous ? ` (${raven.id}.${previous.handle})` : "";
              const replaced = ask.replacedByAskId || ask.kind === "greenlight" && ask.withdrawnCause === "plan-superseded";
              const body = fresh ? `${mode === "new" ? "New" : "Updated"} ask on ${quest?.title ?? "your quest"}${previous ? `. Replaces ${raven.id}.${previous.handle}.` : ""}` :
                ask.state === "withdrawn" ? `${replaced ? "Replaced" : "Withdrawn"}${oldLine}: ${ask.question}` :
                ask.answer?.via === "raven" ? "Answer recorded." :
                ask.state === "answered" ? `Answered in Tavern: ${ask.question}` : `No longer open to answer: ${ask.question}`;
              const path = this.config().reply;
              try { await this.sendReply(ask.keeperThreadId, raven, body, signal, { ask, mode, replyTo: job.replyTo }); }
              catch (error) {
                if (!signal.aborted) this.recordReplyError(path, error, raven.id);
              }
            }
          }
          if (this.store.get("ravenAskPushes", job.askId)?.token === job.token) this.store.remove("ravenAskPushes", job.askId);
        }
      } while (this.askPushesChanged && !signal.aborted);
    } finally {
      this.pushingAsks = false;
      if (!signal.aborted && Number.isFinite(wakeAt)) {
        this.pushWake = setTimeout(() => {
          this.pushWake = undefined;
          this.startAskPushes(signal);
        }, Math.max(0, wakeAt - this.k.now())).unref();
      }
    }
  }
  private recordReplyError(path: string, error: unknown, pushedRavenId?: string) {
    const fallback = pushedRavenId ? "The raven ask push failed." : "The raven reply failed.";
    const message = cleanRavenDiagnostic(error instanceof Error ? error.message : fallback, this.limits().stderrBytes) || fallback;
    this.store.atomic(() => {
      this.store.put("ravenReplyErrors", digest(path), { error: message });
      const raven = pushedRavenId && this.store.get("ravens", pushedRavenId);
      if (raven) this.store.put("ravens", raven.id, { ...raven, pushError: message });
    });
    this.invalidate();
  }
  async reply(threadId: string, id: string, text: string, signal: AbortSignal, replyTo?: string) {
    return this.sendReply(threadId, this.owned(threadId, id, true), text, signal, undefined, replyTo);
  }
  private async sendReply(threadId: string, raven: Raven, text: string, signal: AbortSignal, push?: RavenPush, replyTo = push?.replyTo) {
    const { id } = raven;
    if (this.replying.has(threadId)) throw new Error("This raven already has a reply in flight.");
    this.replying.add(threadId);
    try {
      const home = this.home() === threadId;
      const { source, reply: path, answerAsks } = this.config();
      const priorOffer = this.store.get("ravenAskOffers", id);
      const allAnswers = this.store.all("ravenAnswers"), sourceKey = digest(source);
      const related = allAnswers.filter(a => a.ravenId === id && a.keeperThreadId === threadId);
      const threads = related.filter(a => a.replyThread?.source === sourceKey);
      const named = replyTo ? threads.find(a => a.id === replyTo) : undefined;
      if (replyTo && !named) throw new Error("Choose a replyTo from this raven and source.");
      const latest = (answers: RavenAnswer[]) => answers.reduce<RavenAnswer | undefined>((last, item) => !last || item.at >= last.at ? item : last, undefined);
      const handle = push && priorOffer?.entries.find(entry => entry.askId === push.ask.id)?.handle;
      const sameAsk = handle ? latest(threads.filter(a => a.replyThread?.handles.includes(handle))) : undefined;
      const sourceThread = raven.sourceThread?.source === sourceKey ? raven.sourceThread.url : undefined;
      const target = sameAsk ?? latest(threads.filter(a => a.notifiedAt === undefined)) ?? (push ? latest(threads) : undefined);
      const threadLink = named?.replyThread?.url ?? sourceThread ?? target?.replyThread?.url;
      const defaultThread = !threadLink || threadLink === sourceThread;
      const eligible = related.filter(a => a.notifiedAt === undefined && (a.replyThread
        ? a.replyThread.url === threadLink && a.replyThread.source === sourceKey : defaultThread));
      const notices = [...eligible, ...(defaultThread && home ? allAnswers.filter(a => !a.keeperThreadId && a.notifiedAt === undefined) : [])].filter(a => a.problem || a.feedback);
      const member = this.k.require(threadId, "keeper");
      const app = ravenAppUrl(this.runtime.bb.server);
      const url = (relative: string) => app ? new URL(relative, app).href : null;
      const card = url(`/plugins/tavern/tavern/raven/${id}`);
      const projectId = this.store.runtime(threadId).projectId;
      const threadUrl = url(`${projectId ? `/projects/${encodeURIComponent(projectId)}` : ""}/threads/${encodeURIComponent(threadId)}`);
      const questId = push?.ask.boardQuestId ?? this.askQuest(raven), quest = questId ? this.store.get("quests", questId) : null;
      const name = this.k.name(member).split(lineBreak).join(" ").replace(/[\p{Cc}\p{Cf}]/gu, "");
      const sentAt = this.k.now();
      let nextHandle = Math.max(raven.nextAskHandle ?? 1, priorOffer?.nextHandle ?? 1);
      const notice = (applied: boolean) => [...new Set(notices.filter(a => !!a.keeperThreadId === applied).map(a => a.problem).filter(Boolean))].join(" ");
      const notDelivered = notice(false), notApplied = notice(true);
      const feedback = notices.flatMap(a => a.feedback ? [a.feedback] : []);
      const choiceHint = notices.some(a => a.choiceHint);
      const noChoices = "Open the current Tavern card to choose.";
      const tail = (hint: string) => (notDelivered ? `\nNot delivered: ${notDelivered}` : "") +
        (notApplied ? `\nNot applied: ${notApplied}${hint ? " " + hint : ""}` : "") + feedback.map(message => `\n${message}`).join("");
      const body = replyBody(text);
      const base = `[raven ${id}] ${name}: ${body}` + (card ? `\n\nOpen the card in Tavern: ${card}` : "");
      const heading = `\n\nOpen asks (reply with raven@tavern ${id}.<ask number> <option>):\n`;
      const omitted = "\nSome asks did not fit. Open the Tavern card to review them.";
      const open = path && source && answerAsks && isOpenRaven(this.k, raven) ? this.openAsks(raven) : [];
      const asks = push ? open.filter(ask => ask.id === push.ask.id && canOfferRavenAsk(push.ask)) : open;
      const openVersions = new Map(open.map(ask => [ask.id, ravenAskVersion(ask)]));
      const entries: RavenAskOffers["entries"] = [], listed: Array<{ ask: Ask; handle: number }> = [];
      let listing = "";
      const { askListingChars } = this.limits();
      const budget = askListingChars - Array.from(base + heading + tail(choiceHint ? noChoices : "") + omitted).length;
      let used = 0;
      for (const ask of asks) {
        const version = openVersions.get(ask.id)!;
        const previous = priorOffer?.entries.find(entry => priorOffer.source === source && entry.version === version);
        const handle = previous?.handle ?? nextHandle;
        const section = (listing ? "\n\n" : "") + replyBody(describeRavenAsk(id, ask, handle));
        const size = Array.from(section).length;
        if (used + size > budget) continue;
        if (!previous) nextHandle++;
        listing += section;
        used += size;
        entries.push({ askId: ask.id, version, handle, sentAt: previous?.sentAt ?? sentAt });
        listed.push({ ask, handle });
      }
      if (push && canOfferRavenAsk(push.ask) && !entries.length) throw new Error("The ask did not fit in a raven reply. Open the Tavern card.");
      const answerLine = (handle: number, optionId: string) => `raven@tavern ${id}.${handle} ${optionId}`;
      const content = base + (listing ? heading + listing : "") + (entries.length < asks.length ? omitted : "");
      const choices = choiceHint && listed.flatMap(({ ask, handle }) => ask.options.map(option => answerLine(handle, option.id))).join("; ");
      const suggestion = choices ? `Type one current choice: ${choices}` : "";
      const hint = !choiceHint ? "" : suggestion && Array.from(content + tail(suggestion)).length <= askListingChars ? suggestion : noChoices;
      const payload = content + tail(hint);
      signal.throwIfAborted();
      const type = push ? "raven.push-attempted" : "raven.reply-attempted";
      const perRaven = push ? "pushesPerRavenPerHour" : "repliesPerRaven";
      const perKeeper = push ? "keeperPushesPerHour" : "keeperRepliesPerHour";
      const label = push ? "ask push" : "reply";
      const limits = this.limits(), cutoff = this.k.now() - hour;
      const owners = JSON.stringify(this.store.keeperEventOwners(threadId));
      const { forRaven, lastHour } = this.store.db.prepare(`SELECT
        count(*) FILTER (WHERE json_extract(data,'$.ravenId')=?) AS forRaven,
        count(*) FILTER (WHERE at>? AND keeper_thread_id IN (SELECT value FROM json_each(?))) AS lastHour
        FROM tavern_events WHERE type=?${push ? " AND at>?" : ""}`)
        .get(id, cutoff, owners, type, ...(push ? [cutoff] : [])) as { forRaven: number; lastHour: number };
      if (forRaven >= limits[perRaven]) throw new Error(`This raven has reached its ${label} limit. ${limitMessage(`limits.ravens.${perRaven}`, limits[perRaven])}`);
      if (lastHour >= limits[perKeeper]) throw new Error(`This Keeper has reached its hourly ${label} limit. ${limitMessage(`limits.ravens.${perKeeper}`, limits[perKeeper])}`);
      this.event(type, raven, `Raven ${label} attempted.`, push ? undefined : { kind: "agent", threadId });
      if (path) {
        try {
          const output = this.pin("reply")?.replyFormat === "json" ? JSON.stringify({
            version: 1, ravenId: id, keeper: { name, threadUrl }, text: payload, body, card: { url: card },
            ...(push && { push: push.mode }),
            quest: quest ? { title: replyBody(quest.title), url: url(`/plugins/tavern/tavern/quest/${encodeURIComponent(quest.id)}`) } : null,
            asks: listed.map(({ ask, handle }) => {
              const choice = ask.options.find(option => option.recommended) ?? ask.options[0]!;
              return { handle, kind: ask.kind, kindLabel: ask.effect?.type === "close-early" ? "Close early" : ravenAskLabel(ask.kind), question: replyBody(ask.question),
                why: replyBody(ask.why), deadline: ask.proceedAt,
                ...ravenCardContent(ask, (questId, version) => this.store.get("plans", `${questId}:${version}`), replyBody),
                options: ask.options.map(option => ({ ...option, label: replyBody(option.label), detail: replyBody(option.detail) })),
                answer: answerLine(handle, choice.id) };
            }),
            notices: { notDelivered, notApplied: [notApplied, hint].filter(Boolean).join(" "), feedback },
          }) : payload;
          await this.command(path, { kind: "reply", id, text: output, ...(threadLink && { threadLink }) }, signal);
          this.store.remove("ravenReplyErrors", digest(path));
        } catch (error) {
          if (!push) this.recordReplyError(path, error);
          throw error;
        }
      }
      const reply = { text: payload, at: this.k.now(), sent: !!path };
      this.store.atomic(() => {
        const current = this.store.get("ravens", id);
        if (!current) throw new Error("The raven disappeared while replying.");
        this.store.put("ravens", id, { ...current, reply, ...(push && { pushError: undefined }), ...(nextHandle > 1 ? { nextAskHandle: nextHandle } : {}) });
        const sent = new Set(entries.map(entry => entry.askId));
        const preserve = priorOffer?.source === source ? priorOffer.entries.filter(entry => !sent.has(entry.askId) &&
          (push ? entry.askId !== push.ask.id : openVersions.get(entry.askId) === entry.version)) : [];
        if (priorOffer || entries.length) this.store.put("ravenAskOffers", id, { source, nextHandle, entries: [...preserve, ...entries] });
        this.event("raven.replied", current, path ? "Raven reply sent." : "Raven reply kept in Tavern.", push ? undefined : { kind: "agent", threadId });
        for (const answer of new Set([...notices, ...(!push && path && threadLink ? eligible : [])]))
          this.store.put("ravenAnswers", answer.id, { ...answer, notifiedAt: reply.at });
      });
      this.invalidate();
      return { sent: reply.sent, card: `::tavern-raven{id="${raven.id}"}` };
    } finally {
      this.replying.delete(threadId);
      if (!push) this.startAskPushes();
    }
  }
}

export const isOpenRaven = (k: Keeper, raven: Raven) => raven.state === "waiting" || raven.state === "accepted" && (!raven.questId || isOpenQuest(k.store.get("quests", raven.questId)));
export const waitingForRavenHome = (store: Keeper["store"]): Raven[] =>
  (store.db.prepare(`SELECT data FROM tavern_records WHERE kind='ravens' AND json_extract(data,'$.state')='waiting-home' ORDER BY rowid`).all() as { data: string }[])
    .map(row => JSON.parse(row.data) as Raven);
