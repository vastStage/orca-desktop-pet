# 开发文档

面向需要修改、调试或扩展本项目的开发者。使用步骤见 [usage.md](usage.md)，需求与设计依据见 [requirements.md](requirements.md)。

## 1. 环境要求

- Node.js ≥ 20（`package.json` 的 `engines.node`）
- 零 npm 运行时依赖，无需 `npm install` 即可运行 `src/`、`scripts/` 与测试
- Windows 11（本项目仅在该平台验证）；PowerShell 7 / Windows PowerShell 均可运行启停脚本
- 联调真实桌宠时需要：Orca 1.4.312（运行中）、Clawd on Desk v1.7.0 源码及补丁

## 2. 常用命令

在项目根目录的 PowerShell 中执行：

| 命令 | 作用 |
|---|---|
| `npm test` | 运行全部单元测试（`node --test test/*.test.mjs`） |
| `npm run bridge` / `node src/bridge.mjs` | 前台启动桥接层（事件入口 + 轮询） |
| `node src/bridge.mjs --once` | 只做一次快照对账后退出（启动基线调试） |
| `node src/bridge.mjs --no-events` | 关闭事件 HTTP 服务，仅轮询 |
| `npm run setup:clawd` | 运行 `scripts/setup-clawd-prefs.mjs` 合并写入 Clawd prefs |
| `node scripts/send-state.mjs <session_id> <state> <event> [title] [bubble_text]` | 手工向运行中的 Clawd 发送一条 `/state` 事件（验收/调试） |

## 3. 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `ORCA_CLI` / `ORCA_CLI_COMMAND` | `orca` | Orca CLI 可执行文件名或路径 |
| `CLAWD_RUNTIME_PATH` | `~/.clawd/runtime.json` | Clawd 运行时文件路径（读取端口与 `ownerPid`） |
| `CLAWD_AGENT_ID` | `custom-orca-01ccfe762048` | Clawd custom agent id（由 `setup-clawd-prefs.mjs` 生成） |
| `ORCA_BRIDGE_POLL_MS` | `2500` | 轮询间隔（毫秒，最小值 500） |
| `ORCA_BRIDGE_PORT` | `17890` | 桥接层事件入口端口（只监听 `127.0.0.1`） |
| `ORCA_INSTALL_DIR` | `C:/Program Files/Orca` | `setup-clawd-prefs.mjs` 默认 Orca 安装目录，也可用 `--orca-dir` 覆盖 |
| `ORCA_DESKTOP_PET_BRIDGE_URL` | `http://127.0.0.1:17890/event` | Orca 插件转发目标（插件 worker 侧读取） |

## 4. 代码结构与模块职责

| 文件 | 职责 |
|---|---|
| `src/config.mjs` | 常量与解析函数：CLI 路径、runtime 路径、agent id、轮询间隔、桥接端口 |
| `src/orca.mjs` | 调用 `orca agent list --json` 与 `orca worktree ps --json`，构造 `{ agents, worktrees, fetchedAt }` 快照；`worktree ps` 失败按空处理 |
| `src/naming.mjs` | 任务命名（`buildTaskName`，规则见 requirements 3.3）、标题截断（28 字）、`terminalPaneKeyFor`、`worktreeFocusIdFor`、`cwdFor` |
| `src/mapping.mjs` | 状态映射 `mapOrcaToClawd`、载荷构造 `buildStatePayload`、核心状态机 `OrcaBridge`（事件与轮询共用归一化、别名、基线、去重、失败重试） |
| `src/clawd.mjs` | 读取并校验 `runtime.json`（`app === "clawd-on-desk"`、端口范围）、生成 `port:ownerPid` 身份、回环 `POST /state`（≤ 16 KiB）、HTTP 错误可读化 |
| `src/eventserver.mjs` | 仅绑定 `127.0.0.1` 的事件入口：`POST /event`（≤ 32 KiB，兼容裸事件或 `{ source, event }`）、`GET /health` |
| `src/bridge.mjs` | 组装运行时：创建事件服务、轮询循环、Clawd 重启检测与重同步、错误日志去重；导出 `createBridgeRuntime()` 便于测试 |
| `orca-plugin/main.mjs` | Orca 插件 worker：`activate(orca)` 订阅 `agent.status.changed`，800ms 超时转发到桥接事件入口，失败 fail-open |
| `orca-plugin/orca-plugin.json` | 插件清单：`trusted-worker`、`agent:read`、`contributes.events: agent.status.changed` |
| `scripts/setup-clawd-prefs.mjs` | 合并写入 `%APPDATA%\clawd-on-desk\clawd-prefs.json`，注册 Orca custom agent，可禁用内置 Claude/Codex hook 集成并固定 HUD |
| `scripts/start-pet.ps1` / `stop-pet.ps1`（`.cmd` 为双击入口） | 按 Clawd → 桥接顺序启动/停止，PID 与日志写入 `.runtime/` |
| `patches/` | Clawd on Desk v1.7.0 本地补丁（见第 7 节） |

