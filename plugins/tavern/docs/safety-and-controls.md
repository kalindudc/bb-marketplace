# Safety and controls

Use this guide to configure guardrails, step away with Closing time, and pull Stop all. See [How Tavern works](design.md) for the architecture and term definitions.

Tavern's guard catches recognized acts before they run where the provider supports it. It is not a general shell or filesystem sandbox. Review any old custom tool, shell, or path rule you relied on: those rules are kept as data, but no longer block ordinary work.

## Scope modes and always-on boundaries

Set `scopes.mode` in **Settings** under **Scopes**, or via `bb tavern settings set scopes.mode=<mode> --apply`:

- **Act guard (`enforce`, default):** Holds applicable recognized sensitive acts. Ordinary calls are recorded without interruptions.
- **Watch (`watch`):** Records calls without discretionary holds.
- **Off (`off`):** Turns off ordinary audit and discretionary holds.

Open **Guardrails** in the Keeper's Ledger or under **Manage quest**, or open a member's scope details to see the call count and recent observations. The activity list has no commands, arguments, paths, or payloads and does not claim a call succeeded. Older violations remain marked as legacy scope rules.

Named sends, user-only Tavern controls, member hiring and archival restrictions, and cluster and shared-state policy are separate boundaries. Keepers, Smiths and unscoped agents with the settings grant can apply the [raven](ravens.md) read, reply, and acknowledgement commands and the ask-answer switch. Rangers and Wardens cannot apply raven settings. Tavern records the change and the agent who applied it, with Undo for the previous settings and pins. Only you choose the home thread. A raven or reaction is an unverified lead. When answers are on (the default), your configured source can attest that you typed a reply to a current ask shown in the Keeper’s reply. Tavern records your choice, the source item ID and source link, and runs the usual checks for that ask. This applies to any card option, including placement and side-quest choices. One typed reply answers the current card. A reply never bypasses Stop all or the cluster guard. Apply pins the raven command files by SHA-256 and mode; changed files do not run until reapplied. Tavern protects those files and their containing folders in local guarded scopes. Run script interpreters in isolated mode; interpreters and tools on `PATH` are outside the pin.

Tavern settings, rules, scope receipts, and guard files have a narrow write protection rather than a general path grant. Members also cannot write class or character overrides in the home or project `.agents/tavern/` directories. Keepers can still edit these overrides, and you can still save them from the Classes page. On macOS the Pi shell overlay protects those files even inside an ordinary script. On hosts without that overlay, known write targets can be checked, but an arbitrary program running under the same account can still modify them.

A Warden cannot edit or commit in the bound maker checkout. On macOS the ordinary shell overlay also protects the checkout and its Git metadata from child processes. Guarded check commands can write to verified ignored outputs and scratch, not to tracked files, Git metadata, or the network. Checks on a host without that containment are not described as sandboxed. Smiths keep their assigned-branch and draft ownership conditions; they don't need a path grant for an ordinary file edit. Own storage and quest scratch are conventions, not confinement.

Tavern records the commit named in the maker's journal evidence, or the maker's HEAD at submission when there are no tracked changes. In a primary checkout, a guarded Warden checks that commit in a detached checkout. Uncommitted primary work is captured when the Warden binds, using only tracked and staged files. Commit the work if the check must match the exact submission. Primary snapshots exclude untracked files and leave the original files, Git index, HEAD, branches and stash alone.

A linked worktree stays live so dependencies and check setup remain available. For a commit verdict, Tavern checks that its HEAD still matches the submitted commit and that no tracked files have changed. Untracked files do not count toward the verdict, but checks still run in the live worktree. The journal records the checked commit.

For a fresh snapshot, rebrief the Warden with exactly one waypoint in `waypointIds`. Tavern delivers the brief even if it cannot bind the check and explains what is missing. Local snapshots use the guarded Pi shell on macOS. Without that sandbox or when Git cannot bind a primary snapshot, the Warden can still read but cannot check from the maker's checkout. Report missing snapshot dependencies or build outputs as blocked, not rejected. Tavern removes the detached checkout when the check settles or the Warden is released, and cleans up abandoned snapshots on startup.

