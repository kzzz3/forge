use crate::config::ForgeConfig;
use crate::env_ops;
use crate::manifest::{host_arch, host_platform, PluginManifest};
use crate::mnemon_ops;
use crate::plugin_manager::{LogLine, PluginView};
use crate::{rebuild_tray_menu, AppState};
use reqwest::Method;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

fn err_str(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn require_perm(manifest: &PluginManifest, perm: &str, action: &str) -> Result<(), String> {
    if !manifest.has_permission(perm) {
        return Err(format!(
            "Permission denied: plugin '{}' lacks '{}' required for '{}'",
            manifest.id, perm, action
        ));
    }
    Ok(())
}

fn emit_plugins_changed(app: &AppHandle) {
    let _ = app.emit("forge://plugins-changed", json!({}));
}

#[tauri::command]
pub fn host_info(state: State<'_, AppState>) -> Value {
    let paths = &state.manager.paths;
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "platform": host_platform(),
        "arch": host_arch(),
        "config_path": paths.config_path.to_string_lossy(),
        "data_root": paths.data_root.to_string_lossy(),
        "plugins_dir": paths.user_plugins_dir.to_string_lossy(),
        "bundled_plugins_dir": paths.bundled_plugins_dir.to_string_lossy(),
    })
}

#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> ForgeConfig {
    state.manager.get_config()
}

#[tauri::command]
pub fn save_config(state: State<'_, AppState>, patch: Value) -> Result<ForgeConfig, String> {
    state.manager.save_config_patch(&patch).map_err(err_str)
}

#[tauri::command]
pub fn list_plugins(state: State<'_, AppState>) -> Vec<PluginView> {
    state.manager.list_plugins()
}

#[tauri::command]
pub fn rescan_plugins(app: AppHandle, state: State<'_, AppState>) -> Vec<PluginView> {
    state.manager.reload_registry();
    rebuild_tray_menu(&app);
    let _ = app.emit("forge://plugins-changed", json!({}));
    state.manager.list_plugins()
}

#[tauri::command]
pub async fn set_plugin_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<PluginView, String> {
    let mgr = state.manager.clone();
    let view = tokio::task::spawn_blocking(move || mgr.set_plugin_enabled(&id, enabled))
        .await
        .map_err(err_str)?
        .map_err(err_str)?;
    rebuild_tray_menu(&app);
    emit_plugins_changed(&app);
    Ok(view)
}

#[tauri::command]
pub fn set_plugin_autostart(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    autostart: bool,
) -> Result<PluginView, String> {
    let view = state
        .manager
        .set_plugin_autostart(&id, autostart)
        .map_err(err_str)?;
    emit_plugins_changed(&app);
    Ok(view)
}

#[tauri::command]
pub fn set_plugin_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    settings: Value,
) -> Result<PluginView, String> {
    let view = state
        .manager
        .set_plugin_settings(&id, &settings)
        .map_err(err_str)?;
    emit_plugins_changed(&app);
    Ok(view)
}

