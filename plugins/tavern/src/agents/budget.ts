const keeper = {
  typeInstructions: 2_000,
  safeChangeGuidance: 1_000,
  startSkill: 5_000,
  heldActReference: 2_000,
  journalSkill: 1_500,
  tools: 14_000,
  wake: 2_000,
  standing: 2_600,
} as const;

const worker = {
  typeInstructions: 450,
  jobInstructions: 330,
  startSkill: 1_400,
  journalSkill: 1_500,
  tools: 5_150,
  brief: 8_000,
  standing: 1_400,
} as const;

const roles = {
  questKeeper: keeper,
  homeKeeper: { ...keeper, homeInstructions: 1_500, homeReference: 2_000, handoff: 6_000 },
  ranger: worker,
  smith: worker,
  warden: { ...worker, tools: worker.tools + 500 },
  wanderer: worker,
  setup: { tools: 1_002 },
} as const;

export const AGENT_BUDGET = {
  roles,
  tools: {
    plan: 2_000,
    hire: 2_200,
    tell: 1_000,
    release: 800,
    ask: 1_800,
    grant: 1_000,
    close: 1_000,
    ledger: 800,
    start: 2_200,
    replace: 1_000,
    raven: 1_200,
    report: 1_200,
    journal: 1_000,
    wake: 700,
    work: 1_500,
    note: 750,
    status: 520,
  },
  settingsPointer: 199,
  setupPointer: 199,
  instructionFiles: {
    "src/agents/keeper.md": keeper.typeInstructions,
    "src/agents/home.md": roles.homeKeeper.homeInstructions,
    "src/agents/outpost.md": 600,
    "src/agents/safe-change.md": keeper.safeChangeGuidance,
    "src/agents/worker.md": worker.typeInstructions,
    "src/agents/ranger.md": worker.jobInstructions,
    "src/agents/smith.md": worker.jobInstructions,
    "src/agents/warden.md": worker.jobInstructions,
    "src/agents/wanderer.md": worker.jobInstructions,
    "skills/keeper/SKILL.md": keeper.startSkill,
    "skills/keeper/references/held-acts.md": keeper.heldActReference,
    "skills/keeper/references/home.md": roles.homeKeeper.homeReference,
    "skills/worker/SKILL.md": worker.startSkill,
    "skills/journal/SKILL.md": keeper.journalSkill,
    "skills/tavern-settings/SKILL.md": 1_500,
    "skills/tavern-setup/SKILL.md": 3_500,
  },
} as const;

export type AgentRole = keyof typeof AGENT_BUDGET.roles;
export type ToolId = keyof typeof AGENT_BUDGET.tools;

export function toolBytes({ name, description, parameters, instructions }: {
  name: string;
  description: string;
  parameters: unknown;
  instructions?: string;
}): number {
  return Buffer.byteLength(JSON.stringify({ name, description, parameters }))
    + Buffer.byteLength(instructions ?? "");
}

export function assertByteCeiling(label: string, bytes: number, ceiling: number): void {
  if (bytes > ceiling) {
    const over = bytes - ceiling;
    throw new Error(`${label} is ${over} byte${over === 1 ? "" : "s"} over its ${ceiling}-byte ceiling (${bytes} bytes)`);
  }
}
