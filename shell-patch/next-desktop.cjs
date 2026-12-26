#!/usr/bin/env node
/**
 * Transparency patch for anywhere-labs DSH NEXT (dsh-desktop-next).
 *
 * Upstream shell-patch/auto.cjs only matches @deepseek-ai/dsh-desktop. This
 * fork's window is created opaque on Windows (`windowMaterial()` returns "off",
 * then `setBackgroundColor` paints #1b1b1c), so the theme's already-transparent
 * boot plate has nothing to show through.
 *
 * What this changes, and only this:
 *   - primary Windows window: transparent + clear background, unless
 *     DSH_DESKTOP_BOOT_CHROME=0
 *   - applyWindowMaterial no longer paints an opaque plate over that window
 *   - caption overlay uses rgba(0,0,0,0); a boot-chrome IPC hides the glyphs
 *     while the theme asks, and ignores the shell's own palette repaint
 *   - packaged index.html forces a transparent first frame until the theme
 *     sets data-mar-boot, or the real app replaces the DSH boot plate
 *
 *   node shell-patch/next-desktop.cjs --app "C:/.../DSH NEXT"
 *   node shell-patch/next-desktop.cjs --app "C:/.../DSH NEXT" --revert
 */
'use strict';

const fs = require('./lib/real-fs.cjs');
const path = require('path');
const asar = require('./lib/asar.cjs');
const { createStage, readEntry, assertBackupCompatible, commitArchive } = require('./lib/archive-transaction.cjs');
const { archiveMatchesDirectory } = require('./apply.cjs');

const MARKER = 'dsh-theme-mls-next';
const APP_ASAR = 'resources/app.asar';
const TARGET_FILES = [
  'lib/main.js',
  'lib/preload-app.cjs',
  'node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html'
];

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  const options = { app: null, check: false, revert: false, help: false };
  const seen = new Set();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    const flag = arg === '-h' ? '--help' : arg;
    if (!['--app', '--check', '--revert', '--help'].includes(flag)) fail('unknown argument: ' + arg);
    if (seen.has(flag)) fail('duplicate argument: ' + arg);
    seen.add(flag);
    if (flag === '--app') {
      const value = argv[++index];
      if (!value || !value.trim() || value.startsWith('-')) fail('missing value for --app');
      options.app = value;
    } else options[flag.slice(2)] = true;
  }
  if (options.check && options.revert) fail('--check and --revert cannot be combined');
  if (!options.help && !options.app) fail('pass --app "<DSH NEXT install dir>"');
  return options;
}

function replaceOnce(text, needle, replacement, label) {
  const count = text.split(needle).length - 1;
  if (count !== 1) fail(label + ': expected 1 match, found ' + count);
  return text.replace(needle, replacement);
}

function unpackedPaths(archive) {
  const { header } = asar.readHeader(archive);
  const out = [];
  const walk = (node, relative) => {
    const files = node.files || {};
    for (const name of Object.keys(files)) {
      const entry = files[name];
      const rel = relative ? relative + '/' + name : name;
      if (entry.files) walk(entry, rel);
      else if (entry.unpacked === true) out.push(rel);
    }
  };
  walk(header, '');
  return out;
}

function suppressTransparentTitleBarOverlay(text) {
  if (text.includes('...bootChromeEnabled() ? {} : { titleBarOverlay:')) return text;
  const branchIdx = text.indexOf('process.platform === "win32" && primary ? {');
  if (branchIdx < 0) fail('win32 primary options block missing for titleBarOverlay suppression');
  const key = 'titleBarOverlay: {';
  const keyIdx = text.indexOf(key, branchIdx);
  if (keyIdx < 0) fail('titleBarOverlay block missing in win32 primary options');
  const braceStart = keyIdx + 'titleBarOverlay: '.length;
  let depth = 0;
  let braceEnd = -1;
  for (let i = braceStart; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) { braceEnd = i; break; }
    }
  }
  if (braceEnd < 0) fail('unterminated titleBarOverlay object literal');
  const objText = text.slice(braceStart, braceEnd + 1);
  const replacement = '...bootChromeEnabled() ? {} : { titleBarOverlay: ' + objText + ' }';
  return text.slice(0, keyIdx) + replacement + text.slice(braceEnd + 1);
}

