import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot, type PluginRpcTestHandlers, type RenderedSlot } from "@get-bb/plugin-sdk/testing/app";
import { fireEvent, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardQuestDetailSchema, ledgerSchema, rpcContract, type BoardQuestDetail, type Room } from "../../../src/shared/contract";
import { attentionView } from "../../../src/shared/attention";
import formatDurationCapture from "./live-format-duration.json";
import { withEngagement } from "../member-fixture";
const formatDuration = withEngagement(formatDurationCapture);
import { registerPageSurfaces } from "../../../src/ui/page/register";
import * as scenes from "./scenes";
import { openQuestFold } from "./quest-page-support";

// The live captures ended on Sat Nov 14 2026 (08:05 local), and a time reads "08:04" on that day but "Nov 14 08:04" on any other,
// so the clock is pinned to that day's midday before scenes loads: only Date is faked, so findBy stays real.
const CAPTURE_DAY_NOON = vi.hoisted(() => { const noon = new Date(2026, 10, 14, 12, 0).getTime(); vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(noon); return noon; });
afterAll(() => { vi.useRealTimers(); });

const slots: RenderedSlot[] = [];
afterEach(() => { for (const slot of slots.splice(0)) slot.lifecycle.unmount(); });
beforeEach(() => window.localStorage.clear());
type Handlers = PluginRpcTestHandlers<typeof rpcContract>;

async function open(subPath: string, room: Room, detail: BoardQuestDetail) {
  const plugin = await loadPluginApp(async () => ({ default: definePluginApp(registerPageSurfaces) }));
  const ledger = ledgerSchema.parse({ keeperThreadId: detail.quest.keeperThreadId, boardQuests: [detail.quest], decisions: detail.decisions, rules: detail.rules, asks: detail.asks, routes: detail.routes, restatement: "Rules: none.", lastReanchorAt: null });
  const slot = renderSlot(plugin.navPanels[0]!, { subPath }, { pluginId: "tavern", experimental_rpcContract: rpcContract, rpc: { registry: () => structuredClone(scenes.registry), room: () => structuredClone(room), boardQuest: () => structuredClone(detail), ledger: () => ledger } as Partial<Handlers> as Handlers });
  slots.push(slot);
  return slot;
}

const vault = scenes.richDetails.vault!;
const stopEvent = { id: 9001, at: scenes.min(360), keeperThreadId: "thr-wren", boardQuestId: "vault", actor: { kind: "user" as const }, type: "quest.stopped", text: "Stop requested for every party member", data: {} };
const stopped: BoardQuestDetail = { ...vault, asks: vault.asks.map((a) => ({ ...a, state: "withdrawn" as const, answer: null })), events: [...vault.events, { ...stopEvent, id: 9000, type: "quest.stopping" }, { ...stopEvent, actor: { kind: "tavern" as const } }], quest: { ...vault.quest, phase: "stopped", endedAt: scenes.min(360) } };
const returned = scenes.readmeDetail;

// A page waits on three RPCs before its first element; under a loaded full run that can pass testing-library's 1 s default.
const LOADED = { timeout: 3000 };
async function heading(slot: RenderedSlot, title: string) { return (await slot.findByRole("heading", { level: 1, name: title }, LOADED)).closest("header")!; }

describe("the pinned clock", () => {
  it("is the live capture's own day, so its times read without a date", () => {
    expect(new Date(formatDuration.quest.endedAt!).toDateString()).toBe(new Date(CAPTURE_DAY_NOON).toDateString());
    expect(Date.now()).toBeGreaterThanOrEqual(CAPTURE_DAY_NOON);
  });
});

