import { expect, it, vi } from "vitest";
import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import type { NeedsView, SurfaceStanding } from "../../src/core/surfaces-rpc.ts";
import { registerPalette, paletteChoices } from "../../src/ui/page/palette.tsx";

const standing = (kind: "quest" | "home" | "outpost", options: Partial<SurfaceStanding> = {}): SurfaceStanding => ({
  quest: { questId: `qst_${kind}`, kind, name: kind === "home" ? "Tavern home" : "Check reports" },
  keeper: { name: kind === "home" ? "Alder" : "Birch", threadId: `thr_${kind}` },
  liveness: "Idle", closed: false, ...options,
} as SurfaceStanding);
const view = (standings: SurfaceStanding[] = [], queue: NeedsView["queue"] = []): NeedsView =>
  ({ standings, queue, count: queue.length, paused: false, blocked: [], more: [] });

it("offers only open quests, and lets you message any current unarchived Keeper", () => {
  const needs = view([standing("home"), standing("quest"), standing("outpost", { liveness: "Archived" }),
    standing("quest", { closed: true })]);
  expect(paletteChoices(needs, "quest").map(({ label, path }) => [label, path])).toEqual([
    ["Check reports", "quest/qst_quest"], ["Check reports · Outpost", "quest/qst_outpost"],
  ]);
  expect(paletteChoices(needs, "keeper").map(({ label, threadId }) => [label, threadId])).toEqual([
    ["Alder · Home Keeper", "thr_home"], ["Birch · Check reports", "thr_quest"],
  ]);
});

it("hides unavailable commands and dispatches only the actions the user picked", async () => {
  const commands = new Map<string, Parameters<PluginAppBuilder["commands"]["register"]>[0]>();
  let needs: NeedsView | undefined;
  const run = vi.fn();
  registerPalette({ commands: { register: command => { commands.set(command.id, command); } } } as PluginAppBuilder,
    () => needs, run, () => true);
  const context = {} as Parameters<NonNullable<ReturnType<typeof commands.get>>["run"]>[0];
  const available = () => [...commands.values()].filter(command => command.isAvailable?.(context)).map(({ id }) => id);
  expect(available()).toEqual(["open-room", "open-insights"]);
  needs = view([standing("home"), standing("quest")], [{ item: { id: "first" } } as NeedsView["queue"][number]]);
  expect(available()).toEqual(["next-ask", "go-to-quest", "message-keeper", "open-room", "open-home", "open-insights"]);
  await commands.get("next-ask")?.run(context);
  expect(run).toHaveBeenCalledWith("next-ask");
  await commands.get("open-insights")?.run(context);
  expect(run).toHaveBeenCalledWith("open-insights");
});
