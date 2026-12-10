import { CLASS_ICON, ENAMEL } from "../../src/core/marks.ts";
import { assertPlainWords, renderToStaticMarkup } from "./fixture-markup.ts";
import type { ReactElement, ReactNode } from "react";
import type { PluginAppBuilder, PluginAppSetup } from "@get-bb/plugin-sdk/app";
import { expect, it, vi } from "vitest";
import { OpenAsks, OpenAsksContent, QuestSegment, QuestSegmentLabel } from "../../src/ui/thread/quest-segment.tsx";
import { questTab } from "../../src/ui/thread/quest-tab.tsx";
import { NoteRow } from "../../src/ui/thread/member-notes.tsx";
import { HeldTag } from "../../src/ui/page/sidebar.tsx";
import { KeeperChange } from "../../src/ui/page/quest-record.tsx";
import { DecisionBanner, ThreadDecisionBanner, registerDecisionBanners } from "../../src/ui/thread/ask-pointer.tsx";
import { pickFitStep } from "../../src/ui/thread/fit-step.ts";
import { QuestRow } from "../../src/ui/thread/quest-row.tsx";
import { decisionsAt, ThreadProvenance } from "../../src/ui/thread/provenance.tsx";

const hooks = vi.hoisted(() => ({
  query: vi.fn(), openTab: vi.fn(), navigate: vi.fn(), mutate: vi.fn(), effect: vi.fn(),
  state: vi.fn((value: unknown) => [value, vi.fn()]),
  composer: { key: "composer", scope: { kind: "thread", threadId: "thr_fixture" }, focus: vi.fn() },
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  definePluginApp: (setup: PluginAppSetup) => ({ setup }), experimental_useRpcQuery: hooks.query,
  experimental_useRpcMutation: () => ({ isPending: false, mutate: hooks.mutate }),
  experimental_useAppPanel: () => ({ openTab: hooks.openTab }), useBbNavigate: () => ({ toPluginPanel: hooks.navigate }),
  useBbContext: () => ({ threadId: "thr_fixture" }), experimental_usePluginId: () => "tavern",
  useComposer: () => hooks.composer, useRpc: () => ({ call: hooks.mutate }),
  experimental_usePanelTabs: () => ({ open: false, selectedKey: null, tabs: [] }),
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useRef: (current: unknown) => ({ current }), useContext: () => null, useId: () => "fixture-id", useState: hooks.state, useEffect: hooks.effect, useLayoutEffect() {},
}));
vi.mock("../../src/ui/surface-clock.ts", () => ({ useMinute: () => 180_000 }));

const markup = (node: ReactNode): string => {
  if (Array.isArray(node)) return node.map(markup).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  const { type, props } = node as ReactElement<{ children?: ReactNode; className?: string; title?: string }>;
  if (type === HeldTag) return markup(HeldTag(props as Parameters<typeof HeldTag>[0]));
  if (type === KeeperChange) return markup(KeeperChange(props as Parameters<typeof KeeperChange>[0]));
  return `<span class="${props.className ?? ""}" title="${props.title ?? ""}">${markup(props.children)}</span>`;
};

const base = {
  questWidget: "context", rowHidden: false, questId: "qst_sample", kind: "quest", openAsks: 0, keeperActive: false, name: "Envoy", title: "Envoy scaling overrides", shortName: "envoy", keeper: { name: "Wren", threadId: "thr_keeper" },
  state: "Needs you", reason: "2 asks need you", paused: true, steps: [{ id: "1", status: "verified" }, { id: "2", status: "doing" }],
  homeCount: 4, workerStep: null, former: false, failure: null, holderName: "Birch",
  takeover: { line: "Wren took over from Birch. Reason: Fresh context.", reason: "Fresh context", at: 120_000 },
} as const;

