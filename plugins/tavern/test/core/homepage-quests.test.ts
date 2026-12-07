import { expect, it } from "vitest";
import { homepageQuests } from "../../src/core/homepage-quests.ts";
import type { NeedsView, SurfaceStanding } from "../../src/core/surfaces-rpc.ts";

it("keeps active quests and outposts, with the oldest open ask before alphabetical order", () => {
  const row = (id: string, state: SurfaceStanding["state"], kind: SurfaceStanding["quest"]["kind"] = "quest", closed = false) => ({
    quest: { questId: id, title: id, kind }, state, closed, openAsks: Number(state === "Needs you"),
  }) as SurfaceStanding;
  const ask = (questId: string, id: string, createdAt: number) =>
    ({ kind: "ask", item: { questId, id, createdAt, question: "Which reading?" } }) as NeedsView["queue"][number];
  const view: Pick<NeedsView, "standings" | "queue"> = {
    standings: [
      row("a", "Needs you"), row("y", "Idle", "outpost"), row("z", "Needs you", "outpost"),
      row("b", "Blocked"), row("p", "Paused"), row("t", "On track"),
      row("home", "On track", "home"), row("closed", "Done", "quest", true), row("gone", "Keeper archived"),
    ],
    queue: [ask("a", "later", 4), ask("z", "oldest", 2), ask("z", "younger", 3)],
  };
  const { total, rows } = homepageQuests(view);
  expect(total).toBe(6);
  expect(rows.map(({ quest }) => quest.questId)).toEqual(["z", "a", "b", "p", "t"]);
  expect(rows[0].ask).toMatchObject({ id: "oldest", question: "Which reading?" });
  expect(homepageQuests({ standings: [], queue: [] })).toEqual({ total: 0, rows: [] });
});
