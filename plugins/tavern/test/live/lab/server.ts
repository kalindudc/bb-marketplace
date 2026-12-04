import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { registerTavern } from "../../../server.ts";
import { TAVERN_LAB } from "../../../src/plugin-id.ts";

export default function tavernLab(bb: BbPluginApi): void {
  registerTavern(bb, TAVERN_LAB);
}
