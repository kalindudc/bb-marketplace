import { z } from "zod";
import { LIMIT_FIELDS, limitsPatchSchema, limitsSettingsSchema, type LimitSettingKey } from "./limits";
import { defineContract } from "./define-contract";
import { sendToolsSchema } from "./communication";
import { scopeModeSchema } from "../scope/schema";
import { gitProgramSettingSchema, piProgramSettingSchema } from "./git-program";
import { placementSettingsSchema, placementSettingsPatchSchema, placementPolicyReadSchema, settingsJsonValueSchema } from "./placement-settings";

import { AWAY_STOP_LIST, PRODUCTION_WAKE_HOURS, awayQuestSchema, awayStopListSchema } from "./away";
import { ALWAYS_ASK_KINDS } from "./quest-authority";
import { DAY_MS } from "./study-events";

export const KNOB_FIELDS = {
  tavern: {
    reportedPoseSeconds: { default: 60, min: 10, max: 600, unit: "seconds", label: "Reported pose lasts" },
    verifiedPoseMinutes: { default: 10, min: 1, max: 60, unit: "minutes", label: "Verified pose lasts" },
  },
  away: {
    productionWakeHours: { ...PRODUCTION_WAKE_HOURS, unit: "hours", label: "Wake me for production or cluster write asks after" },
    defaultBackAtHour: { default: 8, min: 0, max: 23, unit: "local hour", label: "Default Back at hour" },
  },
  keepers: {
    permanentQuietMinutes: { default: 1440, min: 0, max: 43200, unit: "min", label: "Permanent member quiet window" },
    restatementBytes: { default: 28000, min: 8000, max: 32000, unit: "bytes", label: "Keeper memory limit" },
    tickFactChars: { default: 14000, min: 4000, max: 32000, unit: "characters", label: "Tick facts limit" },
    failuresBeforeAsk: { default: 2, min: 1, max: 5, unit: "failures", label: "Failures before the Keeper asks me" },
    stopAskAfterSeconds: { default: 120, min: 30, max: 900, unit: "seconds", label: "Ask me about an unconfirmed stop after" },
    retryAfterSeconds: { default: 60, min: 10, max: 600, unit: "seconds", label: "Retry a refused tick after" },
    briefRetryAttempts: { default: 5, min: 1, max: 10, unit: "tries", label: "Brief delivery tries" },
    replacementsPerSlot: { default: 4, min: 0, max: 5, unit: "replacements", label: "Replacements per party slot" },
    rangerMax: { default: 3, min: 1, max: 20, unit: "Rangers", label: "Rangers at once" },
    keepMaxHours: { default: 168, min: 1, max: 168, unit: "hours", label: "Longest keep for a party member" },
    registryWaitSeconds: { default: 30, min: 5, max: 120, unit: "seconds", label: "Wait for class files" },
    clusterGrantMinutes: { default: 15, min: 1, max: 30, unit: "minutes", label: "Cluster and Keeper send grants expire after" },
    successionRecoverySeconds: { default: 600, min: 30, max: 3600, unit: "seconds", label: "Wait for a fresh Keeper" },
    registryBlockerMinutes: { default: 5, min: 1, max: 60, unit: "minutes", label: "Ask me about a class-file problem after" },
  },
  journal: {
    remindEveryMinutes: { default: 15, min: 5, max: 240, unit: "minutes", label: "Remind at most every" },
    reportGraceMinutes: { default: 10, min: 1, max: 120, unit: "minutes", label: "Report may wait unchecked for" },
  },
  data: {
    studyRetentionDays: { default: 30, min: 0, max: Math.floor(Number.MAX_SAFE_INTEGER / DAY_MS), unit: "days", label: "Keep local study measurements" },
    studyFollowupSeconds: { default: 60, min: 0, max: Math.floor(Number.MAX_SAFE_INTEGER / 1000), unit: "seconds", label: "Tool refusal follow-up window" },
  },
  tuning: {
    minSamples: { default: 20, min: 5, max: 200, unit: "samples", label: "Tuner minimum samples" },
    windowDays: { default: 30, min: 7, max: 90, unit: "days", label: "Tuner reads the last" },
    cooldownDays: { default: 7, min: 1, max: 30, unit: "days", label: "Wait between automatic changes" },
  },
} as const;

