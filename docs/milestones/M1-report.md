# M1 报告：底座打通（最小闭环）

- 状态：已完成（2026-12-17）
- 里程碑定义：`docs/requirements.md` 第 7 节 M1

## 交付物

### 1. Orca 适配层（本仓库）

| 文件 | 作用 |
|---|---|
| `package.json` | 零依赖 Node ≥20 工程；`npm run bridge` / `npm run setup:clawd` / `npm test` |
| `src/config.mjs` | 解析 Orca CLI、Clawd runtime 路径、agent id、轮询间隔（默认 2500ms） |
| `src/orca.mjs` | 调用 `orca agent list --json` 与 `orca worktree ps --json`，构造快照 |
| `src/naming.mjs` | 任务命名：工作区 displayName / 仓库(+分支) — 会话标题截断 28 字；`cwd` 解析 |
| `src/clawd.mjs` | 每次发送重读 `~/.clawd/runtime.json`，校验 `app` 与端口，回环 POST `/state`，16KiB 上限 |
| `src/mapping.mjs` | Orca→Clawd 状态映射、`bubble_text` 生成、基线对账 + 去重 + 失败重试的 `OrcaBridge` |
| `src/bridge.mjs` | 轮询入口，支持 `--once`，SIGINT/SIGTERM 优雅退出 |
| `scripts/setup-clawd-prefs.mjs` | 把 Orca 注册为 Clawd custom HTTP agent；可 `--disable-builtin-hooks`、`--pin-hud` |
| `scripts/send-state.mjs` | 手工向运行中的 Clawd 发送单个 `/state` 事件（验收/调试用） |
| `test/bridge.test.mjs` | 4 个单测（命名、映射、基线/状态过渡去重、失败重试） |
| `patches/clawd-on-desk-m1.patch` + `patches/clawd-on-desk/pet-bubble-toast.css` | 对 Clawd on Desk v1.7.0 的最小补丁：custom agent 可传 `bubble_text`，桌宠窗口顶部显示临时文字气泡 |

### 2. Clawd on Desk（本地 fork 运行）

- 源码：`<CLAWD_SRC>`（v1.7.0，commit `5054fdf`）
- 依赖已安装；Electron 下载通过 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 完成（Electron 41.10.4）。
- 对源码应用了 `patches/clawd-on-desk-m1.patch` + 新增 `src/pet-bubble-toast.css`，用于显示 `bubble_text` 气泡。
- 实际用户数据目录为 `%APPDATA%\clawd-on-desk`（package `name`，不是 productName "Clawd on Desk"），prefs 文件：
  `%APPDATA%\clawd-on-desk\clawd-prefs.json`
  - `version: 21`、`lang: "zh"`、`theme: "clawd"`（按要求只用 Clawd 系列）
  - `customApplications[0]`: `{ "id": "custom-orca-01ccfe762048", "name": "Orca", "executablePath": "<ORCA_DIR>\\Orca.exe", "processName": "Orca.exe", "category": "code" }`
  - `sessionHudPinned: true`（会话 HUD 常驻显示活跃会话列表，可通过 HUD 的“取消固定”按钮或设置关闭）
  - `agents.claude-code`、`agents.codex`: `enabled=false, integrationInstalled=false`（禁止 Clawd 启动时写入它们的 hook 配置）

### 3. 首次启动副作用与已完成回滚

Clawd 首次启动时因 prefs 路径判断错误（写到了 `%APPDATA%\Clawd on Desk`）使用了默认配置，自动改写了本机 hook 配置；已全部恢复并验证：

- `~/.claude/settings.json`：从 Clawd 生成的原始备份 `settings.json.clawd-cleanup-20261217143641695.bak` 还原，SHA256 与启动前一致：
  `AB02B86818E55476702F60C0E5031FA3689B46DFDBA702C215B3FF1E98D5655C`
- `~/.codex/hooks.json`：运行 `node hooks/codex-install.js --uninstall` 移除 Clawd 的 10 条 hook；保留原有 9 条 Orca 引用，Clawd 引用数为 0；`~/.codex/clawd-hooks` 已移除。
- `~/.codex/config.toml`：移除 Clawd 追加的末尾 `[features]\nhooks = true`。
- 用正确路径重跑 `node scripts/setup-clawd-prefs.mjs --disable-builtin-hooks` 后二次启动 Clawd；三份 hook 配置指纹在启动前后均未变化。
- 误建的 `%APPDATA%\Clawd on Desk` 目录已删除。

