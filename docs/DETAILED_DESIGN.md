# SuperCodex Studio 详细设计文档（Detailed Design）

> **关联需求基线**：`PRD.md` (v1.0.0)、`ARCHITECTURE.md`（MCP SuperAssistant G 架构契约）  
> **目标仓库形态**：独立跨平台桌面应用仓库 `supercodex-studio`（彻底剥离 Chrome/Firefox 扩展构建链）  
> **目标操作系统**：Windows 10/11 (`x64`/`arm64`)、macOS 13+ (`arm64`/`x64`)、Linux (`x64`/`arm64`)  
> **设计原则**：KISS（简洁至上，零冗余胶水层）、第一性原理、防竞态契约 100% 承接、零 `node-gyp` 原生编译负担

---

## 目录

1. [系统工程架构与资产迁移设计](#1-系统工程架构与资产迁移设计)
2. [多视图窗口管理与纯净会话详细设计](#2-多视图窗口管理与纯净会话详细设计)
3. [跨进程类型化 IPC 协议详细设计](#3-跨进程类型化-ipc-协议详细设计)
4. [聊天页协议闭环引擎（Chat Engine）详细设计](#4-聊天页协议闭环引擎chat-engine详细设计)
5. [`RuntimeSupervisor` 与内嵌 WebCodex 详细设计](#5-runtimesupervisor-与内嵌-webcodex-详细设计)
6. [`UnifiedMcpHub` 多协议聚合网关详细设计](#6-unifiedmcphub-多协议聚合网关详细设计)
7. [原生预览分屏与 `PreviewBrowserTools` 详细设计](#7-原生预览分屏与-previewbrowsertools-详细设计)
8. [内置 RTK 集成与省流统计详细设计](#8-内置-rtk-集成与省流统计详细设计)
9. [三端（Windows / macOS / Linux）系统级适配详细设计](#9-三端windows--macos--linux系统级适配详细设计)
10. [数据持久化 Schema、安全防线与可观测性设计](#10-数据持久化-schema安全防线与可观测性设计)

---

## 1. 系统工程架构与资产迁移设计

### 1.1 核心技术栈清单

为杜绝跨平台 C++ 原生模块（`node-gyp`）在三端带来的构建脆弱性，全栈选型均遵循**纯 JS/TS + 预编译独立 Rust 二进制 + Electron/Node 22 原生内置 API** 原则：

| 层次 | 选型与版本基线 | 选型依据（KISS 原则） |
| --- | --- | --- |
| **桌面运行时** | `Electron ^35.x`（内置 Chromium + Node.js 22） | 提供统一的 `BaseWindow` + 多 `WebContentsView`、原生 `safeStorage` 凭据加密与 Node 22 内置 `node:sqlite` |
| **构建与打包** | `pnpm 9.15` + `electron-vite ^3.x` + `electron-builder ^26.x` | 天然支持 `main` / `preload` / `renderer` 三入口极速构建，替代原仓库 12 个子包的复杂 Turborepo 扩展管线 |
| **前端与状态** | `React 19.3` + `Zustand 5.1` + `TailwindCSS 3.4` + `TypeScript 5.9` | 与原项目技术栈完全同构，UI 组件、i18n 与 Store 逻辑可直接无损平移 |
| **MCP 核心 SDK** | `@modelcontextprotocol/sdk ^1.32.2` + `zod ^4.6` | Node 主进程直接使用官方内置的 `StreamableHTTPClientTransport`（支持 `requestInit.headers`）、`StdioClientTransport`、`SSEClientTransport`、`WebSocketClientTransport`，零第三方 Proxy |
| **系统级 FFI（仅 Win）** | `koffi ^2.x`（预编译零 `node-gyp` FFI） | 在 Windows 下以不到 40 行代码绑定 Win32 Job Object（`KILL_ON_JOB_CLOSE`），主进程崩溃时由内核瞬时回收整棵子进程树 |
| **内嵌原生工具链** | `webcodex`、`webcodex-server`、`webcodex-runner` (v0.5.1+)、`rtk` | 独立进程运行，通过标准 HTTP `/mcp` 与 CLI/配置文件通信，与宿主内存完全解耦 |

### 1.2 独立仓库目录结构

```text
supercodex-studio/
├── electron.vite.config.ts              # main / preload(3入口) / renderer 构建配置
├── electron-builder.yml                 # Win(NSIS/MSI/zip) / macOS(DMG/zip) / Linux(AppImage/deb/rpm) 配置
├── package.json
├── scripts/
│   ├── fetch-binaries.mjs               # 按平台拉取并校验 SHA256 的 webcodex + rtk 预编译包（默认仅拉当前宿主机）
│   └── generate-notices.mjs             # 生成 GPL-3.0 + Apache-2.0 + MIT 第三方开源许可清单
├── resources/
│   ├── icons/                           # icon.ico / icon.icns / icon.png / tray-template.png
│   ├── apparmor/supercodex-studio       # Ubuntu 24.04+ AppArmor profile
│   └── bin/<platform>-<arch>/           # webcodex, webcodex-server, webcodex-runner, rtk(.exe)
├── src/
│   ├── shared/                          # 三端进程零 Node/DOM 耦合的纯类型与算法层
│   │   ├── ipc/channels.ts              # 全量 IPC 通道名与请求/响应/广播强类型契约
│   │   ├── constants/timeouts.ts        # 120s / 8s / 133s / 138s 分层超时常量
│   │   ├── mcp/error-classifier.ts      # McpToolErrorMeta 边界错误分类器
│   │   ├── instructions/                # Full / Compact / Remind 生成器、webcodexInstructions、rtkInstructions
│   │   ├── i18n/                        # 中英双语词典与轻量翻译函数 t()
│   │   └── schemas/config.schema.ts     # 持久化配置文件的 Zod Schema 定义
│   ├── chat-engine/                     # 抽离自原 pages/content 的网页对话协议闭环内核（纯 DOM + IPC 抽象）
│   │   ├── index.ts                     # 聊天视图注入引导入口
│   │   ├── bridge/chat-ipc-bridge.ts    # 替代原 ContextBridge，对接 chat-preload 受控 IPC
│   │   ├── mcp/local-mcp-facade.ts      # 本地分流门面（元工具 / 未知工具纠错 / IPC 转发）
│   │   ├── mcp/meta-tools.ts            # tool_lookup / get_tool_schema 与前缀归一化
│   │   ├── render-prescript/            # MutationObserver、jsonFunctionParser、functionBlock、functionResult
│   │   ├── provenance/                  # spaNavigation、conversationRoute、gemini/aistudio/chatgpt TurnGate
│   │   ├── recovery/                    # geminiRecoveryBudget、geminiShorthandRecovery、geminiRecoveryAuthority
│   │   ├── services/                    # AutomationService（合批与 ComposerSnapshot 保护）、InputChipManager
│   │   ├── adapters/                    # BaseAdapter 及 Gemini / AI Studio(含 Apps) / ChatGPT / Claude 等 15+ 适配器
│   │   └── main-world/                  # 按需注入 Page World 的最小编辑器访问桥（如 CodeMirror 读写脚本）
│   ├── preload/
│   │   ├── chat-preload.ts              # 挂载于 AI 聊天 WebContentsView：启动 chat-engine（不向 window 暴露特权）
│   │   ├── preview-preload.ts           # 挂载于本地预览 WebContentsView：采集 Console/UncaughtError 供 browser_* 读取
│   │   └── shell-preload.ts             # 挂载于桌面壳层 UI：通过 contextBridge.exposeInMainWorld('studioApi', ...) 暴露管理接口
│   ├── main/
│   │   ├── index.ts                     # Electron 应用生命周期、单实例锁、托盘初始化与优雅退出总控
│   │   ├── window/
│   │   │   ├── workspace-window.ts      # BaseWindow 与三区 WebContentsView 动态矩形布局引擎
│   │   │   ├── clean-session.ts         # persist:ai-workspace 纯净 Chrome UA / Sec-CH-UA 清洗与 Cookie 导入器
│   │   │   └── tab-manager.ts           # AI 对话标签组与工作区预览标签组的生命周期隔离管理
│   │   ├── ipc/ipc-router.ts            # 主进程 IPC 注册、来源 WebContents 权限校验（防聊天页越权调用管理接口）
│   │   ├── runtime/
│   │   │   ├── runtime-supervisor.ts    # 内嵌 WebCodex 状态机（Bootstrap、端口探测、按序拉起、退避重启）
│   │   │   ├── config-renderer.ts       # webcodex.env、runner.toml 与 project_registry_dir 原子生成器
│   │   │   ├── job-tracker.ts           # 活跃异步 Job 轮询/跟踪与手动 stop_job 执行器
│   │   │   ├── shell-env.ts             # macOS/Linux 登录 Shell PATH 嗅探与 Windows 注册表 PATH 合并
│   │   │   └── process-guard.ts         # Win32 Job Object (koffi) 与 Unix 进程组零孤儿守护封装
│   │   ├── mcp-hub/
│   │   │   ├── unified-mcp-hub.ts       # 多上游 MCP Client 连接池、工具缓存聚合与命名空间路由器
│   │   │   └── upstream-client.ts       # 单上游连接封装（StreamableHTTP 带 Headers / Stdio / SSE / WS + 8s 探活）
│   │   ├── browser-tools/
│   │   │   ├── preview-browser-tools.ts # 12 个 browser_* 工具定义、只读/交互门控与物理隔离校验
│   │   │   └── page-extractor.ts        # 迁移自原 extractor.ts 的页面正文、交互元素快照与动作序列脚本
│   │   ├── rtk/
│   │   │   └── rtk-stats-reader.ts      # 基于 node:sqlite 只读查询本机 RTK history.db 的省流统计服务
│   │   ├── migration/
│   │   │   └── legacy-migrator.ts       # Win 计划任务 / macOS LaunchAgent / Linux systemd 检测、配置导入与停用
│   │   └── storage/
│   │       ├── config-store.ts          # 串行写入队列、原子写盘（write-file-atomic 语义）与变更广播
│   │       ├── secret-vault.ts          # safeStorage 加密凭据存储 + Unix 0600 / Windows ACL 校验
│   │       └── log-manager.ts           # 10MB×3 滚动日志与一键导出排障包正则脱敏引擎
│   └── renderer/                        # 桌面原生壳层 UI（React 19）
│       ├── App.tsx
│       ├── stores/                      # workspace.store、mcp.store、jobs.store、ui.store
│       └── components/
│           ├── TopTabBar/               # AI 标签栏 + 新建站点面板 + 预览分屏开关
│           ├── ControlSidebar/          # 5 页签固定侧栏（Workspace / Tools & Hub / Jobs & RTK / Instructions / Logs）
│           ├── OnboardingModal/         # 首次启动 30 秒零配置选目录引导
│           └── MigrationBanner/         # 旧版脚本环境一键迁移提示条
└── tests/
    ├── unit/                            # 解析器、轮次门禁、指令生成、命名空间路由、错误分类、脱敏单测
    ├── dom/                             # 模拟 Gemini / AI Studio / ChatGPT 流式 DOM 突变与合批回归测试
    └── e2e/                             # Electron 真实启动 + 本地临时目录 WebCodex 端到端闭环验收测试
```

### 1.3 原仓库资产抽离与迁移映射表

| 原仓库路径（`MCP-SuperAssistant-G`） | 处置策略 | 新仓库目标路径（`supercodex-studio`） | 关键改造点 |
| --- | --- | --- | --- |
| `packages/shared/lib/mcpToolTimeout.ts` | **原样保留** | `src/shared/constants/timeouts.ts` | 保持 `120_000 / 8_000 / 133_000 / 138_000` 毫秒契约不变 |
| `packages/shared/lib/mcpToolError.ts` | **原样保留** | `src/shared/mcp/error-classifier.ts` | 保持 `-32602` 与 Streamable HTTP `400` 严格外层 JSON-RPC 分类 |
| `packages/shared/lib/i18n` & `custom-instructions.ts` | **保留精简** | `src/shared/i18n/` & `src/shared/instructions/` | 增补项目管理、Job 监控、RTK 省流与运行时状态中英词条 |
| `pages/content/src/render_prescript/` | **核心迁移** | `src/chat-engine/render-prescript/` | 历史记录存储由 `chrome.storage` 替换为 `chat-ipc-bridge` 内存+本地存储 |
| `pages/content/src/render_prescript/src/provenance/` | **原样保留** | `src/chat-engine/provenance/` | 完整保留 `spaNavigation` 与 Gemini/AI Studio/ChatGPT 全部 Turn Gate |
| `pages/content/src/services/automation.service.ts` | **核心迁移** | `src/chat-engine/services/automation.service.ts` | 偏好开关与启用工具集改为从 `chat-preload` 同步快照读取 |
| `pages/content/src/services/input-chips.ts` | **原样保留** | `src/chat-engine/services/input-chips.ts` | 零改动复用芯片挂载、会话代际清理与快捷键合入逻辑 |
| `pages/content/src/plugins/adapters/*` | **核心迁移** | `src/chat-engine/adapters/` | 移除 `PluginContext.chrome` 字段，统一注入轻量 `ChatHostContext` |
| `pages/content/src/components/sidebar/Instructions/*` | **迁移共享** | `src/shared/instructions/` | 提取纯函数供主进程（自愈指令拼装）与壳层侧栏（手动插入）共用 |
| `pages/content/src/components/sidebar/*` (UI 组件) | **重构升级** | `src/renderer/components/ControlSidebar/` | 剥离 Shadow DOM 注入与 `setupSidebarRecovery` 轮询，升级为桌面原生侧栏 |
| `pages/content/src/core/context-bridge.ts` | **重写瘦身** | `src/chat-engine/bridge/chat-ipc-bridge.ts` | 删去 MV3 `receiving end does not exist` 冷启动重试与扩展 ID 探活，直走 `ipcRenderer.invoke` |
| `chrome-extension/src/mcpclient/` | **重构升级** | `src/main/mcp-hub/` | 升级为多上游并发连接池，为 `StreamableHTTPClientTransport` 补齐 `requestInit.headers` 并新增 `StdioClientTransport` |
| `chrome-extension/src/background/browser-tools/` | **核心迁移** | `src/main/browser-tools/` | `chrome.tabs`/`chrome.scripting` 替换为预览标签组 `WebContents` 执行，新增 `browser_console_logs` 与 `browser_screenshot_tab` |
| `scripts/webcodex/start-mcp-webcodex*.mjs` | **吸收废弃** | `src/main/runtime/` & `src/main/migration/` | 端口探测与进程清理逻辑融入主进程；原脚本服务名转入 `legacy-migrator.ts` 用于检测停用 |
| `chrome-extension/manifest.ts`、`packages/hmr`、`zipper` | **彻底废弃** | — | 扩展打包专有基础设施，独立桌面仓库不再需要 |

---

## 2. 多视图窗口管理与纯净会话详细设计

### 2.1 `BaseWindow` + 多 `WebContentsView` 空间合成架构

放弃在 HTML 内使用 `<webview>` 标签（Electron 官方不推荐、性能与隔离性较差），统一采用 Electron 现代 **`BaseWindow` + 原生 `WebContentsView` 图层合成**：

```text
BaseWindow (主窗口)
 ├── ShellWebContentsView (底层全窗口铺满：承载顶栏高 44px、底栏高 26px、右侧控制侧栏宽 320px/可折叠为 0)
 ├── ActiveChatWebContentsView (左中主工作区矩形：承载当前选中的 AI 聊天网页，后台 AI 标签 detach 但保持存活以继续接收流式输出)
 └── ActivePreviewWebContentsView (可选右中分屏矩形：开启预览分屏时与 ChatView 按可拖拽比例分割，默认 55% : 45%)
```

**矩形布局计算公式（`WorkspaceWindow.recalculateBounds()`）**：
设窗口内容区宽高为 `(W, H)`，顶栏高度 `H_top = 44`，底栏高度 `H_bottom = 26`，侧栏当前宽度 `W_side ∈ {0, 320}`，预览分屏比例 `alpha ∈ [0.25, 0.75]`（未开启分屏时 `alpha = 0`）：
- 可用工作区高度：`H_work = max(200, H - H_top - H_bottom)`
- 可用工作区总宽：`W_work = max(400, W - W_side)`
- **AI 聊天视图 Bounds**：`{ x: 0, y: 44, width: Math.round(W_work * (1 - alpha)), height: H_work }`
- **预览分屏视图 Bounds**（当 `alpha > 0`）：`{ x: chatWidth + 1, y: 44, width: W_work - chatWidth - 1, height: H_work }`
- **弹窗遮罩避让机制**：当原生壳层 UI 打开模态框（如「首次启动引导」「添加外部 MCP 配置弹窗」「设置弹窗」）时，壳层通知主进程临时将子视图隐藏或截图占位（或将模态框放置在侧栏抽屉内），避免原生 `WebContentsView` 遮挡 React DOM 弹层。

### 2.2 纯净 Chromium 会话分区与 Google OAuth 登录兼容设计

`src/main/window/clean-session.ts` 在应用 `app.whenReady()` 阶段初始化两个严格分离的持久化 Session 分区：

1. **`persist:ai-workspace`（AI 聊天标签组专用分区）**：
   - **标准 Chrome UA 归一化**：读取当前 Electron 内置的真实 `process.versions.chrome`（例如 `134.0.6998.88`），按宿主机平台构造同版本标准桌面 Chrome User-Agent（剔除 `SuperCodexStudio/...` 与 `Electron/...` 字符串），调用 `aiSession.setUserAgent(cleanChromeUA)`。
   - **Client Hints 请求头对齐**：通过 `aiSession.webRequest.onBeforeSendHeaders` 修正 `Sec-CH-UA` 与 `Sec-CH-UA-Full-Version-List`，使其与内置 Chromium 主版本号完全一致，不包含 `Electron` 品牌项，避免 Google Accounts / Cloudflare Turnstile 因 UA 与 Client Hints 不自洽判定异常客户端。
   - **OAuth 弹窗同分区承接**：拦截聊天视图的 `setWindowOpenHandler`——对于 `accounts.google.com`、`auth.openai.com`、`github.com/login` 等认证弹窗 URL，自动创建共享同一 `persist:ai-workspace` Session 与同一 `cleanChromeUA` 的受控子 `BrowserWindow`（禁用 Node 集成），完成 OAuth 回调后自动关闭并刷新主聊天视图登录态；对于普通外链则调用 `shell.openExternal` 或在预览标签组打开。
   - **WebAuthn / Passkey 透传**：保持 Chromium 原生 FIDO2 / 系统通行密钥弹窗开启，支持 Google / GitHub 硬件密钥与 Touch ID / Windows Hello 登录。
2. **`persist:preview-sandbox`（本地预览标签组专用分区）**：
   - 与 `persist:ai-workspace` 的 Cookie、LocalStorage、IndexedDB **物理隔离**。即使模型在预览标签页打开外部第三方网页，该页面也绝无可能共享用户的 Google / ChatGPT 登录 Cookie。
3. **系统浏览器会话导入器（P1 兜底模块 `CookieImporter`）**：
   - 仅在用户于「设置 → 登录辅助」点击导入并指定域名（如 `.google.com`）时按需触发：定位本机 Chrome / Edge 默认 Profile 的 Cookies SQLite（只读拷贝至内存临时库读取），调用系统级授权（macOS Keychain `Chrome Safe Storage`、Windows DPAPI、Linux `libsecret`）解密对应域名 Cookie 后通过 `aiSession.cookies.set()` 注入 `persist:ai-workspace`，用后立即清零内存缓冲。

---

## 3. 跨进程类型化 IPC 协议详细设计

### 3.1 Preload 权限三权分立模型

主进程 `IpcRouter` 对每一条 `ipcMain.handle` 调用强制校验 `event.sender`（发送方 `WebContents.id`）所属角色，越权调用直接抛出 `IPC_FORBIDDEN` 并记录安全告警：

| 发送方角色 | 对应 Preload | 允许调用的 IPC 命名空间 | 严禁访问的能力 |
| --- | --- | --- | --- |
| **Shell UI**（桌面顶栏/侧栏） | `shell-preload.ts` | `workspace:*`、`runtime:*`、`mcp:*`、`tabs:*`、`jobs:*`、`rtk:*`、`logs:*`、`migration:*` | 不加载任何外部不可信 URL（仅加载打包内 `app://shell/index.html`） |
| **Chat View**（AI 聊天网页） | `chat-preload.ts` | **仅限** `chat:get-snapshot`、`chat:call-tool`、`chat:record-execution`、`chat:notify-turn-state` | **严禁**调用 `workspace:add-project`、`runtime:*`、`mcp:update-server`、读取 Token 或操作其他标签 |
| **Preview View**（本地预览页） | `preview-preload.ts` | **仅限** `preview:report-console-entry`（单向上报控制台错误） | 无任何请求类 IPC 权限 |

### 3.2 核心 IPC Channel 类型契约（`src/shared/ipc/channels.ts`）

```typescript
import type { McpToolErrorMeta } from '../mcp/error-classifier';

/** 统一工具描述符（由 UnifiedMcpHub 聚合 WebCodex + 第三方 MCP + PreviewBrowserTools 产出） */
export interface AggregatedTool {
  /** 最终暴露给模型的唯一名称（如 "read_files" 或 "github__create_issue"） */
  name: string;
  /** 原始上游工具名 */
  originalName: string;
  /** 归属源标识："builtin:webcodex" | "builtin:browser" | `ext:${string}` */
  sourceId: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** 压缩序列化后的 JSON Schema，供 get_tool_schema 本地秒回 */
  compactSchemaJson: string;
  enabled: boolean;
}

/** 同步给所有活跃 Chat View 隔离世界的只读快照 */
export interface ChatEngineSnapshot {
  isConnected: boolean;
  automation: {
    autoExecute: boolean;
    autoInsert: boolean;
    autoSend: boolean;
    executeDelayMs: number;
  };
  useRtk: boolean;
  customInstructions: string;
  /** 当前所有可用工具（含已禁用项，用于本地拦截提示“该工具已被禁用” vs “不存在该工具”） */
  tools: AggregatedTool[];
}

/** Chat View 专用最小契约 */
export interface ChatIpcContract {
  'chat:get-snapshot': {
    req: void;
    res: ChatEngineSnapshot;
  };
  'chat:call-tool': {
    req: {
      tabId: string;
      sessionId: string;
      turnId: string;
      callId: string | number;
      toolName: string;
      args: Record<string, unknown>;
    };
    res:
      | { ok: true; contentText: string; isBusinessError?: boolean; durationMs: number }
      | { ok: false; errorMessage: string; errorMeta?: McpToolErrorMeta; durationMs: number };
  };
}

/** Shell UI 管理面核心契约 */
export interface ShellIpcContract {
  // 项目与 WebCodex 策略管理
  'workspace:list-projects': { req: void; res: WorkspaceProject[] };
  'workspace:pick-and-add-project': { req: { alias?: string }; res: WorkspaceProject | null };
  'workspace:remove-project': { req: { projectId: string }; res: { ok: boolean } };
  'workspace:set-default-project': { req: { projectId: string | null }; res: { ok: boolean } };
  'workspace:update-policy': { req: Partial<RunnerPolicyConfig>; res: RunnerPolicyConfig };

  // 内嵌运行时与异步 Job 管控
  'runtime:get-status': { req: void; res: RuntimeStatusSnapshot };
  'runtime:restart': { req: void; res: RuntimeStatusSnapshot };
  'runtime:set-mode': { req: RuntimeModeConfig; res: RuntimeStatusSnapshot };
  'jobs:list': { req: void; res: TrackedJobInfo[] };
  'jobs:observe': { req: { jobId: string }; res: { output: string; status: string } };
  'jobs:stop': { req: { jobId: string }; res: { ok: boolean } };

  // Unified MCP Hub 与工具启停
  'mcp:list-upstreams': { req: void; res: McpUpstreamStatus[] };
  'mcp:upsert-upstream': { req: McpUpstreamConfig; res: McpUpstreamStatus };
  'mcp:remove-upstream': { req: { id: string }; res: { ok: boolean } };
  'mcp:import-config-json': { req: { rawJson: string }; res: { importedCount: number } };
  'mcp:set-tool-enabled': { req: { toolNames: string[]; enabled: boolean }; res: void };

  // 向当前活跃 AI 聊天标签页下发指令动作（由侧栏触发 -> 主进程路由至当前 ChatView）
  'tabs:inject-instruction': {
    req: { mode: 'full' | 'compact' | 'remind'; autoSubmit?: boolean };
    res: { injected: boolean; reason?: string };
  };

  // RTK 统计与日志排障
  'rtk:get-stats': { req: void; res: RtkGainSummary };
  'logs:query': { req: { source: LogSource; tailLines: number }; res: string[] };
  'logs:export-diagnostic-zip': { req: void; res: { savedPath: string | null } };
}
```

主进程状态变更时，通过单向广播通道 `push:chat-snapshot-updated`（推送给所有 Chat Views）和 `push:shell-state-updated`（推送给 Shell UI）实时同步，零轮询开销。

---

## 4. 聊天页协议闭环引擎（Chat Engine）详细设计

### 4.1 Isolated Preload 执行模型与 Main World 最小桥接

在 Electron 中，`chat-preload.ts` 运行在开启了 `contextIsolation: true` 和 `sandbox: true` 的 **Isolated World** 中：

1. **为什么 `chat-engine` 直接运行在 `chat-preload` 内？**
   - Isolated Preload 与网页共享同一棵真实 DOM 树（`document`、`MutationObserver`、`HTMLElement.click()` 全部原生可用），但与网页自身的 JavaScript 全局对象（`window`）物理隔离。
   - **安全收益**：无需调用 `contextBridge.exposeInMainWorld` 向网页暴露任何全局函数！聊天站点页面自身的脚本甚至无法感知 `chat-engine` 与 IPC 通道的存在；同时渲染器所需的工具卡片样式注入在卡片各自的 Shadow Root 或受控 `<style>` 内，与宿主样式互不干扰。
2. **编辑器内部实例的 Main World 最小桥接（针对 CodeMirror / ProseMirror）**：
   - 个别站点（如 AI Studio 特定代码编辑框）需要读取挂载在 DOM 节点 JS 属性上的内部编辑器实例。`chat-engine/main-world/editor-accessor.ts` 仅在页面注入一段**纯 DOM 读写无特权脚本**，通过带一次性随机通道前缀的 `CustomEvent`（仅用于编辑器文本插入结果回执，**绝不用于恢复指令或工具调用授权**）完成文本写入。

### 4.2 工具调用本地分流与执行时序

```mermaid
sequenceDiagram
    participant Model as 聊天网页 DOM (AI 流式回复)
    participant Engine as ChatEngine (Isolated Preload)
    participant Main as 主进程 IpcRouter / UnifiedMcpHub
    participant Runtime as 内嵌 WebCodex / PreviewTab

    Model->>Engine: MutationObserver 捕获 <pre>/<code> 流式输出
    Engine->>Engine: jsonFunctionParser 提取 {name, call_id, args}
    Engine->>Engine: TurnGate 核验 (sessionGeneration + turnId + call_id ≠ 历史基线)
    Engine->>Engine: 渲染工具卡片，进入本页串行 Promise 自动点击队列
    Engine->>Engine: LocalMcpFacade.callTool(name, args)
    alt 1. 元工具 (tool_lookup / get_tool_schema，含前缀归一化)
        Engine-->>Engine: 内存快照直接返回压缩 Schema（0ms，不走 IPC）
    else 2. 工具不存在或已被用户禁用
        Engine-->>Engine: 本地立即构造 McpToolErrorMeta(unknown_tool) 与相似工具纠错建议
    else 3. 真实启用的工具 (WebCodex / 第三方 MCP / browser_*)
        Engine->>Main: ipcRenderer.invoke("chat:call-tool") [133s IPC 超时保护]
        Main->>Runtime: SDK callTool [120s 超时] (失败时追加 8s 健康探活)
        Runtime-->>Main: 工具文本输出 或 原始异常
        Main-->>Engine: 返回结果 或 附带可信 McpToolErrorMeta
    end
    Engine->>Engine: 封装 <function_result call_id="..."> 并派发完成事件 [138s 队列兜底解锁]
    Engine->>Engine: AutomationService 攒批等待 (activeToolWork==0 && !adapter.isGenerating())
    Engine->>Engine: 校验 ComposerSnapshot 未被用户手改草稿
    Engine->>Model: InputChipManager 写入结果芯片并调用 adapter.submitForm()
```

### 4.3 桌面侧栏与页内引擎的指令协同

由于控制侧栏移出网页成为桌面原生分栏（Shell UI），当用户在右侧侧栏点击「插入指令（Full / Compact / Remind）」时：
1. Shell UI 调用 `studioApi.invoke('tabs:inject-instruction', { mode: 'compact' })`；
2. 主进程根据当前激活工具表、自定义指令与 `useRtk` 开关，调用共享模块 `src/shared/instructions/` 实时生成指令文本，并向当前前台 `ActiveChatWebContentsView` 发送 `push:inject-instruction`；
3. 该聊天视图内的 `ChatEngine` 调用当前激活站点适配器的 `InputChipManager` 将其挂载为输入框指令芯片（如已有旧指令芯片则原地替换更新）。

---

## 5. `RuntimeSupervisor` 与内嵌 WebCodex 详细设计

### 5.1 零登录首次启动 Bootstrap 与目录布局

应用在系统运行时状态目录（以 macOS `~/Library/Application Support/SuperCodexStudio/runtime/` 为例，三端路径映射见第 9.1 节）维护如下自包含结构：

```text
runtime/
├── local-user-token.enc        # safeStorage 加密后的 256-bit 用户 Bearer Token（回退模式下为 0600 纯文本）
├── runner-token.enc            # safeStorage 加密后的本机 Runner 接入凭据
├── server-data/                # webcodex-server 持久化数据目录 (--data-dir / WEBCODEX_DATA)
├── projects-registry/          # runner.toml 指向的 project_registry_dir（每个已注册项目一份 <project_id>.toml）
├── webcodex.env                # 每次启动前由 ConfigRenderer 原子刷新的 Server 环境文件 (chmod 0600)
└── runner.toml                 # 每次项目/策略变更时由 ConfigRenderer 原子刷新的 Runner 配置文件 (chmod 0600)
```

**零登录初始化（Bootstrap）机制**：
1. 首次启动检测到 `runtime/server-data` 未初始化时，`RuntimeSupervisor` 生成 32 字节高熵十六进制随机串作为初始引导与本机用户凭证，以及稳定本机 `client_id`（如 `local-<8位机器随机UUID>`）。
2. 调用随包内置的 `webcodex` CLI（`resources/bin/<plat>-<arch>/webcodex`）完成服务端数据目录与本地用户/Runner 配对初始化（若上游二进制支持环境变量引导令牌如 `WEBCODEX_BOOTSTRAP_TOKEN` / 本地初始化子命令，则直接以无交互 CLI 参数完成本地签发，全程不发起任何外部互联网请求）。
3. **动态空闲回环端口分配器（`allocateLoopbackPort(preferredPort)`）**：
   - 默认尝试绑定上次成功持久化的 `preferredPort`（初始种子为 `58240`）；
   - 通过 Node `net.createServer()` 尝试在 `127.0.0.1` 监听该端口：若成功则立即释放并返回该端口；若报 `EADDRINUSE`（例如用户机器上跑着其它服务），则传入端口 `0` 由操作系统内核分配空闲临时高端口，持久化新端口并写入 `webcodex.env`。

### 5.2 生成配置文件精确模板（`ConfigRenderer`）

1. **`webcodex.env`（每次拉起 `webcodex-server` 前原子生成，权限 `0600`）**：
   ```ini
   WEBCODEX_BIND=127.0.0.1:58240
   WEBCODEX_DATA="/绝对路径/SuperCodexStudio/runtime/server-data"
   WEBCODEX_PUBLIC_URL=http://127.0.0.1:58240
   WEBCODEX_MCP_COMPACT_SCHEMAS=true
   WEBCODEX_MCP_TEXT_JSON_COMPAT=true
   ```
   > 当用户在高级设置显式开启「允许局域网远程 Runner 接入」时，`WEBCODEX_BIND` 才切换为用户选定的网卡地址或 `0.0.0.0:<port>`，并强制启用独立 Runner 配对令牌校验。

2. **`runner.toml`（项目列表或安全策略变更时原子重写，权限 `0600`）**：
   ```toml
   server_url = "http://127.0.0.1:58240"
   client_id = "local-a1b2c3d4"
   project_registry_dir = "/绝对路径/SuperCodexStudio/runtime/projects-registry"

   [auth]
   token_file = "/绝对路径/SuperCodexStudio/runtime/runner-auth-token"

   [policy]
   allow_raw_shell = true
   allow_cwd_anywhere = false
   allowed_roots = [
     "/Users/dev/workspace/project-alpha",
     "/Users/dev/workspace/project-beta"
   ]
   max_timeout_secs = 3600
   max_output_bytes = 262144
   ```
   - 当用户尚未添加任何项目（`projects.length === 0`）时，`allowed_roots = []`，绝不默认填入用户主目录 `os.homedir()`。
   - 用户在 GUI 添加项目目录 `/Users/dev/workspace/project-alpha` 时，`ConfigRenderer` 先执行**高危根目录拦截校验**（拒绝 `/`、`C:\`、`os.homedir()` 本身、`~/.ssh`、`~/.aws`、`~/.gnupg`），通过后在 `projects-registry/` 下写入对应项目登记文件、更新 `runner.toml` 的 `allowed_roots`，通知 `webcodex-runner` 热重载（或平滑重启 Runner，耗时 < 200ms），随即刷新 `UnifiedMcpHub` 工具目录。

### 5.3 `RuntimeSupervisor` 生命周期状态机

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Bootstrapping: 应用启动 (内置模式)
    Idle --> ExternalConnecting: 应用启动 (外部 Server 模式)
    Bootstrapping --> StartingServer: 端口分配 & webcodex.env 就绪
    StartingServer --> WaitingServerReady: spawn webcodex-server --env-file
    WaitingServerReady --> StartingRunner: GET 127.0.0.1:<port>/mcp 响应就绪
    StartingRunner --> Ready: spawn webcodex-runner --config & Hub 握手成功
    ExternalConnecting --> Ready: 外部 /mcp 鉴权通过
    Ready --> Recovering: Server 或 Runner 意外退出
    WaitingServerReady --> Recovering: 启动超时 (10s) 或提前退出
    Recovering --> StartingServer: 退避等待 (0.5s -> 1s -> 2s -> 5s) 且 60s 内崩溃 <= 4 次
    Recovering --> CircuitBroken: 60s 内连续崩溃 > 4 次 (熔断告警)
    CircuitBroken --> Bootstrapping: 用户点击「手动重启运行时」
    Ready --> Stopping: 应用退出 / 切换模式
    Stopping --> [*]: 进程组 / Win32 Job Object 回收完毕
```

### 5.4 异步长时间 `Job` 跟踪与管控器（`JobTracker`）

1. **被动感知（零空转）**：`UnifiedMcpHub` 拦截所有经过 `builtin:webcodex` 的工具返回结果。当 `run_shell` 因超过 ~50s Direct 交接窗返回包含异步 `job_id` 的结构化/文本响应时，`JobTracker` 自动将该 `job_id`、命令摘要、项目 ID 与开始时间登记入 `activeJobs` 表，并推送给侧栏「任务（Jobs）」徽章。
2. **按需状态同步与手动终止**：
   - 当侧栏「任务与省流」页签处于展开可见状态，或存在 `activeJobs.size > 0` 时，`JobTracker` 以低频（每 3 秒）通过内部 MCP Client 调用 `observe_jobs` 更新活跃 Job 的状态与尾部增量输出；一旦所有 Job 进入终态（`completed` / `failed` / `stopped`），立即停止定时器，保持空闲 0% CPU 占用。
   - 用户在侧栏点击某任务的「终止（Stop）」按钮时，`JobTracker` 直接调用内嵌 WebCodex 的 `stop_job({ job_id })`，并在 UI 标记“已被用户手动终止”。
   - 当单条 Job 持续运行超过 300 秒（5 分钟）时，状态栏点亮温和橙色提醒徽章，防止模型触发的后台 watch 命令在无风扇设备上持续满载发热。

---

## 6. `UnifiedMcpHub` 多协议聚合网关详细设计

### 6.1 为什么能彻底砍掉 `@srbhptl39/mcp-superassistant-proxy`

原浏览器扩展受限于两个浏览器边界：① Service Worker 无法 `spawn` 本地 `stdio` 进程；② 原扩展 `StreamableHttpPlugin.ts` 在实例化 `new StreamableHTTPClientTransport(url)` 时未传入第二个参数 `opts.requestInit.headers`。

在 Electron Node.js 22 主进程中，`@modelcontextprotocol/sdk ^1.32.2` 原生提供全部四种传输实现，`UpstreamClient` 直接按配置构建对应 Transport：

```typescript
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { WebSocketClientTransport } from '@modelcontextprotocol/sdk/client/websocket.js';

export function createUpstreamTransport(cfg: ResolvedMcpUpstreamConfig, mergedEnv: NodeJS.ProcessEnv) {
  switch (cfg.transport) {
    case 'streamable-http':
      // 内置 WebCodex 默认注入 Authorization: Bearer <token> 与 X-WebCodex-MCP-Surface: cli
      return new StreamableHTTPClientTransport(new URL(cfg.url), {
        requestInit: { headers: cfg.headers ?? {} },
      });
    case 'stdio':
      return new StdioClientTransport({
        command: cfg.command,
        args: cfg.args ?? [],
        cwd: cfg.cwd,
        env: { ...mergedEnv, ...(cfg.env ?? {}) },
        stderr: 'pipe', // 接入 LogManager 独立滚动记录每个 stdio MCP 的错误输出
      });
    case 'sse':
      return new SSEClientTransport(new URL(cfg.url), {
        requestInit: { headers: cfg.headers ?? {} },
      });
    case 'websocket':
      return new WebSocketClientTransport(new URL(cfg.url));
  }
}
```

### 6.2 工具命名空间消解与确定性路由表

`UnifiedMcpHub` 聚合三类工具源：① 内置 `builtin:webcodex`；② 内置 `builtin:browser`（`PreviewBrowserTools`）；③ 用户添加的 `0..N` 个外部 MCP 服务器（兼容一键导入标准 `mcp-config.json` 中的 `mcpServers` 对象）。

**命名空间冲突消解算法（`rebuildToolCatalog()`）**：
1. **内置核心优先短名**：`builtin:webcodex`（如 `list_projects`、`read_files`、`run_shell`）与 `builtin:browser`（如 `browser_list_tabs`）固定保留无前缀原始工具名，确保 `resolveWebCodexFileTools` 与 Compact 核心指令零改动生效。
2. **外部上游智能前缀**：
   - 遍历已连接的外部上游 `serverId`（规范化为 `[a-z0-9_]+`）；
   - 若某外部工具 `toolName` 与内置工具名重复，或同时出现在 ≥ 2 个外部上游中，强制暴露为 `${serverId}__${toolName}`；
   - 若无任何重名冲突，且用户未在该上游勾选「强制命名空间前缀」，则保留原名（亦可全局开启强制前缀以在大规模多 MCP 场景下保持清晰）。
3. **O(1) 路由派发**：生成 `routeTable: Map<string, { sourceId: string; originalName: string }>`，每次 `chat:call-tool` 到来时按 `exposedName` 查表还原 `originalName` 并转发给对应上游实例。

### 6.3 单上游隔离容错与四层超时协同

```typescript
// src/shared/constants/timeouts.ts
export const MCP_TOOL_CALL_TIMEOUT_MS = 120_000;      // 第 1 层：SDK 单次调用上限
export const MCP_HEALTH_PING_TIMEOUT_MS = 8_000;      // 第 2 层：异常后探活上限
export const MCP_TOOL_CALL_BRIDGE_TIMEOUT_MS = 133_000; // 第 3 层：ChatPreload ↔ 主进程 IPC 上限
export const MCP_TOOL_CALL_SETTLE_TIMEOUT_MS = 138_000; // 第 4 层：前端串行自动执行队列兜底
```

**调用异常边界处理流程**：
1. `UpstreamClient.callTool(originalName, args, { timeout: 120_000 })` 抛出异常 `err`；
2. 立即调用 `classifyThrownToolError(err)`：
   - 若命中可信工具层错误（JSON-RPC `-32602` 参数校验失败、未知方法 `-32601`、或 Streamable HTTP `400` 外层 JSON-RPC 错误），直接附加 `McpToolErrorMeta` 返回给前端卡片（触发 Gemini 自愈预算判断），**严禁断开连接，不触发健康探活**；
   - 若为超时（含上游 `-32001` 或本地 120s 超时），格式化包含工具名与已等待秒数的超时消息，追加提示 `"Before retrying a slow command, check existing job status via observe_jobs or verify output state."`，不标记掉线；
   - 若为疑似传输断连异常（`ECONNREFUSED`、`EPIPE`、`fetch failed`），对该单个上游发起限时 `8_000ms` 的 `client.ping()`（不支持 `ping` 的旧服务回退 `client.listTools()`）：探活失败仅将该单个上游置为 `Reconnecting`，**不影响其他已连接 MCP 服务继续工作**。

---

## 7. 原生预览分屏与 `PreviewBrowserTools` 详细设计

### 7.1 工具集清单与双级权限门控

完整兼容原仓库 `browser-tools/index.ts` 的 Schema 契约，并针对桌面全栈开发场景补齐前端控制台日志与视口截图：

| 门控级别 | 对应配置开关 | 工具名称 | 核心实现方式（基于预览 `WebContentsView`） |
| --- | --- | --- | --- |
| **只读级** (`READ_TOOLS`) | `browserToolsEnabled` | `browser_list_tabs` | 仅枚举 `PreviewTabRegistry` 中的预览标签（返回 `{tabId, title, url, active}`） |
| **只读级** | `browserToolsEnabled` | `browser_read_tab` | 在目标预览视图执行 `extractReadableContent`（支持 `article` / `full_text` 与 `maxChars`） |
| **只读级** | `browserToolsEnabled` | `browser_snapshot_tab` | 执行 `snapshotInteractive`，为可交互 DOM 节点打稳定索引并返回 ARIA 标签表 |
| **只读级** | `browserToolsEnabled` | `browser_get_selection` | 执行 `extractSelection` 获取用户在预览页高亮选中的文本 |
| **只读级** | `browserToolsEnabled` | `browser_wait` | 等待 `selector` / `text` / `url_substring` / `ms` / `load`（上限 20s） |
| **只读级（新增）** | `browserToolsEnabled` | `browser_console_logs` | 读取主进程为该预览视图维护的最近 200 条 Console `warn`/`error` 与未捕获异常环形缓冲 |
| **只读级（新增）** | `browserToolsEnabled` | `browser_screenshot_tab` | 调用 `previewView.webContents.capturePage()`，压缩缩放至宽度 ≤ 1280px PNG 摘要或存盘供模型核查 |
| **交互级** (`ACT_TOOLS`) | `browserControlEnabled` | `browser_open_tab` | 在右侧预览区新建标签（自动展开预览分屏），**仅允许 `http:` / `https:` 协议** |
| **交互级** | `browserControlEnabled` | `browser_navigate` | 加载新 `http(s)` URL，或执行 `goBack()` / `goForward()` / `reload()` |
| **交互级** | `browserControlEnabled` | `browser_focus_tab` / `browser_close_tab` | 切换前台预览标签 / 销毁指定预览 `WebContentsView` |
| **交互级** | `browserControlEnabled` | `browser_interact_tab` | 按序执行 `actions[]` 合批交互（`click`/`fill`/`select`/`hover`/`press`/`scroll`/`get`/`wait`），遇错即停 |

### 7.2 物理自反隔离守卫（Anti-Self-Hijack Guard）

为根治提示词注入导致的自我劫持，实施三道硬隔离：
1. **独立 ID 空间**：`PreviewTabRegistry` 维护独立的自增整型句柄 `previewTabId`（从 `101` 起步），绝不使用底层 Electron `webContents.id`。AI 聊天视图与 Shell UI 视图根本不存在于 `PreviewTabRegistry` 中，`PreviewBrowserTools` 在代码结构上没有任何引用指向 `ChatTabRegistry`。
2. **协议黑名单**：`browser_open_tab` 与 `browser_navigate` 严格校验 `new URL(target).protocol` 必须属于 `['http:', 'https:']`，严禁打开 `file:`、`app:`、`chrome:`、`javascript:`、`data:`；同时拦截指向内嵌 `webcodex-server` 端口 `127.0.0.1:<webcodexPort>` 的请求，防止通过预览页探测内部管理端点。
3. **无特权沙箱**：所有预览 `WebContentsView` 使用独立分区 `persist:preview-sandbox`，不注入 `chat-preload` 或 `shell-preload`。

---

## 8. 内置 RTK 集成与省流统计详细设计

### 8.1 内置二进制注入与跨平台指令拼装

1. **二进制寻址与 `PATH` 组装**：
   - 打包时按目标平台将 `rtk`（Windows 为 `rtk.exe`）置于 `process.resourcesPath/bin/`（开发态置于 `resources/bin/<platform>-<arch>/`）。
   - `RuntimeSupervisor` 构造 `webcodex-runner` 启动环境变量时，默认将内置 `bin` 目录置于 `PATH` 最前端（设置页提供「使用系统自装 RTK」切换开关）。
2. **动态 RTK 压缩指令生成器（`src/shared/instructions/rtkInstructions.ts`）**：
   - 仅当 `useRtk === true` 且工具表中存在已启用的 `run_shell`（或回退 `run_process`）时才拼入指令，否则输出空串。
   - 指令明确区分宿主操作系统（主进程将 `hostPlatform: 'win32' | 'darwin' | 'linux'` 写入 `ChatEngineSnapshot`）：
     - 全平台统一引导使用 `rtk find "*" <dir>`、`rtk rg`、`rtk git status/diff/log`、`rtk test <cmd>`、`rtk err <cmd>`；
     - 当 `hostPlatform === 'win32'` 时，额外强调禁止 `rtk tree`、`rtk ls`、`rtk grep`；
     - 显式列出安全红线：禁止对文件写入、重定向（`>`）、管道（`|`）、heredoc（`<<'EOF'`）、`python -c`、`--json`/`--porcelain` 套用 `rtk`。

### 8.2 基于 Node 22 原生 `node:sqlite` 的零依赖省流统计读取

Electron 35+ 内置的 Node.js 22 原生提供 `node:sqlite` 模块（`DatabaseSync`），无需引入 `better-sqlite3` 等 C++ 原生编译包即可安全读取 RTK 统计库：

1. **标准数据库路径自动发现（`resolveRtkHistoryDbPath()`）**：
   - **Windows**：`%LOCALAPPDATA%\rtk\history.db`
   - **macOS**：按序探测 `~/Library/Application Support/rtk/history.db`、`~/.local/share/rtk/history.db`
   - **Linux**：`${XDG_DATA_HOME || ~/.local/share}/rtk/history.db`
2. **只读非阻塞查询设计（`RtkStatsReader.getSummary()`）**：
   - 若 `history.db` 尚未创建（用户尚未执行过任何 `rtk` 命令），直接返回空态 `{ available: true, totalCommands: 0, inputTokens: 0, outputTokens: 0, savedRatio: 0, recentByCommand: [] }`；
   - 若文件存在，使用 `new DatabaseSync(dbPath, { open: true, readOnly: true })` 短连接打开、设置 `PRAGMA query_only = ON;`，读取聚合节省行数与 Top 命令明细后**立即 `db.close()`**，持有文件句柄时间 < 5ms，绝不阻塞命令行 `rtk` 进程的并发写入，且与用户本机原有的 Codex CLI / Claude Code 统计完全互通。

---

## 9. 三端（Windows / macOS / Linux）系统级适配详细设计

### 9.1 三端标准路径解析器（`AppPaths`）

| 用途 | Windows | macOS | Linux (严格遵循 XDG) |
| --- | --- | --- | --- |
| **应用配置** (`configDir`) | `%APPDATA%\SuperCodexStudio` | `~/Library/Application Support/SuperCodexStudio` | `${XDG_CONFIG_HOME:-~/.config}/supercodex-studio` |
| **运行时数据** (`runtimeDir`) | `%LOCALAPPDATA%\SuperCodexStudio\runtime` | `~/Library/Application Support/SuperCodexStudio/runtime` | `${XDG_DATA_HOME:-~/.local/share}/supercodex-studio/runtime` |
| **滚动日志** (`logDir`) | `%LOCALAPPDATA%\SuperCodexStudio\logs` | `~/Library/Logs/SuperCodexStudio` | `${XDG_STATE_HOME:-~/.local/state}/supercodex-studio/logs` |
| **WebView 分区** | Electron `userData/Partitions/` | Electron `userData/Partitions/` | Electron `userData/Partitions/` |

### 9.2 登录 Shell `PATH` 防污染嗅探算法（`src/main/runtime/shell-env.ts`）

针对 macOS / Linux 从桌面图标启动时缺失用户开发环境 `PATH`，且用户 `~/.zshrc` / `~/.bashrc` 可能输出欢迎横幅（MOTD）污染 stdout 的问题，设计如下确定性提取算法：

```typescript
const MARKER = '__SUPERCODEX_ENV_BOUNDARY_9f8a__';

export async function resolveNormalizedChildEnv(bundledBinDir: string): Promise<NodeJS.ProcessEnv> {
  const baseEnv = { ...process.env };
  if (process.platform === 'win32') {
    // Windows：读取 HKCU\Environment 与 HKLM Session Manager\Environment 最新 Path 并拼接内置 bin
    const freshWinPath = await readWindowsRegistryPathFallback(baseEnv.Path || baseEnv.PATH || '');
    baseEnv.Path = [bundledBinDir, freshWinPath].filter(Boolean).join(';');
    delete baseEnv.PATH; // Windows 统一保留标准 Path 键名防止大小写双键冲突
    return baseEnv;
  }

  // macOS / Linux：限时 1500ms 调用用户默认登录 Shell，用边界标记包裹 `env -0` 输出
  const userShell = baseEnv.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  let probedPath = '';
  try {
    const raw = await execFileWithTimeout(
      userShell,
      ['-ilc', `printf '${MARKER}'; env -0; printf '${MARKER}'`],
      { timeoutMs: 1500 },
    );
    const between = extractBetweenMarkers(raw, MARKER);
    if (between) {
      for (const entry of between.split('\0')) {
        if (entry.startsWith('PATH=')) {
          probedPath = entry.slice(5);
          break;
        }
      }
    }
  } catch {
    // 超时或非标 Shell 时静默降级至标准兜底目录
  }

  const fallbackDirs = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), '.cargo', 'bin'),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];
  const merged = dedupePaths([bundledBinDir, ...probedPath.split(':'), ...fallbackDirs]);
  return { ...baseEnv, PATH: merged.join(':') };
}
```

### 9.3 零孤儿进程树守护器（`ProcessGuard`）

确保无论用户正常点退出、升级重启，还是工作台主进程遭遇 `SIGKILL` / 任务管理器强杀，`webcodex-server`、`webcodex-runner` 与所有第三方 `stdio` MCP 子进程都能 100% 干净退出：

1. **Windows 内核级守护（Win32 Job Object via `koffi`）**：
   - 应用启动时通过 `koffi.load('kernel32.dll')` 调用一次 `CreateJobObjectW(null, null)` 创建全局匿名的 Job 句柄，并调用 `SetInformationJobObject` 设置 `JobObjectExtendedLimitInformation.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE (0x00002000)`；
   - 每次 `spawn()` 拉起子进程（强制带 `windowsHide: true`）后，通过 `OpenProcess` + `AssignProcessToJobObject(hJob, hProcess)` 将子进程绑入该 Job；
   - **效果**：当 Electron 主进程以任何方式终止（哪怕断电前崩溃或被任务管理器结束进程），Windows 内核会自动关闭 `hJob` 句柄并瞬时杀死其下整棵子进程树（包括 `run_shell` 派生的孙进程）；正常退出时辅以优雅关闭信号与 `taskkill /pid <pid> /T /F` 兜底。
2. **macOS / Linux 进程组阶梯回收**：
   - 所有受管子进程均以 `detached: true` 启动，使其成为独立进程组组长（`pgid === child.pid`）；
   - 同时为子进程保留一条只读 `stdin` 监听管道或父进程存活探针；
   - 正常停止或重启时，先执行 `process.kill(-child.pid, 'SIGTERM')` 向整组发送优雅终止信号，等待最多 `3000ms`；若仍存活则发送 `process.kill(-child.pid, 'SIGKILL')` 强制清场。

### 9.4 平台专项系统集成细节

1. **macOS TCC 权限预检（`checkMacDirectoryAccess(dirPath)`）**：
   - 当用户通过文件夹选择器（`dialog.showOpenDialog` 本身会授予主进程沙箱/TCC 访问权）或手动导入路径访问 `~/Desktop`、`~/Documents`、`~/Downloads` 时，主进程在写入 `runner.toml` 前先用 `fs.promises.readdir(dirPath)` 实测可读性；若捕获 `EPERM` / `EACCES`，向前端返回结构化错误码 `MAC_TCC_DENIED`，UI 展示一键打开 `x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders` 的授权指引。
2. **Linux Wayland 与 Ubuntu 24.04 AppArmor Profile**：
   - 主程序入口默认追加 `app.commandLine.appendSwitch('ozone-platform-hint', 'auto')`。
   - `.deb` 包 `postinst` 自动部署 `/etc/apparmor.d/supercodex-studio`：
     ```text
     abi <abi/4.0>,
     include <tunables/global>
     profile supercodex-studio /opt/SuperCodexStudio/supercodex-studio flags=(unconfined) {
       userns,
       include if exists <local/supercodex-studio>
     }
     ```
     使 Ubuntu 24.04+ 在保持 Chromium SUID/UserNS 完整沙箱开启的前提下直接正常启动，无需安全降级的 `--no-sandbox`。

### 9.5 旧版分体环境检测与一键迁移状态机（`LegacyMigrator`）

首次启动（且 `legacyMigrationPrompted === false`）时异步执行只读扫描：
1. **探测目标**：
   - Windows：无窗口调用 `schtasks /Query /TN \McpSuperAssistantWebCodex` 与 `\McpSuperAssistantProxy`；检查 `%LOCALAPPDATA%\mcp-superassistant-webcodex.json` 及 `%LOCALAPPDATA%\dev.webcodex.desktop\`；
   - macOS：检查 `~/Library/LaunchAgents/com.mcpsuperassistant.{webcodex,proxy}.plist`、`~/.config/mcp-superassistant-webcodex.json` 及 `~/Library/Application Support/dev.webcodex.desktop/`；
   - Linux：检查 `~/.config/systemd/user/mcp-superassistant-{webcodex,proxy}.service` 及 `$XDG_CONFIG_HOME/mcp-superassistant-webcodex.json`。
2. **迁移执行（用户点击「一键导入并停用旧脚本」后）**：
   - 解析旧 `runner.toml` 中的 `allowed_roots` 与项目表，导入为新工作台项目；
   - 解析旧 `mcp-superassistant-webcodex.json` 中**除 `webcodex` 以外**的所有其他 `mcpServers` 条目，导入至 `UnifiedMcpHub`；
   - 按平台执行旧自启服务卸载（`Unregister-ScheduledTask` / `launchctl bootout` + 删除 plist / `systemctl --user disable --now` + 删除 unit），避免后台双跑。

---

## 10. 数据持久化 Schema、安全防线与可观测性设计

### 10.1 应用持久化配置 Schema（`config.json`）

所有配置变更通过 `ConfigStore` 的内存单队列串行落盘（先写同目录 `config.json.tmp.<pid>`，`fsync` 后 `rename` 原子替换），支持多标签并发操作零写覆盖：

```typescript
export interface StudioPersistedConfig {
  schemaVersion: 1;
  locale: 'auto' | 'zh-CN' | 'en';
  theme: 'system' | 'light' | 'dark';
  windowState: {
    width: number;
    height: number;
    x?: number;
    y?: number;
    isMaximized: boolean;
    sidebarOpen: boolean;
    previewSplitRatio: number; // 0 表示关闭预览分屏，默认开启时为 0.45
    closeToTray: boolean;
    launchAtLogin: boolean;
  };
  automation: {
    autoExecute: boolean;
    autoInsert: boolean;
    autoSend: boolean;
    executeDelayMs: number;
  };
  instructions: {
    defaultMode: 'compact' | 'full';
    useRtk: boolean;
    preferBundledRtk: boolean;
    customInstructions: string; // 保持原扩展串行持久化语义，支持跨标签即时广播
  };
  runtime: {
    mode: 'embedded' | 'external';
    preferredLoopbackPort: number; // 默认 58240
    allowLanRunners: boolean;
    lanBindAddress?: string;
    customRuntimeDir?: string;
    externalServerUrl?: string;
    policy: {
      readOnlyMode: boolean;       // true 时设置 allow_raw_shell=false 并禁用 edit_project_files
      maxTimeoutSecs: number;      // 默认 3600
      maxOutputBytes: number;      // 默认 262144
    };
  };
  workspace: {
    defaultProjectId: string | null;
    projects: Array<{
      id: string;
      alias: string;
      rootPath: string;
      addedAt: number;
    }>;
  };
  browserTools: {
    browserToolsEnabled: boolean;   // 默认 true（只读预览集）
    browserControlEnabled: boolean; // 默认 false，用户首次开启交互时给出明确提示
  };
  mcpUpstreams: Array<{
    id: string;
    name: string;
    enabled: boolean;
    forceNamespacePrefix: boolean;
    transport: 'streamable-http' | 'stdio' | 'sse' | 'websocket';
    url?: string;
    command?: string;
    args?: string[];
    cwd?: string;
    /** 敏感环境变量值与 Header Token 不存明文，仅存 SecretVault 引用键 `vault:<keyId>` */
    envRefs?: Record<string, string>;
    headerRefs?: Record<string, string>;
  }>;
  disabledTools: string[]; // 黑名单存储：新发现工具默认启用（高危开关除外）
  aiTabs: Array<{
    id: string;
    title: string;
    url: string;
    pinned?: boolean;
  }>;
  legacyMigrationDone: boolean;
}
```

### 10.2 本地回环纵深安全防线

1. **凭据零明文入普通配置**：`config.json` 中外部 MCP 的 API Key、Header Authorization 以及内置 `local-user-token` 统一交由 `SecretVault` 通过 Electron `safeStorage.encryptString()` 调用系统级硬件/登录密钥链加密存储；Linux 无桌面密钥环环境降级时，单独存放于 `secrets.bin` 并强制校验 `fs.chmodSync(file, 0o600)`。
2. **反本地回环盲打（Anti-CSRF / Anti-DNS-Rebinding）**：
   - 内嵌 `webcodex-server` 默认仅绑定 `127.0.0.1` 随机/动态高端口；
   - 每一次 `/mcp` 调用均需携带 256-bit Bearer Token（浏览器普通网页既无法跨源读取端口，也无法构造自定义 `Authorization` + `X-WebCodex-MCP-Surface` 预检请求而不被 CORS 拦截）。

### 10.3 日志轮转与一键排障包自动脱敏规则

`LogManager` 统一纳管 4 类日志流：`studio-main.log`、`webcodex-server.log`、`webcodex-runner.log`、`mcp-upstreams.log`（每类单文件上限 10 MB，保留 `.1`、`.2` 共 3 个历史切片）。

当用户点击「导出诊断压缩包（`.zip`）」时，脱敏流水线强制对所有导出的日志与配置摘要执行以下正则擦除后才打包写盘：
1. `/(Authorization\s*[:=]\s*Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi` → `$1[REDACTED_TOKEN]`
2. `/((?:token|api[_-]?key|secret|password|credential)\s*[:=]\s*["']?)[^\s"',}]+/gi` → `$1[REDACTED_SECRET]`
3. `/(Cookie\s*[:=]\s*)[^\r\n]+/gi` → `$1[REDACTED_COOKIE]`
4. 彻底剔除 `persist:ai-workspace` 分区目录与任何聊天消息正文快照，仅导出工具调用耗时、状态码与系统架构环境元数据。
