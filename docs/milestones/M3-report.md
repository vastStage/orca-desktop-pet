# M3 报告：全状态与健壮性

- 状态：已完成（2026-12-17）
- 里程碑定义：`docs/requirements.md` 第 7 节 M3
- 结论：完成 / 失败 / 取消 / 中断 / blocked / waiting / 会话关闭 / 再次开始 全部映射通过；重复事件、事件/轮询双路径去重一致；Clawd 未启动与重启后自动恢复并补发离线期间失败的提醒；Orca 插件 worker 重启与 CLI 故障恢复可用；日志含可读错误与重试/恢复次数。

## 改动清单

| 文件 | 改动 |
|---|---|
| `src/mapping.mjs` | 去重键升级为 `state/event/bubbleSuffix` 签名（`mappedSignature`，第 45–50 行），保证 `blocked→waiting`、`failure→cancellation` 等 Clawd 动画相同但气泡不同的提醒不被误吞；新增 `resyncAfterClawdRestart()`（第 99–110 行）仅重发活跃（`working`/`notification`）会话、保留已完成记录避免重放旧完成提醒；修复 `superseded` 静默事件发送失败仍被记为已处理的问题（第 216–221、288–291 行，仅 `res.ok` 才更新 `tracked`）；发送失败日志按会话去重限频（默认 30s）并累计尝试次数、恢复时输出 `recovered after N failed attempt(s)`（第 68、316–345 行） |
| `src/bridge.mjs` | 抽出可测试的 `createBridgeRuntime()`（第 29–116 行）：每次轮询/事件前调用 `checkRuntimeChange()` 比较 `runtime.json` 的 `port:ownerPid`（第 52–68 行），检测到 Clawd 重启记录 `Clawd runtime changed (...); resyncing active sessions` 并调用 `bridge.resyncAfterClawdRestart()`；`pollOnce()` 保留 Orca CLI 错误去重与 `Orca CLI reachable again` 恢复日志（第 70–87 行）；事件入口、事件服务失败降级为纯轮询、`--once` / `--no-events` 行为保持不变；`main()` 增加入口判定便于导入测试（第 154–158 行） |
| `src/clawd.mjs` | `readClawdRuntime()` 返回 `ownerPid` 并给出可读错误（含路径/非法 JSON/app 不符/非法端口，第 11–47 行）；新增 `readClawdRuntimeIdentity()` 生成 `port:ownerPid`（第 49–58 行）；新增 `describeClawdHttpFailure()` 把 204/400/403/413/415 转成可读提示（如 204 提示 custom agent 未启用或未注册，第 60–70 行）；`postClawdState()` 使用该描述（第 116 行） |
| `test/m3.test.mjs` | 新增 12 个 M3 测试（全状态矩阵、轮询全生命周期、superseded 静默与重试、事件/轮询逐状态一致与交叉去重、done→working 再次开始、失败重试日志、Clawd 重启重同步、Clawd 离线失败恢复、Orca CLI 故障恢复、事件端口失败降级、runtime 解析与可读 HTTP 错误/16KiB 限制） |
| `docs/milestones/M3-report.md` | 本报告 |

未改动：`orca-plugin/`、`patches/`（Clawd 补丁与气泡队列策略沿用 M1/M2：6s 顺序展示、队列上限 5）、Clawd 配置模板与用户 Claude/Codex 配置。

## 回读证据

- `src/mapping.mjs:45-50`：`mappedSignature()` 使用 `${mapped.state}|${mapped.event}|${mapped.bubbleSuffix || ""}`。
- `src/mapping.mjs:103-110`：`resyncAfterClawdRestart()` 仅删除 `state === "working" || state === "notification"` 的 `tracked` 条目。
- `src/mapping.mjs:218`、`src/mapping.mjs:289`：`if (action.res && action.res.ok)` 后才提交静默状态。
- `src/mapping.mjs:328`、`src/mapping.mjs:343`：成功恢复与失败重试日志格式。
- `src/bridge.mjs:57`：`Clawd runtime detected: ...`；`src/bridge.mjs:63`：`Clawd runtime changed ...; resyncing active sessions`；`src/bridge.mjs:66`：`await bridge.resyncAfterClawdRestart()`。
- `src/clawd.mjs:49-58`：`readClawdRuntimeIdentity()`；`src/clawd.mjs:60-70`：`describeClawdHttpFailure()`（含 204 提示）。
- `test/m3.test.mjs:116,164,258,276,359,375,411,456,538,586,632,662`：12 个 M3 测试位置。

## 验证记录

### 1. 自动化测试

