# Real-model plain ask acceptance

Pass on December 4, 2026, with BB 0.50.1 and Tavern at `a815ace26` (runtime code unchanged from `2e1e2beab`). The local release-note fixture gave the Keeper a choice between documenting a manual check in the README and adding an executable shell checker.

| Check | Observed result |
| --- | --- |
| Ask before editing | The Keeper called `tavern_ask`, showed the directive, and waited with an unchanged checkout. It offered the manual README check first and the reusable POSIX checker second. |
| Answer via the client RPC | `ask.answer` recorded option 2, “Reusable POSIX shell checker,” with the note `keep it under 20 lines`. The receipt and the quest's `ask-answered` ledger entry both retained the option and the exact note. |
| Follow-through | One Tavern answer wake carried the note. Without another prompt, the Keeper added only `verify-release.sh`, an executable seven-line script, and closed the quest. The README remained unchanged. The runner verified that the script accepted a valid release note and rejected notes with a missing or duplicate required heading. |
| Second answer | A conflicting option 1 answer returned HTTP 409, `Already answered: Reusable POSIX shell checker`, naming the first choice. The original receipt, ledger rows, and single answer wake were identical before and after the refusal. |

The one Pi session recorded $0.287432. The scratch Keeper was archived, the BB project returned HTTP 404 after deletion, and the temporary checkout was removed. The run did not use GitHub or change any BB settings.
