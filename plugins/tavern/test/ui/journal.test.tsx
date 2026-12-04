import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import type { ReactElement, ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { registerTavern } from "../../server.ts";
import { TAVERN } from "../../src/plugin-id.ts";
import { JournalCard, JournalSummary } from "../../src/ui/journal.tsx";

const mutate = vi.hoisted(() => vi.fn().mockResolvedValue(true));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_useRpcQuery: () => ({ data: {
    done: 1, total: 2, blocked: 1, entries: [
      { id: "000001", text: "Run the checks", parent: null, owner: null, ownerIdleSince: null, status: "blocked",
        evidence: 0, lastNote: "Waiting for input" },
      { id: "000002", text: "Write the fixture", parent: "000001", owner: "thr_helper", ownerIdleSince: 15,
        status: "done", evidence: 1, lastNote: null },
    ],
  } }),
  experimental_useRpcMutation: () => ({ mutate, isPending: false }),
}));

function elements(node: ReactNode): ReactElement<{ children?: ReactNode; onClick?: () => void; "aria-label"?: string }>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (node === null || typeof node !== "object" || !("props" in node)) return [];
  const el = node as ReturnType<typeof elements>[number];
  if (typeof el.type === "function") return elements((el.type as (p: typeof el.props) => ReactNode)(el.props));
  return [el, ...elements(el.props.children)];
}

const props = { threadId: "thr_journal", projectId: "proj_test", environment: null };

it("shows completion and a blocked mark in the segment", () => {
  const onToggle = vi.fn();
  const summary = JournalSummary({ ...props, onToggle, segments: [], isExpanded: false });
  const button = elements(summary).find(el => el.type === "button");
  expect(button?.props["aria-label"]).toBe("Journal: 1 of 2 complete, 1 blocked");
  button?.props.onClick?.();
  expect(onToggle).toHaveBeenCalledOnce();
});

it("ticks and reopens through the journal RPC for this thread", () => {
  const buttons = elements(JournalCard(props)).filter(el => el.type === "button");
  for (const button of buttons) button.props.onClick?.();
  expect(mutate.mock.calls).toEqual([
    [{ threadId: props.threadId, id: "000001", action: "done" }],
    [{ threadId: props.threadId, id: "000002", action: "reopen" }],
  ]);
});

it("refuses a plugin caller and applies the same completion rules to client edits", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: TAVERN.pluginId });
  try {
    registerTavern(bb, TAVERN);
    const ctx = { threadId: props.threadId };
    await harness.behavior.callAgentTool("journal", { action: "add", text: "parent" }, ctx);
    await harness.behavior.callAgentTool("journal", { action: "add", text: "step", parent: "000001" }, ctx);
    const tick = (id: string) => ({ ...ctx, id, action: "done" });
    await expect(harness.behavior.callRpc("journal.edit", tick("000002"),
      { experimental_caller: { kind: "plugin", pluginId: "other" } })).rejects.toMatchObject({ code: "forbidden" });
    await expect(harness.behavior.callRpc("journal.edit", tick("000001"))).rejects.toThrow(/Finish step/);
    await expect(harness.behavior.callRpc("journal.edit", tick("000002"))).resolves.toBe(true);
    await expect(harness.behavior.callRpc("journal.edit", tick("000001"))).resolves.toBe(true);
    await expect(harness.behavior.callRpc("journal.get", ctx)).resolves.toMatchObject({ done: 2, total: 2 });
  } finally {
    await harness.lifecycle.dispose();
  }
});
