[CmdletBinding()]
param(
  [string]$ClawdDir = "",
  [string]$ClawdRuntimePath = "",
  [int]$StartupTimeoutSeconds = 25
)

$ErrorActionPreference = "Stop"
$ProjectDir = Split-Path -Parent $PSScriptRoot
$RuntimeDir = Join-Path $ProjectDir ".runtime"
if (-not (Test-Path $RuntimeDir)) {
  New-Item -ItemType Directory -Path $RuntimeDir -Force | Out-Null
}

if (-not $ClawdDir) {
  $ClawdDir = Join-Path (Split-Path -Parent $ProjectDir) "clawd-on-desk"
}
if (-not $ClawdRuntimePath) {
  if ($env:CLAWD_RUNTIME_PATH) {
    $ClawdRuntimePath = $env:CLAWD_RUNTIME_PATH
  } else {
    $ClawdRuntimePath = Join-Path $HOME ".clawd\runtime.json"
  }
}

$BridgePort = 17890
if ($env:ORCA_BRIDGE_PORT) {
  $parsedPort = 0
  if ([int]::TryParse($env:ORCA_BRIDGE_PORT, [ref]$parsedPort) -and $parsedPort -ge 1 -and $parsedPort -le 65535) {
    $BridgePort = $parsedPort
  }
}

function Write-Step([string]$Message) {
  Write-Host "[start-pet] $Message"
}

function Get-ProcById([int]$ProcessId) {
  if ($ProcessId -le 0) { return $null }
  return Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
}

