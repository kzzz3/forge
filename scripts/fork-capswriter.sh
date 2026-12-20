#!/usr/bin/env bash
set -euo pipefail

# Fork CapsWriter-Offline source into FORGE's STT Studio plugin safely.
# Excludes models/ (~2 GB), YYYY/ dictation logs, logs/, internal/, .git/,
# __pycache__/, and binary weights, and redacts API keys in LLM/*.py & config_*.py.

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

SKIP_DIRS = {"models", "logs", "internal", ".git", "__pycache__", ".venv", "venv", "dist", "build", "node_modules"}
SKIP_EXTS = {".exe", ".dll", ".pyd", ".so", ".dylib", ".onnx", ".gguf", ".bin", ".safetensors", ".pt", ".pth", ".mp3", ".wav", ".flac", ".m4a", ".log", ".bak", ".pyc"}
YEAR_RE = re.compile(r"^\d{4}$")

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
        ext = os.path.splitext(fn)[1].lower()
        if ext in SKIP_EXTS:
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
  LOCAL_FALLBACK="$(find_local_capswriter)"
  if [[ -n "$LOCAL_FALLBACK" && -d "${LOCAL_FALLBACK}/models" ]]; then
    WEIGHTS_DIR="${LOCAL_FALLBACK}/models"
  fi
fi

python3 - "$TARGET_DIR" "$MODE" "$SOURCE_DIR" "$REPO_URL" "$WEIGHTS_DIR" <<'PYEOF'
import datetime, json, os, sys
target, mode, src, repo, weights = sys.argv[1:6]
meta = {
    "mode": mode,
    "forked_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
    "source_dir": src,
    "repo_url": repo if mode == "clone" else "",
    "weights_dir": weights,
    "note": "Generated by scripts/fork-capswriter.sh. Models are reused from weights_dir without duplication.",
}
meta_path = os.path.join(target, ".forge-fork.json")
with open(meta_path, "w", encoding="utf-8", newline="\n") as f:
    json.dump(meta, f, ensure_ascii=False, indent=2)
    f.write("\n")
print(f"[fork] Wrote metadata: {meta_path}")
if weights:
    print(f"[fork] Linked existing weights_dir (no 2 GB copy): {weights}")
PYEOF

echo "[fork] Done! Enable STT Studio in FORGE to use the forked source."
