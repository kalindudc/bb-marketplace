import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { z } from "zod";
import type { QuestId } from "../core/ids.ts";
import { KEEPER_NOTE_OWNER, isWorkingState, noteKey, noteKind, noteTitle, noteUrl, type NewNote, type NoteAuthor } from "../core/notes.ts";
import { questSlug } from "../core/quest-name.ts";
import type { Settings } from "../core/settings.ts";
import { withinBytes } from "../core/text.ts";
import { requireBytes } from "./limit-settings.ts";
import type { Database } from "../store/db.ts";
import { getNote, listNotes, noteMetadataOf, putNote, type NoteRecord } from "../store/notes.ts";
import { questProject, readQuest } from "../store/quests.ts";
import { readSlot } from "../store/slots.ts";
import { resolveThreadIdentity } from "./identity.ts";
import { checkNoteIndex, readNoteFile, writeNoteFile, writeNoteIndex } from "./note-files.ts";
import type { NotesCommand } from "./settings/notes-command.ts";

const saved = z.object({ v: z.literal(1), externalId: z.string().min(1), url: noteUrl.optional() });
const loaded = z.object({ v: z.literal(1), text: z.string() });
const result = z.object({ title: noteTitle, snippet: z.string(), externalId: z.string().optional(),
  url: noteUrl.optional(), quest: z.string().optional(), owner: z.string().optional(), key: z.string().optional() });
const found = z.object({ v: z.literal(1), results: z.array(result) });
type NoteResult = z.output<typeof result>;
type Target = { id: QuestId; name: string; projectId: string | null; projectPath: string | null };

export class NoteRefusal extends Error {}
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

