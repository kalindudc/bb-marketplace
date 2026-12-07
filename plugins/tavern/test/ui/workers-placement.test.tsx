import { renderToStaticMarkup } from "./fixture-markup.ts";
import { expect, it, vi } from "vitest";
import type { AskView } from "../../src/core/ask.ts";
import { WorkerPlacement } from "../../src/ui/page/quest-pane.tsx";
import { AskCard } from "../../src/ui/ask-card.tsx";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_Icon: () => null, experimental_DetailRow: () => null,
  experimental_useRpcMutation: () => ({}), experimental_useRpcQuery: query, useBbNavigate: () => ({}),
  experimental_useSidebarThreads: () => ({ threads: [] }), useRealtimeConnectionState: () => "connected",
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(), useEffect: () => {}, useLayoutEffect: () => {}, useId: () => "fixture",
  useRef: (initial: unknown) => ({ current: initial }), useState: (initial: unknown) => [initial, vi.fn()],
}));

it("names the checkout, forge and machine policy, and shortens verdict identifiers with the full value in the title", () => {
  const verdict = { result: "verified" as const, commit: "abcdef0".repeat(6).slice(0, 40), tree: "c".repeat(40) };
  const local = renderToStaticMarkup(<WorkerPlacement placement={{ label: "worktree envoy-retry · this Mac · Pi", remote: false, forge: "GitHub" }} verdict={verdict} />);
  const remote = renderToStaticMarkup(<WorkerPlacement placement={{ label: "checkout at a1f3c0e · Preview machine", remote: true, forge: "Preview forge" }} />);
  expect(local).toContain("worktree envoy-retry · this Mac · Pi");
  expect(local).toContain("GitHub");
  expect(local).toContain(`commit\u00a0<code title="Commit ${verdict.commit}">${verdict.commit.slice(0, 9)}</code>`);
  expect(local).toContain(`tree\u00a0<code title="Tree ${verdict.tree}">${verdict.tree.slice(0, 9)}</code>`);
  expect(local).not.toContain(`>${verdict.commit}<`);
  expect(remote).toContain("checkout at a1f3c0e · Preview machine");
  expect(remote).toContain("held by the machine’s own policy");
});

const ask: AskView = {
  id: "914ecb1e-834b-45c8-99ad-aa3e637a0812", questId: "qst_fixture", threadId: "thr_keeper", asker: "Birch",
  createdAt: 1, question: "Merge this change?", why: "Review complete.", meanwhile: "Waiting.",
  options: [], recommendation: null, custom: "In my own words", defaultAt: null, version: 1, status: "open",
  withdrawnReason: null, replacedBy: null, answer: null, exact: {
    kind: "merge", target: "https://forge.example/r/pull/1", command: "forge merge 1", cwd: "/tmp/demo",
    actor: "thr_keeper", check: null, canReply: false, state: "waiting", expiresAt: null,
  },
};
it.each([
  [{ state: "checked", sha: "abcdef" }, "Checked abcdef"],
  [{ state: "changed" }, "Head changed since check"],
  [{ state: "unchecked" }, "Not checked"],
])("uses the shared merge card for %s", (headCheck, expected) => {
  query.mockReturnValue({ data: { ...ask, exact: { ...ask.exact, headCheck } } });
  const markup = renderToStaticMarkup(<AskCard ask={ask} />);
  expect(markup).toContain("Review complete.");
  expect(markup).toContain(expected);
  expect(markup.match(/class="tavern tv-ask-card"/g)).toHaveLength(1);
});
