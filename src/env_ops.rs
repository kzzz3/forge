use anyhow::{bail, Context, Result};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use walkdir::WalkDir;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn configure_quiet(cmd: &mut Command) {
    cmd.stdin(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn run_cmd_capture(program: &str, args: &[&str]) -> Option<(bool, String, String)> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    configure_quiet(&mut cmd);
    let output = cmd.output().ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    Some((output.status.success(), stdout, stderr))
}

fn probe_runtime(name: &str, candidates: &[&str], args: &[&str]) -> Value {
    for bin in candidates {
        if let Some((ok, stdout, stderr)) = run_cmd_capture(bin, args) {
            let combined = if !stdout.trim().is_empty() {
                stdout.trim()
            } else {
                stderr.trim()
            };
            let first_line = combined.lines().next().unwrap_or("").trim().to_string();
            if ok || !first_line.is_empty() {
                return json!({
                    "name": name,
                    "binary": bin,
                    "available": ok,
                    "version": first_line,
                });
            }
        }
    }
    json!({
        "name": name,
        "binary": candidates.first().copied().unwrap_or(name),
        "available": false,
        "version": Value::Null,
    })
}

fn redact_secret_line(line: &str) -> String {
    let lower = line.to_ascii_lowercase();
    let markers = [
        "token:",
        "token ",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "ghr_",
        "github_pat_",
        "authorization:",
        "bearer ",
        "secret",
        "password",
    ];
    if markers.iter().any(|m| lower.contains(m)) {
        if let Some((prefix, _)) = line.split_once(':') {
            return format!("{}: [REDACTED]", prefix);
        }
        return "[REDACTED]".to_string();
    }
    line.to_string()
}

pub async fn probe_proxy(proxy_url: &str, urls: Option<Vec<String>>) -> Value {
    let target_urls = urls
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| {
            vec![
                "https://api.github.com/zen".to_string(),
                "https://www.google.com/generate_204".to_string(),
            ]
        });

    let trimmed = proxy_url.trim();
    let mut builder = reqwest::Client::builder().timeout(Duration::from_secs(5));
    let mode = if trimmed.is_empty() {
        builder = builder.no_proxy();
        "direct"
    } else {
        match url::Url::parse(trimmed) {
            Ok(parsed) => {
                let scheme = parsed.scheme().to_ascii_lowercase();
                if !matches!(scheme.as_str(), "http" | "https" | "socks5" | "socks5h") {
                    return json!({
                        "proxy_url": trimmed,
                        "mode": "invalid",
                        "reachable": false,
                        "error": format!("Unsupported proxy scheme '{}'", scheme),
                        "results": []
                    });
                }
                match reqwest::Proxy::all(trimmed) {
                    Ok(proxy) => {
                        builder = builder.proxy(proxy);
                        "proxy"
                    }
                    Err(err) => {
                        return json!({
                            "proxy_url": trimmed,
                            "mode": "invalid",
                            "reachable": false,
                            "error": err.to_string(),
                            "results": []
                        });
                    }
                }
            }
            Err(err) => {
                return json!({
                    "proxy_url": trimmed,
                    "mode": "invalid",
                    "reachable": false,
                    "error": err.to_string(),
                    "results": []
                });
            }
        }
    };

    let client = match builder.build() {
        Ok(c) => c,
        Err(err) => {
            return json!({
                "proxy_url": trimmed,
                "mode": mode,
                "reachable": false,
                "error": err.to_string(),
                "results": []
            });
        }
    };

    let mut results = Vec::new();
    let mut any_ok = false;

    for target in target_urls {
        let start = Instant::now();
        match client
            .get(&target)
            .header("User-Agent", "FORGE-EnvDoctor/1.0")
            .send()
            .await
        {
            Ok(resp) => {
                let latency_ms = start.elapsed().as_millis() as u64;
                let status = resp.status().as_u16();
                let ok = resp.status().is_success();
                if ok {
                    any_ok = true;
                }
                results.push(json!({
                    "url": target,
                    "ok": ok,
                    "status": status,
                    "latency_ms": latency_ms,
                    "error": Value::Null
                }));
            }
            Err(err) => {
                let latency_ms = start.elapsed().as_millis() as u64;
                results.push(json!({
                    "url": target,
                    "ok": false,
                    "status": Value::Null,
                    "latency_ms": latency_ms,
                    "error": err.to_string()
                }));
            }
        }
    }

    json!({
        "proxy_url": trimmed,
        "mode": mode,
        "reachable": any_ok,
        "error": Value::Null,
        "results": results
    })
}

