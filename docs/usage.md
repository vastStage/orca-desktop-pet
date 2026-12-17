# Orca 桌宠使用说明与 Demo 走查

适用环境：Windows 11 本机、Orca 1.4.312（插件事件自 1.4.160 起）、Clawd on Desk 1.7.0 本地补丁版、Node.js ≥ 20。所有命令默认为项目根目录 `<PROJECT_ROOT>` 下的 PowerShell；需要时已注明执行目录。

## 1. 组件与职责

- **Orca 插件**（`orca-plugin/`，`local.orca-desktop-pet`）：订阅 `agent.status.changed`，把事件转发到 `http://127.0.0.1:17890/event`。
- **桥接层**（`src/bridge.mjs`）：事件主路径 + `orca agent list --json` / `orca worktree ps --json` 2.5 秒轮询兜底；统一归一化状态、任务命名、去重、失败重试，把状态 POST 到 Clawd `127.0.0.1:<runtime.json 端口>/state`。
- **Clawd on Desk 1.7.0 本地补丁版**：
  - M1 补丁：支持 custom agent `bubble_text` 气泡与 `pet-bubble-toast.css`；
  - M4 补丁：支持 custom agent `orca_worktree_id` 点击执行 `orca worktree activate --worktree id:<worktreeId>`；
  - 上游自带 `orca_pane_key` 支持（终端 Agent 点击走 `orca terminal switch`）。

## 2. 安装与注册

### 2.1 Clawd on Desk（本地补丁版）

1. 准备 Clawd on Desk v1.7.0 源码（本机路径 `<CLAWD_SRC>`，commit `5054fdf`），安装依赖：

   ```powershell
   Set-Location <CLAWD_SRC>
   npm install
   ```

   若 Electron 下载慢，可设置镜像后重试（本机 M1 使用）：
   `$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"`。

2. 应用本仓库补丁（按顺序）：

   ```powershell
   Set-Location <CLAWD_SRC>
   git apply <PROJECT_ROOT>/patches/clawd-on-desk-m1.patch
   git apply <PROJECT_ROOT>/patches/clawd-on-desk-m4.patch
   Copy-Item <PROJECT_ROOT>/patches/clawd-on-desk/pet-bubble-toast.css src/pet-bubble-toast.css
   ```

3. 写入 Clawd 配置（注册 custom HTTP agent、禁用内置 Claude/Codex hook 集成、固定会话 HUD、仅使用 Clawd 主题）：

   ```powershell
   Set-Location <PROJECT_ROOT>
   node scripts/setup-clawd-prefs.mjs --disable-builtin-hooks --pin-hud
   ```

   该脚本合并写入 `%APPDATA%\clawd-on-desk\clawd-prefs.json`：注册 `custom-orca-01ccfe762048`（Orca 可执行文件 `<ORCA_DIR>\Orca.exe`），把 `claude-code` / `codex` 的 `enabled` 与 `integrationInstalled` 置为 `false`，不改写 `~/.claude/settings.json` 或 `~/.codex` 配置。若 Orca 安装目录不同，追加 `--orca-dir "<Orca 安装目录>"`；agent id 如变化，启动桥接前设置 `$env:CLAWD_AGENT_ID="<agent id>"`。

   等价的手工注册路径：Clawd 设置 → AI Coding Tools → 添加扫描路径 → 扫描 → `Register`，然后确认 custom agent 为启用状态，并从卡片复制 agent id。

### 2.2 Orca 插件（`local.orca-desktop-pet`）

```powershell
Set-Location <PROJECT_ROOT>
orca plugin validate orca-plugin --json
orca plugin dev load orca-plugin --json
# 首次返回 approval_required 时，带 --approve <consentFingerprint> 重新执行：
orca plugin dev load orca-plugin --json --approve <consentFingerprint>
orca plugin list --json   # 确认 local.orca-desktop-pet status=running, needsReconsent=false
```

插件加载后由 Orca 宿主自动启动 worker；worker 只访问本机 `127.0.0.1:17890`，失败时 fail-open，不影响 Orca 正常使用。

## 3. 启动顺序（推荐）

