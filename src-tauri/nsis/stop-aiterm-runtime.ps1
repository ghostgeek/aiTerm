param(
    [ValidateSet('Check', 'Stop')]
    [string]$Mode = 'Stop'
)

$ErrorActionPreference = 'Stop'

$installDir = $env:AITERM_INSTALL_DIR
if ([string]::IsNullOrWhiteSpace($installDir)) {
    exit 0
}

try {
    $root = [System.IO.Path]::GetFullPath($installDir)
    $root = $root.TrimEnd([char[]]@('\', '/'))
    $rootPrefix = $root + [System.IO.Path]::DirectorySeparatorChar
} catch {
    exit 0
}

$excludedProcessId = 0
[void][int]::TryParse($env:AITERM_INSTALLER_PID, [ref]$excludedProcessId)

function Get-AiTermRuntimeProcesses {
    $found = @()
    foreach ($process in @(Get-Process -ErrorAction SilentlyContinue)) {
        if ($process.Id -eq $excludedProcessId) {
            continue
        }
        try {
            $path = $process.Path
        } catch {
            continue
        }
        if ([string]::IsNullOrWhiteSpace($path)) {
            continue
        }
        try {
            $fullPath = [System.IO.Path]::GetFullPath($path)
        } catch {
            continue
        }
        if ($fullPath.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
            $found += $process
        }
    }
    return $found
}

$targets = @(Get-AiTermRuntimeProcesses)
if ($targets.Count -eq 0) {
    exit 0
}

if ($Mode -eq 'Check') {
    $summary = ($targets | ForEach-Object { '{0} ({1})' -f $_.ProcessName, $_.Id }) -join ', '
    Write-Output $summary
    exit 2
}

foreach ($target in $targets) {
    try {
        Stop-Process -Id $target.Id -Force -ErrorAction Stop
    } catch {
        # The retry loop below reports any process that remains alive.
    }
}

$deadline = [DateTime]::UtcNow.AddSeconds(8)
do {
    Start-Sleep -Milliseconds 150
    $remaining = @(Get-AiTermRuntimeProcesses)
    if ($remaining.Count -eq 0) {
        exit 0
    }
} while ([DateTime]::UtcNow -lt $deadline)

$summary = ($remaining | ForEach-Object { '{0} ({1})' -f $_.ProcessName, $_.Id }) -join ', '
Write-Output $summary
exit 1
