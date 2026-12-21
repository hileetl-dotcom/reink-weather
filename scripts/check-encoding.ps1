#Requires -Version 5.1
[CmdletBinding()]
param(
    [switch]$ShowAll
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = (git rev-parse --show-toplevel 2>$null)
if (-not $repoRoot) {
    throw "Not inside a Git repository."
}
$repoRoot = $repoRoot.Trim() -replace "/", "\"
$utf8Strict = New-Object System.Text.UTF8Encoding($false, $true)

$trackedFiles = git -C $repoRoot ls-files -- "*.ps1" "*.sh" "*.md"
if (-not $trackedFiles) {
    Write-Output "No tracked .ps1, .sh, or .md files found."
    exit 0
}

$results = foreach ($relPath in $trackedFiles) {
    $fullPath = Join-Path $repoRoot ($relPath -replace "/", "\")
    if (-not (Test-Path -LiteralPath $fullPath)) {
        [PSCustomObject]@{
            File       = $relPath
            HasUtf8Bom = $false
            ValidUtf8  = $false
            EolStyle   = "Missing"
            Crlf       = -1
            LfOnly     = -1
            GitEol     = "missing"
        }
        continue
    }

    $bytes = [System.IO.File]::ReadAllBytes($fullPath)
    $hasBom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)

    $validUtf8 = $true
    $text = ""
    try {
        $text = $utf8Strict.GetString($bytes)
    }
    catch {
        $validUtf8 = $false
    }

    $crlfCount = if ($validUtf8) { ([regex]::Matches($text, "`r`n")).Count } else { -1 }
    $lfOnlyCount = if ($validUtf8) { ([regex]::Matches($text, "(?<!`r)`n")).Count } else { -1 }

    $eolStyle = if (-not $validUtf8) { "InvalidUtf8" }
                elseif ($crlfCount -gt 0 -and $lfOnlyCount -eq 0) { "CRLF" }
                elseif ($lfOnlyCount -gt 0 -and $crlfCount -eq 0) { "LF" }
                elseif ($crlfCount -gt 0 -and $lfOnlyCount -gt 0) { "Mixed" }
                else { "None" }

    $attrLine = (git -C $repoRoot check-attr eol -- $relPath | Select-Object -First 1)
    $gitEol = if ($attrLine -match ":\s*(.+)$") { ($Matches[1].Trim() -replace "^eol:\s*", "") } else { "unknown" }

    [PSCustomObject]@{
        File       = $relPath
        HasUtf8Bom = $hasBom
        ValidUtf8  = $validUtf8
        EolStyle   = $eolStyle
        Crlf       = $crlfCount
        LfOnly     = $lfOnlyCount
        GitEol     = $gitEol
    }
}

$results = @($results)
$issues = @(
    $results | Where-Object {
        $_.HasUtf8Bom -or
        (-not $_.ValidUtf8) -or
        ($_.EolStyle -notin @("LF", "None")) -or
        ($_.Crlf -gt 0) -or
        ($_.GitEol -ne "lf")
    }
)

if ($ShowAll) {
    $results | Format-Table -AutoSize
}

Write-Output ("Checked files: {0} | Issues: {1}" -f $results.Count, $issues.Count)

if ($issues.Count -gt 0) {
    $issues | Format-Table -AutoSize
    exit 1
}

Write-Output "All .ps1, .sh, and .md files are UTF-8 (no BOM), LF, and mapped to lf."
exit 0