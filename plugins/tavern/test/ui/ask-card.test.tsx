import type { ReactElement, ReactNode } from "react";
import { expect, it, vi } from "vitest";
import type { AskView } from "../../src/core/ask.ts";
import * as ui from "../../src/ui/ask-card.tsx";
const { AskCard } = ui;

const { mutate, query, sidebar, pending, update } = vi.hoisted(() => ({
  update: vi.fn(),
  mutate: vi.fn().mockResolvedValue({ exact: null, status: "answered" }), query: vi.fn(), sidebar: vi.fn(), pending: vi.fn(() => false),
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: (value: unknown) => [value, update], useId: () => "fixture",
  useRef: (value: unknown) => ({ current: value }), useEffect: () => {},
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_Icon: () => null,
  experimental_DetailRow: ({ label, children }: { label: ReactNode; children: ReactNode }) => <div><dt>{label}</dt><dd>{children}</dd></div>,
  experimental_useRpcMutation: () => ({ mutate, isPending: pending() }),
  experimental_useRpcQuery: query,
  experimental_useSidebarThreads: sidebar,
  useBbNavigate: () => ({ toThread: vi.fn() }),
}));

const plain: AskView = {
  id: "914ecb1e-834b-45c8-99ad-aa3e637a0812", questId: "qst_fixture", threadId: "thr_keeper", asker: "Ada",
  createdAt: 1, question: "Which fixture?", why: "It is yours.", meanwhile: "Preparing both.",
  options: [{ label: "Alpha", detail: "Same fixture" }, { label: "Beta", detail: "New fixture" }],
  recommendation: 2, custom: "In my own words", defaultAt: null, version: 1, status: "open", withdrawnReason: null,
  replacedBy: null, answer: null, exact: null,
};
const exact: AskView = { ...plain, recommendation: null, exact: {
  kind: "production", target: "prod-fixture", command: "fixture command", cwd: "/tmp/repo",
  actor: "thr_actor", check: null, canReply: true, state: "waiting", expiresAt: null,
} };

type Element = ReactElement<{ children?: ReactNode; checked?: boolean; onClick?: () => void; href?: string; role?: string;
  className?: string; disabled?: boolean; title?: string; open?: boolean; "aria-expanded"?: boolean } >;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const el = node as Element;
  if (typeof el.type === "function") return elements((el.type as (p: Element["props"]) => ReactNode)(el.props));
  return [el, ...elements(el.props.children)];
}
function wording(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(wording).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  const el = node as Element;
  return typeof el.type === "function" ? wording((el.type as (p: Element["props"]) => ReactNode)(el.props)) : wording(el.props.children);
}

it("preselects the recommendation, keeps own words available and names the outcome", () => {
  const nodes = elements(AskCard({ ask: plain }));
  expect(nodes.filter(el => el.type === "input").map(el => el.props.checked)).toEqual([false, true, false]);
  expect(nodes.filter(el => el.props.className === "tv-option-number").map(wording)).toEqual(["1", "2", "✎"]);
  expect(nodes.filter(el => el.props.className === "tv-option-effect").map(wording)).toEqual(["Same fixture", "New fixture"]);
  expect(nodes.find(el => el.type === "textarea")?.props).toMatchObject({ rows: 1 });
  nodes.find(el => el.type === "button" && wording(el) === "Answer: Beta")?.props.onClick?.();
  expect(mutate).toHaveBeenLastCalledWith({ id: plain.id, version: 1, answer: { action: "option", option: 2 } });
});

it("folds an ask with Not now without submitting or resetting the draft", () => {
  mutate.mockClear();
  update.mockClear();
  const nodes = elements(AskCard({ ask: plain, heldStep: 7 }));
  expect(nodes.some(el => el.type === "p" && wording(el) === "holds step 7")).toBe(true);
  nodes.find(el => el.type === "button" && wording(el) === "Not now")?.props.onClick?.();
  expect(update.mock.calls).toEqual([[false]]);
  expect(mutate).not.toHaveBeenCalled();
});

it("offers a named button without preselecting an exact act", () => {
  const nodes = elements(AskCard({ ask: exact }));
  expect(nodes.filter(el => el.type === "input")).toEqual([]);
  expect(nodes.find(el => el.type === "pre")?.props.children).toBe("fixture command");
  nodes.find(el => el.type === "button" && wording(el) === "Run it once")?.props.onClick?.();
  expect(mutate).toHaveBeenLastCalledWith({ id: plain.id, version: 1, answer: { action: "approve" } });
  expect(nodes.some(el => el.type === "button" && wording(el).includes("approves nothing"))).toBe(true);
});

it("shows the failed deploy, its link and undo on the same exact-act card", () => {
  const url = "https://deploy.example/runs/8";
  const ask: AskView = { ...exact, exact: { ...exact.exact!, rollback: { item: "W1", environment: "preview", undo: "fixture undo", url } } };
  const nodes = elements(AskCard({ ask }));
  expect(nodes.some(el => el.type === "p" && wording(el).includes("Prepared for the failed deploy of W1 to preview"))).toBe(true);
  expect(nodes.filter(el => el.type === "pre").map(wording)).toEqual(["fixture command", "fixture undo"]);
  expect(nodes.find(el => el.type === "a" && wording(el) === "View deploy")?.props.href).toBe(url);
  expect(nodes.some(el => el.type === "button" && wording(el) === "Run it once")).toBe(true);
});

