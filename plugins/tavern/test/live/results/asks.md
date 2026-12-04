# Live test: one ask shape

On 4 December 2026, `test/live/run.ts asks` passed with the scripted Pi provider on a disposable BB server. The test used a fake cluster command and did not call a real model or write to a real cluster.

- The Keeper posted an ask. An unscoped tell answered in the user's own words, and the Keeper received it once. A second answer was refused. The command-line list linked to the open card.
- A revised card left a receipt with the reason and replacement. An old answer was refused, and an option and its note reached the Keeper once. The Keeper could also withdraw an ask without answering it.
- The timed recommendation survived a plugin reload and won the same versioned answer write.
- A held act appeared in the ask list. Words on it reached the Keeper without closing the card or allowing the command. The named approval issued a one-time grant, a repeat answer was refused, and exactly one fake execution was logged before the receipt showed the grant as used.
- The browser showed the exact-act card and plain-decision receipts at both desktop and phone widths. The named-theme screenshot audit was not run.

The sandbox denied reads of the active Tavern database and access to the active BB port. Both scratch listeners closed and the scratch root was removed. The SecurityAgent log showed zero check-ins. No real-model run was made on the active installation.
