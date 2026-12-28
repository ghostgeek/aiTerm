# aiTerm 0.1.0 P0 本机验证记录

验证日期：2026-12-25

## 环境

| 项目 | 结果 |
|---|---|
| 操作系统 | Windows 10 Pro `10.0.19045` x64 |
| Node.js | `v24.22.3` |
| terminal-host | `0.1.0` |
| node-pty | `1.1.0` |
| 随包 ConPTY | `1.23.251008001` |
| Rust | `1.101.0` |

## 自动化结果

- `npm run typecheck`：通过。
- `npm run test --workspace terminal-host`：8 个测试文件、29 项测试全部通过，包含协议、重放、输出合批、会话流控、管理器和真实 `node-pty` 集成测试。
- `npm run build:host`：通过，产物为 `terminal-host/dist/terminal-host.mjs`。
- `npm run smoke:host`：通过真实 `cmd.exe` 的创建、echo、ACK、kill 与 shutdown；主动 kill 时 `exitCode` 为 1，属于预期。
- `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`：通过。
- `cargo test --manifest-path src-tauri/Cargo.toml`：3 项测试全部通过，包含 Rust → Node sidecar → PTY → 输出事件 → shutdown 全链路。
- `npm run tauri -- build --debug --no-bundle`：通过，生成 `src-tauri/target/debug/aiterm.exe`。

## ConPTY 矩阵

原始报告：[`windows-x64-matrix.json`](windows-x64-matrix.json)

执行命令：

```powershell
node terminal-host/scripts/p0-matrix.mjs --cycles=50 --concurrency=9 --out=docs/perf/0.1.0/p0/windows-x64-matrix.json
```

结果：`ok: true`，总耗时约 67.3 秒。

| 用例 | 结果 |
|---|---|
| init 握手与版本信息 | 通过 |
| `cmd.exe` 启动、echo、resize 至 110×32 | 通过 |
| UTF-8 中文与 emoji | 通过 |
| PowerShell 启动与输出 | 通过，退出码 0 |
| 9 个并发会话 | 通过，批量关闭最大耗时约 77 ms |
| 连续创建/关闭 50 次 | 通过，约 53.8 秒 |

## 未关闭项

- 当前 P0 实机为 Windows 10 build `19045`；最低基线已定版为 Windows 10 1903+ x64，1809 不再作为支持或验收项。如发布声明支持 1903 最低版本，仍需在发布前补充该代表版本的验证。
- 尚未验证首输出无黑屏/CPR、TUI、Ctrl+C、Job Object 完整进程树回收和强杀 host 后无残留。
- 尚未在 macOS 12+ Apple Silicon 上验证 Node 24、`node-pty` 原生模块、默认 shell、签名启动和 IME。
- 尚未在 Ubuntu 22.04 上验证 `node-gyp` 构建与 glibc 基线。
- 尚未执行 4/9 终端持续输出 10 分钟、超过 4 个终端继续新增/关闭、IME/DPI 变化、空状态/首终端 RSS 与首终端延迟测量。
- 尚未将 Node 24、`terminal-host`、`node-pty` 和 ConPTY 组件接入正式 Tauri bundle staging。