it("registers the quest before the journal, with native expanded details and no floating header row", async () => {
  const { default: app } = await import("../../app.tsx");
  const slots = new Proxy<Record<string, ReturnType<typeof vi.fn>>>({}, { get: (target, key: string) => target[key] ??= vi.fn() });
  const register = vi.fn();
  const customize = vi.fn(), experimental_registerCommand = vi.fn();
  app.setup({ slots, commands: { register }, composer: { customize, experimental_registerCommand } } as unknown as PluginAppBuilder);
  expect(experimental_registerCommand).toHaveBeenCalledWith(expect.objectContaining({
    defaultShortcut: { key: "t", mod: true, alt: true },
  }));
  expect(customize).toHaveBeenCalledWith(expect.objectContaining({
    id: "tavern-decisions", plusMenu: [expect.objectContaining({ label: "Show Tavern row" })],
  }));
  const command = register.mock.calls.find(([row]) => row.title === "Tavern: Show quest ledger")?.[0];
  const panel = { openTab: vi.fn() };
  expect(command.isAvailable({ threadId: null })).toBe(false);
  command.run({ threadId: "thr_fixture", experimental_panel: panel });
  expect(panel.openTab).toHaveBeenCalledWith({ tab: expect.objectContaining({ id: "quest" }) });
  const [action] = slots.experimental_threadAction.mock.calls.find(([row]) => row.id === "show-quest-ledger")!;
  expect(action.item({ thread: { id: "thr_other" }, data: "thr_fixture" })).toBeNull();
  action.item({ thread: { id: "thr_fixture" }, data: "thr_fixture", experimental_panel: panel }).run();
  expect(panel.openTab).toHaveBeenCalledTimes(2);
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

it.each([[250, 1], [249, 2], [156, 2], [155, 3], [100, 3], [99, 4], [20, 4]])("fits width %i with step %i", (width, step) => {
  expect(pickFitStep([250, 156, 100, 40], width)).toBe(step);
});

it("reaches crest only when the progress variant has no progress to show", () => {
  expect(pickFitStep([250, 150, 40, 40], 50)).toBe(4);
});

it.each([
  ["row", false, "QuestRow"], ["row", true, "DecisionBanner"], ["context", false, "DecisionBanner"],
] as const)("uses only the right composer surface for asks with %s, hidden %s", (questWidget, rowHidden, expected) => {
  hooks.query.mockReturnValue({ data: { ...base, questWidget, rowHidden, job: "keeper" } });
  const surfaces = markupComponents(ThreadDecisionBanner());
  expect(surfaces.filter(name => ["QuestRow", "DecisionBanner"].includes(name))).toEqual([expected]);
  expect(surfaces).toContain("SetupHoldCard");
});

it("shows a short quest name, counts and standing without repeating the Keeper in the Keeper's own row", () => {
  hooks.query.mockReturnValue({ data: [] });
  const context = { ...base, steps: [...base.steps], state: "On track" as const, reason: "Waiting on review of example/patch#12", job: "keeper" as const };
  const row = QuestRow({ context, threadId: base.keeper.threadId, hide: vi.fn(), busy: false });
  const text = renderToStaticMarkup(row);
  for (const words of ["Envoy", "On track: Waiting on review of example/patch#12", "Paused", "1/2", "tv-quest-mini-trail"]) expect(text).toContain(words);
  expect(text).not.toContain("Wren");
  assertPlainWords(row);
  const worker = QuestRow({ context: { ...context, job: "smith" }, threadId: "thr_worker", hide: vi.fn(), busy: false });
  expect(renderToStaticMarkup(worker)).toContain("reports to Wren");
  assertPlainWords(worker);
});

it("dispatches dismiss, the composer shortcut and the plus menu to that composer's thread", async () => {
  const customize = vi.fn(), experimental_registerCommand = vi.fn();
  registerDecisionBanners({ composer: { customize, experimental_registerCommand } } as unknown as PluginAppBuilder);
  const [{ banners, plusMenu: [show] }] = customize.mock.calls[0];
  const [shortcut] = experimental_registerCommand.mock.calls[0];
  const banner = banners[1].component();
  const context = { ...base, questWidget: "row", rowHidden: false, job: "keeper" };
  hooks.query.mockReturnValue({ data: context });
  hooks.mutate.mockClear().mockResolvedValue({ hidden: true });
  const effectCleanup: (() => void)[] = [];
  hooks.effect.mockImplementation((run: () => (() => void) | undefined) => {
    const cleanup = run();
    if (cleanup) effectCleanup.push(cleanup);
  });
  try {
    const rendered = renderThreadBody(banner);
    expect(show.disabled(hooks.composer)).toBe(true);
    const row = findComponent(rendered, "QuestRow") as unknown as ReactElement<Parameters<typeof QuestRow>[0]>;
    row.props.hide();
    expect(hooks.mutate).toHaveBeenLastCalledWith({ threadId: "thr_fixture", hidden: true });
    await shortcut.run({ composer: hooks.composer });
    expect(hooks.mutate.mock.calls.at(-1)?.[0]).toStrictEqual({ threadId: "thr_fixture" });
    hooks.query.mockReturnValue({ data: { ...context, rowHidden: true } });
    renderThreadBody(banner);
    expect(show.disabled(hooks.composer)).toBe(false);
    await show.run({ composer: hooks.composer });
    expect(hooks.mutate).toHaveBeenLastCalledWith({ threadId: "thr_fixture", hidden: false });
    expect(show.disabled({ ...hooks.composer, key: "different-draft" })).toBe(true);
    const replace = vi.fn(), focus = vi.fn();
    const newComposer = { ...hooks.composer, scope: { kind: "new-thread" },
      draft: { text: "Check the report", mentions: [], attachments: [] }, replace, focus };
    const rowChanges = hooks.mutate.mock.calls.length;
    await shortcut.run({ composer: newComposer });
    expect(focus).toHaveBeenCalledOnce();
    expect(replace.mock.calls[0][0](newComposer.draft)).toMatchObject({ text: "@Tavern Check the report" });
    expect(hooks.mutate).toHaveBeenCalledTimes(rowChanges);
    expect(experimental_registerCommand).toHaveBeenCalledOnce();
  } finally {
    for (const cleanup of effectCleanup) cleanup();
    hooks.effect.mockReset();
  }
});

it("opens the oldest worker ask first with the worker's assigned step", () => {
  const context = { ...base, steps: [...base.steps], job: "smith" as const, workerStep: 7 };
  const items = [{ kind: "ask", item: { id: "one", status: "open" } }, { kind: "ask", item: { id: "two", status: "open" } }];
  hooks.query.mockReturnValue({ data: items });
  const content = OpenAsks({ context });
  const section = OpenAsksContent({ ...content.props, composerThread: "thr_worker" });
  const cards = section!.props.children.at(-1).props.children[0] as ReactElement[];
  expect(cards.map(({ props }) => props)).toMatchObject([
    { expanded: true, threadId: "thr_worker", step: 7 },
    { expanded: false, threadId: "thr_worker", step: 7 },
  ]);
});

it("restores the row from its hidden segment without opening the ledger", async () => {
  hooks.query.mockImplementation(({ method }) => ({ data: method === "thread.quest" ? { ...base, questWidget: "row", rowHidden: true, job: "keeper" } : [] }));
  hooks.openTab.mockClear();
  hooks.mutate.mockClear().mockResolvedValue({ hidden: false });
  const element = QuestSegment({ threadId: "thr_fixture", projectId: "proj_fixture", environment: null, segments: [],
    isExpanded: false, onToggle: vi.fn() })!;
  const button = renderThreadBody(element) as ReactElement<{ onClick(): void; title: string; "aria-label": string }>;
  expect(button.props["aria-label"]).toBe(button.props.title);
  expect(button.props.title).toContain("1 of 2 steps complete");
  button.props.onClick();
  expect(hooks.mutate).toHaveBeenCalledWith({ threadId: "thr_fixture", hidden: false });
  expect(hooks.openTab).not.toHaveBeenCalled();
});

it("uses the same job silhouette in the context row, with a separate crest for the quest", () => {
  for (const job of Object.values(CLASS_ICON).map(({ icon }) => icon)) {
    const { shape, cutout } = ENAMEL[job];
    const kind = job === "home-keeper" ? "home" : "quest";
    const html = renderToStaticMarkup(QuestSegmentLabel({ context: { ...base, job, kind, steps: [] }, askCount: 0 }));
    expect(html).toContain(`data-icon="${job}"`);
    expect(html).toContain(`class="tv-enamel-fill" d="${shape + (cutout ?? "")}"`);
    expect(html).toContain("data-crest=");
  }
});

it("gives workers, home and former Keepers their own short labels", () => {
  const label = (context: Parameters<typeof QuestSegmentLabel>[0]["context"]) =>
    renderToStaticMarkup(QuestSegmentLabel({ context, askCount: 3 }));
  const worker = label({ ...base, job: "smith" });
  for (const text of ["reports to Wren", "Paused", "◆ 3", "1/2"]) expect(worker).toContain(text);
  expect(label({ ...base, job: "home-keeper" })).toContain("Home · 4 quests");
  expect(label({ ...base, job: "keeper", former: true })).toContain("Birch · no longer leads");
  const blocked = label({ ...base, job: "keeper", state: "Blocked", reason: "A step is blocked" });
  expect(blocked).toContain('class="tv-segment-state" title="Blocked: A step is blocked"');
  expect(blocked).toContain('class="tv-segment-state" title="Paused"');
});

it.each(["keeper", "smith", "home-keeper", "former"] as const)("opens the quest tab from a %s segment", kind => {
  const context = { ...base, job: kind === "former" ? "keeper" : kind, former: kind === "former" };
  hooks.query.mockImplementation(({ method }) => ({ data: method === "thread.quest" ? context : [] }));
  hooks.openTab.mockClear().mockReturnValue(true);
  const toggle = vi.fn();
  const element = QuestSegment({ threadId: "thr_fixture", projectId: "proj_fixture", environment: null, segments: [],
    isExpanded: false, onToggle: toggle })!;
  const button = renderThreadBody(element) as ReactElement<{ onClick(): void }>;
  expect(button.type).toBe("button");
  button.props.onClick();
  expect(hooks.openTab).toHaveBeenCalledWith({ tab: expect.objectContaining({ id: "quest" }) });
  expect(toggle).not.toHaveBeenCalled();
});

it.each(["keeper", "smith", "home-keeper", "former"] as const)("selects the appropriate ledger for a %s thread", kind => {
  const context = { ...base, job: kind === "former" ? "keeper" : kind, former: kind === "former" };
  hooks.query.mockImplementation(({ method }) => ({ data: method === "thread.quest" ? context : undefined }));
  const body = questTab.component({ threadId: "thr_fixture", environment: null }) as ReactElement;
  const tree = renderThreadBody(body);
  expect(markup(tree)).toContain(kind === "home-keeper" ? "Open home" : "Open quest");
  expect(markup(tree)).toContain("Envoy");
  expect(markup(tree)).toContain("Wren took over from Birch. Reason: Fresh context.");
  expect(findComponent(tree, "StateWord")?.props.state).toBe("Needs you");
  const components = markupComponents(tree);
  expect(components.includes("OpenAsks")).toBe(kind === "home-keeper");
  expect(components).toContain(kind === "home-keeper" ? "HomeLedger" : "QuestLedger");
  expect(components.includes("WorkerRecordContent")).toBe(kind === "smith");
  if (kind === "smith") {
    expect(components.indexOf("WorkerRecordContent")).toBeLessThan(components.indexOf("QuestLedger"));
    const fold = findComponent(tree, "Fold");
    expect(fold?.props.title).toBe("Quest ledger");
    expect(fold?.props.initiallyOpen).toBeFalsy();
  }
  expect(markup(tree).includes("no longer leads")).toBe(kind === "former");
  expect(hooks.query.mock.calls.at(-1)?.[0].method).toBe("thread.quest");
  hooks.query.mockReturnValue({ data: [{ kind: "ask", item: { id: "fixture", status: "open" } }] });
  const wrapped = OpenAsks({ context: { ...context, steps: [...context.steps] } });
  const open = OpenAsksContent(wrapped.props);
  expect(findComponent(open, "Decision")?.props.expanded).toBe(kind === "keeper" || kind === "home-keeper");
  expect(hooks.query).toHaveBeenLastCalledWith(expect.objectContaining({ method: "thread.decisions", input: { threadId: "thr_keeper" } }));
});

it("labels local notes and only sends an identified note when Re-send is clicked", () => {
  const note = { questId: base.questId, owner: "keeper", key: "release", title: "Release evidence", kind: "finding" as const,
    localOnly: true, externalId: null, url: null, updated: 1 };
  hooks.mutate.mockClear().mockResolvedValue({});
  const first = NoteRow({ note, canResend: false });
  expect(markup(first)).toContain("Local only");
  expect(markup(first)).not.toContain("Re-send");
  const row = NoteRow({ note, canResend: true });
  expect(markup(row)).toContain("Release evidence");
  expect(findElement(row, "summary")?.props).toMatchObject({ tabIndex: 0 });
  const button = findElement(row, "button") as ReactElement<{ onClick(): void; "aria-label": string }>;
  expect(button.props["aria-label"]).toBe("Re-send Release evidence");
  expect(hooks.mutate).not.toHaveBeenCalled();
  button.props.onClick();
  expect(hooks.mutate).toHaveBeenCalledWith({ questId: base.questId, owner: "keeper", key: "release" });
  const synced = NoteRow({ note: { ...note, localOnly: false, url: "https://example.com/note" }, canResend: true });
  expect(markup(synced)).toContain("Synced");
  expect(markup(synced)).toContain("Open in notes store");
  expect(findElement(synced, "button")).toBeUndefined();
});

function findElement(node: ReactNode, tag: string): ReactElement | undefined {
  if (Array.isArray(node)) return node.map(item => findElement(item, tag)).find(Boolean);
  if (!node || typeof node !== "object" || !("props" in node)) return;
  const element = node as ReactElement<{ children?: ReactNode }>;
  return element.type === tag ? element : findElement(element.props.children, tag);
}

function renderThreadBody(element: ReactElement): ReactNode {
  return typeof element.type === "function" ? (element.type as (props: unknown) => ReactNode)(element.props) : element;
}

function findComponent(node: ReactNode, name: string): ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) return node.map(child => findComponent(child, name)).find(Boolean);
  if (!node || typeof node !== "object" || !("props" in node)) return;
  const element = node as ReactElement<Record<string, unknown>>;
  if (typeof element.type === "function" && element.type.name === name) return element;
  return findComponent(element.props.children as ReactNode, name);
}

