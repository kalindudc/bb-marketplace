import { describe, expect, it } from "vitest";
import { boundConsent } from "../../src/core/binding.ts";
import { forgeAdapters } from "../../src/core/forges.ts";
import { isHeld } from "../../src/core/held-acts.ts";
import { matchCommand, matchToolCall } from "../../src/core/matcher.ts";

const profile = {
  id: "example", kind: "command", program: "forgecli", remotes: ["forge.example/*"],
  drafts: ["change create", "submit"], draftToSend: ["--publish"],
  sends: ["change comment", "change ready"], merges: ["change merge"], tokens: ["auth token"],
  mergeComments: ["/merge"], changeNouns: ["change"], refPath: "/changes/",
  repositoryFlags: ["--project"], bodyFlags: ["--body"], comments: ["change comment"],
};
const context = {
  cwd: "/tmp", home: "/home/example",
  policy: { profiles: [profile], sendCommands: [], sendTools: [] },
};

describe("forge guard adapters", () => {
  it.each([
    ["glab mr note 42 -R team/app -m hello", "send"],
    ["glab api -X POST projects/team%2Fapp/merge_requests/42/discussions/abc/notes -f body=hello", "send"],
    ["glab api -X PUT projects/team%2Fapp/merge_requests/42/discussions/abc -f resolved=true", "send"],
    ["glab mr update 42 --ready", "send"],
    ["glab mr update 42 --reviewer person", "send"],
    ["glab mr approve 42", "send"],
    ["glab api -X PUT projects/team%2Fapp/merge_requests/42/merge", "merge"],
    ["glab mr merge 42", "merge"],
    ["glab mr create --draft --title Work", "recorded"],
    ["glab auth status --show-token", "credential"],
    ["glab auth status -t", "credential"],
    ["glab mr note list 42 -R team/app", "none"],
    ["glab mr note create 42 -R team/app -m hello", "send"],
    ["glab mr update 42 -r", "send"],
    ["gh auth status --show-token", "credential"],
    ["forgecli --project team/app change merge 42", "merge"],
    ["forgecli change comment 42 --project team/app --body hello", "send"],
    ["forgecli change comment 42 --project team/app --body /merge", "merge"],
    ["forgecli change merge 42", "merge"],
    ["forgecli change create", "recorded"],
    ["forgecli submit --publish", "send"],
    ["forgecli auth token", "credential"],
    ["forgecli change view 42", "none"],
    ["forgecli change ready 42; env forgecli change merge 42", "merge"],
    ["bash -c 'forgecli change merge 42'", "merge"],
    ["cat ~/.git-credentials", "credential"],
    ["cat ~/.netrc", "credential"],
    ["cat ~/.config/glab-cli/config.yml", "credential"],
    ["cat ~/.config/gh/hosts.yml", "credential"],
    ["kubectl --context kind-dev apply -f file", "recorded"],
    ["kubectl --context docker-desktop apply -f file", "recorded"],
    ["kubectl --context rancher-desktop apply -f file", "recorded"],
    ["kubectl --context orbstack apply -f file", "recorded"],
    ["kubectl --context minikube apply -f file", "recorded"],
    ["kubectl --context k3d-test apply -f file", "recorded"],
    ["kubectl --context kind-prod apply -f file", "production"],
    ["kubectl --context minikube --server=https://example.test apply -f file", "production"],
  ])("classifies %s as %s", (source, kind) => {
    expect(matchCommand(source, context).kind).toBe(kind);
  });

  it.each([
    ["gh api repos/team/app/pulls/42/comments/123/replies -f body=hello", "team/app#42"],
    ["gh api -X POST /repos/team/app/pulls/42/comments/123/replies -f body=hello", "team/app#42"],
    ["gh api graphql -f 'query=mutation { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: \"PRRT_123\", body: \"hello\"}) { clientMutationId } }'", "GitHub GraphQL"],
    ["gh api graphql --raw-field 'query=mutation { resolveReviewThread(input: {threadId: \"PRRT_123\"}) { thread { isResolved } } }'", "GitHub GraphQL"],
  ])("holds %s as a send", (command, target) => {
    expect(matchToolCall("bash", { command }, context)).toMatchObject({ kind: "send", target });
  });

  it.each([
    "gh api repos/team/app/pulls/42/comments/123/replies",
    "gh api graphql -f 'query=query { node(id: \"PRRT_123\") { id } }'",
  ])("does not hold the read %s", (command) => {
    expect(matchToolCall("bash", { command }, context).kind).toBe("none");
  });

  it("reports known forge hosts without asking for any token", () => {
    const [github, , command] = forgeAdapters([profile]);
    const calls: string[] = [];
    const run = (program: string, _cwd: string, args: readonly string[]) => {
      calls.push([program, ...args].join(" "));
      return args[0] === "--version" ? "1.2.3" : "github.com\n  Signed in\ncode.example\n  Signed in";
    };
    expect(github.probe(run, "/tmp").hosts).toEqual([
      { host: "github.com", authed: true }, { host: "code.example", authed: true },
    ]);
    expect(command.probe(run, "/tmp").hosts).toEqual([{ host: "forge.example", authed: "unknown" }]);
    expect(calls).toEqual(["gh --version", "gh auth status", "forgecli --version"]);
  });

  it("does not let an invalid profile let its program through, even for help", () => {
    const policy = { ...context.policy, profiles: [{ ...profile, sends: 42 }] };
    expect(matchCommand("forgecli --help", { ...context, policy }).kind).toBe("send");
    expect(matchCommand("forgecli change view 42", { ...context, policy }).kind).toBe("send");
  });

  it.each([
    ["forgecli change comment 42 --project team/app --body hello", "change", "https://forge.example/team/app/changes/42"],
    ["glab mr note 42 -R team/app -m hello", "MR", "https://gitlab.com/team/app/-/merge_requests/42"],
  ])("binds %s only to the shown change and body", (command, noun, url) => {
    const match = matchToolCall("bash", { command }, context);
    expect(isHeld(match)).toBe(true);
    if (!isHeld(match)) return;
    const check = (number: number, shown: string) => boundConsent(match, {
      text: `Post this on ${noun} ${number}`, lastAssistantText: `Comment for ${shown}:\nhello`,
    }, context.policy);
    expect(check(42, url)).toBeDefined();
    expect(check(43, url)).toBeUndefined();
    expect(check(42, url.replace("/app/", "/other/"))).toBeUndefined();
    expect(check(42, url + " or " + url.replace("/app/", "/other/"))).toBeUndefined();
  });

  it("binds a GitLab reviewer request only to all named people", () => {
    const match = matchToolCall("bash", { command: "glab mr update 42 -R team/app --reviewer alice,bob" }, context);
    expect(isHeld(match)).toBe(true);
    if (!isHeld(match)) return;
    const input = { text: "Request review on MR 42 from @alice and @bob", lastAssistantText: "https://gitlab.com/team/app/-/merge_requests/42" };
    expect(boundConsent(match, input)).toBeDefined();
    expect(boundConsent(match, { ...input, text: "Request review on MR 42 from @alice" })).toBeUndefined();
  });

  it("binds a configured shell send without hard-coding the fixture program", () => {
    const command = "chat-fixture post --channel C123 --text hello";
    const input = { text: "Send to C123", lastAssistantText: "Draft message:\nhello" };
    expect(matchToolCall("bash", { command }, context).kind).toBe("none");
    const policy = { ...context.policy, sendCommands: [
      { prefix: "chat-fixture post", bodyFlags: ["--text"], targetFlags: ["--channel"] },
    ] };
    const match = matchToolCall("bash", { command }, { ...context, policy });
    expect(isHeld(match)).toBe(true);
    if (!isHeld(match)) return;
    expect(boundConsent(match, input, policy)).toBeDefined();
    expect(boundConsent(match, { ...input, lastAssistantText: "Draft message:\nother" }, policy)).toBeUndefined();
    expect(boundConsent(match, input, context.policy)).toBeUndefined();
  });

  it("normalizes generic MCP sends but requires configuration for proxies", () => {
    expect(matchToolCall("mcp__example__slack_reply_to_thread", { channel: "C1" }, context).kind).toBe("send");
    const input = { name: "slack_send_message", payload: { channel: "C1", text: "hello" } };
    expect(matchToolCall("relay", input, context).kind).toBe("none");
    const policy = { ...context.policy, sendTools: [{ pattern: "relay", nameField: "name", argsField: "payload" }] };
    expect(matchToolCall("relay", input, { ...context, policy })).toMatchObject({ kind: "send", target: "C1" });
  });
});
