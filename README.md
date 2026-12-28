# aiTerm

aiTerm 是一个基于 Tauri 2 的多终端桌面客户端原型。当前仓库已落地 P0/P1 核心与 P2 界面主体：

- Node 24 `terminal-host` 本地持久终端宿主（sidecar 形态）：MessagePack 帧协议、输出合批与重放、会话状态机、稳定 `sessionKey` 映射与 `attach`、跨 UI 生命周期的本地 IPC、ACK 流控、输入背压和关闭清理。
- 官方 `node-pty` 1.1.0：Windows 固定启用 ConPTY 与随包 ConPTY 组件，Unix 使用 PTY。
- Rust `terminal-bridge`：懒启动并发现本地持久 `terminal-host`（Windows 命名管道 / Unix socket）、请求/事件转换、IPC 参数校验、断线重连，以及 host 崩溃/超时回收、最多一次自动恢复和手动重试；UI 退出只 detach，不终止 host/PTY（stdio 测试兼容路径保留 Windows Job Object）。
- React 19 + xterm 6：左侧工作区新增/编辑/删除与目录选择，右键或空状态页动态启动普通终端、Claude/Codex 及本机已检测到的 OpenCode/Gemini/Aider/Qwen/Qoder/Goose/Crush/Amp/Cursor Agent 终端；工作区切换只改变新终端目录，所有工作区的会话同时显示在右侧全局会话区；新会话默认以 Tab 打开，跨工作区 Tab 可混合并拖拽到左右/上下边缘分屏；每个 Tab 自带重启/关闭按钮；空/缺失快照启动不打开终端，真正退出后重新打开先恢复上次全局布局，并按 `tab.id` 作为 `sessionKey` attach 存活 host 的原会话、用 snapshot 恢复终端画面，未命中时才创建新 PTY。
- 本机 CLI 发现：Rust `discover_cli_tools` 只接受固定目录中的安全命令名，只读扫描 `PATH`/Windows `PATHEXT`/Unix 可执行位，不执行任何候选；Qoder 使用官方命令 `qodercn`，兼容官方安装脚本和 npm 全局安装；窗口重新聚焦/可见时静默刷新。前端只持久化目录 profile，不保存任意命令。Tauri 主窗口关闭 `dragDropEnabled`，避免 WebView2 文件拖放处理器拦截 HTML5 Tab 拖拽。
- CLI 历史会话管理：左侧工作区下方按当前目录只读发现 Claude、Codex、OpenCode 原生会话，支持搜索、刷新、别名、置顶与隐藏；点击会话会激活已打开 Tab，或在右侧新建 PTY 并执行 Provider 原生 resume 命令继续对话。`conversations.json` 只保存应用内偏好，不保存对话正文；永久删除仅在 Codex/OpenCode 提供官方命令时开放并需二次确认，Claude 不提供删除入口。
- 托盘、关闭与单实例：主窗口关闭按钮/`Alt+F4` 仅隐藏到系统托盘，`terminal-host` 与终端继续后台运行；托盘左键/双击或菜单“显示 aiTerm”恢复主窗口，菜单“退出 aiTerm”才真正退出。退出时前端最多等待 1.5 秒刷写配置，Rust 2 秒 watchdog 兜底，随后只 detach 本地 IPC，保留运行中的 `terminal-host` 与 PTY，重新打开时按 `sessionKey` 恢复真实会话；`tauri-plugin-single-instance` 确保托盘隐藏期间重复启动只唤醒已有主窗口。主窗口 capability 仅保留 `core:default`。
- `TerminalRegistry`：全局事件路由、pre-attach、512 KB/64 条写队列、快照恢复、快照解析期输入闸门、`finalSeq` 对齐、ACK 聚合和退出墓碑；TerminalPane 在稳定平铺层按 `tabId` 挂载，拖拽分屏和切换工作区不重建 xterm/PTY。
- 设置与诊断：默认 shell/cwd、字体、主题、滚动缓冲、自动 GPU/强制 DOM；`workspaces.json` v2 保存工作区和唯一全局布局快照，`conversations.json` v1 保存 CLI 会话偏好，兼容合并 v1 工作区快照与旧 `layout.json`，支持 `.bak` 备份与损坏隔离；删除工作区保留运行会话并标记为未分组；诊断不包含终端正文。会话默认容量 16、可配置至 64，不设产品级 4 会话上限。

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

产物位于 `src-tauri/target/release/bundle/nsis/aiTerm_0.1.0_x64-setup.exe`，本机测试包同步到 `release/aiTerm_0.1.0_x64-setup.exe`；构建过程会先把 Node 24、`terminal-host`、`node-pty` 与当前架构的 ConPTY 组件 staging 到 `src-tauri/runtime/`。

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

- 已验证 Windows 10 x64 build `19045` 上的真实 ConPTY、9 会话并发、UTF-8、resize、PowerShell 和 50 次创建/关闭循环；当前自动化测试为 terminal-host 31 项、前端 52 项、Rust 24 项，UI 可继续动态新增和关闭终端，不存在固定四窗格限制。
- 全局会话区、跨工作区 Tab、Tab 拖拽分屏、每个 Tab 内重启/关闭、空快照零终端启动、非空快照启动自动恢复、持久 host 重连、退出后真实会话恢复（`sessionId` 不变、snapshot 恢复且未命中回退新建）、系统托盘关闭隐藏/显示/真正退出、单实例唤醒、OpenCode 等 CLI 动态发现与启动、CLI 历史会话原生恢复已完成代码与自动化验证；此前 release 构建通过 WebView2 端到端烟雾（OpenCode 发现并实际执行、HTML5 拖拽事件形成双窗格）。托盘图标/菜单、关闭隐藏、退出后真实会话恢复、单实例唤醒，以及安装包内真实 Claude/Codex/OpenCode 历史会话恢复与官方删除、原生鼠标拖拽手感、目录选择、中文 IME 和 WebGL 回退仍需做 Windows 人工烟雾验收，macOS Apple Silicon 尚未验证。
- Windows 10 x64 最低基线已定版为 1903+；1809 不再作为支持或验收项。当前尚未在 macOS Apple Silicon 上验收。
- 尚未完成 IME/DPI、TUI、长时间稳定性、stdio 兼容路径 Job Object 后代进程清理、持久 host 异常残留与 P0 性能门槛测量。
- 当前 NSIS 安装器已随包 Node 24、`terminal-host`、`node-pty` 1.1.0 与 ConPTY 组件并完成运行时 staging；安装器尚未签名，仅适合本机测试，安装/卸载自动化验收仍待补充。
- 最新本机测试安装包：`release/aiTerm_0.1.0_x64-setup.exe`，26,775,437 字节，SHA-256 `AE1C36FBF50CBAD774EF84A499A928E4D2FBC3FE88E722C7A5E804125BD9FBA3`。
- CLI 自动发现只覆盖应用进程继承的 `PATH`（Windows 同时按 `PATHEXT` 匹配）；若 CLI 安装后未进入当前用户/进程 `PATH`，需修正 PATH 并重启应用后才能检测。Windows 上默认 shell 与检测使用同一继承环境，CLI 启动命令由 shell 解析。
- 设计基线见 `docs/multi-terminal-client-production-design.md`，开发计划见 `docs/development-plan.md`，本机证据见 `docs/perf/0.1.0/p0/`。
