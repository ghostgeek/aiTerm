use crate::error::ApiError;
use serde::Serialize;
use serde_json::Value;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

const MAX_CONFIG_BYTES: usize = 512 * 1024;
const ALLOWED_KINDS: [&str; 4] = ["layout", "settings", "workspaces", "conversations"];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigLoadResult {
    pub value: Option<Value>,
    pub source: String,
    pub warning: Option<String>,
}

pub struct ConfigStore {
    root: PathBuf,
}

impl ConfigStore {
    pub fn from_app(app: &AppHandle) -> Result<Self, ApiError> {
        let root = app.path().app_config_dir().map_err(|error| {
            ApiError::new(
                "CONFIG_DIR_UNAVAILABLE",
                format!("failed to locate config dir: {error}"),
            )
        })?;
        Ok(Self { root })
    }

    #[cfg(test)]
    fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub fn load(&self, kind: &str) -> Result<ConfigLoadResult, ApiError> {
        validate_kind(kind)?;
        let current = self.path(kind);
        if current.exists() {
            match read_json(&current) {
                Ok(value) => {
                    return Ok(ConfigLoadResult {
                        value: Some(value),
                        source: "current".to_string(),
                        warning: None,
                    });
                }
                Err(error) => {
                    let quarantine = self.quarantine(kind, &current);
                    let mut warning = format!(
                        "{kind} config is invalid ({error}); isolated as {}",
                        quarantine.display()
                    );
                    if let Some(value) = self.load_backup(kind) {
                        warning.push_str("; restored previous backup");
                        return Ok(ConfigLoadResult {
                            value: Some(value),
                            source: "backup".to_string(),
                            warning: Some(warning),
                        });
                    }
                    return Ok(ConfigLoadResult {
                        value: None,
                        source: "default".to_string(),
                        warning: Some(warning),
                    });
                }
            }
        }

        if let Some(value) = self.load_backup(kind) {
            return Ok(ConfigLoadResult {
                value: Some(value),
                source: "backup".to_string(),
                warning: Some(format!("{kind} config missing; loaded previous backup")),
            });
        }

        Ok(ConfigLoadResult {
            value: None,
            source: "default".to_string(),
            warning: None,
        })
    }

    pub fn save(&self, kind: &str, value: &Value) -> Result<(), ApiError> {
        validate_kind(kind)?;
        let serialized = serde_json::to_vec_pretty(value).map_err(|error| {
            ApiError::new(
                "CONFIG_SERIALIZE_FAILED",
                format!("failed to serialize {kind}: {error}"),
            )
        })?;
        if serialized.len() > MAX_CONFIG_BYTES {
            return Err(ApiError::new(
                "CONFIG_TOO_LARGE",
                format!(
                    "{kind} config {} bytes exceeds {MAX_CONFIG_BYTES}",
                    serialized.len()
                ),
            ));
        }
        fs::create_dir_all(&self.root).map_err(|error| {
            ApiError::new(
                "CONFIG_IO_ERROR",
                format!("failed to create config dir: {error}"),
            )
        })?;

        let current = self.path(kind);
        let backup = self.backup_path(kind);
        let temp = self.temp_path(kind);
        write_atomic_file(&temp, &serialized)?;

        if current.exists() {
            if backup.exists() {
                fs::remove_file(&backup).map_err(|error| {
                    ApiError::new(
                        "CONFIG_IO_ERROR",
                        format!("failed to replace backup: {error}"),
                    )
                })?;
            }
            fs::rename(&current, &backup).map_err(|error| {
                ApiError::new(
                    "CONFIG_IO_ERROR",
                    format!("failed to move current config to backup: {error}"),
                )
            })?;
        }

        if let Err(error) = fs::rename(&temp, &current) {
            if backup.exists() {
                let _ = fs::rename(&backup, &current);
            }
            return Err(ApiError::new(
                "CONFIG_IO_ERROR",
                format!("failed to replace current config: {error}"),
            ));
        }
        sync_parent_dir(&self.root);
        Ok(())
    }

    fn load_backup(&self, kind: &str) -> Option<Value> {
        let backup = self.backup_path(kind);
        if !backup.exists() {
            return None;
        }
        read_json(&backup).ok()
    }

    fn path(&self, kind: &str) -> PathBuf {
        self.root.join(format!("{kind}.json"))
    }

    fn backup_path(&self, kind: &str) -> PathBuf {
        self.root.join(format!("{kind}.json.bak"))
    }

    fn temp_path(&self, kind: &str) -> PathBuf {
        self.root.join(format!("{kind}.json.tmp"))
    }

