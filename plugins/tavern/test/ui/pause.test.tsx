import type { ReactElement, ReactNode } from "react";
import type { PluginAppBuilder, PluginAppSetup, PluginCommandRegistration, PluginNavPanelRegistration } from "@get-bb/plugin-sdk/app";
import { beforeEach, expect, it, vi } from "vitest";
import app from "../../app.tsx";
import { pauseRpc } from "../../src/server/rpc.ts";
import { GlobalPauseDetail, PauseControls } from "../../src/ui/page/pause.tsx";
import { pageRoute } from "../../src/ui/page/sidebar.tsx";

const { query, call, navigate, setState, effect, focusRoute } = vi.hoisted(() => ({
  query: vi.fn(), call: vi.fn(), navigate: vi.fn(), setState: vi.fn(), effect: vi.fn(), focusRoute: vi.fn(),
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(), useState: (initial: unknown) => [initial, setState],
  useMemo: (make: () => unknown) => make(),
  useEffect: (setup: () => unknown) => { effect(setup()); }, useLayoutEffect: () => {}, useRef: () => ({ current: { focus: focusRoute } }),
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  definePluginApp: (setup: PluginAppSetup) => ({ setup }), experimental_useRpcQuery: query,
  experimental_useSidebarThreads: () => ({ threads: [] }),
  experimental_useAppPanel: () => ({}), experimental_usePanelTabs: () => ({ tabs: [] }), experimental_usePluginId: () => "tavern",
  useRpc: () => ({ call }), useBbNavigate: () => ({ toPluginPanel: navigate }),
}));

type Props = { children?: ReactNode; role?: string; onClick?: () => Promise<void>; disabled?: boolean };
type Element = ReactElement<Props>;
const nodes = (node: ReactNode): Element[] =>
  Array.isArray(node) ? node.flatMap(nodes) : node && typeof node === "object" && "props" in node
    ? [node as Element, ...nodes((node as Element).props.children)] : [];
const word = (node: ReactNode): string =>
  Array.isArray(node) ? node.map(word).join("") : node && typeof node === "object" && "props" in node
    ? word((node as Element).props.children) : typeof node === "string" ? node : "";
const action = (node: ReactNode) => nodes(node).find(row => row.type === "button")!;
const since = new Date(2026, 0, 1, 14, 2).getTime();
const clear = {
  global: null, quest: null, stopping: [], heldThreads: 0, label: "Not paused", detail: "Any quest you paused stays paused.",
};
const held = {
  ...clear, global: { since }, heldThreads: 3, label: "Paused 14:02",
  detail: "Pause all holds 3 Tavern threads and their deliveries. It does not undo work already started.",
};
const stopping = {
  ...held, stopping: ["thr_waiting"], label: "Pausing · 1 stopping",
  detail: held.detail + " Waiting for BB to confirm: thr_waiting.",
};
const read = (data: unknown, error: Error | null = null) => query.mockReturnValue({ data, error, refetch: vi.fn() });

beforeEach(() => vi.clearAllMocks());

it("uses the server label and detail until it confirms every stop, then offers one Resume all", async () => {
  read(clear);
  call.mockResolvedValue(stopping);
  expect(word(action(PauseControls({})))).toBe("Pause all");
  await action(PauseControls({})).props.onClick?.();
  expect(call).toHaveBeenLastCalledWith("pause.pause", {});
  expect(query).toHaveBeenCalledWith({ contract: pauseRpc, method: "pause.status", input: {} });

  read(stopping);
  expect(word(PauseControls({}))).toContain(stopping.label);
  expect(word(GlobalPauseDetail())).toContain(stopping.detail);
  expect(word(PauseControls({}))).not.toContain(held.label);

  read(held);
  expect(word(PauseControls({}))).toContain(held.label);
  expect(word(GlobalPauseDetail())).toContain(held.detail);
  const resume = nodes(PauseControls({})).filter(node => node.type === "button");
  expect(resume.map(word)).toEqual(["Resume all"]);
  call.mockResolvedValue(clear);
  await resume[0].props.onClick?.();
  expect(call).toHaveBeenLastCalledWith("pause.resume", {});
  read(clear);
  expect(word(action(PauseControls({})))).toBe("Pause all");
  expect(GlobalPauseDetail()).toBeNull();
});

