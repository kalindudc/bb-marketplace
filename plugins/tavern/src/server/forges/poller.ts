import { homedir } from "node:os";
import { forgeChange, forgeDigest } from "../../core/forge-events.ts";
import { forgeAdapters, type ForgeAdapter } from "../../core/forges.ts";
import { sameSetting, type Settings } from "../../core/settings.ts";
import type { Database } from "../../store/db.ts";
import { callsInHour, countPollCall, pollHealth, savePollHealth, saveItemWatch, watchedItems, type WatchedItem } from "../../store/forge-events.ts";
import { deliveryHeld, readGlobalPause } from "../../store/pause.ts";
import { readQuest } from "../../store/quests.ts";
import { intake, intakeDeploys } from "./intake.ts";
import type { ForgePollControl, ForgeService } from "./state.ts";

const SECOND_MS = 1_000;
const HOUR_MS = 3_600_000;
type Forger = Pick<ForgeService, "watch" | "deploys" | "runner">;
type Phase = "watch" | "deploys";
type Batch = { adapter: ForgeAdapter; repository: string; cursor: string | undefined; items: WatchedItem[] };
class Deferred extends Error {
  constructor(readonly until: number) { super("Forge polling is deferred."); }
}

export function forgeCallGate(db: Database, id: string, callsPerHour: number, now: () => number, current: () => boolean): ForgePollControl {
  const health = () => pollHealth(db, id);
  return {
    beforeCall() {
      if (!current()) throw new Deferred(now());
      const { limitedUntil } = health();
      if (now() < limitedUntil) throw new Deferred(limitedUntil);
      const resets = countPollCall(db, id, now(), callsPerHour);
      if (resets !== null) throw new Deferred(resets);
    },
    rateLimited(until) {
      const old = health();
      savePollHealth(db, id, { ...old, limitedUntil: Math.max(old.limitedUntil, until) });
    },
  };
}

