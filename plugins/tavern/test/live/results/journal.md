# Live test: the thread journal

Run on 4 December 2026 on a disposable BB 0.50.1 server with `npm run test:live -- journal --inspect`. The sandbox denied reads of the active Tavern database and requests to the active BB port. The final scratch server shut down and its temporary root was removed. The macOS log showed zero SecurityAgent CHECKIN events during the run.

- A plain scripted Pi thread received `lab_journal` and the journal skill, with no other lab tool. Add, start and done with a command and exit code produced 1 of 1 complete with one evidence item.
- All 13 actions ran. Plugin reload preserved entries and undo. A fork copied the entries, and archive followed by unarchive left the entries but dropped undo. The CLI read 1 of 1 complete.
- In the browser at 390 pixels, the context segment showed 1 of 3 and 1 blocked, and a separate one-entry fixture's segment expanded to show the checklist. At 1400 pixels, the context card showed the indented step, its parent's last note, and the completed entry's evidence count. In the one-entry card, Mark done changed the count to 1 of 1, and Reopen changed it back to 0 of 1.
- Browser captures covered the default light and dark appearances. The named-theme audit and the real-model check on the active installation were not run.