function patchMain(text) {
  if (text.includes(MARKER)) return upgradeMain(text);
  if (!/const WINDOWS_CAPTION_FILL = "#00000000";/.test(text)) {
    fail('WINDOWS_CAPTION_FILL anchor missing or already changed');
  }
  text = text.replace(
    'const WINDOWS_CAPTION_FILL = "#00000000";',
    [
      'const WINDOWS_CAPTION_FILL = "rgba(0, 0, 0, 0)";',
      '/** ' + MARKER + ': per-pixel boot window. Set DSH_DESKTOP_BOOT_CHROME=0 to keep the opaque shell. */',
      'function bootChromeEnabled() {',
      '\treturn process.env.DSH_DESKTOP_BOOT_CHROME !== "0";',
      '}'
    ].join('\n')
  );

  const windowAnchor22 = [
    '\t\t...process.platform === "win32" && primary ? {',
    '\t\t\ttitleBarStyle: "hidden",',
    '\t\t\ttitleBarOverlay: {'
  ].join('\n');
  const windowAnchor23 = [
    '\t\t...process.platform === "win32" && primary ? {',
    '\t\t\tbackgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1c" : "#f9fafb",',
    '\t\t\ttitleBarStyle: "hidden",',
    '\t\t\ttitleBarOverlay: {'
  ].join('\n');
  if (text.includes(windowAnchor23)) {
    text = replaceOnce(
      text,
      windowAnchor23,
      [
        '\t\t...process.platform === "win32" && primary ? {',
        '\t\t\t...bootChromeEnabled() ? { transparent: true, backgroundColor: "#00000000" } : { backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1c" : "#f9fafb" },',
        '\t\t\ttitleBarStyle: "hidden",',
        '\t\t\ttitleBarOverlay: {'
      ].join('\n'),
      'createWindow transparent options (2.0.23-next)'
    );
  } else {
    text = replaceOnce(
      text,
      windowAnchor22,
      [
        '\t\t...process.platform === "win32" && primary ? {',
        '\t\t\ttitleBarStyle: "hidden",',
        '\t\t\t...bootChromeEnabled() ? { transparent: true, backgroundColor: "#00000000" } : {},',
        '\t\t\ttitleBarOverlay: {'
      ].join('\n'),
      'createWindow transparent options'
    );
  }

  const materialAnchor = 'window.setBackgroundColor(material === "off" ? nativeTheme.shouldUseDarkColors ? "#1b1b1c" : "#f9fafb" : "#00000000");';
  text = replaceOnce(
    text,
    materialAnchor,
    [
      'const opaqueFill = nativeTheme.shouldUseDarkColors ? "#1b1b1c" : "#f9fafb";',
      '\tconst keepAlpha = process.platform === "win32" && bootChromeEnabled();',
      '\twindow.setBackgroundColor(keepAlpha ? "#00000000" : material === "off" ? opaqueFill : "#00000000");'
    ].join('\n'),
    'applyWindowMaterial background'
  );

  const appearanceAnchor = [
    'if (validColor(symbolColor)) mainWindow.setTitleBarOverlay({',
    '\t\t\t\tcolor: WINDOWS_CAPTION_FILL,',
    '\t\t\t\tsymbolColor',
    '\t\t\t});'
  ].join('\n');
  text = replaceOnce(
    text,
    appearanceAnchor,
    [
      'if (validColor(symbolColor)) {',
      '\t\t\t\tparkedCaptionSymbol = symbolColor;',
      '\t\t\t\tif (!bootChromeSuppressed && !bootChromeEnabled()) mainWindow.setTitleBarOverlay({',
      '\t\t\t\t\tcolor: WINDOWS_CAPTION_FILL,',
      '\t\t\t\t\tsymbolColor,',
      '\t\t\t\t\theight: 40',
      '\t\t\t\t});',
      '\t\t\t\tif (typeof mlsEmitWindowState === "function") mlsEmitWindowState();',
      '\t\t\t}'
    ].join('\n'),
    'windowsAppearance guard'
  );

  const ipcAnchor = 'ipcMain.on(IPC.windowsAppearance, (event, language, sidebarFill, symbolColor) => {';
  text = replaceOnce(
    text,
    ipcAnchor,
    [
      'let bootChromeSuppressed = false;',
      '\tlet parkedCaptionSymbol = null;',
      '\tipcMain.on("dsh-desktop:boot-chrome", (event, visible) => {',
      '\t\tif (!bootChromeEnabled() || process.platform !== "win32") return;',
      '\t\tif (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;',
      '\t\tconst frame = event.senderFrame;',
      '\t\tif (frame && (frame !== mainWindow.webContents.mainFrame || !String(frame.url || "").startsWith("dsh-app://app/"))) return;',
      '\t\tif (typeof visible !== "boolean") return;',
      '\t\tbootChromeSuppressed = visible === false;',
      '\t\tconst symbol = parkedCaptionSymbol || (nativeTheme.shouldUseDarkColors ? "#f9fafb" : "#0f1115");',
      '\t\tconst hidden = "rgba(0, 0, 0, 0)";',
      '\t\ttry {',
      '\t\t\tif (!bootChromeEnabled()) mainWindow.setTitleBarOverlay(visible ? {',
      '\t\t\t\tcolor: WINDOWS_CAPTION_FILL,',
      '\t\t\t\tsymbolColor: symbol,',
      '\t\t\t\theight: 40',
      '\t\t\t} : {',
      '\t\t\t\tcolor: hidden,',
      '\t\t\t\tsymbolColor: hidden,',
      '\t\t\t\theight: 40',
      '\t\t\t});',
      '\t\t\tif (typeof mlsEmitWindowState === "function") mlsEmitWindowState();',
      '\t\t\tconsole.log("[dsh-theme-mls-next] boot chrome " + (visible ? "restored" : "hidden"));',
      '\t\t} catch (error) {',
      '\t\t\tconsole.error("[dsh-theme-mls-next] boot chrome failed", error);',
      '\t\t}',
      '\t});',
      '\tipcMain.on(IPC.windowsAppearance, (event, language, sidebarFill, symbolColor) => {'
    ].join('\n'),
    'boot-chrome ipc'
  );
  return upgradeMain(text);
}

