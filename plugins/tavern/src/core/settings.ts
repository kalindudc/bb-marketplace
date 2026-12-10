import { z } from "zod";
import { DEFAULT_PLAN_NOTES_BYTES } from "./plan.ts";
import { DEFAULT_WAKE_BYTES } from "../agents/wake.ts";
import { guardLimits } from "../guard/limits.ts";
import { forgeProfiles } from "./forge-profile.ts";
import { sendCommandsSchema, sendToolsSchema } from "./send-tools.ts";
import { DEFAULT_ASK_TEXT_BYTES, DEFAULT_QUESTIONS_PER_ASK } from "./ask.ts";
import { DEFAULT_ALWAYS_ASK, HELD_KINDS, alwaysAskKinds } from "./held-acts.ts";
import { JOBS, WORKER_JOBS, type WorkerJob } from "./jobs.ts";
import { FIRST_LEDGER_LIMITS } from "./ledger.ts";
import { KEEPER_NAMES, WORKER_NAMES } from "./names.ts";
import { placementRulesSchema } from "./placement.ts";
import { usd } from "./spend.ts";
import { probePath } from "./charter.ts";
import { DEFAULT_BLOCKED_MINUTES, DEFAULT_STANDING_REASON_BYTES } from "./standing.ts";

import { quietHours } from "./notifications.ts";

export const SETTINGS_SECTIONS = {
  approvals: "Approvals",
  quests: "Quests and Keepers",
  workers: "Workers",
  names: "Names",
  asks: "Asks",
  pause: "Pause",
  limits: "Limits",
  advanced: "Advanced",
  ravens: "Ravens",
  outposts: "Outposts",
  setup: "Setup",
  forges: "Forges",
  wakes: "Wakes and ticks",
  events: "Events",
  notifications: "Notifications",
  appearance: "Appearance",
  notes: "Notes",
} as const;

export type SettingSection = keyof typeof SETTINGS_SECTIONS;
export const settingList = z.array(z.record(z.string(), z.json()));
export const settingValue = z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), settingList]);
export type SettingValue = z.output<typeof settingValue>;

export function sameSetting(a: SettingValue, b: SettingValue): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return a === b;
  const encode = (value: SettingValue) => JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
  return encode(a) === encode(b);
}

type Options = { multiline?: boolean; choices?: readonly { value: string; label: string }[] };
const field = <T extends SettingValue>(section: SettingSection, label: string, help: string, fallback: T,
  schema: z.ZodType<T>, options: Options = {}) => ({ section, label, help, default: fallback, schema, ...options });
const text = (section: SettingSection, label: string, help: string, fallback: string, schema: z.ZodType<string> = z.string(), options?: Options) =>
  field(section, label, help, fallback, schema, options);
const number = (section: SettingSection, label: string, help: string, fallback: number, schema = z.number().int().positive()) =>
  field(section, label, help, fallback, schema);
const bytes = (label: string, fallback: number, help: string, minimum = 1) =>
  number("limits", `${label} (bytes)`, help, fallback, z.number().int().min(minimum));

