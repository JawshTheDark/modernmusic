# Compiles visualizer_tap.exe with the VS 2022 Build Tools. Run: powershell -File native/build.ps1
$ErrorActionPreference = 'Stop'
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { throw 'No Visual Studio C++ build tools found' }
$vcvars = Join-Path $vs 'VC\Auxiliary\Build\vcvars64.bat'
$dir = $PSScriptRoot
$bat = Join-Path $dir '_build.bat'
@"
@echo off
call "$vcvars" >nul
cl /nologo /O2 /EHsc /std:c++17 /DUNICODE /D_UNICODE "$dir\visualizer_tap.cpp" /Fe"$dir\visualizer_tap.exe" /Fo"$dir\visualizer_tap.obj" /link ole32.lib mmdevapi.lib
exit /b %ERRORLEVEL%
"@ | Set-Content -Encoding ascii $bat
cmd /c "$bat"
$code = $LASTEXITCODE
Remove-Item "$dir\visualizer_tap.obj", $bat -ErrorAction SilentlyContinue
if ($code -ne 0) { throw "compile failed ($code)" }
Write-Output "Built $dir\visualizer_tap.exe"