function markupComponents(node: ReactNode): string[] {
  if (Array.isArray(node)) return node.flatMap(markupComponents);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const element = node as ReactElement<{ children?: ReactNode }>;
  return (typeof element.type === "function" ? [element.type.name] : []).concat(markupComponents(element.props.children));
}

it("points to the oldest decision, including held and settings asks", () => {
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
  expect(markup(pointer)).toContain("tv-ask-pointer rounded-xl");
  expect(words).toContain("Run the production check?");
  expect(words).toContain("2m");
  expect(words).toContain("+1 more");
  expect(words).toContain("reply “yes” or “no” here");
  const button = pointer.props.children[0].props.children[1].props.children[1];
  hooks.openTab.mockReturnValue(true);
  vi.stubGlobal("document", { querySelectorAll: () => [] });
  try { button.props.onClick(); }
  finally { vi.unstubAllGlobals(); }
  expect(hooks.openTab).not.toHaveBeenCalledWith({ tab: expect.objectContaining({ id: "ask" }), params: { id: "hold", kind: "ask" } });
  expect(hooks.navigate).not.toHaveBeenCalled();

  hooks.query.mockReturnValue({ data: [{ kind: "settings", item: { id: "setting", threadId: "thr_keeper", createdAt: 120_000 }, messageId: null }] });
  const docked = markup(DecisionBanner({ threadId: "thr_keeper" }));
  expect(docked).not.toContain("tv-ask-pointer");
  expect(docked).toContain("tv-composer-docked");
});

