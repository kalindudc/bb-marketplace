# kalindudc bb marketplace

A [bb](https://getbb.app) plugin marketplace for the plugins I build for my
own setup.

## Use it

```sh
bb marketplace add git:github.com/kalindudc/bb-marketplace@main
bb plugin install agent-commands@kalindudc
bb plugin install better-browser@kalindudc
bb plugin install flare@kalindudc
bb plugin install follow-thinking@kalindudc
bb plugin install forage@kalindudc
bb plugin install gruve@kalindudc
bb plugin install jumpstart@kalindudc
bb plugin install lan-connect@kalindudc
bb plugin install lineup@kalindudc
bb plugin install loom@kalindudc
bb plugin install pi-services@kalindudc
bb plugin install update-shelf@kalindudc
bb plugin install session-log@kalindudc
bb plugin install shuttle@kalindudc
bb plugin install switchboard@kalindudc
bb plugin install vantage@kalindudc
bb plugin update follow-thinking     # after a new release is tagged
```

You can also add `git:github.com/kalindudc/bb-marketplace@main` under
**Settings → Plugin marketplaces** and browse the **kalindudc** shelf in the
plugin store.

## Plugins

| Plugin | ID | What it does |
|---|---|---|
| [Agent Commands](plugins/agent-commands) | `agent-commands` | Runs your prompt files from `~/.agents/commands` in any thread: type `!` for a menu of them, or type `/name` as in pi. Codex and Claude Code agents learn the typed form; pi expands it itself. |
| [Better Browser](plugins/better-browser) | `better-browser` | Makes bb's Browser follow your real browser: sessions from the Chrome, Arc, Brave, Edge, Vivaldi or Firefox profile you pick flow into bb while that browser stays open, Okta, Google and Microsoft sign-in pages finish in your real browser where passkeys and Okta Verify work, and Cmd+click on a link in a conversation or in bb's Browser opens it there. |
| [Flare](plugins/flare) | `flare` | Lets an agent tell you what it found while it is still working: it sends up a flare (a finding, a decision, progress or a blocker) and keeps going, and you see it in a banner above the message box and the thread's Flares tab, with a push notification for blockers. The tool returns at once and never holds the turn. |
| [Follow Thinking](plugins/follow-thinking) | `follow-thinking` | Opens thinking blocks in the timeline automatically and keeps live thinking scrolled to its newest line. Toggle it from the thread header, a thread's actions menu or the command palette. |
| [Forage](plugins/forage) | `forage` | Gives every agent web search and web fetch as bb's own tools, so a pi, Codex, Claude Code or ACP thread gets results in a real timeline row instead of a raw tool call. Keyless DuckDuckGo and Exa, Brave or SearXNG with a key, batch queries, recency and domain filters, readable markdown, GitHub-aware fetching, paging and passage search. |
| [Gruve](plugins/gruve) | `gruve` | A gruvbox theme for coding: 0px corners, flat surfaces, a JetBrains Mono interface and a composer styled as a terminal prompt. Dark mode is gruvbox soft; light mode keeps gruvbox's ink on neutral paper instead of yellow. Its settings pick the accent, the interface and code fonts, the text size, the corners and the prompt glyph. Pick it under Settings → Appearance. |
| [Jumpstart](plugins/jumpstart) | `jumpstart` | Resumes the threads a network blip stopped, in one click: a button in the sidebar footer lists every failed thread with the error that stopped it, ticks the ones that failed on a dropped connection or a timeout, and retries the ticked ones through bb's own retry. `bb jumpstart` does the same from a terminal. |
| [LAN Connect](plugins/lan-connect) | `lan-connect` | Opens this bb to phones and laptops on your home network: pair a device once with a code or QR code, then use bb in its browser at `<computer>.local`, its LAN IP or your own name. No bb account needed. |
| [Lineup](plugins/lineup) | `lineup` | Adds a Lineup tab to bb's own model menu: the models you pin from any row, then the 3 your threads used most recently. Search also finds every recent model and matches from every provider, and the menu reopens on the list you used last. |
| [Loom](plugins/loom) | `loom` | Run a software project with agents: a planner turns a goal into a validated spec and tickets, workers pick up tickets in their own worktrees, separate reviewers approve or request changes, and approved work merges into an integration branch or opens a pull request. |
| [Pi AI Services](plugins/pi-services) | `pi-services` | Writes bb's thread titles and commit messages with your own pi CLI setup — your credentials and model, no bb account. Adds a regenerate-title button to the thread header and its actions menu, and pi executable/model knobs in the plugin settings. |
| [Retitle](plugins/retitle) | `retitle` | Titles threads that bb's automatic titling left untitled (it gives up after 8 seconds), using the Shopify AI proxy and only the text you typed, so `!plan` threads get a title for the work. `bb retitle` titles any thread again or backfills untitled ones. |
| [Session Log](plugins/session-log) | `session-log` | Adds a thread side-panel tab with one flat, live, searchable log of everything the agent did: messages, thinking, commands with output and exit codes, tool calls, diffs and subagents. Open it with Mod+Shift+L. |
| [Shuttle](plugins/shuttle) | `shuttle` | Your PRs and reviews across GitHub, Delta and custom servers, saved PR boards for releases and handoffs, one-click reviews from presets, and agent threads that handle new feedback. |
| [Switchboard](plugins/switchboard) | `switchboard` | Replaces the sidebar thread list: your bb sections as coloured groups, children as trees, status at a glance, drag-and-drop organizing, status lanes and snooze. Choose it under Settings → Appearance → Sidebar. |
| [Tavern](plugins/tavern) | `tavern` | Draft: hand a goal to a Keeper, approve its quest map, then steer its builders and checker from one thread. Follow asks, reports and verified results, with a journal checklist in every thread. |
| [Update Shelf](plugins/update-shelf) | `update-shelf` | Groups every plugin with a waiting update at the top of bb's Installed plugins page, with each one's changelog read from its source on GitHub and one-click Update or Update all through bb's own update queue. No separate page: bb's cards, filters and Update dialog stay as they are. |
| [Vantage](plugins/vantage) | `vantage` | Review your agents’ changes by thread or repository. Browse worktrees, text diffs, images and recorded edits, spot overlapping changes, mark files reviewed and send comments to the agent that made the change. |

## Layout

```
marketplace.base.json     marketplace name, description and categories
entries/<id>.json         one store listing per plugin
plugins/<id>/             plugin source (a plugin can also live in its own repository)
scripts/build.mjs         checks the entries and writes marketplace.json
scripts/rules.mjs         the listing rules: bb's schema and stricter marketplaces
scripts/changelog.mjs     the changelog format, checked by npm test and npm run check
scripts/tag-releases.mjs  tags each new plugin version; run by the Tag releases workflow
scripts/git-install-build.mjs  builds each plugin the way a git install does; npm run check:install
tools/bb-cli/             the pinned bb CLI that CI builds with
marketplace.json          generated; bb reads this file, so commit it
```

## Add a plugin

1. Put the plugin in `plugins/<id>/`. Its package name must be
   `bb-plugin-<id>`, and it needs `engines.bb`, a `PLUGIN_OVERVIEW.md`
   (at most 4000 characters counting the final newline, no `#` title, no
   HTML or images, and only `https://` links) and a `CHANGELOG.md` in the
   format below.
2. Add `entries/<id>.json` by copying an existing entry. For a plugin in this
   repository, `source.git` uses this repository's URL,
   `"subdir": "plugins/<id>"` and `"tagPrefix": "<id>/"`.
3. Add a row to the table above, in alphabetical order by plugin name.
4. Run `npm run build` and commit `marketplace.json` with the change. The
   build stops and lists every problem it finds. CI runs `npm test`,
   `npm run check` and `npm run check:install` on every push to `main` and
   every pull request.
5. Push to `main`. The first release is tagged automatically (see below).
   Until a tag exists, the listing shows in the store but cannot be
   installed.

A plugin that lives in its own repository needs only steps 2 to 4, with
`source.git.url` pointing at that repository, or an `npm` source instead.

## Release a plugin

Entries follow semver tags scoped to each plugin. To release, bump
`"version"` in `plugins/<id>/package.json`, add its `CHANGELOG.md` entry in
the same commit, and push to `main`. The entry goes in the same commit as the
version bump; `npm test` and `npm run check` fail without it.

The Tag releases workflow (`.github/workflows/tag-releases.yml`) then tags
the release as `<id>/vX.Y.Z` at the commit that bumped the version. It walks
each plugin's history back to its newest tag, so a push that releases several
plugins, or one plugin more than once, gets every tag, and the next run
catches up anything a cancelled run missed. It never moves a tag. It does not
tag a version that is not newer than the plugin's newest tag, or one a later
commit reverted, and it warns when the lockfile or changelog disagrees with
the release. To see what it would tag, run `node scripts/tag-releases.mjs`.

Entries accept any `0.x` release (`>=0.1.0 <1.0.0`), so a release needs no
catalog change until 1.0. bb records the commit each tag points at and
refuses a tag that moves, so publish a fix as a new version.

## Changelogs

Every plugin has a `plugins/<id>/CHANGELOG.md`. `scripts/changelog.mjs` is the
format and `node scripts/changelog-files.mjs [id...]` prints what to fix.

```md
# Changelog

Notable changes to Lineup, newest first. Releases are tagged `lineup/vX.Y.Z` in this repository.

## 0.1.2 (2026-10-30)

### Fixed

- Recent and Lineup appear on a phone and in any window narrower than 768px, and the menu is found in the drawer bb opens there.
```

- `## X.Y.Z (YYYY-MM-DD)`, newest first, the date its tag carries.
  `## Unreleased` may sit at the top, undated.
- Sections are Added, Changed, Deprecated, Removed, Fixed, Security and
  Compatibility, in that order, only those with content. One paragraph may
  open a version.
- One bullet per change, no bold lead-in. Dated release notes are limited to
  100,000 characters so they fit in What's New. Unreleased notes have no length limit.
- A blank line between blocks, no HTML or images, one newline at the end.
- A tag older than the file needs the intro line "Releases before this file
  existed are described in their commit messages."

## Develop

On pushes to `main` and pull requests, [Plugin tests](.github/workflows/plugin-tests.yml) runs the full test script for each changed plugin; manual runs accept a comma-separated list of plugin IDs or `all`. Its `Plugin tests passed` check sums up those jobs, and is the one to require in a ruleset.

`bb plugin install git:...` installs production dependencies only, and bb provides the SDK's root entry to server and host bundles but not to the frontend bundle. A frontend import of a dev dependency, such as a runtime value from `@get-bb/plugin-sdk` while the SDK is a dev dependency, therefore passes every local build and fails only for people installing from git. The Marketplace check builds every plugin that way, from the files Git holds. Run it locally with `npm run check:install` (all plugins) or `npm run check:install -- <id>`; set `BB_PLUGIN_BUILD_CLI` to use a bb other than the one on your PATH. To fix a failure, make the import type-only, or move the package to `dependencies`. Bump `bb-app` in `tools/bb-cli` to build with a newer bb.

Each plugin is its own npm package:

```sh
cd plugins/<id>
npm install && npm test && npm run typecheck && bb plugin build
```

To run a working copy in bb, remove the marketplace install and install the
folder instead:

```sh
bb plugin remove <id>                  # also deletes the plugin's bb settings
bb plugin install "path:$PWD" --yes
bb plugin reload <id>                  # after each build
```

To preview changes to the listings, point bb at your checkout. Marketplace
names are unique on a machine, so swap the git source out and back:

```sh
bb marketplace remove kalindudc && bb marketplace add "path:$PWD"
# when done:
bb marketplace remove kalindudc && bb marketplace add git:github.com/kalindudc/bb-marketplace@main
```
