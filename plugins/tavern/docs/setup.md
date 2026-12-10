# Set up Tavern

Tavern works on its defaults and never starts a setup thread on its own.

1. In the Common room or Tavern Settings, choose **Set up with an agent**. Tavern opens one Pi thread in Personal using bb’s default model. Clicking again while the thread runs, or within **Reopen a recent setup conversation for (minutes)**, returns you to the same unfinished interview. From a terminal, run `bb tavern setup start`.
2. The agent reads your current settings and asks about forges, machines, models, approvals, durable notes, house rules, ravens and notifications. Review the eight choices on one card and submit them together. On a rerun, **Keep all** goes straight to read-back without a settings card. Choose **Review some** and name the parts to revisit; the next card covers only those parts. Tavern stores notes as [Markdown](notes.md); you can optionally sync them through a trusted Notes command.
3. The setup thread puts any changes on one settings card. Review the before and after values in the Common room, above the setup thread’s composer or in Tavern Settings. **Apply changes** is the only approval; a yes in chat does not apply settings. **Decline** keeps the current settings.
4. The agent reads back the settings, checks your chosen forge and placement rules, and records what it could verify. The Common room shows what changed or that there was nothing to change. Dismiss the result there, or choose **Set up again** in Settings to start a fresh interview.

**Import a settings file** opens [Tavern Settings](settings.md) if you already have a TOML file. **Not now** hides the setup offer without changing any setting. Exports carry settings, not setup progress.

`bb tavern setup status` tells you where setup stands and what to do next. Add `--json` for the saved state and check results.

`bb tavern setup discover` lists projects and credential-free remote URLs, environment and machine providers, Pi models and reasoning choices, forge CLI availability and recognized sign-in status, program and pin status, and cluster contexts classified by name alone. It does not run command-profile scripts or read out tokens. It shows which projects each placement rule targets and suggests a repository match when several projects share the same recorded Git remote. A placement provider named only in a rule is marked as configured, not verified. By default, command checks run on bb’s primary host; requesting a different host shows its catalog without local command checks. If the full result exceeds bb’s output limit, narrow projects with `--project`.

The setup agent uses bb commands instead of running shell probes. A guarded act in a setup thread or one of its child threads still comes straight to you. The decision tells the requester exactly which act you approved or declined.
