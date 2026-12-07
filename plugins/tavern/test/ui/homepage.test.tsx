import { experimental_useRpcQuery, useComposer } from "@get-bb/plugin-sdk/app";
import { expect, it, vi } from "vitest";
import { TavernHomepage } from "../../src/ui/page/homepage.tsx";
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
