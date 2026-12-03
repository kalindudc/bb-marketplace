# Ravens

A raven is a short note from outside Tavern. It reaches a Keeper as an **unverified lead**, not as a message from you. A source can read from a chat service, a file, or another system you trust. Tavern does not connect to that system itself.

A note can start with `raven@tavern`, followed by what you want checked and a link. A source can also turn an action such as a reaction into a raven with no text. Tavern compares the links to live quests’ opening requests and steers, reports, journal evidence, pull requests, merge asks, and summaries. Every new raven goes to the one **Home thread** you choose. The card shows the matched quests and their Keeper threads as hints, and the Keeper in the home thread sees those hints too. If the home is unavailable, ravens wait in the common room. If no home is set, a clear match still goes directly to its top-level Keeper; unmatched notes or ties wait in the common room.

The Keeper in the home thread reads the source when it needs more context. A note typed in your own inbox is enough to open a scouting quest or propose a plan. The Keeper can take it up, hand it to another live top-level Keeper (optionally naming one of that Keeper’s open quests), or set it aside with a reason. A receiving Keeper can only hand it back home. Both Keepers’ ledgers record the hand-off. Stop all and Pause Keepers hold hand-offs.

The Keeper uses `tavern_raven` to answer every raven. Take-up, hand-off, and set-aside record an outcome but do not send a message on their own. A text reply reaches your inbox if you configured a reply command, or stays on the raven card otherwise. The Keeper replies before a hand-off so it can still send the message. A raven-led plan always waits for your explicit approval, even if you normally allow automatic greenlights for small plans. The raven cannot answer an ask or count as your words in a brief or decision. Only a separate typed reply from you can answer a listed ask.

The Keeper’s chat card shows the line, links, and outcome. The Ledger shows waiting ravens and today’s outcomes. A quest or plan that came from one links back to its raven.

## Set it up

Ask an agent to set up the **Read command** and the optional **Reply command** and **Acknowledgement command**, or apply them yourself in **Tavern Settings → Ravens**. Leave the read command blank to turn off new reads. Without a reply command, replies stay on the raven card. Without an acknowledgement command, no acknowledgement is sent. Only you choose the **Home thread**. Pick a live top-level Keeper thread in those settings or in **Ravens waiting for a home** in the common room, then click **Save home thread**. The picker shows the Keeper name, thread title, and full thread ID; other threads with that character are not the home. Saving does not apply command changes. **Decided for you** records the change with **Undo**. Tavern keeps the home out of the cellar and carries your choice over to the successor when you refresh the Keeper.

Use absolute paths to executable files on bb’s primary host, outside project checkouts, agent environments, and thread storage. Enter the resolved path, not a shell command or a symlink. Apply runs `--help` for each changed command and records its SHA-256 fingerprint and file mode. Commands cannot be group- or world-writable. Tavern checks the same primary host, path, fingerprint and mode before each run. If a file changes, inspect it and choose **Reapply commands**. This pins the files, not their interpreters, imports, or programs found through `PATH`. Tavern protects each program file and its containing folder in local guarded scopes; use a dedicated folder and run script interpreters in isolated mode (for example, `python3 -I`). Watch mode detects writes but cannot undo them. Implement help as an exit-zero check that neither reads nor sends messages. **Answer asks from ravens** is on by default. Turn it off to keep outside replies as context. With the **Agents may change settings** grant, a Keeper, Smith or unscoped agent can set the commands and switch through `bb tavern settings set … --apply` or apply a setup proposal limited to those keys. Rangers and Wardens can propose changes but cannot apply them. Use trusted programs: the reader attests to your typed replies when answers are on. Decided for you and the Ledger show who changed it, with **Undo** to restore the previous values and pins. The Settings rows show who set them up and when. The common room shows today’s undoable changes first and folds the other decisions. Imports, settings-file loads, and backup restores do not authorize new raven programs.

Settings shows the last successful read, the number of new source items today (UTC), errors from the commands, and items that Tavern could not deliver. Stop all suspends reads. Ravens and answers wait for the regular Keeper delivery gates, including Pause Keepers, Closing time, typing holds, and a Keeper stopped by hand.

