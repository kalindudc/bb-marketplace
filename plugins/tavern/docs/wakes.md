# Wakes and ticks

A Keeper, home Keeper or worker can use `tavern_wake` to leave itself a reminder without starting an external timer. Tavern delivers it through the quest outbox as an update only the agent can see. A wake is your own note. It does not approve an act or grant new permissions.

On local Pi, the guard redirects `ScheduleWakeup` and `CancelWakeup` in quest, outpost and home Keeper threads. History records the first of each kind. Workers and non-Tavern threads are not redirected.

## Schedule a wake

Choose one timing form and an optional `note`:

| Form | Example fields for `action: "schedule"` |
| --- | --- |
| At a time | `{"at":"2027-01-15T09:30:00-05:00"}` |
| After a delay | `{"inMinutes":2}` |
| Recurring tick | `{"everyMinutes":10,"count":3,"until":"2027-01-15T16:00:00Z"}` |
| On a quest event | `{"when":{"kind":"quest","is":"ask-answered"}}` |

Use an ISO timestamp with a UTC offset or `Z`. Delays and intervals use elapsed whole minutes. A tick needs an `until` deadline. Leave `count` out to tick until that deadline. A condition wakes once when the fact is recorded, or at its deadline with “deadline reached”. Its default deadline is 24 hours. Quest conditions recognize `ask-opened`, `ask-answered`, `keeper-replaced`, `worker-hired`, `worker-released` and `thread-failed` in your quest. Earlier events do not count.

Register a pull request with [`tavern_work`](work.md) so Tavern can follow checks, reviews, merges and deploys that the forge reports. A condition can wait for `{"kind":"work-item","is":"merged","item":"W12"}` or `{"kind":"forge","is":"review","item":"W12"}`. A forge item filter is optional. Conditions match facts in the caller's own quest; the home Keeper cannot subscribe to another quest's facts with this tool.

A wake never runs a shell command or calls a forge. It cannot match a named check, a particular head commit, or an environment-specific deploy. Use a timed wake for a manual check when a forge event is not specific enough or the adapter does not report it.

## How delivery works

Tavern sends its own updates silently. A delivery joins the current turn when the agent is working, or starts a turn from idle. If bb is waiting for you to answer an interaction, the delivery waits too. Updates due together for one thread go in order in one message, unless they exceed the configured wake packet limit. Each row keeps its delivery receipt. Remote workers still get one copy of their separately budgeted standing snapshot.

Wakes survive a restart. A Keeper's schedule belongs to the quest's slot, so a new holder picks it up; a worker's schedule belongs to its own thread. Releasing or finally failing a worker cancels its wakes. Closing a quest or retiring an outpost cancels all its wakes. A failed Keeper's pending wakes wait for a replacement or recovery unless their tick deadlines pass.

Pause all and per-quest Pause hold delivery. On Resume, Tavern sends at most one overdue tick per schedule rather than replaying every missed interval. A tick waits for the previous delivery and for the member to be idle. Its next interval starts after delivery, and only deliveries count against `count`. A tick that misses its deadline expires; one-time and condition wakes that fall due during a pause are delivered on Resume. If a target thread is archived, deleted or gone, Tavern holds the delivery and records why in the quest history. The quest's current Keeper, if archived, shows **Keeper archived**. A replacement Keeper picks up held deliveries. Closing or dropping the quest cancels its waiting deliveries. Other failures retry with increasing delays up to **Longest wait before trying a notice again (minutes)** in Events settings, initially 30 minutes. On startup, Tavern checks old retries for unavailable targets without waiting for their next attempt.

Once bb accepts a worker report or forge wake, Tavern drops the outbox copy of its message text. It keeps the delivery ID and receipt, and the report or observation stays in the ledger. Open the quest’s history to see what happened when there is no chat bubble for the delivery. Pending retries keep their text. Closed quests keep their history; separately, [journal undo](journal.md) keeps the last 50 changes per thread and drops them on archive. From the plugin directory, run `npm run test:load` to measure a three-week synthetic workload against 50 MB, including SQLite's write-ahead log and shared-memory file before vacuuming.

## List or cancel

Use `tavern_wake` with `{"action":"list"}` or `{"action":"cancel","id":"<wake id>"}`. You can cancel one Tavern wake at a time. Schedules from outside Tavern are not listed or cancelled here. Listing shows your pending schedules; pass the returned `nextOffset` as `offset` to read more. Your next scheduled wake also appears in the live standing block. A Keeper can read the `wakes` ledger section for its quest, but cannot cancel another member's wake or a Tavern-managed [outpost](outposts.md) tick.

From your terminal, run `bb tavern wakes` or `bb tavern wakes --quest <quest-id>` to list pending schedules, and `bb tavern wakes --detail` for the references. Run `bb tavern wakes cancel <wake-id>` to cancel one. The existing machine output is available with `--json`.

In **Wakes and ticks** settings, the defaults are a 10-minute shortest tick (an agent's change to it waits for your confirmation), 10 pending schedules per member, 50 per quest, a 7-day scheduling horizon and a 500-byte note. Longer notes are shortened with an ellipsis. The wake packet has its own size limit and may shorten the note further.