pub async fn env_summary(proxy_url: String) -> Value {
    let probe_url = proxy_url.clone();
    let sys_future = tokio::task::spawn_blocking(|| {
        let npm_bins: &[&str] = if cfg!(target_os = "windows") {
            &["npm.cmd", "npm"]
        } else {
            &["npm"]
        };
        let python_bins: &[&str] = if cfg!(target_os = "windows") {
            &["python", "python3", "py"]
        } else {
            &["python3", "python"]
        };

        let runtimes = vec![
            probe_runtime("node", &["node"], &["--version"]),
            probe_runtime("npm", npm_bins, &["--version"]),
            probe_runtime("python", python_bins, &["--version"]),
            probe_runtime("rustc", &["rustc"], &["--version"]),
            probe_runtime("cargo", &["cargo"], &["--version"]),
            probe_runtime("go", &["go"], &["version"]),
            probe_runtime("git", &["git"], &["--version"]),
            probe_runtime("gh", &["gh"], &["--version"]),
            probe_runtime("ffmpeg", &["ffmpeg"], &["-version"]),
        ];

        let git_name = run_cmd_capture("git", &["config", "--global", "user.name"])
            .filter(|(ok, out, _)| *ok && !out.trim().is_empty())
            .map(|(_, out, _)| out.trim().to_string());
        let git_email = run_cmd_capture("git", &["config", "--global", "user.email"])
            .filter(|(ok, out, _)| *ok && !out.trim().is_empty())
            .map(|(_, out, _)| out.trim().to_string());

        let gh_info = match run_cmd_capture("gh", &["auth", "status"]) {
            Some((ok, stdout, stderr)) => {
                let mut lines: Vec<String> = stdout
                    .lines()
                    .chain(stderr.lines())
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .map(redact_secret_line)
                    .collect();
                lines.truncate(20);
                json!({
                    "installed": true,
                    "logged_in": ok,
                    "status_lines": lines
                })
            }
            None => json!({
                "installed": false,
                "logged_in": false,
                "status_lines": ["gh CLI not found in PATH"]
            }),
        };

        (runtimes, git_name, git_email, gh_info)
    });

    let proxy = probe_proxy(&probe_url, None).await;
    let (runtimes, git_name, git_email, gh_info) = sys_future
        .await
        .unwrap_or_else(|_| (Vec::new(), None, None, json!({ "installed": false, "logged_in": false, "status_lines": [] })));

    json!({
        "platform": crate::manifest::host_platform(),
        "arch": crate::manifest::host_arch(),
        "runtimes": runtimes,
        "git": {
            "user_name": git_name,
            "user_email": git_email
        },
        "gh": gh_info,
        "proxy": proxy
    })
}

fn is_skipped_dir_name(name: &str) -> bool {
    matches!(
        name,
        ".git" | "node_modules" | "target" | "dist" | ".venv" | "__pycache__"
    )
}

fn is_script_ext(ext: &str) -> bool {
    matches!(ext, "bat" | "cmd" | "ps1" | "sh" | "zsh")
}

fn detect_eol(bytes: &[u8]) -> &'static str {
    let mut has_crlf = false;
    let mut has_lf_only = false;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
            has_crlf = true;
            i += 2;
            continue;
        }
        if bytes[i] == b'\n' {
            has_lf_only = true;
        }
        i += 1;
    }
    match (has_crlf, has_lf_only) {
        (true, true) => "mixed",
        (true, false) => "crlf",
        (false, true) => "lf",
        (false, false) => "none",
    }
}

