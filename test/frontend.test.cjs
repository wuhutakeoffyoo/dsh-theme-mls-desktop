'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../src/client.template.js'), 'utf8');
const engineSource = fs.readFileSync(path.join(__dirname, '../src/boot/engine-done.js'), 'utf8');

test('distributed client is exactly reproducible from current sources and assets', () => {
  const root = path.resolve(__dirname, '..');
  const clientPath = path.join(root, 'client.js');
  let output = null;
  const io = Object.create(fs);
  io.readFileSync = (file, enc) => {
    if (path.resolve(file) === clientPath) {
      const err = new Error('ENOENT'); err.code = 'ENOENT'; throw err;
    }
    return fs.readFileSync(file, enc);
  };
  io.writeFileSync = (file, content) => {
    assert.equal(path.resolve(file), clientPath);
    output = Buffer.from(content);
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'scripts/build.cjs'), 'utf8'), {
    Buffer, require: name => name === 'fs' ? io : require(name), __dirname: path.join(root, 'scripts'),
    console: { log() {}, error() {} }, process: { exit(code) { throw new Error('build failed: ' + code); } }
  });
  assert.ok(output, 'build produced no output');
  assert.deepEqual(output, fs.readFileSync(clientPath));
});

test('build script skips rewriting client.js when output bytes are unchanged', () => {
  const root = path.resolve(__dirname, '..');
  let writes = 0;
  const logs = [];
  const io = Object.create(fs);
  io.writeFileSync = () => { writes++; };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'scripts/build.cjs'), 'utf8'), {
    Buffer, require: name => name === 'fs' ? io : require(name), __dirname: path.join(root, 'scripts'),
    console: { log(...args) { logs.push(args.join(' ')); }, error() {} },
    process: { exit(code) { throw new Error('build failed: ' + code); } }
  });
  assert.equal(writes, 0);
  assert.ok(logs.some(line => line.includes('[build] client.js unchanged (')));
});

function themeStyles(code = source) {
  const start = code.indexOf('var HOVER_TARGETS =');
  const end = code.indexOf('var disposeStyles = insertCss(css)', start);
  assert.ok(start >= 0 && end > start, 'missing shared hover stylesheet');
  return vm.runInNewContext('var FONT_B64 = "";\n' + code.slice(start, end) +
    '\n({ css, targets: HOVER_TARGETS, enabled: HOVER_ENABLED })');
}

test('hover feedback targets interactive controls without expensive :has() or 100vmax box-shadow', () => {
  const { css, targets, enabled } = themeStyles();
  for (const target of ['button', '[role="button"]', '[role="tab"]', '[role="menuitem"]',
    '[role="treeitem"]', 'summary', 'select', '[class$="_sessionRow"]', '[data-dsh-part="sidebar-entry"]']) {
    assert.ok(targets.includes(target), 'missing target ' + target);
  }
  assert.doesNotMatch(targets, /\[class\*="_sessionRow"\]|\.mlsb-row|\.mlsb-turn-foot|textarea|article|canvas/);
  for (const guard of [':not(:disabled)', ':not([disabled])', ':not([aria-disabled="true"])']) {
    assert.ok(enabled.includes(guard));
  }
  assert.doesNotMatch(enabled, /:not\(\[disabled\] \*\)|:not\(\[aria-disabled="true"\] \*\)/);
  assert.ok(css.includes('@media (hover:hover) and (pointer:fine)'));
  assert.ok(css.includes(enabled + ':hover:not(:focus-visible){'));
  const shared = css.slice(css.indexOf('/* ---- shared hover feedback:'));
  assert.doesNotMatch(shared, /(?:^|[;{\s])(?:filter|transform|position|transition|animation)\s*:/);
  assert.doesNotMatch(shared, /:has\(|100vmax/);
  assert.doesNotMatch(css, /\.mlsb-turn-head:hover\{filter:/);
  assert.ok(shared.includes('background-image:linear-gradient(var(--mar-hover-shade),var(--mar-hover-shade))!important'));
});

test('menu surface disables costly backdrop-filter blur and uses opaque theme overlay fill', () => {
  const { css } = themeStyles();
  assert.ok(source.includes("'--dsw-menu-backdrop-filter':    both('none'),"));
  assert.ok(source.includes("'--dsw-mask-blur':               both('none'),"));
  assert.ok(source.includes("'--dsw-menu-surface-fill':       both('var(--mar-bg-overlay)'),"));
  assert.ok(css.includes('body.theme-marathon [data-menu-material="translucent"]{'));
  assert.ok(css.includes('--dsw-menu-backdrop-filter:none!important;'));
  assert.ok(css.includes('--dsw-menu-surface-fill:var(--mar-bg-overlay)!important;'));
  assert.ok(css.includes('body.theme-marathon [data-menu-material] > [aria-hidden="true"]{'));
  assert.ok(css.includes('backdrop-filter:none!important;-webkit-backdrop-filter:none!important;'));
});

test('hover paint preserves selected rings, uses adaptive wash and leaves motion static', () => {
  const { css } = themeStyles();
  assert.ok(css.includes('--mar-hover-solid:rgba(11,13,11,.08)'));
  assert.ok(css.includes('--mar-hover-shade:var(--mar-wash)'));
  assert.ok(css.includes('body.theme-marathon :where(:is('), 'reset must not outrank selected swatch rules');
  assert.ok(css.includes('--mar-hover-edge:inset 0 0 0 2px var(--mar-bg-void)'));
  assert.ok(css.includes('--mar-hover-edge:inset 2px 0 0 0 var(--mar-accent-ink)'));
  assert.ok(css.includes('.mlsb-turn-head,.mar-sw button'));
  assert.ok(css.includes('[class*="_navCell"][class*="_active"]:not(.mar-nav-muted)'));
});

test('workspace ellipsis fix excludes the direct new-chat button and preserves menus and SVG geometry', () => {
  const { css } = themeStyles();
  const scope = 'body.theme-marathon [class*="_projectRow"] [class*="_rowActions"]';
  const start = css.indexOf('/* Workspace heading actions:');
  const end = css.indexOf('/* send button:', start);
  assert.ok(start >= 0 && end > start);
  const rules = css.slice(start, end);
  assert.ok(rules.includes(scope + ' > span:has(> button[class*="_iconButton"]),'), 'clear only the Menu anchor wrapper');
  assert.ok(rules.includes(scope + ' > span > button[class*="_iconButton"]{'));
  assert.ok(!rules.includes(scope + ' > *'), 'do not reset the direct new-chat button');
  assert.ok(!rules.includes(scope + ' [class*="_iconButton"]'), 'do not match both sibling icons');
  assert.doesNotMatch(rules, /:first-child|:nth-child/, 'select the Menu structure, not a fragile button order');
  assert.ok(rules.includes('background:transparent!important;background-image:none!important'));
  assert.ok(rules.includes('border-color:transparent!important;box-shadow:none!important'));
  assert.ok(rules.includes('color:var(--mar-ink-tertiary)!important'));
  assert.ok(rules.includes(':is(:hover,:focus-visible,[aria-expanded="true"])'));
  assert.ok(rules.includes('background-color:var(--mar-wash)!important'));
  assert.ok(rules.includes('outline:1px solid var(--mar-ink-primary);outline-offset:2px'));
  assert.doesNotMatch(rules, /(?:^|[;{\s])(?:fill|stroke|width|height|padding|display|visibility)\s*:/,
    'keep the host SVG semantics, geometry, and action visibility');
});

// Execute real private functions, not copies of their logic. The template's
// top-level helper declarations all close at this indentation.
function functionSource(name) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'missing helper ' + name);
  const lineEnd = source.indexOf('\n', start);
  const firstLine = lineEnd >= 0 ? source.slice(start, lineEnd) : source.slice(start);
  if (firstLine.includes('{') && firstLine.trimEnd().endsWith('}')) return firstLine;
  const end = source.indexOf('\n      }', start);
  assert.ok(end > start, 'missing helper terminator ' + name);
  return source.slice(start, end + 8);
}
function loadFunctions(context, names) {
  vm.createContext(context);
  vm.runInContext(names.map(functionSource).join('\n'), context);
  return context;
}

class Events {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  dispatch(type, event = {}) {
    for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
  }
  count(type) { return this.listeners.get(type)?.size || 0; }
}
class Style {
  constructor() { this.values = new Map(); }
  setProperty(key, value) { this.values.set(key, String(value)); }
  getPropertyValue(key) { return this.values.get(key) || ''; }
  removeProperty(key) { this.values.delete(key); }
}
class Classes {
  constructor() { this.values = new Set(); }
  add(...names) { names.forEach(n => this.values.add(n)); }
  remove(...names) { names.forEach(n => this.values.delete(n)); }
  contains(name) { return this.values.has(name); }
}
function matches(el, selector) {
  const exclude = /:not\(([^)]+)\)/.exec(selector);
  if (exclude && matches(el, exclude[1])) return false;
  selector = selector.replace(/:not\([^)]+\)/g, '').trim();
  if (selector.startsWith('#')) return el.id === selector.slice(1);
  if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
  const attr = /^\[([^\]*=]+)(?:(\*=|=)"([^\"]*)")?\]$/.exec(selector);
  if (attr) {
    const value = attr[1] === 'class' ? el.className : el.getAttribute(attr[1]);
    if (!attr[2]) return value !== null;
    return attr[2] === '*=' ? String(value || '').includes(attr[3]) : value === attr[3];
  }
  return el.tagName.toLowerCase() === selector.toLowerCase();
}
class Element extends Events {
  constructor(tag, doc) {
    super(); this.tagName = tag.toUpperCase(); this.ownerDocument = doc;
    this.nodeType = 1; this.children = []; this.attributes = new Map();
    this.style = new Style(); this.classList = new Classes(); this.textContent = '';
  }
  get className() { return [...this.classList.values].join(' '); }
  set className(value) { this.classList.values = new Set(String(value).split(/\s+/).filter(Boolean)); }
  setAttribute(key, value) { this.attributes.set(key, String(value)); if (key === 'id') this.id = String(value); }
  getAttribute(key) { return this.attributes.has(key) ? this.attributes.get(key) : null; }
  hasAttribute(key) { return this.attributes.has(key); }
  removeAttribute(key) { this.attributes.delete(key); }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    this.children.push(child); child.parentNode = this; child.parentElement = this;
    if (child.tagName === 'SCRIPT' && this.ownerDocument?.executeScript) this.ownerDocument.executeScript(child.textContent);
    return child;
  }
  insertBefore(child, before) {
    this.appendChild(child); this.children.pop();
    this.children.splice(this.children.indexOf(before), 0, child); return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    assert.notEqual(index, -1); this.children.splice(index, 1);
    child.parentNode = child.parentElement = null; return child;
  }
  get firstChild() { return this.children[0] || null; }
  get firstElementChild() { return this.firstChild; }
  get lastElementChild() { return this.children.at(-1) || null; }
  get childElementCount() { return this.children.length; }
  get isConnected() { return this.ownerDocument.contains(this); }
  contains(target) { return this === target || this.children.some(c => c.contains(target)); }
  querySelectorAll(selector) {
    const direct = selector.startsWith(':scope > ');
    selector = selector.replace(/^:scope > /, '');
    const found = [];
    const walk = node => {
      for (const child of node.children) {
        if (matches(child, selector)) found.push(child);
        if (!direct) walk(child);
      }
    };
    walk(this); return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 }; }
  getContext() { return null; }
}
function environment() {
  let next = 1;
  const intervals = new Map(), timeouts = new Map(), frames = new Map();
  const timers = {
    setInterval(fn, ms) { const id = next++; intervals.set(id, { fn, ms }); return id; },
    clearInterval(id) { intervals.delete(id); },
    setTimeout(fn, ms) { const id = next++; timeouts.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timeouts.delete(id); },
    requestAnimationFrame(fn) { const id = next++; frames.set(id, fn); return id; },
    cancelAnimationFrame(id) { frames.delete(id); }
  };
  const doc = new Element('document'); doc.ownerDocument = doc;
  doc.documentElement = doc.appendChild(new Element('html', doc));
  doc.head = doc.documentElement.appendChild(new Element('head', doc));
  doc.body = doc.documentElement.appendChild(new Element('body', doc));
  doc.hidden = false; doc.visibilityState = 'visible';
  doc.createElement = tag => new Element(tag, doc);
  doc.createDocumentFragment = () => new Element('fragment', doc);
  doc.getElementById = id => doc.querySelector('#' + id);
  const win = new Events();
  Object.assign(win, timers, { innerWidth: 320, innerHeight: 240, devicePixelRatio: 1,
    getComputedStyle(el) { return { display: 'block', visibility: 'visible', backgroundColor: 'transparent',
      getPropertyValue: key => el.style.getPropertyValue(key) || (key === '--md-ink' ? '#fff' : '') }; }
  });
  const mq = new Events(); mq.matches = false;
  win.matchMedia = () => mq;
  const storage = new Map();
  win.localStorage = { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) };
  return { window: win, document: doc, doc, mq, storage, intervals, timeouts, frames, ...timers,
    console: { log() {}, info() {}, warn() {}, error() {} }, performance: { now: () => 1000 }, AbortController };
}

