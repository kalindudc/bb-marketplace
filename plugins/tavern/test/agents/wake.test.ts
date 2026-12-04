import { expect, it } from "vitest";
import { formatWakePacket } from "../../src/agents/wake.ts";
import { TAVERN, TAVERN_LAB } from "../../src/plugin-id.ts";

const questId = "qst_12345678-1234-1234-1234-123456789012";

it.each([TAVERN, TAVERN_LAB])("starts with a bounded ledger pointer for $pluginId", (identity) => {
  const packet = formatWakePacket(identity, questId, "A worker reported.\nTwo steps are open.");
  const [pointer, ...event] = packet.split("\n");
  expect(pointer).toContain(questId);
  expect(pointer).toContain(`${identity.toolPrefix}ledger`);
  expect(pointer).toMatch(/\.$/);
  expect(Buffer.byteLength(pointer!)).toBeLessThanOrEqual(200);
  expect(event.join("\n").trim()).toBe("A worker reported.\nTwo steps are open.");
});

it("caps the total in UTF-8 bytes without breaking a Unicode character", () => {
  const packet = formatWakePacket(TAVERN, questId, "🧭".repeat(2_000));
  expect(Buffer.byteLength(packet)).toBeGreaterThan(1_995);
  expect(Buffer.byteLength(packet)).toBeLessThanOrEqual(2_000);
  expect(packet).not.toContain("\uFFFD");
  expect(packet).toMatch(/🧭…$/u);
});
