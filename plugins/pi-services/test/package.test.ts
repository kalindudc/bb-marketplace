// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("keeps the server's Zod validator in BB's production-only Git install", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));

  expect(manifest.dependencies?.zod).toEqual(expect.any(String));
  expect(lock.packages[""].dependencies?.zod).toBe(manifest.dependencies.zod);
  expect(lock.packages["node_modules/zod"].dev).not.toBe(true);
});
