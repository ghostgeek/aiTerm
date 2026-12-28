use crate::error::ApiError;
use crate::job::JobHandle;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt, ReadHalf, WriteHalf};
use tokio::sync::oneshot;

const PROTOCOL_VERSION: u32 = 1;
const MAX_FRAME_BYTES: usize = 2 * 1024 * 1024;
const DEFAULT_MAX_SESSIONS: u32 = 16;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);
const HOST_STABLE_WINDOW: Duration = Duration::from_secs(60);
const MAX_CONSECUTIVE_HOST_FAILURES: u32 = 2;

type PendingSender = oneshot::Sender<Result<Value, ApiError>>;

#[cfg(windows)]
type IpcStream = tokio::net::windows::named_pipe::NamedPipeClient;
#[cfg(unix)]
type IpcStream = tokio::net::UnixStream;
type IpcWriteHalf = WriteHalf<IpcStream>;

pub trait EventSink: Send + Sync {
    fn emit(&self, event: &str, payload: Value);
}

pub struct LaunchConfig {
    pub resource_dir: Option<PathBuf>,
    pub node_bin: Option<PathBuf>,
    pub host_script: Option<PathBuf>,
    pub ipc_endpoint: Option<String>,
    pub log_file: Option<PathBuf>,
}

impl LaunchConfig {
    pub fn from_resource_dir(resource_dir: Option<PathBuf>) -> Self {
        Self {
            resource_dir,
            node_bin: std::env::var_os("AITERM_NODE_BIN").map(PathBuf::from),
            host_script: std::env::var_os("AITERM_TERMINAL_HOST_SCRIPT").map(PathBuf::from),
            ipc_endpoint: Some(
                std::env::var("AITERM_TERMINAL_HOST_ENDPOINT")
                    .ok()
                    .filter(|value| !value.trim().is_empty())
                    .unwrap_or_else(default_terminal_host_endpoint),
            ),
            log_file: None,
        }
    }
}

fn default_terminal_host_endpoint() -> String {
    let user_scope = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .or_else(|| std::env::var_os("USERNAME"))
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "local-user".to_string());
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in format!("aiterm-terminal-host-v1\0{user_scope}").as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let name = format!("aiterm-terminal-host-v1-{hash:016x}");
    #[cfg(windows)]
    {
        format!("\\\\.\\pipe\\{name}")
    }
    #[cfg(unix)]
    {
        if let Some(runtime_dir) = std::env::var_os("XDG_RUNTIME_DIR") {
            let candidate = PathBuf::from(runtime_dir).join(format!("{name}.sock"));
            if candidate.as_os_str().len() <= 100 {
                return candidate.to_string_lossy().into_owned();
            }
        }
        std::env::temp_dir()
            .join(format!("{name}.sock"))
            .to_string_lossy()
            .into_owned()
    }
}

#[cfg(windows)]
async fn connect_ipc_once(endpoint: &str) -> std::io::Result<IpcStream> {
    tokio::net::windows::named_pipe::ClientOptions::new().open(endpoint)
}

#[cfg(unix)]
async fn connect_ipc_once(endpoint: &str) -> std::io::Result<IpcStream> {
    tokio::net::UnixStream::connect(endpoint).await
}

