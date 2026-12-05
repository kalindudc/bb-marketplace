import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { forgeCheckLabel } from "../../src/server/forges/state.ts";
import { TAVERN } from "../../src/plugin-id.ts";

const a = "a".repeat(40), b = "b".repeat(40);
it("reports a matched check, a changed head, or no check without granting anything", () => {
  expect(forgeCheckLabel(a, [a])).toBe("Current head checked.");
  expect(forgeCheckLabel(b, [a])).toBe("Head changed since the recorded check.");
  expect(forgeCheckLabel(a, [])).toBe("Current head not checked.");
  expect(forgeCheckLabel(undefined, [a])).toBe("Current forge head could not be read.");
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
