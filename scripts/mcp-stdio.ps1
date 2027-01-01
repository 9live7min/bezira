<#
.SYNOPSIS
  Launches Vector Studio MCP Server over stdio transport.
.DESCRIPTION
  Resolves packages/mcp-server/dist/cli-stdio.js from the repository root and
  executes it with Node.js. All diagnostic messages stay off stdout so JSON-RPC
  frames on stdout remain clean.
#>
[CmdletBinding()]
param(
  [string]$File,
  [string]$RuntimeFile,
  [switch]$Local
)

$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$EntryScript = Join-Path $RepoRoot 'packages\mcp-server\dist\cli-stdio.js'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  [Console]::Error.WriteLine('[vector-mcp-stdio] Error: Node.js (`node`) was not found on PATH.')
  exit 1
}

if (-not (Test-Path -LiteralPath $EntryScript -PathType Leaf)) {
  [Console]::Error.WriteLine("[vector-mcp-stdio] Error: Built MCP server not found at '$EntryScript'. Run 'pnpm build' first.")
  exit 1
}

$NodeArgs = @($EntryScript)
if ($File) {
  $NodeArgs += @('--file', $File)
}
if ($RuntimeFile) {
  $NodeArgs += @('--runtime-file', $RuntimeFile)
}
if ($Local) {
  $NodeArgs += '--local'
}

& node @NodeArgs
exit $LASTEXITCODE
