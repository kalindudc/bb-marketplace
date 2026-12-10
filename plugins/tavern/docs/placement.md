# Worker placement

Keepers normally hire workers on BB's main host. To use another checkout provider or a new machine, add a rule under **Settings → Tavern → Forges → Where workers run**. The first enabled rule that matches the worker's job and either the project ID or the repository wins. The default list is empty. An agent's edit to this setting needs your confirmation. Use a JSON array in the editor or CLI, and `[[forges.placementRules]]` tables in TOML.

```json
[
  {
    "id": "checks",
    "enabled": false,
    "jobs": ["warden"],
    "projects": ["proj_example"],
    "repos": ["code.example/team/repo"],
    "environmentProvider": "example-checkout",
    "environmentInputs": { "branch": "{branch}", "fromBranch": "{base}" },
    "machineProvider": "example-machine",
    "machineInputs": { "size": "small" }
  }
]
```

Use a nonempty `projects` list, a nonempty `repos` list, or both. A match in either list is enough. Use `host/owner/repo` for repository entries, without a scheme or credentials. Tavern reads the project's recorded Git remote from BB, so HTTPS, SSH and `git@host:owner/repo.git` forms match the same repository. The host is case-insensitive, the path is case-sensitive, and the `.git` suffix is ignored. If BB has no usable remote or can't read it, Tavern logs why and only project ID matches are available.

Use the IDs and inputs shown by `bb environment providers --json` and `bb machine providers --json`, not the display names. Omit `machineProvider` and `machineInputs` to run on BB's main host. Never put credentials in these inputs. Omit unused inputs rather than setting them to `null`, which TOML cannot preserve. A rule can set an optional Pi `model`. A model the Keeper specifies at hire time takes precedence.

For providers that accept a branch name, `{branch}` expands to `tavern/<quest-id>-<short-quest-slug>-<worker>` in environment inputs. Without that input, the provider chooses the branch name. When hiring a Warden to check a placed maker, pass the maker thread as `maker`. Use `{base}` in the Warden rule's environment inputs to pass the maker's branch to the provider, and wait for its branch to sync first if the provider requires that. The two workers need separate checkouts.

```sh
bb tavern placement check --job smith --project proj_example
bb tavern placement check --json --job warden --project proj_example --quest qst_example --name Rook --base work/fen
```

The preview checks the supplied project the same way a hire would, without spawning or reserving anything. Use `bb tavern setup discover` to see which projects each configured rule targets and which projects share a repository. Without `--quest` or `--name` it uses sample values. An explicit hire environment takes precedence: pass a local environment ID or `"local"` to skip the rule and start a fresh worktree on the main host. A bad rule or provider refusal never causes a local fallback. If the provider fails during asynchronous setup, the failed worker and its reason remain in BB and Tavern wakes the Keeper.

**Tavern's Pi guard runs only on BB's main host.** A remote worker's history says it is held by its machine's own policy. Leave remote rules disabled until the provider can start both workers, move the maker branch, support host checkout checks, and retire the machines. If those checks fail, keep the rule disabled and use local placement.

Tavern does not capture snapshots, carry dirty files or cap provider machine slots. Commit work in the assigned branch and confirm it is preserved by your provider before release. A placed worker must be idle, have no queued input, and have a clean Git checkout before release or quest close. If Tavern cannot confirm the checkout, it keeps the worker and tells the Keeper and you what to check. When the checkout is safe, Tavern archives the thread, and BB then retires eligible workspaces and disposable machines. Archival does not promise a backup or a push.

A verdict records the Warden's checked commit and tree. The Warden needs its own clean checkout at the named commit. The maker's checkout must have the commit in HEAD history or that worktree's HEAD reflog, or the same tree in HEAD history if a provider re-committed it. Tavern checks the two hosts directly; it refuses a placed verdict if it cannot read the maker's history. The checks also work with a git that lacks a few options (`config --name-only`, `status --ignore-submodules` and the reflog), as some emulated remote checkouts do, as long as the checkout has no submodules.