export function createNotes(bb: BbPluginApi, db: Database, dataDir: string, settings: () => Readonly<Settings>,
  command: NotesCommand, changed: (questId: QuestId) => void, now = Date.now,
) {
  const active = new Map<string, Promise<unknown>>();
  const workerName = db.prepare<[string], string>("SELECT name FROM workers WHERE thread_id = ?").pluck();
  const otherWorkerNames = db.prepare<[QuestId, string], string>("SELECT name FROM workers WHERE quest_id = ? AND thread_id <> ?").pluck();

  function withinNote<T>(questId: QuestId, owner: string, key: string, work: () => Promise<T>) {
    const id = JSON.stringify([questId, owner, key]);
    const next = (active.get(id) ?? Promise.resolve()).then(work, work);
    active.set(id, next);
    return next.finally(() => { if (active.get(id) === next) active.delete(id); });
  }

  function member(threadId: string) {
    const identity = resolveThreadIdentity(db, threadId);
    if (!identity || identity.job === "descendant" || identity.state === "fenced") throw new NoteRefusal("Only current Tavern members can use member notes.");
    const name = identity.job === "keeper" ? identity.name : workerName.get(threadId)!;
    const owner = identity.job === "keeper" ? KEEPER_NOTE_OWNER : name;
    return { questId: identity.questId, owner, home: identity.questKind === "home" && identity.job === "keeper",
      author: { threadId, role: identity.job, name } };
  }

  function quest(questId: QuestId) {
    const row = readQuest(db, questId);
    if (!row) throw new NoteRefusal("Quest not found.");
    return row;
  }

  async function target(questId: QuestId) {
    const row = quest(questId);
    const projectId = questProject(db, questId) ?? null;
    const project = projectId ? (await bb.sdk.projects.list()).find(item => item.id === projectId) : undefined;
    const projectPath = (project?.sources.find(source => source.isDefault) ?? project?.sources[0])?.path ?? null;
    return { target: { id: questId, name: row.name, projectId, projectPath }, shortName: row.shortName, kind: row.kind,
      projectSlug: project ? questSlug(project.name) : projectId ? questSlug(projectId) : "unassigned" };
  }

  async function invoke<T extends z.ZodType>(op: "save" | "read" | "search", path: string, schema: T, quest: Target, author: NoteAuthor,
    owner: string, fields: NewNote & { externalId?: string; query?: string; limit?: number }, signal?: AbortSignal): Promise<z.output<T>> {
    const output = await command.run(path, settings, JSON.stringify({ v: 1, op, quest, author, owner, ...fields }), op, signal);
    const line = output.trimEnd().split(/\r?\n/).at(-1) ?? "";
    try { return schema.parse(JSON.parse(line)); }
    catch { throw new NoteRefusal(`Notes command returned an invalid ${op} response.`); }
  }

  function index(row: NoteRecord) {
    writeNoteIndex(dirname(row.path), row.questId, listNotes(db, row.questId));
  }

  async function sync(row: NoteRecord, text: string, signal?: AbortSignal, known?: Target) {
    const path = settings().notesCommand;
    if (!path) return { ...noteMetadataOf(row), source: "local" as const };
    let response: z.output<typeof saved>;
    try {
      const { target: destination } = known ? { target: known } : await target(row.questId);
      const { authorThread: threadId, authorRole: role, authorName: name, owner, key, title, kind } = row;
      response = await invoke("save", path, saved, destination, { threadId, role, name }, owner,
        { key, title, kind, text, ...(row.command === path && row.externalId && { externalId: row.externalId }) }, signal);
    } catch (error) {
      return { ...noteMetadataOf(row), source: "local" as const, warning: `saved locally; your notes command failed: ${reason(error)}` };
    }
    const synced = { ...row, command: path, externalId: response.externalId, url: response.url ?? null, localOnly: 0 };
    putNote(db, synced);
    changed(row.questId);
    try {
      writeNoteFile(synced, text, true);
      index(synced);
    } catch (error) {
      return { ...noteMetadataOf(synced), source: "command" as const, warning: `Note synced, but its local metadata could not be refreshed: ${reason(error)}` };
    }
    return { ...noteMetadataOf(synced), source: "command" as const };
  }

  async function save(questId: QuestId, owner: string, note: NewNote, author: () => NoteAuthor, signal?: AbortSignal) {
    return withinNote(questId, owner, note.key, async () => {
      const current = settings();
      const key = noteKey.parse(note.key), title = noteTitle.parse(note.title), kind = noteKind.parse(note.kind);
      if (key.length > current.noteKeyLength) throw new NoteRefusal(`A note key may contain at most ${current.noteKeyLength} characters.`);
      if (isWorkingState(key) && kind !== "status" && kind !== "scratch") throw new NoteRefusal("Use status or scratch for working-state notes.");
      const bytes = Buffer.byteLength(note.text);
      if (bytes + Buffer.byteLength(title) > current.noteBytes) throw new NoteRefusal(`Note title and text may contain at most ${current.noteBytes.toLocaleString("en-US")} bytes.`);
      const location = await target(questId).catch(error => {
        bb.log.warn(`Tavern could not resolve the project for notes on ${questId}: ${reason(error)}`);
        const { name, shortName, kind } = quest(questId);
        const projectId = questProject(db, questId) ?? null;
        return { target: { id: questId, name, projectId, projectPath: null }, shortName, kind,
          projectSlug: projectId ? questSlug(projectId) : "unassigned" };
      });
      signal?.throwIfAborted();
      const { threadId, role, name } = author();
      const previous = getNote(db, questId, owner, key);
      const existing = noteDirectory.get(questId);
      const folder = current.notesFolder || join(realpathSync(dirname(dirname(dataDir))), "plugins", basename(dataDir), "notes");
      if (!existing && (!isAbsolute(folder) || /[\r\n\0]/.test(folder))) throw new NoteRefusal("Use an absolute path for the Notes folder.");
      const dir = existing ? dirname(existing) : location.kind === "home" ? join(normalize(folder), "home", questId)
        : join(normalize(folder), location.projectSlug, `${questId}-${questSlug(location.shortName)}`);
      const filename = `${encodeURIComponent(owner).replace(/-/g, "%2D")}-${key}.md`;
      const row: NoteRecord = { questId, owner, key, title, kind, path: previous?.path ?? join(dir, filename),
        authorThread: threadId, authorRole: role, authorName: name, bytes, updated: now(), localOnly: 1,
        command: previous?.command ?? null, externalId: previous?.externalId ?? null, url: previous?.url ?? null };
      checkNoteIndex(dir, questId);
      try { writeNoteFile(row, note.text, !!previous); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENAMETOOLONG") throw new NoteRefusal("The notes path is too long for this filesystem. Use a shorter key or Notes folder.");
        throw error;
      }
      putNote(db, row);
      changed(questId);
      index(row);
      return sync(row, note.text, signal, location.target);
    });
  }

  const noteDirectory = db.prepare<[QuestId], string>("SELECT path FROM member_notes WHERE quest_id = ? LIMIT 1").pluck();
  const find = (questId: QuestId, owner: string, key: string) => {
    const row = getNote(db, questId, owner, key);
    if (!row || isWorkingState(row.key)) throw new NoteRefusal("Note not found.");
    return row;
  };

  async function load(row: NoteRecord, author?: NoteAuthor, signal?: AbortSignal) {
    const path = settings().notesCommand;
    if (!row.localOnly && row.externalId && path && path === row.command) {
      try {
        const { target: destination } = await target(row.questId);
        const { text } = await invoke("read", path, loaded, destination,
          author ?? { threadId: row.authorThread, role: row.authorRole, name: row.authorName }, row.owner,
          { key: row.key, title: row.title, kind: row.kind, text: "", externalId: row.externalId }, signal);
        return { text, source: "command" as const };
      } catch (error) {
        return { text: readNoteFile(row), source: "local" as const, warning: `read locally; your notes command failed: ${reason(error)}` };
      }
    }
    return { text: readNoteFile(row), source: "local" as const };
  }

  function localSearch(questId: QuestId, query: string, limit: number, outputBytes: number) {
    const results: NoteResult[] = [];
    let bytes = 0, skipped = 0;
    for (const row of listNotes(db, questId)) {
      if (results.length >= limit || bytes >= outputBytes) break;
      let text: string;
      try { text = readNoteFile(row); }
      catch { skipped++; continue; }
      const matching = text.split(/\r?\n/).find(line => line.toLowerCase().includes(query));
      if (matching === undefined && ![row.title, row.owner, row.key, row.kind].some(value => value.toLowerCase().includes(query))) continue;
      const item = { title: row.title, key: row.key, owner: row.owner, quest: questId,
        ...(row.externalId && { externalId: row.externalId }), ...(!row.localOnly && row.url && { url: row.url }), snippet: "" };
      const base = Buffer.byteLength(JSON.stringify(item));
      if (base > outputBytes - bytes) continue;
      item.snippet = withinBytes(matching ?? text.split(/\r?\n/, 1)[0], outputBytes - bytes - base);
      bytes += Buffer.byteLength(JSON.stringify(item));
      if (bytes <= outputBytes) results.push(item);
    }
    const warning = skipped ? `Skipped ${skipped} local ${skipped === 1 ? "note" : "notes"} that could not be read.` : undefined;
    return { results, ...(warning && { warning }) };
  }

  return {
    list: (questId: QuestId) => {
      quest(questId);
      return { notes: listNotes(db, questId).filter(row => !isWorkingState(row.key)).map(noteMetadataOf), canResend: !!settings().notesCommand };
    },
    read: (questId: QuestId, owner: string, key: string) => load(find(questId, owner, key)),
    async resend(questId: QuestId, owner: string, key: string) {
      return withinNote(questId, owner, key, async () => {
        const row = find(questId, owner, key);
        if (!row.localOnly) throw new NoteRefusal("This note is already synced.");
        if (!settings().notesCommand) throw new NoteRefusal("Set a Notes command before re-sending.");
        return sync(row, readNoteFile(row));
      });
    },
    saveClose(questId: QuestId, text: string) {
      if (!settings().saveCloseSummaryAsNote) return;
      return save(questId, KEEPER_NOTE_OWNER, { key: "close", title: "Close summary", kind: "status", text }, () => {
        const slot = readSlot(db, questId)!;
        return { threadId: slot.threadId, role: "keeper", name: slot.name };
      });
    },
    saveFor(threadId: string, note: NewNote, signal?: AbortSignal) {
      const { questId, owner } = member(threadId);
      return save(questId, owner, note, () => {
        const current = member(threadId);
        if (current.questId !== questId || current.owner !== owner || quest(questId).state !== "open")
          throw new NoteRefusal("Only current Tavern members can write notes on an open quest.");
        if (current.author.role !== "keeper") {
          const lower = owner.toLowerCase();
          if (lower === KEEPER_NOTE_OWNER) throw new NoteRefusal("This worker name is reserved for the Keeper's notes.");
          if (otherWorkerNames.all(questId, threadId).some(name => name.toLowerCase() === lower))
            throw new NoteRefusal("Use a unique worker name to write member notes. This name was shared by multiple workers in the quest.");
        }
        return current.author;
      }, signal);
    },
    readFor(threadId: string, key: string, owner?: string, targetQuest?: QuestId, signal?: AbortSignal) {
      const scope = member(threadId);
      const questId = targetQuest ?? scope.questId;
      if (questId !== scope.questId && !scope.home) throw new NoteRefusal("Read notes from your own quest.");
      const own = owner ?? (questId === scope.questId ? scope.owner : KEEPER_NOTE_OWNER);
      const direct = getNote(db, questId, own, key);
      if (direct) return load(direct, scope.author, signal);
      if (owner) throw new NoteRefusal("Note not found.");
      const matches = listNotes(db, questId).filter(row => row.key === key);
      if (matches.length !== 1) throw new NoteRefusal(matches.length ? "Several notes use this key. Specify the owner." : "Note not found.");
      return load(matches[0], scope.author, signal);
    },
    async searchFor(threadId: string, query: string, signal?: AbortSignal) {
      const { questId, owner, author } = member(threadId);
      const { notesCommand: path, noteSearchResults: limit, noteBytes, notesCommandOutputBytes: outputBytes } = settings();
      requireBytes("Note search query", query, noteBytes);
      const local = () => localSearch(questId, query.toLowerCase(), limit, outputBytes);
      if (path) {
        let response: z.output<typeof found>;
        try {
          const { target: destination } = await target(questId);
          response = await invoke("search", path, found, destination, author, owner,
            { key: "", title: "", kind: "scratch", text: "", query, limit }, signal);
        } catch (error) {
          const { results, warning } = local();
          return { results, source: "local", warning: [`searched locally; your notes command failed: ${reason(error)}`, warning].filter(Boolean).join(" ") };
        }
        const { results, ...notice } = local();
        const ids = new Set(results.map(hit => hit.externalId).filter(Boolean));
        const wider = response.results.filter(hit => !hit.externalId || !ids.has(hit.externalId));
        return { results: [...results, ...wider.slice(0, limit - results.length)], ...notice, source: "command" };
      }
      return { ...local(), source: "local" };
    },
  };
}

export type Notes = ReturnType<typeof createNotes>;