#[tauri::command]
pub async fn restart_plugin(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<PluginView, String> {
    let mgr = state.manager.clone();
    let view = tokio::task::spawn_blocking(move || mgr.restart_plugin(&id))
        .await
        .map_err(err_str)?
        .map_err(err_str)?;
    rebuild_tray_menu(&app);
    emit_plugins_changed(&app);
    Ok(view)
}

#[tauri::command]
pub async fn install_plugin(
    app: AppHandle,
    state: State<'_, AppState>,
    source_path: String,
) -> Result<PluginView, String> {
    let mgr = state.manager.clone();
    let view = tokio::task::spawn_blocking(move || mgr.install_plugin(&source_path))
        .await
        .map_err(err_str)?
        .map_err(err_str)?;
    rebuild_tray_menu(&app);
    emit_plugins_changed(&app);
    Ok(view)
}

#[tauri::command]
pub async fn uninstall_plugin(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    remove_data: bool,
) -> Result<bool, String> {
    let mgr = state.manager.clone();
    let ok = tokio::task::spawn_blocking(move || mgr.uninstall_plugin(&id, remove_data))
        .await
        .map_err(err_str)?
        .map_err(err_str)?;
    rebuild_tray_menu(&app);
    emit_plugins_changed(&app);
    Ok(ok)
}

#[tauri::command]
pub fn get_plugin_logs(state: State<'_, AppState>, id: String, limit: usize) -> Vec<LogLine> {
    state.manager.get_logs(&id, limit)
}

#[tauri::command]
pub fn clear_plugin_logs(state: State<'_, AppState>, id: String) {
    state.manager.clear_logs(&id);
}

#[tauri::command]
pub async fn bridge_call(
    app: AppHandle,
    state: State<'_, AppState>,
    plugin_id: String,
    action: String,
    params: Value,
) -> Result<Value, String> {
    let (manifest, _dir) = state
        .manager
        .get_plugin_manifest_and_dir(&plugin_id)
        .map_err(err_str)?;

    match action.as_str() {
        "env.summary" => {
            require_perm(&manifest, "env_doctor", &action)?;
            let proxy_url = params
                .get("proxy_url")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| state.manager.get_config().proxy_url);
            Ok(env_ops::env_summary(proxy_url).await)
        }
        "env.probe_proxy" => {
            require_perm(&manifest, "env_doctor", &action)?;
            let proxy_url = params
                .get("proxy_url")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| state.manager.get_config().proxy_url);
            let urls = params
                .get("urls")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(|s| s.to_string()))
                        .collect::<Vec<_>>()
                });
            Ok(env_ops::probe_proxy(&proxy_url, urls).await)
        }
        "env.scan_scripts" => {
            require_perm(&manifest, "env_doctor", &action)?;
            let dir = params
                .get("dir")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter 'dir'".to_string())?
                .to_string();
            tokio::task::spawn_blocking(move || env_ops::scan_scripts(&dir))
                .await
                .map_err(err_str)?
                .map_err(err_str)
        }
        "env.fix_crlf" => {
            require_perm(&manifest, "fs_fix", &action)?;
            let path = params
                .get("path")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter 'path'".to_string())?
                .to_string();
            let backup = params
                .get("backup")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            tokio::task::spawn_blocking(move || env_ops::fix_crlf(&path, backup))
                .await
                .map_err(err_str)?
                .map_err(err_str)
        }
        "ports.list" => {
            require_perm(&manifest, "port_radar", &action)?;
            tokio::task::spawn_blocking(env_ops::list_ports)
                .await
                .map_err(err_str)?
                .map_err(err_str)
        }
        "ports.kill" => {
            require_perm(&manifest, "port_radar", &action)?;
            let pid = params
                .get("pid")
                .and_then(|v| v.as_u64())
                .ok_or_else(|| "Missing required numeric parameter 'pid'".to_string())?
                as u32;
            tokio::task::spawn_blocking(move || env_ops::kill_pid(pid))
                .await
                .map_err(err_str)?
                .map_err(err_str)
        }
        "mnemon.list" => {
            require_perm(&manifest, "mnemon_read", &action)?;
            let store_dir = params
                .get("store_dir")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            tokio::task::spawn_blocking(move || mnemon_ops::mnemon_list(store_dir))
                .await
                .map_err(err_str)
        }
        "mnemon.scan_markdown" => {
            require_perm(&manifest, "mnemon_read", &action)?;
            let dir = params
                .get("dir")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter 'dir'".to_string())?
                .to_string();
            tokio::task::spawn_blocking(move || mnemon_ops::scan_markdown(&dir))
                .await
                .map_err(err_str)?
                .map_err(err_str)
        }
        "service.request" => {
            require_perm(&manifest, "service_proxy", &action)?;
            proxy_service_request(&manifest, &params).await
        }
        "storage.get" => {
            require_perm(&manifest, "storage", &action)?;
            let key = params
                .get("key")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter 'key'".to_string())?;
            let fallback = params.get("fallback").cloned().unwrap_or(Value::Null);
            state
                .manager
                .kv_get(&plugin_id, key, fallback)
                .map_err(err_str)
        }
        "storage.set" => {
            require_perm(&manifest, "storage", &action)?;
            let key = params
                .get("key")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter 'key'".to_string())?;
            let val = params.get("value").cloned().unwrap_or(Value::Null);
            state.manager.kv_set(&plugin_id, key, val).map_err(err_str)?;
            Ok(Value::Null)
        }
        "storage.remove" => {
            require_perm(&manifest, "storage", &action)?;
            let key = params
                .get("key")
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter 'key'".to_string())?;
            state.manager.kv_remove(&plugin_id, key).map_err(err_str)?;
            Ok(Value::Null)
        }
        "open_path" => {
            require_perm(&manifest, "open_path", &action)?;
            let target = params
                .get("target")
                .or_else(|| params.get("path"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "Missing required parameter 'target'".to_string())?;
            open_target(&app, target)?;
            Ok(Value::Null)
        }
        other => Err(format!("Unknown bridge action '{}'", other)),
    }
}

