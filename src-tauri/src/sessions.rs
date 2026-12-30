use crate::commands::resolve_cli_executable;
use crate::error::ApiError;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::env;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::time::UNIX_EPOCH;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

const MAX_CLI_ID_LENGTH: usize = 128;
const MAX_DIRECTORY_LENGTH: usize = 4_096;
const MAX_LISTED_SESSIONS: usize = 500;
const MAX_SCANNED_FILES: usize = 2_000;
const JSONL_HEAD_BYTES: u64 = 512 * 1024;
const JSONL_TAIL_BYTES: u64 = 64 * 1024;
const MAX_FIRST_LINE_BYTES: u64 = 64 * 1024;
const MAX_INDEX_BYTES: u64 = 4 * 1024 * 1024;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliSessionSummary {
    pub provider: String,
    pub external_id: String,
    pub title: String,
    pub cwd: String,
    pub updated_at_ms: i64,
}

#[tauri::command]
pub async fn list_cli_sessions(
    workspace_directory: String,
    providers: Option<Vec<String>>,
) -> Result<Vec<CliSessionSummary>, ApiError> {
    let provider_filter = match providers {
        Some(values) => Some(validate_provider_filter(values)?),
        None => None,
    };
    tauri::async_runtime::spawn_blocking(move || {
        list_cli_sessions_sync(&workspace_directory, provider_filter.as_deref())
    })
    .await
    .map_err(|error| {
        ApiError::new(
            "SESSION_SCAN_FAILED",
            format!("failed to scan CLI sessions: {error}"),
        )
    })?
}

#[tauri::command]
pub async fn delete_cli_session(provider: String, external_id: String) -> Result<(), ApiError> {
    tauri::async_runtime::spawn_blocking(move || delete_cli_session_sync(&provider, &external_id))
        .await
        .map_err(|error| {
            ApiError::new(
                "CLI_DELETE_FAILED",
                format!("failed to run CLI delete command: {error}"),
            )
        })?
}

fn validate_provider_filter(providers: Vec<String>) -> Result<Vec<String>, ApiError> {
    if providers.len() > 5 {
        return Err(ApiError::new(
            "INVALID_PARAMS",
            "at most 5 conversation providers may be queried",
        ));
    }
    let mut unique = Vec::with_capacity(providers.len());
    for provider in providers {
        if !matches!(
            provider.as_str(),
            "claude" | "codex" | "qoder" | "codebuddy" | "opencode"
        ) {
            return Err(ApiError::new(
                "INVALID_PARAMS",
                format!("unsupported conversation provider: {provider}"),
            ));
        }
        if !unique.contains(&provider) {
            unique.push(provider);
        }
    }
    Ok(unique)
}

fn list_cli_sessions_sync(
    workspace_directory: &str,
    providers: Option<&[String]>,
) -> Result<Vec<CliSessionSummary>, ApiError> {
    let target = normalize_workspace_directory(workspace_directory)?;
    let mut sessions = Vec::new();
    let includes = |provider: &str| {
        providers
            .map(|list| list.iter().any(|item| item == provider))
            .unwrap_or(true)
    };

    if includes("claude") {
        if let Some(root) = claude_config_root() {
            sessions.extend(collect_claude_sessions(&root.join("projects"), &target));
        }
    }
    if includes("codebuddy") {
        if let Some(root) = codebuddy_config_root() {
            sessions.extend(collect_codebuddy_sessions(&root.join("projects"), &target));
        }
    }
    if includes("codex") {
        if let Some(root) = codex_home() {
            sessions.extend(collect_codex_sessions(&root, &target));
        }
    }
    if includes("qoder") {
        if let Some(root) = qoder_config_root() {
            sessions.extend(collect_qoder_sessions(&root.join("projects"), &target));
        }
    }
    if includes("opencode") {
        if let Some(executable) = resolve_cli_executable("opencode") {
            let args = [
                "session".to_string(),
                "list".to_string(),
                "--max-count".to_string(),
                "200".to_string(),
                "--format".to_string(),
                "json".to_string(),
            ];
            if let Ok(output) = run_cli_output(&executable, &args, Some(Path::new(&target))) {
                if output.status.success() {
                    sessions.extend(parse_opencode_sessions(&output.stdout, &target));
                }
            }
        }
    }

    dedupe_and_sort_sessions(&mut sessions);
    sessions.truncate(MAX_LISTED_SESSIONS);
    Ok(sessions)
}

