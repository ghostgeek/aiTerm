mod bridge;
mod commands;
mod config;
mod error;
mod job;
mod sessions;
mod storage;

use bridge::{EventSink, LaunchConfig, TerminalBridge};
use serde_json::Value;
use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, RunEvent, Runtime, WindowEvent,
};

const QUIT_WATCHDOG_TIMEOUT: Duration = Duration::from_millis(2_000);
const TRAY_ID: &str = "main-tray";
const TRAY_SHOW_ID: &str = "tray-show";
const TRAY_QUIT_ID: &str = "tray-quit";
const EVENT_WINDOW_HIDDEN: &str = "app://window-hidden";
const EVENT_QUIT_REQUESTED: &str = "app://quit-requested";
const TRAY_ICON: Image<'static> = tauri::include_image!("icons/icon.png");

struct TauriEventSink {
    app: tauri::AppHandle,
}

impl EventSink for TauriEventSink {
    fn emit(&self, event: &str, payload: Value) {
        let _ = self.app.emit(event, payload);
    }
}

#[derive(Default)]
struct AppLifecycle {
    quit_requested: AtomicBool,
    force_exit: AtomicBool,
}

impl AppLifecycle {
    fn should_hide_on_close(&self) -> bool {
        !self.force_exit.load(Ordering::SeqCst)
    }

    fn begin_quit(&self) -> bool {
        !self.quit_requested.swap(true, Ordering::SeqCst)
    }

    fn force_exit_requested(&self) -> bool {
        self.force_exit.load(Ordering::SeqCst)
    }

    fn force_exit(&self) {
        self.quit_requested.store(true, Ordering::SeqCst);
        self.force_exit.store(true, Ordering::SeqCst);
    }
}

pub(crate) fn force_exit<R: Runtime>(app: &AppHandle<R>) {
    app.state::<AppLifecycle>().force_exit();
    app.exit(0);
}

fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn schedule_quit_watchdog<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(QUIT_WATCHDOG_TIMEOUT).await;
        if !app.state::<AppLifecycle>().force_exit_requested() {
            force_exit(&app);
        }
    });
}

fn request_quit<R: Runtime>(app: &AppHandle<R>) {
    if app.state::<AppLifecycle>().begin_quit() {
        let _ = app.emit(EVENT_QUIT_REQUESTED, ());
        schedule_quit_watchdog(app);
    }
}

fn create_tray<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, TRAY_SHOW_ID, "显示 aiTerm", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, TRAY_QUIT_ID, "退出 aiTerm", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &separator, &quit])?;

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(TRAY_ICON)
        .tooltip("aiTerm")
        .show_menu_on_left_click(false)
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            TRAY_SHOW_ID => show_main_window(app),
            TRAY_QUIT_ID => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

fn handle_run_event<R: Runtime>(app: &AppHandle<R>, event: RunEvent) {
    match event {
        RunEvent::ExitRequested { api, .. } => {
            let lifecycle = app.state::<AppLifecycle>();
            if !lifecycle.force_exit_requested() {
                api.prevent_exit();
                if lifecycle.begin_quit() {
                    let _ = app.emit(EVENT_QUIT_REQUESTED, ());
                    schedule_quit_watchdog(app);
                }
                return;
            }
            let bridge = app.state::<Arc<TerminalBridge>>();
            bridge.detach();
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                show_main_window(app);
            }
        }
        _ => {}
    }
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_notification::init())
        .manage(AppLifecycle::default())
        .setup(|app| {
            let resource_dir = app.path().resource_dir().ok();
            let sink = Arc::new(TauriEventSink {
                app: app.handle().clone(),
            });
            let mut launch = LaunchConfig::from_resource_dir(resource_dir);
            if let Ok(log_dir) = storage::log_dir(app.handle()) {
                if fs::create_dir_all(&log_dir).is_ok() {
                    launch.log_file = Some(log_dir.join("terminal-host.log"));
                }
            }
            let bridge = Arc::new(TerminalBridge::new(sink, launch));
            app.manage(bridge);
            create_tray(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                let lifecycle = window.app_handle().state::<AppLifecycle>();
                if lifecycle.should_hide_on_close() {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window.app_handle().emit(EVENT_WINDOW_HIDDEN, ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_quit,
            commands::terminal_create,
            commands::terminal_attach,
            commands::terminal_write,
            commands::terminal_resize,
            commands::terminal_kill,
            commands::terminal_ack_output,
            commands::terminal_get_snapshot,
            commands::terminal_list,
            commands::terminal_host_status,
            commands::terminal_retry_host,
            commands::save_clipboard_image,
            commands::config_load,
            commands::config_save,
            commands::validate_directory,
            commands::choose_directory,
            commands::discover_cli_tools,
            sessions::list_cli_sessions,
            sessions::delete_cli_session,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build aiTerm")
        .run(|app, event| {
            handle_run_event(app, event);
        });
}

#[cfg(test)]
mod tests {
    use super::AppLifecycle;

    #[test]
    fn hides_on_close_until_forced_exit() {
        let lifecycle = AppLifecycle::default();
        assert!(lifecycle.should_hide_on_close());

        lifecycle.force_exit();

        assert!(lifecycle.force_exit_requested());
        assert!(!lifecycle.should_hide_on_close());
    }

    #[test]
    fn begins_quit_only_once() {
        let lifecycle = AppLifecycle::default();

        assert!(lifecycle.begin_quit());
        assert!(!lifecycle.begin_quit());
        assert!(lifecycle.should_hide_on_close());
    }
}
