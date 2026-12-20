#!/usr/bin/env python3
"""
FORGE // STT Studio — Cross-platform CapsWriter-Offline supervisor.

Pure Python stdlib (Python 3.9+) loopback HTTP API that non-destructively
detects, adopts, or manages CapsWriter-Offline Server & Client processes,
reads dictation history, edits hotwords with automatic backups, lists LLM
roles with strict secret redaction, and stores per-window profile rules.
"""

from __future__ import annotations

import argparse
import collections
import csv
import datetime as dt
import io
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

_ENGINE_SCRIPT_DIR = Path(__file__).resolve().parent
if str(_ENGINE_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_ENGINE_SCRIPT_DIR))
import apply_patch as forge_patcher
import forge_hooks

VERSION = "1.0.0"
PLUGIN_ID = "stt"
IS_WINDOWS = os.name == "nt"
IS_MACOS = sys.platform == "darwin"

ALLOWED_HOTWORD_FILES = ("hot.txt", "hot-rule.txt", "hot-server.txt")
MAX_BACKUPS_PER_FILE = 20
MAX_LIVE_EVENTS = 100
MAX_LIVE_HISTORY_LINES = 200
MODEL_DOWNLOADED_THRESHOLD_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_REQUEST_BYTES = 2 * 1024 * 1024  # 2 MB
YEAR_DIR_RE = re.compile(r"^\d{4}$")
MONTH_DIR_RE = re.compile(r"^\d{2}$")

# Secret redaction patterns for LLM/*.py role viewer
SECRET_ASSIGN_RE = re.compile(
    r"""(?ix)
    (\b(?:[a-z0-9_]*api[_-]?key|[a-z0-9_]*secret|auth[_-]?token|access[_-]?token|
         refresh[_-]?token|bearer[_-]?token|client[_-]?secret|password|passwd|
         private[_-]?key|token)\b
     \s*[:=]\s*)
    (?P<quote>['"])
    (?P<val>(?:\\.|(?!(?P=quote)).)*)
    (?P=quote)
    """
)
SECRET_ENV_DEFAULT_RE = re.compile(
    r"""(?ix)
    (os\.(?:getenv|environ\.get)\(\s*['"][^'"]*(?:key|secret|token|pass)[^'"]*['"]\s*,\s*)
    (?P<quote>['"])
    (?P<val>(?:\\.|(?!(?P=quote)).)+)
    (?P=quote)
    """
)
BEARER_RE = re.compile(r"(?i)\b(Bearer\s+)[A-Za-z0-9_\-\.=:+/]{6,}")
KNOWN_KEY_RE = re.compile(
    r"\b("
    r"sk-[A-Za-z0-9_\-]{8,}|"
    r"sk-ant-[A-Za-z0-9_\-]{8,}|"
    r"sk-proj-[A-Za-z0-9_\-]{8,}|"
    r"ghp_[A-Za-z0-9]{10,}|"
    r"gho_[A-Za-z0-9]{10,}|"
    r"github_pat_[A-Za-z0-9_]{12,}|"
    r"AIza[A-Za-z0-9_\-]{20,}|"
    r"xox[baprs]-[A-Za-z0-9\-]{10,}|"
    r"AKIA[0-9A-Z]{16}"
    r")\b"
)

# History parsing regexes
MD_AUDIO_LINK_RE = re.compile(r"!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]*)\]\((assets/[^)]+)\)")
HEADER_TIME_RE = re.compile(
    r"^(?:#{1,6}\s*|[-*]\s*)?(?:\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?\s+)?(?:\[(\d{1,2}:\d{2}(?::\d{2})?)\]|\((\d{1,2}:\d{2}(?::\d{2})?)\)|(\d{1,2}:\d{2}(?::\d{2})?))\s*[-—:]?\s*(.*)$"
)
TIME_IN_AUDIO_RE = re.compile(r"\((\d{8})-(\d{6})\)")
DATE_HEADER_RE = re.compile(r"^#{1,3}\s*\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?\s*$")

# Safe config extraction regexes
CONFIG_STR_RE = re.compile(r"^\s*(addr|port|model_type|__version__)\s*=\s*['\"]?([^'\"#\r\n]+)['\"]?", re.MULTILINE)

# Role metadata extraction regexes
ROLE_FIELD_RE = re.compile(r"""^\s*(name|model|base_url|api_url|url|enable|enabled|match)\s*=\s*(.+)$""", re.MULTILINE)

DEFAULT_WINDOW_RULES: List[Dict[str, Any]] = [
    {
        "id": "dev-ide",
        "name": "Code Editors / 编辑器",
        "enabled": True,
        "process_match": ["Code.exe", "Antigravity.exe", "Cursor.exe", "code", "cursor"],
        "title_match": "",
        "profile": "tech",
        "llm_role": "default",
        "hotword_boost": ["API", "TypeScript", "Rust", "Tauri", "Git", "JSON"],
        "strip_fillers": True,
        "replacements": [],
        "auto_enter": False,
        "note": "Prefer technical terminology and strip Mandarin fillers in editors.",
    },
    {
        "id": "chat-im",
        "name": "Chat Apps / 即时通讯",
        "enabled": True,
        "process_match": ["WeChat.exe", "Weixin.exe", "Telegram.exe", "Discord.exe", "Slack.exe", "Telegram"],
        "title_match": "",
        "profile": "casual",
        "llm_role": "none",
        "hotword_boost": [],
        "strip_fillers": False,
        "replacements": [],
        "auto_enter": False,
        "note": "Skip LLM for fast chat replies with natural phrasing.",
    },
    {
        "id": "terminal-cli",
        "name": "Terminal / 终端",
        "enabled": False,
        "process_match": ["WindowsTerminal.exe", "pwsh.exe", "powershell.exe", "iTerm2", "Terminal", "Alacritty"],
        "title_match": "",
        "profile": "raw",
        "llm_role": "none",
        "hotword_boost": ["kubectl", "cargo", "python", "git"],
        "strip_fillers": True,
        "replacements": [],
        "auto_enter": False,
        "note": "Raw recognition without LLM rewriting, fillers stripped for commands.",
    },
]


def parse_bool_env(name: str, default: bool) -> bool:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "" or raw.strip().startswith("${"):
        return default
    return raw.strip().lower() in ("1", "true", "yes", "on")


def now_iso() -> str:
    return dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def redact_secrets(text: str) -> Tuple[str, int]:
    """Redact API keys, bearer tokens, and secret literals from source text."""
    count = 0

    def _sub_assign(match: re.Match) -> str:
        nonlocal count
        val = match.group("val")
        if not val or val.strip() in ("[REDACTED]", "REDACTED", "your-api-key", ""):
            return match.group(0)
        count += 1
        q = match.group("quote")
        return f"{match.group(1)}{q}[REDACTED]{q}"

    def _sub_env(match: re.Match) -> str:
        nonlocal count
        val = match.group("val")
        if not val or val.strip() in ("[REDACTED]", "REDACTED"):
            return match.group(0)
        count += 1
        q = match.group("quote")
        return f"{match.group(1)}{q}[REDACTED]{q}"

    def _sub_bearer(match: re.Match) -> str:
        nonlocal count
        count += 1
        return f"{match.group(1)}[REDACTED]"

    def _sub_key(match: re.Match) -> str:
        nonlocal count
        count += 1
        return "[REDACTED]"

    out = SECRET_ENV_DEFAULT_RE.sub(_sub_env, text)
    out = SECRET_ASSIGN_RE.sub(_sub_assign, out)
    out = BEARER_RE.sub(_sub_bearer, out)
    out = KNOWN_KEY_RE.sub(_sub_key, out)
    return out, count


def atomic_write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.forge_tmp_{os.getpid()}")
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(content)
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        os.replace(str(tmp), str(path))
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def is_capswriter_dir(path: Path) -> bool:
    if not path.is_dir():
        return False
    markers = (
        "start_server.exe",
        "start_client.exe",
        "start_server.py",
        "start_client.py",
        "core_server.py",
        "core_client.py",
        "config_server.py",
        "config_client.py",
        "hot.txt",
        "core",
    )
    return any((path / m).exists() for m in markers)


def read_text_safe(path: Path) -> str:
    for enc in ("utf-8-sig", "utf-8", "gb18030", "latin-1"):
        try:
            return path.read_text(encoding=enc)
        except (UnicodeDecodeError, OSError):
            continue
    return ""


def decode_bytes_safe(data: bytes) -> str:
    for enc in ("utf-8", "mbcs" if IS_WINDOWS else "utf-8", "gbk", "latin-1"):
        try:
            return data.decode(enc)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", errors="replace")


def parse_memory_kb(raw: str) -> float:
    digits = re.sub(r"[^\d]", "", raw or "")
    if not digits:
        return 0.0
    try:
        return round(int(digits) / 1024.0, 1)
    except ValueError:
        return 0.0


def kill_process_tree(pid: int) -> bool:
    if pid <= 0 or pid == os.getpid():
        return False
    try:
        if IS_WINDOWS:
            res = subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=8,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            return res.returncode == 0
        else:
            try:
                pgid = os.getpgid(pid)
            except ProcessLookupError:
                return True
            try:
                os.killpg(pgid, signal.SIGTERM)
            except ProcessLookupError:
                return True
            deadline = time.time() + 3.0
            while time.time() < deadline:
                try:
                    os.kill(pid, 0)
                except ProcessLookupError:
                    return True
                time.sleep(0.15)
            try:
                os.killpg(pgid, signal.SIGKILL)
            except ProcessLookupError:
                return True
            return True
    except Exception:
        return False