## Prevention versus detection

| Surface | Guarded local Pi (macOS) | Guarded local Pi (Linux) | Claude Code, Codex, or remote |
| --- | --- | --- | --- |
| Known Tavern control-file writes | Known targets checked; shell overlay (`sandbox-exec`) | Known targets checked, not arbitrary program effects | Detection only |
| Warden check isolation | Guarded maker checks are sandboxed | No filesystem or network sandbox | No filesystem or network sandbox |
| Consequential acts and sends | Prevented before execution | Prevented before execution | Detection only |
| Environment speed bumps | At launch | At launch | At launch |

Local Pi prevention requires the Pi guard shim (`bb tavern guard install`, `status`, or `uninstall` from a terminal). If the shim cannot load the guard in Act guard mode, it admits only reporting, journal and readiness tools until the guard is repaired. Scoped hires prefer Pi whenever it offers the model; otherwise the Keeper must request an explicit one-use detection-only ask. Approved non-Pi and remote members carry a **Detection only (not prevented)** label—watchers stop turns roughly one to two seconds after start and cannot undo completed pushes or sends. Guard changes require restarting open sessions, which the Member panel flags.

## Consequential acts, sends, and cluster writes

Tavern holds recognized merges, publishes, deployments, sends, deletions, credential disclosures, and cluster writes. A Keeper’s supported edits, review replies, thread resolutions and other maintenance on the quest’s own verified GitHub pull request are recorded work, not sends as you. Readiness and reviewer requests go through `tavern_pull_request` with a current Warden check. Unverified records and other forges keep their previous rules. Merging, including sending a pull request to the merge queue, still follows the exact merge guard and approval settings. Generic configuration and machine creation are not held during ordinary work, but still wait during Closing time when its stop list applies.

- **Exact shell grants:** Grant a literal command in its directory (once or for the quest, revocable anytime). Sends are always one-use. Ordinary shell grants never cover user-only controls or cluster writes, and backup restores keep history without restoring live grants.
- **Send guard:** Tavern recognizes named Slack sends, scheduled messages, posts and drafts, and Gmail and email sends and drafts. This includes direct calls and names passed through the gateway. Add tool patterns or literal shell prefixes in **Scopes → Sending and drafting** (`scopes.sendTools`); those rules add to the built-in list. When Tavern can match a held send exactly, one approval lets the guarded thread retry that exact tool and input or literal shell command once. Otherwise it remains a handoff to draft or post manually. Keeper send grants expire after the same window as cluster grants. Rechecking either kind in **Always ask** revokes the Keeper’s unused grants of that kind. Named-target draft delegation still covers drafts only.
- **Other gateway tools:** Tavern does not recognize production and credential asks from gateway tool names. It checks other gateway writes only during Closing time, by matching the inner tool name against the selected stops, not by inspecting the operation behind it. The gateway’s own permissions still apply.
- **Cluster writes:** Kubernetes mutations (`kubectl apply`, `patch`, `delete`, `scale`, `exec`, `cp`, `port-forward`, `helm install`, `helm upgrade`, `kapp deploy`, including `--dry-run`) and Terraform applies require a separate exact-command ask. **Run it now** grants one run by the named guarded thread, not an execution. You approve by default, or you can uncheck **Cluster writes** in **Always ask** to let the Keeper decide. Follow stricter production rules where they apply. Terraform, OpenTofu, and Terragrunt plans must set `TF_CLI_ARGS_plan=-lock=false` and pass `-lock=false`. On a locked state, report the lock ID and holder rather than running force-unlock.
- **macOS Git sandbox:** Tavern's own Git calls run inside an OS sandbox restricting writes to the target checkout and Git metadata and allowing network only for fetch, push, and remote discovery. Forge commands and `gh` run outside it while inheriting Tavern's Git safety overrides.

