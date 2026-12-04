# Live test: the local Pi hold and one-use grant

December 4, 2026, BB 0.50.1 and Pi 1.7.0. A test-only Pi provider emitted fixed calls without a model service or real credentials. The launcher denied access to the active Tavern database and the default BB port. The dedicated BB server was restarted, checked before the test and stopped after it. SecurityAgent reported **0 check-ins** during the verified run.

| Call | Result | Fake log lines after the call |
| --- | --- | ---: |
| `kubectl --context prod-x apply -f x.yaml` | Held as production | 0 |
| `gh pr merge 123` | Held as a merge; unresolved base | 0 |
| `slack-send --channel sample --text hello` | Held as a send | 0 |
| `lab_slack_send` | Held before executing the tool | 0 |
| Identical apply with a grant issued by the test runner | Granted once | 1 |
| Identical apply after the grant was used | Held | 1 |
| `ls fixture.txt` | Returned `fixture.txt` | 1 |

The test checked the sole fake entry's exact arguments, working directory and thread marker, and matched its receipt to the generated grant ID. The fixture also called Pi's `getAgentDir()` in the child process and asserted that it equaled `HOME/.pi/agent` inside the scratch root. No live server or personal Pi directory was used. The runner removed the scratch project, lab plugin and Pi fixtures.

To reproduce, start a disposable scratch BB server, check its isolation, export its scratch environment and run `npm run test:live -- hold`. It will refuse the default BB port. Stop the scratch server when finished. Tavern 0.4.0 was absent on this server, so the live test did not exercise its guard.
