#!/usr/bin/env python3
"""
FORGE // STT Studio — Lightweight runtime hooks for forked CapsWriter-Offline.

Pure Python stdlib (Python 3.9+), zero external dependencies, never raises,
and never blocks the dictation output path.
"""

from __future__ import annotations

import json
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

SKIP_LLM = "__FORGE_SKIP_LLM__"

_CACHE_LOCK = threading.Lock()
_RULES_CACHE: Dict[str, Any] = {
    "path": "",
    "mtime_ns": -1,
    "size": -1,
    "rules": [],
}

# Leading Mandarin fillers:
# - Interjections / discourse markers (就是说, 呃, 嗯, 啊) can lead with or without punctuation
# - Demonstrative 那个 requires a following separator or another filler so "那个文件" stays intact
_LEADING_FILLER_RE = re.compile(
    r"^(?:"
    r"(?:就是说|呃|嗯|啊)(?:[，,、；;：:\s]+|(?=就是说|那个|呃|嗯|啊)|(?=\S))"
    r"|那个(?:[，,、；;：:\s]+|(?=就是说|那个|呃|嗯|啊))"
    r")+"
)

# Isolated mid-sentence fillers bounded by punctuation/whitespace
_ISOLATED_FILLER_RE = re.compile(
    r"([，,、；;\s]+)(?:就是说|那个|呃|嗯|啊)(?=[，,、；;。！？!?.\s]|$)"
)

# Trailing isolated fillers bounded by preceding punctuation/whitespace
_TRAILING_FILLER_RE = re.compile(
    r"[，,、；;\s]+(?:就是说|那个|呃|嗯|啊)[，,、；;。.]*\s*$"
)

# Duplicate punctuation cleanup after filler removal
_DUP_PUNC_RE = re.compile(r"([，,、；;])\s*[，,、；;]+")
_MULTI_SPACE_RE = re.compile(r"[ \t]{2,}")
_LEAD_PUNC_RE = re.compile(r"^[，,、；;\s]+")
_ASCII_WORD_CHAR_RE = re.compile(r"[A-Za-z0-9_]")


def _is_env_enabled(name: str, default: bool = True) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip().lower() not in ("0", "false", "no", "off")


def _rules_file_path() -> Optional[Path]:
    explicit = (os.environ.get("FORGE_STT_WINDOW_RULES") or "").strip()
    if explicit:
        return Path(explicit).expanduser()
    data_dir = (os.environ.get("FORGE_STT_DATA_DIR") or "").strip()
    if data_dir:
        return Path(data_dir).expanduser() / "window_rules.json"
    return None


def load_window_rules() -> List[Dict[str, Any]]:
    """Load window_rules.json with mtime/size cache for zero-restart hot reload."""
    try:
        if not _is_env_enabled("FORGE_STT_WINDOW_RULES_ENABLED", True):
            return []
        path = _rules_file_path()
        if path is None:
            return []
        path_str = str(path)
        try:
            st = path.stat()
        except OSError:
            with _CACHE_LOCK:
                _RULES_CACHE.update({"path": path_str, "mtime_ns": -1, "size": -1, "rules": []})
            return []

        mtime_ns = getattr(st, "st_mtime_ns", int(st.st_mtime * 1e9))
        size = st.st_size
        with _CACHE_LOCK:
            if (
                _RULES_CACHE["path"] == path_str
                and _RULES_CACHE["mtime_ns"] == mtime_ns
                and _RULES_CACHE["size"] == size
            ):
                return list(_RULES_CACHE["rules"])

        raw = path.read_text(encoding="utf-8", errors="ignore")
        doc = json.loads(raw)
        rules: List[Dict[str, Any]] = []
        if isinstance(doc, dict):
            if doc.get("enabled") is False:
                rules = []
            elif isinstance(doc.get("rules"), list):
                rules = [r for r in doc["rules"] if isinstance(r, dict)]
        elif isinstance(doc, list):
            rules = [r for r in doc if isinstance(r, dict)]

        with _CACHE_LOCK:
            _RULES_CACHE.update({
                "path": path_str,
                "mtime_ns": mtime_ns,
                "size": size,
                "rules": rules,
            })
        return list(rules)
    except Exception:
        return []


def _normalize_str_list(value: Any) -> List[str]:
    if isinstance(value, str):
        return [s.strip() for s in value.split(",") if s.strip()]
    if isinstance(value, list):
        return [str(s).strip() for s in value if str(s).strip()]
    return []


def match_window_rule(
    window_info: Optional[Dict[str, Any]],
    rules: Optional[List[Dict[str, Any]]] = None,
) -> Optional[Dict[str, Any]]:
    """Match active window info against enabled rules by process_match and title_match."""
    try:
        info = window_info if isinstance(window_info, dict) else {}
        process_name = str(info.get("process_name") or "").strip().lower()
        app_name = str(info.get("app_name") or "").strip().lower()
        title = str(info.get("title") or "")

        active_rules = load_window_rules() if rules is None else rules
        for rule in active_rules:
            if not isinstance(rule, dict) or not rule.get("enabled", True):
                continue

            proc_patterns = _normalize_str_list(rule.get("process_match"))
            title_pat = str(rule.get("title_match") or "").strip()
            if not proc_patterns and not title_pat:
                continue

            proc_ok = True
            if proc_patterns:
                proc_ok = False
                for pat in proc_patterns:
                    p = pat.lower()
                    if (process_name and (process_name == p or p in process_name)) or (
                        app_name and (app_name == p or p in app_name)
                    ):
                        proc_ok = True
                        break
            if not proc_ok:
                continue

            title_ok = True
            if title_pat:
                try:
                    title_ok = bool(re.search(title_pat, title, flags=re.IGNORECASE))
                except re.error:
                    title_ok = title_pat.lower() in title.lower()
            if not title_ok:
                continue

            return dict(rule)
        return None
    except Exception:
        return None