test('automatic appearance and schedule remain authoritative on the periodic sweep', () => {
  const e = environment();
  const requests = [];
  let snap = { preference: 'system', active: { colorScheme: 'light' } };
  const mockTheme = { getTheme: () => snap, setTheme(s) { requests.push(s); snap = { preference: s, active: { colorScheme: s === 'light' ? 'light' : 'dark' } }; } };
  const c = loadFunctions({ ...e, disposed: false, body: e.doc.body,
    THEME_PREF_IDS: { light: true, dark: true, system: true },
    BG_STATE: { anim: false, scheme: 'dark', pref: 'dark', scheduleOn: false, darkFrom: '00:00', darkTo: '23:59' },
    BG_MODES: { light: { light: true, field: 'white' }, dark: { light: false, field: 'black' } },
    bgCanvas: null, bgCtx: null, bgElapsed: 0, marMotionBlocked: () => false, bgResize() {}, bgDraw() {}, bgStart() {}, bgStop() {},
    marSchedWriting: false, marSchedWriteAt: 0, marSchedLastTarget: null, marSchedSyncedSvc: false,
    themeSvc: () => mockTheme, themeOverrideTokens() {}, bgSave() {}, syncPanes() {}, captionPokeHead() {},
    accentApply() {}, themeAliasApply() {}, bgMarkClear() {}, bgWatch() {},
    sweepSettingsPanel() {}, sweepBoardIntro() {}, billingTick() {},
    themeSetPreference(next) { requests.push(next); c.BG_STATE.pref = next; c.BG_STATE.scheme = next; c.bgApplyMode(); }
  }, ['themeSnapshot', 'themeAdoptScheme', 'themeAdopt', 'marTimeValid', 'marMinutes', 'marScheduleRangeValid', 'marScheduleDark', 'marScheduleTarget', 'marSchedOwnWrite', 'marScheduleCheck', 'bgApplyMode', 'sweepReveals']);
  c.sweepReveals();
  assert.equal(c.BG_STATE.pref, 'system');
  assert.equal(c.BG_STATE.scheme, 'light');
  assert.equal(e.doc.body.classList.contains('mar-bg-light'), true);
  assert.deepEqual(requests, []);

  // With schedule enabled and clock crossing into dark period (snap.pref still matches old BG_STATE.pref),
  // sweepReveals triggers marScheduleCheck and flips to target scheme without cancelling scheduleOn
  snap = { preference: 'light', active: { colorScheme: 'light' } };
  c.BG_STATE.pref = 'light';
  c.BG_STATE.scheme = 'light';
  c.BG_STATE.scheduleOn = true;
  c.BG_STATE.darkFrom = '00:00'; c.BG_STATE.darkTo = '23:59';
  c.marScheduleDark = () => true;
  c.sweepReveals();
  assert.equal(c.BG_STATE.scheduleOn, true);
  assert.equal(c.BG_STATE.pref, 'dark');
  assert.equal(c.BG_STATE.scheme, 'dark');
  assert.equal(e.doc.body.classList.contains('mar-bg-light'), false);
  assert.deepEqual(requests, ['dark']);
});

test('light to follow-system fully returns to dark when DSH/OS resolves to dark', () => {
  const e = environment();
  const requests = [];
  let paneSyncs = 0;
  let pref = 'system';
  let resolved = 'dark';
  e.mq.matches = true;
  const mockTheme = {
    getTheme: () => ({ preference: pref, active: { colorScheme: resolved } }),
    setTheme(s) { requests.push(s); pref = s; resolved = s === 'system' ? (e.mq.matches ? 'dark' : 'light') : s; }
  };
  const c = loadFunctions({ ...e, disposed: false, body: e.doc.body,
    THEME_PREF_IDS: { light: true, dark: true, system: true },
    BG_STATE: { anim: false, scheme: 'dark', pref: 'system', scheduleOn: false, darkFrom: '20:00', darkTo: '07:00' },
    BG_MODES: { light: { light: true, field: 'white' }, dark: { light: false, field: 'black' } },
    bgCanvas: null, bgCtx: null, bgElapsed: 0, marMotionBlocked: () => false, bgResize() {}, bgDraw() {}, bgStart() {}, bgStop() {},
    marSchedWriting: false, marSchedWriteAt: 0, marSchedLastTarget: null, marSchedSyncedSvc: false,
    themeSvc: () => mockTheme, themeOverrideTokens() {}, bgSave() {},
    syncPanes() { paneSyncs++; }, captionPokeHead() {}, accentApply() {}, themeAliasApply() {},
    bgMarkClear() {}, bgWatch() {},
    vtPour(fn) { fn(); }
  }, ['systemScheme', 'themeSnapshot', 'themeAdoptScheme', 'themeAdopt', 'themeSetPreference', 'bgApplyMode']);

  // Switch to manual light
  c.themeSetPreference('light');
  assert.equal(requests.at(-1), 'light');
  assert.equal(c.BG_STATE.pref, 'light');
  assert.equal(c.BG_STATE.scheme, 'light');
  assert.equal(e.doc.body.classList.contains('mar-bg-light'), true);

  // Switch back to follow-system while nativeTheme momentarily reports light
  e.mq.matches = false;
  c.themeSetPreference('system');
  assert.equal(requests.at(-1), 'system');
  assert.equal(c.BG_STATE.pref, 'system');

  // OS dark surfaces via theme service / presenter projection
  resolved = 'dark';
  e.mq.matches = true;
  c.themeAdopt(false);
  assert.equal(c.BG_STATE.scheme, 'dark');
  assert.equal(e.doc.body.classList.contains('mar-bg-light'), false);
  assert.ok(paneSyncs >= 2);
});