`test/` 目录按里程碑组织：

| 文件 | 覆盖点 |
|---|---|
| `test/bridge.test.mjs` | 命名、映射、基线/状态过渡去重、失败重试（M1 基础） |
| `test/event.test.mjs` | 事件映射与双向去重、并发串行化、基线规则、事件服务 HTTP 契约与体积上限 |
| `test/m3.test.mjs` | 全状态矩阵、轮询生命周期、superseded 静默与重试、同路径/跨路径去重、Clawd 重启重同步、离线恢复、CLI 故障恢复、runtime 解析与 HTTP 错误 |
| `test/m4.test.mjs` | 命名优先级与截断、终端 paneKey 与 Chat structured paneKey 区分、载荷 focus 字段、folder 工作区不可聚焦、终端事件 `session_id` 稳定性 |

## 5. 核心数据流

### 5.1 输入

- **事件路径（主）**：Orca 插件 `activate(orca)` 订阅 `agent.status.changed`，收到事件后 POST 到 `http://127.0.0.1:17890/event`，桥接层 `handleEvent()` 交给 `bridge.applyEvent(event)`。
- **轮询路径（兜底）**：`main()` 循环调用 `pollOnce()`，执行 `fetchOrcaSnapshot()` 后交给 `bridge.applySnapshot(snapshot)`。
- 两条路径都经 `OrcaBridge.enqueue()` 串行化，共享同一份 `tracked`（已确认状态）、`meta`（元数据）与 `aliases`（`paneKey`/`terminalId`/`sessionId` → 规范 `orcaSessionId` 映射）。

### 5.2 会话 key 与别名

- 规范 key 为 `orcaSessionId`（`src/naming.mjs` 的 `sessionKeyFor`）。
- Chat 事件的 `paneKey` 形如 `structured-agent-session-<orcaSessionId>:<uuid>`，可直接解析；终端 Agent 事件优先使用稳定的 `ORCA_PANE_KEY`。首次收到终端事件时，`bridge.mjs:94-101` 会拉取一次快照调用 `learnSnapshot()` 学习别名（只学元数据、不发状态）；失败则回退并保持稳定的 `paneKey` 作为 `session_id`。

### 5.3 状态映射与去向

| Orca 信号 | Clawd `state` / `event` | 气泡后缀 |
|---|---|---|
| `working` | `working` / `UserPromptSubmit` | 无 |
| `done` + `outcome` 为 `failure` | `error` / `PostToolUseFailure` | `失败` |
| `done` + `cancellation` | `error` / `Notification` | `已取消` |
| `done` + `interruption` | `error` / `Notification` | `已中断` |
| `done` + `superseded` | `idle` / `SessionEnd`（静默） | 无 |
| `done` + `success` / `unconfirmed` / 缺失 | `attention` / `Stop` | `已完成` |
| `blocked` | `notification` / `Notification` | `等待你确认` |
| `waiting` | `notification` / `Notification` | `等待你输入` |
| 会话从快照消失 | `idle` / `SessionEnd` | 无 |

发送给 Clawd `/state` 的载荷字段（`src/mapping.mjs` 的 `buildStatePayload`）：

- 必填/常规：`agent_id`、`session_id`、`state`、`event`、`session_title`
- 可选：`cwd`、`bubble_text`（非 idle 且有后缀时）
- 点击聚焦：`orca_pane_key`（仅终端 Agent）、`orca_worktree_id`（非 folder 的 Chat 工作区）

### 5.4 去重、基线与恢复

