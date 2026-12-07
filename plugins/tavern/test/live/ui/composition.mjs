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
      if (expectCharts && name === 'Activity') {
        const more = root.getByRole('button', { name: /^Show more of Raven reply sent/ }).first();
        await more.waitFor({ state: 'visible' });
        await more.focus();
        await page.keyboard.press('Enter');
        const less = root.getByRole('button', { name: /^Show less of Raven reply sent/ }).first();
        note(await less.getAttribute('aria-expanded') === 'true', 'Long activity cannot be opened with the keyboard', base);
        await page.keyboard.press('Enter');
        note(await more.getAttribute('aria-expanded') === 'false', 'Long activity cannot be folded again', base);
      }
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

export async function checkEndedDetails(page, path, palette, save, note) {
  for (const width of [390, 1000, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(path);
    const details = page.getByRole('complementary', { name: 'Quest details' });
    await details.getByText('Charter', { exact: true }).waitFor({ state: 'visible' });
    await details.getByText('Loading quest details…').waitFor({ state: 'hidden' });
    const history = page.getByRole('region', { name: 'History' });
    const historyFold = history.locator('details').filter({ has: page.getByText('History', { exact: true }) }).first();
    if (await historyFold.count() && await historyFold.getAttribute('open') === null) await historyFold.locator('summary').click();
    const row = history.locator('li').filter({ hasText: 'Keeper check' }).locator('.tv-record-text[data-content]');
    await row.waitFor({ state: 'visible' });
    await settleHost(details);
    const base = { kind: 'ended-details-and-history', width, palette };
    const folds = await details.locator('.tv-pane-content > details > summary strong').allTextContents();
    note(folds.join(', ') === 'Charter', 'Empty ended folds are visible or the charter is missing', { ...base, folds });
    const overflow = await row.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = node.getBoundingClientRect();
      return Math.max(0, ...[...range.getClientRects()].map(line => Math.max(box.left - line.left, line.right - box.right)));
    });
    note(overflow <= 1, 'History text spills outside its row', { ...base, overflow });
    if (palette.startsWith('gruve-')) {
      await row.scrollIntoViewIfNeeded();
      await save(page, `history-wrapping-${palette}-${width}`);
      await details.scrollIntoViewIfNeeded();
      await save(page, `ended-details-${palette}-${width}`);
    }
  }
}

