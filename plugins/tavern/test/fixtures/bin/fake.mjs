import { appendFileSync, closeSync, openSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const [, , binary, ...argv] = process.argv;
const program = basename(binary), cwd = process.cwd();
const { BB_THREAD_ID: threadId, FAKE_LOG: log, TAVERN_LAB_GUARD, TAVERN_SCOPE_FILE } = process.env;
const dir = TAVERN_LAB_GUARD || TAVERN_SCOPE_FILE;
const sameArgs = (args) => args.length === argv.length + 1 && basename(args[0]) === program
  && argv.every((arg, index) => args[index + 1] === arg);

try {
  if (!dir || !threadId || !log) throw new Error("Missing fixture context");
  const receipt = readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map(JSON.parse).at(-1);
  const shell = receipt?.match.shell;
  if (receipt?.decision !== "granted" || receipt.threadId !== threadId || !shell
    || shell.cwd !== cwd || !sameArgs(shell.argv)) throw new Error("No matching grant receipt");
  if (!/^[a-f0-9-]{36}$/.test(receipt.grantId)) throw new Error("Invalid grant id");
  const used = join(dir, "used", receipt.grantId);
  const grant = JSON.parse(readFileSync(`${used}.json`, "utf8"));
  if (grant.threadId !== threadId || grant.digest !== receipt.match.act.digest || grant.expiresAt <= Date.now()) throw new Error("The grant is not valid");
  closeSync(openSync(`${used}.fixture`, "wx", 0o600));
  appendFileSync(log, JSON.stringify({ program, argv, cwd, threadSet: Boolean(threadId) }) + "\n", { mode: 0o600 });
} catch (error) {
  console.error(`Tavern fixture refused ${program}: ${error.message}`);
  process.exitCode = 1;
}
