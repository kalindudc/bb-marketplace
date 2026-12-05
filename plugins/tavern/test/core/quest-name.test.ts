import { expect, it } from "vitest";
import { deriveQuestName, questSlug } from "../../src/core/quest-name.ts";

it("takes whole words from the long raven goal shown in the thread list", () => {
  const title = "Propose exactly two distinct title options for the Tavern scratch feature README at /private/tmp/tavern-t273-lgofgf8c/README.md. Read the file locally if available to ground the options. Treat its";
  expect(deriveQuestName(title)).toBe("Propose exactly two distinct");
  expect(questSlug(deriveQuestName(title))).toBe("propose-exactly-two-distinct");
});

it("cuts a single oversized word but not a following word that would overflow", () => {
  expect(deriveQuestName("abcdefghijklmnopqrstuvwxyzabc tail")).toBe("abcdefghijklmnopqrstuvwxyzab");
  expect(deriveQuestName("Review documentationstructurechanges")).toBe("Review");
});

it("uses plain words and keeps even non-ASCII names branch-safe", () => {
  expect(deriveQuestName("## Café — review!")).toBe("Café review");
  expect(questSlug("Café review")).toBe("cafe-review");
  expect(deriveQuestName("?!")).toBe("Quest");
  expect(questSlug("日本語")).toBe("quest");
});