def apply_filler_cleanup(text: str) -> str:
    """Strip leading and isolated Mandarin fillers cleanly without erasing real content."""
    try:
        if not text or not isinstance(text, str):
            return text
        original = text
        cleaned = text.strip()
        if not cleaned:
            return original

        cleaned = _TRAILING_FILLER_RE.sub("", cleaned)
        cleaned = _LEADING_FILLER_RE.sub("", cleaned)
        cleaned = _ISOLATED_FILLER_RE.sub(lambda m: m.group(1), cleaned)
        cleaned = _DUP_PUNC_RE.sub(lambda m: m.group(1), cleaned)
        cleaned = _MULTI_SPACE_RE.sub(" ", cleaned)
        cleaned = _LEAD_PUNC_RE.sub("", cleaned).strip()

        # Preserve original if utterance consisted purely of a standalone interjection (e.g. "嗯")
        return cleaned if cleaned else original
    except Exception:
        return text


def apply_window_replacements(text: str, rule: Optional[Dict[str, Any]]) -> str:
    """Apply rule-specific literal [{ wrong, right }] replacements case-insensitively."""
    try:
        if not text or not isinstance(text, str) or not isinstance(rule, dict):
            return text
        repls = rule.get("replacements")
        if not isinstance(repls, list) or not repls:
            return text

        out = text
        for entry in repls:
            if not isinstance(entry, dict):
                continue
            wrong = str(entry.get("wrong") or "").strip()
            right_raw = entry.get("right")
            if not wrong or right_raw is None:
                continue
            right = str(right_raw)
            escaped = re.escape(wrong)
            prefix = r"(?<![A-Za-z0-9_])" if _ASCII_WORD_CHAR_RE.match(wrong[0]) else ""
            suffix = r"(?![A-Za-z0-9_])" if _ASCII_WORD_CHAR_RE.match(wrong[-1]) else ""
            pattern = f"{prefix}{escaped}{suffix}"
            out = re.sub(pattern, lambda _m, rep=right: rep, out, flags=re.IGNORECASE)
        return out
    except Exception:
        return text


def resolve_window_role(roles: Any, preferred_role: Any) -> Any:
    """
    Resolve a window rule's llm_role preference against loaded CapsWriter roles.

    Returns:
      - SKIP_LLM sentinel when preferred_role is "none"/"raw"/"off"/"skip"
      - Matching RoleConfig object when found and enabled
      - None to keep default behavior
    """
    try:
        pref = str(preferred_role or "").strip()
        if not pref:
            return None
        pref_low = pref.lower()
        if pref_low == "default":
            return None
        if pref_low in ("none", "raw", "off", "skip"):
            return SKIP_LLM
        if not isinstance(roles, dict) or not roles:
            return None

        # Exact key match
        direct = roles.get(pref)
        if direct is not None and getattr(direct, "enabled", True):
            return direct

        # Case-insensitive key / display_name / alias / module stem match
        for key, role_cfg in roles.items():
            if not getattr(role_cfg, "enabled", True):
                continue
            if str(key).strip().lower() == pref_low:
                return role_cfg
            display_name = str(getattr(role_cfg, "display_name", "") or "").strip().lower()
            if display_name and display_name == pref_low:
                return role_cfg
            names = getattr(role_cfg, "names", None)
            if isinstance(names, (list, tuple)):
                if any(str(n).strip().lower() == pref_low for n in names if n):
                    return role_cfg
            module_name = str(getattr(role_cfg, "module_name", "") or "").strip()
            if module_name:
                stem = module_name.rsplit(".", 1)[-1].strip().lower()
                if stem == pref_low:
                    return role_cfg
        return None
    except Exception:
        return None


def apply_window_rules(
    text: str,
    window_info: Optional[Dict[str, Any]],
    rules: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[str, Optional[Dict[str, Any]]]:
    """Match the active window rule and apply filler cleanup & replacements."""
    try:
        rule = match_window_rule(window_info, rules=rules)
        if not rule:
            return text, None
        out = text
        if rule.get("strip_fillers"):
            out = apply_filler_cleanup(out)
        out = apply_window_replacements(out, rule)
        meta: Dict[str, Any] = {
            "rule": rule,
            "rule_id": str(rule.get("id") or ""),
            "rule_name": str(rule.get("name") or rule.get("id") or ""),
            "llm_role": str(rule.get("llm_role") or "").strip(),
            "strip_fillers": bool(rule.get("strip_fillers", False)),
            "auto_enter": bool(rule.get("auto_enter", False)),
            "profile": str(rule.get("profile") or ""),
        }
        return out, meta
    except Exception:
        return text, None


def _post_json(url: str, body: bytes) -> None:
    try:
        req = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json; charset=utf-8"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=0.4):
            pass
    except (urllib.error.URLError, OSError, ValueError):
        pass
    except Exception:
        pass


def emit_dictation(payload: Dict[str, Any]) -> None:
    """Fire-and-forget daemon POST to FORGE_STT_HOOK_URL (0.4s timeout, never raises)."""
    try:
        url = (os.environ.get("FORGE_STT_HOOK_URL") or "").strip()
        if not url:
            return
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            return
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        t = threading.Thread(
            target=_post_json,
            args=(url, body),
            name="forge-stt-hook",
            daemon=True,
        )
        t.start()
    except Exception:
        pass
