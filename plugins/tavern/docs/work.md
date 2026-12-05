# Work items and quest progress

Use work items for pull requests and deploys. Give each item an ID and a track. Its owner is the Keeper unless you assign a worker. Link it to a Keeper journal step when that step explains the work. Journals remain the source of step status; the quest progress view reads them rather than asking agents to keep a second checklist.

The Keeper's `tavern_work` tool plans batches and updates items. Set `dependsOn` to item IDs, or use `ID:deployed` to wait for a successful deploy. Tavern refuses missing and circular dependencies. Once every dependency of a waiting item qualifies, Tavern records the unblock and queues a folded Keeper wake. Turn off **Track unblock wakes** if you only want the ledger record. A member can also schedule `tavern_wake` with `when: {"kind":"work-item","item":"W1","is":"merged"}`.

Use `register` with the item ID, forge and change URL. When registering a new item, include its title and track in `items`. Use `open` to open a draft from a planned item's owner checkout, with its base branch in `value`. Use `refresh` to read a change from the forge and update its state; agents cannot declare an item merged or deployed themselves. For a deploy item, provide the forge and its source change URL.

Explicit registration tracks a change without granting the own-PR exception. A PR qualifies only if Tavern opened the draft or the owner's thread has a guard receipt for a successful draft call that returned that URL and began before the forge's creation timestamp. For a guarded draft, Tavern also checks the repository, branch, head commit and authenticated author. Only the current Keeper and the owning worker can use the forge's exact reply, resolve and re-review recipes on an own PR. Tavern records those calls unless **Always ask me** includes sends. It still holds merges and unrelated sends. For a command adapter to verify a guarded draft, its pinned state script must answer `FORGE_OPERATION=ownership` with a JSON object containing `url`, `repository`, `branch`, `head`, `author`, `viewer` and the ISO 8601 creation time `createdAt`. Its pinned events script must find the same change.

## Deploys, reverts and rollbacks

Tavern records each observed deployment's environment, state and link. It associates deploys with work items by merge commit. If the forge deploys a later commit, Tavern uses the local checkout to find merged items in the Git range since that environment's previous success. If there is no previous success or the commits are missing locally, Tavern only links exact merge commits. It does not fetch on your behalf. The work ledger shows the merge commit and the forge section shows the deployment link. A later success updates the affected items even after a failure.

A failed deploy wakes the live owner or the Keeper with the environment, the affected IDs, the link and both recovery paths. Review the forge evidence before choosing either path.

- **Revert PR:** Revert the affected merge commit on a branch. For a merge commit with multiple parents, verify the mainline parent before choosing it for Git. Plan a PR with `reverts: "W1"` (the affected item's ID), then use `open` to open an own draft. The draft follows normal review and its merge stays held.
- **Production rollback:** Call `tavern_work` with `action: "rollback"`, the failed item's `id`, the exact `command` and its `undo`. If the item failed in multiple environments, name the environment in `value`. This records a note, not approval. When the same command is attempted, the normal production card shows the failed deploy and undo and Tavern notifies you once. You still decide whether to run the command. The undo is information only; it is not run or approved.

## Ledger and progress

Read `tavern_ledger` with `section: "work"` to see a page, including dependencies and items it unblocks. Filter by track, state, owner (a worker thread ID or `keeper`) or query, then pass the returned `nextOffset` for more. Workers see only their items. Keepers can also read `section: "progress"` to see their journal steps, worker journals and done-when evidence. To link current evidence, use the work tool's `back` action with a done-when ID and the verified verdict or item ID in `value`. You can link a planned item before it qualifies; the criterion stays not met until the forge reports the merge or deploy.

[Closing a quest](quests.md) needs your approval unless you explicitly set a matching auto-close condition. A work item counts as evidence only when it is merged or deployed. A close card accepts only an exact option label or number when you type an answer, including on Slack.