async fn connect_existing_ipc(endpoint: &str) -> Option<IpcStream> {
    let deadline = Instant::now() + Duration::from_millis(350);
    loop {
        match connect_ipc_once(endpoint).await {
            Ok(stream) => return Some(stream),
            Err(error) => {
                if !is_transient_ipc_error(&error) || Instant::now() >= deadline {
                    return None;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }
    }
}

fn is_transient_ipc_error(error: &std::io::Error) -> bool {
    #[cfg(windows)]
    {
        matches!(error.raw_os_error(), Some(2) | Some(231)) || error.kind() == ErrorKind::NotFound
    }
    #[cfg(unix)]
    {
        matches!(
            error.kind(),
            ErrorKind::NotFound | ErrorKind::ConnectionRefused | ErrorKind::WouldBlock
        )
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HostState {
    #[default]
    Stopped,
    Starting,
    Ready,
    Restarting,
    Unavailable,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStatus {
    pub running: bool,
    pub state: HostState,
    pub pid: Option<u32>,
    pub restart_count: u32,
    pub consecutive_failures: u32,
    pub manual_retry_required: bool,
    pub protocol_version: Option<u32>,
    pub host_version: Option<String>,
    pub node_version: Option<String>,
    pub node_pty_version: Option<String>,
    pub conpty_version: Option<String>,
    pub platform: Option<String>,
    pub max_sessions: Option<u32>,
    pub last_error: Option<String>,
}

#[derive(Clone)]
struct SessionMeta {
    stream_epoch: u32,
    last_seq: u64,
    generation: u64,
}

struct HostProcess {
    child: Option<Arc<Mutex<Child>>>,
    writer: HostWriter,
    reader_abort: Option<tokio::task::AbortHandle>,
    pending: Arc<Mutex<HashMap<u64, PendingSender>>>,
    _job: Option<JobHandle>,
    generation: u64,
    started_at: Instant,
    failure_recorded: Arc<AtomicBool>,
    alive: Arc<AtomicBool>,
    persistent: bool,
}

enum HostWriter {
    Stdio(Arc<Mutex<ChildStdin>>),
    Ipc(Arc<tokio::sync::Mutex<IpcWriteHalf>>),
}

enum WriterHandle {
    Stdio(Arc<Mutex<ChildStdin>>),
    Ipc(Arc<tokio::sync::Mutex<IpcWriteHalf>>),
}

struct ReaderContext {
    sink: Arc<dyn EventSink>,
    pending: Arc<Mutex<HashMap<u64, PendingSender>>>,
    runtime: Arc<RuntimeState>,
    generation: u64,
    failure_recorded: Arc<AtomicBool>,
    started_at: Instant,
    alive: Arc<AtomicBool>,
}

#[derive(Default)]
struct SupervisorState {
    restart_count: u32,
    consecutive_failures: u32,
    manual_retry_required: bool,
    has_started: bool,
}

#[derive(Default)]
struct RuntimeState {
    sessions: Mutex<HashMap<String, SessionMeta>>,
    status: Mutex<HostStatus>,
    supervisor: Mutex<SupervisorState>,
    active_generation: AtomicU64,
}

impl RuntimeState {
    fn status_snapshot(&self) -> HostStatus {
        self.status.lock().unwrap().clone()
    }

    fn sync_supervisor(status: &mut HostStatus, supervisor: &SupervisorState) {
        status.restart_count = supervisor.restart_count;
        status.consecutive_failures = supervisor.consecutive_failures;
        status.manual_retry_required = supervisor.manual_retry_required;
    }

    fn prepare_start(&self, generation: u64) -> HostStatus {
        let snapshot = {
            let mut supervisor = self.supervisor.lock().unwrap();
            let is_restart = supervisor.has_started;
            if is_restart {
                supervisor.restart_count = supervisor.restart_count.saturating_add(1);
            }
            supervisor.has_started = true;

            let mut status = self.status.lock().unwrap();
            status.running = false;
            status.pid = None;
            status.state = if is_restart {
                HostState::Restarting
            } else {
                HostState::Starting
            };
            status.last_error = None;
            Self::sync_supervisor(&mut status, &supervisor);
            status.clone()
        };
        self.active_generation.store(generation, Ordering::SeqCst);
        snapshot
    }

    fn mark_spawned(&self, generation: u64, pid: u32) -> Option<HostStatus> {
        if self.active_generation.load(Ordering::SeqCst) != generation {
            return None;
        }
        let mut status = self.status.lock().unwrap();
        status.running = true;
        status.pid = Some(pid);
        Some(status.clone())
    }

    fn mark_ready(&self, generation: u64, ready: &Value) -> Option<HostStatus> {
        if self.active_generation.load(Ordering::SeqCst) != generation {
            return None;
        }
        let supervisor = self.supervisor.lock().unwrap();
        let mut status = self.status.lock().unwrap();
        status.running = true;
        status.state = HostState::Ready;
        status.protocol_version = ready
            .get("protocolVersion")
            .and_then(Value::as_u64)
            .map(|value| value as u32);
        status.host_version = ready
            .get("hostVersion")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        status.node_version = ready
            .get("nodeVersion")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        status.node_pty_version = ready
            .get("nodePtyVersion")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        status.conpty_version = ready
            .get("conptyVersion")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        status.platform = ready
            .get("platform")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned);
        status.max_sessions = ready
            .get("maxSessions")
            .and_then(Value::as_u64)
            .map(|value| value as u32);
        if let Some(pid) = ready
            .get("pid")
            .and_then(Value::as_u64)
            .and_then(|value| u32::try_from(value).ok())
        {
            status.pid = Some(pid);
        }
        status.last_error = None;
        Self::sync_supervisor(&mut status, &supervisor);
        Some(status.clone())
    }

    fn record_failure(
        &self,
        generation: u64,
        failure_recorded: &AtomicBool,
        elapsed: Duration,
        error: &str,
    ) -> Option<HostStatus> {
        if self.active_generation.load(Ordering::SeqCst) != generation {
            return None;
        }
        if failure_recorded.swap(true, Ordering::SeqCst) {
            return None;
        }

        let status = {
            let mut supervisor = self.supervisor.lock().unwrap();
            if elapsed >= HOST_STABLE_WINDOW {
                supervisor.consecutive_failures = 0;
            }
            supervisor.consecutive_failures = supervisor.consecutive_failures.saturating_add(1);
            supervisor.manual_retry_required =
                supervisor.consecutive_failures >= MAX_CONSECUTIVE_HOST_FAILURES;

            let mut status = self.status.lock().unwrap();
            status.running = false;
            status.pid = None;
            status.state = HostState::Unavailable;
            status.last_error = Some(error.to_string());
            Self::sync_supervisor(&mut status, &supervisor);
            status.clone()
        };
        let _ = self.active_generation.compare_exchange(
            generation,
            0,
            Ordering::SeqCst,
            Ordering::SeqCst,
        );
        Some(status)
    }

    fn mark_stopped(&self, generation: u64) -> Option<HostStatus> {
        self.active_generation
            .compare_exchange(generation, 0, Ordering::SeqCst, Ordering::SeqCst)
            .ok()?;
        let supervisor = self.supervisor.lock().unwrap();
        let mut status = self.status.lock().unwrap();
        status.running = false;
        status.pid = None;
        status.state = HostState::Stopped;
        status.last_error = None;
        Self::sync_supervisor(&mut status, &supervisor);
        Some(status.clone())
    }

    fn restart_blocked_error(&self) -> Option<ApiError> {
        let supervisor = self.supervisor.lock().unwrap();
        if !supervisor.manual_retry_required {
            return None;
        }
        Some(
            ApiError::new(
                "HOST_UNAVAILABLE",
                "terminal-host auto-restart limit reached; manual retry required",
            )
            .retryable()
            .with_details(json!({
                "restartExhausted": true,
                "restartCount": supervisor.restart_count,
                "consecutiveFailures": supervisor.consecutive_failures
            })),
        )
    }

    fn reset_manual_retry(&self) -> HostStatus {
        let mut supervisor = self.supervisor.lock().unwrap();
        supervisor.consecutive_failures = 0;
        supervisor.manual_retry_required = false;
        let mut status = self.status.lock().unwrap();
        Self::sync_supervisor(&mut status, &supervisor);
        status.clone()
    }
}

pub struct TerminalBridge {
    host: Mutex<Option<HostProcess>>,
    start_lock: tokio::sync::Mutex<()>,
    next_id: AtomicU64,
    next_generation: AtomicU64,
    runtime: Arc<RuntimeState>,
    sink: Arc<dyn EventSink>,
    launch: LaunchConfig,
}

impl TerminalBridge {
    pub fn new(sink: Arc<dyn EventSink>, launch: LaunchConfig) -> Self {
        Self {
            host: Mutex::new(None),
            start_lock: tokio::sync::Mutex::new(()),
            next_id: AtomicU64::new(1),
            next_generation: AtomicU64::new(1),
            runtime: Arc::new(RuntimeState::default()),
            sink,
            launch,
        }
    }

    pub fn status(&self) -> HostStatus {
        self.runtime.status_snapshot()
    }

    pub fn register_session(&self, result: &Value) {
        let Some(session_id) = result.get("sessionId").and_then(Value::as_str) else {
            return;
        };
        let generation = self.runtime.active_generation.load(Ordering::SeqCst);
        if generation == 0 {
            return;
        }
        let stream_epoch = result
            .get("streamEpoch")
            .and_then(Value::as_u64)
            .unwrap_or(1) as u32;
        self.runtime.sessions.lock().unwrap().insert(
            session_id.to_string(),
            SessionMeta {
                stream_epoch,
                last_seq: 0,
                generation,
            },
        );
    }

    pub fn session_epoch(&self, session_id: &str) -> u32 {
        self.runtime
            .sessions
            .lock()
            .unwrap()
            .get(session_id)
            .map(|meta| meta.stream_epoch)
            .unwrap_or(1)
    }

    pub async fn ensure_started(&self) -> Result<(), ApiError> {
        let _start_guard = self.start_lock.lock().await;
        self.ensure_started_locked().await
    }

    pub async fn retry_host(&self) -> Result<(), ApiError> {
        let _start_guard = self.start_lock.lock().await;
        let _ = self.runtime.reset_manual_retry();
        self.ensure_started_locked().await
    }

    pub fn detach(&self) {
        let host = self.host.lock().unwrap().take();
        let Some(host) = host else {
            return;
        };
        host.failure_recorded.store(true, Ordering::SeqCst);
        if let Some(abort) = host.reader_abort.as_ref() {
            abort.abort();
        }
        let generation = host.generation;
        self.runtime
            .sessions
            .lock()
            .unwrap()
            .retain(|_, meta| meta.generation != generation);
        drop(host);
        if let Some(status) = self.runtime.mark_stopped(generation) {
            self.emit_status(&status);
        }
    }

    async fn attach_existing_host(&self, stream: IpcStream) -> Result<(), ApiError> {
        let generation = self.next_generation.fetch_add(1, Ordering::SeqCst);
        let starting_status = self.runtime.prepare_start(generation);
        self.emit_status(&starting_status);
        let failure_recorded = Arc::new(AtomicBool::new(false));
        let alive = Arc::new(AtomicBool::new(true));
        let started_at = Instant::now();
        let pending: Arc<Mutex<HashMap<u64, PendingSender>>> = Arc::new(Mutex::new(HashMap::new()));
        let (reader, writer) = tokio::io::split(stream);
        let reader_context = ReaderContext {
            sink: Arc::clone(&self.sink),
            pending: Arc::clone(&pending),
            runtime: Arc::clone(&self.runtime),
            generation,
            failure_recorded: Arc::clone(&failure_recorded),
            started_at,
            alive: Arc::clone(&alive),
        };
        let reader_abort = tokio::spawn(async move {
            spawn_ipc_reader_loop(reader, reader_context).await;
        })
        .abort_handle();
        *self.host.lock().unwrap() = Some(HostProcess {
            child: None,
            writer: HostWriter::Ipc(Arc::new(tokio::sync::Mutex::new(writer))),
            reader_abort: Some(reader_abort),
            pending,
            _job: None,
            generation,
            started_at,
            failure_recorded,
            alive,
            persistent: true,
        });

        let ready = self
            .request_inner(
                "init",
                json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "maxSessions": DEFAULT_MAX_SESSIONS,
                    "logLevel": "info"
                }),
                HANDSHAKE_TIMEOUT,
            )
            .await;
        match ready {
            Ok(ready) => match self.runtime.mark_ready(generation, &ready) {
                Some(status) => {
                    self.emit_status(&status);
                    Ok(())
                }
                None => Err(ApiError::new(
                    "HOST_UNAVAILABLE",
                    "terminal-host exited during handshake",
                )),
            },
            Err(error) => {
                let failure_recorded = {
                    let guard = self.host.lock().unwrap();
                    guard
                        .as_ref()
                        .filter(|host| host.generation == generation)
                        .map(|host| Arc::clone(&host.failure_recorded))
                };
                if let Some(failure_recorded) = failure_recorded {
                    let status = self.runtime.record_failure(
                        generation,
                        &failure_recorded,
                        started_at.elapsed(),
                        &error.code,
                    );
                    self.terminate_generation(generation, false);
                    if let Some(status) = status {
                        self.emit_status(&status);
                    }
                }
                Err(error)
            }
        }
    }

    async fn ensure_started_locked(&self) -> Result<(), ApiError> {
        let stale = {
            let guard = self.host.lock().unwrap();
            if let Some(host) = guard.as_ref() {
                let child_exited = if host.persistent {
                    false
                } else {
                    match host.child.as_ref() {
                        Some(child) => !matches!(child.lock().unwrap().try_wait(), Ok(None)),
                        None => false,
                    }
                };
                if host.alive.load(Ordering::SeqCst) && !child_exited {
                    return Ok(());
                }
                Some((
                    host.generation,
                    Arc::clone(&host.failure_recorded),
                    host.started_at.elapsed(),
                ))
            } else {
                None
            }
        };
        if let Some((generation, failure_recorded, elapsed)) = stale {
            let status =
                self.runtime
                    .record_failure(generation, &failure_recorded, elapsed, "HOST_EXITED");
            self.terminate_generation(generation, false);
            if let Some(status) = status {
                self.emit_status(&status);
            }
        }
        if let Some(error) = self.runtime.restart_blocked_error() {
            return Err(error);
        }
        if let Some(endpoint) = self.launch.ipc_endpoint.as_deref() {
            if let Some(stream) = connect_existing_ipc(endpoint).await {
                return self.attach_existing_host(stream).await;
            }
        }
        self.start_host().await
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value, ApiError> {
        self.request_inner(method, params, REQUEST_TIMEOUT).await
    }

    #[cfg(test)]
    pub async fn shutdown(&self) {
        let running = self.host.lock().unwrap().is_some();
        if !running {
            return;
        }
        {
            let guard = self.host.lock().unwrap();
            if let Some(host) = guard.as_ref() {
                host.failure_recorded.store(true, Ordering::SeqCst);
            }
        }

        let _ = self
            .request_inner("shutdown", json!({}), Duration::from_secs(5))
            .await;

        let host = self.host.lock().unwrap().take();
        if let Some(host) = host {
            host.failure_recorded.store(true, Ordering::SeqCst);
            let status = self.runtime.mark_stopped(host.generation);
            let alive = Arc::clone(&host.alive);
            let child = host.child.clone();
            let reader_abort = host.reader_abort.clone();
            drop(host);
            let deadline = Instant::now() + Duration::from_secs(2);
            while alive.load(Ordering::SeqCst) && Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            if alive.load(Ordering::SeqCst) {
                if let Some(abort) = reader_abort {
                    abort.abort();
                }
            }
            if let Some(child) = child {
                let _ = tokio::task::spawn_blocking(move || {
                    let mut guard = child.lock().unwrap();
                    let deadline = Instant::now() + Duration::from_secs(2);
                    loop {
                        match guard.try_wait() {
                            Ok(Some(_)) => return,
                            Ok(None) if Instant::now() < deadline => {
                                std::thread::sleep(Duration::from_millis(20));
                            }
                            _ => {
                                let _ = guard.kill();
                                let _ = guard.wait();
                                return;
                            }
                        }
                    }
                })
                .await;
            }
            if let Some(status) = status {
                self.emit_status(&status);
            }
        }
    }

    async fn start_host(&self) -> Result<(), ApiError> {
        let (node, script) = resolve_launch(&self.launch)?;
        let generation = self.next_generation.fetch_add(1, Ordering::SeqCst);
        let starting_status = self.runtime.prepare_start(generation);
        self.emit_status(&starting_status);

        let failure_recorded = Arc::new(AtomicBool::new(false));
        let started_at = Instant::now();
        if let Some(endpoint) = self.launch.ipc_endpoint.clone() {
            return self
                .start_ipc_host(
                    &node,
                    &script,
                    &endpoint,
                    generation,
                    failure_recorded,
                    started_at,
                )
                .await;
        }
        let mut command = Command::new(&node);
        command
            .arg(&script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                let api_error = ApiError::new(
                    "HOST_UNAVAILABLE",
                    format!(
                        "failed to spawn terminal-host with {}: {error}",
                        node.display()
                    ),
                );
                if let Some(status) = self.runtime.record_failure(
                    generation,
                    &failure_recorded,
                    started_at.elapsed(),
                    &api_error.code,
                ) {
                    self.emit_status(&status);
                }
                return Err(api_error);
            }
        };

        let job = match JobHandle::assign(&child) {
            Ok(job) => Some(job),
            Err(message) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(status) = self.runtime.record_failure(
                    generation,
                    &failure_recorded,
                    started_at.elapsed(),
                    "JOB_OBJECT_FAILED",
                ) {
                    self.emit_status(&status);
                }
                return Err(ApiError::new("JOB_OBJECT_FAILED", message));
            }
        };

        let stdin = match child.stdin.take() {
            Some(stdin) => stdin,
            None => {
                let _ = child.kill();
                let _ = child.wait();
                let error = ApiError::new(
                    "HOST_UNAVAILABLE",
                    "terminal-host stdin pipe is unavailable",
                );
                if let Some(status) = self.runtime.record_failure(
                    generation,
                    &failure_recorded,
                    started_at.elapsed(),
                    &error.code,
                ) {
                    self.emit_status(&status);
                }
                return Err(error);
            }
        };
        let stdout = match child.stdout.take() {
            Some(stdout) => stdout,
            None => {
                let _ = child.kill();
                let _ = child.wait();
                let error = ApiError::new(
                    "HOST_UNAVAILABLE",
                    "terminal-host stdout pipe is unavailable",
                );
                if let Some(status) = self.runtime.record_failure(
                    generation,
                    &failure_recorded,
                    started_at.elapsed(),
                    &error.code,
                ) {
                    self.emit_status(&status);
                }
                return Err(error);
            }
        };
        let stderr = child.stderr.take();
        let pid = child.id();
        let pending: Arc<Mutex<HashMap<u64, PendingSender>>> = Arc::new(Mutex::new(HashMap::new()));
        let child = Arc::new(Mutex::new(child));
        let alive = Arc::new(AtomicBool::new(true));

        *self.host.lock().unwrap() = Some(HostProcess {
            child: Some(child),
            writer: HostWriter::Stdio(Arc::new(Mutex::new(stdin))),
            reader_abort: None,
            pending: Arc::clone(&pending),
            _job: job,
            generation,
            started_at,
            failure_recorded: Arc::clone(&failure_recorded),
            alive: Arc::clone(&alive),
            persistent: false,
        });
        spawn_reader(
            ReaderContext {
                sink: Arc::clone(&self.sink),
                pending,
                runtime: Arc::clone(&self.runtime),
                generation,
                failure_recorded,
                started_at,
                alive,
            },
            stdout,
        );
        if let Some(stderr) = stderr {
            spawn_stderr_reader(stderr);
        }
        if let Some(status) = self.runtime.mark_spawned(generation, pid) {
            self.emit_status(&status);
        }

        let ready = self
            .request_inner(
                "init",
                json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "maxSessions": DEFAULT_MAX_SESSIONS,
                    "logLevel": "info"
                }),
                HANDSHAKE_TIMEOUT,
            )
            .await;

        match ready {
            Ok(ready) => match self.runtime.mark_ready(generation, &ready) {
                Some(status) => {
                    self.emit_status(&status);
                    Ok(())
                }
                None => Err(ApiError::new(
                    "HOST_UNAVAILABLE",
                    "terminal-host exited during handshake",
                )),
            },
            Err(error) => {
                let failure_recorded = {
                    let guard = self.host.lock().unwrap();
                    guard
                        .as_ref()
                        .filter(|host| host.generation == generation)
                        .map(|host| Arc::clone(&host.failure_recorded))
                };
                if let Some(failure_recorded) = failure_recorded {
                    let status = self.runtime.record_failure(
                        generation,
                        &failure_recorded,
                        started_at.elapsed(),
                        &error.code,
                    );
                    self.terminate_generation(generation, false);
                    if let Some(status) = status {
                        self.emit_status(&status);
                    }
                }
                Err(error)
            }
        }
    }

    async fn start_ipc_host(
        &self,
        node: &Path,
        script: &Path,
        endpoint: &str,
        generation: u64,
        failure_recorded: Arc<AtomicBool>,
        started_at: Instant,
    ) -> Result<(), ApiError> {
        let mut command = Command::new(node);
        command
            .arg(script)
            .arg("--ipc")
            .arg(endpoint)
            .stdin(Stdio::null())
            .stdout(Stdio::null());
        if let Some(log_file) = self.launch.log_file.as_ref() {
            if let Some(parent) = log_file.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            match OpenOptions::new().create(true).append(true).open(log_file) {
                Ok(file) => {
                    command.stderr(Stdio::from(file));
                }
                Err(error) => {
                    eprintln!(
                        "[terminal-host] failed to open log file {}: {error}",
                        log_file.display()
                    );
                    command.stderr(Stdio::null());
                }
            }
        } else {
            command.stderr(Stdio::null());
        }

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            unsafe {
                command.pre_exec(|| {
                    if libc::setsid() == -1 {
                        Err(std::io::Error::last_os_error())
                    } else {
                        Ok(())
                    }
                });
            }
        }

        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(error) => {
                let api_error = ApiError::new(
                    "HOST_UNAVAILABLE",
                    format!(
                        "failed to spawn persistent terminal-host with {}: {error}",
                        node.display()
                    ),
                );
                if let Some(status) = self.runtime.record_failure(
                    generation,
                    &failure_recorded,
                    started_at.elapsed(),
                    &api_error.code,
                ) {
                    self.emit_status(&status);
                }
                return Err(api_error);
            }
        };

        let deadline = Instant::now() + HANDSHAKE_TIMEOUT;
        let stream = loop {
            match connect_ipc_once(endpoint).await {
                Ok(stream) => break stream,
                Err(error) => {
                    if let Ok(Some(status)) = child.try_wait() {
                        let api_error = ApiError::new(
                            "HOST_UNAVAILABLE",
                            format!("terminal-host exited before IPC was ready: {status}"),
                        );
                        if let Some(host_status) = self.runtime.record_failure(
                            generation,
                            &failure_recorded,
                            started_at.elapsed(),
                            &api_error.code,
                        ) {
                            self.emit_status(&host_status);
                        }
                        return Err(api_error);
                    }
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        let api_error = ApiError::new(
                            "HOST_TIMEOUT",
                            format!("terminal-host did not open IPC endpoint {endpoint}: {error}"),
                        )
                        .retryable();
                        if let Some(host_status) = self.runtime.record_failure(
                            generation,
                            &failure_recorded,
                            started_at.elapsed(),
                            &api_error.code,
                        ) {
                            self.emit_status(&host_status);
                        }
                        return Err(api_error);
                    }
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
            }
        };

        let pid = child.id();
        let child = Arc::new(Mutex::new(child));
        let pending: Arc<Mutex<HashMap<u64, PendingSender>>> = Arc::new(Mutex::new(HashMap::new()));
        let alive = Arc::new(AtomicBool::new(true));
        let (reader, writer) = tokio::io::split(stream);
        let reader_context = ReaderContext {
            sink: Arc::clone(&self.sink),
            pending: Arc::clone(&pending),
            runtime: Arc::clone(&self.runtime),
            generation,
            failure_recorded: Arc::clone(&failure_recorded),
            started_at,
            alive: Arc::clone(&alive),
        };
        let reader_abort = tokio::spawn(async move {
            spawn_ipc_reader_loop(reader, reader_context).await;
        })
        .abort_handle();

        *self.host.lock().unwrap() = Some(HostProcess {
            child: Some(child),
            writer: HostWriter::Ipc(Arc::new(tokio::sync::Mutex::new(writer))),
            reader_abort: Some(reader_abort),
            pending,
            _job: None,
            generation,
            started_at,
            failure_recorded: Arc::clone(&failure_recorded),
            alive,
            persistent: true,
        });
        if let Some(status) = self.runtime.mark_spawned(generation, pid) {
            self.emit_status(&status);
        }

        let ready = self
            .request_inner(
                "init",
                json!({
                    "protocolVersion": PROTOCOL_VERSION,
                    "maxSessions": DEFAULT_MAX_SESSIONS,
                    "logLevel": "info"
                }),
                HANDSHAKE_TIMEOUT,
            )
            .await;
        match ready {
            Ok(ready) => match self.runtime.mark_ready(generation, &ready) {
                Some(status) => {
                    self.emit_status(&status);
                    Ok(())
                }
                None => Err(ApiError::new(
                    "HOST_UNAVAILABLE",
                    "terminal-host exited during handshake",
                )),
            },
            Err(error) => {
                let status = self.runtime.record_failure(
                    generation,
                    &failure_recorded,
                    started_at.elapsed(),
                    &error.code,
                );
                self.terminate_generation(generation, true);
                if let Some(status) = status {
                    self.emit_status(&status);
                }
                Err(error)
            }
        }
    }

    fn terminate_generation(&self, generation: u64, kill_owned_child: bool) {
        let host = {
            let mut guard = self.host.lock().unwrap();
            if guard
                .as_ref()
                .is_some_and(|host| host.generation == generation)
            {
                guard.take()
            } else {
                None
            }
        };
        if let Some(host) = host {
            if let Some(abort) = host.reader_abort.as_ref() {
                abort.abort();
            }
            if kill_owned_child || !host.persistent {
                if let Some(child) = host.child.as_ref() {
                    if let Ok(mut child) = child.lock() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }
        let _ = self.runtime.active_generation.compare_exchange(
            generation,
            0,
            Ordering::SeqCst,
            Ordering::SeqCst,
        );
    }

    fn emit_status(&self, status: &HostStatus) {
        self.sink.emit(
            "terminal://host-status",
            serde_json::to_value(status).unwrap_or(Value::Null),
        );
    }

    fn handle_broken_host(
        &self,
        generation: u64,
        failure_recorded: &AtomicBool,
        elapsed: Duration,
        error: &str,
    ) {
        let status = self
            .runtime
            .record_failure(generation, failure_recorded, elapsed, error);
        self.terminate_generation(generation, false);
        if let Some(status) = status {
            self.emit_status(&status);
        }
    }

    async fn request_inner(
        &self,
        method: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<Value, ApiError> {
        let (writer, pending, generation, started_at, failure_recorded) = {
            let guard = self.host.lock().unwrap();
            let Some(host) = guard.as_ref() else {
                return Err(ApiError::new(
                    "HOST_UNAVAILABLE",
                    "terminal-host is not running",
                ));
            };
            let writer = match &host.writer {
                HostWriter::Stdio(writer) => WriterHandle::Stdio(Arc::clone(writer)),
                HostWriter::Ipc(writer) => WriterHandle::Ipc(Arc::clone(writer)),
            };
            (
                writer,
                Arc::clone(&host.pending),
                host.generation,
                host.started_at,
                Arc::clone(&host.failure_recorded),
            )
        };

        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (sender, receiver) = oneshot::channel();
        pending.lock().unwrap().insert(id, sender);

        let frame = encode_frame(&json!({
            "id": id,
            "method": method,
            "params": params
        }))?;
        let write_result: Result<(), String> = match writer {
            WriterHandle::Stdio(stdin) => {
                let mut writer = stdin.lock().unwrap();
                writer
                    .write_all(&frame)
                    .and_then(|_| writer.flush())
                    .map_err(|error| error.to_string())
            }
            WriterHandle::Ipc(writer) => {
                let mut writer = writer.lock().await;
                async {
                    writer.write_all(&frame).await?;
                    writer.flush().await?;
                    Ok::<(), std::io::Error>(())
                }
                .await
                .map_err(|error| error.to_string())
            }
        };
        if let Err(error) = write_result {
            pending.lock().unwrap().remove(&id);
            if method != "shutdown" {
                self.handle_broken_host(
                    generation,
                    &failure_recorded,
                    started_at.elapsed(),
                    "HOST_UNAVAILABLE",
                );
            }
            return Err(ApiError::new(
                "HOST_UNAVAILABLE",
                format!("failed to write to terminal-host: {error}"),
            ));
        }

        match tokio::time::timeout(timeout, receiver).await {
            Ok(Ok(Ok(result))) => Ok(result),
            Ok(Ok(Err(error))) => Err(error),
            Ok(Err(_)) => {
                pending.lock().unwrap().remove(&id);
                Err(ApiError::new(
                    "HOST_UNAVAILABLE",
                    "terminal-host response channel closed",
                ))
            }
            Err(_) => {
                pending.lock().unwrap().remove(&id);
                if method != "shutdown" {
                    self.handle_broken_host(
                        generation,
                        &failure_recorded,
                        started_at.elapsed(),
                        "HOST_TIMEOUT",
                    );
                }
                Err(ApiError::new(
                    "HOST_TIMEOUT",
                    format!("terminal-host request timed out: {method}"),
                )
                .retryable())
            }
        }
    }
}

fn resolve_launch(launch: &LaunchConfig) -> Result<(PathBuf, PathBuf), ApiError> {
    let node = if let Some(value) = launch.node_bin.as_ref() {
        value.clone()
    } else {
        let resource_node = launch.resource_dir.as_ref().and_then(|dir| {
            [
                "node/node.exe",
                "runtime/node/node.exe",
                "node/bin/node",
                "runtime/node/bin/node",
                "node/node",
                "runtime/node/node",
            ]
            .iter()
            .map(|relative| dir.join(relative))
            .find(|candidate| candidate.is_file())
        });
        resource_node.unwrap_or_else(|| PathBuf::from("node"))
    };

    let script = if let Some(value) = launch.host_script.as_ref() {
        value.clone()
    } else {
        let resource_script = launch.resource_dir.as_ref().and_then(|dir| {
            [
                "terminal-host/terminal-host.mjs",
                "runtime/terminal-host/terminal-host.mjs",
                "terminal-host.mjs",
            ]
            .iter()
            .map(|relative| dir.join(relative))
            .find(|candidate| candidate.is_file())
        });
        resource_script.unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("terminal-host")
                .join("dist")
                .join("terminal-host.mjs")
        })
    };

    if !script.is_file() {
        return Err(ApiError::new(
            "HOST_UNAVAILABLE",
            format!("terminal-host bundle not found: {}", script.display()),
        ));
    }
    Ok((node, script))
}

