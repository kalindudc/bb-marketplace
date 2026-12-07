import type { PluginAppBuilder, PluginComposerApi } from "@get-bb/plugin-sdk/app";
import { expect, it, vi } from "vitest";
import { changeQuestDraft, questDraft, registerNewQuest, toggleNewQuest } from "../../src/ui/thread/new-quest.ts";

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

it("toggles and backs out of a quest without losing other draft mentions", () => {
  const goal = "Read @Log";
  const log = { kind: "thread", threadId: "thr_log", label: "Log", from: 5, to: 9 } as const;
  const pill = { kind: "plugin", pluginId: "tavern", provider: "new-quest", id: "quest:11:", label: "Tavern", from: 0, to: 7 } as const;
  const unarmed = { text: goal, mentions: [log], attachments: [] };
  const { composer } = setup({ focus: vi.fn(), draft: unarmed });
  toggleNewQuest(composer);
  const add = vi.mocked(composer.replace).mock.calls[0][0];
  if (typeof add !== "function") throw new Error("Expected an atomic draft transform");
  expect(composer.focus).toHaveBeenCalled();
  const armed = { text: `@Tavern ${goal}`, mentions: [pill, { ...log, from: 13, to: 17 }], attachments: [] };
  expect(add(unarmed)).toEqual({ text: armed.text, mentions: [
    { ...pill, id: expect.stringMatching(/^quest:\d+:$/) }, armed.mentions[1],
  ] });
  const { composer: started } = setup({ draft: armed });
  expect(questDraft(armed)).toEqual({ choice: { mode: "quest", seed: 11 }, goal, textOnly: false });
  changeQuestDraft(started, { mode: "home" });
  toggleNewQuest(started);
  const [retarget, clear] = vi.mocked(started.replace).mock.calls.map(([update]) => update);
  if (typeof retarget !== "function" || typeof clear !== "function") throw new Error("Expected atomic draft transforms");
  expect(retarget(armed).mentions).toEqual([{ ...pill, id: "home" }, armed.mentions[1]]);
  expect(clear(armed)).toEqual({ text: unarmed.text, mentions: unarmed.mentions });
  const offScope = { ...composer, scope: { kind: "thread", threadId: "thr_sample" } } satisfies PluginComposerApi;
  toggleNewQuest(offScope);
  expect(composer.replace).toHaveBeenCalledTimes(1);
});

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
