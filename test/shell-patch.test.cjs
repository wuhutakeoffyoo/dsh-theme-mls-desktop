'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const asar = require('../shell-patch/lib/asar.cjs');
const next = require('../shell-patch/next-desktop.cjs');
const transaction = require('../shell-patch/lib/archive-transaction.cjs');
const upstreamPatches = require('../shell-patch/patches.cjs');

const SHELL = path.resolve(__dirname, '../shell-patch');
const NEXT_FILES = ['lib/main.js', 'lib/preload-app.cjs', 'node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html'];
const STOCK_MAIN = [
  'import { safeStorage, session, shell, systemPreferences } from "electron";',
  'const WINDOWS_CAPTION_FILL = "#00000000";',
  'function options(primary) { return {',
  '\t\t...process.platform === "win32" && primary ? {',
  '\t\t\ttitleBarStyle: "hidden",',
  '\t\t\ttitleBarOverlay: { color: WINDOWS_CAPTION_FILL }',
  '\t\t} : {}',
  '}; }',
  'function applyWindowMaterial(window, material) {',
  '\twindow.setBackgroundColor(material === "off" ? nativeTheme.shouldUseDarkColors ? "#1b1b1c" : "#f9fafb" : "#00000000");',
  '}',
  'function install(mainWindow) {',
  '\tipcMain.on(IPC.windowsAppearance, (event, language, sidebarFill, symbolColor) => {',
  '\t\t\tif (validColor(symbolColor)) mainWindow.setTitleBarOverlay({',
  '\t\t\t\tcolor: WINDOWS_CAPTION_FILL,',
  '\t\t\t\tsymbolColor',
  '\t\t\t});',
  '\t});',
  '}'
].join('\n');
const STOCK_PRELOAD = 'if (location.protocol === "dsh-app:" && location.hostname === "app") {\n}\n';
const STOCK_INDEX = '<!doctype html>\n<html>\n  <head>\n    <meta charset="utf-8" />\n  </head>\n<body></body></html>\n';

function nextTexts(state = 'stock') {
  if (state === 'stock') return [STOCK_MAIN, STOCK_PRELOAD, STOCK_INDEX];
  let main = next.upgradeMain(next.patchMain(STOCK_MAIN));
  let preload = next.upgradePreload(next.patchPreload(STOCK_PRELOAD));
  if (state === 'legacy') {
    main = main.slice(0, main.indexOf('let mlsPseudoMax = false;')) +
      main.slice(main.indexOf('ipcMain.on("dsh-desktop:boot-chrome"'));
    preload = next.patchPreload(STOCK_PRELOAD).replace(/\t\tconst installMlsWindowControls[\s\S]*?\t\tinstallMlsWindowControls\(\);/, '');
  }
  return [main, preload, next.patchIndex(STOCK_INDEX)];
}

function fixture(t, texts = nextTexts(), files = NEXT_FILES, version = '1.0.0') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mls-shell-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'install');
  const resources = path.join(app, 'resources');
  fs.mkdirSync(resources, { recursive: true });
  function pack(destination, bodies = texts, build = version) {
    const tree = fs.mkdtempSync(path.join(root, 'tree-'));
    const entries = {
      'package.json': JSON.stringify({ name: '@deepseek-ai/dsh-desktop', version: build }),
      'untouched.bin': Buffer.from([0, 255, 128, 23]),
      'native/tool.node': Buffer.from('external-native-fixture')
    };
    files.forEach((file, index) => { entries[file] = bodies[index]; });
    for (const [relative, body] of Object.entries(entries)) {
      const file = path.join(tree, ...relative.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    }
    asar.createPackage(tree, destination, { unpacked: ['native/tool.node'] });
    return destination;
  }
  const live = pack(path.join(resources, 'app.asar'));
  return { root, app, resources, live, pack, bytes: fs.readFileSync(live) };
}

/** Load real shell sources in an isolated CommonJS graph with injectable I/O.
 * No global fs monkeypatch, real installation lookup, or executable patch command.
 */
