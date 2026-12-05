import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { askId, askVersion, askView } from "./ask.ts";
import { settingChange, settingRow, settingValue, settingsPreview } from "./settings.ts";

export const settingsTag = "settings";
export const pendingSettingsTag = (threadId?: string) => threadId ? `settings-pending:${threadId}` : "settings-pending";

export const historyRow = settingChange.extend({
  id: z.number(), at: z.number(), threadId: z.string().nullable(), confirmed: z.boolean(), migrated: z.boolean(),
  additionalChanges: z.array(settingChange).optional(),
});

const decision = z.strictObject({ action: z.enum(["approve", "decline"]) });
const previewInput = z.strictObject({ toml: z.string() });
const fingerprint = z.object({ sha256: z.string(), mode: z.number().int() });
export const pinReviewFile = z.object({
  key: z.string(), path: z.string(), before: fingerprint.nullable(), after: fingerprint.nullable(), problem: z.string().optional(),
});
export const pendingSettingsCard = askView.pick({
  id: true, version: true, createdAt: true,
}).extend({
  threadId: z.string().nullable(), changes: z.array(settingChange), homeDir: z.string().optional(),
  pinReview: z.hash("sha256").optional(), files: z.array(pinReviewFile).optional(),
});

export const settingsRpc = defineRpcContract({
  "settings.list": { input: z.strictObject({}), output: z.array(settingRow), tags: () => [settingsTag] },
  "settings.write": {
    input: z.strictObject({ key: z.string(), value: settingValue, before: settingValue }),
    output: z.object({ changed: z.array(settingChange) }),
  },
  "settings.writeDraft": {
    input: z.strictObject({ changes: z.array(settingChange).min(1) }),
    output: z.object({ changed: z.array(settingChange), confirmation: askId.nullable().optional() }),
  },
  "settings.export": { input: z.strictObject({ all: z.boolean() }), output: z.string() },
  "settings.preview": { input: previewInput, output: settingsPreview },
  "settings.import": {
    input: previewInput.extend({ expected: z.array(settingChange) }),
    output: z.object({ changed: z.array(settingChange) }),
  },
  "settings.history": {
    input: z.strictObject({ before: z.number().int().positive().optional() }),
    output: z.object({ rows: z.array(historyRow), next: z.number().nullable() }), tags: () => [settingsTag],
  },
  "settings.pending": {
    input: z.strictObject({ threadId: z.string().min(1).optional() }),
    output: z.array(pendingSettingsCard), tags: ({ threadId }) => [pendingSettingsTag(threadId)],
  },
  "settings.recheckPins": { input: z.strictObject({}), output: pendingSettingsCard.nullable() },
  "settings.answer": {
    input: z.strictObject({ id: askId, version: askVersion, pinReview: z.hash("sha256").optional(), answer: decision }),
    output: z.object({ applied: z.boolean() }),
  },
});