type NumberBounds = { min: number; max: number; default: number };
function numberFields<T extends Record<string, NumberBounds>>(fields: T) {
  return Object.fromEntries(Object.entries(fields).map(([key, rule]) => [key, z.number().int().min(rule.min).max(rule.max)])) as { [K in keyof T]: z.ZodNumber };
}
function defaultNumbers<T extends Record<string, NumberBounds>>(fields: T) {
  const numbers = numberFields(fields);
  return Object.fromEntries(Object.keys(fields).map(key => [key, numbers[key]!.default(fields[key]!.default)])) as { [K in keyof T]: z.ZodDefault<z.ZodNumber> };
}
const alwaysAskSchema = z.array(z.enum(ALWAYS_ASK_KINDS)).max(ALWAYS_ASK_KINDS.length)
  .refine(items => new Set(items).size === items.length, "Include each kind only once");
export const TUNABLES = {
  tickSeconds: { label: "Keeper tick interval", default: 60, min: 30, max: 300, unit: "s" },
  typingHoldSeconds: { label: "Hold while you type", default: 45, min: 15, max: 180, unit: "s" },
  afterMessageHoldSeconds: { label: "Hold after your message", default: 60, min: 15, max: 180, unit: "s" },
  staleMinutes: { label: "Quiet member interval", default: 20, min: 10, max: 120, unit: "min" },
  reportBatchSeconds: { label: "Report batch interval", default: 60, min: 30, max: 300, unit: "s" },
} as const;
export type TunableKey = keyof typeof TUNABLES;
export const TUNABLE_KEYS = Object.keys(TUNABLES) as TunableKey[];
export const QUEST_TUNABLE_KEYS = ["staleMinutes", "reportBatchSeconds"] as const;
export const tunableKeySchema = z.enum(TUNABLE_KEYS);
export const tunablesSchema = z.object(Object.fromEntries(TUNABLE_KEYS.map(key => [key,
  z.number().int().min(TUNABLES[key].min).max(TUNABLES[key].max),
])) as { [K in TunableKey]: z.ZodNumber }).strict();
export const sparseTunablesSchema = tunablesSchema.partial();
export type Tunables = z.infer<typeof tunablesSchema>;
export type SparseTunables = Partial<Tunables>;

import { ravenFields, ravenPushMode } from "./raven";

export const GUARDRAIL_SETTING_KEYS = [
  "ravens.home", "ravens.pushAsks",
  "scopes.*", "away.*", "limits.*", "keepers.alwaysAsk", "keepers.greenlight", "keepers.partyMax", "keepers.decisionTimerMax",
  "machines.*", "tavern.agentsMayChangeSettings", "tavern.paused", "tavern.gitProgram", "tavern.piProgram", "tavern.speechExtensions", "tavern.speechInstructions", "tavern.speechRecentMessages", "attention.reviewBudget", "attention.notify", "attention.pushAnswers", "attention.quietHours", "tuning.mode",
  "data.studyRetentionDays", "data.studyFollowupSeconds",
  "knobs.typingHoldSeconds", "knobs.afterMessageHoldSeconds", "knobs.rangerTimeboxMaxMinutes",
] as const;
export function isGuardrailSetting(key: string) {
  const normalized = key.replace(/^(?:tuning\.pinned|pinned|tuned)\./, "knobs.");
  return GUARDRAIL_SETTING_KEYS.some(rule => rule.endsWith(".*")
    ? normalized === rule.slice(0, -2) || normalized.startsWith(rule.slice(0, -1))
    : normalized === rule || normalized.startsWith(`${rule}.`));
}

