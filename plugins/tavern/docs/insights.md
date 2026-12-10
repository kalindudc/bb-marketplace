# Insights

Open **Insights** just above Settings, choose **Tavern: Open Insights** from bb’s command palette, or follow **This week** at the foot of the Home Keeper page. The Home Keeper line counts completions and answers since Monday in your local time. Insights remembers your tab and range in this bb window.

Choose **7d**, **30d**, or **90d** to look back from now. If the range starts before Tavern’s first history entry, Insights shows the date the records start. A single note lists any unavailable headline figures. An unknown cost or time is not treated as zero.

## Overview

- **Quests completed** counts the most recent ending for each quest in the range, apart from drops and retired outposts. Starts and endings are counted separately: a quest can finish in this period even if it started before it. Median time to close uses completed quests with a recorded start and end. Spend per completed quest uses lifetime cost, not just turns in the range.
- **Ideas** point to the recorded numbers behind a suggestion. The one action opens the relevant Settings section or quest. It does not change a rule, run a command, or spend anything. A handoff alone is not an error and does not trigger a suggestion to review the Keeper model.
- **Where quests spend their time** divides the open time recorded in the range into pauses, command holds, open asks, and the remaining working or idle time. If those states overlap, paused time comes first, then time held by the guard, then time waiting on an ask. It does not measure active model time or past global pauses.
- **Your attention** counts asks opened and your answers by week. The answer bars distinguish Tavern cards, Slack ravens and thread replies. If only one or two weeks have any asks or answers, their counts also appear above the chart. Automatic defaults are not counted as your answers. The median uses answers with a recorded opening time.
- **The party** shows hires, retained journal steps marked done, and recorded Warden checks of each job’s work, including work done by a current or former Keeper. Older hires may record only a family, not the exact model. **Keeper reliability** counts failures and handoffs without assuming that every handoff was a failure.
- **Work and re-checks** shows the median time from quest start to the first and latest verified steps on quests with a verification in the range. A verified step counts once, at its first maker-confirmed verdict. The checks-to-verify figure and rework share count linked attempts through that verdict. Rejection rates group recorded verdicts by the maker’s job. Warden cost per step uses the release costs of the Wardens who checked those steps; it is blank if any of those costs are missing. Hand-off share counts new hires and tells with attached reports. Metrics that need records Tavern did not capture are left blank.
- **Guardrails** shows recorded holds and outcomes by command kind, and settings card results that have a delivery receipt. An outcome can be inside the range even if its hold began before it.
- **Ravens** shows where the intake from the selected range stands now. The routing median starts when Tavern received a raven, not when Slack displayed the eyes reaction. Reply counts use the recorded adapter results, not a guess based on a reply’s text.
- **Outposts** counts recorded model rounds, probe runs, probe status changes, scheduled wakes, and reports. Open **Cost and time per quest** to page through completed and dropped quests and retired outposts, newest first.

## Spend

Tavern uses the same cost source as quest spend caps, normally Burn. The quest table shows lifetime spend on quests active in the selected range, alongside the current cap. Missing spend is **Unknown**. When the list has no spend or caps to show, it starts folded; open it to reach the quests. **Spend by day** shows a bar in US dollars for each UTC day with recorded spend. When only one or two days have values, you can also read the amounts and dates above the chart. The job and model tables use the same dated turns in the selected range. When the cost source does not retain all the turns, Tavern marks these breakdowns as partial. If a turn reports more than one model, its spend stays under **Multiple models** rather than being divided without evidence. Open a quest from the table to review its cap and history.

## Activity

Read the recorded actions Tavern took by itself, newest first. Use **Next page** to go back. This includes sent and folded updates, holds, retries, Keeper changes, automatic closes, probe runs, scheduled wakes, reported raven deliveries and applied settings. Long updates show a two-line preview with **more** for the full text. Quest links take you to the rest of the story. The activity list does not show internal identifiers or raw saved records.
