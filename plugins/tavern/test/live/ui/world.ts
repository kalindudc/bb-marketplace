import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import type { AskView } from "../../../src/core/ask.ts";
import type { QuestView } from "../../../src/core/surfaces-rpc.ts";
import { scratchRepo, fakeBinDir } from "../../fixtures/scratch.ts";
import { liveDir, requireScratch, type Scratch } from "../support.ts";

export const worldPath = (root: string) => join(root, "surface-world.json");
export const PLUGIN = "tavern";
const MODEL = "tavern-fixture/scripted";

export function calls(scratch: Scratch) {
  async function rpc<T>(method: string, input: unknown): Promise<T> {
    const dir = mkdtempSync(join(scratch.root, "rpc-"));
    const file = join(dir, "input.json");
    try {
      writeFileSync(file, JSON.stringify(input), { mode: 0o600 });
      return JSON.parse(await scratch.bb("plugin", "rpc", "call", PLUGIN, method, "--json", "--input-file", file));
    } finally { rmSync(file, { force: true }); rmSync(dir, { recursive: true }); }
  }
  const tell = (threadId: string, message: string) => scratch.bb("thread", "tell", threadId, message, "--json");
  const ask = (threadId: string, question: string, defaultAt?: number) => tell(threadId,
    `fixture-ask ${JSON.stringify({ action: "ask", draft: {
      question, why: "You choose which fixture ships.", meanwhile: "Both versions stay ready.",
      options: [{ label: "Short report", detail: "Share the findings." }, { label: "Full report", detail: "Include the evidence." }],
      recommendation: 1, ...(defaultAt && { defaultAt }),
    } })}`);
  const work = (threadId: string, tool: string, input: object) =>
    tell(threadId, `fixture-work ${JSON.stringify({ tool, input })}`);
  return { rpc, tell, ask, work };
}

export async function until<T>(label: string, read: () => Promise<T>, accepts: (value: T) => boolean = Boolean): Promise<T> {
  const end = Date.now() + 25_000;
  do {
    const value = await read();
    if (accepts(value)) return value;
    await setTimeout(250);
  } while (Date.now() < end);
  throw new Error(`Fixture timed out: ${label}`);
}

type Keeper = QuestView["standing"]["keeper"];
type Started = { quest: QuestView["standing"]["quest"]; keeper: Keeper };
export type World = {
  project: string; home: Started; envoy: Started; held: Started; blocked: Started; quiet: Started;
  former: Started; replacement: Keeper; outsider: string; log: string;
};

