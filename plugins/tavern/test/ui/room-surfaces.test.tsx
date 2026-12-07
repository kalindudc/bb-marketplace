import { readFileSync } from "node:fs";
import type { ReactElement, ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { CLASS_ICON, ENAMEL } from "../../src/core/marks.ts";
import { WORKER_JOBS } from "../../src/core/jobs.ts";
import { ClassIcon, EnamelIcon } from "../../src/ui/kit/class-icon.tsx";
import { expectPlainWords } from "../fixtures/plain-words.ts";
import { assertPlainWords, renderToStaticMarkup } from "./fixture-markup.ts";
import { LEDGER_PAGE_SIZE } from "../../src/core/ledger.ts";
import type { AskView } from "../../src/core/ask.ts";
import { AskRows } from "../../src/ui/page/needs.tsx";
import type { SurfaceStanding } from "../../src/core/surfaces-rpc.ts";
import { Room, QuestRows } from "../../src/ui/page/room.tsx";
import { HomeIntake, HomeSpace, HomeStandings, IntakeRows, ReplaceHomeKeeper } from "../../src/ui/page/home.tsx";
import { ReadMore } from "../../src/ui/page/read-more.tsx";
import { Fold, Ledger, LedgerFold, QuestPane, WorkerRows } from "../../src/ui/page/quest-pane.tsx";
import { QuestMenu } from "../../src/ui/page/quest-menu.tsx";
import { QuestSpace } from "../../src/ui/page/quest.tsx";
import { StateWord, PageLink, PageSidebar, QuestName, pageRoute, resolveTavernPath } from "../../src/ui/page/sidebar.tsx";
import { KeeperBar, KeeperIdentity, Liveness } from "../../src/ui/page/keeper-bar.tsx";
import { PauseControls } from "../../src/ui/page/pause.tsx";
import { closeTalkTabs, TALK_TAB } from "../../src/ui/page/talk-tab.tsx";
import { registerPages } from "../../src/ui/page/page.tsx";
import { heldStepNumber, TrailCaption, trailParts } from "../../src/ui/page/trail.tsx";
import { homeNoticeKey } from "../../src/ui/page/home-notice.tsx";
import { NeedsPage } from "../../src/ui/page/needs.tsx";
import { historyDayBreak } from "../../src/core/since.ts";

const { toThread, query, closeTab, getTabs, fixture } = vi.hoisted(() => ({
  toThread: vi.fn(), query: vi.fn((): unknown => undefined), closeTab: vi.fn(), fixture: { viewScope: "" },
  getTabs: vi.fn((): unknown => ({ tabs: [] })),
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(), useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()], useContext: () => fixture.viewScope,
  useRef: (current: unknown) => ({ current }), useId: () => "fixture", useEffect: () => {},
  useLayoutEffect: (effect: () => void) => effect(), useMemo: (make: () => unknown) => make(),
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_useAppPanel: () => ({ openTab: vi.fn(), getTabs, closeTab }), experimental_usePanelTabs: getTabs,
  experimental_useSidebarThreads: () => ({ threads: [] }), experimental_useRpcQuery: query, useBbNavigate: () => ({ toThread }),
  experimental_usePluginId: () => "tavern",
}));
vi.mock("../../src/ui/surface-clock.ts", () => ({ useMinute: () => 10 }));

type Element = ReactElement<{ children?: ReactNode; onClick?: () => void; "aria-label"?: string }>;
function nodes(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as Element;
  return [element, ...nodes(element.props.children)];
}

const standing: SurfaceStanding = {
  quest: { questId: "qst_report", kind: "quest", name: "Report", shortName: "report", title: "Review the report",
    mandate: "Check the report", state: "open", outpostId: null },
  keeper: { threadId: "thr_current", questId: "qst_report", revision: 2, name: "Birch" },
  state: "On track", reason: "No open steps", changedAt: null, closed: false, paused: false, quiet: false, liveness: "Idle", keeperUpdatedAt: null,
  keeperActive: false, keeperFailed: false, openAsks: 0, oldestAt: null,
  openSteps: false, blockedSteps: 0, blockedMinutes: 1, lastActivityAt: 0,
};
const plan = { doneWhen: [], deliverables: [], rules: [{ id: "rule", text: "Use a fixture" }], notes: [], changeCount: 0 };

