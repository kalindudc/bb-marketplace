import { describe, expect, it } from "vitest";
import { transitionQuest } from "../../src/core/quest.ts";

describe("quest lifecycle", () => {
  it("closes a quest and lets it reopen", () => {
    const closed = transitionQuest("quest", "open", "close");
    expect(closed).toBe("closed");
    expect(transitionQuest("quest", closed, "reopen")).toBe("open");
  });

  it("leaves repeated transitions unchanged", () => {
    expect(transitionQuest("quest", "closed", "close")).toBe("closed");
    expect(transitionQuest("quest", "open", "reopen")).toBe("open");
  });

  it.each(["home", "outpost"] as const)("cannot close a standing %s", (kind) => {
    expect(() => transitionQuest(kind, "open", "close")).toThrow(/standing/);
  });
});
