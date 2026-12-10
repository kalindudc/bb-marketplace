import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { calls } from './world.ts';
import { settleHost } from './composition.mjs';

const visible = locator => locator.waitFor({ state: 'visible', timeout: 6_000 });
const name = 'Field report';
const question = 'Which readings should I share?';
const screenshotWidth = width => ({ width, height: width === 390 ? 844 : 900 });
const peek = page => page.getByRole('group', { name: 'Quest preview', exact: true });
const answer = page => peek(page).getByRole('link', { name: 'Answer', exact: true });
const rect = locator => locator.evaluate(node => (node.closest('[data-peek-row]') ?? node).getBoundingClientRect().toJSON());
const intersects = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

function plain(text) {
  assert.doesNotMatch(text, /\b(?:qst_|thr_)\w+|\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|::[\w-]+\{|\braven@tavern\b/i);
  assert.doesNotMatch(text, /\{\s*"[^"]+"\s*:|\b\w+=\S+.*\b\w+=\S+|^\s*(?:\d+|[\w.-]+)=\S+/m);
}

export async function checkQuestPeek(page, fixture, palette, save, { baseline = false, reduced = false } = {}) {
  for (const width of reduced ? [390] : [1400, 390]) {
    for (const surface of ['sidebar', 'home', 'since', 'ask']) {
      await page.mouse.move(1, 1);
      await page.setViewportSize(screenshotWidth(width));
      await page.goto(surface === 'home' ? fixture.home : fixture.room);
      const root = page.locator('.tv-surface');
      const rail = root.getByRole('region', { name: 'Since you looked', exact: true });
      let trigger;
      if (surface === 'sidebar') {
        const nav = page.getByRole('navigation', { name: 'Tavern', exact: true });
        const toggle = page.getByRole('button', { name: /^Toggle sidebar/i }).first();
        if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
        trigger = nav.getByRole('link', { name: /Field report/ }).first();
      } else if (surface === 'home') {
        trigger = root.getByRole('link', { name, exact: true }).first();
      } else if (surface === 'since') {
        trigger = baseline ? rail.locator('.tv-records li').first() : rail.getByRole('link', { name: fixture.groupQuests.at(-1), exact: true });
      } else {
        trigger = root.getByRole('button', { name: new RegExp('Field report.*' + question.slice(0, -1)) }).first();
      }
      await visible(trigger);
      await trigger.scrollIntoViewIfNeeded();
      await settleHost(trigger);
      if (baseline) {
        await trigger.hover();
        assert.equal(await peek(page).count(), 0, 'The baseline unexpectedly has a peek');
        await save(page, `peek-${surface}-${palette}-${width}`);
        if (surface === 'since') await save(page, `since-grouped-${palette}-${width}`);
        continue;
      }

      if (surface === 'since') await save(page, `since-grouped-${palette}-${width}`);
      assert.equal(await peek(page).count(), 0, 'The peek is open before hovering');
      // Playwright may scroll before dispatching hover and take longer than the delay to return.
      const hover = await trigger.evaluateHandle(node => {
        const sample = {};
        node.addEventListener('pointerenter', () => {
          const started = performance.now();
          sample.before = (node.closest('[data-peek-row]') ?? node).getBoundingClientRect().toJSON();
          const doc = node.ownerDocument;
          const opened = () => {
            if (!doc.querySelector('.tv-quest-peek:popover-open')) return;
            sample.delay = performance.now() - started;
            observer.disconnect();
          };
          const observer = new MutationObserver(opened);
          observer.observe(doc.body, { childList: true, subtree: true });
          opened();
        }, { once: true });
        return sample;
      });
      const openQuest = peek(page).getByRole('link', { name: 'Open quest', exact: true });
      let before, delay;
      try {
        await trigger.hover();
        await visible(openQuest);
        ({ before, delay } = await hover.jsonValue());
      } finally { await hover.dispose(); }
      assert(delay >= 299, `The peek opened before the 300 ms hover delay (${delay} ms)`);
      const after = await rect(trigger);
      const card = await peek(page).evaluate(element => element.getBoundingClientRect().toJSON());
      assert.deepEqual(after, before, `Peek moved the ${surface} row`);
      assert(!intersects(card, before), `Peek covers the ${surface} row`);
      assert(card.left >= 0 && card.right <= width && card.top >= 0 && card.bottom <= screenshotWidth(width).height, 'Peek is clipped');
      const copy = await peek(page).innerText();
      plain(copy);
      assert.equal(await peek(page).locator('[data-crest]').count(), 1);
      assert.equal(await peek(page).locator('[data-icon="keeper"]').count(), 1);
      assert.match(copy, surface === 'since' ? /0 of 0 steps verified/ : /1 of 3 steps verified/);
      if (surface !== 'since') {
        assert(copy.includes(name) && copy.includes('Needs you') && copy.includes(fixture.reportKeeper) && copy.includes(question), copy);
        assert.equal(await answer(page).count(), 1);
      }
      if (!reduced) await save(page, `peek-${surface}-${palette}-${width}`);
      if (reduced) assert.equal(await peek(page).evaluate(card => card.getAnimations({ subtree: true }).length), 0);
      await openQuest.hover();
      assert(await peek(page).isVisible(), 'Cannot move the pointer onto the peek actions');
      await page.keyboard.press('Escape');
      await peek(page).waitFor({ state: 'hidden' });

      await page.mouse.move(1, 1);
      await page.keyboard.press('Tab');
      await trigger.focus();
      await visible(openQuest);
      assert(await trigger.evaluate(control => document.activeElement === control), 'The preview took focus from its trigger');
      await page.keyboard.press('Tab');
      const firstAction = surface === 'since' ? openQuest : answer(page);
      assert(await firstAction.evaluate(control => document.activeElement === control), 'Tab did not enter the peek');
      await page.keyboard.press('Escape');
      await peek(page).waitFor({ state: 'hidden' });
      assert(await trigger.evaluate(control => document.activeElement === control), 'Escape did not restore focus');
      if ((surface === 'ask' || surface === 'home') && width === 1400) {
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Tab');
        await trigger.focus();
        if (surface === 'ask') {
          await visible(answer(page));
          await answer(page).click();
          await page.waitForURL(new RegExp('/quest/.+/ask/'));
          await visible(root.getByRole('button', { name: new RegExp(question.slice(0, -1)), expanded: true }).first());
        } else {
          await visible(openQuest);
          await openQuest.click();
          await page.waitForURL(fixture.quest);
        }
      }
      console.log(JSON.stringify({ kind: 'quest-peek', surface, palette, width, reduced, delay, card, row: after }));
    }
  }
}

export async function checkTouchTap(browser, fixture, url) {
  const context = await browser.newContext({ viewport: screenshotWidth(390), hasTouch: true });
  try {
    const page = await context.newPage();
    await page.route('**/*', route => {
      const target = new URL(route.request().url());
      return target.origin === url || target.protocol === 'data:' ? route.continue() : route.abort();
    });
    await page.goto(fixture.home);
    await page.locator('.tv-surface').getByRole('link', { name, exact: true }).first().tap();
    await page.waitForURL(fixture.quest);
    assert.equal(await peek(page).count(), 0, 'A touch tap opened a peek instead of just opening the quest');
  } finally { await context.close(); }
}

export async function checkSinceGroups(page, fixture, save, scratch) {
  await page.setViewportSize(screenshotWidth(1400));
  await page.goto(fixture.room);
  const since = page.getByRole('region', { name: 'Since you looked', exact: true });
  const fold = group => group.locator('summary').filter({ hasText: /^22 plan changes/ });
  const groups = since.locator('.tv-since-group');
  await visible(groups.first().locator('header a'));
  const names = await groups.locator('header a').allTextContents();
  assert.deepEqual(names.slice(0, 3), [...fixture.groupQuests].reverse());
  for (const name of fixture.groupQuests) {
    const group = groups.filter({ has: page.getByRole('link', { name, exact: true }) });
    assert.equal(await fold(group).count(), 1);
    assert.equal(await group.getByText('Plan changed', { exact: true }).count(), 0, 'Repeated records are visible without opening their fold');
  }
  const last = groups.first();
  await fold(last).click();
  await visible(last.getByText('Plan changed', { exact: true }).first());
  assert.equal(await last.getByText('Plan changed', { exact: true }).count(), 20);
  await last.getByText('Earlier changes', { exact: true }).click();
  await visible(last.getByText('Plan changed', { exact: true }).nth(21));
  assert.equal(await last.getByText('Plan changed', { exact: true }).count(), 22);
  plain(await last.innerText());
  const mark = since.getByRole('button', { name: 'Mark read', exact: true });
  await mark.click();
  await visible(since.getByRole('status').filter({ hasText: /(?:^| · )0 new$/ }));
  assert(await mark.isDisabled());
  assert.deepEqual(await groups.locator('header a').allTextContents(), names);
  assert.equal(await last.getByText('Plan changed', { exact: true }).count(), 22);
  assert.equal(await since.getByText('New', { exact: true }).count(), 0);
  await save(page, 'since-expanded-after-mark-read');

  if (scratch) {
    await fold(last).click();
    await fold(last).scrollIntoViewIfNeeded();
    await last.evaluate(group => {
      const observer = new MutationObserver(() => {
        const glowing = [...group.querySelectorAll('.tv-motion-arrival')].some(row => /^23 plan changes/.test(row.textContent));
        if (glowing) {
          group.dataset.arrivalObserved = 'true';
          observer.disconnect();
        }
      });
      observer.observe(group, { subtree: true, attributes: true, attributeFilter: ['class'] });
    });
    const { rpc } = calls(scratch);
    const { through, groups } = await rpc('since.groups', {});
    assert.equal(groups[0].questId, fixture.newestGroupQuest);
    const db = new DatabaseSync(join(scratch.root, 'data/plugins/tavern/data.db'));
    try {
      db.prepare("INSERT INTO history (quest_id, at, kind, detail) VALUES (?, ?, 'plan-changed', ?)").run(
        fixture.newestGroupQuest, Date.now(), JSON.stringify({ section: 'notes', text: 'Compare the latest readings with the morning log.' }));
    } finally { db.close(); }
    // Refresh the feed without a Keeper turn spending the motion budget first.
    await rpc('since.markRead', { through });
    await last.locator('summary').filter({ hasText: /^23 plan changes/ }).waitFor({ timeout: 25_000 });
    assert.equal(await last.getAttribute('data-arrival-observed'), 'true', 'The new plan change appeared without the arrival glow');
  }

  await page.goto(fixture.quest);
  const scoped = page.getByRole('region', { name: 'Since you looked', exact: true }).locator('.tv-since-group');
  await visible(scoped.getByRole('link', { name, exact: true }));
  assert.equal(await scoped.count(), 1);
  const history = page.getByRole('region', { name: 'History', exact: true });
  await history.getByText('History', { exact: true }).click();
  await visible(history.getByText('Plan changed', { exact: true }).first());
  const filter = history.getByLabel('Record type');
  await filter.focus();
  await filter.selectOption('forge-event');
  await visible(history.getByText('5 matching updates', { exact: true }));
  assert(await filter.evaluate(node => node === document.activeElement), 'Filtering history dropped keyboard focus');
  assert.equal(await history.getByText('Plan changed', { exact: true }).count(), 0);
  assert.equal(await history.locator('li').count(), 1);
  plain(await history.innerText());
  await page.reload();
  await visible(history.getByText('5 matching updates', { exact: true }));
  assert.equal(await filter.inputValue(), 'forge-event', 'The selected record type did not survive reload');
  await filter.selectOption('');
  await visible(history.getByText('Plan changed', { exact: true }).first());
  console.log(JSON.stringify({ kind: 'since-groups', groups: fixture.groupQuests.length, repetitions: 66, keptAfterRead: 22 }));
}
