# Quest spend and caps

Tavern shows spend in US dollars on the quest page, the Quest tab and in `bb tavern status`. It adds the own costs of the quest's current and former Keepers, workers and recorded descendants. It does not add family totals, which would count the descendants again. Tavern caches each reading for 60 seconds.

There is **no cap by default**. Set **Spend cap per quest (USD)** in Tavern Settings to apply a default to quests without their own cap. A quest's own cap overrides that default, including `0`, which means no cap. Set an override outside an agent thread:

```sh
bb tavern quest cap <quest-id> 25
bb tavern status --quest <quest-id> --json
```

When recorded spend reaches the cap, outbox wakes, scheduled ticks and hires wait. This does not interrupt running turns, and the forge poller continues recording events. The cap is not a real-time billing limit: costs can rise between readings or while a turn finishes.

Tavern opens one ask for the hold. Choose **Raise to $…** to set the new cap and release the waiting deliveries, or **Keep it stopped** to keep the hold without another ask. An informal reply like “raise it” does not change the cap. An exact option label or number in a structured user reply can answer the card. Agent tools cannot answer the ask or set the cap. Like other Tavern cards, the button trusts bb's local client; bb does not distinguish the app from a program directly calling its local API.

A spend hold is separate from Pause. Resume all does not clear a spend hold. Raising or removing the cap does not clear a pause.

**Cost source plugin** defaults to `burn`. The plugin must answer the `costs` RPC with per-thread costs in USD: the input is `{ threadIds: [...] }` and the output contains `{ threads: [{ threadId, cost }] }`. Extra fields, including `familyCost`, do not affect the total. If the plugin is missing, refuses or does not return a usable cost for every recorded thread, Tavern reports `spend unknown; cap not enforced` instead of showing zero or holding the quest on missing data.