const WINDOW_CONTROLS_IPC = [
  'let mlsPseudoMax = false;',
  'let mlsNormalBounds = null;',
  'let mlsBoundWindow = null;',
  'let mlsLastEmittedMax = null;',
  'function mlsIsWorkAreaLike(bounds, wa) {',
  '\tif (!bounds || !wa) return false;',
  '\treturn Math.abs(bounds.x - wa.x) <= 8 && Math.abs(bounds.y - wa.y) <= 8 && Math.abs(bounds.width - wa.width) <= 8 && Math.abs(bounds.height - wa.height) <= 8;',
  '}',
  'function mlsDefaultNormalBounds(wa) {',
  '\tconst width = Math.min(1280, Math.max(800, wa.width - 80));',
  '\tconst height = Math.min(840, Math.max(600, wa.height - 80));',
  '\treturn { x: Math.round(wa.x + (wa.width - width) / 2), y: Math.round(wa.y + (wa.height - height) / 2), width, height };',
  '}',
  'function mlsFitBounds(bounds, wa) {',
  '\tconst width = Math.max(800, Math.min(bounds.width, wa.width));',
  '\tconst height = Math.max(600, Math.min(bounds.height, wa.height));',
  '\tconst x = Math.max(wa.x, Math.min(bounds.x, wa.x + wa.width - width));',
  '\tconst y = Math.max(wa.y, Math.min(bounds.y, wa.y + wa.height - height));',
  '\treturn { x, y, width, height };',
  '}',
  'function mlsDetectMaximized() {',
  '\tif (!mainWindow || mainWindow.isDestroyed()) return false;',
  '\tif (mlsPseudoMax || mainWindow.isMaximized()) return true;',
  '\tconst cur = mainWindow.getBounds();',
  '\tconst wa = screen.getDisplayMatching(cur).workArea;',
  '\tif (mlsIsWorkAreaLike(cur, wa)) { mlsPseudoMax = true; return true; }',
  '\treturn false;',
  '}',
  'function mlsWindowStatePayload() {',
  '\treturn {',
  '\t\tmaximized: mlsDetectMaximized(),',
  '\t\tvisible: !bootChromeSuppressed,',
  '\t\tsymbolColor: parkedCaptionSymbol || (nativeTheme.shouldUseDarkColors ? "#f9fafb" : "#0f1115")',
  '\t};',
  '}',
  'function mlsEnsureWindowEvents() {',
  '\tif (!mainWindow || mainWindow.isDestroyed() || mlsBoundWindow === mainWindow || typeof mainWindow.on !== "function") return;',
  '\tmlsBoundWindow = mainWindow;',
  '\tmainWindow.on("maximize", () => { mlsPseudoMax = false; mlsEmitWindowState(); });',
  '\tmainWindow.on("unmaximize", () => { mlsPseudoMax = false; mlsEmitWindowState(); });',
  '\tconst syncBounds = () => {',
  '\t\tif (!mainWindow || mainWindow.isDestroyed()) return;',
  '\t\tif (typeof bootFullscreenSnapshot !== "undefined" && bootFullscreenSnapshot) return;',
  '\t\tconst cur = mainWindow.getBounds();',
  '\t\tconst wa = screen.getDisplayMatching(cur).workArea;',
  '\t\tconst isMax = mainWindow.isMaximized() || mlsIsWorkAreaLike(cur, wa);',
  '\t\tif (!isMax) { mlsPseudoMax = false; mlsNormalBounds = cur; }',
  '\t\tif (isMax !== mlsLastEmittedMax) mlsEmitWindowState();',
  '\t};',
  '\tmainWindow.on("resize", syncBounds);',
  '\tmainWindow.on("move", syncBounds);',
  '}',
  'function mlsEmitWindowState() {',
  '\tif (!mainWindow || mainWindow.isDestroyed()) return;',
  '\tmlsEnsureWindowEvents();',
  '\tconst payload = mlsWindowStatePayload();',
  '\tmlsLastEmittedMax = payload.maximized;',
  '\ttry { mainWindow.webContents.send("dsh-desktop:window-state", payload); } catch (error) {}',
  '}',
  'ipcMain.handle("dsh-desktop:window-control", (event, action) => {',
  '\tif (!bootChromeEnabled() || process.platform !== "win32") return { ok: false };',
  '\tif (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false };',
  '\tconst frame = event.senderFrame;',
  '\tif (frame && (frame !== mainWindow.webContents.mainFrame || !String(frame.url || "").startsWith("dsh-app://app/"))) return { ok: false };',
  '\tmlsEnsureWindowEvents();',
  '\tif (action === "state") return mlsWindowStatePayload();',
  '\tif (action === "minimize") { mainWindow.minimize(); return { ok: true }; }',
  '\tif (action === "close") { mainWindow.close(); return { ok: true }; }',
  '\tif (action === "toggle-maximize") {',
  '\t\tif (mlsDetectMaximized()) {',
  '\t\t\tconst wa = screen.getDisplayMatching(mainWindow.getBounds()).workArea;',
  '\t\t\tconst target = (mlsNormalBounds && !mlsIsWorkAreaLike(mlsNormalBounds, wa)) ? mlsFitBounds(mlsNormalBounds, wa) : mlsDefaultNormalBounds(wa);',
  '\t\t\tmlsPseudoMax = false;',
  '\t\t\tif (mainWindow.isMaximized()) mainWindow.unmaximize();',
  '\t\t\tmainWindow.setBounds(target);',
  '\t\t\tmlsEmitWindowState();',
  '\t\t\treturn { maximized: false };',
  '\t\t}',
  '\t\tconst cur = mainWindow.getBounds();',
  '\t\tconst wa = screen.getDisplayMatching(cur).workArea;',
  '\t\tif (!mlsIsWorkAreaLike(cur, wa)) mlsNormalBounds = cur;',
  '\t\tmlsPseudoMax = true;',
  '\t\tmainWindow.setBounds(wa);',
  '\t\tmlsEmitWindowState();',
  '\t\treturn { maximized: true };',
  '\t}',
  '\treturn { ok: false };',
  '});',
  ''
].join('\n');

