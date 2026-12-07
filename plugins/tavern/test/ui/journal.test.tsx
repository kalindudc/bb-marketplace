import type { ReactElement, ReactNode } from "react";
import { journalActionText, shortJournalId } from "../../src/shared/journal-action-text.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { definePluginApp } from "@get-bb/plugin-sdk/app";
import definition from "../../app.tsx";
import type { JournalNotebook, JournalNotebookEntry } from "../../src/server/journal-rpc.ts";
import { currency, trackerGroups } from "../../src/shared/journal-tracker.ts";
import { journalChanges } from "../../src/ui/kit/journal-cues.ts";
import { tallyMarks } from "../../src/ui/kit/journal-marks.tsx";
import { JournalSegmentSummary } from "../../src/ui/thread/journal-segment.tsx";
import { JournalTab } from "../../src/ui/thread/journal.tsx";
import { SettingsAsks } from "../../src/ui/ask-card.tsx";

const mocks = vi.hoisted(() => ({
  query: vi.fn(), mutate: vi.fn().mockResolvedValue({ historyId: 42 }), openTab: vi.fn(), call: vi.fn().mockResolvedValue(true),
  useEffect: vi.fn(),
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  definePluginApp: (setup: unknown) => ({ setup }),
  experimental_useRpcQuery: mocks.query,
  experimental_useSidebarThreads: () => ({ threads: [] }),
  experimental_useRpcMutation: () => ({ mutate: mocks.mutate, isPending: false }),
  experimental_useAppPanel: () => ({ openTab: mocks.openTab }),
  useRpc: () => ({ call: mocks.call }),
  useBbNavigate: () => ({ toPluginPanel: vi.fn() }),
}));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof import("react")>(),
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()],
  useMemo: (make: () => unknown) => make(),
  useCallback: (callback: unknown) => callback,
  useEffect: mocks.useEffect,
  useLayoutEffect: () => {},
  useRef: (value: unknown) => ({ current: value }),
  useId: () => "test-id",
}));

function entry(id: string, over: Partial<JournalNotebookEntry> = {}): JournalNotebookEntry {
  return { id, text: `Entry ${id}`, parent: null, owner: null, ownerIdleSince: null, status: "todo",
    evidence: [], notes: "", createdAt: 1, updatedAt: 2, doneAt: null, addedByUser: false, ...over };
}
const entries = [
  entry("000001", { status: "done", doneAt: 3 }),
  entry("000002", { text: "Build the notebook" }),
  entry("000003", { parent: "000002", status: "doing", text: "Draw the tally" }),
  entry("000004", { status: "blocked", owner: "thr_waiting", text: "Ship it" }),
  entry("000005", { status: "verified", doneAt: 5 }),
  entry("000006", { status: "rejected", text: "Count the lines" }),
  entry("000007", { owner: "thr_reported", ownerIdleSince: 8 }),
  entry("000008", { owner: "thr_working" }),
];
const fixture: JournalNotebook = {
  done: 2, total: 8, blocked: 1, next: { id: "000003", status: "doing", text: "Draw the tally" }, entries,
  canUndo: true, canRedo: false, readOnly: false, history: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.query.mockReturnValue({ data: fixture, isFetching: false });
});

type Element = ReactElement<{
  children?: ReactNode; className?: string; onClick?: () => void; "aria-label"?: string; disabled?: boolean; placeholder?: string;
}>;
function findElements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(findElements);
  if (node === null || typeof node !== "object" || !("props" in node)) return [];
  const el = node as Element;
  if (typeof el.type === "function") return findElements((el.type as (props: Element["props"]) => ReactNode)(el.props));
  return [el, ...findElements(el.props.children)];
}

const thread = { threadId: "thr_journal", projectId: "proj_test", environment: null };

it("opens the notebook from the progress segment, which shows its marker and counts", () => {
  const root = JournalSegmentSummary({ ...thread, segments: [], isExpanded: false, onToggle: vi.fn() });
  const button = findElements(root).find(el => el.type === "button");
  expect(button?.props["aria-label"]).toBe("Journal (checklist): 2 of 8 done, 1 blocked");
  expect(findElements(root).find(el => el.props.className === "jseg-short")?.props.children).toEqual([2, "/", 8]);
  button?.props.onClick?.();
  expect(mocks.openTab).toHaveBeenCalledWith({ tab: { id: "journal", context: { kind: "thread" }, availability: "action" } });
});

