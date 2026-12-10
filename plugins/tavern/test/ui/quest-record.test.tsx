import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { DecisionRows, DoneWhen, KeeperChange, QuestOutcome } from "../../src/ui/page/quest-record.tsx";
import { Liveness } from "../../src/ui/page/keeper-bar.tsx";
import { expectPlainWords } from "../fixtures/plain-words.ts";
import { expectPublicMarkup } from "./fixture-markup.ts";
import { PlanNotes } from "../../src/ui/page/quest-pane.tsx";
import type { QuestView } from "../../src/core/surfaces-rpc.ts";

vi.mock("react", async original => ({
  ...await original<typeof import("react")>(), useRef: (current: unknown) => ({ current }), useLayoutEffect() {},
  useContext: () => "", useState: (initial: () => unknown) => [initial(), vi.fn()],
}));

function visibleText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(visibleText).join("");
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  const props = node.props as { children?: ReactNode };
  return visibleText(typeof node.type === "function" ? (node.type as (props: object) => ReactNode)(props) : props.children);
}

const plan: QuestView["plan"] = { doneWhen: [], changeCount: 0, deliverables: [], notes: [], rules: [] };
const view = (outcome: QuestView["outcome"]): Parameters<typeof QuestOutcome>[0]["view"] => ({
  outcome, plan, standing: { quest: { questId: "qst_example", kind: "quest" } },
});

it("puts close facts and done-when results first, with honest empty wording", () => {
  const text = visibleText(<QuestOutcome view={view({ kind: "closed", summary: "The draft is ready.", at: 10,
    decidedBy: "You in Tavern", notDone: "Appendix outstanding.", note: false, criteria: [{ id: "review", text: "Draft reviewed", met: true }] })} />);
  expect(text).toMatch(/Closed.*You in Tavern.*The draft is ready.*Not done.*Appendix outstanding.*Draft reviewed.*Met/);
  const empty = visibleText(<QuestOutcome view={view({ kind: "dropped", summary: "Superseded.", at: null,
    decidedBy: null, notDone: null, note: false, criteria: [] })} />);
  expect(empty).toMatch(/Dropped.*Superseded/);
  // No criteria were set, so the record carries no empty "Done when" block.
  expect(empty).not.toContain("No done-when criteria");
  expect(empty).not.toContain("Not done");
  expect(visibleText(<Liveness liveness="Closed" />)).toContain("Keeper finished");
});

it("marks criteria with and without evidence in words as well as shapes", () => {
  const items = [{ id: "hidden_id", text: "Runbook published" }, { id: "check", text: "Service check passed" }];
  const progress: NonNullable<QuestView["progress"]> = { workers: [], steps: [], doneWhen: [
    { ...items[0], evidenceText: "Publish the runbook", backing: { kind: "work", id: "private_work_id", state: "merged", url: "https://example.com/work" } },
  ] };
  const text = visibleText(<DoneWhen plan={{ ...plan, doneWhen: items }} progress={progress} />);
  expect(text).toMatch(/✓.*Runbook published.*Met.*Work item merged.*Publish the runbook.*○.*Service check passed.*Not met/);
  expect(text).not.toMatch(/hidden_id|private_work_id/);
});

it("shows the checker and same-family note on a completed step, and labels an earlier check", () => {
  const row = { id: "private_step", text: "The readings are checked" };
  const backing = { kind: "verdict" as const, id: "private_verdict", commit: "a".repeat(40), checker: "Juniper", family: "gpt", sameFamily: true };
  const render = (currentHead?: string) => visibleText(<DoneWhen plan={{ ...plan, doneWhen: [row] }}
    progress={{ workers: [], steps: [], doneWhen: [{ ...row, backing: { ...backing, currentHead } }] }} />);
  const current = render();
  expect(current).toMatch(/✓.*Met.*Checked by Juniper on gpt \(same model family as the maker\)/);
  const earlier = render("b".repeat(40));
  expect(earlier).toMatch(/○.*Met, but checked an earlier commit \(aaaaaaaaa\), not the current head bbbbbbbbb/);
  expect(earlier).toContain("Checked by Juniper on gpt (same model family as the maker)");
  for (const text of [current, earlier]) {
    expectPlainWords([text]);
    expect(text).not.toMatch(/private_step|private_verdict/);
  }
});

it("shows the latest summary without making an open quest look closed", () => {
  const text = visibleText(<QuestOutcome view={view({ kind: "latest", keeper: "Wren", summary: "Checking the draft.", at: 10 })} />);
  expectPlainWords([text]);
  expect(text).toMatch(/Latest from Wren.*Checking the draft.*No completion criteria yet/);
});

it("keeps Keeper changes in the headline for one day", () => {
  const change = { at: 100, line: "Alder took over from Wren when you replaced the Keeper." };
  expect(visibleText(<KeeperChange change={change} now={10_000} />)).toBe(change.line);
  expect(visibleText(<KeeperChange change={change} now={change.at + 86_400_000} />)).toBe("");
});

it("marks the saved machine note as source, not as its visible title", () => {
  const source = "last=09:40 open=24 inbox=0";
  const tree = PlanNotes({ items: [{ id: "baseline", title: "Review baseline", text: "", source }] });
  expectPublicMarkup(tree);
  const list = tree.props.children[0];
  const disclosure = list.props.children;
  expect(disclosure.type).toBe("details");
  expect(disclosure.props.open).toBeUndefined();
  const [heading, content] = disclosure.props.children;
  expectPlainWords([visibleText(heading)]);
  expect(content.props).toMatchObject({ "data-source": "true", children: source });
});

it("shows a decision's question, answer, author and surface", () => {
  const text = visibleText(<DecisionRows rows={[{ id: "test", status: "answered", question: "Which draft?",
    result: "Keep", note: "The short one.", by: "You", surface: "Slack", at: 10, threadId: null }]} />);
  expect(text).toMatch(/Answered.*Which draft\?.*Keep.*The short one.*You.*Slack/);
});
