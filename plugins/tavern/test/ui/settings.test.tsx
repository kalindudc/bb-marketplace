import type { ReactElement, ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { defaultSettings, listSettings } from "../../src/core/settings.ts";
import { groupedSettings, ModelField, SettingField } from "../../src/ui/settings-fields.tsx";
import { NameListField } from "../../src/ui/name-list-field.tsx";
import { TavernSettings } from "../../src/ui/settings.tsx";
import { expectPlainWords } from "../fixtures/plain-words.ts";
import { SettingsAsks } from "../../src/ui/ask-card.tsx";

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), effect: vi.fn(), sdk: { providers: { models: vi.fn() } } }));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_useRpcQuery: ({ method }: { method: string }) => ({ data: method === "settings.list" ? listSettings(defaultSettings()) : [], refetch: vi.fn() }),
  experimental_useRpcMutation: () => ({ mutate: mocks.mutate, isPending: false }),
  experimental_ProviderModelPicker: () => null,
  experimental_useSidebarThreads: () => ({ threads: [] }),
  experimental_DetailRow: () => null,
  experimental_Icon: () => null,
  useSdk: () => mocks.sdk,
}));

let state: unknown[] = [];
let cursor = 0;
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useId: () => "settings-id",
  useContext: () => "",
  useRef: (current: unknown) => ({ current }),
  useEffect: mocks.effect,
  useState: (initial: unknown) => {
    const i = cursor++;
    if (!(i in state)) state[i] = typeof initial === "function" ? initial() : initial;
    return [state[i], (value: unknown) => { state[i] = typeof value === "function" ? value(state[i]) : value; }];
  },
}));

function nodes(node: ReactNode): ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (node === null || typeof node !== "object" || !("props" in node)) return [];
  const el = node as ReactElement<Record<string, any>>;
  return [el, ...nodes(el.props.children)];
}

const render = () => { cursor = 0; return nodes(TavernSettings()); };
const button = (tree: ReturnType<typeof render>, label: string) => tree.find(el => el.type === "button" && el.props.children === label)!;

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  state = [];
  mocks.mutate.mockResolvedValue({ changed: [{}, {}] });
  mocks.sdk.providers.models.mockReturnValue(new Promise(() => {}));
});

it("verifies saved command approvals without applying a change", async () => {
  mocks.mutate.mockResolvedValueOnce(null);
  const tree = render();
  const row = tree.find(node => node.props.className === "tv-title-row" &&
    nodes(node).some(child => child.type === "h2" && child.props.children === "Command approvals"));
  button(nodes(row), "Verify saved command approvals").props.onClick();
  expect(mocks.mutate).toHaveBeenCalledWith({});
  await Promise.resolve();
  expect(render().some(node => node.props.children === "No saved command files have changed since approval.")).toBe(true);
});

it("finds the same settings by effect, help and unchanged keys", () => {
  const rows = listSettings(defaultSettings());
  expect(groupedSettings(rows, "combine review notices", false).map(row => row.key)).toEqual(["forgeFoldSeconds"]);
  expect(groupedSettings(rows, "forgeFoldSeconds", false)).toMatchObject([{ label: "Combine review notices for this many seconds" }]);
  expect(groupedSettings(rows, "command adapters JSON", false).map(row => row.key)).toContain("forgeProfiles");
  expect(groupedSettings(rows, "notify the keeper waiting work", false).map(row => row.key)).toEqual(["trackUnblockWakes"]);
});

it("finds placement settings by repository and shows the saved repository list", () => {
  const rule = { id: "remote", jobs: ["smith" as const], repos: ["code.example/team/repo"], environmentProvider: "remote-checkout" };
  const [row] = groupedSettings(listSettings({ ...defaultSettings(), placementRules: [rule] }), "repository", false);
  expect(row.key).toBe("placementRules");
  expectPlainWords([row.help]);
  const field = nodes(SettingField({ row, value: row.value, busy: false, stage: vi.fn() }));
  expect(JSON.parse(field.find(node => node.type === "textarea")!.props.value)).toEqual([rule]);
});