export async function seed(scratch: Awaited<ReturnType<typeof requireScratch>>) {
  const { root, bb, call } = scratch;
  assert(!(await scratch.list()).some(row => row.id === PLUGIN), "Use a fresh scratch server.");
  const pluginDir = join(liveDir, "../..");
  const stage = join(root, "tavern");
  mkdirSync(stage);
  for (const file of ["server.ts", "host.ts", "app.tsx", "package.json", "icons", "src", "adapters", "skills", "node_modules"])
    cpSync(join(pluginDir, file), join(stage, file), { recursive: true });
  await bb("plugin", "build", stage);
  await bb("plugin", "install", stage, "--yes");
  const installed = (await scratch.list()).find(row => row.id === PLUGIN);
  assert.equal(installed?.status, "running", installed?.statusDetail);

  const { cwd, log } = scratchRepo(root);
  const bin = join(root, "bin");
  for (const fake of ["fake.mjs", "kubectl", "slack-send", "gh"]) cpSync(join(fakeBinDir, fake), join(bin, fake));
  const extensions = join(root, "home/.pi/agent/extensions");
  mkdirSync(extensions, { recursive: true });
  const provider = readFileSync(join(liveDir, "lab/scripted-provider.ts"), "utf8")
    .replaceAll("lab_journal", "journal").replaceAll("lab_", "tavern_");
  writeFileSync(join(extensions, "scripted-provider.ts"), provider, { flag: "wx" });
  const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
  writeFileSync(join(bin, "pi"), `#!/bin/sh\nexport FAKE_LOG=${JSON.stringify(log)}\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });
  const reader = join(root, "home/fixture-reader");
  writeFileSync(reader, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  const { id: project } = JSON.parse(await bb("project", "create", "--name", "Tavern surface fixtures", "--root", cwd, "--json"));
  await bb(PLUGIN, "settings", "set", `keeperModel=${MODEL}`, "alwaysAsk=production, credential, merge");
  const { rpc, work } = calls(scratch);
  const start = async (goal: string): Promise<Started> => JSON.parse(await bb(PLUGIN, "start", goal, "--project", project, "--json"));
  const home: Started = JSON.parse(await bb(PLUGIN, "home", "start", "--project", project, "--json"));
  const envoy = await start("Envoy report");
  const held = await start("Release notes");
  const blocked = await start("Repair the fixture");
  const quiet = await start("Check the quiet lane");
  const former = await start("Night watch");
  console.log("Home and five quests started through Tavern.");
  const replacement = await rpc<Keeper>("quest.replaceKeeper", { questId: former.quest.questId, reason: "Fixture replacement" });
  const outsider: { id: string } = JSON.parse(await bb("thread", "spawn", "--project", project, "--environment", cwd,
    "--provider", "pi", "--model", MODEL, "--permission-mode", "full", "--title", "Outside Tavern", "--prompt", "Fixture thread.", "--json"));
  await call([PLUGIN, "settings", "set", `ravenSource=${reader}`], envoy.keeper.threadId);
  using db = new DatabaseSync(join(root, "data/plugins/tavern/data.db"), { readOnly: true });
  const workers = db.prepare("SELECT job FROM workers WHERE quest_id = ? AND job = ? AND state = 'active'");
  for (const job of ["ranger", "wanderer", "warden", "smith"]) {
    await work(envoy.keeper.threadId, "hire", { job, model: MODEL, brief: "Create fixture evidence. Do not publish anything." });
    await until(`${job} hire`, async () => workers.get(envoy.quest.questId, job));
  }
  console.log("Four worker jobs hired through their Keeper.");
  const world = { project, home, envoy, held, blocked, quiet, former, replacement, outsider: outsider.id, log };
  writeFileSync(worldPath(root), JSON.stringify(world, null, 2));
  await populate(scratch, world);
  return world;
}

export async function populate(scratch: Scratch, { envoy, held, blocked, home, quiet }: World) {
  const { rpc, work, tell, ask } = calls(scratch);
  const journal = (threadId: string, input: object) => rpc("journal.edit", { threadId, ...input });
  const view = (quest: Started) => rpc<QuestView>("quest.view", { questId: quest.quest.questId });
  if ((await view(envoy)).plan.changeCount === 0) {
    await work(envoy.keeper.threadId, "plan", { basedOn: 0, section: "doneWhen", id: "verify", text: "The report has been verified." });
    await work(envoy.keeper.threadId, "plan", { basedOn: 1, section: "deliverables", id: "report", text: "The report attachment." });
    await until("planned deliverable", () => view(envoy), row => row.plan.deliverables.length === 1);
  }
  for (const text of ["Gather the examples", "Check the source data", "Write the report"])
    await journal(envoy.keeper.threadId, { action: "add", text });
  for (const question of ["Which report should we use?", "Where should the note go?", "When should we review it?"]) {
    await ask(envoy.keeper.threadId, question);
    await until(question, () => view(envoy), row => row.asks.some(value => value.question === question));
  }
  const timerAt = Date.now() + 15 * 60_000;
  await ask(held.keeper.threadId, "When should the note go out?", timerAt);
  await until("timed decision", () => view(held), row => row.asks.some(value => value.defaultAt === timerAt));
  await rpc("pause.pause", { questId: held.quest.questId });
  await journal(quiet.keeper.threadId, { action: "add", text: "Wait for the clock to show Blocked" });
  await journal(blocked.keeper.threadId, { action: "add", text: "Enter a known blocked step" });
  const [step] = (await view(blocked)).steps;
  await journal(blocked.keeper.threadId, { action: "block", id: step.id, text: "Waiting for fixture evidence." });
  await tell(home.keeper.threadId, "fixture-slack");
  await until("held send", () => rpc<AskView[]>("ask.list", {}), rows => rows.some(row => row.exact?.kind === "send"));
  await tell(home.keeper.threadId, "fixture-apply");
  await until("held production fixture", () => view(home), row => row.asks.some(ask => ask.exact?.kind === "production"));
  await tell(envoy.keeper.threadId, "fixture-merge");
  await until("held merge fixture", () => view(envoy), row => row.asks.some(ask => ask.exact?.kind === "merge"));

}
