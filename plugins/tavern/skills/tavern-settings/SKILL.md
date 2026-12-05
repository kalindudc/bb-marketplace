---
name: tavern-settings
description: Read, change, or carry Tavern settings between BB installs.
---

# Tavern settings

`bb tavern settings list --json` shows the catalog: key, section, label, help, default and value. `bb tavern settings get <key>` reads one.

`bb tavern settings set <key>=<value> [...]` sets values. Quote a pair with spaces, and use a JSON array for lists, for example `'smithNames=["Ash","Brook"]'`. `bb tavern settings reset <key>` restores a default. Only the user can set spend caps (`spendCapPerQuestUsd` and per-quest caps).

A non-null confirmation ID means nothing in that batch applied: ask the user to choose Apply changes or Decline in your thread or Tavern Settings. Changing the notes folder or its sync command needs this card. A new request replaces your thread's older cards. If another thread's card is pending, wait for the user. `bb tavern settings withdraw <confirmation-id>` withdraws your own card without applying it. Tavern tells you whether the card was applied, declined, stale or failed. Failure is not confirmation.

`bb tavern settings export` prints changed values as TOML (`--all` adds defaults, `--file /absolute/path.toml` saves). `bb tavern settings import --file /absolute/path.toml` (or `--toml "$text"`) previews; fix unknown or invalid entries, then add `--apply`. Unlisted keys stay as they are. Forge profiles and send rules are arrays of tables. Name lists are string arrays under `[names]`, and each class keeps at least one name.
