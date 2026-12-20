#!/usr/bin/env bash
set -euo pipefail

# Fork CapsWriter-Offline source into FORGE's STT Studio plugin safely.
# Single-machine Windows & macOS target: excludes models/ (~2 GB), YYYY/ logs,
# logs/, internal/, .git/, __pycache__/, binary weights, AND unused bloat
# (export/, docs/, .ipynb, udp_*.py, duplicate tray_manager.py, linux helpers).
# Flags ws_*.py as legacy until unified_stt.py replaces WebSocket transport.
# Redacts API keys in LLM/*.py & config_*.py.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

SOURCE_DIR=""
TARGET_DIR="${REPO_ROOT}/plugins/stt/engine/src"
MODE="auto"
REPO_URL="https://github.com/HaujetZhao/CapsWriter-Offline.git"
FORCE=0

usage() {
  cat <<'EOF'
Usage: fork-capswriter.sh [options]

Options:
  --source DIR     Local CapsWriter-Offline directory to copy cleanly from
  --target DIR     Destination directory (default: plugins/stt/engine/src)
  --mode MODE      auto | copy | clone (default: auto)
  --repo URL       Git repo URL for clone mode
  --force          Replace existing non-empty target directory
  -h, --help       Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --source) SOURCE_DIR="$2"; shift 2 ;;
    --target) TARGET_DIR="$2"; shift 2 ;;
    --mode)   MODE="$2"; shift 2 ;;
    --repo)   REPO_URL="$2"; shift 2 ;;
    --force)  FORCE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "[fork] Unknown argument: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ "$MODE" != "auto" && "$MODE" != "copy" && "$MODE" != "clone" ]]; then
  echo "[fork] Invalid --mode: $MODE (expected auto|copy|clone)" >&2
  exit 1
fi

find_local_capswriter() {
  local candidates=(
    "${HOME}/CapsWriter-Offline"
    "${HOME}/Tools/CapsWriter-Offline"
    "${HOME}/caps-writer-offline"
    "/opt/CapsWriter-Offline"
  )
  for c in "${candidates[@]}"; do
    if [[ -d "$c" && ( -d "${c}/core" || -f "${c}/config_server.py" ) ]]; then
      echo "$c"
      return 0
    fi
  done
  echo ""
}

if [[ -d "$TARGET_DIR" && -n "$(ls -A "$TARGET_DIR" 2>/dev/null || true)" ]]; then
  if [[ "$FORCE" -ne 1 ]]; then
    echo "[fork] Target directory is not empty: $TARGET_DIR (pass --force to replace)" >&2
    exit 1
  fi
  echo "[fork] Removing existing target: $TARGET_DIR"
  rm -rf "$TARGET_DIR"
fi

if [[ -n "$SOURCE_DIR" ]]; then
  if [[ ! -d "$SOURCE_DIR" ]]; then
    echo "[fork] Source directory does not exist: $SOURCE_DIR" >&2
    exit 1
  fi
  SOURCE_DIR="$(cd "$SOURCE_DIR" && pwd)"
elif [[ "$MODE" != "clone" ]]; then
  SOURCE_DIR="$(find_local_capswriter)"
fi

if [[ "$MODE" == "auto" ]]; then
  if [[ -n "$SOURCE_DIR" ]]; then MODE="copy"; else MODE="clone"; fi
fi

WEIGHTS_DIR=""

if [[ "$MODE" == "copy" ]]; then
  if [[ -z "$SOURCE_DIR" ]]; then
    echo "[fork] Mode 'copy' requires a local CapsWriter-Offline path (--source DIR)." >&2
    exit 1
  fi
  echo "[fork] Copying clean source (excluding models/, YYYY/, logs/, internal/) ..."
  echo "       Source: ${SOURCE_DIR}"
  echo "       Target: ${TARGET_DIR}"

  python3 - "$SOURCE_DIR" "$TARGET_DIR" <<'PYEOF'
import os, re, shutil, sys

src = os.path.abspath(sys.argv[1])
dst = os.path.abspath(sys.argv[2])

