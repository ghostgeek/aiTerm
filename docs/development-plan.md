# 跨平台本机多终端客户端开发计划

版本：1.13
基于设计：`multi-terminal-client-production-design.md` 2.9  
日期：2026-12-29
首要平台：Windows 10 1903+ x64、macOS 12+ Apple Silicon arm64  
修订：1.2（2026-12-25）同步设计 1.9：取消产品级 4 会话上限，4/9 仅作为验证负载；Windows 10 最低基线调整为 1903+，不再要求 1809 验收。  
修订：1.3（2026-12-25）同步设计 2.0：P2 布局树、无重建分屏渲染、TerminalRegistry、xterm 生命周期、设置/诊断和配置备份恢复已落地；Q-03 进入“已实现，待首要平台烟雾验收”。
修订：1.4（2026-12-25）同步设计 2.1：工作区目录分组与增删改、右键普通/Claude/Codex 终端、面板内 Tab、拖拽 Tab 左右/上下分屏、启动零终端与手动恢复快照已实现；`workspaces.json` 替代新写入的 `layout.json`。
修订：1.5（2026-12-25）同步设计 2.2：右侧改为跨工作区全局会话区，工作区切换只改变新建终端目录；`workspaces.json` v2 使用唯一全局布局快照并合并迁移 v1 快照；删除工作区保留运行会话并标记为未分组。
修订：1.6（2026-12-25）同步设计 2.3：修复 release 窗口关闭链（`allow-destroy`、1.5 s 刷写上限、显式 `destroy`、Rust 2 s 外层超时）；关闭 Tauri `dragDropEnabled` 恢复 Windows HTML5 Tab 拖拽分屏；新增本机 CLI 只读发现和固定目录动态终端入口。
修订：1.7（2026-12-25）同步设计 2.4：左侧工作区下方新增本机 Claude/Codex/OpenCode 历史会话管理，支持按当前目录发现、搜索、别名、置顶、隐藏、刷新，以及点击后在右侧激活或新建终端并执行原生 CLI 恢复；新增 `conversations.json` 与 `TerminalTab.cliConversationId`，永久删除仅调用 Provider 官方命令。
修订：1.8（2026-12-25）同步设计 2.5：固定 CLI 目录增加 Qoder（`qodercn`），支持官方安装脚本/npm 入口并在窗口聚焦时刷新探测；工具栏正常态隐藏 host/Node/node-pty/ConPTY 详情，仅保留异常提示与诊断窗口信息。
修订：1.9（2026-12-25）同步设计 2.6：主窗口关闭改为隐藏到系统托盘且终端继续运行；托盘菜单提供显示/真正退出；引入单实例唤醒；真正退出后重新启动自动恢复上次打开的全局布局并创建全新 PTY，空快照维持零终端；关闭链改为托盘事件 + 有界刷写 + watchdog + host 关闭超时，移除前端 `destroy()` 权限。
修订：1.10（2026-12-28）同步设计 2.7：真正退出改为只刷写配置并 detach，本地持久 `terminal-host` 与运行中的 PTY 保持存活；重开应用按稳定 `sessionKey`（`tab.id`）attach 原会话并通过 snapshot 恢复真实终端画面，未命中才新建 PTY；每个 Tab 自带重启/关闭按钮，通用 `TerminalPane` unmount 不再 kill 会话；同 `sessionKey` 并发创建去重、snapshot 前 flush 输出合批，并补齐自动化测试。  
修订：1.11（2026-12-28）同步设计 2.8：修复快照回放重放历史终端查询导致 xterm 自动应答写回 PTY、被 Codex 等 TUI 当作用户输入的问题；attach 首帧与断流恢复在 xterm 解析快照期间关闭输入转发，写回调完成后再恢复，并补齐回归测试。  
修订：1.12（2026-12-28）同步设计 2.9：新增 CLI 系统通知（OSC 7501/OSC 9/OSC 777/BEL、设置项 `systemNotifications`、实时输出过滤、去重与权限处理）；新增 Windows NSIS 安装/卸载前进程清理钩子，解决重装时 `node.exe`/node-pty/ConPTY 文件被占用的问题；32 位 NSIS 通过 `Sysnative` 调用 64 位 PowerShell；补齐自动化测试并重新构建安装包。  
修订：1.13（2026-12-29）：本机 CLI 历史增加 CodeBuddy CLI，只读扫描 `CODEBUDDY_HOME`/`~/.codebuddy/projects` JSONL 元数据并按工作区目录匹配，点击后使用 `codebuddy --resume` 恢复；不开放永久删除。
修订：1.14（2026-12-30）：Qoder/OpenCode 直接打开的终端自动发现并绑定原生 CLI 会话 ID 到 `TerminalTab.cliConversationId`（`createdAt` 记录 Tab 创建时间）；退出后重新进入即使持久 host 已不存在（重装、系统重启、host 崩溃），也会按原生 `qodercn --resume` / `opencode --session` 恢复退出前未关闭的会话。`list_cli_sessions` 新增可选 `providers` 过滤参数以降低定向发现开销。

> 当前实施状态（2026-12-28）：P0（Windows x64 19045）与 P1 的核心能力已通过自动化验证；P2 已完成工作区、全局会话区、Tab、拖拽分屏、空快照零终端启动、本机 CLI 发现（含 Qoder `qodercn`）、左侧 CLI 历史会话管理、系统托盘关闭隐藏/显示/真正退出、单实例唤醒、持久 host 重连、退出后真实会话恢复、Tab 内重启/关闭按钮、快照回放输入闸门、CLI 系统通知和本地 NSIS 产物构建。1.12 的 OSC 7501/9/777/BEL 通知解析、`TerminalRegistry` 实时输出转发、通知去重与权限处理、NSIS 安装/卸载前进程清理钩子及对应自动化测试已落地：terminal-host 31 项、前端 79 项、Rust 24 项通过；`cargo check`、前端生产构建和 NSIS 安装包构建通过；32 位 NSIS 钩子真实进程烟雾通过（安装目录内 64 位 Node 被关闭，目录外 Node 不受影响）。托盘图标/菜单、关闭隐藏、退出后真实会话恢复、单实例唤醒、安装包原生鼠标/目录选择/IME、无边框拖拽、Windows 系统通知与完整安装包运行中重装/卸载、macOS Apple Silicon 仍需人工烟雾验收；P3/P4 尚未开始。

