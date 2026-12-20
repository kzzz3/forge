#!/usr/bin/env python3
"""
FORGE // STT Studio — Idempotent marker-based patcher for forked CapsWriter-Offline.

Injects `# BEGIN FORGE_HOOKS` ... `# END FORGE_HOOKS` blocks into:
  - core/client/forge_hooks.py (copied from sibling forge_hooks.py)
  - core/client/output/result_processor.py (window rule apply + dictation telemetry)
  - core/client/llm/llm_handler.py (per-window LLM role override / skip)

Safety: refuses to touch external installs (especially D:\\Tools\\CapsWriter-Offline)
unless --allow-external is passed explicitly. Supports --check and --revert.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

MARKER_BEGIN = "# BEGIN FORGE_HOOKS"
MARKER_END = "# END FORGE_HOOKS"

MARKER_BLOCK_RE = re.compile(
    r"[ \t]*# BEGIN FORGE_HOOKS\r?\n.*?[ \t]*# END FORGE_HOOKS\r?\n?",
    re.DOTALL,
)

SCRIPT_DIR = Path(__file__).resolve().parent
PLUGIN_DIR = SCRIPT_DIR.parent
DEFAULT_FORK_DIR = PLUGIN_DIR / "engine" / "src"
HOOKS_SOURCE = SCRIPT_DIR / "forge_hooks.py"

FORBIDDEN_EXTERNAL_FRAGMENTS = (
    r"d:\tools\capswriter-offline",
    r"d:/tools/capswriter-offline",
)

RP_WINDOW_ANCHOR_RE = re.compile(
    r"^(?P<indent>[ \t]*)process_name = get_active_window_info\(\)\.get\('process_name', ''\)(?P<nl>\r?\n)",
    re.MULTILINE,
)

RP_EMIT_ANCHOR_RE = re.compile(
    r"^(?P<indent>[ \t]*)# 检测修饰键状态（调试用）(?P<nl>\r?\n)",
    re.MULTILINE,
)

LLM_ROLE_ANCHOR_RE = re.compile(
    r"^(?P<indent>[ \t]*)role_config, content = self\.detect_role\(text\)(?P<nl>\r?\n)",
    re.MULTILINE,
)

RP_WINDOW_LINES = [
    "# BEGIN FORGE_HOOKS",
    "try:",
    "    from core.client import forge_hooks as _forge_hooks",
    "    _forge_win_info = get_active_window_info() or {}",
    "    text, _forge_rule_meta = _forge_hooks.apply_window_rules(text, _forge_win_info)",
    "    self.state._forge_last_rule = _forge_rule_meta",
    "    if _forge_rule_meta and _forge_rule_meta.get('auto_enter'):",
    "        if not any(app.lower() == process_name.lower() for app, _ in Config.enter_apps):",
    "            asyncio.create_task(_auto_enter(0.1))",
    "except Exception:",
    "    _forge_win_info = {'process_name': process_name}",
    "    _forge_rule_meta = None",
    "    self.state._forge_last_rule = None",
    "# END FORGE_HOOKS",
]

RP_EMIT_LINES = [
    "# BEGIN FORGE_HOOKS",
    "try:",
    "    from core.client import forge_hooks as _forge_hooks",
    "    _forge_final = (",
    "        llm_result.result",
    "        if (Config.llm_enabled and llm_result is not None and getattr(llm_result, 'result', None) is not None)",
    "        else text",
    "    )",
    "    _forge_hw = [",
    "        f'{origin}->{hw}'",
    "        for origin, hw, _score in (matched_hotwords or [])",
    "    ] if Config.hot else []",
    "    _forge_win = _forge_win_info if isinstance(_forge_win_info, dict) else {'process_name': process_name}",
    "    _forge_rule = _forge_rule_meta if isinstance(_forge_rule_meta, dict) else None",
    "    _forge_hooks.emit_dictation({",
    "        'window_app': _forge_win.get('app_name') or _forge_win.get('process_name') or process_name,",
    "        'window_title': _forge_win.get('title') or '',",
    "        'raw_text': original_text_stripped,",
    "        'final_text': _forge_final,",
    "        'hotword_matches': _forge_hw,",
    "        'llm_role': (getattr(llm_result, 'role_name', None) if llm_result else None) or (_forge_rule.get('llm_role') if _forge_rule else None),",
    "        'llm_processed': bool(llm_result and getattr(llm_result, 'processed', False)),",
    "        'rule_name': _forge_rule.get('rule_name') if _forge_rule else '',",
    "        'latency_ms': int(round(max(0.0, delay + (getattr(llm_result, 'polish_time', 0.0) if llm_result else 0.0)) * 1000)),",
    "        'ts': time.strftime('%Y-%m-%d %H:%M:%S'),",
    "    })",
    "except Exception:",
    "    pass",
    "# END FORGE_HOOKS",
]

LLM_ROLE_LINES = [
    "# BEGIN FORGE_HOOKS",
    "try:",
    "    _forge_rule = getattr(self.app.state, '_forge_last_rule', None)",
    "    _forge_pref = (_forge_rule or {}).get('llm_role') if isinstance(_forge_rule, dict) else ''",
    "    _forge_is_default = (",
    "        not role_config",
    "        or not (getattr(role_config, 'name', '') or '').strip()",
    "        or (getattr(role_config, 'display_name', '') or '').strip().lower() in ('', '默认', 'default')",
    "    )",
    "    if _forge_is_default and _forge_pref:",
    "        from core.client import forge_hooks as _forge_hooks",
    "        _forge_resolved = _forge_hooks.resolve_window_role(self.roles, _forge_pref)",
    "        if _forge_resolved is _forge_hooks.SKIP_LLM:",
    "            role_config = None",
    "            content = text",
    "        elif _forge_resolved is not None:",
    "            role_config = _forge_resolved",
    "            content = text",
    "except Exception:",
    "    pass",
    "# END FORGE_HOOKS",
]


def _render_block(lines: List[str], indent: str, nl: str) -> str:
    return "".join(f"{indent}{line}{nl}" for line in lines)


def _is_forbidden_external(target: Path) -> bool:
    norm = str(target.resolve()).lower()
    return any(frag in norm for frag in FORBIDDEN_EXTERNAL_FRAGMENTS)


def _is_forked_dir(target: Path) -> bool:
    try:
        if target.resolve() == DEFAULT_FORK_DIR.resolve():
            return True
    except OSError:
        pass
    return (target / ".forge-fork.json").is_file()


def _target_paths(target: Path) -> Tuple[Path, Path, Path]:
    return (
        target / "core" / "client" / "forge_hooks.py",
        target / "core" / "client" / "output" / "result_processor.py",
        target / "core" / "client" / "llm" / "llm_handler.py",
    )


def _read_bytes_text(path: Path) -> Tuple[str, str]:
    raw = path.read_bytes()
    text = raw.decode("utf-8")
    nl = "\r\n" if "\r\n" in text else "\n"
    return text, nl


def _write_text_preserve_nl(path: Path, text: str) -> None:
    tmp = path.with_name(f".{path.name}.forge_patch_tmp_{os.getpid()}")
    try:
        tmp.write_bytes(text.encode("utf-8"))
        os.replace(str(tmp), str(path))
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def _count_marker_blocks(path: Path) -> int:
    if not path.is_file():
        return 0
    try:
        text = path.read_bytes().decode("utf-8", errors="ignore")
    except OSError:
        return 0
    return len(MARKER_BLOCK_RE.findall(text))


def check_patch_status(target_dir: Path) -> str:
    """Return 'installed', 'partial', or 'not_installed'."""
    target = Path(target_dir)
    hooks_dst, rp_path, llm_path = _target_paths(target)
    has_hooks = hooks_dst.is_file()
    rp_blocks = _count_marker_blocks(rp_path)
    llm_blocks = _count_marker_blocks(llm_path)

    if has_hooks and rp_blocks == 2 and llm_blocks == 1:
        return "installed"
    if not has_hooks and rp_blocks == 0 and llm_blocks == 0:
        return "not_installed"
    return "partial"


def _strip_existing_blocks(text: str) -> Tuple[str, int]:
    new_text, count = MARKER_BLOCK_RE.subn("", text)
    return new_text, count


def _patch_result_processor(rp_path: Path) -> Tuple[bool, str]:
    text, nl = _read_bytes_text(rp_path)
    if len(MARKER_BLOCK_RE.findall(text)) == 2:
        return False, "already patched"

    # If partially patched, strip cleanly before re-applying both blocks
    if MARKER_BEGIN in text:
        text, _ = _strip_existing_blocks(text)

    m1 = RP_WINDOW_ANCHOR_RE.search(text)
    if not m1:
        raise RuntimeError("Could not locate window detection anchor in result_processor.py")
    block1 = _render_block(RP_WINDOW_LINES, m1.group("indent"), m1.group("nl") or nl)
    text = text[:m1.end()] + block1 + text[m1.end():]

    m2 = RP_EMIT_ANCHOR_RE.search(text)
    if not m2:
        raise RuntimeError("Could not locate modifier-key anchor in result_processor.py")
    block2 = _render_block(RP_EMIT_LINES, m2.group("indent"), m2.group("nl") or nl)
    text = text[:m2.start()] + block2 + text[m2.start():]

    _write_text_preserve_nl(rp_path, text)
    return True, "patched"


def _patch_llm_handler(llm_path: Path) -> Tuple[bool, str]:
    text, nl = _read_bytes_text(llm_path)
    if len(MARKER_BLOCK_RE.findall(text)) == 1:
        return False, "already patched"

    if MARKER_BEGIN in text:
        text, _ = _strip_existing_blocks(text)

    m = LLM_ROLE_ANCHOR_RE.search(text)
    if not m:
        raise RuntimeError("Could not locate detect_role anchor in llm_handler.py")
    block = _render_block(LLM_ROLE_LINES, m.group("indent"), m.group("nl") or nl)
    text = text[:m.end()] + block + text[m.end():]

    _write_text_preserve_nl(llm_path, text)
    return True, "patched"


def apply_patch(
    target_dir: Path,
    revert: bool = False,
    allow_external: bool = False,
) -> Dict[str, Any]:
    target = Path(target_dir).expanduser().resolve()
    if not target.is_dir():
        return {"ok": False, "error": f"Target directory does not exist: {target}", "status": "missing"}

    if _is_forbidden_external(target) and not allow_external:
        return {
            "ok": False,
            "error": (
                f"Refusing to modify live external install '{target}'. "
                "Fork into plugins/stt/engine/src first, or pass --allow-external explicitly."
            ),
            "status": check_patch_status(target),
        }

    if not _is_forked_dir(target) and not allow_external:
        return {
            "ok": False,
            "error": (
                f"Target '{target}' is not a FORGE forked source directory "
                "(missing .forge-fork.json and not plugins/stt/engine/src). "
                "Pass --allow-external to override."
            ),
            "status": check_patch_status(target),
        }

    hooks_dst, rp_path, llm_path = _target_paths(target)
    actions: Dict[str, str] = {}
    changed = False

    if revert:
        for label, path in (("result_processor.py", rp_path), ("llm_handler.py", llm_path)):
            if not path.is_file():
                actions[label] = "missing"
                continue
            text, _ = _read_bytes_text(path)
            cleaned, count = _strip_existing_blocks(text)
            if count > 0:
                _write_text_preserve_nl(path, cleaned)
                actions[label] = f"reverted ({count} block(s))"
                changed = True
            else:
                actions[label] = "clean"
        if hooks_dst.is_file():
            hooks_dst.unlink()
            actions["forge_hooks.py"] = "removed"
            changed = True
        else:
            actions["forge_hooks.py"] = "absent"
        return {
            "ok": True,
            "mode": "revert",
            "target": str(target),
            "changed": changed,
            "actions": actions,
            "status": check_patch_status(target),
        }

    # Validate required files before modifying anything
    if not HOOKS_SOURCE.is_file():
        return {"ok": False, "error": f"Source hook module missing: {HOOKS_SOURCE}", "status": check_patch_status(target)}
    missing = [str(p) for p in (rp_path, llm_path) if not p.is_file()]
    if missing:
        return {
            "ok": False,
            "error": f"Required upstream file(s) not found: {', '.join(missing)}",
            "status": check_patch_status(target),
        }

    # 1. Copy forge_hooks.py (idempotent byte compare)
    hooks_dst.parent.mkdir(parents=True, exist_ok=True)
    src_bytes = HOOKS_SOURCE.read_bytes()
    if not hooks_dst.is_file() or hooks_dst.read_bytes() != src_bytes:
        shutil.copyfile(str(HOOKS_SOURCE), str(hooks_dst))
        actions["forge_hooks.py"] = "installed"
        changed = True
    else:
        actions["forge_hooks.py"] = "up-to-date"

    # 2. Patch result_processor.py & llm_handler.py
    try:
        rp_changed, rp_msg = _patch_result_processor(rp_path)
        actions["result_processor.py"] = rp_msg
        changed = changed or rp_changed

        llm_changed, llm_msg = _patch_llm_handler(llm_path)
        actions["llm_handler.py"] = llm_msg
        changed = changed or llm_changed
    except RuntimeError as exc:
        return {
            "ok": False,
            "error": str(exc),
            "target": str(target),
            "actions": actions,
            "status": check_patch_status(target),
        }

    return {
        "ok": True,
        "mode": "apply",
        "target": str(target),
        "changed": changed,
        "actions": actions,
        "status": check_patch_status(target),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply or revert FORGE hooks on a forked CapsWriter-Offline tree")
    parser.add_argument("--target", type=str, default=str(DEFAULT_FORK_DIR), help="Forked CapsWriter-Offline root")
    parser.add_argument("--check", action="store_true", help="Report patch status without modifying files")
    parser.add_argument("--revert", action="store_true", help="Remove FORGE_HOOKS blocks and forge_hooks.py")
    parser.add_argument("--allow-external", action="store_true", help="Allow patching outside plugins/stt/engine/src")
    parser.add_argument("--json", action="store_true", help="Print machine-readable JSON output")
    args = parser.parse_args()

    target = Path(args.target)
    if args.check:
        status = check_patch_status(target)
        payload = {"ok": True, "target": str(target.expanduser().resolve()), "status": status}
        if args.json:
            print(json.dumps(payload, ensure_ascii=False))
        else:
            print(f"[forge-patch] {status}: {payload['target']}")
        return 0

    res = apply_patch(target, revert=args.revert, allow_external=args.allow_external)
    if args.json:
        print(json.dumps(res, ensure_ascii=False))
    else:
        if res.get("ok"):
            print(f"[forge-patch] {res.get('mode')} ok -> status={res.get('status')} changed={res.get('changed')}")
            for k, v in (res.get("actions") or {}).items():
                print(f"  - {k}: {v}")
        else:
            print(f"[forge-patch] ERROR: {res.get('error')}", file=sys.stderr)
    return 0 if res.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