fn spawn_reader(context: ReaderContext, stdout: ChildStdout) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut header = [0_u8; 4];
        let failure_code = 'read: loop {
            if let Err(error) = reader.read_exact(&mut header) {
                if error.kind() != ErrorKind::UnexpectedEof {
                    eprintln!("[terminal-host] stdout read failed: {error}");
                }
                break 'read if error.kind() == ErrorKind::UnexpectedEof {
                    "HOST_EXITED"
                } else {
                    "HOST_UNAVAILABLE"
                };
            }
            let length = u32::from_be_bytes(header) as usize;
            if length == 0 || length > MAX_FRAME_BYTES {
                eprintln!("[terminal-host] invalid frame length: {length}");
                break 'read "HOST_FRAME_INVALID";
            }
            let mut payload = vec![0_u8; length];
            if let Err(error) = reader.read_exact(&mut payload) {
                eprintln!("[terminal-host] payload read failed: {error}");
                break 'read "HOST_FRAME_INVALID";
            }
            let message: Value = match rmp_serde::from_slice(&payload) {
                Ok(message) => message,
                Err(error) => {
                    eprintln!("[terminal-host] frame decode failed: {error}");
                    break 'read "HOST_FRAME_INVALID";
                }
            };
            handle_message(
                context.sink.as_ref(),
                &context.pending,
                &context.runtime.sessions,
                message,
            );
        };
        finish_reader(&context, failure_code);
    });
}

