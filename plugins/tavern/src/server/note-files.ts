import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { NoteRecord } from "../store/notes.ts";

function stat(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function directory(path: string, create: boolean): void {
  const parent = dirname(path);
  if (parent !== path) directory(parent, create);
  if (!stat(path) && create) mkdirSync(path, { mode: 0o700 });
  if (!stat(path)?.isDirectory()) throw new Error("Notes folder must be a directory without symlinks.");
}

function write(path: string, body: string, replace: boolean) {
  directory(dirname(path), true);
  const existing = stat(path);
  if (existing && !existing.isFile()) throw new Error("Use a regular note file, not a symlink.");
  if (existing && !replace) throw new Error("A file already exists at this note path.");
  const temp = join(dirname(path), `.${randomUUID()}.tmp`);
  writeFileSync(temp, body, { flag: "wx", mode: 0o600 });
  try {
    if (replace) renameSync(temp, path);
    else linkSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

export function writeNoteFile(row: NoteRecord, text: string, replace: boolean) {
  const header = { title: row.title, kind: row.kind, quest: row.questId, owner: row.owner,
    authorThread: row.authorThread, updated: new Date(row.updated).toISOString(),
    ...(row.externalId && { externalId: row.externalId }) };
  write(row.path, `---\n${Object.entries(header).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join("\n")}\n---\n${text}`, replace);
}

function read(path: string) {
  directory(dirname(path), false);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error("Notes must be regular files.");
    return readFileSync(fd, "utf8");
  } finally { closeSync(fd); }
}

export function readNoteFile(row: NoteRecord) {
  const body = read(row.path);
  const end = body.indexOf("\n---\n", 4);
  if (!body.startsWith("---\n") || end === -1) throw new Error("The local note is missing its Markdown header.");
  return body.slice(end + "\n---\n".length);
}

const indexHeader = (questId: string) => `# Member notes\n<!-- Tavern quest: ${questId} -->\n`;

export function checkNoteIndex(dir: string, questId: string) {
  directory(dir, true);
  const path = join(dir, "index.md");
  if (!stat(path)) return false;
  if (!read(path).startsWith(indexHeader(questId))) throw new Error("The existing index belongs to another notes folder or application.");
  return true;
}

export function writeNoteIndex(path: string, questId: string, rows: readonly NoteRecord[]) {
  const line = ({ title, path: file, kind, owner, localOnly }: NoteRecord) => {
    const label = title.replace(/[\\[\]]/g, "\\$&");
    return `- [${label}](${encodeURIComponent(basename(file))}) · ${kind} · ${owner} · ${localOnly ? "Local only" : "Synced"}`;
  };
  const replace = checkNoteIndex(path, questId);
  write(join(path, "index.md"), [indexHeader(questId), ...rows.map(line), ""].join("\n"), replace);
}
