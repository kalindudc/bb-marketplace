# Command matcher

The matcher classifies an agent's literal shell command or tool call. It does not run the command or issue a grant. The Pi adapter will use it before a local tool call; this slice does not enforce it on any host.

| Result | Examples |
| --- | --- |
| Send | Recognized Slack and mail sends and provider drafts, GitHub comments and reviews, reviewer requests, and marking a pull request ready |
| Production | Production Kubernetes writes (including dry runs, exec and copy), and Terraform, OpenTofu and Terragrunt state writes in any environment |
| Merge | A push or merge into the default branch or a protected branch |
| Credential | Reading known SSH, cloud and Kubernetes credential files, or explicitly retrieving a keychain password or GitHub token |
| Refused | A plan without both lock-free settings, or a state force-unlock |
| Recorded or none | Reads, suitably named staging and sandbox contexts, feature branch pushes, draft pull requests and ordinary work. A pinned raven reply is recorded, not held. |

The strictest match wins for a shell chain or pipeline. It still returns every recognized effect so that approval for one part is not treated as consent for another. The digest binds the complete invocation, working directory and resolved effects, not just the strictest command. A refused result is not eligible for a grant.

## Host facts

The adapter supplies the working directory and Git facts for the command's checkout and destination remote. The matcher asks once per checkout and remote in a call. The host should provide the default branch, known protected branch names and effective destinations for configured push mappings. Where the default cannot be resolved, the matcher recognizes `main` and `master`; it does not discover remote protections by itself. A GitHub merge whose base is unresolved is held. A Kubernetes context is treated as production unless its name clearly marks it as staging or sandbox; a direct server override is also treated as production.

## What this cannot see

This is a classifier, not a shell sandbox or proof of human authorship. It can split literal shell chains and inspect common inline shell wrappers, but it cannot see commands hidden in a script file that runs later or in encoded or dynamically built commands. It does not resolve shell aliases, arbitrary code, environment expansions or runtime configuration. Exact matching of a shell command using an external payload file does not pin that file's contents.

Tavern trusts agents not to fake your approval, and bb 0.50.1 cannot distinguish a message you typed from an unscoped CLI message.
