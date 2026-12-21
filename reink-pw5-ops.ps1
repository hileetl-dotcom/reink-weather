[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("trial", "check", "restore", "sync-config")]
    [string]$Mode,

    [string]$HostIp = "192.168.50.109",
    [string]$RemoteDir = "/var/local/reink-weather",
    [string]$BackupFile = ".\reink-backup_20261219_1605.tar.gz",
    [string]$LocalConfigFile = ".\config.json",
    [int]$DurationSec = 60,
    [ValidateRange(0, 100)]
    [int]$KeepBackups = 5,
    [switch]$ShowDiff,
    [switch]$ConfirmSync,
    [switch]$DryRun,
    [switch]$CheckConfig,
    [switch]$SkipConfigCheck,
    [switch]$ForceRestore,
    [switch]$UpdateBaseline
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$Target = "root@$HostIp"
$RemoteBin = "$RemoteDir/bin/reink-standalone"
$RemoteCfg = "$RemoteDir/config.json"
$ReportPath = "/tmp/trial-result.json"

function Invoke-KindleSsh {
    param([string]$Command)
    ssh $Target $Command
    if ($LASTEXITCODE -ne 0) {
        throw "SSH command failed (exit code $LASTEXITCODE): $Command"
    }
}

function Test-LocalConfigJson {
    param(
        [string]$Path,
        [switch]$Required
    )
    if (-not (Test-Path -LiteralPath $Path)) {
        if ($Required) {
            throw "Local config file not found: $Path"
        }
        Write-Host "[local-config] Skipped (not found): $Path"
        return
    }
    Write-Host "[local-config] Validating JSON syntax in $Path ..."
    $raw = Get-Content -LiteralPath $Path -Raw -Encoding utf8
    try {
        $null = $raw | ConvertFrom-Json -ErrorAction Stop
    }
    catch {
        throw "Local config JSON syntax error in ${Path}: $($_.Exception.Message)"
    }
    Write-Host "[local-config] JSON OK: $Path"
}

function Show-ConfigDiffHint {
    param(
        [string]$LocalPath,
        [string]$TargetHost,
        [string]$RemotePath,
        [switch]$Detailed
    )
    $tmpRemote = Join-Path $env:TEMP ("reink-remote-cfg-" + [guid]::NewGuid().ToString("N") + ".json")
    try {
        scp -q "${TargetHost}:$RemotePath" $tmpRemote 2>$null
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $tmpRemote)) {
            Write-Host "[sync-config] Diff hint: remote $RemotePath not found (initial sync)."
            return
        }
        $localLines = Get-Content -LiteralPath $LocalPath -Encoding utf8
        $remoteLines = Get-Content -LiteralPath $tmpRemote -Encoding utf8
        $diffs = Compare-Object -ReferenceObject $remoteLines -DifferenceObject $localLines

        if (-not $diffs) {
            Write-Host "[sync-config] Diff hint: local and remote config are identical."
            return
        }

        $added = ($diffs | Where-Object SideIndicator -eq "=>").Count
        $removed = ($diffs | Where-Object SideIndicator -eq "<=").Count
        Write-Host "[sync-config] Diff hint: $added line(s) added/changed in local, $removed line(s) removed from remote."

        if ($Detailed) {
            $diffs | ForEach-Object {
                $prefix = if ($_.SideIndicator -eq "=>") { "+ " } else { "- " }
                Write-Host ("  " + $prefix + $_.InputObject)
            }
        }
        else {
            Write-Host "[sync-config] Tip: pass -ShowDiff to inspect line-by-line differences before syncing."
        }
    }
    finally {
        if (Test-Path -LiteralPath $tmpRemote) {
            Remove-Item -LiteralPath $tmpRemote -Force -ErrorAction SilentlyContinue
        }
    }
}

