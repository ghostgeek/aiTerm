# 跨平台本机多终端客户端生产设计文档

状态：生产设计基线  
版本：2.9  
日期：2026-12-28  
参考项目：CC-Panes（Tauri 2 + Rust + xterm.js）  

修订记录：

- 1.1（2026-12-25）：补充 §8.1.1 错误码、§8.4 输出恢复协议、§14.3 性能验收与测量、§20 未决问题；明确 `streamEpoch`/`finalSeq`、终止升级、原子替换与平台矩阵。
- 1.2（2026-12-25）：明确快照分片、退出后 replay 保留与清理条件、kill 幂等响应、输入背压协议、`finalSeq` 丢失边界、Linux WebKitGTK 发布基线验证、降级恢复提示和诊断会话状态来源。
- 1.3（2026-12-25）：将 Windows 10 和 macOS Apple Silicon 设为首要兼容与发布目标，调整平台矩阵、P0 验证、构建顺序和发布验收要求。
- 1.4（2026-12-25）：将 `cmd.exe` 设为 Windows 默认 shell，并同步更新 shell 探测顺序与平台矩阵。
- 1.5（2026-12-25）：核对开发计划并补齐阶段交付/退出条件：关联 Q-01～Q-09、P1 tombstone 与输入背压、P2 可访问性/渲染器、P3 校验和与依赖审计；对齐 §14.3/§15.4/§16.2 的执行与验收口径。
- 1.6（2026-12-25）：采用 Orca 风格的自动 GPU 渲染策略：默认尝试 xterm WebGL addon，可用时启用，能力不足或失效时回退 DOM。
- 1.7（2026-12-25）：终端宿主切换为 Node 24 `terminal-host` sidecar + `node-pty`（参考 Orca 的 Tauri + Node sidecar 架构）；重写 ADR-01/02/03/05、进程与并发模型、PTY 创建/退出清理、Rust↔host 协议、平台/安全/测试/构建与实施计划。
- 1.8（2026-12-25）：关闭 Q-10/Q-11 并确定 Q-12 的 P0 验收门：精确锁定官方 `node-pty` 1.1.0 + Node 24，Linux 在 CI 用 `node-gyp` 构建；`terminal-host` 保持懒启动；Windows 10 1809+ 仅在 1809 + 随包 ConPTY 通过兼容矩阵后保留，否则提高到 1903+。同步平台矩阵、性能测量、烟雾测试、构建矩阵、风险和 P0 退出条件。
- 1.9（2026-12-25）：取消产品级 4 会话上限，4/9 仅作为 P0 验证负载，UI 按协商容量动态增减终端；将 Windows 10 x64 最低基线定版为 1903+，不再要求 1809 兼容验收。同步性能、平台矩阵、测试、风险和阶段退出条件。
- 2.0（2026-12-25）：同步 P2 落地实现：布局树采用稳定叶子平铺 + 绝对几何渲染，保证分屏/拖拽/网格预设不重建 xterm；补充 `TerminalRegistry` 的 512 KB/64 条写队列、3 次恢复降级、`finalSeq` 墓碑与 ACK 聚合；明确自动 GPU 检测、context loss 回退与设置持久化格式。Q-03 标记为“已实现，待首要平台烟雾验收”。
- 2.1（2026-12-25）：布局升级为“面板包含多个 Tab”，新增工作区目录分组、工作区增删改、右键启动普通/Claude/Codex 终端、Tab 拖拽左右/上下分屏；启动默认零终端，历史布局仅作为快照由用户手动恢复；新增 `workspaces.json` 并兼容迁移旧 `layout.json`。
- 2.2（2026-12-25）：右侧改为跨工作区的全局会话区，所有工作区会话同时显示并可混合拖拽；左侧工作区切换只改变新建终端的默认目录，不再隐藏或替换右侧布局；`workspaces.json` 升级到 v2 顶层全局快照，兼容合并 v1 各工作区快照。
- 2.3（2026-12-25）：修复窗口关闭链（补齐 `core:window:allow-destroy`、1.5 s 配置刷写上限后显式 `destroy`、Rust 退出清理 2 s 外层超时）；关闭 Tauri `dragDropEnabled` 以恢复 Windows WebView2 的 HTML5 Tab 拖拽分屏；新增 PATH/PATHEXT 本机 CLI 只读发现与固定目录白名单（Claude、Codex、OpenCode、Gemini、Aider、Qwen、Goose、Crush、Amp、Cursor Agent）。
- 2.4（2026-12-25）：新增左侧工作区下方的 CLI 历史会话管理：按当前工作区目录只读发现 Claude、Codex、OpenCode 原生会话，点击后在右侧终端执行原生 resume 命令继续对话；支持应用内别名、置顶、隐藏和刷新，Codex/OpenCode 可通过官方 CLI 命令永久删除；新增 `conversations.json` 偏好存储与 `TerminalTab.cliConversationId`，明确其与运行期 `sessionId` 分离。
- 2.5（2026-12-25）：固定 CLI 目录加入 Qoder（`qodercn`，兼容官方安装脚本与 npm 安装）；CLI 探测在窗口聚焦/可见时静默刷新；工具栏正常态不再显示 host/Node/node-pty/ConPTY 版本串，仅在 host 异常时提示，版本详情保留在诊断窗口。
- 2.6（2026-12-25）：主窗口关闭改为隐藏到系统托盘且不结束终端，托盘菜单提供显示/退出；引入单实例唤醒，避免托盘隐藏时重复启动并写配置；真正退出后重新启动自动恢复上次打开的全局布局并创建全新 PTY；更新 FR-13/FR-16、ADR-08/15/16、Q-11、关闭链风险与验收项。
- 2.7（2026-12-28）：真正退出后不再回收运行中的终端会话；`terminal-host` 改为跨 UI 生命周期存活的本地持久宿主，经用户级命名管道/Unix domain socket 重连，并按稳定 `sessionKey`（取 `tab.id`）恢复原 PTY 与终端画面。关闭单个 Tab 仍显式终止对应会话；应用退出只刷写配置并断开 IPC。同 `sessionKey` 的重复/并发 `create` 共享一次创建结果，`snapshot` 读取 replay 前先 flush 输出合批，保证重连快照基线 ACK 不被 host 已发送序号钳制。同步调整 FR-07/FR-09/FR-13/FR-16、ADR-02/08/10/15、进程清理、Rust↔host 协议、持久化、安全、测试与阶段退出条件。
- 2.8（2026-12-28）：修复快照回放时 xterm 对历史终端查询（DA、DECRQM、OSC 颜色查询等）重新生成自动应答并写回 PTY，导致 Codex 等 TUI 将转义序列误当作用户输入的问题。首帧 attach 与断流恢复期间关闭输入转发，待 xterm 写回调确认快照解析完成后再恢复；实时输出仍按序排队。同步 §8.4、测试与恢复验收。
- 2.9（2026-12-28）：新增 CLI 系统通知：仅消费实时终端输出中的 OSC 7501、OSC 9、OSC 777 与 BEL，支持授权/回答/完成/出错/显式提醒；新增设置项 `systemNotifications`（默认开启），窗口未激活或来源 Tab 不在前台时调用 Tauri notification 插件，快照回放不触发通知。新增 Windows NSIS 安装/卸载前清理钩子：检测并关闭安装目录内的 aiTerm 与后台 runtime（Node/ConPTY）进程，避免重装时文件被占用。同步 FR-17、Q-15、安全、测试、发布与风险。

## 1. 文档目的

本文定义一个独立桌面端“多终端管理客户端”的生产级设计，覆盖：

- 跨 Windows、macOS、Linux 的本机终端管理；
- 单窗口内同时展示多个终端；
- 终端进程生命周期、输入输出、尺寸同步与资源回收；
- 布局和设置的持久化；
- IPC 协议、性能、可靠性、安全、测试与发布要求。

本文是实现和评审的基线。实现中如需要偏离本文的关键决策，应先补充决策记录，再修改代码。

## 2. 产品边界

### 2.1 目标

- 用户打开应用后，可在左侧工作区中按本地目录分组，在右侧会话区以 Tab 和分屏运行多个本机 shell。
- 左侧工作区只负责保存新建终端使用的目录；切换工作区不切换、不隐藏右侧会话，不同工作区的会话统一显示在右侧全局会话区。
- 每个终端拥有独立 PTY、独立进程树、独立输入输出和尺寸。
- 新终端默认作为当前面板的新 Tab；拖拽 Tab 到面板左右或上下边缘形成对应分屏，也可拖入其他面板合并。
- 同一面板允许混合不同工作区的 Tab，拖拽、拆分和合并都发生在同一个全局布局中。
- 支持工作区新增、编辑、删除和目录选择；工作区右键可启动普通终端，以及固定目录中已检测到的 CLI 终端（Claude、Codex、OpenCode、Gemini、Aider、Qwen、Qoder、Goose、Crush、Amp、Cursor Agent）。
- 左侧工作区下方按当前目录列出 Claude、Codex、OpenCode 历史会话；点击后在右侧新建或激活对应终端，并用原生 CLI 命令恢复该对话；支持别名、置顶、隐藏、搜索、刷新以及 Provider 支持时的官方永久删除。
- 支持分隔条拖拽调整、每个 Tab 内关闭和重启单个终端；首次启动或上次退出时为空快照不打开终端，存在非空上次布局快照时在重新启动后恢复布局并优先重连原终端会话。
- 关闭主窗口/Alt+F4 默认隐藏到系统托盘而不退出，后台运行中的终端继续存活；托盘可显示/聚焦主窗口或真正退出；隐藏期间重复启动只唤醒已有实例。
- 支持设置默认 shell、工作目录、字体、主题、滚动缓冲。
- CLI 需要授权、回答、任务完成、出错或显式提醒时，可按设置调用操作系统通知；通知只来自终端显式输出的通知序列，不推断 CLI 私有输出。
- 跨平台发布，至少覆盖 Windows、macOS 和主流 Linux 桌面。
- 关闭单个 Tab、重启 Tab 或显式结束会话时，明确回收对应 PTY 与子进程；关闭主窗口、隐藏到托盘或真正退出应用时不结束运行中的会话，重新打开后恢复。

### 2.2 非目标（v1）

- 不做操作系统级后台服务、开机自启或登录前运行；`terminal-host` 是仅由 aiTerm 按需拉起、仅服务本机当前用户、没有远程控制面的终端宿主，不注册系统服务，也不在无客户端且无活跃会话时长期驻留。
- 不做跨系统重启、注销或断电的进程恢复；只有同一操作系统会话内仍存活的 PTY 才能通过 `sessionKey` 重连，系统重启后只能恢复布局并新建会话。
- 不做多窗口共享同一批终端。
- 不做远程访问、浏览器访问、移动端访问。
- 不做 SSH、WSL、容器、远程开发机终端。
- 不集成 Claude Code、Codex、OpenCode 等 CLI 的账号、任务编排或自研聊天界面，不读取、复制或存储对话正文；历史会话仅通过本机 CLI 元数据索引和原生 `--resume`/`resume`/`--session` 命令恢复，删除只调用 Provider 官方 CLI 命令。
- 不做项目管理系统、Git 客户端、编辑器、文件树或浏览器面板；工作区只按本地目录分组，不改变终端进程归属。
- 不做命令历史数据库、会话搜索、云同步和遥测。
- 不解析 Claude Code、Codex、OpenCode 等 CLI 的私有输出推断任务状态；系统通知仅响应终端显式转义序列（OSC 7501、OSC 9、OSC 777、BEL），不保存通知正文。
- 不做独立窗口拆分、跨窗口拖拽或远程会话迁移；同一用户会话内，应用退出后由持久 `terminal-host` 保活已打开的终端，重新启动的单个主窗口按 `sessionKey` 重连，跨工作区 Tab 在单窗口全局会话区内允许自由合并和分屏。

### 2.3 明确的约束

- 仅本机：应用不监听 TCP/UDP 网络端口，不提供 HTTP/WebSocket 或远程控制面。
- 生产态 `terminal-host` 与 Rust 桥接层通过用户级本地 IPC 通信：Windows 使用命名管道（`\\.\pipe\aiterm-terminal-host-v1-<user-scope>`），Unix 使用权限受限的 Unix domain socket；stdio 仅保留给独立测试和工具。本地 IPC 不绑定网络地址，不对外暴露。
- 会话跨 UI 进程生命周期但不跨操作系统会话：应用真正退出时只刷写配置并断开本地 IPC，`terminal-host` 与运行中的 PTY 保持存活；重新打开应用后按持久化的 `tab.id` 作为稳定 `sessionKey` 重连并恢复输出尾部。`savedLayout` 仍不保存运行期 `sessionId` 或终端正文。
- 关闭主窗口/Alt+F4 仅隐藏到系统托盘，不结束应用与 PTY；真正退出只通过托盘“退出 aiTerm”或系统退出流程完成，执行有上限的配置刷写后断开 IPC，不向持久 host 发送全量 `shutdown`。单个 Tab 关闭或重启仍显式终止对应会话。
- 工作区、布局快照、设置可以持久化，但实时 PTY、终端输出、sessionId 不持久化；`tab.id` 的稳定性用于在重开应用时定位同名宿主会话，找不到或会话已结束时回退为新建 PTY。
- 单应用实例：重复启动时唤醒已有主窗口（包括隐藏到托盘时），不并发写配置文件。

## 3. 用户流程

- **首次启动**：加载默认设置 → 创建一个无终端的默认工作区（允许不选择目录）→ 显示空状态页且不启动 `terminal-host` → 用户在工具栏、空状态或工作区右键菜单新建终端 → 测量 `cols/rows` → 启动 `terminal-host` 并握手 → 创建第一个 PTY（Q-11）。
- **日常启动**：加载 `settings.json`、`workspaces.json` 与 `conversations.json` → 左侧显示工作区；若 `savedLayout` 非空且会话数不超过上限，立即自动应用该快照并按原面板/Tab/分屏/活动项挂载 `TerminalPane`。每个 Tab 先以 `sessionKey = tab.id` 尝试连接已运行的 `terminal-host` 并 `attach` 原会话；命中则通过 `snapshot` 恢复终端尾部画面与后续事件，未命中才按需拉起 host、创建新 PTY（绑定 CLI 对话的 Tab 继续执行原生 resume）。若快照为空或不存在，右侧保持空布局且不启动 host。
- **历史会话恢复**：左侧选择工作区 → 只读刷新该目录的 Claude/Codex/OpenCode 原生会话 → 点击会话，若已有对应 Tab 则激活，否则在当前工作区目录创建 PTY 并执行原生恢复命令（Claude `--resume`、Codex `resume`、OpenCode `--session`）；应用不保存或展示对话正文。
- **工作区切换**：只更新当前工作区及后续新建终端的默认目录，不改变右侧布局、不隐藏或卸载任何终端；所有工作区会话在同一全局会话区中同时存在。
- **恢复布局与会话**：自动恢复或旧配置迁移载入时，对所有工作区的面板、Tab、标题、profile、shell、cwd 与 `cliConversationId` 按快照克隆，`sessionId` 仍一律丢弃，`tab.id` 保持不变并作为 `sessionKey`。对每个 Tab 优先重连 host 中 `sessionKey` 匹配且仍活跃的会话并恢复 replay 画面；只有会话不存在、已退出或 host 已失效时才创建全新 PTY。快照超过当前会话上限或非法时保留快照并提示，不创建半截布局。
- **关闭窗口（不退出）**：点击主窗口关闭按钮、`Alt+F4` 或任务栏关闭 → Rust `CloseRequested` 阻止默认关闭并隐藏主窗口到系统托盘 → 前端尽力刷写配置 → `terminal-host` 与所有 PTY 继续运行；托盘左键/双击或菜单“显示 aiTerm”恢复并聚焦主窗口。
- **真正退出**：托盘菜单“退出 aiTerm”或系统退出流程 → 前端在 1.5 秒上限内刷写 settings/workspaces/conversations → 调用 `app_quit` → Rust `app.exit(0)` → `ExitRequested` 在 2 秒上限内调用 `TerminalBridge::detach()` 关闭 IPC 连接并退出 UI 进程；持久 host 与运行中的 PTY 不终止。前端无响应由 Rust 2 秒 watchdog 兜底退出。若没有活跃会话，host 在无客户端宽限期后自行退出。
- **重新打开**：UI 真正退出后再次启动，Rust 先尝试连接同用户级 IPC endpoint 上存活的 host；连接成功后沿用其会话表，按日常启动流程重连匹配的 `sessionKey` 并恢复真实会话。不存在存活 host 时再按布局新建 PTY；新 host 启动失败仍走既有重试/降级提示。隐藏到托盘时再次启动仍由单实例插件唤醒并显示已有主窗口。

## 4. 需求

### 4.1 功能需求

| 编号 | 需求 |
|---|---|
| FR-01 | 创建终端：按工作区目录或默认启动目录创建 PTY；普通终端启动默认 shell，CLI 终端在默认 shell 中执行固定目录白名单对应的启动命令。 |
| FR-02 | 全局同时展示：所有工作区的会话统一位于右侧全局会话区；多个面板和多个 Tab 保持挂载并接收输出；仅非活动 Tab 使用 `display: none` 隐藏，不销毁会话。 |
| FR-03 | 输入输出：支持键盘输入、粘贴、文本选择、复制和滚动缓冲。 |
| FR-04 | Tab 与拖拽布局：新会话默认作为当前面板的新 Tab；拖拽 Tab 到目标面板左右/上下边缘形成左右/上下分屏，拖到面板中间合并为 Tab；不提供工具栏分屏或网格预设按钮。 |
| FR-05 | 尺寸同步：容器尺寸变化后把新的 `cols/rows` 同步给 PTY。 |
| FR-06 | 退出处理：终端退出后保留面板并显示退出状态，支持重启或关闭。 |
| FR-07 | 关闭与回收：关闭单个 Tab、重启 Tab 或显式结束会话时，清理对应 PTY 与进程树；关闭主窗口默认只隐藏到系统托盘，不结束 host/PTY；真正退出只刷写配置并断开 IPC，运行中的 host/PTY 保持存活供下次启动重连，退出链必须有上限且不得被配置刷写阻塞。 |
| FR-08 | 设置：默认 shell、启动目录、字体、字号、主题、滚动缓冲、渲染器模式。 |
| FR-09 | 持久化：保存工作区、唯一全局布局快照（即退出时的当前打开布局）、稳定 Tab ID、Tab 的工作区来源、标题、profile、shell、cwd、可空 `cliConversationId`；启动时自动恢复非空快照；不保存运行期 PTY `sessionId` 与终端输出，重连时以 `tab.id` 作为 `sessionKey`。 |
| FR-10 | 错误反馈：shell 不存在、目录无效、PTY 创建失败、写入失败可被用户看见。 |
| FR-11 | 诊断：导出应用版本、平台信息、会话状态和最近错误，不包含终端正文。 |
| FR-12 | 工作区：左侧支持新增、编辑、删除和目录选择；右键菜单可新建普通终端和已提供/已检测到的 CLI 终端、编辑和删除；左侧切换只改变新建终端默认目录，不筛选右侧会话。 |
| FR-13 | 启动与恢复：首次启动或快照为空时不创建终端，也不启动 host；存在非空上次布局快照时自动恢复布局，并对每个 Tab 先按 `sessionKey` 重连持久 host 中仍活跃的原 PTY 并恢复 replay 画面，未命中时再创建新 PTY；CLI 绑定在新建会话时执行原生 resume；快照超限/异常时保留快照并提示，不恢复半截布局。 |
| FR-14 | 本机 CLI 发现：应用启动和右键打开菜单时按固定目录白名单只读扫描 PATH/PATHEXT（Unix 检查可执行位），返回命令名与路径但不执行任何程序；未安装且非默认提供的 CLI 不显示新建入口。 |
| FR-15 | CLI 历史会话：左侧按当前工作区目录显示 Claude、Codex、OpenCode 历史会话，支持搜索、别名、置顶、隐藏、手动/聚焦/退出后刷新；点击会话恢复或激活原生 CLI 对话；默认隐藏只影响应用索引，永久删除仅在 Provider 提供官方删除命令时开放并需二次确认。 |
| FR-16 | 窗口、托盘与单实例：关闭主窗口/Alt+F4 仅隐藏到系统托盘且终端继续运行；托盘可显示/聚焦主窗口或真正退出，真正退出后重开恢复原会话；托盘隐藏期间重复启动只唤醒已有窗口，不启动第二实例。 |
| FR-17 | 系统通知：设置开启且窗口未激活或来源 Tab 不在前台时，CLI 授权/回答/完成/出错、OSC 9/777 显式通知或 BEL 响铃可调用操作系统通知；通知文本清洗/截断，按通知键和会话去重，快照回放与历史输出不触发通知。 |