const FULLSCREEN_IPC = [
  'let bootFullscreenSnapshot = null;',
  'let bootFullscreenTimer = null;',
  'function restoreBootFullscreen() {',
  '\tif (bootFullscreenTimer) { clearTimeout(bootFullscreenTimer); bootFullscreenTimer = null; }',
  '\tif (!bootFullscreenSnapshot || !mainWindow || mainWindow.isDestroyed()) {',
  '\t\tbootFullscreenSnapshot = null;',
  '\t\treturn;',
  '\t}',
  '\tconst snap = bootFullscreenSnapshot;',
  '\tbootFullscreenSnapshot = null;',
  '\ttry { mainWindow.setAlwaysOnTop(false); } catch (error) {}',
  '\ttry {',
  '\t\tif (snap.fullScreen) mainWindow.setFullScreen(true);',
  '\t\telse if (snap.wasPseudoMax || (snap.maximized && bootChromeEnabled())) {',
  '\t\t\tconst wa = screen.getDisplayMatching(snap.bounds).workArea;',
  '\t\t\tmlsNormalBounds = snap.savedNormalBounds || (!mlsIsWorkAreaLike(snap.bounds, wa) ? snap.bounds : null);',
  '\t\t\tmlsPseudoMax = true;',
  '\t\t\tmainWindow.setBounds(wa);',
  '\t\t} else {',
  '\t\t\tmlsPseudoMax = false;',
  '\t\t\tmainWindow.setBounds(snap.bounds);',
  '\t\t\tif (snap.maximized && !bootChromeEnabled()) mainWindow.maximize();',
  '\t\t}',
  '\t\tif (typeof mlsEmitWindowState === "function") mlsEmitWindowState();',
  '\t\tconsole.log("[dsh-theme-mls-next] boot fullscreen off");',
  '\t} catch (error) {',
  '\t\tconsole.error("[dsh-theme-mls-next] boot fullscreen restore failed", error);',
  '\t}',
  '}',
  'ipcMain.on("dsh-desktop:boot-fullscreen", (event, enabled) => {',
  '\tif (!bootChromeEnabled() || process.platform !== "win32") return;',
  '\tif (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;',
  '\tconst frame = event.senderFrame;',
  '\tif (frame && (frame !== mainWindow.webContents.mainFrame || !String(frame.url || "").startsWith("dsh-app://app/"))) return;',
  '\tif (typeof enabled !== "boolean") return;',
  '\ttry {',
  '\t\tif (enabled) {',
  '\t\t\tif (bootFullscreenSnapshot) return;',
  '\t\t\tconst display = screen.getDisplayMatching(mainWindow.getBounds());',
  '\t\t\tbootFullscreenSnapshot = {',
  '\t\t\t\tbounds: typeof mainWindow.getNormalBounds === "function" ? mainWindow.getNormalBounds() : mainWindow.getBounds(),',
  '\t\t\t\tmaximized: mainWindow.isMaximized(),',
  '\t\t\t\tfullScreen: mainWindow.isFullScreen(),',
  '\t\t\t\twasPseudoMax: typeof mlsDetectMaximized === "function" ? mlsDetectMaximized() : false,',
  '\t\t\t\tsavedNormalBounds: typeof mlsNormalBounds !== "undefined" ? mlsNormalBounds : null',
  '\t\t\t};',
  '\t\t\tconst cover = () => {',
  '\t\t\t\tmainWindow.setAlwaysOnTop(true, "screen-saver");',
  '\t\t\t\tmainWindow.setBounds(display.bounds);',
  '\t\t\t\tmainWindow.show();',
  '\t\t\t};',
  '\t\t\tif (mainWindow.isFullScreen()) mainWindow.setFullScreen(false);',
  '\t\t\tif (mainWindow.isMaximized()) {',
  '\t\t\t\tmainWindow.once("unmaximize", cover);',
  '\t\t\t\tmainWindow.unmaximize();',
  '\t\t\t} else cover();',
  '\t\t\tbootFullscreenTimer = setTimeout(restoreBootFullscreen, 22000);',
  '\t\t\tconsole.log("[dsh-theme-mls-next] boot fullscreen on");',
  '\t\t} else restoreBootFullscreen();',
  '\t} catch (error) {',
  '\t\tconsole.error("[dsh-theme-mls-next] boot fullscreen failed", error);',
  '\t\trestoreBootFullscreen();',
  '\t}',
  '});',
  ''
].join('\n');

