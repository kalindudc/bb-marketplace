import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createForgeService } from "../../src/server/forges/state.ts";
import { defaultSettings, type Settings } from "../../src/core/settings.ts";
import { recordDeployment } from "../../src/store/deploys.ts";
import { openDatabase } from "../../src/store/db.ts";

it("pins the v1 handshake, drops a malformed event, and fails closed after a script change", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tavern-forge-watch-")));
  const script = join(root, "events");
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId });
  host.harness.sdk.stub("projects.list", async () => []);
  host.harness.sdk.stub("environments.list", async () => []);
  const change = "https://forge.example/team/app/changes/42";
  const row = { v: 1, id: "r1", change, at: "2026-11-10T10:00:00Z", kind: "review", actor: "reviewer", state: "approved" };
  const write = (header: string, tail = "") => writeFileSync(script, `#!/bin/sh
[ "$1" != --help ] || { echo '${header}'; exit 0; }
[ "$FORGE_CONTRACT" = 1 ] || exit 63
IFS= read -r line || exit 64
[ "$line" = '{"url":"${change}"}' ] || exit 65
printf '%s\\n' 'garbage' '${JSON.stringify(row)}' ${tail}
`, { mode: 0o700 });
  try {
    registerTavern(host.bb, TAVERN);
    const cli = (...args: string[]) => host.harness.behavior.runCli(args);
    const set = () => cli("settings", "set", "forgeProfiles=" + JSON.stringify([
      { id: "example", program: "forgecli", kind: "command", sends: ["change reply"], events: script },
    ]));
    const read = () => cli("forges", "watch", "example", change);
    write("tavern-forge-events: 2");
    expect((await set()).stderr).toContain("tavern-forge-events: 1");
    write("tavern-forge-events: 1");
    expect((await set()).exitCode).toBe(0);
    expect((await read()).stderr).toContain("cursor");
    write("tavern-forge-events: 1", "'{\"v\":1,\"cursor\":\"next\"}'");
    expect((await read()).stderr).toContain("changed since it was pinned");
    expect((await set()).exitCode).toBe(0);
    expect(JSON.parse((await read()).stdout!)).toMatchObject({ events: [row], cursor: "next" });
    expect((await cli("settings", "set", "ravenOutputBytes=100")).exitCode).toBe(0);
    expect((await read()).stderr).toContain("exceeded its output limit");
  } finally {
    await host.harness.lifecycle.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

it("batches 50 GitHub changes in one repository call and reads GitLab and command facts and deploys", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tavern-forge-batch-")));
  const bin = join(import.meta.dirname, "../fixtures/bin");
  copyFileSync(join(bin, "../forge-timeline.json"), join(root, "timeline.json"));
  const log = join(root, "reads.jsonl");
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  vi.stubEnv("TAVERN_FORGE_FIXTURE_DIR", root);
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId });
  host.harness.sdk.stub("projects.list", async () => []);
  host.harness.sdk.stub("environments.list", async () => []);
  try {
    const db = openDatabase(host.bb.storage);
    const service = createForgeService(host.bb, db);
    const script = join(root, "forge-event-script");
    writeFileSync(script, `#!/bin/sh
if [ "$1" = --help ]; then
  printf '%s\\n' 'tavern-forge-events: 1' 'tavern-forge-deploys: 1'
  exit 0
fi
exec forgecli
`, { mode: 0o700 });
    const current: Settings = { ...defaultSettings(), forgeProfiles: [
      { kind: "command", id: "example", program: "forgecli", sends: ["change reply"], events: script, deploys: script },
    ] };
    const settings = () => current;
    (await service.prepare([{ key: "forgeProfiles", before: [], after: current.forgeProfiles }], current))!();
    const github = "https://github.com/team/app/pull/42", gitlab = "https://gitlab.com/team/app/-/merge_requests/42";
    const changes = Array.from({ length: 50 }, (_, i) => ({ url: `https://github.com/team/app/pull/${i + 1}` }));
    const page = await service.watch("github", root, changes, undefined, settings);
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    expect(new Set(page.events.map(event => event.change)).size).toBe(50);
    expect(page.events.filter(event => event.change === github)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "review", state: "approved" }), expect.objectContaining({ kind: "thread", state: "resolved" }),
      expect.objectContaining({ kind: "comment", thread: "t1", comment: "17" }), expect.objectContaining({ kind: "check", state: "all-green" }),
      expect.objectContaining({ kind: "merge-state", decision: "approved" }), expect.objectContaining({ kind: "queue", state: "queued" }),
    ]));
    expect(await service.watch("github", root, changes, page.cursor, settings)).toEqual(page);
    const gl = await service.watch("gitlab", root, [{ url: gitlab }], undefined, settings);
    expect(gl.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "review", state: "approved" }), expect.objectContaining({ kind: "thread", state: "resolved" }),
      expect.objectContaining({ kind: "check", state: "first-failure" }), expect.objectContaining({ kind: "queue", state: "queued" }),
    ]));
    const repository = "https://github.com/team/app", sha = "a".repeat(40);
    const commits = [{ repository, sha, change: github }];
    const poll = { beforeCall: vi.fn(), rateLimited: vi.fn(), oldestMerge: Date.parse("2026-11-10T10:00:00Z") };
    const first = await service.deploys("github", root, commits, undefined, settings, undefined, poll);
    expect(poll.beforeCall).toHaveBeenCalledTimes(2);
    expect(first.events).toEqual([expect.objectContaining({ state: "success", sourceId: 1 })]);
    for (const event of first.events) recordDeployment(db, "github", repository, event);
    poll.beforeCall.mockClear();
    const reopened = createForgeService(host.bb, db);
    expect(await reopened.deploys("github", root, commits, undefined, settings, undefined, poll)).toEqual(first);
    expect(poll.beforeCall).toHaveBeenCalledOnce();

    for (const [forge, repository, change] of [["github", "https://github.com/team/app", github],
      ["gitlab", "https://gitlab.com/team/app", gitlab], ["example", "https://forge.example/team/app", "https://forge.example/team/app/changes/42"]]) {
      expect(await service.find(forge, { cwd: root, repository, head: "work/topic" }, settings)).toBe(change);
      expect((await service.deploys(forge, root, [{ repository, sha: "a".repeat(40), change }], undefined, settings)).events)
        .toEqual([expect.objectContaining({ state: "success", environment: "preview" })]);
    }
  } finally {
    vi.unstubAllEnvs();
    await host.harness.lifecycle.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
