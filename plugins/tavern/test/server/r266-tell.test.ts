import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { sweepOutbox } from "../../src/server/outbox.ts";
import { createQuest } from "../../src/store/quests.ts";
import { formatWakePacket } from "../../src/agents/wake.ts";
import { insertWorker } from "../../src/store/workers.ts";

it("T1: refuses a tell that does not fit the configured wake, and sends the largest that does intact", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  const db = registerTavern(bb, TAVERN);
  try {
    const { questId } = createQuest(db, { kind: "quest", title: "Q", shortName: "q", mandate: "Do it", keeper: { name: "Wren", threadId: "thr_k" } }, 0);
    insertWorker(db, { questId, threadId: "thr_w" as never, name: "Juno", job: "smith", family: "gpt", brief: "Build" });
    const bytes = 400;
    await harness.behavior.runCli(["settings", "set", `wakeBytes=${bytes}`]);
    const overhead = Buffer.byteLength(formatWakePacket(TAVERN, questId, "") + "\n\n");
    const tail = "LAST LINE: do not push.";
    const message = "a".repeat(bytes - overhead - Buffer.byteLength(tail)) + tail;
    const tell = (message: string) => harness.behavior.callAgentTool("tavern_tell", { threadId: "thr_w", message }, { threadId: "thr_k" });
    await expect(tell(message + "é")).rejects.toThrow(new RegExp(`${bytes - overhead} bytes.*${bytes} bytes`));
    expect(db.prepare("SELECT COUNT(*) FROM outbox").pluck().get()).toBe(0);
    expect(await tell(message)).toContain("Message queued.");
    const send = vi.fn<import("@get-bb/plugin-sdk").BbPluginApi["sdk"]["threads"]["send"]>().mockResolvedValue({ ok: true, delivery: "sent", messageSequence: 1 });
    await sweepOutbox(db, send, TAVERN, Date.now, undefined, undefined, bytes);
    const text = send.mock.calls[0][0].input[0];
    expect(text).toMatchObject({ type: "text", text: expect.stringContaining(tail) });
    expect(Buffer.byteLength((text as { text: string }).text)).toBe(bytes);
  } finally { await harness.lifecycle.dispose(); }
});
