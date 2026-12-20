# STT Studio Engine Supervisor // 离线语音守护进程

Non-destructive, **single-machine Windows & macOS** supervisor for [CapsWriter-Offline](https://github.com/HaujetZhao/CapsWriter-Offline) (MIT).
Built with **100% pure Python stdlib** (Python 3.9+ — zero `pip` packages required, no LAN server, no UDP broadcast, no duplicate tray icons).

面向 **Windows & macOS 单机场景**的无侵入、两端合一 CapsWriter-Offline 守护进程。仅使用 **Python 3.9+ 标准库**，无需第三方依赖，剔除局域网/UDP/重复托盘/导出脚本等冗余。

---

## Safety Guarantees / 安全边界

- **No 2 GB models, user `YYYY/` logs, or API keys** are ever copied into this repository.
- **Loopback only**: The supervisor REST API strictly binds to `127.0.0.1:16018`.
- **Safe first launch**: `default_enabled: true` in `manifest.json` — safe because `supervisor.py` auto-adopts already-running CapsWriter-Offline instances without spawning duplicates.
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
- **macOS**: `start_new_session=True`, stops cleanly via `os.killpg` (`SIGTERM` -> `SIGKILL` fallback).
- Child stdout/stderr is redirected to `~/.forge/data/stt/logs/{server,client}.log`.

### 3. Unified Two-in-One Forked Mode / 两端二合一源码定制模式（推荐 · 复用现有 2 GB 权重）

Run `fork-capswriter` once to pull a **lean, pruned Windows & macOS single-machine fork** into `plugins/stt/engine/src/`, stripping **~80,000+ lines of unused bloat** (`export/`, `docs/`, `.ipynb`, `udp_*.py`, duplicate `tray_manager.py`, Linux helpers, `models/`, `YYYY/` logs, `internal/`):

运行脚本将精简后的源码拉入 `plugins/stt/engine/src/`（自动剔除 `export/` 等 8 万+ 行冗余脚本、UDP、重复托盘、Linux 分支、模型与个人记录，并脱敏 API Key），通过 **`unified_stt.py`** 把原本的客户端和服务端**二合一**：

- **零 WebSocket、零开放端口、零 LAN 暴露、零重复托盘**：`LocalQueueBridge` 直接替换 `WebSocketManager`，把音频切片通过 `multiprocessing.Queue` 交给崩溃隔离的本地 ASR 推理子进程（`RecognizerWorker`）。
- **零磁盘重复**：自动读取 `.forge-fork.json` 的 `weights_dir` 或 `FORGE_STT_WEIGHTS_DIR` 动态重映射 `ModelPaths`，直接复用原 2 GB `Qwen3-ASR` 权重。
- **零导入报错**：对已裁剪掉的 `udp_broadcaster` / `udp_control` / `tray_manager` / `gpu_boost`，`unified_stt.py` 自动注入零开销 no-op shim 模块。

**Windows (PowerShell):**
```powershell
.\scripts\fork-capswriter.ps1
# Or specify explicit source / clone upstream:
.\scripts\fork-capswriter.ps1 -SourceDir "D:\Tools\CapsWriter-Offline\CapsWriter-Offline"
.\scripts\fork-capswriter.ps1 -Mode clone
```

**macOS:**
```bash
chmod +x scripts/fork-capswriter.sh
./scripts/fork-capswriter.sh --source ~/CapsWriter-Offline
# Or clone upstream:
./scripts/fork-capswriter.sh --mode clone
```

The fork script:
1. Copies clean source files (or clones `HaujetZhao/CapsWriter-Offline`) into `plugins/stt/engine/src/`.
2. **Excludes** `models/`, any `YYYY/` history directories (e.g., `2026/`), `logs/`, `internal/`, `.git/`, `__pycache__/`, binary weights/executables, AND unused bloat (`export/`, `docs/`, `.ipynb`, `udp_*.py`, duplicate `tray_manager.py`, Linux helper scripts). Legacy `ws_*.py` files are flagged as unused once `unified_stt.py` replaces WebSocket transport.
3. **Redacts** secrets in copied `LLM/*.py` and `config_*.py`.
4. Writes `plugins/stt/engine/src/.forge-fork.json` with `weights_dir` pointing to your existing `models/` directory (e.g., `Qwen3-ASR`, ~2009 MB).
5. Automatically runs `plugins/stt/engine/apply_patch.py` to inject idempotent `# BEGIN FORGE_HOOKS` ... `# END FORGE_HOOKS` blocks and copy `forge_hooks.py` into `<src>/core/client/`.

When `supervisor.py` detects `plugins/stt/engine/src/`, it prioritizes that forked source automatically and passes these environment variables to spawned engine processes:

- `FORGE_STT_HOOK_URL` — loopback telemetry endpoint (`http://127.0.0.1:<port>/api/events/dictation`)
- `FORGE_STT_DATA_DIR` — persistent plugin data dir (`~/.forge/data/stt`)
- `FORGE_STT_WEIGHTS_DIR` — path to shared `models/` directory
- `FORGE_STT_WINDOW_RULES` — path to `window_rules.json`
- `FORGE_STT_WINDOW_RULES_ENABLED` — `1` or `0`
- `FORGE_STT_HIDE_TRAY` — `1` (hint for tray-less supervised mode)

### Hook Files / 增强模块

- `unified_stt.py` — Two-in-one single-entry launcher (`LocalQueueBridge` replacing WebSocket with `multiprocessing.Queue`, automatic `ModelPaths` remapping to shared `weights_dir`, no-op shims for pruned UDP/tray/GPU-boost modules, graceful `SIGTERM`/`SIGINT` worker teardown).
- `forge_hooks.py` — Pure stdlib runtime hooks (`load_window_rules`, `match_window_rule`, `apply_filler_cleanup`, `apply_window_replacements`, `resolve_window_role`, `emit_dictation`) with mtime cache and fire-and-forget daemon POST.
- `apply_patch.py` — Idempotent marker-based patcher (`--check`, `--revert`, `--allow-external`). Refuses to modify live external installs like `D:\Tools\CapsWriter-Offline` without `--allow-external`.
- `starter_hotwords.txt` — Curated generic developer technical correction pack (`wrong = right` format) importable into `hot-rule.txt` via UI or API.

To point your forked CapsWriter server at the reused 2 GB weights without copying them, either read `os.environ.get("FORGE_STT_WEIGHTS_DIR")` in `config_server.py` or create a directory symlink/junction to your existing `models/` folder (never commit `models/` or `plugins/stt/engine/src/` if it contains personal files!).

---

## Local REST API (`127.0.0.1:16018`)

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness probe (`{ ok, plugin, version }`) |
| `GET` | `/api/status` | Mode, `engine_source_mode`, `hooks_status`, `live_events_count`, PIDs & RAM, models, hotword counts, uptime |
| `POST` | `/api/engine/start` | Single-entry start (skips already-running roles) |
| `POST` | `/api/engine/stop` | Stop managed processes (`include_adopted: true` by default on explicit stop) |
| `POST` | `/api/engine/restart` | Stop + clean restart |
| `POST` | `/api/engine/apply-patch` | Apply/revert `FORGE_HOOKS` strictly on forked `engine/src/` |
| `POST` | `/api/events/dictation` | Receive live dictation hook event (bounded deque + `live_history.jsonl` max 200 lines) |
| `GET` | `/api/history?limit=60` | Merged live hook events (`source: "live"`) ahead of `<engine_dir>/<YYYY>/` entries |
| `GET` | `/api/hotwords?file=hot.txt` | Read `hot.txt`, `hot-rule.txt`, or `hot-server.txt` + backup list |
| `PUT` | `/api/hotwords` | Atomic save with automatic `.bak` backup |
| `POST` | `/api/hotwords/quick-fix` | Duplicate-checked quick rule/word append with backup |
| `POST` | `/api/hotwords/import-starter` | Merge curated `starter_hotwords.txt` into `hot-rule.txt` with dedupe + backup |
| `GET` | `/api/llm-roles` | List `LLM/*.py` roles with strict API-key redaction |
| `GET` / `PUT` | `/api/window-rules` | Read/write per-window profile rules (`window_rules.json`, incl. `strip_fillers` & `replacements`) |
| `POST` | `/api/window-rules/test` | Dry-run test a window `{ process_name, title }` against current rules |
| `GET` | `/api/logs?limit=120` | Supervisor ring-buffer event logs |

---

## Troubleshooting / 排查

- **Engine not found**: Set `engine_dir` in FORGE plugin settings (e.g., `D:\Tools\CapsWriter-Offline\CapsWriter-Offline`). Auto-detection checks `plugins/stt/engine/src`, `D:\Tools\CapsWriter-Offline\CapsWriter-Offline`, `~/CapsWriter-Offline`, and `~/Tools/CapsWriter-Offline`.
- **Port conflict**: CapsWriter's own recognition server typically listens on port `6016`; this supervisor uses `16018` on `127.0.0.1`.
- `GET /api/status` now returns a `unified` summary (`running`, `total_memory_mb`, `pids`, `source`, `asr_worker`, `capture_worker`, `unified_entry_available`) alongside legacy `server`/`client` fields for adopted installs until `unified_stt.py` lands.
- **Standalone dry run**:
  ```bash
  python plugins/stt/engine/supervisor.py --port 16018 --engine-dir /path/to/fake-dir --no-autostart
  ```
