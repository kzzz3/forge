# FORGE // 器盒 — Cross-Platform Microkernel & Plugin Contract

Tauri v2 (Rust + WebView2/WKWebView/WebKitGTK) desktop microkernel workbench supporting **Windows, macOS, and Linux**, built with **zero frontend build step** (pure HTML5/CSS3/ES2022) and **already-cached Rust crates** for lightning-fast compilation.

## Core Design Principles
1. **Cross-Platform First**: NEVER hardcode `C:\`, `D:\`, or `\` in Rust host core or shared UI. Use `PathBuf`, `dirs`, and clean `#[cfg(target_os = ...)]` modules. All `ui` plugins are 100% OS-agnostic.
2. **Zero-Bloat Microkernel**: Host (`src/`) contains NO hardcoded tool UI or AI engines. Every tool lives in `plugins/<id>/` with a `manifest.json` and can be **installed, enabled, disabled, autostarted, and uninstalled** independently.
3. **True Resource Release**: Disabling a `service` plugin terminates its entire process tree cleanly (`taskkill /T /F` on Windows, `killpg SIGTERM/SIGKILL` on Unix).
4. **Sandboxed Plugin Bridge**: Plugin iframes load via Tauri custom URI scheme (`forge-plugin://localhost/<id>/ui/index.html` on Windows -> `http://forge-plugin.localhost/<id>/ui/index.html`, Unix -> `forge-plugin://localhost/<id>/ui/index.html`) and NEVER access `window.__TAURI__` directly. All host calls go through `window.postMessage` RPC verified by `ui/app.js` against `event.source` and `manifest.permissions`!
5. **Dieter Rams / Braun Smoked Glass Aesthetic** (consistent with `PRISM`):
   - `--bg-void: #07090D`
   - `--bg-rail: #0B0E14`
   - `--bg-surface: rgba(15, 19, 27, 0.78)`
   - `--bg-card: rgba(18, 23, 32, 0.86)`
   - `--border-hair: rgba(242, 239, 233, 0.10)`
   - `--border-bright: rgba(242, 239, 233, 0.24)`
   - `--ink: #F2EFE9`, `--ink-dim: rgba(242, 239, 233, 0.64)`, `--ink-muted: rgba(242, 239, 233, 0.38)`
   - `--amber: #E8A849`, `--cyan: #55D6BE`, `--coral: #E86F51`, `--ice: #9AC8F5`
   - System font stacks supporting Windows (`Segoe UI` / `Microsoft YaHei`), macOS (`SF Pro Display` / `PingFang SC`), Linux (`Inter` / `Noto Sans CJK SC`).

## Runtime Data Layout (`~/.forge/`)
- `~/.forge/config.json` — Host preferences (`proxy_url`, `launch_minimized`, `theme`) + per-plugin state map (`enabled`, `autostart`, `settings`).
- `~/.forge/plugins/<id>/` — User-installed plugins (overrides bundled if same ID, or installed via folder / `.zip`).
- `~/.forge/data/<id>/` — Per-plugin persistent JSON KV store (`kv.json`) & custom files (preserved or deleted on uninstall based on user checkbox!).
- Bundled plugins directory: `<exe_dir>/plugins/` OR dev repo `./plugins/` (discovered automatically).

## Exact Plugin `manifest.json` Schema (v1)
```json
{
  "manifest_version": 1,
  "id": "devkit",
  "name": "DevKit",
  "zh": "离线瑞士军刀",
  "version": "1.0.0",
  "type": "ui",
  "category": "dev",
  "description": "JSON, Diff, Regex, Cron, Timestamp, JWT/Base64 & Encoding inspector.",
  "icon": "wrench",
  "accent": "#55D6BE",
  "platforms": ["windows", "macos", "linux"],
  "default_enabled": true,
  "default_autostart": false,
  "permissions": ["clipboard", "storage", "toast"],
  "entry": "ui/index.html",
  "service": {
    "command": {
      "windows": ["python", "engine/supervisor.py"],
      "macos": ["python3", "engine/supervisor.py"],
      "linux": ["python3", "engine/supervisor.py"]
    },
    "cwd": ".",
    "health_url": "http://127.0.0.1:16018/api/health",
    "port": 16018,
    "auto_restart": true,
    "env": {}
  },
  "settings_schema": [
    { "key": "engine_dir", "label": "Engine Dir / 引擎目录", "type": "text", "default": "" }
  ]
}
```
- `type`: `"ui"` | `"service"` (`service` MAY also provide `entry` for its control panel UI).
- `permissions` vocabulary: `"storage"`, `"clipboard"`, `"toast"`, `"notify"`, `"env_doctor"`, `"port_radar"`, `"mnemon_read"`, `"fs_fix"`, `"service_proxy"`, `"open_path"`.
- Variable interpolation in `service.command` / `service.env`: `${PLUGIN_DIR}`, `${DATA_DIR}`, `${HOST_PLATFORM}`, `${SETTING:<key>}`.

