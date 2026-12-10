#requires -Version 5.1
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'start-silent-browser.ps1') -Library
function Assert-Snowbrick { param([bool]$Condition,[string]$Message) if (-not $Condition) { throw $Message } }
$testDirectory = Join-Path ([IO.Path]::GetTempPath()) ('snowbrick-launcher-' + [Guid]::NewGuid().ToString('N'))
try {
    $file = Join-Path $testDirectory 'Default\Preferences'
    Write-SnowbrickJson $file @{ unchanged = @{ flag = $true }; printing = @{ print_preview_sticky_settings = @{ appState = '{"version":2,"selectedDestinationId":"Old printer","mediaSize":{"name":"OLD"},"dpi":{"horizontal_dpi":600},"recentDestinations":[]}' } } }
    Set-SnowbrickPrinterPreferences $testDirectory 'Test label printer'
    $preferences = Read-SnowbrickJson $file
    $state = $preferences.printing.print_preview_sticky_settings.appState | ConvertFrom-Json
    Assert-Snowbrick ($preferences.unchanged.flag -eq $true) 'Unrelated preferences changed'
    Assert-Snowbrick ($state.selectedDestinationId -eq 'Test label printer') 'Selected printer was not persisted'
    Assert-Snowbrick ($state.recentDestinations.Count -eq 1 -and $state.recentDestinations[0].id -eq 'Test label printer') 'Recent printer selection missing'
    Assert-Snowbrick ($state.marginsType -eq 1 -and $state.scaling -eq '100' -and $state.scalingTypePdf -eq 3) 'Label geometry changed'
    Assert-Snowbrick (-not $state.isHeaderFooterEnabled -and -not $state.isDuplexEnabled) 'Unexpected header or duplex'
    Assert-Snowbrick ($null -eq $state.mediaSize -and $null -eq $state.dpi) 'Old printer capabilities were retained'
    $preferences.printing.print_preview_sticky_settings.appState = '{"version":2,"selectedDestinationId":"Test label printer","mediaSize":{"name":"LABEL"}}'
    Write-SnowbrickJson $file $preferences
    Set-SnowbrickPrinterPreferences $testDirectory 'Test label printer'
    $state = (Read-SnowbrickJson $file).printing.print_preview_sticky_settings.appState | ConvertFrom-Json
    Assert-Snowbrick ($state.mediaSize.name -eq 'LABEL') 'Existing paper choice for the same printer was lost'
    Assert-Snowbrick (Test-SnowbrickPrinter 'Test label printer' @('Test label printer')) 'Installed printer rejected'
    Assert-Snowbrick (-not (Test-SnowbrickPrinter 'Missing' @('Test label printer'))) 'Missing printer accepted'
    Assert-Snowbrick (-not (Test-SnowbrickPrinter 'Microsoft Print to PDF' @('Microsoft Print to PDF'))) 'Interactive virtual printer accepted'
    $arguments = Get-SnowbrickLaunchArguments 'C:\Test Folder\Snowbrick User Data'
    Assert-Snowbrick ($arguments -contains '--kiosk-printing') 'Silent print switch absent'
    Assert-Snowbrick ($arguments -contains '--app=https://snowbrick.ru/?silent=1') 'Unexpected app URL'
    Assert-Snowbrick ($arguments[0] -eq '--user-data-dir="C:\Test Folder\Snowbrick User Data"') 'Profile path quoting changed'
    Assert-Snowbrick (-not ($arguments -join ' ' -match 'disable-print-preview|bypass|ignore-certificate|no-sandbox')) 'Unexpected security or print bypass switch'
    # Fake process inventory, never inspect or launch the actual browser during tests.
    function Get-CimInstance { return @([pscustomobject]@{CommandLine='msedge.exe --user-data-dir="C:\Test Folder\Snowbrick User Data" --app=https://snowbrick.ru/?silent=1'}) }
    Assert-Snowbrick (Test-SnowbrickProfileRunning 'C:\Test Folder\Snowbrick User Data') 'Own profile not detected'
    Assert-Snowbrick (-not (Test-SnowbrickProfileRunning 'C:\Other Profile')) 'Another browser profile was treated as ours'
    $commandFile=Join-Path $PSScriptRoot 'start-silent-browser.cmd'
    $commandText=[IO.File]::ReadAllText($commandFile,[Text.Encoding]::UTF8)
    Assert-Snowbrick (-not ($commandText -match 'ExecutionPolicy|Invoke-Expression|EncodedCommand|Get-Content|NoSandbox|no-sandbox|disable-print-preview|ignore-certificate')) 'Unexpected script loading or policy bypass in CMD'
    $commandLine=($commandText -split '\r?\n' | Where-Object { $_.StartsWith('powershell.exe ') })
    Assert-Snowbrick ($commandLine -match '-Command "(.+)"$') 'CMD must use a literal PowerShell command'
    $literal=$Matches[1]
    Assert-Snowbrick ($literal.Length -lt 7500) 'Literal command exceeds the supported CMD size'
    $tokens=$null;$parseErrors=$null
    [void][Management.Automation.Language.Parser]::ParseInput($literal,[ref]$tokens,[ref]$parseErrors)
    Assert-Snowbrick ($parseErrors.Count -eq 0) 'Literal CMD PowerShell syntax is invalid'
    Write-Output 'SILENT_BROWSER_LAUNCHER_TESTS_OK (no browser, printer or Windows settings used)'
}
finally {
    # Only the independently generated test directory is deleted.
    $resolved = [IO.Path]::GetFullPath($testDirectory)
    $temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    if ($resolved.StartsWith($temporaryRoot,[StringComparison]::OrdinalIgnoreCase) -and [IO.Path]::GetFileName($resolved).StartsWith('snowbrick-launcher-') -and [IO.Directory]::Exists($resolved)) { [IO.Directory]::Delete($resolved,$true) }
}
