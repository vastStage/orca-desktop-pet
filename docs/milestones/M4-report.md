# M4 报告：交互与收尾

- 状态：已完成（2026-12-18；实测记录时间为 2026-12-17 UTC / 本机 23:xx–00:xx）
- 里程碑定义：`docs/requirements.md` 第 7 节 M4
- 结论：**点击跳转、任务命名复核、Demo 走查与使用说明均已完成**。
  - 终端 Agent：复用 Clawd 既有 `ORCA_PANE_KEY` + `orca terminal switch` 精确聚焦，真实终端 Agent 会话点击后 `focus-debug.log` 记录 `branch=orca reason=orca-pane-switched`。
  - Chat 会话：通过 Clawd 本地最小补丁支持 `orca_worktree_id`，点击执行 `orca worktree activate --worktree id:<worktreeId>` 跳到对应工作区（降级：不定位具体 Chat 标签页）；真实 Chat 会话点击后记录 `branch=orca-worktree reason=orca-worktree-activated`。
  - 任务命名按 requirements 3.3 复核并补齐：工作区自定义 `displayName` 优先 → 否则 `repo/branch`（主分支为 `repo`）→ ` — ` + 会话标题截断 28 字（超长加 `…`）。
  - 使用说明（安装、注册、启动顺序、已知限制）见 `docs/usage.md`；requirements 6.2 / 6.3 已回填实测结论。

## 改动清单

### 1. 适配层（本仓库）

| 文件 | 改动 |
|---|---|
| `src/naming.mjs` | 新增 `STRUCTURED_CHAT_PANE_PREFIX`、`isStructuredChatPaneKey()`、`terminalPaneKeyFor()`、`worktreeFocusIdFor()`（第 2、6–29 行）；`buildTaskName()` 按 3.3 调整：自定义 `displayName` 优先，否则功能分支输出 `repo/branch`，主分支输出 `repo`，再拼接截断标题（第 70–95 行） |
| `src/mapping.mjs` | `buildStatePayload()` 增加可选 `orca_pane_key` / `orca_worktree_id` 字段（第 60–72 行）；`rememberAgent()` 记录终端 `orcaPaneKey` 并支持显式 key（第 191–210 行）；新增 `resolveSnapshotKey()` / `learnSnapshot()` / `needsTerminalKeyLookup()`（第 142–188 行）；`resolveEventKey()` 终端事件优先使用稳定 `paneKey`，避免首个事件的 `terminalId/sessionId` 与轮询 `orcaSessionId` 分裂（第 225–227 行）；`applySnapshotNow()` 保持已降级会话的稳定 key（第 245–249 行）；基线静默条件改为 `!this.baselined && !prev`，修复“事件先建立的 working 会话在首次轮询 done 时被基线吞掉”边界（第 275、359 行）；`dispatch()` 附带 focus 元数据（第 379–388 行） |
| `src/bridge.mjs` | `handleEvent()` 在终端事件首次出现且无已知别名时，拉取一次快照做纯元数据学习（`learnSnapshot`，不发状态），把事件映射到规范 `orcaSessionId`；失败仅告警并回退稳定 `paneKey`（第 89–104 行） |
| `test/m4.test.mjs` | 新增 5 个 M4 测试：命名 3.3 优先级/截断；终端 paneKey 与 Chat structured paneKey 区分；桥接载荷 `orca_worktree_id` / `orca_pane_key`；事件路径与 folder 工作区不可聚焦；终端 Agent 首事件→轮询 `session_id` 稳定（含快照学习与降级两种路径）（第 24、71、85、144、205 行） |
| `docs/usage.md` | 新增：组件说明、Clawd 补丁安装与 prefs 注册、Orca 插件加载审批、启动顺序、Demo 走查步骤、已知限制、关闭清理 |
| `docs/requirements.md` | 回填 6.2（Chat 点击跳转降级已实现并实测）与 6.3（custom agent 支持 `orca_pane_key` 点击聚焦，已验证） |
| `docs/milestones/M4-report.md` | 本报告 |

### 2. Clawd on Desk 本地补丁（`patches/clawd-on-desk-m4.patch`，385 行）

补丁基于 M1 已打补丁的 v1.7.0 源码，`git apply --check` 已通过。涉及：

