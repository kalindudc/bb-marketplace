import { createHash, randomInt } from "node:crypto";
import { z } from "zod";
import { createHostPort } from "../../host/client";
import type { HostInput } from "../../host-contract";
import { LIMIT_FIELDS, limitMessage, ravenCommandLimits, type LimitValues } from "../../shared/limits";
import { RAVEN_ID_CHARS, RAVEN_ID_PATTERN, type Raven, type RavenAnswer, type RavenInput, type RavenRead } from "../../shared/raven";
import { questNamesSchema } from "../../shared/schema";
import { tags } from "../../shared/contract";
import type { TavernSettings } from "../../shared/settings";
import type { Keeper } from "../keeper/service";
import { isLiveKeeper, isOpenQuest } from "../liveness";
import type { TavernRuntime } from "../runtime";
import { questLinks, routeRaven } from "./links";
import { cleanRavenDiagnostic, validateRavenRead } from "./source";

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
export function splitRavenAnswer(text: string, ids: string[], limit = LIMIT_FIELDS.ravens.lineChars.default) {
  const line = ravenLine(text, limit);
  if (!line) return [];
  const markers = [...line.matchAll(new RegExp(`(?:^|[,;]\\s*)(${RAVEN_ID_PATTERN})(?=\\s|$)`, "g"))];
  if (!markers.length) return ids.length === 1 ? [{ id: ids[0]!, line }] : [];
  if (markers[0]!.index !== 0) return [];
  return markers.map((m, i) => ({ id: m[1]!, line: line.slice(m.index + m[0].length, markers[i + 1]?.index).trim() }));
}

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
    return { lastGoodRead: state.at, itemsToday: state.day === Math.floor(this.k.now() / day) ? state.count : 0,
      lastError: state.error, undelivered: [...undelivered, ...answers].reverse(), keepers: this.keepers() };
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
  private addAnswer(input: RavenInput, { lineChars, answersPerRaven }: LimitValues["ravens"]) {
    const parts = input.line === null ? [] : splitRavenAnswer(input.line, input.ravenIds, lineChars);
    for (const part of parts.length ? parts : [{ id: null, line: null }]) {
      const raven = part.id && this.store.get("ravens", part.id);
      const owner = raven && isOpenRaven(this.k, raven) ? raven.keeperThreadId : null;
      let keeperThreadId = owner && isLiveKeeper(this.store, this.k.member(owner), "present") ? owner : null;
      let problem = keeperThreadId ? null : part.id ? `Raven ${part.id} is closed, unknown or has no receiving Keeper.` : "The answer did not name a raven ID.";
      if (keeperThreadId) {
        const { n } = this.store.db.prepare(`SELECT count(*) AS n FROM tavern_records WHERE kind='ravenAnswers'
          AND json_extract(data,'$.ravenId')=? AND json_extract(data,'$.keeperThreadId') IS NOT NULL`).get(part.id) as { n: number };
        if (n >= answersPerRaven) {
          keeperThreadId = null;
          problem = `Raven ${part.id} has reached its answer limit. ${limitMessage("limits.ravens.answersPerRaven", answersPerRaven)}`;
        }
      }
      const id = this.store.id("raven-answer");
      const answer: RavenAnswer = { id, ravenId: part.id, keeperThreadId, at: input.at, link: input.link, line: keeperThreadId ? part.line : null, problem };
      this.store.put("ravenAnswers", id, answer);
      this.store.event(this.k.now(), keeperThreadId ?? this.home(), null, problem ? "raven.undelivered" : "raven.answer",
        problem ?? `Unverified answer for raven ${part.id}.`, { ravenAnswerId: id });
    }
  }
  ingest(path: string, read: RavenRead) {
    if (this.runtime.stopAll.reason()) return;
    const limits = this.limits();
    const result = validateRavenRead(read, limits);
    const now = this.k.now(), date = Math.floor(now / day), prior = this.sourceState(path);
    const alreadyWaiting = this.store.db.prepare(`SELECT 1 FROM tavern_records WHERE kind='ravens' AND json_extract(data,'$.state')='waiting-home' LIMIT 1`).get();
    let firstWaiting: string | undefined, hasRaven = false;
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
        if (input.kind === "answer") { this.addAnswer(input, limits); continue; }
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
  }
  private async command(path: string, operation: HostInput<"ravenCommand">["operation"], signal?: AbortSignal) {
    const { bb } = this.runtime, settings = this.limits();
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
    return createHostPort(bb).call(hostId, "ravenCommand", { path, operation, blockedRoots, limits }, { signal: bounded, timeoutMs });
  }
  async preflight(next: TavernSettings["ravens"], patch: Partial<TavernSettings["ravens"]>, signal?: AbortSignal) {
    if (patch.home !== undefined && next.home && !this.keepers().some(keeper => keeper.charge === next.home)) throw new Error("Choose a current top-level Keeper for the home.");
    if (patch.source !== undefined || patch.reply !== undefined)
      for (const path of new Set([next.source, next.reply].filter(Boolean))) await this.command(path, { kind: "help" }, signal);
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
      if (!signal.aborted && path === this.config().source) this.ingest(path, output.read);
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
      const notices = home ? this.store.all("ravenAnswers").filter(a => a.problem && a.notifiedAt === undefined) : [];
      const path = this.config().reply;
      const member = this.k.require(threadId, "keeper");
      const relative = `/plugins/tavern/tavern/raven/${id}`;
      const app = this.runtime.bb.server?.experimental_appUrl;
      const card = app ? new URL(relative, app).href : relative;
      const name = this.k.name(member).split(lineBreak).join(" ").replace(/[\p{Cc}\p{Cf}]/gu, "");
      const payload = `[raven ${id}] ${name}: ${replyBody(text)}\n\nOpen the card in Tavern: ${card}${notices.length ? `\nNot delivered: ${[...new Set(notices.map(a => a.problem))].join(" ")}` : ""}`;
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
      if (path) await this.command(path, { kind: "reply", id, text: payload }, signal);
      const reply = { text: payload, at: this.k.now(), sent: !!path };
      this.store.atomic(() => {
        const current = this.store.get("ravens", id);
        if (!current) throw new Error("The raven disappeared while replying.");
        this.store.put("ravens", id, { ...current, reply });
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
