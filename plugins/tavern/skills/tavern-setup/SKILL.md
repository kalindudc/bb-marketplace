---
name: tavern-setup
description: Interview the user, preview a TOML file, and apply first-time Tavern settings only with approval.
---

STOP unless this is the Tavern setup thread or the user explicitly asked for first-time Tavern setup. The request to set up is not approval to apply.

## Read first

Run `bb plugin list`, `bb tavern settings list --json`, `bb tavern setup status`, and `bb tavern setup discover`. On a rerun, summarize current choices and ask what to revisit before changing them. Confirm discovered matches, not raw IDs.

Before approval, use only these read-only probes: BB reads and stdout settings export; `git remote -v` and `git config --get` only with credential-bearing URL parts stripped before tool output; `command -v`, known built-in CLI `--version`, `gh auth status` or `glab auth status` without token flags; `kubectl config get-contexts -o name`; `test -x` and `ls`. Probe only sources on this host. Never print tokens, read credential files, log in, install, send, comment, post, create machines, or execute a command profile's or raven command's scripts yourself. No writes outside thread storage and Tavern settings without a new explicit yes.

## Ask once

Ask all eight in one message, with the default you found for each. "Yes to all" accepts those defaults. Follow up only on changes or missing choices.

1. Forges: Which remote hosts and CLIs? Offer a matching built-in, a user-supplied command profile, or plain Git. List unmatched hosts. Never invent or execute a profile.
2. Machines: Keep everything local, or match jobs and projects to known BB providers and inputs? Do not ask for credentials.
3. Models: Use Pi's default unless the current choices are in its catalog. Offer model and reasoning per Keeper and job. Suggest a different family for the Warden and Smith if available.
4. Approvals: Confirm Always ask me (production and credentials by default). List found send CLIs and send tools already held or proposed. Classify cluster context names without reading credentials.
5. Memory: Ask whether to use a skill, CLI, folder or nothing. Find notes, memory and task skills by name and description. Tavern stores no durable notes. Put one line in House rules naming their tool and when to use it.
6. House rules: Keep or edit the current rules, including that memory line, within 1,000 UTF-8 bytes.
7. Ravens: Keep them off unless wanted. Ask for trusted read, reply and optional acknowledgement paths outside checkouts and thread storage. Verify with `test -x` only. Tavern checks help and pins programs when applying.
8. Notifications: Keep current settings, or choose asks and failures, asks only or none, and quiet hours. The user sends any test.

## Preview, ask and read back

Write only chosen changes to `$BB_THREAD_STORAGE/tavern-setup/tavern.toml`. Run `bb tavern settings import --file <path>` WITHOUT `--apply`. Show before and after, unchanged, invalid or unknown keys, trust keys that need the card, and preflights. Fix errors and preview again.

Apply that same file with `--apply` only after an explicit yes in this chat for that preview. If anything changes, preview and ask again. If a confirm card opens, nothing applies until the user confirms.

Read back with `settings list --json`, `forges check` for an agreed read-only target, and `placement check` for each chosen rule. Report what applied. Offer `settings export --file <path>` for dotfiles; write it only after a yes naming that path.