function loadShell(entry, { io = fs, overrides = {}, childProcess = { spawnSync: () => ({ status: 0 }) } } = {}) {
  const cache = new Map();
  const lines = [];
  const fakeProcess = { ...process, env: { ...process.env, DSH_PATCH_KEEP_SCRATCH: '0', DSH_PATCH_DUMP_ANCHORS: '0' } };
  const logging = { log: (...args) => lines.push(args.join(' ')), warn: (...args) => lines.push(args.join(' ')), error: (...args) => lines.push(args.join(' ')) };
  function load(filename) {
    if (Object.hasOwn(overrides, filename)) return overrides[filename];
    if (filename === path.join(SHELL, 'lib/real-fs.cjs')) return io;
    if (cache.has(filename)) return cache.get(filename).exports;
    const mod = { exports: {} };
    cache.set(filename, mod);
    function localRequire(specifier) {
      if (specifier === 'child_process') return childProcess;
      if (specifier.startsWith('.')) return load(path.resolve(path.dirname(filename), specifier));
      return require(specifier);
    }
    const source = fs.readFileSync(filename, 'utf8').replace(/^#![^\n]*\n/u, '');
    const wrapper = vm.runInNewContext('(function(require,module,exports,__filename,__dirname){\n' + source + '\n})', {
      Buffer, console: logging, process: fakeProcess, Set, Map, URL
    }, { filename });
    wrapper(localRequire, mod, mod.exports, filename, path.dirname(filename));
    return mod.exports;
  }
  return { api: load(path.join(SHELL, entry)), lines };
}

function readonlyFs() {
  const writes = [];
  const mutators = new Set(['writeFileSync', 'appendFileSync', 'copyFileSync', 'mkdirSync', 'mkdtempSync', 'renameSync', 'rmSync', 'unlinkSync', 'symlinkSync', 'truncateSync', 'writeSync', 'chmodSync']);
  const io = new Proxy(fs, { get(target, key) {
    if (mutators.has(key)) return (...args) => { writes.push([key, ...args]); throw new Error('unexpected write: ' + key); };
    if (key === 'openSync') return (file, flags, ...args) => {
      if (typeof flags !== 'string' || flags !== 'r') { writes.push(['openSync', file, flags]); throw new Error('unexpected writable open'); }
      return fs.openSync(file, flags, ...args);
    };
    return target[key];
  } });
  return { io, writes };
}

function instrumentFs(f, onRename = () => {}) {
  const renames = [];
  const stages = [];
  const writesToLive = [];
  const io = new Proxy(fs, { get(target, key) {
    if (key === 'renameSync') return (from, to) => {
      renames.push([from, to]);
      onRename(from, to, renames.length);
      return fs.renameSync(from, to);
    };
    if (key === 'mkdtempSync') return (prefix) => { const result = fs.mkdtempSync(prefix); stages.push(result); return result; };
    if (['writeFileSync', 'copyFileSync', 'openSync'].includes(key)) return (...args) => {
      const destination = key === 'copyFileSync' ? args[1] : args[0];
      if (destination === f.live && (key !== 'openSync' || args[1] !== 'r')) {
        writesToLive.push([key, ...args]);
        throw new Error('live must never be opened for writing');
      }
      return target[key](...args);
    };
    return target[key];
  } });
  return { io, renames, stages, writesToLive };
}

function systemError(code) { return Object.assign(new Error(code), { code }); }

// Small patch payloads isolate upstream apply's transaction/control flow. The
// production payload is unchanged, and its real revision rules are tested below.
function tinyUpstreamPatches() {
  const files = upstreamPatches.TARGET_FILES;
  const marker = 'fixture-patched';
  return {
    MARKER: marker, TARGET_FILES: files,
    PATCHES: files.map((file, index) => ({ file, name: file, anchor: `stock-${index}`, replacement: `${marker}-${index}`, already: `${marker}-${index}` })),
    revisionState: (_file, text) => text.includes(marker) ? 'current' : 'unpatched',
    revisionComment: () => marker
  };
}

function upstreamFixture(t) {
  const patches = tinyUpstreamPatches();
  const f = fixture(t, patches.TARGET_FILES.map((_file, index) => `stock-${index}`), patches.TARGET_FILES);
  return { ...f, patches, overrides: { [path.join(SHELL, 'patches.cjs')]: patches } };
}

test('requiring NEXT is inert; invalid arguments fail before any write', (t) => {
  const f = fixture(t);
  const { io, writes } = readonlyFs();
  const { api } = loadShell('next-desktop.cjs', { io });
  const invalid = [
    [], ['--app'], ['--app', '--check'], ['--app', ' '], ['--app', f.app, '--unknown'],
    ['--app', f.app, '--check', '--unknown'], ['--app', f.app, '--check', '--revert'],
    ['--app', f.app, '--app', f.app], ['--app', f.app, '--check', '--check'], ['--help', '--unknown']
  ];
  for (const args of invalid) assert.throws(() => api.main(args));
  assert.equal(api.main(['--help']), 0);
  assert.deepEqual(writes, []);
  assert.deepEqual(fs.readFileSync(f.live), f.bytes);
});

for (const state of ['stock', 'legacy', 'current']) {
  test(`NEXT --check is truly read-only for ${state}, including fullscreen upgrade detection`, (t) => {
    const f = fixture(t, nextTexts(state));
    const { io, writes } = readonlyFs();
    const noExtract = { ...asar, extractAll() { throw new Error('check must not extract'); } };
    const { api, lines } = loadShell('next-desktop.cjs', { io, overrides: { [path.join(SHELL, 'lib/asar.cjs')]: noExtract } });
    assert.equal(api.main(['--app', f.app, '--check']), 0);
    const targetLines = lines.filter((line) => NEXT_FILES.some((file) => line.endsWith(file)));
    assert.equal(targetLines.length, 3);
    if (state === 'legacy') {
      assert.match(targetLines[0], /UPGRADE/);
      assert.match(targetLines[1], /UPGRADE/);
    } else assert.ok(targetLines.every((line) => line.includes(state === 'stock' ? 'STOCK' : 'PATCHED')));
    assert.deepEqual(writes, []);
    assert.deepEqual(fs.readFileSync(f.live), f.bytes);
    assert.deepEqual(fs.readdirSync(f.resources).sort(), ['app.asar', 'app.asar.unpacked']);
  });
}

test('NEXT check refuses partial fullscreen payload rather than trusting its marker', (t) => {
  const texts = nextTexts('current');
  texts[1] = texts[1].replace('chrome: bootChrome, fullscreen: bootFullscreen', 'chrome: bootChrome');
  const f = fixture(t, texts);
  const { io, writes } = readonlyFs();
  assert.throws(() => loadShell('next-desktop.cjs', { io }).api.main(['--app', f.app, '--check']), /incomplete NEXT patch/);
  assert.deepEqual(writes, []);
});

test('auto --check never writes cache, acquires locks or runs apply/revert', (t) => {
  const f = fixture(t);
  for (const state of ['current', 'unpatched', 'stale', 'mixed', 'unreadable']) {
    const { io, writes } = readonlyFs();
    const target = {
      resolveApp: () => ({ app: f.app, how: 'fixture' }),
      probeShell: () => ({ state, archive: f.live, files: {}, backup: null }),
      writeCache() { throw new Error('cache write during --check'); },
      needsPatch: (value) => value === 'unpatched', needsRepair: (value) => ['stale', 'mixed'].includes(value)
    };
    const { api } = loadShell('auto.cjs', { io, overrides: { [path.join(SHELL, 'target.cjs')]: target } });
    assert.equal(api.main(['--app', f.app, '--check', '--repair'], {}), ['stale', 'mixed', 'unreadable'].includes(state) ? 4 : 0);
    assert.deepEqual(writes, []);
  }
});

test('transaction commits same-volume staging and verifies installed bytes', (t) => {
  const f = fixture(t);
  const staged = f.pack(path.join(f.resources, 'staged.asar'), nextTexts('current'));
  const expected = fs.readFileSync(staged);
  const tracking = instrumentFs(f);
  loadShell('lib/archive-transaction.cjs', { io: tracking.io }).api.commitArchive(f.live, staged);
  assert.deepEqual(fs.readFileSync(f.live), expected);
  assert.equal(tracking.renames.length, 2);
  assert.ok(tracking.stages.every((stage) => path.dirname(stage) === f.resources));
  assert.deepEqual(tracking.writesToLive, []);
  assert.equal(fs.existsSync(staged), false);
  assert.ok(!fs.readdirSync(f.resources).some((name) => name.startsWith('.dsh-patch-recovery-')));
});

test('cross-volume stage is rejected before any mutation', (t) => {
  const f = fixture(t);
  const staged = f.pack(path.join(f.root, 'other-volume.asar'), nextTexts('current'));
  const { io: readonly, writes } = readonlyFs();
  const io = new Proxy(readonly, { get(target, key) {
    if (key === 'statSync') return (file) => ({ ...fs.statSync(file), dev: file === staged ? 2 : 1 });
    return target[key];
  } });
  assert.throws(() => loadShell('lib/archive-transaction.cjs', { io }).api.commitArchive(f.live, staged), /different volume/);
  assert.deepEqual(fs.readFileSync(f.live), f.bytes);
  assert.deepEqual(writes, []);
});

for (const code of ['EXDEV', 'EPERM', 'EBUSY', 'EIO']) {
  test(`second rename ${code} restores the original live archive`, (t) => {
    const f = fixture(t);
    const staged = f.pack(path.join(f.resources, 'staged.asar'), nextTexts('current'));
    const tracking = instrumentFs(f, (from, to) => { if (from === staged && to === f.live) throw systemError(code); });
    assert.throws(() => loadShell('lib/archive-transaction.cjs', { io: tracking.io }).api.commitArchive(f.live, staged), /installation restored.*Quit DSH/);
    assert.equal(tracking.renames.length, 3);
    assert.deepEqual(fs.readFileSync(f.live), f.bytes);
    assert.equal(fs.existsSync(staged), true);
    assert.deepEqual(tracking.writesToLive, []);
  });
}

test('post-install verification failure rolls back instead of reporting success', (t) => {
  const f = fixture(t);
  const staged = f.pack(path.join(f.resources, 'staged.asar'), nextTexts('current'));
  let installed = false;
  const tracking = instrumentFs(f, (from, to) => { if (from === staged && to === f.live) installed = true; });
  const io = new Proxy(tracking.io, { get(target, key) {
    if (key === 'readFileSync') return (file, ...args) => {
      const bytes = fs.readFileSync(file, ...args);
      if (file === f.live && installed) { installed = false; return Buffer.concat([bytes, Buffer.from('tampered')]); }
      return bytes;
    };
    return target[key];
  } });
  assert.throws(() => loadShell('lib/archive-transaction.cjs', { io }).api.commitArchive(f.live, staged), /installation restored/);
  assert.deepEqual(fs.readFileSync(f.live), f.bytes);
  assert.equal(tracking.renames.length, 4);
});

test('rollback failure retains original recovery archive and reports its location', (t) => {
  const f = fixture(t);
  const staged = f.pack(path.join(f.resources, 'staged.asar'), nextTexts('current'));
  const tracking = instrumentFs(f, (_from, _to, count) => { if (count >= 2) throw systemError('EBUSY'); });
  assert.throws(() => loadShell('lib/archive-transaction.cjs', { io: tracking.io }).api.commitArchive(f.live, staged), /ROLLBACK FAILED.*Recovery archive:/);
  const recovery = tracking.stages.find((stage) => stage.includes('.dsh-patch-recovery-'));
  assert.deepEqual(fs.readFileSync(path.join(recovery, 'app.asar')), f.bytes);
  assert.equal(fs.existsSync(f.live), false);
});

test('NEXT apply stages beside live, verifies, is idempotent, and reverts transactionally', (t) => {
  const f = fixture(t);
  const native = fs.readFileSync(path.join(f.live + '.unpacked', 'native/tool.node'));
  const tracking = instrumentFs(f);
  const { api } = loadShell('next-desktop.cjs', { io: tracking.io, childProcess: require('node:child_process') });
  assert.equal(api.main(['--app', f.app]), 0);
  assert.ok(tracking.stages.every((stage) => path.dirname(stage) === f.resources));
  assert.deepEqual(fs.readFileSync(f.live + '.bak-mls-next'), f.bytes);
  assert.ok(api.planArchive(f.live).every((entry) => entry.state === 'PATCHED'));
  assert.deepEqual(fs.readFileSync(path.join(f.live + '.unpacked', 'native/tool.node')), native);
  const { io, writes } = readonlyFs();
  assert.equal(loadShell('next-desktop.cjs', { io }).api.main(['--app', f.app]), 0);
  assert.deepEqual(writes, []);
  assert.equal(api.main(['--app', f.app, '--revert']), 0);
  assert.deepEqual(fs.readFileSync(f.live), f.bytes);
  assert.deepEqual(tracking.writesToLive, []);
});

test('NEXT verifies the staged tree before backup or live renames', (t) => {
  const f = fixture(t);
  const tracking = instrumentFs(f);
  const corruptPacker = { ...asar, createPackage(tree, staged, options) {
    const result = asar.createPackage(tree, staged, options);
    const { header, contentOffset } = asar.readHeader(staged);
    const offset = contentOffset + Number(header.files.lib.files['main.js'].offset);
    const bytes = fs.readFileSync(staged);
    bytes[offset] ^= 1;
    fs.writeFileSync(staged, bytes);
    return result;
  } };
  const { api } = loadShell('next-desktop.cjs', { io: tracking.io, overrides: { [path.join(SHELL, 'lib/asar.cjs')]: corruptPacker } });
  assert.throws(() => api.main(['--app', f.app]), /staged archive failed verification/);
  assert.deepEqual(fs.readFileSync(f.live), f.bytes);
  assert.equal(fs.existsSync(f.live + '.bak-mls-next'), false);
  assert.deepEqual(tracking.renames, []);
});

for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
  test(`upstream apply ${code} never truncates a locked live archive`, (t) => {
    const f = upstreamFixture(t);
    const tracking = instrumentFs(f, (from) => { if (from === f.live) throw systemError(code); });
    const { api } = loadShell('apply.cjs', { io: tracking.io, overrides: f.overrides });
    assert.throws(() => api.main(['--app', f.app]), /installation unchanged.*Quit DSH/);
    assert.deepEqual(fs.readFileSync(f.live), f.bytes);
    assert.deepEqual(fs.readFileSync(f.live + '.dsh-theme-marathon.bak'), f.bytes);
    assert.deepEqual(tracking.writesToLive, []);
  });
}

