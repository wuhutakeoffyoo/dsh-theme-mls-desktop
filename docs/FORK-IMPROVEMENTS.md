# 相对上游仓库的改进总览

本 fork（`wuhutakeoffyoo/dsh-theme-mls-desktop-next`）已同步至上游仓库 [`ALPDM00/dsh-theme-mls-desktop`](https://github.com/ALPDM00/dsh-theme-mls-desktop) 的 **`v0.7.6`**（commit `dfb07ab`），核心目标是将上游主题改造为完整支持 **DSH NEXT（`dsh-desktop-next`）** 桌面端。

本文按模块汇总本 fork 相对于上游基线的全部功能增强、缺陷修复、性能优化与工程化改进，以及本次合并引入的上游 `v0.5.2–v0.7.6` 特性。

---

## 零、本次同步合并并保留的上游特性（`v0.5.2–v0.7.6`）

- **壳补丁修复**：`index.js` 注册 `/dsh-mls-shell`（设置页「重新安装 / 修复启动动画」按钮）；壳补丁适配 DSH `0.3.0-rc.3`。
- **运行动画与两段式完成动画**：新增 `src/run/`（人形 + 点阵动画及「跟随主题色」开关），任务完成动画拆分为「红扫 + 点阵」与「绿带 + 小点」两段开关。
- **更新检查与视觉资产升级**：设置页内置 npm `latest` 更新提示、光栅化色块与开关/外观图标。
- **已按 Fork 偏好移除的项**：上游 `v0.7.x` 的 TAU CETI IV WebGL 场景背景（`src/scene/`、`assets/scene/`、宿主 `/dsh-mls-scene/` 路由及 `SCENE_PAYLOAD`）已从本 fork 移除，改为恢复轻量的 ASCII 点阵流光背景（见第四节）。

---

## 一、DSH NEXT 桌面壳支持与方案 B 窗口控制（`shell-patch/next-desktop.cjs`）

上游 `shell-patch/auto.cjs` 仅识别官方 `@deepseek-ai/dsh-desktop`，无法为 anywhere-labs 的 `DSH NEXT`（`dsh-desktop-next`）提供透明冷启动。本 fork 新增并持续完善了独立补丁 `shell-patch/next-desktop.cjs`：

- **真透明冷启动**：支持 `2.0.22-next` 与 `2.0.23-next` 两种 `createWindow` 锚点，主窗口启用 `transparent: true` 与全透明背景色（可通过 `DSH_DESKTOP_BOOT_CHROME=0` 关闭），并接通 `dshDesktopBootChrome` IPC 桥。
- **全屏冷启动揭幕**：新增 `dsh-desktop:boot-fullscreen` 通道与设置项开关，启动动画期间可铺满所在显示器，结束后按原始状态还原；`restoreBootFullscreen()` 在透明窗口下避免调用易失效的原生 `maximize()`，改用伪最大化尺寸管理。
- **方案 B 窗口三按钮（修复最大化无法还原）**：启用透明窗口时省略原生损坏的 `titleBarOverlay`，在 `lib/preload-app.cjs` 注入 Shadow-DOM 的 Windows 11 风格三按钮（最小化 `—`、最大化/向下还原 `□`↔`❐`、关闭 `×`），通过 `dsh-desktop:window-control` / `dsh-desktop:window-state` 与主进程通信。
- **外源窗口状态同步**：监听 `maximize`、`unmaximize`、`resize`、`move` 事件（`mlsEnsureWindowEvents`），手动拖拽或缩放窗口后自动更新 `mlsPseudoMax`、`mlsNormalBounds` 与右上角图标状态。
- **事务性与只读检查**：新增 `shell-patch/lib/archive-transaction.cjs` 实现同卷暂存、替换失败自动回滚与备份代际校验；官方壳 `apply.cjs` / `revert.cjs` 同样接入，文件锁定时不再原地截断；`--check` 真正零写入并拒绝未知/重复参数。
- **旧版自动升级**：`upgradeMain()` 支持从早期全屏补丁及无事件同步的旧版方案 B 补丁幂等升级。

---

## 二、外观、对比度与自动深浅色切换（`src/client.template.js`）

- **跟随系统 & 按时间段自动切换（严格互斥状态机）**：外观分组支持「跟随系统」（监听 `prefers-color-scheme`）与「按时间」（支持跨午夜深色时段，如 `20:00–07:00`，每 30s 与页面重新可见时校表）。通过 `bgLoad()` 归一化、`marSchedWriting` 写入保护、`marSchedSyncedSvc` 冷启动/晚绑定同步、`systemWatch()` 屏蔽及 `themeAdopt()` 外源让权保证两个自动模式与手动模式永不共存、不抢写、不误关跨时段切换；UI 开启「按时间」时自动取消三格单选高亮。
- **浅色 → 跟随系统异步恢复修复**：增加短暂随访定时器，等待 Electron `nativeTheme` 异步翻回 `system` 后立即纠正页面与设置面板状态。
- **浅色 Windows 周期性闪动根治**：修复 `ctx.get('theme')` 仅在 `apply()` 初始读取一次导致晚挂载的 `ui-theme` 永久为 `null` 的问题。改为 `themeBind()` / `themeGet()` / `attachTheme()`（经 `ctx.inject(['theme'])` 延迟绑定并在 `dispose()` 释放 override），且在 `theme` 服务缺席时不篡改 `html[data-ds-theme-source]`，彻底消除每 1.2s 的 `nativeTheme` ↔ `ThemeRuntime` 振荡。
- **深色模式对比度提升**：补充映射 `--dsw-alias-label-quaternary`，将深色 `--mar-ink-secondary` / `--mar-ink-tertiary` 分别提升至 `rgba(236,236,238,.92)` / `.80`，并为思考/运行命令等 `[data-disclosure-row]` 增加柔和文字阴影以增强点阵背景上的可读性。
- **主题色与结算便签亮度对齐**：通过 `ACCENT_DIM = 0.925` 柔和七套主题强调色（默认 `#C0FE04` → `#B2EB04`），并将固定色相的 `TOKEN USAGE` 便签常量（`--mar-bill-accent` / `--mar-bill-acid`）同步对齐至 `#B2EB04`（浅色底盘下数字仍回落墨色）。

---

## 三、设置页与 UI 交互修复（`src/client.template.js`）

- **DSH 0.2.2+ Grid 设置弹窗适配 & CSSOM bug 修复**：兼容 `_options` 网格布局，修正 `positionPane()` 先清 `gridArea` / `gridRow` / `gridColumn` 再写入目标 `gridArea`（修复此前在写入 `gridArea` 后清空 `gridRow`/`gridColumn` 导致 Chromium 将其重置为 `auto`、面板被挤进左侧 188px 列的严重错乱）。
- **选中会话行与工作区「…」去方块 + 图标保护**：移除选中会话行与工作区菜单触发按钮的突兀白/黑底块，仅精准匹配菜单锚点（不影响相邻新建对话按钮）；移除选中行 `_rowActions svg *` 上的强制 `fill:`，避免线性描边 SVG 被灌成实心黑块。
- **`composerSeat` 溶解带恢复与输入卡保护**：在 `[data-phase="active"]` 下为 `[data-composer-seat]` / `[class*="composerSeat"]` 恢复 36px 主题色渐隐溶解带（避免滚动转录穿透到输入框与 token 计量行后方）；在 `bgPaintWalker()` 中跳过 `composerSeat` 子树，防止输入框与提问卡片被误清成透明。
- **统一无副作用悬停反馈**：以背景 `box-shadow: inset` wash 覆盖按钮、侧栏行、导航项、色块与输入控件，不移动布局、不压暗文字、不引入 `filter` 定位副作用，排除禁用项与正文并保留键盘焦点环与选中边框。

---

## 四、动效控制、冷启动体验与性能提升

- **独立「动效」总开关（脱离系统偏好）**：新增「动效 › 启用」开关（`mar.motion.override`），所有 JS 闸门（`bootReduced` / `marDoneReduced` / `reducedMotion`）与 CSS 保底规则（`.mar-mosaic` / `.mar-board-intro` / `.mlsb-turn` / `done.css`）统一只看主题开关，解决 Windows 关闭系统「动画效果」时设置页 5×5 马赛克与看板入场静默失效的问题；同步修正任务完成动画诊断文案（不再误报系统减少动态效果）。
- **热重载与标题栏安全兜底**：引入实例所有权接管与单次 `dispose()`，防止 `dsh-client-hmr` 两代重叠导致整页纯黑；`apply()` 入口无条件清理残留 `html[data-mar-boot]`；跳过启动动画（`!bootCleanup`）时立即通知壳释放窗口控制按钮，防止隐藏后卡死。
- **冷启动排版优化**：收紧鲸鱼标与英文标题间距并重新垂直居中，避免高窗口下文字压标。
- **点阵流光背景恢复与零泄漏清理**：移除上游 WebGL 场景背景（`src/scene/`、`assets/scene/`、`/dsh-mls-scene/` 及 `SCENE_PAYLOAD`），恢复零三角函数查表（`Float32Array`）+ 离屏字形图集的 ASCII 点阵流光（`#mar-ascii-bg`）：默认开启，支持点阵密度（`8–40 px`）、透明度（`0–100%`）、流动速度（`0–5x`，兼容旧版 `1.5` 存档平滑迁移）、实时主题色同步与「重置默认」；在动效关闭、速度为 0、透明度为 0 或页面隐藏时停用 `rAF`。同时在 `bgTeardown()` / `dispose()` 中完整释放 `bgRaf`、`bgResizeTimer`、`bgAdoptTimers`、`doneLogTimer`、`themeReportTimer` 与 `resize`/`visibilitychange` 监听，HMR 0 泄漏。
- **稳态性能守卫**：`themeAliasApply()` 在属性值未变化时跳过重复 `setProperty` 写入；`accentSwitchFx()` 委托给 `vtPour()` 保持统一切换转场。
- **防误触 HMR 构建**：`scripts/build.cjs` 在生成字节与现有 `client.js` 完全一致时跳过写入，并以 UTF-8 字节数打印日志。

---

## 五、计费引擎与稳定性加固（`billing/`）

- **不可变快照与步骤幂等结算**（新增 `billing/settlement.mjs`，改进 `fold.mjs` / `ledger.mjs` / `host.mjs`）：隔离可变桶，按步骤身份替换结算，避免重复事件、修订与重启恢复双计。
- **旧账本归属安全**：未知历史日账归属不再按时间水位误扣其他会话日账；同轮实时步骤与历史回填按身份合并并持久化覆盖水位。
- **生命周期与会话隔离**：回填不覆盖并发实时数据，卸载后取消异步任务不再写盘；前端 `TOKEN USAGE` 便签仅在可确认唯一当前显示会话时拉取与展示，切会话/关闭/卸载时取消在途请求。
- **完成动画资源释放**（`src/boot/engine-done.js`）：每轮结束释放 `resize` / `pointerdown` / `rAF` 监听与画布引用，防止跨轮误关下一段覆盖层。

---

## 六、工程化与零依赖回归测试（`test/`）

新增随源码维护的 `node:test` 回归测试套件（`npm test`）：

- `test/frontend.test.cjs`：覆盖产物字节级可复现与无变更跳过写入、悬停反馈、工作区「…」修复、CSSOM `gridArea` 简写保护、晚绑定 `theme` 防闪动、按时间段深色模式与启停对称性、稳态零冗余写入、`composerSeat` 溶解带与子树保护、选中行 SVG 保护、残留 `data-mar-boot` 清理与标题栏恢复、动效开关文案、结算便签、完成动画生命周期及真实 `apply/dispose/HMR` 零泄漏等。
- `test/billing.test.mjs` / `test/billing-helpers.mjs`：覆盖折叠、修订、跨日换模型、历史回填与重启恢复等计费不变量。
- `test/shell-patch.test.cjs`：覆盖参数校验、只读 `--check`、同卷事务与回滚、跨卷拒绝、锁文件安全、备份代际校验、`2.0.23-next` 锚点、方案 B 窗口控制按钮、外源 `resize`/`move`/`maximize`/`unmaximize` 同步及旧补丁幂等升级。
- `test/hover-browser-check.cjs` / `test/hover-fixture.cjs`：离线浏览器深浅色悬停与工作区图标对照校验。
