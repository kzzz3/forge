use crate::env_ops::configure_quiet;
use anyhow::{bail, Result};
use chrono::{DateTime, Utc};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use walkdir::WalkDir;

fn run_mnemon_readonly(store_dir: &Path, subargs: &[&str]) -> Option<Value> {
    let bins: &[&str] = if cfg!(target_os = "windows") {
        &["mnemon.cmd", "mnemon"]
    } else {
        &["mnemon"]
    };

    let dir_str = store_dir.to_string_lossy().to_string();
    for bin in bins {
        let mut cmd = Command::new(bin);
        cmd.arg("--data-dir")
            .arg(&dir_str)
            .arg("--readonly")
            .args(subargs);
        configure_quiet(&mut cmd);
        let Ok(output) = cmd.output() else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let trimmed = stdout.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
            return Some(parsed);
        }
    }
    None
}

fn scan_store_files_readonly(store_dir: &Path) -> Vec<Value> {
    let mut files = Vec::new();
    const MAX_FILES: usize = 200;

    let walker = WalkDir::new(store_dir)
        .max_depth(3)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            if let Some(name) = e.file_name().to_str() {
                return !matches!(name, ".git" | "node_modules" | "tmp");
            }
            true
        });

    for entry in walker.flatten() {
        if files.len() >= MAX_FILES {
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
        if !matches!(ext.as_str(), "json" | "jsonl" | "md" | "db") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified = meta
            .modified()
            .ok()
            .map(|t| DateTime::<Utc>::from(t).to_rfc3339());
        let rel = path
            .strip_prefix(store_dir)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");

        files.push(json!({
            "path": path.to_string_lossy(),
            "rel_path": rel,
            "ext": ext,
            "size_bytes": meta.len(),
            "modified": modified
        }));
    }

    files
}

/// Strictly read-only inspection of `~/.mnemon` (or caller-provided `store_dir`).
pub fn mnemon_list(store_dir_opt: Option<String>) -> Value {
    let store_dir = match store_dir_opt
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        Some(custom) => PathBuf::from(custom),
        None => dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".mnemon"),
    };

    if !store_dir.exists() {
        return json!({
            "exists": false,
            "readonly": true,
            "store_dir": store_dir.to_string_lossy(),
            "source": "none",
            "status": Value::Null,
            "items": [],
            "logs": [],
            "files": [],
            "count": 0,
            "message": "Mnemon store directory was not found."
        });
    }

    let status_val = run_mnemon_readonly(&store_dir, &["status"]);
    let log_val = run_mnemon_readonly(&store_dir, &["log", "--limit", "40"]);
    let search_val = run_mnemon_readonly(&store_dir, &["search", "--brief", "--limit", "80", ""]);
    let files = scan_store_files_readonly(&store_dir);

    let items: Vec<Value> = match search_val {
        Some(Value::Array(arr)) => arr,
        Some(Value::Object(mut obj)) => obj
            .remove("results")
            .or_else(|| obj.remove("insights"))
            .or_else(|| obj.remove("items"))
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default(),
        _ => Vec::new(),
    };

    let logs: Vec<Value> = match log_val {
        Some(Value::Array(arr)) => arr,
        Some(Value::Object(mut obj)) => obj
            .remove("entries")
            .or_else(|| obj.remove("logs"))
            .or_else(|| obj.remove("items"))
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default(),
        _ => Vec::new(),
    };

    let source = if status_val.is_some() || !items.is_empty() {
        "cli-readonly"
    } else if !files.is_empty() {
        "fs-readonly"
    } else {
        "empty"
    };

    let count = if !items.is_empty() {
        items.len()
    } else {
        status_val
            .as_ref()
            .and_then(|s| s.get("total_insights"))
            .and_then(|v| v.as_u64())
            .map(|n| n as usize)
            .unwrap_or(files.len())
    };

    let message = if source == "cli-readonly" {
        "Loaded via `mnemon --readonly` snapshot (zero writes).".to_string()
    } else if source == "fs-readonly" {
        "Mnemon CLI unavailable or returned empty; showing read-only store files.".to_string()
    } else {
        "Store directory exists but contains no readable entries.".to_string()
    };

    json!({
        "exists": true,
        "readonly": true,
        "store_dir": store_dir.to_string_lossy(),
        "source": source,
        "status": status_val,
        "items": items,
        "logs": logs,
        "files": files,
        "count": count,
        "message": message
    })
}

