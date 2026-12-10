import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { defaultSettings } from "../../src/core/settings.ts";
import { createCompletionEvidence } from "../../src/server/completion-evidence.ts";
import { createQuest } from "../../src/store/quests.ts";
import { forgeCheckLabel } from "../../src/server/forges/state.ts";
import { TAVERN } from "../../src/plugin-id.ts";

const a = "a".repeat(40), b = "b".repeat(40);
it("reports a matched check, a changed head, or no check without granting anything", () => {
  expect(forgeCheckLabel(a, [a])).toEqual({ state: "checked", sha: a.slice(0, 6) });
  expect(forgeCheckLabel(b, [a])).toEqual({ state: "changed" });
  expect(forgeCheckLabel(a, [])).toEqual({ state: "unchecked" });
  expect(forgeCheckLabel(undefined, [a])).toEqual({ state: "unavailable" });
});

it("uses the live forge head for a close review and the last observation if it cannot refresh", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    const { questId } = createQuest(db, { kind: "quest", title: "Report", mandate: "Check the report",
      keeper: { name: "Fern", threadId: "thr_maker" } }, 0);
    const url = "https://forge.example/org/repo/changes/42";
    db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, state, forge, url, checkout, updated_at)
      VALUES (?, 'report', 'pr', 'Report', 'Report', 'in-review', 'custom', ?, '/fixture/repo', 0)`).run(questId, url);
    db.prepare(`INSERT INTO forge_events (quest_id, item, event_id, kind, observed_at, at, actor, summary, text, woke, change_head)
      VALUES (?, 'report', 'first', 'state-open', 1, 1, '', '', '', 0, ?)`).run(questId, a);
    let offline = false;
    const refresh = createCompletionEvidence(bb, db, defaultSettings, { async state(forge, query) {
      expect(forge).toBe("custom");
      expect(query).toEqual({ selector: url, cwd: "/fixture/repo" });
      if (offline) throw new Error("Forge not reachable");
      return { state: "open", head: b };
    } });
    const checked = [{ id: "check", text: "The report is checked", backing: {
      kind: "verdict" as const, id: "proof", maker: "thr_maker", checker: "Juniper", commit: a, family: "gpt", sameFamily: true,
    } }];
    expect(await refresh(questId, checked)).toEqual(checked);
    expect(await refresh(questId, checked, true)).toMatchObject([{ backing: { currentHead: b } }]);
    offline = true;
    expect(await refresh(questId, checked, true)).toEqual(checked);
  } finally { await harness.lifecycle.dispose(); }
});

it("reads state through a pinned program and refuses a changed program", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tavern-forge-state-")));
  const script = join(root, "state");
  writeFileSync(script, `#!/bin/sh
[ "$1" != --help ] || exit 0
[ "$FORGE_PR_NUMBER" = 42 ] || exit 64
[ "$FORGE_URL" = https://forge.example/org/repo/changes/42 ] || exit 65
printf '%s\\n' 'open ${a}'
`, { mode: 0o700 });
  const host = createFakePluginHost({ pluginId: TAVERN.pluginId });
  host.harness.sdk.stub("projects.list", async () => []);
  host.harness.sdk.stub("environments.list", async () => []);
  try {
    registerTavern(host.bb, TAVERN);
    const profile = { id: "custom", kind: "command", program: "forgecli", merges: ["merge"],
      remotes: ["forge.example/*"], state: script };
    const set = await host.harness.behavior.runCli(["settings", "set", "forgeProfiles=" + JSON.stringify([profile])]);
    expect(set.exitCode).toBe(0);
    const read = () => host.harness.behavior.runCli(["forges", "check", "custom", "https://forge.example/org/repo/changes/42"]);
    expect(JSON.parse((await read()).stdout!)).toMatchObject({ state: "open", head: a });
    writeFileSync(script, "#!/bin/sh\nexit 66\n");
    const changed = await read();
    expect(changed.exitCode).not.toBe(0);
    expect(changed.stderr).toContain("changed since it was pinned");
  } finally {
    await host.harness.lifecycle.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
