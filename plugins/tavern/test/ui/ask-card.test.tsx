import type { ReactElement, ReactNode } from "react";
import { expect, it, vi } from "vitest";
import type { AskView } from "../../src/core/ask.ts";
import { AskCard } from "../../src/ui/ask-card.tsx";

const mutate = vi.hoisted(() => vi.fn().mockResolvedValue({ exact: null }));
vi.mock("react", () => ({ useState: (value: unknown) => [value, vi.fn()], useId: () => "fixture" }));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_useRpcMutation: () => ({ mutate, isPending: false }),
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

type Element = ReactElement<{ children?: ReactNode; checked?: boolean; onClick?: () => void; role?: string }>;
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
  return node && typeof node === "object" && "props" in node ? wording((node as Element).props.children) : "";
}

it("preselects the recommendation, keeps own words available and names the outcome", () => {
  const nodes = elements(AskCard({ ask: plain }));
  expect(nodes.filter(el => el.type === "input").map(el => el.props.checked)).toEqual([false, true, false]);
  expect(nodes.some(el => el.type === "textarea")).toBe(true);
  nodes.find(el => el.type === "button" && wording(el) === "Answer: Beta")?.props.onClick?.();
  expect(mutate).toHaveBeenLastCalledWith({ id: plain.id, version: 1, answer: { action: "option", option: 2 } });
});

it("offers a named button without preselecting an exact act", () => {
  const nodes = elements(AskCard({ ask: exact }));
  expect(nodes.filter(el => el.type === "input")).toEqual([]);
  expect(nodes.find(el => el.type === "pre")?.props.children).toBe("fixture command");
  nodes.find(el => el.type === "button" && wording(el) === "Run it once")?.props.onClick?.();
  expect(mutate).toHaveBeenLastCalledWith({ id: plain.id, version: 1, answer: { action: "approve" } });
  expect(nodes.some(el => el.type === "button" && wording(el).includes("approves nothing"))).toBe(true);
});

it("replaces an answered or withdrawn card with a receipt", () => {
  const answered = AskCard({ ask: { ...plain, status: "answered", answer: {
    by: "user", text: "Beta", note: "Keep Alpha.", surface: "card", at: 123, option: 2,
  } } });
  expect(wording(answered)).toMatch(/You answered: Beta.*Keep Alpha/);
  expect(elements(answered).some(el => el.type === "button")).toBe(false);
  const withdrawn = AskCard({ ask: { ...plain, status: "withdrawn", withdrawnReason: "Different baseline.", replacedBy: exact.id } });
  expect(wording(withdrawn)).toMatch(/Withdrawn: Different baseline.*Replaced by/);
});