test('upstream apply succeeds and upstream revert never writes live in place', (t) => {
  const f = upstreamFixture(t);
  const tracking = instrumentFs(f);
  assert.equal(loadShell('apply.cjs', { io: tracking.io, overrides: f.overrides }).api.main(['--app', f.app]), 0);
  assert.notDeepEqual(fs.readFileSync(f.live), f.bytes);
  assert.equal(loadShell('revert.cjs', { io: tracking.io, overrides: f.overrides }).api.main(['--app', f.app]), 0);
  assert.deepEqual(fs.readFileSync(f.live), f.bytes);
  assert.deepEqual(tracking.writesToLive, []);
});

for (const flavor of ['next', 'upstream']) {
  test(`${flavor} revert second rename failure restores the patched installation`, (t) => {
    const f = flavor === 'next' ? fixture(t, nextTexts('current')) : upstreamFixture(t);
    if (flavor === 'upstream') f.pack(f.live, f.patches.TARGET_FILES.map((_file, index) => `fixture-patched-${index}`));
    const installed = fs.readFileSync(f.live);
    const backup = f.live + (flavor === 'next' ? '.bak-mls-next' : '.dsh-theme-marathon.bak');
    const stock = flavor === 'next' ? nextTexts() : f.patches.TARGET_FILES.map((_file, index) => `stock-${index}`);
    f.pack(backup, stock);
    const tracking = instrumentFs(f, (from, to) => { if (to === f.live && !from.includes('.dsh-patch-recovery-')) throw systemError('EBUSY'); });
    const { api } = loadShell(flavor === 'next' ? 'next-desktop.cjs' : 'revert.cjs', { io: tracking.io, overrides: f.overrides });
    const args = ['--app', f.app, ...(flavor === 'next' ? ['--revert'] : [])];
    assert.throws(() => api.main(args), /installation restored/);
    assert.deepEqual(fs.readFileSync(f.live), installed);
    assert.deepEqual(tracking.writesToLive, []);
  });
}

