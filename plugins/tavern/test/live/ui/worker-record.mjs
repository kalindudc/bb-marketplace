import assert from 'node:assert/strict';

export async function openWorkerRecord(page, url, name) {
  await page.goto(url);
  await page.locator('.tv-row-main, .tv-quest-segment').click();
  const record = page.getByRole('region', { name: 'Worker record', exact: true });
  await record.getByRole('heading', { name, exact: true }).waitFor();
  return record;
}

const containingFold = label => label.locator('xpath=ancestor::details[1]');

export async function setFold(fold, open) {
  if (await fold.evaluate(node => node.open) !== open) await fold.locator('summary').first().click();
  await fold.locator(':scope > .tv-fold-body').waitFor({ state: open ? 'attached' : 'detached' });
}

export async function checkWorkerRecord(page, fixture, palette, save, note) {
  const cases = [];
  if (!fixture.workerThread) return cases;
  for (const width of [390, 720, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    const record = await openWorkerRecord(page, fixture.workerThread, fixture.workerName);
    const ledger = containingFold(page.getByText('Quest ledger', { exact: true }));
    const messages = record.getByText('Keeper messages', { exact: true });
    const reports = record.getByText('Handed-off reports', { exact: true });
    await setFold(containingFold(messages), false);
    await setFold(containingFold(reports), false);
    const order = await record.evaluate(node => Array.from(node.querySelectorAll('summary')).map(row => row.textContent.trim()));
    const before = await ledger.evaluate(node => ({ folded: !node.open, top: node.getBoundingClientRect().top }));
    const bottom = await record.evaluate(node => node.getBoundingClientRect().bottom);
    note(before.folded && before.top >= bottom && order.map(word => word.replace(/\s*\d+$/, '')).join('|') === 'Worker brief|Handed-off reports|Keeper messages|Reports|Status updates|Verdicts',
      'Worker record should lead, with the quest ledger folded', { palette, width, order, before, bottom });
    const reportHeading = record.getByText('Reports', { exact: true });
    const briefToggle = record.getByRole('button', { name: 'Show the whole brief', exact: true });
    await briefToggle.waitFor();
    if (width === 390) {
      note(await reportHeading.evaluate(node => node.getBoundingClientRect().bottom <= innerHeight),
        'The first report heading should fit on the first phone screen', { palette, width });
      const brief = record.locator('.tv-thread-brief');
      const previewHeight = await brief.evaluate(node => node.clientHeight);
      await briefToggle.focus();
      await page.keyboard.press('Enter');
      const collapse = record.getByRole('button', { name: 'Show less', exact: true, expanded: true });
      await collapse.waitFor();
      note(await brief.evaluate(node => node.clientHeight) > previewHeight, 'Opening the brief should expose more lines', { palette, width });
      await collapse.click();
      await briefToggle.waitFor();
    }
    const verdicts = containingFold(record.getByText('Verdicts', { exact: true }));
    await setFold(verdicts, true);
    await verdicts.getByText(`Rejected commit ${fixture.checkedCommit.slice(0, 9)}`, { exact: true }).waitFor();
    note(await record.getByText('scripted', { exact: true }).getAttribute('title') === 'tavern-fixture/scripted',
      'Show the short model name and keep the full model in its tooltip', { palette, width });
    await setFold(verdicts, false);
    await messages.locator('xpath=ancestor::summary').focus();
    await page.keyboard.press('Enter');
    await record.getByText('Compare the last two station readings.', { exact: true }).waitFor();
    await setFold(containingFold(reports), true);
    await record.getByText('The field log is ready.', { exact: true }).waitFor();
    const geometry = await record.evaluate(node => {
      const box = node.getBoundingClientRect();
      const heading = node.querySelector('h1');
      const copy = node.querySelector('.tv-thread-brief');
      return { overflow: node.scrollWidth - node.clientWidth, onScreen: box.left >= -1 && box.right <= innerWidth + 1,
        titleWeight: Number(getComputedStyle(heading).fontWeight), copyWeight: Number(getComputedStyle(copy).fontWeight) };
    });
    cases.push({ kind: 'worker-record', palette, width, ...geometry });
    note(geometry.overflow <= 1 && geometry.onScreen && geometry.titleWeight > geometry.copyWeight && geometry.copyWeight <= 500,
      'Worker record overflow or emphasis', { palette, width, ...geometry });
    if (width === 720) {
      await setFold(ledger, true);
      const reopened = await openWorkerRecord(page, fixture.workerThread, fixture.workerName);
      note(await ledger.evaluate(node => node.open), 'Worker quest ledger fold was not remembered', { palette, width });
      assert(await reopened.isVisible());
      await setFold(ledger, false);
    }
    await save(page, `worker-record-${palette}-${width}`);
    await setFold(containingFold(messages), false);
    await setFold(containingFold(reports), false);
  }
  return cases;
}