export const voiceModeSchema = z.enum(["full", "light", "off"]);
export type VoiceMode = z.infer<typeof voiceModeSchema>;
export const voiceBeforeOffSchema = voiceModeSchema.exclude(["off"]);
export type VoiceBeforeOff = z.infer<typeof voiceBeforeOffSchema>;
export const DEFAULT_VOICE: VoiceBeforeOff = "full";
export const characterQuietUntilSchema = z.number().int().min(0).max(8_640_000_000_000_000);
export const CHARACTER_QUIET_HOUR_MS = 3_600_000;
const classId = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const quietHoursSchema = z.object({
  start: clock, end: clock,
  timeZone: z.string().min(1).max(100).refine(value => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }, "Use an IANA time zone"),
}).strict().refine(value => value.start !== value.end, "Start and end must differ");

const lanternStrengthSchema = z.enum(["low", "medium", "high"]);
const providerSetting = z.string().trim().min(1).max(100);
const modelSetting = z.string().trim().min(1).max(200);
const reasoningSetting = z.string().trim().min(1).max(40);
export const SPEECH_GAP = { default: 5, min: 1, max: 120, unit: "minutes", label: "Time between remarks" } as const;
export const speechGapMinutesSchema = z.number().int().min(SPEECH_GAP.min).max(SPEECH_GAP.max);
export const piSpeechReasoningSchema = z.enum(["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"]).nullable();
export const USER_ONLY_SPEECH_KEYS = ["speechExtensions", "speechInstructions", "speechRecentMessages"] as const;
export const SPEECH_RECENT_MESSAGES = { default: 3, min: 0, max: 10, label: "Recent messages pi reads" } as const;
const speechRecentMessagesSchema = z.number().int().min(SPEECH_RECENT_MESSAGES.min).max(SPEECH_RECENT_MESSAGES.max);
export const DEFAULT_SPEECH_INSTRUCTIONS = "Write only a brief in-character remark. Do not use tools.";
export const speechExtensionsSchema = z.array(z.string().max(1024)
  .refine(path => /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\)/.test(path) && !/[\0\r\n]/.test(path), "Use an absolute extension path.")).max(8)
  .refine(paths => new Set(paths).size === paths.length, "List each extension only once.");
export const speechInstructionsSchema = z.string().trim().min(1).max(2000).refine(text => !text.includes("\0") && !text.startsWith("-"), "Enter instructions that do not start with a dash.");
const speechFields = {
  contextualSpeech: z.boolean(), piProgram: piProgramSettingSchema,
  speechModel: modelSetting.regex(/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:/-]*$/i, "Choose a Pi model as provider/id."),
  speechReasoning: piSpeechReasoningSchema, speechGapMinutes: speechGapMinutesSchema,
  speechExtensions: speechExtensionsSchema, speechInstructions: speechInstructionsSchema, speechRecentMessages: speechRecentMessagesSchema,
};

export const ANSWER_PAGE_SIZE = { min: 1, max: 100, default: 12 } as const;

