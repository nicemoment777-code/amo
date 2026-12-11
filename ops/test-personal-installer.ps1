# Installer checks use a synthetic key only; no credentials or CRM requests.
$ErrorActionPreference='Stop'
$taskRoot=Split-Path -Parent $PSScriptRoot
$taskArea=Join-Path $taskRoot ('data/installer-unit-'+[guid]::NewGuid().ToString('N'))
$taskPayloadDir=Join-Path $taskArea 'payload'
New-Item -ItemType Directory -Path $taskPayloadDir -Force|Out-Null
Set-Content -LiteralPath (Join-Path $taskPayloadDir 'SnowbrickPrinter.exe') -Value 'synthetic payload; never executed' -Encoding ascii
Add-Type -AssemblyName System.IO.Compression.FileSystem
$taskPayload=Join-Path $taskArea 'payload.zip'
[IO.Compression.ZipFile]::CreateFromDirectory($taskPayloadDir,$taskPayload)
$taskDummy='TEST_ONLY_'+('a'*33)
$taskKeyFile=Join-Path $taskArea 'synthetic-access.txt'
[IO.File]::WriteAllText($taskKeyFile,$taskDummy,[Text.UTF8Encoding]::new($false))
$taskPython=Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'
if (-not (Test-Path -LiteralPath $taskPython)) { $taskPython=(Get-Command python -ErrorAction Stop).Source }
$taskExe=Join-Path $taskArea 'SyntheticSetup.exe'
& $taskPython (Join-Path $taskRoot 'ops/dotnet_compiler.py') --kind installer --payload $taskPayload --token-file $taskKeyFile --output $taskExe --report (Join-Path $taskArea 'references.json')
if ($LASTEXITCODE -ne 0) { throw 'Synthetic installer compilation failed' }
$taskDest=Join-Path $taskArea 'installed'
$taskProfile=Join-Path $taskDest 'test-profile'
$taskPrinting=Join-Path $taskProfile 'printing'
New-Item -ItemType Directory -Path $taskPrinting -Force|Out-Null
Set-Content -LiteralPath (Join-Path $taskProfile 'settings.json') -Value '{"printer":"Saved test printer","startup":true,"paired":false}' -Encoding utf8
Set-Content -LiteralPath (Join-Path $taskPrinting 'state.json') -Value '{"activatedAt":100,"printed":{"123":{}},"uncertain":{"456":{}}}' -Encoding utf8
Set-Content -LiteralPath (Join-Path $taskPrinting 'auto-print.json') -Value '{"enabled":false}' -Encoding utf8
$taskBefore=(Get-FileHash -LiteralPath (Join-Path $taskPrinting 'state.json')).Hash
$taskAutoBefore=(Get-FileHash -LiteralPath (Join-Path $taskPrinting 'auto-print.json')).Hash
$taskProcess=Start-Process -FilePath $taskExe -ArgumentList @('--test-install',$taskDest) -WindowStyle Hidden -Wait -PassThru
if ($taskProcess.ExitCode -ne 0) { throw 'Synthetic installer failed' }
$taskConfig=Get-Content -LiteralPath (Join-Path $taskProfile 'settings.json') -Raw|ConvertFrom-Json
if ($taskConfig.paired -ne $true -or $taskConfig.printer -ne 'Saved test printer' -or $taskConfig.startup -ne $false) { throw 'Settings preservation failed' }
if ((Get-FileHash -LiteralPath (Join-Path $taskPrinting 'state.json')).Hash -ne $taskBefore -or (Get-FileHash -LiteralPath (Join-Path $taskPrinting 'auto-print.json')).Hash -ne $taskAutoBefore) { throw 'Printing history or switch changed' }
Add-Type -AssemblyName System.Security
$taskStored=[IO.File]::ReadAllBytes((Join-Path $taskProfile 'device-key.bin'))
$taskDecoded=[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($taskStored,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser))
if ($taskDecoded -cne $taskDummy) { throw 'Synthetic DPAPI round trip failed' }
$taskShell=New-Object -ComObject WScript.Shell
foreach ($taskLink in @('Desktop/Снегострой — печать этикеток.lnk','StartMenu/Печать СДЭК.lnk')) {
  $taskShortcut=$taskShell.CreateShortcut((Join-Path $taskDest ('test-shortcuts/'+$taskLink)))
  if ($taskShortcut.TargetPath -ne (Join-Path $taskDest 'SnowbrickPrinter.exe')) { throw 'Shortcut failed' }
}
'Synthetic installer OK: preconnected DPAPI key, existing settings/history preserved, autoprint unchanged, both shortcuts valid.'
