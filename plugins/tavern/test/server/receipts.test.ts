import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, expect, it } from "vitest";
import { openDatabase } from "../../src/store/db.ts";
import { formatActReceipt, formatDeliveryReceipt, recordReceipt, recordRelay, readReceipts, resolveDeliveryReceipts } from "../../src/server/receipts.ts";
import { selectDecisionAnchor } from "../../src/server/thread-surfaces.ts";

let host: ReturnType<typeof createFakePluginHost>;
let db: ReturnType<typeof openDatabase>;
beforeEach(() => { host = createFakePluginHost(); db = openDatabase(host.bb.storage); });
afterEach(() => host.harness.lifecycle.dispose());

it("records a delivery once on the specific thread and message, not just on a whole turn", () => {
  const source = { key: "delivery:answer", threadId: "thr_a", messageId: "m1", label: "Tavern delivered your answer", at: 9 };
  expect(recordReceipt(db, source)).toBe(true);
  expect(recordReceipt(db, { ...source, messageId: "m2" })).toBe(false);
  expect(readReceipts(db, "thr_a")).toEqual([{ messageId: "m1", label: source.label, at: 9 }]);
  expect(readReceipts(db, "thr_b")).toEqual([]);
  expect(recordReceipt(db, { ...source, key: "raven:reply", label: "Sent to Slack" })).toBe(true);
  expect(readReceipts(db, "thr_a").map(row => row.label)).toEqual([source.label, "Sent to Slack"]);
});

it("labels answers, scheduled wakes and genuinely folded reports, but not unknown deliveries", () => {
  expect(formatDeliveryReceipt("answer", "", [])).toBe("Tavern delivered your answer");
  expect(formatDeliveryReceipt("wake", "Check the backlog", [])).toBe("Woke for: Check the backlog");
  expect(formatDeliveryReceipt("report", "", ["Juno", "Vex", "Juno"])).toBe("Tavern folded 3 reports into this wake · Juno, Vex");
  expect(formatDeliveryReceipt("report", "", ["Juno"])).toBe("Tavern delivered a report · Juno");
  expect(formatDeliveryReceipt("unrelated", "note", [])).toBeUndefined();
});

it("binds both immediate and queued deliveries to realized message IDs using the accepted text", async () => {
  const text = (id: string) => `Wake body: ${id}`;
  for (const [id, seq] of [["immediate", 10], ["queued", null]] as const) {
    recordReceipt(db, { key: `delivery:${id}`, threadId: "thr_a", seq, label: id, at: 1, packet: text(id) });
  }
  host.harness.sdk.stub("threads.events.list", async ({ beforeSeq }: { beforeSeq?: string }) => beforeSeq ? [] : [
    { type: "client/turn/requested", seq: 11, createdAt: 5, data: { input: [{ type: "text", text: text("queued") }] } },
  ]);
  host.harness.sdk.stub("threads.message", async ({ seq }: { seq: number }) => ({
    message: { id: `unrelated-${seq}`, messageSeq: seq, role: "user", text: "Not from Tavern" },
    after: [{ id: `actual-${seq}`, messageSeq: seq, role: "user", text: text(seq === 10 ? "immediate" : "queued") }],
  }));
  await resolveDeliveryReceipts(host.bb, db, "thr_a");
  await resolveDeliveryReceipts(host.bb, db, "thr_a");
  expect(readReceipts(db, "thr_a")).toEqual([
    { messageId: "actual-10", label: "immediate", at: 1 }, { messageId: "actual-11", label: "queued", at: 1 },
  ]);
});

it("records one realized sequence for all queued hidden receipts without looking for a visible anchor", async () => {
  const packet = "First piece\n\nSecond piece";
  for (const id of ["first", "second"]) {
    recordReceipt(db, { key: "delivery:" + id, threadId: "thr_a", seq: null, label: id, at: 1, packet, agentOnly: true });
  }
  host.harness.sdk.stub("threads.events.list", async ({ beforeSeq }: { beforeSeq?: string }) => beforeSeq ? [] : [
    { type: "client/turn/requested", seq: 11, createdAt: 5, data: {
      input: [], inputGroups: [[
        { type: "text", text: "First piece", visibility: "agent-only" },
        { type: "text", text: "Second piece", visibility: "agent-only" },
      ], [{ type: "text", text: "Visible text" }]],
    } },
  ]);
  await resolveDeliveryReceipts(host.bb, db, "thr_a");
  expect(db.prepare("SELECT message_id AS id, message_seq AS seq FROM transcript_receipts ORDER BY rowid").all())
    .toEqual([{ id: null, seq: 11 }, { id: null, seq: 11 }]);
  expect(readReceipts(db, "thr_a")).toEqual([]);
  expect(host.harness.inspection.sdk.callsTo("threads.message")).toEqual([]);
});

it("labels a successful raven relay on the verified final message only", async () => {
  host.harness.sdk.stub("threads.timeline", async () => ({ rows: [
    { id: "echo", kind: "conversation", role: "user", text: "The exact reply", turnId: "t", sourceSeqEnd: 5 },
    { id: "reply", kind: "conversation", role: "assistant", text: "The exact reply", turnId: "t", sourceSeqEnd: 5 },
    { id: "other", kind: "conversation", role: "assistant", text: "The exact reply", turnId: "other", sourceSeqEnd: 5 },
  ] }));
  await recordRelay(host.bb, db, "thr_a", 5, "t", "Unrelated text", 9);
  expect(readReceipts(db, "thr_a")).toEqual([]);
  await recordRelay(host.bb, db, "thr_a", 5, "t", "The exact reply", 9);
  await recordRelay(host.bb, db, "thr_a", 5, "t", "The exact reply", 10);
  expect(readReceipts(db, "thr_a")).toEqual([{ messageId: "reply", label: "Sent to Slack", at: 9 }]);
});

it("distinguishes a once-only command allowance from a successful send", () => {
  expect(formatActReceipt("production", "reply", 0, 1)).toMatch(/^Tavern let this command run once · approved by your reply at .* · used /);
  expect(formatActReceipt("send", "words", 0, 1)).toMatch(/^Tavern let this send run once · approved by your message at /);
});

it("never anchors a late hold to a newer message or to the previous turn", () => {
  const rows = [
    { id: "a1", turnId: "first", createdAt: 20, role: "assistant" as const },
    { id: "u2", turnId: "second", createdAt: 30, role: "user" as const },
    { id: "a2", turnId: "second", createdAt: 40, role: "assistant" as const },
    { id: "a3", turnId: "second", createdAt: 60, role: "assistant" as const },
  ];
  expect(selectDecisionAnchor(rows, "second", 50)).toBe("a2");
  expect(selectDecisionAnchor(rows, "second", 35)).toBe("u2");
  expect(selectDecisionAnchor(rows, "second", 29)).toBeNull();
});
