# Asks

A current plain ask from a [raven quest](ravens.md) can also be answered in its chat thread. Tavern names the accepted choice in the card update. A later numeric reply to an answered card gets that choice back rather than waking a Keeper. On a close card, Tavern recommends **Close** if every listed criterion is met and no tracked work is unfinished, even if the quest has no done-when list. Exact-act approvals stay in bb, and production cards are never sent to chat.

A Keeper asks when you need to make a decision. Workers send their questions to their Keeper. Each ask shows the quest and Keeper it belongs to, why it needs you, the options and recommendation, and what keeps going while it waits.

- Pick an option and add a note if it helps, or answer in your own words. Open **Answer in the Keeper’s thread instead** on a plain card for the tagged reply format: `answer <id> v<version>: <your words>`. To pick an option there, use `answer <id> v<version> option <number>: <optional note>`. Use the proposal card to open an [outpost](outposts.md) or apply a charter change. The card shows the charter without internal IDs.
- While focus is inside an ask, press **J** or **K** to move to the next or previous ask. For an expanded plain decision, press **1–4** to pick a choice (the last number is your own words). **Command-Enter** sends a plain answer, but not one that applies a change such as closing a quest or raising a cap. Use the answer button for those decisions. Exact acts have no answer shortcut. Answer buttons are disabled when Tavern is reconnecting or cannot refresh the ask; you can still edit your draft.
- Select the ask count in the Tavern row above the composer to answer without scrolling back through the conversation. The oldest card opens first. If you hide the row or use bb’s context row, **Answer ask** opens the oldest card and **Hide ask** closes it. Settings reviews outside Tavern threads still open above the composer. A card in the conversation shows the same state.
- If an answer fails, the card shows a short explanation. Technical details are under **Error details**. Tavern also tells the requesting Keeper or worker what failed and whether the card is still open. Repeated failures for the same card, action and error are coalesced; **Combine repeated decision errors for this many seconds** defaults to 60. An error notice is not an answer or an approval.
- The first answer wins. A second answer shows what was accepted, where, and when. A revised ask leaves a receipt with its reason and a link to the replacement. Not now collapses the card without answering.
- Only a plain reversible choice can have a timed recommendation. The card shows the deadline and choice. An answer, revision or withdrawal cancels the timer. A paused quest does not apply a timed default until it resumes.
- `bb tavern asks` lists open asks by Keeper and question. Add `--detail` for exact card links and versions. It does not answer them. Closing a quest withdraws its plain asks and cancels their timers.
- **Ask text limit (bytes)** caps each Keeper draft text field, including option labels and details, at 4,000 UTF-8 bytes by default. A longer field is refused so you never answer clipped text. Close and drop cards show the full quest list and done-when evidence. Outpost proposal details follow the charter size limit instead.

The local Pi guard directs quest, outpost and home Keepers from the native question tool to `tavern_ask`. The first redirect appears in History. Each question asks for one choice; split multiple picks into separate questions and put any preview information in the option detail.

## Several questions on one card

Use the headers on the card, or **Back** and **Next**, to move between questions. Each question starts with the recommended choice. Pick a different option, choose **Skip**, or write your own answer. With focus on a question, **1**, **2** and **3** select options, and **Enter** moves to the next step when you are not editing text. Review all choices and select **Submit all**. Nothing is sent before then. Your draft stays when you navigate away and back. The card and quest history keep the whole answer; Tavern sends it to the requester in one message.

If this is the only batch open in the requesting agent's thread, a typed reply such as `1A 2B 3 skip` records all three choices together. Give each question exactly once, in order; letters stand for the listed options. Anything incomplete or ambiguous stays a message to the agent, and the card stays open. Use the card for written answers or when several batches are waiting.

Keepers open a batch with `tavern_ask` and `action: "ask"`, passing `questions` instead of `draft`. Every question has a short `header` (up to 12 characters), its `question`, one to three `options` with `label` and `detail`, a one-based `recommendation`, and optional `why`. **Questions per ask** defaults to eight. **Ask text limit (bytes)** applies to each question and to their combined text; the same setting bounds all written answers together. Batches are plain decisions. Timed defaults, held acts, close proposals and settings confirmations stay on single-question cards. [Ravens](ravens.md) offer batch questions one at a time.

## Exact acts

A held act that needs you is an ask too. Check its exact command or tool input, target, working directory, and the thread that will run it. Use **Run it once** to approve only that act, or **Decline** to leave it stopped. For a production or shared-state card, you can also reply `yes`, `approve` or `run it` (or `no` or `decline`) in that thread after it opens. There is only one active exact-act card per thread. Other held acts that need you are listed while they wait for their cards to open.

Production cards show the context and namespace named in the command, or the Terraform workspace and directory. An implicit context, namespace or workspace is marked **Not specified**. A Keeper can add what changes, why and the full undo. Those are the Keeper’s check, not Tavern’s verification. While the check is missing, you can still decide from the exact act. The approval lasts 30 minutes from when you give it.

You can refer to a PR by number in your typed approval if the Keeper's preceding draft names that exact repository and PR. If the draft names the same number in another repository too, the number alone does not approve it.

The text field on an exact-act ask sends a message to the Keeper without approving anything. A note, relay, timer, or numbered option cannot grant an act. The grant expires and can be used only once by the thread it names. If the guard identifies a refused attempt against a pending grant, the receipt says **Refused at use** and gives the reason. A different command is a new hold, not evidence that the original was tried. If you decide on a worker’s act, its Keeper gets the decision and your note too.

Any program that can reach bb's local API, including an agent's `bb plugin rpc call`, can press a card's button. Agents must not pose as you.
