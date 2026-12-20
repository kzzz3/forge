# FORGE // 器盒 — Plugin Specification (v1) / 插件开发规范

Build a sandboxed `ui` or `service` plugin for **FORGE // 器盒** in 5 minutes — pure HTML5/CSS3/ES2022, zero build step, cross-platform across **Windows, macOS, and Linux**.

在 5 分钟内为 **FORGE // 器盒** 开发一个沙盒化的 `ui` 或 `service` 插件：纯 HTML5/CSS3/ES2022、零前端构建步骤，原生跨平台支持 **Windows / macOS / Linux**。

---

## 1. Quick Start (5 Minutes) / 五分钟快速上手

### Directory Layout / 目录结构

```text
plugins/<id>/
├── manifest.json          # Required metadata, permissions & service config
├── ui/
│   └── index.html         # Plugin UI (required for type "ui", optional for "service")
└── engine/                # Optional backend launcher / assets for type "service"
    └── supervisor.py
```

### Minimal `ui` Plugin / 最小界面插件示例

`plugins/hello/manifest.json`:

```json
{
  "manifest_version": 1,
  "id": "hello",
  "name": "Hello",
  "zh": "示例插件",
  "version": "1.0.0",
  "type": "ui",
  "category": "dev",
  "description": "Minimal FORGE UI plugin demonstrating storage and toast RPC.",
  "icon": "sparkles",
  "accent": "#55D6BE",
  "platforms": ["windows", "macos", "linux"],
  "default_enabled": true,
  "default_autostart": false,
  "permissions": ["storage", "toast"],
  "entry": "ui/index.html"
}
```

`plugins/hello/ui/index.html`:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Hello</title>
  <script src="/__forge_bridge.js"></script>
</head>
<body style="background:#07090D;color:#F2EFE9;font-family:system-ui,sans-serif;padding:24px;">
  <button id="btn">Save Ping</button>
  <pre id="out"></pre>
  <script>
    (async () => {
      const ctx = await window.forge.ready();
      const count = (await window.forge.storage.get('count', 0)) + 1;
      document.getElementById('out').textContent = JSON.stringify({ ctx, count }, null, 2);
      document.getElementById('btn').addEventListener('click', async () => {
        await window.forge.storage.set('count', count);
        await window.forge.toast(`Saved count = ${count}`, 'cyan');
      });
    })();
  </script>
