# Tavern settings

Open **Settings** in Tavern's sidebar, or go to **Settings → Installed plugins → Tavern** in bb. Tavern remembers the scroll position of its Settings page, so you can return to the same group. **Show the Home Keeper warning again** clears a dismissal from the Common room. Search by label, help, key or section; turn on **Changed from default** to see only overrides. Edits and resets stay in a draft. Use **Save changes** to apply the whole draft or **Discard** to clear it. BB warns before closing or reloading a page with a draft; when you switch away within BB, the draft stays in the same browser session. **Settings history** records one entry per form save, with the author, time and before and after values.

Use BB's Pi picker to set a model and reasoning together for each role. **Use Pi default** clears both values. Fresh installs use Pi’s defaults for each role. Upgrades keep previous nonblank defaults as explicit overrides when you hadn’t chosen a different value. The same two keys still appear in the CLI and TOML.

Under **Ravens**, **Recent items shown** sets how many recent items appear above the **Earlier** fold on the Home Keeper page, and how many recent ended quests the sidebar's **Ended** fold lists before **All ended quests**. The default is five. Use `intakeItemsShown` on the CLI or in the `[ravens]` TOML table.

```sh
bb tavern settings list            # Names and sections
bb tavern settings list --detail   # Keys and full values
bb tavern settings list --json
bb tavern settings get keeperReasoning
bb tavern settings set 'keeperReasoning=high' workersPerQuest=8
bb tavern settings reset keeperReasoning
bb tavern settings export --file /absolute/path/tavern.toml
bb tavern settings import --file /absolute/path/tavern.toml
bb tavern settings import --file /absolute/path/tavern.toml --apply
```

Export prints stable TOML to stdout unless you pass `--file`. It includes only overrides by default; `--all` adds defaults and label comments. Use `--overwrite` to replace an existing export file. For a remote file, use an absolute path and pass `--host <host-id>` if it is not on your thread's host (or the server's primary host for terminal calls).

Import also accepts `--toml "$text"`. It previews changed, unchanged, unknown and invalid entries. Unknown or invalid entries stop the entire import; remove or correct them, preview again, then pass `--apply`. Missing keys are not reset. **TOML export and import** in the Settings tab gives the same workflow with download, copy, paste or file upload.

Any agent can change settings from its thread. For a batch changing **Always ask me**, a raven read, reply or acknowledgement command, [the notes folder or sync command](notes.md), [forge profiles, send commands or send tools](forges.md), [placement rules](placement.md), [Approved probe executables](outposts.md), **Minimum time between scheduled checks** or **Run outpost checks every (minutes)**, nothing applies until you choose **Apply changes** on the Tavern decision card in the requesting thread or at the top of Tavern Settings. The card shows who requested the change and the old and new values. In the [setup interview](setup.md), every proposed change goes through this same card, even if the batch contains no trust settings. **Decline** keeps all existing values. Conflicting newer edits make a card stale rather than overwriting newer settings. Saving your own draft with a trust setting opens the same review card before the draft is applied.

Tavern queues only one new settings card at a time, including draft reviews and **Verify saved command approvals**. A new trust request from the same thread withdraws all its older cards and replaces them. If another thread's request or your own card is waiting, the new request is refused until you apply or decline the pending one. An agent can also run `bb tavern settings withdraw <confirmation-id>` from the requesting thread to remove just that card. It cannot withdraw another thread's card or your draft. Withdrawal applies nothing, updates the open surfaces live and records a receipt when the original card was anchored to a message. Older cards that were already pending before this rule stay available until settled or withdrawn.

After you apply or decline a change requested by an agent, Tavern tells that thread which keys were on the card and what happened. If a newer edit makes the card stale, the thread hears that nothing applied and the card is gone. If a click otherwise fails, the card shows an explanation and Tavern tells the requester the error and whether the card is still pending. Technical detail is under **Error details**. Repeated failures are grouped by **Combine repeated decision errors for this many seconds** under Asks (60 seconds by default). A requester withdrawing its own card does not receive a message.

Use **Verify saved command approvals** to find changed files for the raven reader, reply and acknowledgment commands, the notes command, forge scripts, and approved probe executables. The card shows the affected settings, paths, and changes in fingerprint or permissions. **Apply changes** re-pins only the file versions shown. If a file changes again, review the refreshed card before applying.

Under **Forges**, **Where workers run** accepts [placement rules](placement.md) as a JSON list. Each rule can match BB project IDs (`projects`), repositories (`repos`), or both. Use `host/owner/repo` for a repository. TOML keeps the same lists under `[[forges.placementRules]]`, for example `repos = ["code.example/team/repo"]`.

Under **Forges**, **Allow for a slower code server clock (seconds)** (`forgeClockSkewSeconds`) allows the forge clock to be behind Tavern's by up to 5 seconds when checking draft ownership. Set an integer from 0 to 60. This is an ordinary setting, not a trust setting.