it("omits 'No steps yet' once the quest is done", () => {
  const view = { standing, plan, steps: [], asks: [], spend: { usd: null, cap: null, held: false, line: "" },
    ledgerCount: 0, workCounts: [], workSummary: { openPrs: 0, mergedPrs: 0, deploys: 0 }, prsNeedKeeper: 0 };
  expect(nodes(QuestSpace({ view, unavailable: false })).some(node => node.props.children === "No steps yet")).toBe(true);
  const closed = { ...view, standing: { ...standing, closed: true, state: "Done" as const, liveness: "Closed" as const,
    quest: { ...standing.quest, state: "closed" as const } } };
  expect(nodes(QuestSpace({ view: closed, unavailable: false })).some(node => node.props.children === "No steps yet")).toBe(false);
});

it("keeps the full display name, visible state, pause and ask count in the desktop nav row", () => {
  const quest = { ...standing.quest, name: "An Unusually Long Quest Title" };
  const view = { count: 3, queue: [], more: [], standings: [{ ...standing, quest, paused: true, openAsks: 3, state: "Needs you" as const, reason: "3 asks need you" }],
    paused: false, blocked: [] };
  const tree = nodes(PageSidebar({ needs: view, route: "" }));
  const name = tree.find(node => node.type === QuestName)!;
  expect((name.props as { row: SurfaceStanding }).row.quest.name).toBe(quest.name);
  const rendered = nodes(QuestName((name.props as { row: SurfaceStanding })));
  expect(rendered[0].props).toMatchObject({ title: quest.name });
  expect(rendered.some(node => node.props.children === quest.name)).toBe(true);
  expect(tree.find(node => node.type === StateWord)?.props).toMatchObject({ state: "Needs you" });
  expect(tree.find(node => (node.props as { className?: string }).className === "tv-held")?.props.children).toEqual([expect.objectContaining({ props: { "aria-hidden": "true", children: "‖" } }), expect.objectContaining({ props: { className: "sr", children: "paused" } })]);
  expect(tree.some(node => (node.props as { count?: number }).count === 3)).toBe(true);
});

it("gives the common room's quest row one current Keeper control", () => {
  const tree = QuestRows({ rows: [standing], progress: new Map(), unavailable: false });
  expect(nodes(tree).some(node => node.type === KeeperIdentity)).toBe(true);
  const identity = nodes(KeeperIdentity({ standing, unavailable: false }));
  const actions = identity.filter(node => node.type === "a");
  expect(actions).toHaveLength(1);
  expect(actions[0].props["aria-label"]).toMatch(/Birch.*Report/);
  expect(identity.some(node => node.type === Liveness)).toBe(true);
  expect(nodes(KeeperIdentity({ standing, unavailable: true })).some(node => node.type === "a")).toBe(false);
});

it("shows progress only when the sidebar row has steps and never counts a claim as verified", () => {
  const needs = { count: 0, queue: [], more: [], standings: [standing], paused: false, blocked: [] };
  const steps = [{ id: "verified", status: "verified" as const }, { id: "claim", status: "done" as const }];
  const progress = [{ questId: standing.quest.questId, closedAt: null, dropped: false, steps }];
  expect(nodes(PageSidebar({ route: "", needs, progress })).some(node => node.props.children === "1 of 2 steps verified")).toBe(true);
  expect(nodes(PageSidebar({ route: "", needs })).some(node => node.props.children === "1 of 2 steps verified")).toBe(false);
});

