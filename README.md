# FORGE // 器盒

**Cross-platform Tauri v2 desktop microkernel workbench.**  
**跨平台 Tauri v2 桌面微内核工具台 — 零前端构建、插件热插拔、进程树级资源释放。**

Windows · macOS · Linux · Pure HTML5/CSS3/ES2022 · Rust Microkernel

---

## Highlights / 核心特性

- **Zero-Bloat Microkernel / 零冗余微内核**: The Rust host contains no hardcoded tool UI or AI runtimes. Every tool is an isolated plugin under `plugins/<id>/` that can be installed, enabled, disabled, autostarted, restarted, and uninstalled independently.
- **Zero Frontend Build Step / 零前端构建步骤**: Pure HTML5, CSS3, and ES2022 — no bundler, no `node_modules` needed to run or develop plugins.
- **True Resource Release / 彻底释放资源**: Disabling a `service` plugin terminates its entire process tree (`taskkill /T /F` on Windows, `killpg SIGTERM/SIGKILL` on Unix).
- **Sandboxed Plugin Bridge / 沙盒权限桥接**: Plugin iframes load via Tauri's custom URI scheme and never access `window.__TAURI__`. Every host action flows through `window.postMessage` RPC verified by both the host UI and Rust `bridge_call` against `manifest.permissions`.
- **Cross-Platform First / 原生跨平台**: No hardcoded OS paths in host core or UI plugins. Uses `PathBuf`, `dirs`, and `#[cfg(target_os = ...)]` modules.
- **Dieter Rams / Braun Smoked Glass UI**: Dark smoked-glass palette (`#07090D`, `#E8A849`, `#55D6BE`, `#E86F51`, `#9AC8F5`) with offline system font stacks across Windows, macOS, and Linux.

---

## Architecture / 架构概览

```mermaid
flowchart TB
  subgraph Host["FORGE Host Shell (Tauri v2)"]
    UI["Host UI (ui/index.html, app.js, styles.css)"]
    Bridge["Embedded Bridge (/__forge_bridge.js)"]
    Core["Rust Microkernel (src/lib.rs, plugin_manager.rs)"]
    IPC["Host IPC & Permission Gate (bridge_call)"]
  end

  subgraph Plugins["Plugin Sandbox (forge-plugin:// / http://forge-plugin.localhost)"]
    UIPlugin["UI Plugins (devkit, framebox, envdoctor, portradar)"]
    SvcPlugin["STT Studio Control UI (stt)"]
  end

  subgraph UnifiedSTT["Unified Two-in-One STT (Win & macOS)"]
    Sup["supervisor.py (127.0.0.1:16018)"]
    Entry["unified_stt.py (Client + LocalQueueBridge)"]
    Worker["ASR Worker Subprocess (Qwen3-ASR · zero WS/UDP)"]
  end

  subgraph Runtime["Local Runtime & Lifecycle"]
    Proc["OS Process Tree (taskkill /T /F or killpg)"]
    Proxy["Local Loopback Proxy (no_proxy)"]
    Data["~/.forge/ (config.json, plugins/, data/)"]
  end

  UI --> IPC
  IPC --> Core
  UIPlugin -- "postMessage RPC" --> Bridge
  SvcPlugin -- "postMessage RPC" --> Bridge
  Bridge -- "event.source + permission check" --> UI
  Core --> Proc
  Core --> Proxy
  Proxy --> Sup
  Sup --> Entry
  Entry -- "multiprocessing.Queue (raw bytes)" --> Worker
  Core <--> Data
```

---

## Included Plugins / 内置插件

