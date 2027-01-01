<#
.SYNOPSIS
  Vector Studio Web debug launcher / Web 调试模式一键启动脚本
.DESCRIPTION
  Starts the @vector/web Vite development server (default http://127.0.0.1:5173).
  When -WithDaemon is specified, also starts the local Vector MCP HTTP/WS daemon
  (default http://127.0.0.1:43110/mcp and ws://127.0.0.1:43110/ws), prints the
  live-sync browser URL with auth token, and stops the daemon cleanly on exit.
.EXAMPLE
  .\scripts\start-web-dev.ps1
  .\scripts\start-web-dev.ps1 -WithDaemon
  .\scripts\start-web-dev.ps1 -WithDaemon -McpPort 43110 -OpenBrowser
#>
[CmdletBinding()]
param(
  [string]$WebHost = '127.0.0.1',
  [int]$WebPort = 5173,
  [switch]$WithDaemon,
  [string]$McpHost = '127.0.0.1',
  [int]$McpPort = 43110,
  [string]$File,
  [switch]$RequireAuth,
  [string]$Token,
  [switch]$OpenBrowser
)

$ErrorActionPreference = 'Stop'

try {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {
  # Ignore when stdout is redirected in non-interactive hosts
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$NodeModulesDir = Join-Path $RepoRoot 'node_modules'
$McpDaemonEntry = Join-Path $RepoRoot 'packages\mcp-server\dist\cli-daemon.js'

function Write-Info {
  param([string]$Message)
  Write-Host "[Vector Web] $Message" -ForegroundColor Cyan
}

function Write-Ok {
  param([string]$Message)
  Write-Host "[Vector Web] $Message" -ForegroundColor Green
}

function Write-WarnMsg {
  param([string]$Message)
  Write-Host "[Vector Web] $Message" -ForegroundColor Yellow
}

function Write-ErrMsg {
  param([string]$Message)
  [Console]::Error.WriteLine("[Vector Web] ERROR: $Message")
}

function New-RandomHexToken {
  param([int]$ByteLength = 24)
  $bytes = New-Object byte[] $ByteLength
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
  } finally {
    $rng.Dispose()
  }
  return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-ErrMsg "未检测到 Node.js / Node.js ('node') was not found on PATH."
  exit 1
}

if (-not (Get-Command pnpm -ErrorAction SilentlyContinue)) {
  Write-ErrMsg "未检测到 pnpm / pnpm was not found on PATH."
  exit 1
}

if (-not (Test-Path -LiteralPath $NodeModulesDir -PathType Container)) {
  Write-ErrMsg "未检测到 node_modules，请先执行 / Please run first: pnpm install"
  exit 1
}

$BaseWebUrl = "http://${WebHost}:${WebPort}"
$LaunchWebUrl = $BaseWebUrl
$DaemonProcess = $null

Push-Location $RepoRoot
try {
  if ($WithDaemon) {
    if (-not (Test-Path -LiteralPath $McpDaemonEntry -PathType Leaf)) {
      Write-Info "未检测到编译后的 MCP Daemon，正在执行 pnpm build / Building workspace first..."
      & pnpm build
      if ($LASTEXITCODE -ne 0) {
        Write-ErrMsg "构建失败 / Build failed (exit code $LASTEXITCODE)."
        exit $LASTEXITCODE
      }
    }

    $EffectiveToken = if ([string]::IsNullOrWhiteSpace($Token)) {
      New-RandomHexToken -ByteLength 24
    } else {
      $Token
    }

    $DaemonArgs = @(
      $McpDaemonEntry,
      '--host', $McpHost,
      '--port', "$McpPort",
      '--token', $EffectiveToken
    )
    if ($RequireAuth) {
      $DaemonArgs += '--require-auth'
    }
    if (-not [string]::IsNullOrWhiteSpace($File)) {
      $DaemonArgs += @('--file', $File)
    }

    Write-Info "正在启动本地 MCP HTTP/WS 守护进程 / Starting local MCP HTTP/WS daemon..."
    $DaemonProcess = Start-Process -FilePath 'node' -ArgumentList $DaemonArgs -WorkingDirectory $RepoRoot -PassThru -NoNewWindow

    $HealthUrl = "http://${McpHost}:${McpPort}/health"
    $DaemonReady = $false
    $Deadline = (Get-Date).AddSeconds(12)
    while ((Get-Date) -lt $Deadline) {
      if ($DaemonProcess.HasExited) {
        Write-ErrMsg "MCP 守护进程异常退出 / MCP daemon exited early (exit code $($DaemonProcess.ExitCode))."
        exit 1
      }
      try {
        $health = Invoke-RestMethod -Uri $HealthUrl -Method Get -TimeoutSec 2
        if ($health -and $health.ok) {
          $DaemonReady = $true
          break
        }
      } catch {
        Start-Sleep -Milliseconds 250
      }
    }

    $WsUrl = "ws://${McpHost}:${McpPort}/ws"
    $McpHttpUrl = "http://${McpHost}:${McpPort}/mcp"
    $EncodedWs = [System.Uri]::EscapeDataString($WsUrl)
    $EncodedToken = [System.Uri]::EscapeDataString($EffectiveToken)
    $LaunchWebUrl = "${BaseWebUrl}/?ws=${EncodedWs}&token=${EncodedToken}"

    if ($DaemonReady) {
      Write-Ok "本地 MCP 守护进程已就绪 / Local MCP daemon is ready (PID: $($DaemonProcess.Id))"
    } else {
      Write-WarnMsg "等待 /health 响应超时，但进程仍在运行 / Timed out waiting for /health; process is still running (PID: $($DaemonProcess.Id))"
    }

    Write-Host ""
    Write-Host "  ================================================================" -ForegroundColor DarkCyan
    Write-Host "  Vector Studio Web Debug + Live MCP Daemon" -ForegroundColor Green
    Write-Host "  Web 独立访问地址 (Standalone Web): $BaseWebUrl"
    Write-Host "  Web 实时同步地址 (Live Sync URL) : $LaunchWebUrl"
    Write-Host "  MCP Streamable HTTP 端点         : $McpHttpUrl"
    Write-Host "  MCP WebSocket 实时通道           : $WsUrl"
    Write-Host "  MCP 健康检查 (Health)            : $HealthUrl"
    if ($RequireAuth) {
      Write-Host "  MCP Bearer Token (--require-auth): $EffectiveToken"
    }
    Write-Host "  ================================================================" -ForegroundColor DarkCyan
    Write-Host ""
  } else {
    Write-Host ""
    Write-Host "  ================================================================" -ForegroundColor DarkCyan
    Write-Host "  Vector Studio Web Debug Mode" -ForegroundColor Green
    Write-Host "  Web 调试地址 (Web URL) : $BaseWebUrl"
    Write-Host "  提示 / Tip             : 添加 -WithDaemon 可同时启动本地 MCP HTTP/WS 守护进程"
    Write-Host "  ================================================================" -ForegroundColor DarkCyan
    Write-Host ""
  }

  if ($OpenBrowser) {
    Start-Process $LaunchWebUrl | Out-Null
  }

  Write-Info "正在启动 Vite 开发服务器 / Starting Vite dev server (按 Ctrl+C 停止并清理)..."
  if ($WebHost -eq '127.0.0.1' -and $WebPort -eq 5173) {
    & pnpm dev:web
  } else {
    & pnpm --filter @vector/web exec vite --host $WebHost --port $WebPort --strictPort
  }
  exit $LASTEXITCODE
} finally {
  if ($null -ne $DaemonProcess) {
    try {
      if (-not $DaemonProcess.HasExited) {
        Write-Info "正在停止本地 MCP 守护进程 / Stopping local MCP daemon (PID: $($DaemonProcess.Id))..."
        Stop-Process -Id $DaemonProcess.Id -Force -ErrorAction SilentlyContinue
      }
    } catch {
      # Best-effort cleanup
    }
  }
  Pop-Location
}