it("shows one quiet line when there is nothing to do and teaches only enabled intake paths", () => {
  const needs = { count: 0, queue: [], more: [], standings: [], paused: false, blocked: [] };
  const quiet = nodes(NeedsPage({ view: needs, unavailable: false, inRoom: true, quietTally: { closed: 1, answered: 2 } }));
  expect(quiet.some(node => node.props.children === "Nothing needs you right now.")).toBe(true);
  const children = (node: Element) => Array.isArray(node.props.children) ? node.props.children.join("") : node.props.children;
  expect(quiet.some(node => children(node) === "Today: 1 quest closed, 2 asks answered.")).toBe(true);
  const home = { standing, asks: [], intake: [], intakeCount: 0 };
  expect(nodes(HomeIntake({ view: home })).some(node => children(node) === "Message Birch")).toBe(true);
  expect(nodes(HomeIntake({ view: home })).some(node => children(node) === ", or send a raven from Slack.")).toBe(false);
  expect(nodes(HomeIntake({ view: { ...home, ravensEnabled: true } })).some(node =>
    Array.isArray(node.props.children) && node.props.children.includes(", or send a raven from Slack."))).toBe(true);
});

it("shows the start card rather than a goal composer when there is no home", () => {
  const tree = HomeSpace({ view: { standing: null, asks: [], intake: [], intakeCount: 0 }, unavailable: false });
  expect(nodes(tree).some(node => typeof node.type === "function" && node.type.name === "StartHome")).toBe(true);
  expect(nodes(tree).some(node => typeof node.type === "function" && node.type.name === "KeeperBar")).toBe(false);
});

it("closes Tavern Message tabs without disturbing another plugin or the other tabs", () => {
  const closeTab = vi.fn();
  const getTabs = () => ({ tabs: [
    { key: "tavern", detail: { kind: "plugin", pluginId: "tavern", tab: TALK_TAB } },
    { key: "other", detail: { kind: "plugin", pluginId: "other", tab: TALK_TAB } },
    { key: "ledger", detail: { kind: "plugin", pluginId: "tavern", tab: { ...TALK_TAB, id: "ledger" } } },
  ] });
  closeTalkTabs({ getTabs, closeTab } as unknown as Parameters<typeof closeTalkTabs>[0], "tavern");
  expect(closeTab.mock.calls).toEqual([["tavern"]]);
});

it("closes a restored Message tab for another quest on first mount, retaining a matching tab", () => {
  const navPanel = vi.fn();
  registerPages({ slots: { navPanel, experimental_tab: vi.fn() } } as unknown as Parameters<typeof registerPages>[0]);
  query.mockReturnValue({ data: { standings: [standing] }, error: null });
  closeTab.mockClear();
  getTabs.mockReturnValue({ tabs: [
    { key: "stale", detail: { kind: "plugin", pluginId: "tavern", tab: TALK_TAB, params: { questId: "qst_other" } } },
    { key: "matching", detail: { kind: "plugin", pluginId: "tavern", tab: TALK_TAB, params: { questId: "qst_report" } } },
  ] });
  try {
    navPanel.mock.calls[0][0].component({ subPath: "quest/qst_report" });
    expect(closeTab.mock.calls).toEqual([["stale"]]);
  } finally { getTabs.mockReturnValue({ tabs: [] }); }
});

it("treats no home, an archived home and a final failure as distinct warning episodes", () => {
  expect(homeNoticeKey(undefined)).toBe("missing");
  const archived = { ...standing, keeperFailed: true, liveness: "Archived" as const, keeperUpdatedAt: 1 };
  expect(homeNoticeKey(archived)).toContain(archived.keeper.threadId);
  expect(homeNoticeKey({ ...archived, keeperUpdatedAt: 2 })).not.toBe(homeNoticeKey(archived));
  expect(homeNoticeKey({ ...archived, liveness: "Failed" })).not.toBe(homeNoticeKey(archived));
  expect(homeNoticeKey(standing)).toBeNull();
});

it("keeps home replacement available in the Common room", () => {
  const home = { ...standing, quest: { ...standing.quest, kind: "home" as const } };
  const view = { count: 0, queue: [], more: [], standings: [home], blocked: [], paused: false };
  expect(nodes(Room({ view, progress: [], unavailable: false })).some(node => node.type === ReplaceHomeKeeper)).toBe(true);
});

