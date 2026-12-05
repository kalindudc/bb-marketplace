# Command matcher

The matcher classifies an agent's literal shell command or tool call. It does not run the command or issue a grant. The Pi adapter applies it before tool calls on Tavern threads and their descendants on BB's primary host. Other harnesses and remote machines still use their own approvals.

| Result | Examples |
| --- | --- |
| Send | Recognized Slack and mail sends and provider drafts, forge comments and reviews, reviewer requests, and marking a pull request ready |
| Production | Production Kubernetes writes (including dry runs, exec and copy), and Terraform, OpenTofu and Terragrunt state writes in any environment |
| Merge | A push or merge into the default branch, or a merge whose destination could not be resolved |
| Credential | Reading SSH private keys, known cloud, Kubernetes and forge credential files, `.git-credentials` and `.netrc`, or explicitly retrieving a keychain password or forge token |
| Refused | A plan without both lock-free settings, a state force-unlock, or a recognized write to Tavern's own data or Pi shim |
| Recorded or none | Reads, suitably named staging and sandbox contexts, feature branch pushes, draft pull requests and ordinary work. A pinned raven reply is recorded, not held. SSH config, known hosts and the Slack send-to-self tool pass. |

The strictest match wins for a shell chain or pipeline. Tavern recognizes guarded programs inside common wrappers, loops and grouped commands. It still returns every recognized effect so that approval for one part is not treated as consent for another. The digest binds the complete invocation, working directory and resolved effects, not just the strictest command. A refused result is not eligible for a grant.

## Host facts

The adapter supplies the working directory and Git facts for the command's checkout and destination remote. The matcher asks once per checkout and remote in a call. The Pi adapter reads the current branch, locally cached remote HEAD and effective upstream push ref with `git for-each-ref`. Where the default cannot be resolved, the matcher recognizes `main` and `master`. Local Pi does not discover protected branches from a forge. Before a GitHub or GitLab merge, the adapter checks the base against the repository's default branch. Merges into a known feature or quest branch are recorded, while unresolved destinations and GitHub merges that bypass branch protection are held. See [Forge adapters](forges.md) for other Git servers. A Kubernetes context is treated as production unless its name clearly marks it as staging, sandbox, or a recognized local context (kind, k3d, minikube, Docker Desktop, OrbStack or Rancher Desktop). A direct server or cluster override is still treated as production.

## One-use grants

The host installs a marked shim without replacing unmarked extensions. A per-thread environment variable points it at the guard directory in Tavern's data. Held, refused, recorded and granted calls leave a local receipt. A server-issued grant binds the thread to the digest and an expiration time; the shim claims it by moving the pending file before letting the call proceed. A failed tool call still spends the grant. An unused grant expires after 30 minutes. Replacing a Keeper also voids unused grants for their descendants and grants they issued. The **Guard call receipt log size** setting controls when each thread's local receipts rotate. Tavern keeps the previous log and never splits a receipt.

A draft receipt can strip literal leading shell assignments with an unquoted name and equals sign. If any leading assignment sets `PATH`, `BASH_ENV`, `ENV`, `LD_*` or `DYLD_*`, the command cannot earn a draft receipt. Review sends still require the exact literal forge arguments.

For a held call, use `tavern_grant` with the digest shown in the hold. Tavern first checks recent typed consent for the exact target and, for a send with a body, the exact draft or text. A review request must name every reviewer. Conditional or deferred wording and merges with protection-bypass options need a separate decision. If the call cannot be bound to that consent, the request goes to the worker's Keeper, the home Keeper for a quest Keeper's own act, or you for the home Keeper's own act. A Keeper can inspect the hold by its ID and approve, decline or escalate it with a check of the act, target, safety and undo. For the Keeper’s own production or shared-state hold, pass `review: { change, why, undo }` with the digest or held-act ID. This adds the Keeper’s check to the card without approving the command.

In [Tavern's plugin settings](settings.md), **Always ask me** defaults to `production, credential`. Production and shared-state writes always need an exact-act card, even if you remove them from the list. Only one card opens in a Keeper thread at a time. When BB's push-notifications plugin is available, a new card sends a notification that opens that thread. Use **Run it once** or **Decline**, or reply `yes`, `approve`, `run it`, `no` or `decline` in that thread after the production card opens. Other text and replies from agents leave the card open. The decision names the exact call and working directory for the acting agent. In the [setup interview](setup.md), guarded acts always go to you, while discovery uses Tavern’s built-in read-only checks instead of agent shell probes.

## What this cannot see

This is a classifier, not a shell sandbox or proof of human authorship. It can split literal shell chains and inspect common inline shell wrappers, but it cannot see commands hidden in a script file that runs later or in encoded or dynamically built commands. It does not resolve shell aliases, arbitrary code, environment expansions or runtime configuration. Exact matching of a shell command using an external payload file does not pin that file's contents.

BB 0.50.1 records an unscoped command-line tell the same way as a message you typed.
