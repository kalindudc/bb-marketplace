# The home Keeper

Run `bb tavern home start --project <project-id>` once from your terminal. This starts a Pi thread using your Keeper model and reasoning settings. Run `bb tavern home` to find it. Give it a goal in that thread. You can still start a quest directly with `bb tavern start`.

The home Keeper checks quest standings and outpost charters. It can send work to an existing Keeper or start a new quest without asking you. An outpost covers ongoing work and has no finish line. For a new outpost, the home Keeper shows you a proposal. Choose **Open it** to start the outpost with that charter. Declining or answering in your own words does not open it.

The home ledger lists waiting [ravens](ravens.md). A raven is an unverified lead. The home Keeper can route it to an existing quest or start a new quest from its ID. Starting from its ID keeps plain asks in the raven’s chat thread when a reply adapter is configured.

The home Keeper can replace a Keeper whose retries have ended in failure, whose thread is archived or gone, or who asked for a fresh start. A healthy replacement needs your **Replace Keeper** choice. The choice applies to the named holder, not its successor. The quest and its history stay in place.

When configured, the home Keeper checks the exact sends and shared-branch changes requested by quest Keepers. Production writes still require your approval, and credentials reach you with the default **Always ask me** setting. The home Keeper cannot approve its own held acts.

If the home Keeper fails, its incoming messages wait and Tavern tries to notify you once for that holder. Run `bb tavern home replace --reason "Why it needs a new holder"` to replace it. The new Keeper picks up the home notes, waiting ravens and a short index of open work. Only you can start or replace the home from the CLI. BB treats local callers to the client RPC alike; Tavern does not try to distinguish an agent imitating a user.