it("keeps the Home heading, Message, Pause and Replace together and keeps Standing on one line", () => {
  const home = { ...standing, quest: { ...standing.quest, kind: "home" as const } };
  const page = HomeSpace({ view: { standing: home, asks: [], intake: [], intakeCount: 0 }, unavailable: false });
  const barProps = nodes(page).find(node => node.type === KeeperBar)!.props as Parameters<typeof KeeperBar>[0];
  const row = nodes(KeeperBar(barProps)).find(node => (node.props as { className?: string }).className === "tv-title-row");
  expect(nodes(row).find(node => node.type === "h2")?.props).toMatchObject({ id: "tv-home-goal" });
  expect(nodes(row).find(node => node.type === "button")?.props).toMatchObject({ className: "btn pri", children: ["Message ", "Birch"] });
  const actions = nodes(row).filter(node => node.type === PauseControls || node.type === ReplaceHomeKeeper);
  expect(actions.map(node => node.type)).toEqual([PauseControls, ReplaceHomeKeeper]);
  expect(actions[0]?.props).toMatchObject({ questId: home.quest.questId });
  expect(nodes(page).some(node => node.type === ReplaceHomeKeeper)).toBe(false);
  const rowTable = nodes(HomeStandings({ quests: [standing], unavailable: false }))
    .find(node => typeof node.type === "function" && node.type.name === "StandingTable")!;
  const table = (rowTable.type as (props: object) => ReactNode)(rowTable.props);
  expect(nodes(table).find(node => node.type === KeeperIdentity)?.props).toMatchObject({ standing });
  expect(nodes(table).find(node => node.type === "td")?.props).toMatchObject({ className: "tv-home-standing" });
  const pageCss = readFileSync(new URL("../../src/ui/page/page.css", import.meta.url), "utf8");
  expect(pageCss).toMatch(/\.tv-home-table \.tv-home-standing\s*\{[^}]*white-space:\s*nowrap/);
});

it("keeps the four standings column labels associated with the stacked Quest tab cells", () => {
  const standings = <HomeStandings quests={[standing]}
    progress={[{ questId: standing.quest.questId, steps: [], closedAt: null, dropped: false, startedBy: "Maple" }]}
    showPlan={false} unavailable={false} />;
  assertPlainWords(standings);
  const table = renderToStaticMarkup(standings);
  expect(table).toContain('<table class="tv-home-table" role="table">');
  const columns = [...table.matchAll(/<th\b(?=[^>]*\brole="columnheader")(?=[^>]*\bid="([^"]+)")[^>]*>([^<]+)<\/th>/g)];
  expect(columns.map(([, , label]) => label)).toEqual(["Standing", "Quest or outpost", "Keeper", "Started by"]);
  for (const [, id] of columns) expect(table).toContain(`headers="${id}"`);
  expect(table).toContain('aria-label="Open Birch’s thread for Report"');
  expect(table).toContain('Maple</td>');
});

it("keeps archived Keepers live and remembers the paged Done fold, newest first", () => {
  const archived = { ...standing, liveness: "Archived" as const };
  const done = Array.from({ length: LEDGER_PAGE_SIZE + 1 }, (_, i): SurfaceStanding => ({
    ...standing, closed: true, state: i === LEDGER_PAGE_SIZE ? "Dropped" : "Done", quest: { ...standing.quest, questId: `qst_done${i}`, name: `Done quest ${i}`, state: "closed" },
  }));
  const progress = done.map(({ quest }, i) => ({ questId: quest.questId, closedAt: i === done.length - 1 ? 9 : -86_400_000 + i,
    dropped: i === done.length - 1, steps: [] }));
  const props = { quests: [archived, ...done], progress, unavailable: false, keeperName: "Aster" };
  const keys = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => keys.get(key), setItem: (key: string, value: string) => keys.set(key, value) });
  fixture.viewScope = "tavern:view:home";
  try {
    const folded = nodes(HomeStandings(props));
    // The heading counts open work only; the ended count lives on the fold.
    expect(nodes(folded.find(node => node.type === "h2")).some(node => node.props.children === 1)).toBe(true);
    const fold = folded.find(node => node.type === "details")!;
    expect(fold.props).toHaveProperty("open", false);
    const summary = nodes(fold).find(node => node.type === "summary")!;
    expect(nodes(summary).find(node => node.type === "strong")?.props.children).toBe(done.length);
    const caption = nodes(summary).find(node => node.type === "span")?.props.children;
    expect(caption).toEqual(["· ", "20 completed, 1 dropped", " · 1 today"]);
    expectPlainWords([(caption as string[]).join("")]);
    const toggle = (fold.props as { onToggle(event: { currentTarget: { open: boolean } }): void }).onToggle;
    toggle({ currentTarget: { open: true } });
    const expanded = nodes(HomeStandings(props));
    expect(expanded.find(node => node.type === "details")?.props).toHaveProperty("open", true);
    const doneTable = expanded.filter(node => typeof node.type === "function" && node.type.name === "StandingTable").at(-1)!;
    const names = (node: Element) => (node.props as { rows: SurfaceStanding[] }).rows.map(row => row.quest.name);
    expect(names(doneTable)).toEqual(done.map(row => row.quest.name).reverse().slice(0, LEDGER_PAGE_SIZE));
    const controls = expanded.find(node => typeof node.type === "function" && node.type.name === "HomePageControls"
      && (node.props as { label: string }).label === "Ended quests")!;
    expect(controls.props).toHaveProperty("next", LEDGER_PAGE_SIZE);
    (controls.props as { change(offset: number): void }).change(LEDGER_PAGE_SIZE);
    const earlier = nodes(HomeStandings(props)).filter(node => typeof node.type === "function" && node.type.name === "StandingTable").at(-1)!;
    expect(names(earlier)).toEqual(["Done quest 0"]);
  } finally {
    fixture.viewScope = "";
    vi.unstubAllGlobals();
  }
});

