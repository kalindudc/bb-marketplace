// @vitest-environment node
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";
import { piComplete, type PiServicesContext } from "../src/service";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

const settings = { executable: "pi", model: "" };
const ctx: PiServicesContext = {
  bb: {} as PiServicesContext["bb"],
  settings: { get: async () => settings, set: async () => settings },
};

let child: EventEmitter & { stdout: PassThrough; stderr: PassThrough };

beforeEach(() => {
  vi.clearAllMocks();
  child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  vi.mocked(spawn).mockReturnValue(child as unknown as ChildProcess);
});

it("lets the caller set the only completion deadline", async () => {
  const signal = new AbortController().signal;
  const result = piComplete(ctx, "sample title", signal);
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
  child.stdout.end("  Fix a parser test\n");
  child.emit("close", 0, null);
  await expect(result).resolves.toBe("Fix a parser test");
  const options = vi.mocked(spawn).mock.calls[0]?.[2];
  expect(options).toHaveProperty("signal", signal);
  expect(options).not.toHaveProperty("timeout");
});

it("reports the caller's deadline instead of a stream error from Pi shutting down", async () => {
  const controller = new AbortController();
  const result = piComplete(ctx, "sample title", controller.signal);
  const failure = expect(result).rejects.toThrow("Title deadline exceeded");
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
  controller.abort(new Error("Title deadline exceeded"));
  child.stderr.end("OpenAI Responses stream ended before a terminal response event\n");
  child.emit("error", new Error("The operation was aborted"));
  child.emit("close", 143, null);
  await failure;
});

it("distinguishes a process signal from a caller timeout", async () => {
  const result = piComplete(ctx, "sample title", new AbortController().signal);
  const failure = expect(result).rejects.toThrow("pi terminated by SIGTERM");
  await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce());
  child.emit("close", null, "SIGTERM");
  await failure;
});
