import assert from 'node:assert/strict';
import { settleHost } from './composition.mjs';

const ready = locator => locator.waitFor({ state: 'visible', timeout: 15_000 });

export async function checkNewThread(page, fixture, palette, save, scratch) {
  const toggle = page.getByRole('button', { name: 'Quest', exact: true });
  const strip = page.locator('.tv-start-strip');
  const board = page.getByRole('list', { name: 'Active quests' });
  const editor = page.locator('[contenteditable="true"]').first();
  const pickerSelector = 'button[aria-label^="Provider, model and reasoning"] span[title]';
  const picker = page.locator(pickerSelector).first();
  const choosePreviousPicker = async () => {
    const button = page.getByRole('button', { name: /^Provider, model and reasoning/ }).first();
    await button.click();
    // The host can briefly display Codex before its default selection settles. Make a real provider change to Codex.
    await page.getByTitle('Claude Code', { exact: true }).click({ timeout: 15_000 });
    await ready(page.locator(`${pickerSelector}[title^="Claude Code:"]:not([title*="Loading"])`).first());
    await page.getByTitle('Codex', { exact: true }).click({ timeout: 15_000 });
    await ready(page.locator(`${pickerSelector}[title^="Codex:"]:not([title*="Loading"])`).first());
    const models = page.getByRole('listbox', { name: 'Models' });
    await models.getByRole('option', { name: /6\.2-Sol/i }).first().click({ timeout: 15_000 });
    if (await models.isVisible()) await page.keyboard.press('Escape');
    await models.waitFor({ state: 'hidden', timeout: 8_000 });
    return page.locator(`${pickerSelector}[title^="Codex:"][title*="6.2-Sol"]`).first().getAttribute('title', { timeout: 15_000 });
  };
  const restorePicker = async (title, phase) => {
    try {
      await page.waitForFunction(({ selector, title }) => document.querySelector(selector)?.getAttribute('title') === title,
        { selector: pickerSelector, title }, { timeout: 20_000 });
    } catch (error) {
      console.error('Picker did not restore:', { palette, width: page.viewportSize()?.width, phase, expected: title,
        actual: await picker.getAttribute('title', { timeout: 1000 }).catch(() => null), preview: await strip.textContent({ timeout: 1000 }).catch(() => null),
        remembered: await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('tavern:view:new-quest-pickers:')))) });
      throw error;
    }
  };
  const goal = 'Check the station spare batteries';
  const setGoal = async text => {
    await editor.focus();
    await editor.press('Meta+a');
    await editor.press('Backspace');
    await editor.press('End');
    if (text) await page.keyboard.insertText(text);
  };

  for (const width of [390, 1000, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(fixture.compose);
    await ready(toggle);
    await ready(board);
    await settleHost(board);
    assert.equal(await board.locator('li:visible').count(), width === 390 ? 3 : 5, 'The board cap is per viewport');
    const answer = board.getByRole('link', { name: /^Answer .*: Which readings should I share\?$/ }).first();
    assert.equal(await answer.getAttribute('href'), new URL(fixture.firstAnswer).pathname);
    const first = board.locator('li').first();
    assert.match(await first.textContent(), /Field report.*Needs you.*Which readings should I share\?/);
    if (width > 480) assert((await board.boundingBox()).y > (await editor.boundingBox()).y, 'The board belongs below the desktop composer');
    await save(page, `${palette}-new-thread-${width}-rest`);

    await setGoal(goal);
    const previousPicker = await choosePreviousPicker();
    await toggle.click();
    await ready(strip.getByText(/starts .*'s thread/));
    assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
    assert.match(await editor.textContent(), /Tavern.*Check the station/);
    await ready(strip.getByText(/Field station on /));
    await ready(page.locator(`${pickerSelector}[title^="Pi:"]:not([title*="Loading"])`).first());
    await ready(strip.getByTitle(/^Switched from Codex\./));
    assert(await board.isVisible(), 'The board stays open while a quest is drafted');
    const reflow = await strip.evaluate(el => el.scrollWidth - el.clientWidth);
    assert(reflow <= 1, `New thread preview overflows by ${reflow}px at ${width}px`);
    await save(page, `${palette}-new-thread-${width}-quest`);

    const rename = strip.getByRole('button', { name: /^Quest name:/ });
    await rename.press('Enter');
    await strip.getByRole('textbox', { name: 'Quest name' }).fill('Field batteries');
    await strip.getByRole('textbox', { name: 'Quest name' }).press('Enter');
    assert.match(await rename.getAttribute('aria-label'), /Field batteries/);
    await strip.getByRole('button', { name: /^Tell .* instead$/ }).click();
    await ready(strip.getByRole('button', { name: /^Send to / }));
    await restorePicker(previousPicker, 'Tell the Home Keeper instead');
    await save(page, `${palette}-new-thread-${width}-home`);

    await editor.focus();
    await editor.locator('[data-prompt-mention="true"]').first().evaluate(async pill => {
      const atom = pill.closest('[contenteditable="false"]') ?? pill;
      const parent = atom.parentNode;
      window.getSelection().collapse(parent, [...parent.childNodes].indexOf(atom) + 1);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await page.keyboard.press('Backspace');
    await strip.waitFor({ state: 'hidden', timeout: 8_000 });
    assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
    assert.match(await editor.textContent(), /Check the station/);

    await setGoal('');
    await toggle.click();
    await ready(strip.getByRole('alert').filter({ hasText: /Write the goal first/ }));
    await save(page, `${palette}-new-thread-${width}-empty-goal`);
    await toggle.click();
    await restorePicker(previousPicker, 'turn Quest off');
    if (width === 390) {
      await board.scrollIntoViewIfNeeded();
      await save(page, `${palette}-new-thread-${width}-board`);
    }
  }

  if (!scratch) return;
  const project = new URL(fixture.compose).pathname.split('/').at(-1);
  const pendingThreads = async () => JSON.parse(await scratch.bb('thread', 'list', '--project', project, '--json'))
    .filter(thread => thread.status === 'pending').length;
  const previousPicker = await picker.getAttribute('title');
  await setGoal(goal);
  await editor.press('Alt+Meta+t');
  await ready(strip.getByText(/starts .*'s thread/));
  await strip.getByRole('button', { name: /^Tell .* instead$/ }).click();
  await ready(strip.getByRole('button', { name: /^Send to / }));
  const pendingBefore = await pendingThreads();
  const attempts = [];
  const capture = async response => {
    if (response.request().method() === 'POST' && /threads/.test(new URL(response.url()).pathname)) {
      attempts.push({ path: new URL(response.url()).pathname, status: response.status(), body: (await response.text()).slice(0, 500) });
    }
  };
  page.on('response', capture);
  try {
    await editor.press('Enter');
    await ready(page.getByText(/Enter doesn't send to the home Keeper/));
  } catch (error) {
    console.error('Home draft Enter:', { attempts, url: page.url(), picker: await picker.getAttribute('title').catch(() => null),
      copy: (await page.locator('body').innerText()).slice(-2500) });
    await save(page, `${palette}-new-thread-home-enter-failed`);
    throw error;
  } finally { page.off('response', capture); }
  assert(await editor.isVisible(), 'The rejected send stays on the draft');
  console.log(`Native Enter on a Home Keeper draft was refused and kept the draft. Pending threads: ${pendingBefore} before, ${await pendingThreads()} after.`);
  await strip.getByRole('button', { name: /^Send to / }).click();
  const sent = strip.getByRole('status').filter({ hasText: /Sent to .* at/ });
  await ready(sent);

  await setGoal('Check the next field report');
  await toggle.click();
  await strip.getByRole('button', { name: /^Tell .* instead$/ }).click();
  const sendHome = strip.getByRole('button', { name: /^Send to / });
  await ready(sendHome);
  await page.waitForFunction(() => document.querySelector('.tv-start-strip button.pri:not(:disabled)'));
  await editor.press('Alt+Meta+Enter');
  await ready(sent);
  console.log('Option-Command-Enter sent to the healthy Home Keeper.');

  await restorePicker(previousPicker, 'after Home Keeper send');
  await setGoal(goal);
  await toggle.click();
  await ready(strip.getByText(/starts .*'s thread/));
  await ready(strip.getByText(/Field station on /));
  const rename = strip.getByRole('button', { name: /^Quest name:/ });
  await settleHost(rename);
  await rename.press('Enter');
  try {
    await ready(strip.getByRole('textbox', { name: 'Quest name' }));
  } catch (error) {
    console.error('Quest rename did not open:', { preview: await strip.textContent(), picker: await picker.getAttribute('title'),
      active: await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 300)) });
    throw error;
  }
  await strip.getByRole('textbox', { name: 'Quest name' }).fill('Field batteries');
  await strip.getByRole('textbox', { name: 'Quest name' }).press('Enter');
  await editor.press('Enter');
  await page.waitForURL(/\/threads\//, { timeout: 20_000 });
  await ready(page.getByText(/· Field batteries/).first());
  await page.goto(fixture.compose);
  await restorePicker(previousPicker, 'after quest starts');
  console.log(`Native Enter started a quest; the next draft picker reads "${previousPicker}".`);
}