test('old-version or different-tree backup is rejected without any write', (t) => {
  const f = fixture(t, nextTexts('current'));
  const backup = f.live + '.bak-mls-next';
  f.pack(backup, nextTexts(), '0.9.0');
  const { io, writes } = readonlyFs();
  assert.throws(() => loadShell('next-desktop.cjs', { io }).api.main(['--app', f.app, '--revert']), /backup does not match.*package.json/);
  assert.deepEqual(writes, []);
  assert.deepEqual(fs.readFileSync(f.live), f.bytes);
  f.pack(backup, nextTexts());
  const tree = fs.mkdtempSync(path.join(f.root, 'mismatch-'));
  asar.extractAll(backup, tree);
  fs.writeFileSync(path.join(tree, 'untouched.bin'), 'same-version different build');
  asar.createPackage(tree, backup, { unpacked: ['native/tool.node'] });
  assert.throws(() => transaction.assertBackupCompatible(f.live, backup, NEXT_FILES, 'dsh-theme-mls-next'), /backup does not match.*untouched.bin/);
});

test('stock apply rejects an old backup, and patched backup is never accepted as pristine', (t) => {
  const f = fixture(t);
  const backup = f.live + '.bak-mls-next';
  f.pack(backup, nextTexts(), '0.9.0');
  const { io, writes } = readonlyFs();
  assert.throws(() => loadShell('next-desktop.cjs', { io }).api.main(['--app', f.app]), /backup does not match/);
  assert.deepEqual(writes, []);
  f.pack(backup, nextTexts('current'));
  assert.throws(() => transaction.assertBackupCompatible(f.live, backup, NEXT_FILES, 'dsh-theme-mls-next'), /backup is patched/);
});

