# Quest spend and caps

Tavern shows spend in US dollars on the quest page, the Quest tab and in `bb tavern status`. It adds the own costs of the quest's current and former Keepers, workers and recorded descendants. It does not add family totals, which would count the descendants again. Tavern caches each quest reading for 60 seconds. The [Insights Spend tab](insights.md#spend) shows lifetime totals against current caps, and dated turn costs when the cost source reports them.

There is **no cap by default**. Set **Spend cap per quest (USD)** in Tavern Settings to apply a default to quests without their own cap. A quest's own cap overrides that default, including `0`, which means no cap. Set an override outside an agent thread:

```sh
bb tavern quest cap <quest-id> 25
bb tavern status --quest <quest-id> --json
```

When recorded spend reaches the cap, outbox wakes, scheduled ticks, hires and automatic Keeper replacements wait. You can still replace the Keeper directly from the quest menu in the Tavern client. This does not interrupt running turns, and the forge poller continues recording events. The cap is not a real-time billing limit: costs can rise between readings or while a turn finishes.

Tavern opens one ask for the hold. Choose **Raise to $…** to set the new cap and release the waiting deliveries, or **Keep it stopped** to keep the hold without another ask. An informal reply like “raise it” does not change the cap. An exact option label or number in a structured user reply can answer the card. Agent tools cannot answer the ask or set the cap. Like other Tavern cards, the button trusts bb's local client; bb does not distinguish the app from a program directly calling its local API.

A spend hold is separate from Pause. Resume all does not clear a spend hold. Raising or removing the cap does not clear a pause.

**Where Tavern reads quest spend** defaults to `burn`. Only you can change it. The plugin must answer the `costs` RPC with per-thread costs in USD: the input is `{ threadIds: [...] }` and the output contains `{ threads: [{ threadId, cost }] }`. Extra fields, including `familyCost`, do not affect the total. A returned `cost: null` means the thread has no usage report yet, so Tavern counts it as zero. A missing or refusing plugin, an omitted thread or a non-finite cost makes the total unknown. Tavern does not open a new hold on unknown spend. If the quest was already held, the same hold and ask survive the first unknown reading and release on a second consecutive unknown reading.
