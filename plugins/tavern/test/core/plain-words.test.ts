import { expect, it } from "vitest";
import { plainWords } from "../../src/core/plain-words.ts";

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
