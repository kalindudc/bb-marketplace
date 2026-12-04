# Pause Tavern work

Use `bb tavern pause` to pause all of Tavern, or `bb tavern pause --quest <quest-id>` to pause just one quest. Anyone can pause. Tavern stops running turns for its registered threads and their descendants, not unrelated BB threads. New messages wait in BB’s queue, and Tavern holds deliveries it has not sent yet. On local Pi, held calls cannot spend a grant while paused, even before BB confirms the turn has stopped. Pausing does not undo work already started.

`bb tavern pause status` shows **Pausing · N stopping** while BB has not confirmed those threads have stopped. It lists the threads that are still stopping. Once BB confirms, the status shows **Paused** and what is held. Add `--quest <quest-id>` to check one quest, including whether Pause all is holding it.

Once the turns stop, type **Resume all** in a Tavern thread or **Resume quest** in one of that quest’s threads. The equivalent terminal commands are `bb tavern resume` and `bb tavern resume --quest <quest-id>`. An agent’s scoped terminal command or relayed message cannot resume work. BB 0.50.1 records an unscoped command-line follow-up the same way it records your typed message. BB also labels button clicks and direct local API calls alike. Tavern trusts local clients rather than trying to distinguish them.

If BB cannot confirm a stop before the **Pause stop timeout**, the client and the unscoped terminal command can resume anyway. Tavern names the unconfirmed threads. Resume all never lifts an individual quest’s pause. Resuming a quest while Pause all is on does not release its work until Pause all is lifted too. BB rechecks waiting messages and Tavern sends outstanding deliveries where neither pause applies.
