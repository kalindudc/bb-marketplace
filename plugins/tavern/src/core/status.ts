import { z } from "zod";

export const statusView = z.object({
  id: z.number(), at: z.number(), text: z.string(), author: z.string(),
  ended: z.boolean(), automatic: z.boolean(),
  minutesLeft: z.number().optional(),
  slack: z.enum(["pending", "sent", "failed", "unconfirmed"]).optional(),
});
export type StatusView = z.output<typeof statusView>;
export type SlackStatus = NonNullable<StatusView["slack"]>;

export const statusReminder = (tool: string) =>
  `Post a short status with ${tool} so the person following this quest can see what you’re doing.`;
