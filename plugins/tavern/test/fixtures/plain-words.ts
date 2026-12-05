import { expect } from "vitest";

export function expectPlainWords(values: readonly string[]) {
  for (const text of values) {
    expect(text, "internal reference or directive").not.toMatch(/\b(?:qst_|thr_)\w+|\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|::[\w-]+\{|\braven@tavern\b/i);
    expect(text, "machine data").not.toMatch(/\{\s*"[^"]+"\s*:|\b\w+=\S+.*\b\w+=\S+|^\s*(?:\d+|[\w.-]+)=\S+|\b\w+:\s*"[^"]*"/m);
  }
}
