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

const headerFacts = (slot: RenderedSlot) => slot.container.querySelector<HTMLElement>(".tv-qhead .tv-facts")!;
function expectHeaderProgress(slot: RenderedSlot, count: number, total: number) {
  const facts = headerFacts(slot);
  expect(within(facts).getByText(`${count} of ${total} settled`)).toBeTruthy();
  const bar = facts.querySelector("progress");
  expect(bar?.value).toBe(count);
  expect(bar?.max).toBe(total);
}

const index = (slot: RenderedSlot, name: string) => within(slot.getByRole("region", { name: "Quest details" })).getByRole("button", { name: new RegExp(`^${name}(?: |$)`) });

it("lights the quest road and map, shows the real frontier, and unfolds walked work on request", async () => {
  const { askId: _askId, ...original } = busy.quest.waypoints[0]!;
  const steps = [
    ["w1", "Sight the harbor", "verified", []],
    ["w2", "Align the lantern", "todo", ["w1"]],
    ["w3", "Test the afternoon signal", "todo", ["w2"]],
    ["w4", "Record the evening passage", "todo", ["w3"]],
    ["w5", "File the last crossing notice", "todo", ["w4"]],
  ] as const;
  const waypoints = steps.map(([id, title, state, dependsOn]) => ({ ...original, id, title, state, actor: "agent" as const, dependsOn: [...dependsOn], ownerMember: null }));
  const slot = await mount({ ...busy, asks: [], attention: attentionView(), quest: { ...busy.quest, waypoints } });
  expect(slot.getByRole("list", { name: /^Quest road:/ }).closest("header")?.classList.contains("glow")).toBe(true);
  const map = within(slot.getByRole("region", { name: "Quest map" }));
  expect(map.getByText("Next on the path").closest('[data-waypoint="w2"]')).not.toBeNull();
  expectHeaderProgress(slot, 1, 5);
  fireEvent.click(map.getByRole("button", { name: "Walked road folded" }));
  await waitFor(() => expect(document.activeElement).toBe(index(slot, "Settled")));
  expect(within(slot.getByRole("region", { name: /^Progress and risk/ })).queryByText("1 of 5 settled")).toBeNull();
  expect(index(slot, "Settled").getAttribute("aria-expanded")).toBe("true");
  expect(map.queryByText("Sight the harbor")).toBeNull();
  expect(map.queryByText("File the last crossing notice")).toBeNull();
  const full = map.getByRole("button", { name: "Full map · 5" });
  expect(full.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(full);
  expect(map.getByText("Sight the harbor")).toBeTruthy();
  expect(map.getByRole("button", { name: "File the last crossing notice" })).toBeTruthy();
  expect(map.queryByRole("button", { name: /Walked road folded/ })).toBeNull();
  slot.lifecycle.unmount();
  const remount = await mount({ ...busy, asks: [], attention: attentionView(), quest: { ...busy.quest, id: "other-harbor", waypoints } });
  const again = within(remount.getByRole("region", { name: "Quest map" }));
  expect(again.getByRole("button", { name: "Sight the harbor" })).toBeTruthy();
  fireEvent.click(again.getByRole("button", { name: "Back to the next step" }));
  expect(again.queryByText("Sight the harbor")).toBeNull();
  const next = again.getByRole("button", { name: "Align the lantern" });
  await waitFor(() => expect(document.activeElement).toBe(next));
  next.focus();
  fireEvent.keyDown(next, { key: "ArrowDown" });
  expect(document.activeElement).toBe(again.getByRole("button", { name: "Test the afternoon signal" }));
  fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
  expect(document.activeElement).toBe(next);
  fireEvent.click(next);
  await waitFor(() => expect(document.activeElement?.closest("details[open]")?.id).toBe("tv-waypoint-w2"));
});

it.each(["done", "stopped"] as const)("keeps the %s map closed by default, remembers it, and links to the settled record", async phase => {
  const step = { ...finished.quest.waypoints[0]!, state: "verified" as const };
  const detail = { ...finished, attention: attentionView(), quest: { ...finished.quest, phase, waypoints: [step, ...finished.quest.waypoints.slice(1).map(w => ({ ...w, state: "todo" as const }))] } };
  const slot = await mount(detail);
  const map = within(slot.getByRole("region", { name: "Quest map" }));
  expect(map.getByRole("button", { name: "Show quest map" }).getAttribute("aria-expanded")).toBe("false");
  expect(map.queryByRole("button", { name: step.title })).toBeNull();
  expect(slot.queryByText(/Unseen for you|caught up/)).toBeNull();
  expectHeaderProgress(slot, 1, detail.quest.waypoints.length);
  fireEvent.click(map.getByRole("button", { name: "Show quest map" }));
  expect(map.getByRole("list", { name: "Waypoints in order" })).toBeTruthy();
  fireEvent.click(map.getByRole("button", { name: step.title }));
  await waitFor(() => expect(document.activeElement?.closest("details[open]")?.id).toBe(`tv-waypoint-${step.id}`));
  slot.lifecycle.unmount();
  const chart = (await mount(detail)).getByRole("region", { name: "Quest map" });
  const again = within(chart);
  expect(within(chart.querySelector("header")!).getByRole("button", { name: "Hide quest map" }).getAttribute("aria-expanded")).toBe("true");
  expect(again.getByRole("button", { name: step.title })).toBeTruthy();
  fireEvent.click(within(chart.querySelector("footer")!).getByRole("button", { name: "Hide quest map" }));
  expect(again.queryByRole("button", { name: step.title })).toBeNull();
  expect(document.activeElement).toBe(again.getByRole("button", { name: "Show quest map" }));
});

it.each(["scout", "greenlight", "build"] as const)("does not offer a user step before the %s quest is approved", async phase => {
  const { askId: _askId, ...original } = busy.quest.waypoints[0]!;
  const first = { ...original, actor: "user" as const, check: "you" as const, state: "planned" as const, dependsOn: [] };
  const slot = await mount({ ...busy, attention: attentionView(), asks: [], quest: { ...busy.quest, phase, greenlitVersion: null, waypoints: [first] } });
  expectHeaderProgress(slot, 0, 1);
  expect(slot.queryByRole("button", { name: /ready for you/ })).toBeNull();
  const map = within(slot.getByRole("region", { name: "Quest map" }));
  expect(map.getByRole("button", { name: first.title }).closest("li")?.classList.contains("your-move")).toBe(false);
  expect(map.queryByText(/Your move|you mark done/)).toBeNull();
});

it("shows every open card on a short quest without frontier notices or duplicate header facts", async () => {
  const start = { ...busy.quest.waypoints[0]!, actor: "agent" as const, dependsOn: [], state: "verified" as const };
  const open = ["Open the east gate", "Open the west gate", "Take a reading"].map((title, i) => ({ ...start, id: `w${i + 41}`, title, dependsOn: [start.id], state: "todo" as const }));
  const slot = await mount({ ...busy, asks: [], attention: attentionView(), quest: { ...busy.quest, phase: "build", waypoints: [start, ...open] } });
  const chart = within(slot.getByRole("region", { name: "Quest map" }));
  for (const step of open) expect(chart.getByRole("button", { name: step.title })).toBeTruthy();
  expect(chart.queryByText(/walked road folded|more open waypoints/i)).toBeNull();
  expectHeaderProgress(slot, 1, 4);
  expect(headerFacts(slot).textContent).toMatch(/Build.*1 of 4 settled.*updated/);
});

it("preserves the full status title for hover and assistive technology", async () => {
  const title = "The east crossing can keep reporting during calibration";
  const summary = { id: "signal-answer", title, keeperThreadId: busy.quest.keeperThreadId, boardQuestId: busy.quest.id, createdAt: min(3), seen: false, correctedBy: null };
  const slot = await mount({ ...busy, summaries: [summary], attention: { ...askAttention, summaries: 1 } });
  const link = slot.getByRole("button", { name: `Latest answer: ${title}` });
  expect(link.title).toBe(title);
  expect(link.getAttribute("data-preview")).toBe("true");
});

it("counts ready user steps without an ask and gives live signals and folds a glyph and tone", async () => {
  const { askId: _askId, ...original } = busy.quest.waypoints[0]!;
  const ready = { ...original, actor: "user" as const, id: "w1", title: "Choose the crossing", state: "todo" as const, dependsOn: [] };
  const blocked = { ...ready, id: "w2", actor: "agent" as const, state: "blocked" as const };
  const waiting = { ...ready, id: "w3", title: "Review the crossing", dependsOn: ["w2"] };
  const report = { ...blocked, id: "w4", state: "reported" as const };
  const slot = await mount({ ...busy, asks: [], attention: attentionView(), quest: { ...busy.quest, checkPlanVersion: busy.quest.planVersion, waypoints: [ready, blocked, waiting, report] } });
  const status = within(slot.getByRole("region", { name: "Quest brief" }));
  const yours = status.getByRole("button", { name: "1 step ready for you" });
  expect(yours.querySelector(".tv-g-you")).toBeTruthy();
  expect(yours.getAttribute("data-tone")).toBe("you");
  expect(status.queryByText("Nothing needs you.")).toBeNull();
  const risk = status.getByRole("button", { name: "1 blocked or rejected waypoint" });
  expect(risk.querySelector(".tv-g-fail")).toBeTruthy();
  const review = status.getByRole("button", { name: "1 waypoint awaiting review" });
  expect(review.querySelector(".tv-g-shield")).toBeTruthy();
  expect(index(slot, "Progress and risk").querySelector(".tv-g-plan")).toBeTruthy();
  expect(slot.getByRole("region", { name: "Quest map" }).classList.contains("glow")).toBe(true);
  fireEvent.click(yours);
  await waitFor(() => expect(document.activeElement?.closest("details[open]")?.id).toBe("tv-waypoint-w1"));
  fireEvent.click(risk);
  await waitFor(() => expect(document.activeElement?.closest("details[open]")?.id).toBe("tv-waypoint-w2"));
  fireEvent.click(review);
  await waitFor(() => expect(document.activeElement?.closest("details[open]")?.id).toBe("tv-waypoint-w4"));
});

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
  expect(slot.queryByText(/Latest proof on a finished step/)).toBeNull();
  fireEvent.click(index(slot, "Progress and risk"));
  const progress = within(slot.getByRole("region", { name: /^Progress and risk/ }));
  expect(progress.getByText(/Latest proof on a finished step/).textContent).toContain(waypoints[0]!.title);
  expect(progress.getByText(/Newer proof, step still open/).textContent).toContain(waypoints[1]!.title);
  expect(progress.getByText(/Oldest submission/).textContent).toContain(waypoints[1]!.title);
  expectHeaderProgress(slot, 1, waypoints.length);
  expect(progress.queryByText(`1 of ${waypoints.length} settled`)).toBeNull();
});

