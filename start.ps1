param(
    [string]$Database = "$env:USERPROFILE\Desktop\scan_config.db",
    [int]$Port = 8765,
    [switch]$PickDatabase,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$Python = Join-Path $ProjectRoot ".venv\Scripts\python.exe"

if ($PickDatabase) {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.Application]::EnableVisualStyles()

    $Dialog = New-Object System.Windows.Forms.OpenFileDialog
    $Dialog.Title = "Select scan_config.db"
    $Dialog.Filter = "scan_config.db|scan_config.db|SQLite databases (*.db)|*.db|All files (*.*)|*.*"
    $Dialog.FileName = "scan_config.db"
    $Dialog.CheckFileExists = $true
    $Dialog.Multiselect = $false

    $DesktopPath = [Environment]::GetFolderPath("Desktop")
    if (Test-Path -LiteralPath $DesktopPath) {
        $Dialog.InitialDirectory = $DesktopPath
    }

    if ($Dialog.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) {
        $Dialog.Dispose()
        Write-Host "Database selection canceled."
        exit 0
    }

    $Database = $Dialog.FileName
    $Dialog.Dispose()
}

if (-not (Test-Path -LiteralPath $Python)) {
    python -m venv (Join-Path $ProjectRoot ".venv")
    & $Python -m pip install -r (Join-Path $ProjectRoot "requirements.txt")
}

Write-Host "Database: $Database"
Write-Host "Close this window or press Ctrl+C to stop Workflow Viewer."
$AppArguments = @((Join-Path $ProjectRoot "app.py"), "--db", $Database, "--port", $Port)
if ($NoBrowser) {
    $AppArguments += "--no-browser"
}
& $Python @AppArguments
