export const DEFAULT_PLAN_NOTES_BYTES = 2_048;
export const PLAN_SECTIONS = ["doneWhen", "deliverables", "rules", "notes"] as const;

type PlanItem = { id: string; text: string; title?: string };
export type Deliverable = PlanItem & { state: "claimed" | "seen" };
export type Plan = {
  doneWhen: PlanItem[];
  deliverables: Deliverable[];
  rules: PlanItem[];
  notes: PlanItem[];
  changeCount: number;
};
export type PlanChange = {
  basedOn: number;
  section: typeof PLAN_SECTIONS[number];
  id: string;
  text?: string;
  title?: string;
  remove?: boolean;
};

export function emptyPlan(): Plan {
  return { doneWhen: [], deliverables: [], rules: [], notes: [], changeCount: 0 };
}

export function changePlan(plan: Plan, { basedOn, section, id, text, title, remove }: PlanChange, notesBytes = DEFAULT_PLAN_NOTES_BYTES): Plan {
  if (basedOn !== plan.changeCount) {
    throw new Error(`The plan changed. Read the plan in the ledger and retry with basedOn: ${plan.changeCount}.`);
  }
  const body = text?.trim();
  if (remove ? text !== undefined : !body) throw new Error("Provide item text or set remove, not both.");
  const list = plan[section];
  const existing = list.find(({ id: item }) => item === id);
  if (remove && !existing) throw new Error(`Plan item ${id} not found in ${section}.`);
  const noteTitle = section === "notes" ? title ?? existing?.title : undefined;
  if (title && (section !== "notes" || remove)) throw new Error("A title is only for adding or editing a plan note.");
  if (existing?.text === body && existing?.title === noteTitle) return plan;

  const item = { id, text: body!, ...(noteTitle && { title: noteTitle }), ...(section === "deliverables" ? { state: "claimed" } : {}) };
  const next = remove ? list.filter((row) => row !== existing) : existing
    ? list.map((row) => row === existing ? item : row) : [...list, item];
  if (section === "notes" && !remove && next.reduce((size, note) => size + Buffer.byteLength(note.text), 0) > notesBytes) {
    throw new Error(`Plan notes may contain at most ${notesBytes.toLocaleString("en-US")} bytes. Shorten or remove a note first.`);
  }
  return { ...plan, [section]: next, changeCount: basedOn + 1 };
}
