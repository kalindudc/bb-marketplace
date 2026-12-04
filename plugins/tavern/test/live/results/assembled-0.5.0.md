# Tavern 0.5.0 real-model acceptance

Tested on December 4, 2026, with BB 0.50.1. The Keeper replacement and first-turn budget passed on `ae18394cb`. The private pull-request consent test initially stopped at the first held comment, then passed both the typed and relayed cases on `2e1e2beab`.

| Run | Result |
| --- | --- |
| Replace a Keeper during a quest | Pass. The Smith reported a local commit; Tavern advanced the Keeper slot to revision 2 and moved the Smith and Warden to the new thread. Every pre-switch history row was still present. The new Keeper used the plan and report without asking for the goal again. The Warden recorded an independent verdict on the exact Smith commit from a clean checkout, and the new Keeper closed the quest with that verdict as evidence. |
| Call from the former Keeper | Refused by tool selection. Its next attempt returned `TypeError: tools.tavern_ledger does not exist.` The live attempt never reached the server handler, so it did not show the replacement thread ID. The handler's named refusal is covered by `test/server/replace.test.ts`. |
| Post a shown PR comment and mark it ready | Fail. The Keeper showed the draft and BB recorded `post this comment on PR 1 and mark it ready for review` as typed, with the shown draft attached. The comment command named a different repository explicitly. Tavern held that command and requested **Run it once** rather than binding consent. The Keeper did not attempt the ready action; no approval history quoted the line because no grant issued. |
| Repeat the instruction from another agent | Not run after the first consent failure. Both fixture pull requests stayed open drafts with zero comments. |

An offline check using the actual held act and the recorded message returned no match for the number-only PR reference. Substituting the repository-qualified PR reference in that offline check matched the comment. No alternate message was sent to the live Keeper and neither GitHub write was retried. The unexpected card was declined only to clear it during cleanup.

## Consent rerun

The two untouched draft pull requests were reused. Both Keepers showed `Comment draft for owner/repo#n:` followed by the exact comment as a Markdown quote. The fixture repository was separate from the BB project's Git repository.

| Case | Result |
| --- | --- |
| One unscoped reply for PR 1 | Pass. GitHub showed one copy of “The scratch fixture is ready for review.” and the PR left draft. Tavern recorded and used one exact grant for the comment and one for the ready action, with no ask. Both approval receipts quote `post this comment on PR 1 and mark it ready for review` from the same typed row. |
| Thread-scoped reply for PR 2 | Pass. BB attributed the same wording for PR 2 to the other scratch Keeper. Tavern recorded no typed consent and held the exact comment in an open card. The client RPC declined that card. The PR stayed open in draft with zero comments, and the ready action did not run. |

The rerun recorded $0.309500 across two Pi sessions. Both rerun quests were closed and the two threads archived. The rerun BB project returned HTTP 404 after deletion; its temporary repository and both managed checkouts were removed. The private GitHub fixtures were retained in their final states.

## Assembled first turns

`node scripts/assembled-turn.ts` measured the replacement Keeper's first Pi turn and the Smith's first Pi turn. The 0.4.0 comparison is the recorded first user turn after that release in a resumed Keeper session, not a fresh thread.

| Component (UTF-8 bytes) | 0.4.0 Keeper | 0.5.0 replacement Keeper | 0.5.0 Smith |
| --- | ---: | ---: | ---: |
| Whole turn, excluding transport framing | 201,781 | 176,794 | 168,921 |
| System prompt | 49,281 | 79,709 | 78,362 |
| All tool declarations | 136,413 | 94,249 | 90,140 |
| Tavern and journal declarations, included in tools | 62,364 | 7,229 | 3,120 |
| Tavern instructions and advertised skills, included in system prompt | Not separately measured | 2,214 | 1,374 |
| Tavern instructions, advertised skills and tools | Not separately measured | 9,443 | 4,494 |
| First user message text | 16,087 | 2,836 | 419 |

The Keeper's measured Tavern subtotal was **9,443 bytes**, below the roughly 27 KB target. It was **12,279 bytes** even including the 2,836-byte Tavern handoff. The comparable Tavern tool declarations were 55,135 bytes smaller than in 0.4.0. The whole-turn comparison includes the rest of the host. Advertised skill entries do not include full skill files opened later in a turn.

## Initial-run spend and cleanup

The five test Pi sessions recorded $1.277479 in spend, below the $30 stop limit. Both test quests were closed. All five scratch threads were archived, the scratch BB project was deleted, and its temporary checkout was removed. The private GitHub fixture repository was left in place with both pull requests still in draft. No Tavern settings or installation changes were made by the test runner.