it.each([
  ["a non-member settings change", "settings", "thr_outside"],
  ["a Keeper settings change", "settings", "thr_keeper"],
  ["settings requested by a worker", "settings", "thr_worker"],
  ["a held act", "ask", "thr_keeper"],
  ["a plain ask", "ask", "thr_keeper"],
] as const)("opens the full card above the composer from Answer ask for %s, even when its message card is on screen", (_, kind, issuer) => {
  const threadId = issuer === "thr_worker" ? "thr_keeper" : issuer;
  const item = { id: "decision", threadId: issuer, questId: "qst_sample", status: "open", createdAt: 60_000, question: "Choose" };
  const decision = { kind, item, messageId: issuer === threadId ? "not-loaded" : null };
  hooks.query.mockReturnValue({ data: [decision] });
  let selected: unknown;
  hooks.state.mockImplementation(value => [selected ?? value, (next: unknown) => { selected = next; }]);
  const rendered = { dataset: { tavernThread: threadId, tavernAsk: "decision" }, querySelector: () => ({ getAttribute: () => "false", click: vi.fn(), focus: vi.fn() }), scrollIntoView: vi.fn() };
  vi.stubGlobal("document", { querySelectorAll: () => [rendered] });
  try {
    const pointer = DecisionBanner({ threadId })!;
    pointer.props.children[0].props.children[1].props.children[1].props.onClick();
    expect(findComponent(DecisionBanner({ threadId }), "Decision")?.props).toMatchObject({ decision, focusOnOpen: true, panel: true });
    expect(rendered.scrollIntoView).not.toHaveBeenCalled();
  } finally {
    hooks.state.mockReset().mockImplementation(value => [value, vi.fn()]);
    vi.unstubAllGlobals();
  }
});

