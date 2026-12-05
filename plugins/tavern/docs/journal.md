# Journal

Every bb thread has its own journal, including threads outside Tavern quests. Use it to see what the agent is doing, what is blocked, and what has evidence. The context card shows the progress and up to three open entries. In a narrow pane, open the journal segment above the composer. The count includes steps; a verified entry counts as complete. [Motion](surfaces.md#motion) marks a live addition or Warden verification without animating the tally or the current-entry ribbon.

You can tick an entry or reopen it from either view. Finish the steps before ticking their parent. Reopening a step also reopens its parent. The agent can record commands and their exit codes, files, URLs, pull requests or notes as evidence. A tick leaves any existing evidence in place.

From a terminal, run `bb tavern journal --thread <id>` for a read-only list. If the terminal belongs to the thread you want to see, omit `--thread`. The agent's `journal` tool changes only its own thread.

An agent can assign an entry to another thread. The idle mark is informational: it doesn't notify or wake either thread. Forks get a separate copy of the checklist without its owners, verdicts or undo history. A journal keeps up to 50 undo changes and discards them when you archive the thread. Undo refuses if the newest change belongs to someone else. The Undo beside a clear receipt is tied to that clear, and the maker cannot undo a Warden's verdict. Unarchiving keeps the entries but does not bring back the discarded undo history.
