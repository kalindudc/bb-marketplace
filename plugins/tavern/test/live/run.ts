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
} else {
  throw new Error("Expected lab-load, provenance, delivery, hold, pause or authority");
}
