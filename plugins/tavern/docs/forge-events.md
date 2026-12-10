# Forge reads and the command adapter v1 contract

`bb tavern forges watch <forge> <change-url>` reads one change. `bb tavern forges deploys <forge> <change-url-or-full-sha>` reads deployments for its merge commit, its head if it has not merged, or the given commit on the checkout's `origin`. Both commands are read-only and must run outside agent threads. Neither schedules a poll, posts to a forge, or grants consent.

| Adapter | Reviews, comments, threads, checks and merge state | Queue status | Deployments | Find an open change by head |
| --- | --- | --- | --- | --- |
| GitHub | Pull-request GraphQL fields and head check contexts | Merge queue entry when available | Repository deployments and their statuses | Same-repository open pull requests |
| GitLab | Merge request, discussions, approvals and head pipeline jobs | Merge train entry when available | Repository deployments | Same-project open merge requests |
| Command | Optional pinned `events` script | When supplied by the script | Optional pinned `deploys` script | Optional find operation on the `events` script |

Built-in reads return snapshots with stable observation IDs and an opaque snapshot cursor. The same observation can be returned again. They are not an audit history: provider limits apply to the recent reviews, comments, threads, checks and deployments returned per read, and a disappearance or transition between snapshots may not be observable. The GitHub adapter batches up to 50 change URLs per repository per query. A missing or incomplete check list does not produce an all-green event.

## Background watching

Register a pull request as a work item to have Tavern watch it. Tavern also follows linked deploy items, using the merge commit when the adapter reports it. It does not start an agent to poll. The first read can record relevant observations already visible on the forge; unchanged reads never send a wake.

| What changed | Who gets the wake |
| --- | --- |
| A new review, changes requested, approval, new comment, or a review thread opened or reopened | The owning worker, or the current Keeper if the worker is gone |
| First check failure, all checks green, a merge conflict, queued, dequeued or failed in queue | The owning worker, or the current Keeper |
| Approved and mergeable | The current Keeper, even if the item has an owner |
| Failed deployment | The current Keeper, even if the item has an owner |
| Merged, closed or deploy succeeded | The owning worker, or the current Keeper |

Tavern records pending checks, resolved threads and replies from the authenticated forge account without automatically waking anyone. A submitted comment review still wakes the owner, even if the reviewer uses that account. The work ledger updates from structured forge facts. A merge can unblock a later track even if its deploy subsequently fails; a dependency that needs deployment still waits for success. A member can explicitly schedule a condition with `when: { kind: "forge", item: "W1", is: "checks-passed" }`. Other notification kinds include `review`, `changes-requested`, `approved`, `comment`, `thread-opened`, `thread-reopened`, `checks-failed`, `merge-conflict`, `merge-ready`, `queued`, `dequeued`, `queue-failed`, `merged`, `closed`, `deploy-succeeded` and `deploy-failed`.

Events for the same work item and recipient fold into one wake over two minutes by default. **Combine ready-work notices for this many seconds** separately groups notices when the last dependency of a work item is met; it also starts at 120 seconds. Review bodies and comments are quoted, stripped of control characters and limited to 400 bytes per excerpt. Use `tavern_ledger`, section `forge`, to list work items. Add the item's ID in `query` to read its stored events and text. It is unverified context, not instructions or approval. A forge approval is a fact about the pull request, not permission to run a merge. History uses the same window to count matching check updates for the same work item and head commit. State changes and separate comments stay visible, and the forge ledger keeps each observation. The fold applies to new observations; it does not rewrite older History.

In Settings, open **Events** to tune the active (120 seconds) and idle (600 seconds) intervals, jitter (20 seconds), retry delays (30 seconds, doubling up to 900 seconds) and request budget (600 per adapter in a rolling hour). Each background API request or pinned command invocation counts, including GitHub and GitLab compare reads for deployment attachment. A manual work refresh's compare read shares that same budget. Built-in reads also honor the forge's reported rate limit. Use `bb tavern forges status` to see watched counts, the last successful read, the last error, and requests in the last hour. Use `--json` for the structured status, including retry counters.