const WINDOW_CONTROLS_PRELOAD = [
  '\t\tconst installMlsWindowControls = () => {',
  '\t\t\tconst mount = () => {',
  '\t\t\t\tconst root = document.documentElement;',
  '\t\t\t\tif (!root || root.querySelector("[data-dsh-mls-window-controls]")) return;',
  '\t\t\t\tconst host = document.createElement("div");',
  '\t\t\t\thost.setAttribute("data-dsh-mls-window-controls", "");',
  '\t\t\t\tif (root.hasAttribute("data-dsh-desktop")) host.dataset.hidden = "1";',
  '\t\t\t\tconst shadow = host.attachShadow({ mode: "open" });',
  '\t\t\t\tconst style = document.createElement("style");',
  '\t\t\t\tstyle.textContent = `',
  '\t\t\t\t\t:host{position:fixed;top:0;right:0;height:var(--dsh-windows-titlebar-height,40px);z-index:2147482000;display:flex;align-items:stretch;-webkit-app-region:no-drag;user-select:none;transition:opacity 120ms ease}',
  '\t\t\t\t\t:host([data-hidden="1"]){opacity:0;pointer-events:none}',
  '\t\t\t\t\tbutton{width:46px;height:100%;margin:0;padding:0;border:0;background:transparent;color:var(--mls-cap-fg,#f9fafb);display:inline-flex;align-items:center;justify-content:center;cursor:default;outline:none;transition:background-color 80ms ease,color 80ms ease}',
  '\t\t\t\t\tbutton:hover{background:rgba(128,128,128,.16)}',
  '\t\t\t\t\tbutton:active{background:rgba(128,128,128,.24)}',
  '\t\t\t\t\tbutton[data-action="close"]:hover{background:#e81123;color:#ffffff}',
  '\t\t\t\t\tbutton[data-action="close"]:active{background:#c50f1f;color:#ffffff}',
  '\t\t\t\t\tsvg{width:10px;height:10px;display:block;pointer-events:none}',
  '\t\t\t\t`;',
  '\t\t\t\tconst ICON_MIN = \'<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1"><path d="M0 5h10"/></svg>\';',
  '\t\t\t\tconst ICON_MAX = \'<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1"><rect x="0.5" y="0.5" width="9" height="9"/></svg>\';',
  '\t\t\t\tconst ICON_RES = \'<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1"><rect x="0.5" y="2.5" width="7" height="7"/><path d="M2.5 2.5v-2h7v7h-2"/></svg>\';',
  '\t\t\t\tconst ICON_CLS = \'<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1"><path d="M0.5 0.5l9 9M9.5 0.5l-9 9"/></svg>\';',
  '\t\t\t\tconst mk = (action, label, svg) => {',
  '\t\t\t\t\tconst btn = document.createElement("button");',
  '\t\t\t\t\tbtn.type = "button";',
  '\t\t\t\t\tbtn.dataset.action = action;',
  '\t\t\t\t\tbtn.title = label;',
  '\t\t\t\t\tbtn.setAttribute("aria-label", label);',
  '\t\t\t\t\tbtn.innerHTML = svg;',
  '\t\t\t\t\tbtn.addEventListener("pointerdown", (ev) => ev.preventDefault());',
  '\t\t\t\t\tbtn.addEventListener("mousedown", (ev) => ev.preventDefault());',
  '\t\t\t\t\treturn btn;',
  '\t\t\t\t};',
  '\t\t\t\tconst btnMin = mk("minimize", "最小化", ICON_MIN);',
  '\t\t\t\tconst btnMax = mk("toggle-maximize", "最大化", ICON_MAX);',
  '\t\t\t\tconst btnCls = mk("close", "关闭", ICON_CLS);',
  '\t\t\t\tconst applyState = (st) => {',
  '\t\t\t\t\tif (!st || typeof st !== "object") return;',
  '\t\t\t\t\tif (typeof st.symbolColor === "string" && st.symbolColor) host.style.setProperty("--mls-cap-fg", st.symbolColor);',
  '\t\t\t\t\tif (typeof st.visible === "boolean") host.dataset.hidden = st.visible ? "0" : "1";',
  '\t\t\t\t\tif (typeof st.maximized === "boolean") {',
  '\t\t\t\t\t\tconst lbl = st.maximized ? "向下还原" : "最大化";',
  '\t\t\t\t\t\tbtnMax.title = lbl;',
  '\t\t\t\t\t\tbtnMax.setAttribute("aria-label", lbl);',
  '\t\t\t\t\t\tbtnMax.innerHTML = st.maximized ? ICON_RES : ICON_MAX;',
  '\t\t\t\t\t}',
  '\t\t\t\t};',
  '\t\t\t\tbtnMin.addEventListener("click", () => { electron.ipcRenderer.invoke("dsh-desktop:window-control", "minimize").catch(() => {}); });',
  '\t\t\t\tbtnMax.addEventListener("click", () => { electron.ipcRenderer.invoke("dsh-desktop:window-control", "toggle-maximize").then(applyState).catch(() => {}); });',
  '\t\t\t\tbtnCls.addEventListener("click", () => { electron.ipcRenderer.invoke("dsh-desktop:window-control", "close").catch(() => {}); });',
  '\t\t\t\tshadow.append(style, btnMin, btnMax, btnCls);',
  '\t\t\t\troot.appendChild(host);',
  '\t\t\t\telectron.ipcRenderer.on("dsh-desktop:window-state", (_ev, st) => applyState(st));',
  '\t\t\t\telectron.ipcRenderer.invoke("dsh-desktop:window-control", "state").then(applyState).catch(() => {});',
  '\t\t\t\tconst mo = new MutationObserver(() => {',
  '\t\t\t\t\tif (!host.isConnected && document.documentElement) document.documentElement.appendChild(host);',
  '\t\t\t\t});',
  '\t\t\t\tmo.observe(document.documentElement, { childList: true });',
  '\t\t\t};',
  '\t\t\tif (document.documentElement) mount();',
  '\t\t\tif (document.readyState === "loading") window.addEventListener("DOMContentLoaded", mount, { once: true });',
  '\t\t};',
  '\t\tinstallMlsWindowControls();'
].join('\n');