it("bounds open Home asks and opens a direct link to an ask on a later page", () => {
  const asks = Array.from({ length: LEDGER_PAGE_SIZE + 1 }, (_, index) => ({ id: `ask-${index}` }) as AskView);
  const view = { standing, asks, intake: [], intakeCount: 0 };
  const askRows = (ask?: string) => {
    const section = nodes(HomeSpace({ view, unavailable: false, ask }))
      .find(node => typeof node.type === "function" && node.type.name === "HomeAsks")!;
    return nodes((section.type as (props: object) => ReactNode)(section.props)).find(node => node.type === AskRows);
  };
  expect(askRows()?.props).toMatchObject({ items: asks.slice(0, LEDGER_PAGE_SIZE).map(item => ({ kind: "ask", item })) });
  const latest = asks.at(-1)!;
  expect(askRows(latest.id)?.props).toMatchObject({ items: [{ kind: "ask", item: latest }], focusAsk: latest.id });
});

it("restores Earlier intake and clips both the message and Home note without losing the text", () => {
  const at = new Date(2026, 0, 10, 12).getTime();
  const row = { id: "fixture", at, text: "The whole raven message", reason: "The whole Home Keeper note",
    outcome: "Set aside" as const, questId: null, link: null };
  const keys = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => keys.get(key), setItem: (key: string, value: string) => keys.set(key, value) });
  fixture.viewScope = "tavern:view:home";
  try {
    const view = { standing, asks: [], intake: [row], intakeCount: 8 };
    const fold = () => nodes(HomeIntake({ view })).find(node => node.type === "details")!;
    expect(nodes(fold()).find(node => node.type === "summary")?.props.children).toEqual([7, " earlier"]);
    expect(fold().props).toHaveProperty("open", false);
    expect(nodes(fold()).some(node => typeof node.type === "function" && node.type.name === "EarlierIntake")).toBe(false);
    (fold().props as { onToggle(event: { currentTarget: { open: boolean } }): void })
      .onToggle({ currentTarget: { open: true } });
    expect(fold().props).toHaveProperty("open", true);
    expect(nodes(fold()).some(node => typeof node.type === "function" && node.type.name === "EarlierIntake")).toBe(true);
    const list = nodes(IntakeRows({ rows: [row, { ...row, id: "other", at: at - 86_400_000 }], previous: at }));
    expect(list.filter(node => (node.props as { className?: string }).className === "tv-record-day")).toHaveLength(1);
    const texts = list.filter(node => node.type === ReadMore).slice(0, 2);
    for (const [index, expected] of [row.text, row.reason].entries()) {
      const props = texts[index].props as Parameters<typeof ReadMore>[0];
      expect(nodes(ReadMore(props)).find(node => node.type === "p")?.props).toMatchObject({
        className: expect.stringContaining("tv-goal-clamped"), children: expected,
      });
      keys.set(`${fixture.viewScope}:${props.viewKey}`, "true");
      expect(nodes(ReadMore(props)).find(node => node.type === "button")?.props).toMatchObject({
        children: "less", "aria-expanded": true,
      });
    }
    expect(readFileSync(new URL("../../src/ui/page/page.css", import.meta.url), "utf8"))
      .toMatch(/\.tv-goal-clamped\s*\{[^}]*-webkit-line-clamp: 2/);
  } finally {
    fixture.viewScope = "";
    vi.unstubAllGlobals();
  }
});

