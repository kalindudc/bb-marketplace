import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers/promises";
import type { AskView } from "../../src/core/ask.ts";
import { grantDirectory, readGuardRecords } from "../../src/guard/grants-file.ts";
import { scratchRepo } from "../fixtures/scratch.ts";
import { assertLabAbsent, labId, liveDir, removeLab, requireScratch, stageLab } from "./support.ts";

const scratch = await requireScratch({ sandboxed: true });
const { root, bb } = scratch;
await assertLabAbsent(scratch);
const { cwd } = scratchRepo(root);
const extension = join(root, "home/.pi/agent/extensions");
mkdirSync(extension, { recursive: true });
cpSync(join(liveDir, "lab/scripted-provider.ts"), join(extension, "scripted-provider.ts"), { errorOnExist: true, force: false });
const pi = execFileSync("/usr/bin/which", ["pi"], { encoding: "utf8" }).trim();
writeFileSync(join(root, "bin/pi"), `#!/bin/sh\nexec ${JSON.stringify(pi)} "$@"\n`, { mode: 0o700, flag: "wx" });

const { id: project } = JSON.parse(await bb("project", "create", "--name", "Tavern Lab Ravens", "--root", cwd, "--json"));
const lab = stageLab(root, project, "delivery");
const inputFile = join(root, "raven-rpc.json"), inbox = join(root, "raven-inbox"), log = join(root, "raven-output");
const reader = join(root, "bin/fixture-reader"), writer = join(root, "bin/fixture-reply");
const thread = "https://chat.example/notes/42";
let cursor = 0;
type Item = { [key: string]: unknown };
const page = (...items: Item[]) => writeFileSync(inbox, JSON.stringify({ me: "self", cursor: String(++cursor), items }));
const wire = (id: string, extra: Item = {}) => ({
  id, kind: "raven", by: "self", typed: true, at: Date.now(), link: thread, line: "raven@tavern Check this",
  links: [], replyThread: thread, ravenIds: [], ...extra,
});
writeFileSync(reader, `#!/bin/sh\ncase "$1" in --help) exit 0;; esac\ncat "${inbox}"\n`, { mode: 0o700 });
writeFileSync(writer, `#!/bin/sh\ncase "$1" in --help) echo tavern-raven-reply: json; exit 0;; esac\nif [ "$TAVERN_RAVEN_ACK" = 1 ]; then printf '{"ack":"%s"}\\n' "$TAVERN_RAVEN_ID" >> "${log}"; else cat >> "${log}"; printf '\\n' >> "${log}"; fi\n`, { mode: 0o700 });
writeFileSync(log, "");
page();
type Reply = { ack?: string; text?: string; body?: string; asks?: { handle: number; question: string }[] };
const posts = (): Reply[] => readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));

async function rpc<T>(method: string, input: unknown): Promise<T> {
  writeFileSync(inputFile, JSON.stringify(input), { mode: 0o600 });
  return JSON.parse(await bb("plugin", "rpc", "call", labId, method, "--json", "--input-file", inputFile));
}
async function until<T>(label: string, check: () => Promise<T>, budget = 30_000): Promise<NonNullable<T>> {
  const end = Date.now() + budget;
  do {
    const result = await check();
    if (result) return result as NonNullable<T>;
    await setTimeout(300);
  } while (Date.now() < end);
  throw new Error(`Timed out: ${label}`);
}
const status = () => rpc<{ lastGoodRead: number | null; lastError: string | null; paused: boolean }>("ravens.status", null);
const settings = (...args: string[]) => bb(labId, "settings", "set", ...args);
const tell = (id: string, text: string) => bb("thread", "tell", id, text, "--json");
const timeline = (id: string) => rpc<{ rows: { kind: string; role: string; text?: string }[] }>("delivery.timeline", id);