### 4.2 非功能需求

| 编号 | 要求 |
|---|---|
| NFR-01 | 首要平台：Windows 10 1903+ x64、macOS 12+ Apple Silicon（arm64）。扩展平台：Windows ARM64、macOS x64（Rosetta）、Ubuntu 22.04+ 及兼容 WebKitGTK 4.1 的 Linux 桌面。 |
| NFR-02 | 容量：默认最多 16 个活跃会话，可配置至 64；上限跨全部工作区共享；不设产品级 4 会话上限，4 与 9 个同屏终端仅作为验证与性能负载。 |
| NFR-03 | 延迟：本地键入到发送 IPC 的 p95 不超过 50 ms；常规输出批处理引入不超过 16 ms 延迟。 |
| NFR-04 | 稳定性：持续输出、反复改变窗口大小、反复开关终端后内存有界（含 terminal-host 与 Node 运行时），UI 不冻结。 |
| NFR-05 | 可靠性：关闭单个 Tab 后不遗留对应 shell 子进程；关闭窗口隐藏到托盘或真正退出 UI 不终止运行中的终端；重新打开按 `sessionKey` 重连原 PTY；无活跃会话且无 UI 连接时 host 自行退出；配置损坏时可恢复默认值或备份。 |
| NFR-06 | 安全：无网络监听；CSP 收紧；日志默认不记录终端输入输出和环境变量。 |
| NFR-07 | 可维护性：终端宿主（terminal-host）与 Tauri UI 解耦，核心逻辑可脱离桌面壳单测。 |
| NFR-08 | 可访问性：键盘可完成工作区菜单、聚焦、新建/关闭 Tab、复制粘贴；拖拽提供等价停靠操作，`Esc` 或无效落点取消拖拽，焦点状态可见。 |
| NFR-09 | 发布优先级：先完成 Windows 10 x64 和 macOS Apple Silicon 安装包、签名与启动验收，再扩展 Windows ARM64、macOS x64 和 Linux；Linux 提供校验和。 |

### 4.3 性能参数初值

以下参数是生产基线，需在 P0 性能验证后校准：

| 参数 | 默认值 |
|---|---|
| 输出合批 | 常规 16 KB / 16 ms；最近 100 ms 内有输入时 16 KB / 2～4 ms |
| 输出流控 | 高水位 256 KB，低水位 32 KB，失效保护 5 s |
| 单会话 replay 缓冲 | 1 MB |
| 默认 xterm scrollback | 5,000 行，可配置上限 50,000 行 |
| 单次数据上限 | 输入命令 1 MB（前端按 16～64 KB 分片）；单条输出/快照分片事件 64 KB |
| `cols/rows` 合法范围 | 1～1,000 |

## 5. 关键技术决策

| 编号 | 决策 | 理由 |
|---|---|---|
| ADR-01 | Tauri 2 + Rust 主进程 + Node sidecar（terminal-host）+ React/TypeScript 前端 | 保留 Tauri 的安装包与内存优势；终端能力复用最成熟的 node-pty；Node 只承载终端宿主，不承载 UI。 |
| ADR-02 | 跨 UI 生命周期存活的 Node `terminal-host` 本地宿主，经用户级本地 IPC 重连 | 解决“真正退出后重新打开仍是假恢复布局”的问题；Rust 首次按需拉起 host，UI 退出时只 detach 而不杀 host；host 只服务当前用户、无网络监听，无客户端且无活跃会话时自行退出，不属于系统服务或开机自启。 |
| ADR-03 | 使用 `node-pty`（Node 24 + TypeScript） | Windows ConPTY（含随包 `conpty.dll` + `OpenConsole.exe` 组件）与 Unix PTY 最成熟实现，经 VS Code 等海量生产验证；内置 `pause()/resume()` 供 ACK 流控使用。 |
| ADR-04 | 使用 `@xterm/xterm` 作为终端模拟器 | 成熟、支持 ANSI/VT、输入法、选择、搜索和可选 WebGL；不自研 VT 引擎。 |
| ADR-05 | 输出经 terminal-host 合批 → Rust 桥接 → Tauri IPC 事件 | 不引入本地网络端口；seq/replay/流控在 terminal-host 内完成，Rust 只做有序转发；必要时可替换为 Tauri Channel。 |
| ADR-06 | 单一全局“面板含 Tab”树，面板/Tab ID 与 sessionId 分离 | 所有工作区共享同一右侧布局；Tab 通过 `workspaceId` 记录来源而不隔离显示；拖拽只改变面板归属，同层稳定挂载保证 xterm 不重建。 |
| ADR-07 | 配置使用 JSON 文件，不引入 SQLite | 当前只需要保存设置、工作区与布局快照，JSON 足够且便于迁移和诊断。 |
| ADR-08 | 按 `savedLayout` + 稳定 `sessionKey` 恢复布局并优先重连真实会话，空快照零终端 | 非空快照重建面板/Tab/分屏后，先按 `tab.id` 查找并 attach 原 PTY、通过 snapshot 恢复尾部画面；找不到或已退出才创建新 PTY。空/缺失快照保持零终端且不启动 host；不持久化 `sessionId` 或输出正文。 |
| ADR-09 | 默认自动尝试 WebGL，失败时回退 DOM | 使用 xterm WebGL addon 提升可用 GPU 平台上的渲染性能；WebGL2 不可用、软件/远程渲染、addon 加载失败或上下文丢失时继续使用 DOM。 |
| ADR-10 | Rust ↔ terminal-host 使用本地 IPC + 长度前缀 MessagePack | Windows 用命名管道、Unix 用私有 Unix domain socket；不监听 TCP/UDP。二进制安全，避免 ANSI 转义在 JSON 中膨胀；请求可关联、帧有序并具备背压。stdio 仅保留独立测试/工具路径。 |
| ADR-11 | 会话状态与输出管线归 terminal-host 所有 | node-pty 事件与 replay/流控同进程处理，减少拷贝与跨进程往返；Rust 专注壳、配置、安全与监管。 |
| ADR-12 | 工作区仅决定新建终端目录，右侧始终展示跨工作区全局会话区 | 符合“所有工作区会话都显示在右侧”的产品要求；切换只改变当前目录上下文，不替换布局，不重建或隐藏其他工作区会话。 |
| ADR-13 | 固定 CLI 目录白名单 + PATH/PATHEXT 只读发现 | 动态支持本机已安装 CLI，同时避免持久化任意命令或执行扫描到的未知程序；前端只传有长度和字符集限制的目录 ID/命令名。 |
| ADR-14 | Windows 主窗口显式设置 `dragDropEnabled: false` | Tauri 默认文件拖放处理器会替换 WebView2 的 HTML5 drag/drop 事件；关闭后 Tab 拖拽分屏才能使用前端 `draggable`/`onDrop`。 |
| ADR-15 | 窗口关闭默认隐藏到托盘；真正退出采用托盘事件 + 有界刷写 + watchdog + host detach | 关闭主窗口不结束终端；托盘退出先由前端在 1.5 s 内刷写配置，Rust 2 s watchdog 兜底；`ExitRequested` 调用 `TerminalBridge::detach()` 关闭 IPC 后退出 UI，不发送全量 `shutdown`，从而让下次启动可恢复真实会话；不再依赖前端 `destroy()` 和关闭链窗口权限。 |
| ADR-16 | 单实例插件（`tauri-plugin-single-instance` 2.5.5） | 重复启动把参数转发给首个实例并唤醒/聚焦主窗口（含托盘隐藏状态），避免多实例并写 `workspaces.json`；插件需先于其他插件注册。 |
| ADR-17 | Tab 使用稳定 `sessionKey`，host 维护 `sessionKey ↔ sessionId` 映射 | 运行期 `sessionId` 仍不持久化；重开应用时以持久化的 `tab.id` 找回原会话，重启 Tab 时先 kill 并解除旧映射再创建新会话，避免把“恢复窗口”误当成“恢复终端”。 |

## 6. 总体架构

### 6.1 进程与组件

```text
Tauri 主进程（Rust）
├─ Tauri shell：commands / events / ConfigService / DiagnosticsService
├─ terminal-bridge：本地 IPC 发现/重连 / 协议校验 / 请求路由 / host 启动与故障恢复 / 事件映射
├─ terminal-host（Node 24 持久本地宿主，node-pty）
│  └─ sessionKey ↔ sessionId 映射
└─ shell processes #1..#N（各自 PTY 与子进程树，不随 UI 退出终止）

WebView：React app / stores / PaneTree / SplitView / TerminalPane / TerminalRegistry / terminalService
Tauri notification 插件（Rust capability 仅授予权限检查、申请与发送）
```

Tauri 主进程是 UI 生命周期内唯一的控制面；`terminal-host` 是独立于 UI 生命周期运行的终端宿主，由首个需要终端的 Rust 桥接层按需拉起，后续 UI 进程通过同一用户级 endpoint 重连。WebView 只负责 UI 和 xterm 渲染，不持有 PTY。

### 6.2 数据流

```text
输入：xterm onData → terminalService.write → Tauri command → Rust 校验/路由 → sidecar IPC
     → terminal-host 输入调度 → node-pty.write → PTY → shell
输出：shell → PTY → node-pty onData → terminal-host（UTF-8 / seq / replay / 合批 / 流控）
     → sidecar IPC → Rust 事件映射 → terminal://output → TerminalRegistry → xterm.write
     → terminal_ack_output → Rust → sidecar ACK
通知：terminal://output 实时输出（不包含 snapshot 回放）→ TerminalRegistry.onLiveOutput
     → CliAttentionMonitor（OSC 7501 / 9 / 777 / BEL）→ cliNotificationService
     → Tauri notification → 操作系统通知
```

### 6.3 进程与并发模型

终端相关职责拆成两层，各自只做擅长的事：

| 组件 | 进程/运行时 | 职责 |
|---|---|---|
| Tauri 主进程（Rust） | 主进程 | 窗口/WebView、CSP、commands/events、配置与诊断、参数校验、终端宿主启动/重连/故障恢复、协议桥接 |
| terminal-host | Node 24 本地宿主（每个用户会话一个，首次创建会话前按需启动，Q-11） | 会话表、`sessionKey` 映射、状态机、node-pty 创建/写入/尺寸/终止、输出管线（seq/replay/合批/ACK 流控/snapshot/tombstone）、输入调度、跨 UI 重连 |
| shell processes | PTY 子进程树 | 用户 shell 及其后代 |

约束：

- `terminal-host` 是 Node 单事件循环模型，不自建每会话线程；node-pty 通过 libuv/原生句柄完成阻塞 I/O。
- 事件循环内禁止同步文件 I/O、长循环、同步 IPC；snapshot 生成、大 replay 拷贝等必须分片并通过 `setImmediate` 让出。
- `pty.pause()` 可以暂停单个高输出会话；kill、进程退出或应用退出前必须先 `pty.resume()`/销毁 PTY，不能让其停在暂停态。
- host 内异常（`uncaughtException`/`unhandledRejection`/回调异常）必须捕获并转为会话 Failed 或 host fatal；host 异常退出时 PTY 关闭会终止对应 shell，Rust 在本地 IPC 断开后将本进程已知活跃会话标记失败并发退出事件；下一次启动仍可创建新 host。
- Rust 桥接层必须持续、异步地读取本地 IPC 帧，不得在读取循环中做同步重活或持锁等待；写 IPC 的待发送队列与单帧均有界。
- 持久 host 将 output/exit/writeReady 事件广播给当前已连接的 UI 进程，RPC 响应只回请求连接；无连接期间仍保留 replay ring 与序列号，重连后通过 snapshot 补齐，不依赖历史连接存活。
- 同一会话的 `terminal://output` 与 `terminal://exit` 必须经同一有序发送路径发出，或用退出屏障等待最后一条输出发送完成，保证 exit 不会先于其 `finalSeq` 对应的输出到达前端。

## 7. 后端与终端宿主设计

### 7.1 模块结构

```text
terminal-host/
  src/index.ts / ipc.ts / manager.ts / session.ts / pty.ts
  src/output/{decode.ts, batch.ts, replay.ts, flow.ts, snapshot.ts}
  src/platform/{windows.ts, unix.ts}
  test/
src-tauri/src/
  commands/terminal.rs / bridge.rs / sidecar.rs / events.rs / config.rs / diagnostics.rs / main.rs
```

`terminal-host` 不依赖 Tauri，可通过真实 node-pty + 测试 shell 独立测试；Rust `terminal-bridge` 负责参数边界校验、sidecar 生命周期与监管、把 host 消息映射为前端协议。配置读写与布局校验留在 Rust `ConfigService`，终端会话状态归 `terminal-host` 所有。

### 7.2 SessionManager（terminal-host）

`terminal-host` 的 `SessionManager`（TypeScript）维护：

```text
sessions: Map<SessionId, Session>
sessionKeys: Map<SessionKey, SessionId>
requestDedupe: Map<RequestId, CreateResult>
maxSessions: number
```

对外能力（经 Rust 桥接层暴露为 §8.1 的 `terminal_*` 命令）：

- `create(request) -> CreateSessionResponse`
- `attach(sessionKey) -> CreateSessionResponse`
- `write(sessionId, data)`
- `resize(sessionId, cols, rows)`
- `ackOutput(sessionId, endSeq)`
- `snapshot(sessionId, afterSeq)`
- `kill(sessionId)`
- `list()`
- `shutdownAll()`（仅显式清理/测试使用；UI 正常退出不调用）

实现要求：

- 创建请求携带 `requestId`，同一 `requestId` 在 30 秒内重复提交时返回同一结果，避免 IPC 重试创建重复 shell；去重表固定容量（如 256 条）并按时间清理，命中的会话已不在注册表时删除条目并按新请求处理。
- 请求可携带稳定 `sessionKey`（前端固定使用 `tab.id`）。`attach(sessionKey)` 只匹配仍为 `Starting/Running` 的活动会话；命中时返回原 `sessionId/streamEpoch/cols/rows/shell/cwd` 且 `reused=true`。同一 `sessionKey` 的重复或并发 `create` 共享一次创建结果并返回现有活动会话，仅一个调用得到 `reused=false`，不得创建第二个 PTY；`kill`、自然退出、重启或 tombstone 会解除该映射，此后同键 `create` 才能生成新会话。
- 达到 `maxSessions` 时返回 `MAX_SESSIONS`，不自动杀掉其他会话。
- 会话 ID 使用 UUID，不复用。
- 会话从活跃表移除后，晚到的 write/resize 返回 `SESSION_NOT_FOUND`，不得创建幽灵资源。已退出会话的 replay 与 finalSeq 元数据进入有界 tombstone，按 §7.8/§8.4 的确认和 TTL 规则清理；snapshot 可在保留期内读取 tombstone。
- `list()` 返回 `sessionId/sessionKey/state/pid/cols/rows/createdAt/exitedAt`，供重连诊断与恢复；`sessionKey` 可为空（仅旧测试/工具未传时）。
- 持久模式中无 UI 连接时，输出仍按会话 replay/流控规则保留；未确认字节超过高水位会暂停该 PTY，重连后的 snapshot 会立即 ACK 当前尾部并恢复读取。
- Rust 桥接层在转发前校验 `cols/rows` 范围、`data` 字节上限（≤1 MB）与帧长；会话级存在性、去重、容量与状态以 host 为准。

### 7.3 会话状态机

```text
Starting ──成功──> Running ──进程退出──> Exited
   │                 │
   └──失败──> Failed  └──kill──> Killing ──> Exited
```

- `Starting`：node-pty 创建 PTY、绑定事件并初始化会话中。
- `Running`：shell 可读写。
- `Killing`：已发起终止，等待 `onExit` 确认。
- `Exited`：记录退出码/信号/终止来源。
- `Failed`：spawn 失败、node-pty 异常或 host 侧会话异常。

终端自然退出后保留 Tab 和元数据，前端显示退出状态和“重启/关闭”动作。重启会创建新的 `sessionId`，不复用旧会话。

- 重启复用同一 Tab 和 xterm 实例：前端执行 `term.reset()` 并清空队列/ACK 状态，再以新的 `sessionId` 重新绑定；不重建 `TerminalPane`。
- 重启使用 Tab 上保存的 `cwd` 与 `shell`，不查询 shell 当前目录（PTY 无法跨平台可靠获取）；保存值失效时按 §7.4 回落到默认值并在 Tab 内提示。
- `terminal-host` 异常退出时，Rust 把当前 UI 已知的全部活跃会话标记为失败并以 `terminal://exit { reason: "failed", message: "HOST_EXITED" }` 通知前端；会话表与去重表随旧 host 一起丢弃。下一次 `terminal_attach`/`terminal_create` 重新连接或拉起 host；已被杀死的会话不再声称恢复成功，前端按布局回退到新 PTY（CLI 绑定则重新执行原生 resume）。

### 7.4 PTY 创建

创建流程（Rust → terminal-host → node-pty）：

1. Rust 解析并合并设置（shell、参数、cwd、环境变量），向 host 发送 `create { requestId, sessionKey?, shell, cwd, cols, rows }`；`sessionKey` 为当前稳定 `tab.id`，省略字段使用默认值。
2. host 校验 cwd 存在且为目录（否则 `CWD_NOT_FOUND`）与 shell 可执行文件（否则 `SHELL_NOT_FOUND`）；两者均按 §8.1.1 返回，由 UI 决定是否回落。
3. 校验 `cols/rows` 在 1～1,000，设置 `TERM=xterm-256color`、`COLORTERM=truecolor` 等环境变量。
4. 调用 `node-pty.spawn(program, args, options)`：`cols`/`rows`/`cwd`/`env` 显式传入，`encoding: 'utf8'`、`handleFlowControl: false`（XOFF/XON 由 ACK 流控接管）、`useConpty: true`（显式开启，不依赖平台自动探测阈值）、`useConptyDll: true`（优先使用随包 ConPTY 组件）、`conptyInheritCursor: false`。
5. host 绑定 `onData`/`onExit`，初始化会话状态、序号、replay 与输入调度；任一失败则销毁 PTY、删除会话并返回错误。
6. 平台守卫：持久模式下 host 必须跨 UI 退出存活，因此不能把 host 绑定到 UI 生命周期的 `KILL_ON_JOB_CLOSE` Job Object；单会话终止仍由 node-pty/ConPTY 与 PTY 挂断语义负责，host 显式 `shutdown` 时必须先回收全部会话。Unix 由 node-pty 为每个 shell 创建独立会话与控制终端，host 记录 `pid/pgid` 供清理使用。stdio 兼容模式可继续使用测试用 Job Object。
7. 任一步失败则杀子进程、关闭 PTY 并回滚；不得残留句柄或僵尸进程。
8. host 返回 `sessionId`、`streamEpoch`、`cols`、`rows`、`shell`、`cwd` 与 `reused`；命中已有 `sessionKey` 时 `reused=true`，不启动新 PTY。Rust 记录桥接映射并返回前端。