fn parse_frontmatter(content: &str) -> (Option<String>, Vec<String>, &str) {
    let normalized = content.strip_prefix('\u{feff}').unwrap_or(content);
    let Some(after_open) = normalized
        .strip_prefix("---\r\n")
        .or_else(|| normalized.strip_prefix("---\n"))
    else {
        return (None, Vec::new(), normalized);
    };

    let end_idx = after_open
        .find("\n---\r\n")
        .map(|i| (i, i + 6))
        .or_else(|| after_open.find("\n---\n").map(|i| (i, i + 5)));
    let Some((fm_end, body_start)) = end_idx else {
        return (None, Vec::new(), normalized);
    };

    let fm = &after_open[..fm_end];
    let body = &after_open[body_start..];
    let mut title = None;
    let mut tags = Vec::new();
    let mut in_tags = false;

    for raw_line in fm.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if in_tags {
            if let Some(rest) = line.strip_prefix('-') {
                let tag = rest.trim().trim_matches(|c| c == '"' || c == '\'');
                if !tag.is_empty() {
                    tags.push(tag.to_string());
                }
                continue;
            } else {
                in_tags = false;
            }
        }
        if let Some(rest) = line.strip_prefix("title:") {
            let val = rest.trim().trim_matches(|c| c == '"' || c == '\'');
            if !val.is_empty() {
                title = Some(val.to_string());
            }
        } else if let Some(rest) = line.strip_prefix("tags:") {
            let val = rest.trim();
            if val.is_empty() {
                in_tags = true;
            } else if val.starts_with('[') && val.ends_with(']') {
                let inner = &val[1..val.len() - 1];
                for part in inner.split(',') {
                    let tag = part.trim().trim_matches(|c| c == '"' || c == '\'');
                    if !tag.is_empty() {
                        tags.push(tag.to_string());
                    }
                }
            } else {
                for part in val.split([',', ' ']) {
                    let tag = part.trim().trim_matches(|c| c == '"' || c == '\'');
                    if !tag.is_empty() {
                        tags.push(tag.to_string());
                    }
                }
            }
        }
    }

    (title, tags, body)
}

fn extract_wiki_links(text: &str) -> Vec<String> {
    let mut links = BTreeSet::new();
    let mut rest = text;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else {
            break;
        };
        let raw = &after[..end];
        let target = raw
            .split('|')
            .next()
            .unwrap_or("")
            .split('#')
            .next()
            .unwrap_or("")
            .trim();
        if !target.is_empty() && !target.contains('\n') && target.len() <= 120 {
            links.insert(target.to_string());
        }
        rest = &after[end + 2..];
    }
    links.into_iter().collect()
}

fn extract_inline_tags(text: &str) -> Vec<String> {
    let mut tags = BTreeSet::new();
    let mut in_fence = false;

    for line in text.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.starts_with('#') {
            continue;
        }
        for token in line.split_whitespace() {
            if let Some(rest) = token.strip_prefix('#') {
                let clean: String = rest
                    .chars()
                    .take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '-' || *c == '/')
                    .collect();
                // Ignore pure hex colors like #55D6BE and single-char noise.
                let is_hex = (clean.len() == 3 || clean.len() == 6 || clean.len() == 8)
                    && clean.chars().all(|c| c.is_ascii_hexdigit());
                if clean.len() >= 2 && !is_hex && !clean.chars().all(|c| c.is_ascii_digit()) {
                    tags.insert(clean);
                }
            }
        }
    }

    tags.into_iter().collect()
}

