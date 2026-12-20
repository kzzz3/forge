# FORGE Plugin Integration Guide / 插件接入与开发规范 (v1)

> 这份文档说明：**以后你想给 `FORGE // 器盒` 新加一个工具，应该怎么建、怎么调试、怎么打包、怎么安装/启停/卸载**，以及所有跨平台与安全规范。

---

## 1. 核心思路（先花 30 秒看懂）

`FORGE` 宿主壳子（Tauri v2 · Rust）**不写死任何具体工具**。每一个工具都是 `plugins/<id>/` 下的一个独立文件夹，只需要一个 `manifest.json` 身份证：

- **纯界面插件（`type: "ui"`）**：只包含 HTML/CSS/JS/WASM，**零编译、放进来就能用**（如 `devkit`、`framebox`、`envdoctor`、`portradar`）。
- **后台服务插件（`type: "service"`）**：声明启动命令（Python / Go / Rust 可执行程序）、健康检查端口与可选控制面板 UI。**启用时自动拉起子进程（无黑框），停用时完整终止进程树、释放全部内存与端口**（如 `stt` 二合一离线语音插件）。

```text
~/.forge/
├── config.json          # 宿主配置 + 每个插件的 enabled / autostart / settings
├── plugins/<id>/        # 用户安装的插件（同 id 会覆盖内置插件！）
└── data/<id>/           # 该插件专属持久化数据（kv.json 等，卸载时可选保留）
```

---

## 2. 怎么把新插件接入 FORGE（3 种方式）

### 方式 A：直接导入文件夹（开发调试最快）
1. 写好 `my-tool/manifest.json` + `my-tool/ui/index.html`；
2. 打开 `FORGE` → 点右上角 **`+ 安装插件`** → 选「选择插件文件夹」（或者**直接把文件夹拖进 FORGE 窗口**）；
3. 宿主会校验 `manifest.json`、复制到 `~/.forge/plugins/my-tool/`，立刻出现在总控台与托盘菜单里！

### 方式 B：打包成 `.forge-plugin.zip` 分发安装
```bash
# 1. 仅校验 manifest.json 与入口文件
node scripts/pack-plugin.mjs plugins/my-tool --validate-only

# 2. 打包输出到 dist-plugins/<id>-<version>.forge-plugin.zip
node scripts/pack-plugin.mjs plugins/my-tool
```
打包脚本会自动排除 `data/`、`models/`、`__pycache__/`、`*.bak`、`*.pyc`、`engine/src/` 等本地/隐私文件。安装时在 `FORGE` 里选 `.zip` 或拖进窗口即可。

### 方式 C：作为内置插件随源码发布
把插件目录直接放到仓库的 `plugins/<id>/` 下，并在 `FORGE` 根目录重新编译或复制到 `<exe_dir>/plugins/<id>/`（如 `D:\FORGE\plugins\<id>\`）即可被自动发现。

> **覆盖优先级**：`~/.forge/plugins/<id>/`（用户安装） **>** `<exe_dir>/plugins/<id>/`（内置插件）。改单个插件完全不用重编 `forge.exe`！

---

## 3. 从零写一个 `ui` 插件（3 分钟模板）

### 目录结构
```text
my-tool/
├── manifest.json
└── ui/
    └── index.html
