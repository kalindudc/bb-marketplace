import { expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import type { NeedsView } from "../../src/core/surfaces-rpc.ts";
import { AskRows, NeedsPage } from "../../src/ui/page/needs.tsx";
import { AskWithReceipt, SettingsAsk } from "../../src/ui/ask-card.tsx";
import { projectNeeds } from "../../src/core/needs.ts";

vi.mock("react", async original => ({
  ...await original<typeof import("react")>(),
  useRef: (current: unknown) => ({ current }), useState: (value: unknown) => [value, vi.fn()], useEffect() {}, useLayoutEffect() {},
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({ experimental_useSidebarThreads: () => ({ threads: [] }), experimental_useRpcQuery: () => ({}) }));
vi.mock("../../src/ui/surface-clock.ts", () => ({ useMinute: () => 1 }));
vi.mock("../../src/ui/ask-card.tsx", () => ({
  AskWithReceipt: () => null, SettingsAsk: () => null, RelativeTime: () => null, SettingsReceipt: () => null,
}));

const id = "283d8ac0-c9c2-423d-87c1-5eef6c8f45d1";
const exact: NeedsView["queue"][number] = {
  kind: "ask", item: { id, questId: "qst_fixture", threadId: "thr_fixture", asker: "Wren", createdAt: 10,
    question: "Send now?", why: "You own the message.", meanwhile: "Keep it queued.", recommendation: null,
    custom: "In my own words", defaultAt: null, options: [], version: 1, status: "open", withdrawnReason: null, replacedBy: null,
    answer: null, exact: { kind: "send", target: "Fixture", command: "fixture-send", cwd: "/tmp/repo",
      actor: "thr_fixture", check: null, canReply: false, state: "waiting", expiresAt: null } },
};
const settings: NeedsView["queue"][number] = { kind: "settings", item: { id: "settings", createdAt: 20,
  changes: [], threadId: "thr_fixture", version: 1 } };

it("uses the original ask and settings card, collapsed in Needs you", () => {
  const result = AskRows({ items: [exact, settings], unavailable: false }) as ReactElement<{ children: ReactElement[] }>;
  const [plain, confirmation] = result.props.children;
  expect(plain.type).toBe(AskWithReceipt);
  expect(plain.props).toMatchObject({ defaultExpanded: false, ask: exact.item });
  const children = (confirmation.props as { children: ReactElement[] }).children;
  expect(children[0].type).toBe(SettingsAsk);
  expect(children[0].props).toMatchObject({ defaultExpanded: false, ask: settings.item });
});

it("renders a long queue without dropping later quests", () => {
  const items = Array.from({ length: 20 }, (_, i) => ({
    ...exact, item: { ...exact.item, id: `${id.slice(0, -2)}${String(i).padStart(2, "0")}`,
      questId: `qst_fixture${i}`, createdAt: i },
  }));
  const tree = AskRows({ items, unavailable: false }) as ReactElement<{ children: ReactElement[] }>;
  expect(tree.props.children.map(row => row.key)).toEqual(items.map(row => row.item.id));
});

it("links extra asks to the first omitted answer in the quest's own space", () => {
  const view = { ...projectNeeds([], [], []), standings: [], paused: false,
    more: [{ questId: "qst_fixture", count: 1, name: "fixture", first: id }] };
  const body = NeedsPage({ view, unavailable: false }) as ReactElement<{ children: ReactElement[] }>;
  const list = body.props.children[3];
  const { children } = list.props as { children: ReactElement<{ children: ReactElement<{ path: string }> }>[] };
  expect(children[0].props.children.props.path).toBe(`quest/qst_fixture/ask/${id}`);
});