describe("a stopped quest's record", () => {
  it("says who stopped it, when and after how long, once, with no Stop, filled button or review budget", async () => {
    const slot = await open(`quest/${vault.quest.id}`, scenes.richRoom, stopped);
    const head = await heading(slot, vault.quest.title);
    expect(within(head).getByText("Stopped by you")).toBeTruthy();
    expect(head.textContent).toMatch(/after \d/);
    expect(head.textContent).not.toMatch(/Stopped · Stopped|by you · by you|review \d+ of \d+/);
    expect(within(head).queryByRole("button", { name: /Stop quest/ })).toBeNull();
    expect(head.querySelector(".btn.pri")).toBeNull();
  });
  it("says only 'Stopped' when the stop was not recorded", async () => {
    const slot = await open(`quest/${vault.quest.id}`, scenes.richRoom, { ...stopped, events: vault.events });
    const head = await heading(slot, vault.quest.title);
    expect(head.textContent).toMatch(/Stopped/);
    expect(head.textContent).not.toMatch(/Stopped by/);
  });
  it("leads with the stopped outcome and keeps evidence and unfinished work in Progress and risk", async () => {
    const slot = await open(`quest/${vault.quest.id}`, scenes.richRoom, stopped);
    const story = await slot.findByRole("region", { name: "Quest brief" }, LOADED);
    expect(story.textContent).toMatch(/\d verified, \d left/);
    expect(story.textContent).not.toMatch(/\bthr[-_]|\bw\d\b|DNS cut/);
    fireEvent.click(within(story).getByRole("button", { name: "Open progress and what was left" }));
    const progress = await openQuestFold(slot, /^Progress and risk/);
    expect(progress.getByText("pickup to stop")).toBeTruthy();
    expect(progress.getByRole("button", { name: /^Settled/ }).getAttribute("aria-expanded")).toBe("false");
    expect(within(progress.getByRole("region", { name: "Left" })).getByText(/DNS cut/)).toBeTruthy();
    expect(slot.queryByRole("button", { name: "The tale" })).toBeNull();
  });
  it("puts quiet quest receipts in Past asks and follows replacement and direct links", async () => {
    const [first, second] = stopped.asks;
    const question = "Does the newer build work?";
    const reason = "The newer build was pulled";
    const asks = boardQuestDetailSchema.shape.asks.parse([
      { ...first!, withdrawnCause: "replaced", replacedByAskId: second!.id },
      { ...second!, question, withdrawnCause: "keeper-withdrawn", withdrawnReason: reason },
    ]);
    const events: BoardQuestDetail["events"] = [
      { ...stopEvent, id: 9992, type: "ask.withdrawn", text: first!.question, actor: { kind: "agent", threadId: vault.quest.keeperThreadId }, data: { cause: "replaced", askId: first!.id, replacedByAskId: second!.id, replacementQuestion: question } },
      { ...stopEvent, id: 9993, type: "ask.withdrawn", text: reason, actor: { kind: "agent", threadId: vault.quest.keeperThreadId }, data: { cause: "keeper-withdrawn", askId: second!.id } },
    ];
    const quiet = { ...stopped, asks, events, rules: stopped.rules.filter(rule => rule.active), attention: attentionView() };
    const slot = await open(`quest/${vault.quest.id}`, scenes.richRoom, quiet);
    const details = within(await slot.findByRole("region", { name: "Quest details" }, LOADED));
    expect(details.queryByRole("button", { name: /^Needs you/ })).toBeNull();
    expect(details.getByRole("button", { name: /^Past asks.*2/ }).getAttribute("aria-expanded")).toBe("false");
    const history = await openQuestFold(slot, /^Latest activity/);
    expect(history.getByText(`Withdrawn: ${reason}`).closest(".tv-ev-linked")?.querySelector("button")).toBeTruthy();
    fireEvent.click(history.getByRole("button", { name: "Open replacement ask" }));
    await waitFor(() => expect(document.activeElement?.textContent).toContain(question));
    const past = await openQuestFold(slot, /^Past asks/);
    expect(past.getByText(`Withdrawn: ${reason}`)).toBeTruthy();
    expect(past.queryByText("No actions waiting for you.")).toBeNull();
    const answers = await openQuestFold(slot, /^Answers/);
    expect(answers.queryByText(`Withdrawn: ${reason}`)).toBeNull();

    slot.lifecycle.unmount();
    const linked = await open(`quest/${vault.quest.id}/ask/${first!.id}`, scenes.richRoom, quiet);
    expect((await linked.findByRole("button", { name: /^Past asks/ }, LOADED)).getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(document.activeElement?.id).toBe(`tv-recorded-ask-${first!.id}`));
  });

  it("keeps a decision and report headline beside their Latest activity links", async () => {
    const decision = stopped.decisions[0]!;
    const report = stopped.reports[0]!;
    const decisionLine = "Keep the east inspection independent.";
    const reportLine = "The mounting plate passed the load check.";
    const events: BoardQuestDetail["events"] = [
      { ...stopEvent, id: 9994, type: "decision.made", text: decisionLine, data: { decisionId: decision.id } },
      { ...stopEvent, id: 9995, type: "report.filed", text: reportLine, data: { reportId: report.id } },
    ];
    const slot = await open(`quest/${vault.quest.id}`, scenes.richRoom, { ...stopped, events });
    const history = await openQuestFold(slot, /^Latest activity/);
    for (const [line, link] of [[decisionLine, "Open decision"], [reportLine, "Open report"]] as const) {
      const row = history.getByText(line).closest("li")!;
      expect(within(row).getByRole("button", { name: link })).toBeTruthy();
    }
  });

  it("keeps an older merge withdrawal and its reason in History", async () => {
    const reason = "The branch was merged outside Tavern";
    const events = [{ ...stopEvent, type: "ask.withdrawn", actor: { kind: "agent" as const, threadId: vault.quest.keeperThreadId }, data: { cause: "merge-moot" }, text: reason }];
    const slot = await open(`quest/${vault.quest.id}`, scenes.richRoom, { ...stopped, events });
    const history = await openQuestFold(slot, /^Latest activity/);
    expect(history.getByText("ask withdrawn")).toBeTruthy();
    expect(history.getByText(reason)).toBeTruthy();
  });

  it("has no tale: the tale route says so and points to the record", async () => {
    const slot = await open(`tale/${vault.quest.id}`, scenes.richRoom, stopped);
    await slot.findByText("This quest was stopped, so it has no tale. The quest record has what was done and left.", undefined, LOADED);
    fireEvent.click(slot.getByRole("button", { name: /The quest record/ }));
    expect(slot.inspection.navigateCalls).toContainEqual({ method: "toPluginPanel", path: "tavern", options: { subPath: `quest/${vault.quest.id}` } });
  });
});