</body>
</html>
```

### Validate & Pack / 校验与打包

```bash
node scripts/pack-plugin.mjs plugins/hello --validate-only
node scripts/pack-plugin.mjs plugins/hello
# -> dist-plugins/hello-1.0.0.forge-plugin.zip
```

Install inside FORGE via either the raw plugin folder or the generated `.forge-plugin.zip`.  
可直接通过插件目录或打包后的 `.forge-plugin.zip` 在宿主中安装。

---

## 2. `manifest.json` Reference (v1) / 清单字段参考

| Field | Type | Required | Description / 说明 |
| --- | --- | --- | --- |
| `manifest_version` | `number` | Yes | Must be `1`. / 必须为 `1`。 |
| `id` | `string` | Yes | Unique slug matching `^[a-z0-9][a-z0-9_-]{0,47}$`. / 唯一标识符。 |
| `name` | `string` | Yes | Display name (English / primary). / 英文或主名称。 |
| `zh` | `string` | No | Optional Chinese label. / 可选中文名称。 |
| `version` | `string` | Yes | Semver string (e.g. `"1.0.0"`). / 语义化版本号。 |
| `type` | `"ui" \| "service"` | Yes | Pure UI tool or managed background service. / 纯界面工具或受管后台服务。 |
| `category` | `string` | No | Sidebar grouping (e.g. `dev`, `ops`, `voice`, `knowledge`, `creative`). |
| `description` | `string` | No | Short single-line summary. / 一句话描述。 |
| `icon` | `string` | No | Host icon identifier. / 宿主图标标识。 |
| `accent` | `string` | No | Hex highlight color (e.g. `"#55D6BE"`, `"#E8A849"`). |
| `platforms` | `string[]` | No | Subset of `["windows", "macos", "linux"]`. Omit for all. |
| `default_enabled` | `boolean` | No | Whether enabled on first discovery. |
| `default_autostart` | `boolean` | No | Whether service auto-starts on host launch. |
| `permissions` | `string[]` | No | Explicit capability allowlist (see Section 5). |
| `entry` | `string` | UI: Yes | Relative HTML path (e.g. `"ui/index.html"`). Optional for `service`. |
| `service` | `object` | Service: Yes | Process definition & health check config (see Section 3). |
| `settings_schema` | `array` | No | Array of `{ key, label, type, default }` rendered by the host settings panel. |

---

## 3. Cross-Platform `service` & Variable Interpolation / 跨平台服务配置与变量插值

```json
{
  "service": {
    "command": {
      "windows": ["python", "engine/supervisor.py", "--data", "${DATA_DIR}"],
      "macos": ["python3", "engine/supervisor.py", "--data", "${DATA_DIR}"],
      "linux": ["python3", "engine/supervisor.py", "--data", "${DATA_DIR}"]
    },
    "cwd": ".",
    "health_url": "http://127.0.0.1:16018/api/health",
    "port": 16018,
    "auto_restart": true,
    "env": {
      "PLUGIN_ROOT": "${PLUGIN_DIR}",
      "HOST_OS": "${HOST_PLATFORM}",
      "ENGINE_DIR": "${SETTING:engine_dir}"
    }
  }
}
```

### Supported Variables / 支持的占位变量

- `${PLUGIN_DIR}` — Absolute path to the plugin root directory. / 插件根目录绝对路径。
- `${DATA_DIR}` — Absolute path to `~/.forge/data/<id>/`. / 插件持久化数据目录。
- `${HOST_PLATFORM}` — Host OS identifier (`windows`, `macos`, or `linux`). / 当前宿主平台。
- `${SETTING:<key>}` — Value from user settings declared in `settings_schema`. / 来自 `settings_schema` 的用户配置值。

### True Resource Release / 彻底释放资源

When a `service` plugin is disabled or restarted, the Rust host terminates its **entire process tree** rather than leaving orphaned child workers:
- **Windows**: `taskkill /T /F`
- **macOS / Linux**: process-group `killpg` (`SIGTERM`, then `SIGKILL`)

---

## 4. `window.forge` SDK API Reference / 前端桥接 SDK

Every plugin UI loads the host-injected bridge script:

```html
<script src="/__forge_bridge.js"></script>
```

The `forge-plugin://` protocol handler serves `/__forge_bridge.js` automatically from the embedded host bridge (`ui/forge-bridge.js`).

| Method / Event | Signature | Description / 说明 |
| --- | --- | --- |
| `forge.ready()` | `() => Promise<Context>` | Resolves `{ pluginId, version, platform, settings, permissions, serviceStatus, servicePort }`. |
| `forge.storage.get` | `(key, fallback?) => Promise<any>` | Reads key from `~/.forge/data/<id>/kv.json`. Requires `storage`. |
| `forge.storage.set` | `(key, value) => Promise<void>` | Writes JSON-serializable value to `kv.json`. Requires `storage`. |
| `forge.storage.remove` | `(key) => Promise<void>` | Deletes key from `kv.json`. Requires `storage`. |
| `forge.clipboard.write` | `(text) => Promise<void>` | Writes plain text to system clipboard. Requires `clipboard`. |
| `forge.toast` | `(text, accent?) => Promise<void>` | Shows host toast (`'amber' \| 'cyan' \| 'coral' \| 'ice'`). Requires `toast`. |
| `forge.notify` | `(title, body) => Promise<void>` | Sends desktop notification. Requires `notify`. |
| `forge.openPath` | `(pathOrUrl) => Promise<void>` | Opens path or URL via OS handler. Requires `open_path`. |
| `forge.getSetting` | `(key) => any` | Reads a plugin setting from host state. |
| `forge.setSetting` | `(key, val) => Promise<void>` | Persists a plugin setting via host. |
| `forge.call` | `(action, params?) => Promise<any>` | Invokes permission-gated host RPC (see below). |
| `forge.on` | `(event, handler) => void` | Subscribes to `'status'`, `'settings'`, or `'theme'` updates. |

### `forge.call(action, params?)` Actions / 受控宿主 RPC 动作

