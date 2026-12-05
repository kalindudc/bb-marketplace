import { z } from "zod";

export const usd = z.number().nonnegative();
export const spendView = z.object({ usd: usd.nullable(), cap: usd.nullable(), held: z.boolean(), line: z.string() });
export type SpendView = z.output<typeof spendView>;