async fn proxy_service_request(manifest: &PluginManifest, params: &Value) -> Result<Value, String> {
    let svc = manifest
        .service
        .as_ref()
        .ok_or_else(|| format!("Plugin '{}' has no service specification", manifest.id))?;
    let port = svc.resolved_port().ok_or_else(|| {
        format!(
            "Plugin '{}' service defines no port or health_url port",
            manifest.id
        )
    })?;

    let req_path = params
        .get("path")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing required parameter 'path'".to_string())?;
    if !req_path.starts_with('/') || req_path.starts_with("//") {
        return Err("service.request 'path' must start with a single '/'".to_string());
    }
    if req_path.contains('\r') || req_path.contains('\n') || req_path.contains('\0') {
        return Err("Invalid control character in service.request 'path'".to_string());
    }

    let base_url = format!("http://127.0.0.1:{}{}", port, req_path);
    let parsed = url::Url::parse(&base_url).map_err(|e| format!("Invalid service URL: {}", e))?;
    if parsed.scheme() != "http"
        || parsed.host_str() != Some("127.0.0.1")
        || parsed.port() != Some(port)
    {
        return Err("Blocked service.request outside plugin loopback origin".to_string());
    }

    let method_str = params
        .get("method")
        .and_then(|v| v.as_str())
        .unwrap_or("GET")
        .to_ascii_uppercase();
    let method = match method_str.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PUT" => Method::PUT,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        "HEAD" => Method::HEAD,
        other => return Err(format!("Unsupported HTTP method '{}'", other)),
    };

    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(err_str)?;

    let mut req = client.request(method, parsed);
    if let Some(body) = params.get("body") {
        if !body.is_null() {
            req = req.json(body);
        }
    }

    let resp = req.send().await.map_err(err_str)?;
    let status = resp.status();
    let ok = status.is_success();
    let status_code = status.as_u16();
    let status_text = status.canonical_reason().unwrap_or("").to_string();

    let mut headers_map = serde_json::Map::new();
    for (k, v) in resp.headers() {
        if let Ok(s) = v.to_str() {
            headers_map.insert(k.as_str().to_string(), Value::String(s.to_string()));
        }
    }

    let text = resp.text().await.map_err(err_str)?;
    let parsed_json = serde_json::from_str::<Value>(&text).unwrap_or(Value::Null);

    Ok(json!({
        "ok": ok,
        "status": status_code,
        "status_text": status_text,
        "headers": headers_map,
        "json": parsed_json,
        "text": text
    }))
}

#[tauri::command]
pub async fn pick_folder(app: AppHandle) -> Result<Option<String>, String> {
    let picked = tokio::task::spawn_blocking(move || app.dialog().file().blocking_pick_folder())
        .await
        .map_err(err_str)?;
    Ok(picked.map(|p| p.to_string()))
}

#[tauri::command]
pub async fn pick_plugin_package(app: AppHandle) -> Result<Option<String>, String> {
    let picked = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .add_filter("FORGE Plugin Package", &["zip"])
            .blocking_pick_file()
    })
    .await
    .map_err(err_str)?;
    Ok(picked.map(|p| p.to_string()))
}

fn open_target(app: &AppHandle, target: &str) -> Result<(), String> {
    let trimmed = target.trim();
    if trimmed.is_empty() {
        return Err("Empty target path or URL".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("javascript:")
        || lower.starts_with("vbscript:")
        || lower.starts_with("data:")
    {
        return Err("Blocked unsafe URL scheme".to_string());
    }
    if lower.starts_with("http://") || lower.starts_with("https://") {
        app.opener()
            .open_url(trimmed, None::<&str>)
            .map_err(err_str)
    } else {
        app.opener()
            .open_path(trimmed, None::<&str>)
            .map_err(err_str)
    }
}

#[tauri::command]
pub fn open_path(app: AppHandle, target: String) -> Result<(), String> {
    open_target(&app, &target)
}

#[tauri::command]
pub fn get_stt_host_defaults() -> Value {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(from_env) = std::env::var("FORGE_STT_ENGINE_DIR") {
        let trimmed = from_env.trim();
        if !trimmed.is_empty() {
            candidates.push(PathBuf::from(trimmed));
        }
    }
    if let Some(home) = dirs::home_dir() {
        candidates.push(home.join("CapsWriter-Offline"));
        candidates.push(home.join("forge-engines").join("capswriter"));
        candidates.push(home.join("Documents").join("CapsWriter-Offline"));
        candidates.push(home.join("Projects").join("CapsWriter-Offline"));
        candidates.push(home.join("Project").join("CapsWriter-Offline"));
    }

    let suggested = candidates
        .into_iter()
        .find(|p| p.is_dir())
        .map(|p| p.to_string_lossy().to_string());

    json!({
        "suggested_engine_dir": suggested
    })
}

#[tauri::command]
pub fn quit_app(app: AppHandle, state: State<'_, AppState>) {
    state.manager.shutdown_all();
    app.exit(0);
}