| Required Permission | Action | Params | Purpose / 用途 |
| --- | --- | --- | --- |
| `env_doctor` | `env.summary` | `{}` | Probe runtimes, `git`, `gh`, and proxy status. |
| `env_doctor` | `env.probe_proxy` | `{ proxy_url, urls? }` | Test HTTP connectivity through a proxy URL. |
| `env_doctor` | `env.scan_scripts` | `{ dir }` | Scan scripts for CRLF/LF line-ending mismatches. |
| `env_doctor` + `fs_fix` | `env.fix_crlf` | `{ path, backup: true }` | Convert line endings safely with optional backup. |
| `port_radar` | `ports.list` | `{}` | List local listening ports and owning PIDs. |
| `port_radar` | `ports.kill` | `{ pid }` | Terminate process owning a port. |
| `mnemon_read` | `mnemon.list` | `{ store_dir? }` | Read local Mnemon memory store entries. |
| `mnemon_read` | `mnemon.scan_markdown` | `{ dir }` | Scan markdown documents in a local directory. |
| `service_proxy` | `service.request` | `{ method, path, body? }` | Proxy HTTP request to this plugin's own `service.health_url` origin (`127.0.0.1:<port>`) — zero CORS issues. |

---

## 5. Permission Sandbox Model / 权限沙盒模型

1. **Isolated Custom URI Scheme / 独立协议隔离**  
   Plugin UIs render inside iframes served over Tauri's custom scheme:
   - Windows (WebView2): `http://forge-plugin.localhost/<id>/ui/index.html`
   - macOS / Linux (WKWebView / WebKitGTK): `forge-plugin://localhost/<id>/ui/index.html`
2. **Zero Direct Tauri Access / 禁止直连 Tauri API**  
   Plugins never receive `window.__TAURI__`. Every host operation crosses `window.postMessage` RPC.
3. **Dual Verification / 双层权限校验**  
   - **Host UI (`ui/app.js`)**: validates `event.source` against the registered plugin iframe window and checks `manifest.permissions`.
   - **Rust Core (`bridge_call`)**: independently verifies that the plugin exists and declares the required permission before executing any action.

### Full Permission Vocabulary / 权限词汇表

`storage` · `clipboard` · `toast` · `notify` · `env_doctor` · `port_radar` · `mnemon_read` · `fs_fix` · `service_proxy` · `open_path`

Request only the minimum permissions your plugin needs. Pure visual plugins (like `prism`) declare `"permissions": []`.

---

## 6. Design Tokens / 视觉规范（Braun Smoked Glass）

Match the host workbench aesthetic using these shared variables:

```css
:root {
  --bg-void: #07090D;
  --bg-rail: #0B0E14;
  --bg-surface: rgba(15, 19, 27, 0.78);
  --bg-card: rgba(18, 23, 32, 0.86);
  --border-hair: rgba(242, 239, 233, 0.10);
  --border-bright: rgba(242, 239, 233, 0.24);
  --ink: #F2EFE9;
  --ink-dim: rgba(242, 239, 233, 0.64);
  --ink-muted: rgba(242, 239, 233, 0.38);
  --amber: #E8A849;
  --cyan: #55D6BE;
  --coral: #E86F51;
  --ice: #9AC8F5;
}
```

Use cross-platform system font stacks (`Segoe UI` / `Microsoft YaHei` on Windows, `SF Pro Display` / `PingFang SC` on macOS, `Inter` / `Noto Sans CJK SC` on Linux) — no remote CDN font links required.

---

## 7. Packaging Rules / 打包排除规则

`node scripts/pack-plugin.mjs <plugin-dir>` validates `manifest.json` and emits `dist-plugins/<id>-<version>.forge-plugin.zip` with `manifest.json` at the archive root. It automatically excludes local/private artifacts:

- `data/`, `models/`, `2026/`, `engine/src/`, `node_modules/`, `__pycache__/`, `.git/`
- `*.pyc`, `*.pyo`, `*.pyd`, `*.bak`, `*.log`, `*.tmp`, `tmp_*`, `*.forge-plugin.zip`
- `.DS_Store`, `Thumbs.db`, `desktop.ini`

User-installed plugins live under `~/.forge/plugins/<id>/` and override bundled plugins with the same `id`. Per-plugin persistent data lives separately under `~/.forge/data/<id>/`.
