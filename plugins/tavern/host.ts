import { fileURLToPath } from "node:url";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { checkCheckout, checkoutInfo, makerHistory } from "./src/host/check-checkout.ts";
import { guardHost } from "./src/host/guard-contract.ts";
import { ensureGuardInstalled } from "./src/host/guard-install.ts";
import { TAVERN, TAVERN_LAB } from "./src/plugin-id.ts";

export { default as tavernGuard } from "./adapters/pi/extension.ts";

export default experimental_defineHostEntry({
  contract: guardHost,
  handlers: {
    checkoutInfo: ({ path, checkedCommit }) => checkoutInfo(path, checkedCommit),
    checkCheckout: ({ path, commit }) => checkCheckout(path, commit),
    makerHistory: ({ path, commit, checkerPath, tree }, { signal }) => makerHistory(path, commit, checkerPath, tree, signal),
    installGuard: (id) => {
      ensureGuardInstalled(id === TAVERN_LAB.pluginId ? TAVERN_LAB : TAVERN, fileURLToPath(import.meta.url));
      return null;
    },
  },
});