默认 shell 策略：用户设置优先；未设置或设置值失效时按平台顺序回落。Windows 的产品默认值为 `cmd.exe`。

| 平台 | 顺序 |
|---|---|
| Windows | 用户设置 → `cmd.exe` → `powershell.exe` → `pwsh.exe` |
| macOS | 用户设置 → 用户 `$SHELL` → `/bin/zsh` → `/bin/bash` |
| Linux | 用户设置 → 用户 `$SHELL` → `/bin/bash` → `/bin/sh` |

shell 参数通过配置提供，Rust 以参数数组传给 host，host 原样传给 `node-pty.spawn`，不拼接 shell 命令行字符串。为避免依赖自动探测或回退到 winpty，`useConpty: true` 失败时返回 `PTY_CREATE_FAILED` 并沿错误提示处理，不做 winpty 回退。

### 7.5 输出管线

#### 7.5.1 解码

- 使用 node-pty 默认的 `encoding: 'utf8'`：Unix 由 `tty.ReadStream.setEncoding('utf8')`、Windows 由 ConPTY 输出 socket `setEncoding('utf8')` 走 Node `StringDecoder` 完成跨 chunk 增量 UTF-8 解码；terminal-host 不再二次解码。
- 非法字节由解码器替换为 U+FFFD；host 仅限频记录计数，不因单次坏字节中断会话。
- 除非法编码处理外，不改写 ANSI/VT 序列；TUI 应用依赖原始控制序列。
- 字节计数统一使用 `Buffer.byteLength(data, 'utf8')`，与前端 `bytes`、流控水位口径一致。
- node-pty 在 Windows 不支持覆盖 `encoding` 选项（设置会告警），保持默认；P0 必须在 Windows 10 x64 与 macOS Apple Silicon 上用跨 chunk 的中文/emoji 用例验证拆分正确，不通过则阻塞发布并在 node-pty 层修复或升级。

#### 7.5.2 序号与 replay

- 每个会话有独立的输出流和单调递增序号，起始为 1。
- 每个解码后的 chunk 立即写入有界 replay ring，并分配 `seq`。
- replay ring 按字节上限淘汰最旧数据，默认 1 MB。
- 每个输出事件携带 `firstSeq`、`endSeq`、`data`、`bytes`，单条事件最多 64 KB。快照按 §8.4 分片，单片同样不超过 64 KB。
- 前端发现序号缺口、队列溢出或 epoch 变化时，按 §8.4 的输出恢复协议调用 `terminal_get_snapshot` 重建。
- replay ring 仅用于恢复尾部输出，不保证重建完整滚屏历史；淘汰导致快照不完整时按 §8.4 以“降级恢复”处理并计数。

#### 7.5.3 合批

- 相邻 chunk 按顺序拼接，不改变字节语义。
- 常规模式达到 16 KB 或 16 ms 即发送。
- 最近 100 ms 内存在用户输入时，时间阈值降到 2～4 ms，降低键入回显延迟。
- 单条事件不超过 64 KB。
- 合批在 terminal-host 事件循环中用定时器实现，不得因单会话高频输出阻塞其他会话；必要时让出事件循环。

#### 7.5.4 流控

- terminal-host 记录每个会话“已发送但未被前端确认”的字节数（ACK 经 Rust 转发）。
- 前端把数据写入 xterm 后，批量发送 `terminal_ack_output`；ACK 以 `term.write` 回调驱动为主，50 ms 或 32 KB 定时器仅作兜底。
- 窗口最小化或失焦时 WebView 会节流定时器；`visibilitychange` 恢复可见与 `pagehide` 前必须立即 flush 已确认进度，后台节流本身不视为 ACK 丢失。
- 未确认字节超过 256 KB 时，调用 `pty.pause()` 暂停该会话读取。
- 跌破 32 KB 时调用 `pty.resume()` 恢复读取。
- ACK 丢失时启用 5 秒失效保护：`pty.resume()` 放行一个 chunk 后若仍高水位则重新 `pty.pause()` 并告警；失效保护按会话独立计时，避免终端永久静默。
- kill、进程退出或应用退出前必须先 `pty.resume()`/销毁 PTY，不能让其停在暂停态。

该机制只暂停高输出会话本身，不阻塞其他终端、terminal-host 事件循环和 UI 线程。

### 7.6 输入写入

- 前端按 `sessionId` 维护输入队列，保证键盘、粘贴和重试后的顺序。
- 粘贴大数据在前端按 16～64 KB 分片，逐片提交，不阻塞 UI。
- Rust 校验分片上限（≤1 MB）与帧长后转发 host；terminal-host 按会话顺序调用 `pty.write(data)`。node-pty 自身对 Unix 异步写队列（EAGAIN 退避）串行化，但不提供写完成回调。
- terminal-host 为每会话维护输入调度预算（默认在途 256 KB、每 4 ms 补充）；预算耗尽时先不调用 `pty.write`，并向 Rust/前端返回 `WRITE_BACKPRESSURE` 与建议的 `retryAfterMs`，避免 node-pty 内部队列无界增长。预算恢复时可发 `terminal://write-ready` 提前解除等待。
- 输入数据不得丢弃；前端保留尚未确认接收的有序数据，同一分片只有收到成功响应后才从待发送队列移除，禁止自动重发已确认分片。
- 写入失败、会话已退出、队列关闭分别映射为明确错误码；调度预算与分片上限在 P1 压力测试后锁定（Q-09）。

### 7.7 尺寸调整

- 前端 `ResizeObserver` 监听终端宿主元素，`fit()` 后得到 `cols/rows`。
- 仅在 `cols/rows` 变化时经 Rust 转发 host；拖拽期间做 40～60 ms 节流，结束时再强制同步一次。
- Rust 与 terminal-host 双重校验范围（1～1,000），host 调用 `pty.resize(cols, rows)`；会话已退出则返回 `SESSION_EXITED`。
- 窗口跨 DPI 显示器、主题或字体变化后，前端重新测量并同步。

### 7.8 退出与清理

#### 单终端关闭

1. 前端将 Tab 标记为 closing，停止发送输入。
2. 调用 `terminal_kill(sessionId)`，Rust 转发 host。
3. host 停止该会话输入调度、调用 `pty.resume()`（若被流控暂停）并开始终止：
   - Unix：`pty.kill('SIGTERM')` 并向 shell 进程组发 `SIGTERM`；关闭 PTY master 触发控制终端挂断。
   - Windows：调用 `pty.kill()`（无参；node-pty 在 Windows 不支持 signal，传参会抛错）。node-pty 会关闭 ConPTY/输入管道并终止 PseudoConsole；ConPTY 关闭向控制台进程发送关闭事件（非 DLL 路径还会枚举控制台进程列表逐个终止）。
4. 单会话预算 3 秒（Unix）：超时后 `pty.kill('SIGKILL')` 并向进程组发 `SIGKILL`；Windows 为即时终止，对脱离控制台的孙进程由 P0 验证覆盖情况，不足时由 Rust 提供按 pid 树终止的辅助（不得用全局 TerminateJobObject 影响其他会话）。记录 `kill_escalated`。
5. `onExit` 到达后，host 以 `finalSeq` 对齐输出并经统一有序发送路径发出 `terminal://exit`；会话句柄、PTY 和调度资源释放，replay 与 finalSeq 元数据转入 tombstone，供退出后 ACK/snapshot 使用。收到 `finalSeq` ACK 或 tombstone TTL 到期后释放 replay。
6. 前端销毁 xterm 实例并移除/折叠布局节点。

关闭操作必须幂等。重复 kill 对已退出或不存在的会话返回成功，并返回 `{ state: "alreadyExited" }`；对处于 `Killing` 的会话返回 `{ state: "killing" }`，不重复发信号或重复关闭 PTY。write/resize 对不存在的会话仍返回 `SESSION_NOT_FOUND`。

#### 应用退出

- 在 Tauri `RunEvent::ExitRequested` 中，非强制退出先 `prevent_exit` 并通知前端在 1.5 秒内刷写配置（Rust 2 秒 watchdog 兜底）；前端调用 `app_quit` 或 watchdog 强制退出后，Rust 在 2 秒外层上限内调用 `TerminalBridge::detach()`，关闭本地 IPC 连接并让 UI 进程退出。
- UI 退出不向 `terminal-host` 发送全量 `shutdown`、不 kill 任何运行中的 PTY。host 保留会话表、`sessionKey` 映射、replay ring 与输出序号，等待下一次 UI 进程连接；无连接期间输出仍受每会话 1 MB replay 与 256 KB ACK 高水位约束，重连快照会恢复基线并解除暂停。
- `terminal-host` 在“无 UI 连接且无活跃会话”持续一个短宽限期（建议 10 秒）后自行清理 tombstone 并退出；单个 UI 连接存在时不因空布局退出。显式 `shutdown` 命令仅用于诊断/测试/系统清理：host 先对所有会话执行 SIGTERM/`pty.kill()` 与 `pty.resume()`，再关闭 PTY 并退出，总预算 2 秒。
- 真正退出期间只刷写配置，避免布局或设置在退出时丢失；前端刷写最多等待 1.5 秒，Rust 2 秒 watchdog 保证即使前端无响应也会继续退出。关闭主窗口/Alt+F4 仅隐藏到托盘，不触发退出或 detach。

#### 崩溃残留

- UI 崩溃/强杀：UI 进程的 IPC 连接断开不会结束持久 host 与 PTY；下次启动优先连接同一 endpoint 并按 `sessionKey` 恢复真实会话。若 UI 短时间内反复崩溃，host 仍只保留每个 `sessionKey` 一个活跃会话，不因重复 attach 创建重复 PTY。
- host 崩溃/强杀：node-pty/ConPTY 随 host 句柄关闭而销毁 PTY，shell 获得挂断/控制台关闭通知；Unix 还需关闭 PTY master 并向记录的进程组发送 `SIGTERM`，3 秒后 `SIGKILL`，Windows 依赖 ConPTY/控制台关闭语义并覆盖多级后代测试。崩溃的 host 无法恢复原 PTY，下一次启动创建新 host 并回退到新会话。
- 陈旧 endpoint：Rust 连接失败时清理/替换陈旧 Unix socket（或忽略不存在的命名管道），随后按退避拉起新 host；若 endpoint 存在但握手超时，标记 `HOST_TIMEOUT` 并要求手动重试，避免静默杀掉可能仍承载其他会话的持久 host。
- UI 正常退出与 host 自身空闲退出的组合必须覆盖：有会话时 UI 退出后 host 存活；无会话且无 UI 时 host 在宽限期后退出；UI 重开时旧 host 不在则按布局新建会话。
- Unix 交互式 shell 开启 job control 后，前台管道位于独立进程组，仅 `killpg(shell_pgid)` 无法覆盖全部后代；因此必须保证关闭 PTY master 触发控制终端挂断，并在强杀阶段按进程组/会话枚举后代进程（Linux 可辅以 `PR_SET_PDEATHSIG`，macOS 无对应机制，依赖 PTY 挂断）。`bash -c 'sleep 300 | cat'` 这类多级管道作为专项冒烟用例。
- 需在平台烟雾测试中验证“关闭单 Tab”“真正退出 UI 后重开”“强杀 UI”“强杀 host”“无会话且无 UI 时 host 自行退出”五条路径。

## 8. IPC 协议

### 8.1 命令

所有命令使用 camelCase JSON 字段；错误返回统一结构：

`{ "code": "SHELL_NOT_FOUND", "message": "Configured shell does not exist", "retryable": false, "details": {} }`

`retryable=true` 表示原样重试有意义（如暂时资源不足）；`false` 表示需刷新状态或修改设置。完整错误码见 §8.1.1。

命令由 Rust 桥接层校验参数边界（`cols/rows`、`data` ≤ 1 MB、帧长）后经 sidecar IPC 转发 `terminal-host`；会话存在性、去重与状态由 host 判定。

#### `terminal_create`

```json
{"requestId":"uuid","sessionKey":"tab-uuid","cwd":"/home/user/project","shell":{"program":"/bin/zsh","args":["-l"]},"cols":100,"rows":28}
```

响应：`{"sessionId":"uuid","streamEpoch":1,"cols":100,"rows":28,"shell":"/bin/zsh","cwd":"/home/user/project","reused":false}`。

`shell` 和 `cwd` 可省略；省略时使用设置中的默认值。`sessionKey` 建议必填并由前端使用稳定 `tab.id`；同一 `sessionKey` 已有活跃会话时返回原会话且 `reused=true`，不创建第二个 PTY。重启 Tab 时先 `terminal_kill` 解除旧映射，再以同一 `sessionKey` 发起 `create` 并得到新 `sessionId`。

#### 其他命令

| 命令 | 请求 | 说明 |
|---|---|---|
| `terminal_attach` | `{ sessionKey }` | 按稳定 `sessionKey` 查找仍活跃的 host 会话；命中返回与 `terminal_create` 同结构的 `reused=true` 结果，未命中返回 `SESSION_NOT_FOUND`（Rust command 可映射为 `null`，由前端回退创建）。 |
| `terminal_write` | `{ sessionId, data }` | `data` 为要写入 PTY 的文本。 |
| `terminal_resize` | `{ sessionId, cols, rows }` | 同步 PTY 尺寸。 |
| `terminal_kill` | `{ sessionId }` | 幂等终止会话。 |
| `terminal_ack_output` | `{ sessionId, endSeq }` | 确认已处理到的输出序号。 |
| `terminal_get_snapshot` | `{ sessionId, afterSeq?, snapshotId?, chunkIndex? }` | 分片获取连续 replay；`afterSeq` 已被淘汰时返回 `SNAPSHOT_UNAVAILABLE`（详见 §8.4）。 |
| `terminal_list` | `{}` | 返回 terminal-host 活跃会话与 tombstone 元数据（含 `sessionKey`），用于诊断和重连；host 不可用时返回 `HOST_UNAVAILABLE`。 |

#### 8.1.1 错误码

| 错误码 | 触发场景 | retryable | 前端处理 |
|---|---|---|---|
| `SHELL_NOT_FOUND` | 配置或探测的 shell 不存在/不可执行 | 否 | 引导修改设置 |
| `CWD_NOT_FOUND` | cwd 不存在或不是目录 | 否 | 回落主目录并提示 |
| `PTY_CREATE_FAILED` | node-pty/ConPTY 创建 PTY 或启动 shell 失败 | 否 | Tab 内显示原因并允许重试 |
| `MAX_SESSIONS` | 活跃会话达到 `maxSessions` | 是 | 提示关闭闲置终端后重试 |
| `INVALID_ARGUMENT` | cols/rows 越界、data 超限、参数非法 | 否 | 修正后重试，属前端缺陷需修复 |
| `SESSION_NOT_FOUND` | write/resize 的 sessionId 不存在/墓碑过期，或 `terminal_attach` 的 sessionKey 无活跃会话 | 否 | attach 时回退新建 PTY；其他命令刷新会话状态，清理陈旧 Tab |
| `SESSION_EXITED` | 会话已退出仍收到 write/resize | 否 | 切换为退出态 |
| `SESSION_KILLING` | 会话处于 Killing，拒绝 write/resize | 否 | 等待 `terminal://exit` |
| `WRITE_FAILED` | terminal-host / node-pty 写入 PTY 失败 | 否 | 记录日志并在 Tab 内提示 |
| `WRITE_BACKPRESSURE` | terminal-host 输入调度预算耗尽，分片尚未被接收 | 是 | 保留该分片及后续输入，按 `retryAfterMs` 稍后续传；收到 write-ready 可提前续传 |
| `SNAPSHOT_UNAVAILABLE` | `afterSeq` 之前的数据已被 replay 淘汰 | 是 | 以 `afterSeq=null` 重试一次 |
| `HOST_UNAVAILABLE` | terminal-host 未启动、正在重启或已崩溃 | 是 | 显示“终端服务不可用”，按退避提示重试 |
| `HOST_TIMEOUT` | sidecar 握手或请求超时（如 create 10 s） | 是 | 允许重试；连续超时引导查看诊断 |
| `INTERNAL` | 未分类内部错误 | 是（至多一次） | 记录诊断并提示 |

### 8.2 事件

前端在创建第一个终端之前注册全局监听器，由 `TerminalRegistry` 按 `sessionId` 分发。

#### `terminal://output`

```json
{
  "sessionId": "uuid",
  "streamEpoch": 1,
  "firstSeq": 12,
  "endSeq": 18,
  "bytes": 4096,
  "data": "..."
}
```

同一会话内按 `seq` 严格递增；不同会话之间不承诺全局顺序。

`streamEpoch` 在同一个 `sessionId` 生命周期内固定为 `1`，仅作为协议兼容位；v1 不因快照恢复变化。前端收到与当前值不同的事件时必须忽略并按状态刷新处理，不能直接写入 xterm。

#### `terminal://exit`

```json
{
  "sessionId": "uuid",
  "streamEpoch": 1,
  "finalSeq": 18,
  "exitCode": 0,
  "signal": null,
  "reason": "exited",
  "message": null
}
```

`reason` 取值：`exited`、`killed`、`failed`。`finalSeq` 是退出前已提交到该会话有序发送队列的最后序号；无输出时为 0。terminal-host 必须先将该队列中覆盖至 `finalSeq` 的事件交给 IPC，再发 exit。前端在 `lastAckedSeq < finalSeq` 时暂存退出态，先将输出写入 xterm 再显示退出信息。正常退出和温和终止应尽力排空 PTY；强杀升级或应用总退出期限到达时，尚未从 PTY 读取或提交到发送队列的数据允许丢失，序号只覆盖已提交数据，不虚构缺失序号。`reason: failed` 同样可能在更早边界结束，前端按已知序号尽力显示。

对已退出会话，terminal-host 保留 replay tombstone，至少直到 `finalSeq` 被 ACK 且短暂宽限期结束；若未收到 ACK，则在固定 TTL 到期后清理。建议 TTL 为 60 秒，内存仍受会话数和每会话 1 MB replay 上限约束。窗口退出时可跳过 tombstone 等待并立即结束进程。

#### `terminal://write-ready`

```json
{
  "sessionId": "uuid",
  "streamEpoch": 1,
  "retryAfterMs": 0
}
```

该事件表示 terminal-host 该会话的输入调度预算恢复。前端收到后只恢复发送尚未收到成功响应的分片；已经成功响应的分片不得重发。事件可以早于 `retryAfterMs` 到期发送，但不保证一定发送，前端仍必须保留定时重试路径。

### 8.3 创建阶段竞态

创建或重连命令开始后，输出事件可能早于命令 Promise 返回。处理方式：