test('real upstream revision rules allow first-frame HTML restore without the main MARKER', (t) => {
  const files = upstreamPatches.TARGET_FILES;
  const stock = files.map((_file, index) => `stock ${index}`);
  const patched = files.map((file) => `/* ${upstreamPatches.revisionComment(file)} */\npatched`);
  const f = fixture(t, patched, files);
  const backup = f.live + '.dsh-theme-marathon.bak';
  f.pack(backup, stock);
  const tracking = instrumentFs(f);
  assert.equal(loadShell('revert.cjs', { io: tracking.io }).api.main(['--app', f.app]), 0);
  assert.deepEqual(fs.readFileSync(f.live), fs.readFileSync(backup));
  assert.deepEqual(tracking.writesToLive, []);
});

test('upstream malformed --app and unknown flags fail before resolving or writing', (t) => {
  const f = fixture(t);
  const { io, writes } = readonlyFs();
  for (const entry of ['apply.cjs', 'revert.cjs']) {
    const { api } = loadShell(entry, { io, overrides: { [path.join(SHELL, 'target.cjs')]: { resolveApp() { throw new Error('unexpected discovery'); } } } });
    for (const args of [['--app'], ['--app', '--check'], ['--app', f.app, '--unknown']]) {
      assert.throws(() => api.main(args), /missing value|unknown argument/);
    }
  }
  assert.deepEqual(writes, []);
});

