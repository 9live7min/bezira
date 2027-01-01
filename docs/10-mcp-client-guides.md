# 外部 AI 客户端接入 Vector MCP 完整指南

**文档编号**：Deliverables 7, 8, 9, 10 (`docs/10-mcp-client-guides.md`)  
**覆盖源码**：[`packages/mcp-client/src/client-installer.ts`](../packages/mcp-client/src/client-installer.ts)、[`packages/mcp-client/src/presets.ts`](../packages/mcp-client/src/presets.ts)、[`packages/mcp-server/src/runtime-discovery.ts`](../packages/mcp-server/src/runtime-discovery.ts)、[`scripts/mcp-stdio.ps1`](../scripts/mcp-stdio.ps1)、[`scripts/mcp-http.ps1`](../scripts/mcp-http.ps1)

---

## 1. 启动脚本与双传输接入架构

在将外部 AI 客户端接入 Vector Studio 之前，请先在仓库根目录完成编译构建（确保 `packages/mcp-server/dist/cli-stdio.js` 与 `packages/mcp-server/dist/cli-daemon.js` 已生成）：

```powershell
pnpm install
pnpm build
```

Vector MCP Server 提供两种标准传输模式，并支持与运行中的 Vector 桌面端 / Web 调试守护进程自动实时联动：

### 1.1 `stdio` 模式（大多数本地桌面 AI 客户端首选）

```powershell
# 方式 A：通过 PowerShell 包装脚本（推荐）
.\scripts\mcp-stdio.ps1
# 可选参数：
.\scripts\mcp-stdio.ps1 -File "C:\path\to\project.gfxproj"
.\scripts\mcp-stdio.ps1 -Local   # 强制跳过实时 GUI 守护进程，纯本地无头运行

# 方式 B：直接通过 Node 启动（无额外 shell 进程开销，适合写入各客户端配置）
node "<path-to-Vevtor>/packages/mcp-server/dist/cli-stdio.js"
```

**实时画布自动发现机制（`runtime-discovery.ts`）**：
- `cli-stdio.js` 启动后会检查 `%LOCALAPPDATA%\Vector\runtime.json`（可通过环境变量 `VECTOR_RUNTIME_FILE` 或 `--runtime-file` 覆盖），验证其中记录的 `pid` 是否存活；
- 若 Vector 桌面端（或 `scripts/start-web-dev.ps1 -WithDaemon`）正在运行，则自动通过 WebSocket + `runtime.json` 内置 Bearer Token 连接至 live 守护进程，所有 AI 改动实时同步到画布，`capture_screenshot` 直接截取 live 画布；
- 若未检测到存活 GUI 进程，则无缝降级为本地内存/文件后端（`LocalDocumentBackend`）与 `@napi-rs/canvas` 无头 Skia 渲染。
- `scripts/mcp-stdio.ps1` 将全部诊断信息输出至 `stderr`，严格保证 `stdout` 仅承载纯净 JSON-RPC 帧。

### 1.2 `Streamable HTTP` 模式（本地回环 HTTP + WS 守护进程）

```powershell
# 默认监听 http://127.0.0.1:43110/mcp 与 ws://127.0.0.1:43110/ws
.\scripts\mcp-http.ps1

# 指定端口、初始项目文件或显式启用 Bearer 鉴权
.\scripts\mcp-http.ps1 -HostAddress 127.0.0.1 -Port 43110 -File "C:\path\to\project.gfxproj"
.\scripts\mcp-http.ps1 -RequireAuth -Token "your-secret-token"
```

> **安全边界**：`VectorDaemonServer` 默认严格绑定 `127.0.0.1` 并校验 HTTP `Host` 头防 DNS Rebinding；若通过 `cli-daemon.js --allow-remote` 监听非回环地址，系统强制要求启用 Bearer 认证且禁止关闭。

---

## 2. 安全一键注册工作流（`@vector/mcp-client`）