1. 前端监听器始终先注册。
2. `TerminalRegistry` 收到未知 `sessionId` 的 output 或 exit 时，先放入有界 pre-attach 缓冲（默认 256 KB / 32 条；exit 只保留最后一条）。
3. 新 Tab 先用 `terminal_attach { sessionKey: tab.id }` 尝试恢复原会话；返回 `SESSION_NOT_FOUND`（Rust 暴露为 `null`）才调用 `terminal_create`，并携带同一 `sessionKey`。创建/重连返回后绑定 `tab.sessionId`，按到达顺序排空缓冲；若缓冲溢出或 exit 已到达，先按 §8.4 完成快照恢复再应用退出态。
4. `attach` 或 `create` 返回 `reused=true` 时，前端不得重复执行 profile/CLI 启动命令，而是先以 `afterSeq=null` 拉取快照恢复画面，再继续接收实时输出。
5. 任何序号缺口都按 §8.4 的恢复协议处理。

### 8.4 输出恢复协议

触发条件：`seq` 不连续、写队列/恢复缓冲溢出、`streamEpoch` 不符、pre-attach 缓冲溢出、应用重开命中 `terminal_attach`，或显式调用 `terminal_get_snapshot`。

前端每个会话维护 `streaming` / `recovering` 两态，恢复流程：

1. 进入 `recovering`：暂停向 xterm 写入；后续到达的 output 进入有界 `recoveryBuffer`（按 `seq` 去重），不丢弃已确认写入的数据。重连恢复时先进入该状态再排空 pre-attach 缓冲。
2. 调用 `terminal_get_snapshot { sessionId, afterSeq }`；缺口恢复时 `afterSeq` 为当前最后已写序号，重连新 xterm 时一律从 `null` 拉取整个 replay 尾部。
3. terminal-host 返回快照描述（经 Rust 转发）`{ snapshotId, sessionId, streamEpoch, firstSeq, endSeq, totalBytes, chunkCount }`，并由后续读取返回 `{ snapshotId, chunkIndex, chunkCount, firstSeq, endSeq, bytes, data }`。每个 chunk 不超过 64 KB；chunkIndex 从 0 连续递增，所有分片拼接后覆盖描述中的连续序号区间。快照期间新输出仍进入 `recoveryBuffer`。若总数据不超过 64 KB，可在描述响应中直接带单片数据。
   - `afterSeq` 仍在 ring 内：快照覆盖 `afterSeq+1..endSeq`；
   - `afterSeq` 已被淘汰：返回 `SNAPSHOT_UNAVAILABLE`，`details.firstSeq` 给出当前最早序号；前端改传 `afterSeq=null` 重试一次，快照覆盖当前整个 ring。
4. 前端收到快照后执行：关闭输入转发（避免 xterm 对快照中的历史终端查询重新生成 DA/DECRQM/OSC 等自动应答并写回 PTY）→ `term.reset()` → 丢弃 `recoveryBuffer` 中 `endSeq` 及之前的项 → 写入快照 → 等待 xterm 写回调确认解析完成 → 恢复输入转发 → 按序排空其余缓冲。
5. 快照写入完成后以快照 `endSeq` 作为新的 `lastAckedSeq` 基线，立即发送 `terminal_ack_output`；ACK 不得晚于快照生效，否则 terminal-host 会因未确认而继续暂停读取。
6. 回到 `streaming`。恢复期间到达的 `exit` 先暂存，待输出排空到 `finalSeq` 后再应用退出态。

`terminal-host` 在读取 replay 生成快照前先 flush 当前输出合批队列，确保快照 `endSeq` 不超前于已发送序号；因此重连首帧快照的基线 ACK 不会被 host 的 `lastSentSeq` 钳制，后续实时输出可继续按序确认和解除流控暂停。

降级规则：

- replay ring 只保存尾部（默认 1 MB），快照无法保证重建完整滚屏历史；以当前画面尽量一致为目标，记录 `snapshot_degraded` 计数并在诊断中可见。发生降级时 Tab 内显示非阻塞提示“输出已恢复，部分历史不可用”。
- 连续 3 次恢复失败或 `recoveryBuffer` 再次溢出时，停止自动重试，将终端显示为“画面需重建”，保留会话与退出状态，由用户选择重启或关闭。

### 8.5 Rust ↔ terminal-host 协议

- 传输：生产桥接使用用户级本地 IPC：Windows 命名管道 `\\.\pipe\aiterm-terminal-host-v1-<user-scope>`，Unix 用户私有目录下的 Unix domain socket（文件权限 0600）。不监听 TCP/UDP，不提供 HTTP 服务；stdio 模式仅保留给 `smoke`、单测和旧调试工具。host 的 stderr 由 Rust 重定向到应用日志文件，不依赖随 UI 存活的管道。
- 帧格式：`[u32 BE payloadLength][MessagePack payload]`，单帧上限 2 MB（覆盖 1 MB 输入分片与元数据）；长度越界、解码失败或协议版本不符立即断开并按 `HOST_UNAVAILABLE` 处理。使用 MessagePack 避免 ANSI ESC 在 JSON 中 6 倍转义。
- 握手：Rust 发送 `init { protocolVersion: 1, maxSessions, logLevel }`；host 返回 `ready { protocolVersion, hostVersion, nodeVersion, nodePtyVersion, conptyVersion, platform, maxSessions, pid }`。5 秒内未完成握手视为 `HOST_TIMEOUT`。重连已有 host 也必须重新握手，以确认协议兼容。
- 请求/响应：每个连接使用独立帧解码器，请求带自增 `id`，响应只回请求连接；事件无 `id` 并广播给当前所有已连接 UI。Rust→host：`init`、`create`、`attach`、`write`、`resize`、`ackOutput`、`snapshot`、`kill`、`list`、`shutdown`；host→Rust：`ready`、`output`、`exit`、`writeReady`、`error`、`listResult`、`shutdownOk`。消息类型与字段统一 camelCase，语义与 §8.1/§8.2 同构。
- 顺序：host 单事件循环生成帧，同一连接按写出顺序接收；同一会话的 `output` 按 `seq` 严格递增，`exit` 必须排在 `finalSeq` 对应 `output` 之后；Rust 按连接读取顺序映射为 Tauri 事件。跨连接重连时旧连接可能短暂仍在关闭中，旧连接上的事件不再影响新 UI。
- 背压：host 写每个 socket 时遵循 Node 流背压；高输出且客户端读取缓慢时保留 replay、暂停对应会话 PTY，不阻塞事件循环。Rust 必须持续读取本地 IPC；Rust→host 待写队列上限 1 MB，超限或写入阻塞时对前端返回 `WRITE_BACKPRESSURE`。
- 生命周期：Rust 只在发现不到可握手 host 时按需拉起新 host，发现已有 host 时优先重连；host 不自行重启。UI 退出时 Rust 只 `detach`，不杀 host；host 异常退出时 Rust 为当前 UI 已知活跃会话发出 `exit { reason: "failed", message: "HOST_EXITED" }`，释放桥接状态，并在下一次 `attach/create` 时按退避重连或重启；连续 2 次快速失败后需用户手动重试。无客户端且无活跃会话时 host 在宽限期后自行退出。
- 安全：Node 运行时与 `terminal-host` 路径由应用安装目录解析，不读取用户配置；endpoint 名由应用固定前缀、协议版本与当前用户路径摘要组成，不使用用户输入；Unix socket 置于用户私有目录并设为 0600，Windows 命名管道沿用当前用户创建者 ACL 并避免全局可写。host 校验版本、帧长、参数范围；不得记录终端正文；除本地 IPC 连接外不继承多余 fd。旧连接关闭后立即从广播集合移除，防止向陈旧 UI 进程泄漏输出。

## 9. 前端设计

### 9.1 组件树

```text
App
├─ AppToolbar：NewTerminalButton / HostStatus / Settings / Diagnostics
├─ WorkspaceSidebar：工作区列表 / 新建按钮 / 右键菜单 / WorkspaceConversations
├─ SessionHostLayer：唯一右侧全局会话区
│  └─ SessionArea
│     ├─ PaneFrame × N：Tab 条 / 每个 Tab 自带重启与关闭按钮 / 工作区来源标记 / 几何占位
│     ├─ TerminalPane × 全部 Tab：稳定平铺层，不随面板归属迁移父节点
│     ├─ Splitter × N：调整面板比例
│     └─ DockOverlay：拖拽 Tab 的左右/上下/中间落点反馈
└─ WorkspaceDialog / ConfirmDelete / SettingsDialog / DiagnosticsDialog
```

### 9.2 状态划分

| 状态 | 位置 | 是否持久化 | 说明 |
|---|---|---|---|
| 工作区集合、名称、目录、当前工作区、全局布局快照 | `workspaces` / `savedLayout` + `workspaces.json` v2 | 是 | 工作区 CRUD 与目录选择；启动时对非空且不超上限的 `savedLayout` 自动应用，超限/异常时保留快照并提示。 |
| 全局运行时布局、活动面板、活动 Tab、面板比例 | `layout` / `layoutRef` | 否，作为快照内容回写 `workspaces.json` | 唯一全局布局；新建、拖拽、关闭、重命名等操作后更新快照；非空快照启动时克隆为初始运行布局，空/缺失快照为空。 |
| 字体、主题、默认 shell、默认 cwd、滚动缓冲 | `settings` + `settings.json` | 是 | 设置变更后实时应用到终端。 |
| 系统通知开关 | `settings.systemNotifications` + `settings.json` | 是 | 默认开启；关闭后不再申请权限或发送通知。 |
| 工作区目录健康状态 | React state + ref | 否 | 初始化、保存工作区、创建终端时通过 Rust `validate_directory` 校验。 |
| 历史会话索引、加载/错误状态 | React state + Rust command | 否 | 每次按活动工作区目录刷新；不保存对话正文；请求序号防止切换工作区时旧响应覆盖。 |
| 会话别名、置顶、隐藏、最近打开时间 | `conversations` + `conversations.json` v1 | 是 | 只保存 `provider/externalId/alias/pinned/hidden/lastOpenedAt`，不存消息内容。 |
| 会话状态、退出码、运行中的 PTY | `TerminalPane` / `TerminalRegistry` | 否 | 只存元数据；不存输出正文，不持久化 sessionId；`sessionKey` 由持久化的 `tab.id` 派生。 |
| xterm 实例、写入队列、ACK 状态 | `TerminalRegistry` | 否 | 独立的非 React 单例注册表。 |
| terminal-host 状态 | React state | 否 | 由 Rust 事件驱动；启动空状态不拉起 host。 |

### 9.3 布局与工作区模型

```ts
type CliProfileId =
  | "claude"
  | "codex"
  | "opencode"
  | "gemini"
  | "aider"
  | "qwen"
  | "qoder"
  | "goose"
  | "crush"
  | "amp"
  | "cursor-agent";

type TerminalProfile = "shell" | CliProfileId;
type DockZone = "left" | "right" | "top" | "bottom" | "center";

interface TerminalTab {
  id: string;
  title: string;
  sessionId: string | null;
  cliConversationId: string | null;
  cwd: string | null;
  shell: { program: string; args: string[] } | null;
  profile: TerminalProfile;
  workspaceId: string | null;
  titleCustom?: boolean;
}

interface PaneLeaf {
  type: "leaf";
  id: string;
  activeTabId: string | null;
  tabs: TerminalTab[];
}

interface PaneSplit {
  type: "split";
  id: string;
  direction: "horizontal" | "vertical";
  sizes: number[];
  children: PaneNode[];
}

interface LayoutDocument {
  version: 2;
  activePaneId: string | null;
  root: PaneNode | null;
}

interface Workspace {
  id: string;
  name: string;
  directory: string | null;
  createdAt: string;
  updatedAt: string;
}

interface WorkspacesDocument {
  version: 2;
  activeWorkspaceId: string | null;
  workspaces: Workspace[];
  savedLayout: LayoutDocument | null;
}

interface ConversationPreference {
  provider: "claude" | "codex" | "opencode";
  externalId: string;
  alias: string;
  pinned: boolean;
  hidden: boolean;
  lastOpenedAt: string | null;
}

interface ConversationsDocument {
  version: 1;
  conversations: ConversationPreference[];
}
```

约束：

- `direction: "horizontal"` 表示左右分屏，`"vertical"` 表示上下分屏；拖拽 Tab 到 `left/right` 生成水平分割，到 `top/bottom` 生成垂直分割，到 `center` 合并为 Tab。
- `sizes` 使用归一化百分比，加载时钳制到合法范围；分隔条拖拽按约 50 ms 节流更新，结束时强制 `fit()`。
- 面板 `id` 与 Tab `id` 均稳定；拖拽 Tab 只改变归属面板/在数组中的位置，不改变 `tab.id`。`tab.id` 同时作为 host 的稳定 `sessionKey`；`sessionId` 仅运行时存在，`cliConversationId` 是原生 CLI 对话恢复标识，只能来自受信会话发现结果并通过安全字符校验。
- 全局布局最多 64 个 Tab、16 个面板、树深不超过 8；无空面板、无空分割节点；移除 Tab 后空面板自动折叠，根为空时 `root: null` 显示空状态。
- 默认会话上限为 16，可配置至 64，并由所有工作区共享；本地校验与 terminal-host `MAX_SESSIONS` 双重约束。
- 所有工作区的会话都在唯一全局布局中显示；`TerminalTab.workspaceId` 仅记录来源，不用于筛选、分层或隐藏。
- 点击左侧工作区只更新 `activeWorkspaceId` 和后续新建终端的默认目录，不改变全局布局；同一面板允许混合不同工作区的 Tab。
- 编辑工作区名称只更新来源显示，编辑目录只影响后续新终端和后续恢复，不改变已有 Tab 的 cwd，也不重启会话。
- 删除工作区默认不关闭终端，也不删除磁盘目录；原会话保持运行并将 `workspaceId` 置空，显示为“未分组”。
- `workspaces.json` v1 迁移时将各工作区 `savedLayout` 中的 Tab 合并为一个全局 Tab 面板，重映射 Tab ID，并写入各自 `workspaceId`；无法匹配现有工作区的来源统一置空。
- 启动时若 `savedLayout` 非空且会话数不超过上限，自动克隆为全局运行时布局并挂载 TerminalPane；每个 Tab 先以 `tab.id` 调用 `terminal_attach` 重连仍存活的 host 会话（命中后用 snapshot 恢复画面），未命中才调用 `terminal_create` 并以同一 `tab.id` 作为 `sessionKey` 创建新 PTY。空/缺失快照保持零终端且不启动 host，超限/异常快照不半恢复。
- `title` 来源优先级：用户手动重命名 > CLI profile 名称 > 普通 shell 的 OSC 0/2 序列 > `终端 N`；OSC 更新节流（≥500 ms）。
- `profile` 的运行时类型可以是字符串，但解析持久化布局时必须再次校验固定目录；未知或伪造 profile 一律回退为 `shell`，不得把配置中的文本直接拼入启动命令。
- 持久化布局中的 `cliConversationId` 必须匹配 `[A-Za-z0-9][A-Za-z0-9._-]{0,127}`，否则加载为空；恢复布局或重启绑定会话的 Tab 时仍使用原生 resume 命令而不是普通启动命令。
- 固定 CLI 目录为：`claude`、`codex`、`opencode`、`gemini`、`aider`、`qwen`、`qoder`、`goose`、`crush`、`amp`、`cursor-agent`；对应启动命令只由目录映射生成 `${command}\r`。Qoder 使用官方命令 `qodercn`，同时兼容官方安装脚本和 npm 全局安装后的 PATH 入口。`claude`、`codex` 始终提供入口以保持既有能力，其余仅在本机检测成功后显示。命令在 PTY 创建并 attach 输出后发送，CLI 未安装时保留 shell 并显示 shell 输出。
- Rust `discover_cli_tools` 只接受最多 32 个命令名，每个长度不超过 64，且必须以 ASCII 字母/数字开头，仅允许字母、数字、`-`、`_`、`.`；扫描 PATH（Windows 按 PATHEXT 优先匹配 `.COM/.EXE/.BAT/.CMD` 等，Unix 检查文件可执行位），不执行命令。探测在应用启动、工作区菜单打开以及窗口重新聚焦/可见时刷新；检测结果只用于入口展示，不持久化任意命令或绝对路径。

### 9.4 面板、Tab 与拖拽渲染

- Tauri 主窗口配置必须保留 `dragDropEnabled: false`。Tauri 2 默认开启的 WebView2 文件拖放处理器会替换 HTML5 drag/drop 事件，导致 Tab 的 `draggable`、`onDragOver` 与 `onDrop` 不触发；关闭该配置后，Tab 拖拽继续完全由前端 HTML5 DragEvent 和布局树处理。
- 每个面板由 `PaneLeaf` 渲染 Tab 条和几何占位；所有 Tab 的 `TerminalPane` 在同一全局 `SessionArea` 的稳定平铺层中按 `tab.id` 挂载，位置由所属面板几何计算，禁止把 `TerminalPane` 嵌套到会随拖拽变化的 `PaneLeaf` 子树中。
- 仅非活动 Tab 使用 `display: none` 隐藏，不条件卸载；切回时执行 `fit()` 并同步 PTY 尺寸。工作区切换不改变任何 Tab 的可见性。
- Tab 拖拽只传输 `tabId`；落点按目标面板最近边缘距离小于 25% 判定 `left/right/top/bottom`，否则为 `center`。同面板单 Tab 拖到自身边缘、同面板中心落点均忽略；`Esc`、拖出画布或无效落点取消。
- 拖拽只更新全局布局快照与几何；源面板被拖空时折叠，目标面板拆分或追加 Tab。关闭最后一个 Tab 后全局会话区回到空状态，不强制保留终端。
- 每个 Tab 自带“重启/关闭”按钮，按钮位于该 Tab 的标题与状态点之后，不再由面板头部对当前活动 Tab 统一操作；点击按钮必须阻止 `mousedown`/`click` 冒泡并禁用自身拖拽，避免误触发 Tab 激活或拖拽。关闭 Tab 时由 App 使用运行期 `tab.sessionId` 显式 kill，随后移除布局节点；通用组件 unmount 不得无条件 kill 会话。
- 每个面板最小可用尺寸为 280 × 120 px；窗口空间不足时扩宽/增高工作区并出现滚动，而不是把 PTY 压成不可用尺寸。
- 工作区右键菜单打开时刷新本机 CLI 检测，动态列出普通终端、始终提供的 Claude/Codex 与已检测到的其他 CLI；空状态页使用同一可见工具列表。非空上次布局在启动时自动恢复，不再提供手动“恢复上次布局”按钮；删除只移除配置，不关闭已有会话，也不删除磁盘目录。

### 9.5 xterm 生命周期

每个 Tab 的 `TerminalPane` 持有一个 `Terminal` 实例：

```text
mount：创建 Terminal + FitAddon → 挂载 DOM → 测量 cols/rows
      → 以 tab.id 作为 sessionKey 先 terminal_attach（命中则 snapshot 恢复，不重发 CLI 命令）
      → 未命中才 terminal_create(sessionKey) 并 attach 输出
      → 注册输入/selection/focus 事件 → 新建会话按 profile 写入白名单命令
hide：隐藏 DOM 或窗口隐藏到托盘，不销毁 Terminal/PTY；切回/恢复窗口后 fit + resize
unmount：只销毁 xterm、addon 和事件监听并 detach registry，不直接 kill host 会话；关闭 Tab 由 App 显式 terminal_kill，真正退出应用由 Rust 断开 IPC 并保留 host
```

重启（同一 Tab 复用实例）：停止旧会话输入 → `terminal_kill(sessionId)` 并解除 host 的 `sessionKey` 映射 → `term.reset()` → 清空 `writeQueue`/ACK 状态 → 以同一 `sessionKey` 调用 `terminal_create` 并以新 `sessionId` 重新绑定，不重建 `TerminalPane`；profile 终端重启后重新执行对应固定命令。React StrictMode 的重复 mount/cleanup 不得杀死已 attach 的宿主会话。

