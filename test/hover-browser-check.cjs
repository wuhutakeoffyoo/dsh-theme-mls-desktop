// Run with playwright-cli run-code --filename after loading the offline hover
// fixture and taking a fresh snapshot. Uses the real browser's CSS engine.
async (page) => {
  let checks = 0;
  const assert = (condition, message) => { checks++; if (!condition) throw new Error(message); };
  const state = async (id) => page.locator('#' + id).evaluate(el => {
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    return { shadow: s.boxShadow, filter: s.filter, transform: s.transform,
      color: s.color, background: s.backgroundColor, border: s.borderColor,
      image: s.backgroundImage, edge: s.getPropertyValue('--mar-hover-edge').trim(),
      fill: s.fill, outline: [s.outlineStyle, s.outlineWidth],
      focus: el.matches(':focus-visible'),
      rect: [r.x + scrollX, r.y + scrollY, r.width, r.height],
      viewportRect: [r.x, r.y, r.width, r.height] };
  });
  const clear = async () => { await page.mouse.move(2, 2); await page.evaluate(() => document.activeElement?.blur()); };
  const sameRect = (a, b) => a.every((n, i) => Math.abs(n - b[i]) < .01);
  assert(await page.evaluate(() => matchMedia('(hover:hover) and (pointer:fine)').matches), 'fixture needs a fine hover pointer');
  const modes = [];
  for (const light of [false, true]) {
    await clear();
    await page.evaluate(light => {
      document.body.classList.toggle('mar-bg-light', light);
      document.documentElement.style.colorScheme = light ? 'light' : 'dark';
    }, light);
    const ids = ['neutral', 'primary', 'token', 'selectedRow', 'nav', 'selectedNav', 'entry',
      'segment', 'segmentOff', 'swatch', 'swatchOff', 'switch', 'text', 'select', 'summary', 'tree', 'fixedOwner'];
    for (const id of ids) {
      await clear();
      const before = await state(id);
      await page.locator('#' + id).hover();
      const after = await state(id);
      assert(after.shadow !== before.shadow, `${light ? 'light' : 'dark'} ${id}: no hover paint`);
      assert(after.filter === before.filter && after.transform === before.transform, `${id}: filter/transform changed`);
      assert(sameRect(before.rect, after.rect), `${id}: hover moved/resized the control`);
      if (['neutral', 'primary', 'token', 'segment', 'swatch', 'swatchOff'].includes(id)) {
        assert(after.color === before.color, `${id}: hover dimmed its text`);
      }
      if (id === 'swatch') {
        assert(after.edge.includes('2px') && after.shadow.includes('2px inset'), 'selected swatch lost its inset selection ring');
        assert(after.image !== 'none' && after.image === before.image, 'swatch artwork was replaced by the hover paint');
      }
      if (id === 'selectedNav') assert(after.shadow.includes('2px 0px 0px 0px inset'), 'selected navigation lost its edge marker');
    }
    for (const id of ['disabled', 'ariaDisabled', 'disabledChild', 'plain', 'classLookalike']) {
      await clear(); const before = await state(id);
      await page.locator('#' + id).hover();
      assert((await state(id)).shadow === before.shadow, `${id}: disabled/static content gained hover paint`);
    }
    await clear();
    await page.locator('#rowLabel').hover();
    assert((await state('row')).shadow !== 'none', 'row label should activate the whole actual session row');
    assert((await state('rowLabel')).shadow === 'none', 'a class-name lookalike became its own hover target');
    await page.locator('#action').hover();
    assert((await state('row')).shadow === 'none', 'parent row and nested action both received paint');
    assert((await state('action')).shadow !== 'none', 'nested action has no local hover paint');
    await page.locator('#selectedAction').hover();
    assert((await state('selectedRow')).shadow === 'none', 'selected row and nested action both received paint');
    assert((await state('selectedAction')).shadow !== 'none', 'selected nested action has no local feedback');
    await clear(); const fixedBefore = await state('fixed');
    await page.locator('#fixedOwner').hover();
    assert(sameRect(fixedBefore.viewportRect, (await state('fixed')).viewportRect), 'fixed descendant moved into a new containing block');
    await clear();
    await page.evaluate(() => { document.body.tabIndex = -1; document.body.focus(); });
    await page.keyboard.press('Tab');
    const focus = await state('neutral');
    assert(focus.focus, 'keyboard focus fixture did not enter focus-visible');
    await page.locator('#neutral').hover();
    assert((await state('neutral')).shadow === focus.shadow, 'hover erased the keyboard focus shadow');
    await clear();
    await page.evaluate(() => document.body.classList.add('mar-motion-off'));
    await page.locator('#primary').hover();
    assert((await state('primary')).shadow !== 'none', 'motion-off unexpectedly disabled static hover feedback');
    await page.evaluate(() => document.body.classList.remove('mar-motion-off'));
    await clear();
    const moreBase = await state('workspaceMore'), newBase = await state('workspaceNew');
    const wrapper = await state('workspaceAnchor');
    assert(wrapper.background === 'rgba(0, 0, 0, 0)' && wrapper.image === 'none' && wrapper.shadow === 'none',
      'workspace Menu wrapper retained its contrasting plate');
    assert(moreBase.background === 'rgba(0, 0, 0, 0)' && moreBase.background === newBase.background,
      'workspace ellipsis/new-chat resting faces differ');
    assert(moreBase.color === newBase.color, 'workspace icon inks differ');
    assert(moreBase.rect[2] === 16 && moreBase.rect[3] === 16 && newBase.rect[2] === 16 && newBase.rect[3] === 16,
      'workspace native icon hit-area geometry changed');
    assert((await state('workspaceNewSvg')).fill === 'none', 'stroke-based new-chat SVG was forcibly filled');
    let moreHover;
    for (const id of ['workspaceMore', 'workspaceNew']) {
      await clear(); await page.locator('#' + id).hover();
      const s = await state(id);
      assert(s.shadow !== 'none' && s.background === 'rgba(0, 0, 0, 0)', `${id}: hover became an opaque plate`);
      if (id === 'workspaceMore') moreHover = s;
      else assert(s.shadow === moreHover.shadow && s.color === moreHover.color, 'workspace sibling hover styles differ');
    }
    await clear();
    await page.evaluate(() => {
      document.querySelector('#workspaceMore').setAttribute('aria-expanded', 'true');
      document.querySelector('#workspace').classList.add('qa_menuOpen');
    });
    const open = await state('workspaceMore');
    assert(open.background.startsWith('rgba(') && !open.background.endsWith(', 1)'), 'open menu trigger became opaque');
    assert((await state('workspaceAnchor')).background === 'rgba(0, 0, 0, 0)', 'open menu wrapper became opaque');
    for (const id of ['unrelatedMore', 'portalItem']) {
      assert((await state(id)).background === 'rgb(198, 190, 177)', `${id}: workspace fix leaked outside its action strip`);
    }
    await page.evaluate(() => {
      document.querySelector('#workspaceMore').setAttribute('aria-expanded', 'false');
      document.querySelector('#workspace').classList.remove('qa_menuOpen');
    });
    await page.keyboard.press('Tab');
    await page.locator('#workspaceMore').focus();
    const workspaceFocus = await state('workspaceMore');
    assert(workspaceFocus.focus && workspaceFocus.outline[0] === 'solid' && workspaceFocus.outline[1] === '1px',
      'workspace icon lost its keyboard focus indicator');
    await clear();
    // Compare with ONLY this workspace fix removed, preserving all prior theme
    // and shared-hover behavior. New-chat must be byte-for-byte identical in
    // rest, hover, keyboard-focus and disabled computed styles.
    const newChatStates = async () => {
      const values = {};
      for (const mode of ['rest', 'hover', 'focus', 'disabled']) {
        await clear();
        await page.locator('#workspaceNew').evaluate((el, mode) => { el.disabled = mode === 'disabled'; }, mode);
        if (mode === 'hover') await page.locator('#workspaceNew').hover();
        if (mode === 'focus') { await page.keyboard.press('Tab'); await page.locator('#workspaceNew').focus(); }
        const { viewportRect, ...computed } = await state('workspaceNew');
        values[mode] = computed;
      }
      await page.locator('#workspaceNew').evaluate(el => { el.disabled = false; });
      await clear();
      return values;
    };
    const withFix = await newChatStates();
    await page.evaluate(() => {
      const sheet = [...document.querySelectorAll('style')].find(el => el.textContent.includes('/* Workspace heading actions:'));
      sheet.dataset.workspaceComparison = 'true';
      sheet.__workspaceOriginal = sheet.textContent;
      const start = sheet.textContent.indexOf('/* Workspace heading actions:');
      const end = sheet.textContent.indexOf('/* send button:', start);
      sheet.textContent = sheet.textContent.slice(0, start) + sheet.textContent.slice(end);
    });
    const withoutFix = await newChatStates();
    await page.evaluate(() => {
      const sheet = document.querySelector('style[data-workspace-comparison]');
      sheet.textContent = sheet.__workspaceOriginal;
      delete sheet.__workspaceOriginal;
      delete sheet.dataset.workspaceComparison;
    });
    for (const mode of Object.keys(withFix)) {
      assert(JSON.stringify(withFix[mode]) === JSON.stringify(withoutFix[mode]), `workspace new-chat changed in ${mode} state`);
    }
    modes.push(light ? 'light' : 'dark');
  }
  await clear();
  await page.evaluate(() => document.body.classList.remove('theme-marathon'));
  await page.locator('#primary').hover();
  assert((await state('primary')).shadow === 'none', 'hover feedback leaked outside the theme');
  await page.evaluate(() => document.body.classList.add('theme-marathon'));
  return { checks, modes, result: 'PASS', nativeCss: true, noDshDeployment: true };
}
