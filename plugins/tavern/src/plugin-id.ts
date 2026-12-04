export interface PluginIdentity {
  pluginId: "tavern" | "tavern-lab";
  toolPrefix: string;
  journalTool: string;
  cliName: string;
  piShimFolder: string;
  guardVariable: string;
}

export const TAVERN: PluginIdentity = {
  pluginId: "tavern",
  toolPrefix: "tavern_",
  journalTool: "journal",
  cliName: "tavern",
  piShimFolder: "tavern-guard",
  guardVariable: "TAVERN_SCOPE_FILE",
};

export const TAVERN_LAB: PluginIdentity = {
  pluginId: "tavern-lab",
  toolPrefix: "lab_",
  journalTool: "lab_journal",
  cliName: "tavern-lab",
  piShimFolder: "tavern-lab-guard",
  guardVariable: "TAVERN_LAB_GUARD",
};
