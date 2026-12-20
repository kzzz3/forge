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
    UIPlugin["UI Plugins (devkit, framebox, envdoctor, portradar, mnemonview, prism)"]
    SvcPlugin["Service Plugins (stt control UI)"]
  end

  subgraph Runtime["Local Runtime & Lifecycle"]
    Proc["OS Process Tree (taskkill /T /F or killpg)"]
    Proxy["Local Loopback Proxy (service.health_url)"]
    Data["~/.forge/ (config.json, plugins/, data/)"]
  end

  UI --> IPC
  IPC --> Core
  UIPlugin -- "postMessage RPC" --> Bridge
  SvcPlugin -- "postMessage RPC" --> Bridge
  Bridge -- "event.source + permission check" --> UI
  Core --> Proc
  Core --> Proxy
  Proxy --> Proc
  Core <--> Data
```

---

## Included Plugins / 内置插件

| ID | Name / 名称 | Type | Default | Description / 功能简介 |
| --- | --- | --- | --- | --- |
| `stt` | STT / 语音转写 | `service` | Managed | Local speech-to-text supervisor & engine adapter (bring your own local engine dir; binaries and models are not bundled). |
| `envdoctor` | EnvDoctor / 环境体检 | `ui` | Enabled | Inspect runtimes, `git`, `gh`, probe HTTP proxies, and scan/fix CRLF/LF script line endings. |
| `portradar` | PortRadar / 端口雷达 | `ui` | Enabled | List local listening ports and terminate owning processes safely. |
| `devkit` | DevKit / 离线瑞士军刀 | `ui` | Enabled | Offline JSON, Diff, Regex, Cron, Timestamp, JWT/Base64, and encoding inspector. |
| `framebox` | FrameBox / 工具画框 | `ui` | Enabled | Lightweight offline utility plugin (see `plugins/framebox/manifest.json` for details). |
| `mnemonview` | MnemonView / 记忆浏览 | `ui` | Enabled | Read-only inspector for local Mnemon memory stores and markdown notes. |
| `prism` | PRISM / 折光纪元 | `ui` | **Optional (`false`)** | Standalone zero-dependency interactive optical showcase plugin with zero host permissions (`permissions: []`). |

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
node scripts/pack-plugin.mjs plugins/prism --validate-only

# Pack into dist-plugins/<id>-<version>.forge-plugin.zip
node scripts/pack-plugin.mjs plugins/prism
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
