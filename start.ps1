param(
    [string]$Database = "$env:USERPROFILE\Desktop\scan_config.db",
    [int]$Port = 8765,
    [switch]$PickDatabase,
    [ValidateSet("App", "Browser", "None")]
    [string]$WindowMode = "App",
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$Python = Join-Path $ProjectRoot ".venv\Scripts\python.exe"

function Find-AppBrowser {
    $Candidates = @(
        "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
        "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
        "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
        "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
        "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
    )

    foreach ($Candidate in $Candidates) {
        if ($Candidate -and (Test-Path -LiteralPath $Candidate)) {
            return $Candidate
        }
    }

    foreach ($CommandName in @("chrome.exe", "msedge.exe")) {
        $Command = Get-Command $CommandName -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($Command) {
            return $Command.Source
        }
    }

    return $null
}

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
}

$PreviousErrorActionPreference = $ErrorActionPreference
try {
    $ErrorActionPreference = "Continue"
    & $Python -c "from sqlcipher3 import dbapi2" *> $null
    $DependencyCheckExitCode = $LASTEXITCODE
} finally {
    $ErrorActionPreference = $PreviousErrorActionPreference
}

if ($DependencyCheckExitCode -ne 0) {
    & $Python -m pip install -r (Join-Path $ProjectRoot "requirements.txt")
}

Write-Host "Database: $Database"
Write-Host "Close this window or press Ctrl+C to stop Workflow Viewer."
$AppArguments = @((Join-Path $ProjectRoot "app.py"), "--db", $Database, "--port", $Port)
if ($NoBrowser -or $WindowMode -eq "None") {
    $AppArguments += "--no-browser"
} elseif ($WindowMode -eq "App") {
    $AppBrowser = Find-AppBrowser
    if ($AppBrowser) {
        Write-Host "Window mode: desktop app ($AppBrowser)"
        $AppArguments += @("--app-browser", $AppBrowser)
    } else {
        Write-Warning "Chrome or Edge was not found. Falling back to the default browser."
    }
} else {
    Write-Host "Window mode: default browser"
}
& $Python @AppArguments
