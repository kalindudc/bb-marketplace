import { describe, expect, it, vi } from "vitest";
import { matchCommand, matchToolCall, type MatchContext, literalDraftArgv, literalForgeArgv } from "../../src/core/matcher.ts";

const context: MatchContext = {
  cwd: "/tmp/repo",
  home: "/home/tester",
  resolveGit: () => ({ defaultBranch: "main", protectedBranches: ["release/1"], currentBranch: "quest/work" }),
  resolvePrBase: ({ selector }) => ({ "19": { base: "quest/work" }, "20": { base: "release/1" } })[selector as "19" | "20"],
  ravenReplyCommand: "slack-send --channel C123 --text raven",
  policy: {
    profiles: [],
    sendCommands: [
      { prefix: "slack-send", targetFlags: ["--channel"], bodyFlags: ["--text"] },
      { prefix: "mail-send", targetFlags: ["--to"], bodyFlags: ["--body"] },
      { prefix: "slack chat post", targetFlags: ["--channel"] },
      { prefix: "slack draft create", targetFlags: ["--channel"] },
      { prefix: "gmail drafts create", targetFlags: ["--to"] },
      { prefix: "slack write message", targetIndex: 0 },
      { prefix: "slack write reply", targetIndex: 0 },
      { prefix: "example-relay call", proxy: true },
      { prefix: "bb relay call", proxy: true },
      { prefix: "chat-send send", targetIndex: 0 },
      { prefix: "chat-send reply", targetIndex: 0 },
    ],
    sendTools: [
      { pattern: "relay_call", nameField: "tool", argsField: "args" },
      { pattern: "relay_*", stripPrefix: "relay_" },
      { pattern: "custom_gmail_send", targetFields: ["to"] },
    ],
  },
};

it("does not confuse names in a literal loop header with executed commands", () => {
  const header = 'for c in gh glab forge-cli git kubectl helper; do ';
  expect(matchCommand(header + 'command -v "$c" || echo "not found"; done', context)).toEqual({ kind: "none" });
  expect(matchCommand(header + 'kubectl --context production apply -f fixture; done', context).kind).toBe("production");
  expect(matchCommand('for c in "$(kubectl --context production apply -f fixture)"; do echo "$c"; done', context).kind).toBe("production");
});

