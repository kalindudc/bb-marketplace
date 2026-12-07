# Check the rendered Tavern layout

Use a disposable bb server. The fixture installs Tavern, creates a synthetic project and seeds an outpost with a long charter, rules, a recorded decision and 24 work items. It also creates a Home Keeper, a quest with saved proof and a thread with no open asks. It uses the existing scripted Pi fixture, not a model call. Never point it at your regular bb server or copy personal data into it.

1. Start a fresh isolated server. The Tavern live-test helper expects `TAVERN_LIVE_ROOT` from your scratch launcher, `BB_SERVER_URL` on a nondefault loopback port and its matching `BB_HOST_DAEMON_PORT`. On macOS use the sandboxed launcher with blocked Keychain access. Install the Gruve palette on the scratch server if testing Gruve; the third palette is bb's built-in Gruvbox. The fixture checks the scratch server's data directory before doing anything.
2. From `plugins/tavern`, install the test dependencies with `npm ci`. Have Chrome and Playwright Core available. Playwright Core can be installed in a separate directory; it isn't a Tavern dependency.
3. Seed the fixture and run the guard. Supply an absolute path to Playwright Core's `index.mjs`.

   ```sh
   node test/live/ui/reflow-fixture.ts > /tmp/tavern-surface-fixture.json
   TAVERN_PLAYWRIGHT=/path/to/playwright-core/index.mjs \
     npm run test:ui-live -- /tmp/tavern-surface-fixture.json /tmp/tavern-surface-shots
   ```

   Omit the second path to skip screenshots. Each JSON result reports the viewport and actual host sidebar and panel states, client and scroll widths, clip intersections and control checks. The phone layout may collapse host panels on resize; the result records what was actually visible. The guard opens Charter, Rules, Ledger and Work, checks that the search and fold controls can receive focus and pointer input, and checks that pointer movement doesn't replace focus or selection paint or move the content. It runs with normal and reduced motion. In Gruve dark it also measures title and action boxes for the Quest tab, quest page, Home Keeper, Common room, outpost and Settings at 390, 1,000 and 1,400 px. The two desktop widths must keep the actions on the title's row. The guard checks all three Insights tabs at the same widths in each palette, including horizontal reflow, header controls, and whether the selected range and tab survive reload. In Gruve dark, with normal and reduced motion, it also opens the sidebar's **Ended** fold at 1,000 and 1,400 px and checks that every row's text stays on one line outside the icon column, ended rows carry one mark and no state word or progress line, shared quest numbers are never clipped, the retired outpost is marked retired, and the Common room row names the hearth's state (still under reduced motion). The fixture adds two dropped quests that share a long name and a retired outpost for this. A failure exits nonzero. `TAVERN_OBSERVE_ONLY=1` keeps measurements and screenshots when collecting a before-fix baseline.
   The new-thread check measures the Quest switch, preview and active quest board at 390, 1,000 and 1,400 px. It checks the board's smaller phone cap, the oldest question's Answer link and removal of the draft pill with Backspace.

4. Stop the scratch server and remove its scratch directory. Keep screenshots outside the repository unless they are intended documentation assets and contain only synthetic data.

The fixture also opens the Tavern row with two asks at 390, 1,000 and 1,400 px. It checks that hiding it affects only that thread and that the shortcut, the composer menu and the context segment can restore it. With **bb's context row** selected, the test adds a long neighbour and sweeps through 81 context widths from 1,100 to 300 px. A neighbour must stay whole until Tavern has reached crest only.

In each palette, the guard resizes the home Keeper’s **Quest** tab panel to 320, 450 and 600 px. It checks that the standings fit, names do not break mid-word, and each Keeper’s shield stays beside their name. It checks the same table on the Home Keeper page at 390 and 1,400 px.

At 390 and 1,400 px in each palette, the guard measures visible text in the sidebar, Common room, Home Keeper page and quest page. No more than 20% of visible text nodes may be semibold or heavier. It checks that only the selected sidebar name and rows with open asks use semibold, and that quiet names use regular.

For the Quest tab alone, run `node test/live/ui/quest-tab.mjs <scratch-thread-url> <screenshot-directory>` with the same `TAVERN_PLAYWRIGHT` setting. Use a thread with three steps, completion checks and no open asks. The test checks that the asks line sits below the summary cards, the open folds use the Ledger width and the widget text stays readable in Gruve, Gruvbox dark and bb's default themes.

The regular UI tests also use `assertPlainWords` from `test/ui/fixture-markup.ts` for headings, labels, body copy and live messages. Pass an exception only for the exact field that intentionally shows a command or raw source. IDs in links or control values must not become visible copy.
