#requires -Version 5.1
param(
    [switch]$Configure,
    [switch]$Library
)

# Only this launcher-owned profile is changed. Windows defaults and Edge policies are untouched.
$ErrorActionPreference = 'Stop'

function ConvertTo-SnowbrickMap {
    param($Value)
    if ($Value -is [System.Collections.IDictionary]) {
        $result = @{}
        foreach ($key in $Value.Keys) { $result[$key] = ConvertTo-SnowbrickMap $Value[$key] }
        return $result
    }
    if ($Value -is [System.Management.Automation.PSCustomObject]) {
        $result = @{}
        foreach ($property in $Value.PSObject.Properties) { $result[$property.Name] = ConvertTo-SnowbrickMap $property.Value }
        return $result
    }
    if ($Value -is [System.Collections.IEnumerable] -and $Value -isnot [string]) {
        $values = New-Object System.Collections.ArrayList
        foreach ($entry in $Value) { [void]$values.Add((ConvertTo-SnowbrickMap $entry)) }
        return ,$values.ToArray()
    }
    return $Value
}

function Read-SnowbrickJson {
    param([string]$File)
    if (-not [IO.File]::Exists($File)) { return @{} }
    try { return ConvertTo-SnowbrickMap ([IO.File]::ReadAllText($File, [Text.Encoding]::UTF8) | ConvertFrom-Json) }
    catch { throw 'Не удалось прочитать настройки отдельного браузера Snowbrick. Файл не изменён.' }
}

function Write-SnowbrickJson {
    param([string]$File, $Value)
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($File))
    $temporary = $File + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
    try {
        $json = ConvertTo-Json -InputObject $Value -Depth 80 -Compress
        [IO.File]::WriteAllText($temporary, $json, (New-Object Text.UTF8Encoding($false)))
        if ([IO.File]::Exists($File)) { [IO.File]::Replace($temporary, $File, [NullString]::Value) }
        else { [IO.File]::Move($temporary, $File) }
    }
    finally { if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) } }
}

function Get-SnowbrickEdge {
    foreach ($base in @(${env:ProgramFiles(x86)},$env:ProgramFiles,$env:LOCALAPPDATA)) {
        if ($base) {
            $candidate=Join-Path $base 'Microsoft\Edge\Application\msedge.exe'
            if ([IO.File]::Exists($candidate)) { return $candidate }
        }
    }
    throw 'Microsoft Edge не найден. Установите обычный Microsoft Edge с сайта Microsoft и повторите запуск.'
}

