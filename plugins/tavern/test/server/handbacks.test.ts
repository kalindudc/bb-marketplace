// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { registerTools } from "../../src/server/tools";
import { setup } from "./runtime-fixture";
import { rpcHandlers } from "../../src/server/rpc";
import { isNewsEvent, isWakeEvent } from "../../src/server/news";
const client = { experimental_caller: { kind: "client" as const }, experimental_signal: new AbortController().signal };

it("refuses a new informational hand-back and points to facts and summaries", () => {
  const f = setup();
  expect(() => f.k.memory.note("lead", { kind: "waiting-on-user", text: "Verification is finished", need: "Verification is finished." })).toThrow(/action.*fact.*summar/i);
});
it("requires the hand-back tool caller to say what it needs in at most 120 characters", async () => {
  const f = setup();
  const registered = vi.spyOn(f.bb.agents, "registerTool");
  registerTools(f.bb, f.runtime);
  const tool = registered.mock.calls.find(([spec]) => spec.name === "tavern_note")![0];
  const context = { threadId: "lead", projectId: "project", signal: new AbortController().signal } as Parameters<typeof tool.execute>[1];
  const input = { op: "add", kind: "waiting-on-user", text: "Waiting on access", action: "Approve access" };
  await expect(tool.execute(input, context)).rejects.toThrow(/add need.*120/i);
  await expect(tool.execute({ ...input, need: "a".repeat(121) }, context)).rejects.toThrow(/120/);
  await expect(tool.execute({ ...input, need: "Approve my access request." }, context)).resolves.toContain("Approve my access request.");
});

it("creates the three notes from the Keeper guide linked by the tool", async () => {
  const f = setup();
  const registered = vi.spyOn(f.bb.agents, "registerTool");
  registerTools(f.bb, f.runtime);
  const tool = registered.mock.calls.find(([spec]) => spec.name === "tavern_note")![0];
  expect(tool.description).toContain("tavern-keeper");
  expect(tool.description).not.toContain('{"op":"add"');
  const guide = readFileSync(new URL("../../skills/tavern-keeper/references/asks-and-merges.md", import.meta.url), "utf8");
  const examples = [...guide.matchAll(/\{"op":"add",[^{}]+\}/g)].map(([json]) => JSON.parse(json));
  expect(examples.map(note => note.kind)).toEqual(["fact", "commitment", "waiting-on-user"]);
  expect(tool.parameters).toMatchObject({ type: "object", required: ["op"], properties: {
    op: { enum: ["add", "done"] },
    kind: { description: expect.stringContaining("Required for add/") },
    text: { description: expect.stringContaining("Required for add/") },
    dueAt: { description: "Required for add/commitment. Optional for add/fact, add/waiting-on-user." },
    action: { description: "Required for add/waiting-on-user. Optional for add/fact, add/commitment." },
    need: { description: expect.stringContaining("Required for add/waiting-on-user.") },
    noteId: { description: "Required for done." },
  } });
  for (const note of examples) {
    const result = await f.harness.behavior.invokeAgentTool("tavern_note", note, { threadId: "lead" });
    expect(JSON.parse(result as string)).toMatchObject({ kind: note.kind, text: note.text });
  }
});

it.each([{ kind: "fact", title: "Fact", body: "Text", source: "User", appliesTo: "Quest", tags: [] },
  { kind: "fact", text: "Text" }, { op: "save", note: { kind: "fact", text: "Text" } }])("explains the one valid create shape after refusing %j", async input => {
  const f = setup();
  registerTools(f.bb, f.runtime);
  await expect(f.harness.behavior.invokeAgentTool("tavern_note", input, { threadId: "lead" }))
    .rejects.toThrow(/\{"op":"add","kind":"fact","text":"/);
  expect(f.k.store.all("notes")).toEqual([]);
});

it.each(["done", "replied"] as const)("a user %s resolves once, records the action, and wakes the Keeper", async how => {
  const f = setup();
  const note = f.k.memory.note("lead", { kind: "waiting-on-user", text: "The access request is pending", action: "Approve the Okta request", need: "Approve the access request.", why: "The member cannot sign in" } as any);
  const wake = vi.spyOn(f.runtime, "wakeKeeper").mockResolvedValue(undefined as never);
  const rpc = rpcHandlers(f.runtime) as any;
  await expect(async () => rpc.resolveHandBack({ noteId: note.id, how }, { experimental_caller: { kind: "plugin", pluginId: "other" } })).rejects.toThrow(/client/);
  expect(f.k.store.get("notes", note.id)?.state).toBe("open");
  await rpc.resolveHandBack({ noteId: note.id, how }, client);
  expect(f.k.store.get("notes", note.id)).toMatchObject({ state: "done", resolution: { by: "user", how } });
  const events = f.k.store.events("lead").filter(event => event.type === "handback.resolved");
  expect(events).toHaveLength(1);
  expect(events[0]?.data).toMatchObject({ by: "user", how, noteId: note.id });
  expect(events[0]?.text).toContain("Approve the Okta request");
  expect(isNewsEvent(events[0]!, "lead")).toBe(true);
  expect(isWakeEvent(events[0]!, "lead")).toBe(true);
  expect(wake).toHaveBeenCalledWith("lead", "user-action");
  await rpc.resolveHandBack({ noteId: note.id, how }, client);
  expect(f.k.store.events("lead").filter(event => event.type === "handback.resolved")).toHaveLength(1);
});
