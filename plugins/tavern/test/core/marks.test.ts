import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CLASS_ICON, CONCEPT_ICONS, ENAMEL, STATE_MARK } from "../../src/core/marks.ts";
import { WORKER_JOBS } from "../../src/core/jobs.ts";

it("has one matching SVG per class and concept, with identity and state colors kept separate", () => {
  expect(Object.keys(CLASS_ICON).sort()).toEqual(["home-keeper", "keeper", ...WORKER_JOBS].sort());
  const entries = Object.values(CLASS_ICON);
  expect(new Set(entries.map(({ icon }) => icon)).size).toBe(6);
  expect(new Set(entries.map(({ color }) => color))).toEqual(new Set(["blue", "iron", "teal", "plum", "violet"]));
  const identityColors = new Set<string>(entries.map(({ color }) => color));
  expect(Object.values(STATE_MARK).every(({ color }) => !identityColors.has(color))).toBe(true);
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const manifest = JSON.parse(read("package.json")).bb.branding.experimental_icons;
  for (const icon of [...entries.map(entry => entry.icon), ...CONCEPT_ICONS]) {
    const { shape, cutout, light, detail, fitting, accent } = ENAMEL[icon];
    expect(manifest[icon]).toBe(`./icons/${icon}.svg`);
    const paths = [...read(manifest[icon]).matchAll(/<path[^>]*\sd="([^"]+)"/g)].map(match => match[1]);
    expect(paths).toEqual([shape + (cutout ?? ""), ...(light ? [light] : []), ...(detail ? [detail] : []), ...(fitting ? [fitting] : []),
      ...(accent ? [accent.d] : []), shape]);
  }
});

it("cuts each worker's charge through a plate of its own, never the Keeper's shield", () => {
  const plates = WORKER_JOBS.map(job => ENAMEL[job].shape);
  expect(new Set([...plates, ENAMEL.keeper.shape]).size).toBe(WORKER_JOBS.length + 1);
  for (const job of WORKER_JOBS) {
    const { cutout, accent, detail } = ENAMEL[job];
    expect(cutout, job).toMatch(/^M/);
    expect(accent ?? detail, job).toBeUndefined();
  }
});