function Invoke-RemoteConfigCheck {
    Write-Host "[config-check] Validating $RemoteCfg and fonts on $Target ..."
    $cmd = "test -x '$RemoteBin' && test -f '$RemoteCfg' && " +
           "if '$RemoteBin' --help 2>&1 | grep -q -- '--check-config'; then " +
           "'$RemoteBin' --config '$RemoteCfg' --check-config; " +
           "else echo 'WARN: --check-config unsupported, checking JSON/dirs only'; ls -la '$RemoteDir/fonts' 2>&1 || true; fi"
    Invoke-KindleSsh $cmd
}

switch ($Mode) {
    "trial" {
        if (-not $SkipConfigCheck) {
            Test-LocalConfigJson -Path $LocalConfigFile
            Invoke-RemoteConfigCheck
        }
        Write-Host "[trial] Running $DurationSec s --keep-gui trial on $Target ..."
        $remoteCmd = "$RemoteBin --config $RemoteCfg --daemon --trial --no-rtc-mem --keep-gui --max-duration $DurationSec --trial-report $ReportPath; " +
                     "echo '---REPORT---'; cat $ReportPath 2>&1 || true; rm -f $ReportPath; " +
                     "echo '---PS---'; ps | grep -E 'reink|lipc' || true"
        Invoke-KindleSsh $remoteCmd
        Write-Host "[trial] Note: --keep-gui sets restored=false. If weather overlay remains, close/reopen cover or toggle power button."
    }

    "check" {
        Write-Host "[check] Checking processes, temp report, and local backup..."
        Invoke-KindleSsh "ps | grep -E 'reink|lipc' || true; ls -la $ReportPath 2>&1 || true; uptime"
        if ($CheckConfig) {
            Test-LocalConfigJson -Path $LocalConfigFile
            Invoke-RemoteConfigCheck
        }
        if (-not (Test-Path -LiteralPath $BackupFile)) {
            throw "Backup file not found: $BackupFile"
        }
        Get-Item -LiteralPath $BackupFile | Select-Object Name, Length, LastWriteTime
    }

    "restore" {
        if (-not (Test-Path -LiteralPath $BackupFile)) {
            throw "Backup file not found: $BackupFile"
        }
        if (-not $SkipConfigCheck) {
            Test-LocalConfigJson -Path $LocalConfigFile
        }
        if (-not $ForceRestore) {
            $confirm = Read-Host "Restore $BackupFile to $Target`:$RemoteDir ? (type YES to continue)"
            if ($confirm -ne "YES") {
                Write-Host "Restore cancelled."
                return
            }
        }
        $remoteArchive = "/tmp/reink-restore.tar.gz"
        Write-Host "[restore] Uploading $BackupFile ..."
        scp $BackupFile "${Target}:$remoteArchive"
        if ($LASTEXITCODE -ne 0) {
            throw "SCP upload failed (exit code $LASTEXITCODE)"
        }
        Write-Host "[restore] Extracting into $RemoteDir ..."
        Invoke-KindleSsh "tar -xzf $remoteArchive -C $RemoteDir && rm -f $remoteArchive"
        if ($CheckConfig -or (-not $SkipConfigCheck)) {
            Invoke-RemoteConfigCheck
        }
    }

    "sync-config" {
        Test-LocalConfigJson -Path $LocalConfigFile -Required
        Show-ConfigDiffHint -LocalPath $LocalConfigFile -TargetHost $Target -RemotePath $RemoteCfg -Detailed:$ShowDiff

        $stamp = Get-Date -Format "yyyyMMdd_HHmmss"
        $remoteBackup = "$RemoteDir/config.json.bak.$stamp"
        $remoteStage = "/tmp/reink-config-$stamp.json"

        if ($DryRun) {
            Write-Host "[sync-config] DryRun: would backup $RemoteCfg -> $remoteBackup"
            Write-Host "[sync-config] DryRun: would upload $LocalConfigFile -> $Target`:$remoteStage and atomically move to $RemoteCfg"
            if ($KeepBackups -gt 0) {
                Write-Host "[sync-config] DryRun: would prune config.json.bak.* keeping latest $KeepBackups"
            }
            return
        }

        if ($ConfirmSync) {
            $confirm = Read-Host "Sync $LocalConfigFile to $Target`:$RemoteCfg ? (type YES to continue)"
            if ($confirm -ne "YES") {
                Write-Host "[sync-config] Cancelled."
                return
            }
        }

        Write-Host "[sync-config] Backing up remote $RemoteCfg to $remoteBackup ..."
        Invoke-KindleSsh "if [ -f '$RemoteCfg' ]; then cp '$RemoteCfg' '$remoteBackup'; fi"

        Write-Host "[sync-config] Uploading $LocalConfigFile to $Target`:$remoteStage ..."
        scp $LocalConfigFile "${Target}:$remoteStage"
        if ($LASTEXITCODE -ne 0) {
            throw "SCP upload failed (exit code $LASTEXITCODE)"
        }

        Write-Host "[sync-config] Applying config atomically ..."
        Invoke-KindleSsh "mv -f '$remoteStage' '$RemoteCfg'"

        try {
            Invoke-RemoteConfigCheck
        }
        catch {
            Write-Warning "[sync-config] Remote check failed; rolling back $RemoteCfg from $remoteBackup ..."
            ssh $Target "if [ -f '$remoteBackup' ]; then mv -f '$remoteBackup' '$RemoteCfg'; fi" | Out-Null
            throw
        }

        if ($KeepBackups -gt 0) {
            $keepPlusOne = $KeepBackups + 1
            Write-Host "[sync-config] Pruning old backups (keeping latest $KeepBackups) ..."
            $pruneCmd = "ls -1t '$RemoteDir'/config.json.bak.* 2>/dev/null | tail -n +$keepPlusOne | xargs -r rm -f; " +
                        "ls -1t '$RemoteDir'/config.json.bak.* 2>/dev/null || true"
            Invoke-KindleSsh $pruneCmd
        }

        Write-Host "[sync-config] Done. Backup kept at $remoteBackup"

        if ($KeepBackups -gt 0) {
            $backupDir = Split-Path -Parent (Resolve-Path -LiteralPath $BackupFile).Path
            Invoke-BackupRotation -BackupDir $backupDir -Filter 'reink-backup_*.tar.gz' -KeepBackups $KeepBackups -DryRun:$DryRun
        }

        if ($UpdateBaseline -and -not $DryRun) {
            $baselineTarget = Join-Path (Split-Path -Parent $LocalConfigFile) "config.baseline.json"
            Copy-Item -LiteralPath $LocalConfigFile -Destination $baselineTarget -Force
            Write-Host "[sync-config] Baseline updated: $baselineTarget"
        }
    }
}

