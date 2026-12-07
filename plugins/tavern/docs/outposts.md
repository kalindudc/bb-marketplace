# Outposts

An outpost is a standing duty without a finish line. Ask the home Keeper to propose one and choose **Open it**, or start one yourself:

```sh
bb tavern start --outpost --project <project-id> --name 'Documentation watch' \
  '{"instructions":"Look after the docs","paths":["docs/**"],"links":["https://example.com/manual"],"projects":["proj_docs"]}'
```

When the home Keeper proposes an outpost, the card shows its short name, instructions, watches and checks. Watched projects appear by name. If a project is no longer available, the card says so. The card shows which probes are approved. When there is no probe, the Keeper can schedule its own checks, which each use a model turn. Prefer an approved probe when one fits. For model checks, back off when there is nothing new and never poll faster than **Minimum time between scheduled checks (minutes)**.

You can pass plain instructions instead of JSON. A charter holds instructions, path patterns, links, project IDs and optional absolute probe paths, up to the **Limit the size of an outpost charter (bytes)** in **Settings → Outposts** (2,048 UTF-8 bytes by default). Paths match slash-separated text: `*` matches within a segment, `**` across segments and `?` matches one character. Links match the same origin and path or a child path. Project IDs match exactly. The home Keeper sees potential matches on a raven and in its ledger. These are hints, not routing rules or approval.

The outpost Keeper reads the charter in `tavern_ledger` with `section: "charter"`. It can edit instructions with `tavern_plan` using `section: "charter"`, `id: "instructions"` and the ledger's `changeCount` as `basedOn`. Notes are ordinary plan notes. To change ownership or the assigned probes, give the plan tool `id: "ownership"` and a JSON object as text. Only the fields supplied change. The card shows the charter before and after, and nothing applies until you confirm.

The home Keeper can start a finite quest with an outpost ID. The quest Keeper gets a copy of the outpost's instructions. The outpost Keeper hears when that quest starts and closes. An outpost without open work shows **Idle**; a failed Keeper shows **Blocked** and an archived one shows **Keeper archived**.

## Standing rounds

A Keeper hires a standing worker with `roundMinutes`, in whole minutes at or above **Minimum time between scheduled checks (minutes)**. The first check can happen at hire; subsequent rounds use Tavern's durable ticks. An empty round ends without a report. Tavern records **round done**, which doesn't count as a quiet worker or wake the Keeper. A finding goes through the normal report fold window. A tell queues a round now rather than waiting for the next tick. Neither pause nor a busy worker causes a backlog of rounds.

Use **Retire** in the outpost menu or run `bb tavern retire <outpost-id>`. This is your decision, not the Keeper's. It cancels ticks, releases the workers, archives their threads once safe and retains the outpost's records and linked quests. Tavern then shows the outpost as **Retired**, with a lowered-flag mark, counted apart from completed and dropped quests. As with a normal release, finish or stop placed workers and commit their changes before retiring, so work isn't discarded.

## Probes

Probes are optional. They run without a model turn and wake the outpost Keeper only when the status changes. In **Settings → Outposts**, save **Commands an outpost may run to check its watches** as a list such as `[{"path":"/opt/local/bin/check-docs"}]`. If an agent requests that settings change, it waits for your confirmation. Then include the approved absolute path in the outpost charter's `probes` list. Removing a path from the settings list stops running it. If the outpost still lists it, the ledger records the first skipped run.

An executable must be a regular file at its resolved path, executable, not group- or world-writable, and outside agent checkouts, plugin storage and thread storage. Its `--help` output must contain this line:

```text
tavern-probe: 1
```

When approved, Tavern checks the help output and pins the file's SHA-256 and mode. The server invokes the pinned executable directly, with no shell or arguments, empty standard input, and a scrubbed environment. It applies the raven command timeout and output limits. The executable must exit successfully and print one JSON line on standard output:

```json
{"v":1,"status":"ok","summary":"The docs are reachable."}
```

Use `ok`, `warn` or `fail`. The initial baseline is `ok`. Repeated results with the same status don't wake the Keeper. An invalid result, changed executable, timeout or unsuccessful exit counts as `fail` after **Failed runs before an outpost check is marked failed** failed runs in a row (two by default). The first valid result clears that streak. The wake quotes the summary as unverified text. It approves nothing. The Keeper can raise an ask or tell a Keeper whose work it affects.

**Run outpost checks every (minutes)** defaults to 5, and an agent's change to it waits for your confirmation. Global pause and the outpost's own hold stop probes. Reload and restart keep their schedules. Probe ticks don't use the Keeper’s personal wake allowance. To approve changed bytes or mode, review the file, then use **Verify saved command approvals** in Tavern Settings and apply the card. From a terminal outside an agent thread, run `bb tavern settings set 'outpostProbes=[{"path":"/opt/local/bin/check-docs"}]'` with your full list.

**Risk:** A probe runs on the BB server outside the Pi hold. The guard cannot see what it does. No shell, empty arguments, the scrubbed environment and the pin aren't a sandbox: the executable can open files, use the network, and launch programs. Review the file and what it calls before you approve it, including what its help command does. If you approve a probe that writes something, you're responsible for those writes. Leave probes off if standing rounds are enough.
