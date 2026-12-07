import { readFileSync } from "node:fs";
import type { ReactElement, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { STATE_MARK } from "../../src/core/marks.ts";
import { compareStanding } from "../../src/core/needs.ts";
import { endingCounts, projectStanding } from "../../src/core/standing.ts";
import type { NeedsView, RoomRow, SurfaceStanding } from "../../src/core/surfaces-rpc.ts";
import { HearthMark, hearthWords } from "../../src/ui/kit/hearth.tsx";
import { EndedMark, PageLink, PageSidebar, QuestName } from "../../src/ui/page/sidebar.tsx";
import { QuestRows } from "../../src/ui/page/room.tsx";
import { KeeperIdentity } from "../../src/ui/page/keeper-bar.tsx";
import { Trail } from "../../src/ui/page/trail.tsx";

vi.mock("react", async original => ({
  ...await original<typeof import("react")>(), useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()],
  useContext: () => "", useRef: (current: unknown) => ({ current }), useEffect: () => {}, useLayoutEffect: () => {},
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_useSidebarThreads: () => ({ threads: [] }), experimental_useRpcQuery: () => ({}), useBbNavigate: () => ({}),
  experimental_usePluginId: () => "tavern", experimental_useAppPanel: () => ({}),
}));
vi.mock("../../src/ui/surface-clock.ts", () => ({ useMinute: () => 10 }));

type Element = ReactElement<{ children?: ReactNode; className?: string; path?: string; title?: string; "data-lit"?: boolean }>;
function nodes(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Element;
  return [element, ...nodes(element.props.children)];
}
const text = (node: ReactNode): string => nodes(node).flatMap(element => [element.props.children].flat())
  .filter(child => typeof child === "string" || typeof child === "number").join("");

const base: SurfaceStanding = {
  quest: { questId: "qst_report", kind: "quest", name: "Report", shortName: "report", title: "Review the report",
    mandate: "Check the report", state: "open", outpostId: null },
  keeper: { threadId: "thr_current", questId: "qst_report", revision: 1, name: "Birch" },
  state: "On track", reason: "No open steps", changedAt: null, closed: false, paused: false, quiet: false, liveness: "Idle", keeperUpdatedAt: null,
  keeperActive: false, keeperFailed: false, openAsks: 0, oldestAt: null,
  openSteps: false, blockedSteps: 0, blockedMinutes: 60, lastActivityAt: 0,
};
const ended = (i: number, state: "Done" | "Dropped" | "Retired", extra: Partial<SurfaceStanding> = {}): SurfaceStanding => ({
  ...base, closed: true, state, liveness: "Closed",
  quest: { ...base.quest, questId: `qst_end${i}`, name: `Trail survey ${i}`, state: "closed", kind: state === "Retired" ? "outpost" : "quest" },
  ...extra,
});
const view = (standings: SurfaceStanding[], working = 0): NeedsView =>
  ({ count: 0, queue: [], more: [], standings, blocked: [], paused: false, working });
const store = new Map<string, string>();
afterEach(() => { store.clear(); vi.unstubAllGlobals(); });
const remember = () => vi.stubGlobal("window", { localStorage: {
  getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value), removeItem: (key: string) => store.delete(key),
} });

it("counts a retired outpost apart from completed and dropped quests", () => {
  const retired = projectStanding({ ...ended(1, "Done"), quest: { kind: "outpost" }, now: 0 });
  expect(retired.state).toBe("Retired");
  expect(projectStanding({ ...base, closed: true, state: "Retired", now: 0 }).state).toBe("Retired");
  expect(projectStanding({ ...base, closed: true, dropped: true, quest: { kind: "quest" }, now: 0 }).state).toBe("Dropped");
  expect(endingCounts([...Array(9)].map(() => ({ state: "Done" })).concat([...Array(8)].map(() => ({ state: "Dropped" })), [{ state: "Retired" }])))
    .toBe("9 completed, 8 dropped, 1 retired");
  expect(endingCounts([{ state: "Done" }])).toBe("1 completed");
  expect(STATE_MARK.Retired.glyph).not.toBe(STATE_MARK.Done.glyph);
  expect([ended(1, "Retired"), { ...base }].sort(compareStanding)[0].state).toBe("On track");
});

