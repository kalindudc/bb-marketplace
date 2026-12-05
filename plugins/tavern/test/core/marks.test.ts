import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CLASS_ICON, CONCEPT_ICONS, PATHS, STATE_MARK } from "../../src/core/marks.ts";
import { WORKER_JOBS } from "../../src/core/jobs.ts";

it("has one matching SVG per class and concept, with identity and state colors kept separate", () => {
  expect(Object.keys(CLASS_ICON).sort()).toEqual(["home-keeper", "keeper", ...WORKER_JOBS].sort());
  const entries = Object.values(CLASS_ICON);
  expect(new Set(entries.map(({ icon }) => icon)).size).toBe(6);
  expect(entries.every(({ color }) => ["ink", "teal", "plum"].includes(color))).toBe(true);
  const identityColors = new Set<string>(entries.map(({ color }) => color));
  expect(Object.values(STATE_MARK).every(({ color }) => !identityColors.has(color))).toBe(true);
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const manifest = JSON.parse(read("package.json")).bb.branding.experimental_icons;
  for (const icon of [...entries.map(entry => entry.icon), ...CONCEPT_ICONS]) {
    expect(manifest[icon]).toBe(`./icons/${icon}.svg`);
    expect(PATHS[icon].map(({ d }) => d)).toEqual([...read(manifest[icon]).matchAll(/<path[^>]*\sd="([^"]+)"/g)].map(match => match[1]));
  }
});
