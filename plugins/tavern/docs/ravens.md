# Ravens

Send a short note to Tavern with **Send to Tavern** on a message, `bb tavern raven "Check the fixture" --link https://example.com/fixture`, or a trusted chat adapter. All three go to the home Keeper as unverified leads. A chat note or reaction does not approve an act. The home Keeper can route a raven to an open quest or outpost, write a reply, set it aside, or start a quest from its ID. Its ledger and replacement handoff show waiting ravens. A follow-up that does not answer an ask goes to the routed quest's current Keeper while the quest is open. If the quest is closed, the home Keeper gets the follow-up with the closed quest's title. An unrouted raven's follow-up also goes home. If there is no available home Keeper in either case, nothing is sent.

## Configure an adapter

Set `ravenSource`, `ravenReply` and optionally `ravenAck` in the Ravens settings section. Each is one absolute, resolved executable path on the server, outside project checkouts, agent environments and thread storage. Files cannot be group- or world-writable. Tavern runs `--help` as a preflight and pins the file’s SHA-256 and mode. Help must not read or send messages. Tavern checks the pin before each operation. If you edit a file, inspect it and run `bb tavern settings set ravenSource=/absolute/path` again (or the corresponding reply or acknowledgement key). A change or re-pin of the reader or reply command requested by an agent waits for your settings confirmation. Pins cover the entry file, not what it imports or launches.

`bb tavern ravens` shows its last good read, today’s item count, and any command error. The first read establishes a baseline. Failed reads never advance the cursor; retries back off. Global Pause stops polling and outgoing messages.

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

The reply command receives `TAVERN_RAVEN_ID`, optionally `TAVERN_RAVEN_THREAD`, and UTF-8 on stdin. It chooses the recipient; Tavern passes none. The text starts with `[raven k7m2] Keeper:`. The command can print the exact line `tavern-raven-reply: json` from its help to receive the version 1 JSON envelope: `version`, `ravenId`, `keeper`, `text`, `body`, `card`, `quest`, `asks`, `notices` and optional `push`. A Slack adapter can use `:tavern_raven:` in its header and the original plain text as fallback. Keeper replies do not repeat the automatically delivered asks.

## Answer a question

When a routed raven has a reply thread, Tavern sends a plain ask there with a handle such as `k7m2.1`. If exactly one ask offered in that thread is still open, you can reply with just the option number (1 to 3) or its exact label, ignoring case. With more than one open ask, name the handle, for example `raven@tavern k7m2.1 2`. Use the handle for an answer in your own words too. Other unnumbered replies stay as follow-up notes. Outside the thread, `raven@tavern k7m2 2` is a note, not an answer.

The adapter uses the reader envelope with `kind: "answer"`. For a bare answer, it must supply the original thread link in `replyThread`. It can supply `ravenIds` to identify the raven without a prefix, and `ravenAskHandles` to identify which numbered offers it saw. If it omits the handles, Tavern checks the offers it sent to that thread. Tavern requires your verified typed reply and checks it was written after that version was sent. A revised ask gets a new handle. Stale, closed, withdrawn or already answered asks cannot be answered again.

An exact-act card can send a link to bb, but Tavern refuses matching replies there. Production cards are not sent at all. A plain answer applies the same decision as on its card, cancels any pending timer, and leaves a receipt marked **answered from Slack**. Turn off **Send asks to raven threads** to stop bridge offers and answers without disabling context.
