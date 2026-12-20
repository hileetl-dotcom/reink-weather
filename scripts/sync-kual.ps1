[CmdletBinding()]
param(
  [string]$RemoteHost   = 'root@192.168.50.109',
  [string]$RemoteDir    = '/mnt/us/extensions/reink-weather',
  [string]$BackupDir    = 'kual-extension-backup',
  [string]$LogPath      = 'logs\sync-kual.log',
  [int]$KeepLogLines    = 50,
  [int]$MaxRetries      = 2,
  [int]$RetryDelaySec   = 2,
  [switch]$SkipSmokeTest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$files = @('README.md', 'menu.json', 'show-weather.sh', 'config.xml')
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Write-SyncLog {
  param(
    [string]$Message,
    [int]$MaxLines = $script:KeepLogLines
  )

  $resolvedLog = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($LogPath)
  $logDir = Split-Path -Parent $resolvedLog
  if ($logDir -and -not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
  }

  $ts = (Get-Date).ToString('yyyy-MM-ddTHH:mm:ssK')
  [IO.File]::AppendAllText($resolvedLog, "[$ts] $Message`n", $utf8NoBom)

  if ($MaxLines -gt 0 -and (Test-Path -LiteralPath $resolvedLog)) {
    $lines = [IO.File]::ReadAllLines($resolvedLog, $utf8NoBom)
    if ($lines.Count -gt $MaxLines) {
      $trimmed = ($lines[-$MaxLines..-1] -join "`n") + "`n"
      [IO.File]::WriteAllText($resolvedLog, $trimmed, $utf8NoBom)
    }
  }
}

function Invoke-NativeRetry {
  param(
    [Parameter(Mandatory)][string]$Label,
    [Parameter(Mandatory)][string[]]$Arguments,
    [string]$Command = 'ssh',
    [int]$MaxRetries = 2,
    [int]$DelaySeconds = 2,
    [switch]$CaptureOutput
  )

  $attempt = 0
  while ($true) {
    $attempt++
    if ($CaptureOutput) {
      $out = & $Command @Arguments
    }
    else {
      & $Command @Arguments
      $out = $null
    }

    if ($LASTEXITCODE -eq 0) {
      return $out
    }

    if ($attempt -gt $MaxRetries) {
      throw "$Label failed after $attempt attempt(s) (exit=$LASTEXITCODE)"
    }

    Write-Warning "$Label failed (exit=$LASTEXITCODE); retrying in ${DelaySeconds}s ($attempt/$MaxRetries)..."
    Start-Sleep -Seconds $DelaySeconds
  }
}

try {
  # 1. 預檢：JSON 與 XML 語法
  $menuPath = (Resolve-Path (Join-Path $BackupDir 'menu.json')).Path
  $xmlPath  = (Resolve-Path (Join-Path $BackupDir 'config.xml')).Path

  Get-Content -Raw $menuPath | ConvertFrom-Json | Out-Null

  $xmlDoc = New-Object System.Xml.XmlDocument
  $xmlDoc.PreserveWhitespace = $true
  $xmlDoc.Load($xmlPath)
  Write-Host 'PRECHECK OK: menu.json (JSON) & config.xml (XML)' -ForegroundColor Green

  # 2. 正規化（無 BOM + LF）並單向同步（含重試）
  foreach ($name in $files) {
    $localPath = (Resolve-Path (Join-Path $BackupDir $name)).Path
    $rawText   = [IO.File]::ReadAllText($localPath)
    $cleanText = $rawText.TrimStart([char]0xFEFF) -replace "`r`n", "`n"
    [IO.File]::WriteAllText($localPath, $cleanText, $utf8NoBom)

    Invoke-NativeRetry `
      -Command 'scp' `
      -Label "scp $name" `
      -MaxRetries $MaxRetries `
      -DelaySeconds $RetryDelaySec `
      -Arguments @('-o', 'ConnectTimeout=6', $localPath, "${RemoteHost}:${RemoteDir}/${name}")

  Invoke-NativeRetry `
    -Command 'ssh' `
    -Label 'chmod 755 show-weather.sh' `
    -MaxRetries $MaxRetries `
    -DelaySeconds $RetryDelaySec `
    -Arguments @('-o', 'ConnectTimeout=6', $RemoteHost, "chmod 755 ${RemoteDir}/show-weather.sh")

  # 3. Base64 遠端腳本：SHA256 與檔案大小核對（含重試）
  $remoteTargets = ($files | ForEach-Object { "${RemoteDir}/$_" }) -join ' '
  $remoteScript  = "for f in $remoteTargets; do set -- `$(sha256sum `"`$f`"); h=`$1; s=`$(wc -c < `"`$f`"); b=`${f##*/}; printf 'HASH|%s|%s\nSIZE|%s|%s\n' `"`$b`" `"`$h`" `"`$b`" `"`$s`"; done"
  $b64           = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($remoteScript))
  $remoteLines   = Invoke-NativeRetry `
    -Command 'ssh' `
    -Label 'remote checksum/size check' `
    -MaxRetries $MaxRetries `
    -DelaySeconds $RetryDelaySec `
    -Arguments @('-o', 'ConnectTimeout=6', $RemoteHost, "printf '%s' '$b64' | base64 -d | sh") `
    -CaptureOutput

  $remoteHash = @{}
  $remoteSize = @{}
  foreach ($line in $remoteLines) {
    if ($line -match '^HASH\|([^|]+)\|([0-9a-f]{64})$') {
      $remoteHash[$matches[1]] = $matches[2].ToLower()
    }
    elseif ($line -match '^SIZE\|([^|]+)\|(\d+)$') {
      $remoteSize[$matches[1]] = [int64]$matches[2]
    }
  }

  $results = foreach ($name in $files) {
    $localPath  = (Resolve-Path (Join-Path $BackupDir $name)).Path
    $localBytes = [int64](Get-Item -LiteralPath $localPath).Length
    $localHash  = (Get-FileHash -Algorithm SHA256 -LiteralPath $localPath).Hash.ToLower()

    $rHash  = if ($remoteHash.ContainsKey($name)) { $remoteHash[$name] } else { $null }
    $rBytes = if ($remoteSize.ContainsKey($name)) { $remoteSize[$name] } else { $null }

    $hashMatch = ($null -ne $rHash -and $localHash -eq $rHash)
    $sizeMatch = ($null -ne $rBytes -and $localBytes -eq $rBytes)

    [PSCustomObject]@{
      File        = $name
      Match       = ($hashMatch -and $sizeMatch)
      LocalBytes  = $localBytes
      RemoteBytes = if ($null -ne $rBytes) { $rBytes } else { -1 }
      LocalSha    = $localHash.Substring(0, 12)
      RemoteSha   = if ($rHash) { $rHash.Substring(0, 12) } else { 'MISSING' }
    }
  }

  $results | Format-Table -AutoSize
  if ($results | Where-Object { -not $_.Match }) {
    throw 'SHA256 or byte-size mismatch detected; aborting smoke test.'
  }

  # 4. 煙霧測試：once -> restore -> activeApp
  $smokeStatus = 'SKIPPED'
  if (-not $SkipSmokeTest) {
    $remoteCmd = "${RemoteDir}/show-weather.sh once && sleep 2 && ${RemoteDir}/show-weather.sh restore && echo '---LOG---' && tail -n 12 /tmp/reink-kual.log && echo '---APP---' && (lipc-get-prop com.lab126.appmgrd activeApp 2>/dev/null || grep -oE 'activeApp=[^ ]+' /tmp/reink-kual.log | tail -n 1)"
    $smokeOut  = Invoke-NativeRetry `
      -Command 'ssh' `
      -Label 'smoke test' `
      -MaxRetries 0 `
      -DelaySeconds $RetryDelaySec `
      -Arguments @('-o', 'ConnectTimeout=6', $RemoteHost, $remoteCmd) `
      -CaptureOutput
    $smokeOut | ForEach-Object { Write-Host $_ }
    $smokeStatus = 'OK'
  }

  $summary = ($results | ForEach-Object { "$($_.File):$($_.LocalBytes)B/$($_.LocalSha)" }) -join ','
  Write-SyncLog "STATUS=OK HOST=$RemoteHost DIR=$RemoteDir SMOKE=$smokeStatus FILES=[$summary]"
}
catch {
  $errMsg = $_.Exception.Message -replace "[\r\n]+", ' '
  Write-SyncLog "STATUS=FAILED HOST=$RemoteHost DIR=$RemoteDir ERROR=$errMsg"
  throw
}
