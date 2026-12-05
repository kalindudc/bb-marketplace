import { afterEach, expect, it, vi } from "vitest";
import guard, { type ContextHook, type ToolCallHook } from "../../adapters/pi/extension.ts";
import { TAVERN_LAB } from "../../src/plugin-id.ts";

const env = { [TAVERN_LAB.guardVariable]: "/tmp/fixture/guard/thr_fixture",
  [TAVERN_LAB.guardVariable + "_STANDING"]: "fixture-token", BB_THREAD_ID: "thr_fixture", BB_SERVER_URL: "http://127.0.0.1:7001" };
function hooks(options: NodeJS.ProcessEnv = env) {
  const handlers = new Map<string, unknown>();
  guard({ on(name, fn: unknown) { handlers.set(name, fn); } }, TAVERN_LAB, options);
  return { context: handlers.get("context") as ContextHook | undefined, hold: handlers.get("tool_call") as ToolCallHook | undefined };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("does not subscribe to context outside a guarded member thread", () => {
  expect(hooks({}).context).toBeUndefined();
  expect(hooks({ ...env, [TAVERN_LAB.guardVariable + "_STANDING"]: undefined }).context).toBeUndefined();
});

it("appends one fresh trailing system block without persisting it in history", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ result: { text: "before" } }))
    .mockResolvedValueOnce(Response.json({ result: { text: "after" } }));
  vi.stubGlobal("fetch", fetcher);
  const { context } = hooks();
  const messages = [{ role: "user", content: "resume" }];
  const call = () => context!({ messages });
  expect(await call()).toEqual({ messages: [messages[0],
    { role: "system", content: [{ type: "text", text: "before" }], timestamp: expect.any(Number) }] });
  expect(await call()).toMatchObject({ messages: [messages[0], { content: [{ text: "after" }] }] });
  expect(messages).toHaveLength(1);
  expect(fetcher).toHaveBeenCalledWith(new URL("http://127.0.0.1:7001/api/v1/plugins/tavern-lab/rpc/standing.get"),
    expect.objectContaining({ body: JSON.stringify({ threadId: "thr_fixture", token: "fixture-token" }), redirect: "error" }));
});

it("continues without a block when the lookup fails and still applies the tool guard", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 403 })));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { context, hold } = hooks();
  await expect(context!({ messages: [] })).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("fixture-token"));
  expect(hold!({ toolName: "bash", input: { command: "ls" } }, { cwd: "/tmp" })).toMatchObject({
    block: true, reason: expect.stringContaining("guard rules"),
  });
});