Vector Studio 桌面端内置 **MCP Manager** 面板，并在 [`packages/mcp-client/src/client-installer.ts`](../packages/mcp-client/src/client-installer.ts) 中实现严格可控的 6 步安全注入闭环，**绝不静默覆盖用户既有全局配置**：

```text
1. detectLocalClients()         检测 5 款客户端可执行文件、配置目录与现有配置文件
2. previewClientRegistration()  解析现有 JSON/TOML、保留全部既有服务、执行内存往返校验并生成 Unified Diff
3. 用户显式确认                  调用 applyClientRegistration() 必须传入 confirmed: true，否则直接拒绝
4. 原子备份                      若目标配置已存在，先原子写入 <configPath>.bak.<timestamp> 原始字节备份
5. 原子写入与落盘回读校验         通过临时文件 + rename 原子替换，回读校验 vector 条目与所有 preservedServers 均无丢失；校验失败自动恢复备份
6. revertClientRegistration()   随时支持按 backupPath 一键无损还原至变更前状态
```

---

## 3. 五款主流 AI 客户端接入配置（可直接复制）

> **路径提示**：以下示例中的 `<path-to-Vevtor>` 请替换为您本机实际克隆/存放仓库的绝对路径；在 JSON 字符串中反斜杠需转义为 `\\`（或使用 `/`）。

### 3.1 Google Antigravity

- **配置文件路径**：`~/.gemini/config/mcp_config.json`（Windows：`%USERPROFILE%\.gemini\config\mcp_config.json`）
- **配置格式**：JSON（顶层 `mcpServers` 对象；修改后可在 **Additional Options (`...`) > MCP Servers** 刷新）

**方案 A：`stdio` 模式（推荐，自动关联运行中的 Vector 桌面端）**
```json
{
  "mcpServers": {
    "vector": {
      "command": "node",
      "args": [
        "<path-to-Vevtor>/packages/mcp-server/dist/cli-stdio.js"
      ]
    }
  }
}
```

**方案 B：`Streamable HTTP` 模式（需先运行桌面端或 `.\scripts\mcp-http.ps1`）**
```json
{
  "mcpServers": {
    "vector": {
      "type": "http",
      "url": "http://127.0.0.1:43110/mcp"
    }
  }
}
```
> 若启用了 `-RequireAuth -Token "<token>"`，在 `"vector"` 中补充 `"headers": { "Authorization": "Bearer <token>" }`。

---

### 3.2 OpenAI Codex

- **配置文件路径**：`~/.codex/config.toml`（Windows：`%USERPROFILE%\.codex\config.toml`）
- **配置格式**：TOML（`[mcp_servers.<name>]` 表；`@vector/mcp-client` 使用 `smol-toml` 解析与序列化，完整保留既有 TOML 配置与服务节）

**方案 A：`stdio` 模式（推荐）**
```toml
[mcp_servers.vector]
command = "node"
args = ["<path-to-Vevtor>/packages/mcp-server/dist/cli-stdio.js"]
enabled = true
```

**方案 B：`Streamable HTTP` 模式**
```toml
[mcp_servers.vector]
url = "http://127.0.0.1:43110/mcp"
enabled = true

# 如服务端启用了 --require-auth，取消注释以下段落：
# [mcp_servers.vector.http_headers]
# Authorization = "Bearer your-secret-token"
```

---

### 3.3 Claude Code

- **配置文件路径**：`~/.claude.json`（Windows：`%USERPROFILE%\.claude.json`）
- **配置格式**：JSON（顶层 `mcpServers` 对象）

**方案 A：`stdio` 模式**
```json
{
  "mcpServers": {
    "vector": {
      "command": "node",
      "args": [
        "<path-to-Vevtor>/packages/mcp-server/dist/cli-stdio.js"
      ]
    }
  }
}
```

**方案 B：`Streamable HTTP` 模式**
```json
{
  "mcpServers": {
    "vector": {
      "type": "http",
      "url": "http://127.0.0.1:43110/mcp"
    }
  }
}
```

