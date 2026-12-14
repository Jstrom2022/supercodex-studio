# SuperCodex Studio 产品需求文档（PRD）

> **副标题**：MCP SuperAssistant G × WebCodex 跨平台一体化 AI 编程工作台（Windows / macOS / Linux）  
> **文档版本**：v1.0.0  
> **状态**：正式基线（Approved Architecture Baseline）  
> **目标平台**：Windows 10/11 (x64, arm64)、macOS 13+ (Apple Silicon, Intel)、主流 Linux 发行版 (Ubuntu 22.04/24.04+, Debian, Fedora, Arch; x64, arm64)  
> **架构基线参考**：`ARCHITECTURE.md`（MCP SuperAssistant G）、WebCodex v0.5.1+ 运行时契约、RTK 终端压缩规范

---

## 目录

1. [产品概述与愿景](#1-产品概述与愿景)
2. [目标用户与核心使用场景](#2-目标用户与核心使用场景)
3. [总体系统架构（As-Is vs To-Be）](#3-总体系统架构as-is-vs-to-be)
4. [工作台界面与交互设计（UI/UX）](#4-工作台界面与交互设计uiux)
5. [对话协议与多轮自动化闭环需求](#5-对话协议与多轮自动化闭环需求)
6. [内嵌 WebCodex 运行时与项目管理需求](#6-内嵌-webcodex-运行时与项目管理需求)
7. [内置 Unified MCP Hub、虚拟浏览器工具与 RTK 集成](#7-内置-unified-mcp-hub虚拟浏览器工具与-rtk-集成)
8. [Windows / macOS / Linux 跨平台适配规范](#8-windows--macos--linux-跨平台适配规范)
9. [可靠性、超时契约与安全信任边界](#9-可靠性超时契约与安全信任边界)
10. [非功能性需求（NFR）与可观测性](#10-非功能性需求nfr与可观测性)
11. [开源合规与许可证策略](#11-开源合规与许可证策略)
12. [里程碑规划与验收标准](#12-里程碑规划与验收标准)

---

## 1. 产品概述与愿景

### 1.1 背景与现状痛点

`MCP SuperAssistant G` 通过「可见文本协议 + DOM 捕获 + 结果合批回填」技术，将 Gemini 网页版、Google AI Studio、ChatGPT、Claude 等非 API 聊天网页改造为具备多轮工具调用能力的客户端；`WebCodex` 则通过 `Server + Runner` 架构，在不把源码上传至托管云端的前提下，为模型提供受控的本机文件读写、代码检索与终端执行环境。

然而在现有分体式形态下，用户要跑通一次完整的本地 AI 编程闭环，必须跨 **5 个独立组件** 手工拼装：

1. **宿主浏览器与开发者扩展加载**：手动下载解压扩展 `.zip`，开启 Chrome 开发者模式加载，更新时需覆盖目录、重载扩展并刷新页面（否则触发 `Extension context is invalid`）。
2. **额外的 Node.js 与中间代理层（Proxy）**：由于原扩展侧栏仅保存单条 URI、其 `StreamableHttpPlugin` 不附带 `Authorization: Bearer <token>` 与 `X-WebCodex-MCP-Surface: cli` 请求头，用户被迫在本机安装 Node.js 并运行 `npx @srbhptl39/mcp-superassistant-proxy` 将 SSE（`localhost:3006/sse`）桥接至 WebCodex 的 Streamable HTTP（`127.0.0.1:<port>/mcp`）。
3. **三端割裂的 WebCodex 部署与自启脚本**：
   - **Windows**：需先安装登录 WebCodex Desktop 生成配置，再手动排查并停用 `WebCodex-user-*` 计划任务以避免端口冲突或常驻 ~480 MB 的 WebView2 内存开销，随后运行 PowerShell 脚本注册无界面计划任务。
   - **macOS**：GUI 启动不读取 `~/.zshrc`，导致 Homebrew 安装的工具（如 `/opt/homebrew/bin/rtk`）在 Runner 中找不到，需手动修改 `~/.zshenv` 并配置 `launchd` LaunchAgent。
   - **Linux**：WebCodex 官方仅发布 CLI 运行时归档而无 Desktop 安装包，用户需手动准备 `webcodex-user-token`、`webcodex.env`、`runner.toml` 三个文件，再借助独立脚本配置 `systemd --user` 服务。
4. **RTK（Rust Token Killer）单独安装与排障**：需按平台分别通过 `winget` / `brew` / 二进制归档安装 `rtk`，并手动重启 Runner 使其生效。

### 1.2 第一性原理推导

回归第一性原理，用户的本质诉求只有一件事：

> **「打开一个软件，登录我已有的网页 AI 账号，选中我电脑上的代码目录，直接让模型多轮读码、改码、跑测试并看到结果，零 API 账单、零命令行配置。」**

由此推导出两条核心收敛定律：

1. **消除一切为适配旧接口而存在的中间胶水层**：既然聊天网页容器、MCP 客户端与本地 WebCodex 运行时同属一个桌面软件，就无需 MV3 Service Worker（及其 30 秒休眠冷启动缺陷），更无需 Node.js `npx` SSE Proxy——桌面主进程可直接通过内存配置向内嵌 `webcodex-server` 发送携带鉴权头与 `cli` 工具面头的 Streamable HTTP 请求。
2. **统一三端渲染内核与内置原生工具链**：桌面端统一内置 Chromium 渲染容器（承载网页 AI 对话与本地开发预览页）以及预编译的 `webcodex-server`、`webcodex-runner`、`rtk` 原生二进制，由宿主进程全权接管凭证签发、端口分配、`PATH` 环境合并与进程生命周期。

### 1.3 产品定位与核心目标

**SuperCodex Studio** 是一款支持 **Windows、macOS、Linux** 的 **All-in-One 独立桌面 AI 编程工作台**。它将 `MCP SuperAssistant G` 的网页对话自动化闭环引擎、`WebCodex` 的本地安全代码运行时、多协议 `Unified MCP Hub` 以及 `RTK` 终端输出压缩器深度整合进单一安装包。

| 北极星指标 | 现状（分体式扩展 + 脚本） | 目标（SuperCodex Studio） |
| --- | --- | --- |
| **外部前置依赖** | Chrome + Node.js 22 + WebCodex + RTK | **0 外部依赖**（单安装包开箱即用，仅调用项目自身开发工具链如 Git/Python/Node） |
| **首次安装到跑通改码耗时** | 15 ~ 30 分钟（跨终端、浏览器、配置文件） | **≤ 60 秒**（安装打开 → 登录网页 AI → 选择本地项目文件夹 → 开始对话） |
| **后台运行时常驻组件配置量** | 手动管理 Token、端口、`runner.toml`、系统自启服务 | **0 手工配置**（本机自动签发回环凭证、动态空闲端口、图形化目录授权） |
| **三端功能与交互一致性** | Linux 缺 GUI，Windows/macOS 脚本与权限处理各异 | **Windows / macOS / Linux 100% 统一桌面 GUI 与运行时体验** |

---

## 2. 目标用户与核心使用场景

### 2.1 目标用户画像

1. **高频使用网页大模型订阅的独立开发者与工程师**：拥有 Gemini Advanced、Google AI Studio、ChatGPT Plus/Pro、Claude Pro 等网页端额度，希望直接用于本地中大型仓库的多轮编码与调试，规避高昂的按 Token 计费 API 账单。
2. **跨平台（尤其 Linux 与 Windows/macOS 混用）开发者**：在 Ubuntu/Arch 工作站、macOS 笔记本或 Windows 台式机上工作，需要开箱即用的原生桌面体验，不愿维护脆弱的跨平台启动脚本与后台守护服务。
3. **全栈及多机协同开发者**：既需要模型修改前端代码后直接在同一工作台中打开 `localhost` 预览页进行 DOM 检查与截图验收，也需要在本机操作网页 AI 的同时连接 WSL2、Docker 容器或远端 Linux GPU 服务器上的代码目录。

### 2.2 核心业务场景

- **场景 A：单机零登录极速编程闭环（默认主路径）**  
  用户启动软件，在左侧内置标签页打开 Google AI Studio 或 Gemini，在右侧控制侧栏点击「添加本地项目」选中 `~/projects/my-app`，开启「自动执行 / 自动插入 / 自动发送」与「RTK 输出压缩」。用户输入“修复单元测试报错”，工作台自动完成：`Compact 指令注入` → `模型输出 JSONL` → `内嵌 WebCodex 搜索与读码` → `修改代码` → `rtk test 运行测试并压缩 90%+ 日志` → `结果合批回填` → `测试通过给出总结`。
- **场景 B：全栈本地开发 + 内置预览页视觉闭环**  
  模型通过 `run_shell` 启动本地前端开发服务（异步转为后台 Job），随后调用内置虚拟浏览器工具 `browser_navigate` / `browser_read_page` / `browser_screenshot` 操作工作台中的「预览标签页（`http://localhost:5173`）」，自动读取控制台报错与渲染截图并继续修码，无需跳出工作台。
- **场景 C：跨机 / WSL2 / 容器远程 Runner 协同（进阶路径）**  
  用户在轻薄本（macOS / Windows）上运行 SuperCodex Studio 承载网页对话，将远端 Linux 服务器或本地容器中的 `webcodex-runner` 接入本机工作台（或连接团队自建 `webcodex-server`），通过 `agent:<client_id>:<project_id>` 无缝切换操作本机与远端仓库。
- **场景 D：多 MCP 工具链一站式聚合**  
  除内置 WebCodex 外，用户在工作台「MCP Hub」面板一键添加或导入 `mcp-config.json` 中的第三方 MCP 服务（如数据库查询、文档检索、设计稿读取、可选 CrewDispatch），所有启用工具自动汇入同一套 Compact 指令与元工具查询目录。

---

## 3. 总体系统架构（As-Is vs To-Be）

### 3.1 架构演进对比

| 维度 | 现有分体架构（As-Is） | 整合工作台架构（To-Be） |
| --- | --- | --- |
| **宿主容器** | 外部 Chrome 浏览器 + MV3 扩展 | **Electron 跨平台桌面工作台（统一 Chromium 内核，多 `WebContentsView`）** |
| **控制侧栏宿主** | 注入聊天网页内部的 Shadow DOM | **桌面原生固定分栏（Native Control Sidebar）**，跨标签切换与网页刷新零闪烁 |
| **跨上下文通信** | `chrome.runtime.sendMessage`（受 MV3 SW 30s 休眠影响，需冷启动重试） | **Electron 常驻主进程 IPC（`contextBridge` + `ipcRenderer`/`ipcMain`）**，永不休眠 |
| **MCP 桥接代理** | 外部 Node.js `npx @srbhptl39/mcp-superassistant-proxy`（SSE :3006） | **主进程内置 Unified MCP Hub**（直连 Streamable HTTP 并注入自定义 Header，兼容 `stdio`/SSE/WS） |
| **WebCodex 部署** | 用户单独安装 Desktop/CLI，手动同步 Token 与端口 | **随包内嵌 `webcodex-server` + `webcodex-runner` 原生二进制**，零登录自动配对 |
| **RTK 输出压缩** | 用户手动安装二进制并排障 GUI `PATH` | **随包内嵌 `rtk` 二进制**，自动前置注入 Runner 环境 `PATH` 并内置省流面板 |

### 3.2 三层一体化运行时拓扑

```mermaid
flowchart TB
    subgraph Layer1["第一层：工作台渲染层（Electron Renderer / Multi-WebContentsView）"]
        direction LR
        subgraph ChatView["AI 聊天视图（隔离 Partition）"]
            PageWorld["页面世界（Page World）<br/>站点富文本编辑器（Quill/CodeMirror）、原生发送按钮"]
            PreloadWorld["受控注入世界（Isolated Preload + Content Engine）<br/>DOM 观察器、JSONL/XML 解析、SPA 轮次门禁、工具卡片渲染、<br/>站点适配器、InputChipManager、AutomationService"]
        end
        PreviewView["工作区预览视图（Browser Tab）<br/>本地 localhost 服务 / 技术文档页"]
        ShellUI["工作台原生壳层 UI（React + Zustand）<br/>顶栏多标签管理、右侧固定控制侧栏、项目/MCP/Job/日志抽屉"]
    end

    subgraph Layer2["第二层：桌面宿主主进程（Electron Main Process / Node Runtime）"]
        IPCBridge["类型化 IPC 消息总线<br/>（承接 133s IPC 预算、会话路由与状态广播）"]
        UnifiedHub["Unified MCP Hub（@modelcontextprotocol/sdk 连接池）<br/>1. 内置 WebCodex 直连器（Streamable HTTP + Bearer + X-WebCodex-MCP-Surface: cli）<br/>2. 第三方 MCP 聚合器（stdio 子进程 / SSE / Streamable HTTP / WebSocket）<br/>3. 工具目录缓存、命名空间隔离与错误分类器（McpToolErrorMeta）"]
        NativeBrowserTools["原生虚拟浏览器引擎（browser_*）<br/>基于 WebContents 管控预览标签页读页、点击、输入、导航与截图"]
        RuntimeSupervisor["本地运行时管理器（Runtime Supervisor）<br/>零登录密钥签发、空闲回环端口分配、runner.toml 生成、<br/>登录 Shell PATH 嗅探、进程树守护与健康探活"]
        StorageQueue["本地持久化引擎<br/>配置、自定义指令串行写入队列、安全凭据存储（0600 / OS Keychain）"]
    end

    subgraph Layer3["第三层：内嵌原生执行层（Bundled Rust Binaries）"]
        WCServer["webcodex-server<br/>（127.0.0.1:<port>/mcp，鉴权、cli 工具面准入、Runner 路由）"]
        WCRunner["本机 webcodex-runner<br/>（连接本地 Server，执行 allowed_roots 内文件读写、Git、Shell 与异步 Job）"]
        BundledRTK["内置 rtk 可执行文件<br/>（命令输出过滤降噪 + 本地 SQLite 省流统计）"]
        ExtRunner["可选：远程主机 / WSL2 / 容器 webcodex-runner"]
    end

    PageWorld <-->|"受控最小桥接（编辑器读取/提交）"| PreloadWorld
    PreloadWorld <-->|"ipcRenderer.invoke"| IPCBridge
    ShellUI <-->|"双向状态同步"| IPCBridge
    IPCBridge --> UnifiedHub
    IPCBridge --> NativeBrowserTools
    IPCBridge --> StorageQueue
    NativeBrowserTools --> PreviewView
    RuntimeSupervisor -->|"按序拉起与探活"| WCServer
    RuntimeSupervisor -->|"注入环境与内置 rtk PATH"| WCRunner
    UnifiedHub -->|"Streamable HTTP"| WCServer
    UnifiedHub -->|"stdio / HTTP / SSE"| ThirdPartyMCP["外部标准 MCP 服务器"]
    WCServer <-->|"回环长连接"| WCRunner
    WCServer <-.->|"QUIC / WebSocket（多机模式）"| ExtRunner
    WCRunner -->|"run_shell 调用"| BundledRTK
```

### 3.3 核心技术栈选型论证

1. **为什么桌面宿主采用 Electron 而非 Tauri（系统原生 WebView）？**
   - **三端 DOM 与 Web API 100% 一致性**：`ARCHITECTURE.md` 中的核心竞争力（Gemini 块级富文本段落保持、AI Studio CodeMirror 内部访问器、Navigation API 路由归因 `spaNavigation.ts`、流式代码块 `MutationObserver`）深度绑定现代 Chromium 行为。Tauri 在 macOS 使用 `WKWebView`、在 Linux 使用 `WebKitGTK`，会导致三端聊天页 DOM 结构与事件时序分裂，维护成本极高且稳定性不可控。
   - **原生多标签页与 `browser_*` 闭环能力**：Electron 的 `BaseWindow` + 多 `WebContentsView` 可在同一窗口内并排管理多个 AI 聊天页与本地预览网页，主进程直接通过 Chromium `WebContents` / CDP 完成页面提取、DOM 交互和截图，彻底替代 `chrome.tabs` 与 `chrome.scripting`。
   - **总体内存更优**：旧方案同时运行 Chrome 加上 Tauri 版 WebCodex Desktop（Windows 下仅额外 WebView2 即占约 480 MB）再加 Node `npx` 进程；新方案合并为单一 Electron 实例加轻量无界面 Rust `webcodex-server`/`runner`（各仅十余 MB 内存），整体内存占用显著下降。

2. **嵌入式浏览器登录 Google（Gemini / AI Studio）及主流 AI 站点的兼容性设计**
   - Google OAuth 会拦截携带 `Electron/*` User-Agent 或暴露 `navigator.webdriver` 自动化标记的内嵌 WebView（提示“此浏览器或应用可能不安全”）。
   - **P0 必选方案（纯净 Chromium 会话环境）**：
     - 聊天视图使用独立持久化分区 `persist:ai-workspace`，在 `session.webRequest` 与应用级 User-Agent 层面移除 `Electron/<version>` 与应用自定义后缀，对齐同版本标准桌面 Chrome UA 与 Client Hints（`Sec-CH-UA`）；
     - 禁用聊天视图上的自动化暴露标志，确保常规 Google / OpenAI / Anthropic / GitHub 登录与通行密钥（Passkey / WebAuthn）流程顺畅。
   - **P1 兜底方案（系统浏览器会话导入 / 辅助登录）**：
     - 若特定企业域策略强制要求外部系统浏览器认证，设置页提供「从本机 Chrome / Edge 导入指定 AI 站点会话 Cookie（经用户显式授权读取本机钥匙串解密）」的一键兜底入口。

---

## 4. 工作台界面与交互设计（UI/UX）

### 4.1 主窗口三区布局

主窗口采用符合开发者直觉的**单窗口多视图分栏布局**（支持简体中文 / 英文双语实时切换，默认跟随操作系统语言）：

```text
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│ [● ○ ○]  [+] [Gemini ▾] [AI Studio ▾] [ChatGPT] │ [🌐 localhost:5173 ×]   [⚙] [📊] [📌] │ ← 顶栏：AI 标签组 + 预览标签组
├─────────────────────────────────────────────────┼────────────────────────┬──────────────┤
│                                                 │                        │ 项目: my-app │
│  AI 聊天主视图（WebContentsView）               │  可选：本地预览分屏    │ ● 运行时就绪 │
│                                                 │  （WebContentsView）   ├──────────────┤
│  用户: 帮我定位并修复登录接口的 500 错误        │                        │ 自动化开关   │
│                                                 │  ┌──────────────────┐  │ [✓] 自动执行 │
│  模型回复:                                      │  │ 本地 Web 应用    │  │ [✓] 自动插入 │
│  ┌───────────────────────────────────────────┐  │  │ 实时画面         │  │ [✓] 自动发送 │
│  │ 🛠 search_project_texts          [已执行] │  │  │ (支持 browser_*  │  ├──────────────┤
│  │ ▶ 参数 / 结果摘要（耗时 0.18s）           │  │  │  自动读页与截图) │  │ 指令注入     │
│  └───────────────────────────────────────────┘  │  └──────────────────┘  │ [Compact ▾]  │
│                                                 │                        │ [插入] [提醒]│
│  ┌───────────────────────────────────────────┐  │                        │ [✓] 启用 RTK │
│  │ [MCP: Compact 指令芯片 ×]                 │  │                        ├──────────────┤
│  │ 在此输入提示词...                   [发送]│  │                        │ 工具 (11/11) │
│  └───────────────────────────────────────────┘  │                        │ 后台 Job (1) │
├─────────────────────────────────────────────────┴────────────────────────┴──────────────┤
│ 状态栏：WebCodex Local (127.0.0.1:58214) | Runner: 已连接 | MCP Hub: 2 服务 | RTK: 省 84%│
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

1. **顶部标签与工作区栏**：
   - **AI 对话标签页**：内置常用站点快捷新建面板（Google AI Studio、Gemini、ChatGPT、Claude、DeepSeek、Qwen、Kimi、Grok、Perplexity、OpenRouter、GitHub Copilot 及自定义 URL），支持多标签并行对话（各标签独立维护会话代际与自动化状态，互不串扰）。
   - **本地预览标签页（可折叠分屏）**：可在右侧并排开启或切换为独立 Tab，供开发者预览本地服务或供模型调用 `browser_*` 工具操作。
2. **主对话区（页内增强渲染）**：
   - 保留用户在聊天流中最直观的**行内工具调用卡片**（展示工具名、状态徽章、耗时、可折叠参数/输出、手动 `Run` 按钮、错误自愈重试按钮）与输入框内的**可展开指令/结果芯片（Input Chips）**。
3. **右侧原生控制侧栏（Native Control Sidebar，支持快捷键 `Cmd/Ctrl + B` 折叠）**：
   - 脱离聊天网页 DOM 独立存在于桌面壳层，分为 5 个紧凑功能页签：
     1. **工作区（Workspace）**：当前激活项目选择器、一键「+ 添加本地项目文件夹」、自动闭环三开关（自动执行 / 自动插入 / 自动发送）、快捷指令操作（插入 Full / Compact / Remind、开启 `Use RTK with WebCodex`）。
     2. **工具与 MCP（Tools & Hub）**：内置 WebCodex 工具列表与细粒度启停开关、内置 `browser_*` 工具开关、第三方 MCP 服务器增删与状态监控。
     3. **任务与省流（Jobs & RTK）**：实时展示 WebCodex 正在运行或已结束的长时间异步 `Job`（支持查看实时流式输出与一键点击 `Stop Job`），以及 RTK 累计压缩 Token 统计图表。
     4. **自定义指令（Instructions）**：自定义附加指令编辑器，支持 `.json` 导出与 `.json` / `.txt` / `.md` 导入，跨所有 AI 标签页实时同步。
     5. **运行诊断（Logs & Runtime）**：`webcodex-server`、`webcodex-runner`、第三方 MCP 子进程的实时健康灯、端口信息、结构化日志流与一键重启按钮。

### 4.2 首次启动 30 秒零配置引导（First-Run Onboarding）

首次安装并打开 SuperCodex Studio 时，严禁弹出要求填写端口、Token 或命令行路径的表单，仅展示极简三步卡片：

1. **第 1 步（自动完成，耗时 < 2s）**：后台静默完成本地回环密钥生成、空闲端口绑定并拉起内嵌 `webcodex-server` 与 `webcodex-runner`，界面直接显示「✅ 本地安全代码引擎已就绪（含 RTK 加速）」。
2. **第 2 步（必选，文件夹选择器）**：「选择你要允许 AI 访问的第一个本地项目目录」——用户通过系统原生目录选择器选中文件夹后，软件自动将其写入 `runner.toml` 的 `allowed_roots` 并注册为当前活动项目。
3. **第 3 步（一键进入）**：用户点击首选 AI 平台图标（如 Google AI Studio 或 Gemini），打开网页完成常规账号登录后，点击侧栏「一键插入试跑指令」即可立刻开始多轮自动编程。

### 4.3 系统托盘与后台行为

- 支持「关闭主窗口时最小化至系统托盘 / macOS 菜单栏」（可在设置中切换为「直接退出全部进程」）。
- 托盘菜单提供：打开主窗口、当前连接状态与运行中 Job 数量提示、一键暂停全部工具执行（紧急熔断开关）、开机自启开关、彻底退出（干净清理整棵子进程树）。

---

## 5. 对话协议与多轮自动化闭环需求

本章完整继承并桌面化演进 `ARCHITECTURE.md` 第 5 至第 14 节经过大规模实战验证的防竞态核心机制。

### 5.1 可见文本调用协议与解析器（P0）

1. **输出调用协议**：
   - **默认紧凑 JSONL 协议**（面向 Gemini、AI Studio 等全站点默认启用）：
     ```json
     {"type": "function_call_start", "name": "read_files", "call_id": 1}
     {"type": "parameter", "key": "path", "value": "src/main.ts"}
     {"type": "function_call_end", "call_id": 1}
     ```
   - **兼容旧版 XML 协议**：继续支持解析包裹在代码块中的 `<function_calls><invoke name="…" call_id="…">…</invoke></function_calls>`，统一归一化为 `{ name, call_id, arguments }` 内部结构。
   - **严禁 `eval` 与拒绝执行裸 JSON**：模型若输出裸 `{"tool": "…", "args": {…}}`，解析器绝不将其作为可执行工具运行，仅作为格式偏离信号触发纠偏提示或自愈。
2. **结果回传格式**：
   - 无论调用成功或报错，统一封装为 `<function_result call_id="1">…</function_result>` 回传，确保单轮并发多工具调用精确对齐。
   - 聊天历史中已发送的 `<function_result>` 自动折叠为整洁的结果摘要卡片；解析折叠时严格校验上下文边界，**严禁将工具输出或用户普通提问中出现的字面量 `<system>` 或源码字符串 `</function_result>` 误折叠或截断**。
3. **流式 DOM 观察与兄弟分段渲染**：
   - 渲染预脚本在聊天视图 `document_start` / 最早期挂载 `MutationObserver`，先于代码块首次绘制接管 `<pre>` / `<code>`，杜绝原始 JSONL 闪烁。
   - 自动剥离站点代码块语言头、复制按钮文本及多语言前缀（如 `json复制代码`），采用括号深度扫描提取 JSON；单代码块内包含多段调用时拆分为 `blockId-s1`、`blockId-s2` 兄弟卡片并共享流式监听与停滞检测（流中断标橙色提示，后续恢复闭合后自动撤除）。

### 5.2 三档动态指令生成与本地元工具（P0）

1. **三档指令（发给模型的工具契约文本固定保持高信噪比英文）**：
   - **Full**：输出所有当前启用工具的完整 JSON Schema，适用于新对话首轮需全量契约或触发错误自愈时。
   - **Compact（默认推荐）**：仅直出高频核心工具及必填参数（WebCodex 场景直出 `list_projects`、`search_project_texts`、`read_files`、`edit_project_files`、`run_shell` 等核心集；浏览器场景直出核心 `browser_*` 工具），其余启用工具仅按前缀列出名称清单，引导模型按需延迟查询。
   - **Remind**：数百字符的轻量级协议格式提醒，供超长对话模型遗忘 JSONL 语法时一键随草稿插入，免重发整套工具表。
2. **动态 `WEBCODEX RULES` 注入**：
   - 仅当工具目录中确实启用对应 WebCodex 工具时动态拼装规则（禁用某工具则绝不在指令中提及该名字）：指导模型合并 `read_files` 行范围（使用 `start_line` + `limit`）、约束 `search_project_texts` 查询结构、要求 `edit_project_files` 避开多行重度转义且**首次报错绝不原样重试而应切换为 `run_shell`**（`bash` 下使用 `<<'EOF'`，Windows PowerShell 下通过多行 here-string 管道传给 `python -`，严禁超长带引号 `python -c`）。
3. **零网络开销本地元工具**：
   - `tool_lookup`（关键词检索工具说明）与 `get_tool_schema`（获取指定工具压缩后的 JSON Schema）直接在渲染层内存中基于已同步工具目录即时返回，不打主进程 IPC 与 MCP 服务器。
   - **前缀自动归一化**：若模型输出 `webcodex.tool_lookup` 或 `mcp__webcodex__get_tool_schema` 且服务端并无同名真实工具，自动归一化至本地元工具执行；若外部服务器确有注册同名工具则不劫持。
   - 当用户点击「全部禁用工具」时，同步阻止元工具自动执行。

### 5.3 SPA 轮次门禁（Turn Gate）与防回放隔离（P0）

在单页聊天应用中，必须以**逻辑身份认领**而非 DOM 节点 ID 决定某张工具卡能否自动执行：

1. **会话代际（`sessionGeneration`）与导航归因**：精确区分真实切换会话（用户点击历史会话、`pushState` 跳转）与伪导航（折叠站点侧栏、打开菜单、新对话首轮由平台通过 `replaceState` 分配正式 URL）。真实切换会话时 `sessionGeneration` 递增，所有在途工具调用结果立刻作废，绝不写入新会话输入框。
2. **回合身份（`turnId`）与跨轮复用支持**：自动执行认领键为 `会话 ID + turnId + call_id`。解决 Gemini / AI Studio / ChatGPT 在同一会话不同轮次反复使用 `call_id: 1` 及相同命令（如多次跑 `rtk test`）时若按 URL 历史签名去重会被误判跳过的问题。
3. **历史基线拦截**：页面初始加载或切入历史对话时已存在的消息气泡全部记入基线——仅渲染为可手动点击 `Run` 的静态卡片，**绝对禁止自动执行**。
4. **晚到 DOM 队列与 Redo 重绑**：适配 AI Studio 先渲染工具卡、后补齐用户气泡正文的异步时序（入待唤醒队列，若期间用户已手动点 `Run` 则自动调度让位）；适配 Gemini 点击「重新生成（Redo）」复用原 `<pre>` 节点时的旧卡解绑与重解析。

### 5.4 三开关合批自动化与草稿保护（P0）

1. **三项独立自动化开关**：
   - `自动执行（Auto Execute）`：自动路径严格复用手动路径（延迟后触发卡片 `Run` 按钮点击），同一回复内的多张工具卡进入串行 Promise 队列依次执行（上一张进入终态后才点下一张）。
   - `自动插入（Auto Insert）`：将 `<function_result>` 转化为输入芯片写入当前会话输入框。
   - `自动发送（Auto Submit）`：满足合批门槛后自动触发站点发送。
2. **批次一等公民（Batch First）**：
   - 同一轮模型回复中的 `N` 个工具调用结果先汇聚于 `pendingInserts`，必须**同时满足**以下三项条件才一次性合并写入并点击一次发送：
     1. 当前无任何排队、运行中（含超过 60 秒的慢调用）、等待结算或正在插入的工具任务（`activeToolWork === 0`）；
     2. 当前站点适配器确认模型已停止流式输出（`isGenerating() === false`，发送控件就绪且停止按钮消失）；
     3. 当前批次世代号 `submitBatchGeneration` 未被新批次或用户取消抢占。
3. **用户草稿最高优先级（`ComposerSnapshot` 保护）**：
   - 工具结果到达及等待模型停止期间持续比对输入框快照（排除工作台自身写入的 `ownedComposerValues`）。一旦检测到用户正在手动编辑输入框草稿，立即中止本次自动提交并锁定该输入框（`abortedEditedComposer`），直至用户主动发送或清空草稿。

### 5.5 多站点适配器与输入芯片管理（P0）

1. **内置站点适配器矩阵**：
   - 深度适配 **Google AI Studio**（含 Playground 及 `/app/apps`、`/apps/<id>` Build/Apps 工作区——仅操作左侧对话区，绝不误触右侧代码编辑器）、**Gemini**（块级富文本换行保留，芯片严格追加在末尾段落之后；优先按 Material 图标语义与当前活动输入容器局部作用域识别发送/停止按钮，全面兼容中/英/日/法/德/韩等多语言界面）、**ChatGPT**、**Claude**、**DeepSeek**、**Qwen**、**Kimi**、**Grok**、**Perplexity**、**OpenRouter**、**Mistral**、**GitHub Copilot**，并提供通用 `DefaultAdapter` 兜底。
2. **输入芯片（`InputChipManager`）**：
   - 长指令与工具结果在输入框上方/内部展示为紧凑可展开标签芯片，不污染用户手写提问区；拦截原生发送按钮点击、`Enter`（按站点规则保留普通回车换行）、`Ctrl+Enter` 及 macOS `Cmd+Enter`，在提交瞬间将未展开芯片无损合并进发送正文；切换会话代际时自动清理旧会话残留芯片。

### 5.6 错误分类与 Gemini 自动自愈（P0）

1. **精确区分工具报错与连接掉线**：
   - 仅在主进程 MCP 调用真实异常边界上解析 JSON-RPC `-32602`、Streamable HTTP `400` 或上游超时 `-32001`，生成结构化 `McpToolErrorMeta`（`unknown_tool` / `invalid_params` / `timeout` / `other`）。
   - **单次参数错误、未知工具或命令超时绝不把工作台连接状态打成 Disconnected，也绝不触发传输层自动重发**；所有已进入 `callTool` 的失败均包成 `<function_result>` 返回模型并标记已执行，防止刷新重跑。
2. **每条失败链最多 1 次的自愈预算**：
   - 当触发可信的 `unknown_tool` / `invalid_params`（HTTP 400），或 Gemini 在工具回传后退化输出裸 `{"tool","args"}` JSON 块时：全自动模式下自动附带一份当前真实的完整 MCP 指令回传纠偏（非全自动模式下在卡片下方展示「附完整指令重试 / 按 MCP 格式重试」行内按钮）。一旦后续任一非元工具调用成功或用户手动发出新消息，自愈预算重置。

---

## 6. 内嵌 WebCodex 运行时与项目管理需求

### 6.1 本地零登录引导（Zero-Login Local Mode，P0）

为彻底消除“使用本机自己的代码还要先注册登录外部账号、手拷 Token 文件”的摩擦，内嵌运行时默认工作在**本地零登录直连模式**：

1. **自动凭据签发与安全落盘**：
   - 首次启动时，`Runtime Supervisor` 使用密码学安全随机数（CSPRNG，256-bit）生成本机专属的用户鉴权凭证 `local-user-token` 与本机 Runner 传输身份凭证（绑定稳定 `client_id`），存入应用专属数据目录（Unix 权限强制 `0600`，Windows 限定当前用户 ACL，可选同步至系统钥匙串）。
2. **动态空闲回环端口分配**：
   - `webcodex-server` 严格绑定本机回环地址 `127.0.0.1`（绝不默认暴露 `0.0.0.0` 公网/局域网接口）。优先复用上次持久化的空闲高端口（如 `58200`~`61000` 区间），若启动前探测已被占用则自动申请新空闲端口，并在内存与配置中同步更新 `Unified MCP Hub` 的上游地址 `http://127.0.0.1:<port>/mcp`，实现**零端口冲突**。
3. **默认启用省流与兼容服务端参数**：
   - 拉起内嵌 `webcodex-server` 时默认注入环境变量：
     - `WEBCODEX_MCP_COMPACT_SCHEMAS=true`
     - `WEBCODEX_MCP_TEXT_JSON_COMPAT=true`
4. **严格依赖顺序启动状态机**：
   - `探测/分配回环端口` → `拉起 webcodex-server` → `轮询确认 /mcp HTTP 就绪` → `生成/校验 runner.toml 并拉起 webcodex-runner` → `确认 Runner 已注册上线` → `Unified MCP Hub 建立携带 Bearer Token 与 X-WebCodex-MCP-Surface: cli 头的 Streamable HTTP 会话并缓存 tools/list`。整个冷启动链路后台并行执行，阻塞主界面时间为 0。

### 6.2 图形化项目与 `runner.toml` 策略管理（P0）

用户无需手写 TOML 文件，工作台提供可视化项目管理面板并实时同步至 `runner.toml`：

1. **项目注册与切换**：
   - 支持添加多个本地代码仓库目录，展示项目别名、绝对路径、Git 当前分支状态及最近活跃时间；支持一键设为「默认工作项目」或按对话需要多项目并存。
2. **可视化安全策略配置（映射 `runner.toml [policy]`）**：
   - `allowed_roots`：严格与用户在界面中已授权添加的项目根目录列表保持一致（**默认不放开整个用户主目录 `~`**，遵循最小权限原则；移除项目时同步从 `allowed_roots` 撤权）。
   - `allow_cwd_anywhere`：默认固定为 `false`，禁止越出已注册项目根目录切换工作目录。
   - `allow_raw_shell`：默认 `true`（启用 `run_shell`），提供图形化安全开关供高敏只读审阅场景一键切换为「纯只读模式（禁用 `run_shell` / `edit_project_files`，仅开放 `list_projects`、`search_project_texts`、`read_files`）」。
   - `max_timeout_secs`（默认 `3600` 秒）与 `max_output_bytes`（默认 `262144` 字节 = 256 KB）可在高级设置中按需调整，修改后由 `Runtime Supervisor` 热重载或平滑重启 `webcodex-runner`。

### 6.3 CLI 精简工具面与长时间异步 Job 生命周期（P0）

1. **固定采用 `cli` 工具面（`X-WebCodex-MCP-Surface: cli`）**：
   - 面向已由网页大模型与工作台持有规划闭环的场景，剥离冗余的服务端 Workflow Session、Memory 等重型引导，默认直接暴露 9 个高内聚核心工具：`list_projects`（未锁定单一默认项目时直出）、`search_project_texts`、`read_files`、`edit_project_files`、`run_shell`、`observe_jobs`、`stop_job`、`read_tool_manifest`、`call_runtime_tool`。
2. **长时间命令转异步 Job 与可视化管控**：
   - `run_shell` 在 Direct 同步预算（约 50 秒）内未结束时自动转为后台 `Job` 返回 `job_id`；模型通过 `observe_jobs` 续读增量输出，或通过 `stop_job` 终止进程。
   - 工作台右侧「任务（Jobs）」面板实时订阅并展示所有活跃及最近结束的 Job（命令摘要、所属项目、已运行时长、尾部日志预览），允许用户随时手动点击 **终止任务（Kill/Stop）**，防止模型启动的 watch 进程或死循环测试耗尽本机 CPU（如无风扇轻薄本长时间满载发热）。
   - 若 `webcodex-runner` 发生瞬时连接闪断重连，支持对账的在途 Job 进入有界 `recovering` 状态恢复跟踪，绝不自动重复执行第二次。

### 6.4 远程多机 Runner 与外部 WebCodex 兼容模式（P1）

在保留单机零登录开箱即用的同时，完整发挥 WebCodex `Server ↔ Runner` 分离架构优势：

1. **接入外部 / 远程 Runner（一对多）**：
   - 工作台「运行时设置 → 多机协同」支持一键开启「允许外部 Runner 接入」（切换绑定局域网地址或配合安全隧道，自动生成一次性 Runner 配对命令与独立传输凭据）。用户在 WSL2、Docker 容器或远程 Linux 编译机上一行命令运行 `webcodex-runner`，即可在工作台项目列表中看到 `agent:<remote_client_id>:<project_id>` 并交由网页 AI 跨机编码。
2. **连接外部已有 WebCodex Server / Desktop**：
   - 支持切换为「外部 WebCodex 模式」：自动扫描本机已有 `dev.webcodex.desktop` / XDG 目录下的 `desktop-state.json`、`webcodex.env` 与 `webcodex-user-token`（或连接远端自托管 WebCodex Server URL + Token），平滑兼容老用户现存环境，且在启动前自动检测端口占用避免双实例冲突。

---

## 7. 内置 Unified MCP Hub、虚拟浏览器工具与 RTK 集成

### 7.1 内置 Unified MCP Hub（取代 Node `npx` Proxy，P0）

桌面主进程内置基于 `@modelcontextprotocol/sdk` 的多上游聚合网关 **Unified MCP Hub**，彻底淘汰外部 `@srbhptl39/mcp-superassistant-proxy` 与本机 Node.js 前置依赖：

1. **全传输协议原生支持**：
   - **Streamable HTTP（支持自定义请求头）**：原生携带 `Authorization: Bearer …`、`X-WebCodex-MCP-Surface: cli` 或第三方 API Header 直连内嵌/远端 MCP 服务。
   - **本地 `stdio` 子进程托管**：直接拉起用户配置的本地命令行 MCP 服务（自动继承第 8.2 节嗅探的完整开发工具链 `PATH`，支持配置专属 `env`、`cwd`，独立捕获 `stderr` 至运行诊断面板）。
   - **SSE 与 WebSocket**：无缝连接现有本地或远端标准 MCP 端点。
2. **`mcp-config.json` 一键兼容导入与命名空间治理**：
   - 支持一键导入/导出社区通用的 `mcpServers` JSON 配置，并内置按需启用的 `CrewDispatch` 模板开关。
   - **工具命名空间防冲突**：当仅启用内置 WebCodex 时保持简洁工具名（或规范化 `webcodex` 前缀，与 `resolveWebCodexFileTools` 规则自动对齐）；当挂载多个外部 MCP 服务出现同名工具时，自动冠以 `<server_id>__<tool_name>` 命名空间隔离，并在侧栏支持按服务维度批量启停或按单工具细粒度勾选。

### 7.2 原生多标签虚拟浏览器工具（`browser_*`，P0）

原扩展中的虚拟浏览器工具升级为工作台原生能力，由主进程直接控制右侧「工作区预览标签组（Preview `WebContentsView`）」：

1. **核心工具集**：
   - `browser_list_tabs` / `browser_open_tab` / `browser_navigate`：管理并跳转预览标签页（如 `http://localhost:3000` 或在线 API 文档）。
   - `browser_read_page` / `browser_console_logs`：提取精简后的页面可访问性树（DOM 摘要 / 正文 Markdown）及最近的前端 Console 报错与未捕获异常。
   - `browser_click` / `browser_type` / `browser_screenshot`：在预览页内执行交互操作并捕获视口截图。
2. **严格自反隔离边界（防提示词注入自我劫持）**：
   - `browser_*` 的操作作用域**物理锁定在「工作区预览标签组」**。
   - **严禁 `browser_*` 枚举、读取、注入脚本或点击「AI 聊天标签组」以及工作台原生控制侧栏 / 设置视图**，杜绝网页恶意内容通过提示词注入反向操控聊天输入框或篡改项目授权目录。

### 7.3 随包内置 RTK（Rust Token Killer）与跨平台压缩规则（P0）

1. **零安装开箱即用**：
   - Windows（`rtk.exe`）、macOS（`rtk`）、Linux（`rtk`）预编译原生二进制随安装包内置于 `resources/bin/`，由 `Runtime Supervisor` 自动前置注入 `webcodex-runner` 进程的 `PATH`。
   - **不污染全局宿主终端**：工作台仅通过注入指令引导模型在 `run_shell` 命令前添加 `rtk` 前缀（或仅启用 `run_process` 时使用 `executable: "rtk"`），**绝不自动执行 `rtk init -g`**，不影响用户外部终端的 Claude Code / Codex CLI Hook；对 stderr 中可能出现的 `[rtk] /!\ No hook installed` 提示保持静默兼容。
2. **内置跨平台安全与防踩坑规则**：
   - 用户在侧栏开启「在 WebCodex 中使用 RTK（Use RTK with WebCodex）」后，动态指令自动注入跨平台压缩规范：
     - **全平台统一命令选型**：优先使用纯 Rust 内置实现的 `rtk find "*" <dir>`、`rtk rg`、`rtk git status/diff/log`、`rtk test <cmd>`、`rtk err <cmd>`；在指令层显式规避 Windows 下 `System32\tree.com` 拦截 `rtk tree` 以及 PowerShell 缺失 `ls`/`grep` 可执行文件的兼容陷阱。
     - **安全红线禁止项**：严格禁止对写文件操作、`python -c`、heredoc（`<<'EOF'`）、输出重定向（`>` / `>>`）、管道（`|`）、机器可读输出（`--json` / `--porcelain`）以及安全取证/哈希校验命令套用 `rtk`。
     - **防幻觉补读机制**：当压缩摘要省略了用户明确询问的精确明细（如具体通过用例数或完整堆栈）时，引导模型补跑一次不带 `rtk` 的原命令读取真实输出。
3. **共享本地省流统计与可视化面板**：
   - 默认沿用 RTK 标准本地 SQLite 历史库路径（不覆写 `RTK_DB_PATH`，与本机已安装的 Codex CLI / Claude Code 自动共享省流账本），在工作台侧栏「任务与省流」页签直接渲染命令调用次数、原始 Token vs 压缩后 Token 与综合节省率（通常可达 75% ~ 97%）。

---

## 8. Windows / macOS / Linux 跨平台适配规范

### 8.1 三端工程规范矩阵

| 维度 | Windows (10 21H2+ / 11) | macOS (13 Ventura+) | Linux (Ubuntu 22.04/24.04+, Fedora, Arch) |
| --- | --- | --- | --- |
| **支持 CPU 架构** | `x64`、`arm64` | `arm64` (Apple Silicon)、`x64` (Intel) | `x64` (`x86_64`)、`arm64` (`aarch64`) |
| **分发安装包格式** | NSIS 安装包（默认单用户免管理员安装）、`.msi`、便携 `.zip` | `.dmg` 磁盘映像 + `.zip`（支持自动更新） | `.AppImage`（通用单文件）、`.deb`、`.rpm` |
| **内嵌原生二进制** | `webcodex-server.exe`、`webcodex-runner.exe`、`rtk.exe` | `webcodex-server`、`webcodex-runner`、`rtk` | `webcodex-server`、`webcodex-runner`、`rtk` |
| **配置目录** | `%APPDATA%\SuperCodexStudio\` | `~/Library/Application Support/SuperCodexStudio/` | `$XDG_CONFIG_HOME/supercodex-studio/`（默认 `~/.config/…`） |
| **运行时状态目录** | `%LOCALAPPDATA%\SuperCodexStudio\runtime\` | `~/Library/Application Support/SuperCodexStudio/runtime/` | `$XDG_DATA_HOME/supercodex-studio/runtime/`（默认 `~/.local/share/…`） |
| **日志目录** | `%LOCALAPPDATA%\SuperCodexStudio\logs\` | `~/Library/Logs/SuperCodexStudio/` | `$XDG_STATE_HOME/supercodex-studio/logs/`（默认 `~/.local/state/…`） |
| **凭据保护策略** | 系统 DPAPI (`safeStorage`) + 当前用户专属 NTFS ACL | Keychain (`safeStorage`) + 文件 `chmod 0600` | Secret Service (`libsecret` / KWallet，回退 `chmod 0600`) |
| **开机静默自启** | 当前用户登录项（`HKCU\...\Run`，`--hidden` 启动至托盘） | `SMAppService` 登录项（静默驻留菜单栏） | `$XDG_CONFIG_HOME/autostart/supercodex-studio.desktop` |
| **进程树回收机制** | **Win32 Job Object** (`KILL_ON_JOB_CLOSE`) + `taskkill /T /F` 兜底 | 独立进程组 `setpgid` + `SIGTERM` (3s) → `SIGKILL` | 独立进程组 / `PR_SET_PDEATHSIG` + `SIGTERM` (3s) → `SIGKILL` |

### 8.2 GUI 启动环境与登录 Shell `PATH` 自动补齐（P0）

从桌面图标、启动台或开机自启拉起的 GUI 进程不会继承用户交互式终端的环境变量，这是此前 macOS 与 Linux 用户频繁遇到 `command not found: pnpm / cargo / python / rtk` 的根因。工作台主进程在启动 `webcodex-runner` 与 `stdio` MCP 子进程前必须执行**环境归一化管道**：

1. **内置工具链优先保障**：将应用包内的 `resources/bin`（承载内置 `rtk`）注入 `PATH`（若系统已安装更新版本的 `rtk`，可在设置中选择“优先系统 PATH”或“优先内置版本”，默认优先内置经过兼容性验证的版本）。
2. **macOS 与 Linux 登录 Shell 嗅探**：
   - 自动以超时受控（≤ 1500ms）的非阻塞方式调用用户默认 `$SHELL -ilc 'env -0'` 提取真实开发 `PATH`（涵盖 `nvm`、`fnm`、`volta`、`pyenv`、`rustup`、`asdf`、`mise`），若超时则自动合并标准兜底路径：`/opt/homebrew/bin`、`/opt/homebrew/sbin`、`/usr/local/bin`、`~/.local/bin`、`~/.cargo/bin`。
3. **Windows 环境变量实时同步**：
   - 启动或重启 Runner 时主动读取并合并注册表 `HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Environment` 与 `HKCU\Environment` 的最新 `Path`，使用户新装 Git / Python / Rust 后无需注销 Windows 即可在工作台点击「刷新运行时」立即生效；默认 Shell 保持与 `WEBCODEX RULES` 对齐的 PowerShell / Bash 双语境支持。

### 8.3 平台专项兼容与旧环境平滑迁移（P0/P1）

1. **旧版分体脚本与独立 WebCodex 冲突检测（P0）**：
   - 首次启动时自动扫描本机是否存在旧版 `MCP-SuperAssistant-G` 启动脚本注册的后台任务：
     - Windows：计划任务 `\McpSuperAssistantWebCodex`、`\McpSuperAssistantProxy` 及 `WebCodex-user-*`；
     - macOS：`~/Library/LaunchAgents/com.mcpsuperassistant.webcodex.plist` 与 `.proxy.plist`；
     - Linux：`~/.config/systemd/user/mcp-superassistant-webcodex.service` 与 `-proxy.service`。
   - 若检测到旧服务正在运行，弹出清晰的一键迁移向导：**自动导入已有 `runner.toml` 项目列表与 `mcp-config.json` 第三方 MCP 配置**，并在用户确认后干净停用旧后台脚本任务，杜绝多套进程重复常驻。
2. **macOS 专项规范**：
   - 全量二进制（Electron 主程序及 `Contents/Resources/bin/` 下的 `webcodex-server`、`webcodex-runner`、`rtk`）均须通过 Hardened Runtime 代码签名与 Apple 公证（Notarization），消除 Gatekeeper 拦截。
   - **TCC 受保护目录预检**：当用户添加位于 `~/Desktop`、`~/Documents`、`~/Downloads` 或外置卷下的项目时，由宿主主进程先行发起一次目录读取触发系统原生授权弹窗，若被拒绝则在 UI 给出跳转到「系统设置 → 隐私与安全性 → 文件和文件夹」的明确指引。
3. **Linux 专项规范**：
   - 默认启用 `--ozone-platform-hint=auto` 自适应 X11 与 Wayland（GNOME / KDE / Hyprland / Sway），确保窗口缩放、剪贴板、系统托盘（StatusNotifierItem / AppIndicator）与中文输入法（Fcitx5 / IBus）正常工作。
   - 针对 Ubuntu 24.04+ 默认限制非特权用户命名空间（AppArmor restricting unprivileged user namespaces）导致 `.AppImage` 内 Chromium 沙箱无法启动的问题，在 `.deb` 包中内置合规 AppArmor profile（`/etc/apparmor.d/supercodex-studio`），并在 `.AppImage` 启动器中提供清晰的沙箱诊断与引导提示。
4. **Windows 专项规范**：
   - 安装包与内嵌 `.exe` 均进行 Authenticode 代码签名，降低 Windows SmartScreen 与 Defender 实时扫描误拦概率。
   - 全程使用原生 Node/Electron API 与 Win32 Job Object 管理子进程，**零 `.ps1` 脚本调用**，彻底规避企业或个人电脑 `ExecutionPolicy Restricted` 导致的启动失败及控制台黑框闪现（强制 `windowsHide: true`）。

---

## 9. 可靠性、超时契约与安全信任边界

### 9.1 四层递增超时与双时钟协同契约（P0）

严格遵守「外层必须比内层活得更久」的第一性原理，防止外层超时重发导致慢命令在后台被双倍执行：

| 层级 | 超时预算 | 职责与超时行为 |
| --- | --- | --- |
| **0. WebCodex `run_shell` Direct 交接窗** | **~50s**（服务端时钟） | 50s 内未完成的终端命令自动转为后台异步 `Job`（默认寿命 ~600s，上限由 `runner.toml` `max_timeout_secs` 决定），返回 `job_id` 供 `observe_jobs` 续读 |
| **1. 主进程 MCP SDK `callTool`** | **120s** | 单次同步 MCP 工具调用硬上限；超时返回携带工具名与已等待时长的错误提示，明确指示模型先查询任务状态而非盲目重发同命令 |
| **2. 调用异常后健康探活** | **8s** | 区分「该次工具执行慢」与「上游 MCP / Server 进程真挂了」；探活正常则保持 Connected 状态 |
| **3. 渲染层 ↔ 主进程 IPC 桥** | **133s** | 完整覆盖 `120s + 8s` 探活余量，杜绝 IPC 先于 SDK 断链 |
| **4. 页面自动执行串行队列兜底** | **138s** | 确保极端异常下工具卡片也必定进入终态解锁队列，绝不永久卡在「运行中」 |

### 9.2 运行时崩溃自愈机制（P0）

- `Runtime Supervisor` 监听内嵌 `webcodex-server` 与 `webcodex-runner` 的进程 `exit` 事件并按需做轻量健康检查（空闲时不高频轮询，仅在连接断开或调用报网络层错误时立即触发探活）。
- 子进程异常退出时采用**有界指数退避重启**（`500ms → 1s → 2s → 5s`）；若 60 秒内连续崩溃超过 4 次，进入熔断停止态并在侧栏弹出「运行时启动异常」诊断横幅与尾部错误日志，避免死循环拉起耗尽系统资源。

### 9.3 纵深安全与信任边界（P0）

```text
网页大模型 (不可信文本源)
   │  仅输出可见 JSONL 文本（严禁 eval）
   ▼
聊天视图隔离 Preload (contextIsolation=true, sandbox=true)
   │  轮次门禁校验 + 白名单类型化 IPC（页面脚本无法直触 Electron / Node / Token）
   ▼
主进程 Unified MCP Hub & Runtime Supervisor
   │  127.0.0.1 回环绑定 + 256-bit Bearer Token + Origin/Header 强校验
   ▼
内嵌 webcodex-server ──准入路由──▶ webcodex-runner ──策略边界──▶ allowed_roots 已授权项目目录
```

1. **渲染容器强隔离**：
   - 所有加载外部网页（AI 聊天站点与预览页）的 `WebContentsView` 强制开启 `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`。
   - 暴露给聊天视图的 `contextBridge` API 仅限受控的工具调用转发与指令状态同步，**绝不向渲染进程暴露 `local-user-token` 明文、任意文件读写接口或任意 `child_process` 执行接口**。
2. **本地回环服务防跨站盲打（Anti-CSRF / Anti-DNS-Rebinding）**：
   - 内嵌 `webcodex-server` 默认仅监听 `127.0.0.1:<动态随机端口>`，且每一次请求（含 `tools/list`）强制校验 256-bit 随机 `Authorization: Bearer` 令牌；拒绝携带外部浏览器网页 `Origin` 头或非精确回环 `Host` 头的非法请求，确保机器上其他浏览器打开恶意网页时无法探测或调用本地 WebCodex。
3. **目录策略与敏感凭据防护**：
   - 结构化文件读写严格限制在用户显式添加的 `allowed_roots` 目录内。
   - 添加项目目录时，若检测到项目根或上级目录为系统高危根路径（如 `/`、`C:\`、整个用户主目录 `~`、`~/.ssh`、`~/.aws`），工作台强制拦截或弹出高危二次确认警告。
   - 状态栏与安全提示明确告知用户：`run_shell` 以当前操作系统用户权限在项目目录内执行，被读取的文件片段与命令 stdout 会发送至其当前使用的网页大模型服务，切勿在对话中要求模型打印私钥或 `.env` 生产密钥。

---

## 10. 非功能性需求（NFR）与可观测性

### 10.1 性能、体积与低功耗预算

1. **启动性能**：桌面工作台冷启动至主界面可交互时间 **≤ 1.8 秒**；内嵌 `webcodex-server` + `webcodex-runner` 后台就绪耗时 **≤ 1.5 秒**。
2. **内存与安装包预算**：
   - 单安装包压缩后体积 **≤ 130 MB**（含 Electron 运行时 + `webcodex-server` + `webcodex-runner` + `rtk` 三件套精简 release 二进制）。
   - 内嵌 Rust 运行时（Server + Runner）空闲常驻内存合计 **≤ 40 MB**；工作台整体（主进程 + 原生侧栏 + 1 个活跃 AI 聊天页）常规内存占用 **≤ 450 MB**。
3. **无风扇轻薄本散热与低功耗友好**：
   - 空闲状态下 CPU 占用率严格 **< 0.5%**（事件驱动架构，禁止后台高频定时轮询端口或无节制 DOM 全树扫描；流式代码块更新必须节流渲染）。
   - 侧栏「任务（Jobs）」面板在检测到单任务持续高负载运行超过 5 分钟时温和展示运行耗时提醒，方便用户在 MacBook Air 等无风扇设备上随时一键终止失控构建/测试进程。

### 10.2 自动更新与版本演进

- 支持 GitHub Releases（或自建更新源）三端增量/全量更新检测（Windows NSIS Updater、macOS `Squirrel.Mac`、Linux `AppImageUpdate` / 包管理器提示）。
- **安全更新门禁**：当存在正在执行的工具调用或活跃后台 `Job` 时，绝不强制自动重启应用；仅下载就绪并在底栏提示「更新已就绪，待当前任务完成后重启生效」。
- 支持高级用户在设置中指定自定义 `WEBCODEX_RUNTIME_DIR` 覆盖内置二进制，以便在不升级整个桌面工作台的情况下独立尝鲜上游新版 `webcodex-server` / `runner`。

### 10.3 可观测性与一键诊断包

- 所有子进程日志（`server.log`、`runner.log`、`mcp-hub.log`、各第三方 `stdio` MCP 错误流）采用大小轮转（单文件上限 10 MB，最多保留 3 份），防止撑爆磁盘。
- 「运行诊断 → 导出排障包」可一键打包最近运行日志、系统平台摘要、端口与进程状态、已启用工具名清单，并在导出前**自动正则脱敏所有 `Bearer` Token、API Key、环境变量密钥及用户聊天正文**。

---

## 11. 开源合规与许可证策略

整合软件涉及多套上游开源组件，发行时严格履行以下合规义务：

| 组件 | 原始许可证 | 在整合发行版中的集成形态与合规处理 |
| --- | --- | --- |
| **MCP SuperAssistant G 核心** | `GPL-3.0-or-later`（含上游 `MIT` 基线） | 桌面壳层、协议解析、轮次门禁、适配器与 Unified MCP Hub 的核心源码 |
| **WebCodex (`server` / `runner`)** | `Apache-2.0` | Apache-2.0 与 GPLv3 兼容；随包分发预编译二进制及对应版本源码引用，完整保留 Apache-2.0 `LICENSE` 与 `NOTICE` |
| **RTK (`rtk-ai/rtk`)** | `Apache-2.0` / `MIT` | 随包分发独立命令行二进制，保留原始版权声明与许可证文件 |
| **Electron / Chromium** | `MIT` / `BSD-3-Clause` 等宽松许可证 | 保留 `LICENSES.chromium.html` 与 Electron 版权文件 |

- **整包发行许可证**：**SuperCodex Studio** 整体采用 **`GNU General Public License v3.0 or later (GPL-3.0-or-later)`** 发布；仓库与安装包内内置「关于与开源许可」页面，完整展示各上游组件归属、版本 Commit Hash 与对应源码获取链接。

---

## 12. 里程碑规划与验收标准

### 12.1 研发里程碑（Milestones）

#### M1：MVP 单机零配置一体化闭环（核心交付）
- 完成 Electron 多 `WebContentsView` 工作台壳层（AI 标签栏 + 原生右侧控制侧栏）与纯净 Chromium 会话登录适配（Google AI Studio / Gemini / ChatGPT 正常登录并持久化会话）。
- 完整移植 `MCP SuperAssistant G` 内容层引擎（JSONL/XML 解析器、SPA 轮次门禁、合批 `AutomationService`、`ComposerSnapshot` 草稿保护、`InputChipManager`、多站点适配器、Gemini 自愈与分层超时）。
- 实现 `Runtime Supervisor` 与内嵌 `webcodex-server` + `webcodex-runner` 零登录自动签发 Token、动态回环端口绑定、图形化项目增删（自动生成 `runner.toml`）及三端登录 Shell `PATH` 自动嗅探与进程树干净回收。
- 打通 Windows、macOS、Linux 本地打包构建与单机多轮「搜码 → 读码 → 改码 → `run_shell` 测试 → 自动回传」完整闭环。

#### M2：Unified MCP Hub、内置 RTK 与分屏预览视觉闭环
- 完成主进程多协议 `Unified MCP Hub`（支持第三方 `stdio` / `SSE` / `Streamable HTTP` / `WebSocket` MCP 服务管理与 `mcp-config.json` 一键导入）。
- 随包内嵌三端 `rtk` 二进制，打通侧栏 RTK 一键开关、跨平台命令防踩坑指令注入与本地 `history.db` 可视化省流统计面板。
- 上线右侧可折叠「本地预览分屏」及原生 `browser_*` 虚拟浏览器工具集（严格物理隔离聊天标签页），跑通前端「改码 → 起后台开发服务 Job → 预览页读 DOM/截图验收」全栈闭环；完成后台异步 `Job` 可视化查看与手动终止面板。

#### M3：多机远程 Runner、旧环境迁移与三端自动化发布
- 上线「远程多机 Runner 接入（WSL2 / 容器 / 远程 Linux 主机）」与「连接外部已有 WebCodex Server」进阶模式。
- 上线旧版分体启动脚本（Windows 计划任务 / macOS `launchd` / Linux `systemd --user`）自动检测、配置一键迁移与停用向导。
- 接入 Windows / macOS / Ubuntu 三端 GitHub Actions 自动化构建、端到端集成测试、代码签名公证与增量自动更新通道。

### 12.2 端到端核心验收标准（Definition of Done）

1. **零依赖开箱验收**：在一台未安装 Node.js、未安装独立 WebCodex Desktop、未安装 RTK 的全新 Windows 11、macOS (Apple Silicon) 和 Ubuntu 24.04 桌面环境中，安装本软件后 60 秒内完成目录授权并在 Gemini / AI Studio 中成功自动执行 `list_projects`、`read_files`、`edit_project_files` 与带 `rtk` 压缩的 `run_shell`。
2. **防竞态与长任务回归验收**：
   - 同一回复并发输出 3 个以上工具调用（含 1 个耗时 >60 秒的慢命令）时，严格等齐全部结果且模型停止生成后才合并发送 **1 条** `<function_result>` 消息，无双发、无抢跑；
   - 超过 50 秒的 `run_shell` 平滑转为 WebCodex 异步 `Job`，可在侧栏实时查看日志或手动点击停止；
   - 刷新对话、打开历史对话、切换会话标签页或用户在等待期间修改输入框草稿时，100% 拦截历史回放、跨会话串写与覆盖用户草稿。
3. **跨平台生命周期干净度验收**：
   - 在 Windows、macOS、Linux 三端执行正常退出或强制杀死工作台主进程后，系统内无残留的孤儿 `webcodex-server`、`webcodex-runner` 或 `stdio` MCP 子进程；
   - macOS 与 Linux 从桌面图标双击启动时，`run_shell` 内可正常识别用户通过 Homebrew / `nvm` / `cargo` / `~/.local/bin` 安装的开发工具链。
4. **安全隔离验收**：
   - 机器外部浏览器访问 `http://127.0.0.1:<动态端口>/mcp` 在无 Bearer Token 或带网页 `Origin` 头时 100% 被拒绝；
   - 模型调用 `run_shell` 或 `read_files` 尝试越出 `allowed_roots` 访问未授权目录被 Runner 策略拦截；调用 `browser_*` 无法读取或操作 AI 聊天标签页本身。
