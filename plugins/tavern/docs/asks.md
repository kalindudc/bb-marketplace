# Asks

A Keeper asks when you need to make a decision. Each ask shows the quest and Keeper it belongs to, why it needs you, the options and recommendation, and what keeps going while it waits.

- Pick an option and add a note if it helps, or answer in your own words. A tagged reply in the Keeper's thread also works for a plain ask: `answer <id> v<version>: <your words>`. To pick an option there, use `answer <id> v<version> option <number>: <optional note>`.
- The first answer wins. A second answer shows what was accepted, where, and when. A revised ask leaves a receipt with its reason and a link to the replacement. Not now collapses the card without answering.
- Only a plain reversible choice can have a timed recommendation. The card shows the deadline and choice. An answer, revision or withdrawal cancels the timer. A paused quest does not apply a timed default until it resumes.
- `bb tavern asks` lists open asks and links back to their cards. It does not answer them.

## Exact acts

A held act that needs you is an ask too. Check its exact command or tool input, target, working directory, and the thread that will run it. Use **Run it once** to approve only that act, or **Decline** to leave it stopped. For a production or shared-state card, you can also reply `yes`, `approve` or `run it` (or `no` or `decline`) in that thread after it opens. There is only one active exact-act card per thread.

You can refer to a PR by number in your typed approval if the Keeper's preceding draft names that exact repository and PR. If the draft names the same number in another repository too, the number alone does not approve it.

The text field on an exact-act ask sends a message to the Keeper without approving anything. A note, relay, timer, or numbered option cannot grant an act. The grant still expires and can be used only once by the thread it names.

BB cannot distinguish every unscoped CLI call from your own action. Agents must not pose as you.
