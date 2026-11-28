import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot, type RenderedSlot } from "@get-bb/plugin-sdk/testing/app";
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { rpcContract, type BoardQuestDetail } from "../../../src/shared/contract";
import { attentionView } from "../../../src/shared/attention";
import { registerPageSurfaces } from "../../../src/ui/page/register";
import { railDetail } from "./quest-rail-fixture";
import { min, registry, richRoom } from "./scenes";

const slots: RenderedSlot[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => slots.splice(0).forEach(slot => slot.lifecycle.unmount()));
const openAsk = railDetail.asks[0]!;
const askAttention = { items: [{ id: openAsk.id, kind: "ask" as const, questId: "vault", keeperThreadId: openAsk.keeperThreadId, title: openAsk.question, action: "Answer", since: openAsk.createdAt, seen: false }], needYou: 1, new: 0, heldByYou: 0 };
const busy = { ...railDetail, attention: askAttention };
const finished: BoardQuestDetail = { ...railDetail, quest: { ...railDetail.quest, phase: "done", endedAt: min(1) }, tale: { outcome: "Both signals passed the evening check.", left: "Replace the spare battery.", skipped: [], wrappedAt: min(1) } };

async function mount(detail: BoardQuestDetail = railDetail, suffix = "", room = richRoom) {
  const plugin = await loadPluginApp(async () => ({ default: definePluginApp(registerPageSurfaces) }));
  const slot = renderSlot(plugin.navPanels[0]!, { subPath: `quest/${detail.quest.id}${suffix}` }, { pluginId: "tavern", experimental_rpcContract: rpcContract, rpc: {
    registry: () => registry, boardQuest: () => detail, room: () => room,
    unansweredMessages: () => ({ messages: [{ id: "route-search", kind: "steer", text: "Check the west light too.", at: min(1) }], nextCursor: null }),
    questSpend: () => ({ budgetCents: 4500, reachedAt: null, usdNanos: 100_000_000, missing: 0, sources: [] }),
  } });
  slots.push(slot);
  await slot.findByRole("region", { name: "Quest brief" }, { timeout: 3000 });
  return slot;
}

const index = (slot: RenderedSlot, name: string) => within(slot.getByRole("region", { name: "Quest details" })).getByRole("button", { name: new RegExp(`^${name}(?: |$)`) });

it("opens an empty quest with a calm brief and every detail fold closed", async () => {
  const empty = { ...railDetail, asks: [], rules: [], attention: attentionView(), quest: { ...railDetail.quest, plan: null, waypoints: [], members: [] } };
  const slot = await mount(empty);
  const brief = within(slot.getByRole("region", { name: "Quest brief" }));
  expect(brief.getByText("Nothing needs you.")).toBeTruthy();
  expect(slot.container.querySelector("progress")).toBeNull();
  expect(brief.queryByText(/No open asks|No dated proof|No blocked|0 added|No unseen/)).toBeNull();
  expect(slot.queryByRole("navigation", { name: "Jump to quest details" })).toBeNull();
  const details = within(slot.getByRole("region", { name: "Quest details" }));
  expect(details.getByRole("heading", { name: "Needs you 0" })).toBeTruthy();
  expect(details.queryByRole("button", { name: /^Needs you/ })).toBeNull();
  expect(details.queryByRole("button", { name: /^Party/ })).toBeNull();
  expect(details.queryAllByRole("button", { expanded: true })).toHaveLength(0);
});

it("keeps one actionable card per ask and the work list separate from the dependency lens", async () => {
  const slot = await mount(busy);
  expect(index(slot, "Needs you").getAttribute("aria-expanded")).toBe("true");
  const brief = within(slot.getByRole("region", { name: "Quest brief" }));
  expect(brief.queryByText(openAsk.question)).toBeNull();
  expect(brief.getByRole("button", { name: /1 open ask, oldest .+ ago/ })).toBeTruthy();
  fireEvent.click(brief.getByRole("button", { name: /1 open ask/ }));
  await waitFor(() => expect(slot.getAllByRole("region", { name: `Ask: ${openAsk.question}` })).toHaveLength(1));
  fireEvent.click(index(slot, "Progress and risk"));
  expect(slot.container.querySelectorAll('[data-waypoint-row="w3"]')).toHaveLength(1);
  expect(slot.queryByRole("region", { name: "Quest dependencies" })).toBeNull();
  fireEvent.click(slot.getByRole("button", { name: /^Dependencies/ }));
  expect(slot.getByRole("region", { name: "Quest dependencies" })).toBeTruthy();
  expect(slot.container.querySelectorAll('[data-waypoint-row="w3"]')).toHaveLength(1);
});

