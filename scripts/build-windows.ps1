#requires -Version 7.2
[CmdletBinding()]
param([string]$Compiler)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$out = Join-Path $root 'dist\windows'
if (!$Compiler) {
    $Compiler = @(
        (Get-Command ISCC.exe -ErrorAction SilentlyContinue).Source
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
}
if (!$Compiler) { throw 'Install Inno Setup 6 or pass -Compiler with the full path to ISCC.exe.' }
$version = (Get-Content "$root\app.json" -Raw | ConvertFrom-Json).expo.version
New-Item -ItemType Directory -Force $out | Out-Null

function Write-Notices([string]$Destination) {
    Copy-Item -LiteralPath "$root\LICENSE" -Destination $Destination -Force
    $modules = go list -deps -f '{{with .Module}}{{if not .Main}}{{.Dir}}{{end}}{{end}}' . | Sort-Object -Unique
    if ($LASTEXITCODE) { throw 'Could not list companion dependencies.' }
    $goRoot = go env GOROOT
    if ($LASTEXITCODE) { throw 'Could not find the Go toolchain license.' }
    foreach ($module in @($modules) + $goRoot) {
        $files = Get-ChildItem -LiteralPath $module -File |
            Where-Object { $_.Name -match '^(LICEN[CS]E|COPYING|NOTICE)([.-]|$)' }
        if (!$files) { throw "No license file found in $module. Check the dependency before packaging." }
        Add-Content -LiteralPath $Destination -Value "`n$(Split-Path $module -Leaf)`n"
        foreach ($file in $files) {
            Get-Content -LiteralPath $file.FullName -Raw | Add-Content -LiteralPath $Destination
        }
    }
}

$oldCgo, $oldArch, $oldOS = $env:CGO_ENABLED, $env:GOARCH, $env:GOOS
Push-Location -LiteralPath "$root\companion"
try {
    $env:CGO_ENABLED = '0'
    $env:GOARCH = 'amd64'
    $env:GOOS = 'windows'
    go test ./...
    if ($LASTEXITCODE) { throw 'Companion tests failed.' }
    go run github.com/tc-hib/go-winres@v0.3.3 make --in winres.json --out resource --arch amd64
    if ($LASTEXITCODE) { throw 'Could not embed the Windows icon.' }
    go build -trimpath -ldflags '-s -w -H windowsgui' -o "$out\HermesMobile.exe" .
    if ($LASTEXITCODE) { throw 'Go build failed.' }
    Write-Notices (Join-Path $out 'Notices.txt')
    & $Compiler /Q "/DAppVersion=$version" setup.iss
    if ($LASTEXITCODE) { throw 'Inno Setup failed.' }
    Write-Host "Built $root\dist\Hermes-Mobile-Setup.exe"
} finally {
    $env:CGO_ENABLED, $env:GOARCH, $env:GOOS = $oldCgo, $oldArch, $oldOS
    Pop-Location
}
