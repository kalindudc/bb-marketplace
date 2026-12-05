# Keeping a quest on track through compaction

Tavern reads the live quest ledger before every model call on a local Pi Keeper or worker. The standing block gives the model the current work even if Pi has replaced the earlier conversation with a summary. It is not stored in the conversation or in Pi's startup instructions.

- The Keeper sees the goal, current plan version, done-when items, deliverables, rules, handoff notes, the journal's Now and Next, open asks, held acts and the three most recent answers. Keep decisions, promises and next moves in plan notes by ID so the replacement Keeper also sees them. For longer-lived findings and how-tos, use [member notes](notes.md) and read their titles in the quest's `notes` ledger.
- The home Keeper also sees open quest counts and recent quests started outside home. An outside start does not schedule a turn.
- A worker sees its brief, its current Keeper, done-when items, journal steps and relevant asks and holds. Tavern includes this block with wakes for workers on machines where the local Pi shim is not present. That fallback is a snapshot when the wake is sent, not a live lookup on messages you type directly.
- Each block is bounded: 2,600 UTF-8 bytes for a Keeper and 1,400 for a worker. Read the ledger for the full records. If an approved call's original arguments do not fit, the block points to the grant tool and the held act's ID. Inspect the full invocation; never run a shortened command. The same one-use grant, working directory and exact-argument checks apply after compaction.

If the lookup fails, Pi continues without the block and the command guard stays active. The ledger's history records compactions without waking the member. Tavern does not decide when Pi compacts.