## 1. 计划目标

本计划把生产设计拆成可以开发、评审和验收的工作包。首个可发布版本优先保证：

- Windows 10 x64 能通过 Node 24 `terminal-host` + `node-pty` 的 ConPTY 启动本机终端，未配置 shell 时默认启动 `cmd.exe`；
- macOS Apple Silicon 能通过 `terminal-host` + `node-pty` 启动本机 shell，完成输入、输出、尺寸同步和进程清理；
- `terminal-host` 按需懒启动，空状态不常驻 Node 进程；Rust `terminal-bridge` 负责本地 IPC 发现/重连、协议校验和 host 故障恢复；
- 单窗口左侧按工作目录管理工作区，右侧统一承载所有工作区会话；工作区切换只改变新终端目录，不隐藏或替换右侧布局；
- 首次启动或上次退出时为空快照不打开终端；真正退出后重新启动先恢复全局布局并按 `sessionKey` 重连原终端会话，未命中时再创建新 PTY；
- 关闭主窗口/Alt+F4 默认隐藏到系统托盘而不退出，后台终端继续运行；托盘可显示/退出；隐藏期间重复启动只唤醒已有实例；
- 支持按固定目录白名单只读发现本机已安装的 OpenCode 等 CLI，并从工作区菜单和空状态页新建对应终端；不执行扫描到的未知命令；
- 左侧工作区下方按当前目录管理本机 Claude/Codex/CodeBuddy/OpenCode 历史会话；点击后在右侧激活已有 Tab 或新建终端，通过原生 CLI resume 命令继续对话，不保存或渲染对话正文；
- CLI 需要授权、回答、任务完成、出错或显式提醒时，在设置允许且窗口未激活或来源 Tab 不在前台时调用操作系统通知；
- 托盘退出与系统退出必须有界完成，配置刷写不能阻止退出；关闭主窗口只隐藏不退出；真正退出只 detach，不杀 host/PTY；关闭 Tab 或重启 Tab 才回收对应会话；Tab 拖拽分屏在 Windows WebView2、macOS 和 Linux 均使用同一套 HTML5 拖拽逻辑；
- 关闭单个 Tab 后不遗留对应 shell 子进程；隐藏到托盘和真正退出 UI 期间终端继续存活；无客户端且无活跃会话时 host 自行退出；
- 输出缺口、流控、退出竞态和配置损坏都有明确处理路径；
- 首要平台具备签名安装包和可复现的验收记录。

Windows ARM64、macOS x64/Rosetta 和 Linux 作为扩展平台，在首要平台核心功能稳定后接入同一套协议和测试。

## 2. 交付范围

### 2.1 首个正式版本包含

- Tauri 2 + Rust + Node 24 `terminal-host` + React/TypeScript 工程骨架；
- `terminal-host`（Node/TS）：SessionManager、`sessionKey` 映射与 `attach`、状态机、node-pty 创建/写入/resize/kill、输入调度、输出合批、replay、ACK 流控、快照恢复、tombstone，以及跨 UI 存活的本地 IPC 服务；
- Rust `terminal-bridge`：MessagePack 帧协议、Windows 命名管道/Unix socket 发现与重连、host 启动与故障恢复、参数校验、事件映射、detach 生命周期；
- Windows ConPTY（显式 `useConpty`/`useConptyDll`、随包 `conpty.dll` + `OpenConsole.exe` 组件）、单会话进程清理和 `cmd.exe` 默认 shell；
- Unix PTY（node-pty）、进程组清理和 macOS Apple Silicon 验证；
- 工作区新增/编辑/删除与目录选择、右键普通终端和动态 CLI 终端（Claude/Codex/OpenCode 等固定目录）、跨工作区全局会话区、面板内 Tab、拖拽 Tab 左右/上下分屏、分隔条调整、关闭/重启；
- PATH/PATHEXT/可执行位只读 CLI 发现、固定命令白名单、窗口关闭有界清理和 Tauri HTML5 拖拽配置；
- 左侧 Claude/Codex/OpenCode 历史会话列表、搜索、别名、置顶、隐藏、刷新、原生恢复与 Codex/OpenCode 官方永久删除；`conversations.json` 偏好持久化；
- 系统托盘、关闭主窗口隐藏不退出、单实例唤醒、托盘/系统退出只 detach、重启后恢复上次布局并重连真实宿主会话；
- `workspaces.json` v2 工作区与唯一全局布局快照持久化、v1 工作区快照合并迁移、旧 `layout.json` 迁移、空快照零终端和非空快照自动恢复；
- xterm.js 生命周期管理、复制粘贴、IME、滚动缓冲和默认自动 GPU / DOM 回退；
- settings/layout 原子写入与备份恢复；
- 诊断导出、结构化日志和最近错误；
- CLI 系统通知：支持 OSC 7501 结构化状态、OSC 9、OSC 777 与 BEL，实时输出过滤、文本清洗/截断、去重、权限懒申请和设置开关；
- Windows 重装/卸载运行中处理：NSIS 安装/卸载前按安装目录路径关闭 aiTerm 与后台 Node/ConPTY 进程，交互提示、静默自动执行、失败明确中止；
- Windows 10 x64 签名包、macOS Apple Silicon 签名和公证包。

### 2.2 首个版本不包含