**双击脚本（推荐）**：直接双击 `scripts\start-pet.cmd` 启动（按 Clawd → 桥接顺序，后台运行并自检），双击 `scripts\stop-pet.cmd` 关闭；日志与 PID 写在 `.runtime/` 下。其等价 PowerShell 脚本为 `scripts/start-pet.ps1` / `scripts/stop-pet.ps1`。

推荐顺序：**1) Orca → 2) Clawd on Desk → 3) 桥接层**。桥接层每次发送都会重读 `~/.clawd/runtime.json`，顺序调换或重启任一组件都会自动恢复（失败会记日志并重试）。

```powershell
# 1) Orca 未启动时先启动（桌面应用或 CLI）
orca open

# 2) 启动 Clawd on Desk（后台运行示例；执行目录为 Clawd 源码目录）
Set-Location <CLAWD_SRC>
Start-Process -FilePath node -ArgumentList 'launch.js' -WorkingDirectory (Get-Location) -WindowStyle Hidden

# 3) 启动桥接层（后台运行示例；执行目录为本仓库）
Set-Location <PROJECT_ROOT>
Start-Process -FilePath node -ArgumentList 'src/bridge.mjs' -WorkingDirectory (Get-Location) -WindowStyle Hidden
```

自检：

```powershell
Get-Content "$HOME/.clawd/runtime.json"        # app=clawd-on-desk，记录 port / ownerPid
Invoke-RestMethod http://127.0.0.1:17890/health  # {"ok":true,"service":"orca-desktop-pet-bridge"}
```

前台调试可直接运行 `node src/bridge.mjs` 或 `npm run bridge`，日志打印到标准输出；后台运行时需自行重定向标准输出到日志文件。也可先运行一次 `node src/bridge.mjs --once` 做启动对账。

## 4. 功能与 Demo 走查步骤

1. **多会话展示**：在 Orca 同时运行多个任务，桌宠顶部/固定 HUD 显示活跃会话行与状态（`工作中` / 等待等）；单击桌宠时：仅一个可聚焦活跃会话会直接聚焦，多个可聚焦会话会打开 Dashboard 列表。
2. **任务完成提醒**：
   - 示例命令（新开一个 Chat 会话）：

     ```powershell
     orca agent launch --agent claude --worktree active --surface chat --prompt "只回复 OK，不要调用任何工具。" --json
     ```

   - 预期：桌宠播放完成动画，顶部白色气泡显示 `<任务名> 已完成`；HUD 该会话行显示完成/未读标记。
3. **失败 / 中断 / 等待确认提醒**：
   - `done` 且 `outcome=failure` → 失败动画 + `<任务名> 失败`；`cancellation` → `已取消`；`interruption` → `已中断`。
   - `blocked` → `<任务名> 等待你确认`；`waiting` → `<任务名> 等待你输入`；不会替用户在 Orca 内审批。
   - 真实 Orca Chat 通常不会自然产生 `blocked` / `waiting` / `failure` / `cancellation` / `interruption`，可用回环事件注入演示（只发状态元数据，不发提示词）：

     ```powershell
     $body = @{
       paneKey = "structured-agent-session-00000000-0000-4000-8000-000000000001:00000000-0000-4000-8000-000000000002"
       worktreeId = "daa0cc08-1589-4523-8be4-9565e4825006::<PROJECT_ROOT>"
       state = "done"
       mainAgent = @{ state = "done"; outcome = "failure" }
       title = "Demo 失败任务"
     } | ConvertTo-Json -Depth 5 -Compress
     Invoke-RestMethod -Method Post -Uri http://127.0.0.1:17890/event -ContentType "application/json" -Body $body
     ```

4. **点击跳转**：
   - **终端 Agent 会话**：点击 HUD / Dashboard 中的会话行（或桌宠身体），Clawd 使用桥接层上报的 `orca_pane_key`（`ORCA_PANE_KEY`）执行 `orca terminal switch`，窗口置前并切换到对应终端标签页。
   - **Chat 会话**：点击后 Clawd 执行 `orca worktree activate --worktree id:<worktree_id>`，打开/切到该会话所在 Orca 工作区（降级：不会定位到具体 Chat 标签页）。
   - 可通过 Clawd 的 `%APPDATA%\clawd-on-desk\focus-debug.log` 核对结果：终端为 `branch=orca reason=orca-pane-switched`，Chat 为 `branch=orca-worktree reason=orca-worktree-activated`。
