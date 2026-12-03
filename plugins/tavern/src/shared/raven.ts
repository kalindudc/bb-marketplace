import { z } from "zod";

export const RAVEN_ID_CHARS = "abcdefghjkmnpqrstuvwxyz23456789";
export const RAVEN_ID_PATTERN = `(?=[${RAVEN_ID_CHARS}]{0,3}[2-9])[${RAVEN_ID_CHARS}]{4}`;
export const ravenId = z.string().length(4).regex(new RegExp(`^${RAVEN_ID_PATTERN}$`));
export function httpsLink(value: string) {
  if (!/^https:\/\//i.test(value) || /[\s\\\x00-\x1f\x7f]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url;
  } catch { return null; }
}
const link = z.string().refine(value => httpsLink(value) !== null, "Use an HTTPS link without credentials.");
export const ravenProgramPin = z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), mode: z.number().int().min(0).max(0o7777) }).strict();
export const RAVEN_COMMAND_KEYS = ["source", "reply", "ack"] as const;
export type RavenCommandKey = (typeof RAVEN_COMMAND_KEYS)[number];
export type RavenProgramPins = Partial<Record<RavenCommandKey, { path: string; hostId: string; pin: z.infer<typeof ravenProgramPin>; replyFormat?: "json" } | null>>;
export const isAgentRavenSetting = (key: string) => key === "ravens.answerAsks" || RAVEN_COMMAND_KEYS.some(command => key === `ravens.${command}`);
export const ravenSettingsReadOnly = (classId?: string) => classId === "ranger" || classId === "warden";
export const ravenSettingsReadOnlyMessage = "Rangers and Wardens cannot change raven settings. Ask a Keeper, Smith, or the user.";
export const ravenHomeInstructions = "No home thread is chosen. Tell the user: In Tavern, open Settings, then Ravens, choose a Home thread and click Save home thread. You can also choose from Ravens waiting for a home in the common room. The selected Keeper thread receives every new raven.";
export const ravenPushMode = z.enum(["raven-quests", "off"]);
export const ravenFields = z.object({
  source: z.string(), reply: z.string(), ack: z.string(), home: z.string(), answerAsks: z.boolean(), pushAsks: ravenPushMode,
}).strict();

export const ravenInput = z.object({
  id: z.string().min(1), kind: z.enum(["raven", "answer"]), by: z.string().min(1), at: z.number().int().min(0).max(8_640_000_000_000_000), link,
  line: z.string().nullable(), links: z.array(link), ravenIds: z.array(ravenId), typed: z.boolean().optional(),
  ravenAskHandles: z.array(z.number().int().positive()).optional(), replyThread: link.optional(),
}).strict();
export const ravenRead = z.object({ me: z.string().min(1), cursor: z.string().refine(value => !value.includes("\0")), items: z.array(ravenInput) }).strict();
export type RavenRead = z.infer<typeof ravenRead>;
export type RavenInput = z.infer<typeof ravenInput>;

export const ravenSchema = z.object({
  id: ravenId, keeperThreadId: z.string().nullable(), at: z.number(), arrivedAt: z.number(), assignedAt: z.number().nullable(),
  link, links: z.array(link), line: z.string().nullable(), matchedQuestIds: z.array(z.string()), reason: z.string(),
  state: z.enum(["waiting-home", "waiting", "accepted", "set-aside", "undelivered"]), outcome: z.string().nullable(),
  questId: z.string().nullable(),
  matches: z.array(z.object({ questId: z.string(), keeperThreadId: z.string() })).optional(),
  handoffs: z.number().int().nonnegative().optional(),
  nextAskHandle: z.number().int().positive().optional(),
  ackedAt: z.number().optional(), ackError: z.string().optional(), pushError: z.string().optional(),
  sourceThread: z.object({ url: link, source: z.string() }).optional(),
  reply: z.object({ text: z.string(), at: z.number(), sent: z.boolean() }).nullable(),
});
export type Raven = z.infer<typeof ravenSchema>;
export const ravenAnswerSchema = z.object({
  id: z.string(), ravenId: ravenId.nullable(), keeperThreadId: z.string().nullable(), at: z.number(), link,
  line: z.string().nullable(), problem: z.string().nullable(), applied: z.literal(true).optional(), contextDeliveredAt: z.number().optional(), feedback: z.string().optional(), notifiedAt: z.number().optional(),
  replyThread: z.object({ url: link, source: z.string(), handles: z.array(z.number().int().positive()) }).optional(),
  choiceHint: z.literal(true).optional(),
});
export type RavenAnswer = z.infer<typeof ravenAnswerSchema>;
export const ravenKeeperSchema = z.object({ charge: z.string(), name: z.string(), threadId: z.string(), threadTitle: z.string().nullable() });
export type RavenKeeper = z.infer<typeof ravenKeeperSchema>;
export const ravenFactsSchema = z.object({
  lastGoodRead: z.number().nullable(), itemsToday: z.number(), lastError: z.string().nullable(), replyError: z.string().nullable().optional(),
  ackError: z.string().nullable().optional(),
  undelivered: z.array(z.object({ link, reason: z.string() })),
  keepers: z.array(ravenKeeperSchema),
  home: ravenKeeperSchema.nullable().optional(),
});
