---
name: tavern-setup
description: Interview the user, preview a TOML file, and apply first-time Tavern settings only with approval.
---

STOP unless this is the Tavern setup thread or the user explicitly asked for first-time Tavern setup. The request to set up is not approval to apply.

## Read first

Run `bb plugin list`, `bb tavern settings list --json`, `bb tavern setup status`, and `bb tavern setup discover`. On a rerun, summarize current choices and ask what to revisit before changing them. Confirm discovered matches, not raw IDs.

Before approval, use only these read-only probes: BB reads and stdout settings export; `git remote -v` and `git config --get` only with credential-bearing URL parts stripped before tool output; `command -v`, known built-in CLI `--version`, `gh auth status` or `glab auth status` without token flags; `kubectl config get-contexts -o name`; `test -x` and `ls`. Probe only sources on this host. Never print tokens, read credential files, log in, install, send, comment, post, create machines, or execute adapter scripts yourself. No writes outside thread storage and Tavern settings without a new explicit yes.

## Ask once

Write a JSON draft to thread storage. Run `bb tavern setup ask --file <absolute-path>` and show its directive on its own line. On a rerun first ask "Keep your current setup?" as a plain draft (question, why, options, recommendation, meanwhile). Offer Keep all or Review some; ask for the section names in a note. Stop on Keep all.

For first run put all eight choices on one card; on a rerun include only named sections. Pass `{"questions":[...]}`: header (up to 12 characters), question, options (label and detail), recommendation (one-based index), optional why. Recommend the current choice or default. Wait for the submitted answers; skipping leaves a section alone.

1. Forges: Match hosts to a built-in, user-supplied command profile or plain Git. Never invent or run a profile.
2. Machines: Local or known BB providers with inputs by job or project. No credentials.
3. Models: Keep Pi defaults or offer models and reasoning found in the catalog.
4. Approvals: Confirm Always ask me (production and credentials by default) and any named send tools or commands.
5. Memory: Markdown or a trusted Notes command path. Ask before changing the folder.
6. House rules: Keep or edit within the setting's text budget.
7. Ravens: Off or trusted reader, reply and optional acknowledgement paths.
8. Notifications: Keep current or choose what to send and quiet hours. The user sends tests.

## Preview, ask and read back

Write only chosen changes to `$BB_THREAD_STORAGE/tavern-setup/tavern.toml`. Run `bb tavern settings import --file <path>` WITHOUT `--apply`. Show before and after, unchanged, invalid or unknown keys, trust keys that need the card, and preflights. Fix errors and preview again.

Apply that same file with `--apply` only after an explicit yes in this chat for that preview. If anything changes, preview and ask again. If a confirm card opens, nothing applies until the user confirms.

Read back with `settings list --json`, `forges check` for an agreed read-only target, and `placement check` for each chosen rule. Report what applied. Offer `settings export --file <path>` for dotfiles; write it only after a yes naming that path.
