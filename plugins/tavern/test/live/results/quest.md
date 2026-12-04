# Scripted Keeper quest

Run `npm run test:live -- quest` against an isolated bb server with the scripted Pi model. The sandbox must keep its keychain denial and block access to the active bb server.

- Starting through the lab CLI bound the quest and Keeper before the first Pi tool call. The production fixture call was held and no fake write reached the log.
- The Keeper created a plan, then after a plugin reload revised one deliverable by ID, read the revised item in its ledger, and closed with evidence.
- A relay from a separate fixture thread left the quest closed. A direct reply reopened it.
- Both scratch listeners closed and the scratch root was removed. The SecurityAgent log recorded zero check-ins during the run.

This scenario uses no real model calls or live infrastructure.
