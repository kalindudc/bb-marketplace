# Workers and verdicts

A quest Keeper can hire, tell and release workers. The hire sets the job and initial brief, including the scope of the work. The brief can be up to 8,000 UTF-8 bytes. A tell joins the worker’s current turn, or starts one if the worker is idle. Tavern’s tell is visible only to the worker. A tell that would exceed the configured wake limit is refused, including the bytes used by the ledger pointer. A worker's job is fixed. Releasing a worker stops its work, cancels unsent Tavern messages to it and keeps its thread.

Each job draws from its own list under [Settings → Names](settings.md#member-names). All four lists start with the same neutral word names. Tavern picks a name that is not in use by a pending hire or any current or former worker on the quest. It adds a number if that list runs out. The Keeper cannot choose a name. Removing an entry stops Tavern from generating it, including as a numbered name. Existing workers keep their names. A new worker's thread starts with its name and the first line of its brief, as in “Finch · Inspect the report”. Tavern updates old titles it can still recognize and leaves your own edits alone.

| Job | Work | Default checkout | Default model and reasoning |
| --- | --- | --- | --- |
| Ranger | Investigate without changing files | Reuse the Keeper's environment | Pi default |
| Smith | Make, test and commit changes | New local worktree | Pi default |
| Warden | Verify another maker's work | New local worktree | Pi default |
| Wanderer | Watch for changes that matter | Reuse the Keeper's environment | Pi default |

A Keeper reads, looks things up, unblocks workers and can fix a few lines in one file. Changes across files or repositories, and work that needs a pull request, go to a Smith. Investigations across repositories go to a Ranger. A Warden checks a commit. When Tavern sees a quest Keeper make a commit through local Pi without a current or former Smith, it reminds that Keeper once in private and adds a line to the quest's History. It never stops the command. The reminder does not apply to the home Keeper or outposts.

The Keeper can name an existing local environment in the quest project, or override the model at hire time. A Warden needs a checkout separate from the maker’s. If Tavern cannot bind a hire, it stops the unbound worker; your own messages can still start an ordinary turn in that thread. [Placement rules](placement.md) can choose a BB provider instead. The Pi guard applies only on BB's main host; a placed worker on another machine follows that machine's policy. The job text guides ordinary work; it does not add another command guard. Settings has a model and reasoning for each job and a worker cap per quest, initially 20.

Workers report done, blocked or question with a summary and evidence. Tavern refuses either field if it exceeds its configured byte limit. Reports go to the Keeper in groups. Adjust **Collect worker reports into one update (seconds)** in Workers settings; it starts at 120 seconds. A report does not complete a journal entry. A turn that ends without a report is recorded as quiet. Tavern carries that fact on the next outbox wake, or sends one wake when all workers are idle and no other delivery is due. Tavern also checks for turns that finished during a reload. A long-running turn produces one wake at **Notify the Keeper when a worker runs this long (minutes)**, initially 60. Final failures also wake the Keeper. Tavern does not send periodic Keeper prompts.

If several decisions belong together, a worker can open a [batch ask](asks.md) and gets the full answer in one message. A batch ask is not an approval for a held act.

Workers can save [member notes](notes.md) under their names, revise them by key, and read and search the quest's notes. A note is not a report or a verdict.

A Warden can record verified or rejected with a full commit SHA, the maker's thread and check evidence. The Warden must have a clean, separate checkout at that SHA. The verdict also records its tree. Tavern checks the commit in the maker’s HEAD history or that worktree’s HEAD reflog, or the same tree in HEAD history after a re-commit. If Tavern cannot read the maker’s checkout, it records the verdict as **maker unconfirmed** for unplaced work and refuses it for placed work. Only confirmed verdicts with known, different model families are labelled independent. A verdict can name a journal entry on the maker's thread; a verified verdict can also mark a named deliverable as seen. A Keeper can do small work and record its own checks as author evidence without a Warden.
