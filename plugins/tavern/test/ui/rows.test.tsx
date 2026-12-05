import { expect, it, vi } from "vitest";
import { rowMark } from "../../src/ui/rows.tsx";
import type { RowIdentity } from "../../src/core/surfaces-rpc.ts";

vi.mock("@get-bb/plugin-sdk/app", () => ({}));

const row: RowIdentity = {
  threadId: "thr_keeper", questId: "qst_envoy", job: "keeper", kind: "quest", former: false, descendant: false,
  standing: {
    quest: { questId: "qst_envoy", kind: "quest", title: "Envoy", shortName: "envoy", mandate: "Finish the report", state: "open", outpostId: null },
    keeper: { questId: "qst_envoy", threadId: "thr_keeper", name: "Wren", revision: 1 },
    closed: false, paused: false, openAsks: 0, oldestAt: null, keeperFailed: false, keeperActive: false, openSteps: true,
    blockedSteps: 0, lastActivityAt: 0, blockedMinutes: 1, quiet: false, state: "On track", liveness: "Idle",
  },
};

it("changes the row at the quiet deadline using the facts, with no server event", () => {
  expect(rowMark(row, 59_999)).toMatchObject({ icon: "tavern-row-keeper", label: "Keeper Wren · envoy · On track" });
  expect(rowMark(row, 60_000)).toMatchObject({ icon: "tavern-row-keeper-blocked", label: "Keeper Wren · envoy · Blocked" });
});

it("keeps pause alongside an ask but does not mark workers or former holders as needing action", () => {
  const held = { ...row, standing: { ...row.standing, paused: true, openAsks: 2, oldestAt: 0 } };
  expect(rowMark(held, 60_000)).toMatchObject({
    icon: "tavern-row-keeper-needs-held", label: "Keeper Wren · envoy · Needs you, paused, 2 asks, oldest 1 min",
    text: "envoy · ◆ 2 ‖",
  });
  expect(rowMark({ ...held, job: "smith" }, 60_000)).toMatchObject({ icon: "tavern-row-smith", label: "Smith · envoy" });
  expect(rowMark({ ...held, former: true }, 60_000)).toMatchObject({ icon: "tavern-row-keeper-former", label: "Former Keeper Wren · envoy" });
});