pub fn scan_scripts(dir: &str) -> Result<Value> {
    let root = Path::new(dir);
    if !root.is_dir() {
        bail!("Directory does not exist: {}", dir);
    }

    let mut total_scanned = 0usize;
    let mut issue_count = 0usize;
    let mut files = Vec::new();
    const MAX_FILES: usize = 500;
    const MAX_BYTES: u64 = 2 * 1024 * 1024;

    let walker = WalkDir::new(root)
        .max_depth(4)
        .into_iter()
        .filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            if entry.file_type().is_dir() {
                if let Some(name) = entry.file_name().to_str() {
                    return !is_skipped_dir_name(name);
                }
            }
            true
        });

    for entry in walker.flatten() {
        if total_scanned >= MAX_FILES {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if !is_script_ext(&ext) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() > MAX_BYTES {
            continue;
        }
        let Ok(bytes) = fs::read(path) else {
            continue;
        };

        total_scanned += 1;
        let has_bom = bytes.starts_with(&[0xEF, 0xBB, 0xBF]);
        let body = if has_bom { &bytes[3..] } else { &bytes[..] };
        let eol = detect_eol(body);
        let has_non_ascii = body.iter().any(|b| *b > 0x7F);
        let text_lower = String::from_utf8_lossy(body).to_ascii_lowercase();
        let has_chcp_65001 = text_lower.contains("chcp 65001") || text_lower.contains("chcp\t65001");

        let mut issues: Vec<String> = Vec::new();
        let mut severity = "ok";

        match ext.as_str() {
            "bat" | "cmd" => {
                if has_bom {
                    issues.push("UTF-8 BOM may break first command in cmd.exe".to_string());
                    severity = "error";
                }
                if eol == "lf" || eol == "mixed" {
                    issues.push(format!(
                        "Windows batch script uses {} line endings (CRLF recommended)",
                        eol.to_uppercase()
                    ));
                    if severity != "error" {
                        severity = "error";
                    }
                }
                if has_non_ascii {
                    issues.push(
                        "Contains non-ASCII bytes (codepage mismatch risk in cmd.exe)".to_string(),
                    );
                    if severity == "ok" {
                        severity = "warn";
                    }
                }
                if has_chcp_65001 && (eol != "crlf" || has_non_ascii) {
                    issues.push(
                        "Uses 'chcp 65001' with LF or non-ASCII text (fragile in cmd.exe)"
                            .to_string(),
                    );
                    if severity == "ok" {
                        severity = "warn";
                    }
                }
            }
            "sh" | "zsh" => {
                if has_bom {
                    issues.push("UTF-8 BOM breaks shebang (#!) execution".to_string());
                    severity = "error";
                }
                if eol == "crlf" || eol == "mixed" {
                    issues.push(format!(
                        "POSIX shell script uses {} line endings (LF required)",
                        eol.to_uppercase()
                    ));
                    severity = "error";
                }
            }
            "ps1" => {
                if eol == "mixed" {
                    issues.push("Mixed CRLF/LF line endings detected".to_string());
                    severity = "warn";
                }
                if !has_bom && has_non_ascii {
                    issues.push(
                        "Non-ASCII PowerShell script without UTF-8 BOM (may misread on PS 5.1)"
                            .to_string(),
                    );
                    if severity == "ok" {
                        severity = "warn";
                    }
                }
            }
            _ => {}
        }

        if !issues.is_empty() {
            issue_count += 1;
        }

        files.push(json!({
            "path": path.to_string_lossy(),
            "name": path.file_name().and_then(|n| n.to_str()).unwrap_or(""),
            "ext": ext,
            "line_endings": eol,
            "has_bom": has_bom,
            "has_non_ascii": has_non_ascii,
            "has_chcp_65001": has_chcp_65001,
            "issues": issues,
            "severity": severity,
        }));
    }

    Ok(json!({
        "dir": dir,
        "total_scanned": total_scanned,
        "issue_count": issue_count,
        "truncated": total_scanned >= MAX_FILES,
        "files": files
    }))
}

