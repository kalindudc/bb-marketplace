# Set up Tavern

Tavern works on its defaults. It never starts a setup thread on its own.

1. Open the Common room or Tavern's settings. Choose **Set up with an agent** to open one Pi thread in Personal using bb's default model. Clicking again while the thread runs, or within the **Reuse recent setup (minutes)** window in the Setup group (two minutes by default), returns you to the same thread. From a terminal, run `bb tavern setup start`.
2. The setup agent reads your current choices and asks about forges, machines, models, approvals, durable notes, House rules, ravens and notifications. Review the eight choices on one card, then submit them together. For another pass, choose **Keep all** or **Review some** and name the parts you want to revisit. The next card covers just those parts. Tavern saves member notes as [Markdown](notes.md). You can also provide a trusted **Notes command** to sync them with another store.
3. The agent writes only your chosen settings to `$BB_THREAD_STORAGE/tavern-setup/tavern.toml` and previews the import. Check the before and after values. The agent waits for your yes in the thread before applying anything.
4. If any choices change trust settings, use **Apply changes** on the settings confirmation card. Until then the whole batch waits. The agent reads back the settings and offers to export them to a path you choose.

Use **Import a settings file** if you already have a TOML file. It opens the same preview and apply flow as [Tavern settings](settings.md). Use **Not now** to hide the notice without making any changes. To revisit your choices after finishing or dismissing setup, choose **Set up again** in Settings.

`bb tavern setup discover` shows project checkout sources and remote hosts, environment and machine providers, Pi models and reasoning, and built-in forge probes. It doesn't run private command profiles. `bb tavern setup status` shows the local setup state. A successful setup-thread settings change or an import you apply yourself can complete setup. Exports carry settings, not completion state.

Keepers and workers run on Pi. The hold covers Pi on bb's primary host; remote machines follow their own policy. Setup runs on the primary host and any held act in setup or its child threads goes straight to you. Tavern supports macOS and Linux; Windows is untested.
