<div align="center">
  <img src="resources/icons/logo.svg" alt="SuperCodex Studio Logo" width="88" height="88" />
  <h1>SuperCodex Studio</h1>
  <p>
    <strong>跨平台一体化 AI 编程桌面工作台</strong><br />
    深度融合网页 AI 对话协议引擎（MCP SuperAssistant G）&times; 本地代码运行时（WebCodex）&times; 终端输出压缩器（RTK）
  </p>
  <p>
    <a href="README.md">English</a> &bull; <a href="README.zh-CN.md">简体中文</a>
  </p>
  <p>
    <img src="https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg" alt="License: GPL-3.0-or-later" />
    <img src="https://img.shields.io/badge/Electron-35-47848F.svg" alt="Electron 35" />
    <img src="https://img.shields.io/badge/Node-%3E%3D22.13.0-339933.svg" alt="Node >= 22.13.0" />
    <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey.svg" alt="Platforms" />
  </p>
</div>

---

## 项目简介

**SuperCodex Studio** 是一款基于 Electron、React 与 TypeScript 构建的跨平台（Windows / macOS / Linux）独立 AI 编程工作台。它将原本分散在浏览器扩展、外部 Node.js SSE 代理与各平台后台启动脚本中的组件整合为单一桌面应用：

- **直接使用已有网页 AI 账号**（Gemini、Google AI Studio、ChatGPT、Claude、DeepSeek、Grok 等）对本地代码仓库进行多轮读码、改码、运行测试与页面验收，**无需额外支付 API 按量计费账单**。
- **开箱即用、零手工胶水配置**：主进程自动管理内嵌 [`webcodex`](https://github.com/yyjeqhc/webcodex)（`webcodex`、`webcodex-server`、`webcodex-runner`）与 [`rtk`](https://github.com/rtk-ai/rtk) 原生二进制、回环端口分配、临时凭证签发及子进程生命周期。

---

## 核心特性

- **内嵌 WebCodex 运行时与零孤儿进程守护**
  - 通过 `binaries.lock.json` 锁定并校验 `webcodex` (v0.5.1) 与 `rtk` (v1.3.0) 的 SHA256，按平台自动拉取。
  - 自动在 `127.0.0.1` 分配回环端口，使用 Electron `safeStorage`（Windows DPAPI / macOS Keychain / Linux Secret Service，无桌面密钥环时降级为 `0600` 权限文件）保管运行时凭证。
  - 基于 Windows 内核 Job Object（通过 `koffi` 绑定 `KILL_ON_JOB_CLOSE`）与 POSIX 进程组（`SIGTERM` &rarr; `SIGKILL`）确保主进程退出或异常崩溃时不遗留孤儿后台进程。
  - 支持切换至外部/远端 `webcodex-server` 配对模式，方便协同 WSL2、Docker 或远端服务器上的代码目录。

- **网页对话自动化闭环引擎（`src/chat-engine`）**
  - 从网页 AI 流式输出中解析结构化工具调用，经主进程执行并将结果合批回填至输入框。
  - 支持可配置延时的 `自动执行 / 自动插入 / 自动发送` 与紧急暂停开关，内建 SPA 路由追踪、轮次门禁（Turn Gate）、Gemini 简写自愈预算以及 `Compact` / `Full` / `Custom` 指令生成模式。

- **Unified MCP Hub 多协议聚合网关（`src/main/mcp-hub`）**
  - 统一聚合内嵌 WebCodex 工具、隔离预览浏览器工具（`browser_*`）以及外部 `stdio`、`streamable-http`、`sse`、`websocket` MCP 上游服务。
  - 支持确定性的 `<namespace>__<toolName>` 冲突消歧、标准 MCP JSON 导入/导出、单工具启停开关以及 `tool_lookup` / `get_tool_schema` 元工具。

- **内置项目文件树与 CodeMirror 6 代码编辑器（`Cmd/Ctrl + E`）**
  - 支持项目目录浏览、全局内容检索、13+ 语言语法高亮编辑、图片预览及外部文件修改冲突检测。
  - 严格遵循单项目只读标记与全局安全只读模式，支持安全创建、重命名与移入回收站。

- **隔离实时预览分屏与 `browser_*` 视觉闭环工具**
  - 在独立沙箱会话（`persist:preview-sandbox`）中加载本地开发预览页，与 AI 对话 Cookie 会话（`persist:ai-workspace`）物理隔离。
  - 内置 `browser_list_tabs`、`browser_read_tab`、`browser_snapshot_tab`、`browser_interact_tab`、`browser_screenshot`、控制台日志采集等工具，并提供细粒度的读/控权限开关。

- **RTK 终端省流与后台任务监控**
  - 随包集成 Rust Token Killer（`rtk`）指令集与 Token 节省统计面板。
  - 实时追踪异步长耗时任务，超过阈值自动温和提示并支持一键终止。

- **纯净登录会话与旧版环境迁移**
  - 统一维护标准 Chromium User-Agent 与 Client Hints 一致性，并内置系统浏览器登录引导与 Chrome/Edge 会话导入助手（推荐优先使用），避免嵌入式浏览器登录触发风控拦截。
  - 内建 `LegacyMigrator`，可自动检测并清理旧版分体式 WebCodex / `mcp-superassistant-proxy` 配置与计划任务。

- **双语界面与主题适配**
  - 完整支持简体中文与英文（`zh-CN` / `en` / `auto`）、深色/浅色/跟随系统主题、系统托盘常驻与可拖拽收起的侧边控制栏（`Cmd/Ctrl + B`）。

---

## 支持的 AI 网页平台

内置站点预设与适配器列表（定义于 `src/shared/schemas/config.schema.ts` 与 `src/chat-engine/plugins/adapters`）：

| 主要预设站点 | 更多预设站点 |
| --- | --- |
| ChatGPT (`chatgpt.com`) | Perplexity (`www.perplexity.ai`) |
| Claude (`claude.ai`) | Qwen Chat (`chat.qwen.ai`) |
| Gemini (`gemini.google.com`) | Kimi (`kimi.moonshot.cn`) |
| Google AI Studio (`aistudio.google.com`，含 Apps) | Z.ai / GLM (`chat.z.ai`) |
| DeepSeek (`chat.deepseek.com`) | Mistral Le Chat (`chat.mistral.ai`) |
| Grok (`grok.com`) | GitHub Copilot (`github.com/copilot`) |
| Microsoft Copilot (`copilot.cloud.microsoft`) | OpenRouter Chat (`openrouter.ai/chat`) |
| | T3 Chat (`t3.chat`) |

也可通过「新建标签页」输入任意自定义网页 AI 地址（由 `DefaultAdapter` 兜底适配）。（注：`muse.ai` 因平台安全策略禁止触发外部本地工具执行，未列入内置预设；如需普通对话与文件拖拽，仍可通过自定义地址打开。）

### 登录提示（推荐从浏览器导入会话）

> [!IMPORTANT]
> **请尽量通过系统浏览器导入会话，不要直接在应用内置标签页中登录账号。**
> Google（Gemini / Google AI Studio）等平台的安全策略可能会拦截嵌入式窗口的直接登录请求，并触发类似 **“此浏览器或应用可能不安全”** 的安全报错。

推荐登录步骤：

1. 点击窗口右上角的 **设置（齿轮图标）**，下滑找到 **AI 登录会话助手**。
2. 点击 **在系统浏览器中登录**（或直接在系统 Chrome / Edge 浏览器中打开目标 AI 站点并完成账号登录）。
3. 返回应用，点击 **从 Chrome 导入会话** 或 **从 Edge 导入会话**，即可一键导入登录状态并自动刷新标签页。
4. **macOS 权限说明（已适配 macOS 27.3）**：
   - **浏览器数据目录授权**：首次点击导入若弹出“允许访问你的 Google Chrome / Microsoft Edge 数据吗？”，请点击 **允许**。若被拦截，可在 **系统设置 → 隐私与安全性 → 文件与文件夹** 中为 **SuperCodex Studio** 开启对应数据权限（或进入「访问受保护的文件夹」添加目录）；若使用 **完全磁盘访问权限**，macOS 27.3 会优先提示「选取可访问的文件夹以代替完全磁盘访问权限」，点击 **选取文件夹** 并按 `⌘⇧G` 粘贴 `~/Library/Application Support/Google/Chrome`（或 Edge 对应目录）即可（切勿选取 `~/Library` 等范围过宽的父目录）；若选择「绕过系统保护 → 打开完全磁盘访问」，需退出并重新打开应用生效。
   - **钥匙串解密授权**：随后若弹出钥匙串授权提示（读取 `Chrome Safe Storage` / `Microsoft Edge Safe Storage`），请输入 Mac 登录密码并点击 **允许**（仅需授权一次，派生密钥缓存后可自动静默续期）。若此前直接登录已被拦截，可先点击 **清理认证缓存并重试** 再重新导入。

<p align="center">
  <img src="docs/images/login-session-helper.png" alt="设置 - AI 登录会话助手" width="420" />
</p>

---

## 架构与安全设计

- **三方最小权限 IPC 路由（`src/main/ipc/ipc-router.ts`）**：所有 IPC 通道按 `shell` / `chat` / `preview` 校验 `event.sender.id`，AI 聊天页与预览页无法越权调用桌面管理通道（直接拦截并返回 `IPC_FORBIDDEN`）。
- **高危目录授权拦截（`src/main/runtime/config-renderer.ts`）**：校验并解析项目 `realpath`，禁止挂载系统关键根目录或敏感凭证目录（`/`、`C:\`、用户主目录根路径、`~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.kube`、`~/.docker`、`/etc`、`/System` 等）。
- **日志脱敏与诊断导出（`src/main/storage/log-manager.ts`）**：滚动日志在落盘及导出诊断 ZIP 包时会自动脱敏 `Bearer` Token、WebCodex Token、API Key 及 URL 查询密钥参数。

---

## 快速开始（本地开发）

### 环境要求

- **Node.js**：`>= 22.13.0`
- **pnpm**：`9.15.9`
- **Google Chrome / Chromium**：仅运行 `pnpm test:dom` 离线 DOM 回归测试时需要

### 1. 克隆仓库并安装依赖

```bash
git clone https://github.com/Jstrom2022/supercodex-studio.git
cd supercodex-studio
pnpm install
```

### 2. 下载并校验原生二进制

根据当前操作系统和 CPU 架构，从 `binaries.lock.json` 下载 `webcodex` 与 `rtk` 并执行 SHA256 校验（输出至 `resources/bin/<platform>-<arch>/`）：

```bash
pnpm fetch:binaries
```

常用参数：

```bash
# 指定目标平台架构（如 darwin-arm64 / darwin-x64 / linux-x64 / win32-x64）
node scripts/fetch-binaries.mjs --target linux-x64

# 仅校验本地二进制完整性而不触发下载
node scripts/fetch-binaries.mjs --check
```

### 3. 启动开发环境

```bash
pnpm dev
```

---

## 构建、测试与打包命令

| 命令 | 说明 |
| --- | --- |
| `pnpm type-check` | 执行 TypeScript 增量类型检查（`tsc --build`） |
| `pnpm lint` | 对 `src/**/*.{ts,tsx}` 运行 ESLint 检查 |
| `pnpm format` | 使用 Prettier 格式化源码与构建脚本 |
| `pnpm test:unit` | 运行 Vitest 单元测试（`tests/unit`，限制 `--maxWorkers=4`） |
| `pnpm test:dom` | 运行离线 Headless Chrome DOM 协议回归测试（`tests/dom`） |
| `pnpm test` | 依次运行 `test:unit` 与 `test:dom` |
| `pnpm test:e2e` | 运行 Playwright Electron 端到端测试（`tests/e2e`） |
| `pnpm build` | 构建 Electron 主进程、单文件沙箱预加载脚本与渲染层产物至 `out/` |
| `pnpm generate:notices` | 根据 `package.json` 与 `binaries.lock.json` 更新 `THIRD_PARTY_NOTICES.txt` |
| `pnpm package:dir` | 生成未压缩的应用目录至 `release/` |
| `pnpm package:mac` | 打包 macOS 安装包（`.dmg` / `.zip`） |
| `pnpm package:win` | 打包 Windows 安装包（NSIS `.exe` / `.zip`） |
| `pnpm package:linux` | 打包 Linux 安装包（`AppImage` / `.deb` / `.rpm`） |

推送 `v*` 标签至 GitHub 后，[`.github/workflows/ci-release.yml`](.github/workflows/ci-release.yml) 会自动执行跨平台验证与三端安装包构建。

---

## 目录结构

```text
supercodex-studio/
├── .github/workflows/        # CI 验证与三端发布流水线
├── build/                    # 打包辅助资源（macOS entitlements、Linux 安装后脚本）
├── docs/                     # 产品需求（PRD）、实施计划（PLAN）与详细设计文档
├── resources/
│   ├── apparmor/             # Ubuntu 24.04+ Chromium 沙箱 AppArmor 配置
│   ├── icons/                # 应用图标与 SVG 品牌标识
│   └── bin/                  # 由 fetch:binaries 下载的原生二进制（已被 Git 忽略）
├── scripts/                  # 二进制拉取校验脚本、开源声明生成脚本、DOM 测试运行器
├── src/
│   ├── shared/               # 跨进程类型契约、IPC 通道定义、i18n 与指令生成器
│   ├── chat-engine/          # 网页对话协议解析、轮次门禁、15+ 站点适配器
│   ├── preload/              # 沙箱隔离的 Preload 入口（shell / chat / preview）
│   ├── main/                 # Electron 主进程（运行时监管、UnifiedMcpHub、密钥库、标签管理）
│   └── renderer/             # React 19 桌面界面、侧边栏面板与 CodeMirror 6 代码编辑视图
├── tests/
│   ├── unit/                 # Vitest 单元测试
│   ├── dom/                  # Headless Chrome 离线 DOM 回归测试
│   └── e2e/                  # Playwright Electron 端到端测试
├── binaries.lock.json        # WebCodex 与 RTK 的锁版本下载地址及 SHA256 清单
├── electron.vite.config.ts   # electron-vite 构建配置
└── electron-builder.yml      # 跨平台安装包构建配置
```

### 设计文档

- [产品需求文档 (PRD)](docs/PRD.md)
- [研发实施计划 (PLAN)](docs/PLAN.md)
- [详细工程设计 (DETAILED_DESIGN)](docs/DETAILED_DESIGN.md)

---

## 开源协议与致谢

本项目基于 **GNU General Public License v3.0 or later（`GPL-3.0-or-later`）** 开源，完整条款见 [LICENSE](LICENSE)。

本项目吸收并集成了以下优秀开源项目（详见 [LICENSE-UPSTREAM-MIT](LICENSE-UPSTREAM-MIT) 与 [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)）：

- **MCP SuperAssistant G**（`GPL-3.0-or-later`）：网页对话协议闭环引擎、轮次门禁、Gemini 自愈与站点适配器。
- **MCP SuperAssistant**（`MIT`）：由 Saurabh Patel 及贡献者开创的原始浏览器扩展架构。
- **WebCodex**（`Apache-2.0`）：提供安全可控的本机/远端代码工作区运行时（`webcodex`、`webcodex-server`、`webcodex-runner`）。
- **RTK — Rust Token Killer**（`Apache-2.0`）：面向大模型上下文优化的终端输出压缩工具。

感谢 <a href="https://linux.do" rel="nofollow">Linux DO</a> 提供宣传平台。
