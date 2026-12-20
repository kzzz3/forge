use crate::config::{strip_windows_verbatim, ForgeConfig, ForgePaths};
use crate::env_ops::configure_quiet;
use crate::manifest::{
    host_platform, interpolate_template, is_safe_relative_path, is_valid_plugin_id,
    PluginManifest, PluginType,
};
use anyhow::{bail, Context, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

#[cfg(unix)]
use std::os::unix::process::CommandExt;

const MAX_LOG_LINES: usize = 400;
const HEALTH_POLL_INTERVAL: Duration = Duration::from_secs(4);
const MEM_POLL_INTERVAL: Duration = Duration::from_secs(8);
const STARTUP_GRACE: Duration = Duration::from_secs(15);
const MAX_RESTARTS: u32 = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogLine {
    pub ts: String,
    pub stream: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginView {
    #[serde(flatten)]
    pub manifest: PluginManifest,
    pub enabled: bool,
    pub autostart: bool,
    pub status: String,
    pub pid: Option<u32>,
    pub memory_mb: Option<f64>,
    pub uptime_s: Option<u64>,
    pub error: Option<String>,
    pub source: String,
    pub compatible: bool,
    pub settings: serde_json::Map<String, Value>,
    pub dir: String,
}

#[derive(Debug, Clone)]
struct DiscoveredPlugin {
    manifest: PluginManifest,
    dir: PathBuf,
    source: &'static str,
}

struct RunningService {
    child: Child,
    pid: u32,
    started_at: Instant,
    health_ok: bool,
    last_mem_poll: Option<Instant>,
    memory_mb: Option<f64>,
    intentional_stop: bool,
}

#[derive(Default)]
struct RuntimeMeta {
    status: String,
    error: Option<String>,
    restart_count: u32,
    next_restart_at: Option<Instant>,
    last_pid: Option<u32>,
    last_memory_mb: Option<f64>,
    last_uptime_s: Option<u64>,
}

pub struct PluginManager {
    pub paths: ForgePaths,
    config: Mutex<ForgeConfig>,
    registry: Mutex<BTreeMap<String, DiscoveredPlugin>>,
    processes: Mutex<BTreeMap<String, RunningService>>,
    meta: Mutex<BTreeMap<String, RuntimeMeta>>,
    logs: Mutex<BTreeMap<String, Arc<Mutex<VecDeque<LogLine>>>>>,
    kv_lock: Mutex<()>,
    http_client: reqwest::Client,
}

impl PluginManager {
    pub fn new(paths: ForgePaths) -> Result<Self> {
        paths.ensure_dirs()?;
        let config = ForgeConfig::load(&paths.config_path);
        let http_client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap_or_default();

        let mgr = Self {
            paths,
            config: Mutex::new(config),
            registry: Mutex::new(BTreeMap::new()),
            processes: Mutex::new(BTreeMap::new()),
            meta: Mutex::new(BTreeMap::new()),
            logs: Mutex::new(BTreeMap::new()),
            kv_lock: Mutex::new(()),
            http_client,
        };
        mgr.reload_registry();
        Ok(mgr)
    }

    pub fn get_config(&self) -> ForgeConfig {
        self.config.lock().unwrap().clone()
    }

    pub fn save_config_patch(&self, patch: &Value) -> Result<ForgeConfig> {
        let mut cfg = self.config.lock().unwrap();
        cfg.apply_patch(patch);
        cfg.save(&self.paths.config_path)?;
        Ok(cfg.clone())
    }

    pub fn reload_registry(&self) {
        let hidden_ids: std::collections::BTreeSet<String> = {
            let cfg = self.config.lock().unwrap();
            cfg.plugins
                .iter()
                .filter(|(_, p)| p.hidden)
                .map(|(id, _)| id.clone())
                .collect()
        };

        let mut map: BTreeMap<String, DiscoveredPlugin> = BTreeMap::new();

        // 1. Discover bundled plugins first.
        for item in scan_plugins_dir(&self.paths.bundled_plugins_dir, "bundled") {
            if !hidden_ids.contains(&item.manifest.id) {
                map.insert(item.manifest.id.clone(), item);
            }
        }

        // 2. Discover user-installed plugins (overrides bundled if same ID).
        for item in scan_plugins_dir(&self.paths.user_plugins_dir, "user") {
            if !hidden_ids.contains(&item.manifest.id) {
                map.insert(item.manifest.id.clone(), item);
            }
        }

        *self.registry.lock().unwrap() = map;
    }

    fn log_buffer(&self, plugin_id: &str) -> Arc<Mutex<VecDeque<LogLine>>> {
        let mut logs = self.logs.lock().unwrap();
        logs.entry(plugin_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(VecDeque::with_capacity(MAX_LOG_LINES))))
            .clone()
    }

    pub fn push_log(&self, plugin_id: &str, stream: &str, text: impl Into<String>) {
        let buf = self.log_buffer(plugin_id);
        push_log_to_buf(&buf, stream, text.into());
    }

    pub fn get_logs(&self, plugin_id: &str, limit: usize) -> Vec<LogLine> {
        let buf = self.log_buffer(plugin_id);
        let guard = buf.lock().unwrap();
        let cap = if limit == 0 { MAX_LOG_LINES } else { limit.min(MAX_LOG_LINES) };
        let start = guard.len().saturating_sub(cap);
        guard.iter().skip(start).cloned().collect()
    }

    pub fn clear_logs(&self, plugin_id: &str) {
        let buf = self.log_buffer(plugin_id);
        buf.lock().unwrap().clear();
    }

    fn effective_settings(
        manifest: &PluginManifest,
        cfg: &ForgeConfig,
    ) -> serde_json::Map<String, Value> {
        let mut merged = manifest.default_settings();
        if let Some(state) = cfg.plugins.get(&manifest.id) {
            for (k, v) in &state.settings {
                merged.insert(k.clone(), v.clone());
            }
        }
        merged
    }

    fn effective_enabled(manifest: &PluginManifest, cfg: &ForgeConfig) -> bool {
        cfg.plugins
            .get(&manifest.id)
            .and_then(|s| s.enabled)
            .unwrap_or(manifest.default_enabled)
    }

    fn effective_autostart(manifest: &PluginManifest, cfg: &ForgeConfig) -> bool {
        cfg.plugins
            .get(&manifest.id)
            .and_then(|s| s.autostart)
            .unwrap_or(manifest.default_autostart)
    }

    pub fn list_plugins(&self) -> Vec<PluginView> {
        let cfg = self.config.lock().unwrap().clone();
        let reg = self.registry.lock().unwrap().clone();
        let procs = self.processes.lock().unwrap();
        let metas = self.meta.lock().unwrap();

        reg.values()
            .map(|dp| {
                let compatible = dp.manifest.is_compatible();
                let enabled = Self::effective_enabled(&dp.manifest, &cfg);
                let autostart = Self::effective_autostart(&dp.manifest, &cfg);
                let settings = Self::effective_settings(&dp.manifest, &cfg);
                let proc_entry = procs.get(&dp.manifest.id);
                let meta_entry = metas.get(&dp.manifest.id);

                let (status, pid, memory_mb, uptime_s, error) = if !compatible {
                    ("incompatible".to_string(), None, None, None, None)
                } else if !enabled {
                    ("disabled".to_string(), None, None, None, None)
                } else if dp.manifest.plugin_type == PluginType::Ui {
                    ("ready".to_string(), None, None, None, None)
                } else if let Some(rs) = proc_entry {
                    let st = meta_entry
                        .map(|m| m.status.clone())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| {
                            if rs.health_ok {
                                "running".to_string()
                            } else {
                                "starting".to_string()
                            }
                        });
                    (
                        st,
                        Some(rs.pid),
                        rs.memory_mb,
                        Some(rs.started_at.elapsed().as_secs()),
                        meta_entry.and_then(|m| m.error.clone()),
                    )
                } else {
                    let st = meta_entry
                        .map(|m| m.status.clone())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| "stopped".to_string());
                    (
                        st,
                        meta_entry.and_then(|m| m.last_pid),
                        meta_entry.and_then(|m| m.last_memory_mb),
                        meta_entry.and_then(|m| m.last_uptime_s),
                        meta_entry.and_then(|m| m.error.clone()),
                    )
                };

                PluginView {
                    manifest: dp.manifest.clone(),
                    enabled,
                    autostart,
                    status,
                    pid,
                    memory_mb,
                    uptime_s,
                    error,
                    source: dp.source.to_string(),
                    compatible,
                    settings,
                    dir: dp.dir.to_string_lossy().to_string(),
                }
            })
            .collect()
    }

    pub fn get_plugin_view(&self, id: &str) -> Result<PluginView> {
        self.list_plugins()
            .into_iter()
            .find(|p| p.manifest.id == id)
            .ok_or_else(|| anyhow::anyhow!("Plugin '{}' not found", id))
    }

    pub fn get_plugin_manifest_and_dir(&self, id: &str) -> Result<(PluginManifest, PathBuf)> {
        let reg = self.registry.lock().unwrap();
        let dp = reg
            .get(id)
            .ok_or_else(|| anyhow::anyhow!("Plugin '{}' not found", id))?;
        Ok((dp.manifest.clone(), dp.dir.clone()))
    }

    pub fn set_plugin_enabled(&self, id: &str, enabled: bool) -> Result<PluginView> {
        let dp = self.lookup_plugin(id)?;
        if enabled && !dp.manifest.is_compatible() {
            bail!(
                "Plugin '{}' is not compatible with {}",
                id,
                host_platform()
            );
        }

        {
            let mut cfg = self.config.lock().unwrap();
            let state = cfg.plugins.entry(id.to_string()).or_default();
            state.enabled = Some(enabled);
            state.hidden = false;
            cfg.save(&self.paths.config_path)?;
        }

        if dp.manifest.plugin_type == PluginType::Service {
            if enabled {
                if let Err(err) = self.start_service(id) {
                    let mut metas = self.meta.lock().unwrap();
                    let m = metas.entry(id.to_string()).or_default();
                    m.status = "error".to_string();
                    m.error = Some(err.to_string());
                    self.push_log(id, "host", format!("Failed to start service: {}", err));
                }
            } else {
                self.stop_service(id, true);
            }
        } else {
            let mut metas = self.meta.lock().unwrap();
            let m = metas.entry(id.to_string()).or_default();
            m.status = if enabled { "ready" } else { "disabled" }.to_string();
            m.error = None;
        }

        self.get_plugin_view(id)
    }

    pub fn set_plugin_autostart(&self, id: &str, autostart: bool) -> Result<PluginView> {
        let _ = self.lookup_plugin(id)?;
        {
            let mut cfg = self.config.lock().unwrap();
            let state = cfg.plugins.entry(id.to_string()).or_default();
            state.autostart = Some(autostart);
            cfg.save(&self.paths.config_path)?;
        }
        self.get_plugin_view(id)
    }

    pub fn set_plugin_settings(&self, id: &str, settings: &Value) -> Result<PluginView> {
        let _ = self.lookup_plugin(id)?;
        let Some(obj) = settings.as_object() else {
            bail!("settings must be a JSON object");
        };
        {
            let mut cfg = self.config.lock().unwrap();
            let state = cfg.plugins.entry(id.to_string()).or_default();
            for (k, v) in obj {
                state.settings.insert(k.clone(), v.clone());
            }
            cfg.save(&self.paths.config_path)?;
        }
        self.get_plugin_view(id)
    }

    pub fn restart_plugin(&self, id: &str) -> Result<PluginView> {
        let dp = self.lookup_plugin(id)?;
        if !dp.manifest.is_compatible() {
            bail!(
                "Plugin '{}' is not compatible with {}",
                id,
                host_platform()
            );
        }

        {
            let mut cfg = self.config.lock().unwrap();
            let state = cfg.plugins.entry(id.to_string()).or_default();
            state.enabled = Some(true);
            state.hidden = false;
            cfg.save(&self.paths.config_path)?;
        }

        if dp.manifest.plugin_type == PluginType::Service {
            self.stop_service(id, true);
            {
                let mut metas = self.meta.lock().unwrap();
                let m = metas.entry(id.to_string()).or_default();
                m.restart_count = 0;
                m.next_restart_at = None;
                m.error = None;
            }
            if let Err(err) = self.start_service(id) {
                let mut metas = self.meta.lock().unwrap();
                let m = metas.entry(id.to_string()).or_default();
                m.status = "error".to_string();
                m.error = Some(err.to_string());
                self.push_log(id, "host", format!("Restart failed: {}", err));
            }
        }

        self.get_plugin_view(id)
    }

    pub fn restart_running_services(&self) {
        let ids: Vec<String> = self
            .list_plugins()
            .into_iter()
            .filter(|p| {
                p.compatible
                    && p.enabled
                    && p.manifest.plugin_type == PluginType::Service
            })
            .map(|p| p.manifest.id)
            .collect();
        for id in ids {
            let _ = self.restart_plugin(&id);
        }
    }

    pub fn autostart_enabled_plugins(&self) {
        let to_start: Vec<String> = self
            .list_plugins()
            .into_iter()
            .filter(|p| {
                p.compatible
                    && p.enabled
                    && p.autostart
                    && p.manifest.plugin_type == PluginType::Service
            })
            .map(|p| p.manifest.id)
            .collect();

        for id in to_start {
            self.push_log(&id, "host", "Autostarting plugin service...");
            if let Err(err) = self.start_service(&id) {
                let mut metas = self.meta.lock().unwrap();
                let m = metas.entry(id.clone()).or_default();
                m.status = "error".to_string();
                m.error = Some(err.to_string());
                self.push_log(&id, "host", format!("Autostart failed: {}", err));
            }
        }
    }

    fn lookup_plugin(&self, id: &str) -> Result<DiscoveredPlugin> {
        if !is_valid_plugin_id(id) {
            bail!("Invalid plugin id '{}'", id);
        }
        self.registry
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("Plugin '{}' not found", id))
    }

    pub fn start_service(&self, id: &str) -> Result<()> {
        // Already running?
        {
            let mut procs = self.processes.lock().unwrap();
            if let Some(rs) = procs.get_mut(id) {
                if let Ok(None) = rs.child.try_wait() {
                    return Ok(());
                }
                procs.remove(id);
            }
        }

        let dp = self.lookup_plugin(id)?;
        let Some(ref svc) = dp.manifest.service else {
            bail!("Plugin '{}' has no service definition", id);
        };
        let Some(raw_cmd) = svc.command_for_host() else {
            bail!(
                "Plugin '{}' defines no service command for '{}'",
                id,
                host_platform()
            );
        };

        let cfg = self.config.lock().unwrap().clone();
        let settings = Self::effective_settings(&dp.manifest, &cfg);
        let data_dir = self.paths.plugin_data_dir(id);
        fs::create_dir_all(&data_dir)?;

        let expanded: Vec<String> = raw_cmd
            .iter()
            .map(|part| interpolate_template(part, &dp.dir, &data_dir, &settings))
            .collect();
        let program = &expanded[0];
        let args = &expanded[1..];

        let cwd = match svc.cwd.as_deref() {
            Some(rel) if !rel.is_empty() && rel != "." => dp.dir.join(rel),
            _ => dp.dir.clone(),
        };

        let mut cmd = Command::new(program);
        cmd.args(args)
            .current_dir(&cwd)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        configure_quiet(&mut cmd);

        #[cfg(unix)]
        {
            cmd.process_group(0);
        }

        cmd.env("FORGE_PLUGIN_ID", id);
        cmd.env("FORGE_PLUGIN_DIR", dp.dir.to_string_lossy().as_ref());
        cmd.env("FORGE_DATA_DIR", data_dir.to_string_lossy().as_ref());
        cmd.env("FORGE_HOST_PLATFORM", host_platform());

        for (k, v) in &svc.env {
            let interpolated = interpolate_template(v, &dp.dir, &data_dir, &settings);
            cmd.env(k, interpolated);
        }

        let mut child = cmd.spawn().with_context(|| {
            format!(
                "Failed to spawn '{}' for plugin '{}' (cwd: {})",
                program,
                id,
                cwd.display()
            )
        })?;
        let pid = child.id();

        let log_buf = self.log_buffer(id);
        if let Some(stdout) = child.stdout.take() {
            let buf = log_buf.clone();
            std::thread::spawn(move || {
                let reader = BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    push_log_to_buf(&buf, "stdout", line);
                }
            });
        }
        if let Some(stderr) = child.stderr.take() {
            let buf = log_buf.clone();
            std::thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    push_log_to_buf(&buf, "stderr", line);
                }
            });
        }

        push_log_to_buf(
            &log_buf,
            "host",
            format!("Started service PID {} ({})", pid, expanded.join(" ")),
        );

        let initial_status = if svc.health_url.is_some() {
            "starting"
        } else {
            "running"
        };

        self.processes.lock().unwrap().insert(
            id.to_string(),
            RunningService {
                child,
                pid,
                started_at: Instant::now(),
                health_ok: svc.health_url.is_none(),
                last_mem_poll: None,
                memory_mb: None,
                intentional_stop: false,
            },
        );

        {
            let mut metas = self.meta.lock().unwrap();
            let m = metas.entry(id.to_string()).or_default();
            m.status = initial_status.to_string();
            m.error = None;
            m.last_pid = Some(pid);
            m.last_uptime_s = Some(0);
            m.next_restart_at = None;
        }

        Ok(())
    }

    pub fn stop_service(&self, id: &str, intentional: bool) {
        let taken = self.processes.lock().unwrap().remove(id);
        if let Some(mut rs) = taken {
            rs.intentional_stop = intentional;
            let pid = rs.pid;
            terminate_process_tree(pid, &mut rs.child);
            self.push_log(
                id,
                "host",
                format!("Terminated service process tree (PID {})", pid),
            );
        }

        let mut metas = self.meta.lock().unwrap();
        let m = metas.entry(id.to_string()).or_default();
        m.last_pid = None;
        m.last_memory_mb = None;
        m.last_uptime_s = None;
        if intentional {
            m.status = "disabled".to_string();
            m.error = None;
            m.restart_count = 0;
            m.next_restart_at = None;
        }
    }

    pub fn shutdown_all(&self) {
        let entries: Vec<(String, RunningService)> = {
            let mut procs = self.processes.lock().unwrap();
            std::mem::take(&mut *procs).into_iter().collect()
        };
        for (id, mut rs) in entries {
            rs.intentional_stop = true;
            terminate_process_tree(rs.pid, &mut rs.child);
            self.push_log(
                &id,
                "host",
                format!("Host shutdown terminated PID {}", rs.pid),
            );
        }
    }

    pub fn install_plugin(&self, source_path: &str) -> Result<PluginView> {
        let src = Path::new(source_path);
        if !src.exists() {
            bail!("Source path does not exist: {}", source_path);
        }

        let mut temp_extract_dir: Option<PathBuf> = None;
        let plugin_root = if src.is_dir() {
            src.to_path_buf()
        } else if src
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.eq_ignore_ascii_case("zip"))
            .unwrap_or(false)
        {
            let tmp_dir = self
                .paths
                .root
                .join(format!(".tmp-install-{}", Utc::now().timestamp_millis()));
            fs::create_dir_all(&tmp_dir)?;
            temp_extract_dir = Some(tmp_dir.clone());
            validate_and_extract_zip(src, &tmp_dir)?;
            find_extracted_plugin_root(&tmp_dir)?
        } else {
            bail!("Plugin source must be a directory or .zip package");
        };

        let result = (|| -> Result<PluginView> {
            let manifest = PluginManifest::load_from_dir(&plugin_root)?;
            let id = manifest.id.clone();

            // Stop existing running service before replacing files.
            self.stop_service(&id, true);

            let dest = self.paths.user_plugins_dir.join(&id);
            let staging = self
                .paths
                .user_plugins_dir
                .join(format!(".staging-{}-{}", id, Utc::now().timestamp_millis()));

            if staging.exists() {
                let _ = fs::remove_dir_all(&staging);
            }
            copy_dir_recursive(&plugin_root, &staging)?;

            if dest.exists() {
                fs::remove_dir_all(&dest)
                    .with_context(|| format!("Failed to replace existing {}", dest.display()))?;
            }
            fs::rename(&staging, &dest)
                .with_context(|| format!("Failed to finalize plugin install at {}", dest.display()))?;

            {
                let mut cfg = self.config.lock().unwrap();
                let entry = cfg.plugins.entry(id.clone()).or_default();
                entry.hidden = false;
                if entry.enabled.is_none() {
                    entry.enabled = Some(manifest.default_enabled);
                }
                if entry.autostart.is_none() {
                    entry.autostart = Some(manifest.default_autostart);
                }
                cfg.save(&self.paths.config_path)?;
            }

            self.reload_registry();
            self.push_log(&id, "host", format!("Installed plugin v{}", manifest.version));
            self.get_plugin_view(&id)
        })();

        if let Some(tmp) = temp_extract_dir {
            let _ = fs::remove_dir_all(&tmp);
        }

        result
    }

    pub fn uninstall_plugin(&self, id: &str, remove_data: bool) -> Result<bool> {
        let dp = self.lookup_plugin(id)?;
        self.stop_service(id, true);

        if dp.source == "user" {
            let target = self.paths.user_plugins_dir.join(id);
            if target.exists() && target.starts_with(&self.paths.user_plugins_dir) {
                fs::remove_dir_all(&target).with_context(|| {
                    format!("Failed to remove user plugin directory {}", target.display())
                })?;
            }
            let mut cfg = self.config.lock().unwrap();
            cfg.plugins.remove(id);
            cfg.save(&self.paths.config_path)?;
        } else {
            // Never delete bundled repo/app files; hide safely in config.
            let mut cfg = self.config.lock().unwrap();
            let entry = cfg.plugins.entry(id.to_string()).or_default();
            entry.enabled = Some(false);
            entry.autostart = Some(false);
            entry.hidden = true;
            cfg.save(&self.paths.config_path)?;
        }

        if remove_data {
            let data_dir = self.paths.plugin_data_dir(id);
            if data_dir.exists() && data_dir.starts_with(&self.paths.data_root) {
                let _ = fs::remove_dir_all(&data_dir);
            }
        }

        self.clear_logs(id);
        self.meta.lock().unwrap().remove(id);
        self.reload_registry();
        Ok(true)
    }

    pub fn resolve_asset(&self, plugin_id: &str, rel_path: &str) -> Result<(Vec<u8>, &'static str)> {
        if !is_valid_plugin_id(plugin_id) {
            bail!("Invalid plugin id");
        }
        let (manifest, plugin_dir) = self.get_plugin_manifest_and_dir(plugin_id)?;
        let effective_rel = if rel_path.is_empty() {
            manifest.entry.as_deref().unwrap_or("ui/index.html")
        } else {
            rel_path
        };

        if !is_safe_relative_path(effective_rel) {
            bail!("Forbidden path");
        }

        let clean_root = strip_windows_verbatim(
            fs::canonicalize(&plugin_dir).context("Plugin directory inaccessible")?,
        );
        let candidate = clean_root.join(effective_rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        let clean_target =
            strip_windows_verbatim(fs::canonicalize(&candidate).context("Asset not found")?);

        if !clean_target.starts_with(&clean_root) || !clean_target.is_file() {
            bail!("Forbidden asset path");
        }

        let bytes = fs::read(&clean_target).context("Failed to read asset")?;
        let mime = mime_for_path(&clean_target);
        Ok((bytes, mime))
    }

    pub fn kv_get(&self, plugin_id: &str, key: &str, fallback: Value) -> Result<Value> {
        let _guard = self.kv_lock.lock().unwrap();
        let map = self.read_kv_map(plugin_id)?;
        Ok(map.get(key).cloned().unwrap_or(fallback))
    }

    pub fn kv_set(&self, plugin_id: &str, key: &str, value: Value) -> Result<()> {
        let _guard = self.kv_lock.lock().unwrap();
        let mut map = self.read_kv_map(plugin_id)?;
        map.insert(key.to_string(), value);
        self.write_kv_map(plugin_id, &map)
    }

    pub fn kv_remove(&self, plugin_id: &str, key: &str) -> Result<()> {
        let _guard = self.kv_lock.lock().unwrap();
        let mut map = self.read_kv_map(plugin_id)?;
        map.remove(key);
        self.write_kv_map(plugin_id, &map)
    }

    fn read_kv_map(&self, plugin_id: &str) -> Result<serde_json::Map<String, Value>> {
        if !is_valid_plugin_id(plugin_id) {
            bail!("Invalid plugin id '{}'", plugin_id);
        }
        let kv_path = self.paths.plugin_data_dir(plugin_id).join("kv.json");
        if !kv_path.exists() {
            return Ok(serde_json::Map::new());
        }
        let raw = fs::read_to_string(&kv_path)?;
        Ok(serde_json::from_str(&raw).unwrap_or_default())
    }

    fn write_kv_map(
        &self,
        plugin_id: &str,
        map: &serde_json::Map<String, Value>,
    ) -> Result<()> {
        let dir = self.paths.plugin_data_dir(plugin_id);
        fs::create_dir_all(&dir)?;
        let kv_path = dir.join("kv.json");
        let tmp = dir.join("kv.json.tmp");
        let encoded = serde_json::to_string_pretty(map)?;
        fs::write(&tmp, encoded)?;
        fs::rename(&tmp, &kv_path)?;
        Ok(())
    }

    pub fn spawn_health_poller(self: &Arc<Self>, app: AppHandle) {
        let mgr = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(HEALTH_POLL_INTERVAL).await;
                let changed = mgr.poll_services_once().await;
                if changed {
                    let _ = app.emit("forge://plugins-changed", serde_json::json!({}));
                }
            }
        });
    }

    async fn poll_services_once(&self) -> bool {
        let mut changed = false;

        // Snapshot enabled service plugins.
        let services: Vec<(String, PluginManifest, bool)> = {
            let cfg = self.config.lock().unwrap();
            let reg = self.registry.lock().unwrap();
            reg.values()
                .filter(|dp| {
                    dp.manifest.plugin_type == PluginType::Service && dp.manifest.is_compatible()
                })
                .map(|dp| {
                    let enabled = Self::effective_enabled(&dp.manifest, &cfg);
                    (dp.manifest.id.clone(), dp.manifest.clone(), enabled)
                })
                .collect()
        };

        let mut health_checks: Vec<(String, String)> = Vec::new();
        let mut mem_polls: Vec<(String, u32)> = Vec::new();
        let mut restart_candidates: Vec<String> = Vec::new();

        {
            let mut procs = self.processes.lock().unwrap();
            let mut metas = self.meta.lock().unwrap();

            for (id, manifest, enabled) in &services {
                if !*enabled {
                    continue;
                }
                let auto_restart = manifest
                    .service
                    .as_ref()
                    .map(|s| s.auto_restart)
                    .unwrap_or(false);
                let health_url = manifest
                    .service
                    .as_ref()
                    .and_then(|s| s.health_url.clone())
                    .filter(|u| !u.trim().is_empty());

                let mut exited_msg: Option<String> = None;
                let mut alive = false;
                let mut started_elapsed = Duration::ZERO;

                if let Some(rs) = procs.get_mut(id) {
                    match rs.child.try_wait() {
                        Ok(None) => {
                            alive = true;
                            started_elapsed = rs.started_at.elapsed();
                            if rs
                                .last_mem_poll
                                .map(|t| t.elapsed() >= MEM_POLL_INTERVAL)
                                .unwrap_or(true)
                            {
                                rs.last_mem_poll = Some(Instant::now());
                                mem_polls.push((id.clone(), rs.pid));
                            }
                            if let Some(ref url) = health_url {
                                health_checks.push((id.clone(), url.clone()));
                            }
                        }
                        Ok(Some(status)) => {
                            if !rs.intentional_stop {
                                exited_msg = Some(format!("Process exited ({})", status));
                            }
                            procs.remove(id);
                        }
                        Err(err) => {
                            exited_msg = Some(format!("Process wait error: {}", err));
                            procs.remove(id);
                        }
                    }
                }

                let m = metas.entry(id.clone()).or_default();
                if let Some(msg) = exited_msg {
                    let prev = m.status.clone();
                    m.status = "error".to_string();
                    m.error = Some(msg.clone());
                    m.last_pid = None;
                    m.last_memory_mb = None;
                    m.last_uptime_s = None;
                    if prev != "error" {
                        changed = true;
                    }
                    self.push_log(id, "host", msg);
                    if auto_restart && m.restart_count < MAX_RESTARTS {
                        let backoff_s = match m.restart_count {
                            0 => 2,
                            1 => 4,
                            2 => 8,
                            3 => 16,
                            _ => 30,
                        };
                        m.restart_count += 1;
                        m.next_restart_at =
                            Some(Instant::now() + Duration::from_secs(backoff_s));
                    }
                } else if !alive && auto_restart {
                    if let Some(when) = m.next_restart_at {
                        if Instant::now() >= when {
                            m.next_restart_at = None;
                            restart_candidates.push(id.clone());
                        }
                    }
                } else if alive && health_url.is_none() && m.status != "running" {
                    m.status = "running".to_string();
                    m.error = None;
                    changed = true;
                } else if alive && health_url.is_some() && started_elapsed < STARTUP_GRACE {
                    // Leave as starting until health probe completes.
                }
            }
        }

        // Poll health URLs outside locks.
        for (id, url) in health_checks {
            let ok = match self.http_client.get(&url).send().await {
                Ok(resp) => resp.status().is_success(),
                Err(_) => false,
            };

            let mut procs = self.processes.lock().unwrap();
            let mut metas = self.meta.lock().unwrap();
            let Some(rs) = procs.get_mut(&id) else {
                continue;
            };
            rs.health_ok = ok;
            let elapsed = rs.started_at.elapsed();
            let m = metas.entry(id.clone()).or_default();
            let prev = m.status.clone();

            if ok {
                m.status = "running".to_string();
                m.error = None;
                m.restart_count = 0;
            } else if elapsed < STARTUP_GRACE {
                m.status = "starting".to_string();
            } else {
                m.status = "error".to_string();
                m.error = Some(format!("Health check failed: {}", url));
            }
            if m.status != prev {
                changed = true;
            }
        }

        // Poll memory usage outside locks.
        if !mem_polls.is_empty() {
            let results = tokio::task::spawn_blocking(move || {
                mem_polls
                    .into_iter()
                    .map(|(id, pid)| (id, read_process_memory_mb(pid)))
                    .collect::<Vec<_>>()
            })
            .await
            .unwrap_or_default();

            let mut procs = self.processes.lock().unwrap();
            for (id, mem) in results {
                if let Some(rs) = procs.get_mut(&id) {
                    if rs.memory_mb != mem {
                        rs.memory_mb = mem;
                        changed = true;
                    }
                }
            }
        }

        // Execute scheduled auto-restarts.
        for id in restart_candidates {
            self.push_log(&id, "host", "Auto-restarting crashed service...");
            if let Err(err) = self.start_service(&id) {
                let mut metas = self.meta.lock().unwrap();
                let m = metas.entry(id.clone()).or_default();
                m.status = "error".to_string();
                m.error = Some(err.to_string());
                self.push_log(&id, "host", format!("Auto-restart failed: {}", err));
            }
            changed = true;
        }

        changed
    }
}