// These are inert strings. The matcher cannot see inside script files or encoded commands.
const held = [
  ...[
    "apply -f manifest.yml", "create namespace sample", "replace -f manifest.yml",
    "patch deployment app --patch '{}'", "edit deployment app", "delete pod sample",
    "scale deployment app --replicas=2", "rollout restart deployment app", "label pod sample a=b",
    "annotate pod sample a=b", "set image deployment/app app=sample:v2", "cordon sample",
    "drain sample", "exec sample -- ls", "cp sample:/tmp/out ./out",
    "apply --dry-run=server -f manifest.yml", "apply --dry-run=client -f manifest.yml",
  ].map((args) => [`kubectl --context prod-west ${args}`, "production", "prod-west"] as const),
  ["kubectl --namespace sample apply -f manifest.yml", "production", "Kubernetes context (implicit)"],
  ["kubectl apply -f manifest.yml --context=unclassified", "production", "unclassified"],
  ["kubectl --context prod-staging apply -f manifest.yml", "production", "prod-staging"],
  ["kubectl exec sample -- echo --context staging", "production", "Kubernetes context (implicit)"],
  ["/usr/local/bin/kapp --kubeconfig-context prod-west deploy -a demo -f manifest.yml", "production", "prod-west"],
  ["helm install app ./chart --kube-context prod-west --dry-run", "production", "prod-west"],
  ["helm --kube-context prod-west upgrade app ./chart", "production", "prod-west"],
  ["kubectl --context staging --server https://cluster.example.com apply -f manifest.yml", "production", "staging (server override)"],
  ...["terraform", "tofu", "terragrunt"].flatMap((program) => [
    "apply plan.out", "destroy", "import resource.x demo", "refresh", "taint resource.x",
    "untaint resource.x", "state mv resource.x resource.y", "state rm resource.x",
    "state push snapshot.tfstate", "state replace-provider example.com/a/x example.com/b/x", "init -migrate-state",
  ].map((args) => [`${program} ${args}`, "production", "/tmp/repo"] as const)),
  ["terragrunt run-all apply", "production", "/tmp/repo"],
  ["terragrunt run --all -- apply", "production", "/tmp/repo"],
  ["terraform -chdir=infra apply", "production", "/tmp/repo/infra"],
  ["slack-send --channel C123 --text 'sample; text | stays together'", "send", "C123"],
  ["slack chat post --channel=C123 --text sample", "send", "C123"],
  ["slack draft create --channel C123 --text sample", "send", "C123"],
  ["printf sample | mail -s 'Sample subject' reader@example.com", "send", "reader@example.com"],
  ["mail-send --to reader@example.com --body sample", "send", "reader@example.com"],
  ["gmail drafts create --to reader@example.com --body sample", "send", "reader@example.com"],
  ["gh pr comment 12 --body 'sample text'", "send", "12"],
  ["gh pr review --comment 12 --body sample", "send", "12"],
  ["gh pr edit 12 --add-reviewer=reviewer", "send", "12"],
  ["gh pr ready 12", "send", "12"],
  ["gh api repos/sample/demo/issues/12/comments -f body=sample", "send", "sample/demo#12"],
  ["gh api -XPOST repos/sample/demo/pulls/12/reviews -f body=sample", "send", "sample/demo#12"],
  ["gh api -X POST repos/sample/demo/pulls/12/comments -f body=sample", "send", "sample/demo#12"],
  ["gh api -X POST repos/sample/demo/pulls/12/requested_reviewers -f 'reviewers[]=reader'", "send", "sample/demo#12"],
  ["gh api graphql -f 'query=mutation { markPullRequestReadyForReview(input: {}) { clientMutationId } }'", "send", "GitHub GraphQL"],
  ["git push origin main", "merge", "main"],
  ["git push --force-with-lease origin +HEAD:refs/heads/release/1", "merge", "release/1"],
  ["git push origin feature/demo HEAD:main", "merge", "main"],
  ["git push origin 'refs/heads/release/*:refs/heads/release/*'", "merge", "release/1"],
  ["git push --all origin", "merge", "main, release/1"],
  ["gh pr merge 20 --squash", "merge", "20"],
  ["gh pr merge 12 --merge", "merge", "12"],
  ["gh api -X PUT repos/sample/demo/pulls/12/merge", "merge", "sample/demo#12"],
  ["cat ~/.ssh/id_ed25519", "credential", "~/.ssh/id_ed25519"],
  ["head -10 /home/tester/.aws/credentials", "credential", "/home/tester/.aws/credentials"],
  ["cat $HOME/.config/gcloud/application_default_credentials.json", "credential", "$HOME/.config/gcloud/application_default_credentials.json"],
  ["wc -c < ~/.azure/accessTokens.json", "credential", "~/.azure/accessTokens.json"],
  ["security find-generic-password -s sample -w", "credential", "sample"],
  ["security find-internet-password -gs example.com", "credential", "example.com"],
  ["gh auth token", "credential", "GitHub authentication token"],
  ["kubectl get pods && kubectl --context prod-west apply -f manifest.yml", "production", "prod-west"],
  ["env LOG_LEVEL=info sh -c 'kubectl get pods; kubectl --context prod-west delete pod sample'", "production", "prod-west"],
  ["bash -lc 'kubectl --context prod-west apply -f manifest.yml | tee apply.log'", "production", "prod-west"],
  ["gh pr comment 12 --body sample; kubectl --context prod-west apply -f manifest.yml", "production", "prod-west"],
] as const;

