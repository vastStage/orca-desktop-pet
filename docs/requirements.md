# Orca 桌宠需求文档

- 项目：orca-desktop-pet（Orca 任务状态桌面宠物）
- 状态：需求已对齐，待实现
- 日期：2026-12-17
- 适用环境：Windows 11 本机、Orca 1.4.312、Clawd on Desk 1.7.0

## 1. 背景与目标

### 1.1 背景

使用 Orca 同时跑多个编码 Agent 任务时，需要频繁切回 Orca 查看哪个任务跑完、哪个失败、哪个卡在等待确认。希望桌面上常驻一只桌宠，用动作和气泡主动提醒任务状态，并能一键回到对应的 Orca 任务。

### 1.2 目标

1. 任务完成时，桌宠播放完成动作并弹出气泡，显示"哪个任务完成了"。
2. 任务失败 / 中断、等待确认 / 输入时，用不同状态提醒。
3. 桌宠实时反映当前正在工作的会话数量，点开可看会话列表。
4. 点击桌宠 / 气泡可跳转到对应的 Orca 任务。
5. 复用成熟的开源桌宠项目（Clawd on Desk），只编写薄的 Orca 适配层，不重复造桌宠动画与主题系统。

### 1.3 非目标（一期不做）

- 不做提示音提醒（不改动桌宠既有音效设置）。
- 不做独立的待办提醒列表 / 已读确认（沿用桌宠自带的状态展示）。
- 不覆盖远程 / 配对 Orca 主机及 WSL / SSH 工作区，仅本机全部工作区。
- 不开发 Orca 专属角色美术（需要时通过自定义主题实现）。
- 不改造桌宠的权限审批能力（Orca 的确认仍在 Orca 内完成）。

## 2. 调研结论与选型依据

### 2.1 Orca 侧可用能力（已实测）

本机运行 Orca 1.4.312（`orca status --json` 返回 `app.running: true`、`appVersion: "1.4.312"`），CLI 可执行文件由 `ORCA_CLI_COMMAND` 指定。

1. **CLI 状态查询（已验证）**
   - `orca agent list --json` 返回每个会话的：`orcaSessionId`、`kind`（chat / terminal）、`agent`、`state`、`worktreeId`、`workspace`、`repo`、`title`、`lastAssistantMessage`、`updatedAt`。
   - 实测当前 15 个会话全部为 chat，状态分布为 `working` 3 个、`done` 12 个；`state` 可直接用于轮询兜底。
   - `orca worktree ps --json` 粒度更细：`agents[]` 含 `state`、`prompt`、`worktreeId`、`paneKey`、`toolName`、`children`、`mainAgent.state`、`stateStartedAt`、`sidebarStatus`，并提供 `--agent-wait`。
2. **插件事件（文档已确认；2026-12-17 实测覆盖原生 Chat 会话，见 6.1）**
   - Orca 插件宿主 API 自 1.4.160 起提供 `agent.status.changed` 事件，插件 worker 通过 `orca.events.on('agent.status.changed', handler)` 订阅，要求在插件清单声明 `contributes.events: [{ on: "agent.status.changed" }]`、`main`、`trusted-worker` 执行模式及 `agent:read` 能力。
   - 事件载荷字段：`workspaceId: string | null`、`paneKey`、`terminalId?`、`title?`、`state: "working" | "blocked" | "waiting" | "done"`、`receivedAt`、`mainAgent?: { state, outcome?: "success" | "failure" | "cancellation" | "superseded" | "interruption" | "unconfirmed", stateStartedAt }`、`sessionId?`、`workspaceListId?`。实测 Chat 事件还携带 `worktreeId`；`sessionId` 为 Agent 底层会话 ID（非 `orcaSessionId`），`paneKey` 形如 `structured-agent-session-<orcaSessionId>:<uuid>`。
   - `blocked` 与 `waiting` 均表示 Agent 需要人介入，具体出现哪一个取决于 Agent 类型。
   - 官方文档对该事件的描述是 "An agent in a terminal pane changed status"；实测 Orca 1.4.312 原生 Chat 会话同样触发（见 6.1 与 `docs/milestones/M2-report.md`）。