async fn spawn_ipc_reader_loop(mut reader: ReadHalf<IpcStream>, context: ReaderContext) {
    let mut header = [0_u8; 4];
    let failure_code = 'read: loop {
        if let Err(error) = reader.read_exact(&mut header).await {
            if error.kind() != ErrorKind::UnexpectedEof {
                eprintln!("[terminal-host] IPC read failed: {error}");
            }
            break 'read if error.kind() == ErrorKind::UnexpectedEof {
                "HOST_EXITED"
            } else {
                "HOST_UNAVAILABLE"
            };
        }
        let length = u32::from_be_bytes(header) as usize;
        if length == 0 || length > MAX_FRAME_BYTES {
            eprintln!("[terminal-host] invalid IPC frame length: {length}");
            break 'read "HOST_FRAME_INVALID";
        }
        let mut payload = vec![0_u8; length];
        if let Err(error) = reader.read_exact(&mut payload).await {
            eprintln!("[terminal-host] IPC payload read failed: {error}");
            break 'read "HOST_FRAME_INVALID";
        }
        let message: Value = match rmp_serde::from_slice(&payload) {
            Ok(message) => message,
            Err(error) => {
                eprintln!("[terminal-host] IPC frame decode failed: {error}");
                break 'read "HOST_FRAME_INVALID";
            }
        };
        handle_message(
            context.sink.as_ref(),
            &context.pending,
            &context.runtime.sessions,
            message,
        );
    };
    finish_reader(&context, failure_code);
}

