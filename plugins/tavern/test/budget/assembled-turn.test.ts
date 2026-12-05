import { expect, it } from "vitest";
import { measureFirstTurn } from "../../scripts/assembled-turn.ts";
import { settingsPointer } from "../../src/server/agents.ts";

function entries(...rows: unknown[]) {
  return [{ type: "session", version: 3 }, ...rows].map((row) => JSON.stringify(row));
}

const tool = (name: string) => ({ name, description: "é", parameters: { type: "object" } });
const system = (id: string, parentId: string | null, fields: object) => ({
  type: "message", id, parentId, message: { role: "system", content: "", ...fields },
});
const user = (id: string, parentId: string, content: unknown, timestamp = "2026-01-01T00:00:00Z") => ({
  type: "message", id, parentId, timestamp, message: { role: "user", content },
});

it("measures the first user turn's system prompt, tool declarations and text in UTF-8", async () => {
  const tools = [tool("journal"), tool("other")];
  const counts = await measureFirstTurn(entries(
    system("s1", null, { content: "é", sections: { rules: "abc" }, toolsAdded: tools }),
    user("u1", "s1", [{ type: "text", text: "é" }, { type: "text", text: "go" }]),
    user("u2", "u1", "not the first message"),
  ));
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  expect(counts).toEqual({
    systemBytes: 7, toolBytes: bytes(tools), tavernToolBytes: bytes([tools[0]]), userTextBytes: 5,
  });
});

it("uses the selected turn's ancestry and compaction snapshot, not other branches or superseded sections", async () => {
  const retained = tool("tavern_ledger");
  const initial = system("s1", null, { sections: { rules: "superseded" } });
  const snapshot = { role: "system", content: "", sections: { rules: "abc", notes: "old" }, toolsAdded: [tool("old"), retained] };
  const counts = await measureFirstTurn(entries(
    initial,
    user("u1", "s1", "old turn"),
    system("abandoned", "u1", { sections: { rules: "wrong branch" } }),
    { type: "compaction", id: "c1", parentId: "u1", systemMessage: snapshot },
    system("s2", "c1", { sections: { notes: null, rules: "é" }, toolsRemoved: [{ name: "old" }] }),
    user("u2", "s2", "new", "2026-01-02T00:00:00Z"),
  ), Date.parse("2026-01-02T00:00:00Z"));
  expect(counts).toEqual({
    systemBytes: 2, toolBytes: Buffer.byteLength(JSON.stringify([retained])),
    tavernToolBytes: Buffer.byteLength(JSON.stringify([retained])), userTextBytes: 3,
  });
});

it("separates the 0.5 Tavern instructions and advertised skill entries from the host prompt", async () => {
  const instructions = "Tavern quest qst_fixture. Read lab_ledger before acting.\n\nRésumé.\n\n"
    + settingsPointer + "\nUse lab_journal as this thread's checklist for multi-step work or delegation. Read the journal skill for fields.";
  const skill = "  <skill>\n    <name>keeper</name>\n    <location>/fixture/skills/keeper/SKILL.md</location>\n  </skill>";
  const settings = "  <skill>\n    <name>tavern-settings</name>\n    <location>/fixture/skills/tavern-settings/SKILL.md</location>\n  </skill>";
  const counts = await measureFirstTurn(entries(
    system("s", null, { sections: { addendum: `Other plugin.\n\n${instructions}\n\nMore host rules.`,
      skills: `<available_skills>\n${skill}\n${settings}\n  <skill>\n    <name>elsewhere</name>\n  </skill>\n</available_skills>` } }),
    user("u", "s", "The task"),
  ));
  expect(counts.tavernSystemBytes).toBe(Buffer.byteLength(instructions) + Buffer.byteLength(skill) + Buffer.byteLength(settings));
  expect(counts.systemBytes).toBeGreaterThan(counts.tavernSystemBytes!);
});

it("refuses incomplete or malformed input without leaking a log line", async () => {
  await expect(measureFirstTurn(entries(user("u1", "missing", "secret")))).rejects.toThrow(/missing Pi session parent/);
  await expect(measureFirstTurn([...entries(), "secret"])).rejects.toThrow(/^Invalid Pi session JSON on line 2$/);
  await expect(measureFirstTurn(entries(system("s", null, {})))).rejects.toThrow(/No matching user message/);
});