fn delete_cli_session_sync(provider: &str, external_id: &str) -> Result<(), ApiError> {
    validate_session_identity(provider, external_id)?;
    let (command, args) = delete_command_args(provider, external_id)?;
    let executable = resolve_cli_executable(command).ok_or_else(|| {
        ApiError::new(
            "CLI_NOT_FOUND",
            format!("{command} is not available in PATH"),
        )
    })?;
    let output = run_cli_output(&executable, &args, None).map_err(|error| {
        ApiError::new(
            "CLI_DELETE_FAILED",
            format!("failed to execute {command}: {error}"),
        )
    })?;
    if output.status.success() {
        return Ok(());
    }
    let detail = if output.stderr.is_empty() {
        &output.stdout
    } else {
        &output.stderr
    };
    let detail = sanitize_command_output(detail);
    let suffix = if detail.is_empty() {
        String::new()
    } else {
        format!(": {detail}")
    };
    Err(ApiError::new(
        "CLI_DELETE_FAILED",
        format!("{command} rejected the delete request{suffix}"),
    ))
}

fn delete_command_args(
    provider: &str,
    external_id: &str,
) -> Result<(&'static str, Vec<String>), ApiError> {
    match provider {
        "codex" => Ok((
            "codex",
            vec![
                "delete".to_string(),
                "--force".to_string(),
                external_id.to_string(),
            ],
        )),
        "opencode" => Ok((
            "opencode",
            vec![
                "session".to_string(),
                "delete".to_string(),
                external_id.to_string(),
            ],
        )),
        "claude" => Err(ApiError::new(
            "UNSUPPORTED",
            "Claude Code does not expose an official session delete command",
        )),
        "qoder" => Err(ApiError::new(
            "UNSUPPORTED",
            "Qoder CLI does not expose an official session delete command by id",
        )),
        _ => Err(ApiError::new(
            "INVALID_PARAMS",
            format!("unsupported conversation provider: {provider}"),
        )),
    }
}

fn normalize_workspace_directory(path: &str) -> Result<String, ApiError> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_DIRECTORY_LENGTH || trimmed.contains('\0') {
        return Err(ApiError::new(
            "INVALID_PARAMS",
            "workspace directory must be between 1 and 4096 bytes",
        ));
    }
    let canonical = fs::canonicalize(trimmed).map_err(|error| {
        ApiError::new(
            "DIRECTORY_NOT_FOUND",
            format!("workspace directory does not exist: {trimmed} ({error})"),
        )
    })?;
    let metadata = fs::metadata(&canonical).map_err(|error| {
        ApiError::new(
            "DIRECTORY_NOT_FOUND",
            format!("workspace directory is unavailable: {trimmed} ({error})"),
        )
    })?;
    if !metadata.is_dir() {
        return Err(ApiError::new(
            "INVALID_DIRECTORY",
            format!("workspace path is not a directory: {trimmed}"),
        ));
    }
    Ok(normalize_path_for_match(&canonical))
}

fn validate_session_identity(provider: &str, external_id: &str) -> Result<(), ApiError> {
    if !matches!(provider, "claude" | "qoder" | "codex" | "opencode") {
        return Err(ApiError::new(
            "INVALID_PARAMS",
            format!("unsupported conversation provider: {provider}"),
        ));
    }
    if !is_safe_session_id(external_id) {
        return Err(ApiError::new(
            "INVALID_PARAMS",
            "conversation id must contain only ASCII letters, digits, '.', '_' or '-'",
        ));
    }
    Ok(())
}

