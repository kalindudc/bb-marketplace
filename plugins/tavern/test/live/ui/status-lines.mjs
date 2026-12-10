import assert from 'node:assert/strict';
import { settleHost } from './composition.mjs';

const visible = locator => locator.waitFor({ state: 'visible', timeout: 8_000 });

export async function checkStatusLines(page, fixture, palette, save, reduced = false) {
  const story = page.locator('.tv-quest-story');
  const status = locator => locator.locator('.tv-status-line');
  for (const width of reduced ? [390] : [390, 720, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(fixture.reportThread);
    const row = page.getByRole('region', { name: 'Tavern quest' });
    const fresh = status(row);
    await visible(fresh);
    assert.match(await fresh.innerText(), /Checking the remaining station readings/);
    assert.equal(await row.getByRole('status').count(), 1);
    const legible = await fresh.evaluate(node => {
      const line = node.getBoundingClientRect(), time = node.querySelector('time').getBoundingClientRect();
      return line.width > 0 && time.left >= line.left && time.right <= line.right + 1;
    });
    assert(legible, `The status timestamp is clipped at ${width}px`);
    if (reduced) assert.equal(await fresh.evaluate(node => node.getAnimations({ subtree: true }).length), 0);
    if (!reduced) await save(page, `status-row-${palette}-${width}`);
    await row.locator('.tv-row-main').click();
    const header = page.locator('.tv-ledger-heading');
    await visible(status(header));
    assert.equal(await header.getByRole('status').count(), 0);
    if (!reduced) await save(page, `status-tab-${palette}-${width}`);
    if (reduced) continue;

    await page.goto(fixture.quest);
    await visible(status(story));
    await status(story).scrollIntoViewIfNeeded();
    await save(page, `status-story-${palette}-${width}`);
    const details = page.getByRole('complementary', { name: 'Quest details' });
    const workers = details.locator('summary').filter({ has: page.locator('strong', { hasText: /^Workers$/ }) });
    await visible(workers);
    if (!await workers.evaluate(node => node.parentElement.open)) await workers.click();
    const worker = details.locator('.tv-worker .tv-status-line');
    await visible(worker);
    assert.match(await worker.innerText(), /Checking the southern stations/);
    await worker.scrollIntoViewIfNeeded();
    await save(page, `status-worker-${palette}-${width}`);
    const history = page.getByRole('region', { name: 'History', exact: true });
    const historyFold = history.locator('.tv-since-fold > summary');
    if (!await historyFold.evaluate(node => node.parentElement.open)) await historyFold.click();
    const run = history.locator('.tv-status-run > summary');
    await visible(run);
    assert.match(await run.first().innerText(), /3 since/);
    assert(await run.first().locator('time').evaluate(time => {
      const range = document.createRange();
      range.selectNodeContents(time);
      return range.getClientRects().length === 1;
    }), `History timestamp wraps at ${width}px`);
    await run.first().click();
    assert.match(await history.innerText(), /The northern stations agree/);
    await run.first().scrollIntoViewIfNeeded();
    await save(page, `status-history-${palette}-${width}`);

    await page.goto(fixture.room);
    const item = page.locator('.tv-room-row').filter({ has: page.getByRole('link', { name: 'Field report', exact: true }) });
    const room = item.locator('.tv-status-inline');
    await visible(room);
    assert(await room.locator('.tv-status-text').evaluate(text => text.getBoundingClientRect().width >= 24),
      `Common room status has no room for words at ${width}px`);
    await room.scrollIntoViewIfNeeded();
    await save(page, `status-room-${palette}-${width}`);
    const trigger = item.getByRole('link', { name: 'Field report', exact: true });
    await settleHost(trigger);
    await trigger.hover();
    const peek = page.getByRole('group', { name: 'Quest preview' });
    await visible(status(peek));
    assert.match(await status(peek).innerText(), /Checking the remaining station readings/);
    await save(page, `status-peek-${palette}-${width}`);

    await page.goto(fixture.outpost);
    const stale = story.locator('.tv-status-line[data-stale]');
    await visible(stale);
    assert.match(await stale.innerText(), /turn ended/);
    assert.equal(await stale.locator('.tv-status-mark').evaluate(node => getComputedStyle(node).fill), 'none');
    await save(page, `status-stale-${palette}-${width}`);

    await page.goto(fixture.empty);
    const automatic = status(row);
    await visible(automatic);
    assert.match(await automatic.innerText(), /Automatic/);
    await save(page, `status-auto-${palette}-${width}`);
    await page.goto(fixture.retired);
    await visible(story.locator('h1'));
    assert.equal(await status(story).count(), 0);
  }
}
