# Scripted Keeper replacement

Pass on BB 0.50.1, December 4, 2026, using the disposable scratch server and the offline Pi fixture. The live server was not used.

| Case | Result |
| --- | --- |
| Replace during a running turn | Tavern stopped but did not archive the old Keeper, moved the Ranger to the replacement, and reused the Keeper's name and environment. The first user message was one 1,065-byte handoff. One due delivery went to the replacement and none went to the old Keeper. |
| Waiting act and unused grant | The replacement declined the Ranger's waiting act. The old Keeper's unused grant expired in the replacement transaction. The Ranger's next attempt stayed held and had a new request ID. No fake command executed. |
| Scratch restart | `--before-restart` recorded the replacement and a pending delivery under a quest pause. `--after-restart` verified a different scratch server process, resumed that quest, and observed one handoff and one delivery, with no duplicate after another sweep. |

Repeat with `npm run test:live -- replace` against a fresh scratch root. For the restart case use another fresh root, run `npm run test:live -- replace --before-restart`, restart only that scratch server, then run `npm run test:live -- replace --after-restart` against the same root. Both roots and their listeners were removed. The macOS unified log recorded zero SecurityAgent check-ins during the run.

`node scripts/assembled-turn.ts <pi-session.jsonl>` measured 31,089 UTF-8 bytes for the replacement's whole first turn, including 7,471 bytes of Tavern tool declarations. In that turn, Tavern instructions and advertised skill entries occupied 2,251 bytes, for a subtotal of 9,722 with its tools. The Ranger's whole first turn was 25,023 bytes, including 3,398 bytes of Tavern tool declarations and 1,307 bytes of Tavern instructions and advertised skill entries. These are scripted-session measurements. They count skill descriptions advertised in the prompt, not skill files read later; the real-model comparison is separate.
