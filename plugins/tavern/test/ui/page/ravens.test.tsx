import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { fireEvent, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { rpcContract } from "../../../src/shared/contract";
import { ravenSchema } from "../../../src/shared/raven";
import { RavenCard, RavensLedger, RavenHomeForm, RavenView } from "../../../src/ui/page/ravens";
import { settingsView } from "../../../src/ui/page/fixtures-insights";
import { emptyRoom, registry } from "../../../src/ui/page/fixtures";
import { NeedsYouQueue } from "../../../src/ui/page/asks";

const raven = ravenSchema.parse({ id: "k7m2", keeperThreadId: "elm", at: 1800000000000, arrivedAt: 1800000000000,
  assignedAt: 1800000000000, link: "https://chat.example/notes/42", links: ["https://git.example/tools/lantern/pull/42"],
  line: "What keeps the lantern check failing?", matchedQuestIds: ["lantern"], reason: "Matched recorded links on a live quest.",
  state: "waiting", outcome: null, questId: null, reply: null });
const home = { count: 2, line: raven.line, link: raven.link, reason: "No home Keeper has been chosen." };

it("shows an unverified raven and the recorded outcome, with ordinary links", async () => {
  const app = await loadPluginApp(async () => ({ default: definePluginApp(app => app.slots.navPanel({ id: "raven", path: "raven", title: "Raven", icon: "tavern", component: () => <RavenCard raven={{ ...raven, state: "accepted", outcome: "Taken up for the next plan." }} /> })) }));
  const slot = renderSlot(app.navPanels[0]!, { subPath: "" });
  try {
    expect(slot.getByText("Unverified")).toBeTruthy();
    expect(slot.getByText("Taken up for the next plan.")).toBeTruthy();
    expect(slot.getByRole("link", { name: "Open source" }).getAttribute("href")).toBe(raven.link);
    expect(slot.getByText(/Only your typed reply to a listed ask/)).toBeTruthy();
  } finally { slot.lifecycle.unmount(); }
});

it("says ask answers are off when the raven RPC reports them disabled", async () => {
  const app = await loadPluginApp(async () => ({ default: definePluginApp(app => app.slots.navPanel({ id: "raven", path: "raven", title: "Raven", icon: "tavern", component: () => <RavenView id="k7m2" /> })) }));
  const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { pluginId: "tavern", rpc: { raven: () => ({ ...raven, answerAsks: false }) } });
  try {
    expect(await slot.findByText(/Ask answers from ravens are off/)).toBeTruthy();
    expect(slot.queryByText(/Only your typed reply/)).toBeNull();
  } finally { slot.lifecycle.unmount(); }
});

it("shows waiting and undelivered ravens in the Ledger with explicit state labels", async () => {
  const app = await loadPluginApp(async () => ({ default: definePluginApp(app => app.slots.navPanel({ id: "raven", path: "raven", title: "Raven", icon: "tavern", component: () => <RavensLedger ravens={[raven, { ...raven, id: "p3x9", state: "undelivered", outcome: "Too many ravens reached this Keeper." }]} /> })) }));
  const slot = renderSlot(app.navPanels[0]!, { subPath: "" });
  try {
    expect(slot.getByRole("heading", { name: "Ravens" })).toBeTruthy();
    expect(slot.getByText("Waiting")).toBeTruthy();
    expect(slot.getByText("Not delivered")).toBeTruthy();
  } finally { slot.lifecycle.unmount(); }
});

it("lets the common room choose a home Keeper without sending a message", async () => {
  const save = vi.fn((_input: unknown) => ({ code: "ok", revision: settingsView.revision + 1, problems: [], settings: settingsView }));
  const app = await loadPluginApp(async () => ({ default: definePluginApp(app => app.slots.navPanel({ id: "raven", path: "raven", title: "Raven", icon: "tavern", component: () => <RavenHomeForm id="k7m2" home={home} /> })) }));
  const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { pluginId: "tavern", rpc: {
    settings: () => settingsView, settingsUpdate: save,
    ravenFacts: () => rpcContract.ravenFacts.output.parse({ keepers: [{ charge: "elm", name: "Elm" }], undelivered: [], itemsToday: 2, lastGoodRead: null, lastError: null }),
  } });
  try {
    await slot.findByRole("option", { name: "Elm" });
    fireEvent.change(slot.getByLabelText("Home Keeper"), { target: { value: "elm" } });
    fireEvent.click(slot.getByRole("button", { name: "Make home" }));
    await waitFor(() => expect(save.mock.calls[0]?.[0]).toMatchObject({ patch: { ravens: { home: "elm" } } }));
  } finally { slot.lifecycle.unmount(); }
});

it.runIf(process.env.TAVERN_CAPTURE_RAVENS === "1")("renders all three surfaces with synthetic data for browser capture", async () => {
  const room = { ...emptyRoom, attention: { needYou: 1, new: 0, heldByYou: 0,
    counts: { ask: 0, hold: 0, "hand-back": 0, rule: 0, stopped: 0, "raven-home": 1 },
    items: [{ kind: "raven-home" as const, id: raven.id, title: "A raven is waiting for a home Keeper", action: "Choose a Keeper",
      since: raven.at, questId: null, keeperThreadId: null, seen: false, ravenHome: home }],
  } };
  const app = await loadPluginApp(async () => ({ default: definePluginApp(app => app.slots.navPanel({
    id: "capture", path: "capture", title: "Raven capture", icon: "tavern", component: () => <main className="tavern tv-page capture">
      <RavenCard raven={{ ...raven, state: "accepted", outcome: "Taken up for the next plan. Waiting for a greenlight.", questId: "lantern" }} />
      <RavensLedger ravens={[raven, { ...raven, id: "p3x9", state: "set-aside", outcome: "Already covered by the lantern quest." },
        { ...raven, id: "f8g7", state: "undelivered", line: "Are the spare lanterns ready?", outcome: "Too many ravens reached this Keeper in the last hour." }]} />
      <NeedsYouQueue room={room} registry={registry} />
    </main>,
  })) }));
  const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { pluginId: "tavern", rpc: {
    settings: () => settingsView,
    ravenFacts: () => ({ keepers: [{ charge: "elm", name: "Elm" }, { charge: "rowan", name: "Rowan" }], undelivered: [], itemsToday: 2, lastError: null, lastGoodRead: null }),
  } });
  try {
    await slot.findByRole("option", { name: "Elm" });
    fireEvent.change(slot.getByLabelText("Home Keeper"), { target: { value: "elm" } });
    for (const select of slot.container.querySelectorAll("select"))
      for (const option of select.options) option.toggleAttribute("selected", option.selected);
    process.stdout.write(`RAVEN_CAPTURE=${Buffer.from(slot.container.innerHTML).toString("base64")}\n`);
  } finally { slot.lifecycle.unmount(); }
});
