# Tavern

Tavern lets me hand a goal to one lead agent, a Keeper, and keep the decisions that matter. The Keeper plans the quest, hires workers for scouting, building and checking, and asks me only when a decision is mine. A small guard holds the few acts that are risky on their own, like sending as me or writing to production, until the right person approves that exact act once.

Tavern 0.5.0 is a ground-up rebuild of 0.4.0, and it isn't released yet. [CHANGELOG.md](CHANGELOG.md) has what changed under Unreleased.

<picture>
  <source media="(prefers-color-scheme: dark) and (max-width: 600px)" srcset="docs/assets/architecture-narrow-dark.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg">
  <source media="(max-width: 600px)" srcset="docs/assets/architecture-narrow-light.svg">
  <img alt="How a goal moves through Tavern, in six steps. 1: a new goal in your words, or a raven from your chat inbox, reaches the home Keeper, Tavern's front door. 2: the home Keeper starts a quest with its own Keeper. 3: the quest's Keeper hires workers by job: a Ranger scouts, a Wanderer does side work, a Warden checks and a Smith builds. Brass-rimmed icons identify their jobs. Both Keepers write in Tavern's ledger, one per quest: plan, asks, held acts, workers, verdicts and history. 4: a risky act, such as the Smith's merge, is held at the guard's gate. 5: your approval goes straight to the held act and lets it through once; for sends and merges, the one above it can approve instead. 6: only then does it run outside Tavern. You also talk to any quest's Keeper directly, in its thread or by replying in your chat, and replies and asks come back to you. The guard holds sends as you, shared-branch merges, production and Terraform writes, and credential reads. Ordinary work is not held. Optional first-run setup, ravens and outposts are built in. bb providers place workers on local or remote machines. Forge adapters watch changes and deploys. Pause and optional spend caps hold work. Tavern keeps a Markdown copy of member notes per quest and can sync them through an optional notes command." src="docs/assets/architecture-light.svg" width="900">
</picture>

## Install

```sh
bb marketplace add git:github.com/kalindudc/bb-marketplace@main
bb plugin install tavern@kalindudc
```

Until 0.5.0 is tagged, the marketplace installs 0.4.0. To try 0.5.0 now, install `plugins/tavern` from a checkout of this repository's `main` with `bb plugin install <path>`.

0.5.0 starts with a fresh store. If you have 0.4.0, run `bb tavern backup save --with-data` and `bb tavern settings export > tavern.toml` in it first, then remove it. Quests, asks and journals don't carry over. Settings that still exist do, through a TOML import: the preview lists the retired keys to remove before you apply it (see [Tavern settings](docs/settings.md)).

You need:

- bb 0.50.1 or newer.
- The Pi provider. Keepers and workers are Pi threads.
- Git, and bb's git worktree environment provider. Smiths and Wardens get their own worktree by default.

Tavern installs its Pi guard on bb’s primary host by itself. macOS and Linux are supported; Windows is untested.

In the Common room or Tavern Settings, choose **Set up with an agent** to review your choices on one settings card and follow progress in the Common room, or import a TOML file you already have. Setup is optional. See [Set up Tavern](docs/setup.md).

## Your first quest

1. Start the home Keeper once: `bb tavern home start --project <project-id>`. Run `bb tavern home` to see who holds it, or add `--detail` for the thread reference.
2. Give it a goal in its thread. It starts a quest with its own Keeper. To start one yourself, pick a project in bb's new-thread composer, turn on **Quest**, write your goal and press Enter. The board below the composer shows active work and the oldest question for each quest. You can also start one with `bb tavern start "Fix the flaky sync test" --project <project-id>`.
3. Talk to the quest's Keeper in its thread. It edits the plan, hires workers and folds their reports.
4. Open **Needs you** in Tavern's Common room to answer asks from all your quests. In a thread, select the ask count in the Tavern row above the composer to answer there. If you hide the row or choose **bb's context row** in Settings, use **Answer ask** above the composer instead. The first answer wins.
5. Open a quest from Tavern's sidebar to see its goal, steps and current Keeper. Brass-rimmed icons identify jobs and round-footed crests identify quests. The [surface guide](docs/surfaces.md) explains the icons and badges. Tavern remembers your page, folds and scroll when you leave and return. On the command line, `bb tavern status` lists short quest names, Keepers and next actions for open work. Dropped quests show a short reason. Use `--detail` for full reasons, goals and references. Command-Shift-L opens any thread's journal.
6. The Keeper asks you to close the quest, showing who verified each done-when and what is still open. If a newer commit replaced the checked one, Tavern recommends a re-check. You can opt into automatic close. Write in its thread to reopen it.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark) and (max-width: 600px)" srcset="docs/assets/quest-narrow-dark.svg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/quest-dark.svg">
  <source media="(max-width: 600px)" srcset="docs/assets/quest-narrow-light.svg">
  <img alt="How a quest works, in six steps. 1: you give a goal with its done-when, and the quest's Keeper writes the plan into the quest's ledger. The ledger holds the plan, asks, held acts, workers, verdicts and history, and it is the quest's memory, not the Keeper's context. 2: the Keeper hires workers by job: a Ranger scouts, a Wanderer does side work, a Warden checks and a Smith builds. Brass-rimmed icons identify their jobs. The outbox groups due reports and events into a silent wake for the Keeper. 3: each step moves along a track in its thread's journal: to do, doing, done when the maker says so, and verified only by a Warden's verdict on the exact commit and tree, which is written to the ledger. No one verifies their own work. 4: when a decision is yours, a card with one or several questions waits in Needs you. You submit the answers together, and the first submission goes to the agent who asked. 5: when a Keeper fails, the home Keeper can start a replacement that reads the ledger first, or ask you for one decision to close or drop one or more quests. 6: the Keeper asks you to close the quest, naming every done-when with verified evidence or 'not met'. After compaction, local Pi calls load live quest standing and wakes on remote machines carry a snapshot. A worker that runs long wakes its Keeper once, after an hour by default. Every thread keeps a journal of steps, blockers and evidence." src="docs/assets/quest-light.svg" width="900">