fn extract_headings_and_snippet(body: &str) -> (Option<String>, Vec<String>, String) {
    let mut first_h1 = None;
    let mut headings = Vec::new();
    let mut snippet_parts = Vec::new();
    let mut in_fence = false;

    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() {
            continue;
        }
        if let Some(h) = trimmed.strip_prefix("# ") {
            let text = h.trim().to_string();
            if first_h1.is_none() && !text.is_empty() {
                first_h1 = Some(text.clone());
            }
            if headings.len() < 10 && !text.is_empty() {
                headings.push(text);
            }
            continue;
        }
        if let Some(h) = trimmed
            .strip_prefix("## ")
            .or_else(|| trimmed.strip_prefix("### "))
        {
            let text = h.trim().to_string();
            if headings.len() < 10 && !text.is_empty() {
                headings.push(text);
            }
            continue;
        }
        if snippet_parts.join(" ").chars().count() < 240 {
            snippet_parts.push(trimmed);
        }
    }

    let mut snippet = snippet_parts.join(" ");
    if snippet.chars().count() > 240 {
        snippet = snippet.chars().take(240).collect::<String>() + "…";
    }
    (first_h1, headings, snippet)
}

pub fn scan_markdown(dir: &str) -> Result<Value> {
    let root = Path::new(dir);
    if !root.is_dir() {
        bail!("Directory does not exist: {}", dir);
    }

    const MAX_FILES: usize = 300;
    const MAX_BYTES: u64 = 1024 * 1024;
    let mut files = Vec::new();

    let walker = WalkDir::new(root)
        .max_depth(6)
        .into_iter()
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            if e.file_type().is_dir() {
                if let Some(name) = e.file_name().to_str() {
                    return !matches!(
                        name,
                        ".git" | "node_modules" | "target" | "dist" | ".obsidian"
                    );
                }
            }
            true
        });

    for entry in walker.flatten() {
        if files.len() >= MAX_FILES {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let is_md = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_md {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.len() > MAX_BYTES {
            continue;
        }
        let Ok(content) = fs::read_to_string(path) else {
            continue;
        };

        let (fm_title, fm_tags, body) = parse_frontmatter(&content);
        let (h1_title, headings, snippet) = extract_headings_and_snippet(body);
        let mut tag_set: BTreeSet<String> = fm_tags.into_iter().collect();
        for t in extract_inline_tags(body) {
            tag_set.insert(t);
        }
        let tags: Vec<String> = tag_set.into_iter().take(24).collect();
        let wiki_links = extract_wiki_links(body);

        let fallback_title = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("Untitled")
            .to_string();
        let title = fm_title.or(h1_title).unwrap_or(fallback_title);
        let modified = meta
            .modified()
            .ok()
            .map(|t| DateTime::<Utc>::from(t).to_rfc3339())
            .unwrap_or_default();
        let rel_path = path
            .strip_prefix(root)
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/");

        files.push(json!({
            "path": path.to_string_lossy(),
            "name": path.file_name().and_then(|n| n.to_str()).unwrap_or(""),
            "rel_path": rel_path,
            "size_bytes": meta.len(),
            "modified": modified,
            "title": title,
            "headings": headings,
            "tags": tags,
            "wiki_links": wiki_links,
            "snippet": snippet
        }));
    }

    files.sort_by(|a, b| {
        let ma = a.get("modified").and_then(|v| v.as_str()).unwrap_or("");
        let mb = b.get("modified").and_then(|v| v.as_str()).unwrap_or("");
        mb.cmp(ma)
    });

    Ok(json!({
        "dir": dir,
        "count": files.len(),
        "truncated": files.len() >= MAX_FILES,
        "files": files
    }))
}