test('settings panel DSH 0.2.2+ grid layout prevents overlap and ignores nav gaps', () => {
  const { css } = themeStyles();
  assert.ok(css.includes('body.theme-marathon .mar-tab-on > [class*="_content"],'));
  assert.ok(css.includes('body.theme-marathon .mar-tab-on > [class*="_options"]{'));
  assert.ok(css.includes('visibility:hidden!important;pointer-events:none!important;'));
  assert.ok(css.includes('background:var(--dsw-alias-bg-layer-2,var(--mar-bg-panel))'));
  assert.ok(css.includes('.mar-set-pane.mar-set-pane-grid{'));

  const e = environment();
  const baseGetComputedStyle = e.window.getComputedStyle;
  e.window.getComputedStyle = el => ({
    ...baseGetComputedStyle(el),
    gridArea: el.className.includes('_options') ? '_7P1bwW_options' : 'auto'
  });
  const panel = e.doc.body.appendChild(e.doc.createElement('div'));
  panel.className = '_7P1bwW_panel';
  const list = panel.appendChild(e.doc.createElement('div'));
  list.className = '_7P1bwW_navList';
  const nativeA = list.appendChild(e.doc.createElement('button'));
  nativeA.className = '_7P1bwW_navCell _7P1bwW_active';
  const options = panel.appendChild(e.doc.createElement('div'));
  options.className = '_7P1bwW_options';

  const c = loadFunctions({ ...e, disposed: false, settingsTabMounts: [], MAR_TAB_ICON: '',
    buildPane() { const p = e.doc.createElement('div'); p.setAttribute('data-mar-pane', '1'); return p; },
    syncPane() {}, updateRender() {}, updateBindPane() {}
  }, ['clearSettingsTabs', 'mountSettingsTab']);
  c.mountSettingsTab(panel);
  const pane = panel.querySelector('[data-mar-pane]');
  const tab = panel.querySelector('[data-mar-nav]');
  assert.equal(pane.style.display, 'none');

  // Dynamically added native cell after mount must still be muted/unmuted
  const nativeB = list.appendChild(e.doc.createElement('button'));
  nativeB.className = '_7P1bwW_navCell';

  tab.dispatch('click', { preventDefault() {} });
  assert.equal(pane.classList.contains('mar-set-pane-grid'), true);
  assert.equal(pane.style.gridArea, '_7P1bwW_options');
  assert.equal(pane.style.display, 'block');
  assert.equal(pane.style.visibility, 'visible');
  assert.equal(nativeA.classList.contains('mar-nav-muted'), true);
  assert.equal(nativeB.classList.contains('mar-nav-muted'), true);

  // Clicking empty gap in navList must NOT hide theme settings pane
  list.dispatch('click', { target: list });
  assert.equal(panel.classList.contains('mar-tab-on'), true);
  assert.equal(pane.style.display, 'block');

  // Clicking a native nav cell hides theme settings pane and unmutes both
  list.dispatch('click', { target: nativeA });
  assert.equal(panel.classList.contains('mar-tab-on'), false);
  assert.equal(pane.style.display, 'none');
  assert.equal(nativeA.classList.contains('mar-nav-muted'), false);
  assert.equal(nativeB.classList.contains('mar-nav-muted'), false);
});

test('settings pane gridArea survives CSSOM shorthand clearing of gridRow and gridColumn', () => {
  const e = environment();
  const baseGetComputedStyle = e.window.getComputedStyle;
  e.window.getComputedStyle = el => ({
    ...baseGetComputedStyle(el),
    gridArea: el.className.includes('_options') ? 'YIOHCG_options' : 'auto'
  });
  // Model real Chromium CSSOM behavior: setting gridRow or gridColumn wipes gridArea
  function attachCssomGridShorthand(styleObj) {
    let gridArea = '';
    let gridRow = '';
    let gridColumn = '';
    Object.defineProperties(styleObj, {
      gridArea: {
        get: () => gridArea,
        set: v => { gridArea = String(v); if (!v) { gridRow = ''; gridColumn = ''; } }
      },
      gridRow: {
        get: () => gridRow,
        set: v => { gridRow = String(v); gridArea = gridRow && gridColumn ? `${gridRow} / ${gridColumn}` : ''; }
      },
      gridColumn: {
        get: () => gridColumn,
        set: v => { gridColumn = String(v); gridArea = gridRow && gridColumn ? `${gridRow} / ${gridColumn}` : ''; }
      }
    });
  }
  const panel = e.doc.body.appendChild(e.doc.createElement('div'));
  panel.className = 'YIOHCG_panel';
  const list = panel.appendChild(e.doc.createElement('div'));
  list.className = 'YIOHCG_navList';
  const nativeA = list.appendChild(e.doc.createElement('button'));
  nativeA.className = 'YIOHCG_navCell YIOHCG_active';
  const options = panel.appendChild(e.doc.createElement('div'));
  options.className = 'YIOHCG_options';

  const c = loadFunctions({ ...e, disposed: false, settingsTabMounts: [], MAR_TAB_ICON: '',
    buildPane() {
      const p = e.doc.createElement('div');
      p.setAttribute('data-mar-pane', '1');
      attachCssomGridShorthand(p.style);
      return p;
    },
    syncPane() {}, updateRender() {}, updateBindPane() {}
  }, ['clearSettingsTabs', 'mountSettingsTab']);
  c.mountSettingsTab(panel);
  const pane = panel.querySelector('[data-mar-pane]');
  const tab = panel.querySelector('[data-mar-nav]');
  tab.dispatch('click', { preventDefault() {} });
  assert.equal(pane.classList.contains('mar-set-pane-grid'), true);
  assert.equal(pane.style.gridArea, 'YIOHCG_options');
});

test('themeSetPreference does not mutate data-ds-theme-source when theme service is missing', () => {
  const e = environment();
  e.doc.documentElement.setAttribute('data-ds-theme-source', 'system');
  const c = loadFunctions({ ...e, disposed: false, body: e.doc.body,
    THEME_PREF_IDS: { light: true, dark: true, system: true },
    BG_STATE: { scheme: 'light', pref: 'light', scheduleOn: false },
    marSchedWriting: false, marSchedLastTarget: null, marSchedSyncedSvc: false,
    themeSvc: () => null, bgSave() {}, syncPanes() {}, captionPokeHead() {},
    bgApplyMode() {}, vtPour(fn) { fn(); }
  }, ['systemScheme', 'themeAdoptScheme', 'themeSetPreference']);
  c.themeSetPreference('dark');
  assert.equal(e.doc.documentElement.getAttribute('data-ds-theme-source'), 'system');
  assert.equal(e.doc.documentElement.style.colorScheme, 'dark');
  assert.equal(e.doc.body.hasAttribute('data-ds-dark-theme'), true);
  assert.equal(c.BG_STATE.scheme, 'dark');
});

test('late theme service injection binds overrideTokens once and avoids setTheme loops', () => {
  const e = environment();
  const root = e.doc.body.appendChild(e.doc.createElement('div')); root.id = 'root';
  e.doc.documentElement.setAttribute('data-ds-theme-source', 'system');
  e.mq.matches = false; // Light-mode OS
  e.storage.set('dsh-theme-marathon.bg.v1', JSON.stringify({ scheme: 'dark', pref: 'dark', scheduleOn: false }));
  e.storage.set('mar.boot.v1', JSON.stringify({ on: false }));
  let module;
  e.window.__ModuleLoader__ = { load(def) { module = def.factory(() => null); } };
  e.MutationObserver = class { observe() {} disconnect() {} };
  e.styles = { insert() { return () => {}; } };

  let overrideCalls = 0;
  let overrideDisposed = 0;
  const setThemeCalls = [];
  let themeAvailable = false;
  let pref = 'dark';
  const mockTheme = {
    overrideTokens() { overrideCalls++; return () => { overrideDisposed++; }; },
    getTheme() { return { preference: pref, active: { colorScheme: pref === 'light' ? 'light' : 'dark' } }; },
    setTheme(s) { setThemeCalls.push(s); pref = s; }
  };
  const injected = new Map();
  const ctx = {
    get(name) { return name === 'theme' && themeAvailable ? mockTheme : null; },
    on() {},
    inject(deps, cb) {
      if (Array.isArray(deps) && deps.includes('theme')) injected.set('theme', cb);
    }
  };
  vm.createContext(e); vm.runInContext(source, e);
  const dispose = module.apply(ctx);

  // Before late theme injection: must NOT overwrite data-ds-theme-source to 'dark'
  assert.equal(e.doc.documentElement.getAttribute('data-ds-theme-source'), 'system');
  assert.equal(overrideCalls, 0);
  assert.deepEqual(setThemeCalls, []);
  assert.ok(injected.has('theme'), 'registers ctx.inject(["theme"], ...) listener');

  // Deliver late theme service
  themeAvailable = true;
  injected.get('theme')({ theme: mockTheme });
  assert.equal(overrideCalls, 1);
  assert.deepEqual(setThemeCalls, []);
  assert.equal(e.doc.body.classList.contains('mar-bg-light'), false);

  // Subsequent 1.2s sweeps must not re-call setTheme or overrideTokens
  const sweep = [...e.intervals.values()].find(item => item.ms === 1200);
  assert.ok(sweep, 'periodic sweep interval installed');
  sweep.fn();
  sweep.fn();
  assert.equal(overrideCalls, 1);
  assert.deepEqual(setThemeCalls, []);

  dispose();
  assert.equal(overrideDisposed, 1);
});

test('composerSeat keeps dissolve band in active phase and protects nested cards from clearing', () => {
  const { css } = themeStyles();
  assert.ok(css.includes('body.theme-marathon.mar-bg-on [data-phase="active"] [data-composer-seat].mar-bg-clear,'));
  assert.ok(css.includes('body.theme-marathon.mar-bg-on [data-phase="active"] [class*="composerSeat"].mar-bg-clear{'));
  assert.ok(css.includes('linear-gradient(180deg,'));
  assert.ok(css.includes('var(--mar-bg-void) 36px)!important;'));

  const e = environment();
  e.window.getComputedStyle = () => ({ position: 'relative', backgroundColor: 'rgb(11, 13, 11)', backgroundImage: 'none' });
  const center = e.doc.body.appendChild(e.doc.createElement('div'));
  const seatByAttr = center.appendChild(e.doc.createElement('div'));
  seatByAttr.setAttribute('data-composer-seat', '');
  const cardA = seatByAttr.appendChild(e.doc.createElement('div'));
  cardA.className = 'askCard';
  const seatByCls = center.appendChild(e.doc.createElement('div'));
  seatByCls.className = 'abc_composerSeat';
  const cardB = seatByCls.appendChild(e.doc.createElement('div'));
  cardB.className = 'inputCard';

  const c = loadFunctions({ ...e }, ['bgModal', 'bgLayer', 'bgIsComposerSeat', 'bgPaints', 'bgPaintWalker']);
  const out = [];
  c.bgPaintWalker(center, out, 0);
  assert.ok(out.includes(center));
  assert.ok(!out.includes(seatByAttr) && !out.includes(cardA));
  assert.ok(!out.includes(seatByCls) && !out.includes(cardB));
});

