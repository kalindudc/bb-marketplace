import assert from 'node:assert/strict';
import { settleHost } from './composition.mjs';

async function measureStandings(surface) {
  await document.fonts.ready;
  const tables = [...surface.querySelectorAll('.tv-home-table')].filter(table => table.checkVisibility());
  const splitWords = [], detachedShields = [], clippedKeepers = [];
  const bounds = surface.getBoundingClientRect();
  const range = document.createRange();
  let overflow = 0, rows = 0, stackedRows = 0;
  for (const table of tables) {
    const rowBounds = table.parentElement.getBoundingClientRect();
    overflow = Math.max(overflow, table.scrollWidth - table.clientWidth);
    for (const row of table.tBodies[0].rows) {
      rows++;
      const boxes = [...row.cells].filter(cell => cell.checkVisibility()).map(cell => cell.getBoundingClientRect());
      const [standing, quest] = boxes;
      const [keeper, origin] = boxes.slice(-2);
      const sameLine = (a, b) => Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
      if (sameLine(standing, quest) && sameLine(keeper, origin) && keeper.top >= Math.max(standing.bottom, quest.bottom) - 1) stackedRows++;
      for (const { left, right } of [row.getBoundingClientRect(), ...boxes]) {
        overflow = Math.max(overflow, rowBounds.left - left, right - rowBounds.right, bounds.left - left, right - bounds.right);
      }
    }
    for (const label of table.querySelectorAll('thead th, .tv-quest-name-text, .tv-keeper-identity > :is(a, strong)')) {
      if (!label.checkVisibility() || getComputedStyle(label.closest('thead') ?? label).clipPath !== 'none') continue;
      const text = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
      for (let node; (node = text.nextNode());) {
        for (const word of node.data.matchAll(/\S+/g)) {
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          if (new Set([...range.getClientRects()].map(rect => rect.top)).size > 1) splitWords.push(word[0]);
        }
      }
      const shield = label.parentElement.querySelector(':scope > .tv-class-icon');
      if (shield) {
        const icon = shield.getBoundingClientRect(), name = label.getBoundingClientRect();
        if (icon.bottom <= name.top || icon.top >= name.bottom) detachedShields.push(label.textContent);
        if (label.scrollWidth > label.clientWidth + 1) clippedKeepers.push(label.textContent);
      }
    }
  }
  return { rows, overflow, splitWords, detachedShields, clippedKeepers, stackedRows,
    tableWidth: tables[0]?.parentElement.getBoundingClientRect().width,
    headerWidth: tables[0]?.tHead.getBoundingClientRect().width };
}

export async function checkHomeStandings(page, fixture, palette, save, note) {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(fixture.homeThread);
  const sidebar = page.getByRole('button', { name: /^Toggle sidebar/i });
  if (await sidebar.getAttribute('aria-expanded') === 'true') await sidebar.click();
  const ledger = page.locator('.tv-thread-ledger');
  if (!await ledger.isVisible()) await page.locator('.tv-row-main, .tv-quest-segment').click();
  const handle = page.getByLabel('Resize thread and right panel', { exact: true });
  const resize = handle.locator('[data-panel-resize-hit-target]');
  const panel = handle.locator('xpath=following-sibling::*[1]');
  const check = async (surface, width, kind, shot) => {
    await surface.locator('.tv-home-table').first().waitFor();
    await settleHost(surface);
    const measure = await surface.evaluate(measureStandings);
    const result = { kind, palette, width, ...measure };
    console.log(JSON.stringify(result));
    note(measure.rows > 0 && measure.overflow <= 1, 'Quest standings overflow', result);
    note(!measure.splitWords.length, 'A standings name or heading breaks mid-word', result);
    note(!measure.detachedShields.length && !measure.clippedKeepers.length, 'A Keeper name is clipped or detached from its shield', result);
    if (width <= 450) note(measure.stackedRows === measure.rows, 'Narrow standings do not group into two lines', result);
    if (width === 1400) note(measure.stackedRows === 0 && measure.headerWidth > 1, 'Wide standings lost their column layout', result);
    if (shot) {
      await surface.locator('.tv-home-table').first().scrollIntoViewIfNeeded();
      await save(page, `${kind}-${palette}-${width}`);
    }
  };
  await ledger.locator('.tv-home-table').first().waitFor();
  await settleHost(ledger);
  for (const width of [320, 450, 600]) {
    let actual = (await panel.boundingBox())?.width;
    const attempts = [];
    for (let attempt = 0; Math.abs(actual - width) > 2 && attempt < 2; attempt++) {
      await resize.hover();
      const box = await panel.boundingBox();
      const grip = await resize.boundingBox();
      assert(box && grip, 'The scratch bb right panel must be resizable');
      const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
      await page.mouse.down();
      let dragging;
      try {
        await page.mouse.move(x + box.width - width, y, { steps: 5 });
        // Release the divider only after bb has had a chance to apply the drag.
        dragging = await panel.evaluate(async (element, target) => {
          const until = performance.now() + 1000;
          let measured = element.getBoundingClientRect().width;
          while (Math.abs(measured - target) > 2 && performance.now() < until) {
            await new Promise(resolve => requestAnimationFrame(resolve));
            measured = element.getBoundingClientRect().width;
          }
          return measured;
        }, width);
      } finally { await page.mouse.up(); }
      await settleHost(ledger);
      actual = (await panel.boundingBox())?.width;
      attempts.push({ from: box.width, dragging, after: actual });
    }
    console.log(JSON.stringify({ kind: 'standings-panel-width', palette, width, actual, attempts }));
    assert(Math.abs(actual - width) <= 2, `Expected ${width} px right panel, got ${actual} px`);
    await check(ledger, width, 'quest-tab-standings', width === 450);
  }
  for (const width of [390, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(fixture.home);
    await check(page.locator('.tv-surface'), width, 'home-page-standings', true);
  }
}
