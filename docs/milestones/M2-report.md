# M2 报告：Orca 插件事件源

- 状态：已完成（2026-12-17）
- 里程碑定义：`docs/requirements.md` 第 7 节 M2
- 结论：**Orca 1.4.312 原生 Chat 会话会触发 `agent.status.changed`**。事件路径已作为主路径打通，`orca agent list --json` 轮询保留为兜底与启动对账；两条路径共享去重与命名逻辑。

## 改动清单

| 文件 | 改动 |
|---|---|
| `orca-plugin/orca-plugin.json` | 新增 Orca 插件清单：`manifestVersion: 2`、`execution: "trusted-worker"`、`id: "orca-desktop-pet"`、`main: "main.mjs"`、`capabilities: [{ "kind": "agent:read" }]`、`contributes.events: [{ "on": "agent.status.changed" }]`、`engines.orca: ">=1.4.246"`（第 1–26 行） |
| `orca-plugin/main.mjs` | 新增插件 worker：`activate(orca)` 中 `orca.events.on("agent.status.changed", ...)` 打日志并 POST 到 `http://127.0.0.1:17890/event`（可用 `ORCA_DESKTOP_PET_BRIDGE_URL` 覆盖），800ms 超时、失败 fail-open；`deactivate()` 释放订阅（第 1–47 行） |
| `src/eventserver.mjs` | 新增本地回环事件入口：仅绑定 `127.0.0.1`，`POST /event`（≤32 KiB，兼容裸事件或 `{ source, event }` 包装）、`GET /health`；非法 JSON/载荷返回 400、超限 413、其它 404 |
| `src/config.mjs` | 新增 `DEFAULT_BRIDGE_PORT = 17890` 与 `resolveBridgePort()`（`ORCA_BRIDGE_PORT` 可覆盖，第 20、29–32 行） |
| `src/mapping.mjs` | `OrcaBridge` 增加事件路径：`rememberAgent()` 维护会话元数据与别名（`paneKey`/`sessionId`/`terminalId`/`orcaSessionId`）；`resolveEventKey()` 将事件映射回 `orcaSessionId`（第 60、117–133 行）；`applyEventNow()` 复用同一映射/命名/基线/去重逻辑（第 204 行起）；`enqueue()` 串行化事件与轮询，修复并发重复发送（第 82–94 行）；`superseded` 静默状态保持静默，避免轮询重复发送 |
| `src/bridge.mjs` | 启动时创建事件服务（端口占用等失败仅告警并降级为纯轮询），事件调用 `bridge.applyEvent(event)`，退出时关闭；保留 `--once` 与新增 `--no-events`（第 27、41–62 行） |
| `test/event.test.mjs` | 新增 7 个测试：事件映射与去重、事件→轮询与轮询→事件双向去重、并发重复事件串行化、基线规则、事件服务 HTTP 契约、超大请求体拒绝 |
| `docs/requirements.md` | 回填 2.1 插件事件说明、3.2 事件入口设计、6.1 验证结论 |

## 插件加载与审批记录

- `orca plugin validate orca-plugin --json` → `valid: true`，`errors: []`。
- `orca plugin inspect orca-plugin --json` → `pluginKey: "local.orca-desktop-pet"`，授权项：`trusted-worker` + `agent:read`（"Get notified when agent status changes"）+ events `agent.status.changed`。
- `orca plugin dev load orca-plugin --json` 首次返回退出码 3 `approval_required`，指纹 `ap1-3dc68fb796f280dd465751c32e4b2e6c`（用户已授权直接实施 M1–M4）；随后执行：
  `orca plugin dev load orca-plugin --json --approve ap1-3dc68fb796f280dd465751c32e4b2e6c` → `ok: true`、`pluginKey: "local.orca-desktop-pet"`。
- `orca plugin list --json` → `isDev: true`、`status: "running"`、`needsReconsent: false`。
- 未修改用户现有 Claude/Codex 配置：`~/.claude/settings.json` SHA256 仍为 `AB02B86818E55476702F60C0E5031FA3689B46DFDBA702C215B3FF1E98D5655C`；Clawd prefs 中 `claude-code` / `codex` 仍为 `enabled=false, integrationInstalled=false`，`custom-orca-01ccfe762048` 为 `enabled=true`。

## 6.1 实测证据：原生 Chat 触发 `agent.status.changed`