## Read command contract

Tavern runs the command without a shell or arguments. By default it reads about every 30 seconds, with jitter of up to five seconds. On failure it retries after 15 seconds, doubling the delay up to five minutes. A failed command can show a short, control-free excerpt from standard error in Settings. Keep secrets out of standard error.

Return one JSON object. By default it must fit within 256 KiB and contain no more than 50 items. If the source returns too many items, Tavern says how many it received and rejects the whole read without advancing the cursor. Have the source return a page within the limit, with a cursor for the next page.

Tavern drops malformed items or items with unusable source links, removes unusable context links, and advances the cursor for the remaining valid page. An invalid envelope or overfull page still fails the read. Use a stable source item ID and treat `TAVERN_RAVEN_CURSOR` as opaque. It is empty on the first run and advances only after a good read. Use a short cursor without null characters; the default limit is 4,096 UTF-8 bytes. Tavern remembers accepted item IDs for 24 hours by default and checks each item’s `by` against `me`.

```json
{
  "me": "reader-user",
  "cursor": "next-page",
  "items": [{
    "id": "note-42",
    "kind": "raven",
    "by": "reader-user",
    "typed": true,
    "at": 1800000000000,
    "link": "https://chat.example/notes/42",
    "replyThread": "https://chat.example/notes/42",
    "line": "raven@tavern Can you check why the lantern check fails?",
    "links": ["https://git.example/tools/lantern/pull/12"],
    "ravenIds": []
  }]
}
```

`at` is Unix time in milliseconds. Use HTTPS links without credentials. By default each link can have up to 2,048 characters and Tavern keeps up to 10 unique context links in addition to the source link. For a thread reply or reaction, include the thread root in the permalink or in `links` so it can match the original conversation. A `raven` may have `line: null` for a reaction. A text note must start its command line with `raven@tavern`, outside a quote. For a verified typed raven in a private inbox, set `replyThread` to the link where the adapter should post. Leave it unset for a reaction. Tavern saves only the addressed line, rather than the surrounding conversation. By default it keeps 280 characters, assigns up to 10 ravens per Keeper in a rolling hour, and delivers up to three raven or answer facts per tick. Overflow at first assignment is recorded as not delivered. A configured home thread receives every new raven, so its hourly budget is also the overall incoming raven cap. Returning a raven consumes that budget too. If the receiving Keeper is at its limit, a hand-off is refused and the raven stays with its current Keeper.

The source is responsible for verifying authorship before it reports `by`. In a chat service, only count reactions the user actually made and notes or answers the user actually typed. Exclude bots, app-written messages, and Keeper replies. Set `typed: true` only when the source verified the user typed the line. Do not set it for a reaction or text acquired another way. Tavern checks `by` against `me` and requires `typed: true` before applying an ask answer. Trust your reader as you would the client you use to answer asks.

## Acknowledgement command contract

Tavern runs the optional acknowledgement command after it records a new raven for a Keeper or for the common room. It does not run for duplicate or dropped items, typed answers, or ravens that exceeded the Keeper’s delivery limit. It does not wait for a Keeper to act, and Keeper delivery does not wait for it.

The executable gets no arguments and empty standard input. Its environment has `TAVERN_RAVEN_ACK=1`, the four-character `TAVERN_RAVEN_ID`, and `TAVERN_RAVEN_LINK`, the original source link. If one file handles replies too, check the acknowledgement flag before the ID. Exit zero means the command handled the acknowledgement. A command may choose not to react where a reaction would be public.

Tavern allows up to 10 attempts per source in a rolling hour by default, including failures. Stop all and Pause Keepers prevent acknowledgements from running. Tavern does not retry them. If an acknowledgement fails, see the reason in Settings or on the raven card. The raven remains recorded and eligible for ordinary Keeper delivery.

## Reply and answer contract

