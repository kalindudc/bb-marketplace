import { it } from "vitest";
import { runDatabaseLoad } from "./database.load.ts";

it("stores one busy day of quest and journal activity within the database budget", () => runDatabaseLoad(1), 30_000);
