import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { TAVERN, TAVERN_LAB } from "../src/plugin-id.ts";

interface Message {
  role: string;
  content: string | { type: string; text?: string }[];
  sections?: Record<string, string | null>;
  toolsAdded?: { name: string }[];
  toolsRemoved?: { name: string }[];
}

interface SessionEntry {
  type: string;
  id: string;
  parentId: string | null;
  timestamp: string;
  message?: Message;
  systemMessage?: Message;
}

type Parent = Pick<SessionEntry, "parentId" | "type"> & { system?: Message };

function contentText({ content }: Message): string {
  return typeof content === "string"
    ? content
    : content.filter(({ type }) => type === "text").map(({ text }) => text).join("\n");
}

export async function measureFirstTurn(lines: AsyncIterable<string> | Iterable<string>, notBefore = -Infinity) {
  const parents = new Map<string, Parent>();
  let lineNumber = 0;
  for await (const line of lines) {
    lineNumber++;
    if (!line.trim()) continue;
    let row: SessionEntry;
    try {
      row = JSON.parse(line);
    } catch {
      throw new Error(`Invalid Pi session JSON on line ${lineNumber}`);
    }
    if (row.type === "session") continue;
    const { type, id, parentId, message } = row;
    if (type === "message" && message?.role === "user" && (notBefore === -Infinity || Date.parse(row.timestamp) >= notBefore)) {
      const history: Message[] = [];
      // Pi replaces earlier system deltas with the snapshot at the last compaction on this branch.
      for (let key = parentId; key;) {
        const parent = parents.get(key);
        if (!parent) throw new Error("Cannot assemble a turn with a missing Pi session parent");
        if (parent.system) history.push(parent.system);
        if (parent.type === "compaction") break;
        key = parent.parentId;
      }
      if (!history.length) throw new Error("No system message for the selected user turn");
      const body: string[] = [];
      const sections = new Map<string, string>();
      const tools = new Map<string, { name: string }>();
      for (const system of history.reverse()) {
        body.push(contentText(system));
        for (const [name, value] of Object.entries(system.sections ?? {})) {
          if (value === null) sections.delete(name);
          else sections.set(name, value);
        }
        for (const { name } of system.toolsRemoved ?? []) tools.delete(name);
        for (const tool of system.toolsAdded ?? []) tools.set(tool.name, tool);
      }
      const declarations = [...tools.values()];
      const tavernTools = declarations.filter(({ name }) => [TAVERN, TAVERN_LAB].some(
        ({ journalTool, toolPrefix }) => name === journalTool || name.startsWith(toolPrefix),
      ));
      return {
        systemBytes: Buffer.byteLength([...body, ...sections.values()].filter(Boolean).join("\n\n")),
        toolBytes: Buffer.byteLength(JSON.stringify(declarations)),
        tavernToolBytes: Buffer.byteLength(JSON.stringify(tavernTools)),
        userTextBytes: Buffer.byteLength(contentText(message)),
      };
    }
    parents.set(id, {
      type, parentId,
      system: type === "compaction" ? row.systemMessage : message?.role === "system" ? message : undefined,
    });
  }
  throw new Error("No matching user message in the Pi session");
}

if (import.meta.main) {
  const [file, earliest, ...extra] = process.argv.slice(2);
  const notBefore = earliest === undefined ? -Infinity : Date.parse(earliest);
  if (!file || extra.length || Number.isNaN(notBefore)) {
    console.error("Usage: node scripts/assembled-turn.ts <pi-session.jsonl> [not-before ISO timestamp]");
    process.exitCode = 2;
  } else {
    const input = createReadStream(file);
    const lines = createInterface({ input, crlfDelay: Infinity });
    try {
      const { systemBytes, toolBytes, tavernToolBytes, userTextBytes } = await measureFirstTurn(lines, notBefore);
      console.log(`| Assembled system prompt | ${systemBytes} |
| All tool declarations | ${toolBytes} |
| Tavern and journal declarations (included above) | ${tavernToolBytes} |
| First user message text | ${userTextBytes} |
| Total, excluding transport framing | ${systemBytes + toolBytes + userTextBytes} |`);
    } catch {
      console.error("Could not measure the first turn from the supplied Pi session.");
      process.exitCode = 1;
    } finally {
      lines.close();
      input.destroy();
    }
  }
}