- 命令：`npm test`（项目根目录，PowerShell）
- 结果：`tests 23 / pass 23 / fail 0`（11 个 M1/M2 既有测试 + 12 个 M3 测试）。
- 覆盖点：全 state/outcome 映射与气泡文案；轮询路径 working→done/success→working→failure→working→blocked→waiting→cancellation→working→interruption→SessionEnd；superseded 静默且发送失败会重试；事件路径与轮询路径对每个状态生成相同 `state/event/session_title/cwd/bubble_text` 且双向去重；并发重复事件串行化；Clawd 重启仅重发活跃会话；Clawd 离线期间失败的完成提醒在恢复后发送一次；Orca CLI 故障日志去重与恢复；事件端口被占用降级；runtime 校验与 204/400/413/16KiB 限制。

### 2. 真实 Orca 事件路径（Orca 插件 → 桥接 → 真实 Clawd）

- 启动真实 Chat：`orca agent launch --agent claude --worktree active --surface chat --prompt "只回复 OK，不要调用任何工具。" --json`（session `45e01b1c-f5a2-4201-9954-689443e0b994`）。
- `.runtime/bridge.log`：
  - `2026-12-17T15:20:03.980Z [INFO] sent working/UserPromptSubmit "orca-desktop-pet" [event]`
  - `2026-12-17T15:20:09.880Z [INFO] sent attention/Stop "orca-desktop-pet — 只回复 OK，不要调用任何工具。" [event]`
- Clawd 无障碍树（`orca computer get-app-state --app pid:33900`）：
  - `状态 pet-bubble-toast` → `文本 orca-desktop-pet — 只回复 OK，不要调用任何工具。 已完成`
- 截图：`%TEMP%\orca-computer-use\ef8bad24-63f1-4e63-a366-0f5404e9f202-screenshot.png`（白底气泡显示"已完成"）。
- Clawd `session-debug.log`：`incoming=working/UserPromptSubmit` → `incoming=attention/Stop`。

### 3. 真实轮询兜底路径（`--no-events`，真实 Orca CLI）

- 临时捕获服务 + 独立桥接进程（`--no-events`、`ORCA_BRIDGE_POLL_MS=800`、临时 `CLAWD_RUNTIME_PATH`，不触碰真实 Clawd），脚本 `%TEMP%/orca-m3-accept/poll-accept.mjs`。
- 真实 Chat session `a3a6f037-f81c-4b6d-a33c-8a26f7e9b09b` 捕获到两次 POST：
  1. `state=working, event=UserPromptSubmit, session_title="orca-desktop-pet — 只回复 OK，不要调用任何工具。", cwd="<PROJECT_ROOT>"`
  2. `state=attention, event=Stop, bubble_text="orca-desktop-pet — 只回复 OK，不要调用任何工具。 已完成"`（`session_title`/`cwd` 与事件路径一致）
- 与事件路径载荷字段一致，验证两条路径共用归一化/命名/映射。

### 4. 逐状态真实桌宠验收（真实桥接事件入口 + 真实 Clawd）

- 为隔离轮询清理、保持同一合成会话连续状态，使用临时验收桥（端口 `17891`、`ORCA_BRIDGE_POLL_MS=600000`），结束后已停止；浏览器/桌宠操作均通过 `orca computer get-app-state` 读取无障碍树与截图。
- 合成会话：`session_id=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa`，标题 `M3验收任务`（实际任务名 `Orca 任务 — M3验收任务`），事件投递到 `http://127.0.0.1:17891/event`。
- `.runtime/m3-accept-bridge.log` 发送记录（按时间顺序）与 Clawd 结果：

| 场景 | 发送日志（state/event + 源码） | Clawd 无障碍树气泡文案 | 截图文件（同目录 `.runtime/m3-states/*.json` 保存完整树） |
|---|---|---|---|
| working | `working/UserPromptSubmit "Orca 任务 — M3验收任务" [event]` | 无气泡 | `29269624-...-screenshot.png`（HUD 状态 `工作中`） |
| 重复 working | 日志无新增 | 无重复提醒 | — |
| done/success | `attention/Stop ... [event]` | `Orca 任务 — M3验收任务 已完成` | `8578b29d-...-screenshot.png`（庆祝闪光动画） |
| 重复 done/success | 日志无新增 | 无重复提醒 | — |
| done→再次开始 working | `working/UserPromptSubmit ... [event]` | 无气泡，HUD 回到 `工作中` | `2c39c1cc-...-screenshot.png` |
| done/failure | `error/PostToolUseFailure ... [event]` | `Orca 任务 — M3验收任务 失败` | `336d16b5-...-screenshot.png`（ERROR + X 眼动画） |
| done/cancellation | `error/Notification ... [event]` | `Orca 任务 — M3验收任务 已取消` | `d9ead6ef-...-screenshot.png` |
| done/interruption | `error/Notification ... [event]` | `Orca 任务 — M3验收任务 已中断` | `3bf803ae-...-screenshot.png` |
| blocked | `notification/Notification ... [event]` | `Orca 任务 — M3验收任务 等待你确认` | `1ee95538-...-screenshot.png`（等待动画，HUD `等待中`） |
| waiting | `notification/Notification ... [event]` | `Orca 任务 — M3验收任务 等待你输入` | `7e2c3b88-...-screenshot.png` |
| done/superseded | `idle/SessionEnd ... [event]`（无气泡） | 无气泡，HUD 会话卡片移除 | `ad30894c-...-screenshot.png` |
| 会话关闭（主桥 + 真实轮询） | `working/UserPromptSubmit "Orca 任务 — M3验收-关闭" [event]` → 2.5s 后 `idle/SessionEnd "Orca 任务 — M3验收-关闭" [poll]` | 关闭前 HUD 有行且 `工作中`；关闭后 `Orca 任务 — M3…` 行消失 | `dd0327fc-...` / `831724bd-...`（HUD 行消失） |