- SSH、WSL、容器、远程终端或浏览器访问；
- 操作系统级后台服务、开机自启、跨系统重启/注销的进程恢复或远程 daemon；`terminal-host` 仅为当前用户会话内的本地持久终端宿主，不做系统服务，不保存对话正文或终端输出到磁盘；
- Claude/Codex/OpenCode 等 CLI 账号、任务编排、自研聊天界面或消息数据库；仅提供本机历史索引、原生恢复和 Provider 官方删除命令；项目管理、文件树、Git 和云同步；
- 不解析 Claude/Codex/OpenCode 私有输出推断任务状态；系统通知只消费终端显式通知序列，不保存通知正文；Kitty OSC 99 暂不支持；
- 自动更新。

## 3. 阶段总览

| 阶段 | 目标 | 主要产物 | 退出条件 |
|---|---|---|---|
| P0 技术验证 | 验证 Node 24 `terminal-host` + node-pty 在两类首要平台的 PTY、渲染和进程清理可行 | 可运行原型、平台记录、性能初测、Q-10/11/12 验证记录 | Windows 10 1903+ x64 代表版本默认 `cmd.exe` 和 macOS Apple Silicon 均可启动 shell；4/9 个终端持续输出不冻结 UI，且可继续新增、不设 4 会话上限；随包 ConPTY 兼容矩阵通过 |
| P1 终端核心 | 完成 `terminal-host` 会话/输出管线、持久本地 IPC 和 Rust 桥接协议 | `terminal-host`、`terminal-bridge`、命令/事件协议、重连与 attach、测试 | 输入输出、resize、kill、replay、ACK、恢复、`sessionKey` attach、UI detach 后重连、host 崩溃重启和终止升级测试通过 |
| P2 界面交互 | 完成工作区、CLI 历史会话、Tab/拖拽分屏、Tab 内操作、系统托盘、真实会话恢复、xterm 和设置界面 | React UI、Rust 托盘/关闭链、单实例插件、TerminalRegistry、工作区/布局快照、会话偏好和设置 | 两个首要平台完成完整交互烟雾测试；历史会话发现、原生恢复、隐藏/永久删除边界、托盘隐藏/退出、Tab 内重启/关闭、退出后真实会话恢复、单实例唤醒和配置刷写通过 |
| P3 生产化 | 完成可靠性、诊断、安装包和发布门禁 | 签名安装包、CI、诊断和性能证据 | Windows 10 x64 与 macOS Apple Silicon 发布候选通过验收；随包 Node 24/terminal-host/node-pty/ConPTY 组件无系统依赖 |
| P4 扩展平台 | 接入其他架构和 Linux | ARM64/Rosetta/Linux 包及记录 | 扩展平台达到各自发布门槛后单独发布；Linux 的 node-pty 1.1.0 在 CI 构建并验证加载 |

阶段退出评审必须核对设计 §20 的对应决策项：P0 完成 Q-10/Q-11 落地验证并定版 Q-12；P1 验证持久本地 IPC、UI detach 后重连与 `sessionKey` attach；P2 关闭 Q-03/Q-13/Q-14，其中 Q-13 的原生会话恢复、Tab 内操作、退出后真实会话恢复与 Q-14 的隐藏/永久删除语义须在安装包烟雾中验收。

## 4. P0：技术验证

### 4.1 工程骨架

- 创建 Tauri 2、Rust workspace、Node 24 `terminal-host`、React/TypeScript strict 工程。
- 精确固定 Node 24 LTS 补丁版本、官方 `node-pty` 1.1.0、Rust MSRV 和 lockfile；CI 使用 `npm ci`。
- 建立 `terminal-host`、Rust `terminal-bridge` 与 Tauri 层的接口边界；构建时 node-pty 原生模块保持 external 并随包。
- 建立 node-pty 原生构建/加载 smoke：Windows x64、macOS arm64、Ubuntu 22.04 针对锁定 Node 24 ABI 构建，Linux 记录 glibc 基线（Q-10）。
- 配置 CSP、capabilities 和开发/发布构建配置。

### 4.2 Windows 10 x64 验证

- 使用 Node 24 `terminal-host` + 官方 `node-pty` 1.1.0 创建 ConPTY，固定 `useConpty: true`、`useConptyDll: true`、`conptyInheritCursor: false` 并使用随包锁定版本的 ConPTY 组件（`conpty.dll` + `OpenConsole.exe`，保持 node-pty 期望的目录布局）。
- 未设置 shell 时启动 `cmd.exe`。
- 验证用户设置覆盖默认值，失效配置回落到 `cmd.exe`。
- 验证 Q-11 懒启动与持久生命周期：空状态不启动 host；首次准备创建会话且完成 `cols/rows` 测量后启动 host、握手并创建 PTY；已有 host 时优先重连；UI 正常退出只 detach，无客户端且无活跃会话时宽限期退出；记录首终端耗时（初值 ≤ 1 s）和空状态/首终端 RSS。
- stdio 测试路径验证 Job Object 的 `KILL_ON_JOB_CLOSE`；持久 IPC 路径验证 UI 退出后 host/PTY 存活、重连后仍可交互，以及无活跃会话/客户端时 host 退出、单会话 kill 后无残留。
- 执行 Q-12 的 Windows 10 1903+ x64 代表版本兼容矩阵（当前在 19045 验证）：`cmd.exe`/PowerShell、首输出无黑屏与 CPR、中文/emoji、TUI、resize、Ctrl+C、关闭不阻塞、单会话清理与 host 崩溃清理、连续创建/关闭 ≥ 50 次、诊断报告 ConPTY 组件版本；如发现较早 1903+ 版本存在阻断缺陷，可将最低基线提高到已实测版本并同步文档。
- 验证中文 IME、宽字符、emoji、粘贴和窗口 DPI 变化。

### 4.3 macOS Apple Silicon 验证