it("finds one model row by role, model, reasoning and both catalog keys", () => {
  const rows = listSettings({ ...defaultSettings(), rangerReasoning: "low" });
  for (const term of ["ranger model", "ranger reasoning", "rangerModel", "rangerReasoning", "rangermodel rangerreasoning"]) {
    expect(groupedSettings(rows, term, true).map(row => row.key)).toEqual(["rangerModel"]);
  }
  expect(groupedSettings(rows, "model", false)).toHaveLength(5);
  expect(groupedSettings(rows, "model", true)).toHaveLength(1);
});

it("pins the native picker to Pi, ignores mount reconciliation, and stages reasoning, models and reset together", () => {
  const row = groupedSettings(listSettings(defaultSettings()), "Ranger model", false)[0];
  const stage = vi.fn();
  const retry = vi.fn();
  const props = { row: { ...row, reasoning: row.reasoning! }, model: String(row.value), reasoning: "high", busy: false, stage };
  const offline = nodes(ModelField({ ...props, catalog: { status: "unavailable", retry } }));
  expect(offline.some(el => el.type === "input")).toBe(false);
  expect(offline.some(el => el.props.children === "Pi models unavailable.")).toBe(true);
  offline.find(el => el.type === "button")!.props.onClick();
  expect(retry).toHaveBeenCalledOnce();

  const ready = nodes(ModelField({ ...props, catalog: { status: "ready", retry } }));
  const picker = ready.find(el => el.props.allowProviderChange === false)!;
  expect(picker.props.value.providerId).toBe("pi");
  const selection = { providerId: "pi", model: "fixture/model", reasoningLevel: "low" };
  picker.props.onChange(selection);
  expect(stage).not.toHaveBeenCalled();
  ready.find(el => el.props.className === "tv-setting-picker")!.props.onClickCapture();
  picker.props.onChange(selection);
  button(ready, "Use Pi default").props.onClick();
  expect(stage.mock.calls).toEqual([["fixture/model", "low"], ["", ""]]);
});

it("uses full-width, wrapping textareas for path fields and house rules, and a native select for fixed choices", () => {
  const rows = listSettings(defaultSettings());
  for (const key of ["ravenSource", "ravenReply", "ravenAck", "houseRules", "sendCommands", "sendTools", "forgeProfiles", "defaultJob"] as const) {
    const row = rows.find(row => row.key === key)!;
    const field = nodes(SettingField({ row, value: row.value, busy: false, stage: vi.fn() }));
    if (key === "defaultJob") expect(field.some(el => el.type === "select")).toBe(true);
    else {
      expect(field[0].props.className).toContain("tv-setting-row-full");
      expect(field.some(el => el.type === "textarea")).toBe(true);
    }
    expect(field.some(el => el.type === "button" && el.props.type === "submit")).toBe(false);
  }
});

it("finds the Names section and edits removable chips without per-row saves", () => {
  const rows = listSettings(defaultSettings());
  expect(groupedSettings(rows, "names", false).filter(row => row.section === "names")).toHaveLength(7);
  const row = rows.find(row => row.key === "smithNames")!;
  const stage = vi.fn();
  const list = (value: string[]) => {
    cursor = 0;
    return nodes(NameListField({ row, value, defaults: ["Acorn", "Bramble"], busy: false, stage }));
  };
  let tree = list(["Acorn", "Bramble"]);
  tree.find(el => el.type === "details")!.props.onToggle({ currentTarget: { open: true } });
  tree = list(["Acorn", "Bramble"]);
  tree.find(el => el.props["aria-label"] === "Remove Acorn")!.props.onClick();
  expect(stage).toHaveBeenLastCalledWith(["Bramble"]);
  tree.find(el => el.type === "input")!.props.onChange({ target: { value: "Brook, Dune" } });
  tree = list(["Bramble"]);
  button(tree, "Add names").props.onClick();
  expect(stage).toHaveBeenLastCalledWith(["Bramble", "Brook", "Dune"]);
  expect(tree.some(el => el.type === "button" && el.props.children === "Save")).toBe(false);
  button(tree, "Restore defaults").props.onClick();
  expect(stage).toHaveBeenLastCalledWith(["Acorn", "Bramble"]);
  expect(list([]).some(el => el.props.role === "alert" && /at least one name/i.test(el.props.children))).toBe(true);
});