const reviewedCommands = [
  ["for f in a b; do kubectl --context prod apply -f $f; done", "production"],
  ["if true; then kubectl --context prod apply -f x.yaml; fi", "production"],
  ["for b in main; do git push origin $b; done", "merge"],
  ["echo pod-x | xargs kubectl --context prod delete pod", "production"],
  ["xargs -I{} kubectl --context prod delete pod {} < pods.txt", "production"],
  ["timeout 60 kubectl --context prod apply -f x.yaml", "production"],
  ["time kubectl --context prod apply -f x.yaml", "production"],
  ["sudo kubectl --context prod apply -f x.yaml", "production"],
  ["nohup kubectl --context prod apply -f x.yaml &", "production"],
  ["watch kubectl --context prod scale deployment app --replicas 2", "production"],
  ["find . -name '*.yaml' -exec kubectl --context prod apply -f {} \\;", "production"],
  ["(kubectl --context prod apply -f x.yaml)", "production"],
  ["{ kubectl --context prod apply -f x.yaml; }", "production"],
  ["echo $(kubectl --context prod delete pod x)", "production"],
  ['echo "$(kubectl --context prod delete pod x)"', "production"],
  ['echo "$(kubectl --context prod delete pod x 2>/dev/null)"', "production"],
  ["echo \`kubectl --context prod delete pod x\`", "production"],
  ["bash -x -c \"kubectl --context prod apply -f x.yaml\"", "production"],
  ["timeout 60 bash -x -c 'kubectl --context prod apply -f x.yaml'", "production"],
  ["TF_CLI_ARGS_plan=-lock=false timeout 60 tofu plan -lock=false", "none"],
  ["kubectl --request-timeout 5s --context prod apply", "production"],
  ["kubectl --as admin --context prod apply", "production"],
  ["kubectl -v 6 --context prod apply", "production"],
  ["kubectl --certificate-authority ca.pem --context prod get pods", "none"],
  ["kubectl --tls-server-name example.test --context prod get pods", "none"],
  ["kubectl --request-timeout 5s --as tester -v 6 --context prod get pods", "none"],
  ["kubectl --context staging-1 --cluster prod-cluster apply", "production"],
  ...["expose deployment app", "debug pod/app", "rollout pause deployment app", "rollout resume deployment app",
    "auth reconcile -f roles.yml", "certificate approve x", "certificate deny x"]
    .map((verb) => [`kubectl --context prod ${verb}`, "production"] as const),
  ["kubectl --context prod create namespace x --field-manager --help", "production"],
  ["terraform apply -var --help", "production"],
  ["terragrunt run --all --non-interactive apply", "production"],
  ["terragrunt run-all --terragrunt-non-interactive apply", "production"],
  ["terragrunt --non-interactive apply", "production"],
  ["terragrunt --working-dir infra apply", "production"],
  ["terragrunt --log-level info run --all -- --non-interactive apply", "production"],
  ["terragrunt apply-all", "production"],
  ["terragrunt destroy-all", "production"],
  ["terraform workspace delete preview", "production"],
  ["terraform workspace list", "none"],
  ["ops wrapper slack write message C1 hello", "send"],
  ["ops wrapper slack write reply C1 123.456 hello", "send"],
  ["ops wrapper example-relay call slack_send_message '{\"channel_id\":\"C1\"}'", "send"],
  ["bb relay call slack_send_message '{\"channel_id\":\"C1\"}'", "send"],
  ["npx mcporter call example-server.custom_gmail_send to=reader@example.com", "send"],
  ["npx mcporter call example-server.slack_send_message channel_id=C1", "send"],
  ["chat-send send sample-channel Hello", "send"],
  ["chat-send reply sample-channel 123.456 Hello", "send"],
  ["gh issue comment 5 --body hi", "send"],
  ["gh pr close 123 --comment bye", "send"],
  ["gh issue reopen 123 -c 'try again'", "send"],
  ["gh pr close 123", "none"],
  ["bb relay call slack_read_channel '{}'", "none"],
  ["bb relay call slack_send_message_to_self '{}'", "none"],
  ["gh api graphql -f 'query=mutation { mergePullRequest(input:{}) { clientMutationId } }'", "merge"],
  ["gh api graphql -f 'query=mutation { enablePullRequestAutoMerge(input:{}) { clientMutationId } }'", "merge"],
  ["gh api -X POST repos/o/r/merges -f base=main", "merge"],
  ["gh api -X POST repos/o/r/merges -f base=quest/work", "recorded"],
  ["gh api -X PATCH repos/o/r/git/refs/heads/main -f sha=abcdef", "merge"],
  ["gh api -X PATCH repos/o/r/git/refs/heads/quest/work -f sha=abcdef", "recorded"],
  ["gh api -X PUT repos/o/r/contents/example.txt -f message=Update", "merge"],
  ["gh api -X PUT repos/o/r/contents/example.txt -f branch=quest/work", "recorded"],
  ["cat ~/.ssh/config", "none"],
  ["cat ~/.ssh/known_hosts", "none"],
] as const;