初始化配置至少包含：

- `fontFamily`、`fontSize`、`lineHeight`、`letterSpacing`
- `theme`、`cursorStyle`、`cursorBlink`
- `scrollback`
- `allowProposedApi: false`（除非明确依赖并锁定版本）
- `macOptionIsMeta` 等平台输入选项
- `screenReaderMode`（对应 NFR-08，按设置开启；焦点环样式须可见）

### 9.6 渲染器策略

- 默认渲染模式为“自动 GPU”：终端创建后优先尝试加载 xterm 的 `@xterm/addon-webgl`。
- WebGL2 可用、不是软件渲染且没有已知上下文风险时启用 WebGL；条件不满足时使用 xterm DOM renderer。
- Windows WebView2 和 macOS WKWebView 的首要平台均按自动 GPU 模式验收；检测 WebGL2 不可用、软件/远程渲染器和重大性能风险。
- 监听 WebGL context loss；发生丢失时卸载 WebGL addon，切回 DOM renderer，不中断会话，并在诊断中记录原因。当前会话不反复创建已失效的 WebGL context；经过明确恢复边界或用户重新启用 GPU 设置后才再次尝试。
- 设置提供“自动 GPU / 强制 DOM”，默认选择“自动 GPU”；不提供强制 WebGL。
- WebGL 与 DOM 切换后重新测量单元格尺寸、执行 fit 并同步 PTY 尺寸。

### 9.7 输出写入与 ACK

`TerminalRegistry` 对每个会话维护：

```text
Terminal
state: streaming | recovering
writeQueue: 有界 [{ firstSeq, endSeq, data, bytes }]，上限 512 KB / 64 条
recoveryBuffer: 有界，上限同 writeQueue
lastQueuedSeq
lastAckedSeq
pendingBytes
```

处理顺序：

1. 收到 `terminal://output`，检查 `streamEpoch` 与 `seq` 连续性（`firstSeq == lastQueuedSeq + 1`）。
2. 连续则入队；缺口、溢出或 epoch 不符时进入 §8.4 恢复流程，暂停写入 xterm。
3. 逐批调用 `term.write(data, callback)`。
4. callback 完成后更新 `lastAckedSeq` 与 `pendingBytes`。
5. ACK 以回调路径优先，50 ms / 32 KB 定时器兜底；`visibilitychange` 恢复可见与 `pagehide` 前立即 flush。
6. 队列超过 512 KB / 64 条时不再入队，转入 §8.4 恢复，避免无界内存增长；恢复连续失败 3 次后显示降级提示并按可用尾部继续，避免终端永久停留恢复态。
7. `exit` 按 §8.2 的 `finalSeq` 对齐后再切换退出态；退出元数据在注册表保留 30 s TTL 墓碑供诊断查询。
8. `pre-attach` 由注册表自己维护，默认 256 KB / 32 条；全局只注册一次 output/exit 监听。

### 9.8 输入、复制粘贴和 IME

- 键盘输入通过 `term.onData` 获取；输入队列按会话串行发送。
- 粘贴调用 xterm 的 paste 能力，保留 bracketed paste 等应用模式；不要直接手拼 `\n`。
- 复制读取当前 selection；无选区时不要把 Ctrl+C 当复制拦截。
- 焦点位于任一终端时，只有显式配置的组合键才由应用处理；普通按键交给终端。
- Windows WebView2 和 macOS WKWebView 都必须验证中文 IME 组合输入、候选框定位和提交。
- 应用失焦或窗口最小化后恢复时，重新 fit 并同步尺寸。

### 9.9 错误和退出 UX

- spawn 失败：在 Tab 内展示错误原因和“重试 / 修改设置”按钮，不弹全局崩溃框。
- 进程退出：显示退出码/信号，提供“重启 / 关闭”；保留最后画面和滚动内容。
- 输入或 resize 失败：记录一次日志并显示非阻塞提示；按 §8.1.1 的 `retryable` 决定展示“重试”还是“修改设置/刷新状态”，`SESSION_NOT_FOUND` 触发状态刷新。
- `HOST_UNAVAILABLE` / `HOST_TIMEOUT`：Tab 内显示“终端服务不可用”并提供“重试”，同时提示 Rust 正在拉起/重启 terminal-host；host 自动重启最多一次，仍失败则引导查看诊断。
- 窗口关闭：Rust 在 `WindowEvent::CloseRequested` 中默认 `prevent_close + hide`，并发出 `app://window-hidden` 让前端后台刷写配置；隐藏期间不销毁 Terminal/PTY。只有托盘“退出 aiTerm”或系统退出才进入真正退出流程，不再需要 `core:window:allow-destroy`。
- 真正退出：托盘菜单“退出 aiTerm”发出 `app://quit-requested`，前端在 1.5 秒内刷写配置后调用 `app_quit`；Rust 2 秒 watchdog 兜底 `app.exit(0)`，随后 `ExitRequested` 以 2 秒上限执行 `TerminalBridge::detach()` 关闭本地 IPC，保留运行中的 host/PTY；下次启动按 `sessionKey` 重连真实会话。
- 工具栏正常态不显示 `host running`、Node、node-pty 或 ConPTY 版本详情；仅在 host 异常、自动恢复达到上限等需要用户处理时显示提示与重试入口。完整版本信息只保留在“诊断”窗口，避免把运行细节暴露在常驻工具栏。

### 9.10 CLI 历史会话

- 首期 Provider 固定为 `claude`、`codex`、`opencode`；其他已发现 CLI 暂不提供历史会话入口，避免依赖未稳定的私有存储格式。
- Rust `list_cli_sessions(workspace_directory)` 只接受有效目录并以规范化路径精确匹配当前工作区（Windows 大小写不敏感），返回 `provider/externalId/title/cwd/updatedAtMs`；不返回消息正文。
  - Claude：只读 `CLAUDE_CONFIG_DIR` 或 `~/.claude/projects/<encoded-cwd>` 顶层 `.jsonl`，从 JSONL 头部/尾部的 `cwd`、`sessionId`、`type=ai-title`/`aiTitle` 提取元数据，更新时间取文件 mtime；限制读取字节数。
  - Codex：只读 `CODEX_HOME` 或 `~/.codex`，用 `session_index.jsonl` 的 `thread_name` 与 `sessions/**/rollout-*.jsonl` 首行 `session_meta` 关联；过滤 `thread_source` 非 `user` 的子会话。
  - OpenCode：仅在本机发现 `opencode` 时运行固定参数 `opencode session list --max-count 200 --format json`，解析数组或 `data/sessions` 包装，过滤 `parentID` 子会话；命令失败只跳过 OpenCode，不影响 Claude/Codex。
- `TerminalTab.cliConversationId` 保存恢复标识，与运行期 PTY `sessionId` 严格分离。点击历史会话时：
  1. 若全局布局已有 `profile + cliConversationId` 匹配的 Tab，则激活所在面板/Tab；
  2. 否则在当前工作区目录创建新 PTY，按 Provider 映射发送固定安全命令：Claude `claude --resume <id>`、Codex `codex resume <id>`、OpenCode `opencode --session <id>`；
  3. 会话标题、别名和消息内容不得拼入 shell 命令，ID 必须先通过安全字符校验。
- 刷新时机：工作区切换、活动目录变更、手动刷新、窗口重新获得焦点、CLI 终端退出后延迟刷新；前端以递增请求序号丢弃过期的目录响应。
- 偏好只写入 `conversations.json`：`alias`、`pinned`、`hidden`、`lastOpenedAt`。置顶优先，其次按 `updatedAtMs` 倒序。隐藏只从默认列表移除索引，不触碰本机历史。
- 永久删除是独立且需二次确认的动作：Codex 调用 `codex delete --force <uuid>`，OpenCode 调用 `opencode session delete <id>`；Claude 未提供官方删除命令，因此禁用永久删除，并返回明确的 `UNSUPPORTED` 错误。已打开的会话必须先关闭终端才能删除。
- Windows 上发现到的 `.cmd`/`.bat`/`.ps1` 通过 `powershell.exe -NoLogo -NoProfile -NonInteractive -Command` 运行，所有路径和参数由代码固定生成并做 PowerShell 单引号转义；创建子进程时启用 `CREATE_NO_WINDOW`，不经过用户可变命令字符串。
- 该功能不引入聊天消息存储、自研对话气泡、账号集成或跨 Provider 合并；恢复后由原生 CLI 接管全部交互。

### 9.11 CLI 系统通知

