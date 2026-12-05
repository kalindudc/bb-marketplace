import { describe, expect, it } from "vitest";
import { forgeEvent, normalizeEvent, parseForgePage } from "../../src/core/forge-events.ts";
import { forgeAdapters, renderForgeRecipe } from "../../src/core/forges.ts";
import { matchCommand } from "../../src/core/matcher.ts";

const change = "https://github.com/team/app/pull/42", at = "2026-11-10T10:00:00Z";
const event = { v: 1, change, id: "review:10", kind: "review", at, actor: "reviewer", state: "approved" };

describe("forge events", () => {
  it.each([
    ["review", "approved"], ["review", "changes-requested"], ["review", "commented"], ["thread", "opened"],
    ["thread", "resolved"], ["thread", "reopened"], ["check", "pending"], ["check", "success"], ["check", "failure"],
    ["check", "cancelled"], ["check", "all-green"], ["check", "first-failure"], ["merge-state", "mergeable"],
    ["merge-state", "conflicting"], ["merge-state", "unknown"], ["state", "open"], ["state", "draft"],
    ["state", "closed"], ["state", "merged"], ["queue", "queued"], ["queue", "merging"], ["queue", "removed"], ["queue", "failed"],
  ])("validates the %s / %s pair", (kind, state) => {
    expect(forgeEvent.safeParse({ ...event, kind, state, check: "CI", thread: "t1", ...(kind === "state" && state === "merged" ? { mergeCommit: "a".repeat(40) } : {}) }).success).toBe(true);
    expect(forgeEvent.safeParse({ ...event, kind, state: "invented" }).success).toBe(false);
  });
  it("strips controls, bounds UTF-8, and keeps a stable ID", () => {
    expect(normalizeEvent({ ...event, text: "\u0000😊😊😊" }, 8)).toMatchObject({ id: event.id, text: "😊…" });
    expect(normalizeEvent({ ...event, change: "http://example.test/1" }, 8)).toBeUndefined();
  });
  it("drops malformed rows but requires a single versioned footer at the end", () => {
    const parse = (s: string) => parseForgePage(s, row => normalizeEvent(row, 100));
    expect(parse(`garbage\n${JSON.stringify(event)}\n{"v":1,"cursor":"next"}\n`)).toEqual({ events: [event], cursor: "next" });
    expect(() => parse(JSON.stringify(event))).toThrow(/cursor/);
    expect(() => parse('{"v":2,"cursor":"next"}')).toThrow(/cursor/);
    expect(() => parse(JSON.stringify({ v: 1, cursor: "ø".repeat(2049) }))).toThrow(/cursor/);
    expect(() => parse('{"v":1,"cursor":"old"}\n{"v":1,"cursor":"next"}')).toThrow(/cursor/);
  });
});

const profile = {
  id: "example", kind: "command", program: "forgecli", recipes: {
    reply: "change reply {change} --thread {thread} --body {body}",
    resolve: "change resolve {change} --thread {thread}", rereview: "change edit {change} --reviewer {reviewer}",
    merge: "change merge {change}", queue: "change queue {change}",
  },
};
it("guards every advertised write recipe with its corresponding kind", () => {
  for (const adapter of forgeAdapters([profile])) {
    expect(adapter.capabilities).toContain("reply");
    for (const recipe of adapter.recipes) {
      const url = adapter.id === "gitlab" ? "https://gitlab.com/team/app/-/merge_requests/42"
        : adapter.id === "example" ? "https://forge.example/team/app/changes/42" : change;
      const argv = renderForgeRecipe(adapter, recipe.capability, {
        change: url, thread: "abc123", reviewer: "reviewer", comment: "17", body: "a reply; not a command",
      });
      const kind = ["merge", "queue"].includes(recipe.capability) ? "merge" : "send";
      expect(adapter.classify(argv.slice(1))?.kind, argv.join(" ")).toBe(kind);
      expect(matchCommand(argv.map(v => "'" + v.replaceAll("'", "'\\''") + "'").join(" "),
        { cwd: "/tmp", policy: { profiles: [profile], sendCommands: [], sendTools: [] } }).kind).toBe(kind);
    }
  }
});
it.each(["events", "deploys"])("fails closed on an invalid %s path", key => {
  const adapter = forgeAdapters([{ ...profile, [key]: "some-command" }]).find(a => a.program === "forgecli");
  expect(adapter?.invalid).toBe(true);
  expect(adapter?.classify(["version"])).toMatchObject({ kind: "merge", forceHold: true });
});
it("refuses a leading dash in a command recipe body unless argv has ended option parsing", () => {
  const input = { change: "https://forge.example/team/app/changes/42", thread: "abc", body: "--flag" };
  const adapter = forgeAdapters([profile])[2];
  expect(() => renderForgeRecipe(adapter, "reply", input)).toThrow(/body/);
  const safe = (reply: string) => forgeAdapters([{ ...profile, recipes: { reply } }])[2];
  expect(renderForgeRecipe(safe("change reply {change} -- {body}"), "reply", input).at(-1)).toBe("--flag");
  expect(renderForgeRecipe(safe("change reply {change} --body={body}"), "reply", input).at(-1)).toBe("--body=--flag");
});

it("holds review-thread mutations, including reopening", () => {
  const gh = forgeAdapters()[0];
  for (const mutation of ["addPullRequestReviewThreadReply", "resolveReviewThread", "unresolveReviewThread"]) {
    expect(gh.classify(["api", "/graphql", "-f", `query=mutation { ${mutation}(input: {threadId: "abc"}) { clientMutationId } }`])?.kind).toBe("send");
  }
});
