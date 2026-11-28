import { fireEvent, within } from "@testing-library/react";
import type { RenderedSlot } from "@get-bb/plugin-sdk/testing/app";

export async function openQuestFold(slot: RenderedSlot, name: RegExp) {
  const page = within(await within(slot.container).findByRole("region", { name: "Quest details" }));
  const button = await page.findByRole("button", { name });
  if (button.getAttribute("aria-expanded") !== "true") fireEvent.click(button);
  return within(button.closest("section")!);
}