it("keeps the Ended fold closed by default with a fixed header, and remembers it on the device", () => {
  const done = [ended(1, "Done"), ended(2, "Dropped"), ended(3, "Retired")];
  const fold = (tree: Element[]) => tree.find(node => node.type === "details")!;
  const closed = nodes(PageSidebar({ needs: view(done), route: "room" }));
  expect(fold(closed).props).toHaveProperty("open", false);
  const summary = closed.find(node => node.type === "summary")!;
  expect(text(summary)).toBe("Ended3: 1 completed, 1 dropped, 1 retired");
  expect(nodes(summary).find(node => node.props.className === "tv-nav-name")?.props.children).toBe("Ended");
  remember();
  (fold(closed).props as unknown as { onToggle(event: { currentTarget: { open: boolean } }): void }).onToggle({ currentTarget: { open: true } });
  expect(store.get("tavern:view:nav:ended-open")).toBe("true");
  expect(fold(nodes(PageSidebar({ needs: view(done), route: "room" }))).props).toHaveProperty("open", true);
});

it("lists the most recent few ended quests, newest first, with All ended quests on its own row", () => {
  const done = [...Array(8)].map((_, i) => ended(i, i % 2 ? "Dropped" : "Done"));
  const progress: RoomRow[] = done.map(({ quest }, i) => ({ questId: quest.questId, closedAt: i * 1000, dropped: i % 2 === 1, startedBy: "You", steps: [] }));
  const tree = nodes(PageSidebar({ needs: view(done), route: "room", progress, recent: 3 }));
  const links = tree.filter(node => node.type === PageLink);
  const quests = links.filter(node => node.props.className?.includes("tv-nav-ended")).map(node => node.props.path);
  expect(quests).toEqual(["quest/qst_end7", "quest/qst_end6", "quest/qst_end5"]);
  const all = links.find(node => node.props.path === "done")!;
  expect(all.props.className).toContain("tv-nav-row");
  expect(text(all)).toBe("All ended quests");
  // The quest on screen stays reachable in the list even when it is older than the recent few.
  const here = nodes(PageSidebar({ needs: view(done), route: "quest/qst_end0", progress, recent: 3 }))
    .filter(node => node.type === PageLink && node.props.className?.includes("tv-nav-ended")).map(node => node.props.path);
  expect(here).toEqual(["quest/qst_end7", "quest/qst_end6", "quest/qst_end5", "quest/qst_end0"]);
});

it("marks ended rows quietly: no state word and no progress line, even with steps", () => {
  const done = [ended(1, "Done"), ended(2, "Dropped"), ended(3, "Retired")];
  const steps = [{ id: "a", status: "verified" as const }, { id: "b", status: "blocked" as const }];
  const progress: RoomRow[] = done.map(({ quest }) => ({ questId: quest.questId, closedAt: 1, dropped: false, startedBy: "You", steps }));
  const tree = nodes(PageSidebar({ needs: view(done), route: "room", progress }));
  const rows = tree.filter(node => node.type === PageLink && node.props.className?.includes("tv-nav-ended"));
  expect(rows).toHaveLength(3);
  for (const row of rows) {
    const inside = nodes(row);
    expect(inside.some(node => node.props.className?.includes("tv-nav-progress"))).toBe(false);
    expect(inside.some(node => node.props.className?.includes("tv-nav-state"))).toBe(false);
    expect(inside.filter(node => node.type === EndedMark)).toHaveLength(1);
  }
  expect(done.map(row => text(EndedMark(row)))).toEqual(["completed", "dropped", "retired"]);
  // The crest carries no state badge.
  expect(tree.some(node => node.props.className === "tv-state")).toBe(false);
  // The room's ended rows drop the trail and the Keeper's liveness.
  const room = nodes(QuestRows({ rows: done, progress: new Map(progress.map(row => [row.questId, row])), unavailable: false }));
  expect(room.some(node => node.type === Trail)).toBe(false);
  expect(room.filter(node => node.type === KeeperIdentity).every(node => (node.props as { liveness?: boolean }).liveness === false)).toBe(true);
});

