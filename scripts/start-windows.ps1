<#
.SYNOPSIS
  Bezira Windows one-click launcher / Windows 一键启动脚本
.DESCRIPTION
  Launches the packaged Windows desktop executable
  (apps/desktop/release/win-unpacked/Bezira.exe) by default when available,
  or falls back to development mode (pnpm dev:desktop).
  Never modifies global user or system configuration files.
.EXAMPLE
  .\scripts\start-windows.ps1
  .\scripts\start-windows.ps1 -Mode packaged
  .\scripts\start-windows.ps1 -Mode dev
  .\scripts\start-windows.ps1 -Mode dev -Rebuild
#>
[CmdletBinding()]
param(
  [ValidateSet('auto', 'packaged', 'dev')]
  [string]$Mode = 'auto',

  [switch]$Rebuild,

  [switch]$Wait
)

$ErrorActionPreference = 'Stop'

try {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {
  # Ignore when stdout is redirected in non-interactive hosts
}

$RepoRoot = Split-Path -Parent $PSScriptRoot
$PackagedExe = Join-Path $RepoRoot 'apps\desktop\release\win-unpacked\Bezira.exe'
if (-not (Test-Path -LiteralPath $PackagedExe -PathType Leaf)) {
  $LegacyExe = Join-Path $RepoRoot 'apps\desktop\release\win-unpacked\Vector.exe'
  if (Test-Path -LiteralPath $LegacyExe -PathType Leaf) {
    $PackagedExe = $LegacyExe
  }
}
$PackagedDir = Split-Path -Parent $PackagedExe
$NodeModulesDir = Join-Path $RepoRoot 'node_modules'
$DesktopMainJs = Join-Path $RepoRoot 'apps\desktop\dist\main.js'
$McpDaemonJs = Join-Path $RepoRoot 'packages\mcp-server\dist\cli-daemon.js'

function Write-Info {
  param([string]$Message)
  Write-Host "[Bezira] $Message" -ForegroundColor Cyan
}

function Write-Ok {
  param([string]$Message)
  Write-Host "[Bezira] $Message" -ForegroundColor Green
}

function Write-WarnMsg {
  param([string]$Message)
  Write-Host "[Bezira] $Message" -ForegroundColor Yellow
}

function Write-ErrMsg {
  param([string]$Message)
  [Console]::Error.WriteLine("[Bezira] ERROR: $Message")
}

function Test-CommandExists {
  param([string]$Name)
  return $null -ne (Get-Command $Name -ErrorAction SilentlyContinue)
}

function Invoke-PackagedLaunch {
  if (-not (Test-Path -LiteralPath $PackagedExe -PathType Leaf)) {
    Write-ErrMsg "Packaged executable not found / 未找到已打包桌面程序: $PackagedExe"
    Write-Host "  请先构建打包产物 (Run first): pnpm build; pnpm dist:win"
    Write-Host "  或直接以开发模式启动 (Or run dev mode): .\scripts\start-windows.ps1 -Mode dev"
    exit 1
  }

  Write-Ok "检测到 Windows 桌面安装包产物 / Launching packaged desktop app:"
  Write-Host "  $PackagedExe"
  if ($Mode -eq 'auto') {
    Write-Info "提示 / Tip: 如需开发热更新模式，请使用 -Mode dev (Use -Mode dev for live reload)."
  }

  $startParams = @{
    FilePath         = $PackagedExe
    WorkingDirectory = $PackagedDir
  }
  if ($Wait) {
    $startParams['Wait'] = $true
    $startParams['PassThru'] = $true
    $proc = Start-Process @startParams
    exit $proc.ExitCode
  } else {
    Start-Process @startParams
    Write-Ok "Bezira 桌面端已启动 / Bezira desktop process started."
    exit 0
  }
}

function Invoke-DevLaunch {
  Write-Info "正在检查 Node.js 与 pnpm 环境 / Checking Node.js and pnpm..."

  if (-not (Test-CommandExists 'node')) {
    Write-ErrMsg "未检测到 Node.js / Node.js ('node') was not found on PATH. Please install Node.js >= 22.12.0."
    exit 1
  }

  $nodeVersionRaw = (& node -v).Trim()
  Write-Info "Node.js: $nodeVersionRaw"
  if ($nodeVersionRaw -match '^v(\d+)\.') {
    $nodeMajor = [int]$Matches[1]
    if ($nodeMajor -lt 22) {
      Write-WarnMsg "建议使用 Node.js >= 22.12.0（当前为 $nodeVersionRaw），低版本可能导致 Electron/依赖异常。"
    }
  }

  if (-not (Test-CommandExists 'pnpm')) {
    Write-ErrMsg "未检测到 pnpm / pnpm was not found on PATH. Please enable Corepack or install pnpm."
    exit 1
  }

  $pnpmVersionRaw = (& pnpm -v).Trim()
  Write-Info "pnpm: v$pnpmVersionRaw"

  if (-not (Test-Path -LiteralPath $NodeModulesDir -PathType Container)) {
    Write-ErrMsg "未检测到依赖目录 node_modules / Dependencies not installed."
    Write-Host "  请在仓库根目录运行 / Please run in repo root: pnpm install"
    exit 1
  }

  $needsBuild = $Rebuild.IsPresent -or
    (-not (Test-Path -LiteralPath $DesktopMainJs -PathType Leaf)) -or
    (-not (Test-Path -LiteralPath $McpDaemonJs -PathType Leaf))

  Push-Location $RepoRoot
  try {
    if ($needsBuild) {
      Write-Info "正在构建工作区 TypeScript 产物 / Building workspace packages (pnpm build)..."
      & pnpm build
      if ($LASTEXITCODE -ne 0) {
        Write-ErrMsg "工作区构建失败 / Workspace build failed (exit code $LASTEXITCODE)."
        exit $LASTEXITCODE
      }
      Write-Ok "工作区构建完成 / Workspace build succeeded."
    }

    Write-Info "正在启动 Electron 桌面开发模式 / Starting desktop dev mode (pnpm dev:desktop)..."
    Write-Info "Web 调试地址 / Vite Renderer URL: http://127.0.0.1:5173"
    & pnpm dev:desktop
    exit $LASTEXITCODE
  } finally {
    Pop-Location
  }
}

Write-Info "Bezira Windows Launcher (Mode: $Mode)"

switch ($Mode) {
  'packaged' {
    Invoke-PackagedLaunch
  }
  'dev' {
    Invoke-DevLaunch
  }
  'auto' {
    if (Test-Path -LiteralPath $PackagedExe -PathType Leaf) {
      Invoke-PackagedLaunch
    } else {
      Write-WarnMsg "未检测到已打包可执行文件，自动切换至开发模式 / Packaged app not found, falling back to dev mode."
      Invoke-DevLaunch
    }
  }
}
