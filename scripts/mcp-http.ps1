<#
.SYNOPSIS
  Launches Vector Studio MCP Daemon (Streamable HTTP + WebSocket live sync).
.DESCRIPTION
  Resolves packages/mcp-server/dist/cli-daemon.js from the repository root and
  starts the loopback Streamable HTTP MCP endpoint (default 127.0.0.1:43110/mcp).
#>
[CmdletBinding()]
param(
  [string]$HostAddress = '127.0.0.1',
  [int]$Port = 43110,
  [string]$File,
  [string]$RuntimeFile,
  [switch]$RequireAuth,
  [string]$Token
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EntryScript = Join-Path $RepoRoot 'packages\mcp-server\dist\cli-daemon.js'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  [Console]::Error.WriteLine('[vector-mcp-http] Error: Node.js (`node`) was not found on PATH.')
  exit 1
}

if (-not (Test-Path -LiteralPath $EntryScript -PathType Leaf)) {
  [Console]::Error.WriteLine("[vector-mcp-http] Error: Built MCP daemon not found at '$EntryScript'. Run 'pnpm build' first.")
  exit 1
}

$NodeArgs = @($EntryScript, '--host', $HostAddress, '--port', "$Port")
if ($File) {
  $NodeArgs += @('--file', $File)
}
if ($RuntimeFile) {
  $NodeArgs += @('--runtime-file', $RuntimeFile)
}
if ($RequireAuth) {
  $NodeArgs += '--require-auth'
}
if ($Token) {
  $NodeArgs += @('--token', $Token)
}

Write-Host "[vector-mcp-http] Starting Vector MCP Streamable HTTP daemon on http://${HostAddress}:${Port}/mcp"
& node @NodeArgs
exit $LASTEXITCODE