SKIP_DIRS = {
    "models", "logs", "internal", ".git", "__pycache__", ".venv", "venv",
    "dist", "build", "node_modules",
    "export", "docs", "doc", "tests", "test", ".github", ".vscode",
}
SKIP_EXTS = {
    ".exe", ".dll", ".pyd", ".so", ".dylib",
    ".onnx", ".gguf", ".bin", ".safetensors", ".pt", ".pth",
    ".mp3", ".wav", ".flac", ".m4a",
    ".log", ".bak", ".pyc", ".ipynb",
}
YEAR_RE = re.compile(r"^\d{4}$")

def should_skip_file(fn):
    low = fn.lower()
    if os.path.splitext(low)[1] in SKIP_EXTS:
        return True
    if low == "tray_manager.py" or low.startswith("udp_"):
        return True
    if "linux" in low and (low.endswith(".py") or low.endswith(".sh")):
        return True
    return False

ASSIGN_RE = re.compile(
    r"""(?im)(\b(?:[a-z0-9_]*api[_-]?key|[a-z0-9_]*secret|auth[_-]?token|access[_-]?token|refresh[_-]?token|bearer[_-]?token|client[_-]?secret|password|passwd|private[_-]?key)\b\s*[:=]\s*)(?P<q>['"])(?P<v>(?:\\.|(?!(?P=q)).)*)(?P=q)"""
)
BEARER_RE = re.compile(r"(?i)\b(Bearer\s+)[A-Za-z0-9_\-\.=:+/]{6,}")
KEY_RE = re.compile(r"\b(sk-[A-Za-z0-9_\-]{8,}|sk-ant-[A-Za-z0-9_\-]{8,}|sk-proj-[A-Za-z0-9_\-]{8,}|ghp_[A-Za-z0-9]{10,}|AIza[A-Za-z0-9_\-]{20,}|xox[baprs]-[A-Za-z0-9\-]{10,})\b")

copied = 0
redacted = 0

for root, dirs, files in os.walk(src):
    rel_root = os.path.relpath(root, src)
    kept_dirs = []
    for d in sorted(dirs):
        if d.lower() in SKIP_DIRS or YEAR_RE.match(d):
            if rel_root == ".":
                print(f"  [skip dir]  {d}")
            continue
        kept_dirs.append(d)
    dirs[:] = kept_dirs

    target_root = dst if rel_root == "." else os.path.join(dst, rel_root)
    os.makedirs(target_root, exist_ok=True)
    for fn in sorted(files):
        if should_skip_file(fn):
            continue
        s_file = os.path.join(root, fn)
        d_file = os.path.join(target_root, fn)
        shutil.copy2(s_file, d_file)
        copied += 1

        is_secret_target = (
            os.path.basename(root) == "LLM" and fn.endswith(".py")
        ) or (
            rel_root == "." and fn.startswith("config_") and fn.endswith(".py")
        )
        if is_secret_target:
            with open(d_file, "r", encoding="utf-8", errors="ignore") as f:
                raw = f.read()
            new = ASSIGN_RE.sub(
                lambda m: m.group(0) if (not m.group("v").strip() or m.group("v").strip() == "[REDACTED]") else f"{m.group(1)}{m.group('q')}[REDACTED]{m.group('q')}",
                raw,
            )
            new = BEARER_RE.sub(r"\1[REDACTED]", new)
            new = KEY_RE.sub("[REDACTED]", new)
            if new != raw:
                with open(d_file, "w", encoding="utf-8", newline="\n") as f:
                    f.write(new)
                redacted += 1
                print(f"  [redacted]  {os.path.join(rel_root, fn)}")

print(f"[fork] Copied {copied} source files (redacted secrets in {redacted} file(s)).")
PYEOF

  if [[ -d "${SOURCE_DIR}/models" ]]; then
    WEIGHTS_DIR="${SOURCE_DIR}/models"
  fi
else
  echo "[fork] Cloning ${REPO_URL} -> ${TARGET_DIR}"
  mkdir -p "$(dirname "$TARGET_DIR")"
  git clone --depth 1 "$REPO_URL" "$TARGET_DIR"
  python3 - "$TARGET_DIR" <<'PYEOF'
