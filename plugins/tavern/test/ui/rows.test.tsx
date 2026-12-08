import { expect, it, vi } from "vitest";
import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { registerRows, rowMark } from "../../src/ui/rows.tsx";
import { registerClassIcons, rowIcon } from "../../src/ui/kit/class-icon.tsx";
import { CLASS_ICON, ENAMEL } from "../../src/core/marks.ts";
import { renderToStaticMarkup } from "./fixture-markup.ts";

it("registers one flat silhouette per job and draws Keeper state separately", () => {
  const register = vi.fn();
  registerClassIcons({ experimental_icons: { register } } as unknown as PluginAppBuilder);
  const draw = (name: string) => renderToStaticMarkup(register.mock.calls.find(([row]) => row.name === name)![0].component({}));
  for (const job of Object.values(CLASS_ICON).map(({ icon }) => icon)) {
    const { shape, cutout, color } = ENAMEL[job];
    const icon = draw(rowIcon(job));
    expect(icon).toContain(`data-icon="${job}"`);
    expect(icon).toContain(`tv-enamel-${color}`);
    expect(icon).toContain(`class="tv-enamel-fill" d="${shape + (cutout ?? "")}"`);
    expect(icon).not.toMatch(/url\(#|tv-enamel-band|tv-icon-flare|tv-enamel-detail|tv-enamel-accent/);
    if (job !== "keeper" && job !== "home-keeper") continue;
    for (const mark of ["needs", "blocked", "paused"] as const) {
      const marked = draw(rowIcon(job, mark));
      expect(marked).toContain(`class="tv-enamel-fill" d="${shape + (cutout ?? "")}"`);
      expect(marked).toContain("tv-enamel-badge");
    }
    const former = draw(rowIcon(job, "former"));
    expect(former).toContain(`class="tv-enamel-former" d="${shape + (cutout ?? "")}"`);
    expect(former).not.toMatch(/tv-enamel-fill|tv-enamel-badge/);
  }
});
import type { RowIdentity } from "../../src/core/surfaces-rpc.ts";

vi.mock("@get-bb/plugin-sdk/app", () => ({}));

const row: RowIdentity = {
  threadId: "thr_keeper", questId: "qst_envoy", job: "keeper", kind: "quest", former: false, descendant: false,
  standing: {
    quest: { questId: "qst_envoy", kind: "quest", title: "Envoy", name: "Envoy", shortName: "envoy", mandate: "Finish the report", state: "open", outpostId: null },
    keeper: { questId: "qst_envoy", threadId: "thr_keeper", name: "Wren", revision: 1 },
    closed: false, paused: false, openAsks: 0, oldestAt: null, keeperFailed: false, keeperActive: false, openSteps: true,
    blockedSteps: 0, lastActivityAt: 0, blockedMinutes: 1, quiet: false, state: "On track", reason: "Work remains open", changedAt: null, liveness: "Idle", keeperUpdatedAt: null,
  },
};

const blocked: RowIdentity = { ...row, standing: { ...row.standing, state: "Blocked", reason: "No activity for 1 min, with 1 open step" } };
it("uses the server's standing and reason instead of deriving a different state on the client", () => {
  expect(rowMark(row, 60_000)).toMatchObject({ icon: "tavern-row-keeper", label: "Keeper Wren · Envoy · On track: Work remains open" });
  expect(rowMark(blocked, 60_000)).toMatchObject({ icon: "tavern-row-keeper-blocked", label: "Keeper Wren · Envoy · Blocked: No activity for 1 min, with 1 open step" });
});

it("keeps pause alongside an ask but does not mark workers or former holders as needing action", () => {
  const held = { ...row, standing: { ...row.standing, paused: true, openAsks: 2, oldestAt: 0, state: "Needs you" as const, reason: "2 asks need you" } };
  expect(rowMark(held, 60_000)).toMatchObject({
    icon: "tavern-row-keeper-needs-held", label: "Keeper Wren · Envoy · Needs you: 2 asks need you, paused, oldest 1 min",
    text: "◆ 2 ‖",
  });
  expect(rowMark({ ...held, job: "smith" }, 60_000)).toMatchObject({ icon: "tavern-row-smith", text: "Envoy · ◆ 2 ‖" });
  expect(rowMark({ ...held, former: true }, 60_000)).toMatchObject({ icon: "tavern-row-keeper-former", label: "Former Keeper Wren · Envoy" });
});

it("shows state without repeating the quest name for both kinds of Keeper", () => {
  const needs = { ...row, standing: { ...row.standing, openAsks: 1, oldestAt: 0, state: "Needs you" as const, reason: "1 ask needs you" } };
  expect(rowMark(needs, 1000).text).toBe("◆ 1");
  expect(rowMark({ ...needs, job: "home-keeper", kind: "home" }, 1000).text).toBe("◆ 1");
  expect(rowMark(blocked, 60_000).text).toBe("▲");
});

it("leaves calm standings off the row line but keeps them in the label", () => {
  for (const state of ["On track", "Idle"] as const) {
    const calm = { ...row, standing: { ...row.standing, state } };
    expect(rowMark(calm, 60_000).text).toBe("");
    expect(rowMark({ ...calm, job: "home-keeper", kind: "home" }, 60_000).text).toBe("");
    expect(rowMark({ ...calm, job: "smith" }, 60_000).text).toBe("Envoy");
    expect(rowMark(calm, 60_000).label).toContain(state);
  }
  const paused = { ...row, standing: { ...row.standing, paused: true } };
  expect(rowMark(paused, 60_000).text).toBe("‖");
  expect(rowMark({ ...paused, job: "smith" }, 60_000).text).toBe("Envoy · ‖");
});

it("preserves the state and unabridged text when a worker name must be clipped", () => {
  const name = "Compare documentation drafts";
  const title = "Compare the documentation drafts and pick the best title";
  const worker: RowIdentity = { ...row, job: "smith", standing: { ...row.standing,
    quest: { ...row.standing.quest, title, name }, openAsks: 1, oldestAt: 0, state: "Needs you", reason: "1 ask needs you" } };
  const mark = rowMark(worker, 1000);
  expect(mark.text.length).toBeLessThanOrEqual(24);
  expect(mark.text).toMatch(/… · ◆ 1$/);
  expect(mark.label).toContain(name);
  expect(mark.label).toContain(title);
  expect(mark.label).toContain("Needs you");
});

it("keeps the metadata on one line while exposing its full label", () => {
  const metadata = vi.fn();
  registerRows({
    experimental_icons: { register: vi.fn() },
    contentScripts: { register: vi.fn() },
    slots: { experimental_appOverlay: vi.fn(), experimental_threadRowMetadata: metadata },
  } as unknown as PluginAppBuilder);
  const { component } = metadata.mock.calls[0][0];
  const label = "Smith · Compare documentation drafts · Needs you, 1 ask";
  const node = component({ thread: { id: "thr_worker" },
    data: new Map([["thr_worker", { label, text: "Compare document… · ◆ 1" }]]) });
  expect(node.props).toMatchObject({ title: label, "aria-label": label, style: {
    whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "min(24ch, 100%)",
  } });
  expect(component({ thread: { id: "thr_keeper" }, data: new Map([["thr_keeper", { label: "Keeper Wren · Envoy · On track", text: "" }]]) })).toBeNull();
});
