# Live test: Tavern Lab startup and removal

Run: 2026-12-04T19:43:23.649Z (BB 0.50.1)

- Before install: `Tavern absent on this scratch server`; no lab or lab data directory.
- Installed by local path: `tavern-lab@0.5.0-dev running`; Tavern absent on this scratch server.
- Local path id: the folder is named `lab`, but BB used the manifest package name `bb-plugin-tavern-lab` minus `bb-plugin-` to register `tavern-lab`.
- Status RPC: `{"pluginId":"tavern-lab","ready":true}`.
- Found a nonempty `<dataDir>/plugins/tavern-lab/data.db` in the lab's own storage.
- After removal: no lab, stage or lab data directory; `Tavern absent on this scratch server` was unchanged.
