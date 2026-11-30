# Ravens

A raven is a short note from outside Tavern. It reaches a Keeper as an **unverified lead**, not as a message from you. A source can read from a chat service, a file, or another system you trust. Tavern does not connect to that system itself.

A note can start with `raven@tavern`, followed by what you want checked and a link. A source can also turn an action such as a reaction into a raven with no text. Tavern compares the links to live quests’ opening requests and steers, reports, journal evidence, pull requests, merge asks, and summaries. A matching quest’s top Keeper gets the raven. If different Keepers match, the home Keeper gets it and asks in Tavern if the context is unclear. If nothing matches, the raven goes home. If the home is unavailable or unset, the common room shows a Needs you card. Pick a Keeper or set the raven aside.

The Keeper checks the source context. It can open a scouting quest if it has no live quest, make the next plan for one of its own quests raven-led, or set the raven aside with a reason. A raven-led plan always waits for your approval in Tavern, even if you normally allow automatic greenlights for small plans. A raven cannot answer an ask, release a hold, change a rule, resume a quest, or count as your words in a brief or decision.

The Keeper’s chat card shows the line, links, and outcome. The Ledger shows waiting ravens and today’s outcomes. A quest or plan that came from one links back to its raven.

## Set it up

In **Tavern Settings → Ravens**, choose a **Home Keeper** and enter the **Read command**. Leave the read command blank to turn off new reads. Choose an optional **Reply command** if you want the Keeper to reply outside Tavern. Without it, replies stay on the raven card. Tavern keeps the home Keeper out of the cellar and carries your choice over when you refresh the Keeper.

Use absolute paths to executable files on bb’s primary host, outside project checkouts, agent environments, and thread storage. Enter the resolved path, not a shell command or a symlink. Changing the commands runs each configured program with `--help` before saving. Implement help as an exit-zero check that neither reads nor sends messages. Only you can change these settings. A setup proposal can stage `ravens.source`, `ravens.reply`, and `ravens.home`, but it only takes effect when you apply it. Imports, settings-file loads, the settings CLI, and backup restores do not authorize new raven programs.

Settings shows the last successful read, the number of new source items today (UTC), the last error, and items that Tavern could not deliver. Stop all suspends reads. Ravens and answers wait for the regular Keeper delivery gates, including Pause Keepers, Closing time, typing holds, and a Keeper stopped by hand.

## Read command contract

Tavern runs the command without a shell or arguments. By default it reads about every 30 seconds, with jitter of up to five seconds. On failure it retries after 15 seconds, doubling the delay up to five minutes. A failed command can show a short, control-free excerpt from standard error in Settings. Keep secrets out of standard error.

Return one JSON object. By default it must fit within 256 KiB and contain no more than 50 items. If the source returns too many items, Tavern says how many it received and rejects the whole read without advancing the cursor. Have the source return a page within the limit, with a cursor for the next page.

Use a stable source item ID and treat `TAVERN_RAVEN_CURSOR` as opaque. It is empty on the first run and advances only after a good read. Use a short cursor without null characters; the default limit is 4,096 UTF-8 bytes. Tavern remembers accepted item IDs for 24 hours by default and checks each item’s `by` against `me`.

```json
{
  "me": "reader-user",
  "cursor": "next-page",
  "items": [{
    "id": "note-42",
    "kind": "raven",
    "by": "reader-user",
    "at": 1800000000000,
    "link": "https://chat.example/notes/42",
    "line": "raven@tavern Can you check why the lantern check fails?",
    "links": ["https://git.example/tools/lantern/pull/12"],
    "ravenIds": []
  }]
}
```

`at` is Unix time in milliseconds. Use HTTPS links without credentials. By default each link can have up to 2,048 characters and Tavern keeps up to 10 unique context links in addition to the source link. For a thread reply or reaction, include the thread root in the permalink or in `links` so it can match the original conversation. A `raven` may have `line: null` for a reaction. A text note must start its command line with `raven@tavern`, outside a quote. Tavern saves only the addressed line, rather than the surrounding conversation. By default it keeps 280 characters, assigns up to 10 ravens per Keeper in a rolling hour, and delivers up to three raven or answer facts per tick. Overflow at assignment is recorded as not delivered.

The source is responsible for verifying authorship before it reports `by`. In a chat service, only count reactions the user actually made and notes or answers the user actually typed. Exclude bots, app-written messages, and Keeper replies. Tavern checks the source’s reported identity again, but cannot prove who typed an item.

## Reply and answer contract

The reply executable receives UTF-8 text on standard input and the four-character `TAVERN_RAVEN_ID` in its environment. Raven IDs always contain a digit. No arguments are passed. Tavern starts the reply with `[raven k7m2] Keeper name:` and includes a link back to the card. It strips control characters, keeps ordinary line breaks, and quotes any line that starts with `raven@tavern` so it cannot be mistaken for a new note or answer. Exit zero means it was sent. The reply program chooses the destination, which should be your private inbox.

By default Tavern allows 10 reply attempts per raven and 10 per Keeper in a rolling hour. Local replies and failed sends count towards both limits. A failed or uncertain send is not retried automatically.

To return an answer, the reader emits an item with `kind: "answer"`. For example, set `line` to `raven@tavern k7m2 approved, p3x9 use the staging branch` and `ravenIds` to `[]`. Separate parts with a comma or semicolon before the next ID. For a reply whose Raven ID comes from the surrounding conversation instead of the line, provide it in `ravenIds`. An ordinary four-letter word after a comma is not a new ID: `raven@tavern k7m2 use staging, then retry` is one answer.

An answer goes to the Keeper holding that raven and is still unverified. The Keeper points you to the Tavern card. **Even “approved” never greenlights a plan from outside Tavern.** Unknown or closed IDs and answers above the per-raven cap (10 by default) are recorded as not delivered and noted in the home Keeper’s next reply.

## Tune the limits

Find these limits under **Settings → Limits → Raven limits** by label, help text, key, or `tavern_raven`. Tavern-managed threads cannot change them.

| Setting under `limits.ravens` | Default |
| --- | --- |
| `keeper_ravens_per_hour` | 10 ravens |
| `facts_per_tick` | 3 facts |
| `line_chars` | 280 characters |
| `links_per_raven` | 10 context links |
| `link_chars` | 2,048 characters per link |
| `items_per_read` | 50 source items |
| `replies_per_raven` | 10 attempts |
| `keeper_replies_per_hour` | 10 attempts |
| `answers_per_raven` | 10 delivered answers |
| `output_bytes` | 262,144 bytes of standard output |
| `stderr_bytes` | 400 bytes for the error excerpt |
| `cursor_bytes` | 4,096 UTF-8 bytes |
| `command_timeout_ms` | 20,000 ms |
| `host_grace_ms` | 10,000 ms beyond the command timeout |
| `read_interval_ms` | 30,000 ms |
| `read_jitter_ms` | 5,000 ms either way |
| `backoff_min_ms` | 15,000 ms before the first retry |
| `backoff_max_ms` | 300,000 ms between retries |
| `dedupe_hours` | 24 hours |
| `restatement_ravens` | 10 open ravens |
| `restatement_bytes` | 800 bytes of Keeper context |
