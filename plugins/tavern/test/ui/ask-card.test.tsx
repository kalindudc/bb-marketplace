import type { ReactElement, ReactNode } from "react";
import { expectPublicMarkup } from "./fixture-markup.ts";
import { expect, it, vi } from "vitest";
import type { AskView } from "../../src/core/ask.ts";
import * as ui from "../../src/ui/ask-card.tsx";
import { CLASS_ICON, ENAMEL } from "../../src/core/marks.ts";
import { assertPlainWords, renderToStaticMarkup } from "./fixture-markup.ts";
const { AskCard } = ui;

const { mutate, report, rpcError, query, sidebar, pending, update, connection } = vi.hoisted(() => ({
  connection: vi.fn(() => "connected"),
  update: vi.fn(), report: vi.fn().mockResolvedValue(null), rpcError: vi.fn<() => Error | undefined>(),
  mutate: vi.fn().mockResolvedValue({ exact: null, status: "answered" }), query: vi.fn(), sidebar: vi.fn(), pending: vi.fn(() => false),
}));
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: (value: unknown) => [value, update], useId: () => "fixture",
  useRef: (value: unknown) => ({ current: value }), useEffect: () => {}, useLayoutEffect: () => {},
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_Icon: () => null,
  experimental_DetailRow: ({ label, children }: { label: ReactNode; children: ReactNode }) => <div><dt>{label}</dt><dd>{children}</dd></div>,
  experimental_useRpcMutation: ({ method }: { method: string }) => method === "decisions.reportFailure"
    ? { mutate: report } : { mutate, isPending: pending(), error: rpcError() },
  experimental_useRpcQuery: query,
  experimental_useSidebarThreads: sidebar,
  useBbNavigate: () => ({ toThread: vi.fn() }),
  experimental_usePluginId: () => "tavern",
  useRealtimeConnectionState: connection,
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
  className?: string; disabled?: boolean; title?: string; open?: boolean; "aria-expanded"?: boolean; "aria-keyshortcuts"?: string;
  onKeyDown?: (event: unknown) => void; "aria-live"?: string; value?: string; onChange?: (event: unknown) => void } >;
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

it("shows the quest crest separately from the requester's job in the ask card", () => {
  for (const job of Object.values(CLASS_ICON).map(({ icon }) => icon)) {
    const { shape, cutout } = ENAMEL[job];
    const kind = job === "home-keeper" ? "home" : "outpost";
    const html = renderToStaticMarkup(AskCard({ ask: { ...plain, identity: { kind, job } } }));
    expect(html).toContain(kind === "home" ? 'data-crest="chevron"' : 'data-crest="embattled"');
    expect(html).toContain(`data-icon="${job}"`);
    expect(html).toContain(`class="tv-enamel-fill" d="${shape + (cutout ?? "")}"`);
  }
});

it("renders the projected legacy charter instead of a JSON explanation", () => {
  sidebar.mockReturnValueOnce({ projects: [{ id: "proj_release", name: "Release tools" }] });
  const next = { instructions: "Watch the release notes.", paths: [], projects: ["proj_release"], links: ["https://example.com/changes"], probes: [] };
  const card = AskCard({ ask: { ...plain, question: "Open this outpost?", why: JSON.stringify(next, null, 2),
    outpost: { next }, hasEffect: true } });
  const copy = wording(card);
  expect(copy).toContain("Watch the release notes.");
  expect(copy).toContain("Watches:");
  expect(copy).toContain("Release tools");
  expect(copy).toContain("No probes: the Keeper checks on a schedule (each check is a model turn).");
  expect(copy).not.toMatch(/"instructions"|proj_release/);
  sidebar.mockReturnValueOnce({ projects: [{ id: "proj_release", name: "Release tools" }] });
  assertPlainWords(card);
  sidebar.mockReturnValueOnce({ projects: [{ id: "proj_release", name: "Release tools" }] });
  expect(elements(card).find(el => el.type === "a")?.props.href).toBe("https://example.com/changes");
});

