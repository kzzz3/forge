use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const DEFAULT_PROXY_URL: &str = "http://127.0.0.1:7897";

#[derive(Debug, Clone)]
pub struct ForgePaths {
    pub root: PathBuf,
    pub config_path: PathBuf,
    pub user_plugins_dir: PathBuf,
    pub data_root: PathBuf,
    pub bundled_plugins_dir: PathBuf,
}

impl ForgePaths {
    pub fn discover() -> Self {
        let home = dirs::home_dir()
            .or_else(dirs::data_local_dir)
            .unwrap_or_else(|| PathBuf::from("."));
        let root = home.join(".forge");
        let config_path = root.join("config.json");
        let user_plugins_dir = root.join("plugins");
        let data_root = root.join("data");
        let bundled_plugins_dir = discover_bundled_plugins_dir();

        Self {
            root,
            config_path,
            user_plugins_dir,
            data_root,
            bundled_plugins_dir,
        }
    }

    pub fn ensure_dirs(&self) -> Result<()> {
        fs::create_dir_all(&self.root)
            .with_context(|| format!("create_dir_all root: {}", self.root.display()))?;
        fs::create_dir_all(&self.user_plugins_dir)
            .with_context(|| format!("create_dir_all user_plugins_dir: {}", self.user_plugins_dir.display()))?;
        fs::create_dir_all(&self.data_root)
            .with_context(|| format!("create_dir_all data_root: {}", self.data_root.display()))?;
        Ok(())
    }

    pub fn plugin_data_dir(&self, plugin_id: &str) -> PathBuf {
        self.data_root.join(plugin_id)
    }
}

fn discover_bundled_plugins_dir() -> PathBuf {
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("plugins"));
            // macOS .app bundle: Contents/MacOS/forge -> Contents/Resources/plugins
            candidates.push(exe_dir.join("..").join("Resources").join("plugins"));
            // Linux FHS layout fallback
            candidates.push(exe_dir.join("..").join("lib").join("forge").join("plugins"));
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("plugins"));
    }

    #[cfg(debug_assertions)]
    {
        candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("plugins"));
    }

    for candidate in &candidates {
        if candidate.is_dir() {
            return normalize_clean(candidate);
        }
    }

    candidates
        .into_iter()
        .next()
        .unwrap_or_else(|| PathBuf::from("plugins"))
}

fn normalize_clean(p: &Path) -> PathBuf {
    fs::canonicalize(p)
        .map(strip_windows_verbatim)
        .unwrap_or_else(|_| p.to_path_buf())
}

#[cfg(target_os = "windows")]
pub fn strip_windows_verbatim(path: PathBuf) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{}", stripped))
    } else if let Some(stripped) = s.strip_prefix(r"\\?\") {
        PathBuf::from(stripped)
    } else {
        path
    }
}

#[cfg(not(target_os = "windows"))]
pub fn strip_windows_verbatim(path: PathBuf) -> PathBuf {
    path
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PluginStateConfig {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub autostart: Option<bool>,
    #[serde(default)]
    pub settings: serde_json::Map<String, serde_json::Value>,
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ForgeConfig {
    #[serde(default = "default_proxy_url")]
    pub proxy_url: String,
    #[serde(default)]
    pub launch_minimized: bool,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub plugins: BTreeMap<String, PluginStateConfig>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

fn default_proxy_url() -> String {
    DEFAULT_PROXY_URL.to_string()
}

fn default_theme() -> String {
    "dark".to_string()
}

impl Default for ForgeConfig {
    fn default() -> Self {
        Self {
            proxy_url: default_proxy_url(),
            launch_minimized: false,
            theme: default_theme(),
            plugins: BTreeMap::new(),
            extra: BTreeMap::new(),
        }
    }
}

impl ForgeConfig {
    pub fn load(path: &Path) -> Self {
        match fs::read_to_string(path) {
            Ok(raw) => serde_json::from_str::<ForgeConfig>(&raw).unwrap_or_default(),
            Err(_) => Self::default(),
        }
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let encoded = serde_json::to_string_pretty(self).context("Serialize config failed")?;
        let tmp_path = path.with_extension("json.tmp");
        fs::write(&tmp_path, encoded)
            .with_context(|| format!("Failed to write {}", tmp_path.display()))?;
        fs::rename(&tmp_path, path)
            .with_context(|| format!("Failed to replace {}", path.display()))?;
        Ok(())
    }

    pub fn apply_patch(&mut self, patch: &serde_json::Value) {
        let Some(obj) = patch.as_object() else {
            return;
        };
        for (key, value) in obj {
            match key.as_str() {
                "proxy_url" => {
                    if let Some(s) = value.as_str() {
                        self.proxy_url = s.trim().to_string();
                    }
                }
                "launch_minimized" => {
                    if let Some(b) = value.as_bool() {
                        self.launch_minimized = b;
                    }
                }
                "theme" => {
                    if let Some(s) = value.as_str() {
                        self.theme = s.trim().to_string();
                    }
                }
                "plugins" => {
                    if let Some(pmap) = value.as_object() {
                        for (pid, pval) in pmap {
                            let entry = self.plugins.entry(pid.clone()).or_default();
                            if let Some(pobj) = pval.as_object() {
                                if let Some(b) = pobj.get("enabled").and_then(|v| v.as_bool()) {
                                    entry.enabled = Some(b);
                                }
                                if let Some(b) = pobj.get("autostart").and_then(|v| v.as_bool()) {
                                    entry.autostart = Some(b);
                                }
                                if let Some(b) = pobj.get("hidden").and_then(|v| v.as_bool()) {
                                    entry.hidden = b;
                                }
                                if let Some(smap) =
                                    pobj.get("settings").and_then(|v| v.as_object())
                                {
                                    for (sk, sv) in smap {
                                        entry.settings.insert(sk.clone(), sv.clone());
                                    }
                                }
                            }
                        }
                    }
                }
                other => {
                    self.extra.insert(other.to_string(), value.clone());
                }
            }
        }
    }
}
