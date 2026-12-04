# Live test: Dispatch provenance and RPC callers

Run: December 4, 2026 (BB 0.50.1). The disposable server used a fresh home and BB data directory, no provider credentials, and loopback ports verified to belong to its own sandboxed process group. The sandbox denied access to the active Tavern database and the default BB port. The active server still reported `tavern@0.4.0 running` after cleanup; the lab never ran there.

**Verdict: No. BB 0.50.1 did not expose an authorship field that distinguished an actual composer follow-up from an unscoped CLI follow-up. The CLI can also call a lab card RPC and is reported as the generic `client`.** Neither signal can authorize an act. The hook classified none of the observed rows as typed. The store's app-origin cases are SDK fixtures, not proof of trustworthy attribution on this host.

Slice 2c uses these observations with the user's chosen trust model: a user-initiated message with no sender thread or plugin attribution counts as typed, including null-origin follow-ups. The table below preserves the classifier's results at the time of the spike.

## Cases

“Yes” means the case reached the dispatch hook or RPC. “Typed?” is the classification, not whether a person really typed the message.

| Case | Observed? | Typed? | Evidence |
| --- | --- | --- | --- |
| CLI first message, `probe-1` | Yes | No | `start-turn`, `user`, null sender, `origin: "cli"`, null plugin; no queue row on the inline pass. |
| Unscoped CLI follow-up, `probe-2` | Yes | No | `start-turn`, `user`, null sender, null origin, null plugin. An ordinary CLI follow-up loses the `cli` origin seen on thread creation. |
| Plugin send, `probe-3` | Yes | No | `start-turn`, `user`, null sender, `origin: "plugin"`, `originPluginId: "tavern-lab"`; classified as plugin. |
| Scoped CLI tell, `probe-4` | Yes | No | `start-turn`, `agent`, sender matched the scratch sender thread, null origin and plugin; queued. It was sent after the human composer probe, so it was not in the earlier screenshot. It was not refused. |
| Human composer, `probe-5` | Yes | No | `start-turn`, `user`, null sender, null origin, null plugin, null `experimental_submission`; no queue row on the inline pass. A later drain carried a row with the same attribution. |
| Automated composer, `probe-6` | No | Not observed | The browser opened the scratch thread without pairing and saw the held queue. Its inspector did not offer a typeable composer reference. No automated message was sent. |
| CLI follow-up claims `app` | No | No | The installed CLI's `thread tell --help` exposes no origin parameter. The ordinary follow-up was null. |
| Local follow-up API carries `app` | No live result | Not observed | In the BB source inspected at `35fe86272f`, `sendMessageRequestFieldsSchema` has no origin field, and `acceptThreadSendRequest` constructs the dispatch with `origin: null`. Thread creation has a distinct origin field, which is another reason not to treat it as a credential. No origin override was submitted. |
| Queue re-attempt | Yes | No | Recheck exposed the existing `probe-1` row and its ID with `state: "claimed"`; the grouped drain later carried the same ID. The store test separately proves a seen row cannot create a second receipt. |
| Mixed dispatch | Yes, mixed origin | No | The four same-sender rows grouped as `initiator: "user"`, null sender, `origin: "mixed"`, `originPluginId: "mixed"`; each row retained its own origin and plugin attribution. A group including the scoped tell was refused: `HTTP 409: Queued messages from different senders cannot be grouped`. Mixed initiators are covered by the SDK fixture. |
| Failed-turn retry | No | Not observed | The real CLI returned `no_failed_turn`: the hold left the scratch thread `pending`. Core retry classification is covered by the SDK fixture. |
| Steer joining an active provider turn | No | Not observed | The lab held all scratch dispatches before any provider turn. The SDK `join-turn` fixture covers classification. |
| CLI calls the card RPC | Yes | Not applicable | Both the unscoped call and the scratch-sender call to `lab.whoami` returned `{"experimental_caller":{"kind":"client"},"experimental_signal":{"aborted":false,"reason":null}}`. The pinned SDK defines `client` for app, CLI and other non-plugin callers; this test did not add a real card or act endpoint. |

## Field comparison

The lab captured the complete hook context without a field allowlist, and the runner retained the full queue rows. The top-level fields were `attempt`, `environment`, `environmentIntent`, `executionSources`, `experimental_submission`, `host`, `initiator`, `input`, `origin`, `originPluginId`, `parentThreadId`, `project`, `queuedMessage`, `queuedMessages`, `requestedExecution`, `senderThreadId`, `startedOnBehalfOf`, and `thread`. The bundled host returned the legacy `queuedMessage` field as well as `queuedMessages`.

The only leaf differences between the first `probe-2` and `probe-5` contexts were `input.text`, `input.blocks[0].text`, `thread.queuedMessageCount`, `host.lastSeenAt`, and `host.updatedAt`. The queue count and host timestamps describe runtime state, not authorship. The raw captures are retained with the run evidence, not in the repository.

The scratch project and held messages were deleted before `bb plugin remove tavern-lab`; the scratch launcher then reported that both ports were closed and removed the scratch directory.

To repeat on an isolated server, run `npm run test:live -- provenance prepare`, send the indicated marker from the composer, then run `npm run test:live -- provenance collect`. `provenance cleanup` removes the scratch project and lab without a composer submission. All entry points refuse a missing or default BB port before issuing a CLI request.
