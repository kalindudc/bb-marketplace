import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { JournalStore } from "../store/journal.ts";

export function observeJournal(bb: BbPluginApi, journal: JournalStore) {
  bb.events.on("thread.created", ({ thread }) => {
    if (thread.originKind === "fork" && thread.originPluginId !== "side-chat" && thread.sourceThreadId) {
      journal.fork(thread.sourceThreadId, thread.id);
    }
  });
  bb.events.on("thread.active", ({ thread }) => journal.ownerIdle(thread.id, null));
  bb.events.on("thread.idle", ({ thread }) => journal.ownerIdle(thread.id, thread.updatedAt));
  bb.events.on("thread.failed", ({ thread }) => journal.ownerIdle(thread.id, null));
  bb.events.on("thread.archived", ({ thread }) => {
    journal.archive(thread.id);
    journal.ownerIdle(thread.id, null);
  });
  bb.events.on("thread.unarchived", ({ thread }) => journal.unarchive(thread.id));
  bb.events.on("thread.deleted", ({ thread }) => {
    journal.delete(thread.id);
    journal.ownerIdle(thread.id, null);
  });
}
