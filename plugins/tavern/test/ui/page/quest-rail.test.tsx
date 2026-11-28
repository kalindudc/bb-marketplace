import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot, type RenderedSlot } from "@get-bb/plugin-sdk/testing/app";
import { fireEvent, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rpcContract, type BoardQuestDetail } from "../../../src/shared/contract";
import { registerPageSurfaces } from "../../../src/ui/page/register";
import { blockedPlacement } from "../fixtures/placement";
import { railDetail } from "./quest-rail-fixture";
import * as scenes from "./scenes";
import { openQuestFold } from "./quest-page-support";

const slots: RenderedSlot[] = [];
beforeEach(() => { localStorage.clear(); vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { slots.splice(0).forEach(s => s.lifecycle.unmount()); });
async function mount(detail = railDetail) {
  const plugin = await loadPluginApp(async () => ({ default: definePluginApp(registerPageSurfaces) }));
  const slot = renderSlot(plugin.navPanels[0]!, { subPath: "quest/vault" }, { pluginId: "tavern", experimental_rpcContract: rpcContract, rpc: { registry: () => scenes.registry, room: () => scenes.richRoom, boardQuest: () => detail, ledger: () => scenes.ledgerFor(scenes.richRoom, { vault: detail }, "thr-wren"), undoDecision: () => ({ ok: true }) } });
  slots.push(slot);
  await slot.findByRole("heading", { name: detail.quest.title });
  return slot;
}
it("shows the per-class scopes in the screenshot fixture without claiming a Wanderer is fully guarded", async () => {
  const slot = await mount();
  await openQuestFold(slot, /^Party /);
  const party = slot.container.querySelector('[data-fold="quest.party"]')!;
  for (const words of ["scope: worktree · enforced", "scope: open · only protected files guarded", "scope: checker · enforced", "scope: readonly · enforced"]) expect(party.textContent).toContain(words);
});
it("names the current journal state on the quest page", async () => {
  const detail = structuredClone(railDetail);
  const waypoint = detail.quest.waypoints.find(w => w.state === "doing")!;
  waypoint.state = "reported";
  const slot = await mount(detail);
  const progress = await openQuestFold(slot, /^Progress and risk/);
  expect(progress.getByRole("region", { name: "Ready for review" })).toBeTruthy();
});
it("keeps a blocked waypoint's action and placement status out of the glyph column", async () => {
  const detail = structuredClone(railDetail);
  const waypoint = detail.quest.waypoints.find(w => w.state === "doing" && w.ownerMember)!;
  waypoint.state = "blocked";
  waypoint.ownerMember!.placement = blockedPlacement;
  const slot = await mount(detail);
  const progress = await openQuestFold(slot, /^Progress and risk/);
  const row = within(progress.getByRole("region", { name: "Blocked or rejected" })).getAllByRole("listitem").find(item => item.dataset.waypointRow === waypoint.id)!;
  const header = row.querySelector("summary")!;
  expect(header.textContent).toContain(waypoint.title);
  expect(header.textContent).toMatch(/blocked/i);
  const doneWhen = `Done when ${waypoint.doneWhen}`;
  const body = () => within(row).getByText(doneWhen);
  expect(row.querySelector("details")?.open).toBe(false);
  expect(body().closest("details:not([open])")).toBeTruthy();
  fireEvent.click(header);
  expect(row.querySelector("details")?.open).toBe(true);
  expect(body().textContent).toBe(doneWhen);
  const action = within(row).getByText(/^Review the blocked waypoint/);
  const cells = action.closest(".tv-item")!;
  const style = document.createElement("style");
  style.textContent = ["src/ui/page/page.css", "src/ui/kit/placement.css"].map(path => readFileSync(path, "utf8")).join("\n");
  document.head.append(style);
  try {
    expect(getComputedStyle(cells).display).toBe("grid");
    expect(getComputedStyle(cells.querySelector(".tv-item-s")!).gridColumn).toBe("2 / -1");
    expect(getComputedStyle(within(cells as HTMLElement).getByRole("group", { name: /^Where .* runs$/ })).gridColumn).toBe("2 / -1");
    const actionCell = Array.from(cells.children).find(child => child.contains(action))!;
    expect(getComputedStyle(actionCell).gridColumn).toBe("2 / -1");
  } finally {
    style.remove();
  }
});
it("caps newest decisions at three with Undo, folds rules with counts, and remembers both", async () => {
  const slot = await mount();
  const decided = (await openQuestFold(slot, /^Decided for you/)).getByRole("region", { name: "Decided for you (reversible calls)" });
  expect(within(decided).getAllByRole("listitem")).toHaveLength(3);
  expect(within(decided).getAllByRole("button", { name: /^Undo:/ })).toHaveLength(3);
  fireEvent.click(within(decided).getByRole("button", { name: "Show all 11" }));
  expect(within(decided).getAllByRole("listitem")).toHaveLength(11);
  await openQuestFold(slot, /^Manage quest/);
  const ledger = slot.container.querySelector('[data-fold="quest.rules"]')!;
  expect(ledger.querySelector(".tv-cell")).toBeNull();
  expect(ledger.textContent).toContain("3 active rules");
  fireEvent.click(within(ledger as HTMLElement).getByRole("button", { name: /rules and re-anchor/ }));
  expect(ledger.querySelector(".tv-cell")).not.toBeNull();
  slot.lifecycle.unmount(); slots.splice(slots.indexOf(slot), 1);
  const again = await mount();
  expect(within(again.getByRole("region", { name: "Decided for you (reversible calls)" })).getAllByRole("listitem")).toHaveLength(11);
  expect(again.container.querySelector('[data-fold="quest.rules"] .tv-cell')).not.toBeNull();
});
it("caps each note kind at the newest three and remembers Show all", async () => {
  const notes = Array.from({ length: 10 }, (_, i) => ({ ...railDetail.notes![i % 2]!, id: `n${i}`, text: `Note ${i}`, createdAt: scenes.min(i + 1), dueAt: i % 2 ? null : scenes.min(-i - 10) }));
  const detail = { ...railDetail, notes };
  const slot = await mount(detail);
  await openQuestFold(slot, /^Work record/);
  await openQuestFold(slot, /^Kept in mind/);
  const memory = slot.container.querySelector<HTMLElement>('[data-fold="quest.kept"]')!;
  expect(within(memory).getAllByRole("listitem")).toHaveLength(6);
  expect(within(memory).getAllByRole("listitem")[0]!.textContent).toContain("Note 0");
  fireEvent.click(within(memory).getAllByRole("button", { name: "Show all 5" })[0]!);
  expect(within(memory).getAllByRole("listitem")).toHaveLength(8);
  slot.lifecycle.unmount(); slots.splice(slots.indexOf(slot), 1);
  expect(within((await mount(detail)).container.querySelector<HTMLElement>('[data-fold="quest.kept"]')!).getAllByRole("listitem")).toHaveLength(8);
});
it("summarises healthy guards and remembers Show each member", async () => {
  const slot = await mount();
  await openQuestFold(slot, /^Manage quest/);
  await openQuestFold(slot, /^Guardrails/);
  const guards = slot.container.querySelector<HTMLElement>('[data-fold="quest.guards"]')!;
  expect(guards.textContent).toContain("4 members · no current alerts · 0 violations");
  expect(guards.querySelectorAll(".tv-guard")).toHaveLength(0);
  fireEvent.click(within(guards).getByRole("button", { name: "Show each member" }));
  expect(guards.querySelectorAll(".tv-guard")).toHaveLength(4);
  expect(guards.textContent).toContain("Recognized sensitive acts");
  expect(guards.textContent).not.toContain("readonly · writes none");
  slot.lifecycle.unmount(); slots.splice(slots.indexOf(slot), 1);
  expect((await mount()).container.querySelectorAll(".tv-guard")).toHaveLength(4);
});
it.each(["confirmed missing guard", "error", "pending"])("surfaces a current guard alert for %s in the brief and in Manage quest", async kind => {
  const detail = structuredClone(railDetail);
  const sc = detail.scopes![0]!;
  if (kind === "confirmed missing guard") { sc.armed = false; sc.guardCheckFailed = true; }
  if (kind === "error") sc.error = "Scope delivery failed";
  if (kind === "pending") sc.pendingAskId = "widen-1";

  const slot = await mount(detail);
  expect(within(slot.getByRole("region", { name: "Quest brief" })).getByRole("button", { name: "1 recorded guard problem" })).toBeTruthy();
  await openQuestFold(slot, /^Manage quest/);
  await openQuestFold(slot, /^Guardrails/);
  const guards = slot.container.querySelector('[data-fold="quest.guards"]')!;
  expect(guards.querySelectorAll(".tv-guard")).toHaveLength(1);
  expect(guards.querySelector(".tv-guard")!.textContent).toContain("Juno");
});
it.each(["startup", "watch", "off", "violation"])("does not count %s as a current guard alert", async kind => {
  const detail = structuredClone(railDetail);
  const sc = detail.scopes![0]!;
  if (kind === "startup") sc.armed = false;
  if (kind === "watch" || kind === "off") sc.mode = kind;
  if (kind === "violation") detail.violations = [{ threadId: sc.threadId, providerId: "pi", at: scenes.min(1), eventId: "v1", seq: 1, ruleId: "git.push", reason: "push is blocked", stopped: true, latencyMs: 1, mode: "enforce" }];
  const slot = await mount(detail);
  expect(within(slot.getByRole("region", { name: "Quest brief" })).queryByRole("button", { name: /recorded guard problem/ })).toBeNull();
  await openQuestFold(slot, /^Manage quest/);
  await openQuestFold(slot, /^Guardrails/);
  const guards = slot.container.querySelector('[data-fold="quest.guards"]')!;
  expect(guards.querySelectorAll(".tv-guard")).toHaveLength(0);
  expect(guards.textContent).not.toContain("need attention");
  if (kind === "violation") expect(guards.textContent).toContain("push is blocked");
});
it.each(["build", "done", "stopped"] as const)("keeps Stop and Undo out of the finished record for %s", async phase => {
  const detail: BoardQuestDetail = { ...railDetail, quest: { ...railDetail.quest, phase, endedAt: phase === "build" ? null : scenes.min(1) } };
  const slot = await mount(detail);
  expect(slot.queryByRole("button", { name: "Stop quest" }) !== null).toBe(phase === "build");
  const decided = await openQuestFold(slot, /^Decided for you/);
  expect(decided.queryAllByRole("button", { name: /^Undo:/ }).length).toBe(phase === "build" ? 3 : 0);
});
it("shares the nested Plan and changes fold across quests", async () => {
  const slot = await mount();
  await openQuestFold(slot, /^Progress and risk/);
  await openQuestFold(slot, /^Plan and changes/);
  slot.lifecycle.unmount(); slots.splice(slots.indexOf(slot), 1);
  const other = await mount({ ...railDetail, quest: { ...railDetail.quest, id: "another-quest" } });
  const progress = await openQuestFold(other, /^Progress and risk/);
  expect(progress.getByRole("button", { name: /^Plan and changes/ }).getAttribute("aria-expanded")).toBe("true");
});
