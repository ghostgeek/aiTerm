use crate::bridge::{HostStatus, TerminalBridge};
use crate::config::{ConfigLoadResult, ConfigStore};
use crate::error::ApiError;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use std::env;
use std::fs::{self, OpenOptions};
use std::io::Write;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
#[cfg(unix)]
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const MAX_ID_LENGTH: usize = 128;
const MAX_INPUT_BYTES: usize = 1024 * 1024;
const MAX_CLIPBOARD_IMAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_DIMENSION: u16 = 1_000;
const MAX_CLI_COMMANDS: usize = 32;
const MAX_CLI_COMMAND_LENGTH: usize = 64;
static CLIPBOARD_IMAGE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[tauri::command]
pub fn app_quit(app: tauri::AppHandle) {
    crate::force_exit(&app);
}

#[tauri::command]
pub fn save_clipboard_image(mime_type: String, image_data: String) -> Result<String, ApiError> {
    let mime_type = mime_type.to_ascii_lowercase();
    let extension = match mime_type.as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" | "image/x-ms-bmp" => "bmp",
        _ => {
            return Err(ApiError::new(
                "UNSUPPORTED_IMAGE_TYPE",
                "clipboard image format is not supported",
            ));
        }
    };
    let max_encoded_bytes = MAX_CLIPBOARD_IMAGE_BYTES * 4 / 3 + 8;
    if image_data.len() > max_encoded_bytes {
        return Err(ApiError::new(
            "IMAGE_TOO_LARGE",
            "clipboard image exceeds the 16 MB limit",
        ));
    }
    let image_bytes = BASE64_STANDARD
        .decode(image_data.as_bytes())
        .map_err(|error| {
            ApiError::new(
                "INVALID_IMAGE_DATA",
                format!("invalid clipboard image data: {error}"),
            )
        })?;
    if image_bytes.is_empty() || image_bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
        return Err(ApiError::new(
            "IMAGE_TOO_LARGE",
            "clipboard image is empty or exceeds the 16 MB limit",
        ));
    }
    if !matches_clipboard_image_type(extension, &image_bytes) {
        return Err(ApiError::new(
            "INVALID_IMAGE_DATA",
            "clipboard image data does not match its format",
        ));
    }

    let directory = env::temp_dir().join("aiterm").join("clipboard");
    fs::create_dir_all(&directory).map_err(|error| {
        ApiError::new(
            "CLIPBOARD_IMAGE_SAVE_FAILED",
            format!("could not create clipboard image directory: {error}"),
        )
    })?;
    #[cfg(unix)]
    fs::set_permissions(&directory, fs::Permissions::from_mode(0o700)).map_err(|error| {
        ApiError::new(
            "CLIPBOARD_IMAGE_SAVE_FAILED",
            format!("could not secure clipboard image directory: {error}"),
        )
    })?;
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    for _ in 0..8 {
        let sequence = CLIPBOARD_IMAGE_SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let path = directory.join(format!(
            "paste-{}-{timestamp}-{sequence}.{extension}",
            std::process::id()
        ));
        let mut file = match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => {
                return Err(ApiError::new(
                    "CLIPBOARD_IMAGE_SAVE_FAILED",
                    format!("could not create clipboard image file: {error}"),
                ));
            }
        };
        if let Err(error) = file.write_all(&image_bytes) {
            drop(file);
            let _ = fs::remove_file(&path);
            return Err(ApiError::new(
                "CLIPBOARD_IMAGE_SAVE_FAILED",
                format!("could not write clipboard image file: {error}"),
            ));
        }
        return Ok(path.to_string_lossy().into_owned());
    }
    Err(ApiError::new(
        "CLIPBOARD_IMAGE_SAVE_FAILED",
        "could not allocate a unique clipboard image file",
    ))
}

