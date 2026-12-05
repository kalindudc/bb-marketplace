import { expect, it } from "vitest";
import { mayNotify, quietHours } from "../../src/core/notifications.ts";

it("validates 24-hour ranges and supports quiet hours across midnight", () => {
  expect(quietHours.safeParse("24:00-06:00").success).toBe(false);
  expect(quietHours.safeParse("21:00-21:00").success).toBe(false);
  const at = (hour: number, minute = 0) => new Date(2020, 0, 1, hour, minute);
  expect(mayNotify({ notifyOn: "none", quietHours: "" }, "ask", at(6))).toBe(false);
  expect(mayNotify({ notifyOn: "asks", quietHours: "" }, "failure", at(6))).toBe(false);
  const overnight = { notifyOn: "asks-and-failures", quietHours: "21:00-06:00" };
  expect(mayNotify(overnight, "failure", at(21))).toBe(false);
  expect(mayNotify(overnight, "ask", at(5, 59))).toBe(false);
  expect(mayNotify(overnight, "ask", at(6))).toBe(true);
  expect(mayNotify({ ...overnight, quietHours: "13:00-15:00" }, "ask", at(14))).toBe(false);
});
