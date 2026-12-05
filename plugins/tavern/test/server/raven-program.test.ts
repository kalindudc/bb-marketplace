import { chmodSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { inspectProgram, runProgram } from "../../src/server/ravens/program.ts";
import { ravenDefaults } from "../../src/server/ravens/settings.ts";

const root = () => {
  const path = mkdtempSync(join(realpathSync(tmpdir()), "raven-test-"));
  paths.push(path);
  return path;
};
const paths: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of paths.splice(0)) rmSync(path, { recursive: true });
});

it("fingerprints bytes and executable mode and refuses writable, linked and checkout paths", () => {
  const dir = root(), file = join(dir, "reader");
  writeFileSync(file, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const pin = inspectProgram(file, []);
  writeFileSync(file, "#!/bin/sh\nexit 1\n");
  expect(inspectProgram(file, []).sha256).not.toBe(pin.sha256);
  chmodSync(file, 0o755);
  expect(inspectProgram(file, []).mode).not.toBe(pin.mode);
  expect(() => inspectProgram(file, [dir])).toThrow(/checkout/);
  symlinkSync(file, join(dir, "link"));
  expect(() => inspectProgram(join(dir, "link"), [])).toThrow(/resolved/);
  chmodSync(file, 0o775);
  expect(() => inspectProgram(file, [])).toThrow(/writable/);
});

it("runs a literal path with a clean raven environment, bounded stderr, output and time", async () => {
  const dir = root(), file = join(dir, "reader; echo bad");
  vi.stubEnv("TAVERN_RAVEN_MYSTERY", "inherited");
  const run = (source: string, extra: Partial<typeof ravenDefaults> = {}) => {
    writeFileSync(file, `#!/bin/sh\n${source}\n`, { mode: 0o700 });
    return runProgram(file, { ...ravenDefaults, ...extra }, { env: { CURSOR: "wire" } });
  };
  expect(await run('printf "%s:%s" "$TAVERN_RAVEN_CURSOR" "$TAVERN_RAVEN_MYSTERY"')).toBe("wire:");
  await expect(run("printf 'bad\\033\\nlineeeee' >&2; exit 2", { stderrBytes: 9 })).rejects.toThrow("exit 2). bad line");
  await expect(run("printf '1234'", { outputBytes: 3 })).rejects.toThrow(/output limit/);
  await expect(run("sleep 5 & wait", { commandTimeoutMs: 30 })).rejects.toThrow(/timed out/);
});
