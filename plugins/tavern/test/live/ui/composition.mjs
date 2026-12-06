export async function settleHost(locator) {
  await locator.evaluate(async element => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(animation => animation instanceof CSSTransition &&
      (animation.effect?.target?.contains(element) || animation.transitionProperty === 'width' || animation.transitionProperty === 'transform'))
      .map(animation => animation.finished.catch(() => {})));
  });
}

export async function measureInsightCharts(root, note, base) {
  const charts = await root.evaluate(async el => {
    await document.fonts.ready;
    return [...el.querySelectorAll('.tv-insight-panel svg[role="img"]')].map(svg => {
      const panel = svg.closest('.tv-insight-panel');
      const bounds = [svg, panel].map(node => node.getBoundingClientRect());
      const labels = [...svg.querySelectorAll('text')].map(node => {
        const box = node.getBoundingClientRect();
        const clipped = bounds.some(b => box.left < b.left - 0.5 || box.right > b.right + 0.5 ||
          box.top < b.top - 0.5 || box.bottom > b.bottom + 0.5);
        return { text: node.textContent, height: box.height, clipped };
      });
      return { panel: panel.getAttribute('aria-label'), chartWidth: bounds[0].width,
        chartHeight: bounds[0].height, labels };
    });
  });
  for (const { labels, ...chart } of charts) for (const label of labels) {
    note(label.height >= 9 && label.height <= 16 && !label.clipped, 'Chart text is clipped or is not 9–16 px tall', { ...base, ...chart, ...label });
  }
  return charts;
}

export async function checkInsights(page, path, palette, save, note, expectCharts = false) {
  for (const width of [390, 1000, 1400, 1900]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(path);
    const root = page.locator('.tv-insights');
    const tabs = root.getByRole('group', { name: 'Insights tabs' });
    for (const name of ['Overview', 'Spend', 'Activity']) {
      await tabs.getByRole('button', { name, exact: true }).click();
      const loaded = name === 'Overview' ? root.getByRole('term').first() : root.getByRole('heading', {
        name: name === 'Spend' ? 'Spend by day' : 'Automatic activity', exact: true,
      });
      await loaded.waitFor({ state: 'visible' });
      await settleHost(root);
      const measured = await root.evaluate(el => {
        const surface = el.closest('.tv-surface');
        const title = el.querySelector('h1').getBoundingClientRect();
        const wide = el.getBoundingClientRect();
        const buttons = [...el.querySelectorAll('.tv-title-actions button')].map(button => button.getBoundingClientRect());
        return { overflow: surface.scrollWidth - surface.clientWidth, bodyOverflow: el.scrollWidth - el.clientWidth,
          clipped: buttons.some(box => box.left < wide.left - 1 || box.right > wide.right + 1),
          sameRow: buttons.every(box => box.top < title.bottom && box.bottom > title.top) };
      });
      const base = { kind: 'insights', width, palette, tab: name, ...measured };
      note(measured.overflow <= 1 && measured.bodyOverflow <= 1 && !measured.clipped, 'Insights overflows or clips its controls', base);
      note(width === 390 || measured.sameRow, 'Insights actions do not align with the title', base);
      const charts = await measureInsightCharts(root, note, base);
      if (expectCharts && name !== 'Activity') {
        const panel = name === 'Overview' ? 'Your attention' : 'Spend by day';
        note(charts.some(chart => chart.panel === panel && chart.labels.length > 0), 'No chart labels measured in the seeded chart', { ...base, panel });
      }
      console.log(JSON.stringify({ ...base, charts }));
      if (palette.startsWith('gruve-')) await save(page, `insights-${name.toLowerCase()}-${palette}-${width}`);
    }
    const range = root.getByRole('group', { name: 'Range' });
    await range.getByRole('button', { name: '90d', exact: true }).click();
    await page.reload();
    await range.getByRole('button', { name: '90d', exact: true, pressed: true }).waitFor({ state: 'visible' });
    await tabs.getByRole('button', { name: 'Activity', exact: true, pressed: true }).waitFor({ state: 'visible' });
    await range.getByRole('button', { name: '30d', exact: true }).click();
  }
}