it("puts the ribbon on the server's current step, keeps done in its fold, and ticks through the client RPC", async () => {
  const tree = findElements(JournalTab({ ...thread, params: null }));
  expect(tree.some(el => el.props["aria-label"] === "Doing: Draw the tally. Show it in the list")).toBe(true);
  expect(tree.some(el => el.props["aria-label"] === "Mark “Entry 000001” not done")).toBe(false);
  expect(tree.some(el => el.props.placeholder === "Add a journal entry")).toBe(true);
  const tick = tree.find(el => el.props["aria-label"] === "Mark “Draw the tally” done");
  expect(tick?.type).toBe("button");
  tick?.props.onClick?.();
  expect(mocks.mutate).toHaveBeenCalledWith({ threadId: thread.threadId, action: "done", id: "000003" });
});

it("keeps Reported, Working and Blocked groups and the last completed timestamp", () => {
  expect(trackerGroups(entries).map(group => [group.id, group.entries.map(e => e.id)])).toEqual([
    ["reported", ["000007"]], ["working", ["000008"]], ["blocked", ["000004"]],
  ]);
  expect(currency(entries, 10 * 60_000 + 8)).toEqual({ lastDoneAt: 5, oldestOpenAt: 1, reported: 1, stale: true });
});

describe("the notebook marks", () => {
  it("draws one stroke per done entry, and none for open, blocked or rejected entries", () => {
    for (const done of [0, 1, 4, 5, 6, 24, 40]) {
      const marks = tallyMarks({ done, total: 60, blocked: 3, rejected: 2 }, 400);
      expect(marks.strokes).toHaveLength(done);
      expect(marks.folded).toBe(0);
    }
    const four = tallyMarks({ done: 4, total: 10 }, 400).strokes;
    const five = tallyMarks({ done: 5, total: 10 }, 400).strokes;
    expect(five.slice(0, 4)).toEqual(four);
    expect(five[4]!.y1).not.toBe(five[4]!.y2);
  });

  it("folds whole gates with more than 40 done, also in the fold's mini tally", () => {
    expect(tallyMarks({ done: 40, total: 100 }, 300).folded).toBe(0);
    expect(tallyMarks({ done: 70, total: 100 }, 300)).toMatchObject({ folded: 70, strokes: [] });
    const marks = tallyMarks({ done: 47, total: 47 }, 90, true);
    expect(marks.folded).toBe(45);
    expect(marks.strokes).toHaveLength(2);
    expect(marks.width).toBeLessThanOrEqual(90);
  });

  it("highlights new journal rows and Warden verdicts, not ticks or restored rows", () => {
    const after = { entries: [entry("000001", { status: "verified" }), entry("000003", { status: "done" }),
      entry("000009", { status: "done" }), entry("000010")], history: [
      { id: 1, at: 10, actor: "user", action: "done", entryIds: ["000003"], title: null },
      { id: 2, at: 11, actor: "warden", action: "verdict", entryIds: ["000001"], title: null },
      { id: 3, at: 12, actor: "user", action: "undo", entryIds: ["000009"], title: null },
      { id: 4, at: 13, actor: "agent", action: "add", entryIds: ["000010"], title: null },
      { id: 5, at: 14, actor: "agent", action: "update", entryIds: ["000010"], title: null },
    ] } satisfies Pick<JournalNotebook, "entries" | "history">;
    const { added, verified } = journalChanges(fixture, after);
    expect(added.map(row => row.id)).toEqual(["000010"]);
    expect(verified.map(row => row.id)).toEqual(["000001"]);
  });
});

function registrations() {
  const slots = {
    messageDirective: vi.fn(), experimental_threadHeaderRow: vi.fn(), experimental_messageMetadata: vi.fn(), experimental_tab: vi.fn(),
    experimental_threadAction: vi.fn(), experimental_threadContextCardSection: vi.fn(), experimental_threadContextSegment: vi.fn(),
    messageAction: vi.fn(), experimental_appOverlay: vi.fn(), settingsSection: vi.fn(), homepageSection: vi.fn(),
  };
  const commands = { register: vi.fn() };
  const composer = { customize: vi.fn(), experimental_registerCommand: vi.fn() };
  definition.setup({ slots, commands, composer } as unknown as Parameters<Parameters<typeof definePluginApp>[0]>[0]);
  return { slots, commands, composer };
}

