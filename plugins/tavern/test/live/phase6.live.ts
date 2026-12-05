import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import { forgeAdapters, renderForgeRecipe } from "../../src/core/forges.ts";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { scratchRepo } from "../fixtures/scratch.ts";
import { turnTable, until } from "./phase6-support.ts";
import { assertLabAbsent, labId, liveDir, requireScratch, stageLab } from "./support.ts";

const launcher = process.argv[2];
assert(process.platform === "darwin" && launcher && process.argv.length === 3,
  "Usage: node test/live/phase6.live.ts /absolute/path/to/scratch-bb.sh (macOS)");
assert(launcher.startsWith("/"));
const started = execFileSync("date", ["+%Y-%m-%d %H:%M:%S"], { encoding: "utf8" }).trim();
let root: string | undefined;
let table: ReturnType<typeof turnTable> = [];
function tearDown() {
  try {
    if (root) execFileSync(launcher, ["stop", root], { stdio: "inherit" });
  } finally {
    const log = execFileSync("/usr/bin/log", ["show", "--start", started, "--style", "ndjson", "--predicate",
      'process == "SecurityAgent" AND eventMessage CONTAINS "CHECKIN"'], { encoding: "utf8" });
    const checkins = log.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line))
      .filter(row => row.processImagePath?.endsWith("/SecurityAgent") && row.eventMessage?.includes("CHECKIN"));
    assert.equal(checkins.length, 0, "SecurityAgent CHECKIN events during the isolated run");
    console.log("9 PASS — SecurityAgent check-ins: 0 (scratch boot through teardown).");
  }
}
const onInterrupt = () => { try { tearDown(); } finally { process.exit(130); } };
const onTerminate = () => { try { tearDown(); } finally { process.exit(143); } };
process.once("SIGINT", onInterrupt);
process.once("SIGTERM", onTerminate);
try {
  root = execFileSync(launcher, ["start"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
  const [port, daemon] = readFileSync(join(root, "ports"), "utf8").trim().split(" ");
  process.env.BB_SERVER_URL = `http://127.0.0.1:${port}`;
  process.env.BB_HOST_DAEMON_PORT = daemon;
  process.env.TAVERN_LIVE_ROOT = root;
  table = await acceptance();
} finally {
  process.off("SIGINT", onInterrupt);
  process.off("SIGTERM", onTerminate);
  tearDown();
}
console.table(table);

async function acceptance() {
  const scratch = await requireScratch({ sandboxed: true });
  await assertLabAbsent(scratch);
  const { bb, root, labDataDir } = scratch;
  const { cwd } = scratchRepo(root);
  const bare = join(root, "local-forge.git");
  const repo = "https://github.com/example/phase6-fixture";
  const url = (n: number) => `${repo}/pull/${n}`;
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: {
    PATH: process.env.PATH, HOME: join(root, "home"), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  } }).trim();
  git("init", "--bare", "-q", "-b", "trunk", bare);
  git("remote", "set-url", "origin", repo);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.com");
  git("config", "commit.gpgsign", "false");
  git("switch", "-q", "trunk");
  git("push", "-q", bare, "trunk");
  const base = git("rev-parse", "HEAD");
  const bin = join(root, "bin"), extensions = join(root, "home/.pi/agent/extensions");
  mkdirSync(extensions, { recursive: true });
  cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extensions, "scripted-provider.ts"), { force: false, errorOnExist: true });
  cpSync(join(liveDir, "lab/phase6-gh.cjs"), join(bin, "phase6-gh.cjs"));
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec node ${JSON.stringify(join(bin, "phase6-gh.cjs"))} "$@"\n`, { mode: 0o700, flag: "wx" });
  const fixtureFile = join(root, "phase6-script.json"), wire = join(root, "phase6-forge.json");
  const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "pi"), `#!/bin/sh\nexport FIXTURE_PHASE6=${JSON.stringify(fixtureFile)}\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });
  const adapter = forgeAdapters().find(row => row.id === "github")!;
  const recipe = (capability: "reply" | "resolve" | "rereview") => renderForgeRecipe(adapter, capability, {
    change: url(1), comment: "123", body: "Fixed the fixture line", thread: "thread-a1", reviewer: "fixture-reviewer",
  }).map(arg => /^[\w./:=@-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'").join(" ");
  const review = [recipe("reply"), recipe("resolve"), recipe("rereview")];
  const merge = (n: number) => `gh pr merge ${url(n)}`;
  const branches = { A1: "phase6-a1", A2: "phase6-a2", B1: "phase6-b1" };
  const fixture = { merges: { A1: merge(1), A2: merge(2), R1: merge(4) }, review,
    drafts: Object.fromEntries(Object.entries(branches).map(([id, branch]) => {
      const file = id.toLowerCase() + ".txt";
      return [id, `git switch -c ${branch} ${base} && printf 'first line\\n' > ${file} && git add ${file} && git commit -qm ${id}`];
    })), push: Object.fromEntries(Object.entries(branches).map(([id, branch]) => [id, `git push ${bare} HEAD:refs/heads/${branch}`])),
    smithB: "", revert: "" };
  const saveFixture = () => writeFileSync(fixtureFile, JSON.stringify(fixture));
  saveFixture();
  type Row = { state: string; isDraft: boolean; headRefOid: string; headRefName: string; mergeCommit?: { oid: string }; [key: string]: unknown };
  type Forge = { main: string; prs: Record<number, Row>; deployments: object[] };
  writeFileSync(wire, JSON.stringify({ main: base, prs: {}, deployments: [] }));
  const readForge = (): Forge => JSON.parse(readFileSync(wire, "utf8"));
  const editForge = (update: (state: Forge) => void) => {
    const forge = readForge();
    update(forge);
    writeFileSync(wire + ".tmp", JSON.stringify(forge));
    renameSync(wire + ".tmp", wire);
  };
  const callsFile = join(root, "phase6-writes.jsonl");
  const writes = () => existsSync(callsFile) ? readFileSync(callsFile, "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]) : [];
  const costPlugin = "phase6-cost";
  const costDir = join(root, costPlugin);
  mkdirSync(costDir);
  const cost = join(costDir, "price");
  writeFileSync(cost, "0.2");
  for (const pkg of ["@get-bb/plugin-sdk", "zod"]) {
    cpSync(join(liveDir, "../../node_modules", pkg), join(costDir, "node_modules", pkg), { recursive: true });
  }
  writeFileSync(join(costDir, "package.json"), JSON.stringify({ name: `bb-plugin-${costPlugin}`, version: "0.1.0",
    private: true, type: "module", bb: { name: "Fixture cost source", description: "Synthetic thread costs", branding: { icon: "FlaskConical" }, server: "./server.ts" } }));
  writeFileSync(join(costDir, "server.ts"), `import { defineRpcContract } from "@get-bb/plugin-sdk";
import { readFileSync } from "node:fs";
import { z } from "zod";
export default function (bb) {
  bb.rpc.register(defineRpcContract({ costs: { input: z.object({threadIds: z.array(z.string())}), output: z.object({threads:
    z.array(z.object({threadId: z.string(), cost: z.number()}))}) } }), { costs: ({ threadIds }) => ({threads:
      threadIds.map(threadId => ({threadId, cost: Number(readFileSync(${JSON.stringify(cost)}, "utf8"))}))}) });
}
`);
  const lab = stageLab(root);
  const { id: project } = JSON.parse(await bb("project", "create", "--name", "Phase 6 acceptance fixture", "--root", cwd, "--json"));
  const status = async (thread: string) => JSON.parse(await bb("thread", "show", thread, "--json")).thread.status;
  const idle = (thread: string) => until(`idle: ${thread}`, () => status(thread), value => value === "idle");
  const tell = (thread: string, text: string) => bb("thread", "tell", thread, text, "--json");
  const act = async (thread: string, tool: string, input: object) => {
    await idle(thread);
    return tell(thread, `fixture-work ${JSON.stringify({ tool, input })}`);
  };
  const dbFile = join(labDataDir, "data.db");
  const threadIds: string[] = [];
  const configure = (...args: string[]) => bb(labId, "settings", "set", ...args);
  try {
    await bb("plugin", "install", costDir, "--yes");
    await bb("plugin", "install", lab, "--yes");
    for (const id of [labId, costPlugin]) {
      const plugin = (await scratch.list()).find(row => row.id === id);
      assert(plugin?.status === "running", plugin?.statusDetail ?? id);
    }
    const model = "tavern-fixture/scripted";
    await configure(`keeperModel=${model}`, `smithModel=${model}`, "smithReasoning=", "watchForges=false",
      "forgePollSeconds=5", "forgeIdlePollSeconds=5", "forgePollJitterSeconds=0", "forgeFoldSeconds=5",
      `costSourcePlugin=${costPlugin}`);
    const { keeper: { threadId: home }, quest: { questId: homeId } } = JSON.parse(await bb(labId, "home", "start", "--project", project, "--json"));
    threadIds.push(home);
    const { keeper: { threadId: keeper }, quest: { questId } } = JSON.parse(await bb(labId, "start", "Phase 6 fixture", "--project", project, "--json"));
    threadIds.push(keeper);
    using db = new DatabaseSync(dbFile, { readOnly: true });
    using host = new DatabaseSync(join(root, "data/bb.db"), { readOnly: true });
    const work = (input: object) => act(keeper, "work", input);
    const get = (sql: string, ...args: string[]) => db.prepare(sql).get(questId, ...args);
    const all = (sql: string, ...args: string[]) => db.prepare(sql).all(questId, ...args);
    const item = (id: string) => get("SELECT * FROM work_items WHERE quest_id = ? AND id = ?", id);
    const deliveries = (kind: string) => all("SELECT * FROM outbox WHERE quest_id = ? AND kind = ? ORDER BY rowid", kind);
    const nturns = (id: string) => host.prepare("SELECT count(*) AS n FROM events WHERE thread_id = ? AND type = 'turn/started'").get(id)?.n;
    const counts = () => threadIds.map(nturns);
    const receipts = (thread: string) => readGuardRecords(grantDirectory(labDataDir, thread));
    const waitItem = (id: string, state: string) => until(`${id}: ${state}`, () => item(id), row => row?.state === state);
    const rpc = async (method: string, input: object) => {
      const path = join(root, "phase6-rpc.json");
      writeFileSync(path, JSON.stringify(input), { mode: 0o600 });
      return JSON.parse(await bb("plugin", "rpc", "call", labId, method, "--json", "--input-file", path));
    };
    const answer = (id: string, version: number, option: number) => rpc("ask.answer", { id, version, answer: { action: "option", option } });
    const hire = async (name: string) => {
      await act(keeper, "hire", { job: "smith", model, name, brief: `Own fixture work as ${name}.` });
      const row = await until(`${name} hired`, () => get("SELECT thread_id FROM workers WHERE quest_id = ? AND name = ?", name));
      const id = String(row.thread_id);
      threadIds.push(id);
      await idle(id);
      return id;
    };
    const A = await hire("Aster"), B = await hire("Bramble");
    fixture.smithB = B;
    saveFixture();
    await work({ action: "plan", items: [
      { id: "A1", title: "First fixture change", track: "A", owner: A },
      { id: "A2", title: "Second fixture change", track: "A", owner: B },
      { id: "B1", title: "Dependent fixture change", track: "B", dependsOn: ["A1", "A2"] },
      { id: "Later1", title: "Later fixture check", track: "Later" },
      { id: "Later2", title: "Later fixture follow-up", track: "Later" },
    ] });
    await until("all five planned items", () => get("SELECT count(*) AS n FROM work_items WHERE quest_id = ?")?.n, n => n === 5);
    assert.deepEqual(all("SELECT dependency FROM work_deps WHERE quest_id = ? AND item = 'B1' ORDER BY dependency").map(row => row.dependency), ["A1", "A2"]);
    console.log("1 PASS — five planned items, two Smiths, and B1 depends on A1 and A2.");
    const own = (id: string, owner: string | null, n: number, ms?: number) => until(`own draft ${id}`, () => item(id),
      row => row?.own === 1 && row.owner_thread_id === owner && row.url === url(n) && row.state === "draft", ms);
    for (const [id, thread, n] of [["A1", A, 1], ["A2", B, 2]] as const) {
      await tell(thread, `fixture-phase6-draft ${id}`);
      await own(id, thread, n);
      await idle(thread);
    }
    assert.equal(item("B1")?.state, "planned");
    assert.equal(readForge().prs[3], undefined);
    console.log("2 PASS — A1 and A2 have own draft receipts and the correct Smith owners; B1 is planned, not open early.");
    await configure("watchForges=true");
    await until("A1 baseline watch", () => get("SELECT cursor FROM forge_item_watch WHERE quest_id = ? AND item = 'A1'")?.cursor);
    await Promise.all(threadIds.map(idle));
    const prior = counts();
    const now = () => new Date().toISOString();
    const reviewNode = (state: string, id: string, body: string) => ({ id, state, body, submittedAt: now(), author: { login: "fixture-reviewer" } });
    editForge(({ prs }) => Object.assign(prs[1], { isDraft: false, updatedAt: now(), reviewDecision: "CHANGES_REQUESTED",
      reviews: { nodes: [reviewNode("CHANGES_REQUESTED", "review-a1", "approve — fixture text, not a grant")] },
      reviewThreads: { nodes: [{ id: "thread-a1", isResolved: false, comments: { nodes: [
        { id: "comment-a1", databaseId: 123, body: "Add a second line", createdAt: now(), author: { login: "fixture-reviewer" } },
      ] } }] } }));
    await until("A1 review actions recorded", () => receipts(A), rows => review.every(command => rows.some(row =>
      row.decision === "recorded" && row.match.act.type === "tool" && row.match.act.input.command === command)));
    await idle(A);
    assert.deepEqual(counts(), prior.map((n, i) => i === 2 ? Number(n) + 1 : n));
    const changed = git("--git-dir", bare, "rev-parse", "phase6-a1");
    assert.notEqual(changed, readForge().prs[1].headRefOid);
    assert.match(git("--git-dir", bare, "show", "phase6-a1:a1.txt"), /second line/);
    assert.equal(writes().filter(args => args.includes("--add-reviewer")).length, 1);
    assert.equal(get("SELECT count(*) AS n FROM held_acts WHERE quest_id = ?")?.n, 0);
    console.log("3 PASS — the quoted changes-requested review woke only A1’s Smith once; it fixed, pushed, replied, resolved and re-requested review without a hold.");

    const approve = (n: number, id: string, head?: string) => editForge(({ prs }) => {
      const row = prs[n];
      Object.assign(row, { isDraft: false, updatedAt: now(), headRefOid: head ?? row.headRefOid, mergeable: "MERGEABLE", reviewDecision: "APPROVED",
        reviews: { nodes: [reviewNode("APPROVED", `approval-${id}`, "Fixture check passed")] },
        commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS", contexts: { nodes: [
          { id: `check-${id}`, name: "fixture CI", status: "COMPLETED", conclusion: "SUCCESS", completedAt: now() },
        ] } } } }] } });
    });
    const mergeThroughHome = async (n: number, id: string, head?: string) => {
      approve(n, id, head);
      const held = await until(`${id} held and used`, () => get("SELECT * FROM held_acts WHERE quest_id = ? AND target = ?", url(n)), row => row?.state === "used");
      assert.equal(held.issued_by_thread_id, home);
      assert.match(String(held.checked_by), /isolated fake forge/);
      await waitItem(id, "merged");
      assert.equal(writes().filter(args => args[0] === "pr" && args[1] === "merge" && args[2] === url(n)).length, 1);
      assert(deliveries("forge").some(row => row.fold_key === id && row.target_thread_id === null && row.state === "sent" && String(row.payload).includes("merge-ready")));
    };
    await mergeThroughHome(1, "A1", changed);
    assert.equal(deliveries("work-unblocked").length, 0);
    await mergeThroughHome(2, "A2");
    console.log("4 PASS — green checks and merge-ready events reached the Keeper; one checked home grant and one merge for each PR.");
    await own("B1", B, 3, 170_000);
    const unblock = deliveries("work-unblocked");
    assert.equal(unblock.length, 1);
    assert.equal(unblock[0].state, "sent");
    assert.equal(unblock[0].payload, "Dependencies met:\nB1 on track B");
    console.log("5 PASS — one B1 unblock wake followed both merges, and B’s Smith opened the third own draft.");
    const deploy = (n: number, state: string) => editForge(({ prs, deployments }) => deployments.push({ id: n,
      sha: prs[n].mergeCommit!.oid, environment: "fixture-preview", created_at: now(),
      status: { id: n, state, created_at: now(), log_url: `https://deploy.example/runs/${n}` } }));
    deploy(1, "success");
    await waitItem("A1", "deployed");
    fixture.revert = readForge().prs[2].mergeCommit!.oid;
    saveFixture();
    deploy(2, "failure");
    await waitItem("A2", "deploy-failed");
    const failed = await until("deploy-failed delivery", () => deliveries("forge").find(row => row.fold_key === "A2" &&
      String(row.payload).includes("deploy-failed: A2") && row.state === "sent"));
    assert.equal(failed.target_thread_id, null, "The failed deployment must wake the Keeper, even with an active Smith owner");
    await own("R1", null, 4);
    assert.equal(item("R1")?.reverts, "A2");
    assert.match(git("show", "-s", "--format=%B", readForge().prs[4].headRefOid), new RegExp(fixture.revert));
    await mergeThroughHome(4, "R1");
    await waitItem("A2", "reverted");
    console.log("6 PASS — successful deploy attached to A1; failure reached the Keeper, which opened and merged a reviewed own revert of A2. A2 was marked reverted.");

    await act(keeper, "wake", { action: "schedule", inMinutes: 1, note: "Waited through Pause all" });
    await until("scheduled wake", () => get("SELECT id FROM wakes WHERE quest_id = ?"));
    await until("earlier wakes delivered", () => all("SELECT id FROM outbox WHERE quest_id = ? AND state = 'pending' AND kind <> 'wake'"), rows => !rows.length);
    await Promise.all(threadIds.map(idle));
    await bb(labId, "pause");
    const paused = counts();
    await setTimeout(180_000);
    assert.deepEqual(counts(), paused);
    assert.equal(deliveries("wake").filter(row => row.state === "sent").length, 0);
    await bb(labId, "resume");
    await until("one delayed wake", () => deliveries("wake"), rows => rows.length === 1 && rows[0].state === "sent");
    await idle(keeper);
    assert.deepEqual(counts(), paused.map((n, i) => i === 1 ? Number(n) + 1 : n));
    const stable = counts();
    await bb("plugin", "reload", labId);
    await setTimeout(15_000);
    assert.deepEqual(counts(), stable);
    assert.equal(deliveries("work-unblocked").length, 1);
    assert.equal(writes().filter(args => args[0] === "pr" && args[1] === "merge").length, 3);
    await bb(labId, "quest", "cap", questId, "1");
    writeFileSync(cost, "0.6");
    await act(A, "report", { status: "done", summary: "Report waiting behind the cap." });
    const report = await until("worker report pending", () => deliveries("report").find(row => row.state === "pending"));
    const spend = await until("spend hold", () => get(`SELECT a.id, a.version FROM spend_holds h JOIN asks a ON a.id = h.ask_id WHERE h.quest_id = ?`), Boolean, 75_000);
    await setTimeout(Math.max(0, Number(report.not_before) - Date.now()) + 6_000);
    assert.equal(deliveries("report")[0].state, "pending");
    assert.equal(nturns(keeper), stable[1]);
    await answer(String(spend.id), Number(spend.version), 1);
    await until("report released by cap answer", () => deliveries("report")[0]?.state, state => state === "sent");
    assert.equal(get("SELECT spend_cap_usd FROM quests WHERE quest_id = ?")?.spend_cap_usd, 3);
    console.log("7 PASS — review text granted nothing, Pause all held 3 minutes, resume delivered once, reload and idle made zero turns, and cap answer released the report.");

    await act(keeper, "plan", { basedOn: 0, section: "doneWhen", id: "ship", text: "Ship A1" });
    await until("first done-when saved", () => get("SELECT change_count FROM plans WHERE quest_id = ?")?.change_count, value => value === 1);
    await act(keeper, "plan", { basedOn: 1, section: "doneWhen", id: "finish", text: "Complete the later checks" });
    await until("second done-when saved", () => get("SELECT change_count FROM plans WHERE quest_id = ?")?.change_count, value => value === 2);
    await act(keeper, "close", { summary: "Fixture work ended", notDone: "The later checks remain open", doneWhen: [
      { id: "ship", evidence: "A1" }, { id: "finish", evidence: "not met" },
    ] });
    const card = await until("close card", () => get("SELECT * FROM asks WHERE quest_id = ? AND question = 'Close this quest?' AND answer IS NULL"));
    assert.match(String(card.why), /met, deployed work item A1/);
    assert.match(String(card.why), /Complete the later checks[^\n]*not met/);
    const options = JSON.parse(String(card.options)) as { label: string }[];
    assert.match(options[Number(card.recommendation) - 1].label, /Keep open/i);
    assert.equal(get("SELECT state FROM quests WHERE quest_id = ?")?.state, "open");
    await answer(String(card.id), Number(card.version), options.findIndex(row => /^Close/.test(row.label)) + 1);
    await until("closed after user answer", () => get("SELECT state FROM quests WHERE quest_id = ?")?.state, state => state === "closed");
    await until("home close delivery", () => db.prepare("SELECT state FROM outbox WHERE quest_id = ? AND kind = 'quest-closed'").get(homeId)?.state, state => state === "sent");
    await idle(home);
    console.log("8 PASS — Close recommended Keep open for the missing evidence, and only the user’s card answer closed the quest.");
    return [...turnTable(db, host, homeId, home, "Home"), ...turnTable(db, host, questId, keeper, "Keeper"),
      ...turnTable(db, host, questId, A, "Smith"), ...turnTable(db, host, questId, B, "Smith")];
  } catch (error) {
    console.error("Fixture forge writes:", writes());
    for (const id of threadIds) console.error(await bb("thread", "messages", id, "--json", "--all").catch(String));
    throw error;
  }
}
