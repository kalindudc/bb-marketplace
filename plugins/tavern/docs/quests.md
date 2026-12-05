# Quests and Keepers

Run `bb tavern start "Your goal" --project <project-id>` to create a Pi Keeper. In a project context the project flag can be omitted. To give a non-running Pi thread a quest, use `--thread <thread-id>` instead. Tavern will not adopt a thread that already has a role on a quest. In Settings, **Default job for a new thread** can give a new Pi thread its own quest on your first message. The default is None.

The [home Keeper](home.md) can also start quests and propose outposts.

Tavern picks a random unused name for each new Keeper from one pool shared across the server, including the home Keeper. Once every name has been used, Tavern takes the oldest available retired name before adding a number. A closed quest keeps its name as long as its Keeper thread can still reopen it. A replacement inherits the quest's name.

The **Keeper model** and **Keeper reasoning** [settings](settings.md) control new Keeper threads. Blank fields use Pi's defaults. **House rules** adds up to 1,000 bytes of guidance to Keeper instructions.

The Keeper shows [asks](asks.md) when a decision needs you. The Keeper edits the plan one item at a time by ID, using the ledger's change count to avoid overwriting newer revisions. The ledger can be read in sections: plan, asks, held acts, workers, verdicts, and recent history. The Keeper can do small work itself. Its own checks are author evidence, not independent verification. It closes with a summary, evidence or "not met" for each done-when, and any unfinished work. Tavern records the verdicts and used grants it observed separately.

`bb tavern status` (also `bb tavern quests`) lists quest standings. Add `--quest <quest-id>` for one quest. The standing may be Done, Needs you, Blocked, Paused, or On track. A quest that needs you can still be paused. Use **Blocked after (minutes)** to tune when inactivity with open steps counts as blocked. Use `bb tavern pause status` to see which threads are still stopping.

See [Workers and verdicts](workers.md) for hiring, reports and commit checks.

Run `bb tavern replace <quest-id> --reason "Why the Keeper needs replacing"` from outside an agent thread. Tavern reuses the Keeper's project, environment and name, keeps the plan, asks and history on the quest, and gives the new Keeper a short handoff with the old Keeper's open journal steps. It stops but does not archive the old thread, moves live workers to the new one and voids unused grants the old Keeper issued. Pending messages for the Keeper follow the quest. The former Keeper names the current one and forwards new typed messages there as notes, never as approval. Reopen a closed quest before replacing its Keeper. A replacement already underway must finish before another can start.

The **Limits** settings cap plan items, close summaries, evidence, ledger pages, and the new Keeper's first message and ledger excerpts in UTF-8 bytes. Oversized inputs and ledger pages are refused. Handoff excerpts include only whole entries, with the plan before the ledger excerpts.

Any program that can reach bb's local API, including an agent's `bb plugin rpc call`, can press a card's button. BB also reports those callers alike for `quest.replaceKeeper`.

Closing a quest releases its workers and withdraws its plain asks. Closing it again leaves it unchanged. Write a new message in a closed quest's Keeper thread to reopen it. Relays from other threads and plugin wakes do not reopen it. Outposts are standing quests with no finish line and cannot close. The home Keeper proposes outposts; you decide whether to open them.