fn finish_reader(context: &ReaderContext, failure_code: &str) {
    context.alive.store(false, Ordering::SeqCst);
    let exited: Vec<(u64, PendingSender)> = context.pending.lock().unwrap().drain().collect();
    for (_, sender) in exited {
        let _ = sender.send(Err(ApiError::new(
            "HOST_UNAVAILABLE",
            "terminal-host exited",
        )));
    }

    let orphaned = {
        let mut sessions = context.runtime.sessions.lock().unwrap();
        let orphaned_ids: Vec<String> = sessions
            .iter()
            .filter(|(_, meta)| meta.generation == context.generation)
            .map(|(session_id, _)| session_id.clone())
            .collect();
        orphaned_ids
            .into_iter()
            .filter_map(|session_id| sessions.remove(&session_id).map(|meta| (session_id, meta)))
            .collect::<Vec<_>>()
    };
    for (session_id, meta) in orphaned {
        let payload = json!({
            "sessionId": session_id,
            "streamEpoch": meta.stream_epoch,
            "finalSeq": meta.last_seq,
            "exitCode": 1,
            "signal": Value::Null,
            "reason": "failed",
            "message": "HOST_EXITED"
        });
        context.sink.emit("terminal://exit", payload);
    }

    if let Some(status) = context.runtime.record_failure(
        context.generation,
        &context.failure_recorded,
        context.started_at.elapsed(),
        failure_code,
    ) {
        context.sink.emit(
            "terminal://host-status",
            serde_json::to_value(status).unwrap_or(Value::Null),
        );
    }
}

