# aiTerm

aiTerm 是一个基于 Tauri 2 的多终端桌面客户端原型。当前仓库已落地 P0/P1 核心与 P2 界面主体：

- Node 24 `terminal-host` 本地持久终端宿主（sidecar 形态）：MessagePack 帧协议、输出合批与重放、会话状态机、稳定 `sessionKey` 映射与 `attach`、跨 UI 生命周期的本地 IPC、ACK 流控、输入背压和关闭清理。
- 官方 `node-pty` 1.1.0：Windows 固定启用 ConPTY 与随包 ConPTY 组件，Unix 使用 PTY。
- Rust `terminal-bridge`：懒启动并发现本地持久 `terminal-host`（Windows 命名管道 / Unix socket）、请求/事件转换、IPC 参数校验、断线重连，以及 host 崩溃/超时回收、最多一次自动恢复和手动重试；UI 退出只 detach，不终止 host/PTY（stdio 测试兼容路径保留 Windows Job Object）。
- React 19 + xterm 6：左侧工作区新增/编辑/删除与目录选择，右键或空状态页动态启动普通终端、Claude Code/Codex 及本机已检测到的 Qoder/CodeBuddy CLI/Trae CLI/OpenCode/Pi 终端；工作区切换只改变新终端目录，所有工作区的会话同时显示在右侧全局会话区；新会话默认以 Tab 打开，跨工作区 Tab 可混合并拖拽到左右/上下边缘分屏；每个 Tab 自带重启/关闭按钮；空/缺失快照启动不打开终端，真正退出后重新打开先恢复上次全局布局，并按 `tab.id` 作为 `sessionKey` attach 存活 host 的原会话、用 snapshot 恢复终端画面，未命中时才创建新 PTY。从工具栏直接打开的 Qoder/OpenCode 终端会自动发现并绑定其原生 CLI 会话 ID 并写入 Tab 的 `cliConversationId`；退出后即使持久 host 已不存在（重装、重启、崩溃），重新进入也会用 `qodercn --resume` / `opencode --session` 恢复退出前未关闭的会话。
- 本机 CLI 发现：Rust `discover_cli_tools` 只接受固定目录中的安全命令名，只读扫描 `PATH`/Windows `PATHEXT`/Unix 可执行位，不执行任何候选；Qoder 使用官方命令 `qodercn`，兼容官方安装脚本和 npm 全局安装；窗口重新聚焦/可见时静默刷新。前端只持久化目录 profile，不保存任意命令。Tauri 主窗口关闭 `dragDropEnabled`，避免 WebView2 文件拖放处理器拦截 HTML5 Tab 拖拽。
- CLI 历史会话管理：左侧工作区下方按当前目录只读发现 Claude、Codex、Qoder、CodeBuddy CLI、OpenCode 原生会话，支持搜索、刷新、别名、置顶与隐藏；点击会话会激活已打开 Tab，或在右侧新建 PTY 并执行 Provider 原生 resume 命令继续对话。`conversations.json` 只保存应用内偏好，不保存对话正文；永久删除仅在 Codex/OpenCode 提供官方命令时开放并需二次确认，Claude Code、Qoder 与 CodeBuddy 不提供删除入口。
- 托盘、关闭与单实例：主窗口关闭按钮/`Alt+F4` 仅隐藏到系统托盘，`terminal-host` 与终端继续后台运行；托盘左键/双击或菜单“显示 aiTerm”恢复主窗口，菜单“退出 aiTerm”才真正退出。退出时前端最多等待 1.5 秒刷写配置，Rust 2 秒 watchdog 兜底，随后只 detach 本地 IPC，保留运行中的 `terminal-host` 与 PTY，重新打开时按 `sessionKey` 恢复真实会话；`tauri-plugin-single-instance` 确保托盘隐藏期间重复启动只唤醒已有主窗口。主窗口 capability 仅保留 `core:default` 与通知插件的最小权限（权限检查、权限申请、发送通知）。
- CLI 系统通知：实时解析终端 OSC 7501、OSC 9（忽略 `9;4;...` 进度）、OSC 777 与 BEL，设置项“系统通知”默认开启；窗口未激活或来源 Tab 不在前台时，授权/回答/完成/出错/显式提醒会调用 Tauri notification 插件发送系统通知。通知文本清洗并截断，按通知键 5 秒、按会话 1.5 秒去重；snapshot 回放不触发通知，权限或发送失败只记录诊断错误。Kitty OSC 99 与“UI 退出后仅持久 host 存活”场景暂不支持。
- 运行中重装/卸载：Windows NSIS 安装/卸载前钩子按安装目录路径检测 aiTerm、后台 Node/terminal-host 与 OpenConsole 等进程；交互模式提示重新安装/卸载会关闭应用及后台终端会话，确认后终止并等待退出（上限 8 秒），静默模式自动执行，无法关闭时中止并显示明确错误。该处理避免 `node.exe`、node-pty `.node` 与 ConPTY 文件被占用导致的安装失败，且不会按 `node.exe` 名称误杀用户其他 Node 进程。32 位 NSIS 在 64 位 Windows 上通过 `$WINDIR\Sysnative\...\powershell.exe` 调用 64 位 PowerShell，确保能读取并终止 64 位 aiTerm/Node 进程。
- `TerminalRegistry`：全局事件路由、pre-attach、512 KB/64 条写队列、快照恢复、快照解析期输入闸门、`finalSeq` 对齐、ACK 聚合和退出墓碑；TerminalPane 在稳定平铺层按 `tabId` 挂载，拖拽分屏和切换工作区不重建 xterm/PTY。
- 设置与诊断：终端外观、shell 与工作目录使用应用默认值；设置页展示 CLI 支持目录和本机检测状态（Claude Code、Codex、Qoder、CodeBuddy CLI、Trae CLI、OpenCode、Pi），系统通知可单独开关；`workspaces.json` v2 保存工作区和唯一全局布局快照，`conversations.json` v1 保存 CLI 会话偏好，兼容合并 v1 工作区快照与旧 `layout.json`，支持 `.bak` 备份与损坏隔离；删除工作区保留运行会话并标记为未分组；诊断不包含终端正文。会话默认容量 16、可配置至 64，不设产品级 4 会话上限。