## Exact `window.forge` Bridge Protocol (`ui/forge-bridge.js` <-> `ui/app.js`)
Every plugin UI includes `<script src="/__forge_bridge.js"></script>` (served automatically by the `forge-plugin://` handler from embedded `ui/forge-bridge.js` — so plugins work cleanly inside sandboxed iframes across all OSes!).
- `forge.ready()` -> `Promise<{ pluginId, version, platform, settings, permissions, serviceStatus, servicePort }>`
- `forge.storage.get(key, fallback)` -> `Promise<any>`
- `forge.storage.set(key, value)` -> `Promise<void>`
- `forge.storage.remove(key)` -> `Promise<void>`
- `forge.clipboard.write(text)` -> `Promise<void>`
- `forge.toast(text, accent?)` -> `Promise<void>` (accent: `'amber'|'cyan'|'coral'|'ice'`)
- `forge.notify(title, body)` -> `Promise<void>`
- `forge.openPath(pathOrUrl)` -> `Promise<void>`
- `forge.call(action, params?)` -> `Promise<any>` (permission-gated host RPC!)
  - `env_doctor`: `env.summary` (runtimes, git, gh, proxy probe), `env.probe_proxy` (`{ proxy_url, urls? }`), `env.scan_scripts` (`{ dir }`), `env.fix_crlf` (`{ path, backup: true }`)
  - `port_radar`: `ports.list`, `ports.kill` (`{ pid }`)
  - `mnemon_read`: `mnemon.list` (`{ store_dir? }`), `mnemon.scan_markdown` (`{ dir }`)
  - `service_proxy`: `service.request` (`{ method, path, body? }`) — proxied cleanly by Rust to the plugin's own `service.health_url` origin (`127.0.0.1:<port>`) so zero CORS headaches!
- `forge.getSetting(key)` / `forge.setSetting(key, val)`
- `forge.on(event, handler)` (`'status'`, `'settings'`, `'theme'`)

## Exact Tauri Host IPC Commands (`src/lib.rs`)
- `host_info()` -> `{ version, platform, arch, config_path, data_root, plugins_dir, bundled_plugins_dir }`
- `get_config()` -> `ForgeConfig`
- `save_config(patch: serde_json::Value)` -> `ForgeConfig`
- `list_plugins()` -> `Vec<PluginView>` (manifest + `enabled`, `autostart`, `status`, `pid`, `memory_mb`, `uptime_s`, `error`, `source`: `"bundled"|"user"`, `compatible`: bool, `settings`, `dir`)
- `set_plugin_enabled(id: String, enabled: bool)` -> `PluginView`
- `set_plugin_autostart(id: String, autostart: bool)` -> `PluginView`
- `set_plugin_settings(id: String, settings: serde_json::Value)` -> `PluginView`
- `restart_plugin(id: String)` -> `PluginView`
- `install_plugin(source_path: String)` -> `PluginView` (accepts directory or `.zip`!)
- `uninstall_plugin(id: String, remove_data: bool)` -> `bool`
- `get_plugin_logs(id: String, limit: usize)` -> `Vec<LogLine>` (`{ ts, stream, text }`)
- `clear_plugin_logs(id: String)` -> `()`
- `bridge_call(plugin_id: String, action: String, params: serde_json::Value)` -> `serde_json::Value` (strictly checks plugin exists & declares required permission!)
- `pick_folder()` -> `Option<String>` (native folder dialog)
- `pick_plugin_package()` -> `Option<String>` (native `.zip` file dialog)
- `open_path(target: String)` -> `()`
- `get_stt_host_defaults()` -> `{ suggested_engine_dir: Option<String> }` (pure helper checking OS-typical locations without mutating anything)
- `quit_app()` -> `()`

## Crate Versions (STRICT — USE ALREADY-CACHED VERSIONS!)
- `tauri = { version = "2.11.5", features = ["tray-icon", "image-png"] }`
- `tauri-build = "2.6.3"`
- `tauri-plugin-single-instance = "2.4.0"`
- `tauri-plugin-dialog = "2.7.1"`
- `tauri-plugin-opener = "2.5.4"`
- `tauri-plugin-autostart = "2.5.1"`
- `serde = { version = "1.0.228", features = ["derive"] }`
- `serde_json = "1.0"`
- `tokio = { version = "1.52.3", features = ["full"] }`
- `reqwest = { version = "0.12.28", default-features = false, features = ["json", "rustls-tls"] }`
- `dirs = "6.0.0"`
- `chrono = "0.4.45"`
- `walkdir = "2.5.0"`
- `anyhow = "1.0.103"`
- `url = "2.5.8"`

## Strict File Ownership (for parallel builders)
- **Builder A (`rust-host`)**: `Cargo.toml`, `build.rs`, `tauri.conf.json`, `capabilities/default.json`, `src/main.rs`, `src/lib.rs`, `src/config.rs`, `src/manifest.rs`, `src/plugin_manager.rs`, `src/host_commands.rs`, `src/env_ops.rs`, `src/mnemon_ops.rs`
- **Builder B (`host-ui`)**: `ui/index.html`, `ui/styles.css`, `ui/app.js`, `ui/forge-bridge.js`
- **Builder C (`stt-plugin`)**: `plugins/stt/manifest.json`, `plugins/stt/engine/supervisor.py`, `plugins/stt/engine/README.md`, `plugins/stt/ui/index.html`, `scripts/fork-capswriter.ps1`, `scripts/fork-capswriter.sh`
- **Builder D (`ops-plugins`)**: `plugins/envdoctor/*`, `plugins/portradar/*`, `plugins/mnemonview/*`
- **Builder E (`tool-plugins`)**: `plugins/devkit/*`, `plugins/framebox/*`
- **Builder F (`docs-pack`)**: `.gitignore`, `.gitattributes`, `LICENSE`, `README.md`, `docs/PLUGIN_SPEC.md`, `scripts/pack-plugin.mjs`