fn push_log_to_buf(buf: &Arc<Mutex<VecDeque<LogLine>>>, stream: &str, text: String) {
    let mut guard = buf.lock().unwrap();
    if guard.len() >= MAX_LOG_LINES {
        guard.pop_front();
    }
    guard.push_back(LogLine {
        ts: Utc::now().format("%H:%M:%S").to_string(),
        stream: stream.to_string(),
        text,
    });
}

fn scan_plugins_dir(dir: &Path, source: &'static str) -> Vec<DiscoveredPlugin> {
    let mut found = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return found;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let manifest_path = path.join("manifest.json");
        if !manifest_path.is_file() {
            continue;
        }
        match PluginManifest::load_from_dir(&path) {
            Ok(manifest) => {
                found.push(DiscoveredPlugin {
                    manifest,
                    dir: strip_windows_verbatim(
                        fs::canonicalize(&path).unwrap_or_else(|_| path.clone()),
                    ),
                    source,
                });
            }
            Err(err) => {
                eprintln!(
                    "[FORGE] Skipping invalid plugin at {}: {}",
                    path.display(),
                    err
                );
            }
        }
    }
    found
}

fn terminate_process_tree(pid: u32, child: &mut Child) {
    #[cfg(target_os = "windows")]
    {
        let pid_str = pid.to_string();
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &pid_str, "/T", "/F"]);
        configure_quiet(&mut cmd);
        let _ = cmd.output();
        let _ = child.wait();
    }

    #[cfg(unix)]
    {
        let pgid = format!("-{}", pid);
        let _ = Command::new("kill").args(["-TERM", &pgid]).output();
        let deadline = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = Command::new("kill").args(["-KILL", &pgid]).output();
        let _ = child.wait();
    }
}

