import { expect, it } from "vitest";
import { crestFor } from "../../src/core/crest.ts";

it("draws a deterministic quest crest from the id without depending on other quests", () => {
  const ids = Array.from({ length: 1_000 }, (_, i) => `qst_fixture_${i}`);
  const crests = ids.map(id => crestFor(id, "quest"));
  expect([...ids].reverse().map(id => crestFor(id, "quest"))).toEqual([...crests].reverse());
  for (const [field, count] of [["division", 6], ["colour", 4], ["metal", 2], ["charge", 6]] as const) {
    expect(new Set(crests.map(crest => crest[field])).size).toBe(count);
  }
});

it("uses a fixed home crest and changes only the tincture of outpost walls", () => {
  const ids = ["qst_lantern", "qst_harbour"];
  for (const id of ids) expect(crestFor(id, "home")).toEqual({ division: "chevron", colour: "teal", metal: "or", charge: "flame" });
  const [first, second] = ["qst_forge", "qst_forges"].map(id => crestFor(id, "outpost"));
  expect(first).toEqual({ ...second, colour: first.colour });
  expect(first).toMatchObject({ division: "embattled", charge: "plain", metal: "argent" });
  expect(first.colour).not.toBe(second.colour);
});