export function createForgePoller(db: Database, forges: Forger, settings: () => Readonly<Settings>,
  now = Date.now, random = Math.random) {
  let polling = false;
  const eligible = (config: Readonly<Settings>) => watchedItems(db, now() - config.forgeTerminalHours * HOUR_MS);
  const delay = (seconds: number, jitter: number, max = Number.POSITIVE_INFINITY) =>
    Math.min(max, Math.max(1, seconds + (2 * random() - 1) * jitter)) * SECOND_MS;

  function batches(adapters: Map<string, ForgeAdapter>, config: Readonly<Settings>, phase: Phase) {
    const groups = new Map<string, Batch>();
    const next = phase === "watch" ? "nextWatch" : "nextDeploy";
    for (const item of eligible(config).sort((a, b) => a[next] - b[next])) {
      const adapter = adapters.get(item.forge);
      if (!adapter?.capabilities.includes(phase) || item[next] > now() ||
          (phase === "deploys" ? !item.mergeCommit : !!item.mergeCommit)) continue;
      // An operator can change a command adapter's URL shape after registration.
      let repository: string;
      try { repository = forgeChange(item.url, adapter.refs.path).url; } catch { continue; }
      const cursor = adapter.kind === "command" ? (phase === "watch" ? item.cursor : item.deployCursor) ?? undefined : undefined;
      const key = JSON.stringify([item.forge, repository, cursor]);
      const group = groups.get(key) ?? { adapter, repository, cursor, items: [] };
      group.items.push(item);
      groups.set(key, group);
    }
    return [...groups.values()].flatMap(batch => {
      if (phase === "deploys" || batch.adapter.kind === "command") return [batch];
      const size = batch.adapter.kind === "github" ? 50 : 1;
      const urls = [...new Set(batch.items.map(item => item.url))];
      const chunks: Batch[] = [];
      for (let i = 0; i < urls.length; i += size) {
        const changes = new Set(urls.slice(i, i + size));
        chunks.push({ ...batch, items: batch.items.filter(item => changes.has(item.url)) });
      }
      return chunks;
    });
  }

  async function read(batch: Batch, config: Readonly<Settings>, phase: Phase, signal?: AbortSignal) {
    const { adapter, repository, items, cursor } = batch, id = adapter.id;
    const health = () => pollHealth(db, id);
    const { limitedUntil, retryAt } = health();
    if (now() < Math.max(limitedUntil, retryAt) || callsInHour(db, id, now()).calls >= config.forgeCallsPerHour) return;
    const current = () => !signal?.aborted && !readGlobalPause(db) && settings().watchForges &&
      sameSetting(config.forgeProfiles, settings().forgeProfiles);
    const open = (item: WatchedItem) => !deliveryHeld(db, item.questId) && readQuest(db, item.questId)?.state === "open";
    const watched = items.filter(open);
    if (!watched.length || !current()) return;
    const gate = forgeCallGate(db, id, config.forgeCallsPerHour, now, () => current() && watched.some(open));
    try {
      const changes = [...new Set(watched.map(item => item.url))];
      const commits = new Map(watched.map(item => {
        const sha = item.mergeCommit!;
        return [JSON.stringify([item.url, sha]), { repository, change: item.url, sha }];
      }));
      const next = (active: boolean, at: number) =>
        at + delay(active ? config.forgePollSeconds : Math.max(config.forgePollSeconds, config.forgeIdlePollSeconds), config.forgePollJitterSeconds);
      if (phase === "watch") {
        const page = await forges.watch(id, homedir(), changes.map(url => ({ url })), cursor, settings, signal, gate);
        if (!current()) return;
        const at = now();
        for (const item of watched) {
          const perItem = adapter.kind === "command" ? page : { ...page, cursor: forgeDigest(page.events.filter(event => event.change === item.url)) };
          intake(db, item, perItem, adapter.kind !== "command", at, config, active => next(active, at));
        }
      } else {
        const oldestMerge = watched.reduce((oldest, item) => Math.min(oldest, item.terminalAt ?? item.updatedAt), Infinity);
        const page = await forges.deploys(id, homedir(), [...commits.values()], cursor, settings, signal, { ...gate, oldestMerge });
        if (!current()) return;
        const at = now();
        const quests = [...new Set(watched.filter(item => open(item) && (adapter.kind === "command" || item.deployCursor !== page.cursor))
          .map(item => item.questId))];
        const compare = adapter.compare?.bind(adapter, forges.runner(config, signal, gate));
        const woke = quests.length ? await intakeDeploys(db, id, repository, adapter.refs.path, quests, page,
          forges.runner(config, signal), at, config, current, compare && ((before, sha, needed) =>
            compare({ cwd: homedir(), repository, before, sha, needed }))) : new Set();
        if (!current()) return;
        for (const item of watched.filter(open)) {
          saveItemWatch(db, { ...item, deployCursor: page.cursor, nextDeploy: next(woke.has(item.questId) || !!item.active, at) });
        }
      }
      savePollHealth(db, id, { ...health(), lastGood: now(), lastError: null, failures: 0, retryAt: 0 });
    } catch (error) {
      if (!current()) return;
      const old = health();
      const failures = old.failures + 1;
      const retryAt = error instanceof Deferred ? error.until : now() +
        delay(config.forgeRetrySeconds * 2 ** (failures - 1), config.forgePollJitterSeconds, config.forgeRetryMaxSeconds);
      if (!(error instanceof Deferred)) savePollHealth(db, id, { ...old, failures, retryAt,
        lastError: old.limitedUntil > now() ? "Forge rate limit reached." : "Forge read failed." });
      for (const item of watched.filter(open)) {
        saveItemWatch(db, { ...item, [phase === "watch" ? "nextWatch" : "nextDeploy"]: retryAt });
      }
    }
  }

  return {
    status() {
      const config = settings(), items = eligible(config);
      return forgeAdapters(config.forgeProfiles).filter(adapter => adapter.enabled &&
        (adapter.capabilities.includes("watch") || adapter.capabilities.includes("deploys"))).map(({ id: forge }) => ({
        forge, ...pollHealth(db, forge), callsThisHour: callsInHour(db, forge, now()).calls,
        watched: items.filter(item => item.forge === forge).length,
      }));
    },
    async poll(signal?: AbortSignal) {
      const config = settings();
      if (polling || signal?.aborted || !config.watchForges || readGlobalPause(db)) return;
      polling = true;
      try {
        const adapters = new Map(forgeAdapters(config.forgeProfiles).filter(adapter => adapter.enabled && !adapter.invalid)
          .map(adapter => [adapter.id, adapter]));
        for (const phase of ["watch", "deploys"] as const) {
          for (const batch of batches(adapters, config, phase)) {
            if (signal?.aborted || readGlobalPause(db)) return;
            await read(batch, config, phase, signal);
          }
        }
      } finally {
        polling = false;
      }
    },
  };
}
export type ForgePoller = ReturnType<typeof createForgePoller>;
