# Live test: durable delivery and failure signals

Run December 4, 2026 on BB 0.50.1 and Pi 1.7.0. The lab used two Keeper threads, one worker and an offline Pi model with deterministic responses. BB and Pi ran inside a disposable server sandbox. The sandbox denied reads of the active Tavern database and could not reach the default BB port. The test did not use external model calls or change the active server.

| Case | Result | What the test checked |
| --- | --- | --- |
| 1. Plugin reload | Pass twice | A received exactly one wake whose row was pending and not yet due after `bb plugin reload tavern-lab`. |
| 2. Keeper replacement | Pass twice | The row was not yet due when the holder changed from A to B. B received it once and A never received it. A separate call moved the worker from A to B. |
| 3. Pi compaction | Pass twice | `bb thread compact` reached real Pi compaction. BB accepted the due wake while compaction was held, but the wake was not in B's conversation until the hold ended. The timeline then showed `Context compacted (completed)` and one wake with the 197-byte ledger pointer first. |
| 4. Global pause and quest hold | Pass twice | In each scope the due row stayed pending for a sweep and did not appear in B's conversation. Clearing that flag released it once. |
| 5. Stop and retry | Pass twice | `bb thread stop` left the worker idle, and `bb thread retry` returned `no_failed_turn`. A separate Pi error queued a retry, which settled idle without a final record. An unretried Pi error produced exactly one final history entry. |
| 6. BB restart | Pass once | The wake was pending at the checkpoint. On the same ports and data directory, a different server process delivered it exactly once. |

## Host contracts

1. **`bb.sdk.threads.send` confirms acceptance, not completion.** The idle test returned `{"ok":true,"delivery":"sent","messageSequence":23}`. During compaction it returned `{"ok":true,"delivery":"queued","queuedMessage":{…}}` with a queue ID and `waitingOn.kind: "thread-busy"`. The send API does not take a caller-supplied idempotency key, so the receipt alone does not close the crash window. If BB accepts a send and Tavern crashes before marking that row, the next sweep can send one duplicate message; the stored effect is not applied again.
2. **Neither failure event alone means final.** The error entered `thread.failed` with status `error`, then emitted `turn.failed` with a request ID. The scheduled retry kept a retry row in BB's queue, then emitted `thread.active` and `thread.idle` without a final Tavern record. Tavern waits a sweep before checking for a settled `error` and no pending retry. An operator can still retry a failure that has already been recorded as final.
3. **A worker can move to a new parent.** `bb.sdk.threads.update({ threadId, parentThreadId })` returned the new same-project parent ID. A separate thread read agreed, and BB emitted `experimental_thread.parentChanged`. Tavern delivery still routes by quest rather than the BB thread tree.

To reproduce on a checked scratch server, run `npm run test:live -- delivery cases` twice. For the restart test, run `npm run test:live -- delivery --before-restart`, restart the same scratch root and run `npm run test:live -- delivery --after-restart`. The test checks the new server process and uses the same data directory and ports. The runner cleans up its own project, Pi fixture and lab plugin. Stop the scratch server when finished. The live runner refuses the default BB port before making a CLI request.