| 文件（补丁内位置） | 改动 |
|---|---|
| `src/server-route-state.js`（补丁第 178 行起） | 新增 `normalizeOrcaWorktreeId()`：仅接受 custom agent 的 `orca_worktree_id`，长度 ≤512、无控制字符、拒绝 `folder:`、要求 `^[\w-]+::.+$`；校验后传入 `updateSession` 选项（当前源码第 164、525–527、1263 行） |
| `src/state.js`（补丁第 275 行起） | `updateSession` 接收并合并 `orcaWorktreeId`，写入 session（当前源码第 2670、2851、2897、3007、3400 行） |
| `src/session-focus.js`（补丁第 220 行起） | 新增 `hasSupportedOrcaWorktreeTarget()`（仅本机、win32/darwin、非 folder、合法 id）；`getSessionFocusTarget()` 新增 `type: "orca-worktree"`，`orcaPaneKey` 终端目标仍优先（当前源码第 52–64 行） |
| `src/focus.js`（补丁第 16 行起） | 新增 `orcaWorktreeSelector()`、`scheduleOrcaWorktreeFocus()`：校验 id 后调用 `orca worktree activate --worktree id:<worktreeId> --json`（复用既有 CLI 路径探测/6s 超时/日志），记录 `branch=orca-worktree reason=orca-worktree-activated / failed`；导出 `focusOrcaWorktree`（当前源码第 1147–1177、2632、2668–2669 行） |
| `src/main.js`（补丁第 140 行起） | `focusDashboardSession()` 增加 `orca-worktree` 分发，调用 `focusOrcaWorktree` 并写 focus 日志，返回 `true`（当前源码第 2957、3051–3067 行） |
| `src/state-session-snapshot.js`（补丁第 262 行起） | 快照条目暴露 `orcaWorktreeId`，供 HUD/pet 的可聚焦判定与 fallback 使用（当前源码第 530 行） |
| `src/dashboard-renderer.js`、`src/i18n.js`（补丁第 1、80 行起） | Dashboard 按钮对 `orca-worktree` 显示“打开 Orca 工作区 / Open in Orca”（7 个语言块） |
| `test/focus-orca.test.js`、`test/session-focus.test.js`（补丁第 320、359 行起） | 新增 2 个 Clawd 单测：`orca-worktree` 目标判定与 `orca worktree activate` 参数/非法 folder 拒绝（当前源码第 1043、414 行） |

## 回读证据

- `src/naming.mjs:13`（`terminalPaneKeyFor`）、`src/naming.mjs:22`（`worktreeFocusIdFor`）、`src/naming.mjs:70-95`（`buildTaskName` 的 displayName > repo/branch > 截断标题）。
- `src/mapping.mjs:60-72`（payload focus 字段）、`src/mapping.mjs:142-188`（`resolveSnapshotKey` / `learnSnapshot` / `needsTerminalKeyLookup`）、`src/mapping.mjs:225-227`（终端事件优先稳定 paneKey）、`src/mapping.mjs:275` 与 `359`（基线 `!prev` 修正）、`src/mapping.mjs:379-388`（dispatch focus）。
- `src/bridge.mjs:89-104`（事件前快照元数据学习，失败告警不阻断）。
- `test/m4.test.mjs:24,71,85,144,205`（5 个 M4 测试）。
- Clawd 本地源码：`src/server-route-state.js:164,525-527,1263`；`src/state.js:2670,2851,2897,3007,3400`；`src/session-focus.js:52-64`；`src/focus.js:1147-1177,2632,2668`；`src/main.js:2957,3051-3067`；`src/state-session-snapshot.js:530`。
- `patches/clawd-on-desk-m4.patch:1,16,80,140,178,220,262,275,320,359`（10 个文件 diff 头）。
- `docs/usage.md:5,14,61,87,125,139`（组件 / 安装注册 / 启动顺序 / Demo 走查 / 已知限制 / 关闭清理）。

## 验证方式与结果

### 1. 自动化测试

| 套件 | 命令 | 结果 |
|---|---|---|
| 本仓库 | `npm test`（项目根目录，PowerShell） | **28 pass / 0 fail**（M1–M3 23 项 + M4 5 项） |
| Clawd 相关套件 | `node --test test/session-focus.test.js test/focus-orca.test.js test/server-route-state.test.js test/state.test.js test/state-session-snapshot.test.js`（`clawd-on-desk` 目录） | **783 pass / 0 fail**（含新增 2 个 M4 测试） |
| 补丁检查 | 在 HEAD + M1 补丁的临时 worktree 上 `git apply --check patches/clawd-on-desk-m4.patch` | 通过 |

### 2. 真实场景：Chat 会话点击跳转（工作区降级）

