import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { rm } from "node:fs/promises";
import { promisify } from "node:util";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export function registerPlacementProbe(bb: BbPluginApi, projectId: string) {
  const root = dirname(bb.server.experimental_dataDir);
  const checkoutPath = (key: string) => join(root, "placement-clones", encodeURIComponent(key));
  const git = promisify(execFile);
  bb.experimental_environments.register({
    id: "fixture-placement", displayName: "Placement fixture", description: "Clone only the scratch project", icon: "GitBranch",
    requires: { projectCheckout: true }, policy: { retireGraceMs: 0 },
    inputs: z.strictObject({ branch: z.string().startsWith("tavern/"), from: z.string().startsWith("tavern/").optional() }),
    async create({ project, projectCheckout, pathKey, inputs, experimental_claimPath }) {
      const path = checkoutPath(pathKey);
      if (project.id !== projectId || !projectCheckout.path.startsWith(root + "/") || !(await experimental_claimPath(path))) {
        return { status: "failed", message: "Not a scratch placement checkout." };
      }
      await git("git", ["clone", "--quiet", "--branch", inputs.from ?? "trunk", "--", projectCheckout.path, path]);
      await git("git", ["switch", "--quiet", "-c", inputs.branch], { cwd: path });
      return { status: "created", path, ownsPath: true };
    },
    async remove({ pathKey }) {
      await rm(checkoutPath(pathKey), { force: true, recursive: true });
      return { status: "removed" };
    },
  });
}