3. 参考来源：
   - `https://github.com/stablyai/orca/blob/main/docs/reference/plugin-host-api.md`
   - `https://github.com/stablyai/orca/blob/main/src/cli/skills/guides/orca-plugin-authoring/references/events.md`

### 2.2 桌宠项目对比

| 项目 | 栈 / 许可 | 现成能力 | 适配 Orca 的工作量 |
|---|---|---|---|
| `rullerzhou-afk/clawd-on-desk`（约 6.9k★，v1.7.0，活跃维护） | Electron + JavaScript / AGPL-3.0（美术素材不随 AGPL 授权） / Windows x64+ARM64、macOS、Linux | 12 种 Agent 状态动画、多会话并排与 Dashboard、HUD、权限气泡、主题系统（内置 Clawd / 三花猫 / 云宝，支持自定义主题与 Live2Pet）、中文界面；**自带 custom HTTP agent 接口**（`POST http://127.0.0.1:<port>/state`）；源码已含 Orca 终端聚焦支持（`ORCA_PANE_KEY` + `orca terminal switch`） | 小：安装发行版 + 注册 custom agent + 编写 Orca → HTTP 的薄桥接层 |
| `OpenPetsHQ/openpets`（约 1.4k★） | Electron + TypeScript / MIT | 插件 SDK v3（宠物动画、气泡、提示、音频、定时、`net` 等）、Windows 安装包 | 中：需自行写插件对接 Orca，缺少现成的编码 Agent 状态展示层 |
| `ayangweb/BongoCat`（约 25k★） | Tauri + Rust | 键鼠互动类桌宠，不是任务状态展示 | 不适合作为状态提醒底座 |
| 极简 Electron 桌宠（如 `kokoronoka/desktopPet`） | Electron | 透明置顶窗口、托盘、拖拽、自动走动 | 大：动画、多会话、主题、跳转全部自研 |

### 2.3 选型结论

采用 **Clawd on Desk 作为底座** + **自研 Orca 薄适配器**：

- 任务提醒所需的多会话状态、完成/出错/通知动画、气泡文字、列表 Dashboard 均为现成能力。
- 优先使用 Orca 插件事件（低延迟、无轮询），以 `orca agent list --json` 轮询作为兜底，覆盖 Chat 会话或事件未触发的情况。
- 许可提示：Clawd on Desk 源码为 AGPL-3.0，个人自用不受影响；若对外分发改造版本需履行 AGPL 义务。内置角色美术不随 AGPL 授权，如需 Orca 专属形象应自建主题。

### 2.4 Clawd on Desk custom HTTP agent 契约（来自官方文档）

- 运行时端口：Clawd 运行时写入 `~/.clawd/runtime.json`（Windows 为 `%USERPROFILE%\.clawd\runtime.json`），形如 `{"app": "clawd-on-desk", "port": 23334}`。每次发送前重新读取，校验 `app === "clawd-on-desk"` 与端口范围，不得硬编码端口。
- 请求：`POST http://127.0.0.1:<port>/state`，头部 `Content-Type: application/json`，仅回环地址，不带 `Origin`，请求体 ≤ 16 KiB。
- 必填字段：`agent_id`（在 Clawd 设置 → AI Coding Tools 中注册 custom agent 后获得）、`session_id`（稳定会话 ID）、`state`、`event`。
- 可选字段：`cwd`、`session_title`、`tool_name`、`source_pid` 等；文档要求不要发送密钥、完整提示词或任意工具输入。
- 可用的 `state`：`idle`、`thinking`、`working`、`juggling`、`error`、`attention`、`notification`（`executing` 为保留值，不能直接请求）。当前主题必须提供对应状态（否则返回 400）。
- 响应：200 成功；204 表示 custom agent 被禁用或未注册；400/403/415/413 表示请求或状态非法。连接失败时发送方应 fail-open。
- 注册方式：Settings → AI Coding Tools 添加扫描路径、扫描、对候选执行 Register。
- 参考来源：
  - `https://github.com/rullerzhou-afk/clawd-on-desk/blob/main/docs/guides/custom-agent-http.md`
  - `https://github.com/rullerzhou-afk/clawd-on-desk/blob/main/docs/guides/known-limitations.md`