The reply executable receives UTF-8 text on standard input and the four-character `TAVERN_RAVEN_ID` in its environment. Raven IDs always contain a digit. If the reader supplied a thread for a verified typed raven, `TAVERN_RAVEN_THREAD` carries that thread’s HTTPS link for Keeper replies, automatic asks, and confirmations. An explicit `replyTo` can target another thread recorded for that raven. Without a source thread, the reply program opens a new conversation unless Tavern has a relevant reply thread to use. No arguments are passed. Tavern starts the reply with `[raven k7m2] Keeper name:` and includes a link back to the card. It strips control characters, keeps ordinary line breaks, and quotes any line that starts with `raven@tavern` so it cannot be mistaken for a new note or answer. Exit zero means it was sent. The reply program chooses the destination, which should be your private inbox. Tavern uses bb’s configured public app URL, or its bound local server URL if no public URL is set. Reply links are omitted when neither is available. Local URLs only work on the machine running bb.

Programs can opt in to JSON by printing a line containing exactly `tavern-raven-reply: json` in their `--help` output. Apply the reply command again after adding this line. Tavern checks the file fingerprint and mode as usual, and records JSON support alongside the pin. Programs without the line still receive plain text.

Version 1 JSON contains `ravenId`, `keeper: { name, threadUrl }`, `text` (the complete plain-text reply), `body` (just the sanitized Keeper message), `card: { url }`, and `quest: { title, url }` or `null`. URLs can be `null`. Each entry in `asks` has a handle, kind, kind label, question, reason, deadline (Unix milliseconds or `null`), options, and an exact reply line for the recommended or first option. Plan asks include the exact offered plan version, with its goal, waypoints, party, and checks. Other asks can include labeled details such as the command, target, change, undo, draft text, and pull request link. Tavern applies the same sanitizing rules to plan and card contents as it does to the Keeper message, including keeping command line breaks for display. The listing includes only the asks that fit in the plain-text reply. `notices` contains `notDelivered`, `notApplied`, and a `feedback` list. An automatic message also carries `push: "new"` for a new ask or `"updated"` when an offer changes or closes. Use `text` as the fallback for notifications, accessibility, and sources that match the `[raven ID]` prefix.

By default Tavern allows 10 reply attempts per raven and 10 per Keeper in a rolling hour. Local replies and failed sends count towards both limits. A failed or uncertain send is not retried automatically.

To return an answer, the reader emits an item with `kind: "answer"`. For example, set `line` to `raven@tavern k7m2 approved, p3x9 use the staging branch` and `ravenIds` to `[]`. Separate parts with a comma or semicolon before the next ID. For a reply whose Raven ID comes from the surrounding conversation instead of the line, provide it in `ravenIds`. An inbox adapter can also report the parent link as `replyThread` and the handles already offered there as `ravenAskHandles`. Tavern uses the handles to keep an unnumbered thread reply from landing on an ask in another thread. Include every line of a threaded message, separated by semicolons, so a change request cannot be dropped from an apparent approval. An ordinary four-letter word after a comma is not a new ID: `raven@tavern k7m2 use staging, then retry` is one answer.

A sent Keeper reply lists open user asks from the raven’s quest, with the ask kind, question, choices, and any deadline. Only asks whose full details fit are listed. Commands, drafts, changes and undo instructions can be included in the private reply. Tavern never lists another Keeper’s asks or asks from another quest, Keeper- or Tavern-only asks, notice-only records, or communication holds still awaiting Keeper review. A raven without a matched, handed-off, or accepted quest has no asks to list. If a follow-up refers to a live quest, its Keeper can take it up for that quest before replying.

Reply with the raven ID, a dot, the ask’s number, and an option ID or label, for example `raven@tavern k7m2.2 Keep what we have`. When you reply in the message’s thread, an adapter that supplies the raven ID and handles can accept a line such as `approved, close early`. A question or change request reaches the Keeper without using an answer or changing any card. A reply such as `approve k7m2.1` can answer an older card that is still open and unchanged. If the Keeper revises it, Tavern sends the revision in the same thread with a new number and marks the old number as replaced. A message that both approves and asks for a change does not apply either choice; approve the revised card separately. Tavern applies a choice only when it matches one option on one current offered ask. It ignores case and accepts simple forms such as `approve`, `approved` and `approving`. Apart from the choice and its optional raven number, use only punctuation or short acknowledgements such as “please” or “looks good”. Anything else goes to the Keeper as context. The next reply lists the exact lines to type for the current card. After a hand-off, use the number from the latest reply: prior offers are invalid and the number is required.