test('NEXT 2.0.23-next anchor omits native titleBarOverlay when transparent and preserves it when disabled', (t) => {
  const STOCK_MAIN_23 = STOCK_MAIN.replace(
    '\t\t...process.platform === "win32" && primary ? {\n\t\t\ttitleBarStyle: "hidden",\n\t\t\ttitleBarOverlay: { color: WINDOWS_CAPTION_FILL }',
    '\t\t...process.platform === "win32" && primary ? {\n\t\t\tbackgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1c" : "#f9fafb",\n\t\t\ttitleBarStyle: "hidden",\n\t\t\ttitleBarOverlay: { color: WINDOWS_CAPTION_FILL }'
  );
  const patched = next.patchMain(STOCK_MAIN_23);
  assert.ok(patched.includes('...bootChromeEnabled() ? { transparent: true, backgroundColor: "#00000000" } : { backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1c" : "#f9fafb" },'));
  assert.ok(patched.includes('...bootChromeEnabled() ? {} : { titleBarOverlay: { color: WINDOWS_CAPTION_FILL } }'));
  assert.ok(patched.includes('dsh-desktop:window-control'));
  assert.equal(next.upgradeMain(patched), patched, 'upgradeMain must be idempotent');

  // Verify old fullscreen-only patched archive reports UPGRADE and upgrades cleanly to PATCHED
  const oldMain = STOCK_MAIN_23
    .replace('const WINDOWS_CAPTION_FILL = "#00000000";', 'const WINDOWS_CAPTION_FILL = "rgba(0, 0, 0, 0)";\nfunction bootChromeEnabled() { return process.env.DSH_DESKTOP_BOOT_CHROME !== "0"; }')
    .replace(
      'backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1c" : "#f9fafb",',
      '...bootChromeEnabled() ? { transparent: true, backgroundColor: "#00000000" } : { backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1c" : "#f9fafb" },'
    )
    .replace(
      'ipcMain.on(IPC.windowsAppearance, (event, language, sidebarFill, symbolColor) => {',
      'let bootChromeSuppressed = false;\n\tlet parkedCaptionSymbol = null;\n\tlet bootFullscreenSnapshot = null;\nlet bootFullscreenTimer = null;\nfunction restoreBootFullscreen() {}\nipcMain.on("dsh-desktop:boot-fullscreen", () => {});\nipcMain.on("dsh-desktop:boot-chrome", () => {\n\t\t\tmainWindow.setTitleBarOverlay(visible ? {\n\t\t\t\tcolor: WINDOWS_CAPTION_FILL\n\t\t\t} : {});\n\t\t\tconsole.log("[dsh-theme-mls-next] boot chrome " + (visible ? "restored" : "hidden"));\n\t});\nipcMain.on(IPC.windowsAppearance, (event, language, sidebarFill, symbolColor) => {'
    )
    .replace(
      'if (validColor(symbolColor)) mainWindow.setTitleBarOverlay({\n\t\t\t\tcolor: WINDOWS_CAPTION_FILL,\n\t\t\t\tsymbolColor\n\t\t\t});',
      'if (validColor(symbolColor)) {\n\t\t\t\tparkedCaptionSymbol = symbolColor;\n\t\t\t\tif (!bootChromeSuppressed) mainWindow.setTitleBarOverlay({\n\t\t\t\t\tcolor: WINDOWS_CAPTION_FILL,\n\t\t\t\t\tsymbolColor,\n\t\t\t\t\theight: 40\n\t\t\t\t});\n\t\t\t}'
    ) + '\n// dsh-theme-mls-next';
  const oldPreload = 'if (location.protocol === "dsh-app:" && location.hostname === "app") {\n\t\t// dsh-theme-mls-next\n\t\tconst bootChrome = (visible, who) => electron.ipcRenderer.send("dsh-desktop:boot-chrome", visible, who);\n\t\tconst bootFullscreen = (enabled) => electron.ipcRenderer.send("dsh-desktop:boot-fullscreen", enabled);\n\t\ttry {\n\t\t\telectron.contextBridge.exposeInMainWorld("dshDesktopBootChrome", { chrome: bootChrome, fullscreen: bootFullscreen });\n\t\t} catch (error) {\n\t\t\tconsole.error("Desktop boot chrome bridge failed", error);\n\t\t}\n}\n';
  const f = fixture(t, [oldMain, oldPreload, next.patchIndex(STOCK_INDEX)]);
  const plan = next.planArchive(f.live);
  assert.equal(plan[0].state, 'UPGRADE');
  assert.equal(plan[1].state, 'UPGRADE');
  assert.equal(plan[2].state, 'PATCHED');
  assert.ok(plan[0].text.includes('wasPseudoMax:'));
  assert.ok(plan[0].text.includes('!bootChromeSuppressed && !bootChromeEnabled()'));
  assert.ok(plan[0].text.includes('if (!bootChromeEnabled()) mainWindow.setTitleBarOverlay'));
  assert.ok(plan[1].text.includes('dsh-desktop:window-control'));
});

