import { readFileSync } from "node:fs";
import type { ReactElement, ReactNode } from "react";
import type { PluginAppBuilder, PluginAppSetup } from "@get-bb/plugin-sdk/app";
import { expect, it, vi } from "vitest";
import { QuestSegmentLabel } from "../../src/ui/thread/quest-segment.tsx";
import { DecisionBanner, focusThreadAsk } from "../../src/ui/thread/ask-pointer.tsx";
import { decisionsAt } from "../../src/ui/thread/provenance.tsx";

const hooks = vi.hoisted(() => ({ query: vi.fn(), openTab: vi.fn(), navigate: vi.fn() }));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  definePluginApp: (setup: PluginAppSetup) => ({ setup }), experimental_useRpcQuery: hooks.query,
  experimental_useAppPanel: () => ({ openTab: hooks.openTab }), useBbNavigate: () => ({ toPluginPanel: hooks.navigate }),
}));
vi.mock("../../src/ui/surface-clock.ts", () => ({ useMinute: () => 180_000 }));

const markup = (node: ReactNode): string => {
  if (Array.isArray(node)) return node.map(markup).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  const { props } = node as ReactElement<{ children?: ReactNode; className?: string; title?: string }>;
  return `<span class="${props.className ?? ""}" title="${props.title ?? ""}">${markup(props.children)}</span>`;
};

const base = {
  questId: "qst_sample", shortName: "envoy", keeper: { name: "Wren", threadId: "thr_keeper" },
  state: "Needs you", paused: true, steps: [{ id: "1", status: "verified" }, { id: "2", status: "doing" }],
  homeCount: 4, workerStep: null, former: false, failure: null,
} as const;

it("registers the quest before the journal, with native expanded details and no floating header row", async () => {
  const { default: app } = await import("../../app.tsx");
  const slots = new Proxy<Record<string, ReturnType<typeof vi.fn>>>({}, { get: (target, key: string) => target[key] ??= vi.fn() });
  app.setup({ slots, commands: { register: vi.fn() }, composer: { customize: vi.fn() } } as unknown as PluginAppBuilder);
  expect(slots.messageDirective.mock.calls.map(([{ id }]) => id)).toEqual(["tavern-ask"]);
  expect(slots.experimental_threadHeaderRow).not.toHaveBeenCalled();
  const [quest, journal] = slots.experimental_threadContextSegment.mock.calls.map(([segment]) => segment);
  expect([quest.id, journal.id]).toEqual(["quest", "journal"]);
  expect(quest.group).toBe(journal.group);
  expect(quest.order).toBeLessThan(journal.order ?? Infinity);
  expect(quest.details).toBeTypeOf("function");
  expect(slots.experimental_messageMetadata).toHaveBeenCalledWith(expect.objectContaining({ id: "tavern-provenance" }));
  expect(slots.experimental_tab.mock.calls.map(([{ id }]) => id)).toEqual(expect.arrayContaining(["ask", "quest", "journal"]));
});

it("shows standing, counts and a mini trail only for a current quest Keeper", () => {
  const html = markup(QuestSegmentLabel({ context: { ...base, job: "keeper" }, askCount: 3 }));
  for (const text of ["envoy", "Needs you", "3 asks", "paused", "1/2", "tv-quest-mini-trail"]) expect(html).toContain(text);
  const css = readFileSync(new URL("../../src/ui/thread/thread.css", import.meta.url), "utf8");
  expect(css).toMatch(/@media \(max-width: 480px\)[\s\S]*?\.tv-quest-mini-trail\s*\{\s*display: none/);
});

it("gives workers, home and former Keepers their own short labels", () => {
  const label = (context: Parameters<typeof QuestSegmentLabel>[0]["context"]) =>
    markup(QuestSegmentLabel({ context, askCount: 3 })).replace(/<[^>]+>/g, "");
  expect(label({ ...base, job: "smith", workerStep: 7 })).toBe("envoy · step 7 · reports to Wren");
  expect(label({ ...base, job: "home-keeper" })).toContain("Home · 4 quests");
  expect(label({ ...base, job: "keeper", former: true })).toBe("envoy · no longer leads");
});

it("jumps to and focuses a rendered ask, opening a collapsed card before scrolling", () => {
  const button = { getAttribute: () => "false", click: vi.fn(), focus: vi.fn() };
  const card = { dataset: { tavernThread: "thr_keeper", tavernAsk: "id" }, querySelector: () => button, scrollIntoView: vi.fn() };
  const container = { querySelectorAll: () => [card] } as unknown as Document;
  expect(focusThreadAsk(container, "thr_other", "id")).toBe(false);
  expect(focusThreadAsk(container, "thr_keeper", "id")).toBe(true);
  expect(button.click).toHaveBeenCalledOnce();
  expect(button.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(card.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
});

it("points to the oldest decision, including held and settings asks, and opens the Ask tab when there is no card", () => {
  const exact = { id: "hold", threadId: "thr_keeper", questId: "qst_sample", status: "open", createdAt: 60_000,
    exact: { summary: "Run the production check?", canReply: true } };
  hooks.query.mockReturnValue({ data: [{ kind: "ask", item: { ...exact, status: "answered" } }] });
  expect(DecisionBanner({ threadId: "thr_keeper" })).toBeNull();

  hooks.query.mockReturnValue({ data: [
    { kind: "ask", item: exact, messageId: "hidden" },
    { kind: "settings", item: { id: "setting", threadId: "thr_keeper", createdAt: 120_000 }, messageId: null },
  ] });
  const pointer = DecisionBanner({ threadId: "thr_keeper" })!;
  const words = markup(pointer).replace(/<[^>]+>/g, "");
  expect(words).toContain("Run the production check?");
  expect(words).toContain("2m");
  expect(words).toContain("+1 more");
  expect(words).toContain("reply “yes” or “no” here");
  const button = pointer.props.children[0].props.children[1].props.children[1];
  hooks.openTab.mockReturnValue(true);
  vi.stubGlobal("document", { querySelectorAll: () => [] });
  try { button.props.onClick(); }
  finally { vi.unstubAllGlobals(); }
  expect(hooks.openTab).toHaveBeenCalledWith({ tab: expect.objectContaining({ id: "ask" }), params: { id: "hold", kind: "ask" } });
  expect(hooks.navigate).not.toHaveBeenCalled();

  hooks.query.mockReturnValue({ data: [{ kind: "settings", item: { id: "setting", threadId: "thr_keeper", createdAt: 120_000 }, messageId: null }] });
  expect(markup(DecisionBanner({ threadId: "thr_keeper" }))).toContain("Review Tavern settings changes");
});

it("renders an anchored decision only on its own message, or docks it if it has no anchor", () => {
  const rows = [{ item: { id: "hold" }, messageId: "m1" }, { item: { id: "setting" }, messageId: null }];
  expect(decisionsAt(rows, "m1")).toEqual([rows[0]]);
  expect(decisionsAt(rows, "m2")).toEqual([]);
  expect(decisionsAt(rows, null)).toEqual([rows[1]]);
});