- 智能体会话拖放：将已打开的 CLI 会话标签拖到窗格边缘即可分屏，拖到其他窗格的标签栏可合并回标签页；左侧历史会话也可直接拖入窗格，按放置位置作为标签打开或分屏打开，已打开的会话会复用原终端。

## 环境要求

- Node.js `24.22.3`（见 `.node-version`）
- npm `11+`
- Rust `1.92+`（本机验证使用 `1.101.0`）
- Windows 10 1903+ x64（当前在 build 19045 验证）或 macOS 12+ Apple Silicon（尚未完成验证）

Windows 构建前需确保 Cargo 在 `PATH` 中，例如：

```powershell
$env:Path="C:\Users\Administrator\.cargo\bin;$env:Path"
```

## 安装与构建

```powershell
npm ci
npm run build:host
npm run typecheck
npm run build:web
```

构建 Tauri debug 可执行文件（不生成安装包）：

```powershell
$env:Path="C:\Users\Administrator\.cargo\bin;$env:Path"
npm run tauri -- build --debug --no-bundle
```

构建 Windows NSIS 安装器：

```powershell
$env:Path="C:\Users\Administrator\.cargo\bin;$env:Path"
npm run build:installer
```

产物位于 `src-tauri/target/release/bundle/nsis/aiTerm_0.1.3_x64-setup.exe`，本机测试包同步到 `release/aiTerm_0.1.3_x64-setup.exe`；构建过程会先把 Node 24、`terminal-host`、`node-pty` 与当前架构的 ConPTY 组件 staging 到 `src-tauri/runtime/`。

### GitHub Actions 多平台构建

`.github/workflows/build-desktop.yml` 仅支持在 Actions 页面手动触发，不会因 push 或 tag 自动构建。Windows x64 NSIS 安装包和 macOS Apple Silicon arm64 DMG 分别作为 `aiTerm-windows-x64`、`aiTerm-macos-arm64` artifacts 上传，可从对应 workflow run 下载；macOS 包当前未签名或公证。

### macOS Apple Silicon 本机包

构建仅供本机使用的 arm64 `.app`（不生成 DMG/PKG，不做签名或公证）：

```sh
PATH="$HOME/.cargo/bin:$PATH" npx tauri build --target aarch64-apple-darwin --bundles app
```

产物位于 `src-tauri/target/aarch64-apple-darwin/release/bundle/macos/aiTerm.app`。

#### 本机依赖缓存

当前验证机的 Cargo home 是 `/Users/xp/.cargo`。Rust crates 使用 rsproxy registry id `rsproxy.cn-e3de039b2554c837`，缓存分为：

- `.crate` 下载包：`/Users/xp/.cargo/registry/cache/rsproxy.cn-e3de039b2554c837/`
- 解压后的 crate 源码：`/Users/xp/.cargo/registry/src/rsproxy.cn-e3de039b2554c837/`
- sparse index 元数据：`/Users/xp/.cargo/registry/index/rsproxy.cn-e3de039b2554c837/`
- 本机 Rust 工具链：`/Users/xp/.rustup/toolchains/1.101.0-aarch64-apple-darwin/`