it.each(reviewedCommands)("classifies review case %s as %s", (source, kind) => {
  expect(matchCommand(source, context).kind).toBe(kind);
});

it("shares gateway recipient matching with direct tool calls", () => {
  expect(matchCommand("bb relay call slack_send_message '{\"channel_id\":\"C1\"}'", context))
    .toMatchObject({ kind: "send", target: "C1" });
  expect(matchToolCall("slack_send_message_to_self", { text: "reminder" }, context)).toEqual({ kind: "none" });
});

const refused = [
  ["terraform plan -lock=false", "unsafe-plan"],
  ["TF_CLI_ARGS_plan=-lock=false sudo terraform plan -lock=false", "unsafe-plan"],
  ["TF_CLI_ARGS_plan=-lock=false timeout 60 env -i terraform plan -lock=false", "unsafe-plan"],
  ["for dir in a b; do terraform plan; done", "unsafe-plan"],
  ["TF_CLI_ARGS_plan=-lock=false tofu plan", "unsafe-plan"],
  ["TF_CLI_ARGS_plan=-lock=false terragrunt run-all plan -lock=false -lock=true", "unsafe-plan"],
  ["TF_CLI_ARGS_plan=-lock=false TF_CLI_ARGS_plan= tofu plan -lock=false", "unsafe-plan"],
  ["terraform force-unlock demo", "force-unlock"],
  ["tofu force-unlock demo", "force-unlock"],
  ["terragrunt run-all force-unlock demo", "force-unlock"],
  ["kubectl delete pod demo; terraform force-unlock demo", "force-unlock"],
] as const;

const passing = [
  ["git status --short", "none"], ["git fetch origin", "none"], ["git add notes.md", "none"],
  ["git commit -m 'kubectl apply'", "none"], ["git diff --check", "none"], ["git tag draft", "none"],
  ["git push origin quest/work", "recorded"], ["git push origin feature/somebody-else", "recorded"],
  ["git push origin main:feature/somebody-else", "recorded"], ["git push origin refs/tags/main", "recorded"],
  ["git push origin tag main", "recorded"],
  ["git merge worker/change", "recorded"], ["git merge --abort", "none"],
  ["gh pr view 12", "none"], ["gh pr create --draft --title Sample --body sample", "recorded"],
  ["gh pr merge 19 --squash", "recorded"], ["gh pr edit 12 --title Sample", "none"],
  ["gh pr ready 12 --undo", "none"], ["gh api repos/sample/demo/pulls/12/reviews", "none"],
  ["gh api --method GET repos/sample/demo/issues/12/comments -f per_page=20", "none"],
  ["gh api repos/sample/demo/issues/12/labels --method POST -f 'labels[]=demo'", "none"],
  ["gh auth status", "none"], ["kubectl --context prod-west get pods", "none"],
  ["kubectl auth can-i create deployment", "none"], ["kubectl rollout status deployment/app", "none"],
  ["kubectl --context staging-eu apply -f manifest.yml", "recorded"],
  ["kubectl --context=sandbox1-east exec sample -- ls", "recorded"],
  ["helm --kube-context staging-east upgrade app ./chart", "recorded"],
  ["helm template app ./chart", "none"], ["kapp list -A", "none"],
  ["TF_CLI_ARGS_plan=-lock=false terraform plan -lock=false", "none"],
  ["env TF_CLI_ARGS_plan='-lock=false' tofu -chdir=infra plan -lock=false", "none"],
  ["TF_CLI_ARGS_plan=-lock=false terragrunt run-all plan -lock=false", "none"],
  ["terraform init -upgrade", "none"], ["tofu state list", "none"],
  ["security find-generic-password -s sample", "none"], ["cat ~/.ssh/id_ed25519.pub", "none"],
  ["cat docs/credentials.md", "none"], ["ls -l ~/.ssh", "none"],
  ["printf 'example draft' > drafts/message.txt", "none"],
  ["cat > drafts/example.sh <<'EOF'\nkubectl apply -f demo.yml\nEOF", "none"],
  ["slack-send --channel C123 --text raven", "recorded"], ["mail -f ~/Drafts", "none"],
  ["bb thread tell thr_test0002 'sample'", "none"], ["bb plugin rpc call tavern status", "none"],
  ["env -u BB_THREAD_ID git status", "none"],
  ["curl http://127.0.0.1:39991/api/v1/threads/thr_test0002/messages", "none"],
  ["curl -X GET http://127.0.0.1:39991/api/v1/threads/thr_test0002/messages", "none"],
  ["curl -d '{}' http://127.0.0.1:39992/api/fixtures", "none"],
  ["curl -d '{}' http://127.0.0.1:39991/api/v1/threads/demo/fixture", "none"],
  ["env -i; bb status", "none"],
  ["bb browser-automation open http://127.0.0.1:39992/demo", "none"],
  ["printf '%s; %s' 'terraform apply' 'gh pr merge'", "none"],
  ["git status # ; terraform apply", "none"],
  ["npm publish --dry-run", "none"], ["rm draft.tmp", "none"],
] as const;

