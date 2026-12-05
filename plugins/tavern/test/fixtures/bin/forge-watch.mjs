import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function watchFixture(dir, program, argv) {
  if (!existsSync(join(dir, "timeline.json")) || !["gh", "glab", "forgecli"].includes(program)) return false;
  const { github, gitlab, command, sha, at } = JSON.parse(readFileSync(join(dir, "timeline.json"), "utf8"));
  const log = join(dir, "reads.jsonl");
  const print = value => {
    appendFileSync(log, JSON.stringify({ program, argv }) + "\n");
    if (argv.at(-1) === "--include") process.stdout.write("HTTP/2.0 200 OK\r\n\r\n");
    console.log(JSON.stringify(value));
    return true;
  };
  if (program === "forgecli" && argv.length === 0 && process.env.FORGE_CONTRACT === "1") {
    const inputs = readFileSync(0, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
    for (const { url, repository, sha: commit, head } of inputs) {
      if (commit) {
        if (repository !== "https://forge.example/team/app" || commit !== sha) throw new Error("Unknown commit");
        print({ v: 1, at, sha, id: "deploy-1", environment: "preview", state: "success" });
      } else if (process.env.FORGE_OPERATION === "find") {
        if (url === "https://forge.example/team/app" && head === "work/topic")
          print({ v: 1, at, change: command, id: "state-1", actor: "", kind: "state", state: "open", head: sha });
      } else {
        if (url !== command) throw new Error("Unknown change");
        print({ v: 1, at, change: command, id: "review-1", actor: "reader", kind: "review", state: "approved" });
        print({ v: 1, at, change: command, id: "state-1", actor: "", kind: "state", state: "open", head: sha });
      }
    }
    return print({ v: 1, cursor: "tip-1" });
  }
  if (program === "gh") {
    if (argv.length === 6 && argv.slice(0, 5).join(" ") === "api graphql --hostname github.com -f" &&
      argv[5].startsWith('query=query { repository(owner: "team", name: "app") {') && !argv[5].includes("mutation")) {
      const data = Object.fromEntries([...argv[5].matchAll(/p(\d+): pullRequest\(number: \1\)/g)].map(([, id]) => ["p" + id, {
        ...github, url: `https://github.com/team/app/pull/${id}`,
      }]));
      if (!Object.keys(data).length) throw new Error("Missing pull requests");
      return print({ data: { repository: data } });
    }
    const args = (argv.at(-1) === "--include" ? argv.slice(0, -1) : argv).join(" ");
    if (args === `api --hostname github.com repos/team/app/deployments?sha=${sha}&per_page=100` ||
        args === "api --hostname github.com repos/team/app/deployments?per_page=100")
      return print([{ id: 1, sha, environment: "preview", created_at: at }]);
    if (args === "api --hostname github.com repos/team/app/deployments/1/statuses?per_page=100")
      return print([{ id: 2, state: "success", created_at: at }]);
    if (args === "pr list --repo github.com/team/app --state open --head=work/topic --json url,headRefName,isCrossRepository")
      return print([{ url: "https://github.com/team/app/pull/42", headRefName: "work/topic", isCrossRepository: false },
        { url: "https://github.com/team/app/pull/95", headRefName: "work/topic", isCrossRepository: true }]);
  }
  if (program === "glab") {
    if (argv.length === 4 && argv.slice(0, 3).join(" ") === "api --hostname gitlab.com" && Object.hasOwn(gitlab, argv[3]))
      return print(gitlab[argv[3]]);
    if (argv.join(" ") === "mr list --repo https://gitlab.com/team/app --source-branch=work/topic --output json")
      return print([{ ...gitlab["projects/team%2Fapp/merge_requests/42"], source_branch: "work/topic", source_project_id: 1, target_project_id: 1 }]);
  }
  return false;
}