describe("a returned quest's record", () => {
  it("leads with the Keeper's outcome and one Tale action", async () => {
    const slot = await open(`quest/${returned.quest.id}`, scenes.liveRoom, returned);
    const head = await heading(slot, returned.quest.title);
    expect(within(head).getByText("Returned")).toBeTruthy();
    expect(head.textContent).toMatch(/Took \d/);
    expect(within(head).queryByRole("button", { name: "The tale" })).toBeNull();
    const story = slot.getByRole("region", { name: "Quest brief" });
    expect(story.textContent).toContain(returned.tale!.outcome.slice(0, 40));
    expect(within(story).getByRole("button", { name: "The tale" })).toBeTruthy();
    expect(slot.container.querySelector(".tv-record .lit")).toBeNull();
    expect((await openQuestFold(slot, /^Progress and risk/)).getByText("pickup to return")).toBeTruthy();
  });
  it("links to the tale", async () => {
    const slot = await open(`quest/${returned.quest.id}`, scenes.liveRoom, returned);
    const story = await slot.findByRole("region", { name: "Quest brief" }, LOADED);
    fireEvent.click(within(story).getByRole("button", { name: /The tale/ }));
    expect(slot.inspection.navigateCalls).toContainEqual({ method: "toPluginPanel", path: "tavern", options: { subPath: `tale/${returned.quest.id}` } });
  });
  it("and the tale links back to the full quest", async () => {
    const tale = await open(`tale/${returned.quest.id}`, scenes.liveRoom, returned);
    fireEvent.click(await tale.findByRole("button", { name: /The full quest/ }, LOADED));
    expect(tale.inspection.navigateCalls).toContainEqual({ method: "toPluginPanel", path: "tavern", options: { subPath: `quest/${returned.quest.id}` } });
  });
});

describe("a live quest keeps its live page", () => {
  it("leads with a live brief and holds the record behind folds", async () => {
    const slot = await open(`quest/${vault.quest.id}`, scenes.richRoom, vault);
    expect(await slot.findByRole("region", { name: "Quest brief" })).toBeTruthy();
    expect(slot.container.querySelector(".tv-record")).toBeNull();
  });
});

