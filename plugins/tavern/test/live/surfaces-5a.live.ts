import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { readFileSync } from "node:fs";
import type { AskView } from "../../src/core/ask.ts";
import type { NeedsView, QuestView, RowIdentity } from "../../src/core/surfaces-rpc.ts";
import { requireScratch } from "./support.ts";
import { calls, populate, seed, worldPath, type World } from "./ui/world.ts";

const scratch = await requireScratch({ sandboxed: true });
const mode = process.argv[2] ?? "verify";
assert(["seed", "populate", "verify", "measure"].includes(mode), "Use seed, populate, verify or measure on a disposable scratch server.");
const world: World = mode === "seed" ? await seed(scratch) : JSON.parse(readFileSync(worldPath(scratch.root), "utf8"));
if (mode === "populate") await populate(scratch, world);
const { rpc } = calls(scratch);
if (mode === "measure") {
  const before = await rpc<NeedsView>("needs.list", {});
  for (let index = before.standings.length; index < 20; index++)
    await rpc("quest.start", { goal: `Measure fixture ${index + 1}`, projectId: world.project });
}
const list = await rpc<NeedsView>("needs.list", {});
if (mode === "measure") assert.equal(list.standings.length, 20);
const asks = await rpc<AskView[]>("ask.list", {});
const settings = await rpc<unknown[]>("settings.pending", {});
assert.equal(list.count, asks.length + settings.length);
assert.equal(list.queue.length + list.more.reduce((sum, group) => sum + group.count, 0), list.count);
const { envoy, held, blocked, former, replacement, home, outsider } = world;
const view = (questId: string) => rpc<QuestView>("quest.view", { questId });
assert.equal((await view(former.quest.questId)).standing.keeper.threadId, replacement.threadId);
const paused = (await view(held.quest.questId)).standing;
assert.equal(paused.paused, true);
if (mode !== "measure") assert.equal(paused.state, "Needs you");
assert(list.blocked.some(row => row.quest.questId === blocked.quest.questId));
const ids = [former.keeper.threadId, replacement.threadId, home.keeper.threadId, outsider];
const known = [...new Set([...ids, ...list.standings.map(row => row.keeper.threadId)])];
const batch = [...known, ...Array.from({ length: 500 - known.length }, (_, n) => `thr_absent-${n}`)];
const elapsed: number[] = [];
for (let n = 0; n < 3; n++) {
  const at = performance.now();
  const response = await fetch(`${scratch.url}/api/v1/plugins/tavern/rpc/rows.identity`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ threadIds: batch }),
    signal: AbortSignal.timeout(4_000),
  });
  const body: { ok: boolean; result: RowIdentity[] } = await response.json();
  elapsed.push(performance.now() - at);
  assert(response.ok && body.ok);
  assert.equal(body.result.length, known.length - 1);
  assert.deepEqual(body.result.filter(row => ids.includes(row.threadId)).map(row => [row.threadId, row.job, row.former]), [
    [ids[0], "keeper", true], [ids[1], "keeper", false], [ids[2], "home-keeper", false],
  ]);
}
if (mode === "measure") assert(Math.max(...elapsed) < 300, `500 thread IDs and 20 quests exceeded 300 ms: ${elapsed.join(", ")}`);
console.log(JSON.stringify({ count: list.count, queue: list.queue.length, more: list.more, quests: list.standings.length,
  rowBatchHttpMilliseconds: elapsed,
  project: world.project, quest: envoy.quest.questId, keeper: envoy.keeper.threadId, outside: outsider,
  url: `${scratch.url}/plugins/tavern/tavern` }, null, 2));