- 设置项 `systemNotifications` 默认 `true`；设置对话框提供“系统通知”复选框。关闭后不调用权限接口或通知接口。
- 仅在 `TerminalRegistry` 实时 `drain()` 输出时调用 `onLiveOutput`；快照回放、恢复快照和 `writeln` 状态提示不进入通知解析器，避免重连时重复提醒历史任务。快照开始时重置解析器，防止半截 OSC 污染后续实时流。
- 支持以下显式终端序列（BEL 或 ST `ESC \` 终止）：
  - OSC 7501：`?` 为能力探测，仅在会话存在且运行中时用相同终止符回复 `ESC ] 7501 ; ? ...`；报告字段为 `state=idle|working|done|blocked|error|clear`，可选 `id`、`kind`（`permission`/`question`/`auth` 等安全短标识）、`progress=0..100`、`app`、Base64 UTF-8 的 `title`/`msg`。`id` 支持点分层级，最多 64 条 LRU；`clear` 清理对应子树，空 `id` 清理全部。
  - OSC 9：显式消息通知；忽略 `OSC 9;4;...` 进度序列。
  - OSC 777：`notify;title;body` 或仅消息体。
  - BEL：终端响铃，映射为“需要关注”。
  - v1 不支持 Kitty OSC 99；后续可按需扩展，不影响现有序列。
- 状态转换与去重：仅 `blocked`、`done`、`error` 触发通知；同一记录重复相同状态不重复提醒，阻塞原因/消息变化才再次提醒；用户向该终端输入后清除已处理的提醒状态。通知服务按“会话 + Tab + 优先级 + 标题 + 正文”5 秒去重，并按会话 1.5 秒抑制突发；最多保留 128 条去重键。
- 路由：`enabled && (!windowForeground || !tabForeground)` 时发送。窗口隐藏到托盘、最小化、失焦，或窗口聚焦但来源 Tab 不在前台时均提醒；当前活动 Tab 且窗口聚焦时不打扰。`completion` 与 `attention` 使用同一路由条件。
- 文案与安全：标题/正文去除 C0/C1 控制字符、双向控制符并折叠空白；标题最多 120 字符、正文最多 400 字符；OSC 7501 的 Base64 载荷严格校验 UTF-8，`title` 原始字节上限 192、`msg` 上限 2,048。通知不写入配置、日志或诊断正文。
- 权限与失败处理：首次发送前懒检查/申请系统通知权限；权限被拒绝或发送失败时记录 `NOTIFICATION_*` 诊断错误，不阻塞终端输出与输入。Windows 上由 Tauri notification 插件直接发送 Toast；macOS 首次使用按系统权限弹窗处理；Linux 依赖桌面通知服务。
- 生命周期边界：通知由 WebView UI 进程发送；UI 真正退出后，仅存活的持久 `terminal-host` 不会自行发送系统通知。后续如需要在 UI 退出期间提醒，可将注意力事件经 IPC 上报并在 Rust/host 侧发送，本版本不实现。

## 10. 持久化

### 10.1 文件

配置文件放在 Tauri `app_config_dir` 下：

| 文件 | 内容 |
|---|---|
| `settings.json` | 版本、默认 shell、默认 cwd、字体、主题、scrollback、渲染器模式、系统通知开关、键位、窗口状态。 |
| `workspaces.json` | v2：`activeWorkspaceId`、工作区数组（名称、目录、创建/更新时间）和唯一顶层全局 `savedLayout` 布局快照。 |
| `conversations.json` | v1：仅保存 CLI 历史会话的应用内偏好（Provider、外部会话 ID、别名、置顶、隐藏、最近打开时间），不保存对话正文。 |
| `layout.json` | 旧版布局迁移输入；加载后迁移到默认工作区来源并写入全局 `savedLayout`，新版本不再写入。 |
| `logs/` | 轮转日志；不包含终端输入输出。 |

不持久化运行期 PTY `sessionId`、PTY 句柄、对话/终端输出正文、环境变量、剪贴板内容或任意命令字符串。持久化布局保存稳定的 Tab ID 与经过校验的 `cliConversationId`：Tab ID 作为 `sessionKey` 用于重连持久 host，`cliConversationId` 只用于新建/重启会话时调用 Provider 原生恢复命令。持久 host 的会话表只存在进程内存，不写磁盘；host 退出或系统重启即丢失，只能回退到布局恢复。

### 10.2 工作区对象示例

```json
{
  "version": 2,
  "activeWorkspaceId": "workspace-a",
  "workspaces": [
    {
      "id": "workspace-a",
      "name": "前端项目",
      "directory": "C:\\src\\frontend",
      "createdAt": "2026-12-25T00:00:00.000Z",
      "updatedAt": "2026-12-25T00:00:00.000Z"
    }
  }
}
```

### 10.3 v2 全局布局快照示例

```json
{
  "version": 2,
  "activeWorkspaceId": "workspace-a",
  "workspaces": [
    {
      "id": "workspace-a",
      "name": "前端项目",
      "directory": "C:/src/frontend",
      "createdAt": "2026-12-25T00:00:00.000Z",
      "updatedAt": "2026-12-25T00:00:00.000Z"
    }
  ],
  "savedLayout": {
    "version": 2,
    "activePaneId": "pane-a",
    "root": {
      "type": "leaf",
      "id": "pane-a",
      "activeTabId": "tab-a",
      "tabs": [
        {
          "id": "tab-a",
          "title": "终端 1",
          "sessionId": null,
          "cwd": "C:/src/frontend",
          "shell": null,
          "profile": "shell",
          "workspaceId": "workspace-a"
        }
      ]
    }
  }
}
```

### 10.4 写入与恢复

- 写入采用“临时文件 → flush/fsync → 原子替换 → 刷写父目录”，并保留上一份有效备份。
- 当前 P2 实现采用 `*.tmp` → flush/fsync → 当前文件改名为 `*.bak` → `*.tmp` 替换为当前文件；Unix 对配置目录执行 fsync。P3 继续将 Windows 替换阶段升级为 `ReplaceFileW`（或 `MoveFileExW(REPLACE_EXISTING)`），替换失败时保留原文件并告警。
- 启动时当前文件缺失或损坏则先隔离为 `*.corrupt.<timestamp>.json`，再回落 `*.bak`，最后回落默认值。
- 工作区与布局快照变更在 300 ms 防抖后保存；窗口隐藏到托盘时后台刷写，真正退出前强制刷写。
- `conversations.json` 同样在 300 ms 防抖后保存，并纳入窗口隐藏/真正退出前的 1.5 秒配置刷写集合；加载失败时回退为空偏好，不删除任何本机 CLI 历史。
- `version` 用于迁移；加载失败时先尝试备份，再尝试默认值。
- 损坏文件重命名为 `*.corrupt.<timestamp>`，不得覆盖原始内容；UI 给出非阻塞提示。
- 首次升级且 `workspaces.json` 不存在时，将有效旧 `layout.json` 的 v1 叶子布局迁移为 v2 Tab 布局，Tab 来源写入默认工作区并放入全局 `savedLayout`；迁移完成后按非空快照自动恢复，并优先按 `tab.id` 重连原会话，未命中时创建新 PTY。
- `workspaces.json` v1→v2 迁移时，将各工作区快照中的 Tab 合并到唯一全局 Tab 面板，重映射冲突 ID，来源写入对应 `workspaceId`；超出全局 64 个 Tab 上限时保留前 64 个。
- 启动时若 `savedLayout` 非空且会话数不超过上限，自动克隆为运行时布局；每个 Tab 先以持久化的 `tab.id` 作为 `sessionKey` 尝试 attach 原会话，命中则用 snapshot 恢复，未命中才创建新终端。空/缺失快照保持零终端；超限/异常快照保留快照并提示，不半恢复。
- 保存的工作区 cwd 不存在时在侧栏标记“目录不可用”，新建终端回落到默认 cwd；保存的 shell 不存在时按平台默认顺序回落并提示。
- 删除工作区时只移除目录分组配置，不关闭运行会话、不删除磁盘目录；关联 Tab 的 `workspaceId` 置空并显示“未分组”。目录选择器返回路径后由 Rust 再次校验存在、可访问且确为目录。

### 10.5 CLI 历史会话偏好示例

```json
{
  "version": 1,
  "conversations": [
    {
      "provider": "codex",
      "externalId": "01a2abfa-f51a-7b40-ba83-8fcb7f3da486",
      "alias": "发布排查",
      "pinned": true,
      "hidden": false,
      "lastOpenedAt": "2026-12-25T08:00:00.000Z"
    }
  ]
}
```

- 解析时过滤未知 Provider、非法 ID、重复项和超量条目；别名上限 100 字符，偏好条目上限 2,000。
- 删除偏好只移除 `conversations.json` 中的记录；隐藏与永久删除语义分离（Q-14）。

## 11. 跨平台实现要求

| 领域 | Windows | macOS | Linux |
|---|---|---|---|
| PTY | ConPTY（node-pty；显式 `useConpty: true`、`useConptyDll: true`） | Unix PTY（node-pty） | Unix PTY（node-pty） |
| 终端宿主 | Node 24 + 官方 node-pty 1.1.0（精确锁定，随包） | Node 24 + 官方 node-pty 1.1.0（精确锁定，随包） | Node 24 + 官方 node-pty 1.1.0（精确锁定，CI 构建，随包） |
| 进程清理 | 持久 host 不绑定 UI 的 `KILL_ON_JOB_CLOSE`；单 Tab/重启用 `pty.kill()`（无参）与控制台后代兜底；host 崩溃/显式 shutdown 关闭 ConPTY 并回收会话 | 持久 host 不随 UI 结束；单 Tab/重启关闭 PTY master + 进程组 `SIGTERM`，3 s 后 `SIGKILL`；host 无客户端且无会话时退出 | 进程组 `SIGTERM` → `SIGKILL`；持久 host 无客户端且无会话时退出；stdio 兼容模式可监听 stdin EOF |
| 默认 shell | `cmd.exe` → `powershell.exe` → `pwsh.exe` | `$SHELL` → `zsh` → `bash` | `$SHELL` → `bash` → `sh` |
| 快捷键 | Ctrl/Cmd 按平台映射，避免抢占终端输入 | Cmd 组合键 | Ctrl 组合键 |
| WebView | WebView2 | WKWebView | WebKitGTK 4.1（发行包支持基线待 P0 验证） |
| 支持架构 | **首要：x64（Windows 10）**；扩展：ARM64 | **首要：Apple Silicon arm64**；扩展：x64（Rosetta 或独立构建） | x64、ARM64（扩展） |
| 打包 | NSIS（可选 MSI），随包 Node 24 + terminal-host + node-pty 原生模块 + ConPTY 组件（`conpty.dll` + `OpenConsole.exe`）；检测或引导安装 WebView2 Runtime | dmg，随包 Node 24 + terminal-host + node-pty；签名/公证覆盖所有二进制与 `.node`；不启用 App Sandbox | AppImage + deb（随包 Node 24 与 node-pty，声明 webkit2gtk-4.1 等依赖） |
| 重点测试 | **P0：Windows 10 1903+ x64 代表版本（当前 19045）、node-pty ConPTY（显式 `useConpty`/`useConptyDll`、Q-12 兼容矩阵）、中文 IME、进程树、DPI**；扩展 ARM64 | **P0：Apple Silicon arm64、node-pty、IME、Cmd 键、滚动、签名启动**；扩展 x64/Rosetta | P0：WebKitGTK 4.1 与官方 node-pty 1.1.0 在 Node 24 下的 CI 构建/加载（Q-08/Q-10）；P1：WebKitGTK 差异、Wayland/X11、字体、IME |

Windows 首要兼容目标为 Windows 10 1903+ x64（ConPTY）；Windows 10 1809 及更老版本不在支持范围。Windows ARM64 属于扩展目标。

补充约束：

- WebView2：安装器需检测 Runtime，缺失时提供 Evergreen Bootstrapper 或离线安装包；诊断信息中记录 WebView2 版本。
- Node 运行时：随包固定 Node 24 LTS 的具体补丁版本（不依赖用户系统 Node）；Node 小版本、`terminal-host` 与官方 `node-pty` 1.1.0 精确锁定在 lockfile；node-pty 原生模块必须在 CI 按目标平台/架构针对锁定 Node 24 头文件构建或匹配官方预编译，并随包发布，不允许安装时从网络构建。P0 核验 Node 24 ABI 与各平台加载（Q-05/Q-10）。
- Windows：`useConpty: true` 保证使用 ConPTY 而不走 winpty；`useConptyDll: true` 使用随包 ConPTY 组件（锁定 Microsoft 新版 `conpty.dll` + `OpenConsole.exe`，保持 node-pty 期望的目录布局）；P0 验证启动期不黑屏（`conptyInheritCursor: false`）、关闭不阻塞、UI 退出后 host/PTY 存活并可重连、单 Tab kill 与 host 崩溃后无残留；`pty.kill()` 不得传 signal。持久 host 不能加入 UI 的 `KILL_ON_JOB_CLOSE` Job Object；stdio 测试路径可保留 Job Object 验证。按 Q-12 在 Windows 10 1903+ x64 代表版本完成兼容矩阵；当前已在 build 19045 验证，若发现旧于 19045 的特定阻断缺陷可进一步提高最低基线，并同步 NFR-01、平台矩阵、测试和发布说明，不使用 winpty 回退。
- macOS：首要发布产物为 Apple Silicon arm64，必须关闭 App Sandbox（沙箱内无法执行用户 shell），使用 Hardened Runtime + Developer ID 签名并公证；随包 Node 运行时与 node-pty `.node` 纳入签名/公证；macOS 12 仅作兼容下限。x64/Rosetta 作为扩展产物单独验收。
- Linux：deb 声明实际构建所需的 WebKitGTK 运行时依赖；AppImage 需在选定 Ubuntu 基线和 Wayland/X11 两种会话下冒烟。P0 必须验证 Ubuntu 22.04 仓库是否可提供目标 WebKitGTK 4.1，并分别确认 deb 最低发行版和 AppImage 运行库策略；若无法满足，发布基线和 NFR-01 必须同步调整，不得仅保留未经验证的组合。AppImage/deb 需携带 Node 24（验证 glibc 兼容性）；官方 `node-pty` 1.1.0 无 Linux 预编译时，在 Ubuntu 22.04 基线 runner 上用 `node-gyp` 针对锁定 Node 24 头文件构建 x64/ARM64 原生模块并验证加载。仅当官方包在相同测试集下不达标时，才可按 Q-10 改用精确锁定的 `@lydell/node-pty`，不得依赖用户环境的编译工具。
- Windows 10 已结束微软支持，1903+ 仅作为兼容基线保留且不表示获得安全更新，发布说明需说明安全基线由操作系统自行承担。

## 12. 安全与隐私

- 应用不监听 TCP/UDP 端口，不提供远程控制面。
- `terminal-host` 生产态仅通过用户级本地 IPC 与 Rust 通信：Windows 命名管道名称包含协议版本与用户路径摘要，Unix domain socket 位于用户私有目录并设为 0600；不监听 TCP/UDP，不提供 HTTP，不绑定任何网络地址。stdio 只用于测试/工具。host 可执行文件与 Node 运行时来自应用安装目录，不从用户配置解析路径。
- Tauri CSP 仅允许本地资源、IPC 和必要的图片/blob；不启用宽泛的远程 `connect-src`，不打开不必要的 asset 协议范围。
- 所有 IPC 输入校验：
  - `sessionKey` 必须符合安全 ID 字符集与长度上限，且只能由前端从持久化的 `tab.id` 传入；host 在 `kill`/退出时解除映射；attach 不能读取已退出的 tombstone；
  - write/resize 的 `sessionId` 必须存在于活跃会话注册表；snapshot/ack 可在退出 tombstone 保留期内访问对应会话；
  - `cols/rows` 在合法范围内；
  - `data` 字节数受限并分片；
  - `cwd` 必须是存在的目录；
  - shell 程序来自设置或明确检测结果，且必须是可执行文件；
  - CLI 发现命令名只能是固定目录中的安全短名称，长度、字符集和批量数量均受限；发现过程只读扫描 PATH/PATHEXT/可执行位，不执行候选文件；
  - 配置中的布局树限制节点数和深度。
- 终端输入输出可能包含敏感信息：日志默认不记录正文、不记录环境变量、不记录剪贴板。
- 崩溃日志和诊断导出只包含版本、平台、错误码、会话数量、字节计数和路径摘要；如有调试开关，必须显式开启并提示隐私风险。
- 不自动读取剪贴板；只有用户触发粘贴时读取。
- 使用单实例锁，避免两个进程同时写布局和配置。
- Tauri capabilities 仅向主窗口授予终端相关命令，不暴露给外部页面/iframe；release 构建关闭 devtools。
- 主窗口 capability 保留 `core:default` 与通知插件的最小权限 `notification:allow-is-permission-granted`、`notification:allow-request-permission`、`notification:allow-notify`；不授予通知批处理、通道、动作注册等未使用权限。窗口隐藏/显示/退出由 Rust 生命周期与托盘事件处理，不向前端开放额外窗口管理权限，也不再需要 `core:window:allow-destroy`。
- 系统通知只消费终端显式输出的受限序列：OSC 7501 字段、长度、ID 层级和 Base64 载荷均严格校验；通知文本去除控制字符与双向控制符并截断；通知内容不落盘。终端输出本身仍视为不可信数据，不将任意文本拼入命令或脚本。
- 安装/卸载前清理只针对 `$INSTDIR` 下的进程路径，不按 `node.exe` 等镜像名全局终止用户其他进程；清理脚本由安装包内置并以固定参数运行，排除安装器/卸载器自身 PID。32 位 NSIS 在 64 位 Windows 上通过 `$WINDIR\Sysnative\...\powershell.exe` 调用 64 位 PowerShell，确保能读取并终止 64 位 aiTerm/Node 进程。
- 输入分片与长度上限必须在 Rust 桥接层与 terminal-host 双侧强制校验（如单次 `data` ≤ 1 MB + 前端 16～64 KB 分片），不信任前端限制。
- node-pty、Node 运行时与 ConPTY 组件版本锁定并纳入依赖审计；host 启动时校验 `protocolVersion` 与帧长上限，拒绝异常帧并断开。
- terminal-host 的环境与启动参数由 Rust 显式构造，不把 Tauri 主进程的敏感环境变量透传给非 shell 用途。
- Unix 上配置文件按 0600 权限创建（路径可能泄露用户名与项目名）。
- 依赖锁定并纳入 CI 审计；安装包和自动更新产物必须签名。

## 13. 可观测性

- Rust 使用 `tracing`；`terminal-host` 以结构化日志写 stderr。持久模式下 Rust 启动 host 时将 stderr 重定向到独立日志文件（建议 5 MB × 3 轮转），避免 UI 退出后管道断开导致日志写错误。
- 日志字段包含 `sessionId`、`requestId`、`seq`、错误码、耗时和字节数，不包含终端文本。
- 进程内维护轻量计数：
  - 活跃会话数、创建/退出/失败次数；
  - 读取/发送/ACK 字节数；
  - 流控暂停次数、失效保护次数；
  - 输出缺口次数、snapshot 重建/降级/失败次数、pre-attach 溢出次数、`kill_escalated` 次数。
  - terminal-host 启动/重启/崩溃次数、sidecar IPC 队列深度、写背压次数。
- 提供“复制诊断信息”功能，输出：
  - 应用版本、OS/WebView 版本、配置目录；
  - terminal-host 版本、Node 版本、node-pty 版本、conpty 版本、host 状态/重启次数；
  - 当前会话状态与退出码；
  - 最近 N 条结构化错误码；
  - 不包含终端输出或环境变量。
- 诊断会话状态以 terminal-host 的 `list` 快照为权威，包含活跃会话及 TTL 内的退出 tombstone；Rust 汇总 host 状态与桥接队列；前端 runtimeStore 仅作为 UI 缓存，不单独作为诊断事实来源。host 不可用时诊断中显式标记 `HOST_UNAVAILABLE` 并保留最近错误码。
- Rust panic hook 与 terminal-host 的 `uncaughtException`/`unhandledRejection` 均写入摘要；UI 退出不杀持久 host，host 崩溃时由 PTY 挂断/ConPTY 关闭完成清理；无客户端且无活跃会话时 host 在宽限期后退出。

## 14. 性能与容量

### 14.1 设计目标

- 4～9 个同屏终端正常交互、滚动和持续输出时不出现整窗冻结。
- 单个会话的输出洪流不能阻塞其他会话的输入和输出。
- 空闲时无轮询定时器，CPU 接近 0；仅在输出合批、防抖和 UI 动画时工作。
- 连续运行 30 分钟，内存增长有界，不因 scrollback 或 replay 无限增长。
- 总内存预算包含 Rust 主进程与 terminal-host（Node 24）；sidecar 在首次创建会话前按需启动，空状态不启动（Q-11）。

### 14.2 防止性能退化的规则

- 终端输出不得写入 Zustand、React state 或 React context。
- 不为每个输出 chunk 创建 React 节点或事件监听器。
- 全局仅注册一次 output/exit 监听器，按 `sessionId` 路由。
- terminal-host 事件循环内禁止同步文件 I/O、同步 IPC 和长时间 CPU 循环；snapshot、大 replay 拷贝必须分片并用 `setImmediate` 让出。
- Rust 桥接层持续异步读取 sidecar stdout，不在读取循环里做重活；host stdout 背压时暂停发送新 output。
- node-pty 的 `handleFlowControl` 关闭，只使用 §7.5.4 的 ACK 流控，避免 Ctrl+S/Ctrl+Q 被库拦截。
- 隐藏/失焦窗口恢复时执行 fit + resize，避免使用旧网格尺寸。
- WebGL 是默认优先路径；出现上下文丢失、软件渲染或 addon 加载失败时回退 DOM，不能让终端不可用。
- 输出背压按会话独立生效，不能因一个日志洪流终端拖住其他 shell。

### 14.3 性能验收与测量

- `vitest bench`（terminal-host）覆盖 seq/replay 写入与淘汰、合批、流控状态机、snapshot 分片；Rust `criterion` 基准覆盖 sidecar 帧编解码与参数校验。P0 校准后固定门槛（初值：解码 ≥ 50 MB/s、snapshot 生成 1 MB ≤ 5 ms，仅作防退化）。
- 压力源：独立测试程序按可配置速率向 PTY 持续输出；4 与 9 个同屏终端各跑 30 分钟（这是验证负载，不是会话上限），期间周期性缩放窗口、开关终端，采集 Rust 主进程 + terminal-host 合并 RSS、CPU、事件间隔、ACK 延迟与队列峰值。
- 延迟埋点：记录 `term.onData` 到 IPC 发送开始（NFR-03 的 p95 ≤ 50 ms 口径）以及到 terminal-host 确认调用 `pty.write` 的端到端耗时；另在烟雾测试中用 `echo` 往返测回显延迟；仅在诊断开关下采集，发布默认关闭。
- 首终端延迟：记录从点击“新建终端”或恢复布局到首个 shell 提示符可输入的耗时，初值门槛 ≤ 1 s（基准机，P0 校准）；同时记录空状态与首终端创建后的 terminal-host RSS。若懒启动不达标，按 Q-11 改为应用 ready 后预热 host。
- 内存有界判据：30 分钟压测末段连续 3 个采样窗口合并 RSS 持平（波动 ≤ 初始值 20%），无单调增长。
- 门禁：Ubuntu CI runner 跑 terminal-host 基准与 Rust 桥接基准 smoke（数量级回归即失败，与 Linux 是否作为发布平台无关）；Windows 10 x64 与 macOS Apple Silicon 的性能以 §15.4 冒烟记录为首要发布证据，扩展平台按对应产物发布前补充记录，结果归档到 `docs/perf/<version>/`。

## 15. 测试策略

### 15.1 terminal-host（Node/TS）与 Rust 桥接单元测试

- UTF-8 跨 chunk：中文/emoji 在多字节边界拆分、非法字节、空 chunk；在 Unix 与 Windows（模拟）两种解码路径下验证。
- 输出序号、replay 淘汰、snapshot 分片与恢复、流控高低水位（断言 `pause()`/`resume()` 调用）与失效保护。
- 输出恢复协议：缺口触发、afterSeq 淘汰重试、退出 tombstone 恢复、recoveryBuffer 去重与溢出、3 次失败降级、快照 ACK 基线。
- exit/finalSeq 顺序：最后输出未确认时 exit 暂存，排空后切换退出态。
- 会话状态机、重复 `requestId` 去重、容量限制、幂等 kill、输入调度预算与 `WRITE_BACKPRESSURE`。
- `sessionKey` 映射：同键重复或并发 `create` 共享一次创建结果且不产生第二个 PTY；`attach` 命中活动会话；自然退出/`kill` 解除映射；重启同键创建新 `sessionId`；tombstone 不参与 attach。
- 快照与流控：读取 replay 前先 flush 输出合批，快照 `endSeq` 不超过已发送序号；重连首帧快照 ACK 后流控基线一致。
- 快照回放输入闸门：initial attach 与断流恢复的快照分片在 xterm 写回调完成前不得放行输入转发，确保历史终端查询产生的自动应答不会进入 PTY 并被 CLI 当作用户输入。
- 持久 host 传输：stdio 与本地 IPC 共用帧解码；IPC 重连后重新握手、无客户端期间保留 replay、重连 snapshot 恢复、客户端断开不触发 host 退出；无客户端且无活跃会话时按宽限期退出。
- 布局和配置迁移、非法树校验、损坏文件恢复、shell 探测顺序与 cwd 校验。
- Rust 桥接：`[u32 length] + MessagePack` 帧编解码、超大帧/截断帧/未知版本拒绝、请求 id 关联、本地 IPC 客户端重连/陈旧 endpoint/握手超时、UI detach 不杀 host、host 退出后的会话失败事件。

### 15.2 端到端集成测试（真实 PTY + sidecar）

- 启动真实 `terminal-host` 与测试 shell/echo 程序，验证 node-pty 写入、输出、resize、自然退出、退出码与 `finalSeq`。
- 验证大输出、分片输入、多个并发会话互不阻塞；断言 `handleFlowControl` 关闭时 Ctrl+S/Ctrl+Q 原样传给 shell。
- 输出恢复协议端到端：注入 seq 缺口、afterSeq 淘汰、快照期间持续输出，验证画面与 ACK 基线。
- 持久会话端到端：在真实 host 中创建带 `sessionKey` 的会话，退出 UI 桥接（detach），重新连接并 `attach` 同一 `sessionKey`，验证 `sessionId` 不变、snapshot 恢复既有输出、后续输入输出继续、关闭 Tab 后该键不再可 attach。另验证无客户端且无活跃会话时 host 在宽限期退出。
- 终止：Unix 忽略 SIGTERM 的进程 3 s 后被 SIGKILL 且重复 kill 不重复发信号；Windows 验证 `pty.kill()` 无参终止、传 signal 抛错的边界，以及控制台/后代清理。
- 多级后代清理：`bash -c 'sleep 300 | cat'` 等管道进程在关闭终端/强杀应用后无残留。
- 平台测试：
  - Windows：显式 `useConpty: true`、`useConptyDll: true` 行为、启动不黑屏（CPR）、单会话 `pty.kill()` 清理、UI 退出后 host/PTY 存活、stdio 测试路径 Job Object 回收；
  - Unix：进程组清理、PTY 关闭后的退出行为、UI detach 后 host 存活、无客户端且无活跃会话时宽限期退出；stdio 路径验证 stdin EOF 清理。
- 失败注入：shell 不存在、cwd 不存在、node-pty spawn 失败、host 崩溃/无响应、帧损坏、请求超时、写入失败、强制退出。
- CLI 历史会话发现：Claude JSONL 元数据、Codex `session_index` 与 rollout 首行关联、OpenCode JSON 列表解析、子会话过滤、cwd 规范化匹配、非法 Provider/ID 拒绝、Claude 永久删除返回 `UNSUPPORTED`。

### 15.3 前端测试

- 布局树操作：向面板追加/激活/关闭 Tab、Tab 在面板间移动、拖拽左右/上下/中间落点、空面板折叠、尺寸归一化、树校验、单布局容量限制。
- 工作区模型：`workspaces.json` 校验、空列表、旧 `layout.json` v1→v2 迁移、保存时剥离 `sessionId`、目录与名称边界。
- 启动行为：空/缺失快照不挂载 `TerminalPane`、不调用 host；非空快照自动应用，先按 `tab.id` 调用 attach，命中 `reused=true` 时使用 snapshot 恢复且不重发 CLI 命令，未命中才 create；超限快照不半恢复；布局克隆仍剥离 `sessionId`、保留 `tab.id`。
- 工作区交互：新增/编辑/删除、目录选择与后端二次校验、右键动态新建普通/CLI 终端、切换工作区不卸载 terminal。
- CLI 发现：固定目录外的 profile 拒绝或回退为 `shell`；`opencode` 等已检测工具生成固定启动命令；未知/任意命令字符串不能通过布局解析注入。
- CLI 历史会话：`conversations.json` 解析/合并/排序/非法条目过滤；恢复命令与安全 ID；服务层过滤畸形会话；`TerminalTab.cliConversationId` 在布局克隆/恢复中保留、非法值清空，且不与 `sessionId` 混用；仅 Codex/OpenCode 开放永久删除。
- Tab 拖拽与键盘：拖拽只改变布局几何，不改变 Tab/会话身份；`Esc`/无效落点取消；`Alt+Shift+方向键` 提供停靠替代。
- Tab 内操作：刷新/关闭按钮位于各自 Tab 内，点击不会激活其他 Tab、不会开始拖拽、不会冒泡到面板；关闭 Tab 会显式 kill 对应会话，通用 unmount 不 kill；StrictMode 重复挂载保持或安全重连同一会话。
- Store：设置/工作区/布局快照持久化、迁移、选择器更新次数。
- `TerminalRegistry`：事件路由、pre-attach（含 exit）、序号连续性、ACK 聚合、§8.4 恢复两态、recoveryBuffer 溢出、`finalSeq` 对齐，以及 attach 后 `afterSeq=null` 的首帧快照恢复。
- 后台节流：模拟 `visibilitychange` 触发 ACK flush，验证不触发误暂停。
- 输入队列：顺序、分片、`WRITE_BACKPRESSURE` 暂停/续传、确认后不重复发送及错误状态。
- 系统通知：OSC 7501 探测/报告解析、状态转换与子树清理、OSC 9/777/BEL、OSC 9 进度忽略、严格 Base64 与控制字符清洗、通知文案/去重/前台判断、实时输出不重放 snapshot，以及 `TerminalRegistry.attach` 的 `onLiveOutput` 转发回归。
- host 错误 UX：`HOST_UNAVAILABLE`/`HOST_TIMEOUT` 的 Tab 内提示、重试与退出态切换；`runtimeStore.hostState` 更新。
- 组件测试：xterm 用替身验证 Tab 移动、跨工作区合并和工作区切换均不发生非法 remount；关闭和退出状态正确；profile 仅写入固定白名单命令。

### 15.4 平台烟雾测试

每个发布候选版本至少验证首要平台：Windows 10 1903+ x64 的代表版本和 macOS 12+ Apple Silicon；扩展平台在对应产物发布前补充验证：

- 4 个与 9 个终端同时输出大日志各 10 分钟，UI 可操作，内存有界；同时验证超过 4 个终端后可继续新增，不存在固定四窗格限制。
- 中文 IME 输入、中文输出、emoji、宽字符和粘贴不乱码。
- 在安装包和 release 构建中拖拽 Tab 到左右/上下边缘形成对应分屏、拖到中间合并 Tab；拖拽分隔条和缩放窗口不会重建终端，PTY 尺寸与 xterm 一致；反复开关 Tab 后无泄漏。
- 新建终端默认进入当前面板 Tab；切换工作区不改变右侧布局，所有工作区会话持续显示并接收输出。
- 左侧工作区新增/编辑/删除、目录选择和右键菜单可用；编辑目录不影响已运行 Tab；删除工作区不删除磁盘目录，运行会话保留为未分组。
- 普通终端与 Claude/Codex/OpenCode 等 CLI 终端均启动用户默认 shell；CLI 在 attach 后发送固定目录命令；本机未安装的可选 CLI 不出现在菜单，已检测 CLI 的路径提示正确，CLI 未安装时 shell 保持可用。
- 左侧当前工作区能看到本机 Claude/Codex/OpenCode 历史会话；切换工作区只刷新列表；点击会话会在右侧打开并继续原生 CLI 对话，已打开时激活原 Tab；别名、置顶、隐藏、搜索、刷新可用；永久删除只在 Codex/OpenCode 提供官方命令时出现并需确认，Claude 不提供删除入口。
- 最小化/失焦 5 分钟后恢复：输出不丢、不永久暂停、尺寸自动重算。
- 关闭单 Tab 后无残留；点击主窗口关闭按钮/Alt+F4 仅隐藏到托盘，host/PTY 继续运行，托盘恢复后输出连续；托盘真正退出后 host/PTY 仍存活，退出在预算内完成且不因配置刷写卡死；覆盖 `bash -c 'sleep 300 | cat'` 多级管道和忽略 SIGTERM 的子进程。
- 真正退出后重启，先连接存活 host 并逐 Tab 重连 `sessionKey`：`sessionId` 不变、已关闭 Tab 不再出现、终端画面通过 snapshot 恢复、后续输入输出连续；无存活 host/会话（例如 host 崩溃或系统重启）时恢复布局并回退创建新 PTY；上次退出无打开 Tab 时保持零终端且不启动 host；隐藏到托盘时重复启动只唤醒已有窗口。
- 清除系统 `node` 与 `PATH` 后安装包仍能启动 terminal-host（自带 Node 24），诊断显示 Node 24、node-pty 1.1.0 与 ConPTY 组件版本。
- 强杀 `terminal-host` 后 UI 正确显示会话失败，下一次“新建终端/重启”可重新拉起 host；连续崩溃达到上限时提示手动重试。
- Windows 10 1903+ x64 代表版本上使用随包 ConPTY 组件启动 `cmd.exe`、PowerShell 与 TUI 应用，首输出无黑屏、CPR 正常、resize、中文/emoji、单 Tab 关闭不阻塞、host 崩溃清理与 UI 退出后重连通过；macOS Apple Silicon 上签名后的 Node 运行时与 node-pty `.node` 可加载。
- Linux 发布产物在 Ubuntu 22.04 上加载随包 Node 24 与 CI 构建的 node-pty 1.1.0 原生模块，PTY 创建、输出、resize 与关闭通过。
- 键盘可完成工作区菜单、Tab 聚焦/新建/关闭、通过 `Alt+Shift+方向键` 停靠、复制粘贴，焦点状态可见；拖拽期间 `Esc` 可取消；`screenReaderMode` 可开启。
- 诊断导出包含版本、平台、会话状态与错误码，不包含终端输出、环境变量与剪贴板内容。
- 在 Windows/macOS 安装包中验证系统通知：关闭开关不发送；窗口失焦或来源 Tab 在后台时触发授权/回答/完成/出错提醒；当前活动 Tab 聚焦时不打扰；重连恢复的历史快照不重复发送通知；系统拒绝权限时终端仍可正常使用并记录诊断。
- Windows 安装包在 aiTerm 或后台 `terminal-host` 仍运行时重新安装：交互模式给出关闭提示，确认后成功覆盖 Node/ConPTY 等文件；静默模式自动关闭安装目录内进程并成功安装；无法关闭时显示明确错误而不是底层文件占用错误。卸载同样覆盖运行中场景。实现已通过 32 位 NSIS 钩子真实进程烟雾（安装目录内 64 位 Node 被关闭、目录外 Node 不受影响），完整安装包场景仍需人工验收。
- Windows 10 x64 安装包可安装、启动、卸载并通过签名校验；macOS Apple Silicon 安装包可安装、启动、卸载且签名/公证通过。扩展平台的安装包在各自发布前完成同等验收。

## 16. 构建、CI 与发布

### 16.1 版本要求

- Node.js：固定 Node 24 LTS 的具体补丁版本（terminal-host 随包运行；Node 20 已结束维护，22 仅作兼容评估）；前端与 terminal-host 使用同一份 `package-lock.json`，CI 使用 `npm ci`。
- node-pty：精确锁定官方 `node-pty` 1.1.0（不使用 `^`/`~` 浮动范围，见 Q-10）；Windows x64、macOS arm64 由 CI 构建或匹配官方预编译，Linux x64/ARM64 在 Ubuntu 22.04 基线用 `node-gyp` 针对锁定 Node 24 头文件构建；原生模块按平台架构随包，不允许安装时从网络临时构建（发布构建在 CI 完成）。
- ConPTY：Windows 随包锁定版本的 Microsoft ConPTY 组件（`conpty.dll` + `OpenConsole.exe`，保持 node-pty 期望的目录布局，与 node-pty 1.1.0 组合验证），记录版本并纳入签名、依赖审计和诊断；不得依赖系统 inbox ConPTY 作为唯一实现。
- Rust：固定实测 MSRV（不低于 1.83），升级 MSRV 走单独 PR。
- TypeScript：strict 模式（前端与 terminal-host 均启用）。
- 依赖版本锁定，升级通过单独 PR 完成。

### 16.2 CI 检查

每个 PR 至少在 Windows x64 与 macOS Apple Silicon 构建/测试环境中执行；Windows 10 1903+ 兼容性由 §15.4 真机/虚拟机验证；Ubuntu 与其余架构作为扩展矩阵执行：

- `npm ci`
- TypeScript typecheck（前端 + terminal-host）
- 前端与 terminal-host 单元测试（vitest）
- `cargo fmt --all -- --check`
- `cargo clippy --workspace --all-targets -- -D warnings`
- `cargo test --workspace`
- 前端构建、terminal-host 打包（esbuild 等，node-pty 原生模块保持 external）与 Tauri debug build
- node-pty 1.1.0 原生构建与加载 smoke：Windows x64、macOS arm64、Ubuntu 22.04 分别针对锁定 Node 24 ABI 构建/打包并执行 spawn、echo、resize、close；Linux 记录构建基线的 glibc 版本
- 性能基准 smoke（terminal-host + Rust 桥接，Ubuntu runner，数量级回归即失败；门槛 P0 校准后生效）

发布标签额外执行：

- 首要矩阵：Windows 10 x64、macOS Apple Silicon arm64；扩展矩阵：Windows ARM64、macOS x64/Rosetta、Linux x64/ARM64（见 §11）；每个产物随包对应架构的 Node 24 运行时 + terminal-host + node-pty 原生模块；
- Windows 10 x64 签名、macOS Apple Silicon 签名与公证（含随包 Node 二进制、node-pty `.node` 与 ConPTY 组件）；扩展平台和 Linux 打包按对应矩阵执行，Linux 产物提供 SHA-256 校验和；
- 平台烟雾测试记录（含 §14.3 性能证据与 §15.4 host 冒烟项）；
- 更新日志和版本迁移说明。

### 16.3 发布策略

- 首个正式版只发布手动安装包，不强制自动更新。
- 后续如启用自动更新，使用 Tauri updater 的签名校验，并在独立通道灰度验证。
- 回滚方案：保留上一版本安装包与配置文件兼容读取能力；迁移必须向后兼容或备份原文件。
- Windows NSIS 安装/卸载前钩子先探测 `$INSTDIR` 内进程（aiTerm、后台 Node/terminal-host、OpenConsole 等），32 位 NSIS 通过 `$WINDIR\Sysnative\...\powershell.exe` 调用 64 位 PowerShell；交互模式提示“重新安装/卸载将关闭 aiTerm 及其后台终端会话”，确认后强制结束并等待退出；静默模式直接执行；8 秒内无法关闭则中止并提示手动退出。清理完成后模板自带的 `CheckIfAppIsRunning` 不会再遇到隐藏到托盘的 aiTerm，从而避免 Node/ConPTY 文件占用错误。

## 17. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 平台 WebView 差异 | 输入法、剪贴板、字体、WebGL 表现不一致 | 先在 Windows 10 x64 和 macOS Apple Silicon 真实设备完成烟雾测试，再扩展到其他平台。 |
| Tauri IPC 输出吞吐 | 多终端高频输出时事件堆积、UI 卡顿 | host 内合批 + ACK 流控 + 每会话有界队列；Rust 只做有序转发，必要时用 Tauri Channel 替换事件传输。 |
| terminal-host 崩溃或僵死 | 全部终端失败、无法新建终端 | Rust 监管本地 IPC 连接与握手，回收当前 connection 状态，自动重连/重启最多一次，前端提示并保留诊断；host 异常退出将丢失其内存中的 PTY，这是明确回退边界。 |
| sidecar IPC 延迟/序列化开销 | 键入延迟或输出吞吐劣化 | MessagePack 二进制帧、host 合批、命名管道/Unix socket 背压；P0 以 NFR-03 50 ms 与 4/9 终端压测验证，必要时优化帧或切 Channel。 |
| Node 运行时体积/内存/签名 | 安装包变大、内存上升、公证失败 | 固定 Node 24、按需懒启动、合并 RSS 预算、逐二进制签名/公证、无系统 Node 冒烟。 |
| node-pty 版本/预编译不匹配 | Node 24 ABI 或 Linux 构建失败 | 精确锁定官方 node-pty 1.1.0 与 Node 24；Windows/macOS/Linux 均在 CI 针对 Node 24 构建并做加载 smoke；Linux 用 node-gyp 构建；`@lydell/node-pty` 仅在通过同一测试集后作为锁定后备（Q-10）。 |
| Windows ConPTY 兼容 | 黑屏、关闭卡死、旧系统缺陷 | `useConpty: true`、`useConptyDll: true` 随包 ConPTY 组件（`conpty.dll` + `OpenConsole.exe`）、`conptyInheritCursor: false`、关闭异步化；P0 在 Windows 10 1903+ x64 代表版本覆盖首输出、CPR、resize、TUI、单会话关闭与 host 崩溃清理，必要时按 Q-12 提高已实测的最低基线，不回退 winpty。 |
| terminal-host 事件循环被占满 | 多终端卡顿或输出停顿 | 禁止同步重活、snapshot 分片让出、按会话 `pty.pause()`、压测覆盖。 |
| WebGL 上下文数量限制 | 多个终端同时启用 WebGL 时丢失上下文 | 默认自动尝试 WebGL；识别软件/远程渲染器，按会话回退 DOM，监听丢失并设置恢复边界，避免反复创建上下文。 |
| 进程树清理失败 | 关闭 Tab 后残留 shell，或 host 异常退出后残留子进程 | 单 Tab 显式 kill；PTY 挂断/ConPTY 关闭；host 显式 shutdown 先清理全部会话；无 UI 且无会话自动退出；平台专项测试。 |
| 持久 host 残留或陈旧 endpoint | 关闭所有终端后后台常驻、UI 重连到无效管道 | host 无客户端且无活跃会话时宽限期退出；再次启动先探测并握手，Unix 清理陈旧 socket，握手失败给出 `HOST_TIMEOUT`/手动重试，不静默杀掉可能仍有会话的 host。 |
| 托盘隐藏/退出流程卡住 | 窗口关不掉、进程无法退出或残留终端 | 关闭请求在 Rust `CloseRequested` 中 `prevent_close + hide`；真正退出前端 1.5 s 刷写 + `app_quit`，Rust 2 s watchdog，`ExitRequested` 只 detach；隐藏与真正退出状态分离，专项验证。 |
| 托盘隐藏导致多实例并写配置 | 第二实例启动、两个进程竞争写配置 | `tauri-plugin-single-instance` 先注册，重复启动只唤醒已有窗口，不启动第二实例。 |
| 自动恢复快照过多或损坏 | 启动即大量 PTY、半恢复或卡顿 | 仅恢复通过校验且不超过会话上限的快照，`sessionId` 剥离但 `tab.id` 保留为 `sessionKey`；超限保留快照并提示；空快照保持零终端；宿主会话丢失时退回新建。 |
| Tauri 文件拖放拦截 HTML5 拖拽 | Windows 下 Tab 无法拖出或分屏无响应 | 主窗口固定 `dragDropEnabled: false`；拖拽逻辑保留在布局树单测与安装包烟雾测试。 |
| CLI 探测误报/漏报或注入 | 菜单展示不可用入口，或把任意文本拼入终端 | 固定目录白名单 + 严格命令名校验；仅扫描 PATH/PATHEXT/可执行位且不执行候选；配置解析不信任未知 profile；命令在用户 shell 内执行，PATH 变化需重启应用刷新。 |
| 输出缺口恢复期间重复/错序写入 | 画面错乱或输出丢失 | 单一有序发送路径 + `finalSeq`；§8.4 两态恢复与快照 ACK 基线；注入测试覆盖。 |
| 单会话终止卡住 | 关闭终端耗时或残留进程 | 3 秒 SIGTERM→SIGKILL 升级；幂等 kill；忽略信号进程专项测试。 |
| 多字节字符被切块 | 中文、emoji 乱码 | node-pty 默认 utf8（StringDecoder）跨 chunk 增量解码；Unix/Windows 双平台跨 chunk 集成测试。 |
| 最小化或窗口失焦导致渲染停顿 | ACK 变慢，输出积压 | ACK 由 write 回调驱动 + `visibilitychange` flush；5 秒失效保护；恢复可见时 fit + snapshot。 |
| 配置写坏或 schema 变化 | 启动失败或布局丢失 | `ReplaceFileW`/`rename` + 目录 fsync、`.bak` 轮换、版本迁移、损坏隔离。 |
| CLI 历史存储格式变化或命令差异 | 会话标题/目录解析失败、恢复或删除命令不可用 | 固定首期 Provider；读取设字节上限并防御性解析；OpenCode/Codex CLI 调用失败只影响单 Provider；恢复/删除命令采用固定参数与安全 ID；删除前二次确认；异常显式反馈并保留隐藏选项（Q-13/Q-14）。 |
| 终端数量过多 | 内存和渲染压力上升 | 默认 16 会话上限；UI 提示；scrollback/replay 有界。 |
| xterm remount | 拖拽 Tab/切换工作区时画面丢失或旧 session 泄漏 | 全部 TerminalPane 在全局会话区同一平铺层以稳定 tabId 挂载；移动与非活动隐藏只改样式与几何；组件测试锁定。 |
| 开发热更新遗留 PTY | 开发期间出现孤儿终端 | 开发模式提供会话列表与显式清理入口；页面重载不得默认 kill 已连接会话，退出应用不杀持久 host；无会话且无客户端时自动回收。 |
| 重装/升级时 Node、node-pty 或 ConPTY 文件被占用 | 安装器在覆盖 `node.exe`、`.node`、`conpty.dll` 时失败，或后台终端继续占用安装目录 | Windows NSIS 安装/卸载前钩子按安装目录路径检测并关闭 aiTerm 与后台 runtime 进程，交互模式明确提示会结束终端会话；等待退出超时则中止并给出可操作错误；`stage-runtime` 遇到 EBUSY/EPERM 给出“先退出 aiTerm”的明确提示。 |
| 系统通知滥用或泄露终端内容 | 通知过频、正文包含控制字符或敏感信息 | 仅响应显式通知序列；快照回放不触发；清洗/截断标题正文；按通知键与会话去重；设置可关闭；不持久化通知内容；权限/发送失败只写诊断错误码。 |
| UI 退出后持久 host 无人发送通知 | 关闭窗口到托盘时仍可通知；真正退出 UI 后仅后台终端运行时收不到系统通知 | 文档明确当前边界；托盘隐藏时 WebView 仍存活可通知；后续可将注意力事件上报 Rust/host 以覆盖 UI 退出场景。 |
| CLI 使用未支持的 Kitty OSC 99 | 部分终端/CLI 的富文本通知无法显示 | v1 先覆盖 OSC 7501、OSC 9、OSC 777 与 BEL；后续按实际 CLI 使用情况扩展 OSC 99 分片/标题/正文解析并补测试。 |

## 18. 实施阶段

各阶段退出评审必须逐项核对 §20 对应截止阶段的未决问题：P0 关闭 Q-02/Q-05/Q-07/Q-08，完成已确定的 Q-10/Q-11 落地验证，并关闭 Q-12 兼容边界定版；P1 关闭 Q-01/Q-04/Q-09；P2 关闭 Q-03/Q-13/Q-14；P3 关闭 Q-06。

| 阶段 | 交付 | 退出条件 |
|---|---|---|
| P0 技术验证 | Tauri 2 壳（含 CSP、capabilities 最小化）+ Node 24 `terminal-host` sidecar + node-pty + React/xterm；动态显示至少 4 个 PTY，并验证可继续新增；验证 Windows 10 1903+ x64 代表版本的 ConPTY（`useConpty`/`useConptyDll`、CPR 不黑屏、关闭不阻塞、Q-12 兼容矩阵）、`cmd.exe` 默认启动、中文 IME、大输出，以及 macOS Apple Silicon 的 node-pty、IME、签名启动；完成 host 握手/帧协议、本地 IPC 连接/重连、输出传输（事件/Channel，Q-02）压测；Linux WebKitGTK 4.1 可用性（Q-08）；按 Q-10 验证官方 node-pty 1.1.0 + Node 24 的 CI 构建/加载（含 Linux node-gyp），按 Q-11 测量懒启动首终端延迟与空闲 RSS，按 Q-12 在 1903+ 代表版本完成随包 ConPTY 组件兼容矩阵；锁定 Node/Rust MSRV 与架构（Q-05）。 | 4/9 终端输出不冻结 UI 且可继续新增会话；关闭单个 Tab 后无残留，UI 退出后 host/PTY 存活且可重连；Windows 10 1903+ x64 默认启动 `cmd.exe`，macOS Apple Silicon 完成基本 shell 验证；无系统 Node 依赖；Q-02/Q-05/Q-07/Q-08 结论记录；Q-10/Q-11 验证证据与 Q-12 兼容边界定版记录；校准 §4.3 参数与 §14.3 门槛；其他平台列入扩展验证。 |
| P1 终端核心 | `terminal-host`（Node/TS）SessionManager/状态机/输出管线（seq/replay/合批/ACK 流控/snapshot/tombstone）；`sessionKey` 映射与 `attach`；输入调度与 `WRITE_BACKPRESSURE`/`terminal://write-ready`；§8.5 Rust↔host 本地 IPC（命名管道/Unix socket）协议（帧/背压/超时/重连）与 Rust 桥接校验；错误码表、§8.4 恢复协议、`finalSeq` ACK/TTL；配置与单元/集成测试；评估 host 重负载分片/worker_threads（Q-04）。 | `terminal-host` 脱离 Tauri 单测通过；核心测试通过；乱序、缺口、流控失效、终止升级、多级进程清理、快照分片与 tombstone 恢复注入通过；host 崩溃/超时/帧损坏注入通过；UI detach 后 host/PTY 存活、重连 attach 与 snapshot 恢复通过；无客户端且无活跃会话自动退出通过；Q-01/Q-04/Q-09 结论记录。 |
| P2 界面与交互 | 工作区增删改与目录选择、右键动态普通/CLI 终端；PATH/PATHEXT 只读发现与固定目录；左侧 Claude/Codex/OpenCode 历史会话索引、搜索、别名、置顶、隐藏、原生恢复与官方永久删除（Q-13/Q-14）；面板内 Tab、每个 Tab 自带重启/关闭按钮、拖拽左右/上下分屏与中间合并（`dragDropEnabled: false`）；启动空快照零终端、非空快照按 `sessionKey` 重连真实会话或回退新建；系统托盘、关闭隐藏、单实例唤醒与被约束退出；xterm 生命周期、输出路由、输入队列、复制粘贴、IME、快捷键；自动 GPU 与 DOM 回退（Q-03）；可访问性（焦点环、键盘停靠、`screenReaderMode`）；标题来源优先级；host 状态与错误 UX；设置和诊断。 | P0/P1 场景可交互；工作区切换不销毁终端，Tab 拖拽和缩放不重建 xterm；空/缺失快照启动零终端且不启动 host，非空快照自动恢复布局并优先重连原会话，未命中才新建；Tab 内关闭不再 kill；关闭 Tab 显式回收会话；本机 CLI 发现只读且菜单动态更新；历史会话按活动工作区刷新，点击后激活或恢复原生 CLI 对话，隐藏不删除历史，永久删除仅走官方命令并二次确认；关闭窗口隐藏到托盘且终端继续运行，托盘退出和系统退出在预算内完成，退出后重开按 `sessionKey` 恢复真实会话，重复启动只唤醒已有窗口；Windows 10 x64 与 macOS Apple Silicon UI 烟雾测试通过，扩展平台随后验证；`HOST_UNAVAILABLE`/`HOST_TIMEOUT` 路径通过；自动 GPU 回退路径通过验证。 |
| P3 生产化 | 原子配置、日志轮转、诊断导出、依赖与签名审计；随包 Node 24/terminal-host/node-pty/ConPTY 组件的签名、公证与校验和；首要平台 CI、安装包；扩展平台矩阵（含 Linux 校验和）、性能与稳定性测试及证据归档。 | Windows 10 x64 与 macOS Apple Silicon 发布候选完成烟雾测试；无系统 Node 依赖与强杀 host 回退通过；托盘退出/系统退出/重开真实会话恢复、单实例无配置竞争；显式关闭 Tab 后无残留，无会话且无客户端时 host 退出；扩展平台达到各自发布门槛；§14.3 性能证据达标；Q-06 结论记录；无阻断级遗留问题。 |

