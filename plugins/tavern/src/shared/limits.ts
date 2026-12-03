import { z } from "zod";

function bound(label: string, unit: string, fallback: number, max: number, help: string, advanced = false) {
  return { label, unit, default: fallback, min: 1, max, help, advanced };
}

export const LIMIT_FIELDS = {
  intake: {
    proseChars: { ...bound("Stored agent prose", "characters", 16000, 64000, "Bounds each accepted prose field so a single report, plan or journal entry cannot fill the store or overwhelm the next reader. Long prose is shortened with notice."), min: 64 },
    briefPromptBytes: { ...bound("Brief prompt budget", "bytes", 32000, 64000, "Bounds the brief repeated in member prompts and sent at hire. Tavern saves the full brief and omits context paths whole rather than changing them.", true), min: 1024 },
  },
  journal: {
    entriesMax: bound("Active journal entries", "items", 200, 1000, "Bounds the live checklist Tavern reads and checks on each edit. Earlier entries remain readable if you lower it."),
    noteKeepChars: bound("Journal note retention", "characters", 2000, 16000, "Keeps the running note on an entry from growing without bound. New lines replace the oldest first."),
    reminderBytes: { ...bound("Journal reminder size", "bytes", 4096, 16000, "Protects the thread's prompt budget when Tavern adds a journal reminder to an active turn.", true), min: 128 },
  },
  transport: {
    draftBodyChars: bound("Exact draft body", "characters", 8000, 32000, "Bounds the saved send-as-you preview that must be delivered intact for approval. Oversized drafts are refused, never shortened.", true),
    toolResultChars: { ...bound("Agent tool result size", "characters", 18000, 64000, "Protects model context from long tool results. Only the returned text is clipped; saved work stays intact.", true), min: 512 },
  },
  ravens: {
    handoffsPerRaven: bound("Hand-offs per raven", "ravens", 4, 1000, "Stops passing the same raven back and forth after this many hand-offs."),
    keeperRavensPerHour: bound("Ravens per Keeper per hour", "ravens", 10, 1000, "Records excess ravens as not delivered instead of filling a Keeper’s queue."),
    factsPerTick: bound("Raven facts per tick", "facts", 3, 100, "Bounds the number of raven and answer facts that ride a Keeper tick."),
    lineChars: bound("Raven line length", "characters", 280, 16000, "Clips the addressed source line, never storing the rest of the conversation."),
    linksPerRaven: { ...bound("Context links per raven", "links", 10, 100, "Keeps only this many unique context links in addition to the source link."), min: 0 },
    linkChars: bound("Raven link length", "characters", 2048, 16000, "Drops oversized context links and items whose source link is oversized.", true),
    itemsPerRead: bound("Raven items per read", "items", 50, 1000, "Rejects the whole read if the source returns too many items. The cursor does not advance."),
    repliesPerRaven: bound("Replies per raven", "attempts", 10, 1000, "Caps attempts over the raven’s lifetime, including local replies and failed sends."),
    keeperRepliesPerHour: bound("Raven replies per Keeper per hour", "attempts", 10, 1000, "Caps reply attempts in a rolling hour, including across a Keeper refresh."),
    pushHoldSeconds: { ...bound("New ask push hold", "seconds", 90, 3600, "Waits for the Keeper to include a new ask in a raven reply before sending it separately. Zero disables the hold."), min: 0 },
    pushesPerRavenPerHour: bound("Ask pushes per raven per hour", "attempts", 10, 1000, "Caps automatic ask updates and confirmations for one raven in a rolling hour, including failed sends."),
    keeperPushesPerHour: bound("Ask pushes per Keeper per hour", "attempts", 10, 1000, "Caps automatic ask updates and confirmations per Keeper in a rolling hour, separately from Keeper replies."),
    acksPerSourcePerHour: bound("Raven acknowledgements per source per hour", "attempts", 10, 1000, "Caps acknowledgement attempts for each reader in a rolling hour, including failures."),
    answersPerRaven: bound("Applied ask answers per raven", "answers", 10, 1000, "Stops applying ask answers above this lifetime cap. Refused choices and unverified context do not count."),
    contextAnswersPerRavenPerHour: bound("Context answers per raven per hour", "answers", 10, 1000, "Paces unverified context and refused-choice notices without spending the applied-answer quota."),
    askListingChars: bound("Raven reply budget for ask listings", "characters", 4000, 64000, "Skip asks whose full details will not fit with the reply. Partial options are never sent."),
    outputBytes: bound("Raven command output size", "bytes", 262_144, 4_194_304, "Stops a command that writes too many bytes to standard output.", true),
    stderrBytes: { ...bound("Raven error snippet size", "bytes", 400, 4096, "Keeps a short, control-free excerpt of standard error on command failure.", true), min: 256 },
    cursorBytes: bound("Raven cursor size", "bytes", 4096, 32768, "Refuses a cursor too large to safely pass to the reader’s environment.", true),
    commandTimeoutMs: bound("Raven command timeout", "milliseconds", 20_000, 300_000, "Stops a reader, reply, acknowledgement, or help check that runs too long.", true),
    hostGraceMs: bound("Raven host transport grace", "milliseconds", 10_000, 60_000, "Adds time for host discovery and transport beyond the executable timeout.", true),
    readIntervalMs: bound("Raven read interval", "milliseconds", 30_000, 3_600_000, "Sets the delay between successful source reads before jitter.", true),
    readJitterMs: { ...bound("Raven read jitter", "milliseconds", 5000, 3_600_000, "Varies the delay around the read interval so readers do not all run at once.", true), min: 0 },
    backoffMinMs: bound("Raven first retry delay", "milliseconds", 15_000, 3_600_000, "Sets the first retry delay after a failed read, up to the largest retry delay.", true),
    backoffMaxMs: bound("Raven largest retry delay", "milliseconds", 300_000, 3_600_000, "Caps exponential backoff after repeated reader failures.", true),
    dedupeHours: bound("Raven dedupe window", "hours", 24, 720, "Suppresses repeats of accepted source items during this window.", true),
    restatementRavens: bound("Open ravens in Keeper restatement", "ravens", 10, 1000, "Bounds how many previously delivered open ravens the Keeper sees when it re-anchors.", true),
    restatementBytes: { ...bound("Raven restatement budget", "bytes", 800, 16000, "Bounds how much of the Keeper’s context is used to restate open ravens.", true), min: 256 },
  },
} as const;

