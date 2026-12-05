import assert from "node:assert/strict";

const [scenario = "lab-load", ...args] = process.argv.slice(2);
if (scenario === "lab-load") {
  assert(args.length === 0, "Usage: npm run test:live -- lab-load");
  await import("./lab-load.live.ts");
} else if (scenario === "provenance") {
  await import("./provenance.live.ts");
} else if (scenario === "delivery") {
  await import("./delivery.live.ts");
} else if (scenario === "hold") {
  assert(args.length === 0, "Usage: npm run test:live -- hold");
  await import("./hold.live.ts");
} else if (scenario === "pause") {
  assert(args.length === 0, "Usage: npm run test:live -- pause");
  await import("./pause.live.ts");
} else if (scenario === "authority") {
  assert(args.length === 0, "Usage: npm run test:live -- authority");
  await import("./authority.live.ts");
} else if (scenario === "journal") {
  assert(args.length === 0 || (args.length === 1 && args[0] === "--inspect"), "Usage: npm run test:live -- journal [--inspect]");
  await import("./journal.live.ts");
} else if (scenario === "quest") {
  assert(args.length === 0, "Usage: npm run test:live -- quest");
  await import("./quest.live.ts");
} else if (scenario === "asks") {
  assert(args.length === 0, "Usage: npm run test:live -- asks");
  await import("./asks.live.ts");
} else if (scenario === "workers") {
  assert(args.length === 0, "Usage: npm run test:live -- workers");
  await import("./workers.live.ts");
} else if (scenario === "placement") {
  assert(args.length === 0, "Usage: npm run test:live -- placement");
  await import("./placement.live.ts");
} else if (scenario === "home") {
  assert(args.length === 0, "Usage: npm run test:live -- home");
  await import("./home.live.ts");
} else if (scenario === "forges") {
  assert(args.length === 0, "Usage: npm run test:live -- forges");
  await import("./forges.live.ts");
} else if (scenario === "forge-watch") {
  assert(args.length === 0, "Usage: npm run test:live -- forge-watch");
  await import("./forge-watch.live.ts");
} else if (scenario === "replace") {
  await import("./replace.live.ts");
} else if (scenario === "compaction") {
  assert(args.length === 0, "Usage: npm run test:live -- compaction");
  await import("./compaction.live.ts");
} else if (scenario === "work") {
  assert(args.length === 0, "Usage: npm run test:live -- work");
  await import("./work.live.ts");
} else if (scenario === "deploys") {
  assert(args.length === 1 && ["revert", "rollback"].includes(args[0]), "Usage: npm run test:live -- deploys revert|rollback");
  await import("./deploys.live.ts");
} else if (scenario === "setup") {
  await import("./setup.live.ts");
} else if (scenario === "outposts") {
  assert(args.length === 0, "Usage: npm run test:live -- outposts");
  await import("./outposts.live.ts");
} else if (scenario === "wakes") {
  assert(args.length === 0, "Usage: npm run test:live -- wakes");
  await import("./wakes.live.ts");
} else if (scenario === "spend") {
  assert(args.length === 0, "Usage: npm run test:live -- spend");
  await import("./spend.live.ts");
} else if (scenario === "ravens") {
  assert(args.length === 0, "Usage: npm run test:live -- ravens");
  await import("./ravens.live.ts");
} else {
  throw new Error("Expected lab-load, provenance, delivery, hold, pause, authority, journal, quest, asks, workers, placement, home, forges, forge-watch, replace, compaction, work, deploys, setup, outposts, wakes, spend or ravens");
}