## 19. 参考项目映射

实现时参考：前端与分屏结构以 CC-Panes 为主；终端宿主与 sidecar 架构参考 Orca 的 Tauri + Node 24 模式；node-pty 行为以微软官方源码/文档为准。只提取通用终端能力：

| 参考位置 | 参考内容 |
|---|---|
| Orca Tauri 分支 (`arookieofc-dev/orca`, MIT) | Tauri 2 + 随包 Node 24 `orcad` sidecar 架构参考；node-pty 终端宿主、握手与进程监管模式 |
| `cc-pty/src/lib.rs` | PTY 封装与 Windows Job Object 的 Rust/portable-pty 参考（本项目已改用 node-pty，仅作概念对照） |
| `cc-session-host/src/session_host.rs` | 会话表、退出等待与锁边界概念参考（host 侧改为单事件循环） |
| `cc-session-host/src/output_flow.rs` | 输出高低水位与暂停/唤醒模型参考（host 侧映射为 `pty.pause()`/`pty.resume()`） |
| `cc-session-host/src/output_batcher.rs` | 按时间/字节阈值合批输出的概念参考 |
| `web/components/panes/SplitView.tsx` | 稳定 key 的分屏渲染与拖拽 |
| `web/components/panes/terminal/engine/xterm/XtermEngine.ts` | xterm 实例、addon 和 renderer 生命周期 |
| `web/services/terminalService.ts` | 单例监听器、输出路由和输入队列 |
| `web/types/pane.ts` | 分屏树数据模型 |