function upgradeMain(text) {
  const importNeedle = 'safeStorage, session, shell, systemPreferences } from "electron";';
  if (!text.includes('screen, session, shell, systemPreferences } from "electron";')) {
    text = replaceOnce(text, importNeedle, 'safeStorage, screen, session, shell, systemPreferences } from "electron";', 'screen import');
  }
  text = suppressTransparentTitleBarOverlay(text);
  // Upgrade existing boot-chrome / windowsAppearance setTitleBarOverlay calls from pre-window-controls installs
  text = text.replace(
    'if (!bootChromeSuppressed) mainWindow.setTitleBarOverlay({',
    'if (!bootChromeSuppressed && !bootChromeEnabled()) mainWindow.setTitleBarOverlay({'
  );
  if (!text.includes('if (typeof mlsEmitWindowState === "function") mlsEmitWindowState();')) {
    const oldAppearEnd = 'height: 40\n\t\t\t\t});\n\t\t\t}';
    if (text.includes(oldAppearEnd)) {
      text = text.replace(oldAppearEnd, 'height: 40\n\t\t\t\t});\n\t\t\t\tif (typeof mlsEmitWindowState === "function") mlsEmitWindowState();\n\t\t\t}');
    }
  }
  text = text.replace(
    '\t\t\tmainWindow.setTitleBarOverlay(visible ? {',
    '\t\t\tif (!bootChromeEnabled()) mainWindow.setTitleBarOverlay(visible ? {'
  );
  if (!text.includes('if (typeof mlsEmitWindowState === "function") mlsEmitWindowState();\n\t\t\tconsole.log("[dsh-theme-mls-next] boot chrome "')) {
    text = text.replace(
      '\t\t\tconsole.log("[dsh-theme-mls-next] boot chrome " + (visible ? "restored" : "hidden"));',
      '\t\t\tif (typeof mlsEmitWindowState === "function") mlsEmitWindowState();\n\t\t\tconsole.log("[dsh-theme-mls-next] boot chrome " + (visible ? "restored" : "hidden"));'
    );
  }
  if (!text.includes('dsh-desktop:boot-fullscreen')) {
    text = replaceOnce(
      text,
      'ipcMain.on("dsh-desktop:boot-chrome"',
      FULLSCREEN_IPC + 'ipcMain.on("dsh-desktop:boot-chrome"',
      'boot fullscreen ipc'
    );
  } else if (!text.includes('wasPseudoMax:') || !text.includes('snap.maximized && bootChromeEnabled()')) {
    // Upgrade legacy FULLSCREEN_IPC block to preserve pseudo-max state across boot fullscreen
    const startIdx = text.indexOf('let bootFullscreenSnapshot = null;');
    const endIdx = text.indexOf('ipcMain.on("dsh-desktop:boot-chrome"', startIdx);
    if (startIdx < 0 || endIdx < 0) fail('legacy FULLSCREEN_IPC boundaries missing');
    text = text.slice(0, startIdx) + FULLSCREEN_IPC + text.slice(endIdx);
  }
  if (!text.includes('dsh-desktop:window-control')) {
    text = replaceOnce(
      text,
      'let bootFullscreenSnapshot = null;',
      WINDOW_CONTROLS_IPC + 'let bootFullscreenSnapshot = null;',
      'window controls ipc'
    );
  } else if (!text.includes('mlsEnsureWindowEvents')) {
    const startIdx = text.indexOf('let mlsPseudoMax = false;');
    const endIdx = text.indexOf('let bootFullscreenSnapshot = null;', startIdx);
    if (startIdx < 0 || endIdx < 0) fail('legacy WINDOW_CONTROLS_IPC boundaries missing');
    text = text.slice(0, startIdx) + WINDOW_CONTROLS_IPC + text.slice(endIdx);
  }
  return text;
}