const confirmation = {
  ...plain, threadId: "thr_settings", asker: "thr_settings", homeDir: "/home/fixture/",
  changes: [
    { key: "ravenSource", before: "", after: "/home/fixture/bin/raven" },
    { key: "ravenReply", before: "", after: "/home/fixture/bin/raven" },
  ],
};

it("renders a settings confirmation in the same expandable card as both kinds of asks", () => {
  sidebar.mockReturnValue({ threads: [{ id: "thr_settings", title: "Raven setup", projectId: "fixture" }] });
  query.mockReturnValue({ data: [confirmation] });
  const nodes = elements(ui.SettingsAsks({}));
  for (const card of [nodes, elements(AskCard({ ask: plain })), elements(AskCard({ ask: exact }))]) {
    expect(card.some(el => el.type === "section" && el.props.className?.includes("tv-ask-card"))).toBe(true);
    expect(card.some(el => el.type === "button" && el.props["aria-expanded"] === true)).toBe(true);
  }
  expect(nodes.find(el => el.type === "h3" && wording(el) === "Apply 2 Tavern settings?")).toBeDefined();
  expect(nodes.find(el => el.type === "a" && wording(el) === "Raven setup")?.props.href).toBe("/projects/fixture/threads/thr_settings");
  expect(nodes.find(el => el.type === "time")?.props.title).toBe(new Date(1).toLocaleString());
  const words = nodes.filter(el => el.type === "dt" || el.type === "dd").map(wording).join(" ");
  expect(words).toContain("Read command (Ravens)");
  expect(words).toContain("Reply command (Ravens)");
  expect(words.match(/trust setting/g)).toHaveLength(2);
  expect(words.match(/blank/g)).toHaveLength(2);
  expect(words.match(/~\/bin\/raven/g)).toHaveLength(1);
  expect(words).not.toMatch(/ravenSource|ravenReply|\/home\/fixture/);
  for (const [label, action] of [["Apply changes", "approve"], ["Decline", "decline"]]) {
    nodes.find(el => el.type === "button" && wording(el) === label)?.props.onClick?.();
    expect(mutate).toHaveBeenLastCalledWith({ id: confirmation.id, version: 1, answer: { action } });
  }
});

it("shows the exact configured rule before the user confirms a trust list", () => {
  sidebar.mockReturnValue({ threads: [] });
  const rule = { prefix: "chatcli post", targetFlags: ["--channel"] };
  query.mockReturnValue({ data: [{ ...confirmation, changes: [{ key: "sendCommands", before: [], after: [rule] }] }] });
  const nodes = elements(ui.SettingsAsks({}));
  const values = nodes.filter(el => el.type === "dd").map(wording);
  expect(values).toEqual([`From [] to ${JSON.stringify([rule])}`]);
});

it("starts collapsed when several decisions are waiting and falls back to the requester ID", () => {
  sidebar.mockReturnValue({ threads: [] });
  query.mockReturnValue({ data: [confirmation, { ...confirmation, id: exact.id + "2" }] });
  const cards = elements(ui.SettingsAsks({}));
  const toggles = cards.filter(el => el.type === "button" && wording(el).includes("Tavern needs you: apply 2 settings"));
  expect(toggles.map(el => el.props["aria-expanded"])).toEqual([false, false]);
  expect(cards.find(el => el.type === "a" && wording(el) === "thr_settings")?.props.href).toBe("/threads/thr_settings");
});

it("lists different new values individually and disables settings actions while pending", () => {
  sidebar.mockReturnValue({ threads: [] });
  query.mockReturnValue({ data: [{ ...confirmation, changes: [
    ...confirmation.changes.slice(0, 1), { key: "ravenReply", before: "", after: "/home/fixture-other/bin/reply" },
  ] }] });
  pending.mockReturnValueOnce(true);
  const nodes = elements(ui.SettingsAsks({}));
  const values = nodes.filter(el => el.type === "dd").map(wording);
  expect(values).toEqual(["From blank to ~/bin/raven", "From blank to /home/fixture-other/bin/reply"]);
  expect(nodes.find(el => el.type === "button" && wording(el) === "Apply changes")?.props.disabled).toBe(true);
  expect(nodes.find(el => el.type === "button" && wording(el) === "Decline")?.props.disabled).toBe(true);
});

it("replaces an answered or withdrawn card with a receipt", () => {
  const answered = AskCard({ row: <span>Envoy report · Which fixture?</span>, ask: { ...plain, status: "answered", answer: {
    by: "user", text: "Beta", note: "Keep Alpha.", surface: "card", at: 123, option: 2,
  } } });
  expect(wording(answered)).toContain("Envoy report · Which fixture?");
  expect(wording(answered)).not.toContain("· card");
  expect(wording(answered)).toMatch(/You answered: Beta.*Keep Alpha/);
  expect(elements(answered).some(el => el.type === "button")).toBe(false);
  const withdrawn = AskCard({ ask: { ...plain, status: "withdrawn", withdrawnReason: "Different baseline.", replacedBy: exact.id } });
  expect(wording(withdrawn)).toMatch(/Withdrawn: Different baseline.*Replaced by/);
});

it("shows a 24-hour clock time today and a short date on an older receipt", () => {
  vi.useFakeTimers();
  try {
    const today = new Date(2026, 0, 2, 14, 22);
    vi.setSystemTime(today);
    expect(ui.decisionTime(today.getTime())).toBe("14:22");
    expect(ui.decisionTime(new Date(2026, 0, 1, 14, 22).getTime())).not.toMatch(/14:22|PM/);
  } finally { vi.useRealTimers(); }
});
