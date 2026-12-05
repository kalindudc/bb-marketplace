Give a goal to a Keeper. It plans the quest, hires workers and asks you only for your decisions. A small guard holds risky acts until the right person approves the exact act once.

## Quests, Keepers and workers

Everything belongs to a quest: its plan, asks, held acts, workers, verdicts and history, which together are the quest's ledger. A quest has exactly one Keeper. One home Keeper takes your goals, starts quests, replaces a Keeper that failed, and asks you before opening an outpost or replacing a healthy Keeper. Replace the home Keeper directly in Tavern. If no home Keeper is available, the Common room links to the project picker. A replacement gets a fresh name and takes over the whole quest, workers included. The ledger shows who took over and why.

Workers come in four jobs. A Ranger scouts, a Smith builds in its own worktree, a Warden checks another maker's commit from a clean checkout, and a Wanderer does side work. Due updates go to the agent in one silent message. Keepers can schedule wakes and ticks. A durable outbox holds deliveries while work is paused or a recipient is unavailable. A replacement Keeper picks up held deliveries.

[Outposts](https://github.com/kalindudc/bb-marketplace/blob/main/plugins/tavern/docs/outposts.md) hold ongoing duties. Workers do standing rounds on ticks. Optional approved probes run outside the Pi hold and wake the Keeper only on a status change. Only you can retire an outpost.

## Asks and the journal

An ask shows options, a recommendation and space for your own words. Answer related questions on one card and submit once. The first answer wins. **Answer ask** opens the card. Tavern tells the requester when a card fails or a settings change is applied, declined or stale. Tavern remembers your page, folds and scroll. An archived Keeper isn't blocked: replace it or drop the quest. Every thread gets a journal for steps, blockers and evidence.

## Safety

On local Pi threads, the guard holds sends as you, production and Terraform state writes, shared-branch merges, and credential reads. Ordinary work is not held, and a few unsafe operations are refused outright. Your own typed words approve the sends, merges and credential reads they name. Otherwise approval goes one level up: a worker's act to its Keeper, a Keeper's own act to the home Keeper, and the home Keeper's to you. Production and Terraform writes always come to you as an exact-act card. A grant is one use, for one thread, and expires. Pause all of Tavern or one quest at any time.

[Member notes](https://github.com/kalindudc/bb-marketplace/blob/main/plugins/tavern/docs/notes.md) stay in Markdown per quest. The Quest tab shows what synced through your optional notes command.

## Settings and ravens

Choose **Set up with an agent** in the Common room or Settings to review your settings as TOML. Or import a file or keep the defaults.

Settings have sections, search, a history, and TOML export and import for your dotfiles. Trust changes wait on one confirmation. Agents can withdraw or replace their own pending request, not someone else's.

[Ravens](https://github.com/kalindudc/bb-marketplace/blob/main/plugins/tavern/docs/ravens.md) bring short notes to the home Keeper from **Send to Tavern**, the CLI, or a reader command you set up, such as one for a Slack DM to yourself. Replies and plain asks go back through a reply command, and you can answer a plain ask there. A raven never approves an act.

## Forges, placement and limits

Watch changes and deploys through GitHub, GitLab or a command adapter. Place workers through bb's environment and machine providers. Set an optional quest spend cap to hold new deliveries and hires at a chosen amount.

Keepers and workers run on Pi, and the hold covers Pi on bb’s primary host. A remote machine’s own policy applies there. macOS and Linux are supported; Windows is untested. See the [README](https://github.com/kalindudc/bb-marketplace/blob/main/plugins/tavern/README.md) for the full picture.