class RingLogger:
    def __init__(self, maxlen: int = 400) -> None:
        self._buf: collections.deque = collections.deque(maxlen=maxlen)
        self._lock = threading.Lock()

    def log(self, level: str, source: str, message: str) -> None:
        entry = {
            "ts": now_iso(),
            "level": level.upper(),
            "source": source,
            "message": str(message),
        }
        with self._lock:
            self._buf.append(entry)

    def info(self, source: str, message: str) -> None:
        self.log("INFO", source, message)

    def warn(self, source: str, message: str) -> None:
        self.log("WARN", source, message)

    def error(self, source: str, message: str) -> None:
        self.log("ERROR", source, message)

    def get(self, limit: int = 120) -> List[Dict[str, str]]:
        limit = max(1, min(400, int(limit)))
        with self._lock:
            items = list(self._buf)
        return items[-limit:]


class CapsWriterSupervisor:
    def __init__(
        self,
        plugin_dir: Path,
        data_dir: Path,
        configured_engine_dir: str,
        autostart_engine: bool,
        hide_console: bool,
        window_rules_enabled: bool,
        port: int = 16018,
    ) -> None:
        self.plugin_dir = plugin_dir.resolve()
        self.data_dir = data_dir.resolve()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.backups_dir = self.data_dir / "backups"
        self.logs_dir = self.data_dir / "logs"
        self.window_rules_path = self.data_dir / "window_rules.json"
        self.live_history_path = self.data_dir / "live_history.jsonl"
        self.port = int(port)

        self.configured_engine_dir = self._clean_setting(configured_engine_dir)
        self.autostart_engine = autostart_engine
        self.hide_console = hide_console
        self.window_rules_enabled = window_rules_enabled

        self.logger = RingLogger()
        self.lock = threading.Lock()
        self.live_events: collections.deque = collections.deque(maxlen=MAX_LIVE_EVENTS)
        self._load_live_events()
        self.supervisor_started_at = time.time()
        self.engine_started_at: Optional[float] = None
        self.stop_event = threading.Event()

        self.managed_procs: Dict[str, Optional[subprocess.Popen]] = {
            "server": None,
            "client": None,
        }
        self.managed_log_handles: Dict[str, Optional[Any]] = {
            "server": None,
            "client": None,
        }
        self.adopted_pids: Dict[str, Set[int]] = {
            "server": set(),
            "client": set(),
        }
        self._proc_cache_ts = 0.0
        self._proc_cache: Dict[str, Dict[int, float]] = {"server": {}, "client": {}}
        self._shutting_down = False

        self.engine_dir: Optional[Path] = self._detect_engine_dir()
        self.logger.info("supervisor", f"STT Studio supervisor v{VERSION} initialized on {sys.platform}")
        if self.engine_dir:
            kind = "forked" if self.is_forked() else "external"
            self.logger.info("detect", f"Engine dir ({kind}): {self.engine_dir}")
        else:
            self.logger.warn("detect", "CapsWriter-Offline engine directory not found yet.")

        # Initial process adoption check
        self._initial_scan()

    @staticmethod
    def _clean_setting(value: str) -> str:
        val = (value or "").strip()
        if val.startswith("${") and val.endswith("}"):
            return ""
        return val

    def _candidate_engine_dirs(self) -> List[Path]:
        candidates: List[Path] = []
        if self.configured_engine_dir:
            candidates.append(Path(self.configured_engine_dir).expanduser())

        # Forked source inside plugin takes priority over global default paths
        candidates.append(self.plugin_dir / "engine" / "src")

        home = Path.home()
        if IS_WINDOWS:
            candidates.extend([
                Path(r"D:\Tools\CapsWriter-Offline\CapsWriter-Offline"),
                Path(r"D:\Tools\CapsWriter-Offline"),
                home / "CapsWriter-Offline",
                home / "Tools" / "CapsWriter-Offline",
                home / "Tools" / "CapsWriter-Offline" / "CapsWriter-Offline",
                Path(r"C:\Tools\CapsWriter-Offline"),
                Path(r"C:\Tools\CapsWriter-Offline\CapsWriter-Offline"),
            ])
        else:
            candidates.extend([
                home / "CapsWriter-Offline",
                home / "Tools" / "CapsWriter-Offline",
                home / "caps-writer-offline",
                Path("/opt/CapsWriter-Offline"),
            ])
        return candidates

    def _detect_engine_dir(self) -> Optional[Path]:
        # If user explicitly supplied engine_dir, check it strictly first
        if self.configured_engine_dir:
            explicit = Path(self.configured_engine_dir).expanduser()
            if explicit.is_dir():
                return explicit.resolve()
            self.logger.warn("detect", f"Configured engine_dir does not exist: {explicit}")

        for cand in self._candidate_engine_dirs():
            try:
                if cand.is_dir() and is_capswriter_dir(cand):
                    return cand.resolve()
            except OSError:
                continue
        return None

    def _read_fork_meta(self) -> Dict[str, Any]:
        if not self.engine_dir:
            return {}
        meta_path = self.engine_dir / ".forge-fork.json"
        if not meta_path.is_file():
            return {}
        try:
            data = json.loads(read_text_safe(meta_path))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def is_forked(self) -> bool:
        if not self.engine_dir:
            return False
        fork_root = (self.plugin_dir / "engine" / "src").resolve()
        try:
            if self.engine_dir.resolve() == fork_root:
                return True
        except OSError:
            pass
        return (self.engine_dir / ".forge-fork.json").is_file()

    def _find_weights_dir(self) -> Optional[Path]:
        if self.engine_dir:
            local_models = self.engine_dir / "models"
            if self._dir_has_downloaded_models(local_models):
                return local_models
            meta = self._read_fork_meta()
            wd = meta.get("weights_dir")
            if isinstance(wd, str) and wd.strip():
                p = Path(wd).expanduser()
                if p.is_dir():
                    return p
        # Check external candidates as fallback when forked without local weights
        if self.is_forked():
            for cand in self._candidate_engine_dirs():
                if self.engine_dir and cand.resolve() == self.engine_dir.resolve():
                    continue
                models_dir = cand / "models"
                if self._dir_has_downloaded_models(models_dir):
                    return models_dir
        if self.engine_dir:
            return self.engine_dir / "models"
        return None

    @staticmethod
    def _dir_has_downloaded_models(models_dir: Path) -> bool:
        if not models_dir.is_dir():
            return False
        try:
            for sub in models_dir.iterdir():
                if not sub.is_dir():
                    continue
                total = 0
                for root, _dirs, files in os.walk(sub):
                    for fn in files:
                        try:
                            total += os.path.getsize(os.path.join(root, fn))
                        except OSError:
                            continue
                        if total >= MODEL_DOWNLOADED_THRESHOLD_BYTES:
                            return True
        except OSError:
            pass
        return False

    def _initial_scan(self) -> None:
        procs = self._scan_system_processes(force=True)
        for role in ("server", "client"):
            pids = set(procs[role].keys())
            if pids:
                self.adopted_pids[role] = pids
                self.logger.info(
                    "adopt",
                    f"Adopted running CapsWriter {role} PID(s): {sorted(pids)} (will not duplicate or kill on exit).",
                )

    def _scan_system_processes(self, force: bool = False) -> Dict[str, Dict[int, float]]:
        now = time.time()
        if not force and (now - self._proc_cache_ts) < 1.5:
            return {
                "server": dict(self._proc_cache["server"]),
                "client": dict(self._proc_cache["client"]),
            }

        found: Dict[str, Dict[int, float]] = {"server": {}, "client": {}}
        my_pid = os.getpid()

        if IS_WINDOWS:
            found = self._scan_windows_processes(my_pid)
        else:
            found = self._scan_unix_processes(my_pid)

        self._proc_cache = found
        self._proc_cache_ts = now
        return {
            "server": dict(found["server"]),
            "client": dict(found["client"]),
        }

    def _scan_windows_processes(self, my_pid: int) -> Dict[str, Dict[int, float]]:
        found: Dict[str, Dict[int, float]] = {"server": {}, "client": {}}
        no_win = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            res = subprocess.run(
                ["tasklist", "/FO", "CSV", "/NH"],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=5,
                creationflags=no_win,
            )
            text = decode_bytes_safe(res.stdout or b"")
            reader = csv.reader(io.StringIO(text))
            for row in reader:
                if len(row) < 5:
                    continue
                img = row[0].strip().lower()
                try:
                    pid = int(row[1].strip())
                except ValueError:
                    continue
                if pid == my_pid:
                    continue
                mem_mb = parse_memory_kb(row[4])
                if img in ("start_server.exe", "core_server.exe"):
                    found["server"][pid] = mem_mb
                elif img in ("start_client.exe", "core_client.exe"):
                    found["client"][pid] = mem_mb
        except Exception:
            pass

        # If forked source (or python-launched server/client) is tracked or missing exe hits,
        # inspect python processes cheaply via Get-CimInstance only when needed.
        need_py_scan = self.is_forked() or any(
            self.managed_procs[r] is not None and self.managed_procs[r].poll() is None
            for r in ("server", "client")
        )
        if need_py_scan and (not found["server"] or not found["client"]):
            ps_cmd = (
                "Get-CimInstance Win32_Process -Filter \"Name LIKE 'python%'\" | "
                "Select-Object ProcessId,ParentProcessId,WorkingSetSize,CommandLine | "
                "ConvertTo-Json -Compress"
            )
            try:
                res = subprocess.run(
                    ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps_cmd],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    timeout=5,
                    creationflags=no_win,
                )
                raw = decode_bytes_safe(res.stdout or b"").strip()
                if raw:
                    data = json.loads(raw)
                    items = data if isinstance(data, list) else [data]
                    unified_pids: Set[int] = set()
                    spawn_children: List[Tuple[int, int, float]] = []
                    for item in items:
                        if not isinstance(item, dict):
                            continue
                        pid = int(item.get("ProcessId") or 0)
                        ppid = int(item.get("ParentProcessId") or 0)
                        if not pid or pid == my_pid:
                            continue
                        cmd = str(item.get("CommandLine") or "").lower()
                        if "supervisor.py" in cmd:
                            continue
                        ws = float(item.get("WorkingSetSize") or 0)
                        mem_mb = round(ws / (1024.0 * 1024.0), 1)
                        if "unified_stt.py" in cmd:
                            found["client"].setdefault(pid, mem_mb)
                            unified_pids.add(pid)
                        elif "forge-stt-asr-worker" in cmd:
                            found["server"].setdefault(pid, mem_mb)
                        elif any(k in cmd for k in ("start_server.py", "core_server.py", "core.server.app")):
                            found["server"].setdefault(pid, mem_mb)
                        elif any(k in cmd for k in ("start_client.py", "core_client.py", "core.client.app")):
                            found["client"].setdefault(pid, mem_mb)
                        elif "multiprocessing" in cmd or "spawn_main" in cmd:
                            spawn_children.append((pid, ppid, mem_mb))
                    # Attach multiprocessing spawn children (e.g. ASR Worker holding ~1.5 GB model) to server slot
                    for pid, ppid, mem_mb in spawn_children:
                        if ppid in unified_pids or ppid in found["server"]:
                            found["server"].setdefault(pid, mem_mb)
                            unified_pids.add(pid)
            except Exception:
                pass

        return found

    def _scan_unix_processes(self, my_pid: int) -> Dict[str, Dict[int, float]]:
        found: Dict[str, Dict[int, float]] = {"server": {}, "client": {}}
        try:
            res = subprocess.run(
                ["ps", "-axo", "pid=,rss=,args="],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=5,
            )
            text = decode_bytes_safe(res.stdout or b"")
            for line in text.splitlines():
                parts = line.strip().split(None, 2)
                if len(parts) < 3:
                    continue
                try:
                    pid = int(parts[0])
                    rss_kb = float(parts[1])
                except ValueError:
                    continue
                if pid == my_pid:
                    continue
                cmd = parts[2].lower()
                if "supervisor.py" in cmd or "fork-capswriter" in cmd:
                    continue
                mem_mb = round(rss_kb / 1024.0, 1)
                if "unified_stt.py" in cmd:
                    found["client"][pid] = mem_mb
                elif "forge-stt-asr-worker" in cmd:
                    found["server"][pid] = mem_mb
                elif any(k in cmd for k in ("start_server.py", "core_server.py", "core.server.app", "/start_server")):
                    found["server"][pid] = mem_mb
                elif any(k in cmd for k in ("start_client.py", "core_client.py", "core.client.app", "/start_client")):
                    found["client"][pid] = mem_mb
        except Exception:
            pass
        return found

    def _resolve_launch_command(self, role: str) -> Optional[List[str]]:
        if not self.engine_dir or not self.engine_dir.is_dir():
            return None
        py = sys.executable or ("python" if IS_WINDOWS else "python3")
        if role == "server":
            candidates = [
                ("start_server.exe", [str(self.engine_dir / "start_server.exe")]),
                ("start_server.py", [py, str(self.engine_dir / "start_server.py")]),
                ("core_server.py", [py, str(self.engine_dir / "core_server.py")]),
                ("core/server/app.py", [py, "-m", "core.server.app"]),
            ]
        else:
            candidates = [
                ("start_client.exe", [str(self.engine_dir / "start_client.exe")]),
                ("start_client.py", [py, str(self.engine_dir / "start_client.py")]),
                ("core_client.py", [py, str(self.engine_dir / "core_client.py")]),
                ("core/client/app.py", [py, "-m", "core.client.app"]),
            ]
        for marker, cmd in candidates:
            if (self.engine_dir / marker).is_file():
                if marker.endswith(".exe") and not IS_WINDOWS:
                    continue
                return cmd
        return None

    def _close_log_handle(self, role: str) -> None:
        fh = self.managed_log_handles.get(role)
        if fh is not None:
            try:
                fh.close()
            except OSError:
                pass
            self.managed_log_handles[role] = None

    def _spawn_role(self, role: str) -> Tuple[bool, str]:
        cmd = self._resolve_launch_command(role)
        if not cmd:
            return False, f"No launchable {role} entrypoint found in {self.engine_dir}"

        self.logs_dir.mkdir(parents=True, exist_ok=True)
        log_path = self.logs_dir / f"{role}.log"
        self._close_log_handle(role)
        log_fh = open(log_path, "ab")
        self.managed_log_handles[role] = log_fh

        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        env["FORGE_STT_HOOK_URL"] = f"http://127.0.0.1:{self.port}/api/events/dictation"
        env["FORGE_STT_DATA_DIR"] = str(self.data_dir)
        env["FORGE_STT_WINDOW_RULES"] = str(self.window_rules_path)
        env["FORGE_STT_WINDOW_RULES_ENABLED"] = "1" if self.window_rules_enabled else "0"
        env["FORGE_STT_HIDE_TRAY"] = "1"
        if self.is_forked():
            weights_dir = self._find_weights_dir()
            if weights_dir:
                env["FORGE_STT_WEIGHTS_DIR"] = str(weights_dir)

        kwargs: Dict[str, Any] = {
            "cwd": str(self.engine_dir),
            "env": env,
            "stdin": subprocess.DEVNULL,
            "stdout": log_fh,
            "stderr": subprocess.STDOUT,
        }
        if IS_WINDOWS:
            flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            if self.hide_console:
                flags |= getattr(subprocess, "CREATE_NO_WINDOW", 0)
            kwargs["creationflags"] = flags
        else:
            kwargs["start_new_session"] = True

        try:
            proc = subprocess.Popen(cmd, **kwargs)
        except Exception as exc:
            self._close_log_handle(role)
            return False, f"Failed to spawn {role}: {exc}"

        self.managed_procs[role] = proc
        self.adopted_pids[role].discard(proc.pid)
        self.logger.info("engine", f"Started {role} (PID {proc.pid}): {' '.join(cmd)}")
        return True, f"Started {role} (PID {proc.pid})"

    def _role_state(self, role: str, scanned: Dict[str, Dict[int, float]]) -> Dict[str, Any]:
        managed = self.managed_procs.get(role)
        managed_alive = managed is not None and managed.poll() is None
        if managed is not None and not managed_alive:
            self.managed_procs[role] = None
            self._close_log_handle(role)

        role_procs = dict(scanned.get(role, {}))
        pids = sorted(role_procs.keys())
        mem_mb = round(sum(role_procs.values()), 1)

        if managed_alive and managed is not None:
            if managed.pid not in role_procs:
                pids = sorted(set(pids) | {managed.pid})
            source = "managed"
        elif pids:
            self.adopted_pids[role] = set(pids)
            source = "adopted"
        else:
            self.adopted_pids[role].clear()
            source = "stopped"

        return {
            "running": bool(pids),
            "pids": pids,
            "memory_mb": mem_mb,
            "source": source,
            "entrypoint_found": self._resolve_launch_command(role) is not None,
        }

    def _find_unified_python(self, weights_dir: Optional[Path]) -> str:
        """Prefer a Python interpreter whose major.minor matches shared internal/ python3*.dll."""
        env_py = os.environ.get("FORGE_STT_PYTHON", "").strip()
        if env_py and Path(env_py).is_file():
            return env_py
        py = sys.executable or ("python" if IS_WINDOWS else "python3")
        if not weights_dir:
            return py
        internal = weights_dir.parent / "internal"
        if not internal.is_dir():
            return py
        target_ver = None
        for dll in sorted(internal.glob("python3*.dll")):
            m = re.match(r"python(3)(\d+)\.dll", dll.name.lower())
            if m:
                target_ver = f"{m.group(1)}.{m.group(2)}"
                break
        if not target_ver:
            return py
        cur_ver = f"{sys.version_info.major}.{sys.version_info.minor}"
        if cur_ver == target_ver:
            return py
        # Check PATH for python3.X (macOS/Linux/pyenv) and sibling Conda envs (resolving past venv shims via _base_executable/base_prefix)
        which_py = shutil.which(f"python{target_ver}")
        if which_py:
            return which_py
        base_roots: List[Path] = []
        for raw_exe in (getattr(sys, "_base_executable", ""), py):
            if raw_exe:
                p = Path(raw_exe).resolve()
                base_roots.extend([p.parent, p.parent.parent])
        for raw_prefix in (getattr(sys, "base_prefix", ""), getattr(sys, "prefix", "")):
            if raw_prefix:
                p = Path(raw_prefix).resolve()
                base_roots.extend([p, p.parent])
        conda_exe = os.environ.get("CONDA_EXE", "") or (shutil.which("conda") or "")
        if conda_exe:
            cp = Path(conda_exe).resolve()
            base_roots.extend([cp.parent, cp.parent.parent])
        seen: Set[str] = set()
        for root in base_roots:
            key = str(root).lower()
            if key in seen:
                continue
            seen.add(key)
            cand = root / "envs" / target_ver / ("python.exe" if IS_WINDOWS else "bin/python")
            if cand.is_file():
                return str(cand)
        return py

    def _spawn_unified(self) -> Tuple[bool, str]:
        unified_script = self.plugin_dir / "engine" / "unified_stt.py"
        if not unified_script.is_file() or not self.engine_dir:
            return False, "unified_stt.py not available"
        weights_dir = self._find_weights_dir()
        py = self._find_unified_python(weights_dir)
        cmd: List[str] = [py, str(unified_script), "--src", str(self.engine_dir)]
        if weights_dir:
            cmd.extend(["--weights-dir", str(weights_dir)])

        self.logs_dir.mkdir(parents=True, exist_ok=True)
        log_path = self.logs_dir / "unified.log"
        self._close_log_handle("client")
        log_fh = open(log_path, "ab")
        self.managed_log_handles["client"] = log_fh

        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        env["FORGE_STT_HOOK_URL"] = f"http://127.0.0.1:{self.port}/api/events/dictation"
        env["FORGE_STT_DATA_DIR"] = str(self.data_dir)
        env["FORGE_STT_WINDOW_RULES"] = str(self.window_rules_path)
        env["FORGE_STT_WINDOW_RULES_ENABLED"] = "1" if self.window_rules_enabled else "0"
        env["FORGE_STT_HIDE_TRAY"] = "1"
        if weights_dir:
            env["FORGE_STT_WEIGHTS_DIR"] = str(weights_dir)

        kwargs: Dict[str, Any] = {
            "cwd": str(self.engine_dir),
            "env": env,
            "stdin": subprocess.DEVNULL,
            "stdout": log_fh,
            "stderr": subprocess.STDOUT,
        }
        if IS_WINDOWS:
            flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
            if self.hide_console:
                flags |= getattr(subprocess, "CREATE_NO_WINDOW", 0)
            kwargs["creationflags"] = flags
        else:
            kwargs["start_new_session"] = True

        try:
            proc = subprocess.Popen(cmd, **kwargs)
        except Exception as exc:
            self._close_log_handle("client")
            return False, f"Failed to spawn unified STT engine: {exc}"

        self.managed_procs["client"] = proc
        self.adopted_pids["client"].discard(proc.pid)
        self.logger.info("engine", f"Started unified two-in-one STT engine (PID {proc.pid}): {' '.join(cmd)}")
        return True, f"Started unified STT engine (PID {proc.pid})"

    def start_engine(self) -> Dict[str, Any]:
        with self.lock:
            if not self.engine_dir or not self.engine_dir.is_dir():
                msg = "CapsWriter-Offline engine directory not found. Configure engine_dir in settings."
                self.logger.error("engine", msg)
                return {"ok": False, "error": msg, "status": self._build_status_unlocked(force_scan=True)}

            scanned = self._scan_system_processes(force=True)
            messages: List[str] = []
            errors: List[str] = []

            server_state = self._role_state("server", scanned)
            client_state = self._role_state("client", scanned)
            unified_script = self.plugin_dir / "engine" / "unified_stt.py"

            # Prefer true two-in-one local queue engine when source is forked and nothing else is running
            if self.is_forked() and unified_script.is_file() and not server_state["running"] and not client_state["running"]:
                ok, msg = self._spawn_unified()
                if ok:
                    messages.append(msg)
                    self.engine_started_at = time.time()
                else:
                    self.logger.error("engine", msg)
                    errors.append(msg)
                return {
                    "ok": len(errors) == 0,
                    "messages": messages,
                    "errors": errors,
                    "error": "; ".join(errors) if errors else None,
                    "status": self._build_status_unlocked(force_scan=True),
                }

            for idx, role in enumerate(("server", "client")):
                state = self._role_state(role, scanned)
                if state["running"]:
                    msg = f"{role} already running ({state['source']}, PIDs {state['pids']}); skipping spawn."
                    self.logger.info("engine", msg)
                    messages.append(msg)
                    continue
                ok, msg = self._spawn_role(role)
                if ok:
                    messages.append(msg)
                    if idx == 0:
                        time.sleep(0.8)
                else:
                    self.logger.error("engine", msg)
                    errors.append(msg)

            if self.engine_started_at is None and any(
                self.managed_procs[r] is not None and self.managed_procs[r].poll() is None
                for r in ("server", "client")
            ):
                self.engine_started_at = time.time()

            status = self._build_status_unlocked(force_scan=True)
            return {
                "ok": len(errors) == 0,
                "messages": messages,
                "errors": errors,
                "error": "; ".join(errors) if errors else None,
                "status": status,
            }

    def stop_engine(self, include_adopted: bool = True) -> Dict[str, Any]:
        with self.lock:
            stopped: List[str] = []
            skipped_adopted: List[int] = []
            scanned = self._scan_system_processes(force=True)

            for role in ("client", "server"):
                managed = self.managed_procs.get(role)
                managed_pid: Optional[int] = None
                if managed is not None:
                    managed_pid = managed.pid
                    if managed.poll() is None:
                        kill_process_tree(managed.pid)
                        try:
                            managed.wait(timeout=3)
                        except Exception:
                            pass
                        stopped.append(f"{role}:{managed.pid}")
                        self.logger.info("engine", f"Stopped managed {role} (PID {managed.pid})")
                    self.managed_procs[role] = None
                    self._close_log_handle(role)

                for pid in sorted(scanned.get(role, {}).keys()):
                    if pid == managed_pid:
                        continue
                    if include_adopted:
                        if kill_process_tree(pid):
                            stopped.append(f"{role}:{pid}")
                            self.logger.info("engine", f"Stopped adopted {role} (PID {pid})")
                    else:
                        skipped_adopted.append(pid)

                if include_adopted:
                    self.adopted_pids[role].clear()

            if all(self.managed_procs[r] is None for r in ("server", "client")):
                self.engine_started_at = None

            if skipped_adopted:
                self.logger.info(
                    "engine",
                    f"Preserved externally adopted process PID(s): {sorted(set(skipped_adopted))}",
                )

            status = self._build_status_unlocked(force_scan=True)
            return {
                "ok": True,
                "stopped": stopped,
                "preserved_adopted": sorted(set(skipped_adopted)),
                "status": status,
            }

    def restart_engine(self, include_adopted: bool = True) -> Dict[str, Any]:
        self.logger.info("engine", "Restarting CapsWriter-Offline engine...")
        self.stop_engine(include_adopted=include_adopted)
        time.sleep(0.6)
        return self.start_engine()

    def shutdown(self) -> None:
        if self._shutting_down:
            return
        self._shutting_down = True
        self.stop_event.set()
        self.logger.info("supervisor", "Shutting down supervisor (stopping managed processes only)...")
        self.stop_engine(include_adopted=False)

    def _get_model_info(self) -> Dict[str, Any]:
        info: Dict[str, Any] = {
            "active_model_type": "unknown",
            "server_port": 6016,
            "server_addr": "127.0.0.1",
            "engine_version": None,
            "models_dir": None,
            "models": [],
            "total_size_mb": 0.0,
            "downloaded_count": 0,
        }
        if not self.engine_dir:
            return info

        cfg_path = self.engine_dir / "config_server.py"
        if cfg_path.is_file():
            raw = read_text_safe(cfg_path)
            for key, val in CONFIG_STR_RE.findall(raw):
                val = val.strip()
                if key == "model_type":
                    info["active_model_type"] = val
                elif key == "port":
                    try:
                        info["server_port"] = int(val)
                    except ValueError:
                        pass
                elif key == "addr":
                    info["server_addr"] = val
                elif key == "__version__":
                    info["engine_version"] = val

        weights_dir = self._find_weights_dir()
        if weights_dir and weights_dir.is_dir():
            info["models_dir"] = str(weights_dir)
            models: List[Dict[str, Any]] = []
            total_bytes = 0
            downloaded_count = 0
            try:
                for sub in sorted(weights_dir.iterdir(), key=lambda p: p.name.lower()):
                    if not sub.is_dir():
                        continue
                    sub_bytes = 0
                    file_count = 0
                    for root, _dirs, files in os.walk(sub):
                        for fn in files:
                            file_count += 1
                            try:
                                sub_bytes += os.path.getsize(os.path.join(root, fn))
                            except OSError:
                                continue
                    downloaded = sub_bytes >= MODEL_DOWNLOADED_THRESHOLD_BYTES
                    if downloaded:
                        downloaded_count += 1
                    total_bytes += sub_bytes
                    models.append({
                        "name": sub.name,
                        "size_mb": round(sub_bytes / (1024.0 * 1024.0), 1),
                        "file_count": file_count,
                        "downloaded": downloaded,
                    })
            except OSError:
                pass
            models.sort(key=lambda m: (-int(m["downloaded"]), -m["size_mb"], m["name"].lower()))
            info["models"] = models
            info["total_size_mb"] = round(total_bytes / (1024.0 * 1024.0), 1)
            info["downloaded_count"] = downloaded_count

        return info

    def _count_hotwords_file(self, filename: str) -> int:
        if not self.engine_dir:
            return 0
        fp = self.engine_dir / filename
        if not fp.is_file():
            return 0
        raw = read_text_safe(fp)
        count = 0
        for line in raw.splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#"):
                count += 1
        return count

    def _build_status_unlocked(self, force_scan: bool = False) -> Dict[str, Any]:
        scanned = self._scan_system_processes(force=force_scan)
        server = self._role_state("server", scanned)
        client = self._role_state("client", scanned)

        if not self.engine_dir or not self.engine_dir.is_dir():
            mode = "missing"
        elif not server["running"] and not client["running"]:
            mode = "stopped"
        else:
            sources = {s["source"] for s in (server, client) if s["running"]}
            if sources == {"managed"}:
                mode = "managed"
            elif sources == {"adopted"}:
                mode = "adopted"
            else:
                mode = "mixed"

        hotword_counts = {fn: self._count_hotwords_file(fn) for fn in ALLOWED_HOTWORD_FILES}
        is_forked = self.is_forked()
        if not self.engine_dir or not self.engine_dir.is_dir():
            hooks_status = "n/a"
            engine_source_mode = "missing"
        elif is_forked:
            hooks_status = forge_patcher.check_patch_status(self.engine_dir)
            engine_source_mode = "forked"
        else:
            hooks_status = "n/a"
            engine_source_mode = "managed" if mode == "managed" else "adopted"

        unified_pids = sorted(set(server["pids"]) | set(client["pids"]))
        unified_mem_mb = round(float(server["memory_mb"]) + float(client["memory_mb"]), 1)
        unified_running = bool(server["running"] or client["running"])
        unified_source = (
            "managed" if mode == "managed"
            else "adopted" if mode == "adopted"
            else "mixed" if mode == "mixed"
            else "stopped"
        )
        unified = {
            "running": unified_running,
            "pids": unified_pids,
            "total_memory_mb": unified_mem_mb,
            "source": unified_source,
            "asr_worker": {
                "running": server["running"],
                "pids": server["pids"],
                "memory_mb": server["memory_mb"],
                "source": server["source"],
            },
            "capture_worker": {
                "running": client["running"],
                "pids": client["pids"],
                "memory_mb": client["memory_mb"],
                "source": client["source"],
            },
            "unified_entry_available": (self.plugin_dir / "engine" / "unified_stt.py").is_file(),
        }

        uptime_ref = self.engine_started_at if (self.engine_started_at and mode in ("managed", "mixed")) else self.supervisor_started_at
        return {
            "ok": True,
            "engine_found": bool(self.engine_dir and self.engine_dir.is_dir()),
            "engine_dir": str(self.engine_dir) if self.engine_dir else "",
            "is_forked": is_forked,
            "hooks_status": hooks_status,
            "live_events_count": len(self.live_events),
            "engine_source_mode": engine_source_mode,
            "mode": mode,
            "unified": unified,
            "server": server,
            "client": client,
            "model_info": self._get_model_info(),
            "hotword_counts": hotword_counts,
            "uptime_s": int(max(0, time.time() - uptime_ref)),
            "supervisor_uptime_s": int(max(0, time.time() - self.supervisor_started_at)),
            "autostart_engine": self.autostart_engine,
            "hide_console": self.hide_console,
            "window_rules_enabled": self.window_rules_enabled,
            "platform": sys.platform,
            "data_dir": str(self.data_dir),
            "supervisor_pid": os.getpid(),
            "version": VERSION,
        }

    def apply_engine_patch(self, revert: bool = False, allow_external: bool = False) -> Tuple[int, Dict[str, Any]]:
        with self.lock:
            if not self.engine_dir or not self.engine_dir.is_dir():
                return 404, {"ok": False, "error": "Engine directory not found.", "hooks_status": "n/a"}
            if not self.is_forked() and not allow_external:
                return 400, {
                    "ok": False,
                    "error": (
                        "Refusing to patch external un-forked engine directory. "
                        "Fork into plugins/stt/engine/src first using scripts/fork-capswriter."
                    ),
                    "hooks_status": "n/a",
                }
            res = forge_patcher.apply_patch(
                self.engine_dir,
                revert=revert,
                allow_external=allow_external,
            )
            if res.get("ok"):
                self.logger.info(
                    "hooks",
                    f"{'Reverted' if revert else 'Applied'} FORGE hooks on {self.engine_dir} (status={res.get('status')}, changed={res.get('changed')})",
                )
            else:
                self.logger.error("hooks", f"Hook patch failed: {res.get('error')}")
            res["hooks_status"] = res.get("status", "n/a")
            res["engine_status"] = self._build_status_unlocked(force_scan=False)
            return (200 if res.get("ok") else 400), res

    def get_status(self) -> Dict[str, Any]:
        with self.lock:
            return self._build_status_unlocked(force_scan=False)

    # ── Live Dictation Events & History ──────────────────────────────────

    def _load_live_events(self) -> None:
        if not self.live_history_path.is_file():
            return
        try:
            raw = read_text_safe(self.live_history_path)
            lines = [ln for ln in raw.splitlines() if ln.strip()]
            for ln in lines[-MAX_LIVE_EVENTS:]:
                try:
                    item = json.loads(ln)
                    if isinstance(item, dict):
                        item["source"] = "live"
                        self.live_events.append(item)
                except Exception:
                    continue
        except OSError:
            pass

    def _persist_live_event(self, event: Dict[str, Any]) -> None:
        try:
            self.live_history_path.parent.mkdir(parents=True, exist_ok=True)
            serialized = json.dumps(event, ensure_ascii=False)
            with open(self.live_history_path, "a", encoding="utf-8", newline="\n") as fh:
                fh.write(serialized + "\n")
            # Compact softly when line count exceeds MAX_LIVE_HISTORY_LINES
            raw = self.live_history_path.read_text(encoding="utf-8", errors="ignore")
            lines = [ln for ln in raw.splitlines() if ln.strip()]
            if len(lines) > MAX_LIVE_HISTORY_LINES:
                atomic_write_text(self.live_history_path, "\n".join(lines[-MAX_LIVE_HISTORY_LINES:]) + "\n")
        except OSError:
            pass

    def record_dictation_event(self, payload: Any) -> Tuple[int, Dict[str, Any]]:
        if not isinstance(payload, dict):
            return 400, {"ok": False, "error": "Expected JSON object payload."}
        ts = str(payload.get("ts") or payload.get("timestamp") or now_iso()).strip()[:32]
        date_part = ts[:10] if len(ts) >= 10 else now_iso()[:10]
        time_part = ts[11:19] if len(ts) >= 19 else ""
        raw_text = str(payload.get("raw_text") or "")[:4000]
        final_text = str(payload.get("final_text") or payload.get("text") or raw_text)[:4000]
        if not raw_text.strip() and not final_text.strip():
            return 200, {"ok": True, "ignored": "empty"}
        window_app = str(payload.get("window_app") or "").strip()[:120]
        window_title = str(payload.get("window_title") or "").strip()[:240]
        hw_raw = payload.get("hotword_matches")
        hw_list = [str(x).strip()[:120] for x in hw_raw if str(x).strip()][:40] if isinstance(hw_raw, list) else []
        try:
            latency_ms = max(0, int(payload.get("latency_ms") or 0))
        except (TypeError, ValueError):
            latency_ms = 0

        event: Dict[str, Any] = {
            "id": f"live-{int(time.time() * 1000)}-{len(self.live_events)}",
            "source": "live",
            "date": date_part,
            "time": time_part,
            "timestamp": ts,
            "ts": ts,
            "window_app": window_app,
            "window_title": window_title,
            "raw_text": raw_text,
            "final_text": final_text,
            "text": final_text or raw_text,
            "hotword_matches": hw_list,
            "llm_role": str(payload.get("llm_role") or "").strip()[:80],
            "llm_processed": bool(payload.get("llm_processed", False)),
            "rule_name": str(payload.get("rule_name") or "").strip()[:80],
            "latency_ms": latency_ms,
            "file": window_app or "live",
            "audio_file": "",
        }
        with self.lock:
            self.live_events.append(event)
            self._persist_live_event(event)
            live_count = len(self.live_events)

        summary = (event["text"] or "").replace("\n", " ")[:48]
        self.logger.info("hook", f"Live dictation [{window_app or 'unknown'}] ({latency_ms}ms): {summary}")
        return 200, {"ok": True, "event": event, "live_events_count": live_count}

    def get_history(self, limit: int = 60) -> Dict[str, Any]:
        limit = max(1, min(500, int(limit)))
        with self.lock:
            live_items = list(reversed(self.live_events))[:limit]

        items: List[Dict[str, Any]] = list(live_items)
        if not self.engine_dir or not self.engine_dir.is_dir():
            return {
                "ok": True,
                "items": items,
                "live_count": len(live_items),
                "total_files_scanned": 0,
                "engine_dir": "",
            }

        if len(items) >= limit:
            return {
                "ok": True,
                "items": items[:limit],
                "live_count": len(live_items),
                "total_files_scanned": 0,
                "engine_dir": str(self.engine_dir),
            }

        # Collect candidate YYYY/MM/*.md|*.txt files newest first
        history_files: List[Tuple[str, Path]] = []
        try:
            year_dirs = sorted(
                (p for p in self.engine_dir.iterdir() if p.is_dir() and YEAR_DIR_RE.match(p.name)),
                key=lambda p: p.name,
                reverse=True,
            )
            for yd in year_dirs:
                month_dirs = sorted(
                    (p for p in yd.iterdir() if p.is_dir() and MONTH_DIR_RE.match(p.name)),
                    key=lambda p: p.name,
                    reverse=True,
                )
                for md in month_dirs:
                    files = sorted(
                        (
                            p
                            for p in md.iterdir()
                            if p.is_file() and p.suffix.lower() in (".md", ".txt")
                        ),
                        key=lambda p: p.name,
                        reverse=True,
                    )
                    for fp in files:
                        day_stem = re.sub(r"[^\d]", "", fp.stem)
                        date_str = (
                            f"{yd.name}-{md.name}-{day_stem.zfill(2)}"
                            if day_stem
                            else f"{yd.name}-{md.name}-{fp.stem}"
                        )
                        history_files.append((date_str, fp))
        except OSError:
            pass

        scanned = 0
        for date_str, fp in history_files:
            scanned += 1
            parsed = self._parse_history_file(date_str, fp)
            # Within a day file, newest entries appear at the bottom -> reverse
            for entry in reversed(parsed):
                entry["source"] = "disk"
                items.append(entry)
                if len(items) >= limit:
                    return {
                        "ok": True,
                        "items": items,
                        "live_count": len(live_items),
                        "total_files_scanned": scanned,
                        "engine_dir": str(self.engine_dir),
                    }

        return {
            "ok": True,
            "items": items,
            "live_count": len(live_items),
            "total_files_scanned": scanned,
            "engine_dir": str(self.engine_dir),
        }

    def _parse_history_file(self, date_str: str, fp: Path) -> List[Dict[str, Any]]:
        raw = read_text_safe(fp)
        if not raw.strip():
            return []

        rel_file = str(fp.relative_to(self.engine_dir)) if self.engine_dir else fp.name
        entries: List[Dict[str, Any]] = []
        cur_time = ""
        cur_audio = ""
        cur_lines: List[str] = []

        def _flush() -> None:
            nonlocal cur_time, cur_audio, cur_lines
            text = "\n".join(line for line in cur_lines if line.strip()).strip()
            if text:
                ts = f"{date_str} {cur_time}".strip() if cur_time else date_str
                entries.append({
                    "id": f"{date_str}-{cur_time or len(entries)}-{abs(hash(text)) % 100000}",
                    "date": date_str,
                    "time": cur_time,
                    "timestamp": ts,
                    "text": text,
                    "file": rel_file.replace("\\", "/"),
                    "audio_file": cur_audio,
                })
            cur_time = ""
            cur_audio = ""
            cur_lines = []

        for raw_line in raw.splitlines():
            line = raw_line.strip()
            if not line:
                if cur_lines and cur_time == "":
                    _flush()
                continue
            if DATE_HEADER_RE.match(line):
                continue

            audio_match = MD_AUDIO_LINK_RE.search(line)
            extracted_audio = ""
            if audio_match:
                extracted_audio = audio_match.group(2) or audio_match.group(4) or ""
                if not cur_time:
                    tmatch = TIME_IN_AUDIO_RE.search(extracted_audio)
                    if tmatch:
                        hhmmss = tmatch.group(2)
                        cur_time = f"{hhmmss[0:2]}:{hhmmss[2:4]}:{hhmmss[4:6]}"
                line = MD_AUDIO_LINK_RE.sub("", line).strip()
                if not line:
                    cur_audio = extracted_audio
                    continue

            tm = HEADER_TIME_RE.match(line)
            if tm:
                tval = tm.group(1) or tm.group(2) or tm.group(3) or ""
                rest = (tm.group(4) or "").strip()
                # Guard against plain numbers like "2026: something"
                if ":" in tval:
                    if cur_lines:
                        _flush()
                    cur_time = tval
                    if extracted_audio:
                        cur_audio = extracted_audio
                    if rest:
                        cur_lines.append(rest)
                    continue

            if extracted_audio:
                cur_audio = extracted_audio
            cur_lines.append(line)

        if cur_lines:
            _flush()
        return entries

    # ── Hotwords ─────────────────────────────────────────────────────────

    def _list_backups(self, filename: str) -> List[Dict[str, Any]]:
        if not self.backups_dir.is_dir():
            return []
        items: List[Dict[str, Any]] = []
        prefix = f"{filename}."
        try:
            for p in sorted(self.backups_dir.iterdir(), key=lambda x: x.name, reverse=True):
                if p.is_file() and (p.name == f"{filename}.bak" or p.name.startswith(prefix)) and p.name.endswith(".bak"):
                    st = p.stat()
                    items.append({
                        "name": p.name,
                        "size": st.st_size,
                        "mtime": dt.datetime.fromtimestamp(st.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
                    })
        except OSError:
            pass
        return items[:10]

    def _backup_file(self, filename: str, target: Path) -> Optional[str]:
        if not target.is_file():
            return None
        self.backups_dir.mkdir(parents=True, exist_ok=True)
        stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
        stamped_bak = self.backups_dir / f"{filename}.{stamp}.bak"
        latest_bak = self.backups_dir / f"{filename}.bak"
        shutil.copy2(str(target), str(stamped_bak))
        shutil.copy2(str(target), str(latest_bak))

        # Prune older timestamped backups
        prefix = f"{filename}."
        try:
            stamped = sorted(
                (
                    p
                    for p in self.backups_dir.iterdir()
                    if p.is_file() and p.name.startswith(prefix) and p.name != latest_bak.name and p.name.endswith(".bak")
                ),
                key=lambda x: x.name,
                reverse=True,
            )
            for old in stamped[MAX_BACKUPS_PER_FILE:]:
                old.unlink()
        except OSError:
            pass
        return str(stamped_bak)

    @staticmethod
    def _validate_hotword_file(filename: str) -> Optional[str]:
        fn = (filename or "hot.txt").strip()
        if fn not in ALLOWED_HOTWORD_FILES:
            return None
        return fn

    def get_hotwords(self, filename: str) -> Tuple[int, Dict[str, Any]]:
        fn = self._validate_hotword_file(filename)
        if not fn:
            return 400, {"ok": False, "error": f"Invalid file. Allowed: {', '.join(ALLOWED_HOTWORD_FILES)}"}
        if not self.engine_dir or not self.engine_dir.is_dir():
            return 404, {"ok": False, "error": "Engine directory not found."}

        target = self.engine_dir / fn
        exists = target.is_file()
        content = read_text_safe(target) if exists else ""
        lines = content.splitlines()
        active = sum(1 for ln in lines if ln.strip() and not ln.strip().startswith("#"))
        return 200, {
            "ok": True,
            "file": fn,
            "path": str(target),
            "exists": exists,
            "content": content,
            "line_count": len(lines),
            "active_count": active,
            "backups": self._list_backups(fn),
        }

    def put_hotwords(self, filename: str, content: Any) -> Tuple[int, Dict[str, Any]]:
        fn = self._validate_hotword_file(filename)
        if not fn:
            return 400, {"ok": False, "error": f"Invalid file. Allowed: {', '.join(ALLOWED_HOTWORD_FILES)}"}
        if not isinstance(content, str):
            return 400, {"ok": False, "error": "content must be a string."}
        if not self.engine_dir or not self.engine_dir.is_dir():
            return 404, {"ok": False, "error": "Engine directory not found."}

        with self.lock:
            target = self.engine_dir / fn
            backup_path = self._backup_file(fn, target)
            atomic_write_text(target, content)
            lines = content.splitlines()
            active = sum(1 for ln in lines if ln.strip() and not ln.strip().startswith("#"))
            self.logger.info(
                "hotwords",
                f"Saved {fn} ({active} active rules, backup: {Path(backup_path).name if backup_path else 'none'})",
            )
            return 200, {
                "ok": True,
                "file": fn,
                "path": str(target),
                "backup_path": backup_path,
                "line_count": len(lines),
                "active_count": active,
                "backups": self._list_backups(fn),
            }

    def quick_fix_hotword(self, wrong: str, right: str, filename: str = "") -> Tuple[int, Dict[str, Any]]:
        wrong = (wrong or "").strip()
        right = (right or "").strip()
        if not wrong and not right:
            return 400, {"ok": False, "error": "Provide at least 'wrong' or 'right'."}

        if not filename:
            filename = "hot-rule.txt" if (wrong and right) else "hot.txt"
        fn = self._validate_hotword_file(filename)
        if not fn:
            return 400, {"ok": False, "error": f"Invalid file. Allowed: {', '.join(ALLOWED_HOTWORD_FILES)}"}
        if not self.engine_dir or not self.engine_dir.is_dir():
            return 404, {"ok": False, "error": "Engine directory not found."}

        if fn == "hot-rule.txt":
            if not wrong or not right:
                return 400, {"ok": False, "error": "hot-rule.txt requires both 'wrong' and 'right'."}
            new_entry = f"{wrong} = {right}"
        else:
            new_entry = right or wrong

        with self.lock:
            target = self.engine_dir / fn
            existing = read_text_safe(target) if target.is_file() else ""
            existing_lines = existing.splitlines()

            norm_new = re.sub(r"\s+", " ", new_entry).strip().lower()
            norm_wrong = wrong.lower()
            for ln in existing_lines:
                s = ln.strip()
                if not s or s.startswith("#"):
                    continue
                if re.sub(r"\s+", " ", s).lower() == norm_new:
                    return 200, {
                        "ok": True,
                        "added": False,
                        "duplicate": True,
                        "file": fn,
                        "entry": new_entry,
                        "backup_path": None,
                        "active_count": sum(1 for x in existing_lines if x.strip() and not x.strip().startswith("#")),
                    }
                if fn == "hot-rule.txt" and "=" in s:
                    lhs = s.split("=", 1)[0].strip().lower()
                    if lhs == norm_wrong:
                        return 200, {
                            "ok": True,
                            "added": False,
                            "duplicate": True,
                            "file": fn,
                            "entry": s,
                            "message": f"Rule already exists for '{wrong}'.",
                            "backup_path": None,
                            "active_count": sum(1 for x in existing_lines if x.strip() and not x.strip().startswith("#")),
                        }

            backup_path = self._backup_file(fn, target)
            sep = "" if (not existing or existing.endswith("\n")) else "\n"
            updated = f"{existing}{sep}{new_entry}\n"
            atomic_write_text(target, updated)
            active = sum(1 for x in updated.splitlines() if x.strip() and not x.strip().startswith("#"))
            self.logger.info("hotwords", f"Quick-added to {fn}: {new_entry}")
            return 200, {
                "ok": True,
                "added": True,
                "duplicate": False,
                "file": fn,
                "entry": new_entry,
                "backup_path": backup_path,
                "active_count": active,
                "backups": self._list_backups(fn),
            }

    def import_starter_hotwords(self) -> Tuple[int, Dict[str, Any]]:
        if not self.engine_dir or not self.engine_dir.is_dir():
            return 404, {"ok": False, "error": "Engine directory not found."}
        starter_path = self.plugin_dir / "engine" / "starter_hotwords.txt"
        if not starter_path.is_file():
            return 404, {"ok": False, "error": "Starter hotwords pack not found."}

        starter_lines = read_text_safe(starter_path).splitlines()
        candidates: List[str] = []
        for raw_ln in starter_lines:
            s = raw_ln.strip()
            if not s or s.startswith("#") or "=" not in s:
                continue
            lhs, rhs = s.split("=", 1)
            lhs_c, rhs_c = lhs.strip(), rhs.strip()
            if lhs_c and rhs_c:
                candidates.append(f"{lhs_c} = {rhs_c}")

        fn = "hot-rule.txt"
        with self.lock:
            target = self.engine_dir / fn
            existing = read_text_safe(target) if target.is_file() else ""
            existing_lines = existing.splitlines()
            seen_full: Set[str] = set()
            seen_lhs: Set[str] = set()
            for ln in existing_lines:
                s = ln.strip()
                if not s or s.startswith("#"):
                    continue
                seen_full.add(re.sub(r"\s+", " ", s).lower())
                if "=" in s:
                    seen_lhs.add(s.split("=", 1)[0].strip().lower())

            to_add: List[str] = []
            skipped = 0
            for entry in candidates:
                norm_full = re.sub(r"\s+", " ", entry).lower()
                norm_lhs = entry.split("=", 1)[0].strip().lower()
                if norm_full in seen_full or norm_lhs in seen_lhs:
                    skipped += 1
                    continue
                seen_full.add(norm_full)
                seen_lhs.add(norm_lhs)
                to_add.append(entry)

            backup_path: Optional[str] = None
            if to_add:
                backup_path = self._backup_file(fn, target)
                sep = "" if (not existing or existing.endswith("\n")) else "\n"
                updated = f"{existing}{sep}" + "\n".join(to_add) + "\n"
                atomic_write_text(target, updated)
                total = sum(1 for x in updated.splitlines() if x.strip() and not x.strip().startswith("#"))
                self.logger.info(
                    "hotwords",
                    f"Imported starter pack into {fn}: added={len(to_add)}, skipped={skipped}, total={total}",
                )
            else:
                total = sum(1 for x in existing_lines if x.strip() and not x.strip().startswith("#"))

            return 200, {
                "ok": True,
                "file": fn,
                "added": len(to_add),
                "skipped": skipped,
                "total": total,
                "backup_path": backup_path,
                "backups": self._list_backups(fn),
            }

    # ── LLM Roles (strictly redacted) ────────────────────────────────────

    def get_llm_roles(self) -> Dict[str, Any]:
        if not self.engine_dir or not self.engine_dir.is_dir():
            return {"ok": True, "roles": [], "llm_dir": ""}
        llm_dir = self.engine_dir / "LLM"
        if not llm_dir.is_dir():
            return {"ok": True, "roles": [], "llm_dir": str(llm_dir)}

        roles: List[Dict[str, Any]] = []
        try:
            py_files = sorted(
                (p for p in llm_dir.iterdir() if p.is_file() and p.suffix.lower() == ".py" and p.name != "__init__.py"),
                key=lambda p: p.name.lower(),
            )
            for fp in py_files:
                raw = read_text_safe(fp)
                redacted, count = redact_secrets(raw)
                meta: Dict[str, Any] = {
                    "id": fp.stem,
                    "filename": fp.name,
                    "name": fp.stem,
                    "model": "",
                    "endpoint_host": "",
                    "enabled": True,
                    "match": "",
                    "redacted_count": count,
                    "size": len(raw.encode("utf-8", errors="ignore")),
                    "content": redacted,
                }
                for key, val in ROLE_FIELD_RE.findall(redacted):
                    k = key.lower()
                    cleaned = val.strip().strip(",").strip("'\"")
                    if k == "name" and cleaned:
                        meta["name"] = cleaned
                    elif k == "model" and cleaned:
                        meta["model"] = cleaned
                    elif k in ("base_url", "api_url", "url") and cleaned.startswith("http"):
                        parsed = urllib.parse.urlparse(cleaned)
                        meta["endpoint_host"] = parsed.netloc or cleaned
                    elif k in ("enable", "enabled"):
                        meta["enabled"] = cleaned.lower() not in ("false", "0", "none")
                    elif k == "match":
                        meta["match"] = cleaned[:80]
                roles.append(meta)
        except OSError:
            pass

        return {"ok": True, "roles": roles, "llm_dir": str(llm_dir)}

    # ── Window Rules ─────────────────────────────────────────────────────

    @staticmethod
    def _clone_default_rules() -> List[Dict[str, Any]]:
        out: List[Dict[str, Any]] = []
        for r in DEFAULT_WINDOW_RULES:
            item = dict(r)
            item["process_match"] = list(r.get("process_match", []))
            item["hotword_boost"] = list(r.get("hotword_boost", []))
            item["replacements"] = [dict(x) for x in r.get("replacements", [])]
            out.append(item)
        return out

    def get_window_rules(self) -> Dict[str, Any]:
        if not self.window_rules_path.is_file():
            return {
                "ok": True,
                "enabled": self.window_rules_enabled,
                "path": str(self.window_rules_path),
                "is_default": True,
                "rules": self._clone_default_rules(),
            }
        try:
            data = json.loads(read_text_safe(self.window_rules_path))
            if isinstance(data, dict) and isinstance(data.get("rules"), list):
                return {
                    "ok": True,
                    "enabled": bool(data.get("enabled", self.window_rules_enabled)),
                    "path": str(self.window_rules_path),
                    "is_default": False,
                    "rules": data["rules"],
                }
            if isinstance(data, list):
                return {
                    "ok": True,
                    "enabled": self.window_rules_enabled,
                    "path": str(self.window_rules_path),
                    "is_default": False,
                    "rules": data,
                }
        except Exception as exc:
            self.logger.warn("rules", f"Failed to parse window_rules.json: {exc}")
        return {
            "ok": True,
            "enabled": self.window_rules_enabled,
            "path": str(self.window_rules_path),
            "is_default": True,
            "rules": self._clone_default_rules(),
        }

    def put_window_rules(self, payload: Any) -> Tuple[int, Dict[str, Any]]:
        if isinstance(payload, dict):
            rules = payload.get("rules")
            enabled = bool(payload.get("enabled", self.window_rules_enabled))
        elif isinstance(payload, list):
            rules = payload
            enabled = self.window_rules_enabled
        else:
            return 400, {"ok": False, "error": "Expected { rules: [...] }."}

        if not isinstance(rules, list):
            return 400, {"ok": False, "error": "'rules' must be an array."}

        cleaned: List[Dict[str, Any]] = []
        for idx, item in enumerate(rules):
            if not isinstance(item, dict):
                return 400, {"ok": False, "error": f"Rule at index {idx} must be an object."}
            pm = item.get("process_match", [])
            if isinstance(pm, str):
                pm = [s.strip() for s in pm.split(",") if s.strip()]
            elif not isinstance(pm, list):
                pm = []
            hb = item.get("hotword_boost", [])
            if isinstance(hb, str):
                hb = [s.strip() for s in hb.split(",") if s.strip()]
            elif not isinstance(hb, list):
                hb = []
            raw_repls = item.get("replacements", [])
            repls: List[Dict[str, str]] = []
            if isinstance(raw_repls, list):
                for rep in raw_repls[:60]:
                    if not isinstance(rep, dict):
                        continue
                    w = str(rep.get("wrong") or "").strip()[:120]
                    r_val = str(rep.get("right") if rep.get("right") is not None else "")[:120]
                    if w:
                        repls.append({"wrong": w, "right": r_val})
            cleaned.append({
                "id": str(item.get("id") or f"rule-{idx + 1}").strip()[:64],
                "name": str(item.get("name") or f"Rule {idx + 1}").strip()[:80],
                "enabled": bool(item.get("enabled", True)),
                "process_match": [str(s).strip() for s in pm if str(s).strip()][:40],
                "title_match": str(item.get("title_match") or "").strip()[:120],
                "profile": str(item.get("profile") or "default").strip()[:40],
                "llm_role": str(item.get("llm_role") or "default").strip()[:80],
                "hotword_boost": [str(s).strip() for s in hb if str(s).strip()][:60],
                "strip_fillers": bool(item.get("strip_fillers", False)),
                "replacements": repls,
                "auto_enter": bool(item.get("auto_enter", False)),
                "note": str(item.get("note") or "").strip()[:240],
            })

        with self.lock:
            self._backup_file("window_rules.json", self.window_rules_path)
            doc = {"version": 1, "enabled": enabled, "updated_at": now_iso(), "rules": cleaned}
            atomic_write_text(self.window_rules_path, json.dumps(doc, ensure_ascii=False, indent=2) + "\n")
            self.window_rules_enabled = enabled
            self.logger.info("rules", f"Saved {len(cleaned)} window rule(s) to window_rules.json")
            return 200, {
                "ok": True,
                "enabled": enabled,
                "path": str(self.window_rules_path),
                "rules": cleaned,
                "count": len(cleaned),
            }

    def test_window_rule(self, payload: Any) -> Tuple[int, Dict[str, Any]]:
        if not isinstance(payload, dict):
            return 400, {"ok": False, "error": "Expected JSON object with process_name/title."}
        process_name = str(payload.get("process_name") or "").strip()
        title = str(payload.get("title") or "").strip()
        app_name = str(payload.get("app_name") or "").strip() or (
            process_name[:-4] if process_name.lower().endswith(".exe") else process_name
        )
        current = self.get_window_rules()
        enabled = bool(payload.get("enabled")) if "enabled" in payload else bool(current.get("enabled", True))
        rules = payload.get("rules") if isinstance(payload.get("rules"), list) else current.get("rules", [])

        if not enabled:
            return 200, {
                "ok": True,
                "enabled": False,
                "matched": False,
                "rule": None,
                "sample_hint": "Window rules are globally disabled.",
            }

        win_info = {"process_name": process_name, "title": title, "app_name": app_name}
        matched = forge_hooks.match_window_rule(win_info, rules=rules)
        if matched:
            role = str(matched.get("llm_role") or "default").strip() or "default"
            fillers = bool(matched.get("strip_fillers", False))
            auto_enter = bool(matched.get("auto_enter", False))
            repl_cnt = len(matched.get("replacements") or [])
            hint = (
                f"Matched '{matched.get('name') or matched.get('id')}' -> "
                f"llm_role={role}, strip_fillers={fillers}, auto_enter={auto_enter}, replacements={repl_cnt}"
            )
            return 200, {
                "ok": True,
                "enabled": True,
                "matched": True,
                "rule": matched,
                "sample_hint": hint,
            }
        return 200, {
            "ok": True,
            "enabled": True,
            "matched": False,
            "rule": None,
            "sample_hint": "No enabled rule matched this window (uses default CapsWriter behavior).",
        }


def is_allowed_origin(origin: str) -> bool:
    if not origin:
        return True
    low = origin.lower()
    return (
        low.startswith("http://127.0.0.1")
        or low.startswith("http://localhost")
        or low.startswith("http://forge-plugin.localhost")
        or low.startswith("forge-plugin://")
        or low == "null"
    )


def make_handler(supervisor: CapsWriterSupervisor):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            # Suppress noisy polling logs; state changes go into RingLogger
            return

        def _set_cors(self) -> None:
            origin = self.headers.get("Origin", "")
            if origin and is_allowed_origin(origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")

        def _send_json(self, code: int, payload: Dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            try:
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self._set_cors()
                self.end_headers()
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

        def _read_json(self) -> Tuple[Optional[Any], Optional[str]]:
            raw_len = self.headers.get("Content-Length", "0")
            try:
                length = int(raw_len)
            except ValueError:
                return None, "Invalid Content-Length"
            if length < 0 or length > MAX_REQUEST_BYTES:
                return None, "Payload too large"
            if length == 0:
                return {}, None
            raw = self.rfile.read(length)
            try:
                return json.loads(raw.decode("utf-8")), None
            except Exception as exc:
                return None, f"Invalid JSON: {exc}"

        def do_OPTIONS(self) -> None:
            try:
                self.send_response(204)
                self._set_cors()
                self.end_headers()
            except (BrokenPipeError, ConnectionResetError, OSError):
                pass

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            qs = urllib.parse.parse_qs(parsed.query)

            if path == "/api/health":
                self._send_json(200, {"ok": True, "plugin": PLUGIN_ID, "version": VERSION})
            elif path == "/api/status":
                self._send_json(200, supervisor.get_status())
            elif path == "/api/history":
                raw_limit = (qs.get("limit") or ["60"])[0]
                try:
                    limit = int(raw_limit)
                except ValueError:
                    limit = 60
                self._send_json(200, supervisor.get_history(limit=limit))
            elif path == "/api/hotwords":
                fn = (qs.get("file") or ["hot.txt"])[0]
                code, payload = supervisor.get_hotwords(fn)
                self._send_json(code, payload)
            elif path == "/api/llm-roles":
                self._send_json(200, supervisor.get_llm_roles())
            elif path == "/api/window-rules":
                self._send_json(200, supervisor.get_window_rules())
            elif path == "/api/logs":
                raw_limit = (qs.get("limit") or ["120"])[0]
                try:
                    limit = int(raw_limit)
                except ValueError:
                    limit = 120
                self._send_json(200, {"ok": True, "items": supervisor.logger.get(limit=limit)})
            else:
                self._send_json(404, {"ok": False, "error": f"Unknown endpoint: {path}"})

        def do_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            body, err = self._read_json()
            if err:
                self._send_json(400, {"ok": False, "error": err})
                return
            data = body if isinstance(body, dict) else {}

            if path == "/api/engine/start":
                res = supervisor.start_engine()
                self._send_json(200 if res.get("ok") else 400, res)
            elif path == "/api/engine/stop":
                include_adopted = bool(data.get("include_adopted", True))
                res = supervisor.stop_engine(include_adopted=include_adopted)
                self._send_json(200, res)
            elif path == "/api/engine/restart":
                include_adopted = bool(data.get("include_adopted", True))
                res = supervisor.restart_engine(include_adopted=include_adopted)
                self._send_json(200 if res.get("ok") else 400, res)
            elif path == "/api/engine/apply-patch":
                code, res = supervisor.apply_engine_patch(
                    revert=bool(data.get("revert", False)),
                    allow_external=bool(data.get("allow_external", False)),
                )
                self._send_json(code, res)
            elif path == "/api/events/dictation":
                code, res = supervisor.record_dictation_event(data)
                self._send_json(code, res)
            elif path == "/api/hotwords/quick-fix":
                code, res = supervisor.quick_fix_hotword(
                    wrong=str(data.get("wrong") or ""),
                    right=str(data.get("right") or ""),
                    filename=str(data.get("file") or ""),
                )
                self._send_json(code, res)
            elif path == "/api/hotwords/import-starter":
                code, res = supervisor.import_starter_hotwords()
                self._send_json(code, res)
            elif path == "/api/window-rules/test":
                code, res = supervisor.test_window_rule(data)
                self._send_json(code, res)
            else:
                self._send_json(404, {"ok": False, "error": f"Unknown endpoint: {path}"})

        def do_PUT(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path.rstrip("/") or "/"
            body, err = self._read_json()
            if err:
                self._send_json(400, {"ok": False, "error": err})
                return

            if path == "/api/hotwords":
                data = body if isinstance(body, dict) else {}
                code, res = supervisor.put_hotwords(str(data.get("file") or ""), data.get("content"))
                self._send_json(code, res)
            elif path == "/api/window-rules":
                code, res = supervisor.put_window_rules(body)
                self._send_json(code, res)
            else:
                self._send_json(404, {"ok": False, "error": f"Unknown endpoint: {path}"})

    return Handler


def main() -> int:
    parser = argparse.ArgumentParser(description="FORGE STT Studio supervisor for CapsWriter-Offline")
    parser.add_argument("--port", type=int, default=16018, help="Loopback HTTP port (default: 16018)")
    parser.add_argument("--host", type=str, default="127.0.0.1", help="Bind host (enforced loopback)")
    parser.add_argument("--data-dir", type=str, default="", help="Persistent plugin data directory")
    parser.add_argument("--engine-dir", type=str, default="", help="CapsWriter-Offline directory")
    parser.add_argument("--no-autostart", action="store_true", help="Do not auto-launch engine on startup")
    args = parser.parse_args()

    # Strictly enforce loopback binding for the supervisor REST API
    bind_host = "127.0.0.1"
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        sys.stderr.write(f"[stt] Refusing non-loopback host '{args.host}'; binding to 127.0.0.1 instead.\n")

    plugin_dir = Path(__file__).resolve().parent.parent
    raw_data_dir = args.data_dir.strip()
    if not raw_data_dir or raw_data_dir.startswith("${"):
        data_dir = Path.home() / ".forge" / "data" / PLUGIN_ID
    else:
        data_dir = Path(raw_data_dir).expanduser()

    autostart_engine = (not args.no_autostart) and parse_bool_env("STT_AUTOSTART_ENGINE", True)
    hide_console = parse_bool_env("STT_HIDE_CONSOLE", True)
    window_rules_enabled = parse_bool_env("STT_WINDOW_RULES", True)
    configured_engine_dir = (args.engine_dir or os.environ.get("STT_ENGINE_DIR", "")).strip()
    if configured_engine_dir.startswith("${"):
        configured_engine_dir = ""

    supervisor = CapsWriterSupervisor(
        plugin_dir=plugin_dir,
        data_dir=data_dir,
        configured_engine_dir=configured_engine_dir,
        autostart_engine=autostart_engine,
        hide_console=hide_console,
        window_rules_enabled=window_rules_enabled,
        port=args.port,
    )

    server = ThreadingHTTPServer((bind_host, args.port), make_handler(supervisor))
    server.daemon_threads = True

    def _handle_signal(signum: int, _frame: Any) -> None:
        supervisor.logger.info("supervisor", f"Received signal {signum}, shutting down...")
        threading.Thread(target=server.shutdown, daemon=True).start()

    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, _handle_signal)
            except (ValueError, OSError):
                pass

    # Auto-launch engine asynchronously only if enabled & nothing already running
    if autostart_engine and supervisor.engine_dir:
        def _maybe_autostart() -> None:
            time.sleep(0.25)
            st = supervisor.get_status()
            if st["mode"] in ("adopted", "managed", "mixed"):
                supervisor.logger.info("autostart", f"Engine already active in {st['mode']} mode; skipping autostart.")
            elif st["engine_found"] and not supervisor.stop_event.is_set():
                supervisor.logger.info("autostart", "No running CapsWriter-Offline detected; starting engine...")
                supervisor.start_engine()

        threading.Thread(target=_maybe_autostart, daemon=True).start()

    supervisor.logger.info("http", f"Listening on http://{bind_host}:{args.port}")
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        supervisor.shutdown()
        try:
            server.server_close()
        except OSError:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