fn matches_clipboard_image_type(extension: &str, bytes: &[u8]) -> bool {
    match extension {
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "webp" => bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        "bmp" => bytes.starts_with(b"BM"),
        _ => false,
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredCliCommand {
    command: String,
    path: Option<String>,
}

#[tauri::command]
pub async fn terminal_create(
    state: State<'_, Arc<TerminalBridge>>,
    request_id: String,
    session_key: Option<String>,
    shell: Option<String>,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
) -> Result<Value, ApiError> {
    validate_id("requestId", &request_id)?;
    if let Some(session_key) = session_key.as_deref() {
        validate_id("sessionKey", session_key)?;
    }
    validate_dimensions(cols, rows)?;
    let bridge = Arc::clone(&state);
    bridge.ensure_started().await?;
    let mut params = json!({
        "requestId": request_id,
        "cols": cols,
        "rows": rows
    });
    if let Some(session_key) = session_key {
        params["sessionKey"] = json!(session_key);
    }
    if let Some(shell) = shell {
        params["shell"] = json!(shell);
    }
    if let Some(cwd) = cwd {
        params["cwd"] = json!(cwd);
    }
    let result = bridge.request("create", params).await?;
    bridge.register_session(&result);
    Ok(result)
}

#[tauri::command]
pub async fn terminal_attach(
    state: State<'_, Arc<TerminalBridge>>,
    session_key: String,
) -> Result<Option<Value>, ApiError> {
    validate_id("sessionKey", &session_key)?;
    let bridge = Arc::clone(&state);
    bridge.ensure_started().await?;
    match bridge
        .request("attach", json!({ "sessionKey": session_key }))
        .await
    {
        Ok(result) => {
            bridge.register_session(&result);
            Ok(Some(result))
        }
        Err(error) if error.code == "SESSION_NOT_FOUND" => Ok(None),
        Err(error) => Err(error),
    }
}

#[tauri::command]
pub async fn terminal_write(
    state: State<'_, Arc<TerminalBridge>>,
    session_id: String,
    data: String,
) -> Result<Value, ApiError> {
    validate_id("sessionId", &session_id)?;
    validate_input(&data)?;
    let bridge = Arc::clone(&state);
    bridge
        .request(
            "write",
            json!({
                "sessionId": session_id,
                "data": data
            }),
        )
        .await
}

#[tauri::command]
pub async fn terminal_resize(
    state: State<'_, Arc<TerminalBridge>>,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<Value, ApiError> {
    validate_id("sessionId", &session_id)?;
    validate_dimensions(cols, rows)?;
    let bridge = Arc::clone(&state);
    bridge
        .request(
            "resize",
            json!({
                "sessionId": session_id,
                "cols": cols,
                "rows": rows
            }),
        )
        .await
}

#[tauri::command]
pub async fn terminal_kill(
    state: State<'_, Arc<TerminalBridge>>,
    session_id: String,
) -> Result<Value, ApiError> {
    validate_id("sessionId", &session_id)?;
    let bridge = Arc::clone(&state);
    bridge
        .request("kill", json!({ "sessionId": session_id }))
        .await
}

#[tauri::command]
pub async fn terminal_ack_output(
    state: State<'_, Arc<TerminalBridge>>,
    session_id: String,
    end_seq: u64,
) -> Result<Value, ApiError> {
    validate_id("sessionId", &session_id)?;
    let bridge = Arc::clone(&state);
    let stream_epoch = bridge.session_epoch(&session_id);
    bridge
        .request(
            "ackOutput",
            json!({
                "sessionId": session_id,
                "streamEpoch": stream_epoch,
                "seq": end_seq
            }),
        )
        .await
}

#[tauri::command]
pub async fn terminal_get_snapshot(
    state: State<'_, Arc<TerminalBridge>>,
    session_id: String,
    after_seq: Option<u64>,
) -> Result<Value, ApiError> {
    validate_id("sessionId", &session_id)?;
    let bridge = Arc::clone(&state);
    bridge
        .request(
            "snapshot",
            json!({
                "sessionId": session_id,
                "afterSeq": after_seq
            }),
        )
        .await
}

#[tauri::command]
pub async fn terminal_list(state: State<'_, Arc<TerminalBridge>>) -> Result<Value, ApiError> {
    let bridge = Arc::clone(&state);
    bridge.request("list", json!({})).await
}

#[tauri::command]
pub fn terminal_host_status(state: State<'_, Arc<TerminalBridge>>) -> HostStatus {
    state.status()
}

#[tauri::command]
pub async fn terminal_retry_host(
    state: State<'_, Arc<TerminalBridge>>,
) -> Result<HostStatus, ApiError> {
    let bridge = Arc::clone(&state);
    bridge.retry_host().await?;
    Ok(bridge.status())
}

#[tauri::command]
pub fn config_load(app: tauri::AppHandle, kind: String) -> Result<ConfigLoadResult, ApiError> {
    let store = ConfigStore::from_app(&app)?;
    store.load(&kind)
}

#[tauri::command]
pub fn config_save(app: tauri::AppHandle, kind: String, value: Value) -> Result<(), ApiError> {
    let store = ConfigStore::from_app(&app)?;
    store.save(&kind, &value)
}

#[tauri::command]
pub fn validate_directory(path: String) -> Result<String, ApiError> {
    validate_directory_path(&path)
}

#[tauri::command]
pub fn choose_directory() -> Result<Option<String>, ApiError> {
    pick_directory_native()
}

#[tauri::command]
pub fn discover_cli_tools(commands: Vec<String>) -> Result<Vec<DiscoveredCliCommand>, ApiError> {
    validate_cli_commands(&commands)?;
    let path_dirs = environment_path_dirs();
    let extensions = platform_executable_extensions();
    Ok(discover_cli_commands_in_path(
        &commands,
        &path_dirs,
        &extensions,
    ))
}

pub(crate) fn resolve_cli_executable(command: &str) -> Option<PathBuf> {
    if !is_safe_cli_command(command) {
        return None;
    }
    find_cli_executable(
        command,
        &environment_path_dirs(),
        &platform_executable_extensions(),
    )
}

fn environment_path_dirs() -> Vec<PathBuf> {
    env::var_os("PATH")
        .map(|value| {
            env::split_paths(&value)
                .filter(|path| !path.as_os_str().is_empty())
                .collect()
        })
        .unwrap_or_default()
}

fn validate_directory_path(path: &str) -> Result<String, ApiError> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.len() > 4_096 || trimmed.contains('\0') {
        return Err(ApiError::new(
            "INVALID_PARAMS",
            "directory path must be between 1 and 4096 bytes",
        ));
    }
    let canonical = fs::canonicalize(trimmed).map_err(|error| {
        ApiError::new(
            "DIRECTORY_NOT_FOUND",
            format!("directory does not exist: {trimmed} ({error})"),
        )
    })?;
    let metadata = fs::metadata(&canonical).map_err(|error| {
        ApiError::new(
            "DIRECTORY_NOT_FOUND",
            format!("directory is unavailable: {trimmed} ({error})"),
        )
    })?;
    if !metadata.is_dir() {
        return Err(ApiError::new(
            "INVALID_DIRECTORY",
            format!("path is not a directory: {trimmed}"),
        ));
    }
    Ok(normalize_directory_display(canonical))
}

#[cfg(windows)]
fn pick_directory_native() -> Result<Option<String>, ApiError> {
    use windows_sys::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::UI::Shell::{
        SHBrowseForFolderW, SHGetPathFromIDListW, BIF_EDITBOX, BIF_NEWDIALOGSTYLE,
        BIF_RETURNONLYFSDIRS, BROWSEINFOW,
    };

    let title: Vec<u16> = "选择工作目录\0".encode_utf16().collect();
    let mut display_name = vec![0_u16; 260];
    let browse = BROWSEINFOW {
        hwndOwner: std::ptr::null_mut(),
        pidlRoot: std::ptr::null_mut(),
        pszDisplayName: display_name.as_mut_ptr(),
        lpszTitle: title.as_ptr(),
        ulFlags: BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE | BIF_EDITBOX,
        lpfn: None,
        lParam: 0,
        iImage: 0,
    };

    let pidl = unsafe { SHBrowseForFolderW(&browse) };
    if pidl.is_null() {
        return Ok(None);
    }
    let mut buffer = vec![0_u16; 32_768];
    let ok = unsafe { SHGetPathFromIDListW(pidl, buffer.as_mut_ptr()) };
    unsafe { CoTaskMemFree(pidl.cast()) };
    if ok == 0 {
        return Ok(None);
    }
    let length = buffer
        .iter()
        .position(|value| *value == 0)
        .unwrap_or(buffer.len());
    let selected = String::from_utf16_lossy(&buffer[..length]);
    validate_directory_path(&selected).map(Some)
}

#[cfg(target_os = "macos")]
fn pick_directory_native() -> Result<Option<String>, ApiError> {
    let output = Command::new("osascript")
        .args([
            "-e",
            "POSIX path of (choose folder with prompt \"选择工作目录\")",
        ])
        .output()
        .map_err(|error| {
            ApiError::new(
                "DIRECTORY_PICKER_UNAVAILABLE",
                format!("failed to open directory picker: {error}"),
            )
        })?;
    if !output.status.success() {
        return Ok(None);
    }
    let selected = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if selected.is_empty() {
        Ok(None)
    } else {
        validate_directory_path(&selected).map(Some)
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn pick_directory_native() -> Result<Option<String>, ApiError> {
    let candidates: [(&str, &[&str]); 2] = [
        ("zenity", &["--file-selection", "--directory"]),
        ("kdialog", &["--getexistingdirectory", "."]),
    ];
    for (program, args) in candidates {
        match Command::new(program).args(args).output() {
            Ok(output) => {
                if !output.status.success() {
                    return Ok(None);
                }
                let selected = String::from_utf8_lossy(&output.stdout).trim().to_string();
                return if selected.is_empty() {
                    Ok(None)
                } else {
                    validate_directory_path(&selected).map(Some)
                };
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                return Err(ApiError::new(
                    "DIRECTORY_PICKER_UNAVAILABLE",
                    format!("failed to open {program}: {error}"),
                ))
            }
        }
    }
    Err(ApiError::new(
        "DIRECTORY_PICKER_UNAVAILABLE",
        "no directory picker found; install zenity or kdialog",
    ))
}

#[cfg(windows)]
fn normalize_directory_display(path: PathBuf) -> String {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text.into_owned()
    }
}

#[cfg(not(windows))]
fn normalize_directory_display(path: PathBuf) -> String {
    path.to_string_lossy().into_owned()
}

#[cfg(not(any(windows, unix)))]
fn pick_directory_native() -> Result<Option<String>, ApiError> {
    Err(ApiError::new(
        "DIRECTORY_PICKER_UNAVAILABLE",
        "directory picker is not supported on this platform",
    ))
}

fn validate_id(name: &str, value: &str) -> Result<(), ApiError> {
    if value.is_empty() || value.len() > MAX_ID_LENGTH {
        return Err(ApiError::new(
            "INVALID_PARAMS",
            format!("{name} must be between 1 and {MAX_ID_LENGTH} bytes"),
        ));
    }
    Ok(())
}

fn validate_dimensions(cols: u16, rows: u16) -> Result<(), ApiError> {
    if cols == 0 || cols > MAX_DIMENSION || rows == 0 || rows > MAX_DIMENSION {
        return Err(ApiError::new(
            "INVALID_PARAMS",
            format!("cols and rows must be between 1 and {MAX_DIMENSION}"),
        ));
    }
    Ok(())
}

fn validate_input(data: &str) -> Result<(), ApiError> {
    if data.len() > MAX_INPUT_BYTES {
        return Err(ApiError::new(
            "INPUT_TOO_LARGE",
            format!("input {} bytes exceeds {MAX_INPUT_BYTES}", data.len()),
        ));
    }
    Ok(())
}

fn validate_cli_commands(commands: &[String]) -> Result<(), ApiError> {
    if commands.len() > MAX_CLI_COMMANDS {
        return Err(ApiError::new(
            "INVALID_PARAMS",
            format!("at most {MAX_CLI_COMMANDS} CLI commands may be queried"),
        ));
    }
    if commands.iter().any(|command| !is_safe_cli_command(command)) {
        return Err(ApiError::new(
            "INVALID_PARAMS",
            format!(
                "CLI command names must be ASCII letters, digits, '-', '_' or '.', start with an alphanumeric character, and be at most {MAX_CLI_COMMAND_LENGTH} bytes"
            ),
        ));
    }
    Ok(())
}

fn is_safe_cli_command(command: &str) -> bool {
    if command.is_empty() || command.len() > MAX_CLI_COMMAND_LENGTH {
        return false;
    }
    let mut bytes = command.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn discover_cli_commands_in_path(
    commands: &[String],
    path_dirs: &[PathBuf],
    extensions: &[String],
) -> Vec<DiscoveredCliCommand> {
    commands
        .iter()
        .map(|command| DiscoveredCliCommand {
            command: command.clone(),
            path: find_cli_executable(command, path_dirs, extensions)
                .map(|path| path.to_string_lossy().into_owned()),
        })
        .collect()
}

#[cfg(windows)]
pub(crate) fn platform_executable_extensions() -> Vec<String> {
    const DEFAULT_PATHEXT: &str = ".COM;.EXE;.BAT;.CMD";
    let raw = env::var("PATHEXT").unwrap_or_else(|_| DEFAULT_PATHEXT.to_string());
    let mut extensions: Vec<String> = Vec::new();
    for entry in raw.split(';') {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        let extension = if trimmed.starts_with('.') {
            trimmed.to_string()
        } else {
            format!(".{trimmed}")
        };
        if !extensions
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&extension))
        {
            extensions.push(extension);
        }
    }
    if extensions.is_empty() {
        DEFAULT_PATHEXT.split(';').map(ToOwned::to_owned).collect()
    } else {
        extensions
    }
}

#[cfg(not(windows))]
pub(crate) fn platform_executable_extensions() -> Vec<String> {
    Vec::new()
}

#[cfg(windows)]
pub(crate) fn find_cli_executable(
    command: &str,
    path_dirs: &[PathBuf],
    extensions: &[String],
) -> Option<PathBuf> {
    for directory in path_dirs {
        for extension in extensions {
            let candidate = directory.join(format!("{command}{extension}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        let direct = directory.join(command);
        if direct.is_file() {
            return Some(direct);
        }
    }
    None
}

#[cfg(unix)]
pub(crate) fn find_cli_executable(
    command: &str,
    path_dirs: &[PathBuf],
    _extensions: &[String],
) -> Option<PathBuf> {
    for directory in path_dirs {
        let candidate = directory.join(command);
        if let Ok(metadata) = fs::metadata(&candidate) {
            if metadata.is_file() && metadata.permissions().mode() & 0o111 != 0 {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn find_cli_executable(
    _command: &str,
    _path_dirs: &[PathBuf],
    _extensions: &[String],
) -> Option<PathBuf> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ids_dimensions_and_input_size() {
        assert!(validate_id("sessionId", "session-1").is_ok());
        assert_eq!(
            validate_id("sessionId", "").unwrap_err().code,
            "INVALID_PARAMS"
        );
        assert_eq!(
            validate_id("requestId", &"x".repeat(MAX_ID_LENGTH + 1))
                .unwrap_err()
                .code,
            "INVALID_PARAMS"
        );
        assert!(validate_dimensions(80, 24).is_ok());
        assert_eq!(
            validate_dimensions(0, 24).unwrap_err().code,
            "INVALID_PARAMS"
        );
        assert_eq!(
            validate_dimensions(MAX_DIMENSION + 1, 24).unwrap_err().code,
            "INVALID_PARAMS"
        );
        assert!(validate_input("hello").is_ok());
        assert_eq!(
            validate_input(&"x".repeat(MAX_INPUT_BYTES + 1))
                .unwrap_err()
                .code,
            "INPUT_TOO_LARGE"
        );
    }

    #[test]
    fn validates_directory_paths() {
        use std::path::Path;

        let root = std::env::temp_dir().join(format!("aiterm-directory-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let resolved = validate_directory_path(&root.to_string_lossy()).unwrap();
        assert!(Path::new(&resolved).is_dir());

        let file = root.join("file.txt");
        fs::write(&file, b"test").unwrap();
        assert_eq!(
            validate_directory_path(&file.to_string_lossy())
                .unwrap_err()
                .code,
            "INVALID_DIRECTORY"
        );
        assert_eq!(
            validate_directory_path("").unwrap_err().code,
            "INVALID_PARAMS"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn validates_cli_command_names() {
        assert!(is_safe_cli_command("opencode"));
        assert!(is_safe_cli_command("pi"));
        assert!(is_safe_cli_command("qwen2.5"));
        assert!(is_safe_cli_command("claude"));
        assert!(is_safe_cli_command("codex"));
        assert!(is_safe_cli_command("qodercn"));
        assert!(is_safe_cli_command("codebuddy"));
        assert!(is_safe_cli_command("trae"));
        assert!(!is_safe_cli_command(""));
        assert!(!is_safe_cli_command(".hidden"));
        assert!(!is_safe_cli_command("../opencode"));
        assert!(!is_safe_cli_command("opencode.cmd /c whoami"));
        assert!(!is_safe_cli_command(
            &"a".repeat(MAX_CLI_COMMAND_LENGTH + 1)
        ));
        assert_eq!(
            validate_cli_commands(&vec!["opencode".to_string(); MAX_CLI_COMMANDS + 1])
                .unwrap_err()
                .code,
            "INVALID_PARAMS"
        );
    }

    #[test]
    fn discovers_cli_executables_without_running_them() {
        let root = std::env::temp_dir().join(format!("aiterm-cli-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        #[cfg(windows)]
        let (executable, extensions) = {
            let executable = root.join("opencode.cmd");
            fs::write(&executable, b"@echo off\r\n").unwrap();
            (executable, vec![".CMD".to_string()])
        };
        #[cfg(unix)]
        let (executable, extensions) = {
            let executable = root.join("opencode");
            fs::write(&executable, b"#!/bin/sh\n").unwrap();
            let mut permissions = fs::metadata(&executable).unwrap().permissions();
            permissions.set_mode(0o755);
            fs::set_permissions(&executable, permissions).unwrap();
            (executable, Vec::new())
        };

        let results = discover_cli_commands_in_path(
            &[
                "opencode".to_string(),
                "codebuddy".to_string(),
                "trae".to_string(),
                "missing-cli".to_string(),
            ],
            std::slice::from_ref(&root),
            &extensions,
        );
        assert_eq!(results[0].command, "opencode");
        let reported = results[0].path.as_deref().expect("opencode path");
        assert!(std::path::Path::new(reported).is_file());
        assert!(reported.eq_ignore_ascii_case(&executable.to_string_lossy()));
        assert_eq!(results[1].command, "codebuddy");
        assert_eq!(results[1].path, None);
        assert_eq!(results[2].command, "trae");
        assert_eq!(results[2].path, None);
        assert_eq!(results[3].command, "missing-cli");
        assert_eq!(results[3].path, None);
        let _ = fs::remove_dir_all(root);
    }
}