pub fn fix_crlf(path_str: &str, backup: bool) -> Result<Value> {
    let path = Path::new(path_str);
    if !path.is_file() {
        bail!("File does not exist: {}", path_str);
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !is_script_ext(&ext) {
        bail!("Unsupported file extension '.{}' for line-ending fix", ext);
    }

    let original = fs::read(path).with_context(|| format!("Failed to read {}", path_str))?;
    let has_bom = original.starts_with(&[0xEF, 0xBB, 0xBF]);
    let strip_bom = has_bom && matches!(ext.as_str(), "bat" | "cmd" | "sh" | "zsh");

    let target_eol = match ext.as_str() {
        "bat" | "cmd" => "crlf",
        "sh" | "zsh" => "lf",
        "ps1" => {
            if cfg!(target_os = "windows") {
                "crlf"
            } else {
                "lf"
            }
        }
        _ => "lf",
    };

    let body = if has_bom {
        &original[3..]
    } else {
        &original[..]
    };

    // Normalize all CRLF/CR/LF to LF first, then convert to CRLF if needed.
    let mut lf_bytes = Vec::with_capacity(body.len());
    let mut i = 0;
    while i < body.len() {
        if body[i] == b'\r' {
            if i + 1 < body.len() && body[i + 1] == b'\n' {
                i += 2;
            } else {
                i += 1;
            }
            lf_bytes.push(b'\n');
        } else {
            lf_bytes.push(body[i]);
            i += 1;
        }
    }

    let mut updated = Vec::with_capacity(lf_bytes.len() + 64);
    if has_bom && !strip_bom {
        updated.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    }
    if target_eol == "crlf" {
        for &b in &lf_bytes {
            if b == b'\n' {
                updated.push(b'\r');
            }
            updated.push(b);
        }
    } else {
        updated.extend_from_slice(&lf_bytes);
    }

    let changed = updated != original;
    let mut backup_path: Option<String> = None;
    if changed && backup {
        let bak = format!("{}.bak", path_str);
        fs::write(&bak, &original).with_context(|| format!("Failed to write backup {}", bak))?;
        backup_path = Some(bak);
    }

    if changed {
        fs::write(path, &updated).with_context(|| format!("Failed to write {}", path_str))?;
    }

    Ok(json!({
        "path": path_str,
        "backup_path": backup_path,
        "target_eol": target_eol,
        "bom_stripped": strip_bom,
        "changed": changed
    }))
}

#[derive(Debug, Clone, Serialize)]
pub struct PortEntry {
    pub proto: String,
    pub address: String,
    pub port: u16,
    pub pid: Option<u32>,
    pub process: String,
    pub path: Option<String>,
}

fn split_host_port(addr: &str) -> Option<(String, u16)> {
    let trimmed = addr.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        let (host, after) = rest.split_once("]:")?;
        let port = after.parse::<u16>().ok()?;
        return Some((host.to_string(), port));
    }
    let (host, port_str) = trimmed.rsplit_once(':')?;
    let port = port_str.parse::<u16>().ok()?;
    Some((host.to_string(), port))
}

#[cfg(target_os = "windows")]
fn load_windows_process_map() -> BTreeMap<u32, (String, Option<String>)> {
    let mut map = BTreeMap::new();

    // Primary: PowerShell Get-Process for name + executable path.
    if let Some((ok, stdout, _)) = run_cmd_capture(
        "powershell",
        &[
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "Get-Process | Select-Object Id,ProcessName,Path | ConvertTo-Json -Compress",
        ],
    ) {
        if ok {
            if let Ok(val) = serde_json::from_str::<Value>(stdout.trim()) {
                let items = match val {
                    Value::Array(arr) => arr,
                    obj @ Value::Object(_) => vec![obj],
                    _ => Vec::new(),
                };
                for item in items {
                    if let Some(pid) = item.get("Id").and_then(|v| v.as_u64()) {
                        let name = item
                            .get("ProcessName")
                            .and_then(|v| v.as_str())
                            .unwrap_or("unknown")
                            .to_string();
                        let path = item
                            .get("Path")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string());
                        map.insert(pid as u32, (name, path));
                    }
                }
                if !map.is_empty() {
                    return map;
                }
            }
        }
    }

    // Fallback: tasklist CSV.
    if let Some((ok, stdout, _)) = run_cmd_capture("tasklist", &["/FO", "CSV", "/NH"]) {
        if ok {
            for line in stdout.lines() {
                let fields: Vec<&str> = line.split("\",\"").collect();
                if fields.len() >= 2 {
                    let name = fields[0].trim_matches('"').to_string();
                    if let Ok(pid) = fields[1].trim_matches('"').parse::<u32>() {
                        map.insert(pid, (name, None));
                    }
                }
            }
        }
    }

    map
}

#[cfg(target_os = "windows")]
pub fn list_ports() -> Result<Value> {
    let (_, stdout, stderr) = run_cmd_capture("netstat", &["-ano"])
        .ok_or_else(|| anyhow::anyhow!("Failed to run netstat -ano"))?;
    if stdout.trim().is_empty() && !stderr.trim().is_empty() {
        bail!("netstat failed: {}", stderr.trim());
    }

    let proc_map = load_windows_process_map();
    let mut seen = BTreeSet::new();
    let mut ports = Vec::new();

    for line in stdout.lines() {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 5 {
            continue;
        }
        let proto = cols[0].to_ascii_uppercase();
        if proto != "TCP" {
            continue;
        }
        let state = cols[3].to_ascii_uppercase();
        if state != "LISTENING" {
            continue;
        }
        let Some((addr, port)) = split_host_port(cols[1]) else {
            continue;
        };
        let pid = cols[4].parse::<u32>().ok();
        if !seen.insert((port, pid, addr.clone())) {
            continue;
        }
        let (process, path) = pid
            .and_then(|p| proc_map.get(&p).cloned())
            .unwrap_or_else(|| ("unknown".to_string(), None));

        ports.push(PortEntry {
            proto,
            address: addr,
            port,
            pid,
            process,
            path,
        });
    }

    ports.sort_by_key(|p| (p.port, p.pid.unwrap_or(0)));
    Ok(json!({
        "platform": "windows",
        "count": ports.len(),
        "ports": ports
    }))
}

