import { expect, it } from "vitest";
import { KEEPER_NAMES, WORKER_NAMES, pickKeeperName, pickWorkerName } from "../../src/core/names.ts";

it("uses large, disjoint pools of neutral word names without Tavern or shell terms", () => {
  expect(KEEPER_NAMES.length).toBeGreaterThanOrEqual(36);
  expect(WORKER_NAMES.length).toBeGreaterThanOrEqual(120);
  const names = [...KEEPER_NAMES, ...WORKER_NAMES];
  expect(new Set(names.map(name => name.toLowerCase())).size).toBe(names.length);
  const excluded = new Set(("keeper ranger smith warden wanderer home quest raven outpost held paused blocked ask " +
    "grep make find sort cat awk bash chmod chown clear date diff echo env exec git head help history " +
    "jobs kill less more nice open paste ping print pwd read reset set sleep tail tar test time trap " +
    "true false type uname wait which who xargs").split(" "));
  for (const name of names) {
    expect(name).toMatch(/^[A-Z][a-z]{2,7}$/);
    expect(excluded.has(name.toLowerCase())).toBe(false);
    expect(names.some(other => other.startsWith(name + " ") && /^\d/.test(other.slice(name.length + 1)))).toBe(false);
  }
});

const workerPool = { names: WORKER_NAMES };
const keeperPool = { names: KEEPER_NAMES };

it("chooses only unused worker names before using the first available numbered name", () => {
  const [first, second] = WORKER_NAMES;
  expect(pickWorkerName([first.toLowerCase()], workerPool, () => 0)).toBe(second);
  expect(pickWorkerName(WORKER_NAMES.slice(0, -1), workerPool, () => 0)).toBe(WORKER_NAMES.at(-1));
  expect(pickWorkerName(WORKER_NAMES, workerPool, () => 0)).toBe(`${first} 2`);
  expect(pickWorkerName([...WORKER_NAMES, `${first.toLowerCase()} 2`], workerPool, () => 0)).toBe(`${second} 2`);
});

it("prefers never-used Keeper names, then the least recently retired eligible name", () => {
  const [first, second, recent, , live] = KEEPER_NAMES;
  const used = KEEPER_NAMES.map((name, index) => ({
    name,
    questId: index === 3 ? "qst_here" : "qst_other",
    retiredAt: [20, 20, 30, 10][index] ?? null,
  }));
  expect(pickKeeperName(used.slice(0, -1), "qst_here", keeperPool, () => 0)).toBe(KEEPER_NAMES.at(-1));
  expect(pickKeeperName(used, "qst_here", keeperPool, () => 0)).toBe(first);
  expect(pickKeeperName(used, "qst_here", keeperPool, () => .999)).toBe(second);
  expect(pickKeeperName([...used, { name: first.toLowerCase(), questId: "qst_other", retiredAt: 40 }], "qst_here", keeperPool, () => 0))
    .toBe(second);
  expect(pickKeeperName([...used, { name: first.toLowerCase(), questId: "qst_other", retiredAt: null }], "qst_here", keeperPool, () => 0))
    .toBe(second);
  expect(pickKeeperName(used.map(row => row.name === recent || row.name === live ? row : { ...row, questId: "qst_here" }),
    "qst_here", keeperPool, () => 0)).toBe(recent);
  expect(pickKeeperName(used.map(row => ({ ...row, questId: "qst_here" })), "qst_here", keeperPool, () => 0)).toBe(`${first} 2`);
});

it("uses the injected random draw among preferred unused names", () => {
  expect(pickKeeperName([], null, keeperPool, () => 0)).toBe(KEEPER_NAMES[0]);
  expect(pickKeeperName([], null, keeperPool, () => .999)).toBe(KEEPER_NAMES.at(-1));
  expect(pickWorkerName([], workerPool, () => 0)).toBe(WORKER_NAMES[0]);
  expect(pickWorkerName([], workerPool, () => .999)).toBe(WORKER_NAMES.at(-1));
});
