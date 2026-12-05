import assert from "node:assert/strict";
import type { HomeView, NeedsView, QuestView, SinceRow } from "../../src/core/surfaces-rpc.ts";
import { requireScratch } from "./support.ts";
import { calls } from "./ui/world.ts";

const scratch = await requireScratch({ sandboxed: true });
const { rpc } = calls(scratch);
const { questId } = await rpc<NeedsView>("needs.list", {}).then(({ standings }) => {
  const envoy = standings.find(row => row.quest.title === "Envoy report");
  assert(envoy, "Seed the synthetic Envoy report quest first.");
  return envoy.quest;
});
const queue = await rpc<NeedsView>("needs.list", {});
const view = await rpc<QuestView>("quest.view", { questId });
const extra = queue.more.find(row => row.questId === questId);
assert.equal(view.asks.length, 6);
assert.equal(extra?.count, 4);
assert.equal(extra?.first, view.asks[2].id);
assert.equal(queue.standings.reduce((sum, row) => sum + row.openAsks, 0), 9);

const ledger = await rpc<{ rows: { askId: string; threadId: string; result: string }[] }>("ledger.search", {
  questId, filter: "answered", query: "annotated cedar",
});
assert.equal(ledger.rows.length, 1);
assert.equal(ledger.rows[0].threadId, view.standing.keeper.threadId);
assert.equal(ledger.rows[0].result, "Use the annotated cedar table");
assert((await rpc<HomeView>("home.view", {})).intake.some(row => row.questId === questId && row.outcome === "Routed"));

type Feed = { through: number; count: number; next: number | null; rows: SinceRow[] };
const feed = await rpc<Feed>("since.list", { questId });
assert.equal(feed.next, 6);
const earlier = await rpc<Feed>("since.list", { questId, through: feed.through, offset: feed.next });
assert(earlier.rows.some(row => row.at < feed.rows[0].at - 86_400_000));
assert(feed.rows.some(row => row.decision && row.label === "Decided alone"));
if (process.argv.includes("--mark-read")) {
  const room = await rpc<Feed>("since.list", {});
  await rpc("since.markRead", { questId, through: feed.through });
  assert.equal((await rpc<Feed>("since.list", { questId })).count, 0);
  assert.equal((await rpc<Feed>("since.list", {})).count, room.count);
}

console.log("Live RPCs: nine asks (+4 from Envoy report), the old ledger reply and source, routed intake, earlier history and a Keeper decision.");
