export const NAME_POOLS = {
  keeper: ["Wren", "Moss", "Ada"],
  ranger: ["Otto", "Lark", "Fern"],
  smith: ["Juno", "Bram"],
  warden: ["Vex", "Rook"],
  wanderer: ["Pip", "Tam"],
} as const;

export function nextName(job: keyof typeof NAME_POOLS, used: Iterable<string>): string {
  const taken = new Set(used);
  for (let round = 1; ; round++) {
    for (const base of NAME_POOLS[job]) {
      const name = round === 1 ? base : `${base} ${round}`;
      if (!taken.has(name)) return name;
    }
  }
}
