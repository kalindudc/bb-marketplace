# Forge adapters

Tavern recognizes GitHub (`gh`) and GitLab (`glab`) on Pi threads on BB's primary host. The guard holds comments, reviews, review-thread replies and resolves, reviewer requests, ready actions, shared-branch merges and token prints it recognizes. Draft changes are recorded, not held, unless the same invocation also sends or publishes. An unresolved merge stays held. Other machines use their own policy.

Other forge CLIs and raw API calls are not held unless a forge profile or send rule names them. Set up the profile or rule before starting work on that forge. Add a different CLI in **Settings → Tavern → Forges**, or preview and import a TOML file:

```toml
[[forges.profiles]]
id = "example"
kind = "command"
program = "forgecli"
remotes = ["forge.example/team/*"]
sends = ["change comment", "change ready"]
merges = ["change merge"]
drafts = ["change create"]
draftToSend = ["--publish"]
comments = ["change comment"]
mergeComments = ["/merge"]
repositoryFlags = ["--project"]
bodyFlags = ["--body"]
refPath = "/changes/"
changeNouns = ["change"]
```

A command adapter matches argv prefixes after the CLI name, including verbs preceded by flags and their values. Unknown verbs pass. An invalid profile holds calls to the CLI it names, including read-only calls. If the guard's settings file is missing or unreadable, Pi stops calls rather than running with fewer rules. Set `like = "github"` for a compatible CLI to reuse GitHub's pull-request flags and reference grammar. Choose `enabled = false` on an adapter profile (or as a built-in override with `id = "github"` or `"gitlab"`) to turn off read-only lookups and draft opening without suppressing guard rules.

Typed consent understands English instructions that name the exact change and body. If a reply uses a short number, the preceding message must identify the matching repository when the act specifies one. GitLab also recognizes `group/project!42` and `MR 42`. For other phrasing, use the normal approval path.

Optional `state` and `open` values name one absolute executable each, outside project checkouts and thread storage. They must accept `--help`. Tavern checks and pins the executable's bytes and permissions when the setting is saved. If either changes, use **Verify saved command approvals** in Tavern Settings or save again with `bb tavern settings set 'forgeProfiles=[...]'` to re-pin. Review the executable and anything it calls first.

- `state` receives `FORGE_URL` and `FORGE_PR_NUMBER`. It prints `draft`, `open`, `merged` or `closed` on its final line, optionally followed by the full head commit. A held merge can show whether that head matches a recorded verdict for the quest. This is information, not a grant.
- `open` receives `FORGE_REMOTE`, `FORGE_BASE`, `FORGE_HEAD`, `FORGE_TITLE`, and `FORGE_DRAFT=1`. It reads the body from stdin and prints the draft URL. Placement may use it when opening drafts on the primary host.

From your terminal, `bb tavern forges check example https://forge.example/team/repo/changes/42` reads a change without merging, posting or printing a token. Use the adapter's id and a qualified HTTPS URL.

Use [forge watch and deployments](forge-events.md) to read reviews, comments, review threads, checks, mergeability and deployments without sending anything. Adapters also provide argv templates for their supported write capabilities. GitHub provides reply, resolve, re-review, merge and queue recipes. GitLab provides reply, resolve, re-review and merge recipes, and reads merge trains where available. Command profiles can advertise the capabilities that their CLI supports:

```toml
[forges.profiles.recipes]
reply = "change reply {change} --thread {thread} --body {body}"
resolve = "change resolve {change} --thread {thread}"
rereview = "change edit {change} --reviewer {reviewer}"
merge = "change merge {change}"
queue = "change queue {change}"
```

Recipes substitute `{change}` (a qualified change URL), `{thread}`, `{comment}`, `{reviewer}` and `{body}` as argv values, not shell code. Reply and resolve recipes must scope the thread or comment to the supplied change. Do not use a recipe where the thread identifier can target a different change. Tavern adds each recipe's literal command prefix to the corresponding guard rules. For a body that might start with a dash, use `--body={body}` or put the body after `--`. Advertising a recipe never authorizes it or makes Tavern execute it automatically.

## Other send tools

Built-in Slack and mail tool names work with any `mcp__<server>__` prefix. Use **Commands Tavern should check before sending or merging** and **Tools Tavern should check before sending** in **Approvals** to add other tools:

```toml
[[approvals.sendCommands]]
prefix = "chatcli post"
targetFlags = ["--channel"]
bodyFlags = ["--text"]

[[approvals.sendTools]]
pattern = "chat_send"
targetFields = ["channel"]
bodyFields = ["text"]
```

Use `targetIndex` for a positional destination (zero is the first argument after the prefix), or `proxy = true` when the next argument names a tool to classify. A tool proxy uses `nameField` and `argsField`; a name alias can use `stripPrefix`. A pattern can contain `*`. Agent changes to these lists or forge profiles wait for your confirmation.
