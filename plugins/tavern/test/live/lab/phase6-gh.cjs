const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { appendFileSync, readFileSync, renameSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const root = process.env.HOME + '/..';
const wire = join(root, 'phase6-forge.json');
const argv = process.argv.slice(2);
const [group, action, target] = argv;
const text = argv.join(' ');
const at = () => new Date().toISOString();
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const forge = JSON.parse(readFileSync(wire));
const { prs, deployments } = forge;
const save = () => {
  const temp = `${wire}.${process.pid}`;
  writeFileSync(temp, JSON.stringify(forge));
  renameSync(temp, wire);
  appendFileSync(join(root, 'phase6-writes.jsonl'), JSON.stringify(argv) + '\n');
};
const login = 'fixture-writer';
const repository = 'https://github.com/example/phase6-fixture';
const option = name => argv.find(arg => arg.startsWith(`${name}=`))?.slice(name.length + 1)
  ?? (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const view = number => prs[number];
const selected = target && view(Number(target.split('/').at(-1)));
let result;
if (group === 'pr' && action === 'create' && argv.includes('--draft')) {
  const headRefName = git('symbolic-ref', '--short', 'HEAD');
  const number = ({ 'phase6-a1': 1, 'phase6-a2': 2, 'phase6-b1': 3, 'phase6-revert': 4 })[headRefName];
  assert(number && !view(number), `Unexpected draft branch ${headRefName}`);
  prs[number] = { url: `${repository}/pull/${number}`, state: 'OPEN', isDraft: true, headRefName,
    isCrossRepository: false, author: { login }, headRefOid: git('rev-parse', 'HEAD'), createdAt: at(), updatedAt: at(),
    mergeable: 'UNKNOWN', reviews: { nodes: [] }, reviewThreads: { nodes: [] } };
  save();
  console.log(prs[number].url);
  process.exit(0);
}
if (group === 'pr' && action === 'view' && selected) result = selected;
if (group === 'pr' && action === 'list') result = Object.values(prs).filter(pr => pr.headRefName === option('--head'));
if (group === 'pr' && action === 'merge' && selected) {
  assert.equal(selected.state, 'OPEN');
  assert.equal(selected.reviewDecision, 'APPROVED');
  assert.equal(selected.isDraft, false);
  git('switch', '--detach', forge.main);
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false',
    'merge', '--no-ff', '--no-edit', selected.headRefOid);
  forge.main = git('rev-parse', 'HEAD');
  Object.assign(selected, { state: 'MERGED', mergeCommit: { oid: forge.main }, mergedAt: at(), updatedAt: at() });
  save();
  result = 'merged';
}
if (group === 'pr' && action === 'edit' && selected === view(1) && argv.includes('--add-reviewer')) {
  assert.equal(option('--add-reviewer'), 'fixture-reviewer');
  save();
  result = 'rereview requested';
}
if (text === 'api --hostname github.com user') result = { login };
if (text.includes('pulls/comments/123') && !text.includes('POST')) {
  result = { pull_request_url: 'https://api.github.com/repos/example/phase6-fixture/pulls/1' };
}
if (text.includes('query=query($thread:ID!)')) result = { data: { node: { pullRequest: { url: view(1).url } } } };
if (text.includes('comments/123/replies')) {
  save();
  result = { id: 124 };
}
if (text.includes('query=mutation') && text.includes('resolveReviewThread')) {
  view(1).reviewThreads.nodes[0].isResolved = true;
  save();
  result = { data: {} };
}
if (group === 'api' && action === 'graphql' && text.includes('pullRequest(number:')) {
  const repository = Object.fromEntries([...text.matchAll(/p(\d+): pullRequest\(number:\s*(\d+)\)/g)]
    .map(([, alias, number]) => [`p${alias}`, view(number)]));
  result = { data: { viewer: { login }, repository } };
}
if (text.includes('/deployments?')) result = deployments.map(({ status, ...row }) => row);
const deploy = /\/deployments\/(\d+)\/statuses/.exec(text)?.[1];
if (deploy) result = [deployments.find(row => row.id === Number(deploy)).status];
assert.notEqual(result, undefined, `Unexpected fixture forge call: ${text}`);
if (argv.includes('--include')) process.stdout.write('HTTP/2.0 200 OK\r\nX-RateLimit-Remaining: 400\r\n\r\n');
console.log(JSON.stringify(result));