const sections = {
  tavern: z.object({ paused: z.boolean(), defaultClass: z.union([z.literal("none"), classId]),
    widgetRow: z.boolean(), voice: voiceModeSchema, voiceBeforeOff: voiceBeforeOffSchema, levels: z.boolean(), characters: z.boolean().default(true), hearthFlicker: z.boolean(), agentsMayChangeSettings: z.boolean().default(true),
    ambientMotion: z.enum(["calm", "lively", "off"]).default("calm"), characterQuietUntil: characterQuietUntilSchema, repeatSeconds: z.number().int().min(3).max(60).default(20),
    ...speechFields,
    lanternLight: z.boolean().default(true), lanternStrength: lanternStrengthSchema.default("medium"), lanternLightBb: z.boolean().default(true),
    // Wake-delivered ticks may hold briefly to gather more events; regular sweep ticks ignore it. Off by default.
    batchWakeEvents: z.boolean().default(false), gitProgram: gitProgramSettingSchema.default(""), ...numberFields(KNOB_FIELDS.tavern) }).strict(),
  away: z.object({ neverWhileClosed: awayStopListSchema, defaultEndState: awayQuestSchema.shape.endState,
    defaultAllowWatched: z.boolean(), defaultWakeBlockers: z.boolean(), defaultWakeProduction: z.boolean(), ...numberFields(KNOB_FIELDS.away) }).strict(),
  attention: z.object({ reviewBudget: z.number().int().min(1).max(30),
    notify: z.enum(["consequential", "all", "none"]), quietHours: quietHoursSchema.nullable(),
    pushAnswers: z.boolean(), answerPageSize: z.number().int().min(ANSWER_PAGE_SIZE.min).max(ANSWER_PAGE_SIZE.max) }).strict(),
  keepers: z.object({ unreportedNudges: z.boolean(), restMinutes: z.number().int().min(1).max(10080).default(30), greenlight: z.enum(["explicit", "by-size"]),
    decisionTimerMax: z.number().int().min(1).max(10080), partyMax: z.number().int().min(1).max(1000),
    chainMembers: z.number().int().min(1).max(1000),
    staleStrikes: z.number().int().min(1).max(4), alwaysAsk: alwaysAskSchema, ...numberFields(KNOB_FIELDS.keepers) }).strict(),
  classes: z.record(classId, z.object({ provider: providerSetting.optional(), model: modelSetting.optional(),
    reasoning: reasoningSetting.nullable().optional() }).strict()),
  scopes: z.object({ mode: scopeModeSchema, sendTools: sendToolsSchema }).strict(),
  journal: z.object({ journalReminders: z.boolean(), journalQuietMinutes: z.number().int().min(1).max(120), ...numberFields(KNOB_FIELDS.journal) }).strict(),
  data: z.object({ historyDays: z.number().int().min(0).max(3650).describe("Retains optional Insights samples only. Zero keeps them forever; orchestration records are never pruned."), autoArchiveDays: z.number().int().min(0).max(3650), backupKeep: z.number().int().min(0).max(365).describe("Saved backups to keep. Zero keeps every backup; this never prunes live Tavern records."), ...numberFields(KNOB_FIELDS.data) }).strict(),
  tuning: z.object({ mode: z.enum(["apply", "suggest", "off"]), ...numberFields(KNOB_FIELDS.tuning) }).strict(),
  knobs: tunablesSchema.extend({ rangerTimeboxMaxMinutes: z.number().int().min(3).max(30) }),
};
export const settingsSchema = z.object({
  ravens: ravenFields.extend({ ack: z.string().default(""), answerAsks: z.boolean().default(true), pushAsks: ravenPushMode.default("raven-quests") }).prefault({ source: "", reply: "", home: "" }),
  limits: limitsSettingsSchema,
  tavern: sections.tavern.extend({ ...defaultNumbers(KNOB_FIELDS.tavern), characterQuietUntil: characterQuietUntilSchema.default(0), voiceBeforeOff: voiceBeforeOffSchema.default(DEFAULT_VOICE),
    contextualSpeech: speechFields.contextualSpeech.default(false), speechGapMinutes: speechGapMinutesSchema.default(SPEECH_GAP.default),
    speechExtensions: speechExtensionsSchema.default([]), speechInstructions: speechInstructionsSchema.default(DEFAULT_SPEECH_INSTRUCTIONS),
    speechRecentMessages: speechRecentMessagesSchema.default(SPEECH_RECENT_MESSAGES.default),
    piProgram: piProgramSettingSchema.default(""), speechModel: speechFields.speechModel.default("openai/gpt-5-nano"), speechReasoning: speechFields.speechReasoning.default("low"),
  }).prefault({ paused: false, defaultClass: "none", widgetRow: true, voice: DEFAULT_VOICE, levels: true, characters: true, hearthFlicker: true, agentsMayChangeSettings: true, ambientMotion: "calm", repeatSeconds: 20, batchWakeEvents: false }),
  away: sections.away.extend(defaultNumbers(KNOB_FIELDS.away)).prefault({ neverWhileClosed: [...AWAY_STOP_LIST],
    defaultEndState: "drafts-ready", defaultAllowWatched: false, defaultWakeBlockers: true, defaultWakeProduction: false }),
  attention: sections.attention.extend({ pushAnswers: z.boolean().default(false), answerPageSize: sections.attention.shape.answerPageSize.default(ANSWER_PAGE_SIZE.default) })
    .prefault({ reviewBudget: 3, notify: "consequential", quietHours: null }),
  keepers: sections.keepers.extend({ ...defaultNumbers(KNOB_FIELDS.keepers), unreportedNudges: z.boolean().default(true), alwaysAsk: alwaysAskSchema.default(["cluster-write", "production", "credential", "sends-as-you"]), chainMembers: sections.keepers.shape.chainMembers.default(12) })
    .prefault({ greenlight: "explicit", decisionTimerMax: 10080, partyMax: 5, staleStrikes: 2, restMinutes: 30 }),
  classes: sections.classes.default({}), scopes: sections.scopes.extend({ sendTools: sendToolsSchema.default([]) }).prefault({ mode: "enforce" }),
  machines: placementSettingsSchema.default({ maxMakers: 2, maxCheckers: 2, rules: [], forges: [] }),
  journal: sections.journal.extend(defaultNumbers(KNOB_FIELDS.journal)).prefault({ journalReminders: true, journalQuietMinutes: 10 }),
  data: sections.data.extend(defaultNumbers(KNOB_FIELDS.data)).prefault({ historyDays: 0, autoArchiveDays: 0, backupKeep: 14 }),
  tuning: sections.tuning.extend(defaultNumbers(KNOB_FIELDS.tuning)).prefault({ mode: "off" }),
  knobs: sections.knobs.prefault({ ...Object.fromEntries(TUNABLE_KEYS.map(key => [key, TUNABLES[key].default])), rangerTimeboxMaxMinutes: 30 } as Tunables & { rangerTimeboxMaxMinutes: number }),
}).strict();
export const DEFAULT_SETTINGS = settingsSchema.parse({});
export const settingsPatchSchema = z.object({
  ravens: ravenFields.partial().optional(),
  limits: limitsPatchSchema.optional(),
  tavern: sections.tavern.partial().extend({ agentsMayChangeSettings: z.boolean().optional(), characters: z.boolean().optional(), ambientMotion: z.enum(["calm", "lively", "off"]).optional(), repeatSeconds: z.number().int().min(3).max(60).optional(), batchWakeEvents: z.boolean().optional(),
    lanternLight: z.boolean().optional(), lanternStrength: lanternStrengthSchema.optional(), lanternLightBb: z.boolean().optional(), gitProgram: gitProgramSettingSchema.optional(),
  }).optional(), attention: sections.attention.partial().optional(),
  away: sections.away.partial().optional(),
  keepers: sections.keepers.partial().extend({ restMinutes: sections.keepers.shape.restMinutes.removeDefault().optional() }).optional(), classes: sections.classes.optional(),
  scopes: sections.scopes.partial().optional(), journal: sections.journal.partial().optional(),
  machines: placementSettingsPatchSchema.optional(),
  data: sections.data.partial().optional(), tuning: sections.tuning.partial().optional(), knobs: sections.knobs.partial().optional(),
}).strict();
export type TavernSettings = z.infer<typeof settingsSchema>;
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;

