---
name: tavern-settings
description: Read, change, or carry Tavern settings between BB installs.
---

# Tavern settings

Run `bb tavern settings list --json` for the current catalog: key, section, label, help, default and value. Read one with `bb tavern settings get <key>`.

Set values with `bb tavern settings set <key>=<value> [...]`. Quote the whole pair if it contains spaces. For list settings, use a JSON array. Use `bb tavern settings reset <key>` to restore a default. Changes record your thread ID. Only the user can set `spendCapPerQuestUsd` or a per-quest spend cap. A non-null confirmation ID means nothing in that batch was applied; ask the user to confirm or decline on the card in your thread or Tavern Settings.

`bb tavern settings export` prints changed values as TOML. Add `--all` for defaults and labels, or `--file /absolute/path.toml` to save it. `bb tavern settings import --file /absolute/path.toml` (or `--toml "$text"`) previews the changes. Read the preview, fix unknown or invalid entries, then add `--apply` to save. Unlisted keys stay as they are. Forge profiles and send rules use arrays of tables. Name lists use string arrays under `[names]`, for example `smith = ["Ash", "Brook"]`. On the CLI use `bb tavern settings set 'smithNames=["Ash","Brook"]'`. Each class needs at least one name. Name changes affect future members and don't need confirmation. Changes to them from an agent thread need the user's confirmation.
