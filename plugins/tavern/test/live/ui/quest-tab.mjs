import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { requireScratch } from '../support.ts';
import { settleHost } from './composition.mjs';

const { url, bb } = await requireScratch({ sandboxed: process.platform === 'darwin' });
const [target, out] = process.argv.slice(2);
assert(target && new URL(target).origin === url && out && process.env.TAVERN_PLAYWRIGHT);
const before = !!process.env.TAVERN_OBSERVE_ONLY;
const { chromium } = await import(pathToFileURL(resolve(process.env.TAVERN_PLAYWRIGHT)).href);
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-mock-keychain'] });
const palettes = [
  ['gruve', 'plugin:gruve:gruve', 'dark'], ['gruve', 'plugin:gruve:gruve', 'light'],
  ['gruvbox', 'gruvbox', 'dark'], ['bb', 'default', 'light'], ['bb', 'default', 'dark'],
];
try {
  await mkdir(out, { recursive: true });
  for (const [name, theme, colorScheme] of palettes) {
    await bb('theme', 'set', theme);
    for (const width of (name === 'gruve' ? [390, 1000, 1400] : [1400])) {
      const context = await browser.newContext({ colorScheme, reducedMotion: 'reduce', viewport: { width, height: 900 } });
      const page = await context.newPage();
      await page.route('**/*', route => new URL(route.request().url()).origin === url || route.request().url().startsWith('data:')
        ? route.continue() : route.abort());
      await page.goto(target);
      const widget = page.locator('.tv-quest-segment, .tv-quest-row');
      await widget.waitFor({ state: 'visible', timeout: 15000 });
      await settleHost(widget);
      await widget.screenshot({ path: resolve(out, `widget-${name}-${colorScheme}-${width}.png`) });
      const widgetCheck = await widget.evaluate(button => {
        const css = getComputedStyle(button);
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const rgba = text => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = 'transparent';
          ctx.fillStyle = text;
          ctx.fillRect(0, 0, 1, 1);
          return [...ctx.getImageData(0, 0, 1, 1).data].map(x => x / 255);
        };
        const Y = values => values.slice(0, 3).map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
          .reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], 0);
        const contrast = (a, b) => (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        const base = rgba(css.backgroundColor), glow = rgba(css.getPropertyValue('--tavern-glow-chat'));
        const peak = base.map((value, i) => value * (1 - glow[3]) + glow[i] * glow[3]);
        return { border: css.borderTopWidth, gradient: css.backgroundImage.startsWith('radial-gradient('),
          contrast: Math.min(contrast(Y(rgba(css.color)), Y(base)), contrast(Y(rgba(css.color)), Y(peak))) };
      });

      await page.locator('.tv-row-main, .tv-quest-segment').click();
      const root = page.locator('.tv-thread-ledger');
      await root.getByRole('heading', { name: 'Ledger', exact: true }).waitFor({ state: 'visible' });
      const maximize = page.getByRole('button', { name: 'Maximize pane' });
      if (width > 390 && await maximize.isVisible()) await maximize.click();
      await settleHost(root);
      const section = root.getByRole('region', { name: 'Quest ledger' });
      const spend = section.locator('button.tv-ledger-fold').filter({ hasText: /^Spend$/ });
      const plan = section.locator('button.tv-ledger-fold').filter({ hasText: /^Plan and progress/ });
      const criteria = section.locator('button.tv-ledger-fold').filter({ hasText: /^Done when/ });
      for (const fold of [spend, plan, criteria]) if (await fold.getAttribute('aria-expanded') === 'false') await fold.click();
      await root.getByText('No open asks', { exact: true }).waitFor({ state: 'visible' });
      const measure = await root.evaluate(root => {
        const chips = root.querySelector('.tv-ledger-summary');
        const asks = [...root.querySelectorAll('p,span')].find(node => node.textContent === 'No open asks');
        const ledger = root.querySelector('.tv-ledger-card');
        const geometry = node => node?.getBoundingClientRect();
        const bodies = [...ledger.querySelectorAll('.tv-ledger-body:not([hidden])')];
        const bar = ledger.querySelector('.tv-trail');
        const bits = geometry(bar.lastElementChild).right - geometry(bar.firstElementChild).left;
        return {
          chips: chips.children.length, asksBelow: geometry(asks).top >= geometry(chips).bottom,
          asksAboveLedger: geometry(asks).bottom <= geometry(ledger).top, ledgerWidth: geometry(ledger).width,
          folds: bodies.map(body => ({ width: geometry(body).width, controlWidth: geometry(body.previousElementSibling).width,
            border: getComputedStyle(body).borderTopWidth, scroll: body.scrollWidth - body.clientWidth })),
          trail: geometry(bar).width, bits,
          planInner: bodies[1].clientWidth - 16,
        };
      });
      await root.locator('h1').scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(out, `quest-tab-${name}-${colorScheme}-${width}.png`) });
      await section.locator('.tv-trail').scrollIntoViewIfNeeded();
      await page.screenshot({ path: resolve(out, `ledger-folds-${name}-${colorScheme}-${width}.png`) });
      console.log(JSON.stringify({ name, colorScheme, width, ...widgetCheck, ...measure }));
      if (!before) {
        assert.equal(widgetCheck.border, '1px');
        assert(widgetCheck.gradient && widgetCheck.contrast >= 4.5, 'Widget must remain readable across themes');
        assert.equal(measure.chips, 4);
        assert(measure.asksBelow && measure.asksAboveLedger);
        assert.equal(measure.folds.length, 3);
        assert.equal(measure.folds[0].border, '0px');
        assert(measure.folds.every(fold => Math.abs(fold.width - fold.controlWidth) <= 1 && fold.scroll <= 1));
        assert(Math.abs(measure.trail - measure.planInner) <= 1 && Math.abs(measure.bits - measure.trail) <= 1,
          'The visible trail must use the full content width');
      }
      await context.close();
    }
  }
} finally { await browser.close(); }
