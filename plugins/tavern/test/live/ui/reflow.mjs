import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireScratch } from '../support.ts';
import { checkEmphasis, checkEndedDetails, checkHeaders, checkInsights, checkSettingsTargets, checkSidebar, settleHost } from './composition.mjs';
import { checkQuestPeek, checkSinceGroups, checkTouchTap } from './peek-since.mjs';
import { checkQuestWidget } from './quest-widget.mjs';
import { checkStatusLines } from './status-lines.mjs';
import { checkNewThread } from './new-thread.mjs';
import { checkHomeStandings } from './home-standings.mjs';
import { checkWorkerRecord } from './worker-record.mjs';

const scratch = await requireScratch({ sandboxed: process.platform === 'darwin' });
const { url, bb } = scratch;
const [manifest, screenshotDir] = process.argv.slice(2);
assert(manifest && process.env.TAVERN_PLAYWRIGHT, 'Pass a fixture manifest and set TAVERN_PLAYWRIGHT to the installed Playwright module entry.');
const fixture = JSON.parse(await readFile(manifest, 'utf8'));
for (const key of ['outpost', 'quest', 'retired', 'empty', 'settings', 'home', 'homeThread', 'reportThread', 'room', 'insights', 'compose', 'firstAnswer']) assert.equal(new URL(fixture[key]).origin, url);
if (fixture.workerThread) assert.equal(new URL(fixture.workerThread).origin, url);
const { chromium } = await import(pathToFileURL(resolve(process.env.TAVERN_PLAYWRIGHT)).href);
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-mock-keychain'] });
const widths = [390, 999, 1000, 1001, 1200, 1400];
const palettes = [
  ['gruve-dark', 'plugin:gruve:gruve', 'dark'],
  ['gruve-light', 'plugin:gruve:gruve', 'light'],
  ['gruvbox-dark', 'gruvbox', 'dark'],
];
const controls = 'button, a[href], input:not([type=hidden]), textarea, select, summary, [role=button], [role=tab]';
const foldNames = ['Charter', 'Rules', 'Ledger', 'Work'];
const awaitVisible = locator => locator.waitFor({ state: 'visible', timeout: 8_000 });
const problems = [];
const note = (condition, message, row) => { if (!condition) problems.push({ ...row, message }); };
const save = async (page, name) => {
  if (screenshotDir) await page.screenshot({ path: resolve(screenshotDir, `${name}.png`), animations: 'allow' });
};
async function measureQuestTab(status) {
  const deadline = Date.now() + 8_000;
  do {
    const geometry = await status.evaluate(async label => {
      const ledger = label.closest('.tv-thread-ledger');
      const attached = () => ledger?.isConnected && ledger.contains(label);
      if (!attached()) return null;
      const read = () => ledger.getBoundingClientRect().toJSON();
      const initial = read();
      let box = initial;
      const start = performance.now();
      let stableSince = start;
      while (performance.now() - start < 1500) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        // A remount ends this sample; its last rectangle does not describe the visible tab.
        if (!attached()) return null;
        const next = read();
        if (next.x !== box.x || next.width !== box.width) stableSince = performance.now();
        box = next;
        if (box.width > 0 && performance.now() - stableSince >= 100) return { initial, box, settled: true };
      }
      return { initial, box, settled: false };
    }, undefined, { timeout: 8_000 });
    if (geometry) return geometry;
  } while (Date.now() < deadline);
  throw new Error('Could not measure an attached Quest tab');
}
function controlPaint(element, { kind, capturePress = false }) {
  const read = () => {
    const node = kind === 'History' ? element.querySelector('button') : element;
    const box = value => { const r = value.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
    const range = document.createRange();
    range.selectNodeContents(element.querySelector('strong, .tv-nav-name') ?? element);
    const css = getComputedStyle(element);
    const focus = getComputedStyle(node);
    const effect = getComputedStyle(element, '::after');
    return { box: box(element), words: box(range), outline: focus.outline, focussed: node === document.activeElement,
      mark: css.boxShadow, border: css.borderBlockStart, hover: css.backgroundColor,
      press: effect.animationName, effectHit: effect.pointerEvents };
  };
  if (!capturePress) return read();
  const sample = { value: null };
  // Tavern adds the layer during document capture and removes it after 120 ms.
  element.addEventListener('pointerdown', () => { sample.value = read(); }, { capture: true, once: true });
  return sample;
}

const stats = await (async () => {
  const rows = [];
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  for (const [palette, theme, colorScheme] of palettes) {
    await bb('theme', 'set', theme);
    for (const reducedMotion of ['no-preference', 'reduce']) {
      const context = await browser.newContext({ colorScheme, reducedMotion });
      const page = await context.newPage();
      await page.route('**/*', route => {
        const target = new URL(route.request().url());
        return target.origin === url || target.protocol === 'data:' ? route.continue() : route.abort();
      });
      try {
        if (palette.startsWith('gruve-')) {
          const baseline = !!process.env.TAVERN_OBSERVE_ONLY;
          await checkQuestPeek(page, fixture, palette, save, { baseline, reduced: reducedMotion === 'reduce' });
        }
        if (palette === 'gruve-dark' && reducedMotion === 'no-preference' && !process.env.TAVERN_OBSERVE_ONLY) {
          await checkSinceGroups(page, fixture, save, scratch);
          await checkQuestWidget(page, fixture, save, scratch);
        }
        for (const sidebar of [true, false]) for (const panel of [false, true]) {
          for (const width of widths) {
            await page.setViewportSize({ width: 1400, height: 900 });
            await page.goto(fixture.outpost);
            const root = page.locator('.tv-surface');
            const details = root.getByRole('complementary', { name: 'Quest details' });
            const folds = Object.fromEntries(foldNames.map(name => [name, details.locator('summary').filter({ has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) })]));
            await awaitVisible(folds.Charter);
            const base = { palette, reducedMotion, sidebar, panel, width };
            const hostSidebar = page.getByRole('button', { name: /^Toggle sidebar/i });
            const right = page.getByRole('button', { name: /^(Show|Hide) right panel\b/ });
            const hostState = async () => ({ sidebar: (await hostSidebar.getAttribute('aria-expanded')) === 'true',
              panel: (await right.getAttribute('aria-label')).startsWith('Hide') });
            const before = await hostState();
            if (before.sidebar !== sidebar) await hostSidebar.click();
            if (before.panel !== panel) await right.click();
            await awaitVisible(page.getByRole('button', { name: new RegExp(`^${panel ? 'Hide' : 'Show'} right panel\\b`) }));
            assert.deepEqual(await hostState(), { sidebar, panel }, 'Could not configure the scratch bb window');
            await page.setViewportSize({ width, height: 900 });
            await settleHost(root);
            await root.evaluate(element => element.scrollTo(0, 0));
            const actual = await hostState();
            note(width === 390 || (actual.sidebar === sidebar && actual.panel === panel), 'Host panel state differs from the requested desktop state', base);
            await details.evaluate((aside, names) => {
              for (const summary of aside.querySelectorAll('summary')) {
                if (names.includes(summary.querySelector('strong')?.textContent) && !summary.parentElement.open) summary.click();
              }
            }, foldNames);
            await awaitVisible(root.getByRole('searchbox', { name: 'Find an ask or decision' }));
            await awaitVisible(root.getByRole('searchbox', { name: 'Search work' }));
            const measure = (all = false) => root.evaluate((surface, { selector, all }) => {
              const geometry = element => {
                const box = element.getBoundingClientRect();
                return [box.left, box.top, box.right, box.bottom];
              };
              const clipped = new Set();
              const onScreen = new Set();
              const elements = [...surface.querySelectorAll(selector)];
              const intersect = (a, b, x, y) => [x ? Math.max(a[0], b[0]) : a[0], y ? Math.max(a[1], b[1]) : a[1],
                x ? Math.min(a[2], b[2]) : a[2], y ? Math.min(a[3], b[3]) : a[3]];
              const scrollTop = surface.scrollTop;
              const last = surface.scrollHeight - surface.clientHeight;
              const read = () => { for (const element of elements) {
                if (!element.checkVisibility({ visibilityProperty: true })) continue;
                const rect = geometry(element);
                if (rect[1] >= innerHeight || rect[3] <= 0 || rect[2] <= rect[0] || rect[3] <= rect[1]) continue;
                let clip = intersect(rect, [0, 0, innerWidth, innerHeight], true, true);
                for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
                  const css = getComputedStyle(ancestor);
                  const paintClip = /\b(?:paint|strict|content)\b/.test(css.contain);
                  if (!paintClip && css.overflowX === 'visible' && css.overflowY === 'visible') continue;
                  const [x, y] = geometry(ancestor);
                  const left = x + ancestor.clientLeft;
                  const top = y + ancestor.clientTop;
                  clip = intersect(clip, [left, top, left + ancestor.clientWidth, top + ancestor.clientHeight],
                    paintClip || css.overflowX !== 'visible', paintClip || css.overflowY !== 'visible');
                }
                if (clip[3] <= clip[1]) continue;
                onScreen.add(element);
                if (clip[0] - rect[0] > 1 || rect[2] - clip[2] > 1) clipped.add(element.getAttribute('aria-label') || element.innerText.trim().slice(0, 80) || element.tagName);
              } };
              read();
              if (all) {
                const step = Math.max(1, Math.floor(surface.clientHeight * 0.7));
                for (let y = step; y < last; y += step) { surface.scrollTop = y; read(); }
                surface.scrollTop = last; read();
                surface.scrollTop = scrollTop;
              }
              const body = surface.querySelector('.tv-surface-body');
              const rail = surface.querySelector('.tv-pane');
              return { clientWidth: surface.clientWidth, scrollWidth: surface.scrollWidth, bodyWidth: body.clientWidth,
                bodyScrollWidth: body.scrollWidth, outerWidth: document.documentElement.scrollWidth,
                surface: geometry(surface), rail: geometry(rail), columns: getComputedStyle(surface.querySelector('.tv-quest-grid')).gridTemplateColumns.split(' ').length,
                onScreen: onScreen.size, clipped: [...clipped] };
            }, { selector: controls, all });
            const top = await measure(true);
            note(!top.clipped.length, `Clipped controls: ${top.clipped.join(', ')}`, base);
            note(top.surface[0] >= -1 && top.surface[2] <= width + 1, 'Tavern extends beyond the host window', base);
            note(top.clientWidth >= 900 || top.columns === 1, 'Details must stack in a narrow content panel', base);
            const screenshot = reducedMotion === 'no-preference' && palette.startsWith('gruve-') && (width === 390 ? !sidebar : sidebar) && !panel;
            if (screenshot && [390, 1000, 1400].includes(width)) await save(page, `outpost-top-${palette}-${width}`);
            const reachable = [];
            for (const item of [folds.Charter, folds.Rules, folds.Ledger, folds.Work,
              root.getByRole('searchbox', { name: 'Find an ask or decision' }), root.getByRole('searchbox', { name: 'Search work' })]) {
              await item.scrollIntoViewIfNeeded();
              await item.focus();
              const signal = await item.evaluate(node => {
                const { left, top, width, height } = node.getBoundingClientRect();
                const target = document.elementFromPoint(left + width / 2, top + height / 2);
                return { label: node.getAttribute('aria-label') || node.innerText.trim().split('\n')[0] || node.type,
                  focus: node === document.activeElement, pointer: node.contains(target) };
              });
              reachable.push(signal);
              note(signal.focus && signal.pointer, `Cannot focus or hit ${signal.label}`, base);
              const { clipped } = await measure();
              note(!clipped.length, `Clipped controls: ${clipped.join(', ')}`, base);
            }
            if (screenshot && [390, 1000, 1400].includes(width)) {
              await folds.Work.scrollIntoViewIfNeeded();
              await save(page, `outpost-details-${palette}-${width}`);
            }
            const hover = [];
            const history = root.getByRole('region', { name: 'History' }).locator('li').filter({ has: page.getByRole('button', { name: 'Open thread' }) }).first();
            const menu = root.getByRole('button', { name: 'More outpost actions' });
            const selectedNav = page.locator('.tv-surface-nav a[aria-current=page]');
            for (const [kind, item, child] of [['History', history, history.getByRole('button').first()], ['Nav', selectedNav, selectedNav.locator('.tv-nav-name')], ['Button', menu, menu]]) {
              if ((kind === 'Nav' && !actual.sidebar) || !(await item.isVisible())) continue;
              await item.scrollIntoViewIfNeeded();
              await page.mouse.move(width - 2, 1);
              await page.keyboard.press('Tab');
              await (kind === 'History' ? child : item).focus();
              const paint = () => item.evaluate(controlPaint, { kind });
              const atRest = await paint();
              const box = await item.boundingBox();
              await page.mouse.move(box.x + 2, box.y + box.height / 2);
              const atEdge = await paint();
              const childBox = await child.boundingBox();
              await page.mouse.move(childBox.x + childBox.width / 2, childBox.y + childBox.height / 2);
              const atChild = await paint();
              if (screenshot && [1000, 1400].includes(width)) await save(page, `hover-${kind}-${palette}-${width}`);
              const marks = value => [value.box, value.words, value.outline, value.mark, value.border, value.focussed];
              const stable = [atEdge, atChild].every(value => JSON.stringify(marks(value)) === JSON.stringify(marks(atRest)));
              note(stable && atRest.focussed && !atRest.outline.includes('none'), `${kind} lost selection/focus paint or moved on hover`, base);
              if (kind === 'History') note(atRest.hover !== atEdge.hover && atEdge.hover === atChild.hover, 'History has no steady reading-row hover', base);
              if (kind === 'Nav') note(atRest.mark !== 'none', 'Selected navigation has no permanent marker', base);
              let atPress;
              if (kind === 'Button' && await item.evaluate(node => node.contains(document.elementFromPoint(
                node.getBoundingClientRect().x + node.clientWidth / 2, node.getBoundingClientRect().y + node.clientHeight / 2)))) {
                const sample = await item.evaluateHandle(controlPaint, { kind, capturePress: true });
                await page.mouse.down();
                try {
                  atPress = (await sample.jsonValue()).value;
                  assert(atPress, `Button did not receive pointerdown at ${width}px`);
                } finally {
                  await sample.dispose();
                  await page.mouse.move(width - 2, 1);
                  await page.mouse.up();
                }
                note(JSON.stringify([atPress.box, atPress.words, atPress.mark, atPress.border]) ===
                  JSON.stringify([atChild.box, atChild.words, atChild.mark, atChild.border]), 'Button lost paint or moved while pressed', base);
                note(reducedMotion === 'reduce' ? atPress.press === 'none' : atPress.press === 'tavern-feedback' && atPress.effectHit === 'none',
                  'Button press did not use the expected separate, noninteractive layer', base);
              }
              hover.push({ kind, atRest, atEdge, atChild, atPress, stable });
            }
            try {
              await menu.click({ timeout: 1500 });
              const replace = root.getByRole('button', { name: 'Replace Keeper', exact: true });
              await awaitVisible(replace);
              await page.keyboard.press('Tab');
              await replace.focus();
              const atRest = await replace.evaluate(node => [getComputedStyle(node).outline, getComputedStyle(node).boxShadow, node.getBoundingClientRect().toJSON()]);
              await replace.hover({ timeout: 1500 });
              const atHover = await replace.evaluate(node => [getComputedStyle(node).outline, getComputedStyle(node).boxShadow, node.getBoundingClientRect().toJSON()]);
              note(JSON.stringify(atRest) === JSON.stringify(atHover), 'Menu action lost paint or moved on hover', base);
              if (screenshot && [1000, 1400].includes(width)) await save(page, `hover-Menu-${palette}-${width}`);
              note(await replace.evaluate(node => node === document.activeElement), 'Menu action cannot receive focus', base);
              await page.keyboard.press('Escape');
              note(await menu.evaluate(node => node === document.activeElement && node.getAttribute('aria-expanded') === 'false'), 'Escape did not restore menu focus', base);
            } catch (error) { note(false, `Menu controls are not reachable: ${error.message.split('\n')[0]}`, base); }
            const row = { ...base, actual, top, reachable, hover };
            rows.push(row);
            console.log(JSON.stringify(row));
            note(top.scrollWidth <= top.clientWidth + 1 && top.bodyScrollWidth <= top.bodyWidth + 1 && top.outerWidth <= width + 1,
              'Horizontal overflow', base);
          }
        }
        if (palette === 'gruve-dark' && reducedMotion === 'no-preference') {
          await checkHeaders(page, fixture, save, note, !!process.env.TAVERN_OBSERVE_ONLY);
        }
        if (reducedMotion === 'no-preference') {
          await checkHomeStandings(page, fixture, palette, save, note);
          await checkInsights(page, fixture.insights, palette, save, note, true);
          await checkEndedDetails(page, fixture.retired, palette, save, note);
          await checkSettingsTargets(page, fixture.settings, palette, save, note);
        }
        if (palette === 'gruve-dark') await checkSidebar(page, fixture, save, note, reducedMotion);
        if (screenshotDir && palette.startsWith('gruve-') && reducedMotion === 'no-preference') {
          for (const width of [1000, 1400]) {
            await page.setViewportSize({ width, height: 900 });
            await page.goto(fixture.quest);
            const actions = page.getByRole('button', { name: 'More quest actions' });
            await actions.click();
            await page.getByRole('button', { name: 'Close', exact: true }).click();
            if (!process.env.TAVERN_OBSERVE_ONLY) await awaitVisible(page.locator('.tv-quest-proof').first());
            await save(page, `close-${palette}-${width}`);
            await page.getByRole('button', { name: 'Cancel', exact: true }).click();
            await actions.click();
            await page.getByRole('button', { name: 'Drop', exact: true }).click();
            if (!process.env.TAVERN_OBSERVE_ONLY) await awaitVisible(page.locator('.tv-quest-proof').first());
            await save(page, `drop-${palette}-${width}`);
            await page.goto(fixture.settings);
            await awaitVisible(page.getByRole('searchbox', { name: 'Search settings' }));
            await awaitVisible(page.getByRole('heading', { name: 'Approvals', exact: true }));
            await save(page, `settings-${palette}-${width}`);
            await page.goto(fixture.empty);
            await page.locator('.tv-row-main, .tv-quest-segment').click();
            const ledger = page.locator('.tv-thread-ledger');
            const status = ledger.getByText(process.env.TAVERN_OBSERVE_ONLY ? 'Open asks' : 'No open asks', { exact: true });
            await awaitVisible(status);
            const geometry = await measureQuestTab(status);
            const { box } = geometry;
            note(geometry.settled && box.width > 0 && box.x >= -1 && box.right <= width + 1,
              'Quest tab did not settle inside the host window', { palette, width, ...geometry });
            console.log(JSON.stringify({ kind: 'zero-asks', palette, width, ...geometry }));
            await save(page, `zero-asks-${palette}-${width}`);
          }
        }
        if (reducedMotion === 'no-preference') {
          await checkEmphasis(page, fixture, palette, note);
          if (!process.env.TAVERN_OBSERVE_ONLY) rows.push(...await checkWorkerRecord(page, fixture, palette, save, note));
        }
        if (palette.startsWith('gruve-') && !process.env.TAVERN_OBSERVE_ONLY) {
          await checkStatusLines(page, fixture, palette, save, reducedMotion === 'reduce');
        }
      } finally { await context.close(); }
    }
  }
  if (!process.env.TAVERN_OBSERVE_ONLY) {
    await checkTouchTap(browser, fixture, url);
    // Its final submit adds a quest. Run that after the other views have measured the original fixture.
    for (const [palette, theme, colorScheme] of palettes) {
      await bb('theme', 'set', theme);
      const context = await browser.newContext({ colorScheme });
      try {
        const page = await context.newPage();
        await page.route('**/*', route => {
          const target = new URL(route.request().url());
          return target.origin === url || target.protocol === 'data:' ? route.continue() : route.abort();
        });
        await checkNewThread(page, fixture, palette, save, palette === 'gruvbox-dark' ? scratch : undefined);
      } finally { await context.close(); }
    }
  }
  return rows;
})().finally(() => browser.close());
console.error(JSON.stringify({ cases: stats.length, issues: problems.length, problems }));
if (!process.env.TAVERN_OBSERVE_ONLY) assert.equal(problems.length, 0, 'Rendered reflow and interaction guard failed.');
