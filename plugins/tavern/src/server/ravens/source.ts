import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { operatorScript, operatorScriptRoots } from "../../host/operator-script";
import { ravenRead } from "../../shared/raven";
import { limitMessage, ravenCommandLimits, type RavenCommandLimits } from "../../shared/limits";
import { utf8Limit } from "../instructions";

const defaults = ravenCommandLimits.parse({});
export const vettedRavenProgram = (path: string, blockedRoots: string[], resolvedOnly = false) => operatorScript(path, operatorScriptRoots(blockedRoots), resolvedOnly);

type Run = { cursor?: string; id?: string; text?: string; limits?: Partial<RavenCommandLimits>; signal?: AbortSignal };
export function runRavenCommand(path: string, args: string[], { cursor, id, text, limits, signal }: Run = {}) {
  signal?.throwIfAborted();
  const { commandTimeoutMs, outputBytes, stderrBytes, cursorBytes } = { ...defaults, ...limits };
  if (cursor !== undefined) checkCursor(cursor, cursorBytes);
  return new Promise<string>((resolve, reject) => {
    const detached = process.platform !== "win32";
    const env = { ...process.env };
    delete env.TAVERN_RAVEN_ID;
    delete env.TAVERN_RAVEN_CURSOR;
    if (cursor !== undefined) env.TAVERN_RAVEN_CURSOR = cursor;
    if (id !== undefined) env.TAVERN_RAVEN_ID = id;
    const child = spawn(path, args, { cwd: homedir(), env, detached, shell: false, stdio: ["pipe", "pipe", "pipe"] });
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
          catch (killError) { if ((killError as NodeJS.ErrnoException).code !== "ESRCH") { reject(killError); return; } }
        }
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        reject(error);
      } else resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const abort = () => finish(new Error("Raven command cancelled."));
    const timer = setTimeout(() => finish(new Error(`Raven command timed out. ${limitMessage("limits.ravens.commandTimeoutMs", commandTimeoutMs)}`)), commandTimeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", () => finish(new Error("Raven executable could not start.")));
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > outputBytes) finish(new Error(`Raven command exceeded its output limit. ${limitMessage("limits.ravens.outputBytes", outputBytes)}`));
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
      if (code === 0) { finish(stdinFailed ? new Error("Raven command did not read the reply.") : undefined); return; }
      const snippet = cleanRavenDiagnostic(Buffer.concat(errors).toString("utf8"), stderrBytes);
      finish(new Error(`Raven command failed (${code === null ? "no exit code" : `exit ${code}`}).${snippet ? ` ${snippet}` : ""}`));
    });
    child.stdin.end(text);
  });
}

export function cleanRavenDiagnostic(text: string, bytes: number) {
  return utf8Limit(text.replace(/[\r\n\u0085\u2028\u2029]+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim(), bytes);
}
function checkCursor(cursor: string, bytes: number) {
  if (Buffer.byteLength(cursor) > bytes)
    throw new Error(`The raven cursor exceeds ${bytes} bytes. ${limitMessage("limits.ravens.cursorBytes", bytes)}`);
  if (cursor.includes("\0")) throw new Error("The raven cursor contains a null character.");
}
export function validateRavenRead(json: unknown, { itemsPerRead, cursorBytes, linkChars }: RavenCommandLimits) {
  if (json && typeof json === "object" && "items" in json && Array.isArray(json.items) && json.items.length > itemsPerRead)
    throw new Error(`The raven reader returned ${json.items.length} items; the limit is ${itemsPerRead}. The cursor did not advance. ${limitMessage("limits.ravens.itemsPerRead", itemsPerRead)}`);
  const result = ravenRead.safeParse(json);
  if (!result.success) throw new Error("Raven reader output does not match the source contract.");
  checkCursor(result.data.cursor, cursorBytes);
  for (const item of result.data.items) {
    if (item.link.length > linkChars || item.links.some(link => link.length > linkChars))
      throw new Error(`The raven reader returned an oversized link. ${limitMessage("limits.ravens.linkChars", linkChars)}`);
  }
  return result.data;
}
export async function readRavens(path: string, cursor: string, signal?: AbortSignal, limits = defaults) {
  const stdout = await runRavenCommand(path, [], { cursor, signal, limits });
  let json: unknown;
  try { json = JSON.parse(stdout); }
  catch { throw new Error("Raven reader did not return JSON."); }
  return validateRavenRead(json, limits);
}
