import assert from 'node:assert/strict';

const visible = locator => locator.waitFor({ state: 'visible', timeout: 8_000 });
const geometry = locator => locator.evaluate(element => {
  const bound = element.getBoundingClientRect();
  return { width: bound.width, left: bound.left, right: bound.right, overflow: element.scrollWidth - element.clientWidth };
});
const fits = (box, width) => box.width > 0 && box.left >= 0 && box.right <= width + 1 && box.overflow <= 1;
const widgetSweep = segment => segment.evaluate(async element => {
  let row = element.parentElement;
  while (getComputedStyle(row).display === 'contents') row = row.parentElement;
  if (!getComputedStyle(row).display.includes('flex')) throw new Error('Expected the host context flex row');
  const prior = row.style.inlineSize;
  const neighbour = document.createElement('span');
  neighbour.textContent = 'Backport station calibration notes #8121';
  neighbour.style.cssText = 'flex: 0 1 auto; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';
  row.appendChild(neighbour);
  const samples = [];
  try {
    for (let width = 1100; width >= 300; width -= 10) {
      row.style.inlineSize = `${width}px`;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const bounds = row.getBoundingClientRect();
      const cuts = [];
      const scan = parent => {
        for (const child of parent.children) {
          if (child === element || !child.checkVisibility() && getComputedStyle(child).display !== 'contents') continue;
          if (getComputedStyle(child).display === 'contents') scan(child);
          else if (child.getBoundingClientRect().right > bounds.right + 1 || child.scrollWidth > child.clientWidth + 1)
            cuts.push(child.getAttribute('aria-label') || child.textContent.trim());
        }
      };
      scan(row);
      samples.push({ width, step: Number(element.dataset.step), cuts, asks: element.querySelector('.tv-widget-asks')?.checkVisibility() });
    }
  } finally {
    neighbour.remove();
    row.style.inlineSize = prior;
  }
  return samples;
});

export async function checkQuestWidget(page, fixture, save, { bb }) {
  await page.goto(fixture.reportThread);
  const row = page.getByRole('region', { name: 'Tavern quest' });
  const segment = page.locator('.tv-quest-segment');
  const pointer = page.getByLabel('Oldest open Tavern ask', { exact: true });
  const asks = row.getByRole('button', { name: '2 asks', exact: true });
  const cards = row.locator('.tv-ask-card');
  for (const width of [390, 1000, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    await visible(asks);
    assert.equal(await segment.count(), 0);
    assert.equal(await pointer.count(), 0);
    assert.equal(await cards.count(), 0);
    const ledger = row.locator('.tv-row-main');
    assert(!(await ledger.innerText()).includes(fixture.reportKeeper), 'The Keeper name is already in the thread title');
    assert.match(await ledger.getAttribute('aria-label'), /Needs you: 2 asks need you/);
    const collapsed = await geometry(row);
    assert(fits(collapsed, width), JSON.stringify(collapsed));
    await save(page, `quest-row-collapsed-${width}`);
    await asks.click();
    await visible(cards.nth(1));
    assert.equal(await cards.count(), 2);
    assert.equal(await cards.nth(0).locator('.tv-ask-toggle').getAttribute('aria-expanded'), 'true');
    assert.equal(await cards.nth(1).locator('.tv-ask-toggle').getAttribute('aria-expanded'), 'false');
    const expanded = await geometry(row.locator('.tv-row-body'));
    assert(fits(expanded, width), JSON.stringify(expanded));
    console.log(JSON.stringify({ kind: 'tavern-row-reflow', width, collapsed, expanded }));
    assert.equal(await pointer.count(), 0);
    await save(page, `quest-row-expanded-${width}`);
    await row.getByRole('button', { name: 'Fold asks' }).click();
    assert.equal(await asks.getAttribute('aria-expanded'), 'false');
    assert(await asks.evaluate(node => node === document.activeElement));
  }
  await row.getByRole('button', { name: 'Hide Tavern row' }).click();
  await visible(segment);
  await visible(pointer);
  assert.equal(await row.count(), 0);
  await page.goto(fixture.empty);
  await visible(row);
  await page.goto(fixture.reportThread);
  await visible(segment);
  await segment.click();
  await visible(row);
  const shortcut = process.platform === 'darwin' ? 'Alt+Meta+t' : 'Alt+Control+t';
  const editor = page.locator('[contenteditable=true]').last();
  await editor.focus();
  await page.keyboard.press(shortcut);
  await visible(segment);
  await page.getByRole('button', { name: 'Prompt actions', exact: true }).click({ timeout: 8_000 });
  await page.getByRole('menuitem', { name: 'Show Tavern row', exact: true }).click({ timeout: 8_000 });
  await visible(row);
  await editor.focus();
  await page.keyboard.press(shortcut);
  await visible(segment);
  await editor.focus();
  await page.keyboard.press(shortcut);
  await visible(row);
  try {
    await bb('tavern', 'settings', 'set', 'questWidget=context');
    await visible(segment);
    await visible(pointer);
    assert.equal(await row.count(), 0);
    const samples = await widgetSweep(segment);
    const summary = Object.fromEntries([1, 2, 3, 4].map(step => [step, samples.filter(row => row.step === step).map(row => row.width)]));
    const failures = samples.filter(row => !row.asks || row.step < 4 && row.cuts.length);
    console.log(JSON.stringify({ kind: 'tavern-yield-sweep', samples: samples.length, steps: summary,
      firstNeighbourCut: samples.find(row => row.cuts.length)?.width, failures }));
    assert.equal(samples.length, 81);
    assert.equal(failures.length, 0);
    assert(Object.values(summary).every(widths => widths.length), 'Expected all four fit steps');
    assert((await segment.getAttribute('aria-label')).includes('2 asks'));
    await pointer.getByRole('button', { name: 'Answer ask' }).click();
    assert.equal(await page.locator('.tv-composer-docked .tv-ask-card').count(), 1);
  } finally {
    await bb('tavern', 'settings', 'set', 'questWidget=row');
  }
  await visible(row);
}
