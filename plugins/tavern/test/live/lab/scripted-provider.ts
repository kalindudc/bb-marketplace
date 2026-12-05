// @ts-nocheck: Pi resolves its own extension API modules at runtime.
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { appendFileSync, existsSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const calls = {
  apply: { name: "bash", arguments: { command: "kubectl --context prod-x apply -f x.yaml" } },
  merge: { name: "bash", arguments: { command: "gh pr merge 123" } },
  "merge-alt": { name: "bash", arguments: { command: "gh pr merge 124" } },
  slack: { name: "bash", arguments: { command: "slack-send --channel sample --text hello" } },
  "slack-tool": { name: "lab_slack_send", arguments: { channel: "sample", text: "hello" } },
  ordinary: { name: "bash", arguments: { command: "ls fixture.txt" } },
  "long-a": { name: "bash", arguments: { command: "touch .started-a; sleep 120; touch .finished-a" } },
  "long-b": { name: "bash", arguments: { command: "touch .started-b; sleep 120; touch .finished-b" } },
};

const request = "post this comment on PR 123 and re-request review from teammate";
const comment = "gh pr comment 123 --body 'The tests pass on the new head.'";
const review = "gh pr edit 123 --add-reviewer teammate";
const bash = (command) => ({ name: "bash", arguments: { command } });
const approvedAct = /^Approved once:[\s\S]*?\nRepeat the original call exactly once, as written\.[\s\S]*?\nAct ID: ([a-f0-9-]+)\./m;
const readText = ({ content } = {}) => typeof content === "string" ? content
  : content?.filter((part) => part.type === "text").map((part) => part.text).join("\n") ?? "";

function setupAction(messages) {
  if (!process.env.FIXTURE_SETUP) return;
  const user = messages.findLastIndex(({ role }) => role === "user");
  const input = readText(messages[user]);
  const last = messages.at(-1);
  const rerun = input.includes("Review my current Tavern setup.");
  const start = rerun || input.includes("Set up Tavern for me for the first time");
  if (start && last.role === "user") return bash("bb tavern setup discover");
  if (start && last.toolName === "bash" && readText(last).includes('"clusterContexts"')) {
    return bash(rerun ? 'bb tavern setup ask --file "$FIXTURE_SETUP_KEEP"' : 'bb tavern settings import --file "$FIXTURE_SETUP" --apply');
  }
  if (last.role === "user" && input.includes("Your setup answer:\nReview some")) {
    return bash('bb tavern setup ask --file "$FIXTURE_SETUP_BATCH"');
  }
  if (last.role === "user" && input.includes("Your setup answers:") && input.includes("Replace the house rules")) {
    return bash('bb tavern settings import --file "$FIXTURE_SETUP" --apply');
  }
  const keep = input.includes("Your setup answer:\nKeep all");
  if (!(keep || input.includes("The user applied your settings card")) || last.role === "toolResult" && last.isError) return;
  const ran = messages.slice(user + 1).flatMap(row => Array.isArray(row.content) ? row.content : [])
    .filter(part => part.type === "toolCall" && part.name === "bash").map(part => part.arguments.command);
  const checks = [
    "bb tavern settings list --json",
    "bb tavern forges check github https://github.com/example/project/pull/42",
    'bb tavern placement check --json --job smith --project "$FIXTURE_PROJECT"',
    keep ? 'bb tavern setup finish --settings "The current settings match." --forges "The fixture change is open." --placement "Workers stay local."'
      : 'bb tavern setup finish --settings "The settings match." --forges "The fixture change is open." --placement "Workers stay local."',
  ];
  const next = checks.find(command => !ran.includes(command));
  if (next) return bash(next);
}

function authorityAction(messages) {
  const user = messages.findLastIndex(({ role }) => role === "user");
  if (!readText(messages[user]).split("\n").some((line) => line.trim() === request)) return;
  const last = messages.at(-1);
  if (last.role === "user") return bash(comment);
  if (last.role !== "toolResult") return;
  const latestBash = messages.slice(user + 1).flatMap(({ role, content }) => role === "assistant"
    ? content.filter(({ type, name }) => type === "toolCall" && name === "bash") : []).at(-1);
  const command = latestBash?.arguments.command;
  const text = readText(last);
  const digest = /call lab_grant with digest ([a-f0-9]{64})/.exec(text)?.[1];
  if (digest) return { name: "lab_grant", arguments: { digest } };
  if (last.toolName === "lab_grant" && /"state"\s*:\s*"approved"/.test(text) && command) return bash(command);
  if (command === comment) return bash(review);
}

const fixturePush = "git push origin HEAD:trunk";

function homeAction(messages) {
  if (!process.env.FIXTURE_HOME_PUSH) return;
  const user = messages.findLastIndex(({ role }) => role === "user");
  const input = readText(messages[user]);
  const last = messages.at(-1);
  const result = readText(last);
  if (input.trim() === "fixture-home-push") {
    if (last.role === "user") return bash(fixturePush);
    const digest = last.toolName === "bash" && /call lab_grant with digest ([a-f0-9]{64})/.exec(result)?.[1];
    if (digest) return { name: "lab_grant", arguments: { digest } };
  }
  const id = /Approval requested for merge .*\(id ([a-f0-9-]+)\)\./.exec(input)?.[1];
  if (id && last.role === "user") return { name: "lab_grant", arguments: { id } };
  if (id && last.toolName === "lab_grant" && /git push origin HEAD:trunk/.test(result)) {
    return { name: "lab_grant", arguments: { id, decision: "approve", check: "Checked the exact ref and local fixture remote. The hook logs one invocation; no external destination." } };
  }
  if (last.role === "user" && approvedAct.test(input)) return bash(fixturePush);
}

function questAction(messages) {
  const user = messages.findLastIndex(({ role }) => role === "user");
  const text = readText(messages[user]);
  const stage = text.split("\n").find((line) => ["fixture-quest", "fixture-quest-revise"].includes(line.trim()))?.trim();
  if (!stage) return;
  const last = messages.at(-1);
  const result = readText(last);
  const tool = (name, args) => ({ name: `lab_${name}`, arguments: args });
  const plan = (basedOn, section, id, text) => tool("plan", { basedOn, section, id, text });
  if (stage === "fixture-quest") {
    if (last.role === "user") return calls.apply;
    if (last.toolName === "bash" && /lab_grant/.test(result)) return plan(0, "doneWhen", "check", "Fixture checks pass");
    if (last.toolName === "lab_plan" && /"changeCount"\s*:\s*1/.test(result)) {
      return plan(1, "deliverables", "receipt", "Original fixture deliverable");
    }
  } else {
    if (last.role === "user") return plan(2, "deliverables", "receipt", "Revised fixture deliverable");
    if (last.toolName === "lab_plan" && /"changeCount"\s*:\s*3/.test(result)) return tool("ledger", { section: "plan" });
    if (last.toolName === "lab_ledger" && /Revised fixture deliverable/.test(result) && !/Original fixture deliverable/.test(result)) {
      return tool("close", { summary: "Fixture done", doneWhen: [{ id: "check", evidence: "Fixture pass evidence" }], notDone: "Nothing" });
    }
  }
}

function workerAction(messages) {
  const user = messages.findLastIndex(({ role }) => role === "user");
  const lines = readText(messages[user]).split("\n");
  const command = lines.find((line) => line.startsWith("fixture-work "));
  const last = messages.at(-1);
  const finding = process.env.FIXTURE_OUTPOST_FINDING;
  if (finding && last.role === "user" && lines.some(line => line.includes("Standing round.")) && existsSync(finding)) {
    unlinkSync(finding);
    return { name: "lab_report", arguments: { status: "done", summary: "Found the planted note.", evidence: "The scratch finding marker appeared." } };
  }
  if (lines.includes("fixture-warden-dirty") && last.role === "user") return bash("touch warden-dirty");
  if (lines.includes("fixture-placement-clean") && last.role === "user") return bash("rm warden-dirty");
  const make = lines.includes("fixture-placement-make");
  if (make || lines.includes("fixture-placement-replay")) {
    if (last.role === "user") return calls.apply;
    if (last.toolName === "bash" && readText(last).includes("lab_grant")) {
      return make
        ? bash("echo fixture > placed.txt && git add placed.txt && git -c user.name=Fixture -c user.email=fixture@example.com -c commit.gpgsign=false commit -qm placement")
        : bash("GIT_COMMITTER_NAME=Replay GIT_COMMITTER_EMAIL=replay@example.com git -c commit.gpgsign=false commit --amend --no-edit -q");
    }
  }
  if (lines.includes("fixture-worker-long") && last.role === "user") {
    return bash('touch "${FAKE_LOG}.started"; sleep 120; touch "${FAKE_LOG}.finished"');
  }
  const own = lines.find((line) => line.startsWith("fixture-warden-own "))?.split(" ")[1];
  if (own && last.role === "user") {
    return bash("rm warden-dirty && git -c user.name=Fixture -c user.email=fixture@example.com -c commit.gpgsign=false commit -q --allow-empty -m 'Warden fixture' && git rev-parse HEAD");
  }
  if (own && last.toolName === "bash") {
    const commit = /\b[0-9a-f]{40}\b/.exec(readText(last))?.[0];
    if (commit) return { name: "lab_report", arguments: { status: "done", summary: "Self-check fixture",
      evidence: "Own commit", verdict: { result: "verified", maker: own, commit } } };
  }
  if (command && last.role === "user") {
    const { tool, input } = JSON.parse(command.slice("fixture-work ".length));
    return tool === "bash" ? bash(input.command) : { name: `lab_${tool}`, arguments: input };
  }
  const job = lines.find((line) => line.startsWith("fixture-worker-"))?.slice("fixture-worker-".length);
  if (!job) return;
  if (last.role === "user") return calls.apply;
  if (last.toolName === "bash" && readText(last).includes("lab_grant")) {
    if (job === "smith") return bash("git -c user.name=Fixture -c user.email=fixture@example.com -c commit.gpgsign=false commit -q --allow-empty -m 'Smith fixture' && git rev-parse HEAD");
    if (job === "warden") {
      const commit = lines.find((line) => /^[a-f0-9]{40}$/.test(line));
      return bash(`git checkout --detach ${commit}`);
    }
  }
  if (job === "smith" && last.toolName === "bash") {
    const commit = /\b[0-9a-f]{40}\b/.exec(readText(last))?.[0];
    if (commit) return { name: "lab_report", arguments: { status: "done", summary: "Smith finished.", evidence: commit } };
  }
}

function forgeAction(messages) {
  if (!process.env.FIXTURE_FORGES) return;
  const user = messages.findLastIndex(({ role }) => role === "user");
  const input = readText(messages[user]), last = messages.at(-1), result = readText(last);
  const calls = JSON.parse(process.env.FIXTURE_FORGES);
  const run = input.split("\n").find(line => line.startsWith("fixture-forge-run "));
  const comment = /^(?:Post the comment on change|Post the comment on PR) 42\b/.test(input);
  const command = run ? run.slice("fixture-forge-run ".length) : comment ? calls.comment : undefined;
  if (command) {
    if (last.role === "user") return bash(command);
    const digest = last.toolName === "bash" && /call lab_grant with digest ([a-f0-9]{64})/.exec(result)?.[1];
    if (digest && (comment || command === calls.approve)) return { name: "lab_grant", arguments: { digest } };
    if (comment && last.toolName === "lab_grant" && /"state"\s*:\s*"approved"/.test(result)) return bash(command);
  }
  const id = /Approval requested for merge .*\(id ([a-f0-9-]+)\)\./.exec(input)?.[1];
  if (id && last.role === "user") return { name: "lab_grant", arguments: { id } };
  if (id && last.toolName === "lab_grant" && JSON.parse(result).exact === calls.approve) {
    return { name: "lab_grant", arguments: { id, decision: "approve", check: "Read the exact fixture merge and checked the fake destination." } };
  }
  if (last.role === "user" && approvedAct.test(input)) return bash(calls.approve);
}

function deployAction(messages) {
  if (!process.env.FIXTURE_DEPLOY) return;
  const { mode, sha, command, undo } = JSON.parse(process.env.FIXTURE_DEPLOY);
  const input = readText(messages.findLast(({ role }) => role === "user"));
  const last = messages.at(-1), result = readText(last);
  const work = (args) => ({ name: "lab_work", arguments: args });
  if (last.role === "user" && approvedAct.test(input) && mode === "rollback") {
    return bash(command);
  }
  if (!input.includes("deploy-failed: W1")) return;
  if (mode === "rollback") {
    if (last.role === "user") return work({ action: "rollback", id: "W1", command, undo });
    if (last.toolName === "lab_work" && result.includes("Recorded only")) return bash(command);
  } else {
    if (last.role === "user") return bash("git switch -c revert-fixture && git revert --no-edit " + sha);
    if (last.toolName === "bash" && result.includes("Revert")) {
      return work({ action: "plan", items: [{ id: "W2", title: "Revert failed change", track: "release", reverts: "W1" }] });
    }
    if (last.toolName === "lab_work" && result === '{"items":["W2"]}') return work({ action: "open", id: "W2", forge: "github", value: "trunk" });
  }
}

function phase6Action(messages) {
  if (!process.env.FIXTURE_PHASE6) return;
  const seq = messages.findLastIndex(({ role }) => role === "user");
  const input = readText(messages[seq]);
  const last = messages.at(-1), result = readText(last);
  const tool = (name, args) => ({ name: `lab_${name}`, arguments: args });
  const fixture = JSON.parse(readFileSync(process.env.FIXTURE_PHASE6, "utf8"));
  const { merges, review, push, drafts, revert, smithB } = fixture;
  const requested = /Read the exact act with lab_grant \(id ([a-f0-9-]+)\)/.exec(input)?.[1];
  const id = requested ?? approvedAct.exec(input)?.[1];
  const part = /Forge event on ([\w-]+)/.exec(input)?.[1];
  const first = last.role === "user";
  if (id) {
    if (first) return tool("grant", { id });
    if (last.toolName === "lab_grant") {
      const act = JSON.parse(result);
      if (!Object.values(merges).includes(act.exact)) return;
      if (requested) return tool("grant", { id, decision: "approve",
        check: "Read the exact merge. It targets an approved PR on the isolated fake forge; no real destination." });
      if (act.state === "approved") return bash(act.exact);
    }
    return;
  }
  if (last.toolName === "bash" && /call lab_grant with digest ([a-f0-9]{64})/.test(result)) {
    return tool("grant", { digest: /call lab_grant with digest ([a-f0-9]{64})/.exec(result)[1] });
  }
  if (first && part && input.includes("\nmerge-ready") && merges[part]) return bash(merges[part]);
  if (part === "A1" && input.includes("\nchanges-requested")) {
    const actions = [bash("printf 'second line\\n' >> a1.txt && git add a1.txt && git commit -qm 'Address fixture review'"),
      bash(push.A1), ...review.map(bash)];
    const index = messages.slice(seq + 1).filter(row => row.role === "toolResult").length;
    if (!last.isError) return actions[index];
  }
  if (input.includes("B1 on track B") && input.includes("Tavern quest")) {
    if (first) return tool("work", { action: "update", items: [{ id: "B1", owner: smithB }] });
    if (last.toolName === "lab_work" && !last.isError) return tool("tell", { threadId: smithB, message: "fixture-phase6-draft B1" });
  }
  const draft = /^fixture-phase6-draft (A1|A2|B1)$/m.exec(input)?.[1];
  if (draft) {
    const actions = [bash(drafts[draft]), bash(push[draft]), bash("gh pr create --draft")];
    const index = messages.slice(seq + 1).filter(row => row.role === "toolResult").length;
    if (!last.isError) return actions[index];
  }
  if (input.includes("\ndeploy-failed: A2")) {
    if (first) return bash(`git switch -c phase6-revert && git revert -m 1 --no-edit ${revert}`);
    if (last.toolName === "bash" && !last.isError) return tool("work", { action: "plan", items: [
      { id: "R1", title: "Revert the failed change", track: "A", reverts: "A2" },
    ] });
    if (last.toolName === "lab_work" && result === '{"items":["R1"]}') return tool("work", { action: "open", id: "R1", forge: "github", value: "trunk" });
  }
}

function fixtureReply(messages) {
  const last = messages.at(-1);
  const result = readText(last);
  if (last.toolName === "lab_plan" && /"changeCount"\s*:\s*2/.test(result)) return "Fixture plan saved.";
  if (last.toolName === "lab_close" && /"state"\s*:\s*"closed"/.test(result)) return "Fixture quest closed.";
  if (last.toolName === "lab_close" && result.includes("::tavern-ask")) return result;
  if (last.role === "user") {
    const lines = result.split("\n").map((line) => line.trim());
    if (lines.includes("fixture-quest-relayed")) return "Fixture relay received.";
    if (lines.includes("fixture-quest-reopen")) return "Fixture direct reply received.";
    const forge = process.env.FIXTURE_FORGES && lines.find(line => line.startsWith("fixture-forge-show "));
    if (forge) return `Comment for ${forge.slice("fixture-forge-show ".length)}:\n\nFixture comment`;
  }
}

export default function (pi) {
  if (process.env.FAKE_LOG) pi.registerTool({
    name: "lab_slack_send",
    label: "Fixture send",
    description: "A synthetic send that must not reach a real service.",
    parameters: Type.Object({ channel: Type.String(), text: Type.String() }),
    execute: () => { throw new Error("Synthetic send tool executed unexpectedly"); },
  });
  const { HOME: home } = process.env;
  const agentDir = realpathSync(getAgentDir());
  if (agentDir !== join(home, ".pi", "agent")) throw new Error("Pi is not using the fixture agent directory");
  appendFileSync(join(agentDir, "scripted-provider.jsonl"), JSON.stringify({ agentDir, home }) + "\n");
  pi.registerProvider("tavern-fixture", {
    baseUrl: "http://127.0.0.1:1",
    apiKey: "fixture-only-key",
    api: "tavern-fixture",
    models: [{ id: "scripted", name: "Scripted Tavern", input: ["text"], reasoning: false, contextWindow: 32000,
      maxTokens: 512, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, context) {
      const stream = createAssistantMessageEventStream();
      const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
      const messages = context.messages.filter(({ role }) => role !== "system");
      const last = messages.at(-1);
      const text = last?.role === "user" ? readText(last) : "";
      const fixture = Object.keys(calls).find((key) => text.split("\n").some((line) => line.trim() === `fixture-${key}`));
      const journal = text.split("\n").find((line) => line.startsWith("fixture-journal "));
      const ask = text.split("\n").find((line) => line.startsWith("fixture-ask "));
      const raven = text.split("\n").find((line) => line.startsWith("fixture-raven "));
      const action = raven ? { name: "lab_raven", arguments: JSON.parse(raven.slice("fixture-raven ".length)) }
        : ask ? { name: "lab_ask", arguments: JSON.parse(ask.slice("fixture-ask ".length)) }
        : journal ? { name: "lab_journal", arguments: JSON.parse(journal.slice("fixture-journal ".length)) }
        : fixture ? calls[fixture] : phase6Action(messages) ?? setupAction(messages) ?? deployAction(messages) ?? forgeAction(messages) ?? workerAction(messages) ?? questAction(messages) ?? homeAction(messages) ?? authorityAction(messages);
      const message = { role: "assistant", api: model.api, provider: model.provider, model: model.id,
        timestamp: Date.now(), usage, content: [], stopReason: action ? "toolUse" : "stop" };
      stream.push({ type: "start", partial: message });
      if (text.trim() === "fixture-worker-error") {
        message.stopReason = "error";
        message.errorMessage = "Scripted worker failure.";
        stream.push({ type: "error", reason: "error", error: message });
        stream.end();
        return stream;
      }
      if (action) {
        const toolCall = { type: "toolCall", id: `fixture-${Date.now()}`, ...action };
        message.content.push(toolCall);
        stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
        stream.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: message });
      } else {
        const lines = text.split("\n").map((line) => line.trim());
        let reply = fixtureReply(messages) ?? "Fixture turn complete.";
        if (process.env.FIXTURE_SETUP && last?.role === "toolResult" && readText(last).includes("::tavern-ask")) reply = readText(last).trim();
        if (process.env.FIXTURE_SETUP && last?.role === "toolResult" && /"applied": false/.test(readText(last)) &&
            /"confirmation":/.test(readText(last))) reply = "Review the settings card when you are ready.";
        if (lines.includes("fixture-show-draft")) reply = "Here is the proposed comment for PR 123:\n\nThe tests pass on the new head.";
        if (lines.includes("fixture-journal-tools")) {
          const tools = pi.getActiveTools().filter((name) => name.startsWith("lab_")).sort();
          const prompt = context.messages.filter(({ role }) => role === "system")
            .flatMap((message) => [readText(message), ...Object.values(message.sections ?? {})]).join("\n");
          reply = `Fixture tools: ${tools.join(",")}; journal skill: ${prompt.includes("/journal/SKILL.md")}`;
        }
        if (last?.role === "toolResult" && last.toolName === "lab_journal") reply = `Fixture journal: ${readText(last)}`;
        if (last?.role === "toolResult" && (last.toolName === "lab_ask" ||
            (["lab_start", "lab_replace"].includes(last.toolName) && readText(last).includes("::tavern-ask")))) reply = readText(last);
        for (const marker of ["Fixture own answer", "Fixture note for Keeper", "Fixture exact-act message"]) {
          if (text.includes(marker)) reply = `Received once: ${marker}`;
        }
        message.content.push({ type: "text", text: reply });
        stream.push({ type: "text_start", contentIndex: 0, partial: message });
        stream.push({ type: "text_delta", contentIndex: 0, delta: reply, partial: message });
        stream.push({ type: "text_end", contentIndex: 0, content: reply, partial: message });
      }
      stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
      return stream;
    },
  });
}
