import { it } from "vitest";
import { runDatabaseLoad } from "./database.load.ts";

it("keeps the three-week database under 50 MB including the WAL and SHM", () => runDatabaseLoad(undefined, true), 60_000);
