import { expect, it } from "vitest";
import { ownReview } from "../../src/core/own-review.ts";
import { forgeAdapters, renderForgeRecipe } from "../../src/core/forges.ts";

it("recognizes only an exact review recipe, never a claimed URL attached to a different act", () => {
  const forges = forgeAdapters();
  const url = "https://github.com/example/project/pull/8";
  const reply = ["gh", "api", "--hostname", "github.com", "-X", "POST",
    "repos/example/project/pulls/8/comments/9/replies", "-f", "body=Thanks"];
  expect(ownReview(reply, forges)).toEqual({ forge: "github", url, comment: "9" });
  expect(ownReview([...reply, "--input", "spoof.json"], forges)).toBeUndefined();
  expect(ownReview(["gh", "pr", "merge", url], forges)).toBeUndefined();
  expect(ownReview(["gh", "pr", "edit", url, "--add-reviewer", "joe", "--title", "new title"], forges)).toBeUndefined();
});

it.each(["github", "gitlab"] as const)("binds all three review recipes from %s", id => {
  const forges = forgeAdapters();
  const adapter = forges.find(row => row.id === id)!;
  const url = `https://${adapter.refs.defaultHost}/example/project${adapter.refs.path}9`;
  for (const capability of ["reply", "resolve", "rereview"] as const) {
    const argv = renderForgeRecipe(adapter, capability, { change: url, body: "Fixture", thread: "thread_9", comment: "9", reviewer: "reviewer" });
    expect(ownReview(argv, forges)).toMatchObject(id === "github" && capability === "resolve"
      ? { forge: id, host: adapter.refs.defaultHost, thread: "thread_9" } : { forge: id, url });
  }
});
