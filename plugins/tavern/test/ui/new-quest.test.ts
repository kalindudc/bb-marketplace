import type { PluginAppBuilder, PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { expect, it, vi } from "vitest";
import { registerNewQuest } from "../../src/ui/thread/new-quest.ts";

function setup(overrides: Partial<PluginComposerApi> = {}) {
  const customize = vi.fn<PluginAppBuilder["composer"]["customize"]>();
  const sendHome = vi.fn(async (_goal: string) => {});
  const composer = {
    scope: { kind: "new-thread" }, text: "  Check the release\nKeep the digest.  ",
    selection: { projectId: "proj_fixture", providerId: "other" },
    submit: vi.fn(async () => {}), replace: vi.fn(),
    setSelection: vi.fn(async () => ({ projectId: "proj_fixture", providerId: "pi" })), ...overrides,
  } as unknown as PluginComposerApi;
  Object.defineProperty(composer, "draft", { value: overrides.draft ?? { text: composer.text, mentions: [], attachments: [] } });
  registerNewQuest({ composer: { customize } } as unknown as PluginAppBuilder, sendHome);
  const config = customize.mock.calls[0][0];
  expect(config.scopes).toEqual(["new-thread"]);
  const [start, home] = config.sendMenu!;
  return { composer, sendHome, start: () => start.run({ composer }), home: () => home.run({ composer }) };
}

it("uses the selected project and native Pi submission", async () => {
  const { composer, start } = setup();
  await start();
  expect(composer.setSelection).toHaveBeenCalledWith({ providerId: "pi" });
  expect(composer.submit).toHaveBeenCalledWith({ experimental_data: { action: "start-quest" } });
});

it.each([
  [{ selection: { providerId: "pi" } }, /Pick a project/],
  [{ selection: { projectId: "proj_personal" } }, /Pick a project/],
  [{ text: " " }, /Write a goal/],
  [{ setSelection: async () => ({ providerId: "other" }) }, /switch to Pi/],
  [{ setSelection: async () => { throw new Error("unavailable"); } }, /switch to Pi/],
] as const)("keeps the draft and refuses an invalid quest start %#", async (overrides, refusal) => {
  const { composer, start } = setup(overrides);
  await expect(start()).rejects.toThrow(refusal);
  expect(composer.submit).not.toHaveBeenCalled();
  expect(composer.replace).not.toHaveBeenCalled();
});

it("refuses to silently drop references when sending to home", async () => {
  const { composer, home, sendHome } = setup({ draft: {
    text: "Check notes", attachments: [],
    mentions: [{ kind: "path", from: 6, to: 11, label: "notes", path: "notes", source: "workspace", entryKind: "directory" }],
  } });
  await expect(home()).rejects.toThrow(/text only/);
  expect(sendHome).not.toHaveBeenCalled();
  expect(composer.replace).not.toHaveBeenCalled();
});

it("sends the draft to home without starting another thread and keeps it on failure", async () => {
  const { composer, sendHome, home } = setup();
  sendHome.mockRejectedValueOnce(new Error("There is no home Keeper."));
  await expect(home()).rejects.toThrow("There is no home Keeper.");
  expect(composer.replace).not.toHaveBeenCalled();
  await home();
  expect(sendHome).toHaveBeenCalledWith("Check the release\nKeep the digest.");
  expect(composer.submit).not.toHaveBeenCalled();
  const update = vi.mocked(composer.replace).mock.calls[0][0];
  if (typeof update !== "function") throw new Error("Expected a conditional draft clear");
  expect(update({ ...composer.draft })).toMatchObject({ text: "" });
  const newer = { ...composer.draft, text: "A new draft" };
  expect(update(newer)).toBe(newer);
});
