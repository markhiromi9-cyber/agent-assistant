$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $PSScriptRoot
$packagedExe = Join-Path $projectDir 'release\Antigravity-Maid-Widget-win32-x64\Antigravity-Maid-Widget.exe'
if (Test-Path -LiteralPath $packagedExe) {
    Start-Process -FilePath $packagedExe -WorkingDirectory (Split-Path -Parent $packagedExe) -WindowStyle Hidden
    exit
}
$electronExe = Join-Path $projectDir 'node_modules\electron\dist\electron.exe'
$electronInstaller = Join-Path $projectDir 'node_modules\electron\install.js'
if (-not (Test-Path -LiteralPath $electronInstaller)) {
    Write-Host 'Installing dependencies...'
    Push-Location -LiteralPath $projectDir
    try {
        & npm.cmd install
        if ($LASTEXITCODE -ne 0) { throw 'npm install failed.' }
    } finally { Pop-Location }
}
if (-not (Test-Path -LiteralPath $electronExe)) {
    Write-Host 'Downloading the pinned Electron runtime...'
    & node $electronInstaller
    if ($LASTEXITCODE -ne 0) { throw 'Electron runtime installation failed.' }
}
Start-Process -FilePath $electronExe -ArgumentList @('"' + $projectDir + '"') -WorkingDirectory $projectDir -WindowStyle Hidden
