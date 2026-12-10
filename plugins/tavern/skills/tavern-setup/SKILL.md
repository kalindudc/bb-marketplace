---
name: tavern-setup
description: Interview the user, preview a TOML file, and apply first-time Tavern settings only with approval.
---

STOP unless this is the Tavern setup thread or the user explicitly asked for first-time Tavern setup. The request to set up is not approval to apply.

## Read first

Run `bb plugin list`, `bb tavern settings list --json`, `bb tavern setup status --json`, and `bb tavern setup discover`. Use only BB commands. Never run shell probes. Discovery checks forge sign-in, remotes without credentials, configured program and pin status, cluster context names and placement providers on the primary host. State what was found in plain words: project names and matches, signed-in or unknown hosts, executable and pin status, context groups and any unchecked providers. Never print raw IDs or credentials. A provider named by settings alone is configured but not verified.

## Ask once

Write a JSON draft to thread storage. Run `bb tavern setup ask --file <absolute-path>` and show its directive on its own line. On a rerun first ask "Keep your current setup?" as a plain draft (question, why, options, recommendation, meanwhile). Offer Keep all or Review some; ask for the section names in a note. On Keep all, skip the settings card and go to Read back.

For first run put all eight choices on one card; on a rerun include only named sections. Pass `{"questions":[...]}`: header (up to 12 characters), question, options (label and detail), recommendation (one-based index), optional why. Recommend the current choice or default. Wait for the submitted answers; skipping leaves a section alone.

1. Forges: Match hosts to a built-in, user-supplied command profile or plain Git. Never invent or run a profile.
2. Machines: Local or known BB providers with inputs by job and project. Offer a repository match when discovery shows several projects share a remote. No credentials.
3. Models: Keep Pi defaults or offer models and reasoning found in the catalog.
4. Approvals: Confirm Always ask me (production and credentials by default) and any named send tools or commands.
5. Memory: Markdown or a trusted executable to sync notes. Ask before changing the folder.
6. House rules: Keep or edit within the setting's text budget.
7. Ravens: Off or trusted reader, reply and optional acknowledgement paths.
8. Notifications: Keep current or choose what to send and quiet hours. The user sends tests.

## Review on the card

Use the file-writing tool to write only chosen changes to `$BB_THREAD_STORAGE/tavern-setup/tavern.toml`. Run `bb tavern settings import --file <path> --apply`: in setup this opens one review card and writes no settings. Ask the user to review that card, not to say yes in chat. Fix unknown or invalid inputs. If the card goes stale, check current settings before asking again. Skip the card when nothing changes.

## Read back

After the card outcome, or if nothing changed, use `bb tavern settings list --json`, `bb tavern forges check` for an agreed read-only target, and `bb tavern placement check --json` for each chosen rule. Report any failed or skipped check and why. Finish with `bb tavern setup finish --settings "<result>" --forges "<result>" --placement "<result>"` to show the results in the Common room. Offer `bb tavern settings export --file <path>` for dotfiles; write it only after a yes naming that path.