- 使用 Node 24 `terminal-host` + 官方 `node-pty` 1.1.0 的 Unix PTY 启动默认 shell。
- 验证 Apple Silicon arm64 原生构建、node-pty `.node` 加载和签名启动。
- 验证进程组终止、PTY 挂断和后代进程清理。
- 验证中文 IME、Cmd 快捷键、签名启动和窗口缩放。

### 4.4 P0 证据

- 两个平台各运行 4 个与 9 个终端，持续输出各 10 分钟；并验证超过 4 个终端后仍可继续新增，确认没有固定四窗格限制。
- 记录空状态与首终端 RSS、首终端提示符耗时、输出事件间隔、ACK 延迟、CPU 和退出清理结果。
- 记录 Node 24 ABI、node-pty 1.1.0、ConPTY 组件版本与 Windows/macOS/Ubuntu 构建加载结果；Linux 记录 `node-gyp` 构建和 glibc 基线。
- 归档 Q-10/Q-11 验证证据与 Q-12 兼容边界定版结论。
- 覆盖 `bash -c 'sleep 300 | cat'` 等后代进程用例；Windows 使用等价的子进程树用例。
- 将记录保存到 `docs/perf/<version>/p0/`。

## 5. P1：终端核心

### 5.1 会话和 PTY

- 在 `terminal-host` 实现 `SessionManager`、`Session` 和会话状态机；在 Rust `terminal-bridge` 实现 sidecar 生命周期、请求路由与事件映射。
- 实现 UUID、`sessionKey`（稳定 `tab.id`）映射、创建请求去重、同键并发 `create` 共享一次创建结果、最大会话数、幂等 kill、`attach` 和 tombstone 不参与 attach。
- 调用 node-pty 实现 Windows ConPTY 与 Unix PTY，校验 cwd/shell，配置 `encoding: 'utf8'`、`handleFlowControl: false`、`useConpty`/`useConptyDll`/`conptyInheritCursor`。
- 持久模式实现用户级命名管道/Unix domain socket 服务、重连握手、事件广播与请求单播；无法连接现有 host 时才拉起新 host；UI 退出只 detach，无客户端且无活跃会话时宽限期退出。
- 单 Tab kill 使用平台 PTY 终止和进程组守卫；持久 host 不加入 UI 的 `KILL_ON_JOB_CLOSE` Job Object，host 崩溃/握手超时时由 Rust 释放连接状态并在下一次请求时重连/重启最多一次。
- 实现 `Starting`、`Running`、`Killing`、`Exited`、`Failed` 状态转换。

### 5.2 输入管线

- 实现前端输入队列、每会话写入调度与 `pty.write` 串行调用。
- 实现 16～64 KB 前端分片和 Rust 侧 1 MB 硬限制。
- 实现 `WRITE_BACKPRESSURE`、`retryAfterMs` 和 `terminal://write-ready`。
- 验证确认分片不重复发送，未确认分片可续传。

### 5.3 输出管线

- 使用 node-pty 默认 utf8（StringDecoder）完成跨 chunk 增量解码，host 不二次解码；非法字节替换为 U+FFFD 并限频计数。
- 在 terminal-host 实现序号、replay ring、16 KB/16 ms 合批和 64 KB 事件上限。
- 实现高低水位、ACK 聚合、5 s 失效保护和按会话 `pty.pause()`/`pty.resume()`。
- 定义 `finalSeq`，保证 output 与 exit 的有序发送。

### 5.4 快照恢复和退出 tombstone

- 实现 `terminal_get_snapshot` 的分片协议。
- 每个分片不超过 64 KB，支持 `snapshotId`、`chunkIndex`、`chunkCount`。
- 缺口、溢出、epoch 不符和 pre-attach 溢出统一进入恢复状态。
- 重连 attach 后前端先以 `afterSeq=null` 拉取 snapshot，再排空新连接期间缓冲的 output/exit；无 UI 连接期间保留 replay/序号，ACK 高水位可暂停 PTY 并在快照 ACK 后恢复。
- host 读取 replay 前先 flush 输出合批，保证快照 `endSeq` 不超过已发送序号，使 attach 首帧快照的基线 ACK 与流控状态一致。
- 首帧 attach 和断流恢复写入快照期间关闭前端输入转发，等待 xterm 写回调确认解析完成后再恢复，防止历史 DA/DECRQM/OSC 查询的自动应答进入 PTY 并被 Codex 等 TUI 当作用户输入。
- 退出后保留 replay tombstone，直到 ACK 或 TTL 到期。
- 恢复失败 3 次或 recoveryBuffer 溢出时进入人工重建状态。

### 5.5 P1 验收

- terminal-host 的 vitest 覆盖序号、replay、合批、流控、快照前 flush、状态机、幂等 kill、`sessionKey` 映射、并发同键去重和 `attach`；Rust 测试覆盖帧编解码、参数校验、本地 IPC 连接/握手/重连/detach、PTY 存活与会话重连和超时。
- 集成测试覆盖真实 node-pty + shell、并发会话、大输出、resize、自然退出、终止升级、host 崩溃重启、UI detach 后重连与 snapshot 恢复。
- 注入输出缺口、ACK 丢失、快照淘汰、帧损坏、host 超时/崩溃、IPC 断开/陈旧 endpoint 和写队列满。
- 在 Windows 10 x64 与 macOS Apple Silicon 上完成平台测试；Linux 在 CI 完成 node-pty 构建与加载 smoke。

## 6. P2：界面和交互

### 6.1 布局和终端组件