it("retains a blocked trail marker and uses it for a held step", () => {
  const steps = [{ id: "1", status: "blocked" }, { id: "2", status: "todo" }] as const;
  expect(trailParts(steps, true)).toMatchObject({ counts: { blocked: 1, open: 1 }, parts: [{ mark: "blocked" }, { mark: "open" }], notch: 0 });
});

it("mounts an exact selection on a ledger deep link without filling the search", () => {
  query.mockReturnValue({ data: undefined, error: null });
  const ledger = (route: { ledger?: boolean; ledgerAnchor?: string }) => {
    const tree = QuestPane({ questId: "qst_report", plan, ...route });
    const wrapper = nodes(tree).find(node => node.type === LedgerFold)!;
    return nodes(Fold(LedgerFold(wrapper.props as Parameters<typeof LedgerFold>[0]).props))
      .find(node => node.type === Ledger);
  };
  expect(ledger({})).toBeUndefined();
  expect(ledger({ ledger: true, ledgerAnchor: "Report" })?.props).toMatchObject({ anchor: "Report" });
  const view = nodes(Ledger({ questId: "qst_report", anchor: "Report" }));
  expect(view.find(node => node.type === "input")?.props).toMatchObject({ value: "" });
  expect(view.find(node => typeof node.type === "function" && node.type.name === "LedgerSelection")?.props).toMatchObject({ anchor: "Report" });
  expect(query).toHaveBeenLastCalledWith(expect.objectContaining({ method: "ledger.search",
    input: { questId: "qst_report", filter: "all", offset: 0, query: "" } }));
});

it("hides empty Details folds after an ending without hiding recorded work or ledger links", () => {
  query.mockImplementation((input?: { method: string }) => input?.method === "quest.details"
    ? { data: { workers: [], former: [], ledgerCount: 0 } } : { data: undefined });
  const pane = (props: Partial<Parameters<typeof QuestPane>[0]> = {}) =>
    renderToStaticMarkup(<QuestPane questId="qst_report" plan={{ ...plan, rules: [], notes: [] }}
      keeperThreadId="thr_keeper" workCounts={[]} closed {...props} />);
  const empty = pane();
  expect(empty).not.toContain("<summary");
  expect(empty).toContain("No additional details recorded.");
  expect(pane({ closed: false })).toMatch(/<summary[^>]*>.*Workers/s);
  expect(pane({ ledger: true, ledgerAnchor: "Report" })).toContain("Find an ask or decision");

  query.mockReturnValue({ data: { workers: [], former: [], ledgerCount: 2 } });
  const recorded = pane({ workCounts: [{ state: "merged", count: 1 }] });
  expect(recorded).toContain("<strong>Work</strong>");
  expect(recorded).toContain("<strong>Ledger</strong>");
  expect(recorded).not.toContain("No additional details recorded.");
});

