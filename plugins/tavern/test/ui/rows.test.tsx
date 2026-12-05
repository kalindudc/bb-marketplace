import { expect, it, vi } from "vitest";
import type { PluginAppBuilder } from "@get-bb/plugin-sdk/app";
import { registerRows, rowMark } from "../../src/ui/rows.tsx";
import { ClassIcon } from "../../src/ui/kit/class-icon.tsx";
import { PATHS } from "../../src/core/marks.ts";
import type { ReactElement } from "react";

it("keeps both Keeper silhouettes at 16 px and draws state separately", () => {
  type Shape = ReactElement<{ children: ReactElement | ReactElement[]; d: string; fill?: string }>;
  for (const job of ["keeper", "home-keeper"] as const) {
    for (const mark of ["needs", "blocked", "paused"] as const) {
      const icon = ClassIcon({ job, mark, size: 16 });
      const [shield, badge] = icon.props.children as Shape[];
      expect(icon.props.width).toBe(16);
      expect((shield.props.children as Shape[])[0].props.d).toBe(PATHS[job][0].d);
      expect(badge.props.d).not.toBe(PATHS[job][0].d);
      expect(badge.props.fill).toBe("currentColor");
    }
  }
  const [shield, badge] = ClassIcon({ job: "keeper", mark: "former", size: 16 }).props.children as Shape[];
  expect((shield.props.children as Shape).props.fill).toBeUndefined();
  expect(badge).toBeFalsy();
});
import type { RowIdentity } from "../../src/core/surfaces-rpc.ts";

vi.mock("@get-bb/plugin-sdk/app", () => ({}));

const row: RowIdentity = {
  threadId: "thr_keeper", questId: "qst_envoy", job: "keeper", kind: "quest", former: false, descendant: false,
  standing: {
    quest: { questId: "qst_envoy", kind: "quest", title: "Envoy", name: "Envoy", shortName: "envoy", mandate: "Finish the report", state: "open", outpostId: null },
    keeper: { questId: "qst_envoy", threadId: "thr_keeper", name: "Wren", revision: 1 },
    closed: false, paused: false, openAsks: 0, oldestAt: null, keeperFailed: false, keeperActive: false, openSteps: true,
    blockedSteps: 0, lastActivityAt: 0, blockedMinutes: 1, quiet: false, state: "On track", liveness: "Idle", keeperUpdatedAt: null,
  },
};

it("changes the row at the quiet deadline using the facts, with no server event", () => {
  expect(rowMark(row, 59_999)).toMatchObject({ icon: "tavern-row-keeper", label: "Keeper Wren · Envoy · On track" });
  expect(rowMark(row, 60_000)).toMatchObject({ icon: "tavern-row-keeper-blocked", label: "Keeper Wren · Envoy · Blocked" });
});

it("keeps pause alongside an ask but does not mark workers or former holders as needing action", () => {
  const held = { ...row, standing: { ...row.standing, paused: true, openAsks: 2, oldestAt: 0 } };
  expect(rowMark(held, 60_000)).toMatchObject({
    icon: "tavern-row-keeper-needs-held", label: "Keeper Wren · Envoy · Needs you, paused, 2 asks, oldest 1 min",
    text: "◆ 2 ‖",
  });
  expect(rowMark({ ...held, job: "smith" }, 60_000)).toMatchObject({ icon: "tavern-row-smith", text: "Envoy · ◆ 2 ‖" });
  expect(rowMark({ ...held, former: true }, 60_000)).toMatchObject({ icon: "tavern-row-keeper-former", label: "Former Keeper Wren · Envoy" });
});

it("shows state without repeating the quest name for both kinds of Keeper", () => {
  const needs = { ...row, standing: { ...row.standing, openAsks: 1, oldestAt: 0 } };
  expect(rowMark(needs, 1000).text).toBe("◆ 1");
  expect(rowMark({ ...needs, job: "home-keeper", kind: "home" }, 1000).text).toBe("◆ 1");
  expect(rowMark(row, 60_000).text).toBe("▲");
});

it("preserves the state and unabridged text when a worker name must be clipped", () => {
  const name = "Compare documentation drafts";
  const title = "Compare the documentation drafts and pick the best title";
  const worker: RowIdentity = { ...row, job: "smith", standing: { ...row.standing,
    quest: { ...row.standing.quest, title, name }, openAsks: 1, oldestAt: 0 } };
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
});