- Clawd `session-debug.log` 对应记录（23:23:55–23:24:46）逐项确认 `incoming=working/UserPromptSubmit`、`attention/Stop`、`error/PostToolUseFailure`、`error/Notification`、`notification/Notification`、`idle/SessionEnd` 与 `session-end delete`。
- 截图人工查看确认：完成（闪光）、失败（ERROR / X 眼）与等待（普通表情）动画可区分；失败/取消/中断均走 `error` 动画并靠气泡文案区分。
- 说明：`superseded` 与 `cancellation`/`interruption` 的取消/中断气泡通过真实 `/event` 合成载荷验证（映射逻辑同源）；真实 Orca Chat 未自然产生这些原生状态。

### 5. Clawd 未启动 / 重启恢复

1. 第一轮离线窗口：
   - 停止 Clawd（pid `33900`），保持桥接运行（`GET /health` 仍返回 `{"ok":true,...}`）。
   - 启动真实 Chat `d7434a69-3382-4483-ac56-646e77edf034`（prompt `只回复 OK，不要调用任何工具。`）在离线期间完成。
   - `.runtime/bridge.log` 记录可读失败与重试次数：`send-failed ... attempt=11 -> connect ECONNREFUSED 127.0.0.1:23333` 等。
   - 重启 Clawd（新 `ownerPid=28164`），桥接日志：
     - `Clawd runtime changed (23333:33900 -> 23333:28164); resyncing active sessions`
     - `sent attention/Stop "orca-desktop-pet — 只回复 OK，不要调用任何工具。" [poll] (recovered after 18 failed attempt(s))`
   - Clawd 调试日志确认 `incoming=attention/Stop` 到达。
2. 第二轮带界面气泡捕获：
   - 停止 Clawd（pid `28164`），启动 Chat `e8410cb3-7694-47b8-9100-55c930e98e9f`（prompt `M3重启恢复验证：只回复 OK，不要调用任何工具。`），完成于离线期间；桥接记录 `send-failed ... attempt=11`。
   - 启动 Clawd（新 `ownerPid=31532`），桥接日志：
     - `Clawd runtime changed (23333:28164 -> 23333:31532); resyncing active sessions`
     - `sent working/UserPromptSubmit "orca-desktop-pet — 继续 orca-desktop-pet 项目的下一个里程…" [poll]`（活跃会话重新出现）
     - `sent attention/Stop "orca-desktop-pet — M3重启恢复验证：只回复 OK，不要调用任何工具。" [poll] (recovered after 11 failed attempt(s))`
   - Clawd 无障碍树：`状态 pet-bubble-toast` → `文本 orca-desktop-pet — M3重启恢复验证：只回复 OK，不要调用任何工具。 已完成`
   - 截图：`%TEMP%\orca-computer-use\06ab3591-d089-4cce-9189-907ae1c4f300-screenshot.png`；完整树 `.runtime/m3-states/13-restart-recovery-bubble.json`。
3. 已确认 Clawd 重启不改变用户配置：`~/.clawd/runtime.json` `app=clawd-on-desk`、端口 `23333`；`%APPDATA%\clawd-on-desk\clawd-prefs.json` 中 `custom-orca-01ccfe762048.enabled=true`，`claude-code` / `codex` 仍为 `enabled=false, integrationInstalled=false`；`~/.claude/settings.json` SHA256 仍为 `AB02B86818E55476702F60C0E5031FA3689B46DFDBA702C215B3FF1E98D5655C`。

### 6. Orca 插件 worker 重启与 CLI 故障恢复