it("keeps all 20 workers, the 177-record ledger count and an explicit former Keeper", () => {
  const workers = Array.from({ length: 20 }, (_, index) => ({
    threadId: `thr_worker${index}`, name: `Worker ${index + 1}`, job: WORKER_JOBS[index % WORKER_JOBS.length], step: index + 1, liveness: "Idle", retention: index === 0 ? "PR in review" : "Finished",
  }));
  query.mockReturnValue({ data: { workers, ledgerCount: 177, former: [
    { threadId: "thr_former", name: "Aster", successorName: "Birch", endedAt: 1, reason: "Fresh context" },
  ] } });
  const tree = nodes(QuestPane({ questId: "qst_report", plan }));
  const workerFold = tree.find(node => node.type === Fold && (node.props as { title?: string }).title === "Workers")!;
  expect(workerFold.props).toMatchObject({ count: 20 });
  const workerNodes = nodes(WorkerRows({ workers, live: true }));
  expect(renderToStaticMarkup(<WorkerRows workers={workers} live />)).toContain("Step 1 · PR in review");
  assertPlainWords(<WorkerRows workers={workers} live />);
  expect(workerNodes.filter(node => node.type === "button")).toHaveLength(20);
  expect(workerNodes.filter(node => node.type === ClassIcon).map(node => {
    const props = node.props as Parameters<typeof ClassIcon>[0];
    const rendered = ClassIcon(props);
    const svg = EnamelIcon(rendered.props);
    const fill = nodes(svg).find(child => (child.props as { className?: string }).className === "tv-enamel-fill");
    return [rendered.props.icon, (fill?.props as { d?: string }).d];
  })).toEqual(workers.map(({ job }) => [CLASS_ICON[job].icon, ENAMEL[job].shape + (ENAMEL[job].cutout ?? "")]));
  expect(tree.find(node => node.type === LedgerFold)?.props).toMatchObject({ count: 177 });
  const keeperFold = tree.find(node => node.type === Fold && (node.props as { title?: string }).title === "Keepers")!;
  const label = nodes(keeperFold.props.children).find(node => node.type === "strong")!;
  expect((label.props.children as string[]).join("")).toBe("Birch took over from Aster · Former");
});

it("keeps all-clear and failure-without-ask distinct", () => {
  const clear = { count: 0, queue: [], more: [], standings: [standing], blocked: [], paused: false };
  const failed = { ...standing, state: "Blocked" as const, liveness: "Failed" as const, keeperFailed: true,
    reason: "Birch's last turn failed: the model hit its rate limit" };
  const messages = (view: typeof clear) => nodes(NeedsPage({ view, unavailable: false, inRoom: true }))
    .filter(node => node.type === "p" || node.type === "strong").map(node => node.props.children);
  expect(messages(clear)).toContain("Nothing needs you right now.");
  expect(messages({ ...clear, standings: [failed] })).toContain("No decisions waiting. Blocked: Report (Birch's last turn failed: the model hit its rate limit).");
  expect(nodes(Room({ view: { ...clear, standings: [failed] }, progress: [], unavailable: false }))
    .find(node => node.type === QuestRows)?.props).toMatchObject({ rows: [failed] });
});

it("offers the quest menu only on open individual quests", () => {
  const view = { standing, plan, steps: [], asks: [], ledgerCount: 0, workCounts: [],
    workSummary: { openPrs: 0, mergedPrs: 0, deploys: 0 }, prsNeedKeeper: 0,
    spend: { usd: null, cap: null, held: false, line: "spend unknown; cap not enforced" } };
  expect(nodes(QuestMenu({ view, unavailable: false })).some(node => node.props["aria-label"] === "More quest actions")).toBe(true);
  expect(QuestMenu({ view: { ...view, standing: { ...standing, closed: true } }, unavailable: false })).toBeNull();
});

it("routes the command centre, home, focused ask and ledger, but no removed surfaces", () => {
  const ask = "283d8ac0-c9c2-423d-87c1-5eef6c8f45d1";
  expect(pageRoute("")).toEqual({ kind: "room" });
  expect(pageRoute("home")).toEqual({ kind: "home" });
  expect(pageRoute(`quest/qst_report/ask/${ask}`)).toEqual({ kind: "quest", questId: "qst_report", ask });
  expect(pageRoute("quest/qst_report/ledger")).toEqual({ kind: "quest", questId: "qst_report", ledger: true });
  expect(pageRoute("insights")).toEqual({ kind: "insights" });
  expect(resolveTavernPath("", "insights")).toBe("insights");
  for (const path of ["map", "closing-time", "characters", "machines"]) expect(pageRoute(path)).toBeNull();
});