- 真实会话：当前 Chat 会话 `68aa18bf-2e54-48bc-8c67-21b8010d4718`（工作区 `daa0cc08-1589-4523-8be4-9565e4825006::<PROJECT_ROOT>`）。
- 操作：通过 Clawd HUD 渲染器真实点击 `.row`（HUD 点击处理器 → `session-hud:focus-session` IPC → `focusDashboardSession`）。因 HUD 是独立 WebContents 视图，`orca computer click --element-index` 返回 `point is outside the target window`，坐标后台点击返回 `background_unavailable`，故验证期间临时用 `--remote-debugging-port=9222` + CDP `Runtime.evaluate` 触发同一 DOM `click()` 事件；验证后 Clawd 已不带调试端口重启并确认 9222 已关闭。
- 直接 CLI 实测：
  `orca worktree activate --worktree "id:daa0cc08-1589-4523-8be4-9565e4825006::<PROJECT_ROOT>" --json`
  → `{"ok":true,"result":{"activated":true,"hostWindow":"requested",...}}`。
- Clawd `%APPDATA%\clawd-on-desk\focus-debug.log` 回读：
  ```
  [2026-12-17T15:54:11.996Z] focus request source=hud sid=s1.bG9jYWw.Y3VzdG9tLW9yY2EtMDFjY2ZlNzYyMDQ4OjY4YWExOGJmLTJlNTQtNDhiYy04YzY3LTIxYjgwMTBkNDcxOA agent=custom-orca-01ccfe762048 target=orca-worktree
  [2026-12-17T15:54:12.433Z] focus result branch=orca-worktree reason=orca-worktree-activated
  [2026-12-17T15:59:17.928Z] focus request source=hud sid=s1.bG9jYWw.Y3VzdG9tLW9yY2EtMDFjY2ZlNzYyMDQ4OjY4YWExOGJmLTJlNTQtNDhiYy04YzY3LTIxYjgwMTBkNDcxOA agent=custom-orca-01ccfe762048 target=orca-worktree
  [2026-12-17T15:59:18.352Z] focus result branch=orca-worktree reason=orca-worktree-activated
  ```
  （`sid` Base64 解码为 `local.custom-orca-01ccfe762048:68aa18bf-...`。）

### 3. 真实场景：终端 Agent 精确聚焦

- 首次启动：`orca agent launch --agent claude --worktree active --surface terminal --prompt "只回复 OK，不要调用任何工具。" --json`（`orca-plugin` 真实事件载荷 `paneKey=56f9121a-...:426925ae-...`、`terminalId=term_24ff...`）；点击 HUD 终端行后：`focus-debug.log` 记录 `orcaPane=7ab0b980`、`branch=windows-helper reason=orca-window targetHwnd=657796 foregroundHwnd=657796`、`branch=orca reason=orca-pane-switched`（15:55:51.978）。
- 修复终端 `session_id` 分裂后二次启动：`orca agent launch --agent claude --worktree active --surface terminal --prompt "M4终端聚焦验证：只回复 OK，不要调用任何工具。" --json`（`paneKey=e4c8febe-...:5f73fcc3-...`, `terminalId=term_dde62c0d-...`, 规范 `orcaSessionId=0df8b5fa-103d-400f-8043-6f1c8831bcf6`）。桥接日志无旧 key 的重复 `SessionEnd`；HUD 同时显示终端行与 Chat 行；点击终端行后 `focus-debug.log` 记录：
  ```
  [2026-12-17T15:59:03.841Z] focus request source=hud sid=s1.bG9jYWw.Y3VzdG9tLW9yY2EtMDFjY2ZlNzYyMDQ4OjBkZjhiNWZhLTEwM2QtNDAwZi04MDQzLTZmMWM4ODMxYmNmNg ... orcaPane=05789502 ...
  [2026-12-17T15:59:03.936Z] focus result branch=windows-helper reason=orca-window status=confirmed ... targetHwnd=657796 foregroundHwnd=657796
  [2026-12-17T15:59:04.576Z] focus result branch=orca reason=orca-pane-switched
  ```
  `sid` 解码对应 `0df8b5fa-...`，证明终端事件先映射到规范 `orcaSessionId`，并带上 `orca_pane_key` 完成精确 pane 切换。
- 清理：`orca terminal close --terminal term_24ff...` 与 `term_dde62c0d...` 均 `ok:true`，`ptyKilled:true`；桥接轮询发送 `idle/SessionEnd "orca-desktop-pet — M4 终端聚焦验证" [poll]`；`orca agent list` 终端会话清空，HUD 仅剩 Chat 行。

### 4. 真实数据：任务命名 3.3 核对

脚本读取真实 `orca agent list --json` + `orca worktree ps --json`，输出保存于 `.runtime/m4-naming-real.jsonl`，示例：

| 真实工作区 | 输出任务名 |
|---|---|
| `orca-desktop-pet` / 主分支 / displayName `main` | `orca-desktop-pet — 继续 orca-desktop-pet 项目的下一个里程…`（标题截断 28 字 + `…`） |
| `orca-desktop-pet` / 主分支 | `orca-desktop-pet — M3插件重启后事件验证：只回复 OK，不要调用任何工具。` |
| `dictionary` / 主分支 | `dictionary — 整理一下项目了里面有没有多余的文件和文档是不是最新的` |
| `面试回答` / `Docs conn lifecycle ack`（用户重命名） | `Docs conn lifecycle ack — C:\Users\<USER>\orca\worksp…` |
| `Bots` folder / displayName `Analyst` | `Analyst` |