import os, shutil, sys
root_dir = os.path.abspath(sys.argv[1])
SKIP_DIRS = {"models", "logs", "internal", ".git", "__pycache__", ".venv", "venv", "dist", "build", "node_modules", "export", "docs", "doc", "tests", "test", ".github", ".vscode"}
SKIP_EXTS = {".exe", ".dll", ".pyd", ".so", ".dylib", ".onnx", ".gguf", ".bin", ".safetensors", ".pt", ".pth", ".mp3", ".wav", ".flac", ".m4a", ".log", ".bak", ".pyc", ".ipynb"}
rem_d = rem_f = 0
for root, dirs, files in os.walk(root_dir, topdown=True):
    keep = []
    for d in dirs:
        if d.lower() in SKIP_DIRS or (len(d) == 4 and d.isdigit()):
            shutil.rmtree(os.path.join(root, d), ignore_errors=True)
            rem_d += 1
        else:
            keep.append(d)
    dirs[:] = keep
    for fn in files:
        low = fn.lower()
        if os.path.splitext(low)[1] in SKIP_EXTS or low == "tray_manager.py" or low.startswith("udp_") or ("linux" in low and (low.endswith(".py") or low.endswith(".sh"))):
            os.unlink(os.path.join(root, fn))
            rem_f += 1
print(f"[fork] Pruned bloat: {rem_d} dir(s), {rem_f} file(s) (export/docs/ipynb/udp/tray/linux).")
PYEOF
  LOCAL_FALLBACK="$(find_local_capswriter)"
  if [[ -n "$LOCAL_FALLBACK" && -d "${LOCAL_FALLBACK}/models" ]]; then
    WEIGHTS_DIR="${LOCAL_FALLBACK}/models"
  fi
fi

python3 - "$TARGET_DIR" "$MODE" "$SOURCE_DIR" "$REPO_URL" "$WEIGHTS_DIR" <<'PYEOF'
import datetime, json, os, sys
target, mode, src, repo, weights = sys.argv[1:6]
ws_count = 0
for _r, _d, _files in os.walk(target):
    ws_count += sum(1 for fn in _files if fn.lower().startswith("ws_") and fn.lower().endswith(".py"))
if ws_count:
    print(f"[fork] Note: {ws_count} legacy ws_*.py file(s) retained for now (unused once unified_stt.py replaces WebSocket).")
meta = {
    "mode": mode,
    "forked_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    "source_dir": src,
    "repo_url": repo if mode == "clone" else "",
    "weights_dir": weights,
    "platforms": ["windows", "macos"],
    "pruned_bloat": True,
    "note": "Generated by scripts/fork-capswriter.sh. Single-machine Win/macOS fork with bloat pruned; models reused from weights_dir.",
}
meta_path = os.path.join(target, ".forge-fork.json")
with open(meta_path, "w", encoding="utf-8", newline="\n") as f:
    json.dump(meta, f, ensure_ascii=False, indent=2)
    f.write("\n")
print(f"[fork] Wrote metadata: {meta_path}")
if weights:
    print(f"[fork] Linked existing weights_dir (no 2 GB copy): {weights}")
PYEOF

PATCH_SCRIPT="${REPO_ROOT}/plugins/stt/engine/apply_patch.py"
if [[ -f "$PATCH_SCRIPT" ]]; then
  if command -v python3 >/dev/null 2>&1; then
    echo "[fork] Applying FORGE hooks patch via apply_patch.py ..."
    if ! python3 "$PATCH_SCRIPT" --target "$TARGET_DIR"; then
      echo "[fork] Warning: apply_patch.py failed (you can re-run it manually later)." >&2
    fi
  else
    echo "[fork] Warning: python3 not found; skipped apply_patch.py." >&2
  fi
fi

if [[ -n "$WEIGHTS_DIR" ]]; then
  echo "[fork] To reuse existing Qwen3-ASR (~2 GB) weights without duplication:"
  echo "       - supervisor.py automatically passes FORGE_STT_WEIGHTS_DIR=${WEIGHTS_DIR}"
  echo "       - Or symlink models: ln -s \"${WEIGHTS_DIR}\" \"${TARGET_DIR}/models\""
fi

echo "[fork] Done! Enable STT Studio in FORGE to use the enhanced forked source."
