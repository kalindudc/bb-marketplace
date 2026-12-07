import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { cleanRavenText } from "../../core/raven.ts";
import { withinBytes } from "../../core/text.ts";
import type { RavenLimits } from "./settings.ts";

const under = (path: string, root: string) => {
  const rel = relative(root, path);
  return rel === "" || !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
};
const missing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
export async function programRoots(bb: BbPluginApi) {
  const [projects, environments] = await Promise.all([bb.sdk.projects.list(), bb.sdk.environments.list()]);
  return [join(bb.server.experimental_dataDir, "thread-storage"), join(bb.server.experimental_dataDir, "plugins"),
    ...projects.flatMap(project => project.sources.map(source => source.path)),
    ...environments.flatMap(environment => environment.path ? [environment.path] : [])];
}

function operatorScriptRoots(blockedRoots: readonly string[]) {
  return [...blockedRoots, join(homedir(), ".bb", "thread-storage")].flatMap(root => {
    try { return [resolve(root), realpathSync(root)]; }
    catch (error) { if (missing(error)) return [resolve(root)]; throw error; }
  });
}
function operatorScript(path: string, roots: readonly string[]) {
  if (!isAbsolute(path) || /[\r\n\0]/.test(path)) throw new Error("Use one absolute executable path, without shell arguments.");
  let script: string;
  try { script = realpathSync(path); }
  catch (error) { throw new Error(missing(error) ? "Script does not exist." : "The script could not be inspected as an executable file."); }
  if (roots.some(root => under(path, root) || under(script, root))) throw new Error("Move the script outside agent checkouts and thread storage.");
  if (script !== path) throw new Error("Use the resolved executable path, not a symlink.");
  try {
    if (statSync(script).isFile()) {
      accessSync(script, constants.X_OK);
      return script;
    }
  } catch { throw new Error("The script could not be inspected as an executable file."); }
  throw new Error("The script is not a regular file.");
}

export function inspectProgram(path: string, blockedRoots: readonly string[]) {
  operatorScript(path, operatorScriptRoots(blockedRoots));
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    if (!before.isFile()) throw new Error("A pinned command must be a regular executable file.");
    if (before.mode & 0o022) throw new Error("A pinned command cannot be group- or world-writable.");
    const hash = createHash("sha256"), chunk = Buffer.alloc(64 * 1024);
    for (let n; (n = readSync(fd, chunk)) > 0;) hash.update(chunk.subarray(0, n));
    const matches = (after: Stats) => before.dev === after.dev && before.ino === after.ino && before.mode === after.mode &&
      before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
    if (!matches(fstatSync(fd)) || !matches(statSync(path))) throw new Error("The pinned command changed during inspection.");
    return { sha256: hash.digest("hex"), mode: before.mode & 0o7777 };
  } finally { closeSync(fd); }
}

export type Fingerprint = ReturnType<typeof inspectProgram>;
export const sameFingerprint = (a: Fingerprint, b: Fingerprint) => a.sha256 === b.sha256 && a.mode === b.mode;

export type ReviewedPins = ReadonlyMap<string, Fingerprint>;

export function inspectReviewedProgram(path: string, blocked: readonly string[], reviewed?: ReviewedPins) {
  const current = inspectProgram(path, blocked);
  if (reviewed) {
    const expected = reviewed.get(path);
    if (!expected || !sameFingerprint(expected, current)) throw new Error("The executable changed after review.");
  }
  return current;
}

export class ProgramUnconfirmed extends Error {}

type Run = { env?: Record<string, string>; text?: string; help?: boolean; signal?: AbortSignal;
  namespace?: "TAVERN_RAVEN_" | "FORGE_" | "PROBE_" | "NOTES_"; cwd?: string };
export function runProgram(path: string, { commandTimeoutMs, outputBytes, stderrBytes }: Pick<RavenLimits, "commandTimeoutMs" | "outputBytes" | "stderrBytes">,
  { env: wire = {}, text, help, signal, namespace = "TAVERN_RAVEN_", cwd = homedir() }: Run = {}) {
  signal?.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    const detached = process.platform !== "win32";
    const probe = namespace === "PROBE_";
    const label = probe ? "Probe" : namespace === "FORGE_" ? "Forge" : namespace === "NOTES_" ? "Notes" : "Raven";
    const env = probe ? { PATH: "/usr/bin:/bin", LANG: "C" }
      : Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith(namespace)));
    for (const [key, value] of Object.entries(wire)) env[namespace + key] = value;
    const child = spawn(path, help ? ["--help"] : [], { cwd, env, detached, shell: false, stdio: ["pipe", "pipe", "pipe"] });
    const chunks: Buffer[] = [], errors: Buffer[] = [];
    let bytes = 0, errorBytes = 0;
    let stdinFailed = false;
    let done = false;
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) {
        if (child.pid !== undefined) {
          try { if (detached) process.kill(-child.pid, "SIGKILL"); else child.kill("SIGKILL"); }
          catch (killError) {
            const code = (killError as NodeJS.ErrnoException).code;
            if (code === "EPERM") child.kill("SIGKILL");
            else if (code !== "ESRCH") {
              error = new ProgramUnconfirmed(`${error.message} Could not stop the ${label.toLowerCase()} process group (${code ?? "unknown error"}).`);
            }
          }
        }
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        reject(error);
      } else resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const abort = () => finish(new ProgramUnconfirmed(`${label} command cancelled.`));
    const timer = setTimeout(() => finish(new ProgramUnconfirmed(`${label} command timed out. (limit ${commandTimeoutMs} ms)`)), commandTimeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", () => finish(new Error(`${label} executable could not start.`)));
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > outputBytes) finish(new ProgramUnconfirmed(`${label} command exceeded its output limit. (limit ${outputBytes} bytes)`));
      else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (errorBytes >= stderrBytes) return;
      const kept = chunk.subarray(0, stderrBytes - errorBytes);
      errors.push(kept);
      errorBytes += kept.length;
    });
    child.stdin.on("error", () => { stdinFailed = text !== undefined; });
    child.on("close", code => {
      if (code === 0) { finish(stdinFailed ? new ProgramUnconfirmed(`${label} command did not read its input.`) : undefined); return; }
      const snippet = withinBytes(cleanRavenText(Buffer.concat(errors).toString("utf8")).replace(/\s+/g, " ").trim(), stderrBytes);
      const Failure = code === null ? ProgramUnconfirmed : Error;
      finish(new Failure(`${label} command failed (${code === null ? "no exit code" : `exit ${code}`}).${snippet ? ` ${snippet}` : ""}`));
    });
    child.stdin.end(text);
  });
}