分支回退规则（无自定义 displayName 时 `repo/branch`）由单测覆盖：`dictionary/fix-parser — 检查多余文件`（当前本机无未重命名的功能分支工作区会话，未做真实会话截图）。

### 5. 运行状态与配置完整性

- 常驻桥接：pid `26512`（`.runtime/bridge.pid`），最终日志 `.runtime/bridge.m4.log`；`GET http://127.0.0.1:17890/health` → `{"ok":true,"service":"orca-desktop-pet-bridge"}`；日志显示 Clawd 重启后 `Clawd runtime changed (23333:29260 -> 23333:33508); resyncing active sessions` 并重发活跃 Chat 会话 `working/UserPromptSubmit`。
- Clawd on Desk：运行中（`.runtime/clawd.pid` = `33508`，`~/.clawd/runtime.json` `app=clawd-on-desk, port=23333, ownerPid=33508`），无调试端口；prefs `theme=clawd`、`lang=zh`、`sessionHudPinned=true`、`custom-orca-01ccfe762048.enabled=true`、`claude-code` / `codex` 均 `enabled=false, integrationInstalled=false`。
- Orca 插件：`local.orca-desktop-pet` `status=running, isDev=true, needsReconsent=false`。
- 用户配置未改动：`~/.claude/settings.json` SHA256 = `AB02B86818E55476702F60C0E5031FA3689B46DFDBA702C215B3FF1E98D5655C`（与 M1–M3 一致）；未修改 `~/.codex` 配置。

### 6. Demo 走查记录

- 同时存在 Chat（working）与终端 Agent（done）时 HUD 显示 2 行、状态正确；关闭终端后 HUD 回到 1 行，桥接发送 `SessionEnd`。
- 多会话/单会话桌宠点击行为、HUD/Dashboard 跳转、气泡与状态动画沿用 M1–M3 实测（M4 未重新截图气泡，见“未验证”）。
- 安装、注册、启动顺序与已知限制已整理到 `docs/usage.md`，并在本次环境中按该顺序重启 Clawd/桥接验证通过。

## 未验证 / 已知限制

- **HUD 行的真实鼠标输入未验证**：M4 的 Chat/终端点击验证通过 CDP 在 HUD 渲染器触发真实 `.click()`（走完整 renderer → IPC → main focus 路径），不是 OS 级鼠标事件；`orca computer click` 对独立 HUD WebContents 视图按元素点击报 `point is outside the target window`，坐标点击在后台模式被阻止。真实鼠标点击可在用户前台手动再点一次确认（同一事件处理器）。
- **Chat 精确标签定位未实现**：Orca CLI 没有聚焦某个 Chat 标签的命令；当前为工作区级降级（`orca worktree activate`），这是 requirements 6.2 可接受的降级范围；精确 Chat 标签聚焦留待二期 fork 原生集成。
- **folder 工作区不可点击聚焦**：`orca worktree activate --help` 明确说明不支持 folder workspace；桥接层不发送 `orca_worktree_id`，Clawd 侧也拒绝 `folder:`，会话 `canFocus=false`。
- **多 Orca 窗口**：沿用 Clawd 已知限制，多个 Orca 窗口时窗口置前可能 `orca-window-ambiguous`，建议单 Orca 窗口使用。
- **真实功能分支工作区命名**：本机当前没有“未重命名的功能分支工作区会话”，`repo/branch` 仅由单测覆盖；真实数据覆盖了自定义 displayName、主分支、folder、截断。
- **真实 Orca 不自然产生 `blocked` / `waiting` / `failure` / `cancellation` / `interruption`**：M3 已用真实 `/event` 合成载荷验证，M4 未重新触发；映射逻辑未变。
- **气泡截图**：M4 未重新截图；沿用 M3 的气泡/动画证据。
- **Clawd 全量测试套件未运行**：仅运行了 5 个相关测试文件共 783 项（含 M4 新增 2 项）；未运行 Electron 无头/打包测试。
- **Orca 应用完整重启未执行**：重启 Orca 会中断当前 M4 Chat 会话；插件状态与桥接兜底、Clawd 重启重同步已实测，Orca 重启后的插件自动恢复沿用 M2/M3 的 `needsReconsent=false` 持久化证据。
- 渲染层 i18n 仅新增了 7 个已有语言块的文案键，未逐一跑 UI 本地化截图。