it("says when no one is assigned and keeps the full waypoint title accessible", async () => {
  const title = "Check every station before the warning bell goes live, then repeat the afternoon signal with the spare battery and record the result in the handover note";
  const waypoint = { ...busy.quest.waypoints[0]!, title, actor: "agent" as const, owner: null, ownerMember: null, state: "todo" as const, dependsOn: [] };
  const slot = await mount({ ...busy, quest: { ...busy.quest, plan: null, members: [], waypoints: [waypoint] } });
  const map = within(slot.getByRole("region", { name: "Quest map" }));
  const next = map.getByRole("button", { name: title });
  expect(next.closest("li")?.textContent).toContain("Next on the path");
  expect(next.closest("li")?.textContent).toContain("No one is assigned yet");
  expect(map.getByText("Most steps left (1)")).toBeTruthy();
  expect(next.title).toBe(title);
});

it.each(["outside", "warden"] as const)("distinguishes an outside owner from a Warden review on the next card (%s)", async owner => {
  const waypoint = { ...busy.quest.waypoints[0]!, actor: owner === "outside" ? "outside" as const : "agent" as const, owner: owner === "outside" ? "Pat" : null,
    check: "warden" as const, ownerMember: null, state: owner === "outside" ? "todo" as const : "reported" as const, dependsOn: [] };
  const slot = await mount({ ...busy, quest: { ...busy.quest, members: [], waypoints: [waypoint] } });
  const map = within(slot.getByRole("region", { name: "Quest map" }));
  const card = within(map.getByRole("button", { name: waypoint.title }).closest("li")!);
  expect(card.getByText(owner === "outside" ? "Pat" : "Waiting for a Warden")).toBeTruthy();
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
  expect(brief.getByRole("heading", { name: "2 stops not confirmed" })).toBeTruthy();
  expect(brief.getByRole("list", { name: "Members whose stop isn’t confirmed" }).textContent).toContain("Juno");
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
