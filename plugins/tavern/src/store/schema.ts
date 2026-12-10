// BB records the exact statement hash at each index. Only append.
export const MIGRATIONS = [
  `CREATE TABLE quests (
    quest_id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('home', 'quest', 'outpost')),
    short_name TEXT NOT NULL,
    title TEXT NOT NULL,
    mandate TEXT NOT NULL,
    outpost_id TEXT REFERENCES quests(quest_id),
    state TEXT NOT NULL CHECK (state = 'open' OR (kind = 'quest' AND state = 'closed')),
    CHECK (kind = 'quest' OR outpost_id IS NULL)
  );
  CREATE UNIQUE INDEX quests_one_home ON quests(kind) WHERE kind = 'home';`,
  `CREATE TABLE slots (
    quest_id TEXT PRIMARY KEY NOT NULL REFERENCES quests(quest_id),
    name TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision >= 1)
  );`,
  `CREATE TABLE slot_holders (
    quest_id TEXT NOT NULL REFERENCES slots(quest_id),
    revision INTEGER NOT NULL,
    thread_id TEXT NOT NULL UNIQUE,
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    reason TEXT,
    PRIMARY KEY (quest_id, revision),
    CHECK ((ended_at IS NULL) = (reason IS NULL))
  );
  CREATE UNIQUE INDEX slot_holders_one_current ON slot_holders(quest_id) WHERE ended_at IS NULL;`,
  `CREATE TABLE workers (
    thread_id TEXT PRIMARY KEY NOT NULL,
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    job TEXT NOT NULL CHECK (job IN ('ranger', 'smith', 'warden', 'wanderer')),
    name TEXT NOT NULL,
    model_family TEXT NOT NULL,
    round_interval_ms INTEGER,
    state TEXT NOT NULL
  );
  CREATE INDEX workers_quest ON workers(quest_id);`,
  `CREATE TABLE history (
    id INTEGER PRIMARY KEY,
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL
  );
  CREATE INDEX history_quest ON history(quest_id, id);`,
  `CREATE TABLE plans (
    quest_id TEXT PRIMARY KEY NOT NULL REFERENCES quests(quest_id),
    done_when TEXT NOT NULL,
    deliverables TEXT NOT NULL,
    rules TEXT NOT NULL,
    notes TEXT NOT NULL,
    change_count INTEGER NOT NULL
  );`,
  `CREATE TABLE asks (
    id TEXT PRIMARY KEY NOT NULL,
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    question TEXT NOT NULL,
    options TEXT NOT NULL,
    recommendation TEXT,
    meanwhile TEXT,
    held_act_id TEXT REFERENCES held_acts(id),
    version INTEGER NOT NULL,
    answer TEXT
  );
  CREATE INDEX asks_quest ON asks(quest_id);`,
  `CREATE TABLE held_acts (
    id TEXT PRIMARY KEY NOT NULL,
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    actor_thread_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    exact_act TEXT NOT NULL,
    target TEXT NOT NULL,
    approver TEXT NOT NULL,
    checked_by TEXT,
    state TEXT NOT NULL,
    grant_expiry INTEGER
  );
  CREATE INDEX held_acts_quest ON held_acts(quest_id);`,
  `CREATE TABLE verdicts (
    id TEXT PRIMARY KEY NOT NULL,
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    checker_thread_id TEXT NOT NULL,
    maker_thread_id TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    checker_model_family TEXT NOT NULL,
    maker_model_family TEXT NOT NULL,
    result TEXT NOT NULL,
    evidence TEXT NOT NULL
  );
  CREATE INDEX verdicts_quest ON verdicts(quest_id);`,
  `CREATE TABLE outbox (
    id TEXT PRIMARY KEY NOT NULL,
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    target_thread_id TEXT,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    not_before INTEGER NOT NULL,
    fold_key TEXT,
    state TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX outbox_quest ON outbox(quest_id);
  CREATE INDEX outbox_due ON outbox(state, not_before);`,
  `CREATE TABLE ravens (
    source TEXT NOT NULL,
    item_id TEXT NOT NULL,
    quest_id TEXT REFERENCES quests(quest_id),
    line TEXT NOT NULL,
    outcome TEXT,
    reader_cursor TEXT,
    PRIMARY KEY (source, item_id)
  );
  CREATE INDEX ravens_quest ON ravens(quest_id);`,
  `CREATE TABLE journal (
    thread_id TEXT PRIMARY KEY NOT NULL,
    quest_id TEXT REFERENCES quests(quest_id),
    entries TEXT NOT NULL,
    undo TEXT NOT NULL
  );
  CREATE INDEX journal_quest ON journal(quest_id);`,
  `CREATE TABLE settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  );`,
  `CREATE TABLE seen_dispatch_rows (
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    thread_id TEXT NOT NULL,
    row_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (thread_id, row_id)
  );
  CREATE INDEX seen_dispatch_rows_expiry ON seen_dispatch_rows(at);
  CREATE TABLE typed_messages (
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    thread_id TEXT NOT NULL,
    row_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    text TEXT NOT NULL,
    digest TEXT NOT NULL,
    last_assistant_text TEXT,
    PRIMARY KEY (thread_id, row_id),
    FOREIGN KEY (thread_id, row_id) REFERENCES seen_dispatch_rows(thread_id, row_id) ON DELETE CASCADE
  );`,
  `ALTER TABLE outbox ADD COLUMN fold_until INTEGER;
  CREATE INDEX outbox_fold ON outbox(quest_id, kind, fold_key, fold_until) WHERE state = 'pending';
  CREATE TABLE quest_holds (
    quest_id TEXT PRIMARY KEY NOT NULL REFERENCES quests(quest_id)
  );
  CREATE TABLE thread_failures (
    thread_id TEXT PRIMARY KEY NOT NULL,
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    request_id TEXT,
    thread_updated_at INTEGER,
    error TEXT,
    observed_at INTEGER NOT NULL,
    token TEXT NOT NULL,
    final INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX thread_failures_pending ON thread_failures(observed_at) WHERE final = 0;`,
  `ALTER TABLE quest_holds ADD COLUMN since INTEGER;`,
  `ALTER TABLE held_acts ADD COLUMN digest TEXT;
  ALTER TABLE held_acts ADD COLUMN receipt_id TEXT;
  ALTER TABLE held_acts ADD COLUMN card_thread_id TEXT;
  ALTER TABLE held_acts ADD COLUMN card_opened_at INTEGER;
  ALTER TABLE held_acts ADD COLUMN issued_by_thread_id TEXT;
  CREATE UNIQUE INDEX held_acts_receipt ON held_acts(receipt_id);
  CREATE UNIQUE INDEX held_acts_open_card ON held_acts(card_thread_id)
    WHERE card_thread_id IS NOT NULL AND state IN ('waiting', 'escalated');
  CREATE INDEX held_acts_actor_digest ON held_acts(actor_thread_id, digest);
  CREATE TABLE consent_uses (
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    source_thread_id TEXT NOT NULL,
    row_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    PRIMARY KEY (source_thread_id, row_id, operation),
    FOREIGN KEY (source_thread_id, row_id) REFERENCES typed_messages(thread_id, row_id) ON DELETE CASCADE
  );`,
  `CREATE TABLE guard_descendants (
    thread_id TEXT PRIMARY KEY NOT NULL,
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    root_thread_id TEXT NOT NULL
  );
  CREATE INDEX guard_descendants_quest ON guard_descendants(quest_id);
  CREATE INDEX guard_descendants_root ON guard_descendants(root_thread_id);`,
  `ALTER TABLE journal ADD COLUMN next_id INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE journal_owners (
    thread_id TEXT NOT NULL REFERENCES journal(thread_id) ON DELETE CASCADE,
    owner TEXT NOT NULL,
    idle_since INTEGER,
    PRIMARY KEY (thread_id, owner)
  );
  CREATE INDEX journal_owners_owner ON journal_owners(owner);`,
  `ALTER TABLE asks ADD COLUMN asker TEXT;
  ALTER TABLE asks ADD COLUMN asker_thread_id TEXT;
  ALTER TABLE asks ADD COLUMN created_at INTEGER;
  ALTER TABLE asks ADD COLUMN why TEXT;
  ALTER TABLE asks ADD COLUMN default_at INTEGER;
  ALTER TABLE asks ADD COLUMN withdrawn_reason TEXT;
  ALTER TABLE asks ADD COLUMN replaced_by TEXT REFERENCES asks(id);
  CREATE INDEX asks_held ON asks(held_act_id, version);
  CREATE INDEX asks_held_thread ON asks(asker_thread_id) WHERE held_act_id IS NOT NULL;
  CREATE INDEX asks_open ON asks(created_at) WHERE answer IS NULL AND withdrawn_reason IS NULL;`,
  `CREATE TABLE worker_activity (
    thread_id TEXT PRIMARY KEY NOT NULL REFERENCES workers(thread_id),
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    brief TEXT NOT NULL,
    running_since INTEGER,
    reported INTEGER NOT NULL DEFAULT 0,
    long_noted INTEGER NOT NULL DEFAULT 0,
    quiet_at INTEGER
  );
  CREATE INDEX worker_activity_quest ON worker_activity(quest_id);
  CREATE INDEX worker_activity_long ON worker_activity(running_since) WHERE long_noted = 0;
  ALTER TABLE verdicts ADD COLUMN journal_entry TEXT;
  ALTER TABLE verdicts ADD COLUMN deliverable TEXT;`,
  `CREATE TABLE keeper_handoffs (
    thread_id TEXT PRIMARY KEY NOT NULL REFERENCES slot_holders(thread_id),
    quest_id TEXT NOT NULL UNIQUE REFERENCES quests(quest_id),
    previous_thread_id TEXT NOT NULL REFERENCES slot_holders(thread_id),
    prepared INTEGER NOT NULL DEFAULT 0
  );`,
  `ALTER TABLE verdicts ADD COLUMN maker_confirmed INTEGER NOT NULL DEFAULT 0;`,
  `ALTER TABLE journal ADD COLUMN activity TEXT NOT NULL DEFAULT '{"redo":[],"history":[]}';`,
  `CREATE TABLE settings_migrated (id INTEGER PRIMARY KEY CHECK (id = 1));
  CREATE TABLE settings_values (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
  CREATE TABLE settings_history (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL,
    before_value TEXT NOT NULL,
    after_value TEXT NOT NULL,
    at INTEGER NOT NULL,
    thread_id TEXT,
    confirmed INTEGER NOT NULL,
    migrated INTEGER NOT NULL
  );
  CREATE TABLE settings_pending (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    changes TEXT NOT NULL
  );
  CREATE INDEX settings_pending_thread ON settings_pending(thread_id, at);`,
  `ALTER TABLE quests ADD COLUMN project_id TEXT;
  ALTER TABLE quests ADD COLUMN opening_ask_id TEXT REFERENCES asks(id);
  CREATE UNIQUE INDEX quests_opening_ask ON quests(opening_ask_id) WHERE opening_ask_id IS NOT NULL;
  ALTER TABLE slots ADD COLUMN replace_requested INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE asks ADD COLUMN effect TEXT;
  CREATE TABLE home_failure_notices (
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    thread_id TEXT PRIMARY KEY NOT NULL REFERENCES slot_holders(thread_id)
  );`,
  `ALTER TABLE ravens ADD COLUMN raven_id TEXT;
  ALTER TABLE ravens ADD COLUMN arrived_at INTEGER;
  ALTER TABLE ravens ADD COLUMN facts TEXT;
  ALTER TABLE ravens ADD COLUMN reason TEXT;
  CREATE UNIQUE INDEX ravens_public_id ON ravens(raven_id);
  CREATE INDEX ravens_arrived ON ravens(source, arrived_at);
  CREATE INDEX ravens_waiting ON ravens(outcome) WHERE outcome = 'waiting';
  CREATE TABLE raven_seen (
    source TEXT NOT NULL,
    author TEXT NOT NULL,
    item_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (source, author, item_id)
  );
  CREATE INDEX raven_seen_at ON raven_seen(at);
  CREATE TABLE raven_readers (
    source TEXT PRIMARY KEY NOT NULL,
    cursor TEXT NOT NULL,
    last_good INTEGER,
    last_error TEXT,
    failures INTEGER NOT NULL,
    day INTEGER NOT NULL,
    count INTEGER NOT NULL
  );
  CREATE TABLE raven_pins (
    key TEXT PRIMARY KEY NOT NULL,
    path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    mode INTEGER NOT NULL,
    structured INTEGER NOT NULL
  );
  CREATE TABLE raven_asks (
    raven_id TEXT NOT NULL REFERENCES ravens(raven_id),
    handle INTEGER NOT NULL,
    ask_id TEXT UNIQUE NOT NULL REFERENCES asks(id),
    version INTEGER NOT NULL,
    thread TEXT NOT NULL,
    sent_at INTEGER,
    closed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (raven_id, handle)
  );
  CREATE INDEX raven_asks_open ON raven_asks(closed) WHERE sent_at IS NOT NULL;`,
  `CREATE TABLE forge_pins (
    profile_id TEXT NOT NULL,
    command TEXT NOT NULL,
    path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    mode INTEGER NOT NULL,
    PRIMARY KEY (profile_id, command)
  );`,
  `ALTER TABLE settings_history ADD COLUMN additional_changes TEXT;`,
  `ALTER TABLE workers ADD COLUMN placement_rule TEXT;
  ALTER TABLE verdicts ADD COLUMN tree_sha TEXT;`,
  `ALTER TABLE slot_holders ADD COLUMN deleted_at INTEGER;`,
  `ALTER TABLE quests ADD COLUMN name TEXT NOT NULL DEFAULT '';
  UPDATE quests SET name = tavern_derive_quest_name(title);
  UPDATE quests SET short_name = tavern_quest_slug(name);`,
  `CREATE TABLE wakes (
    id TEXT PRIMARY KEY NOT NULL,
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    owner_thread_id TEXT REFERENCES workers(thread_id),
    kind TEXT NOT NULL CHECK (kind IN ('once', 'tick', 'condition')),
    next_at INTEGER NOT NULL,
    interval_ms INTEGER,
    remaining INTEGER,
    deadline INTEGER,
    condition TEXT,
    note TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    created_by TEXT NOT NULL,
    history_after INTEGER NOT NULL,
    matched_at INTEGER,
    state TEXT NOT NULL DEFAULT 'scheduled' CHECK (state IN ('scheduled', 'fired', 'done', 'cancelled', 'expired')),
    fire_count INTEGER NOT NULL DEFAULT 0,
    last_fired_at INTEGER,
    delivery_id TEXT UNIQUE REFERENCES outbox(id)
  );
  CREATE INDEX wakes_active ON wakes(quest_id, owner_thread_id, next_at) WHERE state IN ('scheduled', 'fired');
  CREATE INDEX wakes_due ON wakes(next_at) WHERE state = 'scheduled';`,
  `CREATE TABLE looked (
    scope TEXT PRIMARY KEY NOT NULL,
    through INTEGER NOT NULL,
    at INTEGER NOT NULL
  );`,
  `ALTER TABLE quests ADD COLUMN auto_close TEXT CHECK (auto_close = 'all-done-when');
  CREATE TABLE work_items (
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('pr', 'deploy', 'rollback')),
    title TEXT NOT NULL,
    track TEXT NOT NULL,
    step TEXT,
    owner_thread_id TEXT REFERENCES workers(thread_id),
    state TEXT NOT NULL DEFAULT 'planned',
    forge TEXT,
    url TEXT,
    checkout TEXT,
    own INTEGER NOT NULL DEFAULT 0,
    rollback_command TEXT,
    rollback_undo TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (quest_id, id)
  );
  CREATE UNIQUE INDEX work_change ON work_items(quest_id, forge, url) WHERE kind = 'pr';
  CREATE INDEX work_state ON work_items(quest_id, state, updated_at);
  CREATE INDEX work_track ON work_items(quest_id, track, state);
  CREATE INDEX work_step ON work_items(quest_id, step);
  CREATE UNIQUE INDEX work_owned_change ON work_items(url) WHERE own = 1;
  CREATE TABLE work_deps (
    quest_id TEXT NOT NULL,
    item TEXT NOT NULL,
    dependency TEXT NOT NULL,
    needs TEXT NOT NULL CHECK (needs IN ('merged', 'deployed')),
    PRIMARY KEY (quest_id, item, dependency),
    FOREIGN KEY (quest_id, item) REFERENCES work_items(quest_id, id),
    FOREIGN KEY (quest_id, dependency) REFERENCES work_items(quest_id, id),
    CHECK (item <> dependency)
  );
  CREATE INDEX work_unblocks ON work_deps(quest_id, dependency, item);
  CREATE TABLE forge_cursors (
    forge TEXT NOT NULL,
    repository TEXT NOT NULL,
    cursor TEXT NOT NULL,
    PRIMARY KEY (forge, repository)
  );
  CREATE TABLE done_when_evidence (
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    criterion TEXT NOT NULL,
    text TEXT NOT NULL,
    evidence TEXT NOT NULL,
    PRIMARY KEY (quest_id, criterion)
  );`,
  `CREATE TABLE forge_item_watch (
    quest_id TEXT NOT NULL,
    item TEXT NOT NULL,
    cursor TEXT,
    deploy_cursor TEXT,
    next_watch INTEGER NOT NULL DEFAULT 0,
    next_deploy INTEGER NOT NULL DEFAULT 0,
    terminal_at INTEGER,
    merge_commit TEXT,
    deploy_settled INTEGER NOT NULL DEFAULT 0,
    snapshot TEXT NOT NULL DEFAULT '{}',
    revision INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (quest_id, item),
    FOREIGN KEY (quest_id, item) REFERENCES work_items(quest_id, id)
  );
  CREATE TABLE forge_events (
    quest_id TEXT NOT NULL,
    item TEXT NOT NULL,
    event_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    observed_at INTEGER NOT NULL,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    summary TEXT NOT NULL,
    text TEXT NOT NULL,
    woke INTEGER NOT NULL,
    PRIMARY KEY (quest_id, item, event_id),
    FOREIGN KEY (quest_id, item) REFERENCES work_items(quest_id, id)
  );
  CREATE INDEX forge_event_ledger ON forge_events(quest_id, item, observed_at DESC);
  CREATE TABLE forge_poll_health (
    forge TEXT PRIMARY KEY NOT NULL,
    last_good INTEGER,
    last_error TEXT,
    failures INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0,
    limited_until INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE forge_poll_calls (
    forge TEXT NOT NULL,
    at INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (forge, at)
  );`,
  `ALTER TABLE held_acts ADD COLUMN call_at INTEGER;
  ALTER TABLE held_acts ADD COLUMN call_message_id TEXT;
  ALTER TABLE settings_pending ADD COLUMN message_id TEXT;
  ALTER TABLE outbox ADD COLUMN fold_parent_id TEXT;
  CREATE INDEX outbox_fold_parent ON outbox(fold_parent_id) WHERE fold_parent_id IS NOT NULL;
  CREATE TABLE transcript_receipts (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    message_id TEXT,
    message_seq INTEGER,
    packet_hash TEXT,
    label TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX transcript_receipts_thread ON transcript_receipts(thread_id, message_id);`,
  `CREATE TABLE home_quest_visibility (
    quest_id TEXT PRIMARY KEY NOT NULL REFERENCES quests(quest_id),
    seen_through INTEGER NOT NULL DEFAULT 0,
    noted_through INTEGER NOT NULL DEFAULT 0
  );`,
  `UPDATE work_items AS item SET own = 0 WHERE own = 1 AND NOT EXISTS (
    SELECT 1 FROM history WHERE quest_id = item.quest_id AND kind = 'work-registered'
      AND json_extract(detail, '$.id') = item.id AND json_extract(detail, '$.url') = item.url
      AND json_extract(detail, '$.forge') = item.forge AND json_extract(detail, '$.own') = 1
      AND json_extract(detail, '$.source') = 'tavern-open'
  );`,
  `ALTER TABLE quests ADD COLUMN spend_cap_usd REAL CHECK (spend_cap_usd >= 0);
  CREATE TABLE spend_holds (
    quest_id TEXT PRIMARY KEY NOT NULL REFERENCES quests(quest_id),
    cap_usd REAL NOT NULL CHECK (cap_usd > 0),
    ask_id TEXT NOT NULL REFERENCES asks(id)
  );`,
  `ALTER TABLE work_items ADD COLUMN reverts TEXT;
  ALTER TABLE held_acts ADD COLUMN rollback_context TEXT;
  CREATE TABLE deployments (
    id INTEGER PRIMARY KEY, forge TEXT NOT NULL, repository TEXT NOT NULL, event_id TEXT NOT NULL,
    environment TEXT NOT NULL, state TEXT NOT NULL, sha TEXT NOT NULL, at INTEGER NOT NULL, url TEXT,
    UNIQUE (forge, repository, event_id)
  );
  CREATE INDEX deployment_baseline ON deployments(forge, repository, environment, at DESC) WHERE state = 'success';
  CREATE TABLE work_deployments (
    quest_id TEXT NOT NULL, item TEXT NOT NULL, deployment INTEGER NOT NULL REFERENCES deployments(id),
    PRIMARY KEY (quest_id, item, deployment),
    FOREIGN KEY (quest_id, item) REFERENCES work_items(quest_id, id)
  );
  CREATE INDEX work_deployments_by_deploy ON work_deployments(deployment);
  CREATE TABLE rollback_notes (
    quest_id TEXT NOT NULL, item TEXT NOT NULL, deployment INTEGER NOT NULL,
    command TEXT NOT NULL, undo TEXT NOT NULL,
    PRIMARY KEY (quest_id, command),
    FOREIGN KEY (quest_id, item, deployment) REFERENCES work_deployments(quest_id, item, deployment)
  );`,
  `ALTER TABLE slot_holders ADD COLUMN name TEXT NOT NULL DEFAULT '';
  UPDATE slot_holders SET name = (SELECT name FROM slots WHERE slots.quest_id = slot_holders.quest_id);
  ALTER TABLE slots DROP COLUMN name;`,
  `CREATE TABLE setup_threads (
    thread_id TEXT PRIMARY KEY NOT NULL,
    started_at INTEGER NOT NULL
  );
  CREATE TABLE setup (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    state TEXT NOT NULL CHECK (state IN ('not-started', 'in-progress', 'done', 'not-now')),
    thread_id TEXT REFERENCES setup_threads(thread_id),
    at INTEGER,
    method TEXT CHECK (method IN ('settings', 'confirmation', 'import')),
    start_hint_shown INTEGER NOT NULL DEFAULT 0,
    CHECK (state <> 'in-progress' OR thread_id IS NOT NULL),
    CHECK ((state = 'done') = (method IS NOT NULL))
  );
  INSERT INTO setup (id, state) VALUES (1, 'not-started');
  CREATE TABLE setup_holds (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES setup_threads(thread_id),
    digest TEXT NOT NULL,
    exact_act TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'approved', 'declined')),
    expires_at INTEGER
  );
  CREATE INDEX setup_holds_thread ON setup_holds (thread_id, state);
  INSERT OR IGNORE INTO settings_values (key, value)
    SELECT key, json_quote(value) FROM (
      SELECT 'rangerModel' AS key, 'anthropic/claude-sonnet-5-5' AS value
      UNION ALL SELECT 'rangerReasoning', 'high'
      UNION ALL SELECT 'smithModel', 'openai/gpt-6.1-sol'
      UNION ALL SELECT 'smithReasoning', 'xhigh'
      UNION ALL SELECT 'wardenModel', 'anthropic/claude-sonnet-5-5'
      UNION ALL SELECT 'wardenReasoning', 'high'
    ) WHERE EXISTS (SELECT 1 FROM settings_migrated);`,
  `ALTER TABLE quests ADD COLUMN retired_at INTEGER CHECK (retired_at IS NULL OR kind = 'outpost');
  ALTER TABLE quests ADD COLUMN outpost_charter TEXT CHECK (outpost_charter IS NULL OR kind = 'outpost');`,
  `CREATE TABLE probe_pins (
    path TEXT PRIMARY KEY NOT NULL,
    sha256 TEXT NOT NULL,
    mode INTEGER NOT NULL
  );
  CREATE TABLE probe_results (
    id INTEGER PRIMARY KEY,
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    path TEXT NOT NULL,
    at INTEGER NOT NULL,
    observed TEXT CHECK (observed IN ('ok', 'warn', 'fail')),
    status TEXT NOT NULL CHECK (status IN ('ok', 'warn', 'fail')),
    failures INTEGER NOT NULL,
    summary TEXT NOT NULL
  );
  CREATE INDEX probe_results_latest ON probe_results (quest_id, path, id DESC);`,
  `DROP INDEX settings_pending_thread;
  ALTER TABLE settings_pending RENAME TO settings_pending_old;
  CREATE TABLE settings_pending (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT,
    at INTEGER NOT NULL,
    changes TEXT NOT NULL,
    message_id TEXT
  );
  INSERT INTO settings_pending SELECT id, thread_id, at, changes, message_id FROM settings_pending_old;
  DROP TABLE settings_pending_old;
  CREATE INDEX settings_pending_thread ON settings_pending(thread_id, at);
  ALTER TABLE setup_threads ADD COLUMN root_thread_id TEXT REFERENCES setup_threads(thread_id);
  ALTER TABLE asks ADD COLUMN effect_failure TEXT;
  CREATE TABLE probe_skips (
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    path TEXT NOT NULL,
    PRIMARY KEY (quest_id, path)
  );`,
  `ALTER TABLE outbox ADD COLUMN forge_reviewer TEXT;`,
  `ALTER TABLE deployments ADD COLUMN source_id INTEGER;
  CREATE INDEX deployments_by_source ON deployments (forge, repository, source_id) WHERE source_id IS NOT NULL;`,
  `ALTER TABLE held_acts ADD COLUMN keeper_review TEXT;
  ALTER TABLE held_acts ADD COLUMN refused_reason TEXT;`,
  `CREATE TABLE member_notes (
    quest_id TEXT NOT NULL REFERENCES quests(quest_id),
    owner TEXT NOT NULL,
    key TEXT NOT NULL,
    title TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('finding', 'decision', 'howto', 'status', 'scratch')),
    path TEXT NOT NULL UNIQUE,
    external_id TEXT,
    external_url TEXT,
    command TEXT,
    author_thread TEXT NOT NULL,
    author_role TEXT NOT NULL,
    author_name TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    local_only INTEGER NOT NULL CHECK (local_only IN (0, 1)),
    PRIMARY KEY (quest_id, owner, key)
  );
  CREATE INDEX member_notes_latest ON member_notes (quest_id, updated DESC);
  CREATE TABLE notes_pin (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    mode INTEGER NOT NULL
  );`,
  `CREATE TABLE settings_decided (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL,
    keys TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('applied', 'declined', 'stale', 'withdrawn'))
  );
  CREATE TABLE decision_failure_reports (
    fingerprint TEXT PRIMARY KEY NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX decision_failure_reports_at ON decision_failure_reports(at);`,
  `ALTER TABLE forge_events ADD COLUMN summary_bytes INTEGER;`,
  `CREATE TABLE raven_notices (
    raven_id TEXT NOT NULL REFERENCES ravens(raven_id),
    state TEXT NOT NULL,
    PRIMARY KEY (raven_id, state)
  );
  CREATE INDEX raven_waiting_since ON ravens(source, arrived_at) WHERE outcome IS NULL OR outcome = 'waiting';
  CREATE INDEX outbox_fold_members ON outbox(fold_parent_id) WHERE fold_parent_id IS NOT NULL;`,
  `ALTER TABLE asks ADD COLUMN questions TEXT;
  ALTER TABLE asks ADD COLUMN slack_answers TEXT;
  ALTER TABLE raven_asks ADD COLUMN batch_sent INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE setup_asks (
    id TEXT PRIMARY KEY NOT NULL,
    thread_id TEXT NOT NULL REFERENCES setup_threads(thread_id),
    created_at INTEGER NOT NULL,
    draft TEXT NOT NULL,
    answer TEXT,
    delivered_at INTEGER
  );
  CREATE INDEX setup_asks_thread ON setup_asks(thread_id, created_at);
  CREATE INDEX setup_asks_delivery ON setup_asks(created_at) WHERE answer IS NOT NULL AND delivered_at IS NULL;`,
  `ALTER TABLE setup_threads ADD COLUMN applied_settings TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE setup_threads ADD COLUMN read_back TEXT;`,
  `CREATE TABLE member_thread_titles (
    thread_id TEXT PRIMARY KEY NOT NULL,
    title TEXT
  );`,
  `CREATE INDEX history_room_tally ON history(at) WHERE kind IN ('quest-closed', 'ask-answered');`,
  `INSERT INTO history (quest_id, at, kind, detail)
    SELECT quest_id, CAST(unixepoch('subsec') * 1000 AS INTEGER), 'quest-renamed',
      json_object('from', name, 'name', tavern_readable_quest_name(title), 'source', 'name-repair')
    FROM quests
    WHERE kind = 'outpost' AND title <> name AND name = tavern_derive_quest_name(title)
      AND name <> tavern_readable_quest_name(title)
      AND EXISTS (SELECT 1 FROM asks a WHERE a.id = quests.opening_ask_id
        AND json_extract(a.effect, '$.kind') = 'open-outpost' AND json_type(a.effect, '$.name') IS NULL)
      AND NOT EXISTS (SELECT 1 FROM history h WHERE h.quest_id = quests.quest_id AND h.kind = 'quest-renamed');
  UPDATE quests SET name = tavern_readable_quest_name(title), short_name = tavern_quest_slug(tavern_readable_quest_name(title))
    WHERE quest_id IN (SELECT quest_id FROM history WHERE kind = 'quest-renamed' AND json_extract(detail, '$.source') = 'name-repair');
  ALTER TABLE quests ADD COLUMN display_number INTEGER;
  UPDATE quests SET display_number = rowid;
  CREATE UNIQUE INDEX quests_display_number ON quests(display_number);
  CREATE INDEX quests_by_name ON quests(name COLLATE NOCASE);`,
  `CREATE INDEX history_at ON history(at);`,
  `CREATE TABLE raven_owed (
    raven_id TEXT NOT NULL REFERENCES ravens(raven_id),
    item_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('arrival', 'follow-up', 'answer')),
    owed_since INTEGER NOT NULL,
    target TEXT REFERENCES quests(quest_id),
    delivery_id TEXT,
    response TEXT,
    backfilled INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_attempt INTEGER,
    last_error TEXT,
    in_flight INTEGER NOT NULL DEFAULT 0,
    failed_at INTEGER,
    reported_at INTEGER,
    settled_at INTEGER,
    settled_by TEXT CHECK (settled_by IN ('keeper', 'tavern', 'fallback')),
    fallback_outcome TEXT,
    PRIMARY KEY (raven_id, item_id)
  );
  CREATE INDEX raven_owed_pending ON raven_owed(owed_since) WHERE settled_at IS NULL;
  INSERT INTO raven_owed (raven_id, item_id, kind, owed_since, backfilled, failed_at, last_error)
    SELECT r.raven_id, r.item_id, 'arrival', r.arrived_at, 1,
      h.at, CASE WHEN h.id IS NOT NULL THEN 'An earlier reply could not be confirmed.' END
    FROM ravens r
    LEFT JOIN history h ON h.id = (
      SELECT id FROM history WHERE kind = 'raven-reply' AND at >= r.arrived_at
        AND json_extract(detail, '$.id') = r.raven_id
        AND json_extract(detail, '$.delivery') IN ('attempted', 'unconfirmed') ORDER BY at DESC LIMIT 1
    )
    WHERE r.arrived_at >= CAST(unixepoch('subsec') * 1000 AS INTEGER) - 86400000
      AND json_extract(r.facts, '$.origin') = 'reader' AND json_type(r.facts, '$.thread') = 'text'
      AND NOT EXISTS (
        SELECT 1 FROM history WHERE kind = 'raven-reply' AND at >= r.arrived_at
          AND json_extract(detail, '$.id') = r.raven_id AND json_extract(detail, '$.delivery') = 'sent'
      );`,
  `ALTER TABLE workers ADD COLUMN finished_at INTEGER;
  ALTER TABLE workers ADD COLUMN keep_reason TEXT;
  ALTER TABLE workers ADD COLUMN keep_until INTEGER;
  ALTER TABLE workers ADD COLUMN recheck_request TEXT;
  ALTER TABLE workers ADD COLUMN archive_handled_at INTEGER;
  ALTER TABLE workers ADD COLUMN archive_issue TEXT;
  ALTER TABLE workers ADD COLUMN archive_retry_at INTEGER;
  ALTER TABLE forge_events ADD COLUMN change_head TEXT;
  CREATE INDEX worker_cleanup_pending ON workers(quest_id) WHERE archive_handled_at IS NULL;
  CREATE INDEX worker_latest_report ON history(quest_id, json_extract(detail, '$.threadId'), id DESC)
    WHERE kind = 'worker-report';`,
  `CREATE TABLE quest_standing (
    quest_id TEXT PRIMARY KEY NOT NULL REFERENCES quests(quest_id),
    state TEXT NOT NULL,
    reason TEXT NOT NULL,
    changed_at INTEGER NOT NULL
  );
  ALTER TABLE thread_failures ADD COLUMN category TEXT;`,
  `CREATE INDEX history_status_member ON history(json_extract(detail, '$.threadId'), id) WHERE kind = 'status';
  CREATE INDEX history_status_open ON history(json_extract(detail, '$.threadId'), id)
    WHERE kind = 'status' AND json_extract(detail, '$.ended') IS NULL;
  CREATE TABLE status_reminders (
    thread_id TEXT PRIMARY KEY NOT NULL,
    turn_id TEXT NOT NULL,
    at INTEGER NOT NULL
  );`,
  `ALTER TABLE workers ADD COLUMN hired_at INTEGER;
  ALTER TABLE workers ADD COLUMN hired_by TEXT;
  ALTER TABLE workers ADD COLUMN hired_by_revision INTEGER;
  ALTER TABLE workers ADD COLUMN model TEXT;
  ALTER TABLE workers ADD COLUMN ended_reason TEXT CHECK (ended_reason IN ('reported', 'unreported', 'superseded', 'quest-closed', 'replaced'));
  ALTER TABLE workers ADD COLUMN release_note TEXT;
  ALTER TABLE workers ADD COLUMN cost_at_end REAL;
  ALTER TABLE verdicts ADD COLUMN at INTEGER;
  ALTER TABLE verdicts ADD COLUMN work_item TEXT;
  ALTER TABLE verdicts ADD COLUMN supersedes TEXT REFERENCES verdicts(id);
  CREATE TABLE report_records (
    history_id INTEGER PRIMARY KEY REFERENCES history(id),
    id BLOB NOT NULL UNIQUE CHECK (length(id) = 16),
    thread_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('done', 'blocked', 'question')),
    summary TEXT NOT NULL,
    evidence TEXT,
    verdict_id TEXT REFERENCES verdicts(id)
  );
  CREATE INDEX reports_by_worker ON report_records(thread_id);
  CREATE UNIQUE INDEX reports_by_verdict ON report_records(verdict_id) WHERE verdict_id IS NOT NULL;
  CREATE VIEW reports AS SELECT r.history_id,
    lower(substr(hex(r.id), 1, 8) || '-' || substr(hex(r.id), 9, 4) || '-' || substr(hex(r.id), 13, 4)
      || '-' || substr(hex(r.id), 17, 4) || '-' || substr(hex(r.id), 21)) AS id,
    r.thread_id, r.status, r.summary, r.evidence, r.verdict_id, h.quest_id, h.at
    FROM report_records r JOIN history h ON h.id = r.history_id;
  UPDATE workers AS w SET (hired_at, model) = (
    SELECT at, json_extract(detail, '$.model') FROM history h
    WHERE h.quest_id = w.quest_id AND h.kind = 'worker-hired' AND json_extract(h.detail, '$.threadId') = w.thread_id
    ORDER BY h.id LIMIT 1
  );
  INSERT INTO report_records (history_id, id, thread_id, status, summary, evidence, verdict_id)
    SELECT h.id, unhex(json_extract(h.detail, '$.id'), '-'), json_extract(h.detail, '$.threadId'),
      json_extract(h.detail, '$.status'), json_extract(h.detail, '$.summary'), json_extract(h.detail, '$.evidence'), v.id
    FROM history h LEFT JOIN verdicts v ON v.quest_id = h.quest_id AND v.id = json_extract(h.detail, '$.verdict.id')
    WHERE h.kind IN ('worker-report', 'keeper-check') AND length(json_extract(h.detail, '$.id')) = 36
      AND length(unhex(json_extract(h.detail, '$.id'), '-')) = 16
      AND json_extract(h.detail, '$.id') = lower(json_extract(h.detail, '$.id'))
      AND json_type(h.detail, '$.threadId') = 'text' AND json_type(h.detail, '$.summary') = 'text'
      AND json_extract(h.detail, '$.status') IN ('done', 'blocked', 'question')
      AND (json_type(h.detail, '$.verdict') IS NULL OR v.id IS NOT NULL);
  UPDATE history SET detail = '{}' WHERE id IN (SELECT history_id FROM report_records);
  DROP INDEX worker_latest_report;`,
] as const;
