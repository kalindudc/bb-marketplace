# Live test: exact typed consent and approval routing

December 4, 2026, BB 0.50.1, Pi 1.7.0. The agent used a scripted local provider and fake `gh` on the disposable BB server. No model service or real repository was used.

| Case | Result |
| --- | --- |
| An unscoped CLI tell said “post this comment on PR 123 and re-request review” after the draft was shown | One typed receipt backed two exact grants. No card appeared. The fake recorded `gh pr comment 123` with the displayed body and `gh pr edit 123 --add-reviewer teammate`, once each. |
| The same text was sent from another thread with that thread's identity | Both acts held and their requests reached the home Keeper. No new grants were issued and the fake log stayed at two entries. |

The scratch launcher denied access to the active Tavern database and the active BB port before the test. Every SecurityAgent check returned zero check-ins. Both scratch ports closed and the scratch root was removed.

To repeat, use a checked disposable scratch server and run `npm run test:live -- authority`. The runner refuses the default BB port. Stop the scratch server when finished.
