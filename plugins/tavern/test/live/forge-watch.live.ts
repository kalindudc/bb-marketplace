import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assertLabAbsent, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch({ sandboxed: true });
await assertLabAbsent(scratch);
const bin = join(scratch.root, "bin"), lab = stageLab(scratch.root);
const fixtures = join(liveDir, "../fixtures");
const paths: string[] = [];
try {
  for (const name of ["gh", "glab", "forgecli", "fake.mjs", "forge-watch.mjs", "timeline.json"]) {
    const target = join(bin, name);
    assert(!existsSync(target), `Scratch fixture already exists: ${name}`);
    copyFileSync(name === "timeline.json" ? join(fixtures, "forge-timeline.json") : join(fixtures, "bin", name), target);
    paths.push(target);
  }
  const script = join(bin, "fixture-forge-events");
  writeFileSync(script, `#!/bin/sh
if [ "$1" = --help ]; then
  printf '%s\n' 'tavern-forge-events: 1' 'tavern-forge-deploys: 1'
  exit 0
fi
exec forgecli
`, { flag: "wx", mode: 0o700 });
  paths.push(script);
  await scratch.bb("plugin", "install", lab, "--yes");
  const profile = { id: "example", kind: "command", program: "forgecli", sends: ["change reply"], events: script, deploys: script };
  await scratch.bb("tavern-lab", "settings", "set", "forgeProfiles=" + JSON.stringify([profile]));
  const readLog = join(bin, "reads.jsonl");
  paths.push(readLog);
  for (const [forge, url, expected] of [
    ["github", "https://github.com/team/app/pull/42", ["review:approved", "thread:resolved", "check:all-green", "queue:queued"]],
    ["gitlab", "https://gitlab.com/team/app/-/merge_requests/42", ["review:approved", "thread:resolved", "check:first-failure", "queue:queued"]],
    ["example", "https://forge.example/team/app/changes/42", ["review:approved", "state:open"]],
  ] as const) {
    const page = JSON.parse(await scratch.bb("tavern-lab", "forges", "watch", forge, url));
    assert(page.cursor && page.events.every((row: { v: number; change: string }) => row.v === 1 && row.change === url));
    const events = page.events.map((row: { kind: string; state: string }) => `${row.kind}:${row.state}`);
    for (const observation of expected) assert(events.includes(observation), `${forge} omitted ${observation}`);
    const deploys = JSON.parse(await scratch.bb("tavern-lab", "forges", "deploys", forge, url));
    assert.equal(deploys.events[0]?.state, "success");
    console.log(`${forge}: ${expected.join(", ")}; deployment success.`);
  }
  const reads = readFileSync(readLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert(reads.length > 0 && reads.every(call => !call.argv.includes("-X") && !call.argv.join(" ").includes("mutation")));
  console.log(`Observed ${reads.length} fake-forge read receipts and no writes.`);
} finally {
  try { await removeLab(scratch, lab); }
  finally { for (const path of paths) if (existsSync(path)) unlinkSync(path); }
}
