import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { mkdtempSync, rmdirSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

assert(process.argv.includes("--operator-confirmed"), "Get the operator's yes before involving their chat inbox.");
const plugin = "tavern";
const { BB_THREAD_ID: _thread, ...env } = process.env;
const bb = (...args: string[]) => execFileSync("bb", args, { env, encoding: "utf8", timeout: 20_000 }).trim();
const state = () => JSON.parse(bb(plugin, "ravens", "--json"));
const ready = state();
assert(ready.enabled && !ready.paused && ready.lastGoodRead && !ready.lastError, "Start the scratch-project home and check the pinned reader first.");
const rl = createInterface({ input: process.stdin, output: process.stdout });
async function confirm(message: string) {
  assert.equal((await rl.question(message + " Type yes to record the observation: ")).trim(), "yes");
}
try {
  await confirm("Type a raven for a small change in the scratch project in your own inbox. Check the eyes acknowledgement, a new quest, and one reply in the same thread with the raven header.");
  console.log(bb(plugin, "asks"));
  await confirm("Have the scratch Keeper open a plain ask. Check that one numbered message arrives. Answer its current handle and verify the Keeper followed your choice and the card says answered from Slack.");
  await confirm("Have the scratch Keeper revise another ask. Verify the old handle was refused, the new one worked, and the earlier decision stayed unchanged.");
  const dir = mkdtempSync(join(tmpdir(), "tavern-raven-verification-"));
  const input = join(dir, "input.json");
  writeFileSync(input, JSON.stringify({ text: "Set this scratch verification raven aside with a reason." }), { mode: 0o600 });
  try { console.log(bb("plugin", "rpc", "call", plugin, "raven.send", "--input-file", input, "--json")); }
  finally { unlinkSync(input); rmdirSync(dir); }
  await confirm("Check the home Keeper set that raven aside in its ledger. Archive the scratch project threads.");
} finally { rl.close(); }