export const ambientMotionPatch = (ambientMotion: TavernSettings["tavern"]["ambientMotion"]): SettingsPatch =>
  ({ tavern: { ambientMotion, hearthFlicker: ambientMotion !== "off" } });
export const voicePatch = (voice: VoiceMode, prior: VoiceMode): SettingsPatch =>
  ({ tavern: { voice, ...(voice === "off" && prior !== "off" ? { voiceBeforeOff: prior } : {}) } });
export const charactersPatch = (characters: boolean): SettingsPatch => ({ tavern: { characters } });
export const characterQuietPatch = (characterQuietUntil: number): SettingsPatch => ({ tavern: { characterQuietUntil } });
type EditableGroup = Exclude<keyof TavernSettings, "classes" | "limits">;
type SettingPath = { [G in EditableGroup]: `${G}.${Extract<keyof TavernSettings[G], string>}` }[EditableGroup];
export type ResettableSetting = Exclude<SettingPath, "machines.rules" | "machines.forges"> | LimitSettingKey;
const resettable = Object.entries(DEFAULT_SETTINGS).flatMap(([group, values]) => {
  if (group === "classes") return [];
  if (group === "limits") return Object.entries(LIMIT_FIELDS).flatMap(([name, rules]) => Object.keys(rules).map(key => `limits.${name}.${key}`));
  return Object.keys(values).map(key => `${group}.${key}`);
}).filter(key => key !== "machines.rules" && key !== "machines.forges") as ResettableSetting[];
export const settingsEvidenceSchema = z.object({ section: z.string().max(100), chart: z.string().max(100),
  figure: z.number().finite().optional(), facts: z.record(z.string(), z.union([z.number().finite(), z.string().max(500), z.null()])).optional(),
}).strict();
export type SettingsEvidence = z.infer<typeof settingsEvidenceSchema>;
export const settingsProblemSchema = z.object({ line: z.number().int().nonnegative(), key: z.string(), message: z.string(), allowed: z.string().optional() });
export const settingsChangeSchema = z.object({ key: z.string(), from: settingsJsonValueSchema, to: settingsJsonValueSchema, kind: z.enum(["set", "unset", "pin", "unpin"]), notice: z.string().optional() });
export type SettingsChange = z.infer<typeof settingsChangeSchema>;
export function importSummary(changes: readonly SettingsChange[], applied = false) {
  const resets = changes.filter(change => change.kind === "unset").length, other = changes.length - resets;
  const who = resets === 0 ? "No settings" : resets === 1 ? "1 setting" : `${resets} settings`;
  const back = `${who} ${applied ? "returned" : resets === 1 ? "returns" : "return"} to defaults.`;
  const rest = other ? `${other} ${other === 1 ? "other" : "others"} ${applied ? "changed" : other === 1 ? "changes" : "change"}.`
    : resets ? "" : applied ? "Nothing else changed." : "Nothing else would change.";
  return [`${applied ? "Replaced" : "Replaces"} all settings.`, back, rest].filter(Boolean).join(" ");
}
export const settingDecisionSchema = z.object({ id: z.string(), at: z.number(), by: z.enum(["user", "tavern", "keeper", "agent"]),
  threadName: z.string().optional(), reason: z.string(), evidence: settingsEvidenceSchema.nullable(), questId: z.string().nullable(), threadId: z.string().nullable(),
  changes: z.array(settingsChangeSchema), undoable: z.boolean(), undoneAt: z.number().nullable(),
});
export type SettingDecision = z.infer<typeof settingDecisionSchema>;
export const tuningSuggestionSchema = z.object({ key: tunableKeySchema, value: z.number(), reason: z.string(),
  evidence: settingsEvidenceSchema, at: z.number(), revision: z.number().int() });
