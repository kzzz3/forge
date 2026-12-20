mod config;
mod env_ops;
mod host_commands;
mod manifest;
mod mnemon_ops;
mod plugin_manager;

use config::ForgePaths;
use plugin_manager::PluginManager;
use std::sync::Arc;
use tauri::http::{header, Response, StatusCode};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_autostart::MacosLauncher;

const TRAY_ID: &str = "main-tray";
const EMBEDDED_BRIDGE_JS: &str = include_str!("../ui/forge-bridge.js");

pub struct AppState {
    pub manager: Arc<PluginManager>,
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn build_tray_menu(app: &AppHandle, manager: &PluginManager) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    let open_item =
        MenuItem::with_id(app, "open", "Open FORGE / 打开主界面", true, None::<&str>)?;
    menu.append(&open_item)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;

    let plugins = manager.list_plugins();
    let mut added_plugin = false;
    for p in plugins {
        if !p.compatible {
            continue;
        }
        added_plugin = true;
        let mark = if p.enabled { "✓" } else { "○" };
        let label = match p.manifest.zh.as_deref() {
            Some(zh) if !zh.is_empty() => format!("{} {} · {}", mark, p.manifest.name, zh),
            _ => format!("{} {}", mark, p.manifest.name),
        };
        let item_id = format!("toggle:{}", p.manifest.id);
        let item = MenuItem::with_id(app, item_id, label, true, None::<&str>)?;
        menu.append(&item)?;
    }

    if added_plugin {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }

    let restart_item = MenuItem::with_id(
        app,
        "restart_running",
        "Restart Running Services",
        true,
        None::<&str>,
    )?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit / 退出", true, None::<&str>)?;
    menu.append(&restart_item)?;
    menu.append(&quit_item)?;

    Ok(menu)
}

pub fn rebuild_tray_menu(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    if let Ok(menu) = build_tray_menu(app, &state.manager) {
        let _ = tray.set_menu(Some(menu));
    }
}

fn handle_plugin_protocol(manager: &PluginManager, raw_path: &str) -> Response<Vec<u8>> {
    let trimmed = raw_path.trim_start_matches('/');
    if trimmed == "__forge_bridge.js" {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/javascript; charset=utf-8")
            .header(header::CACHE_CONTROL, "no-cache")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header("X-Content-Type-Options", "nosniff")
            .body(EMBEDDED_BRIDGE_JS.as_bytes().to_vec())
            .unwrap();
    }

    let (plugin_id, rel_path) = match trimmed.split_once('/') {
        Some((id, rest)) => (id, rest),
        None => (trimmed, ""),
    };

    if plugin_id.is_empty() {
        return Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(b"Missing plugin id".to_vec())
            .unwrap();
    }

    match manager.resolve_asset(plugin_id, rel_path) {
        Ok((bytes, mime)) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::CACHE_CONTROL, "no-cache")
            .header("X-Content-Type-Options", "nosniff")
            .body(bytes)
            .unwrap(),
        Err(err) => {
            let msg = err.to_string();
            let status = if msg.contains("Forbidden") || msg.contains("Invalid plugin id") {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::NOT_FOUND
            };
            Response::builder()
                .status(status)
                .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
                .body(msg.into_bytes())
                .unwrap()
        }
    }
}

pub fn run() {
    let paths = ForgePaths::discover();
    let manager = Arc::new(
        PluginManager::new(paths).expect("Failed to initialize FORGE plugin manager"),
    );

    let protocol_manager = Arc::clone(&manager);
    let setup_manager = Arc::clone(&manager);
    let exit_manager = Arc::clone(&manager);

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .manage(AppState {
            manager: Arc::clone(&manager),
        })
        .register_uri_scheme_protocol("forge-plugin", move |_ctx, request| {
            let path = request.uri().path();
            handle_plugin_protocol(&protocol_manager, path)
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(move |app| {
            let app_handle = app.handle().clone();

            // Build dynamic system tray icon.
            let menu = build_tray_menu(&app_handle, &setup_manager)?;
            let mut tray_builder = TrayIconBuilder::with_id(TRAY_ID)
                .menu(&menu)
                .tooltip("FORGE // 器盒")
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    let id = event.id().as_ref().to_string();
                    if id == "open" {
                        show_main_window(app);
                    } else if id == "restart_running" {
                        if let Some(state) = app.try_state::<AppState>() {
                            let mgr = state.manager.clone();
                            let handle = app.clone();
                            tauri::async_runtime::spawn_blocking(move || {
                                mgr.restart_running_services();
                                rebuild_tray_menu(&handle);
                                let _ = handle.emit("forge://plugins-changed", serde_json::json!({}));
                            });
                        }
                    } else if id == "quit" {
                        if let Some(state) = app.try_state::<AppState>() {
                            state.manager.shutdown_all();
                        }
                        app.exit(0);
                    } else if let Some(plugin_id) = id.strip_prefix("toggle:") {
                        let plugin_id = plugin_id.to_string();
                        if let Some(state) = app.try_state::<AppState>() {
                            let mgr = state.manager.clone();
                            let handle = app.clone();
                            tauri::async_runtime::spawn_blocking(move || {
                                if let Ok(view) = mgr.get_plugin_view(&plugin_id) {
                                    let _ = mgr.set_plugin_enabled(&plugin_id, !view.enabled);
                                    rebuild_tray_menu(&handle);
                                    let _ = handle.emit("forge://plugins-changed", serde_json::json!({}));
                                }
                            });
                        }
                    }
                })
                .on_tray_icon_event(|tray, event| match event {
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                    | TrayIconEvent::DoubleClick {
                        button: MouseButton::Left,
                        ..
                    } => {
                        show_main_window(tray.app_handle());
                    }
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _tray = tray_builder.build(app)?;

            // Respect --minimized CLI arg or config.launch_minimized.
            let launch_min_arg = std::env::args().any(|a| a == "--minimized");
            let launch_min_cfg = setup_manager.get_config().launch_minimized;
            if launch_min_arg || launch_min_cfg {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }

            // Autostart enabled service plugins without blocking UI startup.
            let boot_mgr = Arc::clone(&setup_manager);
            let boot_handle = app_handle.clone();
            tauri::async_runtime::spawn_blocking(move || {
                boot_mgr.autostart_enabled_plugins();
                rebuild_tray_menu(&boot_handle);
                let _ = boot_handle.emit("forge://plugins-changed", serde_json::json!({}));
            });

            // Periodic health and memory poller.
            setup_manager.spawn_health_poller(app_handle);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            host_commands::host_info,
            host_commands::get_config,
            host_commands::save_config,
            host_commands::list_plugins,
            host_commands::rescan_plugins,
            host_commands::set_plugin_enabled,
            host_commands::set_plugin_autostart,
            host_commands::set_plugin_settings,
            host_commands::restart_plugin,
            host_commands::install_plugin,
            host_commands::uninstall_plugin,
            host_commands::get_plugin_logs,
            host_commands::clear_plugin_logs,
            host_commands::bridge_call,
            host_commands::pick_folder,
            host_commands::pick_plugin_package,
            host_commands::open_path,
            host_commands::get_stt_host_defaults,
            host_commands::quit_app,
        ])
        .build(tauri::generate_context!())
        .expect("Failed to build FORGE application");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            exit_manager.shutdown_all();
        }
    });
}
