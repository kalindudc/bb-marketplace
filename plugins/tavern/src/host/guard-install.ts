import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { absent, atomicWrite } from "../guard/grants-file.ts";
import type { PluginIdentity } from "../plugin-id.ts";

const marker = "// Managed by bb-plugin-tavern guard. Do not edit.";
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export function piAgentDir(env = process.env): string {
  const home = env.HOME || homedir();
  const configured = env.PI_CODING_AGENT_DIR?.trim();
  return configured ? resolve(home, configured.replace(/^~(?=\/|$)/, home)) : join(home, ".pi", "agent");
}

function status(path: string) {
  try { return lstatSync(path); } catch (error) { if (!absent(error)) throw error; }
}

export function ensureGuardInstalled(identity: PluginIdentity, artifact: string, agentDir = piAgentDir()): void {
  const extensions = join(agentDir, "extensions"), dir = join(extensions, identity.piShimFolder);
  for (const path of [agentDir, extensions, dir]) {
    const entry = status(path);
    if (entry && !entry.isDirectory()) throw new Error(`Tavern's Pi shim path is not an ordinary directory: ${path}`);
  }
  const shim = join(dir, "index.ts"), entry = status(shim);
  if (entry && (!entry.isFile() || !readFileSync(shim, "utf8").startsWith(marker + "\n"))) {
    throw new Error(`The Pi shim is not marked as Tavern-managed: ${shim}`);
  }
  const bytes = readFileSync(artifact), digest = hash(bytes);
  const source = `${marker}
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const TARGET = ${JSON.stringify(artifact)};
export default async function (pi) {
  if (!process.env[${JSON.stringify(identity.guardVariable)}]) return;
  try {
    if (createHash("sha256").update(readFileSync(TARGET)).digest("hex") !== ${JSON.stringify(digest)}) throw new Error("Guard artifact changed");
    const { tavernGuard } = await import(pathToFileURL(TARGET).href);
    tavernGuard(pi, ${JSON.stringify(identity)});
  } catch {
    pi.on("tool_call", () => ({ block: true, reason: "Tavern could not load the Pi guard. Ask your Keeper to repair it." }));
  }
}
`;
  if (entry && readFileSync(shim, "utf8") === source) return;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  atomicWrite(shim, source);
}
