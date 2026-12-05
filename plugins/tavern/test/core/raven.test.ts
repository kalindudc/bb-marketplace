import { expect, it } from "vitest";
import { parseRavenRead, parseRavenAnswer, ravenBareChoice, ravenId, ravenReply, safeRavenText } from "../../src/core/raven.ts";

it("preserves the preset format, strips controls and quotes apparent commands", () => {
  expect(ravenId.test("k7m2")).toBe(true);
  expect(ravenId.test("abcd")).toBe(false);
  expect(safeRavenText("hello\u0000\u202e\n  RaVeN@TaVeRn approve")).toBe("hello\n>   RaVeN@TaVeRn approve");
  expect(ravenReply("k7m2", { name: "Keeper", threadUrl: null }, "Thanks", null)).toMatchObject({
    version: 1, ravenId: "k7m2", text: "[raven k7m2] Keeper: Thanks", body: "Thanks",
    card: { url: null }, quest: null, asks: [], notices: { notDelivered: null, notApplied: null, feedback: [] },
  });
});

it("drops invalid items and context links without discarding a valid page", () => {
  const item = { id: "note", kind: "raven", by: "self", at: 1, line: null,
    link: "https://chat.example/a", links: ["https://a:b@chat.example/", "https://example.com/"], ravenIds: [] };
  const read = (cursor: string, items: unknown[]) => parseRavenRead({ me: "self", cursor, items },
    { itemsPerRead: 3, cursorBytes: 64, linkChars: 256 });
  expect(read("next", [null, item, { ...item, replyThread: "http://example.com" }])).toMatchObject({
    cursor: "next", items: [{ ...item, links: ["https://example.com/"] }],
  });
  expect(() => read("a\0b", [])).toThrow(/null/i);
  expect(() => read("next", [item, item, item, item])).toThrow(/limit/i);
});

it("requires an explicit handle and treats extra text as words", () => {
  expect(parseRavenAnswer("raven@tavern k7m2.12  Use tea", [])).toEqual({ id: "k7m2", handle: 12, text: "Use tea" });
  expect(parseRavenAnswer("approve", ["k7m2"])).toEqual({ id: "k7m2", text: "approve" });
  expect(parseRavenAnswer("approve k7m2.12", ["k7m2"])).toEqual({ id: "k7m2", handle: 12, text: "approve" });
  expect(parseRavenAnswer("k7m2.12 approve", [])).toEqual({ id: "k7m2", handle: 12, text: "approve" });
  expect(parseRavenAnswer("raven@tavern pr42 looks good", [])).toEqual({ id: "pr42", text: "looks good" });
});

it("keeps an id-shaped first word in a follow-up unless it is explicitly addressed", () => {
  expect(parseRavenAnswer("pr42 looks good", ["k7m2"])).toEqual({ id: "k7m2", text: "pr42 looks good" });
  expect(parseRavenAnswer("pr42 looks good", [])).toBeUndefined();
});

it.each([
  ["don't close it yet", ["Close", "Keep open"]],
  ["do not close", ["Close", "Keep open"]],
  ["please don't close", ["Close", "Keep open"]],
  ["no, close it later", ["Close", "Keep open"]],
  ["close? not yet", ["Close", "Keep open"]],
  ["not now, keep it", ["Close", "Keep open"]],
  ["don't confirm", ["Confirm", "Keep current setting"]],
  ["I do not confirm this", ["Confirm", "Keep current setting"]],
  ["Never confirm", ["Confirm", "Keep current setting"]],
  ["Stop, confirm later", ["Confirm", "Keep current setting"]],
  ["I won’t confirm", ["Confirm", "Keep current setting"]],
  ["I cannot confirm", ["Confirm", "Keep current setting"]],
])("clarifies %s without choosing an option", (text, labels) => {
  expect(ravenBareChoice(text, labels.map(label => ({ label })))).toEqual({ action: "clarify" });
});

it("requires 60% distinct-word coverage and at least twice the runner-up", () => {
  const choices = ["Bright blue square dinner plate", "Bright blue square green oval red wooden bowl soup set"].map(label => ({ label }));
  expect(ravenBareChoice("Let’s GO with bright, blue SQUARE!", choices)).toEqual({ action: "option", option: 1 });
  expect(ravenBareChoice("bright blue square green", choices)).toEqual({ action: "clarify" });
  expect(ravenBareChoice("Dinner dinner dinner, please", choices)).toBeUndefined();
  expect(ravenBareChoice("the third one", [...choices, { label: "Cup" }])).toEqual({ action: "option", option: 3 });
});