it("keeps one refusal in the transcript after the retry receipt is anchored", () => {
  const item = { id: "hold", threadId: "thr_keeper", status: "expired", exact: { refusal: { receiptKey: "act:one" } } };
  const decision = { kind: "ask", item, messageId: "hold-message" };
  const receipt = { key: "act:one", messageId: "retry-message", label: "Refused at use: Changed.", at: 100 };
  const onMessage = (id: string) => ThreadProvenance({ message: { id, threadId: item.threadId } } as Parameters<typeof ThreadProvenance>[0]);
  hooks.query.mockImplementation(({ method }) => ({ data: method === "thread.receipts" ? [] : [decision] }));
  expect(findComponent(onMessage("hold-message"), "Decision")).toBeDefined();
  hooks.query.mockImplementation(({ method }) => ({ data: method === "thread.receipts" ? [receipt] : [decision] }));
  expect(onMessage("hold-message")).toBeNull();
  expect(findComponent(onMessage("retry-message"), "ReceiptLines")?.props.lines).toEqual([receipt]);
});

it("renders an anchored decision only on its own message, or docks it if it has no anchor", () => {
  const rows = [{ item: { id: "hold" }, messageId: "m1" }, { item: { id: "setting" }, messageId: null }];
  expect(decisionsAt(rows, "m1")).toEqual([rows[0]]);
  expect(decisionsAt(rows, "m2")).toEqual([]);
  expect(decisionsAt(rows, null)).toEqual([rows[1]]);
});