export type TuningSuggestion = z.infer<typeof tuningSuggestionSchema>;
export const tunedRowSchema = z.object({ key: tunableKeySchema, label: z.string(), value: z.number(), default: z.number(),
  min: z.number(), max: z.number(), unit: z.enum(["s", "min", "bytes", "chars", "count"]),
  source: z.enum(["default", "user", "tavern", "keeper"]), pinned: z.boolean(),
  lastChange: z.object({ id: z.string(), at: z.number(), from: z.number().nullable(), to: z.number().nullable(),
    by: settingDecisionSchema.shape.by, reason: z.string(), evidence: settingsEvidenceSchema.nullable(), undoable: z.boolean() }).nullable(),
});
export const settingsSnapshotSchema = z.object({ revision: z.number().int(), effective: settingsSchema, user: settingsPatchSchema,
  placementPolicy: placementPolicyReadSchema.optional(), placementRawJson: z.string().nullable().optional(),
  pinned: sparseTunablesSchema, tuned: sparseTunablesSchema, rows: z.array(tunedRowSchema), history: z.array(settingDecisionSchema),
  suggestions: z.array(tuningSuggestionSchema),
});
export type SettingsSnapshot = z.infer<typeof settingsSnapshotSchema>;
export const settingsFileSchema = z.object({ path: z.string(), exists: z.boolean(), differs: z.boolean(), error: z.string().nullable(), changedKeys: z.array(z.string()), hash: z.string().nullable().optional() });
const settingAuthorSchema = settingDecisionSchema.pick({ at: true, by: true, threadId: true, threadName: true });
export const ravenSetupHistorySchema = z.object({ revision: z.number().int(), decisions: z.array(settingDecisionSchema) });
export type RavenSetupHistory = z.infer<typeof ravenSetupHistorySchema>;
export const settingsViewSchema = settingsSnapshotSchema.extend({
  file: settingsFileSchema, gitProgramProblem: z.string().optional(),
  speechAttemptsToday: z.number().int().nonnegative().optional(), speechProblem: z.string().optional(),
  lastChangers: z.record(z.string(), settingAuthorSchema).optional(),
  liveOverrides: z.array(z.object({ questId: z.string(), questTitle: z.string(), keeperThreadId: z.string(), keeperName: z.string(),
    key: z.enum(QUEST_TUNABLE_KEYS), value: z.number(), applied: z.boolean() })).optional(),
});
export type SettingsView = z.infer<typeof settingsViewSchema>;
const pinsPatchSchema = z.object(Object.fromEntries(TUNABLE_KEYS.map(key => [key, tunablesSchema.shape[key].nullable().optional()])) as { [K in TunableKey]: z.ZodOptional<z.ZodNullable<z.ZodNumber>> }).strict();
export const settingsUpdateSchema = z.object({ revision: z.number().int().nonnegative(), patch: settingsPatchSchema,
  pins: pinsPatchSchema.optional(), reset: z.array(z.enum(resettable)).min(1).max(resettable.length).optional(),
  why: z.string().trim().min(1).max(2000), evidence: settingsEvidenceSchema.optional() }).strict()
  .refine(input => !input.reset || (Object.keys(input.patch).length === 0 && !input.pins), "Save a reset separately from other edits");
