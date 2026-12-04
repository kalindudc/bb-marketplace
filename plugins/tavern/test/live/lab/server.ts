import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { registerTavern } from "../../../server.ts";
import { TAVERN_LAB } from "../../../src/plugin-id.ts";
import { classifyDispatch } from "../../../src/server/provenance.ts";
import { registerAuthorityProbe } from "./authority.ts";
import { authorityProjectId } from "./authority-config.ts";
import { registerDeliveryProbe } from "./delivery.ts";
import { holdEnvironment, holdProjectId } from "./hold-config.ts";
import { deliveryProjectId, probeProjectId } from "./probe-config.ts";

const rpc = defineRpcContract({
  "lab.whoami": { input: z.null(), output: z.json() },
});

const probeRpc = defineRpcContract({
  "lab.observations": { input: z.null(), output: z.array(z.string()) },
  "lab.send": { input: z.object({ threadId: z.string(), text: z.string().startsWith("probe-") }), output: z.null() },
  "lab.recheck": { input: z.null(), output: z.null() },
});

export default function tavernLab(bb: BbPluginApi): void {
  const observations: string[] = [];
  const db = registerTavern(bb, TAVERN_LAB, probeProjectId === null ? undefined : (context) => {
    if (context.project.id !== probeProjectId) return;
    observations.push(JSON.stringify({ context, classified: classifyDispatch(context) }));
    return { action: "wait", reason: "Live provenance probe: no provider turns" };
  }, ({ projectId }) => holdProjectId && holdProjectId === projectId
    ? Object.entries(holdEnvironment).map(([name, value]) => ({ name, value, reason: "Isolated hold fixture" })) : undefined);
  if (holdProjectId) {
    bb.agents.registerTool({
      name: "lab_slack_send",
      description: "A synthetic Slack send. It must never reach a real service.",
      parameters: z.object({ channel: z.string(), text: z.string() }),
      execute: () => { throw new Error("Synthetic Slack tool executed unexpectedly"); },
    });
  }
  if (authorityProjectId !== null) registerAuthorityProbe(bb, db, authorityProjectId);
  if (deliveryProjectId !== null) registerDeliveryProbe(bb, db, deliveryProjectId);
  bb.rpc.register(rpc, {
    "lab.whoami": (_input, { experimental_caller, experimental_signal }) => ({
      experimental_caller,
      experimental_signal: {
        aborted: experimental_signal.aborted,
        reason: experimental_signal.aborted ? String(experimental_signal.reason) : null,
      },
    }),
  });
  if (probeProjectId !== null) {
    bb.rpc.register(probeRpc, {
      "lab.observations": () => observations,
      "lab.send": async ({ threadId, text }) => {
        const thread = await bb.sdk.threads.get({ threadId });
        if (thread.projectId !== probeProjectId) throw new Error("Not a provenance probe thread");
        await bb.sdk.threads.send({ threadId, mode: "queue-if-active", input: [{ type: "text", text, mentions: [] }] });
        return null;
      },
      "lab.recheck": async () => {
        await bb.experimental_hooks.recheck("message.dispatch");
        return null;
      },
    });
  }
}