it("registers the tab, shortcut, card, and segment beside Shuttle and before git", () => {
  const { slots, commands } = registrations();
  const segment = slots.experimental_threadContextSegment.mock.calls.find(([row]) => row.id === "journal")![0];
  expect(segment).toMatchObject({ title: "Journal (checklist)", group: "2_tavern-journal" });
  expect(segment.group > "2_pullRequest" && segment.group < "3_git").toBe(true);
  expect(segment.details).toBeUndefined();
  expect(slots.experimental_threadContextCardSection).toHaveBeenCalledWith(expect.objectContaining({ id: "journal", title: "Journal" }));
  expect(slots.experimental_tab).toHaveBeenCalledWith(expect.objectContaining({ id: "journal", title: "Journal (checklist)", icon: "tavern/journal" }));
  expect(commands.register).toHaveBeenCalledWith(expect.objectContaining({ id: "open-journal", defaultShortcut: { key: "l", mod: true, shift: true } }));
});

it("registers one grouped settings surface and no floating decision row", () => {
  const { slots } = registrations();
  expect(slots.settingsSection).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "tavern-settings", title: "Tavern settings" }));
  expect(slots.experimental_threadHeaderRow).not.toHaveBeenCalled();
});

it("registers one Tavern homepage section for the active quests board", () => {
  const { slots } = registrations();
  expect(slots.homepageSection).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "tavern", title: "Tavern" }));
});

it("omits absent scope keys from the settings card's RPC input", () => {
  mocks.query.mockReturnValue({ data: [] });
  expect(SettingsAsks({})).toBeNull();
  expect(mocks.query).toHaveBeenLastCalledWith(expect.objectContaining({ method: "settings.pending", input: {} }));
  expect(SettingsAsks({ threadId: thread.threadId })).toBeNull();
  expect(mocks.query).toHaveBeenLastCalledWith(expect.objectContaining({ method: "settings.pending", input: { threadId: thread.threadId } }));
});

it("registers Send to Tavern beside the journal action and passes its message link inputs", async () => {
  const { slots } = registrations();
  const [journal, raven] = slots.messageAction.mock.calls.map(([action]) => action);
  expect(journal.id).toBe("add-to-journal");
  expect(raven).toMatchObject({ id: "send-to-tavern", title: "Send to Tavern", icon: "tavern/raven" });
  const [{ component }] = slots.experimental_appOverlay.mock.calls[0]!;
  mocks.useEffect.mockImplementationOnce(effect => effect()).mockImplementationOnce(effect => effect());
  mocks.call.mockResolvedValueOnce({ id: "k7m2" });
  component();
  await raven.run({ threadId: "thr_fixture", message: { text: "entire message", experimental_messageSeq: 42 }, selectedText: "selection" });
  expect(mocks.call).toHaveBeenCalledWith("raven.send", { text: "selection", threadId: "thr_fixture", messageSeq: 42 });
});

it("uses selected message text to prefill the tab", () => {
  const { slots } = registrations();
  const [action] = slots.messageAction.mock.calls[0]!;
  action.run({ experimental_panel: { openTab: mocks.openTab }, message: { text: "the rest" }, selectedText: "the selection" });
  expect(mocks.openTab).toHaveBeenCalledWith(expect.objectContaining({ params: { text: "the selection" } }));
});

it("adds a composer draft without submitting it or discarding changed text", async () => {
  const { slots, composer } = registrations();
  const [{ component }] = slots.experimental_appOverlay.mock.calls[0]!;
  mocks.useEffect.mockImplementationOnce(effect => effect());
  component();
  const { sendMenu } = composer.customize.mock.calls.find(([item]) => item.id === "tavern-journal")![0];
  const draft = { text: "draft", mentions: [], attachments: ["attachment"] };
  const changed = { ...draft, text: "draft with a new line" };
  const replace = vi.fn();
  const submit = vi.fn();
  await sendMenu[0].run({ composer: { scope: { kind: "thread", threadId: thread.threadId }, text: " draft ", replace, submit } });
  expect(mocks.call).toHaveBeenCalledWith("journal.edit", { threadId: thread.threadId, action: "add", text: "draft" });
  expect(submit).not.toHaveBeenCalled();
  const [update] = replace.mock.calls[0]!;
  expect(update(changed)).toBe(changed);
  expect(update(draft)).toEqual({ ...draft, text: "" });
});

it("shows short entry ids the way 0.4.0 did", () => {
  expect(shortJournalId("000001")).toBe("001");
  expect(shortJournalId("0000ff")).toBe("0ff");
  expect(shortJournalId("001000")).toBe("1000");
  expect(journalActionText({ action: "start", entryIds: ["000001"], title: "Prepare" })).toBe("started [001] “Prepare”");
});
