import type { QuestKind } from "./quest.ts";

const divisions = ["pale", "fess", "bend", "sinister", "quarterly", "saltire"] as const;
const colours = ["teal", "plum", "rust", "sable"] as const;
const metals = ["argent", "or"] as const;
const charges = ["mullet", "cross", "crescent", "heart", "roundels", "plain"] as const;

export type Crest = {
  division: typeof divisions[number] | "chevron" | "embattled";
  colour: typeof colours[number];
  metal: typeof metals[number];
  charge: typeof charges[number] | "flame";
};

export function crestFor(questId: string, kind: QuestKind): Crest {
  if (kind === "home") return { division: "chevron", colour: "teal", metal: "or", charge: "flame" };
  let hash = 0x811c9dc5;
  for (const character of questId) hash = Math.imul(hash ^ character.codePointAt(0)!, 0x01000193);
  let index = hash >>> 0;
  if (kind === "outpost") return { division: "embattled", colour: colours[index % colours.length], metal: "argent", charge: "plain" };
  const division = divisions[index % divisions.length];
  index = Math.floor(index / divisions.length);
  const colour = colours[index % colours.length];
  index = Math.floor(index / colours.length);
  const metal = metals[index % metals.length];
  return { division, colour, metal, charge: charges[Math.floor(index / metals.length) % charges.length] };
}
