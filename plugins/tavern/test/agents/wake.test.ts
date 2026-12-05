import { expect, it } from "vitest";
import { formatWakePacket } from "../../src/agents/wake.ts";
import { directive } from "../../src/server/tools/tavern-ask.ts";
import { TAVERN, TAVERN_LAB } from "../../src/plugin-id.ts";

it("returns only the directive for a plain ask", () => {
  expect(directive({ id: "914ecb1e-834b-45c8-99ad-aa3e637a0812" })).toBe('::tavern-ask{id="914ecb1e-834b-45c8-99ad-aa3e637a0812"}');
});

const questId = "qst_12345678-1234-1234-1234-123456789012";

it.each([TAVERN, TAVERN_LAB])("leads with the event and keeps a bounded ledger pointer for $pluginId", (identity) => {
  const packet = formatWakePacket(identity, questId, "A worker reported.\nTwo steps are open.");
  const [event, pointer] = packet.split("\n\n");
  expect(event).toBe("A worker reported.\nTwo steps are open.");
  expect(pointer).toContain(questId);
  expect(pointer).toContain(`${identity.toolPrefix}ledger`);
  expect(pointer).toMatch(/\.$/);
  expect(Buffer.byteLength(pointer!)).toBeLessThanOrEqual(200);
});

it("caps the total in UTF-8 bytes without breaking a Unicode character", () => {
  const packet = formatWakePacket(TAVERN, questId, "🧭".repeat(2_000));
  expect(Buffer.byteLength(packet)).toBeGreaterThan(1_995);
  expect(Buffer.byteLength(packet)).toBeLessThanOrEqual(2_000);
  expect(packet).not.toContain("\uFFFD");
  expect(packet).toMatch(/^🧭+…\n\nTavern quest/u);
});
