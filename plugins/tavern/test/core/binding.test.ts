import { expect, it } from "vitest";
import { boundConsent } from "../../src/core/binding.ts";
import { isHeld } from "../../src/core/held-acts.ts";
import { matchCommand } from "../../src/core/matcher.ts";

it("does not auto-bind the exact production command even with explicit typed wording", () => {
  const command = "kubectl --context prod apply -f manifest.yml";
  const match = matchCommand(command, { cwd: "/tmp" });
  if (!isHeld(match)) throw new Error("Expected a production hold");
  expect(boundConsent(match, { text: `merge prod: \`${command}\``, lastAssistantText: null })).toBeUndefined();
});