fn is_safe_session_id(value: &str) -> bool {
    if value.is_empty() || value.len() > MAX_CLI_ID_LENGTH {
        return false;
    }
    let mut bytes = value.bytes();
    let Some(first) = bytes.next() else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

fn claude_config_root() -> Option<PathBuf> {
    env_dir("CLAUDE_CONFIG_DIR").or_else(|| user_home_dir().map(|home| home.join(".claude")))
}

fn codex_home() -> Option<PathBuf> {
    env_dir("CODEX_HOME").or_else(|| user_home_dir().map(|home| home.join(".codex")))
}

fn codebuddy_config_root() -> Option<PathBuf> {
    env_dir("CODEBUDDY_HOME").or_else(|| user_home_dir().map(|home| home.join(".codebuddy")))
}

fn qoder_config_root() -> Option<PathBuf> {
    env_dir("QODER_CONFIG_DIR").or_else(|| user_home_dir().map(|home| home.join(".qoder-cn")))
}

fn env_dir(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

#[cfg(windows)]
fn user_home_dir() -> Option<PathBuf> {
    env_dir("USERPROFILE").or_else(|| {
        let drive = env::var_os("HOMEDRIVE")?;
        let path = env::var_os("HOMEPATH")?;
        let mut combined = PathBuf::from(drive);
        combined.push(path);
        Some(combined)
    })
}

#[cfg(not(windows))]
fn user_home_dir() -> Option<PathBuf> {
    env_dir("HOME")
}

fn collect_claude_sessions(projects_root: &Path, target: &str) -> Vec<CliSessionSummary> {
    collect_project_jsonl_sessions(projects_root, target, "claude", "Claude")
}

fn collect_codebuddy_sessions(projects_root: &Path, target: &str) -> Vec<CliSessionSummary> {
    collect_project_jsonl_sessions(projects_root, target, "codebuddy", "CodeBuddy")
}

fn collect_qoder_sessions(projects_root: &Path, target: &str) -> Vec<CliSessionSummary> {
    collect_project_jsonl_sessions(projects_root, target, "qoder", "Qoder")
}

fn collect_project_jsonl_sessions(
    projects_root: &Path,
    target: &str,
    provider: &str,
    provider_name: &str,
) -> Vec<CliSessionSummary> {
    let Some(project_entries) = read_directory(projects_root) else {
        return Vec::new();
    };
    let mut files = Vec::new();
    for project_entry in project_entries {
        let project_path = project_entry.path();
        if !project_entry
            .file_type()
            .map(|kind| kind.is_dir())
            .unwrap_or(false)
        {
            continue;
        }
        let Some(entries) = read_directory(&project_path) else {
            continue;
        };
        for entry in entries {
            let path = entry.path();
            let is_jsonl = path
                .extension()
                .and_then(|extension| extension.to_str())
                .map(|extension| extension.eq_ignore_ascii_case("jsonl"))
                .unwrap_or(false);
            if is_jsonl
                && entry
                    .file_type()
                    .map(|kind| kind.is_file())
                    .unwrap_or(false)
            {
                files.push(path);
            }
        }
    }
    sort_paths_by_modified_desc(&mut files);
    files.truncate(MAX_SCANNED_FILES);
    files
        .into_iter()
        .filter_map(|path| parse_project_jsonl_session_file(&path, target, provider, provider_name))
        .collect()
}

fn parse_project_jsonl_session_file(
    path: &Path,
    target: &str,
    provider: &str,
    provider_name: &str,
) -> Option<CliSessionSummary> {
    let metadata = fs::metadata(path).ok()?;
    let lines = read_head_tail_lines(path, JSONL_HEAD_BYTES, JSONL_TAIL_BYTES).ok()?;
    let mut cwd: Option<String> = None;
    let mut session_id: Option<String> = None;
    let mut title: Option<String> = None;
    for line in lines {
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some(value) = value.get("cwd").and_then(Value::as_str) {
            if cwd.is_none() && !value.trim().is_empty() {
                cwd = Some(value.trim().to_string());
            }
        }
        if let Some(value) = value.get("sessionId").and_then(Value::as_str) {
            if session_id.is_none() && is_safe_session_id(value) {
                session_id = Some(value.to_string());
            }
        }
        let is_title = value.get("type").and_then(Value::as_str) == Some("ai-title");
        if is_title {
            if let Some(value) = value
                .get("aiTitle")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                title = Some(value.chars().take(200).collect());
            }
        }
    }
    let cwd = cwd?;
    if !path_matches_target(&cwd, target) {
        return None;
    }
    let external_id = session_id.or_else(|| {
        path.file_stem()
            .and_then(|stem| stem.to_str())
            .filter(|stem| is_safe_session_id(stem))
            .map(ToOwned::to_owned)
    })?;
    Some(CliSessionSummary {
        provider: provider.to_string(),
        external_id: external_id.clone(),
        title: title.unwrap_or_else(|| fallback_session_title(provider_name, &external_id)),
        cwd,
        updated_at_ms: modified_ms(&metadata),
    })
}

fn collect_codex_sessions(codex_root: &Path, target: &str) -> Vec<CliSessionSummary> {
    let titles = parse_codex_session_index(&codex_root.join("session_index.jsonl"));
    let sessions_root = codex_root.join("sessions");
    let mut files = Vec::new();
    collect_jsonl_files(&sessions_root, 0, &mut files);
    sort_paths_by_modified_desc(&mut files);
    files.truncate(MAX_SCANNED_FILES);
    files
        .into_iter()
        .filter_map(|path| parse_codex_rollout_file(&path, &titles, target))
        .collect()
}

fn parse_codex_session_index(path: &Path) -> HashMap<String, String> {
    let mut titles = HashMap::new();
    let Some(bytes) = read_file_limited(path, MAX_INDEX_BYTES).ok() else {
        return titles;
    };
    for line in String::from_utf8_lossy(&bytes).lines() {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(id) = value.get("id").and_then(Value::as_str) else {
            continue;
        };
        if !is_safe_session_id(id) {
            continue;
        }
        let Some(title) = value
            .get("thread_name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|title| !title.is_empty())
        else {
            continue;
        };
        titles.insert(id.to_string(), title.chars().take(200).collect());
    }
    titles
}

fn parse_codex_rollout_file(
    path: &Path,
    titles: &HashMap<String, String>,
    target: &str,
) -> Option<CliSessionSummary> {
    let metadata = fs::metadata(path).ok()?;
    let line = read_first_line(path, MAX_FIRST_LINE_BYTES).ok()?;
    let value = serde_json::from_str::<Value>(&line).ok()?;
    if value.get("type").and_then(Value::as_str) != Some("session_meta") {
        return None;
    }
    let payload = value.get("payload")?.as_object()?;
    if let Some(source) = payload.get("thread_source").and_then(Value::as_str) {
        if source != "user" {
            return None;
        }
    }
    let cwd = payload.get("cwd")?.as_str()?.trim().to_string();
    if cwd.is_empty() || !path_matches_target(&cwd, target) {
        return None;
    }
    let external_id = payload
        .get("id")
        .and_then(Value::as_str)
        .or_else(|| payload.get("session_id").and_then(Value::as_str))
        .filter(|value| is_safe_session_id(value))
        .map(ToOwned::to_owned)?;
    let title = titles
        .get(&external_id)
        .cloned()
        .unwrap_or_else(|| fallback_session_title("Codex", &external_id));
    Some(CliSessionSummary {
        provider: "codex".to_string(),
        external_id,
        title,
        cwd,
        updated_at_ms: modified_ms(&metadata),
    })
}

fn parse_opencode_sessions(bytes: &[u8], target: &str) -> Vec<CliSessionSummary> {
    let Ok(value) = serde_json::from_slice::<Value>(bytes) else {
        return Vec::new();
    };
    let items = value
        .as_array()
        .or_else(|| value.get("data").and_then(Value::as_array))
        .or_else(|| value.get("sessions").and_then(Value::as_array))
        .or_else(|| {
            value
                .get("data")
                .and_then(|data| data.get("sessions"))
                .and_then(Value::as_array)
        });
    let Some(items) = items else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| parse_opencode_session(item, target))
        .collect()
}

fn parse_opencode_session(value: &Value, target: &str) -> Option<CliSessionSummary> {
    let item = value.as_object()?;
    let parent = item
        .get("parentID")
        .and_then(Value::as_str)
        .or_else(|| item.get("parent_id").and_then(Value::as_str))
        .or_else(|| item.get("parentId").and_then(Value::as_str))
        .unwrap_or("");
    if !parent.is_empty() {
        return None;
    }
    let external_id = item.get("id")?.as_str()?.trim();
    if !is_safe_session_id(external_id) {
        return None;
    }
    let cwd = item
        .get("directory")
        .and_then(Value::as_str)
        .or_else(|| item.get("cwd").and_then(Value::as_str))?
        .trim()
        .to_string();
    if cwd.is_empty() || !path_matches_target(&cwd, target) {
        return None;
    }
    let title = item
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .map(|title| title.chars().take(200).collect())
        .unwrap_or_else(|| fallback_session_title("OpenCode", external_id));
    let updated_at_ms = item
        .get("updated")
        .or_else(|| item.get("updated_at"))
        .or_else(|| item.get("updatedAt"))
        .or_else(|| item.get("time").and_then(|time| time.get("updated")))
        .or_else(|| item.get("created"))
        .or_else(|| item.get("time").and_then(|time| time.get("created")))
        .and_then(parse_timestamp_ms)
        .unwrap_or(0);
    Some(CliSessionSummary {
        provider: "opencode".to_string(),
        external_id: external_id.to_string(),
        title,
        cwd,
        updated_at_ms,
    })
}

fn collect_jsonl_files(directory: &Path, depth: usize, files: &mut Vec<PathBuf>) {
    if depth > 8 || files.len() >= MAX_SCANNED_FILES {
        return;
    }
    let Some(entries) = read_directory(directory) else {
        return;
    };
    for entry in entries {
        if files.len() >= MAX_SCANNED_FILES {
            return;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if file_type.is_dir() {
            collect_jsonl_files(&path, depth + 1, files);
            continue;
        }
        let is_jsonl = path
            .extension()
            .and_then(|extension| extension.to_str())
            .map(|extension| extension.eq_ignore_ascii_case("jsonl"))
            .unwrap_or(false);
        if file_type.is_file() && is_jsonl {
            files.push(path);
        }
    }
}

fn read_directory(path: &Path) -> Option<Vec<fs::DirEntry>> {
    let mut entries: Vec<fs::DirEntry> = fs::read_dir(path).ok()?.filter_map(Result::ok).collect();
    entries.sort_by_key(|entry| entry.file_name());
    Some(entries)
}

fn sort_paths_by_modified_desc(files: &mut [PathBuf]) {
    files.sort_by_key(|path| {
        fs::metadata(path)
            .ok()
            .map(|metadata| std::cmp::Reverse(modified_ms(&metadata)))
            .unwrap_or(std::cmp::Reverse(0))
    });
}

fn modified_ms(metadata: &fs::Metadata) -> i64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

fn read_file_limited(path: &Path, max_bytes: u64) -> std::io::Result<Vec<u8>> {
    let file = File::open(path)?;
    let mut bytes = Vec::new();
    file.take(max_bytes).read_to_end(&mut bytes)?;
    Ok(bytes)
}

fn read_first_line(path: &Path, max_bytes: u64) -> std::io::Result<String> {
    let bytes = read_file_limited(path, max_bytes)?;
    let text = String::from_utf8_lossy(&bytes);
    Ok(text.lines().next().unwrap_or_default().to_string())
}

fn read_head_tail_lines(
    path: &Path,
    head_bytes: u64,
    tail_bytes: u64,
) -> std::io::Result<Vec<String>> {
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    let mut output = String::new();
    let head_count = length.min(head_bytes);
    let mut head = vec![0_u8; usize::try_from(head_count).unwrap_or(0)];
    file.read_exact(&mut head)?;
    output.push_str(&String::from_utf8_lossy(&head));

    if length > head_bytes + tail_bytes {
        file.seek(SeekFrom::Start(length - tail_bytes))?;
        let mut tail = vec![0_u8; usize::try_from(tail_bytes).unwrap_or(0)];
        file.read_exact(&mut tail)?;
        output.push('\n');
        output.push_str(&String::from_utf8_lossy(&tail));
    }
    Ok(output.lines().map(ToOwned::to_owned).collect())
}

fn path_matches_target(candidate: &str, target: &str) -> bool {
    normalize_path_for_match(Path::new(candidate)) == target
}

fn normalize_path_for_match(path: &Path) -> String {
    let resolved = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let raw = resolved.to_string_lossy();
    let stripped = if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw.into_owned()
    };
    let mut normalized = stripped.replace('\\', "/");
    while normalized.len() > 1 && normalized.ends_with('/') {
        normalized.pop();
    }
    #[cfg(windows)]
    {
        normalized = normalized.to_ascii_lowercase();
    }
    normalized
}

fn fallback_session_title(provider_name: &str, external_id: &str) -> String {
    let short_id: String = external_id.chars().take(8).collect();
    format!("{provider_name} 会话 {short_id}")
}

fn dedupe_and_sort_sessions(sessions: &mut Vec<CliSessionSummary>) {
    sessions.sort_by(|left, right| {
        right
            .updated_at_ms
            .cmp(&left.updated_at_ms)
            .then_with(|| left.provider.cmp(&right.provider))
            .then_with(|| left.external_id.cmp(&right.external_id))
    });
    let mut seen = HashSet::new();
    sessions.retain(|session| seen.insert((session.provider.clone(), session.external_id.clone())));
}

fn run_cli_output(
    executable: &Path,
    args: &[String],
    current_dir: Option<&Path>,
) -> std::io::Result<Output> {
    #[cfg(windows)]
    {
        let extension = executable
            .extension()
            .and_then(|value| value.to_str())
            .map(|value| value.to_ascii_lowercase())
            .unwrap_or_default();
        if matches!(extension.as_str(), "cmd" | "bat" | "ps1") {
            let mut script = format!(
                "$ErrorActionPreference = 'Stop'; & {}",
                powershell_quote(&executable.to_string_lossy())
            );
            for arg in args {
                script.push(' ');
                script.push_str(&powershell_quote(arg));
            }
            script.push_str(
                "; $success = $?; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }; if ($success) { exit 0 }; exit 1",
            );
            let mut command = Command::new("powershell.exe");
            command.args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &script,
            ]);
            if let Some(directory) = current_dir {
                command.current_dir(directory);
            }
            command.creation_flags(CREATE_NO_WINDOW);
            return command.output();
        }
    }
    let mut command = Command::new(executable);
    command.args(args);
    if let Some(directory) = current_dir {
        command.current_dir(directory);
    }
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);
    command.output()
}