it("shows the before and after of a charter revision with approval states", () => {
  const before = { instructions: "Before", paths: ["notes/**"], projects: [], links: [], probes: [{ path: "/opt/old", approved: false }] };
  const next = { ...before, instructions: "After", paths: [], probes: [{ path: "/opt/new", approved: true }] };
  sidebar.mockReturnValue({ projects: [] });
  try {
    const copy = wording(AskCard({ ask: { ...plain, outpost: { previous: before, next }, hasEffect: true } }));
    expect(copy).toMatch(/Before.*notes\/\*\*.*\/opt\/old.*Not approved.*After.*\/opt\/new.*Approved/);
  } finally { sidebar.mockReset(); }
});

it("preselects the recommendation, keeps own words available and names the outcome", () => {
  const tree = AskCard({ ask: plain });
  expectPublicMarkup(tree);
  const nodes = elements(tree);
  expect(nodes.filter(el => el.type === "input").map(el => el.props.checked)).toEqual([false, true, false]);
  expect(nodes.filter(el => el.props.className === "tv-option-number").map(wording)).toEqual(["1", "2", "✎"]);
  expect(nodes.filter(el => el.props.className === "tv-option-effect").map(wording)).toEqual(["Same fixture", "New fixture"]);
  expect(wording(AskCard({ ask: plain }))).toContain(`answer ${plain.id} v1:`);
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

it("allows notation only in the exact command field of a held act", () => {
  const card = AskCard({ ask: { ...exact, exact: { ...exact.exact!, command: "fixture report=weekly" } } });
  expect(() => assertPlainWords(card)).toThrow(/key=value telemetry/);
  assertPlainWords(card, ({ name, tag, props }) => name === "text" && tag === "pre" && props.className === "tv-ask-command");
});

it("shows production details and a Keeper's check without making it a condition of approval", () => {
  const waiting: AskView = { ...exact, exact: { ...exact.exact!,
    production: { scope: { context: "prod-example", namespace: "reports" }, minutes: 30 } } };
  expect(wording(AskCard({ ask: waiting }))).toContain("Waiting for the Keeper’s check");
  const reviewed: AskView = { ...waiting, exact: { ...waiting.exact!,
    review: { change: "Changes the report", why: "Refresh the data", undo: "undo-report" } } };
  const rendered = wording(AskCard({ ask: reviewed }));
  for (const value of ["Contextprod-example", "Namespacereports", "Once · expires 30 min after approval",
    "Keeper’s check (not checked by Tavern)", "Changes the report", "Refresh the data", "undo-report"]) expect(rendered).toContain(value);
  expect(rendered).not.toContain("Waiting for");
});

it("shows the failed deploy, its link and undo on the same exact-act card", () => {
  const url = "https://deploy.example/runs/8";
  const ask: AskView = { ...exact, exact: { ...exact.exact!, rollback: { item: "W1", environment: "preview", undo: "fixture undo", url } } };
  const nodes = elements(AskCard({ ask }));
  expect(nodes.some(el => el.type === "p" && wording(el).includes("Keeper's rollback note (not checked by Tavern): for the failed deploy of W1 to preview (as the forge reported it)"))).toBe(true);
  expect(nodes.some(el => el.type === "p" && wording(el) === "Keeper's undo (not checked, not run)")).toBe(true);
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
  expect(words).toContain("Read incoming ravens using this command (Ravens)");
  expect(words).toContain("Send raven replies using this command (Ravens)");
  expect(words.match(/trust setting/g)).toHaveLength(2);
  expect(words.match(/blank/g)).toHaveLength(2);
  expect(words.match(/~\/bin\/raven/g)).toHaveLength(1);
  expect(words).not.toMatch(/ravenSource|ravenReply|\/home\/fixture/);
  for (const [label, action] of [["Apply changes", "approve"], ["Decline", "decline"]]) {
    nodes.find(el => el.type === "button" && wording(el) === label)?.props.onClick?.();
    expect(mutate).toHaveBeenLastCalledWith({ id: confirmation.id, version: 1, answer: { action } });
    // RPC input must be plain JSON: a key holding undefined fails bb's validation before it reaches Tavern.
    expect(Object.keys(mutate.mock.lastCall![0])).not.toContain("pinReview");
  }
  const pinReview = "a".repeat(64);
  query.mockReturnValue({ data: [{ ...confirmation, pinReview }] });
  elements(ui.SettingsAsks({})).find(el => el.type === "button" && wording(el) === "Apply changes")?.props.onClick?.();
  expect(mutate).toHaveBeenLastCalledWith({ id: confirmation.id, version: 1, pinReview, answer: { action: "approve" } });
});

it("reports a client-side validation error and puts the raw detail behind a disclosure", async () => {
  const raw = '[{"code":"invalid_union","path":["pinReview"]}]';
  const error = Object.assign(new Error(raw), { code: "invalid_input" });
  const settled = vi.fn();
  report.mockClear();
  sidebar.mockReturnValue({ threads: [] });
  mutate.mockRejectedValueOnce(error);
  const nodes = elements(ui.SettingsAsk({ ask: confirmation, unavailable: false, settled, defaultExpanded: true }));
  nodes.find(el => el.type === "button" && wording(el) === "Apply changes")!.props.onClick!();
  await Promise.resolve();
  expect(report).toHaveBeenCalledExactlyOnceWith({ kind: "settings", id: confirmation.id, action: "apply", message: raw });
  const [message, failed, details] = settled.mock.lastCall!;
  const result = elements(ui.SettingsReceipt({ id: confirmation.id, message, error: failed, details }));
  const paragraph = result.find(el => el.props.role === "alert" && el.type === "div");
  expect(paragraph).toBeDefined();
  expect(result.find(el => el.type === "p" && wording(el).includes("could not"))?.props.children).not.toContain(raw);
  expect(result.find(el => el.type === "details" && !el.props.open && wording(el).includes(raw))).toBeDefined();
});

it("reports a server refusal without hiding its reason", async () => {
  const refusal = Object.assign(new Error("That option is no longer offered."), { code: "conflict" });
  report.mockClear();
  mutate.mockRejectedValueOnce(refusal);
  const nodes = elements(AskCard({ ask: plain }));
  nodes.find(el => el.type === "button" && wording(el) === "Answer: Beta")!.props.onClick!();
  await Promise.resolve();
  expect(report).toHaveBeenCalledExactlyOnceWith({ kind: "ask", id: plain.id, action: "option-2", message: refusal.message });
  rpcError.mockReturnValueOnce(refusal);
  expect(elements(AskCard({ ask: plain })).some(el => el.props.role === "alert" && wording(el).includes(refusal.message))).toBe(true);
});

it("shows the exact configured rule before the user confirms a trust list", () => {
  sidebar.mockReturnValue({ threads: [] });
  const rule = { prefix: "chatcli post", targetFlags: ["--channel"] };
  query.mockReturnValue({ data: [{ ...confirmation, changes: [{ key: "sendCommands", before: [], after: [rule] }] }] });
  const nodes = elements(ui.SettingsAsks({}));
  const values = nodes.filter(el => el.type === "dd").map(wording);
  expect(values).toEqual([`From none to ${JSON.stringify([rule])}`]);
});

it("starts collapsed when several decisions are waiting and links to an untitled requesting thread without showing its ID", () => {
  sidebar.mockReturnValue({ threads: [] });
  query.mockReturnValue({ data: [confirmation, { ...confirmation, id: exact.id + "2" }] });
  const cards = elements(ui.SettingsAsks({}));
  const toggles = cards.filter(el => el.type === "button" && wording(el).includes("Tavern needs you: apply 2 settings"));
  expect(toggles.map(el => el.props["aria-expanded"])).toEqual([false, false]);
  expect(cards.find(el => el.type === "a" && wording(el) === "the requesting thread")?.props.href).toBe("/threads/thr_settings");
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
  expect(elements(withdrawn).find(el => el.type === "a")?.props.href).toBe(`/plugins/tavern/tavern/quest/${plain.questId}/ask/${exact.id}`);
});

const userAnswer = { by: "user", surface: "card", text: "Run it once", at: 123 } as const;
it("distinguishes a refused retry from an unused expiry", () => {
  expect(wording(AskCard({ ask: { ...exact, status: "expired", answer: userAnswer,
    exact: { ...exact.exact!, state: "expired", refusal: { reason: "The one-time approval expired.", receiptKey: "act:fixture" } } } })))
    .toContain("Refused at use: The one-time approval expired.");
});
it.each([
  ["words", { ...plain, status: "answered", answer: { ...userAnswer, text: "Try Gamma" } }, "You answered in your words: Try Gamma"],
  ["Slack", { ...plain, status: "answered", answer: { ...userAnswer, surface: "slack", text: "Alpha", option: 1 } }, "answered from Slack"],
  ["default", { ...plain, status: "answered", answer: { ...userAnswer, by: "default", surface: "timer", text: "Alpha", option: 1 } }, "Default applied: Alpha"],
  ["declined", { ...exact, status: "answered", answer: userAnswer, exact: { ...exact.exact!, state: "declined" } }, "You declined"],
  ["approved", { ...exact, status: "answered", answer: userAnswer, exact: { ...exact.exact!, state: "approved", expiresAt: 300 } }, "You approved once"],
  ["used", { ...exact, status: "answered", answer: userAnswer, exact: { ...exact.exact!, state: "used" } }, "Used once"],
  ["expired after approval", { ...exact, status: "expired", answer: userAnswer }, "Approval expired unused · nothing ran"],
  ["expired without approval", { ...exact, status: "expired" }, "Exact act expired · nothing ran"],
  ["refused effect", { ...plain, status: "answered", answer: userAnswer, effectFailure: "The plan changed." }, "Not applied: The plan changed."],
] satisfies [string, AskView, string][])("shows the %s receipt without answer controls", (_kind, ask, text) => {
  const tree = AskCard({ ask });
  const receipt = elements(tree).find(el => el.props["aria-live"] === "polite");
  expectPublicMarkup(receipt);
  expect(wording(tree)).toContain(text);
  expect(elements(tree).some(el => el.props["aria-live"] === "polite")).toBe(true);
  expect(elements(tree).filter(el => el.type === "button")).toHaveLength(0);
});

it.each([plain, exact])("freezes every answer while stale and keeps the draft on reconnect", (ask) => {
  const open = elements(AskCard({ ask }));
  open.find(el => el.type === "textarea")!.props.onChange!({ target: { value: "A draft to keep" } });
  const unavailable = elements(AskCard({ ask, unavailable: true }));
  expect(unavailable.filter(el => el.type === "button" && /Answer:|Run it once|Decline|Send to/.test(wording(el))).every(el => el.props.disabled)).toBe(true);
  connection.mockReturnValueOnce("reconnecting");
  const reconnecting = elements(AskCard({ ask }));
  expect(reconnecting.some(el => el.props.role === "status" && wording(el).includes("Reconnecting · answer when back"))).toBe(true);
  expect(reconnecting.find(el => el.type === "textarea")!.props.value).toBe("A draft to keep");
  expect(elements(AskCard({ ask })).find(el => el.type === "textarea")!.props.value).toBe("A draft to keep");
  open.find(el => el.type === "textarea")!.props.onChange!({ target: { value: "" } });
});

function keydown(ask: AskView, key: string, modifiers = {}, unavailable = false, editable = false, defaultExpanded = true) {
  const card = elements(AskCard({ ask, unavailable, defaultExpanded }));
  const event = { key, target: { closest: () => editable ? {} : null }, nativeEvent: { isComposing: false },
    preventDefault: vi.fn(), stopPropagation: vi.fn(), ...modifiers };
  card.find(el => el.props.onKeyDown)!.props.onKeyDown!(event);
  return event;
}

it("picks with 1–4 on the card, including the last option for own words", () => {
  update.mockClear();
  const three = { ...plain, options: [...plain.options, { label: "Gamma", detail: "Third fixture" }] };
  for (const key of ["1", "2", "3", "4"]) expect(keydown(three, key).preventDefault).toHaveBeenCalledOnce();
  expect(update.mock.calls).toEqual([[1], [2], [3], [null]]);
  expect(keydown(plain, "4").preventDefault).not.toHaveBeenCalled();
  expect(keydown(plain, "1", {}, false, true).preventDefault).not.toHaveBeenCalled();
});

it("only submits a plain decision with Command-Enter while available, not with Control-Enter", () => {
  mutate.mockClear();
  expect(keydown(plain, "Enter", { metaKey: true }).preventDefault).toHaveBeenCalledOnce();
  expect(mutate).toHaveBeenCalledOnce();
  keydown(plain, "Enter", { ctrlKey: true });
  keydown(plain, "Enter", { metaKey: true }, true);
  keydown(plain, "Enter", { metaKey: true }, false, false, false);
  keydown(plain, "Enter", { metaKey: true, repeat: true });
  keydown(exact, "Enter", { metaKey: true, shiftKey: true });
  keydown(exact, "Enter", { metaKey: true });
  expect(keydown(exact, "1").preventDefault).not.toHaveBeenCalled();
  const effect = { ...plain, hasEffect: true };
  keydown(effect, "Enter", { metaKey: true });
  expect(keydown(effect, "1").preventDefault).toHaveBeenCalledOnce();
  expect(mutate).toHaveBeenCalledOnce();
  const effectNodes = elements(AskCard({ ask: effect }));
  expect(effectNodes.find(el => el.props["aria-expanded"])?.props["aria-keyshortcuts"]).not.toContain("Meta+Enter");
  effectNodes.find(el => el.type === "button" && wording(el) === "Answer: Beta")!.props.onClick!();
  expect(mutate).toHaveBeenCalledTimes(2);
});

it("uses J and K only within the focused list, opening and focusing the adjacent ask", () => {
  const list = { querySelectorAll: () => [previous, current, hidden, foreign, next] };
  const card = { closest: () => list, dataset: {}, contains: (node: unknown) => node === current };
  const target = (owner: unknown = list, visible = true) => ({
    closest: () => ({ closest: () => owner }), getClientRects: () => ({ length: Number(visible) }),
    getAttribute: () => "false", click: vi.fn(), focus: vi.fn(), scrollIntoView: vi.fn(),
  });
  const previous = target(), current = target(), hidden = target(list, false), foreign = target({}), next = target();
  const key = (value: string) => keydown(plain, value, { currentTarget: card });
  expect(key("j").preventDefault).toHaveBeenCalledOnce();
  expect(next.click).toHaveBeenCalledOnce();
  expect(next.focus).toHaveBeenCalledWith({ preventScroll: true });
  expect(key("k").preventDefault).toHaveBeenCalledOnce();
  expect(previous.focus).toHaveBeenCalledOnce();
  for (const skipped of [current, hidden, foreign]) expect(skipped.focus).not.toHaveBeenCalled();
  expect(keydown(plain, "j", { currentTarget: card }, false, true).preventDefault).not.toHaveBeenCalled();
});

it("does not keep an open ask in the room if it has moved under the queue's more link", () => {
  query.mockReturnValueOnce({ data: plain });
  expect(ui.AskWithReceipt({ ask: plain, removed: true })).toBeNull();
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
