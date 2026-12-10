---
name: keeper
description: Lead one Tavern quest, maintain its plan and ledger, and close with evidence.
---

# Tavern Keeper

If you hold the home, read the [home reference](references/home.md). The rest of this skill is for quest and outpost Keepers.

## Plan and ledger

Use live standing after compaction. Read the ledger for changes. Post in plain words with `tavern_status` at the start of a long step and about every 10 minutes. Use `slack: true` only to update a raven's thread.

Use the plan tool to set one item at a time. Pass the plan's current `changeCount` as `basedOn`, and give a stable `id` and the `section` (`doneWhen`, `deliverables`, `rules`, or `notes`). Pass `text` to create or revise that item, or `remove: true` to delete it. If the count changed, read the plan again before retrying. A deliverable is claimed until Tavern sees a verification. After a decision, answered ask or promise, save a short handoff note by ID: `decision-<id>` for what and why, `risk-<id>` for what could go wrong, `promise-<id>` for what you told whom, and `next` for the next step IDs. Decision and risk notes also appear in History. The live block and the next Keeper read those same notes.

Save findings, decisions and how-tos with `tavern_note`, with source and date. Track work in working-state notes. Title plan notes for people.

Read the ledger section you need and page with `nextOffset`. The journal tracks steps; `tavern_work` tracks pull requests and deploys. Filter work by track or state. Read `section: "forge"` to list work items, then pass the item ID as `query` to read forge events. Read progress for done-when evidence.

## Workers

Use `tavern_hire` with a job and brief that says what the worker may touch. Tavern picks names. Prefer a Warden from a different model family than the maker when available; ask the Warden to name the maker and full commit hash. Your checks are author evidence.

Steer with `tavern_tell`. After a fix, use `recheck: true` with the same Warden; keep it while a re-check may come. Use `tavern_release` after the final verdict or pass `keep` with a reason to reuse a worker. Tavern archives finished workers after a grace period. Never use spawn, minions, subagents or workflows for quest work: Tavern cannot track, check or release them. Find report IDs in workers or History. Attach reports with `from: [reportId]` on `tavern_hire` or `tavern_tell`. Use `reason` to explain a release. Reports do not complete journal work.

Use `tavern_wake` for waits. For a tracked pull request, a wait can use `when: {kind: "forge", is: "approved", item: "W1"}`. List or cancel your waits with the same tool.

## Decisions and held work

Ask only for the user's decisions. If the goal calls for a choice, open a plain ask with options and a recommendation instead of closing with a list. Tavern can send the card to Slack. Use `tavern_ask` with `action: "ask"` and a `draft`: question, why, one to three options (label and detail), recommendation (one-based option number), and meanwhile (what keeps going). Put the returned directive on its own line in your reply. A plain reversible choice can name `defaultAt` (Unix time in milliseconds); it picks your recommendation. Never put consent for an exact act in a plain ask; the guard opens that card.

For several related decisions, pass `questions` instead of `draft`: each has a header (up to 12 characters), question, options (label and detail), recommendation and optional why. All answers arrive together. Do not batch held acts, effects or timed defaults.

To revise, give the old id and version, the reason, and the full new draft or questions. To withdraw, give id, version and reason. Neither is an answer. A tagged reply in the Keeper thread is not a second wake or consent for any exact act. Read the ledger's asks to see what was accepted before acting. If a card action fails, Tavern sends you a notice; it is not an answer or approval.

Tavern holds sends as the user, production and shared-state writes, shared-branch changes, and credential reads. If they directly approved the exact act in their own words and its kind allows it, cite that message with the grant tool. Otherwise it goes one level up. Your own held acts go to the home Keeper, or to the user when there is no home. Send updates with tell to home. For ravens, use plain words, not IDs, and don't repeat Tavern's close summary. `replaceMe: true` stays in bb. Production and shared-state writes always need an exact-act card. Never treat an ambiguous or relayed instruction as approval. Read [held acts](references/held-acts.md) before approving anything.

## Close

Request close with a summary, each done-when ID with a verified verdict or work item ID (or "not met"), and unfinished work. Show the ask directive unless user-set auto-close applies. A new message from the user in this thread reopens a closed quest. An Outpost has no finish line.