## Policy files (`scopes.yml`)

Remote-qualified Git push rules remain available in user-global `~/.agents/tavern/scopes.yml`. Tavern no longer runs a startup migration to widen an older preset or update its tool list. Saved class, project, and per-hire rules stay readable. On Pi, Tavern's class loadout hides tools outside the list and refuses calls to them, including calls through another tool. Keepers default to all tools Pi makes available, except `spawn`, `halt`, `bb_workflow_run`, `update_environment_directory`, `loom_propose`, and `burn_set_budget`, which can start, move or stop threads outside Tavern's tracking, and `AskUserQuestion`, which bypasses Tavern's decision record. The class override can still narrow a Keeper's list. An already-running Pi process keeps the previous tool list until it restarts with the gateway guards. Discovery does not waive approval for a recognized act. Path rules can still affect the Warden check sandbox and the verified checkout requirement for a Smith's assigned-branch push, but do not restrict ordinary edits.

To let a Smith push to `main` on personal repositories, add a rule to `~/.agents/tavern/scopes.yml` (checked against the actual normalized push target):

```yaml
v: 1
rules:
  - remote: github.com/your-user/*
    classes:
      smith:
        defaults:
          allowRules: [git-push-main]
```

Use `keeperMayAllow` instead of `defaults` to let Keepers opt in per hire. Remote-qualified grants cover only Git push rules (`git-push-main`, `git-push-force`, `git-push-target`). Inspect effective scopes and violations with `bb tavern scope <thread-id>` and `bb tavern violations [thread-id]`.

## Closing time

Open **Closing time** from the Common room when stepping away. Set a **Back at** reminder (default 8:00 local time), an optional 500-character note, each quest's end state (**Drafts-ready** to allow guarded local work under a temporary stop list and even finish internally while archival waits, or **Pause** to interrupt members and hold new work without releasing machines), the temporary stop list (default blocks merges, deploys, production, sends as you, deletes, and broad other writes), and whether watched members may continue (off by default).

Excluded quests and unattached errands hold. Side quests and any attached errands follow their parent. Guarded local Pi members work under the stop list in Drafts-ready quests, and locally guarded permanent members can be exempted from Pause. Solo threads keep running, with guarded solos receiving the stop list. The stop list applies to recognized shell commands and named tools such as pull request merge or deployment tools. It matches tool names regardless of capitalization.

**Back at** never reopens Tavern automatically; once passed, it shows **Due back**. Closing time ends only when you click **Return**, send a new message in a Tavern thread, or answer an ask—never on ticks, agent messages, or page reads. Returning gives you a digest of reports, decisions, open asks, and quests that returned while away, and Keepers issue fresh briefs on their next tick. Consequential blockers wake you by default (respecting notifications and quiet hours); production and cluster-write wakes are opt-in after two hours.

## Stop all and Pause every Keeper

Click **Stop all** on the Common room (or run `bb tavern stop-all`) to send a stop to every live Keeper and member, including remote machines, and hold new ticks, briefs, hires, spawns, and cleanup across restarts without changing quest state or releasing machines. By contrast, **Pause every Keeper** lets running turns finish while holding new Keeper ticks.

Live threads get a five-second stop confirmation window; unconfirmed stops show **still stopping** until observed idle. Already-running hidden tale renderers may finish while new spawns wait. Person-only messages pass while stopped, but a message queued with Tavern's automated work waits until Resume (bb's **Send now** bypasses that hold for the whole batch).

Click **Resume** on the Common room to lift the brake and notify Keepers which members were stopped. If the page is unavailable, run `bb plugin rpc call tavern resumeAll --input '{}'` from an ordinary terminal; there is no `bb tavern resume` command, and plugin or agent callers are refused. Because bb groups desktop, CLI, and unmarked calls under one `client` kind, Resume receipts note that Tavern cannot cryptographically prove a person clicked the button. Live Stop all state is excluded from portable backups.
