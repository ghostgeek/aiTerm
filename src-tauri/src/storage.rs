use crate::error::ApiError;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

pub fn config_dir(app: &AppHandle) -> Result<PathBuf, ApiError> {
    #[cfg(target_os = "macos")]
    {
        app.path()
            .home_dir()
            .map(|home| home.join(".ai_term"))
            .map_err(|error| {
                ApiError::new(
                    "CONFIG_DIR_UNAVAILABLE",
                    format!("failed to locate home directory: {error}"),
                )
            })
    }

    #[cfg(not(target_os = "macos"))]
    {
        app.path().app_config_dir().map_err(|error| {
            ApiError::new(
                "CONFIG_DIR_UNAVAILABLE",
                format!("failed to locate config dir: {error}"),
            )
        })
    }
}

pub fn log_dir(app: &AppHandle) -> Result<PathBuf, ApiError> {
    #[cfg(target_os = "macos")]
    {
        app.path()
            .home_dir()
            .map(|home| home.join(".ai_term").join("logs"))
            .map_err(|error| {
                ApiError::new(
                    "LOG_DIR_UNAVAILABLE",
                    format!("failed to locate home directory: {error}"),
                )
            })
    }

    #[cfg(not(target_os = "macos"))]
    {
        app.path().app_log_dir().map_err(|error| {
            ApiError::new(
                "LOG_DIR_UNAVAILABLE",
                format!("failed to locate log dir: {error}"),
            )
        })
    }
}
