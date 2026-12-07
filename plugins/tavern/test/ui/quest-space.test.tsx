import { expect, it, vi } from "vitest";
import { questRoute } from "../../src/ui/page/sidebar.tsx";
import { trailParts } from "../../src/ui/page/trail.tsx";
import { KeeperBar } from "../../src/ui/page/keeper-bar.tsx";
import type { ReactElement } from "react";
import type { SurfaceStanding } from "../../src/core/surfaces-rpc.ts";

const { openTab, toThread } = vi.hoisted(() => ({ openTab: vi.fn(() => true), toThread: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(), useRef: () => ({ current: null }), useEffect() {} }));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_useAppPanel: () => ({ openTab }), useBbNavigate: () => ({ toThread }),
}));

it("opens a specific quest ask and rejects malformed navigation parameters", () => {
  const ask = "e81c3df2-1a24-4781-9d03-ea8fcd20d12e";
  expect(questRoute(`quest/qst_fixture/ask/${ask}`)).toEqual({ questId: "qst_fixture", ask });
  for (const path of ["quest/%zz", "quest/qst_fixture/ask/nope", "quest/qst_fixture/extra", "quest/qst_%2Funknown"])
    expect(questRoute(path)).toBeNull();
});

it("notches the current journal step and aggregates past twenty without losing counts", () => {
  const statuses = ["verified", "done", "doing", "todo"] as const;
  const steps = Array.from({ length: 24 }, (_, i) => ({ id: String(i), status: statuses[i % statuses.length] }));
  const small = trailParts(steps.slice(0, 4), true);
  expect(small.parts).toEqual([
    { mark: "verified", count: 1 }, { mark: "claimed", count: 1 },
    { mark: "doing", count: 1 }, { mark: "open", count: 1 },
  ]);
  expect(small.notch).toBe(2);
  expect(trailParts(steps, false)).toMatchObject({
    parts: [{ mark: "verified", count: 6 }, { mark: "claimed", count: 6 }, { mark: "doing", count: 6 }, { mark: "open", count: 6 }], notch: -1,
  });
  expect(trailParts(steps, true).notch).toBe(2);
  expect(trailParts([{ id: "only", status: "todo" }], true).notch).toBe(0);
});

it("opens BB’s chat by quest and routes the fallback and direct jump to the current holder", () => {
  const standing: SurfaceStanding = {
    keeper: { name: "Wren", threadId: "thr_new", revision: 2, questId: "qst_fixture" },
    quest: { kind: "quest", questId: "qst_fixture", title: "Fixture", name: "Fixture", shortName: "fixture", mandate: "Review",
      outpostId: null, state: "open" },
    keeperUpdatedAt: null, liveness: "Idle", state: "On track", reason: "No open steps", changedAt: null, closed: false, paused: false, openAsks: 0, oldestAt: null,
    keeperFailed: false, keeperActive: false, openSteps: false, blockedSteps: 0, lastActivityAt: 0, blockedMinutes: 60, quiet: false,
  };
  type Button = ReactElement<{ onClick(): void }>;
  const bar = KeeperBar({ standing, unavailable: false, now: 1 }) as ReactElement<{ children: ReactElement[] }>;
  const actions = bar.props.children[2] as ReactElement<{ children: Button[] }>;
  const [message, open] = actions.props.children;
  message.props.onClick();
  expect(openTab).toHaveBeenCalledWith(expect.objectContaining({ params: { questId: "qst_fixture" }, title: "Message Wren" }));
  expect(toThread).not.toHaveBeenCalled();
  openTab.mockReturnValueOnce(false);
  message.props.onClick();
  open.props.onClick();
  expect(toThread.mock.calls).toEqual([["thr_new"], ["thr_new"]]);
});
