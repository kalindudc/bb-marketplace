Give a goal to a Keeper. It plans the quest, hires workers and asks you only for your decisions. A small guard holds risky acts until the right person approves the exact act once.

## Quests, Keepers and workers

Everything belongs to a quest: its plan, asks, held acts, workers, verdicts and history, which together are the quest's ledger. A quest has exactly one Keeper. One home Keeper takes your goals, starts quests, replaces a Keeper that failed, and asks you before opening an outpost or replacing a healthy Keeper. Replace the home Keeper directly in Tavern. If no home Keeper is available, the Common room links to the project picker. A replacement gets a fresh name and takes over the whole quest, workers included. The ledger shows who took over and why.

Workers come in four jobs. A Ranger scouts, a Smith builds in its own worktree, a Warden checks another maker's commit from a clean checkout, and a Wanderer does side work. Keepers wake on delivered events and can schedule their own wakes or ticks. A durable outbox holds deliveries while work is paused.

[Outposts](https://github.com/kalindudc/bb-marketplace/blob/main/plugins/tavern/docs/outposts.md) hold ongoing duties. Workers do standing rounds on ticks. Optional approved probes run outside the Pi hold and wake the Keeper only on a status change. Only you can retire an outpost.

## Asks and the journal

Every ask has one shape: a question, options, a recommendation and room for your own words. The first answer wins. **Answer ask** focuses the card or opens it at the composer. Tavern remembers the last page, folds and scroll. An archived Keeper shows separately from blocked work; you can start a replacement or drop the quest without its Keeper. Every bb thread also gets a journal, a checklist of steps, blockers and evidence that you can tick, reopen and add to from a message or the composer.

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
