import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { buildLikeGitInstall, declaresInstalledDependencies, INSTALL_ARGS, stagePlugin } from "./git-install-build.mjs";

const scratch = mkdtempSync(join(tmpdir(), "git-install-build-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const repoWith = (files, ignore = "node_modules/\ndist/\n") => {
  const repo = mkdtempSync(join(scratch, "repo-"));
  execFileSync("git", ["init", "-q", repo]);
  writeFileSync(join(repo, ".gitignore"), ignore);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  return repo;
};

describe("declaresInstalledDependencies", () => {
  it("installs only when bb would: non-empty dependencies or peer dependencies", () => {
    assert.equal(declaresInstalledDependencies({}), false);
    assert.equal(declaresInstalledDependencies({ dependencies: {}, devDependencies: { a: "1" } }), false);
    assert.equal(declaresInstalledDependencies({ dependencies: { zod: "4.0.0" } }), true);
    assert.equal(declaresInstalledDependencies({ peerDependencies: { react: "19" } }), true);
  });

  it("installs when the manifest is malformed, as bb does", () => {
    assert.equal(declaresInstalledDependencies(null), true);
    assert.equal(declaresInstalledDependencies({ dependencies: "zod" }), true);
  });
});

describe("stagePlugin", () => {
  it("copies what a clone would hold, without ignored files or package manager settings", () => {
    const repo = repoWith({
      "plugins/demo/package.json": "{}",
      "plugins/demo/src/app.tsx": "export {};",
      "plugins/demo/.npmrc": "registry=https://example.com/",
      "plugins/demo/node_modules/@get-bb/plugin-sdk/index.js": "export {};",
      "plugins/demo/dist/app.js": "",
      "plugins/other/package.json": "{}",
    });
    execFileSync("git", ["-C", repo, "add", "-A"]);
    writeFileSync(join(repo, "plugins/demo/new.ts"), "export {};");
    const target = join(scratch, "staged-1");
    stagePlugin(repo, join(repo, "plugins/demo"), target);
    assert.equal(readFileSync(join(target, "src/app.tsx"), "utf8"), "export {};");
    assert.ok(existsSync(join(target, "new.ts")), "an untracked file that is not ignored is part of the change");
    assert.ok(!existsSync(join(target, ".npmrc")));
    assert.ok(!existsSync(join(target, "node_modules")));
    assert.ok(!existsSync(join(target, "dist")));
    assert.ok(!existsSync(join(target, "..", "other")));
  });
});

describe("buildLikeGitInstall", () => {
  const plugin = deps => {
    const repo = repoWith({ "plugins/demo/package.json": JSON.stringify({ name: "demo", ...deps }) });
    return { repo, pluginDir: join(repo, "plugins/demo") };
  };
  const recorder = results => {
    const calls = [];
    return { calls, run: (command, args) => { calls.push([command, ...args]); return results.shift() ?? { status: 0, output: "" }; } };
  };

  it("installs production dependencies with bb's flags, then builds", () => {
    const { repo, pluginDir } = plugin({ dependencies: { zod: "4.0.0" } });
    const { calls, run } = recorder([]);
    const result = buildLikeGitInstall({ repo, pluginDir, bb: "/opt/bb", run });
    assert.equal(result.ok, true);
    assert.deepEqual(calls[0].slice(0, 1 + INSTALL_ARGS.length), ["npm", ...INSTALL_ARGS]);
    assert.ok(INSTALL_ARGS.includes("--omit=dev"));
    assert.deepEqual(calls[1].slice(0, 3), ["/opt/bb", "plugin", "build"]);
    assert.equal(calls[0].at(-1), calls[1].at(-1), "both run on the staged copy");
    assert.ok(!existsSync(calls[1].at(-1)), "the staged copy is removed afterwards");
  });

  it("skips the install when there is nothing for bb to install", () => {
    const { repo, pluginDir } = plugin({ devDependencies: { "@get-bb/plugin-sdk": "0.6.0" } });
    const { calls, run } = recorder([]);
    buildLikeGitInstall({ repo, pluginDir, bb: "bb", run });
    assert.deepEqual(calls.map(call => call[0]), ["bb"]);
  });

  it("reports the step that failed with its output", () => {
    const { repo, pluginDir } = plugin({ dependencies: { zod: "4.0.0" } });
    const { run } = recorder([{ status: 0, output: "" }, { status: 1, output: 'Could not resolve "@get-bb/plugin-sdk"' }]);
    const result = buildLikeGitInstall({ repo, pluginDir, bb: "bb", run });
    assert.equal(result.ok, false);
    assert.equal(result.step, "bb plugin build");
    assert.match(result.output, /Could not resolve "@get-bb\/plugin-sdk"/);
  });
});
