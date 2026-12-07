# Ravens

Send a short note to Tavern with **Send to Tavern** on a message, `bb tavern raven "Check the fixture" --link https://example.com/fixture`, or a trusted chat adapter. All three go to the home Keeper as unverified leads. A chat note or reaction does not approve an act. The home Keeper can route a raven to an open quest or outpost, write a reply, set it aside, or start a quest from its ID. Its ledger and replacement handoff show waiting ravens. A follow-up that does not answer an ask goes to the routed quest's current Keeper while the quest is open. If the quest is closed, the home Keeper gets the follow-up with the closed quest's title. An unrouted raven's follow-up also goes home. If there is no available home Keeper in either case, Tavern tells you that it received the follow-up but had nowhere to deliver it.

## Configure an adapter

Set `ravenSource`, `ravenReply` and optionally `ravenAck` in the Ravens settings section. Each is one absolute, resolved executable path on the server, outside project checkouts, agent environments and thread storage. Files cannot be group- or world-writable. Tavern runs `--help` as a preflight and pins the file’s SHA-256 and mode. Help must not read or send messages. Tavern checks the pin before each operation. If you edit a file, inspect it and use **Verify saved command approvals** in Tavern Settings, or run `bb tavern settings set ravenSource=/absolute/path` again (or the corresponding reply or acknowledgment key). A change or re-pin of the reader, reply or acknowledgement command requested by an agent waits for your settings confirmation. Pins cover the entry file, not what it imports or launches.

`bb tavern ravens` shows its last good read, today’s item count, and any command error. The first read establishes a baseline. Failed reads never advance the cursor; retries back off. Pause all stops polling and replies. Replies for a paused quest wait for it to resume.

A reader raven joins one home Keeper wake with other ravens received during **Collect incoming ravens for one handoff (seconds)**, initially 120 seconds. A raven sent from bb or the terminal skips that window. The read interval is separate: it determines how long the adapter can take to discover a new chat note.

## Reader

Tavern runs the reader with no arguments and no shell, from its home directory. It passes the previous opaque cursor in `TAVERN_RAVEN_CURSOR`. The reader returns one JSON object:

```json
{
  "me": "self",
  "cursor": "next-page",
  "items": [{
    "id": "note-42",
    "kind": "raven",
    "by": "self",
    "typed": true,
    "at": 1800000000000,
    "link": "https://chat.example/notes/42",
    "replyThread": "https://chat.example/notes/42",
    "line": "raven@tavern Can you check the fixture?",
    "links": [],
    "ravenIds": []
  }]
}
```

Use Unix milliseconds and HTTPS links without credentials. Report only the user’s own reactions or notes. Set `typed: true` only for a message you verified the user wrote, never for a reaction, bot or programmatic reply. A reaction may set `line: null` and omit `replyThread`. An invalid page fails without advancing. Invalid items in a valid page are skipped. Use the Ravens settings to adjust page, polling and command limits.

## Replies and acknowledgements

The optional acknowledgement command receives empty stdin and `TAVERN_RAVEN_ACK=1`, `TAVERN_RAVEN_ID` and `TAVERN_RAVEN_LINK`. A private inbox adapter can react with `:eyes:` after Tavern records the note. Tavern attempts an acknowledgement once per new raven and once per follow-up that queues a Keeper wake, using the follow-up's own message link. It does not acknowledge an ask answer, a duplicate, or a follow-up that queues no wake.

Tavern records a reply owed for every accepted chat raven with a reply thread, including follow-ups and card answers. When a reply reaches that thread, Tavern records the delivery. If the Keeper or Tavern has not answered, the next raven tick sends an update after about two read intervals. A new raven still waiting for the home Keeper first gets its collection window. After that, Tavern waits two read intervals or the configured wait-notice delay, whichever is longer. The update tells you where the raven went, why it was set aside, whether it is still waiting, or where to find your Keeper's thread.

If the reply command exits with an error, Tavern tries again with increasing delays, up to **Attempts to deliver a raven reply** (three tries by default). A reply that might already have posted, such as a command that timed out, is not sent again. Both cases show **Check Slack reply** in Home Keeper Intake if Tavern cannot send or confirm the reply, and Tavern can notify you in bb. A new installation of this update also checks chat ravens from the last 24 hours that have no recorded delivery. If an earlier send could not be confirmed, check Slack before trying again.