fn spawn_stderr_reader(stderr: std::process::ChildStderr) {
    std::thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines().map_while(Result::ok) {
            eprintln!("[terminal-host] {line}");
        }
    });
}

fn handle_message(
    sink: &dyn EventSink,
    pending: &Arc<Mutex<HashMap<u64, PendingSender>>>,
    sessions: &Mutex<HashMap<String, SessionMeta>>,
    message: Value,
) {
    if let Some(id) = message.get("id").and_then(Value::as_u64) {
        let sender = pending.lock().unwrap().remove(&id);
        if let Some(sender) = sender {
            let result = if message.get("ok").and_then(Value::as_bool) == Some(true) {
                Ok(message.get("result").cloned().unwrap_or(Value::Null))
            } else {
                Err(api_error_from_host(message.get("error")))
            };
            let _ = sender.send(result);
        }
        return;
    }

    let Some(event) = message.get("event").and_then(Value::as_str) else {
        return;
    };
    let payload = message.get("payload").cloned().unwrap_or(Value::Null);
    match event {
        "output" => {
            if let (Some(session_id), Some(end_seq)) = (
                payload.get("sessionId").and_then(Value::as_str),
                payload.get("endSeq").and_then(Value::as_u64),
            ) {
                if let Some(meta) = sessions.lock().unwrap().get_mut(session_id) {
                    meta.last_seq = meta.last_seq.max(end_seq);
                }
            }
            sink.emit("terminal://output", payload);
        }
        "exit" => {
            if let Some(session_id) = payload.get("sessionId").and_then(Value::as_str) {
                sessions.lock().unwrap().remove(session_id);
            }
            sink.emit("terminal://exit", payload);
        }
        "writeReady" => {
            sink.emit("terminal://write-ready", payload);
        }
        _ => {}
    }
}

