import { expect, it } from "vitest";
import { boundConsent } from "../../src/core/binding.ts";
import { isHeld } from "../../src/core/held-acts.ts";
import { matchCommand, matchToolCall } from "../../src/core/matcher.ts";

it("does not auto-bind the exact production command even with explicit typed wording", () => {
  const command = "kubectl --context prod apply -f manifest.yml";
  const match = matchCommand(command, { cwd: "/tmp" });
  if (!isHeld(match)) throw new Error("Expected a production hold");
  expect(boundConsent(match, { text: `merge prod: \`${command}\``, lastAssistantText: null })).toBeUndefined();
});

const commentBody = "The scratch fixture is ready for review.";
const command = `gh pr comment 1 --repo kalindudc/x --body '${commentBody}'`;
const typedRequest = "post this comment on PR 1 and mark it ready for review";
const shown = (target: string) => `Comment draft for ${target}:\n\n> ${commentBody}`;

function consent(command: string, text: string, lastAssistantText: string | null) {
  const match = matchToolCall("bash", { command }, { cwd: "/tmp" });
  if (!isHeld(match)) throw new Error("Expected a held act");
  return boundConsent(match, { text, lastAssistantText });
}

it.each([
  ["PR 1", "kalindudc/x#1"],
  ["pull request 1", "https://github.com/kalindudc/x/pull/1"],
  ["#1", "KALINDUDC/X#1 (also https://github.com/kalindudc/x/pull/1)"],
  ["PR 1", "kalindudc/x#1 (reference only: other/x#2)"],
])("binds %s to the one qualified PR named in the draft: %s", (bare, target) => {
  const text = typedRequest.replace("PR 1", bare);
  expect(consent(command, text, shown(target))).toBe('["comment","kalindudc/x#1"]');
  expect(consent("gh pr ready 1 --repo kalindudc/x", text, shown(target))).toBe('["ready","kalindudc/x#1"]');
});

it.each([
  "other/x#1",
  "kalindudc/x#1 or other/x#1",
  "https://github.com/kalindudc/x/pull/1 or https://github.com/other/x/pull/1",
  "PR 1",
  "kalindudc/x#2",
  "https://different.example/kalindudc/x/pull/1",
  "https://different.example/kalindudc/x#1",
])("does not use %s to qualify a bare PR number", (target) => {
  expect(consent(command, typedRequest, shown(target))).toBeUndefined();
});

it.each(["other/x#1", "kalindudc/x#1 and PR 1", "PR 1 and PR 2"])(
  "refuses a wrong or mixed typed reference: %s",
  (ref) => {
    const text = typedRequest.replace("PR 1", ref);
    expect(consent(command, text, shown("kalindudc/x#1"))).toBeUndefined();
  },
);

it("still requires the exact shown comment and accepts an explicitly qualified typed reference", () => {
  const text = typedRequest.replace("PR 1", "kalindudc/x#1");
  expect(consent(command, text, `Comment draft:\n\n> ${commentBody}`)).toBe('["comment","kalindudc/x#1"]');
  expect(consent(command, typedRequest, "Comment draft for kalindudc/x#1:\n\n> A different comment.")).toBeUndefined();
  expect(consent(command, typedRequest, null)).toBeUndefined();
});