## 3. 总体方案与架构

### 3.1 组件

```
Orca（本机 1.4.312）
  ├─ 主事件源：Orca 插件 worker 订阅 agent.status.changed
  └─ 兜底事件源：轮询 `orca agent list --json`
            │
            ▼
Orca 适配器（薄桥接层）
  - 状态归一化 + 任务命名 + 去重（按 orcaSessionId）
  - 读取 %USERPROFILE%\.clawd\runtime.json 获取端口
  - POST http://127.0.0.1:<port>/state
            │
            ▼
Clawd on Desk（透明置顶桌宠）
  - 动画、气泡文字、HUD / Dashboard、点击聚焦
```

### 3.2 事件源策略

- **主路径（优先）**：Orca 插件位于仓库 `orca-plugin/`（`main` + `trusted-worker`，声明 `contributes.events: [{ on: "agent.status.changed" }]` 与 `agent:read` 能力），`activate(orca)` 订阅事件后 POST 到桥接层的本地回环入口 `http://127.0.0.1:17890/event`（端口可用环境变量 `ORCA_BRIDGE_PORT` 调整，插件侧可用 `ORCA_DESKTOP_PET_BRIDGE_URL` 覆盖）。桥接层收到事件后按 `paneKey` / 别名映射到 `orcaSessionId`，复用同一 `OrcaBridge` 归一化与去重逻辑发往 Clawd；事件与轮询调用串行化，避免并发重复发送。插件需要用户在 Orca 中批准加载（`orca plugin dev load orca-plugin --approve <fingerprint>`）。
- **兜底路径**：桥接程序定时（默认 2.5 秒，单次执行不重叠）调用 `orca agent list --json`，对比上一次快照推导状态变化。适用于：
  - 插件未安装 / 被禁用 / 事件漏发；
  - 桥接进程重启后的事件对账；
  - 启动时的全量对账。
- 两条路径共享同一份状态归一化、命名、会话别名与去重逻辑（同一 `orcaSessionId` 的同一 Clawd 状态不重复发送，无论先由事件还是轮询看到）。

### 3.3 会话标识与任务命名

- `session_id`：使用 Orca 的 `orcaSessionId`（chat 与 terminal agent 均有；终端 agent 首次上报前可能没有，可退化为 `paneKey` 或 `terminal handle`）。同一会话在整个生命周期内保持不变。
- `cwd`：对应工作区路径（`worktree ps` 的 `path`，或 `agent list` 的 `worktreeId` 后半段）。
- `session_title`（气泡 / 列表展示名）按以下优先级生成：
  1. 工作区显示名：`worktree.ps` 的 `displayName`（用户重命名过则优先）；
  2. 仓库名 + 分支：`repo` + `/` + 分支名；
  3. 会话标题截断：`agent list` 的 `title` 截断到约 24–30 个字符；
  4. 最终格式示例：`dictionary 整理 — 检查多余文件与文档…`（主标题 + 附会话标题截断）。
- 气泡文案：`<任务名> 已完成` / `<任务名> 失败` / `<任务名> 已中断` / `<任务名> 等待你确认`。

### 3.4 状态映射

