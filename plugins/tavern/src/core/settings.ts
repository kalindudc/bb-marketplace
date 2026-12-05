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
import { DEFAULT_BLOCKED_MINUTES } from "./standing.ts";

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
  sendCommands: field("approvals", "Send command rules", "JSON list of argv prefixes for sending as you or merging, with optional target and body flags.",
    [], sendCommandsSchema, { multiline: true }),
  sendTools: field("approvals", "Send tool rules", "JSON list of tool names or patterns for sending as you, with optional body, target or proxy fields.",
    [], sendToolsSchema, { multiline: true }),
  forgeProfiles: field("forges", "Forge profiles", "JSON list of command adapters and built-in overrides. GitHub and GitLab lookups are on by default.",
    [], forgeProfiles, { multiline: true }),
  forgeClockSkewSeconds: number("forges", "Forge clock skew (seconds)",
    "How far behind Tavern a forge clock may be when verifying a draft receipt. Use 0 to 60 seconds.", 5, z.number().int().min(0).max(60)),
  watchForges: field("events", "Watch forges", "Read registered forge work and wake the responsible member when something changes.", true, z.boolean()),
  forgePollSeconds: number("events", "Poll interval (seconds)", "Time between reads while the quest is active.", 120),
  forgeIdlePollSeconds: number("events", "Idle poll interval (seconds)", "Time between reads when no worker is active and nothing changed.", 600),
  forgePollJitterSeconds: number("events", "Poll jitter (seconds)", "Maximum random time added to or subtracted from a poll or retry interval.", 20, z.number().int().nonnegative()),
  forgeRetrySeconds: number("events", "First retry (seconds)", "Starting delay after a forge read fails.", 30),
  forgeRetryMaxSeconds: number("events", "Maximum retry (seconds)", "Cap on retry delay unless the forge asks for longer.", 900),
  forgeCallsPerHour: number("events", "Forge calls per hour per adapter", "Maximum number of background requests in any rolling hour, including failed requests.", 600),
  forgeTerminalHours: number("events", "Watch finished changes for (hours)", "Stop watching a closed or merged change after this long. A later deploy can still include it when another change is being watched.", 24),
  forgeFoldSeconds: number("events", "Forge wake fold window (seconds)", "Combine events for the same work item and recipient during this window.", 120),
  deliveryRetryCeilingMinutes: number("events", "Delivery retry ceiling (minutes)", "Longest delay between attempts to deliver to an available thread.", 30),
  forgeWakeTextBytes: number("events", "Event text in a wake (bytes)", "Maximum UTF-8 bytes of quoted text per forge observation in a wake.", 400),
  forgeEventTextBytes: number("forges", "Forge event text bytes", "Maximum UTF-8 bytes per text field read from forge events.", 8192),
  placementRules: field("forges", "Placement rules", "Ordered list matching worker jobs and project IDs to BB providers. Do not put credentials in inputs.",
    [], placementRulesSchema, { multiline: true }),
  keeperModel: text("quests", "Keeper model", "Pi model ID, or blank for the Pi default.", ""),
  keeperReasoning: text("quests", "Keeper reasoning", "Pi reasoning level, or blank for the Pi default.", ""),
  houseRules: text("quests", "House rules", "Extra guidance for Keepers. Up to 1,000 UTF-8 bytes.", "",
    z.string().refine(value => new TextEncoder().encode(value).length <= 1_000, "House rules must fit in 1,000 bytes."), { multiline: true }),
  defaultJob: text("quests", "Default job for a new thread", "Give a new Pi thread you start its own quest on its first message.", "none",
    z.enum(defaultJobChoices.map(choice => choice.value)), { choices: defaultJobChoices }),
  blockedMinutes: number("quests", "Blocked after (minutes)", "How long a quiet quest with open steps can go without activity before it shows as Blocked.", DEFAULT_BLOCKED_MINUTES),
  outpostProbes: field("outposts", "Approved probe executables", "Absolute executable paths. Review the files before saving; probes run outside the Pi hold.", [],
    z.array(z.strictObject({ path: probePath })).refine(rows => new Set(rows.map(row => row.path)).size === rows.length, "List each executable once."), { multiline: true }),
  probeIntervalMinutes: number("outposts", "Probe interval (minutes)", "Time between probe runs while an outpost is not paused.", 5),
  outpostCharterBytes: number("outposts", "Charter size limit (bytes)", "Maximum UTF-8 bytes for a new or revised outpost charter, including instructions and ownership.", 2048),
  probeFailureRuns: number("outposts", "Consecutive probe failures", "Number of invalid or unsuccessful probe runs in a row before the probe status becomes fail.", 2),
  setupReuseMinutes: number("setup", "Reuse recent setup (minutes)", "How long to reopen an idle setup thread instead of starting a new one. Running setup threads are always reused.", 2),
  notesFolder: text("notes", "Notes folder", "Absolute directory for new quest note folders. Blank uses notes in Tavern’s plugin storage.", "",
    z.string().refine(value => value === "" || /^(?:\/|[A-Za-z]:[/\\])[^\r\n\0]*$/.test(value), "Use an absolute notes folder without newlines or NUL.")),
  notesCommand: text("notes", "Notes command", "Absolute path to an optional trusted notes executable. Tavern always saves a Markdown copy.", ""),
  notesCommandTimeoutSeconds: number("notes", "Notes command timeout (seconds)", "Stop an external notes command after this many seconds.", 15),
  notesCommandOutputBytes: number("notes", "Notes command output (bytes)", "Maximum UTF-8 bytes of standard output from the notes command.", 65_536),
  noteSearchResults: number("notes", "Note search results", "Maximum results returned by a member’s note search.", 10),
  noteKeyLength: number("notes", "Note key length (characters)", "Maximum length of the key when saving a member note.", 80),
  noteBytes: number("notes", "Note size (bytes)", "Maximum combined UTF-8 bytes of a note’s title and text.", 30_000),
  planNotesBytes: number("notes", "Plan notes total (bytes)", "Maximum combined UTF-8 bytes in the quest’s working plan notes.", DEFAULT_PLAN_NOTES_BYTES),
  saveCloseSummaryAsNote: field("notes", "Save close summary as a note", "Save the quest’s close summary as a Keeper status note.", true, z.boolean()),
  intakeItemsShown: number("ravens", "Intake items shown", "Recent goals and ravens shown before the Earlier fold on the Home Keeper page.", 5),
  ravenSource: text("ravens", "Read command", "Absolute path to the trusted reader. Verify its author claims before using it.", ""),
  ravenReply: text("ravens", "Reply command", "Absolute path to the trusted reply program. It chooses the destination.", ""),
  ravenAck: text("ravens", "Acknowledgement command", "Absolute path to the optional acknowledgement program.", ""),
  ravenPushAsks: text("ravens", "Send asks to raven threads", "Send asks on quests with a raven, or turn off automatic pushes.",
    "raven-quests", z.enum(["raven-quests", "off"]), { choices: [{ value: "raven-quests", label: "Raven quests" }, { value: "off", label: "Off" }] }),
  ravenFoldSeconds: number("ravens", "Raven fold window (seconds)", "Combine reader ravens into one home Keeper wake during this window.", 120, z.number().int().nonnegative()),
  ravenWaitNoticeSeconds: number("ravens", "Raven wait notice (seconds)", "Extra time after the fold before telling chat that a raven is still waiting on the home Keeper.", 60, z.number().int().nonnegative()),
  ravenIntervalMs: number("ravens", "Read interval (ms)", "Time between successful reader invocations.", 30000),
  ravenItemsPerRead: number("ravens", "Items per read", "Reject a larger page without advancing its cursor.", 50),
  ravenPerHour: number("ravens", "Ravens per hour", "Limits new reader ravens and, separately, Keeper replies in each raven thread in a rolling hour.", 10),
  ravenLineChars: number("ravens", "Raven line characters", "Maximum note length shown to a Keeper.", 280),
  ravenTimeoutMs: number("ravens", "Command timeout (ms)", "Stop a command that takes longer.", 20000),
  ravenOutputBytes: number("ravens", "Command output bytes", "Reject commands that write more standard output.", 262144),
  ravenStderrBytes: number("ravens", "Diagnostic bytes", "Maximum excerpt kept from standard error.", 400),
  ravenCursorBytes: number("ravens", "Cursor bytes", "Maximum size of the reader’s opaque cursor.", 4096),
  ravenLinkChars: number("ravens", "Link characters", "Maximum length of a source or context link.", 2048),
  ravenJitterMs: number("ravens", "Read jitter (ms)", "Random variation on either side of the read interval.", 5000, z.number().int().nonnegative()),
  ravenBackoffMinMs: number("ravens", "First retry (ms)", "Delay after the first reader failure.", 15000),
  ravenBackoffMaxMs: number("ravens", "Maximum retry (ms)", "Maximum delay after repeated reader failures.", 300000),
  ravenDedupeHours: number("ravens", "Remember source items (hours)", "How long to remember accepted reader item IDs.", 24),
  ravenReplyChars: number("ravens", "Reply characters", "Maximum plain-text size supported by the reply adapter.", 4000),
  reportFoldSeconds: number("workers", "Report fold window (seconds)", "Combine worker reports into one Keeper wake during this window.", 120, z.number().int().nonnegative()),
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
  iconSheenSeconds: number("appearance", "Icon sheen interval (seconds)",
    "Time between soft glints on larger Tavern icons. Set to 0 to turn off glints. Smaller icons and reduced motion stay still.",
    9, z.number().int().nonnegative()),
  quietHours: text("notifications", "Quiet hours", "Suppress notifications during HH:MM-HH:MM on the BB server clock. Blank means off. Cards remain available.", "", quietHours),
  trackUnblockWakes: field("quests", "Track unblock wakes", "Wake the Keeper when all dependencies of a waiting work item are met.", true, z.boolean()),
  workUnblockedFoldSeconds: number("events", "Work unblocked fold window (seconds)", "Combine unblocked work notices into one Keeper wake during this window.", 120, z.number().int().nonnegative()),
  workBatchSize: number("quests", "Work planning batch size", "Maximum number of work items to plan in one call.", 50),
  workersPerQuest: number("workers", "Workers per quest", "How many workers a quest can have before the Keeper must release one.", 20),
  workerLongMinutes: number("workers", "Worker running long (minutes)", "How long a worker can run before Tavern wakes the Keeper once for that turn.", 60, z.number().positive()),
  questionsPerAsk: number("asks", "Questions per ask", "Maximum questions an agent can put on one card.", DEFAULT_QUESTIONS_PER_ASK),
  askTextBytes: number("asks", "Ask text limit (bytes)", "Maximum UTF-8 bytes per single-ask field, per batch question and across a batch. Also caps written batch answers and error details sent after a card fails.", DEFAULT_ASK_TEXT_BYTES, z.number().int().min(100)),
  decisionFailureWindowSeconds: number("asks", "Duplicate card failure window (seconds)", "Repeat failures for the same card, action and error send one message in this many seconds.", 60),
  spendCapPerQuestUsd: number("quests", "Spend cap per quest (USD)", "Hold a quest when its own spend reaches this cap. 0 means no cap. Only you can set a cap.", 0, usd),
  costSourcePlugin: text("quests", "Cost source plugin", "The plugin ID must answer costs with per-thread costs in USD. Only you can change this.", "burn"),
  pauseStopTimeoutMs: number("pause", "Pause stop timeout (ms)", "How long a pause waits for BB to confirm stops before you can resume from a client.", guardLimits.pauseStopTimeoutMs),
  shortestTickMinutes: number("wakes", "Shortest tick (minutes)", "Minimum interval for a recurring member tick or an outpost round.", 10),
  wakesPerMember: number("wakes", "Wakes per member", "Maximum pending schedules for each worker or Keeper slot.", 10),
  wakesPerQuest: number("wakes", "Wakes per quest", "Maximum pending schedules across all members of a quest.", 50),
  longestWakeDays: number("wakes", "Longest wake deadline (days)", "Farthest future time for any wake or tick deadline.", 7),
  wakeNoteBytes: number("wakes", "Wake note (bytes)", "Truncate each member's scheduled note to this many UTF-8 bytes.", 500, z.int().min(3)),
  wakeBytes: bytes("Wake packet limit", DEFAULT_WAKE_BYTES, "Maximum UTF-8 bytes in a wake, including its ledger pointer. A worker tell must fit without clipping.", 256),
  planItemBytes: bytes("Plan item limit", 4_000, "Maximum UTF-8 bytes in one plan item's text."),
  reportSummaryBytes: bytes("Report summary limit", 4_000, "Maximum UTF-8 bytes in a report summary."),
  reportEvidenceBytes: bytes("Evidence limit", 8_000, "Maximum UTF-8 bytes in report evidence or one done-when evidence field."),
  closeSummaryBytes: bytes("Close summary limit", 4_000, "Maximum UTF-8 bytes in each summary field when closing a quest."),
  ledgerPageBytes: bytes("Ledger page limit", 32_000, "Maximum UTF-8 bytes in a serialized ledger page. Larger pages are refused, never clipped."),
  handoffMessageBytes: bytes("Keeper handoff limit", FIRST_LEDGER_LIMITS.handoffMessageBytes, "Maximum UTF-8 bytes in a replacement Keeper's first message.", 256),
  handoffSectionBytes: bytes("Keeper handoff JSON section limit", FIRST_LEDGER_LIMITS.handoffSectionBytes, "Maximum UTF-8 bytes of JSON per handoff section. Only whole rows are included."),
  callReceiptBytes: number("advanced", "Guard call receipt log size (bytes)", "Rotate a thread's local call receipts at this size. Keep the previous log and never split a receipt.", guardLimits.callReceiptBytes),
  prLookupTimeoutMs: number("advanced", "Forge lookup timeout (ms)", "Time allowed for each read-only forge lookup. An unresolved merge stays held.", guardLimits.prLookupTimeoutMs),
};

export const SETTINGS_TRUST_KEYS: readonly string[] = ["alwaysAsk", "ravenSource", "ravenReply", "ravenAck", "forgeProfiles", "sendCommands", "sendTools",
  "placementRules", "outpostProbes", "shortestTickMinutes", "probeIntervalMinutes", "notesCommand", "notesFolder"];

export type SettingKey = keyof typeof SETTINGS_CATALOG;
export type Settings = { [K in SettingKey]: (typeof SETTINGS_CATALOG)[K]["default"] };
export const settingKeys = Object.keys(SETTINGS_CATALOG) as SettingKey[];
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
