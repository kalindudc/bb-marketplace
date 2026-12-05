import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { Settings } from "../../core/settings.ts";
import { ravenReply, type RavenOffer } from "../../core/raven.ts";
import type { Database } from "../../store/db.ts";
import { readGlobalPause } from "../../store/pause.ts";
import type { Raven } from "../../store/ravens.ts";
import { readSlot } from "../../store/slots.ts";
import { appendHistory } from "../../store/history.ts";
import type { RavenPins } from "./pins.ts";
import { runProgram } from "./program.ts";
import { limits } from "./settings.ts";

export function createRavenReplies(bb: BbPluginApi, db: Database, pins: RavenPins,
  settings: () => Readonly<Settings>, signal: () => AbortSignal | undefined, now: () => number) {
  const assertRunning = () => {
    if (readGlobalPause(db)) throw new Error("Raven commands wait while Tavern is paused.");
  };
  async function threadUrl(threadId: string, fragment = "") {
    const thread = await bb.sdk.threads.get({ threadId });
    const base = bb.server.experimental_appUrl ?? bb.server.loopbackBaseUrl;
    const project = thread.projectId ? `/projects/${encodeURIComponent(thread.projectId)}` : "";
    return new URL(`${project}/threads/${encodeURIComponent(threadId)}${fragment}`, base).href;
  }
  async function reply(id: string, raven: Raven | undefined, body: string, options: {
    thread?: string; cardUrl?: string | null; asks?: RavenOffer[]; push?: "new" | "updated"; keeper?: { name: string; threadUrl: string | null };
  } = {}) {
    assertRunning();
    const slot = raven?.questId ? readSlot(db, raven.questId) : undefined;
    const keeper = options.keeper ?? { name: slot?.name ?? "Tavern", threadUrl: null };
    const payload = ravenReply(id, keeper, body, options.cardUrl ?? keeper.threadUrl, options.asks, options.push);
    const thread = options.thread ?? raven?.thread;
    try {
      if (!settings().ravenReply || (raven && raven.origin !== "reader")) return { sent: false };
      await pins.run("ravenReply", settings, (pin, current) => {
        assertRunning();
        if (payload.text.length > current.ravenReplyChars) throw new Error("Raven reply exceeds the adapter’s text limit.");
        return runProgram(pin.path, limits(current), {
          env: { ID: id, ...(thread && { THREAD: thread }) }, text: pin.structured ? JSON.stringify(payload) : payload.text, signal: signal(),
        });
      });
      return { sent: true };
    } finally {
      if (raven?.questId) appendHistory(db, { questId: raven.questId, at: now(), kind: "raven-reply", detail: { id, body, push: options.push } });
    }
  }
  function ack(raven: Raven) {
    const path = settings().ravenAck;
    if (!path || !raven.link || readGlobalPause(db)) return;
    const link = raven.link;
    return pins.run("ravenAck", settings, (pin, current) => {
      assertRunning();
      return runProgram(pin.path, limits(current), { env: { ACK: "1", ID: raven.id, LINK: link }, signal: signal() });
    });
  }
  return { assertRunning, threadUrl, reply, ack };
}

export type RavenReplies = ReturnType<typeof createRavenReplies>;