test('injected dsh-desktop:window-control handler toggles maximize <-> restore, syncs external resize/move, and invokes minimize/close', () => {
  const patched = next.patchMain(STOCK_MAIN);
  const start = patched.indexOf('let mlsPseudoMax = false;');
  const end = patched.indexOf('let bootFullscreenSnapshot = null;', start);
  assert.ok(start >= 0 && end > start, 'WINDOW_CONTROLS_IPC block missing');
  const snippet = patched.slice(start, end);

  let bounds = { x: 100, y: 100, width: 1280, height: 840 };
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
  let minimized = 0, closed = 0;
  const emitted = [];
  const handlers = new Map();
  const winEvents = new Map();
  const mainWindow = {
    isDestroyed: () => false,
    isMaximized: () => false,
    getBounds: () => ({ ...bounds }),
    setBounds: (b) => { bounds = { ...b }; },
    unmaximize: () => {},
    minimize: () => { minimized++; },
    close: () => { closed++; },
    on: (ev, fn) => {
      if (!winEvents.has(ev)) winEvents.set(ev, []);
      winEvents.get(ev).push(fn);
    },
    webContents: { mainFrame: { url: 'dsh-app://app/' }, send: (ch, payload) => emitted.push([ch, payload]) },
  };
  const emitWin = (ev) => { for (const fn of (winEvents.get(ev) || [])) fn(); };
  const sandbox = {
    mainWindow,
    bootChromeEnabled: () => true,
    bootChromeSuppressed: false,
    parkedCaptionSymbol: '#f9fafb',
    nativeTheme: { shouldUseDarkColors: true },
    process: { platform: 'win32' },
    screen: { getDisplayMatching: () => ({ workArea }) },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
  };
  vm.runInNewContext(snippet, sandbox);
  const ctrl = handlers.get('dsh-desktop:window-control');
  assert.equal(typeof ctrl, 'function');
  const ev = { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame };
  const plain = (v) => JSON.parse(JSON.stringify(v));

  // Normal -> Maximize -> Restore exact bounds
  assert.deepEqual(plain(ctrl(ev, 'toggle-maximize')), { maximized: true });
  assert.deepEqual(plain(bounds), workArea);
  assert.deepEqual(plain(ctrl(ev, 'toggle-maximize')), { maximized: false });
  assert.deepEqual(plain(bounds), { x: 100, y: 100, width: 1280, height: 840 });

  // External drag/resize after pseudo-maximize must clear maximized state and save new normal bounds
  assert.deepEqual(plain(ctrl(ev, 'toggle-maximize')), { maximized: true });
  bounds = { x: 220, y: 140, width: 1100, height: 760 };
  emitWin('resize');
  assert.equal(emitted.at(-1)[1].maximized, false);
  assert.deepEqual(plain(ctrl(ev, 'toggle-maximize')), { maximized: true });
  assert.deepEqual(plain(bounds), workArea);
  assert.deepEqual(plain(ctrl(ev, 'toggle-maximize')), { maximized: false });
  assert.deepEqual(plain(bounds), { x: 220, y: 140, width: 1100, height: 760 });

  // External maximize/unmaximize events emit updated state
  emitWin('maximize');
  emitWin('unmaximize');
  assert.equal(emitted.at(-1)[1].maximized, false);

  // Started already at workArea with no prior normal bounds -> Restore centered 1280x840
  const sb2 = { ...sandbox, mainWindow: { ...mainWindow, on: () => {} } };
  bounds = { ...workArea };
  const handlers2 = new Map();
  sb2.ipcMain = { handle: (ch, fn) => handlers2.set(ch, fn) };
  vm.runInNewContext(snippet, sb2);
  const ctrl2 = handlers2.get('dsh-desktop:window-control');
  assert.deepEqual(plain(ctrl2(ev, 'toggle-maximize')), { maximized: false });
  assert.deepEqual(plain(bounds), { x: 320, y: 100, width: 1280, height: 840 });

  // minimize & close
  assert.deepEqual(plain(ctrl(ev, 'minimize')), { ok: true });
  assert.deepEqual(plain(ctrl(ev, 'close')), { ok: true });
  assert.equal(minimized, 1);
  assert.equal(closed, 1);
  assert.ok(emitted.length >= 2 && emitted.every(([ch]) => ch === 'dsh-desktop:window-state'));
});

test('upgradeMain upgrades previous Plan B patch without mlsEnsureWindowEvents idempotently', (t) => {
  const current = next.patchMain(STOCK_MAIN);
  const startW = current.indexOf('let mlsPseudoMax = false;');
  const endW = current.indexOf('let bootFullscreenSnapshot = null;', startW);
  const startF = endW;
  const endF = current.indexOf('ipcMain.on("dsh-desktop:boot-chrome"', startF);
  assert.ok(startW >= 0 && endW > startW && endF > startF);

  const oldPlanBMain = current.slice(0, startW) +
    'let mlsPseudoMax = false;\nipcMain.handle("dsh-desktop:window-control", () => {});\n' +
    'let bootFullscreenSnapshot = null;\n// wasPseudoMax: true\nipcMain.on("dsh-desktop:boot-fullscreen", () => {});\n' +
    current.slice(endF);
  const upgraded = next.upgradeMain(oldPlanBMain);
  assert.ok(upgraded.includes('mlsEnsureWindowEvents'));
  assert.ok(upgraded.includes('snap.maximized && bootChromeEnabled()'));
  assert.equal(next.upgradeMain(upgraded), upgraded, 'upgradeMain must remain idempotent');
  assert.equal(upgraded, current);
});
