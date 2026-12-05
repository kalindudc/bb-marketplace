import { expect, it } from "vitest";
import { matchingOutposts, parseCharter } from "../../src/core/charter.ts";

it("caps the whole charter and matches paths, links and projects only as hints", () => {
  expect(() => parseCharter({ instructions: "é".repeat(1024), paths: ["docs/**"] }, 2048)).toThrow(/2,048/);
  expect(() => parseCharter({ instructions: "é".repeat(50) }, 100)).toThrow(/100 UTF-8/);
  expect(parseCharter({ instructions: "é".repeat(50) }, 500).instructions).toHaveLength(50);
  expect(() => parseCharter({ instructions: "Watch", probes: ["relative"] })).toThrow();
  expect(parseCharter("Legacy instructions").instructions).toBe("Legacy instructions");
  const charter = parseCharter({ instructions: "Watch", paths: ["docs/**"], links: ["https://example.test/docs"], projects: ["proj_manual"] });
  const rows = [{ questId: "qst_docs", charter }];
  for (const subject of [{ path: "docs/a/b.md" }, { link: "https://example.test/docs/guide#intro" }, { projectId: "proj_manual" }]) {
    expect(matchingOutposts(rows, subject)).toEqual(["qst_docs"]);
  }
  const complex = parseCharter({ instructions: "Watch", paths: ["docs/**/entry?.md", "*a".repeat(120) + "b"] });
  const patterns = [{ questId: "qst_docs", charter: complex }];
  expect(matchingOutposts(patterns, { path: "docs/entry1.md" })).toEqual(["qst_docs"]);
  expect(matchingOutposts(patterns, { path: "docs/nested/entry2.md" })).toEqual(["qst_docs"]);
  expect(matchingOutposts(patterns, { path: "a".repeat(300) })).toEqual([]);
  expect(matchingOutposts(rows, { path: "other/docs/guide", link: "https://example.test/docs-copy", projectId: "proj_manual_old" })).toEqual([]);
});