#[cfg(windows)]
fn powershell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn sanitize_command_output(bytes: &[u8]) -> String {
    let output = String::from_utf8_lossy(bytes);
    let cleaned: String = output
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect();
    cleaned
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(400)
        .collect()
}

fn parse_timestamp_ms(value: &Value) -> Option<i64> {
    if let Some(number) = value.as_f64() {
        if !number.is_finite() || number <= 0.0 {
            return None;
        }
        if number < 100_000_000_000.0 {
            return Some((number * 1_000.0) as i64);
        }
        return Some(number as i64);
    }
    value.as_str().and_then(parse_iso_timestamp_ms)
}

fn parse_iso_timestamp_ms(input: &str) -> Option<i64> {
    let text = input.trim();
    if text.len() < 19 || !text.is_ascii() {
        return None;
    }
    let bytes = text.as_bytes();
    if bytes.get(4) != Some(&b'-')
        || bytes.get(7) != Some(&b'-')
        || !matches!(bytes.get(10), Some(b'T' | b't' | b' '))
        || bytes.get(13) != Some(&b':')
        || bytes.get(16) != Some(&b':')
    {
        return None;
    }
    let year = parse_ascii_u32(&text[0..4])? as i64;
    let month = parse_ascii_u32(&text[5..7])?;
    let day = parse_ascii_u32(&text[8..10])?;
    let hour = parse_ascii_u32(&text[11..13])? as i64;
    let minute = parse_ascii_u32(&text[14..16])? as i64;
    let second = parse_ascii_u32(&text[17..19])? as i64;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }

    let mut index = 19;
    let mut millis = 0_i64;
    if bytes.get(index) == Some(&b'.') {
        index += 1;
        let start = index;
        while bytes.get(index).map(u8::is_ascii_digit).unwrap_or(false) {
            index += 1;
        }
        if index == start {
            return None;
        }
        let fraction = &text[start..index];
        let mut padded: String = fraction.chars().take(3).collect();
        while padded.len() < 3 {
            padded.push('0');
        }
        millis = padded.parse::<i64>().ok()?;
    }
    let offset_seconds = match bytes.get(index) {
        None => 0_i64,
        Some(b'Z' | b'z') if index + 1 == bytes.len() => 0_i64,
        Some(sign @ (b'+' | b'-')) if index + 6 == bytes.len() => {
            if bytes.get(index + 3) != Some(&b':') {
                return None;
            }
            let offset_hour = parse_ascii_u32(&text[index + 1..index + 3])? as i64;
            let offset_minute = parse_ascii_u32(&text[index + 4..index + 6])? as i64;
            if offset_hour > 23 || offset_minute > 59 {
                return None;
            }
            let total = offset_hour * 3_600 + offset_minute * 60;
            if *sign == b'+' {
                total
            } else {
                -total
            }
        }
        _ => return None,
    };
    let days = days_from_civil(year, month, day);
    let seconds = days
        .checked_mul(86_400)?
        .checked_add(hour.checked_mul(3_600)?)?
        .checked_add(minute.checked_mul(60)?)?
        .checked_add(second)?
        .checked_sub(offset_seconds)?;
    seconds.checked_mul(1_000)?.checked_add(millis)
}