| Orca 信号 | Clawd `state` | Clawd `event` | 气泡 / 表现 |
|---|---|---|---|
| 首次出现且 `working` | `working` | `UserPromptSubmit` / `PreToolUse` | 工作进行中样式 |
| `done` 且 `mainAgent.outcome` 为 `success`、`unconfirmed` 或缺失 | `attention` | `Stop` | 完成动画（庆祝）+ `<任务名> 已完成` |
| `done` 且 `outcome === "failure"` | `error` | `PostToolUseFailure` | 出错动画 + `<任务名> 失败` |
| `done` 且 `outcome` 为 `cancellation` / `interruption` | `error` | `Notification`（或 `PostToolUseFailure`） | 出错/中断动画 + `<任务名> 已取消 / 已中断` |
| `done` 且 `outcome === "superseded"` | 不提醒（可静默移到 `idle` 或更新标题） | — | 不弹强提醒，避免打扰 |
| `blocked` | `notification` | `Notification` | 提示动画 + `<任务名> 等待你确认` |
| `waiting` | `notification` | `Notification` | 提示动画 + `<任务名> 等待你输入` |
| 会话从列表消失 / 关闭 | `idle` | `SessionEnd` | 移除该会话卡片 |
| 会话从 `done` 再次进入 `working` | `working` | `UserPromptSubmit` | 重新进入工作进行中 |

说明：Clawd 的 custom agent 为状态型集成（state-only），不参与审批；`blocked` / `waiting` 只提醒，用户仍需回到 Orca 处理。当前主题需支持上述 `state`，否则请求会被拒绝（见 6.6）。

### 3.5 启动与恢复

- 启动时先拉取 `orca agent list --json` 做一次全量对账：进行中的会话以 `working` 发送；已结束的旧会话不补发完成提醒。
- 运行中按事件 / 轮询增量发送；连续失败时记录日志并按下一事件重试。
- Clawd 未运行时适配器保持运行，下次事件重新读取 `runtime.json` 并尝试发送。

## 4. 功能需求

| 编号 | 需求 | 说明 | 优先级 |
|---|---|---|---|
| FR-1 | 任务完成提醒 | Agent 从工作转为 `done`（成功/未确认）时，桌宠播放完成动作并显示气泡，包含生成后的任务名 | P0 |
| FR-2 | 失败 / 中断提醒 | `failure` 显示失败提醒；`cancellation` / `interruption` 显示中断提醒；与完成状态动画区分 | P0 |
| FR-3 | 等待确认 / 输入提醒 | `blocked` / `waiting` 时提示需要用户处理，不改变 Orca 内审批流程 | P0 |
| FR-4 | 进行中会话展示 | 桌宠实时显示当前工作会话（数量/状态）；通过桌宠 HUD / Dashboard 可查看全部活跃会话列表 | P0 |
| FR-5 | 点击跳转 | 点击桌宠或会话卡片跳转到 Orca 对应任务：终端 Agent 复用 Clawd 既有 Orca 聚焦（`ORCA_PANE_KEY` + `orca terminal switch`）；Chat 会话跳转方式待验证（候选：`orca worktree activate --worktree <selector>` 打开对应工作区） | P1 |
| FR-6 | 任务命名 | 按 3.3 规则生成展示名：工作区显示名 / 仓库 + 分支为主，附会话标题截断 | P0 |
| FR-7 | 覆盖范围 | 监控本机全部 Orca 工作区（chat 与 terminal 会话均覆盖），不区分仓库白名单 | P0 |
| FR-8 | 去重与防抖 | 同一会话重复事件不重复弹提醒；短时间内多任务完成按顺序排队展示或合并，不刷屏（策略实现阶段确定） | P0 |
| FR-9 | 静默与免打扰 | 不额外触发提示音；若需临时暂停提醒，使用 Clawd 现有 Do Not Disturb / 暂停能力（具体入口实现阶段确认） | P2 |

## 5. 非功能需求

