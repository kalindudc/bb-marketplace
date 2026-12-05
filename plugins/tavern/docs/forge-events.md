# Forge reads and the command adapter v1 contract

`bb tavern forges watch <forge> <change-url>` reads one change. `bb tavern forges deploys <forge> <change-url-or-full-sha>` reads deployments for its merge commit, its head if it has not merged, or the given commit on the checkout's `origin`. Both commands are read-only and must run outside agent threads. Neither schedules a poll, posts to a forge, or grants consent.

| Adapter | Reviews, comments, threads, checks and merge state | Queue status | Deployments | Find an open change by head |
| --- | --- | --- | --- | --- |
| GitHub | Pull-request GraphQL fields and head check contexts | Merge queue entry when available | Commit deployments and their statuses | Same-repository open pull requests |
| GitLab | Merge request, discussions, approvals and head pipeline jobs | Merge train entry when available | Commit deployments | Same-project open merge requests |
| Command | Optional pinned `events` script | When supplied by the script | Optional pinned `deploys` script | Optional find operation on the `events` script |

Built-in reads return snapshots with stable observation IDs and an opaque snapshot cursor. The same observation can be returned again. They are not an audit history: provider limits apply to the recent reviews, comments, threads, checks and deployments returned per read, and a disappearance or transition between snapshots may not be observable. The GitHub adapter batches up to 50 change URLs per repository per query. A missing or incomplete check list does not produce an all-green event.

## Configuring pinned commands

Set `events` and/or `deploys` to absolute executable paths in the command forge profile. As with `open` and `state`, keep them outside checkouts and thread storage. Tavern checks each executable with `--help` before it pins its bytes and mode; help must contain a line exactly `tavern-forge-events: 1` or `tavern-forge-deploys: 1`, respectively. A changed executable is refused until an explicit save re-pins it. Treat scripts, interpreters and anything they call as trusted operator code. The executable runs with no shell wrapper and no arguments during reads.

The following environment variables are set on every read:

- `FORGE_CONTRACT=1`.
- `FORGE_CURSOR`: the previous opaque cursor, or an empty string for the first call. Limit: 4 KiB in UTF-8, no NUL.
- `FORGE_OPERATION=find` only for branch lookup; absent for ordinary reads.

Stdin is UTF-8 JSON Lines. For `events`, each row is `{"url":"https://forge.example/team/app/changes/42","head":"<full head sha>"}`. The head is optional. For `deploys`, each row is `{"repository":"https://forge.example/team/app","sha":"<full commit sha>","change":"<optional change URL>"}`. For the optional find operation, `events` receives one row with the **repository** URL and the **branch name** in `head`. It should emit one `state` event identifying the matching same-repository change if it is open or draft, or the footer alone if there is no unique match. Scripts without find support should return an error for that operation.

Stdout is UTF-8 JSON Lines with one observation per line followed by exactly one footer, `{"v":1,"cursor":"next"}`. Emit an empty cursor to return a snapshot without incremental state. The cursor is not committed on a nonzero exit, oversized output, or missing or invalid footer. Malformed observations and observations for unwatched changes or commits are discarded. Use stderr for diagnostics. Process time and output are bounded by Tavern's Forge lookup timeout and command output settings, and text fields are stripped of control characters and clipped by Forge event text bytes.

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