function upgradePreload(text) {
  if (!text.includes('dsh-desktop:boot-fullscreen')) {
    const oldBridge = [
      'const bootChrome = (visible, who) => electron.ipcRenderer.send("dsh-desktop:boot-chrome", visible, who);',
      '\t\ttry {',
      '\t\t\telectron.contextBridge.exposeInMainWorld("dshDesktopBootChrome", { chrome: bootChrome });'
    ].join('\n');
    const newBridge = [
      'const bootChrome = (visible, who) => electron.ipcRenderer.send("dsh-desktop:boot-chrome", visible, who);',
      '\t\tconst bootFullscreen = (enabled) => electron.ipcRenderer.send("dsh-desktop:boot-fullscreen", enabled);',
      '\t\ttry {',
      '\t\t\telectron.contextBridge.exposeInMainWorld("dshDesktopBootChrome", { chrome: bootChrome, fullscreen: bootFullscreen });'
    ].join('\n');
    text = replaceOnce(text, oldBridge, newBridge, 'preload fullscreen');
  }
  if (!text.includes('dsh-desktop:window-control')) {
    const anchor = 'console.error("Desktop boot chrome bridge failed", error);\n\t\t}';
    text = replaceOnce(text, anchor, anchor + '\n' + WINDOW_CONTROLS_PRELOAD, 'preload window controls');
  }
  return text;
}

function patchPreload(text) {
  if (text.includes(MARKER)) return upgradePreload(text);
  const anchor = 'if (location.protocol === "dsh-app:" && location.hostname === "app") {';
  return replaceOnce(
    text,
    anchor,
    [
      'if (location.protocol === "dsh-app:" && location.hostname === "app") {',
      '\tif (process.platform === "win32" && process.env.DSH_DESKTOP_BOOT_CHROME !== "0") {',
      '\t\t// ' + MARKER + ': theme calls dshDesktopBootChrome.chrome(visible, who).',
      '\t\tconst bootChrome = (visible, who) => electron.ipcRenderer.send("dsh-desktop:boot-chrome", visible, who);',
      '\t\ttry {',
      '\t\t\telectron.contextBridge.exposeInMainWorld("dshDesktopBootChrome", { chrome: bootChrome });',
      '\t\t} catch (error) {',
      '\t\t\tconsole.error("Desktop boot chrome bridge failed", error);',
      '\t\t}',
      '\t}'
    ].join('\n'),
    'preload bridge'
  );
}

function patchIndex(text) {
  if (text.includes(MARKER)) return text;
  const anchor = '  <head>\n    <meta charset="utf-8" />';
  const injection = [
    '  <head>',
    '    <script>/* ' + MARKER + ' first frame. The window is transparent; this document must not paint an opaque plate before the theme sets data-mar-boot. */',
    '(function () {',
    '  var bridge = window.dshDesktopBootChrome;',
    '  if (!bridge || typeof bridge.chrome !== "function") return;',
    '  var root = document.documentElement;',
    '  if (root === null) return;',
    '  root.setAttribute("data-dsh-desktop", "");',
    '  try { bridge.chrome(false, "first-frame"); } catch (error) {}',
    '  var start = Date.now();',
    '  var release = function () {',
    '    root.removeAttribute("data-dsh-desktop");',
    '    try { bridge.chrome(true, "first-frame"); } catch (error) {}',
    '  };',
    '  var tick = function () {',
    '    if (root.hasAttribute("data-mar-boot")) {',
    '      root.removeAttribute("data-dsh-desktop");',
    '      return;',
    '    }',
    '    var host = document.getElementById("root");',
    '    var mounted = host !== null && host.childElementCount > 0 && host.querySelector("[data-dsh-boot]") === null;',
    '    if (Date.now() - start > 15000 || mounted) {',
    '      release();',
    '      return;',
    '    }',
    '    setTimeout(tick, 100);',
    '  };',
    '  setTimeout(tick, 100);',
    '})();<\/script>',
    '    <style>html[data-dsh-desktop],html[data-dsh-desktop] body,html[data-dsh-desktop] #root{background:transparent!important}',
    'html[data-dsh-desktop] [data-dsh-boot]{background:transparent!important}',
    'html[data-dsh-desktop] [data-dsh-boot]:has([data-dsh-boot-spinner]) > *{display:none!important}</style>',
    '    <meta charset="utf-8" />'
  ].join('\n');
  return replaceOnce(text, anchor, injection, 'index.html first frame');
}

function syntaxCheck(file) {
  const { spawnSync } = require('child_process');
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) fail(path.basename(file) + ' failed node --check\n' + (result.stderr || result.stdout));
}

function dropStage(stage) {
  try { fs.rmSync(stage, { recursive: true, force: true }); }
  catch (error) { console.warn('next-desktop: stage kept at ' + stage + ' (' + error.message + ')'); }
}

