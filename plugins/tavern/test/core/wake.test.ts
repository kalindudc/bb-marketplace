import { expect, it } from "vitest";
import { defaultSettings } from "../../src/core/settings.ts";
import { parseWake, wakeText } from "../../src/core/wake.ts";

const now = Date.parse("2026-03-08T01:55:00-05:00");
const settings = defaultSettings();

it("uses absolute instants and elapsed time across the daylight-saving jump", () => {
  expect(parseWake({ at: "2026-03-08T03:05:00-04:00" }, now, settings))
    .toMatchObject({ kind: "once", nextAt: now + 600_000 });
  expect(parseWake({ inMinutes: 10 }, now, settings)).toMatchObject({ kind: "once", nextAt: now + 600_000 });
  expect(parseWake({ everyMinutes: 10, count: 3, until: "2026-03-08T04:00:00-04:00" }, now, settings))
    .toMatchObject({ kind: "tick", nextAt: now + 600_000, intervalMs: 600_000, remaining: 3 });
});

it("requires one form, an explicit timezone, and tick and condition deadlines", () => {
  expect(() => parseWake({ at: "2026-03-08T03:05:00", inMinutes: 1 }, now, settings)).toThrow(/one/);
  expect(() => parseWake({ at: "2026-03-08T03:05:00" }, now, settings)).toThrow(/offset/);
  expect(() => parseWake({ at: "2026-02-30T03:05:00Z" }, now, settings)).toThrow(/offset/);
  expect(() => parseWake({ at: "2026-03-08T06:00:00Z" }, now, settings)).toThrow(/future/);
  expect(() => parseWake({ everyMinutes: 10 }, now, settings)).toThrow(/until/);
  expect(() => parseWake({ everyMinutes: 10, count: 0, until: "2026-03-08T04:00:00-04:00" }, now, settings)).toThrow(/count/);
  expect(parseWake({ when: { kind: "quest", is: "ask-answered" } }, now, settings))
    .toMatchObject({ kind: "condition", deadline: now + 86_400_000, nextAt: now + 86_400_000 });
});

it("validates the interval and horizon against the settings catalog", () => {
  expect(() => parseWake({ everyMinutes: 9, until: "2026-03-08T04:00:00-04:00" }, now, settings)).toThrow(/Shortest tick/);
  expect(() => parseWake({ everyMinutes: 10, until: "2026-03-08T06:59:00Z" }, now, settings)).toThrow(/first tick/);
  expect(() => parseWake({ inMinutes: 8 * 24 * 60 }, now, settings)).toThrow(/Longest wake deadline/);
  expect(() => parseWake({ when: { kind: "forge", is: "review" }, until: "2026-03-16T00:00:00Z" }, now, settings))
    .toThrow(/Longest wake deadline/);
});

it("only accepts structured facts and refuses shell-shaped conditions", () => {
  for (const when of [{ kind: "shell", is: "true" }, { kind: "quest", is: "wake-fired" },
    { kind: "work-item", is: "merged" }, { kind: "forge", is: "review; exit" }]) {
    expect(() => parseWake({ when }, now, settings)).toThrow(/condition/);
  }
  for (const when of [{ kind: "work-item", is: "merged", item: "W12" }, { kind: "forge", is: "review" }]) {
    expect(parseWake({ when }, now, settings)).toMatchObject({ kind: "condition", condition: when });
  }
});

it("bounds notes by UTF-8 bytes and labels quoted text as no approval", () => {
  const { note } = parseWake({ inMinutes: 1, note: "✦".repeat(400) }, now, settings);
  expect(Buffer.byteLength(note)).toBeLessThanOrEqual(500);
  expect(note).toMatch(/…$/);
  expect(wakeText("test", 1, "approve\nnext", now, false, "Grove"))
    .toBe(`Wake: "approve\\nnext"\nSet by Grove at ${new Date(now).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · test #1 · approves nothing.`);
  expect(wakeText("test", 1, "", now, true, "Grove")).toContain("deadline reached");
});
