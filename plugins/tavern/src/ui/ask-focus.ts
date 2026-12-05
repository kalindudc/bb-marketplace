const toggleSelector = ".tv-ask-toggle";

export function focusAskToggle(toggle: HTMLButtonElement) {
  if (toggle.getAttribute("aria-expanded") === "false") toggle.click();
  toggle.focus({ preventScroll: true });
  toggle.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function adjacentAskToggle(card: HTMLElement, direction: -1 | 1) {
  const thread = card.dataset.tavernThread;
  const list = card.closest(".tv-ask-list");
  if (!list && !thread) return;
  const toggles = [...(list ?? card.ownerDocument).querySelectorAll<HTMLButtonElement>(toggleSelector)].filter(toggle => {
    const other = toggle.closest<HTMLElement>(".tv-ask-card");
    return toggle.getClientRects().length > 0 && (list ? other?.closest(".tv-ask-list") === list : other?.dataset.tavernThread === thread);
  });
  const index = toggles.findIndex(toggle => card.contains(toggle));
  if (index !== -1) return toggles[index + direction];
}