---

### 3.4 Claude Desktop

- **配置文件路径**：
  - Windows：`%APPDATA%\Claude\claude_desktop_config.json`
  - macOS：`~/Library/Application Support/Claude/claude_desktop_config.json`
  - Linux：`~/.config/Claude/claude_desktop_config.json`
- **配置格式**：JSON（顶层 `mcpServers` 对象，桌面端本地进程接入首选 `stdio`）

```json
{
  "mcpServers": {
    "vector": {
      "command": "node",
      "args": [
        "<path-to-Vevtor>/packages/mcp-server/dist/cli-stdio.js"
      ]
    }
  }
}
```

> 写入或更新后需完全退出并重启 Claude Desktop 才会重新加载 MCP 进程。

---

### 3.5 Cursor

- **配置文件路径**：`~/.cursor/mcp.json`（Windows：`%USERPROFILE%\.cursor\mcp.json`）
- **配置格式**：JSON（顶层 `mcpServers` 对象）

**方案 A：`stdio` 模式**
```json
{
  "mcpServers": {
    "vector": {
      "command": "node",
      "args": [
        "<path-to-Vevtor>/packages/mcp-server/dist/cli-stdio.js"
      ]
    }
  }
}
```

**方案 B：`Streamable HTTP` 模式**
```json
{
  "mcpServers": {
    "vector": {
      "type": "http",
      "url": "http://127.0.0.1:43110/mcp"
    }
  }
}
```

---

## 4. Vector 作为 MCP Client 连接外部生态（内置 6 套预设）

除对外暴露 MCP Server 外，Vector Studio 也内置了 `@vector/mcp-client` 管理器（`packages/mcp-client/src/presets.ts`），支持在软件内主动连接其他 MCP 服务并调用工具/读取资源（支持工具级 `allowedTools`/`blockedTools` 策略与脱敏审计日志）：

| `presetId` | 预设名称 | 传输方式 | 默认目标 | 是否需外部前置配置 |
|---|---|---|---|---|
| `vector-local-stdio` | Vector Local MCP (stdio) | `stdio` | `node packages/mcp-server/dist/cli-stdio.js` | 否（仅需 `pnpm build`） |
| `vector-local-http` | Vector Local MCP (Streamable HTTP) | `streamable_http` | `http://127.0.0.1:43110/mcp` | 否（需运行本地守护进程） |
| `figma-mcp-remote` | Figma MCP (Official Remote) | `streamable_http` | `https://mcp.figma.com/mcp` | 是（需 Figma 账号 OAuth / Token） |
| `figma-mcp-desktop-local` | Figma Desktop MCP (Local Dev Mode) | `streamable_http` | `http://127.0.0.1:3845/mcp` | 是（需本机开启 Figma Desktop Dev Mode MCP） |
| `blender-mcp` | Blender MCP | `stdio` | `uvx blender-mcp` | 是（需安装 `uv` 与 Blender 插件，监听 `localhost:9876`） |
| `filesystem-mcp` | Filesystem MCP | `stdio` | `npx -y @modelcontextprotocol/server-filesystem .` | 是（需配置允许访问的目录白名单） |

---

## 5. 诚实的兼容性与验证状态矩阵

Vector 严格区分**自动化协议/配置结构验证**与**真实第三方桌面宿主人工联网握手验证**，不作任何越级宣称：