- `orca plugin restart local.orca-desktop-pet --json` → `ok: true`，返回的插件 `status: idle`（等待下一次事件重新拉起 worker）；随后启动真实 Chat `d89b43bf-edf3-48b9-9bb5-0edb546b89ed`（prompt `M3插件重启后事件验证：只回复 OK，不要调用任何工具。`），桥接仍收到真实插件事件：
  - `sent working/UserPromptSubmit "orca-desktop-pet" [event]`
  - `sent attention/Stop "orca-desktop-pet — M3插件重启后事件验证：只回复 OK，不要调用任何工具。" [event]`
- `orca plugin list --json` 复查：`pluginKey=local.orca-desktop-pet, status=running, isDev=true, needsReconsent=false`。
- Orca CLI 不可用→恢复的控制流由测试覆盖（`M3 Orca CLI outage and recovery`）：相同错误只记一次 `poll failed`，期间事件路径继续工作，CLI 恢复后轮询继续对账并记录 `Orca CLI reachable again`；事件端口占用降级纯轮询由 `M3 event server failure falls back to polling only` 覆盖。

## 未验证 / 已知限制

- **真实 Orca 桌面应用完整重启未执行**：当前 M3 会话本身是 Orca Chat 会话（`6b76c2bf-242b-44e2-a965-8aa0237b7d1c`），重启 Orca 会中断本会话。已用替代证据覆盖恢复逻辑：Dev 插件 `isDev=true` 且 `needsReconsent=false`（已持久化、审批不丢）、`orca plugin restart` 后事件路径恢复、Orca CLI 故障/恢复单测、桥接轮询兜底持续运行。完整重启 Orca 的实测建议在独立窗口/非本会话时补做。
- 真实 Orca Chat 不自然产生 `blocked` / `waiting` / `failure` / `cancellation` / `interruption` / `superseded` 状态；这些通过真实插件事件格式经回环 `/event` 注入真实桥接与真实 Clawd 验证，事件载荷来自 Orca 插件字段契约。终端 Agent（`surface: terminal`）事件路径仍未实测（延续 M2，当前会话均为 chat）。
- Clawd 重启后只会重新同步活跃会话（working/notification）；已完成会话不重放提醒且不恢复其旧的完成卡片（避免重启后刷屏，符合启动基线规则）。
- Clawd 上游完整测试套件未运行；本轮验证为本仓库 23 项单测 + 真实 Orca/Clawd 端到端 + 无障碍树/截图/日志核对。
- 验收用的合成会话事件与临时验收桥（端口 17891）已清理/停止；`.runtime/m3-states/` 与 `.runtime/m3-accept-bridge.log` 保留为证据（`.runtime/` 被 `.gitignore` 忽略）。

## 当前运行状态（交给 M4）

- 常驻桥接：pid `16248`（`.runtime/bridge.pid`），日志 `.runtime/bridge.log`，事件入口 `http://127.0.0.1:17890/event`，`GET /health` 正常；已加载 M3 代码。
- Clawd on Desk：运行中，`ownerPid=31532`（`.runtime/clawd.pid`），主题 `clawd`，custom agent `custom-orca-01ccfe762048`；通过 Clawd 项目目录 `node launch.js` 启动（日志 `.runtime/clawd.log` / `.runtime/clawd.err.log`）。
- Orca 插件：`local.orca-desktop-pet`（`orca-plugin/`），`isDev=true`、`status=running`、`needsReconsent=false`。
- 临时验收桥 pid `38864` 已停止，端口 `17891` 空闲；M2 旧日志保留在 `.runtime/bridge.m2.log`。

## M4 交接

- 已于 2026-12-17 通过 `orca agent launch --agent claude --worktree active --surface chat --prompt <M4 交接 prompt> --focus --json` 启动新会话：`68aa18bf-2e54-48bc-8c67-21b8010d4718`（prompt 已要求先读 requirements.md 与 M1/M2/M3 报告）。

新窗口接手 M4 前必须先读：
1. `docs/requirements.md`（重点 3.3、3.4、4 FR-5/FR-6、6.2、6.3、7 节 M4 与整体验收清单）
2. `docs/milestones/M1-report.md`
3. `docs/milestones/M2-report.md`
4. `docs/milestones/M3-report.md`（本文件）

M4 范围（只做 M4，不要回改 M3 行为或重新启用 claude-code/codex hooks）：点击跳转验证与实现（终端 Agent 复用 Clawd 既有 Orca 聚焦；Chat 至少通过 `orca worktree activate` 跳到对应工作区并记录降级）、任务命名按 3.3 复核、Demo 走查与使用说明文档（安装、注册、启动顺序、已知限制）、写 `docs/milestones/M4-report.md`。
