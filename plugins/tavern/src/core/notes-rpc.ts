import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { noteMetadata, noteRef, notesTag } from "./notes.ts";

const source = z.enum(["local", "command"]);
export const notesRpc = defineRpcContract({
  "notes.list": { input: noteRef.pick({ questId: true }), output: z.object({ notes: z.array(noteMetadata), canResend: z.boolean() }),
    tags: ({ questId }) => ["notes-settings", notesTag(questId)] },
  "notes.read": { input: noteRef, output: z.object({ text: z.string(), source, warning: z.string().optional() }),
    tags: ({ questId }) => ["notes-settings", notesTag(questId)] },
  "notes.resend": { input: noteRef, output: noteMetadata.extend({ source, warning: z.string().optional() }) },
});