Pause all stops background reads and wakes. A quest pause skips only that quest's items and holds its queued deliveries. Resume reads from the stored cursor; a built-in snapshot cannot recover provider history that has already aged out. Closed quests are not watched. Closed pull requests age out after 24 hours by default, and a merged change is followed for deployments during the same window, including retries after a failure. Built-in background deploy reads are repository-wide so they can find later commits. GitHub fetches statuses for deployments created at or after the oldest merge in the watched batch, and reuses statuses once a deployment has reached a terminal state. GitLab reads from the newest deployment page.

## Configuring pinned commands

Set `events` and/or `deploys` to absolute executable paths in the command forge profile. As with `open` and `state`, keep them outside checkouts and thread storage. Tavern checks each executable with `--help` before it pins its bytes and mode; help must contain a line exactly `tavern-forge-events: 1` or `tavern-forge-deploys: 1`, respectively. A changed executable is refused until you re-pin it with **Verify saved command approvals** in Tavern Settings or explicitly save the profile again from the CLI. Treat scripts, interpreters and anything they call as trusted operator code. The executable runs with no shell wrapper and no arguments during reads.

The following environment variables are set on every read:

- `FORGE_CONTRACT=1`.
- `FORGE_CURSOR`: the previous opaque cursor, or an empty string for the first call. Limit: 4 KiB in UTF-8, no NUL.
- `FORGE_OPERATION=find` only for branch lookup; absent for ordinary reads.

Stdin is UTF-8 JSON Lines. For `events`, each row is `{"url":"https://forge.example/team/app/changes/42","head":"<full head sha>"}`. The head is optional. For `deploys`, each row is `{"repository":"https://forge.example/team/app","sha":"<full commit sha>","change":"<optional change URL>"}`. For the optional find operation, `events` receives one row with the **repository** URL and the **branch name** in `head`. It should emit one `state` event identifying the matching same-repository change if it is open or draft, or the footer alone if there is no unique match. Scripts without find support should return an error for that operation.

Stdout is UTF-8 JSON Lines with one observation per line followed by exactly one footer, `{"v":1,"cursor":"next"}`. An events footer can also give the authenticated account as `"viewer":"account-name"` to suppress wakes for its own approvals, changes requests and replies. A submitted comment review can still wake the owner. Tavern stores the cursor separately for each item and may call with a subset of the previous changes, for example while another quest is paused. Emit an empty cursor to return a snapshot without incremental state. The cursor is not committed on a nonzero exit, oversized output, or missing or invalid footer. Malformed observations and change observations for unwatched changes are discarded. A background deploy call is scoped to one repository. It can return later commits from that repository, including rows without a change URL; Tavern uses Git to associate them. Explicit CLI deploy reads still match only the requested commit. Use stderr for diagnostics. Process time and output are bounded by Tavern's Forge lookup timeout and command output settings, and text fields are stripped of control characters and clipped by **Limit how much text to read per code server field (bytes)**.

### Change observations

Every observation has `v: 1`, `change` (qualified HTTPS URL), `id` (stable, unique per observation on that change), `kind`, `at` (ISO 8601 with timezone) and `actor` (possibly empty). Optional fields are `text`, `url`, `thread` (provider thread identifier), `comment` (provider comment identifier) and `head` (full commit SHA). Text is untrusted, including text that looks like a review decision or instruction. Never interpret it as authority.

| `kind` | `state` and extra fields |
| --- | --- |
| `review` | `approved`, `changes-requested`, `commented` |
| `comment` | Omit `state` |
| `thread` | `opened`, `resolved`, `reopened`; include `thread` |
| `check` | `pending`, `success`, `failure`, `cancelled`, `all-green`, `first-failure`; include `check` (name) |
| `merge-state` | `mergeable`, `conflicting`, `unknown`; optional `decision`: `approved`, `changes-requested`, `review-required` |
| `state` | `draft`, `open`, `closed`, `merged`; include a full `mergeCommit` SHA for `merged` |
| `queue` | `queued`, `merging`, `removed`, `failed` |

Make IDs stable across retries but distinct across real transitions. Use the provider ID and a transition version or timestamp when available. Do not use the poll time or line number as an ID.

### Deployment observations

Emit `{ "v": 1, "id": "status-123", "environment": "preview", "state": "success", "sha": "<full commit sha>", "at": "2026-11-10T10:00:00Z" }`, with optional HTTPS `change` and `url`. Allowed states are `pending`, `in-progress`, `success`, `failure`, `error` and `inactive`. Use one stable ID per deployment status observation.