不建议直接复制：

- `cc-panes-core` 的 AI CLI、Provider、MCP、工作空间、会话恢复、脱敏网关等业务服务；
- `cc-panes-daemon` 及其 HTTP/WebSocket、多客户端租约和孤儿回收；
- checkpoint、hibernation、跨设备路由、远程终端和会话迁移逻辑；
- 任何与 Claude Code、Codex 或其他 AI CLI 绑定的启动参数与状态推断；
- Orca 的 agent/UI 业务代码与 AI 编排逻辑（仅参考 sidecar 托管与 IPC 模式）。

`cc-pty` 和 `cc-session-host` 采用 MIT 许可，Orca Tauri 分支为 MIT 许可；如直接复用代码或派生实现，应保留相应版权和许可声明。

## 20. 未决问题与决策记录

已确定项按本节决策和 §20.1 执行；未确定项在对应截止阶段前给出结论并写入本节或独立 ADR。

| 编号 | 事项 | 当前建议 | 截止阶段 |
|---|---|---|---|
| Q-01 | `streamEpoch` 的演进规则 | v1 在每个 `sessionId` 生命周期固定为 1；持久 host 重连并 attach 同一会话时 `sessionId` 与 epoch 都不变，前端以 `afterSeq=null` 的 snapshot 和新连接事件流续接 | P1 |
| Q-02 | 输出传输用事件还是 Tauri Channel | 先按事件实现并压测，P0 不达标则切 Channel，协议字段保持不变 | P0 |
| Q-03 | WebGL 自动策略 | 已实现：默认自动 GPU；WebGL2 可用且不是软件渲染时尝试 xterm WebGL addon；不可用、加载失败或上下文丢失时回退 DOM；设置可强制 DOM。待 Windows/macOS 烟雾验收 | P2（实现完成，待验收） |
| Q-04 | terminal-host 重负载任务是否改用 worker_threads | 先分片 + `setImmediate` 让出事件循环，P1 评估 snapshot/大 replay 的吞吐与延迟 | P1 |
| Q-05 | Node LTS、Rust MSRV、架构与预编译矩阵 | P0 锁定 Node 24、Rust MSRV、x64/ARM64 与 node-pty 预编译/构建矩阵 | P0 |
| Q-06 | 日志目录是否独立于配置目录 | 默认按平台 `app_log_dir`；配置目录仅放 settings/layout | P3 |
| Q-07 | 失效保护阈值（5 s） | P0 在最小化/高负载场景下实测后校准 | P0 |
| Q-08 | Linux WebKitGTK 与发行版基线 | P0 验证 Ubuntu 22.04 对 WebKitGTK 4.1 的可用性及 deb/AppImage 运行库策略；必要时同步提高发行版基线 | P0 |
| Q-09 | terminal-host 输入调度预算与背压重试间隔 | P1 通过输入/粘贴压力测试确定在途字节上限、分片数上限和 `retryAfterMs` 策略 | P1 |
| Q-10 | node-pty 版本与 Linux 构建策略 | 已确定：精确锁定官方 node-pty 1.1.0 + Node 24；Linux 在 CI 用 node-gyp 构建；仅当 1.1.0 在 Node 24 上出现阻断问题时，才按 §20.1 改用指定 1.2.0-beta.x 或锁定 `@lydell/node-pty` | P0（落地验证） |
| Q-11 | terminal-host 启动时机 | 已确定：首次需要终端时懒启动；空状态不启动；已有存活 host 时优先连接而不重复拉起；UI 正常退出只 detach，host 无客户端且无活跃会话时宽限期自退；首终端延迟与空闲 RSS 由 P0 校准（见 §20.1） | P0（落地验证，2.7 修订） |
| Q-12 | Windows 10 x64 与随包 ConPTY 的兼容边界 | 已确定：最低基线为 Windows 10 1903+ x64，不再要求 1809；P0 在 19045 实机验证，随包 ConPTY 兼容矩阵作为发布门禁 | P0（已定版） |
| Q-13 | CLI 历史会话发现与原生恢复协议 | 已确定：首期仅 Claude/Codex/OpenCode；只读元数据、按规范化 cwd 精确匹配、安全 ID 校验；点击时激活已打开 Tab 或发送 Provider 固定原生 resume 命令；不保存消息正文 | P2（已实现，待首要平台烟雾验收） |
| Q-14 | 隐藏与永久删除语义 | 已确定：默认操作“隐藏”只写 `conversations.json` 应用内偏好，不修改本机历史；永久删除仅在 Provider 提供官方删除命令时开放（Codex/OpenCode），需二次确认，已打开会话须先关闭，Claude 不开放 | P2（已实现，待首要平台烟雾验收） |
| Q-15 | CLI 系统通知与重装占用处理 | 已确定：通知只消费实时输出的 OSC 7501/OSC 9/OSC 777/BEL，设置 `systemNotifications` 默认开启，窗口未激活或来源 Tab 不在前台时发送；Windows NSIS 安装/卸载前按安装目录路径关闭 aiTerm 与后台 runtime 进程，静默安装自动执行，无法关闭则中止 | P2/P3（已实现，待烟雾验收） |

### 20.1 Q-10～Q-12 决策记录

#### Q-10：node-pty 版本与 Linux 构建

- 决策：生产基线精确锁定官方 `node-pty` 1.1.0，并与固定补丁版本的 Node 24 一起进入 lockfile；不使用 `1.2.0-beta` 作为默认版本。Windows x64、macOS arm64 由 CI 针对 Node 24 ABI 构建或匹配官方预编译；Linux x64/ARM64 在 Ubuntu 22.04 基线 runner 上用 `node-gyp` 针对锁定 Node 24 头文件构建，打包时保持原生模块 external，禁止安装期编译。
- 理由：1.1.0 是当前稳定线，Windows ConPTY 与 Unix PTY 行为、`pause()/resume()` 流控接口均以此版本验证；beta 版本不应在无阻断问题的情况下引入额外 API/ABI 风险。
- 后备路径：仅当 1.1.0 在 Node 24 上出现构建、加载或 PTY 行为阻断问题时才调整：若问题仅限 Linux 构建/glibc，优先评估精确锁定的 `@lydell/node-pty`；若为 Node 24/PTY 行为缺陷，优先评估精确锁定的 `1.2.0-beta.x`。二者都必须通过同一套 Windows/macOS/Linux 集成测试，并在独立 PR 中更新 lockfile、诊断版本和本决策记录，不得使用浮动范围。
- P0 证据：记录实际 Node 24 ABI、node-pty 版本、构建平台与 glibc；完成 spawn、echo、中文跨 chunk、resize、close 和 Unix 信号清理验证。

#### Q-11：terminal-host 启动时机

- 决策：保持懒启动，但 host 生命周期跨 UI 进程。应用启动且为空/缺失快照时不启动 `terminal-host`；首次准备创建会话（点击“新建终端”或自动恢复非空布局快照的首个 Tab 但未找到可 attach 的 host 会话）且完成 `cols/rows` 测量后，启动 host、完成握手并创建 PTY。每个用户会话一个 host；同一 IPC endpoint 已有存活 host 时 Rust 直接重连并复用其会话表，不重复拉起。隐藏到托盘期间 host 继续存活；UI 真正退出只 detach，host 在有活跃会话时继续运行；无客户端且无活跃会话持续宽限期后 host 自行退出。
- 理由：避免无终端场景常驻 Node 运行时，减少首屏启动时间与内存占用，同时保证创建首个 PTY 前已完成尺寸测量，避免二次 resize 和首屏错位。
- P0 门禁：记录从点击“新建终端”/恢复布局到首个 shell 提示符可输入的耗时，初值门槛 ≤ 1 s（基准机，P0 校准），并记录空状态与首终端后的 terminal-host RSS。若懒启动导致首终端延迟不可接受或阻塞交互，改为应用 ready 后预热 host（仍保持单实例、会话按需创建），并把最终门槛写入 §14.3。

#### Q-12：Windows 10 x64 与随包 ConPTY 的兼容边界

- 决策：Windows 10 x64 最低基线确定为 Windows 10 1903+（build 18362），不再把 1809（build 17763）作为支持或验收项。当前 P0 已在 Windows 10 22H2（build 19045）实机通过。实现固定为 `useConpty: true`、`useConptyDll: true`、`conptyInheritCursor: false`，随包锁定版本的 Microsoft ConPTY 组件（`conpty.dll` + `OpenConsole.exe`，保持 node-pty 期望的目录布局）；不使用 winpty 回退。
- P0 兼容矩阵（在 Windows 10 1903+ x64 的代表版本执行，当前在 build 19045 执行）：`cmd.exe` 与 PowerShell 启动；首个提示符无黑屏、CPR 正常；中文/emoji、TUI 应用、resize、Ctrl+C；关闭单 Tab 与 host 崩溃清理不阻塞/无残留；UI 正常退出后 host 与 PTY 存活并通过 IPC 重连；连续创建/关闭 ≥ 50 次；诊断可报告 ConPTY 组件版本。
- 发布门禁：若后续发现某个较早的 1903+ 版本存在阻断缺陷，必须将最低基线提高到已实测通过的版本（例如 22H2/build 19045），并同步 NFR-01、平台矩阵、安装器/打包说明、CI/发布烟雾测试和发布说明；不得宣称未验证版本可通过，也不得回退 winpty。

### 20.2 Q-13～Q-14 决策记录

#### Q-13：CLI 历史会话发现与原生恢复协议

- 决策：首期只支持 Claude、Codex、OpenCode。Rust 只读解析 Claude/Codex 本机元数据文件，并仅在检测到 `opencode` 时执行固定列表命令；前端不直接访问文件系统。所有会话按规范化工作目录精确匹配，Windows 大小写不敏感。
- 恢复：不实现自研消息仓库或聊天 UI。“继续对话”即打开一个新 PTY（或激活已存在的匹配 Tab），在默认 shell 中发送固定安全命令：Claude `claude --resume <id>`、Codex `codex resume <id>`、OpenCode `opencode --session <id>`。标题、别名和消息正文永不拼入命令。
- 持久化边界：`conversations.json` 只保存应用内偏好；`savedLayout` 可保存经过校验的 `cliConversationId`，运行期 `sessionId` 仍不持久化。布局快照恢复并命中持久 host 的原会话时，不重复执行 CLI 命令；仅在会话不存在/已退出、需要新建 PTY 时重新执行原生 resume，而不是退回普通 CLI 启动。
- 失败处理：单个 Provider 的存储或 CLI 查询失败不影响其他 Provider；OpenCode 未安装或命令失败时静默跳过并保留 Claude/Codex 结果；会话列表错误在侧栏显示并提供重试。解析设字节上限，损坏 JSONL 行跳过。
- 验收：覆盖 Claude/Codex/OpenCode fixture、cwd 匹配、子会话过滤、恢复命令安全校验、打开已有 Tab 不重复创建 PTY、切换工作区旧响应不覆盖，以及 Windows 安装包内对实际本机 CLI 的烟雾验证。

#### Q-14：隐藏与永久删除语义

- 决策：列表菜单中的默认清理动作是“隐藏（保留本机历史）”，只在 `conversations.json` 记录 `hidden=true`；可在“显示已隐藏”中恢复，不改动 Provider 目录。
- 永久删除是独立显式动作：仅 Codex 与 OpenCode 开放，分别执行 `codex delete --force <uuid>` 与 `opencode session delete <id>`，必须二次确认；执行前校验 Provider 与会话 ID，且目标会话已打开时要求先关闭终端。Claude 没有官方删除命令，因此禁用并返回 `UNSUPPORTED`。
- 理由：应用不应直接删除用户的原生历史文件，也不应把“不想在列表里看到”误当成“永久销毁”。官方 CLI 命令保留 Provider 自己的索引、锁和清理语义。
- 验收：隐藏/取消隐藏不改变原生文件；永久删除失败可见且不误删应用偏好以外内容；Claude 在 UI 与后端均不能进入删除路径；已打开会话不能触发永久删除。

### 20.3 Q-15 决策记录

#### Q-15：CLI 系统通知与重装占用处理

- 通知协议：不解析 Claude/Codex/OpenCode 私有输出，只消费终端显式序列。OSC 7501 用于结构化状态（blocked/done/error/clear 及可选标题/消息/应用名）；OSC 9、OSC 777 和 BEL 兼容现有 CLI 与终端习惯。OSC 9;4 进度序列不当作通知。OSC 7501 的 `?` 探测只在会话运行中回复，回复使用与请求相同的 BEL/ST 终止符。
- 通知路由：默认开启；窗口失焦/隐藏/最小化，或窗口聚焦但来源 Tab 不在前台时发送；当前活动 Tab 且窗口聚焦时不打扰。按通知键 5 秒、按会话 1.5 秒去重；通知文本清洗控制字符和双向控制符并截断；不持久化。
- 权限与能力：使用 `@tauri-apps/plugin-notification` 2.8.1 与 `tauri-plugin-notification` 2.8.1；capability 只授予 `is-permission-granted`、`request-permission`、`notify`。权限懒申请，失败记录诊断，不阻塞终端。
- 边界：Kitty OSC 99 暂不支持；UI 真正退出后仅持久 host 存活时不发系统通知。两者均作为后续可扩展项，不改变终端协议与持久化模型。
- 重装占用：Windows NSIS 安装/卸载前钩子读取 `$INSTDIR`，仅匹配可执行路径位于该目录内的进程（包括 aiTerm、Node terminal-host、OpenConsole 等），排除安装器/卸载器自身 PID；32 位 NSIS 通过 `$WINDIR\Sysnative\...\powershell.exe` 调用 64 位 PowerShell。交互模式在发现进程时提示重新安装/卸载会关闭应用及后台终端会话；确认后强制结束并轮询等待（上限 8 秒）；静默模式自动执行；超时或检查失败则中止并显示明确原因。该处理替代依赖 Restart Manager 关闭隐藏到托盘的 aiTerm，避免 `node.exe`/`node-pty`/ConPTY 文件占用导致安装失败。
- 验收：覆盖通知解析/去重/路由/快照不重放/attach 实时转发自动化测试，以及 Windows 安装包在应用运行、仅后台 host 运行、静默安装、取消确认和无法关闭进程场景下的人工烟雾测试；32 位 NSIS 钩子真实进程烟雾已通过（安装目录内 64 位 Node 被关闭、目录外 Node 不受影响）；macOS 验证首次权限申请与后台 Tab 提醒。
