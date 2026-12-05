import { renderToStaticMarkup } from "./fixture-markup.ts";
import { expect, it, vi } from "vitest";
import { WorkFold } from "../../src/ui/page/work.tsx";
import { Scheduled } from "../../src/ui/thread/scheduled.tsx";
import { ReceiptLines } from "../../src/ui/thread/provenance.tsx";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@get-bb/plugin-sdk/app", () => ({
  experimental_useRpcQuery: query, useBbNavigate: () => ({ toThread: vi.fn() }),
}));
vi.mock("react", async original => ({
  ...await original<typeof import("react")>(), useContext: () => "",
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()],
}));

it("summarizes 300 work items without fetching them, then renders only the first page", () => {
  query.mockClear();
  const work = [{ state: "approved" as const, count: 1 }, { state: "planned" as const, count: 299 }];
  const props = { questId: "qst_fixture" as const, keeperThreadId: "thr_birch", counts: work };
  const markup = renderToStaticMarkup(<WorkFold {...props} />);
  expect(markup).toContain("299 Planned");
  expect(markup).not.toContain("Search work");
  expect(query).not.toHaveBeenCalled();
  query.mockReturnValue({ data: {
    items: Array.from({ length: 20 }, (_, i) => ({
      id: `W${i + 1}`, title: `Item ${i + 1}`, track: i ? "Later" : "First", state: i ? "planned" : "approved",
      kind: "pr", url: i ? null : "https://forge.example/r/pull/1", owner: i ? null : "thr_flint",
      needsKeeper: !i, deploys: i ? [] : [{ id: 1, environment: "preview", state: "success", url: "https://deploy.example/r/1" }],
    })), nextOffset: 20,
  } });
  const open = renderToStaticMarkup(<WorkFold {...props} initiallyOpen />);
  expect(open).toContain("Needs the Keeper");
  expect(open.indexOf("Item 1")).toBeLessThan(open.indexOf("Item 20"));
  expect(open).not.toContain("Item 300");
  expect(open).toContain("https://forge.example/r/pull/1");
  expect(open).toContain("https://deploy.example/r/1");
  expect(open).toContain("Owner thread");
  expect(open).toContain("More items");
  expect(open).toContain("Work state");
});

it("shows scheduled lines without making them actions or journal entries", () => {
  query.mockReturnValue({ data: { nextOffset: null, items: [
    { id: "once", kind: "once", note: "Check W12’s review", nextAt: new Date(2026, 0, 12, 14, 30).getTime(), deadline: null, intervalMs: null },
    { id: "tick", kind: "tick", note: "", nextAt: 10, deadline: new Date(2026, 0, 16).getTime(), intervalMs: 600000 },
  ] } });
  const markup = renderToStaticMarkup(<Scheduled threadId="thr_birch" />);
  for (const line of ["Scheduled", "14:30", "Check W12’s review", "Tick every 10 min", "until ", ">Fri</time>"]) expect(markup).toContain(line);
  expect(markup).not.toMatch(/<(button|input)|journal-entry/);
});

it.each(["Tavern delivered 2 forge events on W12 · review by @reviewer · unverified",
  "Your wake from 13:10", "Recorded, not held: the quest's own PR"])("renders the inline receipt %s", label => {
  const markup = renderToStaticMarkup(<ReceiptLines lines={[{ messageId: "m1", label, at: 1 }]} />);
  expect(markup.replace(/&#x27;/g, "'")).toContain(label);
  expect(markup).toContain("tv-provenance");
  expect(markup).not.toContain("tv-ask-card");
});
