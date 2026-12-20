use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Component, Path};

pub const KNOWN_PERMISSIONS: &[&str] = &[
    "storage",
    "clipboard",
    "toast",
    "notify",
    "env_doctor",
    "port_radar",
    "mnemon_read",
    "fs_fix",
    "service_proxy",
    "open_path",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PluginType {
    Ui,
    Service,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct ServiceSpec {
    #[serde(default)]
    pub command: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub health_url: Option<String>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub auto_restart: bool,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

impl ServiceSpec {
    pub fn command_for_host(&self) -> Option<&[String]> {
        let os = host_platform();
        if let Some(cmd) = self.command.get(os) {
            if !cmd.is_empty() {
                return Some(cmd.as_slice());
            }
        }
        if os != "windows" {
            if let Some(cmd) = self.command.get("unix") {
                if !cmd.is_empty() {
                    return Some(cmd.as_slice());
                }
            }
        }
        if let Some(cmd) = self.command.get("default") {
            if !cmd.is_empty() {
                return Some(cmd.as_slice());
            }
        }
        None
    }

    pub fn resolved_port(&self) -> Option<u16> {
        if let Some(p) = self.port {
            if p > 0 {
                return Some(p);
            }
        }
        if let Some(ref url_str) = self.health_url {
            if let Ok(parsed) = url::Url::parse(url_str) {
                return parsed.port_or_known_default();
            }
        }
        None
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SettingSchemaItem {
    pub key: String,
    pub label: String,
    #[serde(rename = "type", default = "default_setting_type")]
    pub field_type: String,
    #[serde(default)]
    pub default: serde_json::Value,
    #[serde(default)]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub options: Option<Vec<serde_json::Value>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PluginManifest {
    pub manifest_version: u32,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub zh: Option<String>,
    pub version: String,
    #[serde(rename = "type")]
    pub plugin_type: PluginType,
    #[serde(default = "default_category")]
    pub category: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_icon")]
    pub icon: String,
    #[serde(default = "default_accent")]
    pub accent: String,
    #[serde(default = "default_platforms")]
    pub platforms: Vec<String>,
    #[serde(default)]
    pub default_enabled: bool,
    #[serde(default)]
    pub default_autostart: bool,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub entry: Option<String>,
    #[serde(default)]
    pub service: Option<ServiceSpec>,
    #[serde(default)]
    pub settings_schema: Vec<SettingSchemaItem>,
}

fn default_setting_type() -> String {
    "text".to_string()
}

fn default_category() -> String {
    "util".to_string()
}

fn default_icon() -> String {
    "box".to_string()
}

fn default_accent() -> String {
    "#55D6BE".to_string()
}

fn default_platforms() -> Vec<String> {
    vec![
        "windows".to_string(),
        "macos".to_string(),
        "linux".to_string(),
    ]
}

pub fn host_platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}

pub fn host_arch() -> &'static str {
    std::env::consts::ARCH
}

/// Validates plugin id against `^[a-z0-9][a-z0-9_-]{0,31}$`.
pub fn is_valid_plugin_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > 32 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'_' || *b == b'-')
}

pub fn is_safe_relative_path(raw: &str) -> bool {
    if raw.is_empty() || raw.contains('\0') {
        return false;
    }
    let normalized = raw.replace('\\', "/");
    if normalized.starts_with('/') {
        return false;
    }
    // Reject Windows drive prefix like "C:/..." or "C:"
    let bytes = normalized.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return false;
    }
    for comp in Path::new(&normalized).components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return false,
            Component::CurDir | Component::Normal(_) => {}
        }
    }
    true
}

impl PluginManifest {
    pub fn load_from_dir(dir: &Path) -> Result<Self> {
        let manifest_path = dir.join("manifest.json");
        let raw = fs::read_to_string(&manifest_path)
            .with_context(|| format!("Failed to read {}", manifest_path.display()))?;
        let manifest: PluginManifest = serde_json::from_str(&raw)
            .with_context(|| format!("Invalid JSON in {}", manifest_path.display()))?;
        manifest.validate()?;
        Ok(manifest)
    }

    pub fn validate(&self) -> Result<()> {
        if self.manifest_version != 1 {
            bail!(
                "Unsupported manifest_version {} (expected 1)",
                self.manifest_version
            );
        }
        if !is_valid_plugin_id(&self.id) {
            bail!(
                "Invalid plugin id '{}' (must match ^[a-z0-9][a-z0-9_-]{{0,31}}$)",
                self.id
            );
        }
        if self.name.trim().is_empty() {
            bail!("Plugin '{}' has an empty name", self.id);
        }
        if self.version.trim().is_empty() {
            bail!("Plugin '{}' has an empty version", self.id);
        }
        if let Some(ref entry) = self.entry {
            if !is_safe_relative_path(entry) {
                bail!("Plugin '{}' has unsafe entry path '{}'", self.id, entry);
            }
        }
        if self.plugin_type == PluginType::Service && self.service.is_none() {
            bail!(
                "Service plugin '{}' must define a 'service' configuration block",
                self.id
            );
        }
        if let Some(ref svc) = self.service {
            if let Some(ref cwd) = svc.cwd {
                if !cwd.is_empty() && cwd != "." && !is_safe_relative_path(cwd) {
                    bail!(
                        "Plugin '{}' has unsafe service.cwd '{}'",
                        self.id,
                        cwd
                    );
                }
            }
        }
        for perm in &self.permissions {
            if !KNOWN_PERMISSIONS.contains(&perm.as_str()) {
                eprintln!(
                    "[FORGE] Notice: plugin '{}' declares unknown permission '{}'",
                    self.id, perm
                );
            }
        }
        Ok(())
    }

    pub fn is_compatible(&self) -> bool {
        if self.platforms.is_empty() {
            return true;
        }
        let host = host_platform();
        self.platforms
            .iter()
            .any(|p| p.eq_ignore_ascii_case(host) || p.eq_ignore_ascii_case("all"))
    }

    pub fn has_permission(&self, perm: &str) -> bool {
        self.permissions.iter().any(|p| p == perm)
    }

    pub fn default_settings(&self) -> serde_json::Map<String, serde_json::Value> {
        let mut map = serde_json::Map::new();
        for item in &self.settings_schema {
            map.insert(item.key.clone(), item.default.clone());
        }
        map
    }
}

/// Expands `${PLUGIN_DIR}`, `${DATA_DIR}`, `${HOST_PLATFORM}`, and `${SETTING:<key>}`.
pub fn interpolate_template(
    input: &str,
    plugin_dir: &Path,
    data_dir: &Path,
    settings: &serde_json::Map<String, serde_json::Value>,
) -> String {
    let mut out = input
        .replace("${PLUGIN_DIR}", &plugin_dir.to_string_lossy())
        .replace("${DATA_DIR}", &data_dir.to_string_lossy())
        .replace("${HOST_PLATFORM}", host_platform());

    while let Some(start) = out.find("${SETTING:") {
        let rest = &out[start + "${SETTING:".len()..];
        let Some(end) = rest.find('}') else {
            break;
        };
        let key = &rest[..end];
        let replacement = match settings.get(key) {
            Some(serde_json::Value::String(s)) => s.clone(),
            Some(serde_json::Value::Bool(b)) => b.to_string(),
            Some(serde_json::Value::Number(n)) => n.to_string(),
            Some(serde_json::Value::Null) | None => String::new(),
            Some(other) => other.to_string(),
        };
        let full_end = start + "${SETTING:".len() + end + 1;
        out.replace_range(start..full_end, &replacement);
    }

    out
}
