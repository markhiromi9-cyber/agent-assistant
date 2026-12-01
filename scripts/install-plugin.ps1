[CmdletBinding()]
param(
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$installer = Join-Path $projectRoot 'scripts\install-plugin.cjs'

$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) {
    throw 'Node.js 22+ is required. Install Node.js, reopen the terminal, and retry.'
}

$argsList = @($installer)
if ($Uninstall) { $argsList += '--uninstall' }
& $node.Source @argsList
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