</picture>

*How a quest works*

### Quests and Keepers

Everything belongs to a quest: its plan, asks, held acts, workers, verdicts and history. Together they are the quest's ledger. A quest has exactly one Keeper. The Keeper can do small work itself, but its own checks count as author evidence, not independent checks. If a Keeper fails or runs out of room, replace it with `bb tavern replace <quest-id> --reason "..."`. An archived Keeper has its own standing, not **Blocked**. Start a new Keeper, drop the quest from its row, or ask the home Keeper to drop or close several quests in one card. None of these needs the archived thread. The replacement gets a fresh name and takes over the plan, asks, workers and history, so the quest stays whole. The ledger shows who took over and why. See [Quests and Keepers](docs/quests.md).

### The home Keeper

The home Keeper is the chief. It takes your goals and every raven, starts quests, and replaces a Keeper that failed. It asks you before it opens an outpost or replaces a healthy Keeper. If the home Keeper is unavailable, the Common room warns you. Start it from that notice or use **Replace Home Keeper** in the home panel to hand off to a fresh Keeper. See [The home Keeper](docs/home.md).

### Workers

A Keeper hires workers in four jobs, and a worker's job never changes:

| Job | Does |
| --- | --- |
| Ranger | Scouts and investigates without changing files |
| Smith | Makes, tests and commits changes in its own worktree |
| Warden | Checks another maker's commit from a clean, separate checkout |
| Wanderer | Watches for changes and does side work |

Workers report done, blocked or a question, and Tavern folds their reports into one wake for the Keeper. A Warden's verdict records the commit and tree it checked. [Placement rules](docs/placement.md) let you choose where each job runs in a project. See [Workers and verdicts](docs/workers.md).

### Events and scheduled wakes

Keepers wake when something is delivered to them: your message, a report, an answer, a raven or a wake they scheduled. Tavern groups due updates into silent messages that join the current turn or start a new one. Your own messages stay visible. Deliveries wait in a durable outbox while work is paused or a target is gone. A new Keeper picks up held deliveries; closing or dropping the quest cancels them. See [Wakes and ticks](docs/wakes.md).

### Asks

Your Keeper asks when a decision is yours. Workers bring their questions to that Keeper. An ask can be one question or a batch. Each question has options, a recommendation and room for your own words. For a batch, step through the choices, review them, and submit once. The first submission wins, and the card shows what was accepted, where and when. If a card action fails, Tavern shows the error and tells the requester without you having to relay it. `bb tavern asks` lists the open ones. See [Asks](docs/asks.md).

### The journal

Every bb thread gets a journal, a checklist of steps, blockers and evidence, including threads outside Tavern. Open it from the thread's context card or with Command-Shift-L, tick or reopen entries, and add one from a message or the composer without sending a turn. See [Journal](docs/journal.md).

### Member notes

Keepers and workers save findings, decisions, how-tos and working notes with `tavern_note`. Open **Notes** in the thread's **Quest** tab to read them. Tavern always keeps Markdown copies and can sync them through a notes command you approve. See [Member notes](docs/notes.md).

### Pause

Use **Pause all** in Tavern’s header, or **Pause quest** on the quest page or the thread’s Quest tab. Tavern stops its turns and holds their messages. **Resume all** picks up again without lifting any individual quest’s hold. See [Pause Tavern work](docs/pause.md).

### Insights

Open [Insights](docs/insights.md) to see quest completions, what waits on you, spend against caps, and what Tavern did by itself. Ideas link to the relevant quest or Settings section without changing anything.

## Safety

On local Pi threads, the guard holds four kinds of act before they run. Ordinary work is not held.

| Held | For example |
| --- | --- |
| Sends as you | Slack and mail sends, PR comments and reviews, requesting reviewers, marking a PR ready |
| Production and Terraform writes | Production Kubernetes writes, including dry runs, and Terraform, OpenTofu or Terragrunt state writes anywhere |
| Shared-branch merges | A push or merge into the default branch or a protected branch |
| Credential reads | SSH private keys, cloud and Kubernetes credential files, keychain passwords |