function Read-ClawdRuntime {
  if (-not (Test-Path $ClawdRuntimePath)) { return $null }
  try {
    $data = Get-Content $ClawdRuntimePath -Raw -ErrorAction Stop | ConvertFrom-Json
  } catch {
    return $null
  }
  if (-not $data -or $data.app -ne "clawd-on-desk") { return $null }
  $port = 0
  if (-not [int]::TryParse([string]$data.port, [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
    return $null
  }
  $ownerPid = 0
  [void][int]::TryParse([string]$data.ownerPid, [ref]$ownerPid)
  return [pscustomobject]@{ Port = $port; OwnerPid = $ownerPid }
}

function Test-ClawdProcess($Proc) {
  if (-not $Proc) { return $false }
  $name = $Proc.ProcessName + ""
  if ($name -match '(?i)clawd') { return $true }
  if ($name -notmatch '(?i)electron') { return $false }
  $exePath = ""
  try { $exePath = $Proc.Path } catch { }
  if (-not $exePath) { return $true }
  return ($exePath -match '(?i)clawd')
}

function Test-ClawdReady {
  $rt = Read-ClawdRuntime
  if (-not $rt -or $rt.OwnerPid -le 0) { return $null }
  $proc = Get-ProcById $rt.OwnerPid
  if (-not (Test-ClawdProcess $proc)) { return $null }
  return $rt
}

function Test-BridgeHealth {
  try {
    $res = Invoke-RestMethod -Uri "http://127.0.0.1:$BridgePort/health" -TimeoutSec 2 -ErrorAction Stop
    return ($res -and $res.ok -eq $true -and $res.service -eq "orca-desktop-pet-bridge")
  } catch {
    return $false
  }
}

function Get-BridgePidFromFile {
  $pidPath = Join-Path $RuntimeDir "bridge.pid"
  if (-not (Test-Path $pidPath)) { return 0 }
  $raw = Get-Content $pidPath -ErrorAction SilentlyContinue | Select-Object -First 1
  $parsed = 0
  if ([int]::TryParse([string]$raw, [ref]$parsed)) { return $parsed }
  return 0
}

function Test-BridgeRunning {
  $pidFromFile = Get-BridgePidFromFile
  if ($pidFromFile -le 0) { return 0 }
  $proc = Get-ProcById $pidFromFile
  if ($proc -and (($proc.ProcessName + "") -match '(?i)^node')) { return $pidFromFile }
  return 0
}

try {
  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  if (-not $nodeCmd) {
    throw "未找到 node 命令，请先安装 Node.js >= 20 并确保它在 PATH 中。"
  }

  # 1) Clawd on Desk（桌宠本体）
  $clawdReady = Test-ClawdReady
  if ($clawdReady) {
    Write-Step "Clawd 已在运行 (ownerPid=$($clawdReady.OwnerPid), port=$($clawdReady.Port))，跳过启动。"
    Set-Content -Path (Join-Path $RuntimeDir "clawd.pid") -Value $clawdReady.OwnerPid -NoNewline
  } else {
    $launchJs = Join-Path $ClawdDir "launch.js"
    if (-not (Test-Path $launchJs)) {
      throw "未找到 Clawd on Desk：$launchJs（可用 -ClawdDir 指定目录）"
    }
    Remove-Item (Join-Path $RuntimeDir "clawd.pid") -ErrorAction SilentlyContinue
    Write-Step "启动 Clawd on Desk: $ClawdDir"
    Start-Process -FilePath node -ArgumentList "launch.js" `
      -WorkingDirectory $ClawdDir `
      -RedirectStandardOutput (Join-Path $RuntimeDir "clawd.log") `
      -RedirectStandardError (Join-Path $RuntimeDir "clawd.err.log") `
      -WindowStyle Hidden | Out-Null

    $deadline = (Get-Date).AddSeconds($StartupTimeoutSeconds)
    $clawdReady = $null
    while ((Get-Date) -lt $deadline) {
      Start-Sleep -Milliseconds 500
      $clawdReady = Test-ClawdReady
      if ($clawdReady) { break }
    }
    if (-not $clawdReady) {
      throw "Clawd 启动超时（$StartupTimeoutSeconds 秒内未检测到 runtime.json/ownerPid）。请查看 $RuntimeDir\clawd.err.log 与 $RuntimeDir\clawd.log。"
    }
    Set-Content -Path (Join-Path $RuntimeDir "clawd.pid") -Value $clawdReady.OwnerPid -NoNewline
    Write-Step "Clawd 已就绪 (ownerPid=$($clawdReady.OwnerPid), port=$($clawdReady.Port))"
  }

  # 2) 桥接层
  if (Test-BridgeHealth) {
    $existingPid = Test-BridgeRunning
    if ($existingPid -gt 0) {
      Write-Step "桥接层已在运行 (pid=$existingPid, port=$BridgePort)，跳过启动。"
    } else {
      Write-Step "端口 $BridgePort 已有桥接健康响应，跳过启动（未找到匹配的 PID 文件）。"
    }
  } else {
    $stalePid = Test-BridgeRunning
    if ($stalePid -gt 0) {
      Start-Sleep -Seconds 2
      if (-not (Test-BridgeHealth)) {
        throw "发现活动进程 pid=$stalePid 但桥接健康检查失败；请先运行 stop-pet.ps1 再启动。"
      }
    }
    if (-not (Test-BridgeHealth)) {
      $bridgeJs = Join-Path $ProjectDir "src\bridge.mjs"
      if (-not (Test-Path $bridgeJs)) {
        throw "未找到桥接入口：$bridgeJs"
      }
      Remove-Item (Join-Path $RuntimeDir "bridge.pid") -ErrorAction SilentlyContinue
      Write-Step "启动桥接层 (127.0.0.1:$BridgePort)"
      $bridgeProc = Start-Process -FilePath node -ArgumentList "src/bridge.mjs" `
        -WorkingDirectory $ProjectDir `
        -RedirectStandardOutput (Join-Path $RuntimeDir "bridge.log") `
        -RedirectStandardError (Join-Path $RuntimeDir "bridge.err.log") `
        -WindowStyle Hidden -PassThru
      Set-Content -Path (Join-Path $RuntimeDir "bridge.pid") -Value $bridgeProc.Id -NoNewline

      $deadline = (Get-Date).AddSeconds(10)
      $healthOk = $false
      while ((Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 300
        if ($bridgeProc.HasExited) { break }
        if (Test-BridgeHealth) {
          $healthOk = $true
          break
        }
      }
      if (-not $healthOk) {
        throw "桥接启动失败或健康检查超时。请查看 $RuntimeDir\bridge.err.log 与 $RuntimeDir\bridge.log。"
      }
      Write-Step "桥接已就绪 (pid=$($bridgeProc.Id), http://127.0.0.1:$BridgePort/health)"
    }
  }

  $bridgePid = Test-BridgeRunning
  Write-Host ""
  Write-Host "桌宠已启动：" -ForegroundColor Green
  Write-Host "  Clawd on Desk: ownerPid=$($clawdReady.OwnerPid), port=$($clawdReady.Port)"
  if ($bridgePid -gt 0) {
    Write-Host "  桥接层: pid=$bridgePid, health=http://127.0.0.1:$BridgePort/health"
  }
  Write-Host "  日志目录: $RuntimeDir"
  Write-Host "  停止请双击 scripts\stop-pet.cmd"
  exit 0
} catch {
  Write-Host "[start-pet] 错误: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