/** Plan entirely in memory. --check must not extract, stage, back up or cache. */
function planArchive(live) {
  const originals = TARGET_FILES.map((file) => readEntry(live, file).toString('utf8'));
  const patched = [
    upgradeMain(patchMain(originals[0])),
    upgradePreload(patchPreload(originals[1])),
    patchIndex(originals[2])
  ];
  if (!patched[0].includes('dsh-desktop:boot-fullscreen') ||
      !patched[0].includes('dsh-desktop:window-control') ||
      !patched[0].includes('mlsEnsureWindowEvents') ||
      !patched[0].includes('snap.maximized && bootChromeEnabled()') ||
      !patched[0].includes('bootChromeEnabled() ? {} : { titleBarOverlay:') ||
      !patched[0].includes('transparent: true, backgroundColor: "#00000000"') ||
      !patched[1].includes('chrome: bootChrome, fullscreen: bootFullscreen') ||
      !patched[1].includes('dsh-desktop:window-control') ||
      !patched[2].includes(MARKER)) fail('incomplete NEXT patch payload; restore a pristine archive first');
  return TARGET_FILES.map((file, index) => ({
    file, text: patched[index],
    state: originals[index] === patched[index] ? 'PATCHED' : originals[index].includes(MARKER) ? 'UPGRADE' : 'STOCK'
  }));
}

function swapArchive(live, staged) {
  const backup = live + '.bak-mls-next';
  if (fs.existsSync(backup)) assertBackupCompatible(live, backup, TARGET_FILES, MARKER);
  else {
    if (TARGET_FILES.some((file) => readEntry(live, file).toString('utf8').includes(MARKER))) {
      fail('cannot create a pristine backup from a patched archive; obtain the original backup before upgrading');
    }
    fs.copyFileSync(live, backup, fs.constants.COPYFILE_EXCL);
  }
  commitArchive(live, staged);
  console.log('next-desktop: installed. Backup kept at ' + backup);
}

function revert(appDir) {
  const live = path.join(appDir, APP_ASAR);
  const backup = live + '.bak-mls-next';
  if (!fs.existsSync(backup)) fail('no backup at ' + backup);
  assertBackupCompatible(live, backup, TARGET_FILES, MARKER);
  const stage = createStage(live, '.dsh-next-mls-revert-');
  try {
    const staged = path.join(stage, 'app.asar');
    fs.copyFileSync(backup, staged);
    commitArchive(live, staged);
    console.log('next-desktop: restored backup over ' + live);
    return 0;
  } finally {
    dropStage(stage);
  }
}

function apply(appDir) {
  const live = path.join(appDir, APP_ASAR);
  if (!fs.existsSync(live)) fail('missing ' + live);
  const plan = planArchive(live);
  if (plan.every((entry) => entry.state === 'PATCHED')) {
    console.log('next-desktop: already patched; nothing changed');
    return 0;
  }
  const backup = live + '.bak-mls-next';
  if (fs.existsSync(backup)) assertBackupCompatible(live, backup, TARGET_FILES, MARKER);
  const stage = createStage(live, '.dsh-next-mls-');
  try {
    const extracted = path.join(stage, 'extracted');
    console.log('next-desktop: extracting ' + live);
    const count = asar.extractAll(live, extracted);
    console.log('next-desktop: extracted ' + count + ' entries');

    const mainPath = path.join(extracted, 'lib', 'main.js');
    const preloadPath = path.join(extracted, 'lib', 'preload-app.cjs');
    for (const entry of plan) fs.writeFileSync(path.join(extracted, ...entry.file.split('/')), entry.text);
    syntaxCheck(mainPath);
    syntaxCheck(preloadPath);

    const unpacked = unpackedPaths(live);
    const staged = path.join(stage, 'app.asar');
    console.log('next-desktop: packing (' + unpacked.length + ' unpacked paths preserved)');
    const packed = asar.createPackage(extracted, staged, { unpacked, unpackedMirror: false });
    console.log('next-desktop: packed ' + packed.files + ' files, ' + packed.bytes + ' bytes');
    const verified = archiveMatchesDirectory(staged, extracted);
    if (verified.problems.length) fail('staged archive failed verification: ' + verified.problems.join(', '));
    swapArchive(live, staged);
    return 0;
  } finally {
    dropStage(stage);
  }
}

function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log('Usage: node shell-patch/next-desktop.cjs --app <install dir> [--check | --revert]');
    console.log('--check only reads the archive; default applies the optional NEXT shell patch.');
    return 0;
  }
  const resolved = path.resolve(options.app);
  if (options.check) {
    for (const entry of planArchive(path.join(resolved, APP_ASAR))) {
      console.log('next-desktop: ' + entry.state + ' ' + entry.file);
    }
    console.log('next-desktop: --check; nothing changed');
    return 0;
  }
  return options.revert ? revert(resolved) : apply(resolved);
}

module.exports = { main, parseArgs, planArchive, swapArchive, revert, patchMain, upgradeMain, patchPreload, upgradePreload, patchIndex };

if (require.main === module) {
  try { process.exitCode = main(); }
  catch (error) {
    console.error('next-desktop: ' + error.message);
    process.exitCode = 1;
  }
}
