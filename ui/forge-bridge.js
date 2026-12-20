/*!
 * FORGE // 器盒 — Plugin Host Bridge SDK (window.forge)
 * Zero-dependency ES2022 SDK served at /__forge_bridge.js inside every plugin iframe.
 * Communicates strictly via window.postMessage with the sandboxed FORGE host shell.
 * Gracefully degrades to standalone mode when opened directly in a browser.
 */
(function () {
  'use strict';

  if (window.forge && window.forge.__forgeBridgeVersion) {
    return;
  }

  const BRIDGE_VERSION = '1.0.0';
  const IS_STANDALONE = (function () {
    try {
      return window.parent === window;
    } catch (_err) {
      return false;
    }
  })();

  let seq = 0;
  const pending = new Map();
  const listeners = new Map();
  let cachedReady = null;
  let readyPromise = null;

  function guessPlatform() {
    const ua = (navigator.userAgent || '').toLowerCase();
    const plat = (navigator.platform || '').toLowerCase();
    if (plat.includes('win') || ua.includes('windows')) return 'windows';
    if (plat.includes('mac') || ua.includes('mac os')) return 'macos';
    return 'linux';
  }

  function storagePrefix() {
    const pathPart = (location.pathname || 'plugin').replace(/[^a-zA-Z0-9_-]/g, '_');
    return 'forge:standalone:' + pathPart + ':';
  }

  function standaloneRead(key, fallback) {
    try {
      const raw = localStorage.getItem(storagePrefix() + key);
      if (raw === null) return fallback === undefined ? null : fallback;
      return JSON.parse(raw);
    } catch (_err) {
      return fallback === undefined ? null : fallback;
    }
  }

  function standaloneWrite(key, value) {
    try {
      localStorage.setItem(storagePrefix() + key, JSON.stringify(value));
    } catch (_err) {
      // Ignore quota errors in standalone preview mode
    }
  }

  function standaloneRemove(key) {
    try {
      localStorage.removeItem(storagePrefix() + key);
    } catch (_err) {
      // Ignore
    }
  }

  function showStandaloneToast(text, accent) {
    const palette = {
      amber: '#E8A849',
      cyan: '#55D6BE',
      coral: '#E86F51',
      ice: '#9AC8F5',
    };
    const color = palette[accent] || palette.amber;
    let host = document.getElementById('__forge-standalone-toasts');
    if (!host && document.body) {
      host = document.createElement('div');
      host.id = '__forge-standalone-toasts';
      host.style.cssText =
        'position:fixed;right:16px;bottom:16px;z-index:2147483647;display:flex;flex-direction:column;gap:8px;pointer-events:none;font-family:system-ui,-apple-system,sans-serif;';
      document.body.appendChild(host);
    }
    if (!host) return;
    const el = document.createElement('div');
    el.textContent = String(text ?? '');
    el.style.cssText =
      'background:rgba(15,19,27,0.92);color:#F2EFE9;border:1px solid rgba(242,239,233,0.14);' +
      'border-left:3px solid ' + color + ';padding:9px 13px;border-radius:7px;font-size:12.5px;' +
      'box-shadow:0 12px 30px rgba(0,0,0,0.45);max-width:320px;transition:opacity .22s ease,transform .22s ease;';
    host.appendChild(el);
    setTimeout(function () {
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      setTimeout(function () {
        el.remove();
      }, 240);
    }, 2800);
  }

  function emit(event, payload) {
    if (event === 'settings' && cachedReady && payload && typeof payload === 'object') {
      cachedReady = Object.assign({}, cachedReady, {
        settings: Object.assign({}, payload),
      });
    } else if (event === 'status' && cachedReady && payload && typeof payload === 'object') {
      const next = Object.assign({}, cachedReady);
      if (typeof payload.status === 'string') next.serviceStatus = payload.status;
      if (payload.serviceStatus !== undefined) next.serviceStatus = payload.serviceStatus;
      if (payload.port !== undefined) next.servicePort = payload.port;
      if (payload.servicePort !== undefined) next.servicePort = payload.servicePort;
      cachedReady = next;
    }

    const set = listeners.get(event);
    if (!set || set.size === 0) return;
    set.forEach(function (fn) {
      try {
        fn(payload);
      } catch (err) {
        console.error('[forge-bridge] listener error for "' + event + '":', err);
      }
    });
  }

  function onMessage(event) {
    if (IS_STANDALONE) return;
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;

    if (data.type === 'forge:rpc-reply') {
      const id = data.id;
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      clearTimeout(entry.timer);
      if (data.ok) {
        entry.resolve(data.result);
      } else {
        const message =
          typeof data.error === 'string'
            ? data.error
            : data.error && data.error.message
              ? data.error.message
              : 'FORGE RPC failed';
        const err = new Error(message);
        if (data.error && typeof data.error === 'object' && data.error.code) {
          err.code = data.error.code;
        }
        entry.reject(err);
      }
      return;
    }

    if (data.type === 'forge:event' && typeof data.event === 'string') {
      emit(data.event, data.payload);
    }
  }

  if (!IS_STANDALONE) {
    window.addEventListener('message', onMessage);
  }

  function rpc(method, params, timeoutMs) {
    if (IS_STANDALONE) {
      return Promise.reject(
        new Error('FORGE host bridge is unavailable in standalone mode (' + method + ')')
      );
    }
    const id = 'frg_' + (++seq) + '_' + Date.now().toString(36);
    const limit = typeof timeoutMs === 'number' ? timeoutMs : 20000;

    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        if (!pending.has(id)) return;
        pending.delete(id);
        reject(new Error('FORGE RPC timeout: ' + method + ' (' + limit + 'ms)'));
      }, limit);

      pending.set(id, { resolve: resolve, reject: reject, timer: timer });

      try {
        window.parent.postMessage(
          {
            type: 'forge:rpc',
            id: id,
            method: method,
            params: params === undefined ? {} : params,
          },
          '*'
        );
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  function copyFallback(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).catch(function () {
        return textareaCopy(text);
      });
    }
    return textareaCopy(text);
  }

  function textareaCopy(text) {
    return new Promise(function (resolve, reject) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) resolve();
        else reject(new Error('Clipboard copy failed'));
      } catch (err) {
        reject(err);
      }
    });
  }

  const forge = {
    __forgeBridgeVersion: BRIDGE_VERSION,
    isStandalone: IS_STANDALONE,

    ready: function () {
      if (IS_STANDALONE) {
        if (!cachedReady) {
          cachedReady = {
            pluginId: 'standalone',
            version: '0.0.0',
            platform: guessPlatform(),
            settings: standaloneRead('__settings__', {}),
            permissions: ['storage', 'clipboard', 'toast'],
            serviceStatus: 'off',
            servicePort: null,
          };
        }
        return Promise.resolve(Object.assign({}, cachedReady));
      }
      if (!readyPromise) {
        readyPromise = rpc('ready', {}, 15000)
          .then(function (info) {
            cachedReady = info || {};
            return Object.assign({}, cachedReady);
          })
          .catch(function (err) {
            readyPromise = null;
            throw err;
          });
      }
      return readyPromise;
    },

    storage: {
      get: function (key, fallback) {
        if (IS_STANDALONE) {
          return Promise.resolve(standaloneRead(String(key), fallback));
        }
        return rpc('storage.get', { key: String(key), fallback: fallback === undefined ? null : fallback }).then(
          function (value) {
            return value === undefined ? (fallback === undefined ? null : fallback) : value;
          }
        );
      },

      set: function (key, value) {
        if (IS_STANDALONE) {
          standaloneWrite(String(key), value);
          return Promise.resolve();
        }
        return rpc('storage.set', { key: String(key), value: value }).then(function () {
          return undefined;
        });
      },

      remove: function (key) {
        if (IS_STANDALONE) {
          standaloneRemove(String(key));
          return Promise.resolve();
        }
        return rpc('storage.remove', { key: String(key) }).then(function () {
          return undefined;
        });
      },
    },

    clipboard: {
      write: function (text) {
        const str = String(text ?? '');
        if (IS_STANDALONE) {
          return copyFallback(str);
        }
        return rpc('clipboard.write', { text: str }).then(function () {
          return undefined;
        });
      },
    },

    toast: function (text, accent) {
      const msg = String(text ?? '');
      const tone = accent || 'amber';
      if (IS_STANDALONE) {
        showStandaloneToast(msg, tone);
        return Promise.resolve();
      }
      return rpc('toast', { text: msg, accent: tone }).then(function () {
        return undefined;
      });
    },

    notify: function (title, body) {
      const t = String(title ?? 'FORGE');
      const b = String(body ?? '');
      if (IS_STANDALONE) {
        showStandaloneToast(t + (b ? ' — ' + b : ''), 'ice');
        return Promise.resolve();
      }
      return rpc('notify', { title: t, body: b }).then(function () {
        return undefined;
      });
    },

    openPath: function (pathOrUrl) {
      const target = String(pathOrUrl ?? '').trim();
      if (!target) {
        return Promise.reject(new Error('openPath requires a non-empty path or URL'));
      }
      if (IS_STANDALONE) {
        if (/^https?:\/\//i.test(target)) {
          window.open(target, '_blank', 'noopener,noreferrer');
          return Promise.resolve();
        }
        showStandaloneToast('Standalone mode cannot open: ' + target, 'coral');
        return Promise.reject(new Error('openPath unavailable in standalone mode'));
      }
      return rpc('openPath', { target: target }).then(function () {
        return undefined;
      });
    },

    call: function (action, params) {
      const act = String(action ?? '').trim();
      if (!act) {
        return Promise.reject(new Error('forge.call requires an action name'));
      }
      if (IS_STANDALONE) {
        return Promise.reject(
          new Error('Host RPC "' + act + '" is unavailable in standalone browser mode')
        );
      }
      return rpc('call', { action: act, params: params === undefined ? {} : params }, 45000);
    },

    getSetting: function (key) {
      const k = String(key ?? '');
      if (IS_STANDALONE) {
        const all = standaloneRead('__settings__', {}) || {};
        return Promise.resolve(all[k]);
      }
      return rpc('settings.get', { key: k });
    },

    setSetting: function (key, value) {
      const k = String(key ?? '');
      if (IS_STANDALONE) {
        const all = Object.assign({}, standaloneRead('__settings__', {}) || {});
        all[k] = value;
        standaloneWrite('__settings__', all);
        emit('settings', all);
        return Promise.resolve();
      }
      return rpc('settings.set', { key: k, value: value }).then(function (updated) {
        if (updated && typeof updated === 'object' && cachedReady) {
          cachedReady = Object.assign({}, cachedReady, { settings: updated });
        }
        return undefined;
      });
    },

    on: function (event, handler) {
      const ev = String(event ?? '');
      if (typeof handler !== 'function') {
        return function () {};
      }
      let set = listeners.get(ev);
      if (!set) {
        set = new Set();
        listeners.set(ev, set);
      }
      set.add(handler);
      return function unsubscribe() {
        set.delete(handler);
      };
    },
  };

  window.forge = forge;
})();