describe("truth on the record (Tony's review)", () => {
  const live = boardQuestDetailSchema.parse(formatDuration);
  const keeper = { ...scenes.liveRoom.keepers[0]!, member: { ...scenes.liveRoom.keepers[0]!.member, threadId: live.quest.keeperThreadId }, boardQuests: [live.quest], errands: [], archived: true };
  const room: Room = { ...scenes.liveRoom, keepers: [...scenes.liveRoom.keepers, keeper] };
  it("an archived Keeper reads 'Thread archived' in the header, and its thread button is a plain link", async () => {
    const slot = await open(`quest/${live.quest.id}`, room, live);
    const head = await heading(slot, live.quest.title);
    expect(within(head).getByText("Thread archived")).toBeTruthy();
    expect(head.textContent).not.toMatch(/Idle|Listening/);
    const thread = within(head).getByRole("button", { name: /thread$/ });
    expect(thread.classList.contains("lnk-btn")).toBe(true);
  });
  it("formatDuration's Rook, stopped mid-check, gets no stock wrap line; a member's own report voice still shows", async () => {
    const slot = await open(`quest/${live.quest.id}`, room, live);
    await openQuestFold(slot, /^Party /);
    const cards = await waitFor(() => { const c = [...slot.container.querySelectorAll<HTMLElement>(".tv-credit")]; expect(c.length).toBe(3); return c; });
    const card = (name: string) => cards.find((c) => c.querySelector(".tv-credit-n b")!.textContent === name)!;
    const rook = scenes.registry.characters.find((c) => c.id === "rook")!;
    expect(card("Rook").querySelector(".tv-credit-v")).toBeNull();
    expect(card("Rook").textContent).not.toContain(rook.lines.wrap);
    const junoVoice = live.reports.filter((r) => r.memberThreadId === "thr_test000049" && r.status === "done")[0]!.voice!;
    expect(card("Juno").querySelector(".tv-credit-v")!.textContent).toBe(junoVoice);
  });
  it("folds the three archived member threads from one moment into one line, keeping every name, with the unknown actor in the title", async () => {
    const slot = await open(`quest/${live.quest.id}`, room, live);
    const history = await slot.findByRole("button", { name: /^Latest activity/ }, LOADED);
    fireEvent.click(history);
    const body = document.getElementById(history.getAttribute("aria-controls")!)!;
    const lines = [...body.querySelectorAll(".tv-ev-h")].map((h) => h.textContent!.trim());
    expect(lines.filter((l) => /thread/.test(l) && /archived/.test(l))).toEqual(["3 member threads archived: Juno, Lark and Rook"]);
    const head = [...body.querySelectorAll<HTMLElement>(".tv-ev-h span[title]")].find((s) => s.textContent!.startsWith("3 member threads"))!;
    expect(head.title).toBe("The host did not say who archived it.");
    expect(body.textContent).not.toMatch(/actor unknown|not supplied by the host|Wren\s*archived/);
  });
  it("a finished record's guardrails say what was asked for, what the run recorded and the state now, never a bare 'enforce' or 'not armed yet'", async () => {
    const rook = "thr_test000008";
    const blocked = { eventId: "ev-77", seq: 0, threadId: rook, providerId: "codex", at: live.quest.endedAt! - 60_000, mode: "enforce", stopped: true, latencyMs: 40, ruleId: "writes", reason: "Blocked od -c: writes outside the scope" };
    const withBlock = boardQuestDetailSchema.parse({ ...formatDuration, violations: [blocked] });
    const slot = await open(`quest/${live.quest.id}`, room, withBlock);
    await openQuestFold(slot, /^Manage quest/);
    await openQuestFold(slot, /^Guardrails/);
    const rows = await waitFor(() => { const r = [...slot.container.querySelectorAll<HTMLElement>(".tv-guard")]; expect(r.length).toBe(3); return r; });
    for (const row of rows) {
      expect(row.classList.contains("ended")).toBe(true);
      expect(row.textContent).toMatch(/Scope asked for: .+\s· enforce/);
      expect(row.textContent).toContain("Not armed: the member's thread has ended");
      expect(row.textContent).not.toContain("not armed yet");
      expect(row.querySelector(".tv-mode")).toBeNull();
    }
    const rookRow = rows.find((r) => r.textContent!.includes("Rook"))!;
    expect(rookRow.textContent).toMatch(/Guard blocked 1 call at \d\d:\d\d \(od -c\)/);
    const quiet = rows.find((r) => !r.textContent!.includes("Rook"))!;
    const evidence = quiet.querySelector<HTMLElement>(".tv-guard-ev [title]")!;
    expect(evidence.textContent).toContain("No guard evidence recorded");
    expect(evidence.title).toMatch(/not proof/);
  });
  it("a live quest distinguishes a confirmed missing arm receipt from an unstarted session", async () => {
    const working = boardQuestDetailSchema.parse({ ...formatDuration, scopes: formatDuration.scopes.map((scope, i) => ({ ...scope, guardCheckFailed: i === 0 })),
      quest: { ...formatDuration.quest, phase: "build", endedAt: null, members: formatDuration.quest.members.map(member => ({ ...member, engagement: "active" })) } });
    const slot = await open(`quest/${live.quest.id}`, { ...room, keepers: room.keepers.map((k) => k === keeper ? { ...k, archived: false, boardQuests: [working.quest] } : k) }, working);
    await openQuestFold(slot, /^Manage quest/);
    await openQuestFold(slot, /^Guardrails/);
    const rows = await waitFor(() => { const r = [...slot.container.querySelectorAll<HTMLElement>(".tv-guard")]; expect(r.length).toBe(1); return r; }, LOADED);
    expect(rows[0]!.textContent).toContain("not armed yet");
    expect(rows[0]!.querySelector(".tv-mode")).toBeTruthy();
    expect(rows[0]!.textContent).not.toContain("Scope asked for");
  });
});
