import { expect, it } from "vitest";
import { formatChatText } from "../../src/core/chat-text.ts";

it("strips Tavern directives and uses names for known IDs without changing unknown IDs", () => {
  const ask = "7e9f8918-0cd7-4be3-80d6-344f09bff401";
  const quest = "qst_572146d8-9a49-4deb-9fa6-8e2a7b5fb598";
  const unknown = "572146d8-9a49-4deb-9fa6-8e2a7b5fb599";
  const names = new Map([[ask, "card 2"], [quest, "Test note"], ["thr_fixture", "Basalt"]]);
  expect(formatChatText(
    `Quest \`${quest}\` is done. Tell thr_fixture (ask \`${ask}\` version 3); keep \`${unknown}\` v4.\n::tavern-ask{id="${ask}"}\n::tavern-journal{title="a } in a title"}`,
    id => names.get(id),
  )).toBe(`Quest Test note is done. Tell Basalt (card 2); keep \`${unknown}\` v4.`);
});
