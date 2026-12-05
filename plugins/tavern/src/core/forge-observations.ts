import { checkRollup, forgeChange, forgeDigest, forgeRepository, normalizeEvent, type ForgeEvent, type WatchedChange } from "./forge-events.ts";

export function byRepository(changes: readonly WatchedChange[], refPath: string) {
  const groups = new Map<string, ReturnType<typeof forgeChange>[]>();
  for (const { url } of changes) {
    const ref = forgeChange(url, refPath), group = groups.get(ref.url) ?? [];
    if (!group.some(row => row.change === ref.change)) group.push(ref);
    groups.set(ref.url, group);
  }
  return groups.values();
}

export function eventsFor(change: string, head: string, at: string, bytes: number) {
  const events: ForgeEvent[] = [];
  return {
    events,
    add(kind: ForgeEvent["kind"], identity: unknown, fields: { at?: string; actor?: string; state?: string; check?: string;
      text?: string; url?: string; thread?: string; comment?: string; decision?: string; mergeCommit?: string }) {
      const event = normalizeEvent({ v: 1, change, head, at, kind,
        id: forgeDigest(kind, identity, fields.state, fields.decision), ...fields, actor: fields.actor ?? "" }, bytes);
      if (event) events.push(event);
    },
    rollup(incomplete = false) {
      const rollup = normalizeEvent(checkRollup(change, head, events.filter(row => row.kind === "check")), bytes);
      if (rollup && (rollup.state !== "all-green" || !incomplete)) events.push(rollup);
    },
  };
}

export function foundChange(value: unknown, refPath: string, repository: ReturnType<typeof forgeRepository>) {
  if (typeof value !== "string") return;
  try {
    const ref = forgeChange(value, refPath);
    if (ref.url.toLowerCase() === repository.url.toLowerCase()) return ref.change;
  } catch { return; }
}
