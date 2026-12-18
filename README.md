# orca-desktop-pet

Orca 任务状态桌宠桥接层：把 [Orca](https://github.com/stablyai/orca) 中多个编码 Agent 会话的状态（进行中 / 完成 / 失败 / 取消 / 中断 / 等待确认 / 等待输入）转发给 [Clawd on Desk](https://github.com/rullerzhou-afk/clawd-on-desk) 桌面宠物，用动画与气泡提醒你哪个任务完成了，并支持点击跳回对应 Orca 任务。

- 适用环境：Windows 11 本机、Orca 1.4.312（插件事件自 1.4.160 起）、Clawd on Desk v1.7.0 本地补丁版、Node.js ≥ 20
- 零 npm 依赖；所有网络请求仅发往 `127.0.0.1`
- 当前版本 `0.1.0`，本机实测 28 项单元测试全部通过

## 它解决什么问题

同时用 Orca 跑多个编码 Agent 时，需要频繁切回 Orca 确认哪个任务跑完、哪个失败、哪个卡在等待确认。本项目把 Orca 状态实时映射为桌宠状态：

- 任务完成：完成动画 + 气泡「`<任务名> 已完成`」
- 任务失败 / 取消 / 中断：错误动画 + 对应气泡文案
- 等待确认 / 等待输入：等待提醒，不替用户在 Orca 中点击或审批
- 多会话：桌宠 HUD / Dashboard 显示活跃会话列表
- 点击跳转：终端 Agent 精确聚焦终端标签页；Chat 会话打开对应 Orca 工作区
- 任务命名：工作区自定义显示名 → `repo/branch`（主分支仅 `repo`）→ 追加截断的会话标题（28 字）

## 架构

```
Orca（1.4.312）
 ├─ 插件 local.orca-desktop-pet ── agent.status.changed ──┐   （主路径，低延迟）
 └─ orca agent list / worktree ps（2.5s 轮询）──────────────┤   （兜底与对账）
                                                          ▼
                                     桥接层 src/bridge.mjs + src/mapping.mjs
                                     归一化 / 命名 / 去重 / 失败重试
                                                          │ HTTP POST /state
                                                          ▼
                             Clawd on Desk（v1.7.0 + 本地补丁）
                             动画 / 气泡 / HUD / Dashboard / 点击聚焦
```

不做任何 hook 改写：桥接层使用 Clawd 自带的 custom HTTP agent 接口，Orca 侧使用官方插件事件 API；`patches/` 中的两个最小补丁只补齐 Clawd 上游 custom agent 缺少的 `bubble_text` 与 `orca_worktree_id` 字段。

## 仓库结构

| 路径 | 说明 |
|---|---|
| `src/` | 桥接层：配置、Orca CLI 读取、命名、状态映射与去重、Clawd HTTP 发送、本机事件服务、运行入口 |
| `orca-plugin/` | Orca 插件：订阅 `agent.status.changed` 并转发到 `http://127.0.0.1:17890/event` |
| `patches/` | 对 Clawd on Desk v1.7.0 的两个本地补丁与气泡样式（M1：`bubble_text` 气泡；M4：Chat 会话 `orca_worktree_id` 聚焦） |
| `scripts/` | 注册 prefs、手工发送状态、Windows 启停脚本（`start-pet.cmd` / `stop-pet.cmd`） |
| `test/` | `node --test` 单元测试（28 项） |
| `docs/` | 需求与设计、使用说明、开发文档、里程碑实测报告 |

## 快速开始

完整步骤（含 Clawd 源码准备、补丁顺序、插件审批、启动顺序、已知限制）见 **[docs/usage.md](docs/usage.md)**。

1. 获取 Clawd on Desk v1.7.0 源码（commit `5054fdf`），执行 `npm install`
2. 依次应用 `patches/clawd-on-desk-m1.patch`、`patches/clawd-on-desk-m4.patch`，并把 `patches/clawd-on-desk/pet-bubble-toast.css` 复制到 Clawd 的 `src/` 目录
3. 在项目根目录运行 `node scripts/setup-clawd-prefs.mjs --disable-builtin-hooks --pin-hud --orca-dir "<Orca 安装目录>"`，把 Orca 注册为 Clawd 的 custom HTTP agent
4. 在 Orca 中加载并批准插件：`orca plugin dev load orca-plugin --json`（首次返回 `approval_required` 时带 `--approve <consentFingerprint>` 重试）
5. 双击 `scripts/start-pet.cmd` 启动（按 Clawd → 桥接顺序）

运行 `npm test` 跑单元测试；`npm run bridge` 前台启动桥接层。

## 文档索引

- [docs/requirements.md](docs/requirements.md) — 需求、选型依据、总体方案、状态映射、验收标准
- [docs/usage.md](docs/usage.md) — 安装注册、启动顺序、Demo 走查、已知限制
- [docs/development.md](docs/development.md) — 开发环境、模块职责、数据流、测试、补丁维护与扩展指南
- 里程碑实测记录：[M1](docs/milestones/M1-report.md) · [M2](docs/milestones/M2-report.md) · [M3](docs/milestones/M3-report.md) · [M4](docs/milestones/M4-report.md)

## 已知限制

- Chat 会话点击只能激活对应 Orca 工作区（`orca worktree activate`），无法定位到具体 Chat 标签页；folder 工作区不支持聚焦
- 只支持本机单 Orca 窗口场景；不覆盖远程 / 配对 Orca 主机及 WSL / SSH 工作区
- 只提醒不审批：确认与输入仍在 Orca 原生界面完成
- 依赖本地补丁版 Clawd on Desk；未打补丁时气泡不显示、Chat 会话不可聚焦
- 一期仅在 Windows 11 本机验证

## 许可证与致谢

- 本项目以 **AGPL-3.0-only** 许可发布，全文见 [LICENSE](LICENSE)。
- 底座 [Clawd on Desk](https://github.com/rullerzhou-afk/clawd-on-desk) v1.7.0 采用 AGPL-3.0；`patches/` 下是对其源码的修改补丁，同样受 AGPL-3.0 约束，并保留上游版权。本仓库不包含 Clawd on Desk 的内置角色美术素材。
- Orca（[stablyai/orca](https://github.com/stablyai/orca)）采用 MIT 许可；`orca-plugin/` 仅使用其公开的插件宿主 API。