export const memberNameList = z.array(z.string().trim().min(1, "Enter a name.")
  .regex(/^[\p{L}\p{N} '’-]+$/u, "Use only letters, numbers, spaces, hyphens or apostrophes."))
  .min(1, "Keep at least one name in the list.")
  .refine(names => new Set(names.map(name => name.toLowerCase())).size === names.length,
    "List each name only once, ignoring case.");

export const memberNameKeys = {
  homeKeeper: "homeKeeperNames",
  keeper: "keeperNames",
  smith: "smithNames",
  ranger: "rangerNames",
  warden: "wardenNames",
  wanderer: "wandererNames",
} as const;

const names = (role: string, fallback: readonly string[]) => field("names", `${role} names`,
  "Names for new members of this class. Add one or more with commas, or remove a name to stop drawing from it.", [...fallback], memberNameList);

type ModelKey = `${WorkerJob}Model` | `${WorkerJob}Reasoning`;
const workerModels = Object.fromEntries(WORKER_JOBS.flatMap((job) => {
  const { label, model, reasoning } = JOBS[job];
  return [
    [`${job}Model`, text("workers", `${label} model`, "Pi model ID, or blank for the Pi default.", model)],
    [`${job}Reasoning`, text("workers", `${label} reasoning`, "Pi reasoning level, or blank for the Pi default.", reasoning)],
  ] as const;
})) as Record<ModelKey, ReturnType<typeof text>>;

const defaultJobChoices = [{ value: "none", label: "None" }, { value: "keeper", label: "Keeper" }] as const;

const notifyChoices = [{ value: "asks-and-failures", label: "Asks and failures" }, { value: "asks", label: "Asks only" },
  { value: "none", label: "None" }] as const;

export const SETTINGS_CATALOG = {
  alwaysAsk: text("approvals", "Always ask me", "Comma-separated kinds: send, production, merge, credential. Production and shared-state writes always need your card.",
    DEFAULT_ALWAYS_ASK, z.string().refine(value => alwaysAskKinds(value).every(kind => HELD_KINDS.some(item => item === kind)),
      "Use send, production, merge or credential.")),
  sendCommands: field("approvals", "Commands Tavern should check before sending or merging", "Tell Tavern which commands send as you or merge changes. Enter a JSON list of command prefixes, with optional flags for the destination and message.",
    [], sendCommandsSchema, { multiline: true }),
  sendTools: field("approvals", "Tools Tavern should check before sending", "Tell Tavern which tools send as you. Enter their names or patterns in a JSON list, with optional fields for the message, destination or wrapper.",
    [], sendToolsSchema, { multiline: true }),
  forgeProfiles: field("forges", "Where Tavern finds pull requests", "Tavern reads GitHub and GitLab by default. Use a JSON list of command adapters or overrides to connect another code server or change a built-in connection.",
    [], forgeProfiles, { multiline: true }),
  forgeClockSkewSeconds: number("forges", "Allow for a slower code server clock (seconds)",
    "How far behind Tavern a forge clock may be when verifying a draft receipt. Use 0 to 60 seconds.", 5, z.number().int().min(0).max(60)),
  watchForges: field("events", "Watch changes to pull requests and deployments", "Read registered forge work and wake the responsible member when something changes.", true, z.boolean()),
  forgePollSeconds: number("events", "Check active pull requests every (seconds)", "Time between reads while the quest is active.", 120),
  forgeIdlePollSeconds: number("events", "Check quiet pull requests every (seconds)", "Time between reads when no worker is active and nothing changed.", 600),
  forgePollJitterSeconds: number("events", "Vary the time between code server checks (seconds)", "Maximum random time added to or subtracted from a poll or retry interval.", 20, z.number().int().nonnegative()),
  forgeRetrySeconds: number("events", "First retry (seconds)", "Starting delay after a forge read fails.", 30),
  forgeRetryMaxSeconds: number("events", "Maximum retry (seconds)", "Cap on retry delay unless the forge asks for longer.", 900),
  forgeCallsPerHour: number("events", "Code server requests allowed per hour", "Maximum number of background requests in any rolling hour, including failed requests.", 600),
  forgeTerminalHours: number("events", "Watch finished changes for (hours)", "Stop watching a closed or merged change after this long. A later deploy can still include it when another change is being watched.", 24),
  forgeFoldSeconds: number("events", "Combine review notices for this many seconds", "Combine events for the same work item and recipient. History also groups matching checks for the same commit during this window.", 120),
  deliveryRetryCeilingMinutes: number("events", "Longest wait before trying a notice again (minutes)", "Longest delay between attempts to deliver to an available thread.", 30),
  forgeWakeTextBytes: number("events", "Limit how much of each update a worker receives (bytes)", "Maximum UTF-8 bytes of quoted text per forge observation in a wake.", 400),
  forgeEventTextBytes: number("forges", "Limit how much text to read per code server field (bytes)", "Maximum UTF-8 bytes per text field read from forge events.", 8192),
  placementRules: field("forges", "Where workers run", "The first enabled rule that matches the worker job and either the project ID or repository wins. Use host/owner/repo for repositories. Do not put credentials in inputs.",
    [], placementRulesSchema, { multiline: true }),
  keeperModel: text("quests", "Keeper model", "Pi model ID, or blank for the Pi default.", ""),
  keeperReasoning: text("quests", "Keeper reasoning", "Pi reasoning level, or blank for the Pi default.", ""),
  statusRemindMinutes: number("quests", "Remind a quiet Keeper after (minutes)", "Silently ask the Keeper for an update if its running turn has not posted one.", 5),
  statusAutoMinutes: number("quests", "Post an automatic update after (minutes)", "Wait this long after the reminder. If the Keeper is still working and has not posted an update, Tavern posts one.", 5),
  houseRules: text("quests", "House rules", "Extra guidance for Keepers. Up to 1,000 UTF-8 bytes.", "",
    z.string().refine(value => new TextEncoder().encode(value).length <= 1_000, "House rules must fit in 1,000 bytes."), { multiline: true }),
  defaultJob: text("quests", "Default job for a new thread", "Give a new Pi thread you start its own quest on its first message.", "none",
    z.enum(defaultJobChoices.map(choice => choice.value)), { choices: defaultJobChoices }),
  blockedMinutes: number("quests", "Blocked after (minutes)", "How long an idle quest with open work can go without activity before it shows as Blocked. Waiting for review, checks, a merge or a deploy does not count.", DEFAULT_BLOCKED_MINUTES),
  standingReasonBytes: number("quests", "Standing reason length (bytes)", "Maximum UTF-8 bytes shown in a standing reason. The full notes stay in the ledger.", DEFAULT_STANDING_REASON_BYTES, z.number().int().min(80)),
  outpostProbes: field("outposts", "Commands an outpost may run to check its watches", "Review these programs before saving. Use each executable's full path. Outpost checks do not go through the agent's approval guard.", [],
    z.array(z.strictObject({ path: probePath })).refine(rows => new Set(rows.map(row => row.path)).size === rows.length, "List each executable once."), { multiline: true }),
  probeIntervalMinutes: number("outposts", "Run outpost checks every (minutes)", "Time between probe runs while an outpost is not paused.", 5),
  outpostCharterBytes: number("outposts", "Limit the size of an outpost charter (bytes)", "Maximum UTF-8 bytes for a new or revised outpost charter, including instructions and ownership.", 2048),
  probeFailureRuns: number("outposts", "Failed runs before an outpost check is marked failed", "Number of invalid or unsuccessful probe runs in a row before the probe status becomes fail.", 2),
  setupReuseMinutes: number("setup", "Reopen a recent setup conversation for (minutes)", "How long to reopen an idle setup thread instead of starting a new one. Running setup threads are always reused.", 2),
  notesFolder: text("notes", "Notes folder", "Absolute directory for new quest note folders. Blank uses notes in Tavern’s plugin storage.", "",
    z.string().refine(value => value === "" || /^(?:\/|[A-Za-z]:[/\\])[^\r\n\0]*$/.test(value), "Use an absolute notes folder without newlines or NUL.")),
  notesCommand: text("notes", "Sync notes using this command", "Absolute path to an optional trusted notes executable. Tavern always saves a Markdown copy.", ""),
  notesCommandTimeoutSeconds: number("notes", "Stop a slow notes sync after (seconds)", "Stop an external notes command after this many seconds.", 15),
  notesCommandOutputBytes: number("notes", "Limit how much the notes sync can return (bytes)", "Maximum UTF-8 bytes of standard output from the notes command.", 65_536),
  noteSearchResults: number("notes", "Note search results", "Maximum results returned by a member’s note search.", 10),
  noteKeyLength: number("notes", "Longest name used to look up a note (characters)", "Maximum length of the key when saving a member note.", 80),
  noteBytes: number("notes", "Note size (bytes)", "Maximum combined UTF-8 bytes of a note’s title and text.", 30_000),
  planNotesBytes: number("notes", "Plan notes total (bytes)", "Maximum combined UTF-8 bytes in the quest’s plan note bodies.", DEFAULT_PLAN_NOTES_BYTES),
  saveCloseSummaryAsNote: field("notes", "Save close summary as a note", "Save the quest’s close summary as a Keeper status note.", true, z.boolean()),
  intakeItemsShown: number("ravens", "Recent items shown", "Recent goals and ravens on the Home Keeper page, and recent ended quests in the sidebar, shown before the rest fold away.", 5),
  ravenSource: text("ravens", "Read incoming ravens using this command", "Absolute path to the trusted reader. Verify its author claims before using it.", ""),
  ravenReply: text("ravens", "Send raven replies using this command", "Absolute path to the trusted reply program. It chooses the destination.", ""),
  ravenAck: text("ravens", "Acknowledge ravens using this command", "Send the sender a receipt when Tavern records their raven. Enter the trusted program's absolute path, or leave it blank to skip acknowledgements.", ""),
  ravenPushAsks: text("ravens", "Send asks to raven threads", "Send asks on quests with a raven, or turn off automatic pushes.",
    "raven-quests", z.enum(["raven-quests", "off"]), { choices: [{ value: "raven-quests", label: "Raven quests" }, { value: "off", label: "Off" }] }),
  ravenFoldSeconds: number("ravens", "Collect incoming ravens for one handoff (seconds)", "The home Keeper receives one update for messages found within this time. Ravens sent from bb or the terminal are delivered without this wait.", 120, z.number().int().nonnegative()),
  ravenWaitNoticeSeconds: number("ravens", "Tell the sender a raven is still waiting after (seconds)", "The wait starts after the time allowed to collect incoming messages.", 60, z.number().int().nonnegative()),
  ravenIntervalMs: number("ravens", "Check for incoming ravens every (ms)", "Time between successful checks for new chat messages.", 30000),
  ravenItemsPerRead: number("ravens", "Incoming messages allowed per check", "If one check returns more messages than this, Tavern leaves that batch unread so the reader can return a smaller batch.", 50),
  ravenPerHour: number("ravens", "Ravens per hour", "Limits new reader ravens and, separately, Keeper and fallback replies in each raven thread in a rolling hour.", 10),
  ravenReplyAttempts: number("ravens", "Attempts to deliver a raven reply", "Total tries for an owed reply, including the first send. If delivery is uncertain, Tavern never retries it automatically.", 3),
  ravenLineChars: number("ravens", "Limit the note shown to the Keeper (characters)", "Maximum note length shown to a Keeper.", 280),
  ravenTimeoutMs: number("ravens", "Stop a slow raven command after (ms)", "Stop a command that takes longer.", 20000),
  ravenOutputBytes: number("ravens", "Limit how much a raven command can return (bytes)", "Reject commands that write more standard output.", 262144),
  ravenStderrBytes: number("ravens", "Keep this much of a raven error (bytes)", "Maximum excerpt kept from standard error.", 400),
  ravenCursorBytes: number("ravens", "Limit the saved raven reader position (bytes)", "Maximum bytes the reader can use to remember which chat messages it has already seen. The reader saves this position as a cursor.", 4096),
  ravenLinkChars: number("ravens", "Longest link a raven can carry (characters)", "Maximum length of a source or context link.", 2048),
  ravenJitterMs: number("ravens", "Vary the time between incoming raven checks (ms)", "Random variation on either side of the read interval.", 5000, z.number().int().nonnegative()),
  ravenBackoffMinMs: number("ravens", "First retry (ms)", "Delay after the first reader or owed reply failure.", 15000),
  ravenBackoffMaxMs: number("ravens", "Maximum retry (ms)", "Maximum delay after repeated reader or owed reply failures.", 300000),
  ravenDedupeHours: number("ravens", "Remember source items (hours)", "How long to remember accepted reader item IDs.", 24),
  ravenReplyChars: number("ravens", "Longest raven reply (characters)", "Maximum plain-text size supported by the reply adapter.", 4000),
  reportFoldSeconds: number("workers", "Collect worker reports into one update (seconds)", "The Keeper receives a single update for reports received within this time.", 120, z.number().int().nonnegative()),
  ...workerModels,
  nameLength: number("names", "Name length (characters)", "Maximum length of each entry in a name list, before any number Tavern adds.", 24),
  homeKeeperNames: names("Home Keeper", KEEPER_NAMES),
  keeperNames: names("Keeper", KEEPER_NAMES),
  smithNames: names("Smith", WORKER_NAMES),
  rangerNames: names("Ranger", WORKER_NAMES),
  wardenNames: names("Warden", WORKER_NAMES),
  wandererNames: names("Wanderer", WORKER_NAMES),
  notifyOn: text("notifications", "Notify on", "Which Tavern events can send a BB notification.", "asks-and-failures",
    z.enum(notifyChoices.map(choice => choice.value)), { choices: notifyChoices }),
  questWidget: field("appearance", "Quest widget", "Show the quest and its asks above the composer, or keep the quest in bb's context row.",
    "row", z.enum(["row", "context"]), { choices: [{ value: "row", label: "Tavern row" }, { value: "context", label: "bb's context row" }] }),
  iconSheenSeconds: number("appearance", "Icon sheen interval (seconds)",
    "Time between soft glints on larger Tavern icons. Set to 0 to turn off glints. Smaller icons and reduced motion stay still.",
    9, z.number().int().nonnegative()),
  quietHours: text("notifications", "Quiet hours", "Suppress notifications during HH:MM-HH:MM on the BB server clock. Blank means off. Cards remain available.", "", quietHours),
  trackUnblockWakes: field("quests", "Notify the Keeper when waiting work can start", "Wake the Keeper when all dependencies of a waiting work item are met.", true, z.boolean()),
  workUnblockedFoldSeconds: number("events", "Combine ready-work notices for this many seconds", "Send the Keeper one update for work items that become ready within this time.", 120, z.number().int().nonnegative()),
  workBatchSize: number("quests", "Work items a Keeper can plan at once", "Maximum number of work items to plan in one call.", 50),
  workersPerQuest: number("workers", "Workers per quest", "How many workers a quest can have before the Keeper must release one.", 20),
  workerGraceMinutes: number("workers", "Time to release a finished worker (minutes)", "After telling its Keeper, Tavern waits this long before archiving a finished worker.", 30),
  workerKeepMinutes: number("workers", "Keep a worker for reuse (minutes)", "How long a Keeper’s reason keeps a worker available before the normal release grace period.", 120),
  workerLongMinutes: number("workers", "Notify the Keeper when a worker runs this long (minutes)", "How long a worker can run before Tavern wakes the Keeper once for that turn.", 60, z.number().positive()),
  questionsPerAsk: number("asks", "Questions per ask", "Maximum questions an agent can put on one card.", DEFAULT_QUESTIONS_PER_ASK),
  askTextBytes: number("asks", "Ask text limit (bytes)", "Maximum UTF-8 bytes per single-ask field, per batch question and across a batch. Also caps written batch answers and error details sent after a card fails.", DEFAULT_ASK_TEXT_BYTES, z.number().int().min(100)),
  decisionFailureWindowSeconds: number("asks", "Combine repeated decision errors for this many seconds", "The requesting agent receives one notice for repeated failures of the same action on the same card.", 60),
  spendCapPerQuestUsd: number("quests", "Spend cap per quest (USD)", "Hold a quest when its own spend reaches this cap. 0 means no cap. Only you can set a cap.", 0, usd),
  costSourcePlugin: text("quests", "Where Tavern reads quest spend", "Choose the plugin that reports each quest thread's cost in US dollars. Enter its plugin ID. Only you can change this.", "burn"),
  pauseStopTimeoutMs: number("pause", "Wait for paused threads to stop (ms)", "How long a pause waits for BB to confirm stops before you can resume from a client.", guardLimits.pauseStopTimeoutMs),
  shortestTickMinutes: number("wakes", "Minimum time between scheduled checks (minutes)", "Minimum interval for a recurring member tick or an outpost round.", 10),
  wakesPerMember: number("wakes", "Pending reminders per member", "Maximum pending schedules for each worker or Keeper slot.", 10),
  wakesPerQuest: number("wakes", "Pending reminders per quest", "Maximum pending schedules across all members of a quest.", 50),
  longestWakeDays: number("wakes", "How far ahead members can schedule reminders (days)", "Farthest future time for any wake or tick deadline.", 7),
  wakeNoteBytes: number("wakes", "Limit each scheduled reminder note (bytes)", "Truncate each member's scheduled note to this many UTF-8 bytes.", 500, z.int().min(3)),
  wakeBytes: bytes("Limit the full message that resumes a member", DEFAULT_WAKE_BYTES, "Maximum UTF-8 bytes in a wake, including its ledger pointer. A worker tell must fit without clipping.", 256),
  planItemBytes: bytes("Plan item limit", 4_000, "Maximum UTF-8 bytes in one plan item's text."),
  reportSummaryBytes: bytes("Report summary limit", 4_000, "Maximum UTF-8 bytes in a report summary."),
  reportEvidenceBytes: bytes("Evidence limit", 8_000, "Maximum UTF-8 bytes in report evidence or one done-when evidence field."),
  closeSummaryBytes: bytes("Close summary limit", 4_000, "Maximum UTF-8 bytes in each summary field when closing a quest."),
  ledgerPageBytes: bytes("Ledger page limit", 32_000, "Maximum UTF-8 bytes in a serialized ledger page. Larger pages are refused, never clipped."),
  handoffMessageBytes: bytes("Keeper handoff limit", FIRST_LEDGER_LIMITS.handoffMessageBytes, "Maximum UTF-8 bytes in a replacement Keeper's first message.", 256),
  handoffSectionBytes: bytes("Limit each part of a Keeper handoff", FIRST_LEDGER_LIMITS.handoffSectionBytes, "Maximum UTF-8 bytes of JSON per handoff section. Only whole rows are included."),
  callReceiptBytes: number("advanced", "Start a new command log at this size (bytes)", "When a thread's command log reaches this size, Tavern starts a new log and keeps the previous one. Individual receipts stay intact.", guardLimits.callReceiptBytes),
  prLookupTimeoutMs: number("advanced", "Stop a slow code server lookup after (ms)", "Time allowed for each read-only forge lookup. An unresolved merge stays held.", guardLimits.prLookupTimeoutMs),
};

export const SETTINGS_TRUST_KEYS: readonly string[] = ["alwaysAsk", "ravenSource", "ravenReply", "ravenAck", "forgeProfiles", "sendCommands", "sendTools",
  "placementRules", "outpostProbes", "shortestTickMinutes", "probeIntervalMinutes", "notesCommand", "notesFolder"];

export type SettingKey = keyof typeof SETTINGS_CATALOG;
export type Settings = { [K in SettingKey]: (typeof SETTINGS_CATALOG)[K]["default"] };
export const settingKeys = Object.keys(SETTINGS_CATALOG) as SettingKey[];
export const VERIFY_COMMAND_APPROVALS = "Verify saved command approvals";
export const isSettingKey = (key: string): key is SettingKey => Object.hasOwn(SETTINGS_CATALOG, key);

export function memberNameLengthIssue(values: Readonly<Settings>) {
  for (const [role, key] of Object.entries(memberNameKeys)) {
    const name = values[key].find(name => Array.from(name).length > values.nameLength);
    if (name !== undefined) return { role, key, message: `${JSON.stringify(name)} is too long. Use at most ${values.nameLength} characters.` };
  }
}
export const defaultSettings = (): Settings =>
  Object.fromEntries(settingKeys.map(key => [key, SETTINGS_CATALOG[key].default])) as Settings;

export const settingRow = z.object({
  key: z.enum(settingKeys), section: z.enum(Object.keys(SETTINGS_SECTIONS) as SettingSection[]), label: z.string(), help: z.string(),
  default: settingValue, value: settingValue, multiline: z.boolean().optional(), requiresConfirmation: z.boolean(),
  choices: z.array(z.object({ value: z.string(), label: z.string() })).optional(),
});
export type SettingRow = z.output<typeof settingRow>;

export function listSettings(values: Settings): SettingRow[] {
  return settingKeys.map(key => {
    const { section, label, help, default: fallback, multiline, choices } = SETTINGS_CATALOG[key];
    return { key, section, label, help, default: fallback, value: values[key],
      ...(multiline && { multiline }), ...(choices && { choices: [...choices] }),
      requiresConfirmation: SETTINGS_TRUST_KEYS.includes(key) };
  });
}

export function filterSettings<Row extends SettingRow & { reasoning?: SettingRow }>(rows: Row[], query: string, changedOnly: boolean): Row[] {
  const terms = query.toLowerCase().trim().split(/\s+/);
  return rows.filter(({ key, section, label, help, value, default: fallback, reasoning }) => {
    if (changedOnly && sameSetting(value, fallback) && (!reasoning || sameSetting(reasoning.value, reasoning.default))) return false;
    const haystack = [key, section, SETTINGS_SECTIONS[section], label, help, reasoning?.key, reasoning?.label, reasoning?.help]
      .join(" ").toLowerCase();
    return terms.every(term => haystack.includes(term));
  });
}

export const settingChange = z.object({ key: z.string(), before: settingValue, after: settingValue });
export type SettingChange = z.output<typeof settingChange>;
export const settingsPreview = z.object({
  changed: z.array(settingChange), unchanged: z.array(z.string()), unknown: z.array(z.string()),
  invalid: z.array(z.object({ key: z.string(), message: z.string() })),
});
export type SettingsPreview = z.output<typeof settingsPreview>;
