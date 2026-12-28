param(
    [string]$SdkRoot = $env:ANDROID_HOME,
    [string]$JavaHome = $env:JAVA_HOME
)
$ErrorActionPreference = 'Stop'
if (-not $SdkRoot -or -not $JavaHome) { throw 'Please set ANDROID_HOME and JAVA_HOME first.' }
$root = Split-Path $PSScriptRoot -Parent
$env:JAVA_HOME = $JavaHome
$env:PATH = "$JavaHome\bin;$env:PATH"
$tools = Get-ChildItem (Join-Path $SdkRoot 'build-tools') -Directory | Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
if (-not $tools) { throw 'Android build tools are missing.' }
$inputFile = Join-Path $root 'android\app\build\outputs\apk\release\app-release-unsigned.apk'
if (-not (Test-Path -LiteralPath $inputFile)) { throw 'Run the release Gradle build first.' }
$output = Join-Path $root 'release'
New-Item -ItemType Directory -Path $output -Force | Out-Null
& (Join-Path $tools.FullName 'zipalign.exe') -f -P 16 4 $inputFile (Join-Path $output 'aligned.apk')
if ($LASTEXITCODE) { throw 'APK alignment failed.' }
$password = Join-Path $root 'signing\store-password.txt'
& (Join-Path $tools.FullName 'apksigner.bat') sign --ks (Join-Path $root 'signing\framegif-release.jks') --ks-key-alias framegif --ks-pass "file:$password" --out (Join-Path $output '口袋妖怪.apk') (Join-Path $output 'aligned.apk')
if ($LASTEXITCODE) { throw 'APK signing failed.' }
& (Join-Path $tools.FullName 'apksigner.bat') verify --verbose --print-certs (Join-Path $output '口袋妖怪.apk')
if ($LASTEXITCODE) { throw 'APK signature verification failed.' }
Get-FileHash -LiteralPath (Join-Path $output '口袋妖怪.apk') -Algorithm SHA256