When the home Keeper routes a raven or starts a quest from it, Tavern posts a one-line update in the source thread. If a quest started from a raven, Tavern relays Keeper updates to its chat thread with a quest link. Closing posts the card update and one line starting with “Closed:” and naming the quest. Keepers don't send a separate closing confirmation. Replacement requests stay in bb. When the home Keeper sets a raven aside, Tavern replies with the reason. Reply there if you want it checked anyway. The home Keeper gets the follow-up with the same raven ID.

When a follow-up or answer wakes a Keeper, Tavern relays the Keeper's final reply to the same raven thread. If BB combines that wake with unrelated messages or the turn has no confirmed final text, Tavern links to the Keeper thread without copying its contents. Keeper replies, routing updates, results and fallback replies stay within the adapter's character limit and share a rolling **Ravens per hour** budget for each raven. Tavern does not send these updates without the raven's recorded reply thread. Before sending, Tavern hides recognized credentials and exact held commands, removes Tavern's internal card directives, and uses quest titles, member names and card numbers or questions in place of known IDs. Unknown IDs become plain terms, and machine fields are removed from the prose. Card links and reply syntax remain in their dedicated fields. Quest History records whether Tavern tried, sent, failed, or could not confirm a reply. For a failure, check the source chat before sending again. Older entries without a result say delivery not recorded.

The reply command receives `TAVERN_RAVEN_ID`, optionally `TAVERN_RAVEN_THREAD`, and UTF-8 on stdin. It chooses the recipient; Tavern passes none. The text **must** start with the literal prefix `[raven <id>] `, including the space, with the same ID as `TAVERN_RAVEN_ID`. For example: `[raven k7m2] Keeper: …`. A command must refuse a missing or mismatched prefix so a reply can't land in the wrong conversation. With a structured command, the readable body, Keeper and cards are separate fields. The command can print the exact line `tavern-raven-reply: json` from its help to receive the version 1 JSON envelope: `version`, `ravenId`, `keeper`, `text`, `body`, `card`, `quest`, `asks`, `notices` and optional `push`. A Slack adapter can use `:tavern_raven:` in its header and the original plain text as fallback. Keeper replies do not repeat the automatically delivered asks.

## Answer a question

When a routed raven has a reply thread, Tavern sends a plain ask there with a handle such as `k7m2.1`. If the only open card offered in that thread is an answerable ask, you can reply with the option number, an ordinal such as "the second one", or the label. You can also write "let's go with the README check". Tavern ignores case, punctuation and common filler words. A partial label must cover at least 60% of the distinct words in one option and at least twice the coverage of any other option. If the reply could mean more than one option, Tavern lists the numbered choices in the thread without waking the Keeper. A reply with a negation such as “don't close it” also gets a clarification. Cards that change state, such as close and auto-close, accept only an exact label or option number. Other unnumbered replies stay as follow-up notes. With more than one open card, name the handle, for example `raven@tavern k7m2.1 2`. Cards that only link to bb count too, including held acts. Use the handle for an answer in your own words. Outside the thread, `raven@tavern k7m2 2` is a note, not an answer. A bare ID-shaped word like `pr42` stays in the follow-up text unless you use the prefix or a numbered handle.

A batch arrives one question at a time in the same chat thread, with the same card number. Reply with the exact option label or number, `skip`, or `my answer:` followed by your own words. Wait for the next question before replying again. Nothing reaches the requesting agent until the whole card is answered. You can finish in Tavern instead: earlier Slack choices appear on the card, and Slack gets one update that the card was answered in Tavern.

The adapter uses the reader envelope with `kind: "answer"`. For a bare answer, it must supply the original thread link in `replyThread`. It can supply `ravenIds` to identify the raven without a prefix. For the offer, Tavern checks its own record of open asks it sent for that raven to that thread. Adapters can still send `ravenAskHandles`, but missing, incomplete or stale handles do not change which asks are offered. Tavern requires your verified typed reply and checks it was written after that version was sent. A revised ask gets a new handle. Stale, closed, withdrawn or already answered cards cannot be answered again. If your reply was typed before the card arrived, Tavern will ask you to reply again. If every offered card is settled, a bare number in the same thread gets the latest card's recorded outcome, not a new Keeper turn. Other plain text can still be a follow-up.

An exact-act card can send a link to bb, but Tavern refuses matching replies there. Production cards are not sent at all. A plain answer applies the same decision as on its card, cancels any pending timer, and replies with a receipt that names the recorded option. Turn off **Send asks to raven threads** to stop bridge offers and answers without disabling context.
