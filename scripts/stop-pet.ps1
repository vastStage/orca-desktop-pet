[CmdletBinding()]
param(
  [string]$ClawdRuntimePath = ""
)

$ErrorActionPreference = "Stop"
$ProjectDir = Split-Path -Parent $PSScriptRoot
$RuntimeDir = Join-Path $ProjectDir ".runtime"

if (-not $ClawdRuntimePath) {
  if ($env:CLAWD_RUNTIME_PATH) {
    $ClawdRuntimePath = $env:CLAWD_RUNTIME_PATH
  } else {
    $ClawdRuntimePath = Join-Path $HOME ".clawd\runtime.json"
  }
}

function Write-Step([string]$Message) {
  Write-Host "[stop-pet] $Message"
}

function Get-ProcById([int]$ProcessId) {
  if ($ProcessId -le 0) { return $null }
  return Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
}

function Wait-ProcessExit([int]$ProcessId, [int]$TimeoutMs = 3000) {
  $deadline = (Get-Date).AddMilliseconds($TimeoutMs)
  while ((Get-Date) -lt $deadline) {
    if (-not (Get-ProcById $ProcessId)) { return $true }
    Start-Sleep -Milliseconds 150
  }
  return (-not (Get-ProcById $ProcessId))
}

function Stop-MatchingProcess([int]$ProcessId, [string]$NamePattern, [string]$Label) {
  if ($ProcessId -le 0) { return $false }
  $proc = Get-ProcById $ProcessId
  if (-not $proc) {
    Write-Step "$Label 进程不存在 (pid=$ProcessId)，忽略。"
    return $false
  }
  $name = $proc.ProcessName + ""
  if ($name -notmatch $NamePattern) {
    Write-Step "跳过 pid=$ProcessId：进程名是 '$name'，不像 $Label，避免误杀。"
    return $false
  }
  if ($Label -eq "Clawd on Desk" -and $name -match '(?i)^electron' -and $proc.Path) {
    if ($proc.Path -notmatch '(?i)clawd') {
      Write-Step "跳过 pid=$ProcessId：electron 路径 '$($proc.Path)' 不像 Clawd on Desk，避免误杀。"
      return $false
    }
  }
  Write-Step "停止 $Label (pid=$ProcessId, process=$name)"
  try {
    Stop-Process -Id $ProcessId -Force -ErrorAction Stop
  } catch {
    Write-Step "停止 $Label 失败：$($_.Exception.Message)"
    return $false
  }
  if (-not (Wait-ProcessExit $ProcessId 3000)) {
    Write-Step "$Label 进程 pid=$ProcessId 仍未退出，请手动检查。"
    return $false
  }
  Write-Step "$Label 已停止。"
  return $true
}

function Read-ClawdOwnerPidFromRuntime {
  if (-not (Test-Path $ClawdRuntimePath)) { return 0 }
  try {
    $data = Get-Content $ClawdRuntimePath -Raw -ErrorAction Stop | ConvertFrom-Json
  } catch {
    return 0
  }
  if (-not $data -or $data.app -ne "clawd-on-desk") { return 0 }
  $ownerPid = 0
  [void][int]::TryParse([string]$data.ownerPid, [ref]$ownerPid)
  return $ownerPid
}

try {
  $stoppedSomething = $false

  # 1) 先停桥接
  $bridgePidPath = Join-Path $RuntimeDir "bridge.pid"
  $bridgePid = 0
  if (Test-Path $bridgePidPath) {
    $raw = Get-Content $bridgePidPath -ErrorAction SilentlyContinue | Select-Object -First 1
    [void][int]::TryParse([string]$raw, [ref]$bridgePid)
  }
  if ($bridgePid -gt 0) {
    if (Stop-MatchingProcess $bridgePid '(?i)^node' "桥接层") { $stoppedSomething = $true }
  } else {
    Write-Step "未找到桥接 PID 文件或内容无效（$bridgePidPath）。"
  }
  Remove-Item $bridgePidPath -ErrorAction SilentlyContinue

  # 2) 再停 Clawd on Desk（桌宠本体）
  $clawdPidPath = Join-Path $RuntimeDir "clawd.pid"
  $candidateIds = @()
  $runtimeOwner = Read-ClawdOwnerPidFromRuntime
  if ($runtimeOwner -gt 0) { $candidateIds += $runtimeOwner }
  if (Test-Path $clawdPidPath) {
    $raw = Get-Content $clawdPidPath -ErrorAction SilentlyContinue | Select-Object -First 1
    $filePid = 0
    if ([int]::TryParse([string]$raw, [ref]$filePid) -and $filePid -gt 0 -and ($candidateIds -notcontains $filePid)) {
      $candidateIds += $filePid
    }
  }
  if ($candidateIds.Count -eq 0) {
    Write-Step "未找到 Clawd ownerPid（runtime.json 或 .runtime\clawd.pid）。"
  } else {
    foreach ($candidate in $candidateIds) {
      if (Stop-MatchingProcess $candidate '(?i)electron|clawd' "Clawd on Desk") {
        $stoppedSomething = $true
        break
      }
    }
  }
  Remove-Item $clawdPidPath -ErrorAction SilentlyContinue

  Write-Host ""
  if ($stoppedSomething) {
    Write-Host "桌宠已关闭。" -ForegroundColor Green
  } else {
    Write-Host "没有发现需要停止的桌宠/桥接进程（可能本来就没运行）。" -ForegroundColor Yellow
  }
  exit 0
} catch {
  Write-Host "[stop-pet] 错误: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
