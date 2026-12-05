import { expect, it } from "vitest";
import { expectPlainWords } from "../fixtures/plain-words.ts";
import { looksLikeWorkingState, plainWords } from "../../src/core/plain-words.ts";

it("substitutes references, preserves paragraphs and removes versions, data and directives", () => {
  const ask = "e81c3df2-1a24-4781-9d03-ea8fcd20d12e";
  const labels = new Map([["qst_fixture", "Review the draft"], ["thr_fixture", "Wren"], [ask, "Keep the draft?"]]);
  expect(plainWords(`**qst_fixture** with @thread:thr_fixture. See \`${ask}\` v3.

Good to go. {"foo":{"nested":42}}
::tavern-ask{id="${ask}"}
\`\`\`json
{"raw": true}
\`\`\`
> raven@tavern ab12.1`, id => labels.get(id))).toBe("Review the draft with Wren. See Keep the draft?\n\nGood to go.");
  expect(plainWords("Unknown thr_other, qst_other, and 12345678-abcd-abcd-abcd-012345678901."))
    .toBe("Unknown a thread, a quest, and a reference.");
});

it("removes machine fields and compact status lines without eating ordinary prose", () => {
  const status = 'last=09:40 open=24 inbox=0 backoff=15/30/60/120m';
  const body = `I checked the pull requests.\n${status}\nstate: "closed"\nNo action needed.`;
  expect(looksLikeWorkingState(status)).toBe(true);
  expectPlainWords([plainWords(body)]);
  expect(plainWords(body)).toMatch(/^I checked the pull requests\.[\s]+No action needed\.$/);
  expect(looksLikeWorkingState("Keep PR #24 open until the tests pass.")).toBe(false);
});