| 编号 | 需求 |
|---|---|
| NFR-1 | 纯本机通信：所有 HTTP 仅发往 `127.0.0.1`，不访问外网；不向桌宠发送密钥、完整提示词、工具输入或文件内容，仅发送会话元数据（ID、状态、标题、路径） |
| NFR-2 | 失败不阻塞：Clawd 未启动、`runtime.json` 缺失或为非法端口、HTTP 报错时，适配器记录日志并继续运行，绝不影响 Orca 正常使用 |
| NFR-3 | 延迟：事件路径从 Orca 状态变更到桌宠响应 ≤ 1 秒级；轮询路径 ≤ 1 个轮询周期（2–3 秒） |
| NFR-4 | 低开销：轮询单次仅一次 CLI 调用，不重叠执行；空闲时 CPU 占用可忽略 |
| NFR-5 | 幂等与健壮：Clawd 重启后端口变化可自动发现；Orca 重启后可重新对账；未知 / 失效 `agent_id` 时给出可读错误提示 |
| NFR-6 | 协议约束：POST 请求体 ≤ 16 KiB、`Content-Type: application/json`、不带 `Origin`，每次发送前校验 `runtime.json` 的 `app` 字段 |
| NFR-7 | 平台范围：一期仅在 Windows 11 本机验证；Orca 需支持插件事件（≥ 1.4.160）或 CLI 轮询（当前 1.4.312 已验证）；桌面端使用 Clawd on Desk 1.7.0 |
| NFR-8 | 可维护性：适配层与桌宠解耦，映射规则集中在单个模块，便于后续改接 OpenPets 或自研桌宠 |

## 6. 关键风险与待验证项

| 编号 | 风险 / 待验证 | 影响 | 验证 / 应对 |
|---|---|---|---|
| 6.1 | **插件 `agent.status.changed` 是否对原生 Chat 会话触发**（文档描述仅提到 terminal pane） | 若否，主事件源对 Chat 无效 | **已验证（2026-12-17，Orca 1.4.312）**：原生 Chat 会话会触发 `agent.status.changed`，载荷含 `paneKey`（`structured-agent-session-<orcaSessionId>:<uuid>`）、`sessionId`（底层会话 ID）、`worktreeId`、`state`、`mainAgent.outcome`，实测 working→done(success) 事件驱动链路已打通（`orca plugin logs local.orca-desktop-pet` 与 `.runtime/bridge.log` 的 `[event]` 记录，详见 `docs/milestones/M2-report.md`）。**结论：事件为主路径，2.5 秒轮询保留为兜底与对账。** |
| 6.2 | **Chat 会话的点击跳转方式**：CLI 已见 `orca worktree activate`、`orca terminal switch`、`orca agent show`，未见直接聚焦某个 chat 会话的命令 | FR-5 对 Chat 会话只能跳到工作区而非精确会话 | **已验证并实现（2026-12-17，Orca 1.4.312 + Clawd 1.7.0 本地补丁）**：Clawd 本地补丁接受 custom agent 的 `orca_worktree_id`，点击时执行 `orca worktree activate --worktree id:<worktreeId>` 跳到对应工作区（降级：不切换到具体 Chat 标签）；实时默认 Chat 会话点击后 `focus-debug.log` 记录 `branch=orca-worktree reason=orca-worktree-activated`（见 `docs/milestones/M4-report.md`）。folder 工作区 CLI 不支持 activate，保持不可聚焦 |
| 6.3 | **custom HTTP agent 是否支持点击聚焦**：Clawd 的聚焦逻辑依赖 hook / 进程元数据，custom agent 仅上报状态字段，可能无法定位 Orca 窗口 | FR-5 可能需要 fork 改造 Clawd | **已验证（2026-12-17）**：Clawd `/state` 接受并校验 `orca_pane_key`，写入 session 的 `orcaPaneKey`；custom agent 会话复用 Clawd 既有 Orca 聚焦（`orca terminal switch`），无需 fork 原生集成。实测真实终端 Agent 会话点击后 `focus-debug.log` 记录 `reason=orca-pane-switched`（见 `docs/milestones/M4-report.md`） |
| 6.4 | **custom agent 注册流程体验**：需在 Clawd 设置里添加扫描路径并扫描到可执行文件后 Register 才能得到 `agent_id` | 首次配置多几步 | 实测用 `orca.exe` 或小型启动器作为候选；将步骤写入使用说明 |
| 6.5 | **许可与素材**：Clawd on Desk 源码 AGPL-3.0；内置角色美术不随 AGPL 授权 | 对外分发改造版需开源；不能随意再分发内置美术 | 自用无影响；对外发布走 fork + 自建主题；文档中注明 |
| 6.6 | **主题对状态的支持**：custom agent 文档要求当前主题支持请求的 `state` | 某些主题可能不支持 `notification` 等状态 | 实测内置三套主题对 `attention` / `notification` / `error` 的支持；必要时选用支持主题或自定义主题 |
| 6.7 | **时间格式与排序**：会话 `stateStartedAt`、事件 `receivedAt` 与 `updatedAt` 的时钟来源需确认 | 多任务排序/防抖可能不准 | 统一使用适配器本机接收时间做排序与去重 |