- 实现“面板含多个 Tab”的 PaneLeaf/PaneSplit 树、追加/激活/关闭 Tab、拖拽左右/上下/中间落点、空面板折叠和尺寸归一化。
- 新终端默认作为当前面板 Tab；所有工作区共享唯一全局布局，使用稳定 `tabId` 的平铺挂载层，拖拽、分屏和工作区切换均不重建 xterm。
- Tab 保存可空的 `workspaceId` 来源；左侧工作区切换只更新新建终端目录，不筛选、隐藏或替换右侧会话；同一面板可混合不同工作区的 Tab。
- 实现工作区侧栏：新增/编辑/删除、目录选择与校验、右键普通终端和动态 CLI 终端；打开菜单时刷新本机检测；空快照不再显示手动恢复按钮。
- 空/缺失快照启动时不实例化任何 TerminalPane；非空上次布局快照在配置加载后自动应用，先按 `tab.id` 执行 `terminal_attach` 重连，命中时用 snapshot 恢复且不重发 CLI 命令，未命中才创建新 PTY；超限/异常快照保留并提示、不半恢复；全局会话上限跨工作区共享。
- 删除工作区只移除配置，不关闭运行会话、不删除磁盘目录；关联 Tab 的 `workspaceId` 置空并显示为未分组。
- 实现 PaneFrame Tab 条、每个 Tab 自带重启/关闭按钮（阻止冒泡与拖拽误触）、退出状态和标题重命名；关闭 Tab 显式 kill 对应会话，通用 `TerminalPane` unmount 不再 kill；CLI 终端仅从固定目录白名单生成启动命令，未知 profile 回退为普通 shell。
- 实现 Rust `discover_cli_tools`：限制批量数量和命令名字符集，扫描 PATH/PATHEXT（Unix 检查可执行位），只返回路径不执行候选；前端只接受固定目录内的结果。
- 固定目录包含 Qoder，命令名 `qodercn`；兼容官方安装脚本与 `@qodercn-ai/qoderclicn` npm 安装暴露的 PATH 入口，并在窗口重新聚焦/可见时静默刷新探测结果。
- 工具栏正常态不显示 host、Node、node-pty、ConPTY 状态串；仅 host 失败或需手动重试时展示异常提示，版本详情保留在诊断窗口。
- 主窗口配置 `dragDropEnabled: false`，确保 Windows WebView2 不拦截前端 HTML5 Tab 拖拽；用布局树单测与 release 实机拖拽共同验收。
- 创建系统托盘（`tray-icon` feature）：左键/双击或菜单“显示 aiTerm”恢复并聚焦主窗口，菜单“退出 aiTerm”触发真正退出；Rust `CloseRequested` 默认 `prevent_close + hide`，隐藏期间终端继续运行。
- 真正退出由托盘事件通知前端在 1.5 s 内刷写配置后调用 `app_quit`；Rust 2 s watchdog 兜底 `app.exit(0)`；`ExitRequested` 在 2 s 内调用 `TerminalBridge::detach()` 关闭 IPC，不向 host 发送全量 shutdown；capabilities 保留 `core:default` 与通知插件最小权限，不再授予 `core:window:allow-destroy`。
- 注册 `tauri-plugin-single-instance` 2.5.5（先于其他插件），重复启动时唤醒/聚焦已有主窗口，包括托盘隐藏状态。
- 实现真正退出后的自动恢复：旧 `layout.json` 迁移、`savedLayout` 快照或空布局在加载时生成初始运行布局，`sessionId` 一律丢弃但保留稳定 `tab.id` 作为 `sessionKey`；先 attach 存活 host 的原会话并 snapshot 恢复，未命中才新建，CLI 绑定仅在新会话中执行固定原生 resume 命令。
- 实现 `ResizeObserver`、fit、40～60 ms 拖拽节流和强制最终 resize。
- 默认尝试加载 `@xterm/addon-webgl`；WebGL2 不可用、软件/远程渲染器、addon 加载失败或 context loss 时回退 DOM，并重新 fit + resize。
- 设置提供“自动 GPU / 强制 DOM”，默认选择“自动 GPU”；不提供强制 WebGL。

### 6.2 TerminalRegistry

- 全局注册一次 output/exit/write-ready 监听器。
- 维护 pre-attach 缓冲、writeQueue、recoveryBuffer、ACK 状态和 tombstone 退出态。
- 处理 output 缺口、快照分片、finalSeq 对齐、attach 后首帧全量快照恢复和降级提示。
- 确保输出不进入 React state、Zustand 或 Context。

### 6.3 输入和可访问性

- 接入 `term.onData`、粘贴、复制和 bracketed paste。
- 验证 Windows 中文 IME、macOS 中文 IME 和 Cmd/Ctrl 快捷键。
- 支持键盘完成工作区菜单、新建/关闭 Tab、`Alt+Shift+方向键` 停靠、复制、粘贴和焦点移动；拖拽期间 `Esc` 取消。
- 显示可见焦点环和非阻塞错误提示。

### 6.4 设置和诊断

- 实现默认 shell、cwd、字体、主题、scrollback 和 renderer 设置。
- Windows 设置为空时显示并使用 `cmd.exe`。
- 实现设置/工作区/布局版本迁移、`workspaces.json` v1→v2 全局快照合并、旧 `layout.json` 迁移、损坏隔离和备份恢复；`sessionId` 永不持久化。
- 实现诊断窗口和复制诊断信息，包含活跃会话、TTL 内退出 tombstone、host 状态/重启次数、Node 24、node-pty 1.1.0 与 ConPTY 组件版本。

### 6.5 CLI 历史会话管理

