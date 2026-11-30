import { createHash, randomInt } from "node:crypto";
import { z } from "zod";
import { createHostPort } from "../../host/client";
import type { HostInput } from "../../host-contract";
import { LIMIT_FIELDS, limitMessage, ravenCommandLimits, type LimitValues } from "../../shared/limits";
import { RAVEN_ID_CHARS, RAVEN_ID_PATTERN, type Raven, type RavenAnswer, type RavenInput, type RavenRead, type RavenProgramPins } from "../../shared/raven";
import { questNamesSchema } from "../../shared/schema";
import { tags } from "../../shared/contract";
import type { TavernSettings } from "../../shared/settings";
import type { Keeper } from "../keeper/service";
import { isLiveKeeper, isOpenQuest } from "../liveness";
import type { TavernRuntime } from "../runtime";
import { questLinks, routeRaven } from "./links";
import { cleanRavenDiagnostic, validateRavenRead } from "./source";
import { assertRavenAskCurrent, canOfferRavenAsk, describeRavenAsk, ravenAskVersion, ravenOption, type RavenAskOffers } from "./asks";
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
  const addressed = firstLine(text);
  const line = addressed?.replace(address, "").trim();
  if (!line) return [];
  const markers = [...line.matchAll(new RegExp(`(?:^|[,;]\\s*)(${RAVEN_ID_PATTERN})(?:\\.([1-9]\\d*))?(?=\\s|$)`, "g"))];
  if (!markers.length) return ids.length === 1 ? [{ id: ids[0]!, line }] : [];
  if (markers[0]!.index !== 0) return [];
  return markers.map((m, i) => ({ id: m[1]!, ...(m[2] ? { handle: m[2] } : {}), line: line.slice(m.index + m[0].length, markers[i + 1]?.index).trim() }));
}

type RavenOperation = { kind: "help" } | { kind: "read"; cursor: string } | { kind: "reply"; id: string; text: string };
type IncomingAskAnswer = { answer: RavenAnswer; part: AnswerPart; input: RavenInput; source: string; me: string; offer: RavenAskOffers | undefined; single: boolean };

export type RavenSourceState = { cursor: string; at: number | null; error: string | null; failures: number; day: number; count: number };
const emptyState: RavenSourceState = { cursor: "", at: null, error: null, failures: 0, day: 0, count: 0 };
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const commandLimits = ravenCommandLimits.strip();