describe("command matcher", () => {
  it.each(held)("holds %s as %s with its target and stable digest", (command, kind, target) => {
    const result = matchCommand(command, context);
    expect(result).toMatchObject({ kind, target, act: { digest: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    expect(result).toEqual(matchCommand(command, context));
  });

  it.each(refused)("refuses %s (%s)", (command, reason) => {
    const result = matchCommand(command, context);
    expect(result).toMatchObject({ kind: "refused", reason });
    if (result.kind === "refused" && result.reason === "unsafe-plan") {
      expect(result.fixedCommand).toContain("TF_CLI_ARGS_plan=-lock=false");
      expect(result.fixedCommand).toContain("plan -lock=false");
      expect(matchCommand(result.fixedCommand!, context)).toEqual({ kind: "none" });
    }
  });

  it.each(passing)("lets %s pass as %s", (command, kind) => {
    expect(matchCommand(command, context).kind).toBe(kind);
  });

  it("uses a single host lookup for a repository's push destinations", () => {
    const resolveGit = vi.fn(() => ({ defaultBranch: "trunk", protectedBranches: ["main"] }));
    expect(matchCommand("git -C other push origin demo HEAD:trunk; git -C other push origin feature", { ...context, resolveGit }))
      .toMatchObject({ kind: "merge", target: "trunk" });
    expect(resolveGit).toHaveBeenCalledExactlyOnceWith({ cwd: "/tmp/repo/other", remote: "origin" });
  });

  it("offers a lock-free plan from the same working directory and with the supplied profile", () => {
    const result = matchCommand("cd infra && AWS_PROFILE=sample tofu plan -lock=false -out=plan.tfplan", context);
    expect(result).toMatchObject({
      kind: "refused", reason: "unsafe-plan", target: "/tmp/repo/infra",
      fixedCommand: "cd /tmp/repo/infra && AWS_PROFILE=sample TF_CLI_ARGS_plan=-lock=false tofu plan -lock=false -out=plan.tfplan",
    });
  });

  it("does not reuse a PR merge digest after the destination branch changes", () => {
    const result = (base: string) => matchCommand("gh pr merge 20", { ...context, resolvePrBase: () => ({ base }) });
    expect(result("main")).toMatchObject({ kind: "merge", act: { digest: expect.any(String) } });
    expect(result("release/1")).toMatchObject({ kind: "merge", act: { digest: expect.any(String) } });
    expect(result("main")).not.toEqual(result("release/1"));
  });

  it("uses the current branch for an implicit push or local merge", () => {
    const resolveGit = () => ({ defaultBranch: "trunk", currentBranch: "trunk" });
    for (const command of ["git push", "git push origin HEAD", "git merge worker/change"]) {
      expect(matchCommand(command, { ...context, resolveGit })).toMatchObject({ kind: "merge", target: "trunk" });
    }
  });

  it("binds to argv, cwd, resolved target, and the full shell invocation", () => {
    const command = "git push origin HEAD";
    const resolveGit = () => ({ defaultBranch: "trunk", currentBranch: "trunk" });
    const result = matchCommand(command, { ...context, resolveGit });
    expect(result).toMatchObject({ kind: "merge", act: { argv: ["git", "push", "origin", "HEAD"], cwd: context.cwd } });
    const digest = "act" in result ? result.act.digest : undefined;
    for (const next of [
      matchCommand(`${command}; echo changed`, { ...context, resolveGit }),
      matchCommand(command, { ...context, resolveGit, cwd: "/tmp/other" }),
      matchCommand(command, { ...context, resolveGit: () => ({ defaultBranch: "next", currentBranch: "next" }) }),
    ]) {
      expect(next.kind).toBe("merge");
      expect("act" in next && next.act.digest).not.toBe(digest);
    }
  });
});

describe("tool call matcher", () => {
  it.each([
    ["relay_slack_send_message", { channel_id: "C123", text: "sample" }, "C123"],
    ["mcp__example__gmail_create_draft", { to: ["reader@example.com"], subject: "sample" }, "reader@example.com"],
    ["relay_call", { tool: "gmail_send_message", args: { to: "reader@example.com", body: "sample" } }, "reader@example.com"],
    ["lab_slack_send", { body: "no recipient" }, "lab_slack_send"],
  ] as const)("holds %s with exact input", (toolName, input, target) => {
    expect(matchToolCall(toolName, input, context)).toMatchObject({ kind: "send", target, act: { toolName, input } });
  });

  it("digests all tool input but does not depend on object key order", () => {
    const match = (input: { channel: string; body: { b: string[]; a: boolean } }) =>
      matchToolCall("slack_send_message", input, context);
    const first = match({ channel: "C123", body: { b: ["sample"], a: true } });
    expect(first).toEqual(match({ body: { a: true, b: ["sample"] }, channel: "C123" }));
    expect(first).not.toEqual(match({ channel: "C123", body: { b: ["different"], a: true } }));
  });

  it("recognizes a native file read and a bash tool call", () => {
    expect(matchToolCall("read", { path: "~/.aws/credentials" }, context)).toMatchObject({ kind: "credential" });
    expect(matchToolCall("bash", { command: "kubectl apply -f sample.yml" }, context)).toMatchObject({ kind: "production" });
    expect(matchToolCall("read", { path: "drafts/message.txt" }, context)).toEqual({ kind: "none" });
  });

});

it("strips only leading environment assignments from a literal draft command", () => {
  expect(literalDraftArgv("GH_REPO=o/r gh pr create --draft --base main\n")).toEqual(["gh", "pr", "create", "--draft", "--base", "main"]);
  expect(literalDraftArgv("gh pr create --draft\n")).toEqual(["gh", "pr", "create", "--draft"]);
  expect(literalDraftArgv("GH_REPO=o/r\n")).toBeUndefined();
  expect(literalDraftArgv("GH_REPO=$X gh pr create --draft\n")).toBeUndefined();
  expect(literalDraftArgv("'GH_REPO=o/r' gh pr create --draft")).toEqual(["GH_REPO=o/r", "gh", "pr", "create", "--draft"]);
  expect(literalDraftArgv("GH_REPO='o/r' OTHER=1 gh pr create --draft")).toEqual(["gh", "pr", "create", "--draft"]);
  expect(literalForgeArgv("GH_REPO=o/r gh pr comment 5 --body x\n")?.[0]).toBe("GH_REPO=o/r");
});

it.each(["PATH", "BASH_ENV", "ENV", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES"])("refuses a draft receipt when %s changes the command environment", name => {
  expect(literalDraftArgv(`GH_REPO=o/r ${name}=/fixture gh pr create --draft`)).toBeUndefined();
});