| 客户端 / 对象 | `clientId` | 配置路径与格式校验 | `.bak` 备份、Diff、写后回读与还原 | 协议级 MCP SDK 端到端测试（`stdio` + `/mcp`） | 外部第三方桌面宿主真实人工交互握手 | 诚实状态标识 |
|---|---|---|---|---|---|---|
| **内置 `@modelcontextprotocol/sdk` Client（测试套件）** | — | — | — | **已通过**（`test-b-mcp-protocol.test.ts`、`test-c`、`test-d`） | — | **已通过自动化测试** |
| **Google Antigravity** | `google-antigravity` | **已通过**（JSON `mcpServers` 往返校验） | **已通过**（`mcp-client.test.ts`） | 基于标准 MCP 协议已通过 | **未自动实测**（依赖宿主本地登录与界面触发） | **存在已知限制** (`verified_format` / `detected_unverified`) |
| **OpenAI Codex** | `openai-codex` | **已通过**（`smol-toml` `[mcp_servers.vector]` 往返校验） | **已通过**（`mcp-client.test.ts`） | 基于标准 MCP 协议已通过 | **未自动实测**（依赖本机 `codex` 登录态与实时会话） | **存在已知限制** (`verified_format` / `detected_unverified`) |
| **Claude Code** | `claude-code` | **已通过**（JSON `mcpServers` 往返校验） | **已通过**（`mcp-client.test.ts`） | 基于标准 MCP 协议已通过 | **未自动实测**（依赖本机 `claude` CLI 授权与实跑） | **存在已知限制** (`verified_format` / `detected_unverified`) |
| **Claude Desktop** | `claude-desktop` | **已通过**（Win/macOS/Linux 路径与 JSON 往返校验） | **已通过**（`mcp-client.test.ts`） | 基于标准 MCP 协议已通过 | **未自动实测**（需手动重启 Claude Desktop 验证） | **存在已知限制** (`verified_format` / `detected_unverified`) |
| **Cursor** | `cursor` | **已通过**（JSON `mcpServers` 往返校验） | **已通过**（`mcp-client.test.ts`） | 基于标准 MCP 协议已通过 | **未自动实测**（需在 Cursor Settings → MCP 手动刷新验证） | **存在已知限制** (`verified_format` / `detected_unverified`) |

---

## 6. 常见故障排查（Troubleshooting）

1. **客户端提示找不到 `cli-stdio.js` 或立即退出**
   - 确认已在仓库根目录运行 `pnpm build`，检查 `packages/mcp-server/dist/cli-stdio.js` 存在。
   - 检查 `node` 是否在系统 `PATH` 中（某些 GUI 客户端不会继承用户 PowerShell Profile 中的 PATH，可将 `"command"` 改为 `node.exe` 的完整绝对路径，例如 `"C:\\Program Files\\nodejs\\node.exe"`）。
2. **AI 改动没有实时出现在打开的 Vector 桌面窗口中**
   - 调用 `get_document_info`，检查返回字段 `liveDaemonConnected` 是否为 `true`。
   - 若为 `false`，请确认 Vector 桌面端或 `.\scripts\start-web-dev.ps1 -WithDaemon` 已启动，并检查 `%LOCALAPPDATA%\Vector\runtime.json` 是否存在且其中 `pid` 对应存活进程；不要在 `cli-stdio.js` 参数中传入 `--local`。
3. **Streamable HTTP 返回 `403 Forbidden: invalid Host header`**
   - 守护进程内置防 DNS Rebinding 保护，仅允许 `Host` 头为 `127.0.0.1`、`localhost` 或 `[::1]` 的请求；请避免通过未经配置允许的自定义域名反代访问。
4. **Streamable HTTP 返回 `401 Unauthorized`**
   - 启动守护进程时启用了 `--require-auth`；请在客户端请求头中附带 `Authorization: Bearer <token>`（OpenAI Codex TOML 使用 `[mcp_servers.vector.http_headers]`）。
5. **端口 `43110` 已被占用**
   - 可能是另一个 Vector 桌面实例或旧守护进程正在运行；可关闭重复实例，或通过 `.\scripts\mcp-http.ps1 -Port 43111` 切换端口并同步更新客户端 URL。
6. **配置注入提示“Existing JSON/TOML config is invalid”**
   - 出于安全原则，`client-installer.ts` 拒绝覆盖语法已损坏的宿主配置文件；请先手动修复对应 JSON/TOML 文件的语法错误，或从同目录下的 `.bak.<timestamp>` 备份还原后再重试。