export async function checkSettingsTargets(page, path, palette, save, note) {
  for (const width of [390, 1000, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(path);
    const approvals = page.getByRole('group', { name: 'Always ask me' });
    const boxes = approvals.getByRole('checkbox');
    await boxes.first().waitFor({ state: 'visible' });
    await settleHost(approvals);
    const targets = boxes.or(page.getByRole('checkbox', { name: 'Changed from default' }));
    const sizes = await targets.evaluateAll(inputs => inputs.map(input => {
      const { width, height } = input.getBoundingClientRect();
      return { width, height };
    }));
    note(sizes.length === 5 && sizes.every(size => size.width >= 24 && size.height >= 24),
      'A settings checkbox target is smaller than 24 px', { kind: 'settings-targets', width, palette, sizes });
    if (palette.startsWith('gruve-')) {
      await approvals.scrollIntoViewIfNeeded();
      await save(page, `settings-targets-${palette}-${width}`);
    }
  }
}

async function measureHeader(page, surface, title, buttons, baseline, name, width) {
  const deadline = Date.now() + 8_000;
  console.log(JSON.stringify({ kind: 'header-measure', name, width }));
  do {
    const [surfaces, titles, controls] = await Promise.all([surface.elementHandles(), title.elementHandles(), buttons.elementHandles()]);
    const [group] = surfaces, [heading] = titles;
    // The host can replace a tab between Playwright calls; measure only one attached render.
    const geometry = await page.evaluate(async ({ group, heading, controls, baseline }) => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (!group?.isConnected || !heading?.isConnected || !controls.length ||
        !controls.every(button => group.contains(button)) || (!baseline && !group.contains(heading))) return null;
      const rect = element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      const groupBox = rect(group), titleBox = rect(heading), boxes = controls.map(rect);
      if (![groupBox, titleBox, ...boxes].every(box => box.width > 0 && box.height > 0)) return null;
      let fit = null;
      if (!baseline) {
        const row = heading.closest('.tv-title-row');
        const actions = row.querySelector('.tv-title-actions');
        const style = getComputedStyle(row), actionStyle = getComputedStyle(actions);
        const minimum = document.createElement('span');
        minimum.style.cssText = 'position:absolute;visibility:hidden;width:8ch';
        heading.append(minimum);
        const titleWidth = minimum.getBoundingClientRect().width;
        minimum.remove();
        const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
        const required = titleWidth + Number.parseFloat(style.columnGap) +
          [...actions.children].reduce((sum, el) => sum + el.getBoundingClientRect().width, 0) +
          Math.max(0, actions.children.length - 1) * Number.parseFloat(actionStyle.columnGap);
        fit = { width: row.clientWidth - padding, required };
      }
      return { group: groupBox, titleBox, boxes, fit };
    }, { group, heading, controls, baseline });
    await Promise.all([...surfaces, ...titles, ...controls].map(handle => handle.dispose()));
    if (geometry) return geometry;
    console.log(JSON.stringify({ kind: 'header-remount', name, width }));
  } while (Date.now() < deadline);
  throw new Error(`Could not measure an attached ${name} header at ${width}px`);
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
      if (name === 'quest-tab' && !(await surface.isVisible())) await page.locator('.tv-row-main, .tv-quest-segment').click();
      await surface.waitFor({ state: 'visible' });
      const title = name === 'common-room' ? surface.locator(heading).filter({ hasText: /^Home Keeper$/ })
        : name === 'settings' ? baseline ? page.getByText('Tavern settings', { exact: true }).first()
          : surface.locator(heading).filter({ hasText: /^Command approvals$/ }) : surface.locator(heading).first();
      await title.waitFor({ state: 'visible' });
      const controls = baseline ? surface : title.locator('..').locator('.tv-title-actions');
      const buttons = controls.getByRole('button', { name: actions }).or(controls.getByRole('link', { name: actions }));
      await buttons.first().waitFor({ state: 'visible' });
      const expected = { 'quest-tab': 2, quest: 2, outpost: 2, home: 3, 'common-room': 2, settings: 1,
        'settings-setup': 3, 'settings-export': 2 }[name];
      if (!baseline) await buttons.nth(expected - 1).waitFor({ state: 'visible', timeout: 8_000 });
      await settleHost(surface);
      if (name === 'common-room' || name.startsWith('settings')) await title.scrollIntoViewIfNeeded();
      const { group, titleBox, boxes, fit } = await measureHeader(page, surface, title, buttons, baseline, name, width);
      if (!baseline) note(boxes.length === expected, 'Header action is outside the title group', { kind: 'composition', name, width, expected });
      const sameRow = boxes.length > 0 && boxes.every(box => box &&
        Math.min(box.y + box.height, titleBox.y + titleBox.height) > Math.max(box.y, titleBox.y));
      const inside = boxes.every(box => box && box.x >= group.x - 1 && box.x + box.width <= Math.min(width, group.x + group.width) + 1);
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
          return { reference, rows: rows.map(element => gap(element, '.tv-quest-crest', '.tv-nav-name, .tv-quest-name, strong, h1 > span')).filter(Boolean) };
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

export async function checkEmphasis(page, fixture, palette, note) {
  const limit = 0.20;
  const cases = [
    ['common-room', fixture.room, '.tv-surface .tv-room-grid'],
    ['home', fixture.home, '#tv-home-goal'],
    ['quest', fixture.quest, '.tv-quest-goal h1'],
    ['sidebar', fixture.quest, '.tv-surface-nav .tv-nav-ended'],
  ];
  for (const width of [390, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, path, ready] of cases) {
      await page.goto(path);
      const sidebar = name === 'sidebar';
      if (sidebar) {
        const toggle = page.getByRole('button', { name: /^Toggle sidebar/i }).first();
        if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
        const fold = page.locator('.tv-surface-nav .tv-nav-done');
        await fold.locator('summary').waitFor({ state: 'visible' });
        if (await fold.getAttribute('open') === null) await fold.locator('summary').click();
      }
      await page.locator(ready).first().waitFor({ state: 'visible' });
      const root = page.locator(sidebar ? '.tv-surface-nav' : '.tv-surface');
      await settleHost(root);
      const facts = await root.evaluate((element, sidebar) => {
        const intersects = (a, b, horizontal = true, vertical = true) => ({
          left: horizontal ? Math.max(a.left, b.left) : a.left,
          right: horizontal ? Math.min(a.right, b.right) : a.right,
          top: vertical ? Math.max(a.top, b.top) : a.top,
          bottom: vertical ? Math.min(a.bottom, b.bottom) : a.bottom,
        });
        const positive = box => box.right > box.left && box.bottom > box.top;
        const viewport = { left: 0, right: innerWidth, top: 0, bottom: innerHeight };
        const range = document.createRange();
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let visible = 0, strong = 0;
        while (walker.nextNode()) {
          const text = walker.currentNode;
          const parent = text.parentElement;
          if (!text.data.trim() || parent.closest('.sr, option, script, style') ||
              !parent.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
          let clip = viewport;
          for (let node = parent; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
            clip = intersects(clip, node.getBoundingClientRect(), style.overflowX !== 'visible', style.overflowY !== 'visible');
          }
          range.selectNodeContents(text);
          if (![...range.getClientRects()].some(rect => positive(intersects(clip, rect)))) continue;
          visible++;
          if (Number(getComputedStyle(parent).fontWeight) >= 600) strong++;
        }
        const names = sidebar ? [...element.querySelectorAll('.tv-nav-row .tv-nav-name')].map(name => {
          const row = name.closest('.tv-nav-row');
          const current = row.getAttribute('aria-current') === 'page';
          const count = row.matches('.tv-nav-top, .tv-nav-quest') ? row.querySelector(':scope > .tv-nav-count') : null;
          const needs = Number(count?.querySelector('[aria-hidden=true]')?.textContent) > 0;
          const label = name.querySelector('.tv-quest-name-text') ?? name;
          return { label: label.textContent.trim(), current, needs, countWeight: count && Number(getComputedStyle(count).fontWeight),
            weight: Number(getComputedStyle(label).fontWeight) };
        }) : [];
        return { visible, strong, names };
      }, sidebar);
      const { visible, strong, names } = facts;
      const base = { kind: 'emphasis', name, width, palette, visible, strong, ratio: visible ? strong / visible : null };
      note(visible > 0 && strong <= limit * visible, 'Too much strong text for the visible surface', base);
      if (sidebar) {
        note(names.some(row => row.current) && names.some(row => row.needs) && names.some(row => !row.current && !row.needs),
          'Sidebar fixture did not cover current, needs-you and quiet rows', base);
        for (const row of names) {
          note(row.weight === (row.current || row.needs ? 600 : 400), 'Sidebar name has the wrong weight', { ...base, ...row });
          if (row.countWeight !== null) note(row.countWeight === (row.needs ? 600 : 400), 'Sidebar attention count has the wrong weight', { ...base, ...row });
        }
      }
      console.log(JSON.stringify({ ...base, ...(sidebar ? { names } : {}) }));
    }
  }
}

/** The sidebar on real data shapes: one-line rows, a fixed Ended header, quiet ended rows, numbers that never clip and the hearth's name. */
export async function checkSidebar(page, fixture, save, note, reducedMotion) {
  for (const width of [1000, 1400]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(fixture.room);
    const nav = page.locator('nav.tv-surface-nav');
    await nav.waitFor({ state: 'attached' });
    // The phone width collapses bb's sidebar and bb keeps it collapsed; open it again for the desktop check.
    const toggle = page.getByRole('button', { name: /^Toggle sidebar/i }).first();
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await nav.waitFor({ state: 'visible' });
    await settleHost(nav);
    const fold = nav.locator('details.tv-nav-done');
    await fold.waitFor({ state: 'attached' });
    if (await fold.getAttribute('open') === null) await fold.locator('summary').click();
    await nav.locator('.tv-nav-ended').first().waitFor({ state: 'visible' });
    await settleHost(nav);
    const facts = await nav.evaluate(element => {
      const lines = node => {
        const style = getComputedStyle(node);
        const height = Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.45;
        return Math.round(node.getBoundingClientRect().height / height);
      };
      const names = [...element.querySelectorAll('.tv-nav-row .tv-nav-name')].map(name => ({ text: name.textContent.trim(),
        lines: lines(name), width: Math.round(name.getBoundingClientRect().width) }));
      const ended = [...element.querySelectorAll('.tv-nav-ended')].map(row => {
        const box = row.getBoundingClientRect();
        const twin = row.querySelector('.tv-twin');
        const tb = twin?.getBoundingClientRect();
        return { text: row.textContent.trim(), progress: !!row.querySelector('.tv-nav-progress'), state: !!row.querySelector('.tv-nav-state'),
          mark: !!row.querySelector('.tv-ended-mark'), badge: !!row.querySelector('.tv-nav-crest .tv-state'),
          twin: twin && { clipped: twin.scrollWidth > twin.clientWidth + 1 || tb.left < box.left - 1 || tb.right > box.right + 1, text: twin.textContent } };
      });
      const room = element.querySelector('.tv-nav-top');
      const hearth = room?.querySelector('.tv-hearth-mark');
      const summary = element.querySelector('.tv-nav-done > summary .tv-nav-name');
      return { names, ended, summary: summary && { text: summary.textContent, width: Math.round(summary.getBoundingClientRect().width) },
        hearth: hearth && { lit: hearth.dataset.lit, name: room.textContent.replace(/\s+/g, ' ').trim(),
          animating: hearth.getAnimations({ subtree: true }).length } };
    });
    const base = { kind: 'sidebar', width, reducedMotion };
    for (const name of facts.names) note(name.lines <= 1 && name.width >= 40, 'Sidebar row text wraps or sits in the icon column', { ...base, ...name });
    note(facts.summary?.text === 'Ended' && facts.summary.width >= 40, 'Ended fold header is clipped', { ...base, summary: facts.summary });
    note(facts.ended.length > 0, 'No ended rows to check', base);
    for (const row of facts.ended) {
      note(!row.progress && !row.state && !row.badge && row.mark, 'Ended row repeats state or carries progress', { ...base, ...row });
      if (row.twin) note(!row.twin.clipped, 'Quest number is clipped', { ...base, ...row });
    }
    note(facts.ended.filter(row => row.twin).length >= 2, 'Shared names are missing their numbers', base);
    note(facts.ended.some(row => /retired/.test(row.text)), 'Retired outpost is not marked retired', base);
    note(!!facts.hearth && /hearth (lit|unlit)/.test(facts.hearth.name), 'Common room hearth has no accessible state', { ...base, hearth: facts.hearth });
    if (reducedMotion === 'reduce') note(facts.hearth?.animating === 0, 'Hearth moves under reduced motion', { ...base, hearth: facts.hearth });
    console.log(JSON.stringify({ ...base, ...facts }));
    if (reducedMotion !== 'reduce') await save(page, `sidebar-gruve-dark-${width}`);
  }
}
