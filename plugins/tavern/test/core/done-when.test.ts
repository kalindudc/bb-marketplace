import { expect, it } from "vitest";
import { doneWhenFromGoal } from "../../src/core/done-when.ts";

it("takes each bullet under a Done when heading", () => {
  expect(doneWhenFromGoal("Relay Slack threads with retries.\n\nDone when:\n- it runs 24 h with under 0.1% dropped sends\n* the runbook is merged\n\nNotes: none"))
    .toEqual(["it runs 24 h with under 0.1% dropped sends", "the runbook is merged"]);
  expect(doneWhenFromGoal("Ship it.\n## Done when\n1. tests pass\n2) docs updated")).toEqual(["tests pass", "docs updated"]);
});

it("takes the inline text after the heading, on its own line or after a sentence", () => {
  expect(doneWhenFromGoal("Move the config to v2. Done when: production serves v2 and v1 is removed."))
    .toEqual(["production serves v2 and v1 is removed."]);
  expect(doneWhenFromGoal("Fix the build.\nDone when the nightly run is green\nand stays green for a week"))
    .toEqual(["the nightly run is green and stays green for a week"]);
  expect(doneWhenFromGoal("Write docs.\nDONE WHEN:\nthe guide is published")).toEqual(["the guide is published"]);
});

it("keeps an inline item and the bullets that follow it", () => {
  expect(doneWhenFromGoal("Done when: these hold\n- one\n- two")).toEqual(["these hold", "one", "two"]);
});

it("finds nothing without a heading, mid-sentence without a colon, or under an empty heading", () => {
  expect(doneWhenFromGoal("Relay Slack threads into bb with retries.")).toEqual([]);
  expect(doneWhenFromGoal("Tell me what done when means here.")).toEqual([]);
  expect(doneWhenFromGoal("Ship it. Done when you can.")).toEqual([]);
  expect(doneWhenFromGoal("Ship it.\nDone when:\n\nLater text")).toEqual([]);
});

it("drops repeated items", () => {
  expect(doneWhenFromGoal("Done when:\n- tests pass\n- tests pass")).toEqual(["tests pass"]);
});
