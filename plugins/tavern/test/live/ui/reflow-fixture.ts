import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DAY_MS } from "../../../src/core/insights.ts";
import type { QuestView } from "../../../src/core/surfaces-rpc.ts";
import { scratchRepo } from "../../fixtures/scratch.ts";
import { liveDir, requireScratch } from "../support.ts";
import { calls, until } from "./world.ts";

const scratch = await requireScratch({ sandboxed: process.platform === "darwin" });
const { root, url, bb } = scratch;
assert(!(await scratch.list()).some(row => row.id === "tavern"), "Use a fresh scratch server for the reflow fixture.");
const plugin = join(liveDir, "../..");
const stage = join(root, "tavern");
mkdirSync(stage);
for (const part of ["app.tsx", "host.ts", "server.ts", "package.json", "icons", "src", "adapters", "skills", "node_modules"]) {
  cpSync(join(plugin, part), join(stage, part), { recursive: true });
}
await bb("plugin", "build", stage);
await bb("plugin", "install", stage, "--yes");

const extensions = join(root, "home/.pi/agent/extensions");
mkdirSync(extensions, { recursive: true });
const provider = readFileSync(join(liveDir, "lab/scripted-provider.ts"), "utf8");
writeFileSync(join(extensions, "scripted-provider.ts"), provider.replaceAll("lab_journal", "journal").replaceAll("lab_", "tavern_"), { flag: "wx" });
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
writeFileSync(join(root, "bin/pi"), `#!/bin/sh\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });
const { cwd } = scratchRepo(root);
const { id: project } = JSON.parse(await bb("project", "create", "--name", "Field station", "--root", cwd, "--json"));
await bb("tavern", "settings", "set", "keeperModel=tavern-fixture/scripted", "watchForges=false");
const start = async (name: string, goal: string): Promise<Pick<QuestView["standing"], "quest" | "keeper">> =>
  JSON.parse(await bb("tavern", "start", goal, "--name", name, "--project", project, "--json"));
await bb("tavern", "home", "start", "--project", project, "--json");
await bb("tavern", "home", "replace", "--reason", "Handed off the morning watch.");
const home: QuestView["standing"]["keeper"] = JSON.parse(await bb("tavern", "home", "--json"));
const empty = await start("Trail survey", "Walk the south trail and record where it needs repair.");
const report = await start("Field report", "Compare the north trail readings with the station log and publish a one-page report.");
const watch = await start("North station watch", "Check the station reports for changes, record what needs attention, and prepare the morning handoff.");
const { rpc, ask, work } = calls(scratch);
const view = (questId: string) => rpc<QuestView>("quest.view", { questId });
const plan = async ({ keeper, quest }: typeof report, items: [string, string, string][]) => {
  for (const [basedOn, [section, id, text]] of items.entries()) {
    await work(keeper.threadId, "plan", { basedOn, section, id, text });
    await until("plan edit", () => view(quest.questId), row => row.plan.changeCount === basedOn + 1);
  }
};
const publish = "The field report is ready to share.";
await plan(report, [["doneWhen", "publish", publish], ["doneWhen", "check", "A second reader independently confirms the readings."]]);
await plan(watch, [
  ["rules", "archive", "Keep the raw readings with the field log. Do not overwrite the originals."],
  ["rules", "change", "Report issues that need a decision before making a correction."],
  ["notes", "watch", "Compare the readings from the last round with the open review list."],
]);
await ask(report.keeper.threadId, "Which readings should I share?");
const reportAsk = await until("oldest field report ask", async () => (await view(report.quest.questId)).asks[0]);
await ask(watch.keeper.threadId, "Which station needs the next check?");
const decision = await until("outpost ask", async () => (await view(watch.quest.questId)).asks[0]);
await rpc("ask.answer", { id: decision.id, version: decision.version, answer: { action: "option", option: 1 } });
await work(watch.keeper.threadId, "report", { status: "done",
  summary: "Checked all station reviews. No action is needed before the next round.", evidence: "The reports still match the field log." });
await until("watch report", () => view(watch.quest.questId), row => row.outcome?.kind === "latest");

// Ended quests in the shapes the sidebar must keep apart: two dropped quests sharing a long name, and a retired outpost.
const twinName = "Northern calibration acceptance";
for (const goal of ["Check the first calibration batch.", "Check the second calibration batch."]) {
  const twin = await start(twinName, goal);
  await rpc("quest.drop", { questId: twin.quest.questId, reason: "Superseded by the next calibration run." });
}
const old = await start("Old station watch", "Watch the old station's readings until the new station takes over.");

using db = new DatabaseSync(join(root, "data/plugins/tavern/data.db"));
db.exec("PRAGMA busy_timeout = 10000");
db.prepare("UPDATE quests SET kind = 'outpost' WHERE quest_id = ?").run(old.quest.questId);
await bb("tavern", "retire", old.quest.questId);
const chair = "Morning watch: compare current reviews with the station log before posting the handoff. Keep this watch read-only.";
const paths = ["station/reports/**", "station/readings/**"];
const links = ["https://example.com/station/reviews/annual-northern-field-calibrations/recheck-morning-and-evening-readings"];
const checklist = Array.from({ length: 24 }, (_, i) => `Station ${i + 1}: compare field readings with the daily log.`).join("\n");
db.prepare("UPDATE quests SET kind = 'outpost', outpost_charter = ? WHERE quest_id = ?").run(JSON.stringify({
  instructions: `${chair}\n${checklist}`, paths, links, projects: [project],
}), watch.quest.questId);
const item = db.prepare(`INSERT INTO work_items (quest_id, id, kind, title, track, state, url, updated_at) VALUES (?, ?, 'pr', ?, 'Report', ?, ?, ?)`);
const now = Date.now();
db.prepare("UPDATE quests SET title = ? WHERE quest_id = ?").run(
  "Field report comparing trail readings before publication", report.quest.questId);
db.prepare("INSERT INTO journal (thread_id, quest_id, entries, undo) VALUES (?, ?, ?, '[]')")
  .run(report.keeper.threadId, report.quest.questId, JSON.stringify([
    { id: "1", text: "Read the station log", status: "verified" },
    { id: "2", text: "Compare the trail readings", status: "doing" },
    { id: "3", text: "Publish the report", status: "todo" },
  ].map(entry => ({ ...entry, owner: null, parent: null, evidence: [], notes: "" }))));
db.prepare(`INSERT INTO asks (id, quest_id, asker_thread_id, asker, created_at, question, why, meanwhile, options, version)
  VALUES (?, ?, ?, ?, ?, 'Which map should go with the readings?', 'Readers need the route.', 'Check the readings.', ?, 1)`)
  .run(crypto.randomUUID(), report.quest.questId, report.keeper.threadId, report.keeper.name, now,
    JSON.stringify([{ label: "Survey map", detail: "Use the latest north trail survey." }, { label: "Station map", detail: "Use the public station map." }]));
const history = db.prepare("INSERT INTO history (quest_id, at, kind, detail) VALUES (?, ?, ?, ?)");
const longReport = Array.from({ length: 25 }, () => "The station readings match the calibration log.").join("     ");
history.run(old.quest.questId, now - 1, "keeper-check", JSON.stringify({ summary: longReport }));
history.run(old.quest.questId, now - 1, "raven-reply", JSON.stringify({ body: longReport, delivery: "sent" }));
for (let i = 1; i <= 5; i++) {
  const at = now - i * 7 * DAY_MS - 60_000;
  const id = `prior-ask-${i}`;
  history.run(watch.quest.questId, at, "ask-opened", JSON.stringify({ id }));
  history.run(watch.quest.questId, at + 60_000, "ask-answered", JSON.stringify({ id, answer: { by: "user", surface: i % 2 ? "thread" : "slack" } }));
}
for (let i = 1; i <= 24; i++) item.run(watch.quest.questId, `review-${i}`, `Check report ${i}: Compare the northern station field readings with the daily calibration log`,
  i % 4 === 0 ? "merged" : "in-review", `https://example.com/pull/${i}`, now);
item.run(report.quest.questId, "preview", "Publish the report preview", "deployed", "https://example.com/pull/25", now);
db.prepare("INSERT INTO done_when_evidence (quest_id, criterion, text, evidence) VALUES (?, 'publish', ?, 'preview')").run(report.quest.questId, publish);
const source = "chart-costs";
const costDir = join(root, source);
mkdirSync(costDir);
for (const pkg of ["@get-bb/plugin-sdk", "zod"]) {
  const path = join("node_modules", pkg);
  cpSync(join(plugin, path), join(costDir, path), { recursive: true });
}
writeFileSync(join(costDir, "package.json"), JSON.stringify({ name: `bb-plugin-${source}`, version: "0.1.0", type: "module",
  bb: { name: "Chart costs", description: "Synthetic dated turn costs", branding: { icon: "FlaskConical" }, server: "./server.ts" } }));
const turns = [0, 8, 12, ...Array.from({ length: 27 }, (_, i) => 31 + 2 * i)].map((age, i) => ({
  at: now - age * DAY_MS - 1, cost: i === 0 ? 7.19 : (i * 37 % 230) / 10 + 0.1, models: ["Field model"],
}));
writeFileSync(join(costDir, "server.ts"), `
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
const turns = ${JSON.stringify(turns)};
export default function (bb) {
  bb.rpc.register(defineRpcContract({
    costs: { input: z.object({ threadIds: z.array(z.string()) }), output: z.object({ threads: z.array(z.object({ threadId: z.string(), cost: z.number().nullable() })) }) },
    usage: { input: z.object({ threadId: z.string() }), output: z.object({ report: z.object({ turns: z.array(z.object({ at: z.number(), cost: z.number(), models: z.array(z.string()) })) }) }) },
  }), {
    costs: ({ threadIds }) => ({ threads: threadIds.map(threadId => ({ threadId,
      cost: threadId === ${JSON.stringify(watch.keeper.threadId)} ? turns.reduce((sum, turn) => sum + turn.cost, 0) : null })) }),
    usage: () => ({ report: { turns } }),
  });
}
`);
await bb("plugin", "install", costDir, "--yes");
await bb("tavern", "settings", "set", `costSourcePlugin=${source}`);
// Exercise the real tool before seeding deterministic timestamps for the width checks.
await work(report.keeper.threadId, "status", { text: "Preparing the station check.", minutesLeft: 12 });
await until("Keeper status tool", () => view(report.quest.questId), row => row.standing.update?.text === "Preparing the station check.");
const longBrief = ["Check the southern stations.", ...Array.from({ length: 16 }, (_, i) =>
  `Station ${i + 1}: confirm the reading against the field log before moving on.`), "Return the final comparison to the Keeper."].join("\n");
await work(report.keeper.threadId, "hire", { job: "warden", model: "tavern-fixture/scripted", environment: "local", brief: longBrief });
const member = db.prepare("SELECT thread_id AS threadId, name FROM workers WHERE quest_id = ? AND job = 'warden'");
const worker = await until("linked Warden", async () => member.get(report.quest.questId)) as { threadId: string; name: string };
const checkedCommit = "0123456789abcdef0123456789abcdef01234567";
await work(report.keeper.threadId, "report", { status: "done", summary: "The field log is ready.", evidence: "The log covers every station." });
const sourceReport = await until("Keeper report", async () => db.prepare("SELECT id FROM reports WHERE thread_id = ? ORDER BY history_id DESC LIMIT 1")
  .get(report.keeper.threadId)) as { id: string };
await work(report.keeper.threadId, "tell", { threadId: worker.threadId, message: "Compare the last two station readings.", from: [sourceReport.id] });
await until("worker tell", async () => db.prepare("SELECT id FROM history WHERE quest_id = ? AND kind = 'worker-told'").get(report.quest.questId));
await work(worker.threadId, "report", { status: "done", summary: "The two station readings agree.", evidence: "Both entries matched the log." });
await until("worker report", async () => db.prepare("SELECT id FROM reports WHERE thread_id = ?").get(worker.threadId));
const sampled = Date.now();
db.prepare(`INSERT INTO verdicts (id, quest_id, checker_thread_id, maker_thread_id, checker_model_family, maker_model_family,
  commit_sha, tree_sha, result, evidence, maker_confirmed, at) VALUES (?, ?, ?, ?, 'checker', 'maker', ?, ?, 'rejected', '"Compare again"', 1, ?)`)
  .run(crypto.randomUUID(), report.quest.questId, worker.threadId, report.keeper.threadId, checkedCommit, "a".repeat(40), sampled);
history.run(report.quest.questId, sampled - 11 * 60_000, "forge-event", JSON.stringify({ event: "check-success", count: 5 }));
const status = (questId: string, at: number, threadId: string, author: string, text: string, extra: object = {}) =>
  history.run(questId, at, "status", JSON.stringify({ threadId, author, text, turnId: "status-fixture", ...extra }));
status(report.quest.questId, sampled - 4 * 60_000, report.keeper.threadId, report.keeper.name, "Reading the station log.");
status(report.quest.questId, sampled - 3 * 60_000, report.keeper.threadId, report.keeper.name, "The northern stations agree.", { slack: "sent" });
status(report.quest.questId, sampled - 2 * 60_000, report.keeper.threadId, report.keeper.name, "Checking the remaining station readings.", { minutesLeft: 30 });
status(watch.quest.questId, sampled - 34 * 60_000, watch.keeper.threadId, watch.keeper.name, "The watch found no change.", { ended: true });
status(empty.quest.questId, sampled - 60_000, empty.keeper.threadId, "Tavern", `${empty.keeper.name} is still working: 12 min`,
  { automatic: true, waited: 10, keeper: empty.keeper.name });
status(report.quest.questId, sampled - 10 * 60_000, worker.threadId, worker.name, "Checking the southern stations.");
status(old.quest.questId, sampled, old.keeper.threadId, old.keeper.name, "The old watch is handing over.", { ended: true });

const groupQuests = ["River log", "Hill survey", "Morning dispatch"];
const grouped = [];
for (const name of groupQuests) grouped.push(await start(name, "Review the field station readings."));
const planAt = Date.now();
for (const [index, { quest }] of grouped.entries()) {
  for (let change = 0; change < 22; change++) history.run(quest.questId, planAt + change * grouped.length + index, "plan-changed",
    JSON.stringify({ section: "notes", noteTitles: ["Field readings"], text: "last=09:40 open=24" }));
}
const app = `${url}/plugins/tavern/tavern`;
console.log(JSON.stringify({ retired: `${app}/quest/${old.quest.questId}`, outpost: `${app}/quest/${watch.quest.questId}`, quest: `${app}/quest/${report.quest.questId}`,
  settings: `${app}/settings`, insights: `${app}/insights`, empty: `${url}/projects/${project}/threads/${empty.keeper.threadId}`,
  home: `${app}/home`, room: `${app}/room`, homeThread: `${url}/projects/${project}/threads/${home.threadId}`,
  reportThread: `${url}/projects/${project}/threads/${report.keeper.threadId}`,
  workerThread: `${url}/projects/${project}/threads/${worker.threadId}`, workerName: worker.name, checkedCommit,
  compose: `${url}/projects/${project}`, firstAnswer: `${app}/quest/${report.quest.questId}/ask/${reportAsk.id}`,
  groupQuests, newestGroupQuest: grouped.at(-1)?.quest.questId, reportKeeper: report.keeper.name }));