| ID | Name / 名称 | Type | Default | Description / 功能简介 |
| --- | --- | --- | --- | --- |
| `stt` | STT Studio / 离线语音 | `service` | **Enabled** | CapsWriter-Offline supervisor & forkable enhancement suite: single-entry lifecycle, live dictation bridge, per-window auto-switch rules (`forge_hooks.py`), starter tech hotwords, `.bak`-safe hotword editor, and redacted LLM roles. |
| `devkit` | DevKit / 离线瑞士军刀 | `ui` | Enabled | Offline JSON, LCS Diff, Regex, Cron next-8 predictor, Timestamp, UTF-8 Base64/JWT/SHA-256, and EOL/encoding converter. |
| `framebox` | FrameBox / 裸帧检视 | `ui` | Enabled | RAW/NV12/NV21/I420/YUYV/UYVY/RGB/BGR/RGBA/Gray8 frame viewer, 9×9 magnifier, histogram, dual-frame PSNR/SSIM diff, and Float16/BF16/INT8 quant inspector. |
| `envdoctor` | EnvDoctor / 环境体检 | `ui` | Enabled | Inspect 9 runtimes, `git`, `gh`, probe HTTP proxies, and scan/fix `.bat`/`.ps1`/`.sh` CRLF/LF/BOM hazards. |
| `portradar` | PortRadar / 端口雷达 | `ui` | Enabled | Live listening ports table with filtering, auto-refresh, and safe inline-confirmed process kill. |

---

## Quick Start / 快速上手

### Prerequisites / 环境要求

- Rust toolchain (`cargo` / `rustc`) + Tauri v2 CLI (`cargo tauri`)
- Platform WebView dependencies (WebView2 on Windows, WKWebView on macOS, WebKitGTK on Linux)
- Optional: Node.js (only needed for `scripts/pack-plugin.mjs`)

### Development & Build / 开发与构建

```bash
# Run desktop workbench in dev mode
cargo tauri dev

# Build release binary / installer
cargo tauri build
```

### Validate & Pack a Plugin / 校验与打包插件

```bash
# Validate manifest.json v1 schema and entry file
node scripts/pack-plugin.mjs plugins/devkit --validate-only

# Pack into dist-plugins/<id>-<version>.forge-plugin.zip
node scripts/pack-plugin.mjs plugins/devkit
```

---

## Runtime Data Layout / 运行时数据目录 (`~/.forge/`)

```text
~/.forge/
├── config.json          # Host preferences & per-plugin enabled/autostart/settings map
├── plugins/<id>/        # User-installed plugins (overrides bundled plugins with same ID)
└── data/<id>/           # Per-plugin persistent KV store (kv.json) & custom files
```

Bundled plugins are discovered automatically from `<exe_dir>/plugins/` or `./plugins/` in dev mode.

---

## Build Your Own Plugin / 插件开发

See [docs/PLUGIN_SPEC.md](docs/PLUGIN_SPEC.md) for the complete bilingual `manifest.json` v1 specification, `window.forge` SDK reference, permission sandbox model, and cross-platform `service.command` variable interpolation guide.

完整插件开发规范请查阅 [docs/PLUGIN_SPEC.md](docs/PLUGIN_SPEC.md)。

---

## GitHub Safety Rules / 仓库安全规范

To keep this repository clean, public-safe, and cross-platform, `.gitignore` and `.gitattributes` enforce:

- **Never commit forked binaries, model weights, or personal transcripts**: `plugins/stt/engine/src/`, `models/`, and `2026/` are explicitly ignored.
- **Never commit runtime state or packaged artifacts**: `plugins/*/data/`, `dist-plugins/`, `*.forge-plugin.zip`, `*.log`, `*.bak`, `*.tmp`, and `tmp_*` are ignored.
- **Preserve deterministic builds**: `target/` is ignored while `Cargo.lock` stays tracked.
- **Cross-platform line endings**: `.gitattributes` keeps `*.bat` / `*.cmd` / `*.ps1` on `CRLF` and `*.sh` on `LF`.
- **Keep secrets out of manifests and configs**: store local paths and runtime secrets in `~/.forge/config.json` or `settings_schema` values, never in git.

---

## License / 许可证

[MIT](LICENSE) © 2026 kzzz3