fn parse_ascii_u32(value: &str) -> Option<u32> {
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    value.parse().ok()
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let adjusted_year = if month <= 2 { year - 1 } else { year };
    let era = if adjusted_year >= 0 {
        adjusted_year
    } else {
        adjusted_year - 399
    } / 400;
    let year_of_era = adjusted_year - era * 400;
    let shifted_month = i64::from((month + 9) % 12);
    let day_of_year = (153 * shifted_month + 2) / 5 + i64::from(day) - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!(
            "aiterm-sessions-{label}-{}-{nanos}",
            std::process::id()
        ))
    }

    fn assert_close(actual: i64, expected: i64) {
        assert!((actual - expected).abs() <= 1_000);
    }

    #[test]
    fn parses_claude_project_sessions_for_the_target_directory() {
        let root = temp_root("claude");
        let workspace = root.join("workspace");
        let project_dir = root.join("projects").join("encoded");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&project_dir).unwrap();
        let session_path = project_dir.join("claude-session-1.jsonl");
        let lines = [
            json!({
                "type": "user",
                "cwd": workspace.to_string_lossy(),
                "sessionId": "claude-session-1",
            })
            .to_string(),
            json!({
                "type": "ai-title",
                "aiTitle": "修复窗口关闭",
            })
            .to_string(),
        ];
        fs::write(&session_path, lines.join("\n")).unwrap();
        let unrelated = project_dir.join("other.jsonl");
        fs::write(
            &unrelated,
            json!({
                "type": "user",
                "cwd": root.join("other").to_string_lossy(),
                "sessionId": "other-session",
            })
            .to_string(),
        )
        .unwrap();
        let target = normalize_path_for_match(&workspace);

        let sessions = collect_claude_sessions(&root.join("projects"), &target);

        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].provider, "claude");
        assert_eq!(sessions[0].external_id, "claude-session-1");
        assert_eq!(sessions[0].title, "修复窗口关闭");
        assert!(sessions[0].updated_at_ms > 0);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn parses_codebuddy_project_sessions_and_filters_other_workspaces() {
        let root = temp_root("codebuddy");
        let workspace = root.join("workspace");
        let project_dir = root.join("projects").join("f-yhpei-aiTerm");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&project_dir).unwrap();
        fs::write(
            project_dir.join("01a2c176-ef15-794c-8352-fc8667c9d725.jsonl"),
            [
                json!({
                    "type": "user",
                    "cwd": workspace.to_string_lossy(),
                    "sessionId": "01a2c176-ef15-794c-8352-fc8667c9d725",
                })
                .to_string(),
                json!({
                    "type": "ai-title",
                    "aiTitle": "Greeting in Chinese",
                })
                .to_string(),
            ]
            .join("\n"),
        )
        .unwrap();
        fs::write(
            project_dir.join("other-workspace.jsonl"),
            json!({
                "type": "user",
                "cwd": root.join("other-workspace").to_string_lossy(),
                "sessionId": "other-workspace-session",
            })
            .to_string(),
        )
        .unwrap();
        let target = normalize_path_for_match(&workspace);

        let sessions = collect_codebuddy_sessions(&root.join("projects"), &target);

        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].provider, "codebuddy");
        assert_eq!(
            sessions[0].external_id,
            "01a2c176-ef15-794c-8352-fc8667c9d725"
        );
        assert_eq!(sessions[0].title, "Greeting in Chinese");
        assert_eq!(sessions[0].cwd, workspace.to_string_lossy());
        assert!(sessions[0].updated_at_ms > 0);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn parses_qoder_project_sessions_and_filters_other_workspaces() {
        let root = temp_root("qoder");
        let workspace = root.join("workspace");
        let project_dir = root.join("projects").join("F--workspace");
        let session_id = "177823e3-be5e-4a4e-b0ad-ceef6f3dabc2";
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(project_dir.join(session_id)).unwrap();
        fs::write(
            project_dir.join(session_id).join("state.json"),
            json!({ "sessionId": session_id }).to_string(),
        )
        .unwrap();
        fs::write(
            project_dir.join(format!("{session_id}.jsonl")),
            [
                json!({
                    "type": "workspace-directories",
                    "sessionId": session_id,
                    "directories": [workspace.to_string_lossy()],
                })
                .to_string(),
                json!({
                    "type": "user",
                    "cwd": workspace.to_string_lossy(),
                    "sessionId": session_id,
                })
                .to_string(),
                json!({
                    "type": "ai-title",
                    "sessionId": session_id,
                    "aiTitle": "读取 opencode 历史会话",
                })
                .to_string(),
            ]
            .join("\n"),
        )
        .unwrap();
        fs::write(
            project_dir.join("other-workspace.jsonl"),
            [
                json!({
                    "type": "user",
                    "cwd": root.join("other-workspace").to_string_lossy(),
                    "sessionId": "other-workspace-session",
                })
                .to_string(),
                json!({
                    "type": "ai-title",
                    "sessionId": "other-workspace-session",
                    "aiTitle": "其他工作区",
                })
                .to_string(),
            ]
            .join("\n"),
        )
        .unwrap();
        let target = normalize_path_for_match(&workspace);

        let sessions = collect_qoder_sessions(&root.join("projects"), &target);

        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].provider, "qoder");
        assert_eq!(sessions[0].external_id, session_id);
        assert_eq!(sessions[0].title, "读取 opencode 历史会话");
        assert_eq!(sessions[0].cwd, workspace.to_string_lossy());
        assert!(sessions[0].updated_at_ms > 0);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn parses_codex_rollouts_with_session_index_titles_and_filters_subagents() {
        let root = temp_root("codex");
        let workspace = root.join("workspace");
        let rollout_dir = root.join("sessions").join("2026").join("12").join("25");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&rollout_dir).unwrap();
        fs::write(
            root.join("session_index.jsonl"),
            json!({
                "id": "codex-session-2",
                "thread_name": "修复会话列表",
                "updated_at": "2026-12-25T08:00:00Z",
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            rollout_dir.join("rollout-main.jsonl"),
            json!({
                "type": "session_meta",
                "payload": {
                    "id": "codex-session-2",
                    "cwd": workspace.to_string_lossy(),
                    "thread_source": "user",
                },
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            rollout_dir.join("rollout-subagent.jsonl"),
            json!({
                "type": "session_meta",
                "payload": {
                    "id": "codex-subagent-1",
                    "cwd": workspace.to_string_lossy(),
                    "thread_source": "subagent",
                },
            })
            .to_string(),
        )
        .unwrap();
        let target = normalize_path_for_match(&workspace);

        let sessions = collect_codex_sessions(&root, &target);

        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].provider, "codex");
        assert_eq!(sessions[0].external_id, "codex-session-2");
        assert_eq!(sessions[0].title, "修复会话列表");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn parses_opencode_json_and_filters_children_and_other_directories() {
        let target = normalize_path_for_match(Path::new("."));
        let payload = json!({
            "data": [{
                "id": "ses_abc123",
                "directory": ".",
                "title": "继续排查性能",
                "parentID": null,
                "time": { "updated": 1_700_000_000_000_i64 }
            }, {
                "id": "ses_child",
                "directory": ".",
                "title": "子会话",
                "parentID": "ses_abc123",
                "time": { "updated": 1_700_000_001_000_i64 }
            }, {
                "id": "ses_other",
                "directory": "missing-directory",
                "title": "其他目录",
                "time": { "updated": 1_700_000_002_000_i64 }
            }]
        });

        let sessions = parse_opencode_sessions(payload.to_string().as_bytes(), &target);

        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].external_id, "ses_abc123");
        assert_eq!(sessions[0].title, "继续排查性能");
        assert_eq!(sessions[0].updated_at_ms, 1_700_000_000_000);
    }

    #[test]
    fn parses_opencode_v2_json_with_top_level_timestamps_and_filters_children() {
        let target = normalize_path_for_match(Path::new("."));
        let payload = json!([{
            "id": "ses_v2_abc123",
            "title": "新版会话列表",
            "updated": 1_700_000_003_000_i64,
            "created": 1_700_000_000_000_i64,
            "projectId": "project-1",
            "directory": "."
        }, {
            "id": "ses_v2_child",
            "title": "子会话",
            "parentId": "ses_v2_abc123",
            "updated": 1_700_000_004_000_i64,
            "directory": "."
        }]);

        let sessions = parse_opencode_sessions(payload.to_string().as_bytes(), &target);

        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].external_id, "ses_v2_abc123");
        assert_eq!(sessions[0].title, "新版会话列表");
        assert_eq!(sessions[0].updated_at_ms, 1_700_000_003_000);
    }

    #[test]
    fn validates_provider_filters_for_targeted_scans() {
        assert_eq!(
            validate_provider_filter(vec![
                "qoder".to_string(),
                "qoder".to_string(),
                "opencode".to_string(),
            ])
            .unwrap(),
            vec!["qoder".to_string(), "opencode".to_string()]
        );
        assert_eq!(
            validate_provider_filter(vec!["unknown".to_string()])
                .unwrap_err()
                .code,
            "INVALID_PARAMS"
        );
        assert_eq!(
            validate_provider_filter(vec!["qoder".to_string(); 6])
                .unwrap_err()
                .code,
            "INVALID_PARAMS"
        );
    }

    #[test]
    fn validates_delete_policy_and_command_arguments() {
        assert_eq!(
            delete_command_args("claude", "claude-session-1")
                .unwrap_err()
                .code,
            "UNSUPPORTED"
        );
        assert_eq!(
            delete_command_args("qoder", "qoder-session-1")
                .unwrap_err()
                .code,
            "UNSUPPORTED"
        );
        let (command, args) = delete_command_args("codex", "codex-session-2").unwrap();
        assert_eq!(command, "codex");
        assert_eq!(args, vec!["delete", "--force", "codex-session-2"]);
        let (command, args) = delete_command_args("opencode", "ses_abc123").unwrap();
        assert_eq!(command, "opencode");
        assert_eq!(args, vec!["session", "delete", "ses_abc123"]);
        assert_eq!(
            validate_session_identity("codex", "../escape")
                .unwrap_err()
                .code,
            "INVALID_PARAMS"
        );
        assert!(validate_session_identity("qoder", "qoder-session-1").is_ok());
    }

    #[test]
    fn parses_iso_timestamps_with_timezone_offsets() {
        assert_eq!(parse_iso_timestamp_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_iso_timestamp_ms("1970-01-01T08:00:00+08:00"), Some(0));
        assert_close(
            parse_iso_timestamp_ms("2026-12-25T08:00:00.123Z").unwrap(),
            1_798_185_600_123,
        );
    }

    #[cfg(windows)]
    #[test]
    fn normalizes_windows_paths_case_insensitively() {
        assert_eq!(
            normalize_path_for_match(Path::new(r"C:\Work\Repo")),
            normalize_path_for_match(Path::new(r"c:\work\repo"))
        );
    }

    #[cfg(windows)]
    #[test]
    fn runs_windows_script_cli_and_preserves_exit_code() {
        let root = temp_root("cmd-runner");
        fs::create_dir_all(&root).unwrap();
        let script = root.join("probe.cmd");
        fs::write(&script, "@echo off\r\necho %~1\r\nexit /b 7\r\n").unwrap();

        let output = run_cli_output(&script, &["session".to_string()], None).unwrap();

        assert_eq!(output.status.code(), Some(7));
        assert!(String::from_utf8_lossy(&output.stdout).contains("session"));
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(windows)]
    #[test]
    fn runs_windows_script_cli_in_requested_directory() {
        let root = temp_root("cmd-cwd");
        let project = root.join("project");
        fs::create_dir_all(&project).unwrap();
        let script = root.join("pwd.cmd");
        fs::write(&script, "@echo off\r\necho %CD%\r\n").unwrap();

        let output = run_cli_output(&script, &[], Some(&project)).unwrap();

        assert!(output.status.success());
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.trim().to_ascii_lowercase().ends_with("project"));
        let _ = fs::remove_dir_all(root);
    }
}