type Fields = typeof LIMIT_FIELDS;
export type LimitGroup = keyof Fields;
type LimitName<G extends LimitGroup> = Extract<keyof Fields[G], string>;
export type LimitValues = { [G in LimitGroup]: { -readonly [K in keyof Fields[G]]: number } };
export type LimitSettingKey = { [G in LimitGroup]: `limits.${G}.${LimitName<G>}` }[LimitGroup];

type Rule = ReturnType<typeof bound>;
type LimitShape<G extends LimitGroup, T extends z.ZodType> = { -readonly [K in keyof Fields[G]]: T };
export function limitRule(key: string): Rule | undefined {
  const [section, group, name] = key.split(".");
  if (section !== "limits" || !group || !name || !Object.hasOwn(LIMIT_FIELDS, group)) return;
  const fields: Record<string, Rule> = LIMIT_FIELDS[group as LimitGroup];
  return Object.hasOwn(fields, name) ? fields[name] : undefined;
}
function sections<T extends z.ZodType>(field: (key: string, rule: Rule) => T) {
  return Object.fromEntries(Object.entries(LIMIT_FIELDS).map(([group, definitions]) => [group,
    z.object(Object.fromEntries(Object.entries(definitions).map(([name, rule]) => [name, field(`limits.${group}.${name}`, rule)]))).strict(),
  ])) as { [G in LimitGroup]: z.ZodObject<LimitShape<G, T>> };
}
function valueSchema(key: string, rule: Rule) {
  return z.number().int().min(rule.min, `${key} must be at least ${rule.min}.`).max(rule.max, `${key} may be at most ${rule.max}.`);
}
const defaultSections = sections((key, rule) => valueSchema(key, rule).default(rule.default));
const defaultGroups = Object.fromEntries(Object.entries(defaultSections).map(([group, schema]) => [group,
  (schema as z.ZodObject<Record<string, z.ZodDefault<z.ZodNumber>>>).prefault({}),
])) as { [G in LimitGroup]: z.ZodPrefault<z.ZodObject<LimitShape<G, z.ZodDefault<z.ZodNumber>>>> };
const patchSections = sections((key, rule) => valueSchema(key, rule).optional());
export const limitsSettingsSchema = z.object(defaultGroups).strict().prefault({});
export const limitsPatchSchema = z.object(patchSections).strict().partial();
export const ravenCommandLimits = defaultSections.ravens.pick({
  commandTimeoutMs: true, outputBytes: true, stderrBytes: true, cursorBytes: true, itemsPerRead: true, linkChars: true,
});
export type RavenCommandLimits = z.infer<typeof ravenCommandLimits>;

export function limitMessage(key: string, value: number) {
  const area = key.startsWith("limits.") ? "Limits" : key.startsWith("attention.") ? "Your attention" : "Keepers and decisions";
  return `Limit: ${key} = ${value} (Settings, ${area})`;
}

export class IntakeLimits {
  constructor(private readonly values?: LimitValues, private readonly notices?: Set<string>) {}

  private truncate(schema: z.ZodString, key: LimitSettingKey, max?: number) {
    if (max === undefined) return schema;
    return schema.overwrite(value => {
      if (value.length <= max) return value;
      this.notices?.add(`Text truncated. ${limitMessage(key, max)}`);
      return `${value.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
    });
  }

  prose(schema: z.ZodString) {
    return this.truncate(schema, "limits.intake.proseChars", this.values?.intake.proseChars);
  }

  journalNote(schema: z.ZodString) {
    return this.truncate(schema, "limits.journal.noteKeepChars", this.values?.journal.noteKeepChars);
  }

  draftBody(schema: z.ZodString) {
    const max = this.values?.transport.draftBodyChars;
    return max === undefined ? schema : schema.max(max, limitMessage("limits.transport.draftBodyChars", max));
  }
}

export const storedLimits = new IntakeLimits();
