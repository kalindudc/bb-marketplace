const directive = /::tavern-[\w-]+\{(?:[^"}]|"(?:\\.|[^"\\])*")*\}/g;
const uuid = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const internalId = new RegExp(
  "https?://[^\\s<>`]+|(?:\\bask\\s+)?`?\\b(" + uuid + ")\\b`?(?:[ \\t]+(?:v\\d+|version[ \\t]+\\d+)\\b)?" +
    "|`?\\b(qst_" + uuid + "|thr_[a-z0-9_]+)\\b`?",
  "gi",
);

export function formatChatText(raw: string, nameOf: (id: string) => string | undefined): string {
  return raw.replace(directive, "")
    .replace(internalId, (match, ask: string | undefined, entity: string | undefined) => {
      const id = ask ?? entity;
      const name = id && nameOf(id.toLowerCase());
      return name === undefined ? match : name.replace(directive, "");
    }).replace(/^[ \t]+$/gm, "").trim();
}