Who approves a held act:

- If you asked for that exact send, merge or credential read in your own typed words, your words approve it once. No card needed.
- Otherwise approval goes one level up: a worker's act to its Keeper, a quest Keeper's own act to the home Keeper, and the home Keeper's own act to you.
- Production and Terraform writes always come to you as an exact-act card. Press **Run it once** or **Decline**, or reply `yes` or `no` in that thread.
- **Always ask me** sends the kinds you list straight to you. It starts with production and credentials.
- A grant is one use, for the one thread that asked, and it expires. No agent approves its own act.

A few things are refused outright, like a Terraform plan that would take a lock or an agent writing to Tavern's own data. [Command matcher](docs/command-matcher.md) has the full rules and what the guard can't see.

## Settings

Open **Settings** in Tavern's sidebar or **Settings → Installed plugins → Tavern** in bb, in sections you can search by label, help or key. **Settings history** shows who changed what and when.

```sh
bb tavern settings list
bb tavern settings set workersPerQuest=8
bb tavern settings export --file /absolute/path/tavern.toml
bb tavern settings import --file /absolute/path/tavern.toml --apply
```

Export and import keep your settings in your dotfiles. Agents can tune settings from their threads too. A change to a trust key waits until you choose **Apply changes** on the Tavern decision card. Tavern opens one new settings card at a time. An agent can replace or withdraw its own request but cannot replace another thread's card or your draft. The card labels each trust key. Tavern tells the requester whether you applied or declined the change or the card went stale. See [Tavern settings](docs/settings.md).

## Ravens

A raven is a short note from outside, delivered to the home Keeper as an unverified lead. Send one with **Send to Tavern** on any message, with `bb tavern raven "..."`, or from a reader command you set up, for example one that reads a Slack DM to yourself. The home Keeper routes it to a quest, starts a new quest, replies, or sets it aside. Replies and plain asks go back through a reply command, and you can answer a plain ask in that chat thread. If the Keeper doesn't reply, Tavern follows up and shows any delivery problem in Home Keeper Intake. A raven never approves an act. See [Ravens](docs/ravens.md).

## Outposts

Give ongoing work to an [outpost](docs/outposts.md). Its workers check on ticks or when told. Optional pinned probes check without a model turn and wake the Keeper only on a status change. You approve the charter and decide when to retire the outpost.

## Limits

- Keepers and workers run as Pi threads.
- The guard covers Pi threads on bb's primary host. A remote machine's own policy applies there.
- The guard classifies the literal command. It can't see a command hidden in a script that runs later, or one built at runtime.
- bb labels a button press and a direct local API call alike, and it records an unscoped command line tell like a message you typed. Tavern trusts local clients rather than trying to tell them apart.

## Forges, placement and spend

Tavern watches pull requests, review events and deployments through its built-in GitHub and GitLab adapters or a pinned command adapter. Link work by track and dependency so a merge or successful deploy can unblock the next item. Use bb providers to place workers on another checkout or machine. Check that the provider can start, verify and retire its workers before enabling a remote rule.

The quest page shows recorded spend. There is no cap unless you set one. At a cap, Tavern holds new hires, wakes and ticks rather than interrupting a running turn.

## Docs

- [Quests and Keepers](docs/quests.md): starting, replacing and closing quests, and quest standings.
- [Tavern in bb](docs/surfaces.md): Common room, quest pages, Settings, and thread controls.
- [Forge adapters](docs/forges.md), [forge reads](docs/forge-events.md) and [work items](docs/work.md): connect a forge, follow changes and deploys, and recover from failures.
- [Worker placement](docs/placement.md): choose bb checkout and machine providers.
- [Outposts](docs/outposts.md): standing duties, worker rounds and optional pinned probes.
- [Wakes and ticks](docs/wakes.md): schedule, list and cancel your own reminders.
- [Quest spend](docs/spend.md): read spend and set an optional cap.
- [Keeping a quest on track through compaction](docs/compaction.md): live standing for Keepers and workers.
- [The home Keeper](docs/home.md): routing goals and ravens, outposts, and replacing the home.
- [Workers and verdicts](docs/workers.md): the four jobs, hiring, reports and Warden verdicts.
- [Asks](docs/asks.md): answering decisions and exact-act cards.
- [Journal](docs/journal.md): the checklist on every thread.
- [Member notes](docs/notes.md): quest Markdown, handoffs and optional sync.
- [Pause Tavern work](docs/pause.md): pausing and resuming all work or one quest.
- [Command matcher](docs/command-matcher.md): what the guard holds, grants, and what it can't see.
- [Set up Tavern](docs/setup.md): the first-run interview and approval flow.
- [Tavern settings](docs/settings.md): the settings catalog, TOML export and import, and adding a setting.
- [Ravens](docs/ravens.md): reader, reply and acknowledgement commands, and answering from chat.
- [Rendered UI checks](docs/ui-checks.md): measure reflow, focus and hover on an isolated fixture.
- [CHANGELOG.md](CHANGELOG.md): what changed in each release.