例如 `serde_derive` 已缓存于 `cache/rsproxy.cn-e3de039b2554c837/serde_derive-1.0.230.crate` 和 `src/rsproxy.cn-e3de039b2554c837/serde_derive-1.0.230/`。Cargo.lock 记录的仍是 crates.io；离线构建若直接按 crates.io 查索引，可能报 `no matching package named serde_derive`，即使 rsproxy 缓存里已有该包。

使用现有 rsproxy 缓存离线构建时，在命令行临时映射 registry（不会写入项目配置）：

```sh
PATH="$HOME/.cargo/bin:$PATH" npx tauri build \
  --target aarch64-apple-darwin \
  --bundles app \
  -- \
  --offline \
  --config 'source.crates-io.replace-with="rsproxy"' \
  --config 'source.rsproxy.registry="sparse+https://rsproxy.cn/index/"'
```

本次 npm 下载缓存位于 `/private/tmp/aiterm-npm-cache/`；解压后的 npm 依赖位于项目根目录 `node_modules/`。

开发模式启动：

```powershell
$env:Path="C:\Users\Administrator\.cargo\bin;$env:Path"
npm run tauri -- dev
```

## 验证命令

```powershell
npm run test --workspace terminal-host
npm run test --workspace web
npm run smoke:host
node terminal-host/scripts/p0-matrix.mjs --cycles=50 --concurrency=9

$env:Path="C:\Users\Administrator\.cargo\bin;$env:Path"
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

可通过 `AITERM_NODE_BIN` 和 `AITERM_TERMINAL_HOST_SCRIPT` 覆盖开发期的 Node 与 host 脚本路径。

## 当前边界

- 已验证 Windows 10 x64 build `19045` 上的真实 ConPTY、9 会话并发、UTF-8、resize、PowerShell 和 50 次创建/关闭循环；当前自动化测试为 terminal-host 34 项、前端 94 项、Rust 29 项，UI 可继续动态新增和关闭终端，不存在固定四窗格限制。
- 全局会话区、跨工作区 Tab、Tab 拖拽分屏、每个 Tab 内重启/关闭、空快照零终端启动、非空快照启动自动恢复、持久 host 重连、退出后真实会话恢复（`sessionId` 不变、snapshot 恢复且未命中回退新建）、Qoder/OpenCode 直接打开终端在 host 丢失后按原生会话恢复、系统托盘关闭隐藏/显示/真正退出、单实例唤醒、OpenCode 等 CLI 动态发现与启动、CLI 历史会话原生恢复、CLI 系统通知和 NSIS 运行中重装清理已完成代码与自动化验证；32 位 NSIS 钩子已用真实 64 位 Node 进程验证（安装目录内进程被关闭、目录外进程不受影响）。此前 release 构建通过 WebView2 端到端烟雾（OpenCode 发现并实际执行、HTML5 拖拽事件形成双窗格）。托盘图标/菜单、关闭隐藏、退出后真实会话恢复、单实例唤醒，以及安装包内真实 Claude/Codex/OpenCode 历史会话恢复与官方删除、原生鼠标拖拽手感、目录选择、中文 IME、WebGL 回退、Windows/macOS 系统通知和完整安装包运行中重装/卸载仍需做人工烟雾验收，macOS Apple Silicon 尚未验证。
- Windows 10 x64 最低基线已定版为 1903+；1809 不再作为支持或验收项。当前尚未在 macOS Apple Silicon 上验收。
- 尚未完成 IME/DPI、TUI、长时间稳定性、stdio 兼容路径 Job Object 后代进程清理、持久 host 异常残留与 P0 性能门槛测量。
- 当前 NSIS 安装器已随包 Node 24、`terminal-host`、`node-pty` 1.1.0 与 ConPTY 组件，并包含安装/卸载前运行中进程清理钩子；安装器尚未签名，仅适合本机测试。已通过 32 位 NSIS 钩子真实进程烟雾（安装目录内 64 位 Node 被关闭、目录外 Node 不受影响），完整 UI/后台 host、取消确认与失败中止场景仍待人工安装卸载烟雾验收。
- 最新本机测试安装包：`release/aiTerm_0.1.3_x64-setup.exe`，26,933,081 字节，SHA-256 `6CEA684E597764FED6E59679CA85F7259C99B053D963043D5EC6AFFD1017154F`。
- CLI 自动发现只覆盖应用进程继承的 `PATH`（Windows 同时按 `PATHEXT` 匹配）；若 CLI 安装后未进入当前用户/进程 `PATH`，需修正 PATH 并重启应用后才能检测。Windows 上默认 shell 与检测使用同一继承环境，CLI 启动命令由 shell 解析。
- 设计基线见 `docs/multi-terminal-client-production-design.md`，开发计划见 `docs/development-plan.md`，本机证据见 `docs/perf/0.1.0/p0/`。
