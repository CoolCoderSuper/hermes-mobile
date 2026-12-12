#requires -Version 7.2
[CmdletBinding()]
param([switch]$Install, [switch]$SkipInstallDependencies)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$env:ANDROID_HOME ??= Join-Path $env:LOCALAPPDATA 'Android\Sdk'
if (!$env:JAVA_HOME) {
    $jdk = Get-ChildItem "$env:ProgramFiles\Android\openjdk\jdk-21*" -Directory -ErrorAction SilentlyContinue |
        Sort-Object Name -Descending | Select-Object -First 1
    if (!$jdk) { throw 'Set JAVA_HOME to your JDK 21 directory.' }
    $env:JAVA_HOME = $jdk.FullName
}
$keytool = Join-Path $env:JAVA_HOME 'bin\keytool.exe'
$signer = Get-ChildItem "$env:ANDROID_HOME\build-tools\*\apksigner.bat" |
    Where-Object { $_.Directory.Name -as [version] } |
    Sort-Object { [version]$_.Directory.Name } -Descending | Select-Object -First 1
if (!(Test-Path -LiteralPath $keytool) -or !$signer) { throw 'Install JDK 21 and Android SDK Build Tools first.' }

function Invoke-BuildStep([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE) { throw "$Program failed with exit code $LASTEXITCODE." }
}

# A private key per developer. Never fall back to Expo's shared debug key.
function Set-SigningEnvironment {
    if ($env:HERMES_KEYSTORE -or $env:HERMES_KEY_PASSWORD) {
        if (!$env:HERMES_KEYSTORE -or !$env:HERMES_KEY_PASSWORD) { throw 'Provide both HERMES_KEYSTORE and HERMES_KEY_PASSWORD.' }
        $env:HERMES_KEYSTORE = (Resolve-Path -LiteralPath $env:HERMES_KEYSTORE).Path
        return
    }
    $folder = Join-Path $env:USERPROFILE '.hermes-mobile-signing'
    $env:HERMES_KEYSTORE = Join-Path $folder 'release.p12'
    $passwordFile = Join-Path $folder 'password.dpapi'
    if (Test-Path -LiteralPath $passwordFile) {
        if (!(Test-Path -LiteralPath $env:HERMES_KEYSTORE)) { throw "Restore release.p12 in $folder before rebuilding." }
        $password = Get-Content -LiteralPath $passwordFile | ConvertTo-SecureString
        $env:HERMES_KEY_PASSWORD = [pscredential]::new('release', $password).GetNetworkCredential().Password
        return
    }
    if (Test-Path -LiteralPath $env:HERMES_KEYSTORE) { throw 'The release key already exists. Supply its password and path through the environment.' }
    New-Item -ItemType Directory -Force -Path $folder | Out-Null
    $env:HERMES_KEY_PASSWORD = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    Invoke-BuildStep $keytool @('-genkeypair','-keystore',$env:HERMES_KEYSTORE,'-storetype','PKCS12',
        '-storepass:env','HERMES_KEY_PASSWORD','-alias',$env:HERMES_KEY_ALIAS,'-keyalg','RSA',
        '-keysize','3072','-validity','10000','-dname','CN=Hermes Mobile')
    ConvertTo-SecureString $env:HERMES_KEY_PASSWORD -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath $passwordFile
    Write-Warning "Back up the new key and password in $folder before publishing. The password file is tied to this Windows account."
}

$original = @{}
foreach ($name in 'HERMES_KEYSTORE','HERMES_KEY_PASSWORD','HERMES_KEY_ALIAS','HERMES_MOBILE_SHORT_CMAKE','NODE_ENV') {
    $original[$name] = [Environment]::GetEnvironmentVariable($name)
}
Push-Location -LiteralPath $root
try {
    # Install scripts and Expo prebuild do not need the release key password.
    $env:HERMES_KEY_PASSWORD = $null
    if (!$SkipInstallDependencies) { Invoke-BuildStep npm.cmd @('ci','--include=dev','--no-fund','--no-audit') }
    Invoke-BuildStep npm.cmd @('run','typecheck')
    $env:NODE_ENV = 'production'
    Invoke-BuildStep node @('--require','./scripts/expo-windows.cjs','./node_modules/expo/bin/cli','prebuild','--platform','android','--no-install')
    $env:HERMES_KEY_ALIAS ??= 'hermes-mobile'
    $env:HERMES_KEY_PASSWORD = $original.HERMES_KEY_PASSWORD
    Set-SigningEnvironment
    $hash = [Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($root))
    $env:HERMES_MOBILE_SHORT_CMAKE ??= Join-Path $env:USERPROFILE ('.hm-' + [Convert]::ToHexString($hash).Substring(0,8))
    Push-Location android
    try {
        Invoke-BuildStep .\gradlew.bat @(':app:assembleRelease','-Dorg.gradle.jvmargs=-Xmx4096m -XX:MaxMetaspaceSize=768m','-PreactNativeArchitectures=arm64-v8a,x86_64',
            '--init-script',"$PSScriptRoot\release.gradle",'--console=plain','--max-workers=4')
    } finally { Pop-Location }
    $apk = Join-Path $root 'android\app\build\outputs\apk\release\app-release.apk'
    $verification = Invoke-BuildStep $signer.FullName @('verify','--print-certs',$apk)
    $verification
    $cert = & $keytool -exportcert -rfc -keystore $env:HERMES_KEYSTORE -storepass:env HERMES_KEY_PASSWORD -alias $env:HERMES_KEY_ALIAS
    if ($LASTEXITCODE) { throw 'Could not verify the signing certificate.' }
    $env:HERMES_KEY_PASSWORD = $null
    $x509 = [Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPem(($cert -join "`n"))
    $fingerprint = $x509.GetCertHashString('SHA256')
    if (!($verification -match "SHA-256 digest: $fingerprint$")) { throw 'Unexpected signing key.' }
    New-Item -ItemType Directory -Force dist | Out-Null
    $output = Join-Path $root 'dist\Hermes-Mobile-Android.apk'
    Copy-Item -LiteralPath $apk -Destination $output -Force
    Write-Host "Built $output"
    if ($Install) { Invoke-BuildStep "$env:ANDROID_HOME\platform-tools\adb.exe" @('install','-r',$output) }
} finally {
    foreach ($name in $original.Keys) { [Environment]::SetEnvironmentVariable($name,$original[$name]) }
    Pop-Location
}

