# Quests and Keepers

<picture>
  <source media="(prefers-color-scheme: dark) and (max-width: 600px)" srcset="assets/quest-narrow-dark.svg">
  <source media="(prefers-color-scheme: dark)" srcset="assets/quest-dark.svg">
  <source media="(max-width: 600px)" srcset="assets/quest-narrow-light.svg">
  <img alt="How a quest works, in six steps. 1: you give a goal with its done-when, and the quest's Keeper writes the plan into the quest's ledger. The ledger holds the plan, asks, held acts, workers, verdicts and history, and it is the quest's memory, not the Keeper's context. 2: the Keeper hires workers by job: a Ranger scouts, a Wanderer does side work, a Warden checks and a Smith builds. Their reports go to the quest's outbox, which wakes the Keeper on events and folds reports into one wake. 3: each step moves along a track in its thread's journal: to do, doing, done when the maker says so, and verified only by a Warden's verdict on the exact commit and tree, which is written to the ledger. No one verifies their own work. 4: when a decision is yours, an ask waits in Needs you until you answer. The first answer wins, and it goes through the outbox to the Keeper. 5: when a Keeper fails, the home Keeper starts a new one, which reads the ledger first. 6: the Keeper asks you to close the quest, naming every done-when with verified evidence or 'not met'. Nothing is forgotten: after the Keeper's context is compacted, every wake points back to the ledger; a worker that runs long wakes its Keeper once, after an hour by default; and every thread keeps a journal of steps, blockers and evidence." src="assets/quest-light.svg" width="900">
</picture>

*How a quest works*

In bb's new-thread composer, pick a project, write the goal and choose **Start as a Tavern quest** from the Send menu. Tavern switches the composer to Pi and makes that thread the quest's Keeper. The quest gets a short name from the goal; you can rename it from the quest page. Choose **Send to the home Keeper** instead if you want home to route the goal. Workers are hired by their Keeper, not started from the composer.

Run `bb tavern start "Your goal" --project <project-id>` to create a Pi Keeper. Add `--name "Short name"` for the name shown in compact lists. Use plain words, at most 32 characters. Tavern otherwise takes up to 28 characters from the start of the title, which still shows the first line of the goal. In a project context the project flag can be omitted. To give a non-running Pi thread a quest, use `--thread <thread-id>` instead. Tavern will not adopt a thread that already has a role on a quest. In Settings, **Default job for a new thread** can give a new Pi thread its own quest on your first message. The default is None.

The [home Keeper](home.md) can also start quests and propose outposts.

Tavern picks a random unused name for each new Keeper from one pool shared across the server, including the home Keeper. Once every name has been used, Tavern takes the oldest available retired name before adding a number. A closed quest keeps its name as long as its Keeper thread can still reopen it. A replacement inherits the quest's name.

The **Keeper model** and **Keeper reasoning** [settings](settings.md) control threads Tavern creates. When you start a quest from the composer, bb uses the Pi model and reasoning selected there. Blank fields use Pi's defaults. **House rules** adds up to 1,000 bytes of guidance to Keeper instructions.

The Keeper shows [asks](asks.md) when a decision needs you. The Keeper edits the plan one item at a time by ID, using the ledger's change count to avoid overwriting newer revisions. The ledger has the plan, asks, held acts, workers, verdicts, recent history, wakes, [work items and progress](work.md). The Keeper can do small work itself. Its own checks are author evidence, not independent verification. It requests close with a summary, a verified verdict or merged or deployed work item for each done-when, and any unfinished work. Unverified claims are shown as "not met".

`bb tavern status` (also `bb tavern quests`) lists quest standings. Add `--quest <quest-id>` for one quest. The standing may be Done, Needs you, Blocked, Paused, or On track. A quest that needs you can still be paused. Use **Blocked after (minutes)** to tune when inactivity with open steps counts as blocked. Use `bb tavern pause status` to see which threads are still stopping. The status and quest page also show [spend and any spend cap](spend.md).

See [Workers and verdicts](workers.md) for hiring, reports and commit checks.

Run `bb tavern replace <quest-id> --reason "Why the Keeper needs replacing"` from outside an agent thread. Tavern reuses the Keeper's project, environment and name, keeps the plan, asks and history on the quest, and gives the new Keeper a short handoff with the old Keeper's open journal steps. It stops but does not archive the old thread, moves live workers to the new one and voids unused grants the old Keeper issued. Pending messages for the Keeper follow the quest. The former Keeper names the current one and forwards new typed messages there as notes, never as approval. Reopen a closed quest before replacing its Keeper. A replacement already underway must finish before another can start.

The **Limits** settings cap plan items, close summaries, evidence, ledger pages, and the new Keeper's first message and ledger excerpts in UTF-8 bytes. Oversized inputs and ledger pages are refused. Handoff excerpts include only whole entries, with the plan before the ledger excerpts.

Any program that can reach bb's local API, including an agent's `bb plugin rpc call`, can press a card's button. BB also reports those callers alike for `quest.replaceKeeper`.

A Keeper's close or drop request opens a plain ask, with each done-when item and its evidence. Pick **Close** to end the quest, or **Keep open** to leave it running. Tavern recommends **Close** only if the request is not a drop, every item in a nonempty done-when list has backing, and no work item is unfinished. Closing or dropping from the quest menu is already your approval. You can opt into automatic close at start with `bb tavern start --auto-close all-done-when`, or later with `bb tavern auto-close <quest-id> all-done-when`. Use `off` to clear the setting. An agent's request to change the condition waits for your confirmation. While auto-close is enabled, changes to the done-when list also wait for a card showing the current and proposed lists. The condition requires a nonempty done-when list with verified evidence for every item. It is cleared when the quest closes.

Closing a quest releases its workers, cancels its [scheduled wakes](wakes.md), and withdraws its plain asks. Closing it again leaves it unchanged. Write a new message in a closed quest's Keeper thread to reopen it. Relays from other threads and plugin wakes do not reopen it. Outposts are standing quests with no finish line and cannot close. The home Keeper proposes outposts; you decide whether to open them.
