import { isValidElement, type ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { QuestMenu } from "../../src/ui/page/quest-menu.tsx";
import type { QuestView } from "../../src/core/surfaces-rpc.ts";
import { assertPlainWords, renderToStaticMarkup } from "./fixture-markup.ts";

const fixture = vi.hoisted(() => ({ values: [] as unknown[], index: 0, send: vi.fn().mockResolvedValue(null), proofs: vi.fn() }));
vi.mock("react", async original => ({ ...await original<typeof import("react")>(),
  useId: () => "fixture", useRef: () => ({ current: null }),
  useState(initial: unknown) {
    const i = fixture.index++;
    if (!(i in fixture.values)) fixture.values[i] = typeof initial === "function" ? initial() : initial;
    return [fixture.values[i], (next: unknown) => { fixture.values[i] = next; }];
  },
}));
vi.mock("@get-bb/plugin-sdk/app", () => ({ useBbNavigate: () => ({ toThread: vi.fn() }), experimental_useRpcQuery: fixture.proofs }));
vi.mock("../../src/ui/rpc-input.ts", () => ({ useRpcMutation: ({ method }: { method: string }) => ({
  mutate: (input: unknown) => fixture.send(method, input),
}) }));

const proofId = "d559858c-196f-45cb-b226-034fc4f5d62b";
const source = "https://example.com/pull/12";
const criterion = { id: "report", text: "Share the field report" };
const work = { id: "work-preview", kind: "work", title: "Publish the field report", state: "deployed", url: source, threadId: "thr_keeper" };
const base = {
  standing: { quest: { kind: "quest", questId: "qst_fixture", name: "Field report" }, keeper: { revision: 1, name: "Wren" } },
  plan: { doneWhen: [criterion] }, progress: { doneWhen: [{ ...criterion, backing: work }] },
} as unknown as QuestView;

type Props = { children?: ReactNode; onSubmit?(event: { preventDefault(): void }): void; onChange?(event: { target: { value: string } }): void; disabled?: boolean };
function elements(value: ReactNode): { tag: string; props: Props }[] {
  if (Array.isArray(value)) return value.flatMap(elements);
  if (!isValidElement<Props>(value)) return [];
  if (typeof value.type === "function") return elements((value.type as (props: Props) => ReactNode)(value.props));
  return [...(typeof value.type === "string" ? [{ tag: value.type, props: value.props }] : []), ...elements(value.props.children)];
}
const render = (action: "Close" | "Drop" = "Close", view = base) => {
  fixture.index = 0;
  return <QuestMenu view={view} initialAction={action} unavailable={false} />;
};
const change = (prop: Props, value: string) => prop.onChange!({ target: { value } });
const submit = (prop: Props) => prop.onSubmit!({ preventDefault() {} });
beforeEach(() => {
  fixture.values = [];
  fixture.send.mockClear();
  fixture.proofs.mockReturnValue({ data: [work, { ...work, id: "work-station", title: "Check the station log", state: "deploy-failed" },
    { id: proofId, kind: "verdict", checker: "Juniper", number: 1, threadId: "thr_warden" }] });
});

it("shows named verified choices and keeps exact references internal when closing", () => {
  const html = renderToStaticMarkup(render());
  expect(html).toContain("Deployed: Publish the field report");
  expect(html).toContain("Merged only (deploy failed): Check the station log");
  expect(html).toContain("Verified by Juniper");
  expect(html).toContain("Not met");
  expect(html).toContain(source);
  assertPlainWords(render());
  const controls = elements(render());
  const form = controls.find(node => node.tag === "form")!.props;
  submit(form);
  expect(fixture.send).not.toHaveBeenCalled();
  const [summary, unfinished] = controls.filter(node => node.tag === "textarea");
  change(summary.props, "The readings were published.");
  change(unfinished.props, "Nothing");
  change(controls.find(node => node.tag === "select")!.props, proofId);
  expect(renderToStaticMarkup(render())).toContain("/threads/thr_warden");
  submit(elements(render()).find(node => node.tag === "form")!.props);
  expect(fixture.send).toHaveBeenCalledWith("quest.close", { questId: "qst_fixture", summary: "The readings were published.",
    notDone: "Nothing", doneWhen: [{ id: criterion.id, evidence: proofId }] });
});

it("does not submit if the criterion or the selected source changed after opening", () => {
  const controls = elements(render());
  const [summary, unfinished] = controls.filter(node => node.tag === "textarea");
  change(summary.props, "Work finished.");
  change(unfinished.props, "Nothing");
  fixture.proofs.mockReturnValue({ data: [] });
  submit(elements(render()).find(node => node.tag === "form")!.props);
  expect(fixture.send).not.toHaveBeenCalled();
  expect(renderToStaticMarkup(render())).toContain("The quest or its evidence changed.");
});

it("shows saved proof and a source link in Drop without making a completion claim", () => {
  const html = renderToStaticMarkup(render("Drop"));
  expect(html).toContain("Deployed: Publish the field report");
  expect(html).toContain(source);
  expect(html).not.toContain("<select");
  assertPlainWords(render("Drop"));
  const controls = elements(render("Drop"));
  change(controls.find(node => node.tag === "textarea")!.props, "We do not need the report.");
  submit(elements(render("Drop")).find(node => node.tag === "form")!.props);
  expect(fixture.send).toHaveBeenCalledWith("quest.drop", { questId: "qst_fixture", reason: "We do not need the report." });
});