export async function checkHeaders(page, fixture, save, note, baseline = false) {
  const cases = [
    ['quest-tab', fixture.homeThread, '.tv-thread-ledger', 'h1', /^(Pause quest|Open quest(?: page)?|Open home)$/],
    ['quest', fixture.quest, '.tv-quest-goal', 'h1', /^(Pause quest|More quest actions)$/],
    ['outpost', fixture.outpost, '.tv-quest-goal', 'h1', /^(Pause quest|More outpost actions)$/],
    ['home', fixture.home, '.tv-surface', '#tv-home-goal', /^(Pause quest|Replace Home Keeper|Message .+)$/],
    ['common-room', fixture.room, '.tv-surface', 'h2', /^(Open Home Keeper space|Open home|Replace Home Keeper|Replace)$/],
    ['settings', fixture.settings, '.tv-settings', 'h2', /^(Verify saved command approvals|Re-check pins)$/],
    ['settings-setup', fixture.settings, '.tv-setup-notice', 'h3', /^(Set up with an agent|Import a settings file|Not now)$/],
    ['settings-export', fixture.settings, '.tv-setting-fold-body', 'h3', /^(Download TOML|Copy TOML)$/],
  ];
  for (const width of [390, 1000, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, path, selector, heading, actions] of cases) {
      await page.goto(path);
      if (name === 'settings-export') {
        const fold = page.locator('details.tv-setting-fold').filter({ has: page.getByText('TOML export and import', { exact: true }) });
        await fold.locator('summary').waitFor({ state: 'visible' });
        if (await fold.getAttribute('open') === null) await fold.locator('summary').click();
      }
      const surface = page.locator(selector);
      if (name === 'quest-tab' && !(await surface.isVisible())) await page.locator('.tv-quest-segment').click();
      await surface.waitFor({ state: 'visible' });
      const title = name === 'common-room' ? surface.locator(heading).filter({ hasText: /^Home Keeper$/ })
        : name === 'settings' ? baseline ? page.getByText('Tavern settings', { exact: true }).first()
          : surface.locator(heading).filter({ hasText: /^Command approvals$/ }) : surface.locator(heading).first();
      await title.waitFor({ state: 'visible' });
      const controls = baseline ? surface : title.locator('..').locator('.tv-title-actions');
      const buttons = controls.getByRole('button', { name: actions }).or(controls.getByRole('link', { name: actions }));
      await buttons.first().waitFor({ state: 'visible' });
      if (!baseline) {
        const expected = { 'quest-tab': 2, quest: 2, outpost: 2, home: 3, 'common-room': 2, settings: 1,
          'settings-setup': 3, 'settings-export': 2 }[name];
        await buttons.nth(expected - 1).waitFor({ state: 'visible', timeout: 8_000 });
        note(await buttons.count() === expected, 'Header action is outside the title group', { kind: 'composition', name, width, expected });
      }
      await settleHost(surface);
      if (name === 'common-room' || name.startsWith('settings')) await title.scrollIntoViewIfNeeded();
      const titleBox = await title.boundingBox();
      const boxes = await Promise.all((await buttons.all()).map(button => button.boundingBox()));
      const group = await surface.boundingBox();
      const sameRow = boxes.length > 0 && boxes.every(box => box &&
        Math.min(box.y + box.height, titleBox.y + titleBox.height) > Math.max(box.y, titleBox.y));
      const inside = boxes.every(box => box && box.x >= group.x - 1 && box.x + box.width <= Math.min(width, group.x + group.width) + 1);
      const fit = baseline ? null : await title.evaluate(heading => {
        const row = heading.closest('.tv-title-row');
        const actions = row.querySelector('.tv-title-actions');
        const style = getComputedStyle(row), actionStyle = getComputedStyle(actions);
        const minimum = document.createElement('span');
        minimum.style.cssText = 'position:absolute;visibility:hidden;width:8ch';
        heading.append(minimum);
        const titleWidth = minimum.getBoundingClientRect().width;
        minimum.remove();
        const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
        const width = row.clientWidth - padding;
        const required = titleWidth + Number.parseFloat(style.columnGap) +
          [...actions.children].reduce((sum, el) => sum + el.getBoundingClientRect().width, 0) +
          Math.max(0, actions.children.length - 1) * Number.parseFloat(actionStyle.columnGap);
        return { width, required };
      });
      const wrapped = boxes.every(box => box && box.y >= titleBox.y + titleBox.height - 1);
      note(inside, 'Header action is clipped', { kind: 'composition', name, width });
      note(sameRow || (width === 390 && (baseline || wrapped && fit.width < fit.required + 1)),
        'Header actions do not align with the title', { kind: 'composition', name, width, fit, wrapped });
      console.log(JSON.stringify({ kind: 'composition', name, width, group, titleBox, boxes, inside, sameRow, fit, wrapped }));
      if (name === 'common-room' || ['quest-tab', 'quest', 'outpost'].includes(name)) {
        const gaps = await page.evaluate(isRoom => {
          const gap = (row, mark, label) => {
            const icon = row?.querySelector(mark);
            const text = row?.querySelector(label);
            if (!icon?.checkVisibility({ visibilityProperty: true }) || !text?.checkVisibility({ visibilityProperty: true })) return null;
            const a = icon.getBoundingClientRect(), b = text.getBoundingClientRect();
            if (b.right <= 0 || b.left >= innerWidth) return null;
            const rtl = getComputedStyle(row).direction === 'rtl';
            return { label: text.textContent, gap: rtl ? a.left - b.right : b.left - a.right, labelWidth: b.width };
          };
          const home = [...document.querySelectorAll('.tv-surface-nav .tv-nav-top')].find(element => element.textContent.startsWith('Home Keeper'));
          const reference = gap(home, '.tv-class-icon', '.tv-nav-name');
          const rows = isRoom ? [...document.querySelectorAll('.tv-room-name, .tv-surface-nav .tv-nav-quest .tv-crest-label')]
            : [...document.querySelectorAll('.tv-title-row h1.tv-crest-label')];
          return { reference, rows: rows.map(element => gap(element, '.tv-quest-crest', '.tv-nav-name, strong, h1 > span')).filter(Boolean) };
        }, name === 'common-room');
        if (!baseline) note(gaps.rows.length > 0, 'No visible crest and label measured', { kind: 'composition', name, width });
        for (const row of gaps.rows) {
          const labelGap = name === 'common-room' ? gaps.reference?.gap ?? 14 : 6;
          note(row.labelWidth > 0 && row.gap >= labelGap - 1, 'Crest or icon touches its label', { kind: 'composition', name, width, ...row, labelGap });
        }
        console.log(JSON.stringify({ kind: 'icon-gaps', name, width, ...gaps }));
      }
      await save(page, `header-${name}-gruve-dark-${width}`);
    }
  }
}
