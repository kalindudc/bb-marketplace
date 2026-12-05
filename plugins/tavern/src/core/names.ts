export const KEEPER_NAMES = [
  "Alder", "Basalt", "Beech", "Birch", "Bluff", "Bracken", "Canopy", "Cirrus",
  "Copse", "Cove", "Fen", "Fjord", "Flume", "Glade", "Grove", "Hearth",
  "Knoll", "Larch", "Lichen", "Loam", "Marsh", "Moraine", "Moss", "Pine",
  "Plover", "Pumice", "Quartz", "Ridge", "Sedge", "Shale", "Shoal", "Slate",
  "Spruce", "Tarn", "Thicket", "Thistle",
] as const;

export const WORKER_NAMES = [
  "Acorn", "Alfalfa", "Anther", "Arroyo", "Atoll", "Auger", "Auklet", "Avocet",
  "Barbet", "Basin", "Bedstraw", "Betony", "Bittern", "Bobbin", "Bobolink", "Bramble",
  "Burdock", "Burl", "Cairn", "Caraway", "Catkin", "Cattail", "Chickpea", "Chicory",
  "Cleat", "Cobble", "Comfrey", "Crag", "Creek", "Cress", "Cumin", "Diorite",
  "Dogwood", "Dovetail", "Dunlin", "Eider", "Esker", "Estuary", "Feldspar", "Fennel",
  "Ferrule", "Finch", "Flax", "Freshet", "Frond", "Gadwall", "Gannet", "Gorse",
  "Gourd", "Grackle", "Grebe", "Heron", "Junco", "Kelp", "Kettle", "Lagoon",
  "Lantern", "Lapwing", "Lathe", "Lentil", "Linnet", "Longspur", "Magpie", "Marjoram",
  "Meander", "Millet", "Mortise", "Nuthatch", "Nutmeg", "Oakmoss", "Oat", "Paprika",
  "Parsnip", "Pebble", "Pecan", "Petal", "Petrel", "Pinecone", "Pochard", "Quill",
  "Quince", "Raffia", "Redstart", "Rhizome", "Rill", "Rivet", "Rook", "Runnel",
  "Samphire", "Sapling", "Scree", "Selvage", "Siskin", "Sorrel", "Sparrow", "Spelt",
  "Spindle", "Spool", "Sumac", "Tamarind", "Tanager", "Teasel", "Tendril", "Thimble",
  "Thrush", "Tiller", "Topiary", "Towhee", "Treadle", "Trefoil", "Twill", "Upland",
  "Vireo", "Walnut", "Waxwing", "Weft", "Wicker", "Wigeon", "Yarrow", "Zeolite",
] as const;

type Draw = () => number;
export type KeeperNameUse = { name: string; questId: string; retiredAt: number | null };

function draw(names: readonly string[], random: Draw): string {
  return names[Math.floor(random() * names.length)];
}

function numberedName(pool: readonly string[], used: ReadonlySet<string>): string {
  for (let round = 2; ; round++) {
    for (const base of pool) {
      const name = `${base} ${round}`;
      if (!used.has(name.toLowerCase())) return name;
    }
  }
}

export function pickKeeperName(uses: Iterable<KeeperNameUse>, questId: string | null, random: Draw = Math.random, previousName?: string): string {
  const used = new Set<string>();
  const reserved = new Set<string>();
  const retired = new Map<string, number>();
  for (const use of uses) {
    const name = use.name.toLowerCase();
    used.add(name);
    if (use.retiredAt === null || use.questId === questId) reserved.add(name);
    else retired.set(name, Math.max(use.retiredAt, retired.get(name) ?? -Infinity));
  }
  const fresh = KEEPER_NAMES.filter(name => !used.has(name.toLowerCase()));
  if (fresh.length) return draw(fresh, random);

  let oldest = Infinity;
  const eligible: string[] = [];
  for (const name of KEEPER_NAMES) {
    const key = name.toLowerCase();
    const lastRetired = retired.get(key);
    if (reserved.has(key) || lastRetired === undefined || lastRetired > oldest) continue;
    if (lastRetired < oldest) eligible.length = 0;
    oldest = lastRetired;
    eligible.push(name);
  }
  const previousBase = previousName?.toLowerCase().replace(/ \d+$/, "");
  return eligible.length ? draw(eligible, random) : numberedName(KEEPER_NAMES.filter(name => name.toLowerCase() !== previousBase), used);
}

export function pickWorkerName(uses: Iterable<string>, random: Draw = Math.random): string {
  const used = new Set(Array.from(uses, name => name.toLowerCase()));
  const fresh = WORKER_NAMES.filter(name => !used.has(name.toLowerCase()));
  return fresh.length ? draw(fresh, random) : numberedName(WORKER_NAMES, used);
}
