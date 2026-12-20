<#
.SYNOPSIS
  Fork CapsWriter-Offline source into FORGE's STT Studio plugin safely.

.DESCRIPTION
  Copies clean source files from a local CapsWriter-Offline install OR clones
  HaujetZhao/CapsWriter-Offline into plugins/stt/engine/src/.
  Targeted for single-machine Windows & macOS unified STT use:
  Strictly excludes models/ (~2 GB), YYYY/ dictation logs, logs/, internal/,
  .git/, __pycache__/, binary weights, AND unused bloat (export/, docs/,
  .ipynb, udp_*.py, duplicate tray_manager.py, linux helpers).
  Flags ws_*.py as legacy until unified_stt.py replaces WebSocket transport.
  Redacts API keys in copied LLM/*.py and config_*.py files.
  Never modifies the source directory.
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
    $excluded = @(
        "models", "logs", "internal", ".git", "__pycache__", ".venv", "venv",
        "dist", "build", "node_modules",
        "export", "docs", "doc", "tests", "test", ".github", ".vscode"
    )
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
    $low = $FileName.ToLowerInvariant()
    $ext = [System.IO.Path]::GetExtension($low)
    $badExts = @(
        ".exe", ".dll", ".pyd", ".so", ".dylib",
        ".onnx", ".gguf", ".bin", ".safetensors", ".pt", ".pth",
        ".mp3", ".wav", ".flac", ".m4a",
        ".log", ".bak", ".pyc", ".ipynb"
    )
    if ($badExts -contains $ext) {
        return $true
    }
    if ($low -eq "tray_manager.py") {
        return $true
    }
    if ($low -like "udp_*.py") {
        return $true
    }
    if ($low -like "*linux*.py" -or $low -like "*linux*.sh") {
        return $true
    }
    return $false
}

function Prune-BloatInTree {
    param([string]$RootDir)
    $removedDirs = 0
    $removedFiles = 0
    $dirs = Get-ChildItem -LiteralPath $RootDir -Directory -Recurse -Force -ErrorAction SilentlyContinue |
        Sort-Object { $_.FullName.Length } -Descending
    foreach ($d in $dirs) {
        if ((Test-Path -LiteralPath $d.FullName) -and (Should-SkipDir -DirName $d.Name)) {
            Remove-Item -LiteralPath $d.FullName -Recurse -Force
            $removedDirs++
        }
    }
    $files = Get-ChildItem -LiteralPath $RootDir -File -Recurse -Force -ErrorAction SilentlyContinue
    foreach ($f in $files) {
        if (Should-SkipFile -FileName $f.Name) {
            Remove-Item -LiteralPath $f.FullName -Force
            $removedFiles++
        }
    }
    if ($removedDirs -gt 0 -or $removedFiles -gt 0) {
        Write-Host "[fork] Pruned bloat: $removedDirs dir(s), $removedFiles file(s) (export/docs/ipynb/udp/tray/linux)." -ForegroundColor Yellow
    }
}

function Report-LegacyWsFiles {
    param([string]$RootDir)
    $wsFiles = Get-ChildItem -LiteralPath $RootDir -Filter "ws_*.py" -File -Recurse -ErrorAction SilentlyContinue
    if ($wsFiles -and $wsFiles.Count -gt 0) {
        Write-Host "[fork] Note: $($wsFiles.Count) legacy ws_*.py file(s) retained for now (unused once unified_stt.py replaces WebSocket)." -ForegroundColor DarkGray
    }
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
    Prune-BloatInTree -RootDir $TargetDir
    $localFallback = Find-LocalCapsWriter
    if ($localFallback -and (Test-Path -LiteralPath (Join-Path $localFallback "models"))) {
        $WeightsDir = Join-Path $localFallback "models"
    }
}

Report-LegacyWsFiles -RootDir $TargetDir

$meta = [ordered]@{
    mode = $ChosenMode
    forked_at = (Get-Date).ToString("yyyy-MM-ddTHH:mm:ssK")
    source_dir = $ResolvedSource
    repo_url = $(if ($ChosenMode -eq "clone") { $RepoUrl } else { "" })
    weights_dir = $WeightsDir
    platforms = @("windows", "macos")
    pruned_bloat = $true
    note = "Generated by scripts/fork-capswriter.ps1. Single-machine Win/macOS fork with bloat pruned; models reused from weights_dir."
}
$metaPath = Join-Path $TargetDir ".forge-fork.json"
$metaJson = $meta | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($metaPath, $metaJson + "`r`n", (New-Object System.Text.UTF8Encoding($false)))

Write-Host "[fork] Wrote metadata: $metaPath" -ForegroundColor Green

# Auto-apply FORGE hooks patch on the forked source tree (never touches source dir)
$PatchScript = Join-Path $RepoRoot "plugins\stt\engine\apply_patch.py"
if (Test-Path -LiteralPath $PatchScript -PathType Leaf) {
    $PyExe = ""
    if (Get-Command python -ErrorAction SilentlyContinue) {
        $PyExe = "python"
    } elseif (Get-Command py -ErrorAction SilentlyContinue) {
        $PyExe = "py"
    }
    if ($PyExe) {
        Write-Host "[fork] Applying FORGE hooks patch via apply_patch.py ..." -ForegroundColor Cyan
        if ($PyExe -eq "py") {
            & py -3 $PatchScript --target $TargetDir
        } else {
            & $PyExe $PatchScript --target $TargetDir
        }
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[fork] Warning: apply_patch.py returned exit code $LASTEXITCODE (you can re-run it manually later)." -ForegroundColor Yellow
        }
    } else {
        Write-Host "[fork] Warning: Python not found in PATH; skipped apply_patch.py. Run it manually once Python is installed." -ForegroundColor Yellow
    }
}

if ($WeightsDir) {
    Write-Host "[fork] Linked existing weights_dir (no 2 GB copy): $WeightsDir" -ForegroundColor Cyan
    Write-Host "[fork] To reuse Qwen3-ASR (~2 GB) weights without duplication:" -ForegroundColor Cyan
    Write-Host "       - supervisor.py automatically sets FORGE_STT_WEIGHTS_DIR=$WeightsDir" -ForegroundColor DarkGray
    Write-Host "       - Or create a directory junction: New-Item -ItemType Junction -Path '$TargetDir\models' -Target '$WeightsDir'" -ForegroundColor DarkGray
}
Write-Host "[fork] Done! Enable STT Studio in FORGE to use the enhanced forked source." -ForegroundColor Green
