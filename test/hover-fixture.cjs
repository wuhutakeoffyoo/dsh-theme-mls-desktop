'use strict';
// Offline browser QA only: renders the actual built theme stylesheet without
// mounting DSH, calling its services, or deploying the plugin.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const bundle = fs.readFileSync(path.join(root, 'client.js'), 'utf8');
const start = bundle.indexOf('var HOVER_TARGETS =');
const end = bundle.indexOf('var disposeStyles = insertCss(css)', start);
if (start < 0 || end < start) throw new Error('Build the shared-hover client before creating this fixture');
const css = vm.runInNewContext('var FONT_B64 = "";\n' + bundle.slice(start, end) + '\ncss;');
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Marathon hover QA</title>
<style>${css}</style>
<style>
body{--dsw-font-family:system-ui;padding:32px;font:14px/1.5 system-ui;box-sizing:border-box;min-height:100vh;background:var(--mar-bg-void);color:var(--mar-ink-primary)}
h1{margin:0 0 4px;font-size:24px}p{margin:0 0 24px;opacity:.75}main{display:grid;grid-template-columns:repeat(3,minmax(240px,1fr));gap:20px;max-width:1200px}
section{padding:20px;border:1px solid var(--mar-line-strong);display:flex;flex-direction:column;gap:12px;min-width:0}
h2{margin:0;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--mar-ink-secondary)}
button,summary,[role=button],[role=treeitem],input,select{font:inherit;box-sizing:border-box}
button,[role=button],summary{min-height:40px;padding:8px 12px;background:var(--mar-bg-panel);color:var(--mar-ink-primary);border:1px solid var(--mar-line-strong);cursor:pointer}
button:focus-visible{outline:2px solid var(--mar-ink-primary);outline-offset:3px;box-shadow:0 0 0 5px rgba(100,150,255,.5)}
button:disabled,[aria-disabled=true]{opacity:.4;cursor:default}
.qa_primary{background:var(--mar-accent);color:var(--mar-accent-ink)}
.qa_sessionRow{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px;min-height:52px;cursor:pointer;border:1px solid var(--mar-line-faint)}
.qa_sessionRow .qa_action{width:36px;min-height:32px;padding:4px}.qa_sessionRowTitle{flex:1}
.mar-sw{margin:0}.mar-sw button{flex-basis:calc((100% - 8px)/2)}.mar-seg{margin:0}.mar-seg button{flex:1}
input[type=text],select{padding:8px;color:inherit;background:var(--mar-bg-panel);border:1px solid var(--mar-line-strong)}
#plain{padding:14px;border:1px solid var(--mar-line-faint)}
#fixed{position:fixed;left:28px;bottom:16px;padding:4px 12px;background:var(--mar-bg-panel);border:1px solid var(--mar-line-strong);font-size:11px;pointer-events:none}
.mlsb-turn{margin:0;width:100%;max-width:100%;animation:none}.mlsb-turn-head{font-size:15px}
/* Native workspace row/16px icon geometry from the installed workspace package.
   The contrasting Menu anchor plate deliberately recreates the reported mismatch. */