```

### `manifest.json`
```json
{
  "manifest_version": 1,
  "id": "my-tool",
  "name": "MyTool",
  "zh": "我的小工具",
  "version": "1.0.0",
  "type": "ui",
  "category": "dev",
  "description": "One-line summary of what this plugin does.",
  "icon": "wrench",
  "accent": "#55D6BE",
  "platforms": ["windows", "macos", "linux"],
  "default_enabled": true,
  "default_autostart": false,
  "permissions": ["storage", "clipboard", "toast"],
  "entry": "ui/index.html",
  "settings_schema": [
    { "key": "api_base", "label": "API Base / 接口地址", "type": "text", "default": "" }
  ]
}
```

### `ui/index.html`
> **关键**：必须引入 `<script src="/__forge_bridge.js"></script>`（由宿主自动从内嵌 SDK 提供），不要直接访问 `window.__TAURI__`！

```html
<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <style>
    body { margin: 0; padding: 20px; background: #07090D; color: #F2EFE9; font-family: system-ui, sans-serif; }
    button { background: #E8A849; color: #07090D; border: 0; border-radius: 6px; padding: 8px 14px; cursor: pointer; }
  </style>
  <script src="/__forge_bridge.js"></script>
</head>
<body>
  <h2 id="title">MyTool</h2>
  <button id="btn">Save & Copy</button>
  <script>
    (async () => {
      const info = await window.forge.ready();
      document.getElementById('title').textContent = `MyTool · ${info.platform}`;
      const saved = await window.forge.storage.get('count', 0);
      document.getElementById('btn').onclick = async () => {
        const next = saved + 1;
        await window.forge.storage.set('count', next);
        await window.forge.clipboard.write(`count=${next}`);
        await window.forge.toast(`已复制 count=${next}`, 'cyan');
      };
    })();
  </script>
</body>
</html>
```

---

## 4. 从零写一个 `service` 后台服务插件

当你需要跑本地 Python / Go / Rust 后台进程时，把 `type` 设为 `"service"` 并加上 `service` 段：

```json
{
  "manifest_version": 1,
  "id": "my-service",
  "name": "MyService",
  "zh": "本地服务",
  "version": "1.0.0",
  "type": "service",
  "platforms": ["windows", "macos"],
  "default_enabled": false,
  "default_autostart": false,
  "permissions": ["storage", "toast", "service_proxy"],
  "entry": "ui/index.html",
  "service": {
    "command": {
      "windows": ["python", "server.py", "--port", "16020", "--data-dir", "${DATA_DIR}"],
      "macos":   ["python3", "server.py", "--port", "16020", "--data-dir", "${DATA_DIR}"],
      "linux":   ["python3", "server.py", "--port", "16020", "--data-dir", "${DATA_DIR}"]
    },
    "cwd": ".",
    "health_url": "http://127.0.0.1:16020/api/health",
    "port": 16020,
    "auto_restart": true,
    "env": {
      "MY_DATA_DIR": "${DATA_DIR}"
    }
  }
}
```

### 可用占位符（跨平台自动展开）
| 占位符 | 展开值 |
|---|---|
| `${PLUGIN_DIR}` | 该插件在磁盘上的绝对路径 |
| `${DATA_DIR}` | `~/.forge/data/<id>/` |
| `${HOST_PLATFORM}` | `windows` / `macos` / `linux` |
| `${SETTING:<key>}` | 用户在设置抽屉中填的 `settings[<key>]` |

### 前端如何安全调用自己的本地服务（零 CORS）
在 `permissions` 中声明 `"service_proxy"`，然后用：
```js
const res = await window.forge.call('service.request', {
  method: 'GET',
  path: '/api/status',
});
```
宿主 Rust 后端**只允许代理到该插件自己声明的 `http://127.0.0.1:<port>`**（禁用重定向、禁用系统代理），防止任意 SSRF 风险。

---

## 5. `manifest.json` 完整字段速查

| 字段 | 必填 | 说明 |
|---|---|---|
| `manifest_version` | 是 | 固定 `1` |
| `id` | 是 | 匹配 `^[a-z0-9][a-z0-9_-]{0,31}$` |
| `name` / `zh` | 是 / 否 | 英文名与简短中文副标题 |
| `version` | 是 | 语义化版本号，如 `1.0.0` |
| `type` | 是 | `"ui"` 或 `"service"` |
| `category` | 否 | 分类标签：`voice` / `dev` / `imaging` / `ops` 等 |
| `icon` | 否 | 内置图标：`mic` / `wrench` / `activity` / `radio` 等 |
| `accent` | 否 | 主题强调色（建议 `#E8A849` / `#55D6BE` / `#E86F51` / `#9AC8F5`） |
| `platforms` | 否 | `["windows", "macos", "linux"]`（默认全平台） |
| `default_enabled` | 否 | 首次发现时是否默认启用 |
| `default_autostart` | 否 | `service` 类型是否随 FORGE 启动自动拉起 |
| `permissions` | 否 | 权限白名单，见下表 |
| `entry` | `ui` 必填 | 相对路径入口，如 `"ui/index.html"` |
| `service` | `service` 必填 | `command`、`cwd`、`health_url`、`port`、`auto_restart`、`env` |
| `settings_schema` | 否 | 自动生成右侧设置抽屉，支持 `text` / `number` / `toggle` / `select` |

---

## 6. `window.forge` SDK 与权限模型

| 方法 | 所需权限 | 说明 |
|---|---|---|
| `forge.ready()` | 无 | 返回 `{ pluginId, version, platform, settings, permissions, serviceStatus, servicePort }` |
| `forge.storage.get(k, fallback)` / `set(k, v)` / `remove(k)` | `storage` | 读写 `~/.forge/data/<id>/kv.json` |
| `forge.clipboard.write(text)` | `clipboard` | 写入系统剪贴板 |
| `forge.toast(text, accent?)` | `toast` | 弹出宿主右下角提示（`amber`/`cyan`/`coral`/`ice`） |
| `forge.notify(title, body)` | `notify` | 通知 |
| `forge.openPath(pathOrUrl)` | `open_path` | 用系统默认程序打开目录/文件/链接 |
| `forge.getSetting(k)` / `setSetting(k, v)` | 无 | 读写当前插件 `settings` |
| `forge.call('env.summary' \| 'env.probe_proxy' \| 'env.scan_scripts', params)` | `env_doctor` | 系统环境体检 |
| `forge.call('env.fix_crlf', { path, backup })` | `fs_fix` | 脚本换行符/BOM 安全修复（自动 `.bak`） |
| `forge.call('ports.list' \| 'ports.kill', params)` | `port_radar` | 监听端口查询与安全结束进程 |
| `forge.call('service.request', { method, path, body? })` | `service_proxy` | 仅限代理本插件回环端口 |
| `forge.on('status' \| 'settings' \| 'theme', fn)` | 无 | 监听宿主事件推送（返回取消函数） |

### 沙箱隔离原理
- 插件前端通过 `forge-plugin://localhost/<id>/...`（Windows WebView2 下为 `http://forge-plugin.localhost/<id>/...`）运行在**跨源 `<iframe>`** 内，无法触达 `window.parent.__TAURI__`。
- 宿主只受理来自**已挂载插件 `iframe.contentWindow`** 的 `postMessage` RPC，并逐次校验 `manifest.permissions`。

---

## 7. 视觉令牌（保持与宿主统一）

```css
:root {
  --bg-void: #07090D;
  --bg-surface: rgba(15, 19, 27, 0.78);
  --border-hair: rgba(242, 239, 233, 0.10);
  --ink: #F2EFE9;
  --ink-dim: rgba(242, 239, 233, 0.64);
  --amber: #E8A849;
  --cyan: #55D6BE;
  --coral: #E86F51;
  --ice: #9AC8F5;
}
```
不要引用外部 CDN、Google Fonts 或远程图片——保证完全离线可用。

---

## 8. 跨平台与排错清单

1. **脚本换行与编码**：`.bat` / `.cmd` / `.ps1` 务必 **CRLF + 纯 ASCII**；`.sh` 务必 **LF**（已由 `.gitattributes` 约束）。
2. **进程退出清理**：`service` 插件在 Windows 下通过 `taskkill /PID <pid> /T /F` 杀进程树，macOS/Linux 通过独立进程组 `SIGTERM → SIGKILL` 清理，确保停用后无僵尸进程。
3. **本机回环勿走代理**：宿主健康检查与 `service_proxy` 均显式 `no_proxy()`，服务侧请严格监听 `127.0.0.1`。
4. **Windows 低完整性目录提醒**：不要直接从带有 `Low Mandatory Level (NW)` 标签的沙箱/临时目录运行编译出的 `.exe`（否则会因 MIC 限制无法写 `~/.forge` 和 `%LOCALAPPDATA%`）。请部署到常规用户目录（例如 `D:\FORGE\`）。
5. **独立浏览器调试**：在浏览器直接打开 `plugins/<id>/ui/index.html` 时，`forge-bridge.js` 会进入 `isStandalone = true` 安全降级模式，不抛未捕获异常。