it("shows only a quest's own pause as Paused by you and preserves it after Resume all", async () => {
  const questId = "qst_fixture";
  read(held);
  expect(word(action(PauseControls({ questId })))).toBe("Pause quest");
  expect(word(PauseControls({ questId }))).not.toContain("Paused by you");
  const own = { ...held, quest: { since } };
  call.mockResolvedValue(own);
  await action(PauseControls({ questId })).props.onClick?.();
  expect(call).toHaveBeenLastCalledWith("pause.pause", { questId });

  for (const global of [held.global, null]) {
    read({ ...own, global });
    expect(word(PauseControls({ questId }))).toContain("Paused by you 14:02");
    expect(word(action(PauseControls({ questId })))).toBe("Resume quest");
  }
  call.mockResolvedValue(clear);
  await action(PauseControls({ questId })).props.onClick?.();
  expect(call).toHaveBeenLastCalledWith("pause.resume", { questId });
});

it("does not make a missing or stale status look like a confirmed pause", () => {
  read(undefined);
  expect(action(PauseControls({}))).toBeUndefined();
  read(held, new Error("Disconnected"));
  expect(action(PauseControls({})).props.disabled).toBe(true);
  expect(word(PauseControls({}))).toContain("Disconnected");
});

function install() {
  const register = vi.fn<(registration: PluginCommandRegistration) => void>();
  const slots = new Proxy<Record<string, ReturnType<typeof vi.fn>>>({}, { get: (target, key: string) => target[key] ??= vi.fn() });
  app.setup({ slots, commands: { register }, composer: { customize: vi.fn(), experimental_registerCommand: vi.fn() } } as unknown as PluginAppBuilder);
  slots.experimental_appOverlay.mock.calls.find(([slot]) => slot.id === "journal-client")![0].component();
  return {
    commands: new Map(register.mock.calls.map(([command]) => [command.title, command])),
    page: slots.navPanel.mock.calls[0][0] as PluginNavPanelRegistration,
  };
}

it("routes palette pause and resume through the same RPCs, and opens the oldest queue card", async () => {
  const id = "283d8ac0-c9c2-423d-87c1-5eef6c8f45d1";
  const queue = [{ kind: "settings", item: { id } }, { kind: "ask", item: { id: "later" } }];
  read({ standings: [], queue });
  const { commands } = install();
  const context = { threadId: null, projectId: null, experimental_panel: {} } as Parameters<PluginCommandRegistration["run"]>[0];
  call.mockResolvedValueOnce(stopping).mockResolvedValueOnce(clear);
  await commands.get("Tavern: Pause all")!.run(context);
  await commands.get("Tavern: Resume all")!.run(context);
  call.mockResolvedValueOnce({ queue });
  await commands.get("Tavern: Answer the oldest ask")!.run(context);
  expect(call.mock.calls).toEqual([["pause.pause", {}], ["pause.resume", {}], ["needs.list", {}]]);
  const subPath = `needs/ask/${id}`;
  expect(navigate).toHaveBeenCalledWith("tavern", { subPath });
  expect(pageRoute(subPath)).toEqual({ kind: "room", ask: id });
  call.mockResolvedValueOnce({ queue: [] });
  await commands.get("Tavern: Answer the oldest ask")!.run(context);
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(setState).toHaveBeenLastCalledWith("No asks need you.");
});

it("reports loading, exposes an error with Retry, and focuses the new route after navigation", () => {
  const { page } = install();
  read(undefined);
  const component = page.component as (props: { subPath: string }) => ReactNode;
  const loading = component({ subPath: "" });
  const note = nodes(loading).find(node => typeof node.type === "function" && node.type.name === "Unavailable")!;
  const render = (note.type as (props: unknown) => ReactNode);
  expect(nodes(render(note.props)).some(node => node.props.role === "status" && word(node) === "Loading Tavern…")).toBe(true);
  read(undefined, new Error("Connection interrupted."));
  const failure = nodes(component({ subPath: "" })).find(node => node.type === note.type)!;
  const error = render(failure.props);
  expect(nodes(error).some(node => node.props.role === "alert" && word(node).includes("Connection interrupted."))).toBe(true);
  expect(word(action(error))).toBe("Retry");
  focusRoute.mockClear();
  component({ subPath: "quest/qst_fixture" });
  expect(focusRoute).toHaveBeenCalledOnce();
  component({ subPath: "needs/ask/283d8ac0-c9c2-423d-87c1-5eef6c8f45d1" });
  expect(focusRoute).toHaveBeenCalledOnce();
});

it("announces a paused rail even when there are no open asks", () => {
  const { page } = install();
  read({ count: 2, paused: true });
  expect(page.experimental_useBadge?.()).toMatchObject({ count: 2, label: "2 need you, paused" });
  read({ count: 0, paused: true });
  expect(page.experimental_useBadge?.()).toMatchObject({ label: "Tavern paused" });
  read({ count: 0, paused: false });
  expect(page.experimental_useBadge?.()).toBeNull();
});
