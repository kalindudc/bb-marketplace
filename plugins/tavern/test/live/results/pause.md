# Live test: Pause all and Pause quest

December 4, 2026, BB 0.50.1. The runner installed `tavern-lab` in a disposable BB server and used an offline scripted Pi provider and two scratch quests. The launcher confirmed both listeners belonged to its own process group, denied access to the active Tavern database and blocked the default BB port. All SecurityAgent checks were **0**. The launcher closed both scratch ports and removed the scratch root afterward.

| Case | Observed result |
| --- | --- |
| Pause all during a running turn | **Pausing · 1 stopping** named the running thread. BB confirmed it idle, and the fixture's `sleep` never reached its completion marker. **Paused** reported four Tavern threads held. |
| Dispatch and outbox under Pause all | BB queued a new message with the pause reason. The due outbox item remained pending. A scoped CLI resume was refused, and a relayed “Resume all” did not lift the pause. An unscoped “Resume all,” standing in for a typed message, released the queued message and outbox item exactly once each. |
| Pause one quest | Its running turn stopped while the other quest's turn stayed active. BB queued a new message with the quest hold reason. |
| Both flags set | Pause all stopped the other quest. The button's resume RPC cleared only Pause all. The other quest could run again; the first quest's queued message and outbox item remained held. An unscoped “Resume quest” released both exactly once. |

To reproduce, start a disposable BB server with the scratch launcher, verify its isolation and export its scratch environment, then run `npm run test:live -- pause`. Stop the scratch server when finished. The test exercises the future button's RPC, not a rendered page.