- 新增 `conversations.json` v1，只保存 `provider/externalId/alias/pinned/hidden/lastOpenedAt`；纳入 300 ms 防抖保存、`.bak` 恢复和隐藏/退出前强制刷写；不保存消息正文、环境变量或认证信息。
- Rust 新增 `list_cli_sessions(workspace_directory)`：Claude 扫描 `CLAUDE_CONFIG_DIR`/`~/.claude/projects` 顶层 JSONL 元数据；CodeBuddy 扫描 `CODEBUDDY_HOME`/`~/.codebuddy/projects` JSONL 元数据；Codex 关联 `session_index.jsonl` 与 rollout `session_meta` 并过滤非 `user` 子会话；OpenCode 仅在发现可执行文件时运行固定 `session list --max-count 200 --format json`，失败不影响其他 Provider。
- 路径按 canonicalize 后规范化精确匹配；Windows 大小写不敏感。读取设头/尾和文件数上限，跳过损坏行；所有外部 ID 使用安全字符校验。
- 新增 `TerminalTab.cliConversationId` 与 `createdAt`，与运行期 PTY `sessionId` 严格分离；布局解析/克隆/快照恢复保留安全 ID 与创建时间，非法值清空。恢复后发送固定安全命令：Claude `--resume`、CodeBuddy `--resume`、Codex `resume`、Qoder `--resume`、OpenCode `--session`；重启 Tab 仍恢复同一 CLI 对话。
- 直接打开的 Qoder/OpenCode 终端在新建 PTY 后按 `createdAt`/启动时间发现并绑定原生会话 ID（按 Provider 定向扫描 `list_cli_sessions`）；已打开会话被占用时跳过，绑定后写入 `savedLayout`。退出后重新进入时若 host 会话未命中，先用 `createdAt` 匹配未绑定会话执行原生 resume，未找到才启动新 CLI 并继续轮询绑定。
- 左侧新增“历史会话”区域：按活动工作区刷新，支持搜索、显示已隐藏、手动刷新、别名、置顶、隐藏、打开并继续对话；工作区切换/目录修改/窗口聚焦/CLI 退出后刷新，并用请求序号防止旧响应覆盖。
- 点击会话时先匹配 `profile + cliConversationId`：已有 Tab 则激活所在面板，未打开则在当前工作区目录新建 PTY 并恢复。不得把会话标题、别名或正文拼入 shell 命令。
- 默认清理操作为隐藏；永久删除仅在 Codex/OpenCode 提供官方命令时开放（`codex delete --force <uuid>`、`opencode session delete <id>`），需二次确认且目标已打开时拒绝执行；Claude Code 与 CodeBuddy 在 UI 与后端均不开放删除。
- Windows 上对 `.cmd/.bat/.ps1` 的 CLI 调用统一通过非交互 PowerShell 固定参数执行并启用 `CREATE_NO_WINDOW`；使用全程固定参数与单引号转义，不构造用户可变命令。

### 6.6 CLI 系统通知

- 设置项 `systemNotifications` 默认开启；设置对话框提供“系统通知”复选框。关闭后不检查/申请权限，也不发送通知。
- `TerminalRegistry` 仅在实时 `drain()` 输出时调用 `onLiveOutput`；snapshot 回放不触发。`CliAttentionMonitor` 解析 OSC 7501、OSC 9（忽略 `9;4;...` 进度）、OSC 777 与 BEL，OSC 7501 的 `?` 探测在会话运行中按相同终止符回复；解析器在 snapshot 开始边界重置。
- OSC 7501 支持 `idle/working/done/blocked/error/clear`、`id` 层级、`kind`、`progress`、`app` 与 Base64 `title/msg`；最多 64 条记录 LRU，`clear` 清理子树；用户输入清除已处理提醒。仅 blocked/done/error 状态转换触发提醒。
- 通知文案：blocked 按 `permission/question/auth` 映射“需要授权/需要回答/需要登录”，其余为“需要处理”；done 为“任务完成”；error 为“执行出错”；OSC 9/777 使用显式标题正文；BEL 为“需要关注”。文本去除控制字符/双向控制符，标题最多 120 字符、正文最多 400 字符。
- 路由：设置开启且（窗口未激活或来源 Tab 不在前台）时发送；当前活动 Tab 且窗口聚焦时不打扰。相同通知 5 秒去重，同会话 1.5 秒抑制突发；权限懒申请，失败记录 `NOTIFICATION_*` 诊断错误。
- 接入 `@tauri-apps/plugin-notification` 2.8.1 与 `tauri-plugin-notification` 2.8.1；capability 仅授予 `notification:allow-is-permission-granted`、`notification:allow-request-permission`、`notification:allow-notify`。
- 边界：UI 真正退出后仅持久 host 存活时不发系统通知；Kitty OSC 99 暂不支持，后续按需扩展。

## 7. P3：生产化

### 7.1 可靠性

- 验证单实例插件在托盘隐藏、冷启动和重复启动下的唤醒行为，无第二实例写配置。
- 实现持久 `terminal-host` 的 IPC 发现、握手、崩溃/超时回退、无客户端且无会话自动退出与用户手动重试边界；单 Tab kill 与 PTY 挂断清理分开验证。
- 实现 Windows `ReplaceFileW`、Unix `rename`、fsync、`.bak` 和 `.corrupt.<timestamp>`。
- 实现托盘退出/系统退出 1.5 秒封顶配置刷写 + Rust 2 秒 watchdog + `detach` 有界关闭、单 Tab 终止升级和配置强制刷写，不再使用前端 `destroy()`。
- 验证单 Tab 强杀、托盘退出后 host 存活、重新打开后的 attach/snapshot、PTY 挂断和多级后代进程清理；验证关闭窗口隐藏到托盘后无 host/shell 终止。

### 7.2 性能和稳定性

- 运行 4 个和 9 个同屏终端各 30 分钟，并覆盖超过 4 个终端后继续新增/关闭的场景；4 与 9 是验证负载，不是产品上限。
- 采集 Rust 主进程与 terminal-host 合并 RSS、CPU、首终端延迟、事件间隔、ACK 延迟、队列峰值和流控次数。
- 验证 30 分钟末段 RSS 无单调增长。
- 首要平台性能证据优先归档，扩展平台随后归档。

### 7.3 发布工程