#[cfg(target_os = "macos")]
pub fn list_ports() -> Result<Value> {
    let (_, stdout, stderr) = run_cmd_capture("lsof", &["-iTCP", "-sTCP:LISTEN", "-n", "-P"])
        .ok_or_else(|| anyhow::anyhow!("Failed to run lsof"))?;
    if stdout.trim().is_empty() && !stderr.trim().is_empty() {
        bail!("lsof failed: {}", stderr.trim());
    }

    let mut seen = BTreeSet::new();
    let mut ports = Vec::new();

    for line in stdout.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 9 {
            continue;
        }
        let process = cols[0].to_string();
        let pid = cols[1].parse::<u32>().ok();
        let name_col = cols[8];
        let Some((addr, port)) = split_host_port(name_col) else {
            continue;
        };
        if !seen.insert((port, pid, addr.clone())) {
            continue;
        }
        ports.push(PortEntry {
            proto: "TCP".to_string(),
            address: addr,
            port,
            pid,
            process,
            path: None,
        });
    }

    ports.sort_by_key(|p| (p.port, p.pid.unwrap_or(0)));
    Ok(json!({
        "platform": "macos",
        "count": ports.len(),
        "ports": ports
    }))
}

#[cfg(target_os = "linux")]
pub fn list_ports() -> Result<Value> {
    let (_, stdout, _) = run_cmd_capture("ss", &["-tlnp"])
        .or_else(|| run_cmd_capture("netstat", &["-tlnp"]))
        .ok_or_else(|| anyhow::anyhow!("Neither ss nor netstat is available"))?;

    let mut seen = BTreeSet::new();
    let mut ports = Vec::new();

    for line in stdout.lines().skip(1) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() < 4 {
            continue;
        }
        let local_addr = cols[3];
        let Some((addr, port)) = split_host_port(local_addr) else {
            continue;
        };
        let tail = cols.get(5..).map(|s| s.join(" ")).unwrap_or_default();
        let process = tail
            .split("((\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .unwrap_or("unknown")
            .to_string();
        let pid = tail
            .split("pid=")
            .nth(1)
            .and_then(|s| s.split(|c: char| !c.is_ascii_digit()).next())
            .and_then(|s| s.parse::<u32>().ok());
        if !seen.insert((port, pid, addr.clone())) {
            continue;
        }
        ports.push(PortEntry {
            proto: "TCP".to_string(),
            address: addr,
            port,
            pid,
            process,
            path: None,
        });
    }

    ports.sort_by_key(|p| (p.port, p.pid.unwrap_or(0)));
    Ok(json!({
        "platform": "linux",
        "count": ports.len(),
        "ports": ports
    }))
}

pub fn kill_pid(pid: u32) -> Result<Value> {
    if pid <= 4 {
        bail!("Refusing to terminate protected system PID {}", pid);
    }
    if pid == std::process::id() {
        bail!("Refusing to terminate FORGE host process (PID {})", pid);
    }

    #[cfg(target_os = "windows")]
    {
        let pid_str = pid.to_string();
        let (ok, stdout, stderr) = run_cmd_capture("taskkill", &["/F", "/PID", &pid_str])
            .ok_or_else(|| anyhow::anyhow!("Failed to invoke taskkill"))?;
        if !ok {
            let msg = format!("{} {}", stdout.trim(), stderr.trim())
                .trim()
                .to_string();
            bail!("taskkill failed for PID {}: {}", pid, msg);
        }
        return Ok(json!({
            "pid": pid,
            "killed": true,
            "message": stdout.trim()
        }));
    }

    #[cfg(not(target_os = "windows"))]
    {
        let pid_str = pid.to_string();
        let (ok, stdout, stderr) = run_cmd_capture("kill", &["-TERM", &pid_str])
            .ok_or_else(|| anyhow::anyhow!("Failed to invoke kill"))?;
        if !ok {
            let msg = format!("{} {}", stdout.trim(), stderr.trim())
                .trim()
                .to_string();
            bail!("kill failed for PID {}: {}", pid, msg);
        }
        return Ok(json!({
            "pid": pid,
            "killed": true,
            "message": format!("Sent SIGTERM to PID {}", pid)
        }));
    }
}