    fn quarantine(&self, kind: &str, current: &Path) -> PathBuf {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis())
            .unwrap_or(0);
        for suffix in 0..100 {
            let name = if suffix == 0 {
                format!("{kind}.corrupt.{timestamp}.json")
            } else {
                format!("{kind}.corrupt.{timestamp}.{suffix}.json")
            };
            let target = self.root.join(name);
            if !target.exists() && fs::rename(current, &target).is_ok() {
                return target;
            }
        }
        current.to_path_buf()
    }
}

fn validate_kind(kind: &str) -> Result<(), ApiError> {
    if ALLOWED_KINDS.contains(&kind) {
        Ok(())
    } else {
        Err(ApiError::new(
            "INVALID_PARAMS",
            format!("unsupported config kind: {kind}"),
        ))
    }
}

fn read_json(path: &Path) -> Result<Value, String> {
    let metadata = fs::metadata(path).map_err(|error| error.to_string())?;
    if metadata.len() > MAX_CONFIG_BYTES as u64 {
        return Err(format!(
            "file is {} bytes, limit is {MAX_CONFIG_BYTES}",
            metadata.len()
        ));
    }
    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    serde_json::from_slice(&bytes).map_err(|error| error.to_string())
}

fn write_atomic_file(path: &Path, bytes: &[u8]) -> Result<(), ApiError> {
    let mut options = OpenOptions::new();
    options.create(true).truncate(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file: File = options.open(path).map_err(|error| {
        ApiError::new(
            "CONFIG_IO_ERROR",
            format!("failed to open temp config: {error}"),
        )
    })?;
    file.write_all(bytes).map_err(|error| {
        ApiError::new(
            "CONFIG_IO_ERROR",
            format!("failed to write temp config: {error}"),
        )
    })?;
    file.sync_all().map_err(|error| {
        ApiError::new(
            "CONFIG_IO_ERROR",
            format!("failed to sync temp config: {error}"),
        )
    })?;
    Ok(())
}

fn sync_parent_dir(root: &Path) {
    #[cfg(unix)]
    {
        if let Ok(dir) = File::open(root) {
            let _ = dir.sync_all();
        }
    }
    #[cfg(not(unix))]
    {
        let _ = root;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root() -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir().join(format!("aiterm-config-{}-{nanos}", std::process::id()))
    }

    #[test]
    fn saves_loads_and_keeps_previous_backup() {
        let root = temp_root();
        let store = ConfigStore::new(root.clone());
        store
            .save("layout", &json!({"version": 1, "root": "a"}))
            .unwrap();
        store
            .save("layout", &json!({"version": 1, "root": "b"}))
            .unwrap();
        let loaded = store.load("layout").unwrap();
        assert_eq!(loaded.source, "current");
        assert_eq!(loaded.value.unwrap()["root"], "b");
        assert!(root.join("layout.json.bak").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn accepts_workspaces_config_kind() {
        let root = temp_root();
        let store = ConfigStore::new(root.clone());
        store
            .save(
                "workspaces",
                &json!({
                    "version": 1,
                    "activeWorkspaceId": "workspace-a",
                    "workspaces": []
                }),
            )
            .unwrap();
        let loaded = store.load("workspaces").unwrap();
        assert_eq!(loaded.source, "current");
        assert_eq!(loaded.value.unwrap()["activeWorkspaceId"], "workspace-a");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn accepts_conversations_config_kind() {
        let root = temp_root();
        let store = ConfigStore::new(root.clone());
        store
            .save("conversations", &json!({"version": 1, "conversations": []}))
            .unwrap();
        let loaded = store.load("conversations").unwrap();
        assert_eq!(loaded.source, "current");
        assert_eq!(loaded.value.unwrap()["version"], 1);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn isolates_corrupt_current_and_recovers_backup() {
        let root = temp_root();
        let store = ConfigStore::new(root.clone());
        store.save("settings", &json!({"version": 1})).unwrap();
        store.save("settings", &json!({"version": 2})).unwrap();
        fs::write(root.join("settings.json"), b"{not-json").unwrap();
        let loaded = store.load("settings").unwrap();
        assert_eq!(loaded.source, "backup");
        assert_eq!(loaded.value.unwrap()["version"], 1);
        assert!(loaded.warning.unwrap().contains("invalid"));
        let has_corrupt = fs::read_dir(&root)
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().contains(".corrupt."));
        assert!(has_corrupt);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn rejects_unknown_kinds_and_oversized_payloads() {
        let root = temp_root();
        let store = ConfigStore::new(root.clone());
        assert_eq!(
            store.load("../settings").unwrap_err().code,
            "INVALID_PARAMS"
        );
        let large = Value::String("x".repeat(MAX_CONFIG_BYTES + 1));
        assert_eq!(
            store.save("settings", &large).unwrap_err().code,
            "CONFIG_TOO_LARGE"
        );
        let _ = fs::remove_dir_all(root);
    }
}