it("stages edits, keeps one save and a dirty count, warns on unload, restores on return and discards", async () => {
  const storage = new Map<string, string>();
  const addEventListener = vi.fn();
  vi.stubGlobal("sessionStorage", { getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
  vi.stubGlobal("window", { addEventListener, removeEventListener: vi.fn() });
  let tree = render();
  tree.find(el => el.type === SettingField && el.props.row.key === "workersPerQuest")!.props.stage("9");
  tree.find(el => el.type === SettingField && el.props.row.key === "defaultJob")!.props.stage("keeper");
  tree = render();
  expect(tree.filter(el => el.type === "button" && el.props.children === "Save changes")).toHaveLength(1);
  expect(tree.some(el => Array.isArray(el.props.children) && el.props.children[0] === 2 && el.props.children[2] === "changes")).toBe(true);
  for (const [effect] of mocks.effect.mock.calls) effect();
  const warn = addEventListener.mock.calls.find(([event]) => event === "beforeunload")?.[1];
  const event = { preventDefault: vi.fn(), returnValue: "" };
  warn(event);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(mocks.mutate).not.toHaveBeenCalled();
  state = [];
  tree = render();
  expect(tree.find(el => el.type === SettingField && el.props.row.key === "defaultJob")!.props.value).toBe("keeper");
  await button(tree, "Save changes").props.onClick();
  expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith({ changes: [
    { key: "workersPerQuest", before: 20, after: 9 }, { key: "defaultJob", before: "none", after: "keeper" },
  ] });
  tree = render();
  tree.find(el => el.type === SettingField && el.props.row.key === "defaultJob")!.props.stage("keeper");
  tree = render();
  button(tree, "Discard").props.onClick();
  expect(button(render(), "Save changes")).toBeUndefined();
  for (const [effect] of mocks.effect.mock.calls.slice(-3)) effect();
  expect(storage.size).toBe(0);
});

it("keeps unfinished list text, refuses invalid JSON, and reviews the exact array with the other edits", () => {
  const field = (tree: ReturnType<typeof render>, key: string) => tree.find(el => el.type === SettingField && el.props.row.key === key)!;
  let tree = render();
  field(tree, "sendCommands").props.stage(" [ ] ");
  expect(button(render(), "Save changes")).toBeUndefined();

  field(render(), "sendCommands").props.stage("[");
  tree = render();
  expect(field(tree, "sendCommands").props.value).toBe("[");
  button(tree, "Save changes").props.onClick();
  tree = render();
  expect(tree.find(el => el.props.role === "alert")?.props.children).toContain("JSON list of objects");
  expect(mocks.mutate).not.toHaveBeenCalled();

  const rules = [{ prefix: "fixture send", targetFlags: ["--to"] }];
  const typed = JSON.stringify(rules, null, 2);
  field(tree, "sendCommands").props.stage(typed);
  field(tree, "defaultJob").props.stage("keeper");
  expect(field(render(), "sendCommands").props.value).toBe(typed);
  button(render(), "Save changes").props.onClick();
  expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith({ changes: [
    { key: "sendCommands", before: [], after: rules },
    { key: "defaultJob", before: "none", after: "keeper" },
  ] });
});

it("focuses the shared settings card when the server queues a trust draft", async () => {
  mocks.mutate.mockResolvedValueOnce({ changed: [], confirmation: "fixture-ask" });
  render().find(el => el.type === SettingField && el.props.row.key === "alwaysAsk")!.props.stage("merge");
  await button(render(), "Save changes").props.onClick();
  expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith({
    changes: [{ key: "alwaysAsk", before: defaultSettings().alwaysAsk, after: "merge" }],
  });
  expect(render().find(el => el.type === SettingsAsks)?.props.focusAsk).toBe("fixture-ask");
});