1. 插件日志（`orca plugin logs local.orca-desktop-pet --json`）收到真实 Chat 会话事件，载荷示例（新建 Chat 会话 `a534eaec-2e93-4638-b267-07ca5ea36044`）：
   ```json
   {"workspaceId":"daa0cc08-1589-4523-8be4-9565e4825006::<PROJECT_ROOT>","workspaceListId":"identity:wt2:local:ca6e30f1-7192-4a17-8572-ca6a78261457","paneKey":"structured-agent-session-a534eaec-2e93-4638-b267-07ca5ea36044:56605c5e-f860-48f8-a6f3-5f6869c78c5a","state":"working","receivedAt":1797520029663,"mainAgent":{"state":"working","stateStartedAt":1797520029552},"worktreeId":"daa0cc08-1589-4523-8be4-9565e4825006::<PROJECT_ROOT>"}
   ```
   done 事件：`"state":"done","mainAgent":{"state":"done","outcome":"success",...}`。
2. 桥接日志 `.runtime/bridge.log`（事件路径标记 `[event]`，无重复发送）：
   ```
   2026-12-17T15:07:07.364Z [INFO] event server listening on http://127.0.0.1:17890/event
   2026-12-17T15:07:07.855Z [INFO] sent working/UserPromptSubmit "orca-desktop-pet — 继续 orca-desktop-pet 项目的下一个里程…" [poll]
   2026-12-17T15:07:09.587Z [INFO] sent working/UserPromptSubmit "orca-desktop-pet" [event]
   2026-12-17T15:07:16.000Z [INFO] sent attention/Stop "orca-desktop-pet — 只回复 OK，不要调用任何工具。" [event]
   ```
   - 同一会话 2.5 秒后的轮询没有再次发送 `working` / `attention`（双向去重生效）。
   - 新建 Chat 时首个事件不含 `title`，先用工作区名兜底；轮询拿到标题后 done 事件使用完整任务名。
3. Clawd `session-debug.log` 出现对应 custom agent 记录：`agent=custom-orca-01ccfe762048`，`sid=...a534eaec...`，`incoming=working/UserPromptSubmit` 与 `incoming=attention/Stop`。
4. 发现的并发问题已修复：首轮测试时 Orca 对同一状态突发 3 条事件，桥接并发处理导致重复发送 2 次 `working`；`OrcaBridge.enqueue()` 串行化后复测仅发送 1 次（对应测试 `concurrent duplicate events are serialized and sent once`）。

## 验证记录

1. `npm test` → 11 pass / 0 fail（含新增 `test/event.test.mjs` 7 项）。
2. 真实端到端（Orca 1.4.312 + Clawd on Desk 1.7.0 + 常驻桥接）：
   - `GET http://127.0.0.1:17890/health` → `{"ok":true,"service":"orca-desktop-pet-bridge"}`。
   - `orca agent launch --agent claude --worktree active --surface chat --prompt "只回复 OK，不要调用任何工具。" --json` 触发真实 Chat working→done，桥接日志按 `[event]` 发送 `working/UserPromptSubmit` 与 `attention/Stop`，Clawd 日志确认收到。
   - 常驻桥接已用新代码重启：pid `28908`（`.runtime/bridge.pid`），日志 `.runtime/bridge.log`，事件端口 `127.0.0.1:17890`。
3. 插件状态：`local.orca-desktop-pet` 为 `running` 的开发插件；`orca plugin logs` 中无转发失败（桥接重启后）。
4. 未验证部分：
   - 终端 Agent（`surface: terminal`）会话的事件未实测（当前 Orca 会话均为 chat；按官方文档终端 Agent 同样支持该事件）。
   - 真实场景下 `blocked` / `waiting` / `failure` / `interruption` / `superseded` 事件未在 Chat 中逐一触发（映射逻辑沿用 M1 单测覆盖）。
   - Orca 重启后开发插件的自动恢复未单独实测（`plugin list` 显示已持久化到开发插件列表且 `needsReconsent: false`）。
   - 本轮未重新截图验证桌宠气泡（M1 已验证 `bubble_text` 展示；本轮通过 Clawd `session-debug.log` 确认状态与事件到达）。

## 运行状态（交给 M3）

- Orca 插件：`local.orca-desktop-pet`（开发目录 `orca-plugin/`，已审批，`running`）。
- 桥接守护进程：pid `28908`，`.runtime/bridge.log`，事件入口 `http://127.0.0.1:17890/event`；启动命令同 M1（`node src/bridge.mjs`，后台重定向到 `.runtime/bridge.log`）。
- Clawd on Desk：运行中，主题 `clawd`，custom agent `custom-orca-01ccfe762048`。
- 测试产生的临时 Chat 会话（`220ab381-...`、`a534eaec-...`）已在 Orca 中处于 done 状态，不影响后续。
- M3 交接：已通过 `orca agent launch --agent claude --worktree active --surface chat --prompt ... --focus --json` 新开 Chat 会话 `6b76c2bf-242b-44e2-a965-8aa0237b7d1c`（working，标题 `继续 orca-desktop-pet 项目的下一个里程碑…`），prompt 要求先读 requirements.md、M1-report.md、M2-report.md。