fn read_process_memory_mb(pid: u32) -> Option<f64> {
    #[cfg(target_os = "windows")]
    {
        let filter = format!("PID eq {}", pid);
        let mut cmd = Command::new("tasklist");
        cmd.args(["/FI", &filter, "/FO", "CSV", "/NH"]);
        configure_quiet(&mut cmd);
        let output = cmd.output().ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let line = text.lines().next()?;
        if !line.starts_with('"') {
            return None;
        }
        let mem_col = line.rsplit("\",\"").next()?.trim_end_matches('"');
        let digits: String = mem_col.chars().filter(|c| c.is_ascii_digit()).collect();
        let kb = digits.parse::<f64>().ok()?;
        return Some((kb / 1024.0 * 10.0).round() / 10.0);
    }

    #[cfg(unix)]
    {
        let pid_str = pid.to_string();
        let output = Command::new("ps")
            .args(["-o", "rss=", "-p", &pid_str])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let kb = String::from_utf8_lossy(&output.stdout)
            .trim()
            .parse::<f64>()
            .ok()?;
        return Some((kb / 1024.0 * 10.0).round() / 10.0);
    }
}

fn validate_and_extract_zip(zip_path: &Path, dest_dir: &Path) -> Result<()> {
    #[cfg(target_os = "windows")]
    {
        let mut list_cmd = Command::new("powershell");
        list_cmd
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Add-Type -AssemblyName System.IO.Compression.FileSystem; $z = [IO.Compression.ZipFile]::OpenRead($env:FORGE_ZIP); try { $z.Entries | ForEach-Object { $_.FullName } } finally { $z.Dispose() }",
            ])
            .env("FORGE_ZIP", zip_path);
        configure_quiet(&mut list_cmd);
        let list_out = list_cmd
            .output()
            .context("Failed to inspect .zip archive")?;
        if !list_out.status.success() {
            bail!(
                "Invalid .zip archive: {}",
                String::from_utf8_lossy(&list_out.stderr).trim()
            );
        }
        for entry in String::from_utf8_lossy(&list_out.stdout).lines() {
            let trimmed = entry.trim();
            if trimmed.is_empty() {
                continue;
            }
            if !is_safe_relative_path(trimmed) {
                bail!("Archive contains unsafe path entry '{}'", trimmed);
            }
        }

        let mut ext_cmd = Command::new("powershell");
        ext_cmd
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Expand-Archive -LiteralPath $env:FORGE_ZIP -DestinationPath $env:FORGE_DEST -Force",
            ])
            .env("FORGE_ZIP", zip_path)
            .env("FORGE_DEST", dest_dir);
        configure_quiet(&mut ext_cmd);
        let ext_out = ext_cmd
            .output()
            .context("Failed to extract .zip archive")?;
        if !ext_out.status.success() {
            bail!(
                "Failed to extract .zip: {}",
                String::from_utf8_lossy(&ext_out.stderr).trim()
            );
        }
        return Ok(());
    }

    #[cfg(not(target_os = "windows"))]
    {
        let list_out = Command::new("unzip")
            .args(["-Z1", "--"])
            .arg(zip_path)
            .output()
            .context("Failed to run unzip -Z1")?;
        if !list_out.status.success() {
            bail!(
                "Invalid .zip archive: {}",
                String::from_utf8_lossy(&list_out.stderr).trim()
            );
        }
        for entry in String::from_utf8_lossy(&list_out.stdout).lines() {
            let trimmed = entry.trim();
            if trimmed.is_empty() {
                continue;
            }
            if !is_safe_relative_path(trimmed) {
                bail!("Archive contains unsafe path entry '{}'", trimmed);
            }
        }

        let ext_out = Command::new("unzip")
            .args(["-q", "-o", "--"])
            .arg(zip_path)
            .arg("-d")
            .arg(dest_dir)
            .output()
            .context("Failed to run unzip")?;
        if !ext_out.status.success() {
            bail!(
                "Failed to extract .zip: {}",
                String::from_utf8_lossy(&ext_out.stderr).trim()
            );
        }
        return Ok(());
    }
}

