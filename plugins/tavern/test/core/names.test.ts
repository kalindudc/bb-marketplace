import { expect, it } from "vitest";
import { NAME_POOLS, nextName } from "../../src/core/names.ts";

it("keeps one name per job and numbers names after the pool runs out", () => {
  const names = Object.values(NAME_POOLS).flat();
  expect(new Set(names).size).toBe(names.length);
  expect(nextName("keeper", ["Wren"])).toBe("Moss");
  expect(nextName("smith", ["Juno", "Bram"])).toBe("Juno 2");
});
