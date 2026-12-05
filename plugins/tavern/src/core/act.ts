import { createHash } from "node:crypto";

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export type ToolInput = { readonly [key: string]: Json };

export type ActInvocation =
  | { type: "shell"; source: string; argv: readonly string[]; cwd: string; invocationCwd: string }
  | { type: "tool"; toolName: string; input: ToolInput; cwd: string };

export type ExactAct = ActInvocation & {
  target: string;
  digest: string;
};

function canonical(value: Json): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as ToolInput;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

export function invocationDigest({ digest: _digest, target: _target, ...invocation }: ExactAct): string {
  return createHash("sha256").update(canonical(invocation)).digest("hex");
}

export function exactAct(invocation: ActInvocation, target: string, effects: Json): ExactAct {
  // Bind the whole call as well as the resolved effects: a pipeline can supply the payload.
  const digest = createHash("sha256").update(canonical([invocation, target, effects])).digest("hex");
  return { ...invocation, target, digest };
}