With **Send asks for raven quests** set to **Raven quests** (the default), Tavern can send new user asks on a raven-led quest or one with an accepted raven. It uses the newest accepted raven and continues its ask numbering. If its Keeper is still working or has not replied since the raven was assigned, Tavern holds the new push for up to 90 seconds from when the ask opened. It skips the push if the Keeper’s reply lists the ask. Otherwise it sends the push when the hold ends and no reply is in flight. Change the wait in **Settings → Limits → Raven limits → New ask push hold**; zero disables it. The hold does not delay updates, withdrawals or confirmations. It also notifies you when an offer is withdrawn, replaced or answered. The reply command and ask answers must be on. Automatic messages, including answer confirmations, default to 10 attempts per raven and 10 per Keeper in a rolling hour. They do not count against Keeper reply limits. Stop all and Pause Keepers hold unsent pushes. A failed send appears on the raven card and in Settings; it does not create an answerable offer. Choose **Off** to discard queued pushes and send asks only when a Keeper replies. When the number is optional, you can omit the ID too if the source supplies the raven ID from the thread.

Tavern applies your choice through the same checks as a card answer, records that it came from your configured source, and wakes the Keeper. This covers every card option, including placement and side-quest choices. A reply must be typed after the options were sent; it cannot answer a withdrawn, changed, previously answered or expired ask. Ambiguous replies are not applied; the next reply tells you how to choose. An applied answer is confirmed with the option and question. Concluding by raven keeps every pull request, just as a card answer with no pull request actions selected does. An applied answer returns you from Closing time as a card answer would. A cluster run cannot be granted during Closing time.

For a guarded cluster write in your lane, answer the current offer once, for example `raven@tavern k7m2.1 Run it now`. This grants one run of the exact command by the named guarded thread; the reply never runs it. The grant expires if unused.

The Keeper in the home thread reports unknown or closed raven IDs in its next reply. The per-raven lifetime cap is 10 applied ask answers by default. Refused choices and unverified context do not count towards it. Instead, Tavern delivers up to 10 context answers or refusal notices per raven in a rolling hour. Overflow is recorded without waking the Keeper.

## Slack self-DM preset

A raven typed in your Slack direct message to yourself starts its own thread. The preset learns the Raven ID from the first adapter-posted `[raven <id>]` reply there. After that, type answers or context in the same thread. The preset does not treat Keeper or app posts as your replies. A reaction elsewhere still opens a new message in your self-DM.

The preset’s user token needs `im:read` to identify your self-DM, `im:history` to read its messages and threads, `reactions:write` to add the acknowledgement, and `chat:write` to post replies to yourself. If the gateway reports a missing scope, add it to the Slack app’s user token scopes and reconnect Slack.

## Tune the limits

Find these limits under **Settings → Limits → Raven limits** by label, help text, key, or `tavern_raven`. Tavern-managed threads cannot change them.

| Setting under `limits.ravens` | Default |
| --- | --- |
| `keeper_ravens_per_hour` | 10 ravens |
| `handoffs_per_raven` | 4 hand-offs |
| `facts_per_tick` | 3 facts |
| `line_chars` | 280 characters |
| `links_per_raven` | 10 context links |
| `link_chars` | 2,048 characters per link |
| `items_per_read` | 50 source items |
| `replies_per_raven` | 10 attempts |
| `keeper_replies_per_hour` | 10 attempts |
| `push_hold_seconds` | 90 seconds |
| `pushes_per_raven_per_hour` | 10 attempts |
| `keeper_pushes_per_hour` | 10 attempts |
| `acks_per_source_per_hour` | 10 attempts |
| `answers_per_raven` | 10 applied ask answers |
| `context_answers_per_raven_per_hour` | 10 context answers or refusal notices |
| `ask_listing_chars` | 4,000 characters for a reply with full asks |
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
