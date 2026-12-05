import { appendFileSync, closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const [, , binary, ...argv] = process.argv;
const program = basename(binary), cwd = process.cwd();
const { BB_THREAD_ID: threadId, FAKE_LOG: log, TAVERN_LAB_GUARD, TAVERN_SCOPE_FILE } = process.env;
const dir = TAVERN_LAB_GUARD || TAVERN_SCOPE_FILE;
const sameArgs = (args) => args.length === argv.length + 1 && basename(args[0]) === program
  && argv.every((arg, index) => args[index + 1] === arg);

try {
  const watchState = process.env.TAVERN_FORGE_FIXTURE_DIR ?? import.meta.dirname;
  if (existsSync(join(watchState, "timeline.json"))) {
    const { watchFixture } = await import("./forge-watch.mjs");
    if (watchFixture(watchState, program, argv)) process.exit(0);
  }
  const privateForge = process.env.FIXTURE_FORGE_CLI;
  if (process.env.FIXTURE_FORGES && ["gh", "glab", "forgecli", privateForge].includes(program)) {
    if (argv[0] === "repo" && argv[1] === "view") {
      console.log(program === "glab" ? '{"default_branch":"trunk"}' : "trunk");
      process.exit(0);
    }
    if (["pr", "mr"].includes(argv[0]) && argv[1] === "view") {
      const number = /\d+$/.exec(argv[2])?.[0] ?? "42";
      const head = "a".repeat(40);
      console.log(JSON.stringify(program === "glab"
        ? { target_branch: "trunk", web_url: `https://gitlab.com/team/app/-/merge_requests/${number}`, state: "opened", sha: head }
        : program === privateForge ? { html_url: process.env.FIXTURE_FORGE_URL, state: "open", draft: true, head: { sha: head } }
          : { baseRefName: "trunk", url: `https://github.com/team/app/pull/${number}`, state: "OPEN", headRefOid: head }));
      process.exit(0);
    }
  }
  if (!dir || !threadId || !log) throw new Error("Missing fixture context");
  const receipt = readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map(JSON.parse).at(-1);
  const shell = receipt?.match.shell;
  if (process.env.FIXTURE_FORGES && receipt?.decision === "recorded" && shell && sameArgs(shell.argv)) {
    appendFileSync(log, JSON.stringify({ program, argv, cwd, threadSet: Boolean(threadId), draft: true }) + "\n", { mode: 0o600 });
    process.exit(0);
  }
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
