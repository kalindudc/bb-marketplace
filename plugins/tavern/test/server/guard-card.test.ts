import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { matchCommand, productionDetails } from "../../src/core/matcher.ts";
import { grantDirectory, recordGuardCall } from "../../src/guard/grants-file.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { createQuest } from "../../src/store/quests.ts";
import { createAuthority } from "../../src/server/guard/route.ts";
import { createAsks } from "../../src/server/asks.ts";
import { openDatabase } from "../../src/store/db.ts";

it.each([
  ["helm --kube-context=prod-fixture upgrade --namespace reports release chart", { context: "prod-fixture", namespace: "reports" }],
  ["kapp -nreports --kubeconfig-context prod-fixture deploy -a fixture -f sample.yml", { context: "prod-fixture", namespace: "reports" }],
  ["TF_WORKSPACE=preview terraform -chdir=infra apply", { workspace: "preview", directory: "/tmp/repo/infra" }],
  ["terraform workspace delete unused", { workspace: "unused", directory: "/tmp/repo" }],
  ["tofu apply", { workspace: null, directory: "/tmp/repo" }],
  ["kubectl apply -f sample.yml", { context: null, namespace: null }],
])("shows only the scope visible in %s", (command, scope) => {
  const match = matchCommand(command, { cwd: "/tmp/repo" });
  if (match.kind !== "production") throw new Error("Expected a production hold");
  expect(productionDetails(match)?.scope).toEqual(scope);
});

it("notifies the Keeper thread once for an exact card opened by a descendant hold", async () => {
  const root = mkdtempSync(join(tmpdir(), "tavern-card-"));
  const keeper = "thr_keeper", child = "thr_child";
  const notify = vi.fn(async () => ({ ok: true, channels: ["desktop"] }));
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId, dataDir: root, sdk: { plugins: { callRpc: notify } } });
  const db = registerTavern(bb, TAVERN);
  createQuest(db, { kind: "quest", shortName: "work", title: "Work", mandate: "Check", keeper: { name: "Keeper", threadId: keeper } }, 0);
  const match = matchCommand("env kubectl --context=prod-fixture -n reports apply -f sample.yml", { cwd: root });
  if (match.kind !== "production") throw new Error("Expected a production hold");
  await harness.behavior.emitThreadEvent("thread.created", { thread: makeThreadResponse({ id: child, parentThreadId: keeper }) });
  recordGuardCall(grantDirectory(join(root, "plugins", TAVERN.pluginId), child), {
    decision: "held", match, threadId: child, at: Date.now(), recordId: "a0000000-0000-4000-8000-000000000000",
  });
  const service = harness.behavior.runService("outbox");
  try {
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      pluginId: "push-notifications", method: "notifications.send",
      input: { title: "Tavern needs your approval", body: "Open this thread to check the held act.", threadId: keeper },
    }));
    expect(await harness.behavior.callRpc("heldCard", { threadId: keeper }))
      .toMatchObject({ actor: child, kind: "production", command: "env kubectl --context=prod-fixture -n reports apply -f sample.yml" });
    expect(await harness.behavior.callRpc("ask.list", {})).toMatchObject([{
      exact: { summary: "kubectl apply · prod-fixture · namespace reports",
        production: { scope: { context: "prod-fixture", namespace: "reports" }, minutes: 30 } },
    }]);
  } finally {
    service.controller.abort();
    await service.done;
    await harness.lifecycle.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

it("answers an explicitly selected second held card without changing which act a typed yes can approve", async () => {
  const root = mkdtempSync(join(tmpdir(), "tavern-card-"));
  const { bb, harness } = createFakePluginHost({ dataDir: root });
  try {
    const db = openDatabase(bb.storage);
    const actor = "thr_keeper";
    createQuest(db, { kind: "quest", shortName: "sample", title: "Sample", mandate: "Fixture", keeper: { name: "Alder", threadId: actor } }, 0);
    const authority = createAuthority({ db, dataDir: root, identity: TAVERN, alwaysAsk: () => "production",
      changed: vi.fn(), opened: vi.fn(), warn: vi.fn() });
    const asks = createAsks(db, vi.fn());
    for (const namespace of ["first", "second"]) {
      const match = matchCommand(`kubectl --context=prod-fixture -n ${namespace} apply -f sample.yml`, { cwd: root });
      if (match.kind !== "production") throw new Error("Expected a held fixture");
      recordGuardCall(grantDirectory(root, actor), {
        decision: "held", match, threadId: actor, at: Date.now(), recordId: randomUUID(),
      });
      authority.sweep();
    }
    const [first, second] = asks.list();
    expect(first.exact?.canReply).toBe(true);
    const hold = authority.card(actor)!;
    const review = { change: "Updates a report", why: "Fixes a stale value", undo: "Restore the previous report" };
    expect(() => authority.review("thr_other", hold.id, review)).toThrow();
    authority.review(actor, hold.id, review);
    expect(asks.get(first.id)?.exact?.review).toEqual(review);
    expect(asks.get(second.id)?.exact?.review).toBeUndefined();
    expect(second.exact?.canReply).toBe(false);
    expect(() => authority.answerAsk(second.id, second.version + 1, "approve")).toThrow();
    authority.answerAsk(second.id, second.version, "approve");
    expect(asks.get(second.id)?.exact?.state).toBe("approved");
    const approved = db.prepare("SELECT id, exact_act FROM held_acts WHERE state = 'approved'").get() as { id: string; exact_act: string };
    expect(db.prepare("SELECT payload FROM outbox WHERE kind = 'held-decision'").pluck().get())
      .toMatch(new RegExp(`^Approved once: .*second.*\\nRepeat the original call exactly once, as written\\.\\nAct ID: ${approved.id}\\.`));
    recordGuardCall(grantDirectory(root, actor), {
      threadId: actor, at: Date.now(), match: JSON.parse(approved.exact_act),
      decision: "refused-at-use", grantId: approved.id, reason: "The acting or approving thread was fenced.",
    });
    authority.sweep();
    authority.sweep();
    expect(asks.get(second.id)).toMatchObject({ status: "expired", exact: { refusal: { reason: "The acting or approving thread was fenced.", receiptKey: `act:${approved.id}` } } });
    expect(db.prepare("SELECT label FROM transcript_receipts ORDER BY at").all()).toEqual([
      { label: "Refused at use: The acting or approving thread was fenced." },
    ]);
    expect(asks.list()).toMatchObject([{ id: first.id, exact: { state: "waiting", canReply: true } }]);
  } finally {
    await harness.lifecycle.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});