fn find_extracted_plugin_root(extract_dir: &Path) -> Result<PathBuf> {
    if extract_dir.join("manifest.json").is_file() {
        return Ok(extract_dir.to_path_buf());
    }
    let mut dirs = Vec::new();
    for entry in fs::read_dir(extract_dir)? {
        let entry = entry?;
        let p = entry.path();
        if p.is_dir() && p.file_name().and_then(|n| n.to_str()) != Some("__MACOSX") {
            dirs.push(p);
        }
    }
    if dirs.len() == 1 && dirs[0].join("manifest.json").is_file() {
        return Ok(dirs.remove(0));
    }
    bail!("Archive does not contain a valid manifest.json at root or single top-level folder")
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<()> {
    let canonical_src = fs::canonicalize(src)?;
    fs::create_dir_all(dst)?;
    for entry in WalkDir::new(src).follow_links(false) {
        let entry = entry?;
        let path = entry.path();
        if entry.file_type().is_symlink() {
            let target = fs::canonicalize(path)?;
            if !target.starts_with(&canonical_src) {
                bail!("Refusing to copy symlink escaping plugin root: {}", path.display());
            }
        }
        let rel = path.strip_prefix(src)?;
        if rel.as_os_str().is_empty() {
            continue;
        }
        let target_path = dst.join(rel);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&target_path)?;
        } else if entry.file_type().is_file() {
            if let Some(parent) = target_path.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::copy(path, &target_path)?;
        }
    }
    Ok(())
}

fn mime_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") => "application/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("wasm") => "application/wasm",
        Some("ico") => "image/x-icon",
        Some("txt") => "text/plain; charset=utf-8",
        Some("md") => "text/markdown; charset=utf-8",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        _ => "application/octet-stream",
    }
}
