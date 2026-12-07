import { renderToStaticMarkup } from "./fixture-markup.ts";
import { expect, it, vi } from "vitest";
import type { SurfaceStanding } from "../../src/core/surfaces-rpc.ts";
import { Room } from "../../src/ui/page/room.tsx";
import { OutpostCharter } from "../../src/ui/page/outpost.tsx";

const { open } = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(), useRef: (initial: unknown) => ({ current: initial }), useEffect: () => {}, useLayoutEffect: () => {},
  useContext: () => "", useId: () => "fixture", useState: (initial: unknown) => [open() ?? (typeof initial === "function" ? initial() : initial), vi.fn()],
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  useBbNavigate: () => ({}), experimental_usePluginId: () => "tavern",
  experimental_useRpcQuery: () => ({}), experimental_useRpcMutation: () => ({}),
  experimental_useAppPanel: () => ({}), experimental_Icon: () => null, experimental_useSidebarThreads: () => ({ threads: [], projects: [{ id: "proj_preview", name: "Demo preview" }] }),
}));
vi.mock("../../src/ui/surface-clock.ts", () => ({ useMinute: () => 100000 }));

const idle: SurfaceStanding = {
  quest: { questId: "qst_watch", kind: "outpost", name: "Harbour", shortName: "harbour", title: "Harbour watch",
    mandate: "Watch the preview", outpostId: null, state: "open" },
  keeper: { questId: "qst_watch", threadId: "thr_birch", name: "Birch", revision: 1 },
  state: "Idle", reason: "No round is running", changedAt: null, closed: false, paused: false, quiet: false, liveness: "Idle", keeperUpdatedAt: null,
  keeperActive: false, keeperFailed: false, openAsks: 0, oldestAt: null, openSteps: false, blockedSteps: 0,
  lastActivityAt: 0, blockedMinutes: 1,
};

it("lists idle and stalled outposts in their own Common room group", () => {
  const stalled: SurfaceStanding = { ...idle, quest: { ...idle.quest, questId: "qst_stalled", name: "Beacon" },
    openSteps: true, state: "Blocked", reason: "No activity for 1 min, with 1 open step" };
  const markup = renderToStaticMarkup(<Room view={{ standings: [idle, stalled], blocked: [], queue: [], count: 0, more: [], paused: false }}
    progress={[]} unavailable={false} />);
  expect(markup).toContain('aria-label="Outposts"');
  expect(markup).toContain("Harbour");
  expect(markup).toContain('aria-label="Idle: No round is running"');
  expect(markup).toContain("Beacon");
  expect(markup).toContain('aria-label="Blocked: No activity for 1 min, with 1 open step"');
});

it("shows probe changes separately from standing rounds and preserves the charter", () => {
  open.mockReturnValueOnce(true);
  const markup = renderToStaticMarkup(<OutpostCharter outpost={{
    instructions: "Watch the preview", paths: ["preview/**"], projects: ["proj_preview"], links: ["https://preview.example"],
    probes: [{ path: "/opt/demo/check", status: "warn", approved: true, changedAt: 1000, summary: "Slow response" }],
    rounds: [{ threadId: "thr_reef", name: "Reef", at: 2000 }],
  }} />);
  for (const word of ["Watch the preview", "preview/**", "https://preview.example", "Demo preview", "Approved", "Warn", "Slow response",
    "Changed", "Standing workers", "round done", "Reef"]) expect(markup).toContain(word);
});