export class Ravens {
  private readonly replying = new Set<string>();
  constructor(private readonly runtime: TavernRuntime) {}
  private get k() { return this.runtime.keeper; }
  private get store() { return this.k.store; }
  private config() { return this.runtime.config().ravens; }
  private pin(key: "source" | "reply") { return this.store.get("ravenProgramPins", "active")?.[key]; }
  private applyMessage(key: "source" | "reply") {
    return `The raven ${key === "source" ? "reader" : "reply command"} needs approval. Apply it again in Settings, Ravens.`;
  }
  controlPaths() { const { source, reply } = this.config(); return [...new Set([source, reply].filter(Boolean))]; }
  private limits() { return this.runtime.config().limits.ravens; }
  private invalidate() { this.runtime.bb.rpc.experimental_invalidate([tags.ravens(), tags.room(), tags.attentionCount()]); }
  home(charge = this.config().home) {
    if (!charge) return null;
    const current = this.k.succession.current(charge);
    const member = this.k.member(current);
    return member?.role === "keeper" && !member.leadLinkId && isLiveKeeper(this.store, member, "present") ? current : null;
  }
  keepers() {
    return this.store.all("members").flatMap(member => {
      const charge = this.store.get("successionThreads", member.threadId)?.chargeId ?? member.threadId;
      return this.home(charge) === member.threadId ? [{ charge, name: this.k.name(member) }] : [];
    });
  }
  private sourceState(path: string) { return this.store.get("ravenSources", digest(path)) ?? emptyState; }
  cursor(path: string) { return this.sourceState(path).cursor; }
  facts() {
    const state = this.sourceState(this.config().source);
    const undelivered = this.store.all("ravens").flatMap(r => r.state === "undelivered" ? [{ link: r.link, reason: r.outcome ?? r.reason }] : []);
    const answers = this.store.all("ravenAnswers").flatMap(a => a.problem ? [{ link: a.link, reason: a.problem }] : []);
    const { source, reply } = this.config();
    return { lastGoodRead: state.at, itemsToday: state.day === Math.floor(this.k.now() / day) ? state.count : 0,
      lastError: source && this.pin("source")?.path !== source ? this.applyMessage("source") : state.error,
      replyError: !reply ? null : this.pin("reply")?.path !== reply ? this.applyMessage("reply") : this.store.get("ravenReplyErrors", digest(reply))?.error ?? null,
      undelivered: [...undelivered, ...answers].reverse(), keepers: this.keepers() };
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
  private assign(raven: Raven, keeper: string, alreadyRecorded = false) {
    const now = this.k.now();
    const owners = JSON.stringify(this.store.keeperEventOwners(keeper));
    const row = this.store.db.prepare(`SELECT count(*) AS n FROM tavern_records WHERE kind='ravens'
      AND json_extract(data,'$.keeperThreadId') IN (SELECT value FROM json_each(?)) AND json_extract(data,'$.assignedAt')>?`).get(owners, now - hour) as { n: number };
    const limit = this.limits().keeperRavensPerHour;
    const fits = row.n < limit;
    const next: Raven = { ...raven, keeperThreadId: keeper, assignedAt: fits ? now : null,
      state: fits ? "waiting" : "undelivered", outcome: fits ? null : `Too many ravens reached this Keeper in the last hour. ${limitMessage("limits.ravens.keeperRavensPerHour", limit)}` };
    this.store.put("ravens", next.id, next);
    this.event(next.state === "waiting" ? (alreadyRecorded ? "raven.assigned" : "raven.arrived") : "raven.undelivered", next, next.outcome ?? `Raven ${next.id} is waiting (unverified).`);
  }
  deliverHome() {
    const home = this.home();
    if (!home || this.runtime.stopAll.reason()) return;
    const waiting = waitingForRavenHome(this.store);
    if (!waiting.length) return;
    this.store.atomic(() => { for (const raven of waiting) this.assign(raven, home, true); });
    this.invalidate();
  }
  dropWaiting(id: string) {
    const raven = this.store.get("ravens", id);
    if (raven?.state !== "waiting-home") throw new Error("This raven is no longer waiting for a home Keeper.");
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
      const answer: RavenAnswer = { id, ravenId: part.id, keeperThreadId, at: input.at, link: input.link, line: keeperThreadId && part.line !== null ? clipped(part.line, lineChars) : null, problem };
      const offer = part.id ? this.store.get("ravenAskOffers", part.id) ?? undefined : undefined;
      if (keeperThreadId && part.id && part.line !== null && input.typed === true && source === this.config().source && this.config().answerAsks && (offer || part.handle)) {
        this.store.put("ravenAnswers", id, answer);
        pending.push({ answer, part: { ...part, id: part.id, line: part.line }, input, source, me, offer, single: parts.filter(p => p.id === part.id).length === 1 });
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
    for (const { answer, part, input, source, me, offer, single } of pending) {
      try {
        this.runtime.stopAll.assertRunning();
        if (this.config().source !== source || !this.config().answerAsks) throw new Error("The raven source or ask setting changed. Open the Tavern card.");
        const raven = this.store.get("ravens", part.id);
        if (!raven || !isOpenRaven(this.k, raven) || raven.keeperThreadId !== answer.keeperThreadId) throw new Error("This raven is no longer open with that Keeper.");
        const asks = this.openAsks(raven);
        const entries = offer?.source === source ? offer.entries : [];
        const entry = part.handle ? entries.find(e => String(e.handle) === part.handle) :
          entries.length === 1 && asks.length === 1 ? entries[0] : undefined;
        const help = `Use raven@tavern ${part.id}${entry ? `.${entry.handle}` : ".<ask number>"} <option> from the current reply.`;
        if (!single || Array.from(firstLine(input.line!) ?? "").length > this.limits().lineChars)
          throw new Error(`Give one short choice for this raven. ${help}`);
        const ask = asks.find(a => a.id === entry?.askId);
        if (!entry || !ask || input.at <= entry.sentAt) throw new Error(`No current ask matches this answer. ${help}`);
        assertRavenAskCurrent(ask, entry.version, input.at, this.k.now(), this.runtime.config(ask.boardQuestId).keepers.clusterGrantMinutes);
        const option = ravenOption(ask, part.line);
        if (!option) throw new Error(`That option is not unambiguous. ${help}`);
        const receipt = ravenAnswerReceipt(input, me, ask.id, raven.id, entry.version);
        if (!receipt) throw new Error("Only your own typed reply can answer an ask.");
        const { answersPerRaven } = this.limits();
        const { n } = this.store.db.prepare(`SELECT count(*) AS n FROM tavern_records WHERE kind='ravenAnswers'
          AND json_extract(data,'$.ravenId')=? AND json_extract(data,'$.applied')=1`).get(raven.id) as { n: number };
        if (n >= answersPerRaven) throw new Error(`Raven ${raven.id} has reached its ask answer limit. ${limitMessage("limits.ravens.answersPerRaven", answersPerRaven)}`);
        const result = await this.runtime.answerAsk(ask.id, option.id, null, "raven", true, receipt.surface, receipt);
        answer.applied = true;
        this.store.put("ravenAnswers", answer.id, answer);
        if (result.clusterGrantError) throw new Error(result.clusterGrantError);
        if (!result.awaitingClusterConfirmation && !(ask.kind === "cluster-write" && option.id === "confirm-run"))
          void this.runtime.wakeKeeper(ask.keeperThreadId, "user answered via raven");
        else if (result.awaitingClusterConfirmation) {
          const saved = { ...answer, line: null, feedback: "Your approval was recorded. To authorize one run, send a separate reply with the exact confirmation choice below." };
          this.store.put("ravenAnswers", saved.id, saved);
          this.answerNews(saved);
        }
      } catch (error) {
        const problem = cleanRavenDiagnostic(error instanceof Error ? error.message : "The ask could not be answered.", this.limits().stderrBytes);
        this.contextAnswer({ ...answer, problem });
      }
    }
    this.invalidate();
  }
  ingest(path: string, read: RavenRead) {
    if (this.runtime.stopAll.reason()) return;
    const limits = this.limits();
    const result = validateRavenRead(read, limits);
    const now = this.k.now(), date = Math.floor(now / day), prior = this.sourceState(path);
    const alreadyWaiting = this.store.db.prepare(`SELECT 1 FROM tavern_records WHERE kind='ravens' AND json_extract(data,'$.state')='waiting-home' LIMIT 1`).get();
    let firstWaiting: string | undefined, hasRaven = false;
    const pending: IncomingAskAnswer[] = [];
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
        const route = routeRaven([input.link, ...links], index ??= questLinks(this.k), this.home());
        const matched = route.keeper && isLiveKeeper(this.store, this.k.member(route.keeper), "present");
        const keeper = matched ? route.keeper : this.home();
        const raven: Raven = { id: this.nextId(), keeperThreadId: null, assignedAt: null, at: input.at, arrivedAt: now, link: input.link,
          links, line, matchedQuestIds: route.questIds, reason: keeper ? (matched ? route.reason : "Matched Keeper is unavailable; routed to the home Keeper.") : "No available Keeper; waiting for a home.",
          state: "waiting-home", outcome: null, questId: null, reply: null };
        if (keeper) this.assign(raven, keeper);
        else {
          this.store.put("ravens", raven.id, raven);
          this.event("raven.arrived", raven, "Waiting for a home Keeper.");
          firstWaiting ??= raven.id;
        }
      }
      this.store.put("ravenSources", digest(path), { cursor: result.cursor, at: now, error: null, failures: 0, day: date, count });
    });
    if (hasRaven) this.invalidate();
    else this.runtime.bb.rpc.experimental_invalidate([tags.ravens()]);
    if (!alreadyWaiting && firstWaiting)
      void this.runtime.push(null, "A raven is waiting for a home Keeper", "Choose a home Keeper or set the raven aside in Tavern's common room.", `raven-home:${firstWaiting}`)
        .catch(error => this.runtime.bb.log.warn(`Tavern raven alert: ${String(error)}`));
    if (pending.length) return this.applyAskAnswers(pending);
  }
  private async command(path: string, operation: RavenOperation, signal?: AbortSignal) {
    const { bb } = this.runtime, settings = this.limits();
    const key = operation.kind === "read" ? "source" : operation.kind === "reply" ? "reply" : null;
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
    if (operation.kind === "read" && this.config().source !== path || operation.kind === "reply" && this.config().reply !== path)
      throw new Error("The raven command changed before it ran.");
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
    if (patch.home !== undefined && next.home && !this.keepers().some(keeper => keeper.charge === next.home)) throw new Error("Choose a current top-level Keeper for the home.");
    const pins: RavenProgramPins = {};
    const checked = new Map<string, NonNullable<RavenProgramPins["source"]>>();
    for (const key of ["source", "reply"] as const) {
      if (patch[key] === undefined) continue;
      const path = next[key];
      if (!path) { pins[key] = null; continue; }
      let value = checked.get(path);
      if (!value) {
        const { hostId, pin } = await this.command(path, { kind: "help" }, signal);
        if (!pin) throw new Error("The host did not return a raven command fingerprint.");
        checked.set(path, value = { path, hostId, pin });
      }
      pins[key] = value;
    }
    return pins;
  }
  async poll(signal: AbortSignal) {
    const path = this.config().source;
    const { readIntervalMs, readJitterMs, backoffMinMs, backoffMaxMs, stderrBytes } = this.limits();
    if (signal.aborted || this.runtime.stopAll.reason()) return readIntervalMs;
    this.deliverHome();
    if (!path) return readIntervalMs;
    try {
      const output = await this.command(path, { kind: "read", cursor: this.cursor(path) }, signal);
      if (!output.read) throw new Error("The raven reader did not return a result.");
      if (!signal.aborted && path === this.config().source) await this.ingest(path, output.read);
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
  async reply(threadId: string, id: string, text: string, signal: AbortSignal) {
    const raven = this.owned(threadId, id, true);
    if (this.replying.has(threadId)) throw new Error("This raven already has a reply in flight.");
    this.replying.add(threadId);
    try {
      const home = this.home() === threadId;
      const notices = this.store.all("ravenAnswers").filter(a => (a.problem || a.feedback) && a.notifiedAt === undefined &&
        (a.keeperThreadId ? a.ravenId === id && a.keeperThreadId === threadId : home));
      const { source, reply: path, answerAsks } = this.config();
      const member = this.k.require(threadId, "keeper");
      const relative = `/plugins/tavern/tavern/raven/${id}`;
      const app = this.runtime.bb.server?.experimental_appUrl;
      const card = app ? new URL(relative, app).href : relative;
      const name = this.k.name(member).split(lineBreak).join(" ").replace(/[\p{Cc}\p{Cf}]/gu, "");
      const sentAt = this.k.now();
      const priorOffer = this.store.get("ravenAskOffers", id);
      let nextHandle = priorOffer?.nextHandle ?? 1;
      const notice = (applied: boolean) => [...new Set(notices.filter(a => !!a.keeperThreadId === applied).map(a => a.problem).filter(Boolean))].join(" ");
      const tail = (notice(false) ? `\nNot delivered: ${notice(false)}` : "") + (notice(true) ? `\nNot applied: ${notice(true)}` : "") +
        notices.filter(a => a.feedback).map(a => `\n${a.feedback}`).join("");
      const base = `[raven ${id}] ${name}: ${replyBody(text)}\n\nOpen the card in Tavern: ${card}`;
      const heading = `\n\nOpen asks (reply with raven@tavern ${id}.<ask number> <option>):\n`;
      const omitted = "\nSome asks did not fit. Open the Tavern card to review them.";
      const asks = path && source && answerAsks && isOpenRaven(this.k, raven) ? this.openAsks(raven) : [];
      const entries: RavenAskOffers["entries"] = [];
      let listing = "";
      const { askListingChars } = this.limits();
      const budget = askListingChars - Array.from(base + heading + tail + omitted).length;
      let used = 0;
      for (const ask of asks) {
        const version = ravenAskVersion(ask);
        const previous = priorOffer?.entries.find(entry => priorOffer.source === source && entry.version === version);
        const handle = previous?.handle ?? nextHandle;
        const section = (listing ? "\n\n" : "") + replyBody(describeRavenAsk(id, ask, handle, this.runtime.config(ask.boardQuestId).keepers.clusterGrantMinutes));
        const size = Array.from(section).length;
        if (used + size > budget) continue;
        if (!previous) nextHandle++;
        listing += section;
        used += size;
        entries.push({ askId: ask.id, version, handle, sentAt: previous?.sentAt ?? sentAt });
      }
      const payload = base + (listing ? heading + listing : "") + (entries.length < asks.length ? omitted : "") + tail;
      signal.throwIfAborted();
      const { repliesPerRaven, keeperRepliesPerHour } = this.limits();
      const owners = JSON.stringify(this.store.keeperEventOwners(threadId));
      const { forRaven, lastHour } = this.store.db.prepare(`SELECT
        count(*) FILTER (WHERE json_extract(data,'$.ravenId')=?) AS forRaven, count(*) FILTER (WHERE at>?) AS lastHour
        FROM tavern_events WHERE type='raven.reply-attempted' AND keeper_thread_id IN (SELECT value FROM json_each(?))`)
        .get(id, this.k.now() - hour, owners) as { forRaven: number; lastHour: number };
      if (forRaven >= repliesPerRaven) throw new Error(`This raven has reached its reply limit. ${limitMessage("limits.ravens.repliesPerRaven", repliesPerRaven)}`);
      if (lastHour >= keeperRepliesPerHour) throw new Error(`This Keeper has reached its hourly reply limit. ${limitMessage("limits.ravens.keeperRepliesPerHour", keeperRepliesPerHour)}`);
      this.event("raven.reply-attempted", raven, "Raven reply attempted.", { kind: "agent", threadId });
      if (path) {
        try {
          await this.command(path, { kind: "reply", id, text: payload }, signal);
          this.store.remove("ravenReplyErrors", digest(path));
        } catch (error) {
          this.store.put("ravenReplyErrors", digest(path), { error: cleanRavenDiagnostic(error instanceof Error ? error.message : "The raven reply failed.", this.limits().stderrBytes) });
          this.invalidate();
          throw error;
        }
      }
      const reply = { text: payload, at: this.k.now(), sent: !!path };
      this.store.atomic(() => {
        const current = this.store.get("ravens", id);
        if (!current) throw new Error("The raven disappeared while replying.");
        this.store.put("ravens", id, { ...current, reply });
        if (priorOffer || entries.length) this.store.put("ravenAskOffers", id, { source, nextHandle, entries });
        this.event("raven.replied", current, path ? "Raven reply sent." : "Raven reply kept in Tavern.", { kind: "agent", threadId });
        for (const answer of notices) this.store.put("ravenAnswers", answer.id, { ...answer, notifiedAt: reply.at });
      });
      this.invalidate();
      return { sent: reply.sent, card: `::tavern-raven{id="${raven.id}"}` };
    } finally { this.replying.delete(threadId); }
  }
}

export const isOpenRaven = (k: Keeper, raven: Raven) => raven.state === "waiting" || raven.state === "accepted" && (!raven.questId || isOpenQuest(k.store.get("quests", raven.questId)));
export const waitingForRavenHome = (store: Keeper["store"]): Raven[] =>
  (store.db.prepare(`SELECT data FROM tavern_records WHERE kind='ravens' AND json_extract(data,'$.state')='waiting-home' ORDER BY rowid`).all() as { data: string }[])
    .map(row => JSON.parse(row.data) as Raven);