function Test-SnowbrickProfileRunning {
    param([string]$Directory)
    # Read command lines only to identify our own profile; never log them or stop other browsers.
    try { $processes = Get-CimInstance -ClassName Win32_Process -Filter "Name='msedge.exe'" -ErrorAction Stop }
    catch { throw 'Не удалось проверить, закрыт ли отдельный браузер Snowbrick. Настройки не изменены.' }
    foreach ($process in $processes) {
        if ($process.CommandLine -match '--user-data-dir=(?:"([^"]+)"|([^\s]+))') {
            $found = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
            if ([string]::Equals($found.TrimEnd('\'), $Directory.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) { return $true }
        }
    }
    return $false
}

function Get-SnowbrickInstalledPrinters {
    Add-Type -AssemblyName System.Drawing
    $names = @([System.Drawing.Printing.PrinterSettings]::InstalledPrinters | ForEach-Object { [string]$_ })
    if (-not $names.Count) { throw 'Windows не сообщает ни одного установленного принтера. Подключите принтер и установите его обычный драйвер.' }
    return $names
}

function Test-SnowbrickPrinter {
    param([string]$Name, [string[]]$Installed)
    if ([string]::IsNullOrWhiteSpace($Name) -or $Installed -notcontains $Name) { return $false }
    # These destinations ask for a filename/recipient, so they cannot print labels unattended.
    return $Name -notmatch '^(Microsoft Print to PDF|Microsoft XPS Document Writer|Fax|OneNote(?:.*)|Send To OneNote(?:.*))$'
}

function Set-SnowbrickPrinterPreferences {
    param([string]$Directory, [string]$PrinterName)
    if ([string]::IsNullOrWhiteSpace($PrinterName)) { throw 'Не выбран принтер этикеток.' }
    $file = Join-Path $Directory 'Default\Preferences'
    $preferences = Read-SnowbrickJson $file
    if (-not ($preferences -is [System.Collections.IDictionary])) { throw 'Некорректный файл настроек отдельного браузера.' }
    if (-not ($preferences.printing -is [System.Collections.IDictionary])) { $preferences.printing = @{} }
    if (-not ($preferences.printing.print_preview_sticky_settings -is [System.Collections.IDictionary])) { $preferences.printing.print_preview_sticky_settings = @{} }
    $sticky = $preferences.printing.print_preview_sticky_settings
    $state = @{}
    if ($sticky.appState) {
        try { $state = ConvertTo-SnowbrickMap ($sticky.appState | ConvertFrom-Json) }
        catch { throw 'Не удалось прочитать параметры печати Snowbrick. Настройки не изменены.' }
        if (-not ($state -is [System.Collections.IDictionary])) { throw 'Некорректные параметры печати отдельного браузера.' }
    }
    $previous = $state.selectedDestinationId
    if (-not $previous -and $state.recentDestinations.Count) { $previous = $state.recentDestinations[0].id }
    if ($previous -and $previous -ne $PrinterName) {
        foreach ($key in @('mediaSize','dpi','vendorOptions')) { [void]$state.Remove($key) }
    }
    $state.version = 2
    $state.selectedDestinationId = $PrinterName
    $state.recentDestinations = @(@{ id = $PrinterName; origin = 'local'; account = '' })
    $state.isHeaderFooterEnabled = $false
    $state.isCssBackgroundEnabled = $true
    $state.isLandscapeEnabled = $false
    $state.isDuplexEnabled = $false
    $state.pagesPerSheet = 1
    $state.copies = 1
    $state.marginsType = 1
    $state.scaling = '100'
    # Current Chromium: ACTUAL_SIZE=3; older Chromium: CUSTOM=3 with scaling=100.
    $state.scalingType = 3
    $state.scalingTypePdf = 3
    $sticky.appState = ConvertTo-Json -InputObject $state -Depth 60 -Compress
    Write-SnowbrickJson $file $preferences
}

function Select-SnowbrickPrinter {
    param([string[]]$Printers, [string]$Selected)
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    [Windows.Forms.Application]::EnableVisualStyles()
    $form = New-Object Windows.Forms.Form
    $form.Text = 'Snowbrick — автоматическая печать'
    $form.ClientSize = New-Object Drawing.Size(560, 250)
    $form.StartPosition = 'CenterScreen'
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false; $form.MinimizeBox = $false
    $label = New-Object Windows.Forms.Label
    $label.Text = "Выберите один принтер для всех этикеток Snowbrick.`r`nНа него будут отправляться новые задания без окна подтверждения."
    $label.SetBounds(20, 18, 520, 47)
    $combo = New-Object Windows.Forms.ComboBox
    $combo.DropDownStyle = 'DropDownList'
    $combo.SetBounds(20, 76, 520, 28)
    $combo.DropDownWidth = 690
    [void]$combo.Items.AddRange([object[]]$Printers)
    if ($Selected -and $Printers -contains $Selected) { $combo.SelectedItem = $Selected }
    else { $combo.SelectedIndex = 0 }
    $hint = New-Object Windows.Forms.Label
    $hint.Text = "Проверьте формат этикетки в обычных настройках этого принтера Windows.`r`nПринтер Windows по умолчанию и обычный браузер не изменяются."
    $hint.SetBounds(20, 118, 520, 44)
    $ok = New-Object Windows.Forms.Button
    $ok.Text = 'Выбрать и открыть'; $ok.SetBounds(218, 190, 172, 34)
    $cancel = New-Object Windows.Forms.Button
    $cancel.Text = 'Отмена'; $cancel.SetBounds(402, 190, 138, 34)
    $cancel.DialogResult = [Windows.Forms.DialogResult]::Cancel
    $ok.Add_Click({
        if (-not (Test-SnowbrickPrinter ([string]$combo.SelectedItem) $Printers)) {
            [void][Windows.Forms.MessageBox]::Show('Выберите установленный принтер этикеток. PDF, XPS, факс и OneNote не подходят для печати без диалога.', 'Выбор принтера')
            return
        }
        $form.Tag = [string]$combo.SelectedItem
        $form.DialogResult = [Windows.Forms.DialogResult]::OK
        $form.Close()
    })
    $form.Controls.AddRange([Windows.Forms.Control[]]@($label,$combo,$hint,$ok,$cancel))
    $form.AcceptButton = $ok; $form.CancelButton = $cancel
    try { if ($form.ShowDialog() -eq [Windows.Forms.DialogResult]::OK) { return [string]$form.Tag } }
    finally { $form.Dispose() }
    return $null
}

function Get-SnowbrickLaunchArguments {
    param([string]$Directory)
    if ($Directory -match '["\r\n]' -or -not [IO.Path]::IsPathRooted($Directory)) { throw 'Некорректная папка отдельного браузера.' }
    $profileArgument = '--user-data-dir="' + $Directory.TrimEnd('\') + '"'
    return @($profileArgument, '--kiosk-printing', '--no-first-run', '--no-default-browser-check', '--app=https://snowbrick.ru/?silent=1')
}

function Start-SnowbrickBrowser {
    param([switch]$ChoosePrinter)
    Add-Type -AssemblyName System.Windows.Forms
    $edge = Get-SnowbrickEdge
    $root = Join-Path $env:LOCALAPPDATA 'SnowbrickBrowser'
    $directory = [IO.Path]::GetFullPath((Join-Path $root 'User Data'))
    $configurationFile = Join-Path $root 'printer.json'
    $configuration = Read-SnowbrickJson $configurationFile
    $printers = @(Get-SnowbrickInstalledPrinters)
    $printer = [string]$configuration.printer
    if (Test-SnowbrickProfileRunning $directory) {
        $message = if ($ChoosePrinter) { 'Закройте отдельное окно Snowbrick, затем снова запустите этот файл с -Configure. Текущую печать программа не прерывает.' } else { 'Отдельный браузер Snowbrick уже открыт. Используйте его окно; вторая копия не запускается.' }
        [void][Windows.Forms.MessageBox]::Show($message, 'Snowbrick')
        return
    }
    if ($ChoosePrinter -or -not (Test-SnowbrickPrinter $printer $printers)) {
        $printer = Select-SnowbrickPrinter $printers $printer
        if (-not $printer) { return }
    }
    # A second launcher cannot change the same closed profile concurrently.
    $mutex = New-Object Threading.Mutex($false, 'Local\SnowbrickSilentBrowserConfiguration')
    $locked = $false
    try {
        $locked = $mutex.WaitOne(0)
        if (-not $locked) { throw 'Настройка Snowbrick уже открыта. Завершите выбор в первом окне.' }
        if (Test-SnowbrickProfileRunning $directory) { throw 'Snowbrick уже запущен. Настройки не изменены.' }
        if (-not (Test-SnowbrickPrinter $printer @(Get-SnowbrickInstalledPrinters))) { throw 'Выбранный принтер больше не установлен. Подключите его и повторите настройку.' }
        Set-SnowbrickPrinterPreferences $directory $printer
        Write-SnowbrickJson $configurationFile @{ version = 1; printer = $printer }
        # This is the intentional visible browser requested by the owner, not a background helper.
        Start-Process -FilePath $edge -ArgumentList (Get-SnowbrickLaunchArguments $directory) -WindowStyle Normal
    }
    finally { if ($locked) { $mutex.ReleaseMutex() }; $mutex.Dispose() }
}

if (-not $Library) {
    try { Start-SnowbrickBrowser -ChoosePrinter:$Configure }
    catch {
        Add-Type -AssemblyName System.Windows.Forms
        [void][Windows.Forms.MessageBox]::Show($_.Exception.Message, 'Не удалось открыть Snowbrick', [Windows.Forms.MessageBoxButtons]::OK, [Windows.Forms.MessageBoxIcon]::Error)
        exit 1
    }
}