it("remembers activity across quests but closes Needs you only on this quest", async () => {
  const first = await mount(busy);
  fireEvent.click(index(first, "Latest activity"));
  fireEvent.click(index(first, "Needs you"));
  first.lifecycle.unmount();
  const otherId = "another-quest";
  const other = await mount({ ...busy, asks: [{ ...openAsk, boardQuestId: otherId }], attention: { ...askAttention, items: [{ ...askAttention.items[0]!, questId: otherId }] }, quest: { ...busy.quest, id: otherId } });
  expect(index(other, "Latest activity").getAttribute("aria-expanded")).toBe("true");
  expect(index(other, "Needs you").getAttribute("aria-expanded")).toBe("true");
  other.lifecycle.unmount();
  const deep = await mount(busy, `/ask/${openAsk.id}`);
  expect(index(deep, "Needs you").getAttribute("aria-expanded")).toBe("true");
  await waitFor(() => expect(document.activeElement?.closest("details")?.id).toBe(`tv-ask-${openAsk.id}`));
  expect(index(deep, "Latest activity").getAttribute("aria-expanded")).toBe("true");
  expect(index(deep, "Progress and risk").getAttribute("aria-expanded")).toBe("false");
  deep.lifecycle.unmount();
  const reopened = await mount(busy);
  expect(index(reopened, "Needs you").getAttribute("aria-expanded")).toBe("false");
  const later = { ...openAsk, id: "later-ask", createdAt: Date.now() + 1000 };
  await act(async () => {
    reopened.lifecycle.unmount();
  });
  const fresh = await mount({ ...busy, asks: [later], attention: { ...askAttention, items: [{ ...askAttention.items[0]!, id: later.id, since: later.createdAt }] } });
  expect(index(fresh, "Needs you").getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(index(fresh, "Needs you"));
  expect(index(fresh, "Needs you").getAttribute("aria-expanded")).toBe("false");
});

it("keeps past steers behind a named fold in Answers and retains the controls", async () => {
  const slot = await mount({ ...busy, summaries: [{ id: "signal-answer", title: "Which station passed?", keeperThreadId: busy.quest.keeperThreadId, boardQuestId: busy.quest.id, createdAt: min(3), seen: true, correctedBy: null }] });
  expect(slot.getByRole("button", { name: "Hold" })).toBeTruthy();
  expect(slot.getByRole("button", { name: "Stop quest" })).toBeTruthy();
  expect(slot.getAllByRole("button", { name: /Open Wren.s thread/ })).toHaveLength(1);
  expect(slot.queryByText("Check the west light too.")).toBeNull();
  fireEvent.click(index(slot, "Answers"));
  fireEvent.click(await slot.findByRole("button", { name: /Messages without a linked answer/ }));
  expect(await slot.findByText(/Check the west light too/)).toBeTruthy();
  expect(slot.getByRole("button", { name: "Search" })).toBeTruthy();
  fireEvent.click(index(slot, "Manage quest"));
  expect(slot.getByText("Rename quest")).toBeTruthy();
  expect(await slot.findByRole("region", { name: "Quest spend" })).toBeTruthy();
});

it.each(["waypoint", "decision", "report", "summary"] as const)("opens a deep-linked %s and focuses it without remembering the fold", async kind => {
  const summary = { id: "signal-answer", title: "Which station passed?", body: "The east station passed the evening check.", keeperThreadId: busy.quest.keeperThreadId, boardQuestId: busy.quest.id, links: [], createdAt: min(3), seen: true, correctedBy: null };
  const id = kind === "waypoint" ? busy.quest.waypoints[0]!.id : kind === "decision" ? busy.decisions.at(-1)!.id : kind === "report" ? busy.reports[0]!.id : summary.id;
  const slot = await mount({ ...busy, summaries: [summary] }, `/${kind}/${id}`);
  const section = { waypoint: "Progress and risk", decision: "Decided for you", report: "Work record", summary: "Answers" }[kind];
  expect(index(slot, section).getAttribute("aria-expanded")).toBe("true");
  await waitFor(() => {
    if (kind === "decision") expect((document.activeElement?.closest("[data-decision]") as HTMLElement | null)?.dataset.decision).toBe(id);
    else if (kind === "waypoint") expect(document.activeElement?.closest("details[open]")?.id).toBe(`tv-waypoint-${id}`);
    else expect(document.activeElement?.id).toBe(`${kind === "summary" ? "tavern" : "tv"}-${kind}-${id}`);
  });
  expect(JSON.parse(localStorage.getItem("tavern:panel-state:v1")!).path).toBe(`quest/${busy.quest.id}`);
  slot.lifecycle.unmount();
  expect(index(await mount(), section).getAttribute("aria-expanded")).toBe("false");
});

it("shows dated entry proof separately from a settled waypoint and never counts a reopened step as settled", async () => {
  const waypoints = railDetail.quest.waypoints.map((w, i) => ({ ...w, state: i === 0 ? "verified" as const : i === 1 ? "reported" as const : "doing" as const, ...(i === 0 ? { lastProofAt: min(20) } : i === 1 ? { lastProofAt: min(7), reviewWaitingSince: min(11) } : {}) }));
  const slot = await mount({ ...railDetail, quest: { ...railDetail.quest, waypoints } });
  const brief = slot.getByRole("region", { name: "Quest brief" });
  expect(within(brief).getByText(/Latest proof on a finished step/).textContent).toContain(waypoints[0]!.title);
  expect(within(brief).getByText(/Newer proof, step still open/).textContent).toContain(waypoints[1]!.title);
  expect(within(brief).getByText(/Oldest submission/).textContent).toContain(waypoints[1]!.title);
  expect(slot.getByText(`1 of ${waypoints.length} settled`)).toBeTruthy();
  const track = slot.container.querySelector("progress");
  expect(track?.value).toBe(1);
  expect(track?.max).toBe(waypoints.length);
});

it("says when no one is assigned and keeps the full brief link title accessible", async () => {
  const title = "Check every station before the warning bell goes live, then repeat the afternoon signal with the spare battery and record the result in the handover note";
  const waypoint = { ...busy.quest.waypoints[0]!, title, actor: "agent" as const, owner: null, ownerMember: null, state: "todo" as const, dependsOn: [] };
  const slot = await mount({ ...busy, quest: { ...busy.quest, members: [], waypoints: [waypoint] } });
  const brief = within(slot.getByRole("region", { name: "Quest brief" }));
  const next = brief.getByRole("button", { name: title });
  expect(next.closest("p")?.textContent).toBe(`Next: ${title}`);
  expect(brief.getByText("No one is assigned yet · 1 step left on the longest path.")).toBeTruthy();
  expect(next.title).toBe(title);
});

it.each(["outside", "warden"] as const)("keeps the next owner in parentheses when it is %s", async owner => {
  const waypoint = { ...busy.quest.waypoints[0]!, actor: owner === "outside" ? "outside" as const : "agent" as const, owner: owner === "outside" ? "Pat" : null,
    check: "warden" as const, ownerMember: null, state: owner === "outside" ? "todo" as const : "reported" as const, dependsOn: [] };
  const slot = await mount({ ...busy, quest: { ...busy.quest, members: [], waypoints: [waypoint] } });
  const brief = within(slot.getByRole("region", { name: "Quest brief" }));
  expect(brief.getByRole("button", { name: waypoint.title }).closest("p")?.textContent).toContain(owner === "outside" ? "(Pat)." : "(waiting for a Warden).");
});

it("labels the budget for reviews waiting for you and links a held hire to the allowance", async () => {
  const full = { ...richRoom, review: { ...richRoom.review, waiting: richRoom.review.budget } };
  const unrelated = await mount(busy, "", full);
  expect(unrelated.queryByRole("button", { name: "Reviews waiting for you: limit reached" })).toBeNull();
  fireEvent.click(index(unrelated, "Progress and risk"));
  expect(unrelated.getByText("Reviews waiting for you:").textContent).toBe(`Reviews waiting for you: ${full.review.waiting} of ${full.review.budget}`);
  unrelated.lifecycle.unmount();
  const held = await mount({ ...busy, quest: { ...busy.quest, reviewHoldAskId: openAsk.id } }, "", full);
  fireEvent.click(held.getByRole("button", { name: "Reviews waiting for you: limit reached" }));
  const allow = held.getByRole("button", { name: "Allow one more review" });
  await waitFor(() => expect(document.activeElement).toBe(allow));
});

it("names the unconfirmed stops without claiming the members stopped", async () => {
  const member = { ...busy.quest.members[0]!, engagement: "stopping" as const };
  const slot = await mount({ ...busy, quest: { ...busy.quest, phase: "stopping", members: [member], stopUnconfirmed: 2 } });
  const brief = within(slot.getByRole("region", { name: "Quest brief" }));
  expect(brief.getByText(/2 stops not confirmed/).textContent).toContain("Juno");
  expect(brief.queryByText(/No members working|No unfinished waypoints/)).toBeNull();
});

it("keeps settled rows closed by default and reveals them for a waypoint link", async () => {
  const step = { ...busy.quest.waypoints[0]!, state: "verified" as const };
  const detail = { ...busy, quest: { ...busy.quest, waypoints: [step, ...busy.quest.waypoints.slice(1)] } };
  const slot = await mount(detail);
  fireEvent.click(index(slot, "Progress and risk"));
  expect(index(slot, "Settled").getAttribute("aria-expanded")).toBe("false");
  expect(slot.container.querySelector(`[data-waypoint-row="${step.id}"]`)).toBeNull();
  slot.lifecycle.unmount();
  const deep = await mount(detail, `/waypoint/${step.id}`);
  expect(index(deep, "Settled").getAttribute("aria-expanded")).toBe("true");
  await waitFor(() => expect(document.activeElement?.closest("details[open]")?.id).toBe(`tv-waypoint-${step.id}`));
});

it("keeps the first fold revealed when a different brief link is followed", async () => {
  const summary = { id: "signal-answer", title: "Which station passed?", body: "The east station passed.", keeperThreadId: busy.quest.keeperThreadId, boardQuestId: busy.quest.id, links: [], createdAt: min(3), seen: false, correctedBy: null };
  const slot = await mount({ ...busy, summaries: [summary], attention: { ...askAttention, summaries: 1, decided: 1 } });
  const brief = within(slot.getByRole("region", { name: "Quest brief" }));
  fireEvent.click(brief.getByRole("button", { name: /Latest answer/ }));
  fireEvent.click(brief.getByRole("button", { name: /1 unseen decision/ }));
  expect(index(slot, "Answers").getAttribute("aria-expanded")).toBe("true");
  expect(index(slot, "Decided for you").getAttribute("aria-expanded")).toBe("true");
});

it("keeps Stop confirmation scoped to the quest and returns focus on cancel", async () => {
  const slot = await mount(busy);
  const stop = slot.getByRole("button", { name: "Stop quest" });
  fireEvent.click(stop);
  const prompt = slot.getByRole("group", { name: "Confirm stopping quest" });
  expect(within(prompt).getByText(/Other board quests keep running/)).toBeTruthy();
  act(() => within(prompt).getByRole("button", { name: "Keep running" }).focus());
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement).toBe(stop);
  expect(slot.queryByRole("group", { name: "Confirm stopping quest" })).toBeNull();
});

