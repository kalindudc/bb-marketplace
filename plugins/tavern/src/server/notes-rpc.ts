import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { QuestId } from "../core/ids.ts";
import { notesRpc } from "../core/notes-rpc.ts";
import type { Notes } from "./notes.ts";

export function registerNotesRpc(bb: BbPluginApi, notes: Notes) {
  function client(kind: string) {
    if (kind !== "client") throw new experimental_PluginRpcRefusal({ code: "forbidden", message: "Use the Tavern client for this action." });
  }
  bb.rpc.register(notesRpc, {
    "notes.list"({ questId }, { experimental_caller }) {
      client(experimental_caller.kind);
      return notes.list(questId as QuestId);
    },
    "notes.read"({ questId, owner, key }, { experimental_caller }) {
      client(experimental_caller.kind);
      return notes.read(questId as QuestId, owner, key);
    },
    "notes.resend"({ questId, owner, key }, { experimental_caller }) {
      client(experimental_caller.kind);
      return notes.resend(questId as QuestId, owner, key);
    },
  });
}