## 验证记录

1. 单测：`npm test` → 4 pass / 0 fail。
2. Clawd 运行中：`~/.clawd/runtime.json` → `app: clawd-on-desk`, `port: 23333`，主窗口标题 `Clawd`。
3. 真实 Orca 基线（`node src/bridge.mjs --once` 及常驻桥接）发送成功（HTTP 200）：
   - `orca-desktop-pet — 我现在想做一个orca的桌宠，作用是提醒我哪个任务完成了…`
   - `dictionary — 整理一下项目了里面有没有多余的文件和文档是不是最新的`
   - `dictionary-v2 — 你在 C:\Users\<USER>\Desktop\…`
   - Clawd `session-debug.log` 出现对应 3 条 `agent=custom-orca-01ccfe762048` 的 `working/UserPromptSubmit` 记录。
4. HUD（`orca computer get-app-state`）显示 3 个会话行：`dictionary-v2…`、`dictionary — 整…`、`orca-desktop-pe…`，状态文本 `工作中`。
5. 完成动画 + 气泡（合成事件，HTTP 200）：
   - 截图证据：桌宠呈开心动画（带闪光粒子），顶部白色气泡文本 `验收任务 — 完成动画与气泡 已完成`。
   - 无障碍树同时包含 `状态 pet-bubble-toast` → `文本 验收任务 — 完成动画与气泡 已完成`。
   - 截图文件（临时目录，可能过期）：`%TEMP%\orca-computer-use\ca2eef7a-20fb-47eb-ad66-c1166c7ae140-screenshot.png`
   - 测试会话（`m1-acceptance`、`m1-final-225755`）已通过 `idle/SessionEnd` 清理。
6. 未验证：Clawd 上游完整测试套件（仅做了 `node --check` 4 个改动文件 + 运行时实测）。

## 当前运行状态（交给 M2）

- Clawd on Desk：运行中（经 `npm start` 后台任务启动，当前 pid 见 `~/.clawd/runtime.json` 的 `ownerPid`）。
  - 启动命令：`Set-Location <CLAWD_SRC>; npm start`
- 桥接守护进程：已后台启动，pid 写入 `.runtime/bridge.pid`，日志 `.runtime/bridge.log`；重启方式：
  `Stop-Process -Id (Get-Content .runtime/bridge.pid) -Force` 后再次 `Start-Process node ... src/bridge.mjs` 重定向到 `.runtime/bridge.log`。
- 在 M1 对话结束时，当前 chat 会话由 `working → done` 会由常驻桥接触发一次真实的 `attention/Stop` 提醒，可在 `.runtime/bridge.log` 与新窗口桌宠上验证。

## M2 交接

目标（`docs/requirements.md` 3.2 主路径 + 6.1）：接入 Orca 插件 `agent.status.changed` 事件源，并验证它是否覆盖原生 Chat 会话。

1. 读取 `docs/requirements.md` 第 3.2、6.1 节与 `orca-cli` 技能的插件参考：`orca skills get orca-cli --reference references/plugins.md`；如需写插件，加载 `orca-plugin-authoring` 技能/参考。
2. 在仓库内创建 Orca 插件（建议 `orca-plugin/`）：`main` + `trusted-worker`，声明 `contributes.events: [{ on: "agent.status.changed" }]` 与 `agent:read` 能力；`activate(orca)` 内订阅事件并打日志/转发。
3. 桥接层增加本地回环事件入口（如 `127.0.0.1:17890` HTTP 或 spool 文件，具体自行设计），事件驱动的状态变更经同一 `OrcaBridge` 映射逻辑发往 Clawd；保留轮询兜底（事件不可用/未触发时自动工作）。
4. 启用/加载/审批插件需按 Orca 插件流程执行（用户已授权 M1–M4 直接实施）；涉及写 `~/.claude` 等配置需先确认不破坏用户现有配置。
5. 实测：当前 chat 会话及其他活动 chat 是否触发 `agent.status.changed`；把结论写回 `docs/requirements.md` 6.1 与 `docs/milestones/M2-report.md`。
6. M2 完成后按要求新开窗口进行 M3，不要把 M3/M4 工作提前做。
