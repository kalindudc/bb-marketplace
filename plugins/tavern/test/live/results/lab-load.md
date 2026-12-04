# Live test: Tavern Lab startup and removal

Run: 2026-12-04T19:04:45.089Z (BB 0.50.1)

- Before install: `tavern@0.4.0 running`, enabled; no lab or lab data directory.
- Installed by local path: `tavern-lab@0.5.0-dev running` alongside `tavern@0.4.0 running`.
- Local path id: the folder is named `lab`, but BB used the manifest package name `bb-plugin-tavern-lab` minus `bb-plugin-` to register `tavern-lab`.
- `bb plugin rpc call tavern-lab status --json`: `{"pluginId":"tavern-lab","ready":true}`.
- Found a nonempty `<dataDir>/plugins/tavern-lab/data.db` in the lab's own storage.
- `bb plugin remove tavern-lab`: `Removed tavern-lab.`
- After removal: no lab, stage or lab data directory; `tavern@0.4.0 running` had the same version, enabled status and source.