function Invoke-BackupRotation {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [string]$BackupDir,

        [Parameter(Mandatory = $true)]
        [string]$Filter,

        [Parameter(Mandatory = $true)]
        [ValidateRange(0, 100)]
        [int]$KeepBackups,

        [switch]$DryRun
    )

    if ($KeepBackups -eq 0) {
        Write-Verbose "KeepBackups is 0; skipping backup rotation."
        return
    }

    if (-not (Test-Path -LiteralPath $BackupDir -PathType Container)) {
        Write-Verbose "Backup directory not found: $BackupDir"
        return
    }

    $backups = @(
        Get-ChildItem -LiteralPath $BackupDir -Filter $Filter -File -ErrorAction Stop |
            Sort-Object -Property @{ Expression = 'LastWriteTime'; Descending = $true }, @{ Expression = 'Name'; Descending = $true }
    )

    if ($backups.Count -le $KeepBackups) {
        Write-Verbose "Backup count ($($backups.Count)) within KeepBackups ($KeepBackups)."
        return
    }

    $toRemove = $backups | Select-Object -Skip $KeepBackups

    foreach ($item in $toRemove) {
        if ($DryRun) {
            Write-Host "[DryRun] Would remove old backup: $($item.FullName)"
        }
        else {
            Remove-Item -LiteralPath $item.FullName -Force -ErrorAction Stop
            Write-Host "Removed old backup: $($item.FullName)"
        }
    }
}
