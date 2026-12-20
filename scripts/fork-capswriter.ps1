<#
.SYNOPSIS
  Fork CapsWriter-Offline source into FORGE's STT Studio plugin safely.

.DESCRIPTION
  Copies clean source files from a local CapsWriter-Offline install OR clones
  HaujetZhao/CapsWriter-Offline into plugins/stt/engine/src/.
  Strictly excludes models/ (~2 GB), YYYY/ dictation logs, logs/, internal/,
  .git/, __pycache__/, and binary weights, and redacts API keys in copied
  LLM/*.py and config_*.py files. Never modifies the source directory.
#>

[CmdletBinding()]
param(
    [string]$SourceDir = "",
    [string]$TargetDir = "",
    [ValidateSet("auto", "copy", "clone")]
    [string]$Mode = "auto",
    [string]$RepoUrl = "https://github.com/HaujetZhao/CapsWriter-Offline.git",
    [switch]$Force
)

$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Resolve-Path (Join-Path $ScriptDir "..")
if ([string]::IsNullOrWhiteSpace($TargetDir)) {
    $TargetDir = Join-Path $RepoRoot "plugins\stt\engine\src"
}

function Find-LocalCapsWriter {
    $candidates = @(
        "D:\Tools\CapsWriter-Offline\CapsWriter-Offline",
        "D:\Tools\CapsWriter-Offline",
        (Join-Path $HOME "CapsWriter-Offline"),
        (Join-Path $HOME "Tools\CapsWriter-Offline"),
        (Join-Path $HOME "Tools\CapsWriter-Offline\CapsWriter-Offline"),
        "C:\Tools\CapsWriter-Offline"
    )
    foreach ($c in $candidates) {
        if ((Test-Path -LiteralPath $c -PathType Container) -and (
            (Test-Path -LiteralPath (Join-Path $c "core")) -or
            (Test-Path -LiteralPath (Join-Path $c "config_server.py"))
        )) {
            return (Resolve-Path -LiteralPath $c).Path
        }
    }
    return ""
}

function Redact-SecretsInFile {
    param([string]$FilePath)
    $content = [System.IO.File]::ReadAllText($FilePath, [System.Text.Encoding]::UTF8)
    $orig = $content

    # Redact common assignment secrets: api_key = "...", token = '...', etc.
    $assignPattern = '(?im)(\b(?:[a-z0-9_]*api[_-]?key|[a-z0-9_]*secret|auth[_-]?token|access[_-]?token|refresh[_-]?token|bearer[_-]?token|client[_-]?secret|password|passwd|private[_-]?key)\b\s*[:=]\s*)(["''])((?:\\.|(?!\2).)*)\2'
    $content = [regex]::Replace($content, $assignPattern, {
        param($m)
        $val = $m.Groups[3].Value
        if ([string]::IsNullOrWhiteSpace($val) -or $val -eq "[REDACTED]") {
            return $m.Value
        }
        return $m.Groups[1].Value + $m.Groups[2].Value + "[REDACTED]" + $m.Groups[2].Value
    })

    # Redact Bearer tokens and well-known API key prefixes
    $content = [regex]::Replace($content, '(?i)\b(Bearer\s+)[A-Za-z0-9_\-\.=:+/]{6,}', '$1[REDACTED]')
    $content = [regex]::Replace($content, '\b(sk-[A-Za-z0-9_\-]{8,}|sk-ant-[A-Za-z0-9_\-]{8,}|sk-proj-[A-Za-z0-9_\-]{8,}|ghp_[A-Za-z0-9]{10,}|AIza[A-Za-z0-9_\-]{20,}|xox[baprs]-[A-Za-z0-9\-]{10,})\b', '[REDACTED]')

    if ($content -ne $orig) {
        [System.IO.File]::WriteAllText($FilePath, $content, (New-Object System.Text.UTF8Encoding($false)))
        return $true
    }
    return $false
}

function Should-SkipDir {
    param([string]$DirName)
    $excluded = @("models", "logs", "internal", ".git", "__pycache__", ".venv", "venv", "dist", "build", "node_modules")
    if ($excluded -contains $DirName.ToLowerInvariant()) {
        return $true
    }
    if ($DirName -match '^\d{4}$') {
        return $true
    }
    return $false
}

function Should-SkipFile {
    param([string]$FileName)
    $ext = [System.IO.Path]::GetExtension($FileName).ToLowerInvariant()
    $badExts = @(".exe", ".dll", ".pyd", ".so", ".dylib", ".onnx", ".gguf", ".bin", ".safetensors", ".pt", ".pth", ".mp3", ".wav", ".flac", ".m4a", ".log", ".bak", ".pyc")
    return ($badExts -contains $ext)
}

function Copy-CleanTree {
    param(
        [string]$Src,
        [string]$Dst
    )
    if (-not (Test-Path -LiteralPath $Dst)) {
        New-Item -ItemType Directory -Path $Dst -Force | Out-Null
    }
    $count = 0
    $items = Get-ChildItem -LiteralPath $Src -Force
    foreach ($item in $items) {
        if ($item.PSIsContainer) {
            if (Should-SkipDir -DirName $item.Name) {
                Write-Host "  [skip dir]  $($item.Name)" -ForegroundColor DarkGray
                continue
            }
            $childDst = Join-Path $Dst $item.Name
            $count += Copy-CleanTree -Src $item.FullName -Dst $childDst
        } else {
            if (Should-SkipFile -FileName $item.Name) {
                continue
            }
            $dstFile = Join-Path $Dst $item.Name
            Copy-Item -LiteralPath $item.FullName -Destination $dstFile -Force
            $count++
        }
    }
    return $count
}

if ((Test-Path -LiteralPath $TargetDir) -and ((Get-ChildItem -LiteralPath $TargetDir -Force | Measure-Object).Count -gt 0)) {
    if (-not $Force) {
        throw "Target directory is not empty: $TargetDir. Re-run with -Force to replace it."
    }
    Write-Host "[fork] Removing existing target: $TargetDir" -ForegroundColor Yellow
    Remove-Item -LiteralPath $TargetDir -Recurse -Force
}

$ResolvedSource = ""
if (-not [string]::IsNullOrWhiteSpace($SourceDir)) {
    if (-not (Test-Path -LiteralPath $SourceDir -PathType Container)) {
        throw "SourceDir does not exist: $SourceDir"
    }
    $ResolvedSource = (Resolve-Path -LiteralPath $SourceDir).Path
} elseif ($Mode -ne "clone") {
    $ResolvedSource = Find-LocalCapsWriter
}

$ChosenMode = $Mode
if ($ChosenMode -eq "auto") {
    if ($ResolvedSource) { $ChosenMode = "copy" } else { $ChosenMode = "clone" }
}

$WeightsDir = ""
if ($ChosenMode -eq "copy") {
    if (-not $ResolvedSource) {
        throw "Mode 'copy' requires a valid local CapsWriter-Offline installation (-SourceDir)."
    }
    Write-Host "[fork] Copying clean source (excluding models, YYYY/, logs, internal) ..." -ForegroundColor Cyan
    Write-Host "       Source: $ResolvedSource"
    Write-Host "       Target: $TargetDir"
    $copied = Copy-CleanTree -Src $ResolvedSource -Dst $TargetDir
    Write-Host "[fork] Copied $copied source files." -ForegroundColor Green

    $candidateModels = Join-Path $ResolvedSource "models"
    if (Test-Path -LiteralPath $candidateModels -PathType Container) {
        $WeightsDir = $candidateModels
    }

    # Redact secrets in copied LLM/*.py and config_*.py
    $redactedFiles = 0
    $toCheck = @()
    $llmPath = Join-Path $TargetDir "LLM"
    if (Test-Path -LiteralPath $llmPath -PathType Container) {
        $toCheck += Get-ChildItem -LiteralPath $llmPath -Filter "*.py" -File
    }
    $toCheck += Get-ChildItem -LiteralPath $TargetDir -Filter "config_*.py" -File -ErrorAction SilentlyContinue
    foreach ($f in $toCheck) {
        if (Redact-SecretsInFile -FilePath $f.FullName) {
            $redactedFiles++
            Write-Host "  [redacted]  $($f.Name)" -ForegroundColor Yellow
        }
    }
    if ($redactedFiles -gt 0) {
        Write-Host "[fork] Redacted secrets in $redactedFiles file(s)." -ForegroundColor Yellow
    }
} else {
    Write-Host "[fork] Cloning $RepoUrl -> $TargetDir" -ForegroundColor Cyan
    $parent = Split-Path -Parent $TargetDir
    if (-not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    git clone --depth 1 $RepoUrl $TargetDir
    if ($LASTEXITCODE -ne 0) {
        throw "git clone failed with exit code $LASTEXITCODE"
    }
    $localFallback = Find-LocalCapsWriter
    if ($localFallback -and (Test-Path -LiteralPath (Join-Path $localFallback "models"))) {
        $WeightsDir = Join-Path $localFallback "models"
    }
}

$meta = [ordered]@{
    mode = $ChosenMode
    forked_at = (Get-Date).ToString("yyyy-MM-ddTHH:mm:ssK")
    source_dir = $ResolvedSource
    repo_url = $(if ($ChosenMode -eq "clone") { $RepoUrl } else { "" })
    weights_dir = $WeightsDir
    note = "Generated by scripts/fork-capswriter.ps1. Models are reused from weights_dir without duplication."
}
$metaPath = Join-Path $TargetDir ".forge-fork.json"
$metaJson = $meta | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($metaPath, $metaJson + "`r`n", (New-Object System.Text.UTF8Encoding($false)))

Write-Host "[fork] Wrote metadata: $metaPath" -ForegroundColor Green
if ($WeightsDir) {
    Write-Host "[fork] Linked existing weights_dir (no 2 GB copy): $WeightsDir" -ForegroundColor Cyan
}
Write-Host "[fork] Done! Enable STT Studio in FORGE to use the forked source." -ForegroundColor Green