it("keeps the quest number whole while the shared name truncates", () => {
  const row = { ...base, label: "Phase six acceptance · Quest 16", twin: 16, quest: { ...base.quest, name: "Phase six acceptance" } };
  const parts = nodes(QuestName({ row }));
  expect(parts[0].props.title).toBe("Phase six acceptance · Quest 16");
  expect(parts.find(node => node.props.className === "tv-quest-name-text")?.props.children).toBe("Phase six acceptance");
  expect(text(parts.find(node => node.props.className === "tv-twin"))).toBe("#16");
  expect(nodes(QuestName({ row: base })).some(node => node.props.className === "tv-twin")).toBe(false);
  const css = readFileSync(new URL("../../src/ui/page/page.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.tv-twin \{[^}]*flex: none;[^}]*white-space: nowrap/);
  expect(css).toMatch(/\.tv-quest-name-text \{[^}]*min-inline-size: 0;[^}]*text-overflow: ellipsis/);
});

it("uses the shared weight scale to distinguish current rows and open asks from other sidebar names", () => {
  const css = readFileSync(new URL("../../src/ui/page/page.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.tv-surface-nav \.tv-nav-name \{[^}]*font-weight: var\(--tavern-weight-regular\)/);
  expect(css).toMatch(/\.tv-nav-row:is\(\[aria-current="page"\], :has\(> \.tv-nav-needs-count\)\) \.tv-nav-name \{[^}]*font-weight: var\(--tavern-weight-strong\)/);
  expect(css).toMatch(/\.tv-surface-nav \.tv-nav-needs-count \{[^}]*font-weight: var\(--tavern-weight-strong\)/);
});

it("lights the hearth while anyone works and names it for screen readers", () => {
  const lit = nodes(HearthMark({ lit: true }));
  expect(lit[0].props["data-lit"]).toBe(true);
  expect(lit.some(node => node.props.className?.includes("tv-hearth-flames"))).toBe(true);
  expect(lit.some(node => node.props.className === "tv-hearth-ember")).toBe(false);
  const out = nodes(HearthMark({ lit: false }));
  expect(out[0].props["data-lit"]).toBe(false);
  expect(out.some(node => node.props.className?.includes("tv-hearth-flames"))).toBe(false);
  expect(out.some(node => node.props.className === "tv-hearth-ember")).toBe(true);
  expect(hearthWords(2)).toBe("Hearth lit: 2 at work");
  expect(hearthWords(0)).toBe("Hearth unlit: nobody at work");
  const room = (working: number) => nodes(PageSidebar({ needs: { ...view([base], working), count: 3 }, route: "room" }))
    .find(node => node.type === PageLink && node.props.path === "room")!;
  expect(text(room(2))).toBe("Common room, hearth lit: 2 at work3, 3 need you");
  expect(nodes(room(2)).find(node => node.type === HearthMark)?.props).toMatchObject({ lit: true });
  expect(text(room(0))).toContain("hearth unlit: nobody at work");
  expect(nodes(room(0)).find(node => node.type === HearthMark)?.props).toMatchObject({ lit: false });
});

it("holds the hearth still under reduced motion and draws lit and unlit by shape", () => {
  const css = readFileSync(new URL("../../src/ui/kit/heraldry.css", import.meta.url), "utf8");
  expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.tv-hearth-flames \.tv-flame \{ animation: none/);
  expect(css).toMatch(/\.tv-hearth-flames\.tv-motion-hearth \.tv-flame \{ animation:/);
});

it("replaces an empty Quests heading with one calm line", () => {
  const tree = nodes(PageSidebar({ needs: view([ended(1, "Done")]), route: "room" }));
  expect(tree.some(node => node.type === "h2" && node.props.children === "Quests")).toBe(false);
  expect(text(tree.find(node => node.props.className === "tv-nav-calm"))).toBe(" No open quests");
  const open = nodes(PageSidebar({ needs: view([base]), route: "room" }));
  expect(open.some(node => node.type === "h2" && node.props.children === "Quests")).toBe(true);
  expect(open.some(node => node.props.className === "tv-nav-calm")).toBe(false);
});