it("returns one Tale action with the outcome and what was left; a side quest links back to its lead", async () => {
  const conclude = { ...openAsk, id: "conclusion", boardQuestId: finished.quest.id, kind: "conclude" as const, state: "answered" as const,
    effect: { type: "conclude" as const, draft: { outcome: "Checked", left: "", planVersion: finished.quest.planVersion, verifiedWork: [{ commit: "abcd123", location: "On main" }] } },
    answer: { optionId: "conclude", note: null, at: min(1), by: "user" as const, via: "page" as const } };
  const slot = await mount({ ...finished, asks: [conclude] });
  const brief = within(slot.getByRole("region", { name: "Quest brief" }));
  expect(brief.getByText("Both signals passed the evening check.")).toBeTruthy();
  expect(brief.getByText("Replace the spare battery.")).toBeTruthy();
  expect(brief.getByText("On main")).toBeTruthy();
  expect(slot.getAllByRole("button", { name: "The tale" })).toHaveLength(1);
  expect(slot.queryByRole("button", { name: "Hold" })).toBeNull();
  slot.lifecycle.unmount();
  const seat = { parentQuestId: "parent-quest", parentTitle: "Restore the warning bell", parentKeeperThreadId: "thr-moss", limits: { members: 2, rangers: 0, depth: 1 }, parentDecisions: [], authority: [] };
  const side = await mount({ ...busy, quest: { ...busy.quest, leadChain: { seat, children: [] } } });
  expect(side.getByRole("button", { name: "Side quest of Restore the warning bell" })).toBeTruthy();
  expect(side.getByRole("button", { name: "Talk to Moss" })).toBeTruthy();
});