- Windows 10 x64：随包 Node 24、terminal-host、node-pty 1.1.0 原生模块与锁定 ConPTY 组件（`conpty.dll` + `OpenConsole.exe`）；构建 NSIS 安装包、代码签名、安装/卸载验证。
- NSIS 安装/卸载前钩子（`src-tauri/nsis/hooks.nsh`）：通过内置 PowerShell 脚本按 `$INSTDIR` 路径检测 aiTerm、后台 Node/terminal-host 与 OpenConsole 等进程；64 位 Windows 上由 32 位 NSIS 通过 `$WINDIR\Sysnative\...\powershell.exe` 调用 64 位 PowerShell，避免 32 位进程无法读取 64 位进程路径；交互模式提示重新安装/卸载会关闭应用及后台终端会话，确认后终止并等待退出（上限 8 秒）；静默模式自动执行；检查失败或超时中止并显示明确错误；排除安装器/卸载器自身 PID，不按 `node.exe` 镜像名全局终止用户进程。
- `scripts/stage-runtime.mjs` 在清理 `src-tauri/runtime` 遇到 `EBUSY`/`EPERM`/`EACCES` 时提示先完全退出 aiTerm，避免直接抛出底层 Node 文件占用错误。
- macOS Apple Silicon：随包 Node 24、terminal-host 与 node-pty 1.1.0；构建 arm64 包、Developer ID 签名、公证（覆盖所有二进制与 `.node`）和启动验证。
- 发布构建关闭 devtools，锁定 capabilities 和 CSP。
- 记录版本迁移、已知限制、Linux 校验和与回滚方式；诊断与 SBOM 记录 Node/node-pty/conpty 版本。

## 8. P4：扩展平台

- Windows ARM64：复用 Windows ConPTY、本地 IPC 与单会话进程清理，补充 Node 24 + node-pty 1.1.0 原生构建及 IME 验证。
- macOS x64/Rosetta：补充启动、签名、node-pty 加载、PTY 和性能验证。
- Linux x64/ARM64：先确认 WebKitGTK 版本和发行版基线（Q-08），在 Ubuntu 22.04 基线用 `node-gyp` 针对锁定 Node 24 构建 node-pty 1.1.0，再构建 deb/AppImage 并记录 glibc 基线（Q-10）。
- 扩展平台不得改变首要平台的 IPC 协议和数据模型；平台差异限制在 adapter、打包和测试层。

## 9. 依赖和并行关系

| 工作项 | 依赖 | 可并行工作 |
|---|---|---|
| 工程骨架 | 无 | 平台环境调查、设计协议复核 |
| P0 PTY 验证 | 工程骨架、Node 24 + node-pty 1.1.0 构建 | UI 原型、CI 初始化、Q-12 虚拟机准备 |
| terminal-host 会话状态机 | P0 node-pty 接口 | 配置 schema、错误码实现、Rust 帧协议 |
| 输出/输入管线 | terminal-host 会话状态机接口 | 前端 TerminalRegistry 原型 |
| Rust terminal-bridge | 帧协议与 sidecar 启动脚本 | 配置/诊断、进程守卫 |
| 布局 UI | 前端工程骨架 | 后端 P1 开发 |
| 快照恢复 | 输出序号和 replay | 设置界面、诊断界面 |
| 签名安装包 | 构建脚本稳定 | 性能压测、文档整理 |
| 扩展平台 | 首要平台 P1/P2 稳定 | P3 生产化部分工作 |

## 10. 质量门禁

合并前必须通过：

- Rust 格式化、Clippy、单元测试和集成测试；
- TypeScript strict、前端单元测试和构建；
- Node 24 + 官方 node-pty 1.1.0 在 Windows x64、macOS arm64、Ubuntu 22.04 的构建/加载 smoke；
- Windows 10 x64 与 macOS Apple Silicon 的启动、输入、输出、resize、Tab 关闭、host 崩溃回退、UI 退出后重连与懒启动冒烟；
- Windows 10 1903+ x64 代表版本的 ConPTY 兼容矩阵通过，且 1809 不在支持或验收范围；
- 工作区增删改/目录校验、跨工作区会话同时显示、Tab 拖拽左右/上下分屏、切换工作区不影响右侧布局、空快照零终端、非空快照自动恢复、超限不半恢复通过；
- 每个 Tab 自带重启/关闭按钮且不误触发拖拽或激活；关闭 Tab 显式 kill；UI 真正退出后 host/PTY 存活，重新打开按 `sessionKey` attach 原会话并恢复 snapshot；
- 恢复真实会话后快照回放不产生历史终端查询自动应答，Codex 等 TUI 不出现转义序列被当作用户输入；输入闸门在 xterm 解析完成后恢复；
- CLI 固定目录与 PATH/PATHEXT 只读发现通过，未知 profile 回退为 shell，任意命令不可进入启动路径；工作区菜单和空状态能动态显示 OpenCode 等已检测 CLI；
- 历史会话按活动工作区正确刷新，点击后激活或恢复原生 CLI 对话；排除非法 Provider/ID 和不存在目录；隐藏/取消隐藏不改本机历史；Codex/OpenCode 永久删除需确认且已打开会话被拒绝，Claude 不开放删除；
- 系统通知解析/去重/路由/权限处理通过自动化测试：OSC 7501 探测与状态转换、OSC 9/777/BEL、OSC 9;4 忽略、严格 Base64 与文本清洗、snapshot 不重放、`TerminalRegistry.attach` 实时输出转发；关闭设置时不发送；
- Windows release/安装包中 Tab 拖拽分屏、关闭按钮/Alt+F4 隐藏到托盘且终端继续运行、托盘恢复与真正退出后重开恢复真实会话通过，退出不被配置刷写无限阻塞；关闭单个 Tab 后无残留；托盘隐藏期间重复启动只唤醒已有实例；
- Windows 安装包在 aiTerm 或后台 terminal-host 运行时重新安装/卸载通过：交互确认、静默执行、无法关闭时明确中止，不出现 node/node-pty/ConPTY 文件占用错误；
- 无未处理的 `WRITE_BACKPRESSURE`、输出缺口、退出顺序或配置损坏问题；
- 不记录终端正文、环境变量或剪贴板内容。

