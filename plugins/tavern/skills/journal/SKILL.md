---
name: journal
description: Keep the current thread's checklist up to date for multi-step or delegated work.
---

Use the journal tool for multi-step work. Add checkable entries before starting, start the current one, and record completion and evidence as you go.

- `add`: give `text`. Use `parent` with a top-level entry id for a step.
- `start`, `done`, `reopen`, `delete`, `get`: give `id` from `list`. Starting your own entry puts the previous one back on todo. Finish steps before their parent.
- `done`: include `evidence`, e.g. `[{"kind":"command","ref":"npm test","exitCode":0}]`. Kinds: command, file, url, pr, note. Optional `detail` explains what it shows.
- `block` and `note`: give `id` and `text`. For a block say why and what will unblock it.
- `update`: give `id` and new `text` or `owner`. Set `owner` on add, start or update to the worker's thread id, or use null to take it back. Owned entries can run in parallel.
- `move`: give `id`, optionally `parent` (null for top level) and a sibling id to put it `before`. Omit before to append.
- `clear`: removes completed entries, or every entry with `all: true`. `undo` reverses the newest change only if this agent made it.

Read `list` after an interruption or change of plan. Use `get` for full evidence and notes. Only a Warden verdict can verify or reject work.