it("resumes a selected quest, ledger, Home, Done or Settings when entering from the Tavern nav", () => {
  for (const path of ["quest/qst_report", "quest/qst_report/ledger", "home", "done", "settings/ravens"]) {
    expect(resolveTavernPath("", path, [standing])).toBe(path);
  }
});

it("does not let remembered state override an explicit room, quest, or Settings URL", () => {
  for (const path of ["room", "quest/qst_report/ledger", "settings/ravens"])
    expect(resolveTavernPath(path, "home", [standing])).toBe(path);
});

it("returns to the room without requesting a remembered quest that is closed or missing", () => {
  const saved = "quest/qst_report";
  expect(resolveTavernPath("", saved, [{ ...standing, closed: true }])).toBe("room");
  expect(resolveTavernPath("", saved, [])).toBe("room");
  expect(resolveTavernPath(saved, "home", [{ ...standing, closed: true }])).toBe(saved);
});

it("separates the step icons from the numbers and gives the caption a text equivalent", () => {
  const tree = nodes(TrailCaption({ verified: 0, claimed: 1, total: 3, compact: true }));
  expect(tree.filter(node => (node.props as { className?: string }).className === "tv-trail-pair")).toHaveLength(2);
  const css = readFileSync(new URL("../../src/ui/page/page.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.tv-trail-pair\s*\{\s*column-gap: \S+/);
  expect(css).toMatch(/\.tv-trail-caption\s*\{\s*flex-wrap: wrap/);
});

it("outlines the composer pointer with bb’s border token", () => {
  const css = readFileSync(new URL("../../src/ui/thread/thread.css", import.meta.url), "utf8");
  expect(css).toMatch(/\.tv-ask-pointer\s*\{[^}]*border: 1px solid var\(--border\)/);
  expect(css).not.toMatch(/\.tv-ask-pointer[^{}]*\{[^}]*border-radius/);
});

it("uses the actual journal step number, even when the trail is grouped", () => {
  const steps = Array.from({ length: 30 }, (_, i) => ({ id: String(i), status: i === 28 ? "doing" as const : i < 27 ? "verified" as const : "todo" as const }));
  expect(heldStepNumber(steps)).toBe(29);
  expect(heldStepNumber(steps.slice(0, 27))).toBeNull();
});

it("labels the local day change, including the transition into earlier rows", () => {
  const today = new Date(2026, 0, 2, 0, 5).getTime();
  const yesterday = new Date(2026, 0, 1, 23, 59).getTime();
  expect(historyDayBreak(today, yesterday)).toBeTruthy();
  expect(historyDayBreak(today, today)).toBeNull();
});

it("counts the archived Keeper after live quests and offers a replacement or drop on its row", () => {
  const label = "Blocked: Changes requested on example/patch#12";
  expect(StateWord({ state: "Blocked", reason: "Changes requested on example/patch#12" }).props)
    .toMatchObject({ title: label, "aria-label": label });
  const archived = { ...standing, state: "Keeper archived" as const, keeperFailed: true, liveness: "Archived" as const };
  const live = { ...standing, quest: { ...standing.quest, questId: "qst_live" as const } };
  const view = { count: 0, queue: [], more: [], standings: [archived, live], blocked: [], paused: false };
  const tree = nodes(Room({ view, progress: [], unavailable: false }));
  const words = tree.flatMap(node => [node.props.children].flat()).filter(child => typeof child === "string" || typeof child === "number").join("");
  expect(words).not.toContain("0 blocked");
  expect(words).toContain("1 keeper archived");
  const list = tree.find(node => node.type === QuestRows);
  expect(list?.props).toMatchObject({ rows: [live, archived] });
  const links = nodes(QuestRows({ rows: [archived], progress: new Map(), unavailable: false }))
    .filter(node => node.type === PageLink).map(node => node.props);
  expect(links).toEqual(expect.arrayContaining([
    expect.objectContaining({ path: "quest/qst_report/replace" }),
    expect.objectContaining({ path: "quest/qst_report/drop" }),
  ]));
});