发布候选必须额外通过：

- Windows 10 x64 签名安装包验收；
- Windows 安装包运行中重装/卸载烟雾：32 位 NSIS 钩子真实进程测试已通过；完整安装包仍需覆盖 UI 运行、仅后台 host 运行、静默安装、取消确认、无法关闭进程五种场景；系统通知在 Windows/macOS 的授权、后台 Tab、关闭开关和快照不重放验证；
- macOS Apple Silicon 签名、公证和启动验收；
- 无系统 Node 依赖，安装包随带 Node 24、terminal-host、node-pty 1.1.0 与 ConPTY 组件，诊断显示版本；
- 4/9 终端性能证据，以及超过 4 个终端后动态新增/关闭的验证记录；
- 关闭单个 Tab 后无残留 shell；关闭窗口、强杀 UI 后 host/PTY 继续运行；无活跃会话且无 UI 时 host 在宽限期退出；
- 真正退出后重启自动恢复上次退出时仍打开的全局布局、活动项和 CLI 绑定，并优先重连 `sessionKey` 对应真实会话（`sessionId` 不变、snapshot 恢复）；已关闭 Tab 不恢复；上次退出无打开 Tab 时保持零终端且不启动 host；host/会话丢失时回退新建。

## 11. 交付物清单

- 源码：`terminal-host`、Rust `terminal-bridge`、Tauri commands/events、React UI、配置和诊断模块；
- 协议：IPC 命令、事件、错误码和快照恢复说明；
- 测试：terminal-host（vitest）、Rust 单元/集成、前端组件/Registry、平台烟雾测试；
- 构建：Windows 10 x64 安装包、macOS Apple Silicon 安装包、node-pty 原生模块构建矩阵及签名记录；
- 证据：`docs/perf/<version>/` 性能记录、平台矩阵、已知问题和回滚说明。

## 12. 首周执行顺序

1. 固定 Tauri、Rust MSRV、Node 24 补丁版本、官方 node-pty 1.1.0 和 lockfile，建立 CI 构建/加载 smoke。
2. 完成 Windows 10 x64 `terminal-host` + node-pty ConPTY + `cmd.exe` 最小原型，验证懒启动、单会话清理与持久 host 存活边界。
3. 完成 macOS Apple Silicon `terminal-host` + node-pty Unix PTY 最小原型。
4. 建立 Rust `terminal-bridge` 帧协议、sidecar 启停/超时/崩溃监管和 Tauri command 空实现。
5. 让两个平台各显示一个可输入、可输出、可关闭的终端。
6. 记录 P0 结果（含 Q-10/Q-11 证据与 Q-12 的 Windows 10 1903+ 代表版本兼容矩阵），定版最低 Windows 基线并锁定 P1 容量、超时和性能参数。

## 13. 未决决策

已确定项按当前决策执行并在截止阶段完成验证/定版；未确定项必须在对应阶段前给出结论：

| 编号 | 决策 | 截止阶段 | 负责人角色 |
|---|---|---|---|
| Q-10 | 已确定：精确锁定官方 node-pty 1.1.0 + Node 24；Linux CI 用 node-gyp 构建；仅阻断时按设计 §20.1 切换指定 beta 或 `@lydell/node-pty` | P0（落地验证） | 后端/构建负责人 |
| Q-11 | 已确定：terminal-host 懒启动；空/缺失快照不启动，已有存活 host 优先连接，未找到才在首次创建会话前拉起并握手；隐藏到托盘与 UI 退出后保持，无客户端且无活跃会话时宽限期自退；P0 校准首终端延迟与 RSS | P0（落地验证，1.10 修订） | 后端负责人 |
| Q-12 | 已确定：Windows 10 x64 最低基线为 1903+；1809 不再作为支持或验收项；P0 在 19045 验证，随包 ConPTY 兼容矩阵作为发布门禁 | P0（已定版） | 发布/平台负责人 |
| Q-13 | 已确定：首期 Claude/Codex/OpenCode；只读发现元数据、安全 ID、激活已有 Tab 或发固定原生 resume 命令；不保存正文 | P2（已实现，待烟雾验收） | 前端/后端负责人 |
| Q-14 | 已确定：隐藏仅写应用偏好；永久删除仅调用 Provider 官方命令、需二次确认、已打开会话先关闭；Claude 不开放 | P2（已实现，待烟雾验收） | 产品/前端负责人 |
| Q-15 | 已确定：系统通知仅消费实时输出的 OSC 7501/9/777/BEL，`systemNotifications` 默认开启，窗口未激活或来源 Tab 不在前台时发送；NSIS 安装/卸载前按安装目录路径关闭 aiTerm 与后台 runtime 进程，静默执行、失败中止 | P2/P3（已实现，待烟雾验收） | 前端/发布负责人 |
| Q-02 | Tauri event 或 Channel 的最终选择 | P0 | 技术负责人 |
| Q-05 | Node 24/Rust MSRV、架构与构建矩阵 | P0 | 技术负责人 |
| Q-07 | 失效保护阈值（初值 5 s） | P0 | 后端负责人 |
| Q-08 | Ubuntu/WebKitGTK 发布基线 | P0/P4 | 发布负责人 |
| Q-01/Q-04/Q-09 | `streamEpoch`、worker_threads 评估、输入调度预算与重试间隔 | P1 | 后端负责人 |
| Q-03 | 已实现：默认自动 GPU、失败/context loss 回退 DOM、设置可强制 DOM；待首要平台烟雾验收 | P2（实现完成，待验收） | 前端负责人 |
| Q-06 | 日志目录是否独立于配置目录 | P3 | 平台负责人 |
| 扩展范围 | Windows ARM64、macOS x64 和 Linux 的首发范围 | P3/P4 | 产品与发布负责人 |