## 7. 里程碑与验收标准

### M1 底座打通（最小闭环）

- Clawd on Desk 1.7.0 在 Windows 11 正常运行，custom agent 注册成功并拿到 `agent_id`。
- 适配器可通过轮询 `orca agent list --json` 读取状态，并按 3.4 映射向 `/state` 发送 `working` / `attention`。
- 验收：手动让任一 Orca 会话从 working 变为 done，桌宠出现完成动作与气泡，气泡含有该任务名。

### M2 事件源验证

- 最小 Orca 插件实测 `agent.status.changed` 是否覆盖 Chat 会话并输出日志。
- 结论回填本文档 6.1；确定主路径（事件 / 轮询）与兜底逻辑。

### M3 全状态与健壮性

- 完成 / 失败 / 中断 / blocked / waiting / 会话关闭 / 再次开始 全部映射通过。
- 重复事件不重复提醒；Clawd 未启动/重启、Orca 重启后自动恢复。
- 验收：构造对应场景逐一核对桌宠状态与气泡文案。

### M4 交互与收尾

- 点击跳转：终端 Agent 精确聚焦；Chat 会话至少能跳到对应工作区（FR-5 降级可接受）。
- 任务命名按 3.3 生效；Demo 走查与使用说明（安装、注册、启动顺序、已知限制）。

### 整体验收清单

1. 本机同时存在多个 working 会话时，桌宠显示正确的会话数量，Dashboard 可看到全部会话。
2. 任务完成时气泡文案为"<任务名> 已完成"，任务名按 3.3 规则生成且可读。
3. 失败与中断的动画/文案与完成可区分。
4. `blocked` / `waiting` 时出现等待提醒，且不会替用户点击或审批任何内容。
5. 关闭或杀掉桌宠进程时 Orca 正常工作，适配器日志可读且不崩溃。
6. 所有网络请求仅发往 `127.0.0.1`，请求体不包含对话正文、提示词全文、密钥或文件内容。

## 8. 二期可选（未纳入一期）

- 提示音 / 自定义音效提醒。
- 完成待办列表、已读确认与历史记录。
- 远程 / 配对 Orca 主机、SSH / WSL 工作区。
- 自定义 Orca 角色主题。
- 开机自启与托盘常驻管理。
- 直接 fork Clawd on Desk 内置原生 Orca 集成。

## 附录 A：证据来源

- Orca CLI 实测（2026-12-17，本机 Orca 1.4.312）：`orca status --json`、`orca agent list --json`、`orca worktree ps --json`、`orca --help`。
- Orca 插件事件与宿主 API：`https://github.com/stablyai/orca/blob/main/docs/reference/plugin-host-api.md`、`src/cli/skills/guides/orca-plugin-authoring/references/events.md`（`agent.status.changed`，since 1.4.160）。
- Clawd on Desk：`https://github.com/rullerzhou-afk/clawd-on-desk`（README、v1.7.0）；`docs/guides/custom-agent-http.md`；`docs/guides/known-limitations.md`（Orca 聚焦限制与方式）。
- OpenPets：`https://github.com/OpenPetsHQ/openpets`（README，MIT，Plugin SDK v3）。
- BongoCat：`https://github.com/ayangweb/BongoCat`（搜索热度约 25k★，Tauri）。
