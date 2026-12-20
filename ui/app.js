/* ==========================================================================
   FORGE // 器盒 — Microkernel Host Shell Controller
   Zero build step · ES2022 · Strict postMessage Bridge Router
   Supports Tauri v2 native host IPC + graceful browser preview mock mode.
   ========================================================================== */
(function () {
  'use strict';

  const TAURI_INVOKE =
    window.__TAURI__ &&
    window.__TAURI__.core &&
    typeof window.__TAURI__.core.invoke === 'function'
      ? window.__TAURI__.core.invoke.bind(window.__TAURI__.core)
      : null;

  const IS_PREVIEW = !TAURI_INVOKE;
  const IS_MAC = /mac/i.test(navigator.platform || navigator.userAgent || '');

  // ---------- Inline SVG Icon Library (Crisp 1.65px Dieter Rams stroke) ----------
  const ICONS = {
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z"/>',
    activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
    stethoscope: '<path d="M4.5 3v6a4.5 4.5 0 0 0 9 0V3"/><path d="M9 13.5V16a4 4 0 0 0 8 0v-2"/><circle cx="17" cy="12" r="2"/>',
    radio: '<circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49"/><path d="M7.76 16.24a6 6 0 0 1 0-8.49"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/><path d="M4.93 19.07a10 10 0 0 1 0-14.14"/>',
    radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><path d="M12 12l6.4-6.4"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
    brain: '<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M12 5v13"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/>',
    prism: '<polygon points="12 3 21 19 3 19 12 3"/><line x1="12" y1="3" x2="12" y2="19" opacity="0.5"/><line x1="7.5" y1="11" x2="16.5" y2="19" opacity="0.4"/>',
    frame: '<rect x="4" y="4" width="16" height="16" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="M20 15l-4.5-4.5L6 20"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-5-5L5 20"/>',
    terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
    cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="5"/><line x1="15" y1="1" x2="15" y2="5"/><line x1="9" y1="19" x2="9" y2="23"/><line x1="15" y1="19" x2="15" y2="23"/><line x1="1" y1="9" x2="5" y2="9"/><line x1="1" y1="15" x2="5" y2="15"/><line x1="19" y1="9" x2="23" y2="9"/><line x1="19" y1="15" x2="23" y2="15"/>',
    layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
    database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5"/><path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3"/>',
    globe: '<circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a14 14 0 0 1 0 18"/><path d="M12 3a14 14 0 0 0 0 18"/>',
    code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
    zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/>',
    box: '<path d="M12 2 4 6.5v11L12 22l8-4.5v-11L12 2Z"/><path d="M12 22v-10.5M4 6.5l8 5 8-5"/>',
    settings: '<line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="9" cy="6" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="10" cy="18" r="2"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>',
    trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    power: '<path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/>',
    more: '<circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
    arrowUpRight: '<line x1="7" y1="17" x2="17" y2="7"/><polyline points="7 7 17 7 17 17"/>',
  };

  function iconSvg(name, size) {
    const px = size || 16;
    const body = ICONS[name] || ICONS.box;
    return (
      '<svg viewBox="0 0 24 24" width="' +
      px +
      '" height="' +
      px +
      '" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      body +
      '</svg>'
    );
  }

  // ---------- Mock Preview Backend (used ONLY when window.__TAURI__ is absent) ----------
  function createMockBackend() {
    const startTs = Date.now() - 4820 * 1000;
    const nowTime = () => {
      const d = new Date();
      return d.toTimeString().slice(0, 8);
    };

    const mockInfo = {
      version: '0.1.0-preview',
      platform: IS_MAC ? 'macos' : /win/i.test(navigator.platform) ? 'windows' : 'linux',
      arch: 'x86_64',
      config_path: '~/.forge/config.json',
      data_root: '~/.forge/data',
      plugins_dir: '~/.forge/plugins',
      bundled_plugins_dir: './plugins',
    };

    const mockConfig = {
      proxy_url: 'http://127.0.0.1:7897',
      launch_minimized: false,
      theme: 'dark',
      plugins: {},
    };

    const mockPlugins = [
      {
        id: 'devkit',
        name: 'DevKit',
        zh: '离线瑞士军刀',
        version: '1.0.0',
        type: 'ui',
        category: 'dev',
        description: 'Offline JSON, LCS Diff, Regex, Timestamp & Cron predictor, Base64/JWT/Hash & EOL/Encoding inspector.',
        icon: 'wrench',
        accent: '#55D6BE',
        platforms: ['windows', 'macos', 'linux'],
        permissions: ['clipboard', 'storage', 'toast'],
        entry: 'ui/index.html',
        enabled: true,
        autostart: false,
        status: 'idle',
        source: 'bundled',
        compatible: true,
        settings: {},
        settings_schema: [],
        dir: './plugins/devkit',
      },
      {
        id: 'envdoctor',
        name: 'EnvDoctor',
        zh: '环境体检',
        version: '1.0.0',
        type: 'ui',
        category: 'ops',
        description: 'Proxy latency probes, Git/gh auth check, runtimes matrix, and script CRLF/LF/BOM hazard scanner with 1-click backup fix.',
        icon: 'activity',
        accent: '#55D6BE',
        platforms: ['windows', 'macos', 'linux'],
        permissions: ['clipboard', 'storage', 'toast', 'env_doctor', 'fs_fix', 'open_path'],
        entry: 'ui/index.html',
        enabled: true,
        autostart: false,
        status: 'idle',
        source: 'bundled',
        compatible: true,
        settings: { proxy_url: 'http://127.0.0.1:7897', scan_dir: '' },
        settings_schema: [
          { key: 'proxy_url', label: 'Proxy URL / 代理地址', type: 'text', default: 'http://127.0.0.1:7897' },
          { key: 'scan_dir', label: 'Default Script Dir / 默认扫描目录', type: 'text', default: '' },
        ],
        dir: './plugins/envdoctor',
      },
      {
        id: 'portradar',
        name: 'PortRadar',
        zh: '端口雷达',
        version: '1.0.0',
        type: 'ui',
        category: 'ops',
        description: 'Live listening ports table with instant filtering, auto-refresh intervals, clipboard copy, and safe inline-confirmed process kill.',
        icon: 'radio',
        accent: '#E8A849',
        platforms: ['windows', 'macos', 'linux'],
        permissions: ['clipboard', 'storage', 'toast', 'port_radar'],
        entry: 'ui/index.html',
        enabled: true,
        autostart: false,
        status: 'idle',
        source: 'bundled',
        compatible: true,
        settings: { default_refresh: '0' },
        settings_schema: [
          {
            key: 'default_refresh',
            label: 'Auto Refresh / 自动刷新 (0/3/10s)',
            type: 'select',
            default: '0',
            options: ['0', '3', '10'],
          },
        ],
        dir: './plugins/portradar',
      },
      {
        id: 'mnemonview',
        name: 'MnemonView',
        zh: '记忆浏览器',
        version: '1.0.0',
        type: 'ui',
        category: 'knowledge',
        description: 'Strictly read-only explorer for ~/.mnemon memory stores and local Markdown vaults with safe preview, wiki-links, and Canvas2D knowledge graph.',
        icon: 'brain',
        accent: '#9AC8F5',
        platforms: ['windows', 'macos', 'linux'],
        permissions: ['clipboard', 'storage', 'toast', 'mnemon_read', 'open_path'],
        entry: 'ui/index.html',
        enabled: true,
        autostart: false,
        status: 'idle',
        source: 'bundled',
        compatible: true,
        settings: { store_dir: '', markdown_dir: '' },
        settings_schema: [
          { key: 'store_dir', label: 'Mnemon Store Dir / 记忆库目录', type: 'text', default: '' },
          { key: 'markdown_dir', label: 'Markdown Vault Dir / 本地笔记目录', type: 'text', default: '' },
        ],
        dir: './plugins/mnemonview',
      },
      {
        id: 'stt',
        name: 'STT Studio',
        zh: '离线语音',
        version: '1.0.0',
        type: 'service',
        category: 'voice',
        description: 'Non-destructive CapsWriter-Offline supervisor with single-entry lifecycle, dictation history, hotword backups, and per-window profile rules.',
        icon: 'mic',
        accent: '#E8A849',
        platforms: ['windows', 'macos', 'linux'],
        permissions: ['storage', 'clipboard', 'toast', 'service_proxy', 'open_path'],
        entry: 'ui/index.html',
        service: { port: 16018, health_url: 'http://127.0.0.1:16018/api/health' },
        enabled: true,
        autostart: true,
        status: 'running',
        pid: 18420,
        memory_mb: 142.6,
        uptime_s: 4820,
        source: 'bundled',
        compatible: true,
        settings: {
          engine_dir: '',
          autostart_engine: true,
          hide_console: true,
          lan_access: false,
          window_rules_enabled: true,
        },
        settings_schema: [
          {
            key: 'engine_dir',
            label: 'Engine Dir / 引擎目录',
            type: 'text',
            default: '',
            description: 'Path to CapsWriter-Offline (auto-detected if left empty).',
          },
          {
            key: 'autostart_engine',
            label: 'Auto-launch Engine / 启用时自动启动引擎',
            type: 'toggle',
            default: true,
            description: 'Automatically start Server & Client when enabled.',
          },
          {
            key: 'hide_console',
            label: 'Hide Console / 隐藏控制台窗口',
            type: 'toggle',
            default: true,
          },
          {
            key: 'lan_access',
            label: 'LAN Access / 允许局域网访问',
            type: 'toggle',
            default: false,
          },
          {
            key: 'window_rules_enabled',
            label: 'Window Rules / 窗口场景规则',
            type: 'toggle',
            default: true,
          },
        ],
        dir: './plugins/stt',
      },
      {
        id: 'prism',
        name: 'PRISM',
        zh: '折光纪元',
        version: '1.0.0',
        type: 'ui',
        category: 'creative',
        description: 'Optional standalone optical showcase plugin — zero-dependency interactive visual instrument (disabled by default).',
        icon: 'prism',
        accent: '#E8A849',
        platforms: ['windows', 'macos', 'linux'],
        permissions: [],
        entry: 'ui/index.html',
        enabled: false,
        autostart: false,
        status: 'off',
        source: 'bundled',
        compatible: true,
        settings: {},
        settings_schema: [],
        dir: './plugins/prism',
      },
    ];

    const mockLogs = {
      stt: [
        { ts: '15:10:02', stream: 'host', text: 'Starting service plugin "stt" (PID 18420)' },
        { ts: '15:10:04', stream: 'stdout', text: '[supervisor] loopback control plane listening on http://127.0.0.1:16018' },
        { ts: '15:10:05', stream: 'stdout', text: '[supervisor] health check OK (200)' },
        { ts: '15:14:19', stream: 'stderr', text: '[preview] Simulated telemetry tick active (browser preview mode)' },
      ],
      envdoctor: [
        { ts: '15:12:41', stream: 'host', text: 'Plugin iframe mounted (ui/index.html)' },
      ],
      portradar: [
        { ts: '15:13:08', stream: 'host', text: 'Plugin iframe mounted (ui/index.html)' },
      ],
    };

    const find = (id) => mockPlugins.find((p) => p.id === id);

    return async function mockInvoke(cmd, args) {
      const a = args || {};
      switch (cmd) {
        case 'host_info':
          return Object.assign({}, mockInfo);
        case 'get_config':
          return JSON.parse(JSON.stringify(mockConfig));
        case 'save_config':
          Object.assign(mockConfig, a.patch || {});
          return JSON.parse(JSON.stringify(mockConfig));
        case 'list_plugins':
          return mockPlugins.map((p) => {
            const copy = Object.assign({}, p);
            if (p.type === 'service' && p.status === 'running') {
              copy.uptime_s = Math.floor((Date.now() - startTs) / 1000);
            }
            return copy;
          });
        case 'set_plugin_enabled': {
          const p = find(a.id);
          if (!p) throw new Error('Plugin not found: ' + a.id);
          p.enabled = Boolean(a.enabled);
          if (p.type === 'service') {
            p.status = p.enabled ? 'running' : 'off';
            p.pid = p.enabled ? 18420 + Math.floor(Math.random() * 500) : null;
            p.memory_mb = p.enabled ? 138.4 : null;
            p.uptime_s = p.enabled ? 1 : null;
          } else {
            p.status = p.enabled ? 'idle' : 'off';
          }
          mockLogs[p.id] = mockLogs[p.id] || [];
          mockLogs[p.id].push({
            ts: nowTime(),
            stream: 'host',
            text: p.enabled ? 'Enabled plugin "' + p.id + '"' : 'Disabled plugin "' + p.id + '" (process tree released)',
          });
          return Object.assign({}, p);
        }
        case 'set_plugin_autostart': {
          const p = find(a.id);
          if (!p) throw new Error('Plugin not found: ' + a.id);
          p.autostart = Boolean(a.autostart);
          return Object.assign({}, p);
        }
        case 'set_plugin_settings': {
          const p = find(a.id);
          if (!p) throw new Error('Plugin not found: ' + a.id);
          p.settings = Object.assign({}, p.settings, a.settings || {});
          return Object.assign({}, p);
        }
        case 'restart_plugin': {
          const p = find(a.id);
          if (!p) throw new Error('Plugin not found: ' + a.id);
          if (p.type === 'service') {
            p.status = 'running';
            p.pid = 19000 + Math.floor(Math.random() * 900);
            p.uptime_s = 1;
          }
          mockLogs[p.id] = mockLogs[p.id] || [];
          mockLogs[p.id].push({ ts: nowTime(), stream: 'host', text: 'Restarted plugin "' + p.id + '"' });
          return Object.assign({}, p);
        }
        case 'install_plugin': {
          const src = String(a.sourcePath || a.source_path || '').trim();
          if (!src) throw new Error('Source path is empty');
          const fakeId = 'demo_' + Math.random().toString(36).slice(2, 6);
          const created = {
            id: fakeId,
            name: src.split(/[\\/]/).filter(Boolean).pop() || fakeId,
            zh: '已导入模块',
            version: '1.0.0',
            type: 'ui',
            category: 'util',
            description: 'Preview installed plugin from ' + src,
            icon: 'box',
            accent: '#55D6BE',
            platforms: ['windows', 'macos', 'linux'],
            permissions: ['storage', 'toast'],
            entry: 'ui/index.html',
            enabled: true,
            autostart: false,
            status: 'idle',
            source: 'user',
            compatible: true,
            settings: {},
            settings_schema: [],
            dir: src,
          };
          mockPlugins.push(created);
          return Object.assign({}, created);
        }
        case 'uninstall_plugin': {
          const idx = mockPlugins.findIndex((p) => p.id === a.id);
          if (idx >= 0) mockPlugins.splice(idx, 1);
          delete mockLogs[a.id];
          return true;
        }
        case 'get_plugin_logs': {
          const list = mockLogs[a.id] || [];
          const limit = Number(a.limit) || 300;
          return list.slice(-limit);
        }
        case 'clear_plugin_logs':
          mockLogs[a.id] = [];
          return null;
        case 'pick_folder':
          return '~/Downloads/my-forge-plugin';
        case 'pick_plugin_package':
          return '~/Downloads/sample-plugin.zip';
        case 'open_path':
          return null;
        case 'get_stt_host_defaults':
          return { suggested_engine_dir: mockInfo.platform === 'windows' ? 'D:/CapsWriter-Offline' : '~/CapsWriter-Offline' };
        case 'bridge_call':
          return { ok: true, preview: true, action: a.action };
        case 'quit_app':
          return null;
        default:
          throw new Error('Unknown preview IPC command: ' + cmd);
      }
    };
  }

  const invoke = IS_PREVIEW ? createMockBackend() : TAURI_INVOKE;

  // ---------- Application State ----------
  const state = {
    hostInfo: {
      version: '0.1.0',
      platform: IS_MAC ? 'macos' : /win/i.test(navigator.platform) ? 'windows' : 'linux',
      arch: '---',
      config_path: '~/.forge/config.json',
      data_root: '~/.forge/data',
      plugins_dir: '~/.forge/plugins',
      bundled_plugins_dir: './plugins',
    },
    config: {
      proxy_url: 'http://127.0.0.1:7897',
      launch_minimized: false,
      theme: 'dark',
    },
    plugins: [],
    view: 'dashboard', // 'dashboard' | 'plugins' | 'plugin' | 'logs' | 'settings'
    activePluginId: null,
    dashFilter: 'all',
    dashSearch: '',
    logPluginFilter: 'all',
    logStreamFilter: 'all',
    logAutoScroll: true,
    logsBuffer: [],
    drawerPluginId: null,
    uninstallPluginId: null,
    menuPluginId: null,
    paletteOpen: false,
    paletteIndex: 0,
    paletteItems: [],
    busyIds: new Set(),
    toastMap: new Map(),
    pollTimer: null,
    logsPollTimer: null,
  };

  // Mounted plugin iframe registry (strict event.source capability check!)
  const iframeByPlugin = new Map(); // pluginId -> { iframe, url, loaded, errored }
  const pluginByWindow = new WeakMap(); // WindowProxy -> pluginId

  // ---------- Helpers ----------
  function $(id) {
    return document.getElementById(id);
  }

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeAccent(color) {
    const c = String(color || '').trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(c)) return c;
    const named = {
      amber: '#E8A849',
      cyan: '#55D6BE',
      coral: '#E86F51',
      ice: '#9AC8F5',
    };
    return named[c] || '#55D6BE';
  }

  function normalizePlugin(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const m = raw.manifest && typeof raw.manifest === 'object' ? raw.manifest : raw;
    const id = m.id || raw.id;
    if (!id) return null;
    const type = String(m.type || m.plugin_type || raw.type || 'ui').toLowerCase();
    const compatible = raw.compatible !== undefined ? Boolean(raw.compatible) : true;
    const enabled = Boolean(raw.enabled);
    let status = String(raw.status || (enabled ? (type === 'service' ? 'starting' : 'idle') : 'off')).toLowerCase();
    if (!compatible) status = 'incompatible';
    const service = m.service || raw.service || null;
    const port =
      raw.port ||
      (service && service.port) ||
      (service && service.health_url ? parsePort(service.health_url) : null);

    return {
      id: String(id),
      name: String(m.name || id),
      zh: String(m.zh || ''),
      version: String(m.version || '0.0.0'),
      type,
      category: String(m.category || 'util'),
      description: String(m.description || ''),
      icon: String(m.icon || 'box'),
      accent: safeAccent(m.accent),
      platforms: Array.isArray(m.platforms) ? m.platforms : ['windows', 'macos', 'linux'],
      permissions: Array.isArray(m.permissions) ? m.permissions : [],
      entry: m.entry ? String(m.entry) : '',
      service,
      port,
      settings_schema: Array.isArray(m.settings_schema) ? m.settings_schema : [],
      enabled,
      autostart: Boolean(raw.autostart),
      status,
      pid: raw.pid ?? null,
      memory_mb: raw.memory_mb ?? null,
      uptime_s: raw.uptime_s ?? null,
      error: raw.error ? String(raw.error) : '',
      source: String(raw.source || 'bundled'),
      compatible,
      settings: raw.settings && typeof raw.settings === 'object' ? Object.assign({}, raw.settings) : {},
      dir: String(raw.dir || ''),
    };
  }

  function parsePort(urlStr) {
    try {
      const u = new URL(String(urlStr));
      return u.port ? Number(u.port) : null;
    } catch (_e) {
      return null;
    }
  }

  function getPlugin(id) {
    return state.plugins.find((p) => p.id === id) || null;
  }

  function pluginProtocolUrl(plugin) {
    const entry = (plugin.entry || 'ui/index.html').replace(/^\/+/, '');
    const plat = (state.hostInfo.platform || '').toLowerCase();
    if (plat === 'windows') {
      return 'http://forge-plugin.localhost/' + encodeURIComponent(plugin.id) + '/' + entry;
    }
    return 'forge-plugin://localhost/' + encodeURIComponent(plugin.id) + '/' + entry;
  }

  function shortPlatform(p) {
    const s = String(p || '').toLowerCase();
    if (s.includes('win')) return 'WIN';
    if (s.includes('mac') || s.includes('darwin')) return 'MAC';
    return 'LNX';
  }

  function statusMeta(plugin) {
    if (!plugin.compatible) return { cls: 'is-na', label: 'N/A', text: '当前系统不支持' };
    switch (plugin.status) {
      case 'running':
      case 'run':
      case 'healthy':
        return { cls: 'is-run', label: 'RUN', text: '运行中' };
      case 'starting':
      case 'restarting':
        return { cls: 'is-starting', label: 'BOOT', text: '启动中' };
      case 'error':
      case 'err':
      case 'crashed':
      case 'failed':
        return { cls: 'is-err', label: 'ERR', text: '异常' };
      case 'idle':
      case 'ready':
        return plugin.enabled
          ? { cls: 'is-idle', label: 'IDLE', text: '已就绪' }
          : { cls: 'is-off', label: 'OFF', text: '已停用' };
      case 'off':
      case 'stopped':
      default:
        return { cls: 'is-off', label: 'OFF', text: '已停用' };
    }
  }

  function formatUptime(sec) {
    if (sec === null || sec === undefined || isNaN(sec) || sec < 0) return '—';
    const s = Math.floor(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? h + ':' + pad(m) + ':' + pad(rem) : pad(m) + ':' + pad(rem);
  }

  function formatMem(mb) {
    if (mb === null || mb === undefined || isNaN(mb)) return '—';
    const v = Number(mb);
    return v >= 1024 ? (v / 1024).toFixed(2) + ' GB' : v.toFixed(1) + ' MB';
  }

  function formatLogTs(ts) {
    if (!ts) return '--:--:--';
    const str = String(ts);
    const m = str.match(/(\d{2}:\d{2}:\d{2})/);
    if (m) return m[1];
    return str.slice(-8);
  }

  async function copyText(text) {
    const str = String(text ?? '');
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(str);
        return;
      } catch (_err) {
        // Fallback below for WebView contexts without direct clipboard permission
      }
    }
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('剪贴板写入失败');
  }

  // ---------- Toast Stack (Coalescing) ----------
  function toast(message, accent) {
    const text = String(message ?? '').trim();
    if (!text) return;
    const tone = safeAccent(accent || 'amber');
    const key = tone + '|' + text;
    const stack = $('toast-stack');

    const existing = state.toastMap.get(key);
    if (existing) {
      existing.count += 1;
      existing.countEl.textContent = '×' + existing.count;
      existing.countEl.hidden = false;
      clearTimeout(existing.timer);
      existing.timer = setTimeout(() => dismissToast(key), 3000);
      return;
    }

    const el = document.createElement('div');
    el.className = 'toast';
    el.style.setProperty('--toast-accent', tone);
    const textEl = document.createElement('span');
    textEl.className = 'toast-text';
    textEl.textContent = text;
    const countEl = document.createElement('span');
    countEl.className = 'toast-count mono';
    countEl.hidden = true;
    el.appendChild(textEl);
    el.appendChild(countEl);
    stack.appendChild(el);

    const record = {
      el,
      countEl,
      count: 1,
      timer: setTimeout(() => dismissToast(key), 3200),
    };
    el.addEventListener('mouseenter', () => clearTimeout(record.timer));
    el.addEventListener('mouseleave', () => {
      record.timer = setTimeout(() => dismissToast(key), 1800);
    });
    state.toastMap.set(key, record);
  }

  function dismissToast(key) {
    const record = state.toastMap.get(key);
    if (!record) return;
    state.toastMap.delete(key);
    clearTimeout(record.timer);
    record.el.classList.add('is-leaving');
    setTimeout(() => record.el.remove(), 240);
  }

  // ---------- Sandbox Iframe Lifecycle & postMessage Bridge Router ----------
  function pushPluginEvent(pluginId, eventName, payload) {
    const rec = iframeByPlugin.get(pluginId);
    if (!rec || !rec.iframe || !rec.iframe.contentWindow) return;
    try {
      rec.iframe.contentWindow.postMessage(
        {
          type: 'forge:event',
          event: eventName,
          payload,
        },
        '*'
      );
    } catch (_err) {
      // Ignore detached frame errors
    }
  }

  function buildPreviewPluginHtml(plugin) {
    const perms = plugin.permissions.length ? plugin.permissions.join(', ') : 'none';
    const sm = statusMeta(plugin);
    const accent = safeAccent(plugin.accent);
    return (
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>' +
      '*{box-sizing:border-box}html,body{margin:0;height:100%;background:#07090D;color:#F2EFE9;' +
      'font-family:system-ui,-apple-system,"Segoe UI",sans-serif;display:grid;place-items:center;padding:24px}' +
      '.box{max-width:460px;width:100%;padding:28px;border-radius:14px;background:rgba(18,23,32,0.86);' +
      'border:1px solid rgba(242,239,233,0.12);border-top:2px solid ' + accent + ';' +
      'box-shadow:0 20px 50px rgba(0,0,0,0.45)}' +
      '.tag{font-family:ui-monospace,monospace;font-size:10px;letter-spacing:.18em;color:' + accent + ';margin-bottom:8px}' +
      'h1{margin:0 0 4px;font-size:22px}.zh{color:rgba(242,239,233,.56);font-size:13px;margin-bottom:14px}' +
      'p{margin:0 0 16px;font-size:12.5px;color:rgba(242,239,233,.7);line-height:1.6}' +
      '.kv{display:grid;grid-template-columns:92px 1fr;gap:6px 12px;font-family:ui-monospace,monospace;font-size:11px;' +
      'padding:12px;border-radius:8px;background:rgba(5,7,11,.7);border:1px solid rgba(242,239,233,.07)}' +
      '.k{color:rgba(242,239,233,.4)}' +
      '.btns{margin-top:16px;display:flex;gap:8px}' +
      'button{border:1px solid rgba(242,239,233,.16);background:rgba(242,239,233,.07);color:#F2EFE9;' +
      'padding:7px 12px;border-radius:6px;font-size:12px;cursor:pointer}' +
      'button:hover{border-color:' + accent + '}' +
      '</style></head><body><div class="box">' +
      '<div class="tag">BROWSER PREVIEW · SANDBOXED VIEWPORT</div>' +
      '<h1>' + esc(plugin.name) + '</h1>' +
      '<div class="zh">' + esc(plugin.zh) + ' · v' + esc(plugin.version) + '</div>' +
      '<p>' + esc(plugin.description) + '</p>' +
      '<div class="kv">' +
      '<span class="k">PROTOCOL</span><span>' + esc(pluginProtocolUrl(plugin)) + '</span>' +
      '<span class="k">STATUS</span><span>' + esc(sm.label) + '</span>' +
      '<span class="k">PERMISSIONS</span><span>' + esc(perms) + '</span>' +
      '</div>' +
      '<div class="btns"><span style="font-size:11px;color:rgba(242,239,233,.45)">在 Tauri 原生桌面壳中此处加载真实插件页面。</span></div>' +
      '</div></body></html>'
    );
  }

  function ensurePluginIframe(plugin, forceReload) {
    if (!plugin || !plugin.enabled || !plugin.compatible || !plugin.entry) return null;
    const container = $('plugin-frames');
    const targetUrl = pluginProtocolUrl(plugin);
    let rec = iframeByPlugin.get(plugin.id);

    if (rec && !forceReload && rec.url === targetUrl) {
      return rec;
    }

    if (rec) {
      unmountPluginIframe(plugin.id);
    }

    const iframe = document.createElement('iframe');
    iframe.className = 'plugin-iframe';
    iframe.setAttribute(
      'sandbox',
      'allow-scripts allow-same-origin allow-forms allow-downloads allow-popups'
    );
    iframe.setAttribute('data-plugin-id', plugin.id);
    iframe.setAttribute('title', plugin.name + ' — ' + plugin.zh);

    rec = { iframe, url: targetUrl, loaded: false, errored: false };
    iframeByPlugin.set(plugin.id, rec);

    const loadingBar = $('plugin-loading-bar');
    if (state.view === 'plugin' && state.activePluginId === plugin.id) {
      loadingBar.hidden = false;
    }

    iframe.addEventListener('load', () => {
      rec.loaded = true;
      if (iframe.contentWindow) {
        pluginByWindow.set(iframe.contentWindow, plugin.id);
      }
      if (state.view === 'plugin' && state.activePluginId === plugin.id) {
        loadingBar.hidden = true;
      }
    });

    iframe.addEventListener('error', () => {
      rec.errored = true;
      if (state.view === 'plugin' && state.activePluginId === plugin.id) {
        loadingBar.hidden = true;
        renderPluginViewport();
      }
    });

    if (IS_PREVIEW) {
      iframe.srcdoc = buildPreviewPluginHtml(plugin);
    } else {
      iframe.src = targetUrl;
    }

    container.appendChild(iframe);
    if (iframe.contentWindow) {
      pluginByWindow.set(iframe.contentWindow, plugin.id);
    }
    return rec;
  }

  function unmountPluginIframe(pluginId) {
    const rec = iframeByPlugin.get(pluginId);
    if (!rec) return;
    try {
      if (rec.iframe.contentWindow) {
        pluginByWindow.delete(rec.iframe.contentWindow);
      }
      rec.iframe.src = 'about:blank';
      rec.iframe.remove();
    } catch (_err) {
      // Ignore cleanup errors
    }
    iframeByPlugin.delete(pluginId);
  }

  function replyRpc(source, origin, id, ok, result, error) {
    if (!source) return;
    const targetOrigin = origin && origin !== 'null' ? origin : '*';
    try {
      source.postMessage(
        {
          type: 'forge:rpc-reply',
          id,
          ok: Boolean(ok),
          result: ok ? result : undefined,
          error: ok ? undefined : String(error || 'RPC error'),
        },
        targetOrigin
      );
    } catch (_err) {
      try {
        source.postMessage(
          {
            type: 'forge:rpc-reply',
            id,
            ok: Boolean(ok),
            result: ok ? result : undefined,
            error: ok ? undefined : String(error || 'RPC error'),
          },
          '*'
        );
      } catch (_ignored) {
        // Detached
      }
    }
  }

  function isOriginAllowed(origin) {
    if (!origin || origin === 'null') return true;
    if (origin.startsWith('http://forge-plugin.localhost')) return true;
    if (origin.startsWith('forge-plugin://localhost')) return true;
    if (IS_PREVIEW && origin === window.location.origin) return true;
    return false;
  }

  function requiredPermissionForAction(action) {
    const a = String(action || '');
    if (a === 'env.fix_crlf') return ['fs_fix'];
    if (a.startsWith('env.')) return ['env_doctor'];
    if (a.startsWith('ports.')) return ['port_radar'];
    if (a.startsWith('mnemon.')) return ['mnemon_read'];
    if (a.startsWith('service.')) return ['service_proxy'];
    if (a.startsWith('storage.')) return ['storage'];
    if (a === 'open_path') return ['open_path'];
    return null;
  }

  function hasAnyPerm(plugin, list) {
    if (!list || !list.length) return true;
    return list.some((perm) => plugin.permissions.includes(perm));
  }

  // Fallback local storage ONLY for browser preview mode
  function previewKv(pluginId, op, key, val, fallback) {
    const prefix = 'forge:kv:' + pluginId + ':';
    if (op === 'get') {
      const raw = localStorage.getItem(prefix + key);
      if (raw === null) return fallback === undefined ? null : fallback;
      try {
        return JSON.parse(raw);
      } catch (_e) {
        return fallback === undefined ? null : fallback;
      }
    }
    if (op === 'set') {
      localStorage.setItem(prefix + key, JSON.stringify(val));
      return null;
    }
    if (op === 'remove') {
      localStorage.removeItem(prefix + key);
      return null;
    }
    return null;
  }

  async function handlePluginRpc(event) {
    const data = event.data;
    if (!data || typeof data !== 'object' || data.type !== 'forge:rpc') return;
    if (!event.source || typeof data.id !== 'string' || typeof data.method !== 'string') return;

    // 1. Strict WindowProxy identity check against mounted iframes
    const pluginId = pluginByWindow.get(event.source);
    if (!pluginId) {
      return; // Unknown source: silently ignore
    }

    // 2. Origin defense-in-depth check
    if (!isOriginAllowed(event.origin)) {
      replyRpc(event.source, event.origin, data.id, false, null, 'Disallowed plugin origin: ' + event.origin);
      return;
    }

    const plugin = getPlugin(pluginId);
    if (!plugin || !plugin.enabled) {
      replyRpc(event.source, event.origin, data.id, false, null, 'Plugin is disabled or uninstalled');
      return;
    }

    const method = data.method;
    const params = data.params && typeof data.params === 'object' ? data.params : {};

    try {
      let result;
      switch (method) {
        case 'ready':
          result = {
            pluginId: plugin.id,
            version: plugin.version,
            platform: state.hostInfo.platform,
            settings: Object.assign({}, plugin.settings),
            permissions: plugin.permissions.slice(),
            serviceStatus: plugin.status,
            servicePort: plugin.port ?? null,
          };
          break;

        case 'storage.get':
          if (!plugin.permissions.includes('storage')) {
            throw new Error('Permission denied: "storage" not declared in manifest');
          }
          if (IS_PREVIEW) {
            result = previewKv(plugin.id, 'get', String(params.key ?? ''), null, params.fallback);
          } else {
            result = await invoke('bridge_call', {
              pluginId: plugin.id,
              action: 'storage.get',
              params: { key: String(params.key ?? ''), fallback: params.fallback ?? null },
            });
          }
          break;

        case 'storage.set':
          if (!plugin.permissions.includes('storage')) {
            throw new Error('Permission denied: "storage" not declared in manifest');
          }
          if (IS_PREVIEW) {
            result = previewKv(plugin.id, 'set', String(params.key ?? ''), params.value);
          } else {
            result = await invoke('bridge_call', {
              pluginId: plugin.id,
              action: 'storage.set',
              params: { key: String(params.key ?? ''), value: params.value },
            });
          }
          break;

        case 'storage.remove':
          if (!plugin.permissions.includes('storage')) {
            throw new Error('Permission denied: "storage" not declared in manifest');
          }
          if (IS_PREVIEW) {
            result = previewKv(plugin.id, 'remove', String(params.key ?? ''));
          } else {
            result = await invoke('bridge_call', {
              pluginId: plugin.id,
              action: 'storage.remove',
              params: { key: String(params.key ?? '') },
            });
          }
          break;

        case 'clipboard.write':
          if (!plugin.permissions.includes('clipboard')) {
            throw new Error('Permission denied: "clipboard" not declared in manifest');
          }
          await copyText(String(params.text ?? ''));
          result = null;
          break;

        case 'toast':
          if (!plugin.permissions.includes('toast')) {
            throw new Error('Permission denied: "toast" not declared in manifest');
          }
          toast(String(params.text ?? ''), params.accent || 'amber');
          result = null;
          break;

        case 'notify':
          if (!plugin.permissions.includes('notify')) {
            throw new Error('Permission denied: "notify" not declared in manifest');
          }
          if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            new Notification(String(params.title || plugin.name), { body: String(params.body || '') });
          } else {
            toast((params.title ? params.title + ' — ' : '') + String(params.body || ''), 'ice');
          }
          result = null;
          break;

        case 'openPath': {
          if (!plugin.permissions.includes('open_path')) {
            throw new Error('Permission denied: "open_path" not declared in manifest');
          }
          const target = String(params.target || '').trim();
          if (!target) throw new Error('Empty path/URL');
          await invoke('open_path', { target });
          result = null;
          break;
        }

        case 'settings.get': {
          const key = String(params.key ?? '');
          result = key ? plugin.settings[key] : Object.assign({}, plugin.settings);
          break;
        }

        case 'settings.set': {
          const key = String(params.key ?? '');
          if (!key) throw new Error('Setting key is required');
          const patch = Object.assign({}, plugin.settings, { [key]: params.value });
          const updated = normalizePlugin(
            await invoke('set_plugin_settings', { id: plugin.id, settings: patch })
          );
          if (updated) {
            replacePlugin(updated);
            pushPluginEvent(plugin.id, 'settings', updated.settings);
            result = updated.settings;
          } else {
            result = patch;
          }
          break;
        }

        case 'call': {
          const action = String(params.action || '').trim();
          if (!action) throw new Error('Missing RPC action');
          const reqPerms = requiredPermissionForAction(action);
          if (reqPerms && !hasAnyPerm(plugin, reqPerms)) {
            throw new Error(
              'Permission denied: "' + action + '" requires ' + reqPerms.join(' or ')
            );
          }
          result = await invoke('bridge_call', {
            pluginId: plugin.id,
            action,
            params: params.params && typeof params.params === 'object' ? params.params : {},
          });
          break;
        }

        default:
          throw new Error('Unknown bridge RPC method: ' + method);
      }

      replyRpc(event.source, event.origin, data.id, true, result, null);
    } catch (err) {
      replyRpc(
        event.source,
        event.origin,
        data.id,
        false,
        null,
        err && err.message ? err.message : String(err)
      );
    }
  }

  window.addEventListener('message', handlePluginRpc);

  // ---------- Data Sync ----------
  function replacePlugin(updated) {
    const idx = state.plugins.findIndex((p) => p.id === updated.id);
    const prev = idx >= 0 ? state.plugins[idx] : null;
    if (idx >= 0) state.plugins[idx] = updated;
    else state.plugins.push(updated);

    if (prev && prev.status !== updated.status) {
      pushPluginEvent(updated.id, 'status', {
        status: updated.status,
        serviceStatus: updated.status,
        port: updated.port ?? null,
        pid: updated.pid ?? null,
      });
    }
    if (!updated.enabled || !updated.compatible) {
      unmountPluginIframe(updated.id);
    }
  }

  async function refreshPlugins(silent) {
    try {
      const list = await invoke('list_plugins');
      const next = (Array.isArray(list) ? list : [])
        .map(normalizePlugin)
        .filter(Boolean);

      const prevMap = new Map(state.plugins.map((p) => [p.id, p]));
      state.plugins = next;

      // Clean up iframes for removed/disabled plugins & push status updates
      const validIds = new Set();
      next.forEach((p) => {
        if (p.enabled && p.compatible) validIds.add(p.id);
        const prev = prevMap.get(p.id);
        if (prev && prev.status !== p.status) {
          pushPluginEvent(p.id, 'status', {
            status: p.status,
            serviceStatus: p.status,
            port: p.port ?? null,
            pid: p.pid ?? null,
          });
        }
      });
      Array.from(iframeByPlugin.keys()).forEach((pid) => {
        if (!validIds.has(pid)) unmountPluginIframe(pid);
      });

      renderAll();
    } catch (err) {
      if (!silent) toast('刷新插件失败: ' + (err.message || err), 'coral');
    }
  }

  async function loadHostAndConfig() {
    try {
      const info = await invoke('host_info');
      if (info && typeof info === 'object') {
        state.hostInfo = Object.assign({}, state.hostInfo, info);
      }
    } catch (_err) {
      // Keep fallback
    }
    try {
      const cfg = await invoke('get_config');
      if (cfg && typeof cfg === 'object') {
        state.config = Object.assign({}, state.config, cfg);
      }
    } catch (_err) {
      // Keep fallback
    }
    renderHostChrome();
    renderSettingsView();
  }

  // ---------- Rendering ----------
  function renderAll() {
    renderHostChrome();
    renderSidebarEnabled();
    renderDashboard();
    renderPluginsTable();
    if (state.view === 'plugin') renderPluginViewport();
    if (state.view === 'logs') renderLogPluginFilters();
  }

  function renderHostChrome() {
    const platShort = shortPlatform(state.hostInfo.platform);
    const runningSvcs = state.plugins.filter(
      (p) => p.type === 'service' && (p.status === 'running' || p.status === 'starting')
    ).length;
    const hasErr = state.plugins.some((p) => p.status === 'error' || p.status === 'crashed');

    $('brand-version').textContent = 'v' + (state.hostInfo.version || '0.1.0');
    $('nav-plugins-count').textContent = String(state.plugins.length);
    $('nav-logs-err-dot').hidden = !hasErr;
    $('host-os-label').textContent = platShort;
    $('host-svc-label').textContent = runningSvcs + ' SVC';
    $('footer-arch').textContent = state.hostInfo.arch || '---';
    $('preview-badge').hidden = !IS_PREVIEW;

    const kbdText = IS_MAC ? '⌘K' : 'Ctrl+K';
    $('palette-kbd').textContent = kbdText;
    $('footer-kbd-hint').textContent = kbdText + ' 命令';

    const led = $('host-led');
    led.className = 'status-led ' + (hasErr ? 'is-coral' : runningSvcs > 0 ? 'is-cyan' : 'is-amber');

    // Update sidebar active state
    document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.view === state.view);
    });
  }

  function renderSidebarEnabled() {
    const container = $('sidebar-enabled-list');
    const enabled = state.plugins.filter((p) => p.enabled && p.compatible);
    $('nav-enabled-label').textContent = enabled.length + ' ON';

    if (!enabled.length) {
      container.innerHTML =
        '<div class="enabled-empty">暂无已启用工具<br>在总控台拨动开关即可启用</div>';
      return;
    }

    container.innerHTML = enabled
      .map((p) => {
        const sm = statusMeta(p);
        const active = state.view === 'plugin' && state.activePluginId === p.id;
        return (
          '<button type="button" class="nav-item enabled-item' +
          (active ? ' is-active' : '') +
          '" style="--item-accent:' +
          esc(p.accent) +
          '" data-open-plugin="' +
          esc(p.id) +
          '" title="' +
          esc(p.name + (p.zh ? ' · ' + p.zh : '')) +
          '">' +
          '<span class="enabled-icon">' +
          iconSvg(p.icon, 14) +
          '</span>' +
          '<span class="enabled-text">' +
          '<span class="enabled-name">' +
          esc(p.name) +
          '</span>' +
          '<span class="enabled-zh">' +
          esc(p.zh || p.id) +
          '</span>' +
          '</span>' +
          '<span class="status-led ' +
          sm.cls +
          '" title="' +
          esc(sm.text) +
          '"></span>' +
          '</button>'
        );
      })
      .join('');
  }

  function filteredDashboardPlugins() {
    const q = state.dashSearch.trim().toLowerCase();
    return state.plugins.filter((p) => {
      if (state.dashFilter === 'ui' && p.type !== 'ui') return false;
      if (state.dashFilter === 'service' && p.type !== 'service') return false;
      if (state.dashFilter === 'enabled' && !p.enabled) return false;
      if (state.dashFilter === 'disabled' && p.enabled) return false;
      if (q) {
        const hay = [p.id, p.name, p.zh, p.description, p.category, p.permissions.join(' ')]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderDashboard() {
    const total = state.plugins.length;
    const enabledCount = state.plugins.filter((p) => p.enabled).length;
    const runSvc = state.plugins.filter(
      (p) => p.type === 'service' && p.status === 'running'
    ).length;

    $('stat-enabled').innerHTML =
      String(enabledCount).padStart(2, '0') +
      '<span class="telemetry-sub">/' +
      String(total).padStart(2, '0') +
      '</span>';
    const svcEl = $('stat-services');
    svcEl.innerHTML =
      String(runSvc).padStart(2, '0') + '<span class="telemetry-unit">RUN</span>';
    svcEl.classList.toggle('has-run', runSvc > 0);
    $('stat-installed').innerHTML =
      String(total).padStart(2, '0') + '<span class="telemetry-unit">PKG</span>';
    $('stat-platform').textContent =
      shortPlatform(state.hostInfo.platform) +
      ' ' +
      String(state.hostInfo.arch || '').replace('x86_64', 'x64').replace('aarch64', 'arm64');

    const list = filteredDashboardPlugins();
    const grid = $('plugin-grid');

    const cardsHtml = list
      .map((p) => {
        const sm = statusMeta(p);
        const busy = state.busyIds.has(p.id);
        const disabledCls = !p.enabled || !p.compatible ? ' is-disabled' : '';
        const errCls = p.status === 'error' || p.status === 'crashed' ? ' is-error' : '';

        let serviceBar = '';
        if (p.type === 'service') {
          if (p.status === 'running') {
            serviceBar =
              '<div class="service-strip is-running mono tabular">' +
              '<span class="svc-kv">PID <strong>' + esc(p.pid ?? '—') + '</strong></span>' +
              '<span class="svc-sep">·</span>' +
              '<span class="svc-kv">RAM <strong>' + esc(formatMem(p.memory_mb)) + '</strong></span>' +
              '<span class="svc-sep">·</span>' +
              '<span class="svc-kv">UP <strong>' + esc(formatUptime(p.uptime_s)) + '</strong></span>' +
              (p.port ? '<span class="svc-sep">·</span><span class="svc-kv">:' + esc(p.port) + '</span>' : '') +
              '</div>';
          } else if (p.status === 'error' || p.status === 'crashed') {
            serviceBar =
              '<div class="service-strip is-error mono">' +
              '<span class="svc-err-text" title="' + esc(p.error) + '">' +
              esc(p.error || '进程异常退出 — 请查看运行日志') +
              '</span></div>';
          } else if (p.status === 'starting') {
            serviceBar =
              '<div class="service-strip mono">正在拉起后台服务进程…</div>';
          } else {
            serviceBar =
              '<div class="service-strip mono">已停止 · 进程树与端口已释放</div>';
          }
        }

        const perms = p.permissions.slice(0, 4).map(
          (pm) => '<span class="perm-chip mono">' + esc(pm) + '</span>'
        );
        if (p.permissions.length > 4) {
          perms.push('<span class="perm-chip mono">+' + (p.permissions.length - 4) + '</span>');
        }
        if (p.source === 'user') {
          perms.unshift('<span class="source-chip mono">USER</span>');
        }

        const canOpen = p.compatible && p.enabled && Boolean(p.entry);
        const openLabel = p.enabled ? '打开' : '启用并打开';

        return (
          '<article class="plugin-card' +
          disabledCls +
          errCls +
          '" style="--card-accent:' +
          esc(p.accent) +
          ';--switch-accent:' +
          esc(p.accent) +
          '" data-plugin-card="' +
          esc(p.id) +
          '">' +
          '<div class="card-body">' +
          '<div class="card-top">' +
          '<div class="card-identity">' +
          '<div class="card-icon-wrap">' + iconSvg(p.icon, 19) + '</div>' +
          '<div class="card-title-block">' +
          '<div class="card-name-row">' +
          '<span class="card-name">' + esc(p.name) + '</span>' +
          '<span class="card-version mono">v' + esc(p.version) + '</span>' +
          '</div>' +
          '<div class="card-zh">' + esc(p.zh || p.id) + '</div>' +
          '</div>' +
          '</div>' +
          '<div class="card-badges">' +
          '<span class="type-chip mono ' + (p.type === 'service' ? 'is-service' : 'is-ui') + '">' +
          (p.type === 'service' ? 'SERVICE' : 'UI') +
          '</span>' +
          '<span class="status-badge ' + sm.cls + '" title="' + esc(sm.text) + '">' +
          '<span class="status-led ' + sm.cls + '"></span>' +
          '<span class="mono">' + sm.label + '</span>' +
          '</span>' +
          '</div>' +
          '</div>' +
          '<p class="card-desc">' + esc(p.description || '模块化 FORGE 插件。') + '</p>' +
          (perms.length ? '<div class="card-perms">' + perms.join('') + '</div>' : '') +
          serviceBar +
          '</div>' +
          '<div class="card-footer">' +
          '<div class="card-switches">' +
          '<label class="braun-switch" title="' + (p.enabled ? '停用插件' : '启用插件') + '">' +
          '<input type="checkbox" data-toggle-enable="' + esc(p.id) + '"' +
          (p.enabled ? ' checked' : '') +
          (!p.compatible || busy ? ' disabled' : '') +
          ' />' +
          '<span class="braun-track"><span class="braun-knob"></span></span>' +
          '</label>' +
          '<label class="auto-toggle' +
          (p.autostart ? ' is-on' : '') +
          (!p.compatible || busy ? ' is-disabled' : '') +
          '" title="随 FORGE 启动自动开启">' +
          '<input type="checkbox" data-toggle-auto="' + esc(p.id) + '"' +
          (p.autostart ? ' checked' : '') +
          (!p.compatible || busy ? ' disabled' : '') +
          ' />' +
          '<span class="auto-dot"></span>' +
          '<span>自启</span>' +
          '</label>' +
          '</div>' +
          '<div class="card-actions">' +
          '<button type="button" class="card-open-btn" data-card-open="' + esc(p.id) + '"' +
          (!p.compatible || (!p.entry && p.type !== 'service') || busy ? ' disabled' : '') +
          '>' +
          '<span>' + (p.entry ? openLabel : '日志') + '</span>' +
          (canOpen ? iconSvg('arrowUpRight', 12) : '') +
          '</button>' +
          '<button type="button" class="icon-btn" data-card-menu="' + esc(p.id) + '" title="更多操作" aria-label="更多操作">' +
          iconSvg('more', 15) +
          '</button>' +
          '</div>' +
          '</div>' +
          '</article>'
        );
      })
      .join('');

    const dropCard =
      '<button type="button" class="install-card" id="btn-grid-install">' +
      '<span class="install-card-icon">' + iconSvg('plus', 19) + '</span>' +
      '<span class="install-card-title">安装插件包</span>' +
      '<span class="install-card-hint mono">拖入文件夹 / .ZIP · 点击选择</span>' +
      '</button>';

    grid.innerHTML = cardsHtml + dropCard;
    const addBtn = $('btn-grid-install');
    if (addBtn) addBtn.addEventListener('click', () => openInstallModal());
  }

  function renderPluginsTable() {
    const tbody = $('plugins-table-body');
    const currentPlat = String(state.hostInfo.platform || '').toLowerCase();

    if (!state.plugins.length) {
      tbody.innerHTML =
        '<tr><td colspan="9" style="text-align:center;color:var(--ink-muted);padding:40px">未发现任何插件，点击右上角安装。</td></tr>';
      return;
    }

    tbody.innerHTML = state.plugins
      .map((p) => {
        const sm = statusMeta(p);
        const busy = state.busyIds.has(p.id);
        const platChips = p.platforms
          .map((pl) => {
            const match = String(pl).toLowerCase() === currentPlat;
            return (
              '<span class="plat-chip mono' +
              (match ? ' is-current' : '') +
              '">' +
              shortPlatform(pl) +
              '</span>'
            );
          })
          .join('');
        return (
          '<tr style="--card-accent:' + esc(p.accent) + ';--switch-accent:' + esc(p.accent) + '">' +
          '<td><div class="tbl-module">' +
          '<span class="tbl-icon">' + iconSvg(p.icon, 15) + '</span>' +
          '<div><div class="tbl-name">' + esc(p.name) +
          (p.zh ? ' <span style="color:var(--ink-muted);font-weight:400;font-size:11.5px">' + esc(p.zh) + '</span>' : '') +
          '</div><div class="tbl-sub mono">' + esc(p.id) + '</div></div>' +
          '</div></td>' +
          '<td><span class="type-chip mono ' + (p.type === 'service' ? 'is-service' : 'is-ui') + '">' +
          (p.type === 'service' ? 'SERVICE' : 'UI') +
          '</span></td>' +
          '<td class="mono" style="color:var(--ink-dim)">v' + esc(p.version) + '</td>' +
          '<td>' + (p.source === 'user' ? '<span class="source-chip mono">USER</span>' : '<span class="perm-chip mono">BUNDLED</span>') + '</td>' +
          '<td><div class="plat-chips">' + platChips + '</div></td>' +
          '<td><span class="status-badge ' + sm.cls + '"><span class="status-led ' + sm.cls + '"></span><span class="mono">' + sm.label + '</span></span></td>' +
          '<td><label class="braun-switch"><input type="checkbox" data-toggle-enable="' + esc(p.id) + '"' +
          (p.enabled ? ' checked' : '') + (!p.compatible || busy ? ' disabled' : '') +
          ' /><span class="braun-track"><span class="braun-knob"></span></span></label></td>' +
          '<td><label class="auto-toggle' + (p.autostart ? ' is-on' : '') + (!p.compatible || busy ? ' is-disabled' : '') + '">' +
          '<input type="checkbox" data-toggle-auto="' + esc(p.id) + '"' + (p.autostart ? ' checked' : '') +
          (!p.compatible || busy ? ' disabled' : '') + ' /><span class="auto-dot"></span><span>自启</span></label></td>' +
          '<td class="col-actions"><div class="row-actions">' +
          '<button type="button" class="btn btn-ghost btn-sm" data-tbl-open="' + esc(p.id) + '"' +
          (!p.compatible || !p.entry ? ' disabled' : '') + '>打开</button>' +
          '<button type="button" class="icon-btn" data-tbl-settings="' + esc(p.id) + '" title="插件设置">' + iconSvg('settings', 14) + '</button>' +
          '<button type="button" class="icon-btn" data-tbl-restart="' + esc(p.id) + '" title="重启"' + (!p.enabled ? ' disabled' : '') + '>' + iconSvg('refresh', 14) + '</button>' +
          '<button type="button" class="icon-btn" data-tbl-uninstall="' + esc(p.id) + '" title="卸载" style="color:var(--coral)">' + iconSvg('trash', 14) + '</button>' +
          '</div></td>' +
          '</tr>'
        );
      })
      .join('');
  }

  function renderPluginViewport() {
    const plugin = getPlugin(state.activePluginId);
    const fallback = $('plugin-empty-state');
    const loadingBar = $('plugin-loading-bar');
    const frames = document.querySelectorAll('#plugin-frames .plugin-iframe');

    frames.forEach((f) => f.classList.remove('is-active'));

    if (!plugin) {
      setView('dashboard');
      return;
    }

    const sm = statusMeta(plugin);
    $('pbar-icon').innerHTML = iconSvg(plugin.icon, 14);
    $('pbar-icon').style.color = plugin.accent;
    $('pbar-name').textContent = plugin.name;
    $('pbar-zh').textContent = plugin.zh || '';

    const badge = $('pbar-status');
    badge.className = 'status-badge ' + sm.cls;
    badge.innerHTML = '<span class="status-led ' + sm.cls + '"></span><span class="mono">' + sm.label + '</span>';

    const metricsEl = $('pbar-metrics');
    if (plugin.type === 'service' && plugin.status === 'running') {
      const parts = [];
      if (plugin.port) parts.push(':' + plugin.port);
      if (plugin.pid) parts.push('PID ' + plugin.pid);
      if (plugin.memory_mb !== null && plugin.memory_mb !== undefined) parts.push(formatMem(plugin.memory_mb));
      metricsEl.textContent = parts.join(' · ');
      metricsEl.hidden = parts.length === 0;
    } else {
      metricsEl.hidden = true;
    }

    $('pbar-restart-label').textContent = plugin.type === 'service' ? '重启服务' : '重载';
    $('btn-pbar-disable').hidden = !plugin.enabled;

    if (!plugin.compatible) {
      loadingBar.hidden = true;
      fallback.hidden = false;
      fallback.innerHTML =
        '<div class="fallback-icon">' + iconSvg(plugin.icon, 24) + '</div>' +
        '<h3 class="fallback-title">当前系统不兼容此插件</h3>' +
        '<p class="fallback-desc">该插件声明支持的平台为 ' + esc(plugin.platforms.join(', ')) + '。</p>' +
        '<div class="fallback-actions"><button type="button" class="btn btn-ghost" id="fb-back">返回总控台</button></div>';
      $('fb-back').addEventListener('click', () => setView('dashboard'));
      return;
    }

    if (!plugin.enabled) {
      loadingBar.hidden = true;
      fallback.hidden = false;
      fallback.innerHTML =
        '<div class="fallback-icon" style="color:' + esc(plugin.accent) + '">' + iconSvg(plugin.icon, 24) + '</div>' +
        '<h3 class="fallback-title">' + esc(plugin.name) + ' 已停用</h3>' +
        '<p class="fallback-desc">停用期间不挂载界面、不运行后台进程，零内存与端口占用。</p>' +
        '<div class="fallback-actions">' +
        '<button type="button" class="btn btn-primary" id="fb-enable">立即启用并打开</button>' +
        '<button type="button" class="btn btn-ghost" id="fb-back">返回总控台</button>' +
        '</div>';
      $('fb-enable').addEventListener('click', () => togglePluginEnabled(plugin.id, true, true));
      $('fb-back').addEventListener('click', () => setView('dashboard'));
      return;
    }

    if (!plugin.entry) {
      loadingBar.hidden = true;
      fallback.hidden = false;
      fallback.innerHTML =
        '<div class="fallback-icon" style="color:' + esc(plugin.accent) + '">' + iconSvg(plugin.icon, 24) + '</div>' +
        '<h3 class="fallback-title">' + esc(plugin.name) + ' 是无界面后台服务</h3>' +
        '<p class="fallback-desc">该服务未提供前端控制面板入口，可通过日志与设置进行管理。</p>' +
        '<div class="fallback-actions">' +
        '<button type="button" class="btn btn-primary" id="fb-logs">查看运行日志</button>' +
        '<button type="button" class="btn btn-ghost" id="fb-settings">打开设置</button>' +
        '</div>';
      $('fb-logs').addEventListener('click', () => openLogsFor(plugin.id));
      $('fb-settings').addEventListener('click', () => openSettingsDrawer(plugin.id));
      return;
    }

    const rec = ensurePluginIframe(plugin, false);
    if (!rec || rec.errored) {
      loadingBar.hidden = true;
      fallback.hidden = false;
      fallback.innerHTML =
        '<div class="fallback-icon" style="color:var(--coral)">' + iconSvg(plugin.icon, 24) + '</div>' +
        '<h3 class="fallback-title">插件页面加载失败</h3>' +
        '<p class="fallback-desc mono">' + esc(pluginProtocolUrl(plugin)) + '</p>' +
        '<div class="fallback-actions">' +
        '<button type="button" class="btn btn-primary" id="fb-retry">重试加载</button>' +
        '<button type="button" class="btn btn-ghost" id="fb-logs">查看日志</button>' +
        '</div>';
      $('fb-retry').addEventListener('click', () => {
        ensurePluginIframe(plugin, true);
        renderPluginViewport();
      });
      $('fb-logs').addEventListener('click', () => openLogsFor(plugin.id));
      return;
    }

    fallback.hidden = true;
    loadingBar.hidden = rec.loaded;
    rec.iframe.classList.add('is-active');
  }

  // ---------- Logs View ----------
  function renderLogPluginFilters() {
    const wrap = $('logs-plugin-filters');
    const pills = [
      '<button type="button" class="pill' +
        (state.logPluginFilter === 'all' ? ' is-active' : '') +
        '" data-log-plugin="all">全部 <span class="mono">ALL</span></button>',
    ];
    state.plugins.forEach((p) => {
      const hasErr = p.status === 'error' || p.status === 'crashed';
      pills.push(
        '<button type="button" class="pill' +
          (state.logPluginFilter === p.id ? ' is-active' : '') +
          '" data-log-plugin="' +
          esc(p.id) +
          '">' +
          (hasErr ? '<span class="pill-dot"></span>' : '') +
          esc(p.name) +
          '</button>'
      );
    });
    wrap.innerHTML = pills.join('');
  }

  async function refreshLogs() {
    const targetIds =
      state.logPluginFilter === 'all'
        ? state.plugins.map((p) => p.id)
        : [state.logPluginFilter];

    const collected = [];
    await Promise.all(
      targetIds.map(async (pid) => {
        try {
          const lines = await invoke('get_plugin_logs', { id: pid, limit: 250 });
          if (Array.isArray(lines)) {
            lines.forEach((ln) => {
              collected.push({
                pluginId: pid,
                ts: ln.ts || '',
                stream: String(ln.stream || 'stdout').toLowerCase(),
                text: String(ln.text ?? ''),
              });
            });
          }
        } catch (_err) {
          // Ignore individual plugin fetch error
        }
      })
    );

    if (targetIds.length > 1) {
      collected.sort((a, b) => String(a.ts).localeCompare(String(b.ts)));
    }
    state.logsBuffer = collected;
    renderLogs();
  }

  function renderLogs() {
    const consoleEl = $('log-console');
    const wrap = $('log-lines');
    const filtered = state.logsBuffer.filter((ln) => {
      if (state.logStreamFilter === 'all') return true;
      return ln.stream === state.logStreamFilter;
    });

    if (!filtered.length) {
      wrap.innerHTML =
        '<div class="log-empty">当前筛选条件下暂无日志输出。<br>启用后台服务或触发插件事件后将实时显示于此。</div>';
      return;
    }

    wrap.innerHTML = filtered
      .map((ln) => {
        const sCls =
          ln.stream === 'stderr'
            ? 'is-stderr'
            : ln.stream === 'host'
              ? 'is-host'
              : 'is-stdout';
        return (
          '<div class="log-row ' + sCls + '">' +
          '<span class="log-ts tabular">' + esc(formatLogTs(ln.ts)) + '</span>' +
          '<span class="log-plugin" title="' + esc(ln.pluginId) + '">' + esc(ln.pluginId) + '</span>' +
          '<span class="log-stream ' + sCls + '">' + esc(ln.stream) + '</span>' +
          '<span class="log-text">' + esc(ln.text) + '</span>' +
          '</div>'
        );
      })
      .join('');

    if (state.logAutoScroll) {
      consoleEl.scrollTop = consoleEl.scrollHeight;
    }
  }

  function openLogsFor(pluginId) {
    state.logPluginFilter = pluginId || 'all';
    setView('logs');
  }

  // ---------- Settings View ----------
  function renderSettingsView() {
    $('cfg-proxy-url').value = state.config.proxy_url || '';
    $('cfg-launch-minimized').checked = Boolean(state.config.launch_minimized);

    const rows = [
      { label: '配置文件 config.json', path: state.hostInfo.config_path },
      { label: '插件数据 data/', path: state.hostInfo.data_root },
      { label: '用户插件 plugins/', path: state.hostInfo.plugins_dir },
      { label: '内置插件 bundled/', path: state.hostInfo.bundled_plugins_dir },
    ];
    $('settings-paths-list').innerHTML = rows
      .map(
        (r) =>
          '<div class="path-row">' +
          '<span class="path-label">' + esc(r.label) + '</span>' +
          '<span class="path-val mono" title="' + esc(r.path) + '">' + esc(r.path || '—') + '</span>' +
          '<div class="path-actions">' +
          '<button type="button" class="btn btn-ghost btn-sm" data-copy-path="' + esc(r.path || '') + '">复制</button>' +
          '<button type="button" class="btn btn-ghost btn-sm" data-open-dir="' + esc(r.path || '') + '">打开目录</button>' +
          '</div></div>'
      )
      .join('');

    $('settings-runtime-chips').innerHTML =
      '<span class="runtime-chip mono">FORGE <strong>v' + esc(state.hostInfo.version) + '</strong></span>' +
      '<span class="runtime-chip mono">OS <strong>' + esc(state.hostInfo.platform) + '</strong></span>' +
      '<span class="runtime-chip mono">ARCH <strong>' + esc(state.hostInfo.arch) + '</strong></span>' +
      '<span class="runtime-chip mono">MODE <strong>' + (IS_PREVIEW ? 'BROWSER PREVIEW' : 'NATIVE TAURI') + '</strong></span>';
  }

  // ---------- Navigation ----------
  function setView(viewName, pluginId) {
    closeCardMenu();
    state.view = viewName;
    if (viewName === 'plugin' && pluginId) {
      state.activePluginId = pluginId;
    }

    document.querySelectorAll('.view').forEach((sec) => {
      sec.classList.toggle('is-active', sec.id === 'view-' + viewName);
    });

    renderHostChrome();
    renderSidebarEnabled();

    if (viewName === 'plugin') {
      renderPluginViewport();
    } else if (viewName === 'logs') {
      renderLogPluginFilters();
      refreshLogs();
    } else if (viewName === 'settings') {
      renderSettingsView();
    } else if (viewName === 'plugins') {
      renderPluginsTable();
    } else {
      renderDashboard();
    }
    syncLogsPolling();
  }

  function syncLogsPolling() {
    if (state.logsPollTimer) {
      clearInterval(state.logsPollTimer);
      state.logsPollTimer = null;
    }
    if (state.view === 'logs') {
      state.logsPollTimer = setInterval(() => {
        if (!document.hidden && state.view === 'logs') {
          refreshLogs();
        }
      }, 1600);
    }
  }

  // ---------- Plugin Lifecycle Actions ----------
  async function togglePluginEnabled(id, enabled, openAfter) {
    if (state.busyIds.has(id)) return;
    const p = getPlugin(id);
    if (!p) return;
    state.busyIds.add(id);
    renderAll();

    try {
      const updated = normalizePlugin(
        await invoke('set_plugin_enabled', { id, enabled: Boolean(enabled) })
      );
      if (updated) replacePlugin(updated);
      if (!enabled) {
        unmountPluginIframe(id);
        toast('已停用 ' + p.name + (p.type === 'service' ? ' · 进程树已释放' : ''), 'amber');
      } else {
        toast('已启用 ' + p.name, 'cyan');
        if (openAfter && updated && updated.entry) {
          setView('plugin', id);
        }
      }
    } catch (err) {
      toast((enabled ? '启用' : '停用') + '失败: ' + (err.message || err), 'coral');
    } finally {
      state.busyIds.delete(id);
      renderAll();
    }
  }

  async function togglePluginAutostart(id, autostart) {
    if (state.busyIds.has(id)) return;
    const p = getPlugin(id);
    if (!p) return;
    state.busyIds.add(id);
    try {
      const updated = normalizePlugin(
        await invoke('set_plugin_autostart', { id, autostart: Boolean(autostart) })
      );
      if (updated) replacePlugin(updated);
      toast(p.name + (autostart ? ' 已设为启动时自启' : ' 已取消启动自启'), 'ice');
    } catch (err) {
      toast('更新自启失败: ' + (err.message || err), 'coral');
    } finally {
      state.busyIds.delete(id);
      renderAll();
    }
  }

  async function restartPlugin(id) {
    const p = getPlugin(id);
    if (!p || !p.enabled) return;
    if (p.type === 'ui') {
      ensurePluginIframe(p, true);
      if (state.view === 'plugin' && state.activePluginId === id) {
        renderPluginViewport();
      }
      toast('已重载 ' + p.name, 'cyan');
      return;
    }
    state.busyIds.add(id);
    renderAll();
    try {
      const updated = normalizePlugin(await invoke('restart_plugin', { id }));
      if (updated) replacePlugin(updated);
      ensurePluginIframe(updated || p, true);
      toast('已重启后台服务 ' + p.name, 'cyan');
    } catch (err) {
      toast('重启失败: ' + (err.message || err), 'coral');
    } finally {
      state.busyIds.delete(id);
      renderAll();
    }
  }

  // ---------- Card Overflow Menu ----------
  function openCardMenu(pluginId, anchorEl) {
    const menu = $('card-menu');
    const p = getPlugin(pluginId);
    if (!p) return;
    if (state.menuPluginId === pluginId && !menu.hidden) {
      closeCardMenu();
      return;
    }
    state.menuPluginId = pluginId;

    menu.innerHTML =
      '<button type="button" class="menu-item" data-menu-act="restart"' + (!p.enabled ? ' disabled' : '') + '>' +
      iconSvg('refresh', 14) + '<span>' + (p.type === 'service' ? '重启服务' : '重载界面') + '</span></button>' +
      '<button type="button" class="menu-item" data-menu-act="logs">' +
      iconSvg('terminal', 14) + '<span>查看日志</span></button>' +
      '<button type="button" class="menu-item" data-menu-act="settings">' +
      iconSvg('settings', 14) + '<span>插件设置</span></button>' +
      (p.dir
        ? '<button type="button" class="menu-item" data-menu-act="folder">' +
          iconSvg('folder', 14) + '<span>打开插件目录</span></button>'
        : '') +
      '<div class="menu-sep"></div>' +
      '<button type="button" class="menu-item is-danger" data-menu-act="uninstall">' +
      iconSvg('trash', 14) + '<span>卸载插件…</span></button>';

    const rect = anchorEl.getBoundingClientRect();
    menu.hidden = false;
    const mw = menu.offsetWidth || 176;
    const mh = menu.offsetHeight || 180;
    const left = Math.min(window.innerWidth - mw - 10, Math.max(10, rect.right - mw));
    const top =
      rect.bottom + mh + 10 > window.innerHeight
        ? Math.max(10, rect.top - mh - 6)
        : rect.bottom + 6;
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  function closeCardMenu() {
    state.menuPluginId = null;
    $('card-menu').hidden = true;
  }

  // ---------- Plugin Settings Drawer ----------
  function openSettingsDrawer(pluginId) {
    const p = getPlugin(pluginId);
    if (!p) return;
    closeCardMenu();
    state.drawerPluginId = pluginId;

    $('drawer-icon').innerHTML = iconSvg(p.icon, 16);
    $('drawer-icon').style.color = p.accent;
    $('drawer-title').textContent = p.name + (p.zh ? ' · ' + p.zh : '');
    $('drawer-sub').textContent = p.id + ' · v' + p.version + ' · SETTINGS';

    const body = $('drawer-body');
    const schema = p.settings_schema || [];
    if (!schema.length) {
      body.innerHTML =
        '<div class="drawer-empty">此插件未声明可配置项 (<code>settings_schema</code> 为空)。</div>';
    } else {
      body.innerHTML = schema
        .map((field) => {
          const val = p.settings[field.key] !== undefined ? p.settings[field.key] : field.default;
          const fType = String(field.type || 'text').toLowerCase();
          const idAttr = 'ds_' + esc(field.key);
          const hint = field.description
            ? '<div class="drawer-hint">' + esc(field.description) + '</div>'
            : '';

          if (fType === 'toggle' || fType === 'boolean') {
            return (
              '<div class="setting-toggle-row">' +
              '<div><div class="setting-name">' + esc(field.label || field.key) + '</div>' +
              hint +
              '</div>' +
              '<label class="braun-switch" style="--switch-accent:' + esc(p.accent) + '">' +
              '<input type="checkbox" id="' + idAttr + '" data-setting-key="' + esc(field.key) + '" data-setting-type="toggle"' +
              (val ? ' checked' : '') + ' />' +
              '<span class="braun-track"><span class="braun-knob"></span></span>' +
              '</label></div>'
            );
          }

          if (fType === 'select') {
            const opts = Array.isArray(field.options) ? field.options : [];
            const optsHtml = opts
              .map((o) => {
                const ov = o && typeof o === 'object' ? o.value : o;
                const ol = o && typeof o === 'object' ? o.label || o.value : o;
                return (
                  '<option value="' + esc(ov) + '"' +
                  (String(val) === String(ov) ? ' selected' : '') + '>' +
                  esc(ol) + '</option>'
                );
              })
              .join('');
            return (
              '<div class="field-group">' +
              '<label for="' + idAttr + '">' + esc(field.label || field.key) + '</label>' +
              '<select id="' + idAttr + '" class="select" data-setting-key="' + esc(field.key) + '" data-setting-type="select">' +
              optsHtml + '</select>' + hint + '</div>'
            );
          }

          if (fType === 'number') {
            return (
              '<div class="field-group">' +
              '<label for="' + idAttr + '">' + esc(field.label || field.key) + '</label>' +
              '<input type="number" id="' + idAttr + '" class="input mono" data-setting-key="' + esc(field.key) + '" data-setting-type="number" value="' + esc(val ?? '') + '"' +
              (field.placeholder ? ' placeholder="' + esc(field.placeholder) + '"' : '') +
              ' />' + hint + '</div>'
            );
          }

          const detectBtn =
            p.id === 'stt' && field.key === 'engine_dir'
              ? '<button type="button" class="btn btn-ghost btn-sm" id="btn-detect-stt-dir">自动探测路径</button>'
              : '';

          return (
            '<div class="field-group">' +
            '<div class="drawer-field-head">' +
            '<label for="' + idAttr + '">' + esc(field.label || field.key) + '</label>' +
            detectBtn +
            '</div>' +
            '<input type="text" id="' + idAttr + '" class="input mono" data-setting-key="' + esc(field.key) + '" data-setting-type="text" value="' + esc(val ?? '') + '"' +
            (field.placeholder ? ' placeholder="' + esc(field.placeholder) + '"' : '') +
            ' />' + hint + '</div>'
          );
        })
        .join('');

      const detect = $('btn-detect-stt-dir');
      if (detect) {
        detect.addEventListener('click', async () => {
          try {
            const res = await invoke('get_stt_host_defaults');
            const sug = res && res.suggested_engine_dir;
            const input = $('ds_engine_dir');
            if (sug && input) {
              input.value = sug;
              toast('已填入探测到的路径', 'cyan');
            } else {
              toast('未在常见位置检测到 CapsWriter-Offline', 'amber');
            }
          } catch (err) {
            toast('自动探测失败: ' + (err.message || err), 'coral');
          }
        });
      }
    }

    $('drawer-backdrop').hidden = false;
    $('settings-drawer').hidden = false;
  }

  function closeSettingsDrawer() {
    state.drawerPluginId = null;
    $('drawer-backdrop').hidden = true;
    $('settings-drawer').hidden = true;
  }

  async function saveSettingsDrawer() {
    const p = getPlugin(state.drawerPluginId);
    if (!p) return;
    const next = Object.assign({}, p.settings);
    document.querySelectorAll('#drawer-body [data-setting-key]').forEach((el) => {
      const k = el.dataset.settingKey;
      const t = el.dataset.settingType;
      if (t === 'toggle') next[k] = Boolean(el.checked);
      else if (t === 'number') next[k] = el.value === '' ? null : Number(el.value);
      else next[k] = el.value;
    });

    try {
      const updated = normalizePlugin(
        await invoke('set_plugin_settings', { id: p.id, settings: next })
      );
      if (updated) {
        replacePlugin(updated);
        pushPluginEvent(p.id, 'settings', updated.settings);
      }
      toast('已保存 ' + p.name + ' 设置', 'cyan');
      closeSettingsDrawer();
      renderAll();
    } catch (err) {
      toast('保存设置失败: ' + (err.message || err), 'coral');
    }
  }

  function resetSettingsDrawerDefaults() {
    const p = getPlugin(state.drawerPluginId);
    if (!p) return;
    const schema = p.settings_schema || [];
    schema.forEach((field) => {
      const el = $('ds_' + field.key);
      if (!el) return;
      if (field.type === 'toggle' || field.type === 'boolean') {
        el.checked = Boolean(field.default);
      } else {
        el.value = field.default ?? '';
      }
    });
    toast('已填入默认值（点击保存生效）', 'amber');
  }

  // ---------- Install Modal ----------
  function openInstallModal(prefillPath) {
    $('install-error').hidden = true;
    $('install-error').textContent = '';
    $('install-path-input').value = prefillPath || '';
    $('modal-install').hidden = false;
    setTimeout(() => $('install-path-input').focus(), 40);
  }

  function closeModal(id) {
    const el = $(id);
    if (el) el.hidden = true;
  }

  async function doInstall(sourcePath) {
    const path = String(sourcePath || $('install-path-input').value || '').trim();
    const errBox = $('install-error');
    if (!path) {
      errBox.textContent = '请先选择文件夹、.zip 安装包，或输入有效路径。';
      errBox.hidden = false;
      return;
    }
    errBox.hidden = true;
    const btn = $('btn-install-confirm');
    btn.disabled = true;
    btn.textContent = '安装中…';
    try {
      const installed = normalizePlugin(
        await invoke('install_plugin', { sourcePath: path })
      );
      closeModal('modal-install');
      await refreshPlugins(true);
      toast('已安装插件: ' + (installed ? installed.name : path), 'cyan');
    } catch (err) {
      errBox.textContent = err.message || String(err);
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = '安装插件';
    }
  }

  async function pickAndInstallFolder() {
    try {
      const chosen = await invoke('pick_folder');
      if (!chosen) return;
      openInstallModal(chosen);
      await doInstall(chosen);
    } catch (err) {
      toast('打开文件夹对话框失败: ' + (err.message || err), 'coral');
    }
  }

  async function pickAndInstallZip() {
    try {
      const chosen = await invoke('pick_plugin_package');
      if (!chosen) return;
      openInstallModal(chosen);
      await doInstall(chosen);
    } catch (err) {
      toast('打开安装包对话框失败: ' + (err.message || err), 'coral');
    }
  }

  // ---------- Uninstall Modal ----------
  function openUninstallModal(pluginId) {
    const p = getPlugin(pluginId);
    if (!p) return;
    closeCardMenu();
    state.uninstallPluginId = pluginId;
    $('uninstall-summary').innerHTML =
      '确定要卸载 <strong>' + esc(p.name) + '</strong>' +
      (p.zh ? ' (' + esc(p.zh) + ')' : '') +
      ' <code class="mono">' + esc(p.id) + '</code> 吗？卸载将停止关联服务并释放资源。';
    const note = $('uninstall-source-note');
    if (p.source === 'bundled') {
      note.textContent = '注意：此模块为内置插件。如果它存在用户覆盖版本将移除覆盖；否则将由宿主决定是否允许删除或隐藏。';
      note.hidden = false;
    } else {
      note.hidden = true;
    }
    $('uninstall-remove-data').checked = false;
    $('modal-uninstall').hidden = false;
  }

  async function confirmUninstall() {
    const id = state.uninstallPluginId;
    const p = getPlugin(id);
    if (!id) return;
    const removeData = $('uninstall-remove-data').checked;
    try {
      await invoke('uninstall_plugin', { id, removeData });
      unmountPluginIframe(id);
      if (state.view === 'plugin' && state.activePluginId === id) {
        state.activePluginId = null;
        setView('dashboard');
      }
      closeModal('modal-uninstall');
      await refreshPlugins(true);
      toast('已卸载 ' + (p ? p.name : id) + (removeData ? ' 并清理数据' : '（保留数据）'), 'amber');
    } catch (err) {
      toast('卸载失败: ' + (err.message || err), 'coral');
    } finally {
      state.uninstallPluginId = null;
    }
  }

  // ---------- Command Palette ----------
  function buildPaletteCommands(query) {
    const q = String(query || '').trim().toLowerCase();
    const items = [];

    const add = (group, icon, accent, title, sub, meta, run, keywords) => {
      if (q) {
        const hay = [title, sub, meta, keywords || ''].join(' ').toLowerCase();
        if (!hay.includes(q)) return;
      }
      items.push({ group, icon, accent, title, sub, meta, run });
    };

    // Views
    add('视图 VIEWS', 'grid', '#E8A849', '总控台', 'Dashboard', 'VIEW', () => setView('dashboard'), 'hub home');
    add('视图 VIEWS', 'box', '#E8A849', '插件管理', 'Plugins', 'VIEW', () => setView('plugins'), 'modules registry');
    add('视图 VIEWS', 'terminal', '#55D6BE', '运行日志', 'Logs', 'VIEW', () => setView('logs'), 'console output');
    add('视图 VIEWS', 'settings', '#9AC8F5', '系统设置', 'Settings', 'VIEW', () => setView('settings'), 'proxy config paths');

    // Actions
    add('操作 ACTIONS', 'plus', '#E8A849', '安装插件', '文件夹或 .zip', 'CMD', () => openInstallModal(), 'install add import');
    add('操作 ACTIONS', 'refresh', '#55D6BE', '刷新插件状态', 'Refresh', 'CMD', () => refreshPlugins(false), 'reload sync');

    // Plugins
    state.plugins.forEach((p) => {
      if (p.compatible && p.entry) {
        add(
          '插件 PLUGINS',
          p.icon,
          p.accent,
          '打开 ' + p.name,
          p.zh,
          p.enabled ? 'OPEN' : 'OFF',
          () => (p.enabled ? setView('plugin', p.id) : togglePluginEnabled(p.id, true, true)),
          p.id + ' open launch'
        );
      }
      if (p.compatible) {
        add(
          '控制 CONTROLS',
          'power',
          p.enabled ? '#E86F51' : '#55D6BE',
          (p.enabled ? '停用 ' : '启用 ') + p.name,
          p.zh,
          p.enabled ? 'DISABLE' : 'ENABLE',
          () => togglePluginEnabled(p.id, !p.enabled, false),
          p.id + ' toggle switch'
        );
      }
      if (p.enabled) {
        add(
          '控制 CONTROLS',
          'refresh',
          p.accent,
          (p.type === 'service' ? '重启服务 ' : '重载 ') + p.name,
          p.zh,
          'RESTART',
          () => restartPlugin(p.id),
          p.id + ' restart reload'
        );
      }
      add(
        '控制 CONTROLS',
        'settings',
        p.accent,
        p.name + ' 设置',
        p.zh,
        'CFG',
        () => openSettingsDrawer(p.id),
        p.id + ' settings config'
      );
      add(
        '控制 CONTROLS',
        'terminal',
        '#9AC8F5',
        p.name + ' 日志',
        p.zh,
        'LOG',
        () => openLogsFor(p.id),
        p.id + ' logs'
      );
    });

    return items.slice(0, 48);
  }

  function renderPalette() {
    const query = $('palette-input').value;
    state.paletteItems = buildPaletteCommands(query);
    if (state.paletteIndex >= state.paletteItems.length) state.paletteIndex = 0;
    const container = $('palette-results');

    if (!state.paletteItems.length) {
      container.innerHTML = '<div class="palette-empty">没有匹配的插件或命令</div>';
      return;
    }

    let lastGroup = '';
    container.innerHTML = state.paletteItems
      .map((it, idx) => {
        let head = '';
        if (it.group !== lastGroup) {
          lastGroup = it.group;
          head = '<div class="palette-group-label mono">' + esc(it.group) + '</div>';
        }
        return (
          head +
          '<button type="button" class="palette-item' +
          (idx === state.paletteIndex ? ' is-selected' : '') +
          '" style="--item-accent:' + esc(it.accent) +
          '" data-palette-idx="' + idx + '" role="option" aria-selected="' +
          (idx === state.paletteIndex ? 'true' : 'false') + '">' +
          '<span class="palette-item-icon">' + iconSvg(it.icon, 13) + '</span>' +
          '<span class="palette-item-title">' + esc(it.title) + '</span>' +
          (it.sub ? '<span class="palette-item-sub">' + esc(it.sub) + '</span>' : '') +
          '<span class="palette-item-meta mono">' + esc(it.meta) + '</span>' +
          '</button>'
        );
      })
      .join('');

    const activeEl = container.querySelector('.palette-item.is-selected');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }

  function openPalette() {
    closeCardMenu();
    state.paletteOpen = true;
    state.paletteIndex = 0;
    $('modal-palette').hidden = false;
    $('palette-input').value = '';
    renderPalette();
    setTimeout(() => $('palette-input').focus(), 20);
  }

  function closePalette() {
    state.paletteOpen = false;
    $('modal-palette').hidden = true;
  }

  function executePalette(idx) {
    const it = state.paletteItems[idx];
    if (!it) return;
    closePalette();
    it.run();
  }

  // ---------- Drag & Drop (DOM + Tauri v2 Native Paths) ----------
  function bindDragAndDrop() {
    const overlay = $('drop-overlay');
    const tauriApi = window.__TAURI__;
    let nativeDropActive = false;
    let depth = 0;

    // Tauri v2 native webview file drop event (supplies real OS absolute paths)
    if (tauriApi && tauriApi.webviewWindow && typeof tauriApi.webviewWindow.getCurrentWebviewWindow === 'function') {
      try {
        const win = tauriApi.webviewWindow.getCurrentWebviewWindow();
        win.onDragDropEvent((event) => {
          const p = event && event.payload;
          if (!p) return;
          if (p.type === 'enter' || p.type === 'over') {
            overlay.hidden = false;
          } else if (p.type === 'leave' || p.type === 'cancel') {
            overlay.hidden = true;
          } else if (p.type === 'drop') {
            overlay.hidden = true;
            const paths = p.paths || [];
            if (paths.length > 0) {
              openInstallModal(paths[0]);
            }
          }
        });
        nativeDropActive = true;
      } catch (_err) {
        // Fallback silently if event permission isn't exposed
      }
    } else if (tauriApi && tauriApi.event && typeof tauriApi.event.listen === 'function') {
      tauriApi.event.listen('tauri://drag-drop', (event) => {
        overlay.hidden = true;
        const paths = event && event.payload && event.payload.paths;
        if (Array.isArray(paths) && paths.length > 0) {
          openInstallModal(paths[0]);
        }
      }).then(() => {
        nativeDropActive = true;
      }).catch(() => {});
    }

    window.addEventListener('dragenter', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
        depth += 1;
        overlay.hidden = false;
      }
    });
    window.addEventListener('dragover', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
      }
    });
    window.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) overlay.hidden = true;
    });
    window.addEventListener('drop', (e) => {
      depth = 0;
      overlay.hidden = true;
      if (nativeDropActive) {
        e.preventDefault();
        return;
      }
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        if (file && file.path) {
          openInstallModal(file.path);
        } else if (IS_PREVIEW) {
          openInstallModal(file.name);
        }
      }
    });
  }

  // ---------- Event Bindings ----------
  function bindEvents() {
    // Brand home
    $('brand-home').addEventListener('click', () => setView('dashboard'));
    $('brand-home').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setView('dashboard');
      }
    });

    // Palette button
    $('btn-open-palette').addEventListener('click', openPalette);

    // Sidebar primary nav & enabled plugin quick-launch
    document.getElementById('sidebar').addEventListener('click', (e) => {
      const viewBtn = e.target.closest('.nav-item[data-view]');
      if (viewBtn) {
        setView(viewBtn.dataset.view);
        return;
      }
      const plugBtn = e.target.closest('[data-open-plugin]');
      if (plugBtn) {
        setView('plugin', plugBtn.dataset.openPlugin);
      }
    });

    // Dashboard header buttons
    $('btn-dash-refresh').addEventListener('click', () => {
      refreshPlugins(false).then(() => toast('状态已刷新', 'cyan'));
    });
    $('btn-dash-install').addEventListener('click', () => openInstallModal());

    // Dashboard filter pills
    $('dash-filter-pills').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill[data-filter]');
      if (!btn) return;
      state.dashFilter = btn.dataset.filter;
      $('dash-filter-pills').querySelectorAll('.pill').forEach((p) => {
        p.classList.toggle('is-active', p === btn);
      });
      renderDashboard();
    });

    $('dash-search').addEventListener('input', (e) => {
      state.dashSearch = e.target.value;
      renderDashboard();
    });

    // Delegated card & table actions
    document.addEventListener('change', (e) => {
      const en = e.target.closest('[data-toggle-enable]');
      if (en) {
        togglePluginEnabled(en.dataset.toggleEnable, en.checked, false);
        return;
      }
      const au = e.target.closest('[data-toggle-auto]');
      if (au) {
        togglePluginAutostart(au.dataset.toggleAuto, au.checked);
      }
    });

    document.addEventListener('click', (e) => {
      // Close overflow menu when clicking outside
      const menuTrigger = e.target.closest('[data-card-menu]');
      if (!e.target.closest('#card-menu') && !menuTrigger) {
        closeCardMenu();
      }

      if (menuTrigger) {
        openCardMenu(menuTrigger.dataset.cardMenu, menuTrigger);
        return;
      }

      const menuAct = e.target.closest('[data-menu-act]');
      if (menuAct && state.menuPluginId) {
        const pid = state.menuPluginId;
        const act = menuAct.dataset.menuAct;
        closeCardMenu();
        const p = getPlugin(pid);
        if (act === 'restart') restartPlugin(pid);
        else if (act === 'logs') openLogsFor(pid);
        else if (act === 'settings') openSettingsDrawer(pid);
        else if (act === 'folder' && p && p.dir) {
          invoke('open_path', { target: p.dir }).catch((err) =>
            toast('打开目录失败: ' + (err.message || err), 'coral')
          );
        } else if (act === 'uninstall') openUninstallModal(pid);
        return;
      }

      const cardOpen = e.target.closest('[data-card-open]');
      if (cardOpen) {
        const pid = cardOpen.dataset.cardOpen;
        const p = getPlugin(pid);
        if (!p) return;
        if (!p.entry) openLogsFor(pid);
        else if (p.enabled) setView('plugin', pid);
        else togglePluginEnabled(pid, true, true);
        return;
      }

      const tblOpen = e.target.closest('[data-tbl-open]');
      if (tblOpen) {
        const pid = tblOpen.dataset.tblOpen;
        const p = getPlugin(pid);
        if (!p) return;
        if (p.enabled) setView('plugin', pid);
        else togglePluginEnabled(pid, true, true);
        return;
      }
      const tblSettings = e.target.closest('[data-tbl-settings]');
      if (tblSettings) {
        openSettingsDrawer(tblSettings.dataset.tblSettings);
        return;
      }
      const tblRestart = e.target.closest('[data-tbl-restart]');
      if (tblRestart) {
        restartPlugin(tblRestart.dataset.tblRestart);
        return;
      }
      const tblUninstall = e.target.closest('[data-tbl-uninstall]');
      if (tblUninstall) {
        openUninstallModal(tblUninstall.dataset.tblUninstall);
        return;
      }

      const closeModalBtn = e.target.closest('[data-close-modal]');
      if (closeModalBtn) {
        closeModal(closeModalBtn.dataset.closeModal);
        return;
      }

      const copyPathBtn = e.target.closest('[data-copy-path]');
      if (copyPathBtn) {
        copyText(copyPathBtn.dataset.copyPath)
          .then(() => toast('已复制路径', 'cyan'))
          .catch(() => toast('复制失败', 'coral'));
        return;
      }

      const openDirBtn = e.target.closest('[data-open-dir]');
      if (openDirBtn) {
        invoke('open_path', { target: openDirBtn.dataset.openDir }).catch((err) =>
          toast('打开目录失败: ' + (err.message || err), 'coral')
        );
      }
    });

    // Plugins manager buttons
    $('btn-reg-folder').addEventListener('click', pickAndInstallFolder);
    $('btn-reg-zip').addEventListener('click', pickAndInstallZip);
    $('btn-reg-install').addEventListener('click', () => openInstallModal());

    // Plugin viewport topbar
    $('btn-plugin-back').addEventListener('click', () => setView('dashboard'));
    $('btn-pbar-restart').addEventListener('click', () => {
      if (state.activePluginId) restartPlugin(state.activePluginId);
    });
    $('btn-pbar-logs').addEventListener('click', () => openLogsFor(state.activePluginId));
    $('btn-pbar-settings').addEventListener('click', () => {
      if (state.activePluginId) openSettingsDrawer(state.activePluginId);
    });
    $('btn-pbar-disable').addEventListener('click', () => {
      if (state.activePluginId) togglePluginEnabled(state.activePluginId, false, false);
    });

    // Logs controls
    $('logs-autoscroll').addEventListener('change', (e) => {
      state.logAutoScroll = Boolean(e.target.checked);
    });
    $('btn-logs-refresh').addEventListener('click', () => refreshLogs());
    $('btn-logs-copy').addEventListener('click', () => {
      const text = state.logsBuffer
        .filter((l) => state.logStreamFilter === 'all' || l.stream === state.logStreamFilter)
        .map((l) => '[' + formatLogTs(l.ts) + '] [' + l.pluginId + '] [' + l.stream + '] ' + l.text)
        .join('\n');
      if (!text) {
        toast('没有可复制的日志', 'amber');
        return;
      }
      copyText(text)
        .then(() => toast('已复制 ' + state.logsBuffer.length + ' 条日志', 'cyan'))
        .catch(() => toast('复制失败', 'coral'));
    });
    $('btn-logs-clear').addEventListener('click', async () => {
      const targetIds =
        state.logPluginFilter === 'all'
          ? state.plugins.map((p) => p.id)
          : [state.logPluginFilter];
      await Promise.all(
        targetIds.map((id) => invoke('clear_plugin_logs', { id }).catch(() => {}))
      );
      await refreshLogs();
      toast('日志已清空', 'amber');
    });
    $('logs-plugin-filters').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill[data-log-plugin]');
      if (!btn) return;
      state.logPluginFilter = btn.dataset.logPlugin;
      renderLogPluginFilters();
      refreshLogs();
    });
    $('logs-stream-filters').addEventListener('click', (e) => {
      const btn = e.target.closest('.pill[data-stream]');
      if (!btn) return;
      state.logStreamFilter = btn.dataset.stream;
      $('logs-stream-filters').querySelectorAll('.pill').forEach((p) => {
        p.classList.toggle('is-active', p === btn);
      });
      renderLogs();
    });

    // Settings view save & quit
    $('btn-settings-save').addEventListener('click', async () => {
      const patch = {
        proxy_url: $('cfg-proxy-url').value.trim(),
        launch_minimized: Boolean($('cfg-launch-minimized').checked),
      };
      try {
        const updated = await invoke('save_config', { patch });
        if (updated && typeof updated === 'object') state.config = Object.assign({}, state.config, updated);
        else Object.assign(state.config, patch);
        toast('主机偏好已保存', 'cyan');
      } catch (err) {
        toast('保存失败: ' + (err.message || err), 'coral');
      }
    });

    $('btn-quit-app').addEventListener('click', async () => {
      if (IS_PREVIEW) {
        toast('预览模式无法退出桌面进程', 'amber');
        return;
      }
      try {
        await invoke('quit_app');
      } catch (err) {
        toast('退出失败: ' + (err.message || err), 'coral');
      }
    });

    // Settings drawer
    $('drawer-backdrop').addEventListener('click', closeSettingsDrawer);
    $('btn-drawer-close').addEventListener('click', closeSettingsDrawer);
    $('btn-drawer-cancel').addEventListener('click', closeSettingsDrawer);
    $('btn-drawer-save').addEventListener('click', saveSettingsDrawer);
    $('btn-drawer-reset').addEventListener('click', resetSettingsDrawerDefaults);

    // Install modal
    $('btn-pick-folder').addEventListener('click', pickAndInstallFolder);
    $('btn-pick-zip').addEventListener('click', pickAndInstallZip);
    $('btn-install-confirm').addEventListener('click', () => doInstall());
    $('install-path-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doInstall();
    });
    $('modal-install').addEventListener('click', (e) => {
      if (e.target.id === 'modal-install') closeModal('modal-install');
    });

    // Uninstall modal
    $('btn-uninstall-confirm').addEventListener('click', confirmUninstall);
    $('modal-uninstall').addEventListener('click', (e) => {
      if (e.target.id === 'modal-uninstall') closeModal('modal-uninstall');
    });

    // Command palette
    $('modal-palette').addEventListener('click', (e) => {
      if (e.target.id === 'modal-palette') closePalette();
    });
    $('palette-input').addEventListener('input', () => {
      state.paletteIndex = 0;
      renderPalette();
    });
    $('palette-results').addEventListener('click', (e) => {
      const btn = e.target.closest('.palette-item[data-palette-idx]');
      if (!btn) return;
      executePalette(Number(btn.dataset.paletteIdx));
    });
    $('palette-results').addEventListener('mousemove', (e) => {
      const btn = e.target.closest('.palette-item[data-palette-idx]');
      if (!btn) return;
      const idx = Number(btn.dataset.paletteIdx);
      if (idx !== state.paletteIndex) {
        state.paletteIndex = idx;
        $('palette-results').querySelectorAll('.palette-item').forEach((el, i) => {
          el.classList.toggle('is-selected', i === idx);
        });
      }
    });

    // Global keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (state.paletteOpen) closePalette();
        else openPalette();
        return;
      }

      if (state.paletteOpen) {
        if (e.key === 'Escape') {
          e.preventDefault();
          closePalette();
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (state.paletteItems.length) {
            state.paletteIndex = (state.paletteIndex + 1) % state.paletteItems.length;
            renderPalette();
          }
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (state.paletteItems.length) {
            state.paletteIndex =
              (state.paletteIndex - 1 + state.paletteItems.length) % state.paletteItems.length;
            renderPalette();
          }
        } else if (e.key === 'Enter') {
          e.preventDefault();
          executePalette(state.paletteIndex);
        }
        return;
      }

      if (e.key === 'Escape') {
        if (state.menuPluginId) closeCardMenu();
        else if (!$('settings-drawer').hidden) closeSettingsDrawer();
        else if (!$('modal-install').hidden) closeModal('modal-install');
        else if (!$('modal-uninstall').hidden) closeModal('modal-uninstall');
      }
    });

    // Scroll closes floating popover
    document.querySelectorAll('.view').forEach((sec) => {
      sec.addEventListener('scroll', () => {
        if (state.menuPluginId) closeCardMenu();
      });
    });

    // Visibility-aware polling
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        refreshPlugins(true);
        if (state.view === 'logs') refreshLogs();
      }
    });

    bindDragAndDrop();
  }

  // ---------- Bootstrap ----------
  async function init() {
    bindEvents();
    await loadHostAndConfig();
    await refreshPlugins(true);

    // Real-time host updates from tray toggles, service health poller, and autostart
    const tauriEvent = window.__TAURI__ && window.__TAURI__.event;
    if (tauriEvent && typeof tauriEvent.listen === 'function') {
      tauriEvent
        .listen('forge://plugins-changed', () => {
          refreshPlugins(true);
        })
        .catch(() => {});
    }

    // Periodic status refresh for live service PID / RAM / uptime / crash detection
    state.pollTimer = setInterval(() => {
      if (!document.hidden) {
        refreshPlugins(true);
      }
    }, 3000);
  }

  init();
})();
