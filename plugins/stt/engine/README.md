# STT Studio Engine Supervisor // 离线语音守护进程

Non-destructive, cross-platform, single-entry supervisor for [CapsWriter-Offline](https://github.com/HaujetZhao/CapsWriter-Offline) (MIT).
Built with **100% pure Python stdlib** (Python 3.9+ on Windows, macOS, and Linux — zero `pip` packages required).

无侵入、跨平台、单入口的 CapsWriter-Offline 守护进程。仅使用 **Python 3.9+ 标准库**，无需安装任何第三方依赖。

---

## Safety Guarantees / 安全边界

- **No 2 GB models, user `YYYY/` logs, or API keys** are ever copied into this repository.
- **Loopback only**: The supervisor REST API strictly binds to `127.0.0.1:16018`.
- **Safe first launch**: `default_enabled: false` in `manifest.json` so enabling FORGE never clashes with a running CapsWriter-Offline instance.
- **Zero duplicate spawns**: Detects already-running `start_server.exe`/`start_client.exe` (or Python processes) and enters **Adopted** mode instead of launching duplicates.
- **Non-destructive exit**: On `SIGTERM`/`SIGINT`, only supervisor-spawned child processes are terminated. Externally adopted processes stay running unless you explicitly click **Stop** in the UI (or pass `include_adopted: true` to `/api/engine/stop`).
- **Automatic `.bak` backups**: Every hotword or window-rule edit writes a timestamped backup under `~/.forge/data/stt/backups/` before atomic replacement.
- **Strict key redaction**: `GET /api/llm-roles` redacts `api_key`, `secret`, `token`, `Bearer ...`, `sk-...`, etc. before sending role source text to the UI.

---

## Operating Modes / 三种运行模式

### 1. Adopted Mode / 接管模式（默认安全模式）

If `CapsWriter-Offline` is already running externally (e.g., started from `D:\Tools\CapsWriter-Offline\CapsWriter-Offline`), `supervisor.py` automatically detects its PIDs and RAM usage, shows **`ADOPTED`**, and lets you inspect status, history, hotwords, and redacted LLM roles without restarting or duplicating anything.

如果本机已经运行了 CapsWriter-Offline，守护进程会自动接管显示其状态、PID、内存、识别历史与热词，不会重复启动导致端口冲突。

### 2. Managed Mode / 托管模式（单入口启动）

When no instance is running, click **Start** (or enable `autostart_engine` in plugin settings). The supervisor launches both Server and Client cleanly from a single entry point:

- **Windows**: `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP` (when `hide_console: true`), stops cleanly via `taskkill /PID <pid> /T /F`.
- **macOS / Linux**: `start_new_session=True`, stops cleanly via `os.killpg` (`SIGTERM` -> `SIGKILL` fallback).
- Child stdout/stderr is redirected to `~/.forge/data/stt/logs/{server,client}.log`.

### 3. Forked Custom Source Mode / 源码定制模式（复用现有 2 GB 权重）

To customize CapsWriter-Offline (such as wiring `window_rules.json` into `core/tools/window_detector.py`) **without duplicating your 2 GB `Qwen3-ASR` model weights**:

**Windows (PowerShell):**
```powershell
.\scripts\fork-capswriter.ps1
# Or specify explicit source / clone upstream:
.\scripts\fork-capswriter.ps1 -SourceDir "D:\Tools\CapsWriter-Offline\CapsWriter-Offline"
.\scripts\fork-capswriter.ps1 -Mode clone
```

**macOS / Linux:**
```bash
chmod +x scripts/fork-capswriter.sh
./scripts/fork-capswriter.sh --source ~/CapsWriter-Offline
# Or clone upstream:
./scripts/fork-capswriter.sh --mode clone
```

The fork script:
1. Copies clean source files (or clones `HaujetZhao/CapsWriter-Offline`) into `plugins/stt/engine/src/`.
2. **Excludes** `models/`, any `YYYY/` history directories (e.g., `2026/`), `logs/`, `internal/`, `.git/`, `__pycache__/`, and binary weights/executables.
3. **Redacts** secrets in copied `LLM/*.py` and `config_*.py`.
4. Writes `plugins/stt/engine/src/.forge-fork.json` with `weights_dir` pointing to your existing `models/` directory (e.g., `Qwen3-ASR`, ~2009 MB).

When `supervisor.py` detects `plugins/stt/engine/src/`, it prioritizes that forked source automatically and passes these environment variables to spawned engine processes:

- `FORGE_STT_DATA_DIR` — persistent plugin data dir (`~/.forge/data/stt`)
- `FORGE_STT_WEIGHTS_DIR` — path to shared `models/` directory
- `FORGE_STT_WINDOW_RULES` — path to `window_rules.json`
- `FORGE_STT_WINDOW_RULES_ENABLED` — `1` or `0`

To point your forked CapsWriter server at the reused 2 GB weights without copying them, either read `os.environ.get("FORGE_STT_WEIGHTS_DIR")` in `config_server.py` or create a directory symlink/junction to your existing `models/` folder (never commit `models/` or `plugins/stt/engine/src/` if it contains personal files!).

---

## Local REST API (`127.0.0.1:16018`)

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness probe (`{ ok, plugin, version }`) |
| `GET` | `/api/status` | Mode, server/client PIDs & RAM, model info, hotword counts, uptime |
| `POST` | `/api/engine/start` | Single-entry start (skips already-running roles) |
| `POST` | `/api/engine/stop` | Stop managed processes (`include_adopted: true` by default on explicit stop) |
| `POST` | `/api/engine/restart` | Stop + clean restart |
| `GET` | `/api/history?limit=60` | Recent dictations parsed from `<engine_dir>/<YYYY>/` |
| `GET` | `/api/hotwords?file=hot.txt` | Read `hot.txt`, `hot-rule.txt`, or `hot-server.txt` + backup list |
| `PUT` | `/api/hotwords` | Atomic save with automatic `.bak` backup |
| `POST` | `/api/hotwords/quick-fix` | Duplicate-checked quick rule/word append with backup |
| `GET` | `/api/llm-roles` | List `LLM/*.py` roles with strict API-key redaction |
| `GET` / `PUT` | `/api/window-rules` | Read/write per-window profile rules (`window_rules.json`) |
| `GET` | `/api/logs?limit=120` | Supervisor ring-buffer event logs |

---

## Troubleshooting / 排查

- **Engine not found**: Set `engine_dir` in FORGE plugin settings (e.g., `D:\Tools\CapsWriter-Offline\CapsWriter-Offline`). Auto-detection checks `plugins/stt/engine/src`, `D:\Tools\CapsWriter-Offline\CapsWriter-Offline`, `~/CapsWriter-Offline`, and `~/Tools/CapsWriter-Offline`.
- **Port conflict**: CapsWriter's own recognition server typically listens on port `6016`; this supervisor uses `16018` on `127.0.0.1`.
- **Standalone dry run**:
  ```bash
  python plugins/stt/engine/supervisor.py --port 16018 --engine-dir /path/to/fake-dir --no-autostart
  ```