fn api_error_from_host(value: Option<&Value>) -> ApiError {
    let code = value
        .and_then(|error| error.get("code"))
        .and_then(Value::as_str)
        .unwrap_or("HOST_ERROR")
        .to_string();
    let message = value
        .and_then(|error| error.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("terminal-host request failed")
        .to_string();
    let retryable = value
        .and_then(|error| error.get("retryable"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let details = value.and_then(|error| error.get("details")).cloned();
    ApiError {
        code,
        message,
        details,
        retryable,
    }
}

pub(crate) fn encode_frame(value: &Value) -> Result<Vec<u8>, ApiError> {
    let payload = rmp_serde::to_vec_named(value)
        .map_err(|error| ApiError::new("FRAME_ENCODE_FAILED", error.to_string()))?;
    if payload.len() > MAX_FRAME_BYTES {
        return Err(ApiError::new(
            "FRAME_TOO_LARGE",
            format!("frame length {} exceeds {MAX_FRAME_BYTES}", payload.len()),
        ));
    }
    let mut frame = Vec::with_capacity(4 + payload.len());
    frame.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    frame.extend_from_slice(&payload);
    Ok(frame)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    type EventLog = Arc<Mutex<Vec<(String, Value)>>>;

    struct RecordingSink {
        events: EventLog,
    }

    impl EventSink for RecordingSink {
        fn emit(&self, event: &str, payload: Value) {
            self.events
                .lock()
                .unwrap()
                .push((event.to_string(), payload));
        }
    }

    fn recording_sink() -> (Arc<RecordingSink>, EventLog) {
        let events = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::new(RecordingSink {
            events: Arc::clone(&events),
        });
        (sink, events)
    }

    fn real_host_script() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("terminal-host")
            .join("dist")
            .join("terminal-host.mjs")
    }

    fn hanging_host_script() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("hanging-host.mjs")
    }

    fn kill_host_process(bridge: &TerminalBridge) {
        let child = {
            let guard = bridge.host.lock().unwrap();
            guard
                .as_ref()
                .and_then(|host| host.child.as_ref())
                .map(Arc::clone)
                .expect("host process")
        };
        let mut child = child.lock().unwrap();
        let _ = child.kill();
        let _ = child.wait();
    }

    fn test_ipc_endpoint(label: &str) -> String {
        static NEXT_TEST_ENDPOINT: std::sync::atomic::AtomicU64 =
            std::sync::atomic::AtomicU64::new(1);
        let sequence = NEXT_TEST_ENDPOINT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let name = format!("aiterm-test-{label}-{}-{sequence}", std::process::id());
        #[cfg(windows)]
        {
            format!("\\\\.\\pipe\\{name}")
        }
        #[cfg(unix)]
        {
            std::env::temp_dir()
                .join(format!("{name}.sock"))
                .to_string_lossy()
                .into_owned()
        }
    }

    async fn wait_for_output(events: &EventLog, needle: &str, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        loop {
            let found = events.lock().unwrap().iter().any(|(event, payload)| {
                event == "terminal://output"
                    && payload
                        .get("data")
                        .and_then(Value::as_str)
                        .is_some_and(|data| data.contains(needle))
            });
            if found {
                return;
            }
            if Instant::now() >= deadline {
                panic!("terminal output did not contain {needle}");
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    async fn wait_for_status(
        bridge: &TerminalBridge,
        description: &str,
        predicate: impl Fn(&HostStatus) -> bool,
    ) -> HostStatus {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let status = bridge.status();
            if predicate(&status) {
                return status;
            }
            if Instant::now() >= deadline {
                panic!("timed out waiting for {description}; last status: {status:?}");
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    #[test]
    fn encodes_length_prefixed_messagepack() {
        let message = json!({
            "id": 1,
            "method": "init",
            "params": { "protocolVersion": 1, "maxSessions": 16 }
        });
        let frame = encode_frame(&message).unwrap();
        let length = u32::from_be_bytes(frame[0..4].try_into().unwrap()) as usize;
        assert_eq!(length, frame.len() - 4);
        let decoded: Value = rmp_serde::from_slice(&frame[4..]).unwrap();
        assert_eq!(decoded, message);
    }

    #[test]
    fn maps_host_errors_without_losing_details() {
        let error = api_error_from_host(Some(&json!({
            "code": "WRITE_BACKPRESSURE",
            "message": "budget exhausted",
            "retryable": true,
            "details": { "retryAfterMs": 4 }
        })));
        assert_eq!(error.code, "WRITE_BACKPRESSURE");
        assert!(error.retryable);
        assert_eq!(
            error
                .details
                .unwrap()
                .get("retryAfterMs")
                .and_then(Value::as_u64),
            Some(4)
        );
    }

    #[tokio::test]
    async fn bridges_a_real_terminal_host_lifecycle() {
        let (sink, events) = recording_sink();
        let bridge = TerminalBridge::new(
            sink,
            LaunchConfig {
                resource_dir: None,
                node_bin: None,
                host_script: Some(real_host_script()),
                ipc_endpoint: None,
                log_file: None,
            },
        );
        assert!(!bridge.status().running);

        bridge.ensure_started().await.unwrap();
        assert!(bridge.status().running);
        assert_eq!(bridge.status().node_pty_version.as_deref(), Some("1.1.0"));
        assert!(events.lock().unwrap().iter().any(|(event, payload)| {
            event == "terminal://host-status" && payload["running"].as_bool() == Some(true)
        }));

        let created = bridge
            .request(
                "create",
                json!({
                    "requestId": "rust-bridge-test",
                    "cols": 80,
                    "rows": 24
                }),
            )
            .await
            .unwrap();
        bridge.register_session(&created);
        let session_id = created["sessionId"].as_str().unwrap().to_string();
        let payload = if cfg!(windows) {
            "echo RUST_BRIDGE_OK\r\n"
        } else {
            "echo RUST_BRIDGE_OK\n"
        };
        bridge
            .request("write", json!({ "sessionId": session_id, "data": payload }))
            .await
            .unwrap();

        let deadline = Instant::now() + Duration::from_secs(10);
        let mut observed = false;
        while Instant::now() < deadline {
            let found = events.lock().unwrap().iter().any(|(event, payload)| {
                event == "terminal://output"
                    && payload
                        .get("data")
                        .and_then(Value::as_str)
                        .is_some_and(|data| data.contains("RUST_BRIDGE_OK"))
            });
            if found {
                observed = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(observed, "output event was not observed");

        bridge
            .request("kill", json!({ "sessionId": session_id }))
            .await
            .unwrap();
        bridge.shutdown().await;
        assert!(!bridge.status().running);
    }

    #[tokio::test]
    async fn keeps_persistent_host_alive_across_ui_detach_and_reattaches_session() {
        let endpoint = test_ipc_endpoint("persist");
        let launch = || LaunchConfig {
            resource_dir: None,
            node_bin: None,
            host_script: Some(real_host_script()),
            ipc_endpoint: Some(endpoint.clone()),
            log_file: None,
        };

        let (sink_one, events_one) = recording_sink();
        let bridge_one = TerminalBridge::new(sink_one, launch());
        bridge_one.ensure_started().await.unwrap();
        let host_pid = bridge_one.status().pid.expect("persistent host pid");

        let created = bridge_one
            .request(
                "create",
                json!({
                    "requestId": "persistent-create",
                    "sessionKey": "tab-persist",
                    "cols": 80,
                    "rows": 24
                }),
            )
            .await
            .unwrap();
        assert_eq!(created["reused"], false);
        bridge_one.register_session(&created);
        let session_id = created["sessionId"].as_str().unwrap().to_string();
        let first_payload = if cfg!(windows) {
            "echo PERSIST_ALPHA\r\n"
        } else {
            "echo PERSIST_ALPHA\n"
        };
        bridge_one
            .request(
                "write",
                json!({ "sessionId": session_id, "data": first_payload }),
            )
            .await
            .unwrap();
        wait_for_output(&events_one, "PERSIST_ALPHA", Duration::from_secs(10)).await;

        bridge_one.detach();
        assert!(!bridge_one.status().running);

        let (sink_two, events_two) = recording_sink();
        let bridge_two = TerminalBridge::new(sink_two, launch());
        bridge_two.ensure_started().await.unwrap();
        assert_eq!(bridge_two.status().pid, Some(host_pid));

        let attached = bridge_two
            .request("attach", json!({ "sessionKey": "tab-persist" }))
            .await
            .unwrap();
        assert_eq!(attached["sessionId"].as_str(), Some(session_id.as_str()));
        assert_eq!(attached["reused"], true);
        bridge_two.register_session(&attached);

        let snapshot = bridge_two
            .request(
                "snapshot",
                json!({ "sessionId": session_id, "afterSeq": Value::Null }),
            )
            .await
            .unwrap();
        let restored = snapshot["chunks"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect::<Vec<_>>()
            .join("");
        assert!(restored.contains("PERSIST_ALPHA"));

        let second_payload = if cfg!(windows) {
            "echo PERSIST_BETA\r\n"
        } else {
            "echo PERSIST_BETA\n"
        };
        bridge_two
            .request(
                "write",
                json!({ "sessionId": session_id, "data": second_payload }),
            )
            .await
            .unwrap();
        wait_for_output(&events_two, "PERSIST_BETA", Duration::from_secs(10)).await;

        bridge_two
            .request("kill", json!({ "sessionId": session_id }))
            .await
            .unwrap();
        let gone = bridge_two
            .request("attach", json!({ "sessionKey": "tab-persist" }))
            .await
            .unwrap_err();
        assert_eq!(gone.code, "SESSION_NOT_FOUND");

        bridge_two.shutdown().await;
        assert!(!bridge_two.status().running);
    }

    #[tokio::test]
    async fn restarts_once_then_requires_manual_retry() {
        let (sink, _) = recording_sink();
        let bridge = TerminalBridge::new(
            sink,
            LaunchConfig {
                resource_dir: None,
                node_bin: None,
                host_script: Some(real_host_script()),
                ipc_endpoint: None,
                log_file: None,
            },
        );

        bridge.ensure_started().await.unwrap();
        assert_eq!(bridge.status().state, HostState::Ready);

        kill_host_process(&bridge);
        let first_failure = wait_for_status(&bridge, "first host failure", |status| {
            !status.running && status.consecutive_failures == 1
        })
        .await;
        assert_eq!(first_failure.state, HostState::Unavailable);
        assert!(!first_failure.manual_retry_required);

        bridge.ensure_started().await.unwrap();
        let restarted = bridge.status();
        assert_eq!(restarted.state, HostState::Ready);
        assert_eq!(restarted.restart_count, 1);
        assert!(!restarted.manual_retry_required);

        kill_host_process(&bridge);
        let exhausted = wait_for_status(&bridge, "second host failure", |status| {
            status.manual_retry_required && status.consecutive_failures == 2
        })
        .await;
        assert_eq!(exhausted.state, HostState::Unavailable);

        let blocked = bridge.ensure_started().await.unwrap_err();
        assert_eq!(blocked.code, "HOST_UNAVAILABLE");
        assert!(blocked.retryable);
        assert_eq!(
            blocked
                .details
                .as_ref()
                .and_then(|details| details.get("restartExhausted"))
                .and_then(Value::as_bool),
            Some(true)
        );

        bridge.retry_host().await.unwrap();
        let recovered = bridge.status();
        assert_eq!(recovered.state, HostState::Ready);
        assert_eq!(recovered.restart_count, 2);
        assert!(!recovered.manual_retry_required);
        bridge.shutdown().await;
    }

    #[tokio::test]
    async fn times_out_and_recovers_a_hung_host() {
        let (sink, _) = recording_sink();
        let bridge = TerminalBridge::new(
            sink,
            LaunchConfig {
                resource_dir: None,
                node_bin: Some(PathBuf::from("node")),
                host_script: Some(hanging_host_script()),
                ipc_endpoint: None,
                log_file: None,
            },
        );

        bridge.ensure_started().await.unwrap();
        assert_eq!(bridge.status().state, HostState::Ready);
        let error = bridge
            .request_inner("hang", json!({}), Duration::from_millis(150))
            .await
            .unwrap_err();
        assert_eq!(error.code, "HOST_TIMEOUT");
        assert!(error.retryable);

        let failed = bridge.status();
        assert!(!failed.running);
        assert_eq!(failed.state, HostState::Unavailable);
        assert_eq!(failed.consecutive_failures, 1);
        assert_eq!(failed.last_error.as_deref(), Some("HOST_TIMEOUT"));

        bridge.ensure_started().await.unwrap();
        assert_eq!(bridge.status().state, HostState::Ready);
        assert_eq!(bridge.status().restart_count, 1);
        bridge.shutdown().await;
    }
}