.qa_projectRow{display:flex;align-items:center;gap:6px;box-sizing:border-box;height:34px;padding:0 8px;color:var(--mar-ink-primary);background:var(--mar-wash)}
.qa_projectText{flex:1}.qa_rowActions{display:inline-flex;align-items:center;gap:15px;height:20px}
.qa_projectRow .qa_iconButton{display:inline-flex;justify-content:center;align-items:center;flex:none;min-height:0;width:16px;height:16px;padding:0;border:none;background:transparent;color:var(--mar-ink-tertiary)}
.qa_projectRow .qa_iconButton:hover{color:var(--mar-ink-primary)}
.qa_menuAnchor{display:inline-flex;background:var(--mar-bg-void);border:1px solid var(--mar-line-faint);box-shadow:0 1px 2px #0002}
.qa_iconButton svg{width:16px;height:16px}
#unrelatedMore,#portalItem{background:rgb(198,190,177)}
</style></head><body class="theme-marathon"><h1>SHARED HOVER / 交互反馈</h1><p>悬停只改变背景；正文不动，禁用项不动，选中标记和键盘焦点保留。</p>
<main>
<section><h2>Buttons &amp; billing</h2><button id="neutral">普通按钮</button><button id="primary" class="qa_primary">发送</button>
<div class="mlsb-turn"><button id="token" class="mlsb-turn-head"><span class="mlsb-cross">+</span><span class="mlsb-turn-title">TOKEN USAGE</span><span class="mlsb-cross">+</span></button></div>
<button id="disabled" disabled>禁用按钮</button><div id="ariaDisabled" role="button" aria-disabled="true">ARIA 禁用控件</div>
<div aria-disabled="true"><button id="disabledChild">禁用容器内的按钮</button></div></section>
<section><h2>Sidebar &amp; navigation</h2>
<div id="row" class="qa_sessionRow"><span id="rowLabel" class="qa_sessionRowTitle">普通会话行</span><button id="action" class="qa_action" aria-label="会话操作">…</button></div>
<div id="selectedRow" class="qa_sessionRow qa_selected"><span>选中会话</span><div class="qa_rowActions"><button id="selectedAction" aria-label="选中会话操作">…</button></div></div>
<div id="workspace" class="qa_projectRow"><span class="qa_projectText">▾ DSHtheme</span><span class="qa_rowActions"><span id="workspaceAnchor" class="qa_menuAnchor"><button id="workspaceMore" class="qa_iconButton" aria-label="工作区更多操作"><svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M3 7h2v2H3zm4 0h2v2H7zm4 0h2v2h-2z"/></svg></button></span><button id="workspaceNew" class="qa_iconButton" aria-label="工作区新建对话"><svg id="workspaceNewSvg" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6" stroke="currentColor"/><path d="M8 4.5v7M4.5 8h7" stroke="currentColor"/></svg></button></span></div>
<button id="nav" class="qa_navCell">设置导航</button><button id="selectedNav" class="qa_navCell mar-nav-on">选中的主题设置</button>
<div id="entry" data-dsh-part="sidebar-entry" role="button">任务看板入口</div></section>
<section><h2>Theme &amp; form controls</h2>
<div class="mar-seg"><button id="segment" aria-checked="true">深色</button><button id="segmentOff" aria-checked="false">浅色</button></div>
<div class="mar-sw"><button id="swatch" aria-checked="true" data-accent="#05C938" aria-label="选中绿色" style="--sw:#05C938"></button><button id="swatchOff" aria-checked="false" data-accent="#E60B10" aria-label="红色" style="--sw:#E60B10"></button></div>
<label>动效 <input id="switch" type="checkbox" class="mar-switch" checked></label><input id="text" type="text" value="可编辑文本"><select id="select"><option>模型选择</option></select>
</section>
<section><h2>Non-interactive</h2><div id="plain">正文和普通内容面板没有悬停反馈。</div><div id="classLookalike" class="qa_sessionRowTitle">类名相似的文字也不应响应。</div></section>
<section><h2>Positioning safety</h2><div id="fixedOwner" role="button">包含 fixed 子节点的控件<span id="fixed">固定子节点：不得随 hover 移位</span></div>
<details><summary id="summary">展开详情</summary><p>原生 summary 同样可响应。</p></details><div id="tree" role="treeitem">工作区条目</div><button id="unrelatedMore" class="qa_iconButton">其他区域的更多</button><div role="menu" aria-label="独立菜单"><button id="portalItem" role="menuitem">菜单内容不应被清底</button></div></section>
</main></body></html>`;
const parent = path.join(root, '.generated');
fs.mkdirSync(parent, { recursive: true });
const directory = fs.mkdtempSync(path.join(parent, 'hover-qa-'));
const file = path.join(directory, 'index.html');
fs.writeFileSync(file, html, 'utf8');
// Playwright CLI blocks file: navigation. Use its normal setContent API for an
// isolated, in-memory fixture; the browser never reads a local file or server.
const render = path.join(directory, 'render.cjs');
fs.writeFileSync(render, 'async (page) => { await page.setContent(' + JSON.stringify(html) + '); return await page.title(); }', 'utf8');
console.log(pathToFileURL(file).href);
console.log(render);
