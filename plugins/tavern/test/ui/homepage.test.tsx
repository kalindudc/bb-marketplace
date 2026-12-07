import { experimental_useRpcQuery, useComposer } from "@get-bb/plugin-sdk/app";
import { expect, it, vi } from "vitest";
import { TavernHomepage } from "../../src/ui/page/homepage.tsx";
import { StateWord } from "../../src/ui/page/sidebar.tsx";
import { assertPlainWords } from "./fixture-markup.ts";

vi.mock("@get-bb/plugin-sdk/app", async importOriginal => ({
  ...await importOriginal<typeof import("@get-bb/plugin-sdk/app")>(),
  experimental_useRpcQuery: vi.fn(), useComposer: vi.fn(),
}));
vi.mock("../../src/ui/surface-clock.ts", () => ({ useMinute: () => 1 }));

it("offers Start a quest on an empty board and arms the new-thread draft", () => {
  const replace = vi.fn();
  const focus = vi.fn();
  const draft = { text: "", mentions: [], attachments: [] };
  vi.mocked(useComposer).mockReturnValue({ scope: { kind: "new-thread", projectId: null }, draft, replace, focus } as unknown as ReturnType<typeof useComposer>);
  vi.mocked(experimental_useRpcQuery).mockReturnValue({ data: { standings: [], queue: [] } } as unknown as ReturnType<typeof experimental_useRpcQuery>);
  const section = TavernHomepage();
  assertPlainWords(section);
  const [line, start] = section.props.children;
  expect(line.props.children).toBe("No active quests.");
  expect(start.props.children).toBe("Start a quest");
  start.props.onClick();
  expect(focus).toHaveBeenCalledOnce();
  expect(replace.mock.calls[0][0](draft)).toMatchObject({ text: "@Tavern", mentions: [{ provider: "new-quest" }] });
});

it("shows the server's waiting reason even after the inactivity threshold", () => {
  const reason = "Waiting on review of example/docs#12 (3 h)";
  const waiting = {
    quest: { questId: "qst_sample", kind: "quest", name: "Field report" },
    keeper: { name: "Birch" }, state: "On track", reason, oldestAt: null,
    closed: false, paused: false, openAsks: 0, keeperActive: false, keeperFailed: false,
    openSteps: true, blockedSteps: 0, lastActivityAt: -3 * 3_600_000, blockedMinutes: 60,
  };
  vi.mocked(experimental_useRpcQuery).mockImplementation(({ method }) => ({
    data: method === "needs.list" ? { standings: [waiting], queue: [] } : [],
  }) as unknown as ReturnType<typeof experimental_useRpcQuery>);
  const [list] = TavernHomepage().props.children;
  const [row] = list.props.children;
  const [link] = row.props.children;
  const [, state] = link.props.children;
  const [, word] = state.props.children;
  expect(word.type).toBe(StateWord);
  expect(StateWord(word.props).props).toMatchObject({
    title: `On track: ${reason}`, "aria-label": `On track: ${reason}`,
  });
});