- 去重签名 = `state|event|bubbleSuffix`（`mappedSignature`），保证动画相同但气泡不同的状态（如 blocked/waiting）不被误吞，真正重复的事件只刷新元数据。
- 启动基线：首次快照/事件前 `baselined=false`，只有 `working` / `notification` 会话会立即上报，已结束的旧会话只静默记录，避免启动刷屏。
- 重试：发送失败不更新 `tracked`，后续轮询/事件自然重试；失败日志按会话去重并限频 30 秒，恢复时输出 `recovered after N failed attempt(s)`。
- Clawd 重启：每次轮询/事件前调用 `checkRuntimeChange()` 比较 `runtime.json` 的 `port:ownerPid`；变化时 `resyncAfterClawdRestart()` 仅删除活跃状态（`working` / `notification`）使其重发，不重放已完成提醒。
- 发送前每次重读 `runtime.json`，Clawd 端口变化无需重启桥接。

## 6. 常见开发任务

### 修改状态映射或气泡文案

1. 编辑 `src/mapping.mjs` 的 `mapOrcaToClawd()`（`bubbleSuffix` 同时影响去重签名）。
2. 更新 `test/` 中对应断言（`m3.test.mjs` 的矩阵测试覆盖全部状态）。
3. `npm test` 全绿后，用 `scripts/send-state.mjs` 或回环 `/event` 注入做真实桌宠走查。

### 修改任务命名规则

编辑 `src/naming.mjs` 的 `buildTaskName()` / `truncateTitle()`，并同步 `test/m4.test.mjs` 中的命名测试；规则依据见 requirements 3.3。

### 增加配置项

解析函数集中在 `src/config.mjs`，默认值以 `DEFAULT_*` 导出；调用方在 `src/bridge.mjs` 的 `main()` 注入。新增环境变量时同步本文件第 3 节与 `docs/usage.md`。

### 修改 Clawd 集成

优先确认是否能通过 Clawd 自带 custom agent 字段完成；确需补丁时修改 Clawd 本地源码后重新生成 `patches/` 下的 diff（保持可 `git apply`），并补充对应测试。当前两个补丁的安装顺序与覆盖文件见 `docs/usage.md` 与各里程碑报告。

## 7. 补丁维护

| 补丁 | 解决的问题 | 主要改动 |
|---|---|---|
| `patches/clawd-on-desk-m1.patch` + `patches/clawd-on-desk/pet-bubble-toast.css` | custom agent 无法传自定义气泡文本 | `/state` 接受 `bubble_text`，经 IPC 发到渲染进程，顶部 toast 按队列展示（6 秒、队列上限 5） |
| `patches/clawd-on-desk-m4.patch` | Chat 会话无法点击聚焦 | `/state` 接受 `orca_worktree_id`（校验非 folder、长度 ≤ 512、无控制字符），点击时执行 `orca worktree activate --worktree id:<worktreeId>` |

维护要点：

- 补丁基于 Clawd on Desk v1.7.0（commit `5054fdf`）；升级上游版本后需要重新核对上下文并生成补丁。
- 验证方式：在干净的上游源码上依次 `git apply patches/clawd-on-desk-m1.patch`、`git apply patches/clawd-on-desk-m4.patch`，复制 CSS，然后在 Clawd 仓库运行其相关测试（`node --test test/session-focus.test.js test/focus-orca.test.js test/server-route-state.test.js test/state.test.js test/state-session-snapshot.test.js`）。
- 补丁文件属于 AGPL-3.0 衍生内容，保留上游版权与许可声明；不要向本仓库加入 Clawd 内置美术素材。

## 8. 排障

- **日志与 PID**：后台运行时位于 `.runtime/`（`bridge.log` / `bridge.err.log` / `bridge.pid`、`clawd.log` / `clawd.pid`），该目录已被 `.gitignore` 忽略。
- **健康检查**：`Invoke-RestMethod http://127.0.0.1:17890/health` → `{"ok":true,"service":"orca-desktop-pet-bridge"}`。
- **HTTP 204**：custom agent 被禁用或未注册，检查 Clawd prefs 注册与 `CLAWD_AGENT_ID`。
- **HTTP 400**：当前主题不支持所请求的 `state` 或载荷非法。
- **Clawd 未启动 / runtime.json 缺失**：桥接层记录失败并继续运行，恢复后按轮询重试。
- **事件端口被占用**：启动时告警并自动降级为纯轮询。
- **Orca CLI 报错**：相同错误只记一次，恢复后输出 `Orca CLI reachable again`。