5. **任务命名**（requirements 3.3）：
   - 优先使用工作区自定义显示名 `worktree.ps` 的 `displayName`；
   - 否则使用 `repo` + `/` + 功能分支名（主分支只用 `repo`）；
   - 最后追加 ` — ` 与会话 `title`（截断到 28 个字符，超出加 `…`）。
   - 示例：`orca-desktop-pet — 继续 orca-desktop-pet 项目的下一个里程…`、`Docs conn lifecycle ack — …`、`dictionary/fix-parser — 检查多余文件`。
6. **静默 / 免打扰**：不修改桌宠既有音效设置；需要暂停提醒时使用 Clawd 自带 Do Not Disturb / 暂停能力。

## 5. 已知限制

1. **Chat 会话只能跳到工作区，不能精确定位 Chat 标签页**：Orca CLI 没有聚焦某个 Chat 会话的命令，一期按降级方案 `orca worktree activate` 实现；二期可 fork Clawd 做原生 Orca 集成。
2. **folder 工作区 Chat 会话不可聚焦**：`orca worktree activate` 不支持 folder workspace（CLI 帮助明确说明），桥接层不发送 `orca_worktree_id`，会话保持 `canFocus=false`。
3. **Orca 多窗口限制**（沿用 Clawd 1.7.0 已知限制）：Orca 窗口标题只有 `Orca`，多个 Orca 窗口同时打开时 Clawd 无法确定该置前哪个窗口（`orca-window-ambiguous`），终端标签切换可能发生在后台窗口；建议只开一个 Orca 窗口。
4. **Orca 首次聚焦可能超时**：冷启动 `orca` CLI 首次调用可能超过 6 秒被中止（`orca-cli-timeout`），再次点击即可（热 CLI 约 0.5 秒）。
5. **终端 Agent 首个事件的 session_id 降级**：正常会先查一次快照以拿到 `orcaSessionId`；若查询失败，会用稳定的 `ORCA_PANE_KEY` 作为 `session_id` 并贯穿该会话生命周期（requirements 3.3 允许的降级）。
6. **平台范围**：一期只在 Windows 11 本机验证；不覆盖远程/配对 Orca 主机、WSL / SSH 工作区（WebUI 会话不可聚焦）。
7. **只提醒不审批**：Clawd custom agent 为 state-only，不在桌宠侧做权限审批；所有确认/输入仍在 Orca 原生界面完成。
8. **依赖本地补丁版 Clawd**：上游 1.7.0 不识别 `bubble_text` 与 `orca_worktree_id`；未打补丁时气泡不显示、Chat 会话不可聚焦（终端 Agent 的 `orca_pane_key` 聚焦为上游能力，仍可用）。
9. **配置安全**：不要启用 Clawd 内置 Claude Code / Codex 集成改写用户 hook 配置；保持 `%APPDATA%\clawd-on-desk\clawd-prefs.json` 中 `claude-code` / `codex` 为 `enabled=false, integrationInstalled=false`。
10. **许可**：Clawd on Desk 源码为 AGPL-3.0，内置角色美术不随 AGPL 授权；个人自用无影响，对外分发改造版本需履行 AGPL 义务并自建主题素材。
11. **诊断信息**：`GET http://127.0.0.1:17890/health` 为桥接健康检查；日志包含发送失败 / 重试次数 / Clawd 重启重同步记录；HTTP 204 通常表示 custom agent 被禁用或未注册，需重新检查注册与 `CLAWD_AGENT_ID`。

## 6. 关闭与清理

```powershell
# 停止后台桥接：先记录/读取自身 PID，再停止
Stop-Process -Id (Get-Content .runtime/bridge.pid) -Force

# 停止 Clawd（从 runtime.json 取 ownerPid）
$rt = Get-Content "$HOME/.clawd/runtime.json" -Raw | ConvertFrom-Json
Stop-Process -Id $rt.ownerPid -Force
```

停止任一组件不会影响 Orca 正常使用；桥接层在 Clawd 离线时只记录失败日志并按下一次事件/轮询重试。