Use **Notifications** to choose what reaches your devices. Quiet hours use the bb server’s clock and don’t hide decision cards.

Under **Quests and Keepers**, **Remind a quiet Keeper after** and **Post an automatic update after** default to five minutes each. The first sends an agent-only reminder during the turn. The second waits after that reminder and posts a Tavern update if the Keeper is still working and has not posted one. If bb’s provider reports one current task, Tavern names it. Neither runs while Tavern or that quest is paused. The CLI and TOML keys are `statusRemindMinutes` and `statusAutoMinutes`.

Under **Appearance**, **Quest widget** defaults to **Tavern row**, with progress and asks together above the composer. Choose **bb's context row** to keep the quest beside bb’s other segments and show asks separately above the composer. Hiding a Tavern row affects only that thread, and switching modes remembers that choice. Use `questWidget=row` or `questWidget=context` in the CLI, or the `questWidget` key under `[appearance]` in TOML.

Under **Appearance**, **Icon sheen interval (seconds)** sets the time between glints on larger Tavern icons. It defaults to 9 seconds. Use `0` to turn off the glint without turning off live event cues. Icons stay still under system reduced motion. The CLI and the `[appearance]` TOML table use `iconSheenSeconds`.

Use **Asks** to set **Questions per ask** and the text budget for [batch cards](asks.md). Use **Ravens** to set the [raven fold and wait notice](ravens.md). Use **Workers** for the [report fold](workers.md), or **Events** for the work-unblocked fold and the [delivery retry ceiling](wakes.md).

Under **Workers**, **Time to release a finished worker (minutes)** (`workerGraceMinutes`) is how long Tavern waits after it tells the Keeper a worker is finished. It defaults to 30 minutes. **Keep a worker for reuse (minutes)** (`workerKeepMinutes`) is how long the Keeper’s reason keeps a worker available. It defaults to 120 minutes. When that expires, a finished worker gets the normal release grace period. Both keys belong in `[workers]` in TOML.

Under **Quests and Keepers**, **Blocked after (minutes)** defaults to 60 minutes. It applies when the Keeper is idle, the quest has open work, and nothing is happening. Waiting for review, checks, a merge, or a deploy does not count. **Standing reason length (bytes)** sets the length of the short explanation (180 UTF-8 bytes by default); the full notes stay in the ledger. The settings keys are `blockedMinutes` and `standingReasonBytes`.

Use **Wakes and ticks** to tune [scheduled reminders](wakes.md), including how often a tick may run and how many wakes a member or quest may keep.

Use **Notes** to set the Markdown folder, configure the optional notes command and its limits, and choose whether to save close summaries. See [Member notes](notes.md).

## Member names

Search **Names** to find separate lists for the Home Keeper, Keeper, Smith, Ranger, Warden and Wanderer. Open a class, remove names with their **×** buttons, or enter one or more names separated by commas and choose **Add names**. **Restore defaults** puts the shipped list back into the draft. Use **Save changes** to apply the draft.

Each list needs at least one name. Names must be unique within the list, ignoring case, and may contain letters, numbers, spaces, hyphens or apostrophes. **Name length (characters)** defaults to 24 and applies to each entry, before any number Tavern adds. If you lower it, shorten any longer entries in the same save. Changes affect future generated names, not members already named.

The name lists are ordinary settings. To set a list from a terminal or an agent thread:

```sh
bb tavern settings set 'smithNames=["Ash","Brook"]'
```

The matching TOML uses string arrays. The six keys under `[names]` are `homeKeeper`, `keeper`, `smith`, `ranger`, `warden` and `wanderer`. The length setting uses `nameLength`.

```toml
[names]
smith = ["Ash", "Brook"]
nameLength = 24
```

## Adding a setting

Add one field to `SETTINGS_CATALOG` in [src/core/settings.ts](../src/core/settings.ts), using an existing section and field helper. For example:

```ts
ravenSource: text("ravens", "Raven reader", "Command to read new ravens.", ""),
```

The catalog supplies the UI, search, CLI, TOML and skill discovery. A field holds its key (the property name), section, label, help, default and validation schema. `list --json` includes a JSON Schema for each field; the help text describes extra checks, such as UTF-8 byte counts. Keep keys stable. List settings use JSON arrays on the CLI. In TOML, name lists use arrays of strings and structured list settings use arrays of tables. Trust settings are declared in `SETTINGS_TRUST_KEYS`. See [Ravens](ravens.md) for the executable and re-pin contract.

The grouped tab is the editor; `bb plugin config tavern` does not edit Tavern settings. On first activation after upgrading from an early 0.5 build, Tavern copies existing overrides from BB's settings storage into its own database in one transaction, without touching the originals. In TOML, the supported 0.4 aliases are the class model and reasoning fields and the keepers' always-ask list. Other retired values are reported as unknown.
