import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { registerTavern } from "../../server.ts";
import { readGuardPolicy } from "../../src/guard/policy-file.ts";
import type { pendingSettingsCard } from "../../src/core/settings-rpc.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { inspectProgram } from "../../src/server/ravens/program.ts";

type Card = typeof pendingSettingsCard._output;
const caller = { experimental_caller: { kind: "plugin", pluginId: "example" } } as const;

it.each(["outpostProbes", "ravenSource"] as const)("%s names changed pins and refuses bytes changed after display", async key => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId,
    sdk: { projects: { list: async () => [] }, environments: { list: async () => [] } } });
  const db = registerTavern(bb, TAVERN);
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "tavern-review-"));
  const path = join(dir, "command");
  const value = key === "outpostProbes" ? [{ path }] : path;
  const assignment = key + "=" + (Array.isArray(value) ? JSON.stringify(value) : value);
  const set = (threadId?: string) => harness.behavior.runCli(["settings", "set", assignment], { threadId });
  const rpc = harness.behavior.callRpc;
  const pending = async (threadId?: string) => (await rpc("settings.pending", threadId ? { threadId } : {})) as Card[];
  const approve = ({ id, version, pinReview }: Card) => rpc("settings.answer", { id, version, pinReview, answer: { action: "approve" } });
  const pin = () => db.prepare<[], { sha256: string; mode: number }>(
    `SELECT sha256, mode FROM ${key === "outpostProbes" ? "probe_pins" : "raven_pins"}`).get();
  const write = (rev: number) => writeFileSync(path, `#!/bin/sh\necho tavern-probe: 1\n# revision ${rev}\n`, { mode: 0o700 });
  try {
    write(1);
    const first = await set();
    expect(first.exitCode, first.stderr).toBe(0);
    const before = pin();
    expect(readGuardPolicy(join(bb.server.experimental_dataDir, "plugins", TAVERN.pluginId)).pinnedPrograms).toContain(path);
    const agent = await set("thr_agent");
    expect(agent.exitCode, agent.stderr).toBe(0);
    expect((await pending("thr_agent"))[0].files).toEqual([]);
    write(2);
    chmodSync(path, 0o755);
    const [card] = await pending("thr_agent");
    expect(card.changes[0].before).toEqual(card.changes[0].after);
    expect(card.files).toEqual([{ key, path, before, after: inspectProgram(path, []) }]);
    write(3);
    await expect(approve(card)).rejects.toThrow(/changed.*review/i);
    expect(pin()).toEqual(before);
    const [fresh] = await pending("thr_agent");
    expect(fresh.pinReview).not.toBe(card.pinReview);
    expect(await approve(fresh)).toEqual({ applied: true });
    expect(pin()).toEqual(inspectProgram(path, []));

    expect(await rpc("settings.recheckPins", {})).toEqual(null);
    write(4);
    await expect(rpc("settings.recheckPins", {}, caller)).rejects.toThrow(/client/i);
    const { confirmation } = JSON.parse((await set("thr_agent")).stdout!);
    await expect(rpc("settings.recheckPins", {})).rejects.toThrow(/thr_agent.*apply or decline/);
    expect((await harness.behavior.runCli(["settings", "withdraw", confirmation], { threadId: "thr_agent" })).exitCode).toBe(0);
    const preview = await rpc("settings.recheckPins", {}) as Card;
    expect((await set("thr_agent")).stderr).toMatch(/waiting.*apply or decline/);
    await expect(rpc("settings.recheckPins", {})).rejects.toThrow(/waiting.*apply or decline/);
    expect(await pending()).toEqual([preview]);
    expect(preview.changes.map(change => change.key)).toEqual([key]);
    expect(preview.files?.map(file => file.path)).toEqual([path]);
    const prior = pin();
    expect(prior).not.toEqual(inspectProgram(path, []));
    expect(await approve(preview)).toEqual({ applied: true });
    expect(pin()).toEqual(inspectProgram(path, []));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await harness.lifecycle.dispose();
  }
});