test('selected sidebar rowActions SVG rule preserves line strokes without forcing fill', () => {
  const { css } = themeStyles();
  const marker = 'body.theme-marathon [class*="_sessionRow"][class*="_selected"] [class*="_rowActions"] svg,';
  const start = css.indexOf(marker);
  assert.ok(start >= 0, 'missing selected rowActions svg rule');
  const end = css.indexOf('}', start);
  const block = css.slice(start, end + 1);
  assert.ok(block.includes('color:var(--mar-accent-ink)!important;'));
  assert.doesNotMatch(block, /(?:^|[;{\s])fill\s*:/);
});

test('apply clears stale data-mar-boot and restores boot chrome when boot animation is skipped', () => {
  const e = environment();
  e.doc.documentElement.setAttribute('data-mar-boot', '');
  const root = e.doc.body.appendChild(e.doc.createElement('div')); root.id = 'root';
  e.storage.set('mar.boot.v1', JSON.stringify({ on: false }));
  const chromeCalls = [];
  e.window.dshDesktopBootChrome = { chrome(visible, who) { chromeCalls.push([visible, who]); } };
  let module;
  e.window.__ModuleLoader__ = { load(def) { module = def.factory(() => null); } };
  e.MutationObserver = class { observe() {} disconnect() {} };
  e.styles = { insert() { return () => {}; } };
  const ctx = { get() { return null; }, on() {}, inject() {} };
  vm.createContext(e); vm.runInContext(source, e);
  const dispose = module.apply(ctx);
  assert.equal(e.doc.documentElement.hasAttribute('data-mar-boot'), false);
  assert.deepEqual(chromeCalls, [[true, 'theme-no-boot']]);
  dispose();
});

test('disabled motion switch copy refers to theme setting rather than OS reduced-motion', () => {
  assert.doesNotMatch(source, /res === 'reduced' \? '系统「减少动态效果」生效中'/);
  assert.doesNotMatch(source, /result === 'reduced' \? '系统「减少动态效果」生效中，这一拍被跳过'/);
  assert.match(source, /res === 'reduced' \? '主题设置「动效」已关闭'/);
  assert.match(source, /result === 'reduced' \? '主题设置「动效」已关闭，这一拍被跳过'/);
});

test('steady-state performance guards avoid redundant writes and duplicate CSS rules', () => {
  const { css } = themeStyles();
  const afterRules = css.match(/body\.theme-marathon \*::after\{border-radius:0!important;\}/g) || [];
  assert.equal(afterRules.length, 1, 'duplicate *::after border-radius rule removed');

  const e = environment();
  let styleWrites = 0;
  const origSetProp = e.doc.body.style.setProperty.bind(e.doc.body.style);
  e.doc.body.style.setProperty = (k, v) => { styleWrites++; return origSetProp(k, v); };
  let snap = { preference: 'dark', active: { colorScheme: 'dark' } };
  const mockTheme = { getTheme: () => snap };

  const c = loadFunctions({ ...e, disposed: false, body: e.doc.body,
    THEME_PREF_IDS: { light: true, dark: true, system: true },
    MAR_TOKEN_MAP: { '--a': { dark: 'var(--x)' }, '--b': { dark: 'var(--y)' } },
    aliasLastAt: 0,
    BG_STATE: { anim: false, scheme: 'light', pref: 'light', scheduleOn: false },
    marSchedWriting: false, marSchedWriteAt: 0, marSchedLastTarget: null, marSchedSyncedSvc: false,
    themeSvc: () => mockTheme, themeOverrideTokens() {}, bgSave() {}, syncPanes() {}, captionPokeHead() {},
    bgApplyMode() { e.doc.body.classList.remove('mar-bg-light'); },
    sweepSettingsPanel() {}, sweepBoardIntro() {}, billingTick() {},
    bgMarkClear() {}, bgWatch() {}
  }, ['themeAliasApply', 'themeSnapshot', 'themeAdoptScheme', 'themeAdopt', 'sweepReveals']);

  // First call writes once
  c.themeAliasApply();
  assert.equal(styleWrites, 2);

  // Second steady-state call performs zero redundant writes
  c.themeAliasApply();
  assert.equal(styleWrites, 2);

  // sweepReveals repairs scheme flip (light -> dark) and clears mar-bg-light
  e.doc.body.classList.add('mar-bg-light');
  c.sweepReveals();
  assert.equal(c.BG_STATE.scheme, 'dark');
  assert.equal(e.doc.body.classList.contains('mar-bg-light'), false);
  // Subsequent steady-state sweep performs zero redundant writes
  c.sweepReveals();
  assert.equal(styleWrites, 2);
});

test('dark and light ink contrast tokens and selected row timestamp visibility', () => {
  const { css } = themeStyles();
  assert.ok(css.includes('--mar-ink-primary:#ECECEE;'));
  assert.ok(css.includes('--mar-ink-secondary:rgba(236,236,238,.92);'));
  assert.ok(css.includes('--mar-ink-tertiary:rgba(236,236,238,.80);'));
  assert.ok(css.includes('--mar-ink-secondary:rgba(11,13,11,.78);'));
  assert.ok(css.includes('--mar-ink-tertiary:rgba(11,13,11,.62);'));
  assert.ok(css.includes('body.theme-marathon:not(.mar-bg-light) [data-disclosure-row]{'));
  assert.ok(css.includes('body.theme-marathon [class*="_sessionRow"][class*="_selected"] *{'));
  assert.ok(css.includes('color:var(--mar-accent-ink)!important;'));
  assert.ok(source.includes("'--dsw-alias-label-quaternary':  both('var(--mar-ink-tertiary)'),"));
});

test('zero-trig dot field, schedule time parsing, idle polling backoff, direct settings panel lookup, and disabled done lifecycle', async () => {
  const e = environment();
  // Zero-trig Float32Array dot field + speed/alpha rAF gating
  let clearCalls = 0, fillCalls = 0;
  const ctx2d = {
    setTransform() {}, clearRect() { clearCalls++; }, fillText() { fillCalls++; },
    fillStyle: '', font: '', textBaseline: ''
  };
  const canvas = e.doc.createElement('canvas');
  canvas.getContext = () => ctx2d;
  const dc = loadFunctions({ ...e, disposed: false, body: e.doc.body,
    BG_PALETTE: '   ...:::---+++◦◦••▢▣', BG_GLYPHS: '.:-+◦•▢▣',
    BG_CHAR_TO_IDX: { '.': 0, ':': 1, '-': 2, '+': 3, '◦': 4, '•': 5, '▢': 6, '▣': 7 },
    BG_FLOOR: 0.22, BG_ALPHA0: 0.08, BG_ALPHA1: 0.55, BG_ALPHA_BUCKETS: 16,
    BG_STATE: { anim: true, cell: 32, alpha: 1, speed: 0.55 },
    bgCanvas: canvas, bgCtx: ctx2d, bgDpr: 1, bgW: 320, bgH: 240, bgCols: 0, bgRows: 0,
    bgDistSin: null, bgDistCos: null, bgSinC: null, bgSinR: null, bgSinDiag: null,
    bgAtlas: null, bgAtlasKey: '', bgAtlasCellPx: 0, bgBuckets: null,
    bgRaf: 0, bgElapsed: 0, bgLastMs: 0, bgDrawMs: 0,
    bgInk() { return '178,235,4'; }, bgNum(v, a, b) { return v < a ? a : v > b ? b : v; },
    marMotionBlocked() { return false; }, bgTick() {}
  }, ['bgEnsureAtlas', 'bgResize', 'bgDraw', 'bgStart']);
  dc.bgResize();
  assert.equal(Object.prototype.toString.call(dc.bgDistSin), '[object Float32Array]');
  assert.equal(Object.prototype.toString.call(dc.bgDistCos), '[object Float32Array]');
  assert.equal(Object.prototype.toString.call(dc.bgSinDiag), '[object Float32Array]');
  assert.equal(dc.bgDistSin.length, dc.bgCols * dc.bgRows);
  dc.bgDraw(0.5);
  assert.ok(clearCalls === 1 && fillCalls > 0);
  dc.BG_STATE.speed = 0; dc.bgStart(); assert.equal(e.frames.size, 0);
  dc.BG_STATE.speed = 0.55; dc.BG_STATE.alpha = 0;
  const fillsBefore = fillCalls;
  dc.bgStart(); assert.equal(e.frames.size, 0); assert.equal(fillCalls, fillsBefore);
  assert.ok(source.includes('#mar-ascii-bg{') && !source.includes('#mar-scene-bg{'));

  // marTimeValid / marMinutes / marScheduleDark handle normal, overnight, equal and invalid ranges
  const sc = loadFunctions({ BG_STATE: { darkFrom: '20:00', darkTo: '07:00' } },
    ['marTimeValid', 'marMinutes', 'marScheduleDark']);
  assert.equal(sc.marTimeValid('20:00'), true);
  assert.equal(sc.marTimeValid('24:00'), false);
  assert.equal(sc.marTimeValid('7:00'), false);
  assert.equal(sc.marMinutes('07:30'), 450);
  assert.equal(sc.marMinutes('bad'), null);
  const realHour = new Date().getHours();
  const realMin = new Date().getMinutes();
  const cur = realHour * 60 + realMin;
  const fmt = m => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, '0')}:${String(((m % 60) + 60) % 60).padStart(2, '0')}`;
  sc.BG_STATE.darkFrom = fmt(cur); sc.BG_STATE.darkTo = fmt(cur);
  assert.equal(sc.marScheduleDark(), false);
  sc.BG_STATE.darkFrom = fmt(cur - 10); sc.BG_STATE.darkTo = fmt(cur + 10);
  assert.equal(sc.marScheduleDark(), true);
  sc.BG_STATE.darkFrom = fmt(cur + 10); sc.BG_STATE.darkTo = fmt(cur + 20);
  assert.equal(sc.marScheduleDark(), false);
  sc.BG_STATE.darkFrom = '20:00'; sc.BG_STATE.darkTo = '07:00';
  assert.equal(sc.marScheduleDark(), cur >= 1200 || cur < 420);

  // findSettingsPanel prefers direct [data-shortcut-modal="settings"]
  const modal = e.doc.body.appendChild(e.doc.createElement('div'));
  modal.setAttribute('data-shortcut-modal', 'settings');
  const fc = loadFunctions({ ...e, body: e.doc.body }, ['findSettingsPanel']);
  assert.equal(fc.findSettingsPanel(), modal);

  // billingPollTick skips idle refetch within BILLING_IDLE_POLL_MS, fetches immediately when running or after switch
  let fetches = 0, running = false, current = 'A';
  const bc = loadFunctions({ ...e, disposed: false, BILLING_IDLE_POLL_MS: 12000,
    billingState: { sessions: [] }, billingStateSessionId: 'A', billingLastFetchAt: Date.now(),
    staleInstance() { return false; },
    billingEnabled() { return true; },
    billingDisplayedSessionId() { return current; },
    ctx: { get() { return { list: { getSnapshot: () => ({ byId: { A: { running } } }) } }; } },
    billingFetch() { fetches++; }
  }, ['billingRunning', 'billingPollTick']);
  bc.billingPollTick();
  assert.equal(fetches, 0, 'idle session within backoff skips refetch');
  running = true;
  bc.billingPollTick();
  assert.equal(fetches, 1, 'running session polls immediately');
  running = false; current = 'B';
  bc.billingPollTick();
  assert.equal(fetches, 2, 'session switch polls immediately');

  // When DONE_STATE.on === false on apply(), no done* intervals or root observers start
  const e2 = environment();
  const root = e2.doc.body.appendChild(e2.doc.createElement('div')); root.id = 'root';
  e2.storage.set('mar.done.v1', JSON.stringify({ on: false, text: 'TASK COMPLETE' }));
  e2.storage.set('mar.boot.v1', JSON.stringify({ on: false }));
  e2.storage.set('dsh-theme-marathon.bg.v1', JSON.stringify({ scheme: 'dark', schemeMode: 'manual', anim: false }));
  const obs = [];
  e2.MutationObserver = class { constructor() { obs.push(this); } observe(target) { this.target = target; this.active = true; } disconnect() { this.active = false; } };
  let mod;
  e2.window.__ModuleLoader__ = { load(def) { mod = def.factory(() => null); } };
  e2.styles = { insert() { return () => {}; } };
  const ctx = { get() { return null; }, on() {}, inject() {} };
  vm.createContext(e2); vm.runInContext(source, e2);
  const cleanup = mod.apply(ctx);
  const dbg = e2.window.__marDoneDebug();
  assert.equal(dbg.switchOn, false);
  assert.equal(dbg.subscribed, false);
  cleanup();
});

test('accentSwitchFx delegates to vtPour, containment, v0.7.6 switch mask, and motion-off gating', () => {
  const { css } = themeStyles();
  assert.ok(css.includes('contain:layout style paint;'));
  assert.ok(css.includes('contain:layout style;'));
  assert.ok(css.includes('.mar-switch:checked::after{opacity:1;}'));
  assert.ok(css.includes('mask:var(--mar-icon-switch-on) center/contain no-repeat;'));
  assert.ok(css.includes('body.mar-motion-off .mlsb-turn{animation:none;}'));
  assert.ok(css.includes('body.mar-motion-off .mlsb-cross{transition:none;}'));

  let poured = 0, applied = 0;
  const c = loadFunctions({ vtPour(fn) { poured++; fn(); } }, ['accentSwitchFx']);
  c.accentSwitchFx('#E60B10', () => { applied++; });
  assert.equal(poured, 1);
  assert.equal(applied, 1);
});

test('scheduled appearance start/stop is symmetric and stale callbacks are inert', () => {
  const e = environment();
  let checks = 0;
  const c = loadFunctions({ ...e, disposed: false, doc: e.doc, marSchedTimer: 0,
    marSchedWriting: false, marSchedWriteAt: 0, marSchedLastTarget: null, marSchedSyncedSvc: false,
    BG_STATE: { scheduleOn: true, pref: 'light', scheme: 'light', darkFrom: '00:00', darkTo: '23:59' },
    marScheduleRangeValid: () => true, marScheduleDark: () => true, marScheduleTarget: () => 'dark',
    themeSetPreference() { checks++; return true; }
  }, ['marScheduleCheck', 'marScheduleOnVis', 'marScheduleStop', 'marScheduleStart']);
  c.marScheduleStart(); c.marScheduleStart();
  assert.equal(e.intervals.size, 1);
  assert.equal(e.doc.count('visibilitychange'), 1);
  const lateVis = [...e.doc.listeners.get('visibilitychange')][0];
  c.disposed = true;
  c.marScheduleStop();
  lateVis();
  e.doc.dispatch('visibilitychange');
  assert.equal(e.intervals.size, 0);
  assert.equal(e.doc.count('visibilitychange'), 0);
  assert.equal(checks, 0);
});

test('system appearance and scheduled dark mode never conflict or fight each other', () => {
  const e = environment();
  const calls = [];
  let snap = { preference: 'system', active: { colorScheme: 'light' } };
  const mockTheme = {
    getTheme: () => snap,
    setTheme(next) {
      calls.push(next);
      snap = { preference: next, active: { colorScheme: next === 'system' ? (e.mq.matches ? 'dark' : 'light') : next } };
    }
  };
  let periodDark = true;
  const ctx = {
    ...e, disposed: false, body: e.doc.body,
    THEME_PREF_IDS: { light: true, dark: true, system: true },
    BG_STORE_KEY: 'dsh-theme-marathon.bg.v1',
    BG_SPEED_MAX: 5,
    BG_STATE: { anim: false, scheme: 'light', pref: 'system', scheduleOn: false, darkFrom: '20:00', darkTo: '07:00' },
    SYSTEM_MQ: null, SYSTEM_MQ_HANDLER: null,
    marSchedWriting: false, marSchedWriteAt: 0, marSchedLastTarget: null, marSchedSyncedSvc: false,
    themeSvc: () => mockTheme, themeOverrideTokens() {}, bgSave() {}, syncPanes() {}, captionPokeHead() {},
    bgApplyMode() {}, vtPour(fn) { fn(); }, bgNum(v, a, b) { return v < a ? a : v > b ? b : v; }
  };
  vm.createContext(ctx);
  vm.runInContext([
    'marTimeValid', 'marMinutes', 'marScheduleRangeValid', 'marScheduleDark', 'marScheduleTarget',
    'marSchedOwnWrite', 'marScheduleCheck', 'bgLoad', 'systemScheme', 'themeSnapshot',
    'themeAdoptScheme', 'themeAdopt', 'themeSetPreference', 'systemWatch'
  ].map(functionSource).join('\n'), ctx);

  // 1. Corrupted/migrated storage with BOTH scheduleOn=true and pref='system' is normalized on load
  ctx.marScheduleDark = () => periodDark;
  e.storage.set('dsh-theme-marathon.bg.v1', JSON.stringify({
    scheme: 'light', pref: 'system', scheduleOn: true, darkFrom: '20:00', darkTo: '07:00'
  }));
  const loaded = ctx.bgLoad();
  assert.equal(loaded.scheduleOn, true);
  assert.equal(loaded.pref, 'dark');
  assert.equal(loaded.scheme, 'dark');

  // 2. Equal darkFrom === darkTo makes marScheduleTarget() null and marScheduleCheck() a no-op
  ctx.BG_STATE.scheduleOn = true;
  ctx.BG_STATE.darkFrom = '20:00'; ctx.BG_STATE.darkTo = '20:00';
  assert.equal(ctx.marScheduleTarget(), null);
  assert.equal(ctx.marScheduleCheck(true, false), false);
  assert.deepEqual(calls, []);

  // 3. Valid range: enabling schedule switches out of 'system', and own write does NOT self-cancel scheduleOn
  ctx.BG_STATE.darkFrom = '20:00'; ctx.BG_STATE.darkTo = '07:00';
  ctx.BG_STATE.pref = 'system';
  periodDark = true;
  ctx.marScheduleCheck(true, false);
  assert.equal(ctx.BG_STATE.scheduleOn, true);
  assert.equal(ctx.BG_STATE.pref, 'dark');
  assert.equal(ctx.marSchedSyncedSvc, true);
  assert.deepEqual(calls, ['dark']);
  ctx.themeAdopt(true);
  assert.equal(ctx.BG_STATE.scheduleOn, true, 'own scheduled write must not turn off scheduleOn');

  // 4. OS matchMedia flip while scheduleOn=true is completely ignored
  ctx.systemWatch();
  e.mq.matches = false;
  e.mq.dispatch('change');
  assert.equal(ctx.BG_STATE.pref, 'dark');
  assert.equal(ctx.BG_STATE.scheme, 'dark');

  // 5. External switch to 'system' in 通用设置 automatically turns off scheduleOn and never fights back
  snap = { preference: 'system', active: { colorScheme: 'light' } };
  ctx.themeAdopt(true);
  assert.equal(ctx.BG_STATE.scheduleOn, false);
  assert.equal(ctx.BG_STATE.pref, 'system');
  assert.equal(ctx.BG_STATE.scheme, 'light');
  assert.equal(ctx.marScheduleCheck(false, false), false);

  // 6. External manual switch to 'light' during dark period (after own-write window) turns off scheduleOn
  ctx.BG_STATE.scheduleOn = true;
  ctx.BG_STATE.pref = 'dark';
  ctx.BG_STATE.scheme = 'dark';
  ctx.marSchedLastTarget = 'dark';
  ctx.marSchedWriteAt = Date.now() - 5000;
  snap = { preference: 'light', active: { colorScheme: 'light' } };
  ctx.themeAdopt(true);
  assert.equal(ctx.BG_STATE.scheduleOn, false);
  assert.equal(ctx.BG_STATE.pref, 'light');
  assert.equal(ctx.BG_STATE.scheme, 'light');

  // 7. Manual themeSetPreference('system') turns off scheduleOn unconditionally
  ctx.BG_STATE.scheduleOn = true;
  ctx.themeSetPreference('system', false);
  assert.equal(ctx.BG_STATE.scheduleOn, false);
  assert.equal(ctx.BG_STATE.pref, 'system');

  // 8. UI mutual exclusion check in syncPane source
  assert.ok(source.includes('var on = !BG_STATE.scheduleOn && btns[i].getAttribute(\'data-pair\') === BG_STATE.pref;'));
  assert.ok(source.includes('起止相同未生效'));
});

test('settings tab teardown restores native panel and permits HMR remount', () => {
  const e = environment(); const panel = e.doc.body.appendChild(e.doc.createElement('div'));
  const list = panel.appendChild(e.doc.createElement('nav')); list.className = 'hash_navList';
  const native = list.appendChild(e.doc.createElement('button')); native.className = 'hash_navCell hash_active';
  const c = loadFunctions({ ...e, disposed: false, settingsTabMounts: [], MAR_TAB_ICON: '',
    buildPane() { const pane = e.doc.createElement('div'); pane.setAttribute('data-mar-pane', '1'); return pane; }, syncPane() {}, updateRender() {}, updateBindPane() {}
  }, ['clearSettingsTabs', 'mountSettingsTab']);
  c.mountSettingsTab(panel);
  const tab = panel.querySelector('[data-mar-nav]');
  tab.dispatch('click', { preventDefault() {} });
  assert.equal(panel.classList.contains('mar-tab-on'), true);
  assert.equal(native.classList.contains('mar-nav-muted'), true);
  c.disposed = true; c.clearSettingsTabs(false);
  assert.equal(panel.__marTabMount, false); assert.equal(panel.classList.contains('mar-tab-on'), false);
  assert.equal(native.classList.contains('mar-nav-muted'), false); assert.equal(list.count('click'), 0);
  assert.equal(panel.querySelector('[data-mar-pane]'), null); assert.equal(panel.querySelector('[data-mar-nav]'), null);
  c.disposed = false; c.mountSettingsTab(panel);
  assert.equal(panel.querySelectorAll('[data-mar-nav]').length, 1);
  assert.equal(panel.querySelectorAll('[data-mar-pane]').length, 1);
  e.doc.body.removeChild(panel); c.clearSettingsTabs(true);
  assert.equal(c.settingsTabMounts.length, 0); assert.equal(list.count('click'), 0);
});

const billingFunctions = ['billingEnabled', 'billingDisplayedSessionId', 'billingDetachAll', 'billingCancelRequest',
  'billingClearState', 'billingOnVisibility', 'billingStop', 'billingApply', 'billingTick', 'billingFetch'];
function billingEnvironment() {
  const e = environment(); const pending = []; let selected = 'A';
  const sessionService = { list: { getSnapshot() { return { current: selected }; } } };
  const c = loadFunctions({ ...e, disposed: false, BILLING_STATE: { on: true }, BILLING_ENDPOINT: '/dsh-mls-billing/state',
    BILLING_POLL_MS: 2000, BILLING_FRESH_MS: 604800000, billingState: null, billingStateSessionId: null,
    billingOpen: {}, billingTimer: null, billingRequest: null, billingGeneration: 0,
    ctx: { get() { return sessionService; } }, staleInstance() { return false; },
    fetch(url, options) { return new Promise(resolve => pending.push({ url, options, resolve })); },
    buildTurnBlock(turn) { const block = e.doc.createElement('div'); block.setAttribute('data-mlsb-turn', turn.turn); return block; },
    billingAttach(host, block) { host.appendChild(block); }, updateTurnBlock(block, turn) { block.cost = turn.cost; },
    billingPollTick() {}
  }, billingFunctions);
  const tail = e.doc.body.appendChild(e.doc.createElement('div')); tail.setAttribute('data-turn-tail', '1');
  return { ...e, c, pending, sessionService, tail, select(value) { selected = value; } };
}
function invoice(sessionId, cost = 1) {
  return { current: { sessionId: 'OTHER' }, sessions: [{ sessionId, turns: [{ turn: 1, closed: true, endedAt: Date.now(), cost }] }] };
}
function respond(request, body) { request.resolve({ ok: true, async json() { return body; } }); }

test('billing fails closed without an unambiguous displayed session', async () => {
  const e = billingEnvironment(); e.select(null); delete e.sessionService.list;
  e.c.billingState = invoice('B'); e.c.billingStateSessionId = 'B';
  const stale = e.tail.appendChild(e.doc.createElement('div')); stale.setAttribute('data-mlsb-turn', '1');
  e.c.billingTick(); await e.c.billingFetch();
  assert.equal(e.tail.children.length, 0); assert.equal(e.pending.length, 0);
  e.sessionService.list = { getSnapshot: () => ({ byId: { A: { retainedBy: { mainView: 1 } }, B: { retainedBy: { mainView: 1 } } } }) };
  assert.equal(e.c.billingDisplayedSessionId(), null);
  e.sessionService.list.getSnapshot = () => ({ byId: { A: { retainedBy: { mainView: 1 } } } });
  assert.equal(e.c.billingDisplayedSessionId(), 'A');
});

test('billing matches response to selected session and deduplicates in-flight polls', async () => {
  const e = billingEnvironment(); const first = e.c.billingFetch(); await Promise.resolve();
  e.c.billingFetch(); assert.equal(e.pending.length, 1);
  assert.equal(e.pending[0].url, '/dsh-mls-billing/state?session=A');
  e.select('B'); e.c.billingTick(); const second = e.c.billingFetch(); await Promise.resolve();
  assert.equal(e.pending[0].options.signal.aborted, true); assert.equal(e.pending.length, 2);
  respond(e.pending[0], invoice('A', 99)); await first;
  assert.equal(e.tail.children.length, 0);
  respond(e.pending[1], invoice('B', 7)); await second;
  assert.equal(e.tail.children.length, 1); assert.equal(e.tail.children[0].cost, 7);
  e.select('A'); e.c.billingTick(); assert.equal(e.tail.children.length, 0);
});

test('billing unload cancels requests/listeners and rejects late responses', async () => {
  const e = billingEnvironment();
  e.doc.addEventListener('visibilitychange', e.c.billingOnVisibility);
  const work = e.c.billingFetch(); await Promise.resolve();
  e.c.disposed = true; e.c.billingStop();
  assert.equal(e.pending[0].options.signal.aborted, true);
  respond(e.pending[0], invoice('A', 100)); await work;
  e.doc.dispatch('visibilitychange');
  assert.equal(e.pending.length, 1); assert.equal(e.tail.children.length, 0);
  assert.equal(e.c.billingState, null); assert.equal(e.doc.count('visibilitychange'), 0);
  assert.equal(e.timeouts.size, 0);
});

test('billing off clears its interval and hung requests have a bounded lifetime', async () => {
  const e = billingEnvironment(); e.c.billingApply(); await Promise.resolve();
  assert.equal(e.intervals.size, 1);
  const timeout = [...e.timeouts.values()].find(x => x.ms === 10000);
  assert.ok(timeout); timeout.fn();
  assert.equal(e.c.billingRequest, null); assert.equal(e.pending[0].options.signal.aborted, true);
  e.c.BILLING_STATE.on = false; e.c.billingApply();
  assert.equal(e.intervals.size, 0); assert.equal(e.tail.children.length, 0);
});

test('interruption detection reads the latest tail in the active transcript', () => {
  const e = environment();
  const transcript = e.doc.body.appendChild(e.doc.createElement('div')); transcript.setAttribute('data-conversation-scroll', '');
  const old = transcript.appendChild(e.doc.createElement('div')); const oldTail = old.appendChild(e.doc.createElement('i')); oldTail.setAttribute('data-turn-tail', '1');
  const latest = transcript.appendChild(e.doc.createElement('div')); const newTail = latest.appendChild(e.doc.createElement('i')); newTail.setAttribute('data-turn-tail', '2');
  const outside = e.doc.body.appendChild(e.doc.createElement('div')); outside.setAttribute('data-turn-tail', '99');
  const c = loadFunctions({ ...e }, ['doneLastTail', 'doneDomInterrupted']);
  old.textContent = '已中断'; latest.textContent = '正常完成';
  assert.equal(c.doneDomInterrupted(), false); assert.equal(c.doneLastTail(), newTail);
  old.textContent = '正常完成'; latest.textContent = '已中断';
  assert.equal(c.doneDomInterrupted(), true); assert.equal(c.doneDomInterrupted(oldTail), false);
});

function installEngine(e) {
  const host = e.doc.body.appendChild(e.doc.createElement('div')); host.id = 'dshMarDoneHost';
  let writes = 0;
  const context2d = new Proxy({}, { get: () => () => {} });
  for (const id of ['md-scene', 'md-dots', 'md-tiles', 'md-banner-text']) {
    const node = host.appendChild(e.doc.createElement(id.includes('scene') || id.includes('dots') ? 'canvas' : 'div')); node.id = id;
    node.getContext = () => context2d;
    for (const prop of ['width', 'height']) Object.defineProperty(node, prop, { get: () => 0, set: () => { writes++; } });
  }
  vm.createContext(e); vm.runInContext(engineSource, e);
  return { host, api: e.window.__mbDone, writes: () => writes };
}

test('completion engines release resize/canvas ownership after every round', () => {
  const e = environment();
  for (let i = 0; i < 5; i++) {
    const engine = installEngine(e); engine.api.start();
    assert.equal(e.window.count('resize'), 1);
    e.window.dispatch('resize'); assert.ok(e.frames.size >= 1);
    engine.api.stop(); const before = engine.writes();
    e.doc.body.removeChild(engine.host); e.window.dispatch('resize');
    assert.equal(e.window.count('resize'), 0); assert.equal(e.doc.count('pointerdown'), 0);
    assert.equal(e.frames.size, 0); assert.equal(engine.writes(), before);
  }
});

test('completion dismiss cannot close the next overlay and stop cancels dismissal', () => {
  const e = environment(); const engine = installEngine(e); let old = 0, newer = 0;
  e.window.__mbDoneFinish = () => old++; engine.api.start(); engine.api.dismiss();
  const pending = [...e.timeouts.values()][0]; assert.ok(pending);
  e.window.__mbDoneFinish = () => newer++; pending.fn();
  assert.equal(old, 1); assert.equal(newer, 0);
  e.timeouts.clear(); engine.api.start(); engine.api.dismiss(); engine.api.stop();
  assert.equal(e.timeouts.size, 0); assert.equal(e.window.count('resize'), 0);
});

test('completion banner leaves nothing to the OS motion preference', () => {
  const doneCss = fs.readFileSync(path.join(__dirname, '../src/boot/done.css'), 'utf8');
  assert.doesNotMatch(doneCss, /@media\s*\(prefers-reduced-motion/);
  assert.match(doneCss, /body\.mar-motion-off #md-banner/);
  assert.match(doneCss, /body\.mar-motion-off \.md-line/);
});

test('the motion switch is the only reduced-motion gate, never the system preference', () => {
  const e = environment();
  e.mq.matches = true;   // Windows「动画效果」关着 -> Chromium 恒报 prefers-reduced-motion: reduce
  const c = loadFunctions({ ...e, disposed: false, body: e.doc.body, MOTION_STORE_KEY: 'mar.motion.override' },
    ['marMotionEnabled', 'marMotionBlocked', 'marMotionPaint']);
  c.marMotionPaint();                       // 默认「开」：系统 reduce 也不许藏层
  assert.equal(e.doc.body.classList.contains('mar-motion-off'), false);
  assert.equal(c.marMotionBlocked(), false);
  e.storage.set('mar.motion.override', '0'); // 用户关掉动效
  c.marMotionPaint();
  assert.equal(e.doc.body.classList.contains('mar-motion-off'), true);
  assert.equal(c.marMotionBlocked(), true);
  e.storage.delete('mar.motion.override');
  c.marMotionPaint();                        // 再打开：类必须撤掉（HMR 后同样）
  assert.equal(e.doc.body.classList.contains('mar-motion-off'), false);
});

for (const [label, code] of [['template', source], ['built bundle', fs.readFileSync(path.join(__dirname, '../client.js'), 'utf8')]]) {
test(`${label}: the two one-shot overlays hide only under body.mar-motion-off`, () => {
  assert.match(code, /body\.theme-marathon\.mar-motion-off \.mar-mosaic\{display:none!important;\}/);
  assert.match(code, /body\.theme-marathon\.mar-motion-off \.mar-board-intro\{display:none!important;\}/);
  assert.equal((code.match(/\.mar-mosaic\{display:none/g) || []).length, 1);
  assert.equal((code.match(/\.mar-board-intro\{display:none/g) || []).length, 1);
  // No @media (prefers-reduced-motion …) block may hide either overlay: the JS gate
  // already ignores the system preference, so a CSS guard keyed off it is a silent kill
  // (measured: 设置 opened with no reveal on a machine whose Windows animations are off).
  for (let at = 0; (at = code.indexOf('@media (prefers-reduced-motion', at)) >= 0; at += 1) {
    let open = code.indexOf('{', at);
    assert.ok(open > at, 'malformed reduced-motion media query');
    let depth = 0, close = open;
    for (; close < code.length; close++) {
      if (code[close] === '{') depth++;
      else if (code[close] === '}' && --depth === 0) break;
    }
    assert.ok(close > open, 'unterminated reduced-motion media query');
    const block = code.slice(open, close);
    assert.doesNotMatch(block, /mar-mosaic|mar-board-intro/, 'reduced-motion media query hides an overlay');
  }
});
}

for (const [label, code] of [['template', source], ['built bundle', fs.readFileSync(path.join(__dirname, '../client.js'), 'utf8')]]) {
test(`real ${label} apply/dispose/HMR leaves no timers, observers or native listeners`, () => {  const e = environment(); const observers = [];
  const root = e.doc.body.appendChild(e.doc.createElement('div')); root.id = 'root';
  e.storage.set('dsh-theme-marathon.bg.v1', JSON.stringify({ scheme: 'dark', schemeMode: 'system', anim: false }));
  e.storage.set('mar.boot.v1', JSON.stringify({ on: false }));
  let module;
  e.window.__ModuleLoader__ = { load(def) { module = def.factory(() => null); } };
  e.MutationObserver = class {
    constructor(fn) { this.fn = fn; observers.push(this); }
    observe() { this.active = true; }
    disconnect() { this.active = false; }
  };
  e.styles = { insert() { return () => {}; } };
  const theme = { overrideTokens() {}, getTheme() { return {}; }, setTheme() {} };
  const originalCancel = function () { return this === face ? 'cancelled' : 'wrong receiver'; };
  const face = { cancel: originalCancel, getSnapshot: () => ({ running: false, turnEnds: new Map() }) };
  const sessions = { list: { getSnapshot: () => ({ current: 'A', ids: ['A'], byId: { A: { running: false } } }), subscribe: () => () => {} },
    binding: () => ({ session: face }) };
  const ctx = { get(name) { return name === 'theme' ? theme : name === 'sessions' ? sessions : null; }, on() {}, inject() {} };
  vm.createContext(e); vm.runInContext(code, e);
  const first = module.apply(ctx); assert.equal(typeof first, 'function');
  assert.equal(e.doc.body.classList.contains('theme-marathon'), true);
  const firstCancel = face.cancel;
  assert.notEqual(firstCancel, originalCancel);
  assert.equal(face.cancel(), 'cancelled');
  const second = module.apply(ctx); first(); // runtime may deliver an old dispose late
  assert.equal(e.doc.body.classList.contains('theme-marathon'), true);
  assert.notEqual(face.cancel, firstCancel);
  second(); second();
  assert.equal(face.cancel, originalCancel);
  for (let i = 0; i < 3; i++) {
    const cleanup = module.apply(ctx);
    assert.notEqual(face.cancel, originalCancel);
    cleanup();
    assert.equal(face.cancel, originalCancel, 'persistent session must not retain old apply closures');
  }
  assert.equal(e.intervals.size, 0); assert.equal(e.timeouts.size, 0); assert.equal(e.frames.size, 0);
  assert.equal(e.window.count('resize'), 0); assert.equal(e.mq.count('change'), 0);
  assert.equal(e.doc.count('visibilitychange'), 0); assert.equal(e.doc.body.classList.contains('theme-marathon'), false);
  assert.ok(observers.every(x => !x.active)); assert.equal(e.window.__dshThemeMarathonApplied, false);
});
}

test('ASCII background WebGL path uses opaque low-power single draw call without re-uploading atlas on theme change', () => {
  const e = environment();
  const calls = { getContext: [], texImage2D: 0, drawArrays: 0, uniforms: {} };
  const fakeGl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, STATIC_DRAW: 6, FLOAT: 7, TEXTURE0: 8, TEXTURE_2D: 9,
    TEXTURE_MIN_FILTER: 10, TEXTURE_MAG_FILTER: 11, TEXTURE_WRAP_S: 12, TEXTURE_WRAP_T: 13,
    NEAREST: 14, CLAMP_TO_EDGE: 15, RGBA: 16, UNSIGNED_BYTE: 17, TRIANGLES: 18,
    createShader: () => ({}), shaderSource() {}, compileShader() {}, getShaderParameter: () => true,
    deleteShader() {}, createProgram: () => ({}), attachShader() {}, linkProgram() {},
    getProgramParameter: () => true, deleteProgram() {}, useProgram() {},
    createBuffer: () => ({}), bindBuffer() {}, bufferData() {}, deleteBuffer() {},
    getAttribLocation: () => 0, enableVertexAttribArray() {}, vertexAttribPointer() {},
    createTexture: () => ({}), activeTexture() {}, bindTexture() {}, texParameteri() {}, deleteTexture() {},
    texImage2D() { calls.texImage2D++; },
    getUniformLocation: (_, name) => name,
    uniform1i(loc, v) { calls.uniforms[loc] = v; },
    uniform1f(loc, v) { calls.uniforms[loc] = v; },
    uniform2f(loc, a, b) { calls.uniforms[loc] = [a, b]; },
    uniform3f(loc, a, b, c) { calls.uniforms[loc] = [a, b, c]; },
    viewport() {},
    drawArrays(mode, first, count) { calls.drawArrays++; assert.equal(mode, 18); assert.equal(count, 3); }
  };
  const atlasCtx = { setTransform() {}, clearRect() {}, fillText() {}, fillStyle: '', font: '', textBaseline: '' };
  const origCreate = e.doc.createElement.bind(e.doc);
  e.doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === 'canvas') {
      el.getContext = (type, opts) => {
        if (type === '2d') return atlasCtx;
        calls.getContext.push([type, opts]);
        return type === 'webgl2' ? fakeGl : null;
      };
    }
    return el;
  };
  const canvas = e.doc.createElement('canvas');
  const vsStart = source.indexOf('var BG_GL_VS =');
  const fsEnd = source.indexOf('function bgHasGl()');
  assert.ok(vsStart >= 0 && fsEnd > vsStart, 'missing WebGL shader sources');
  const glConsts = vm.runInNewContext(source.slice(vsStart, fsEnd) + '\n({ BG_GL_VS, BG_GL_FS })');
  const c = loadFunctions({
    ...e,
    BG_GL_VS: glConsts.BG_GL_VS,
    BG_GL_FS: glConsts.BG_GL_FS,
    disposed: false,
    BG_GLYPHS: '.:-+◦•▢▣',
    BG_MODES: { light: { field: '#FFFFFF', light: true }, dark: { field: '#0B0D0B', light: false } },
    BG_STATE: { anim: true, scheme: 'dark', cell: 16, alpha: 1, speed: 0.55 },
    ACCENT_STATE: { color: '#C0FE04' },
    ACCENT_DEFAULT: '#C0FE04',
    ACCENT_DIM: 0.925,
    bgCanvas: canvas, bgCtx: null,
    bgGl: null, bgGlProg: null, bgGlBuf: null, bgGlTex: null, bgGlTexKey: '', bgGlLoc: null, bgGlLost: false,
    bgAtlas: null, bgAtlasKey: '', bgAtlasCellPx: 0,
    bgDistSin: null, bgDistCos: null, bgSinC: null, bgSinR: null, bgSinDiag: null, bgBuckets: null,
    bgW: 0, bgH: 0, bgCols: 0, bgRows: 0, bgDpr: 1,
    bgNum(v, a, b) { return v < a ? a : v > b ? b : v; },
    accentNorm: v => String(v || '').trim().toUpperCase(),
    accentRgb: hex => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)],
    accentDim: hex => hex
  }, ['bgHasGl', 'bgCleanupGl', 'bgInitGl', 'bgEnsureAtlas', 'bgUploadGlAtlas', 'bgDrawGl', 'bgResize', 'bgDraw']);
  assert.equal(c.bgInitGl(canvas), true);
  assert.equal(calls.getContext[0][0], 'webgl2');
  assert.equal(calls.getContext[0][1].alpha, false);
  assert.equal(calls.getContext[0][1].powerPreference, 'low-power');
  c.bgResize();
  assert.equal(c.bgDistSin, null, 'WebGL path must skip allocating 2D Float32Array lookup tables');
  c.bgDraw(0.2);
  assert.equal(calls.texImage2D, 1);
  assert.equal(calls.drawArrays, 1);
  c.ACCENT_STATE.color = '#E60B10';
  c.BG_STATE.scheme = 'light';
  c.bgDraw(0.4);
  assert.equal(calls.texImage2D, 1, 'changing accent/scheme must not re-upload glyph atlas');
  assert.equal(calls.drawArrays, 2);
  assert.deepEqual(calls.uniforms.uBg, [1, 1, 1]);
  assert.equal(calls.uniforms.uInk[0], 0xE6 / 255);
  c.bgCleanupGl();
  assert.equal(c.bgGl, null);
});

test('dot engine deduplicates 15fps frames and skips unchanged set() calls', () => {
  const e = environment();
  let now = 0;
  e.window.performance = { now: () => now };
  e.performance = e.window.performance;
  e.document = e.doc;
  e.document.hidden = false;
  e.requestAnimationFrame = e.window.requestAnimationFrame;
  e.cancelAnimationFrame = e.window.cancelAnimationFrame;
  let drawCalls = 0;
  e.window.__marThinkAnim = { draw() { drawCalls++; } };
  const origCreate = e.doc.createElement.bind(e.doc);
  e.doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === 'canvas') el.getContext = () => ({ setTransform() {}, clearRect() {} });
    return el;
  };
  const host = e.doc.body.appendChild(e.doc.createElement('div'));
  host.getBoundingClientRect = () => ({ width: 96, height: 96 });
  const dotSrc = fs.readFileSync(path.join(__dirname, '../src/run/engine-dot.js'), 'utf8');
  vm.createContext(e);
  vm.runInContext(dotSrc, e);
  const inst = e.window.__marDotEngine.create(host, { reduced: false, fresh: '#C0FE04' });
  assert.equal(drawCalls, 1);
  // Same 15fps frame bucket (t = 10ms, 30ms < 66.6ms)
  const firstRaf = [...e.frames.entries()][0];
  e.frames.delete(firstRaf[0]);
  now = 10; firstRaf[1](now);
  assert.equal(drawCalls, 1, 'same 15fps bucket should not redraw');
  assert.equal(e.frames.size, 0, 'should sleep via timeout rather than busy-spinning rAF');
  assert.ok(e.timeouts.size >= 1);
  // Unchanged set() is a no-op
  inst.set({ fresh: '#C0FE04', reduced: false });
  assert.equal(drawCalls, 1, 'unchanged set() must not redraw');
  // Changed fresh color triggers immediate redraw
  inst.set({ fresh: '#E60B10', reduced: false });
  assert.equal(drawCalls, 2, 'changed fresh color must redraw');
  inst.destroy();
  assert.equal(e.timeouts.size, 0);
  assert.equal(e.frames.size, 0);
});

test('run engine dirty-checks set() and sleeps during the static packet gap', () => {
  const e = environment();
  let now = 0;
  let measureTextCalls = 0;
  e.window.performance = { now: () => now };
  e.performance = e.window.performance;
  e.document = e.doc;
  e.document.hidden = false;
  e.requestAnimationFrame = e.window.requestAnimationFrame;
  e.cancelAnimationFrame = e.window.cancelAnimationFrame;
  const ctx2d = new Proxy({
    fillStyle: '#010203',
    measureText() { measureTextCalls++; return { width: 40 }; }
  }, { get: (target, prop) => prop in target ? target[prop] : () => {} });
  const origCreate = e.doc.createElement.bind(e.doc);
  e.doc.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === 'canvas') el.getContext = () => ctx2d;
    return el;
  };
  const host = e.doc.body.appendChild(e.doc.createElement('div'));
  host.clientWidth = 600;
  const runSrc = fs.readFileSync(path.join(__dirname, '../src/run/engine-run.js'), 'utf8');
  vm.createContext(e);
  vm.runInContext(runSrc, e);
  const inst = e.window.__marRunEngine.create(host, { height: 132, reduced: false });
  const afterInit = measureTextCalls;
  inst.set({ mode: 'run', title: '深度求索中', meta: '用时 0 秒', action: '调用工具 · read', reduced: false });
  assert.equal(measureTextCalls, afterInit, 'unchanged set() must skip rebuild()/measureText');
  inst.set({ mode: 'run', title: '深度求索中', meta: '用时 1 秒', action: '调用工具 · read', reduced: false });
  assert.ok(measureTextCalls > afterInit, 'changed meta must rebuild text metrics');
  // Jump to idle gap (u = 2.0s in [1.48s, 3.0s))
  const firstRaf = [...e.frames.entries()][0];
  e.frames.delete(firstRaf[0]);
  e.timeouts.clear();
  now = 2000;
  firstRaf[1](now);
  assert.equal(e.frames.size, 0, 'idle gap must not keep requesting rAF');
  assert.equal(e.timeouts.size, 1, 'idle gap must sleep with a single timeout until next loop');
  const sleepEntry = [...e.timeouts.values()][0];
  assert.ok(sleepEntry.ms >= 900 && sleepEntry.ms <= 1050, 'should sleep ~1s until t=3.0s loop start');
  inst.destroy();
  assert.equal(e.timeouts.size, 0);
  assert.equal(e.frames.size, 0);
});

test('bgPaintWalker marks conversation scroll container but prunes transcript descendants', () => {
  const e = environment();
  e.window.getComputedStyle = () => ({ position: 'relative', backgroundColor: 'rgb(11, 13, 11)', backgroundImage: 'none' });
  const center = e.doc.body.appendChild(e.doc.createElement('div'));
  const scroll = center.appendChild(e.doc.createElement('div'));
  scroll.setAttribute('data-conversation-scroll', '');
  const msg = scroll.appendChild(e.doc.createElement('div'));
  const tail = center.appendChild(e.doc.createElement('div'));
  tail.setAttribute('data-turn-tail', '1');
  const tailChild = tail.appendChild(e.doc.createElement('div'));
  const tool = center.appendChild(e.doc.createElement('div'));
  tool.setAttribute('data-tool', 'read');
  const c = loadFunctions({ ...e }, ['bgModal', 'bgLayer', 'bgIsComposerSeat', 'bgPaints', 'bgPaintWalker']);
  const out = [];
  c.bgPaintWalker(center, out, 0);
  assert.ok(out.includes(center));
  assert.ok(out.includes(scroll), 'scroll container itself can still be cleared');
  assert.ok(!out.includes(msg), 'must not descend into transcript messages');
  assert.ok(!out.includes(tail) && !out.includes(tailChild), 'must prune turn-tail nodes');
  assert.ok(!out.includes(tool), 'must prune tool nodes');
});

test('long-transcript CSS uses content-visibility auto on historical chat flow items', () => {
  const { css } = themeStyles();
  assert.ok(css.includes('body.theme-marathon [data-conversation-scroll] [data-slot="conversation.chat.flow"] > [data-chat-flow-key]:not([data-turn-process-hidden]):not(:nth-last-child(-n+12)){'));
  assert.ok(css.includes('content-visibility:auto;contain-intrinsic-size:auto 48px;'));
});

test('updateTurnBlock skips redundant DOM writes when turn data and open state are unchanged', () => {
  const e = environment();
  let textWrites = 0, attrWrites = 0;
  function mkNode() {
    let val = '';
    return {
      className: '',
      classList: { s: new Set(), add(c) { this.s.add(c); }, remove(c) { this.s.delete(c); } },
      set textContent(v) { textWrites++; val = v; },
      get textContent() { return val; },
      setAttribute() { attrWrites++; }
    };
  }
  const clockNode = mkNode();
  const block = {
    __marSig: '',
    mlsbValues: { hitRate: mkNode(), miss: mkNode(), hit: mkNode(), write: mkNode(), out: mkNode(), cost: mkNode() },
    mlsbCrosses: [mkNode(), mkNode()],
    mlsbHead: mkNode(),
    classList: { s: new Set(), add(c) { this.s.add(c); }, remove(c) { this.s.delete(c); } },
    querySelector: () => clockNode
  };
  const billingOpen = { 1: false };
  const c = loadFunctions({
    ...e,
    BILLING_ROWS: [['', 'hitRate', 1], ['', 'miss', 0], ['', 'hit', 0], ['', 'write', 0], ['', 'out', 0], ['', 'cost', 0]],
    billingOpen
  }, ['mlsbCount', 'mlsbMoney', 'mlsbClock', 'updateTurnBlock']);
  const turn = { turn: 1, totals: { hitRate: 0.9, miss: 10, hit: 90, write: 0, out: 5 }, cost: 0.02, currency: 'CNY', durationMs: 5000 };
  c.updateTurnBlock(block, turn);
  const firstText = textWrites, firstAttr = attrWrites;
  assert.ok(firstText > 0 && firstAttr === 1);
  // Identical second call performs zero DOM writes
  c.updateTurnBlock(block, turn);
  assert.equal(textWrites, firstText);
  assert.equal(attrWrites, firstAttr);
  // Changing open state triggers update immediately
  billingOpen[1] = true;
  c.updateTurnBlock(block, turn);
  assert.ok(textWrites > firstText && attrWrites === 2);
});

test('pure right-angle theme zeroes all DSH radius tokens, scrollbar thumb, and billing card radius', () => {
  const { css } = themeStyles();
  for (const token of ['--dsw-radius-xs', '--dsw-radius-sm', '--dsw-radius-md',
    '--dsw-radius-lg', '--dsw-radius-xl', '--dsw-radius-panel', '--dsh-windows-content-radius']) {
    assert.ok(source.includes(`'${token}':`), `missing ${token} in MAR_TOKEN_MAP`);
    assert.ok(css.includes(`${token}:0px;`), `missing ${token}:0px in CSS`);
  }
  assert.ok(css.includes('body.theme-marathon ::-webkit-scrollbar-thumb{border-radius:0!important;}'));
  assert.ok(css.includes('--mlsb-radius:0px;'));
  assert.ok(!css.includes('--mlsb-radius:calc(6px'));
});