export type SettingsUpdate = z.infer<typeof settingsUpdateSchema>;
export const settingsMutationSchema = z.object({ code: z.enum(["ok", "stale", "invalid"]), revision: z.number().int(),
  problems: z.array(settingsProblemSchema), settings: settingsViewSchema.nullable(), decisionId: z.string().optional() });
export const settingsPreviewSchema = z.object({ code: z.enum(["preview", "applied", "stale", "invalid"]), revision: z.number().int(),
  applied: z.boolean(), changes: z.array(settingsChangeSchema), problems: z.array(settingsProblemSchema) });
export const settingsContract = defineContract({
  settings: { input: z.null(), output: settingsViewSchema, tags: () => ["tavern:settings"] },
  settingsUpdate: { input: settingsUpdateSchema, output: settingsMutationSchema },
  settingsUndo: { input: z.object({ id: z.string(), revision: z.number().int(), why: z.string().trim().min(1).max(2000) }).strict(), output: settingsMutationSchema },
  settingsExport: { input: z.object({ withTuned: z.boolean().optional() }).strict(), output: z.object({ toml: z.string() }) },
  settingsImport: { input: z.object({ toml: z.string().max(131072), apply: z.boolean().default(false), revision: z.number().int().optional(), why: z.string().max(2000).optional() }).strict(), output: settingsPreviewSchema },
  settingsFile: { input: z.object({ action: z.enum(["status", "load", "save"]), apply: z.boolean().optional(), revision: z.number().int().optional(), withTuned: z.boolean().optional(), expectedHash: z.string().nullable().optional(), why: z.string().max(2000).optional() }).strict(),
    output: z.object({ file: settingsFileSchema, preview: settingsPreviewSchema.nullable() }) },
  settingsEndOverride: { input: z.object({ revision: z.number().int().nonnegative(), boardQuestId: z.string().min(1).max(120), key: z.enum(QUEST_TUNABLE_KEYS) }).strict(), output: settingsMutationSchema },
  settingsApplySuggestion: { input: z.object({ key: tunableKeySchema, revision: z.number().int() }).strict(), output: settingsMutationSchema },
});