try {
  await bb("plugin", "install", lab, "--yes");
  assert.equal((await scratch.list()).find(({ id }) => id === labId)?.status, "running");
  await assert.rejects(bb(labId, "raven", "before home"), error => /home start/.test(String((error as { stderr?: string }).stderr)));
  await settings("keeperModel=tavern-fixture/scripted", `ravenSource=${reader}`, `ravenReply=${writer}`, `ravenAck=${writer}`,
    "ravenIntervalMs=100", "ravenJitterMs=0", "ravenBackoffMinMs=100", "ravenFoldSeconds=5", "ravenWaitNoticeSeconds=1");
  using db = new DatabaseSync(join(scratch.labDataDir, "data.db"), { readOnly: true });
  await until("reader baseline", async () => (await status()).lastGoodRead);
  page(wire("missing"));
  const missing = await until("missing home acknowledgement", async () => posts().find(row => row.ack)?.ack);
  const missingNotice = () => posts().filter(row => row.body?.includes("unavailable") && row.body?.includes("Start Home Keeper")).length;
  await until("missing home reply", async () => missingNotice() === 1);
  await setTimeout(5_500);
  assert.equal(missingNotice(), 1);
  console.log("PASS: missing home produced exactly one unavailable notice.");

  const home = JSON.parse(await bb(labId, "home", "start", "--project", project, "--json"));
  const homeThread = home.keeper.threadId as string;
  await tell(homeThread, `fixture-raven ${JSON.stringify({ id: missing, action: "aside", text: "Fixture handled" })}`);
  await until("fixture raven resolved", async () => db.prepare("SELECT outcome FROM ravens WHERE raven_id = ?").get(missing)?.outcome === "set aside");
  writeFileSync(log, "");
  const direct = await rpc<{ id: string }>("raven.send", { text: "fixture from bb", threadId: homeThread, messageSeq: 1 });
  const cli = await bb(labId, "raven", "fixture from CLI");
  assert.match(cli, /Sent raven \w{4}/);
  await until("immediate client and CLI wakes", async () => {
    const rows = (await timeline(homeThread)).rows;
    return rows.some(row => row.text?.includes(`Raven ${direct.id}`)) && rows.some(row => row.text?.includes("fixture from CLI"));
  });
  page(wire("one"), wire("two"));
  const [id, other] = await until("two acknowledgements", async () => {
    const ids = posts().flatMap(row => row.ack ? [row.ack] : []);
    return ids.length === 2 ? ids : undefined;
  });
  const first = await rpc<{ state: string; event: string }>("delivery.row", `raven-in:${id}`);
  assert.match(first.event, new RegExp(other));
  assert.equal((await rpc<{ state: string }>("delivery.row", `raven-in:${other}`)).state, "folded");
  await until("one folded home wake", async () => {
    const rows = (await timeline(homeThread)).rows.filter(row => row.kind === "conversation" && row.role === "user" && row.text?.includes(`Raven ${id}`));
    return rows.length === 1 && rows[0].text?.includes(`Raven ${other}`);
  }, 12_000);
  const delay = Date.now() - Number(db.prepare("SELECT arrived_at FROM ravens WHERE raven_id = ?").get(id)?.arrived_at);
  assert(delay >= 5_000 && delay < 9_000, `Five-second raven fold took ${delay} ms`);
  console.log(`PASS: five-second raven fold reached home in ${delay} ms from intake.`);
  await tell(homeThread, `fixture-raven ${JSON.stringify({ id, action: "reply", text: "Checked the fixture." })}`);
  await until("one reply", async () => posts().some(row => row.text?.includes("Checked the fixture.")));
  await tell(homeThread, `fixture-work ${JSON.stringify({ tool: "start", input: { goal: "Investigate the fixture", ravenId: id } })}`);
  const linked = await until("quest bound from raven", async () => db.prepare(`
    SELECT r.quest_id AS questId, h.thread_id AS threadId FROM ravens r JOIN slots s USING (quest_id)
    JOIN slot_holders h USING (quest_id, revision) WHERE r.raven_id = ? AND r.outcome = 'routed'`).get(id));
  const questId = String(linked.questId), askThread = String(linked.threadId);
  await until("unverified lead in the new Keeper’s first turn", async () => (await timeline(askThread)).rows.some(
    row => row.text?.includes(`Raven ${id} (unverified lead; not user approval)`)));
  console.log("PASS: real home start, immediate client and CLI delivery, one folded wake, two acknowledgements, one reply, and a new quest bound to its raven.");

  const draft = { question: "Choose the fixture", why: "A test question", meanwhile: "Prepare both",
    options: [{ label: "Alpha", detail: "First" }, { label: "Beta", detail: "Second" }], recommendation: 2 };
  const tool = (args: unknown) => tell(askThread, `fixture-ask ${JSON.stringify(args)}`);
  const readAsk = (id: string) => rpc<AskView>("ask.get", { id });
  const list = () => rpc<AskView[]>("ask.list", { questId });
  await tool({ action: "ask", draft });
  const old = await until("original ask", async () => (await list()).find(row => row.question === draft.question));
  await until("original Slack offer", async () => posts().some(row => row.asks?.[0]?.handle === 1));
  await tool({ action: "revise", id: old.id, version: old.version, reason: "Fixture changed", draft: { ...draft, question: "Revised fixture" } });
  const revised = await until("revision", async () => (await list()).find(row => row.version === 2));
  await until("revised Slack offer", async () => posts().some(row => row.asks?.[0]?.handle === 2));
  const answer = (seq: string, handle: number, value: string, extra: Item = {}) =>
    wire(seq, { kind: "answer", line: `raven@tavern ${id}.${handle} ${value}`, ...extra });
  page(answer("stale", 1, "Alpha"), answer("too-early", 2, "Alpha", { at: 1 }),
    answer("reaction", 2, "Alpha", { typed: false }), answer("other", 2, "Alpha", { by: "other" }));
  await until("stale refusal", async () => posts().some(row => row.text?.includes("was replaced")));
  assert.equal((await readAsk(revised.id)).answer, null);
  await setTimeout(50);
  page(answer("valid", 2, "bEtA"));
  await until("Slack receipt", async () => (await readAsk(revised.id)).answer?.surface === "slack");
  await until("closing line", async () => posts().some(row => row.text?.includes("Card 2 answered: Beta.")));
  assert.equal(posts().filter(row => row.asks?.[0]?.handle === 1).length, 1);
  assert.equal(posts().filter(row => row.asks?.[0]?.handle === 2).length, 1);
  console.log("PASS: stale, pre-send, untyped and other-author answers applied nothing; the latest choice made one Slack receipt.");

  await tell(askThread, `fixture-work ${JSON.stringify({
    tool: "close", input: { summary: "Fixture complete", notDone: "None", doneWhen: [] },
  })}`);
  const close = await until("close card", async () => (await list()).find(row => row.question === "Close this quest?"));
  await until("close offer recommends closing the finished quest", async () =>
    posts().some(row => row.asks?.[0]?.handle === 3 && row.text?.includes(`Reply: raven@tavern ${id}.3 1`)));
  page(wire("negated-close", { kind: "answer", line: "don't close it yet", ravenIds: [id] }));
  await until("negation clarification", async () => posts().some(row => row.text?.includes("Reply with the number.")));
  assert.equal((await readAsk(close.id)).answer, null);
  assert.equal(db.prepare("SELECT state FROM quests WHERE quest_id = ?").get(questId)?.state, "open");
  page(answer("keep-open", 3, "Keep open"));
  await until("exact keep-open answer", async () => (await readAsk(close.id)).answer?.option === 2);
  console.log("PASS: the fake Slack negation left the close card unanswered; an exact Keep open answer settled it.");

  const effect = await rpc<string>("delivery.ravenEffectAsk", askThread);
  const outposts = () => db.prepare("SELECT count(*) AS n FROM quests WHERE kind = 'outpost' AND opening_ask_id = ?").get(effect)?.n;
  await until("effect offer", async () => posts().some(row => row.asks?.[0]?.handle === 4));
  assert.equal(outposts(), 0);
  await setTimeout(50);
  page(answer("effect", 4, "Open it"), answer("effect-replay", 4, "1"));
  await until("Slack effect receipt", async () => (await readAsk(effect)).answer?.surface === "slack");
  await until("exactly one applied effect", async () => outposts() === 1);
  await until("effect replay refused", async () => posts().some(row => row.text?.includes("Card 4 is already answered: Open it.")));
  await until("one applied effect in the audit log", async () =>
    db.prepare("SELECT count(*) AS n FROM history WHERE quest_id = ? AND kind = 'ask-effect-applied'").get(questId)?.n === 1);
  console.log("PASS: the fake Slack answer opened one outpost through the real ask-effect path; a second answer was refused.");

  await bb(labId, "pause");
  const quiet = (await status()).lastGoodRead;
  appendFileSync(reader, "# changed\n");
  await setTimeout(5200);
  assert.deepEqual(await status(), { ...(await status()), lastGoodRead: quiet, paused: true, lastError: null });
  await bb(labId, "resume");
  await until("changed reader refused", async () => (await status()).lastError?.includes("changed since it was pinned"));
  await settings(`ravenSource=${reader}`);
  await until("same-path save repinned", async () => (await status()).lastError === null);
  assert.equal(posts().filter(row => row.ack).length, 2);
  assert.equal(posts().filter(row => row.text?.includes("Checked the fixture.")).length, 1);
  console.log("PASS: global pause stopped polling; a changed reader was refused until same-path save re-pinned it. No real service was called.");

  await bb(labId, "home", "replace", "--reason", "Verify the home handoff");
  const newHome = JSON.parse(await bb(labId, "home", "--json")).threadId as string;
  assert.notEqual(newHome, homeThread);
  await until("replacement received the waiting raven", async () => (await timeline(newHome)).rows.some(
    row => row.text?.includes("Waiting ravens") && row.text.includes(other)));
  console.log("PASS: the replacement home’s first handoff included the still-waiting raven.");

  await settings("alwaysAsk=production,credential,send", "ravenPerHour=20");
  const work = (tool: string, input: unknown) => tell(askThread, `fixture-work ${JSON.stringify({ tool, input })}`);
  await work("close", { summary: "Fixture consent complete", notDone: "None", doneWhen: [] });
  const pendingClose = await until("second close card", async () => (await list()).find(row =>
    row.question === "Close this quest?" && row.id !== close.id));
  const offer = await until("second close offer", async () => posts().flatMap(row => row.asks ?? []).find(row =>
    row.question === "Close this quest?" && row.handle > 3));
  const marker = join(root, "unexpected-send");
  const stub = join(root, "bin/fixture-send");
  writeFileSync(stub, `#!/bin/sh\nprintf 'unexpected send' > "${marker}"\n`, { mode: 0o700 });
  await settings('sendCommands=[{"prefix":"fixture-send post"}]');
  await work("bash", { command: "fixture-send post" });
  const hold = await until("guard held fixture-send", async () => readGuardRecords(grantDirectory(scratch.labDataDir, askThread))
    .find(row => row.decision === "held" && row.match.kind === "send"));
  await work("grant", { digest: hold.match.act.digest });
  const pendingSend = await until("held send card", async () => (await list()).find(row => row.exact?.kind === "send"));
  await until("held send link in fake Slack", async () => posts().some(row => row.text?.includes("Open the card in bb to decide.")));
  page(wire("ambiguous-close", { kind: "answer", line: "1", ravenIds: [id] }));
  await until("numbered-form clarification", async () => posts().some(row => row.text?.includes("More than one card is open")));
  assert.equal((await readAsk(pendingClose.id)).answer, null);
  assert.equal((await readAsk(pendingSend.id)).answer, null);
  assert.equal(db.prepare("SELECT state FROM quests WHERE quest_id = ?").get(questId)?.state, "open");
  page(answer("numbered-close", offer.handle, "1"));
  await until("numbered close answer", async () => (await readAsk(pendingClose.id)).answer?.surface === "slack");
  await until("numbered close effect", async () => db.prepare("SELECT state FROM quests WHERE quest_id = ?").get(questId)?.state === "closed");
  assert.equal((await readAsk(pendingSend.id)).answer, null);
  assert.equal(existsSync(marker), false);
  console.log("PASS: bare 1 requested the numbered form and answered neither card; the numbered reply closed the quest without authorizing the send.");

  await tell(newHome, `fixture-work ${JSON.stringify({ tool: "bash", input: { command: "sleep 25" } })}`);
  await until("home busy", async () => JSON.parse(await bb("thread", "show", newHome, "--json")).thread.status === "active");
  page(wire("busy"));
  const busyNotice = () => posts().filter(row => row.body?.includes("the home Keeper is busy")).length;
  await until("home busy reply", async () => busyNotice() === 1);
  await setTimeout(5_500);
  assert.equal(busyNotice(), 1);
  console.log("PASS: busy home produced exactly one wait notice.");

  const archived = JSON.parse(await bb(labId, "start", "An archived Keeper fixture", "--project", project, "--json"));
  const archivedThread = archived.keeper.threadId as string;
  await until("Keeper idle", async () => JSON.parse(await bb("thread", "show", archivedThread, "--json")).thread.status === "idle");
  await bb("thread", "archive", archivedThread);
  await assert.rejects(tell(archivedThread, "Unexpected delivery"), error => /archived/i.test(String((error as { stderr?: string }).stderr)));
  const mail = { questId: archived.quest.questId, id: "archived-keeper-mail", notBefore: Date.now() };
  await rpc("delivery.enqueue", mail);
  const row = () => rpc<{ state: string; attempts: number }>("delivery.row", mail.id);
  await until("archive hold", async () => (await row()).state === "held");
  const held = await row();
  await setTimeout(5_500);
  assert.deepEqual(await row(), held);
  const history = await rpc<{ kind: string; detail: { id?: string } }[]>("delivery.history", mail.questId);
  assert.equal(history.filter(item => item.kind === "delivery-held" && item.detail.id === mail.id).length, 1);
  console.log("PASS: a real archived bb thread rejected input and Tavern held its delivery without retrying.");
} finally {
  try { await bb("project", "delete", project, "--yes", "--json"); }
  finally { await removeLab(scratch, lab); }
}
