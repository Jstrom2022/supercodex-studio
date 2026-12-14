# SuperCodex Studio 研发实施计划（Implementation Plan）

> **关联文档**：`PRD.md` (产品需求基线)、`DETAILED_DESIGN.md` (详细工程设计)  
> **建仓策略**：新建独立桌面应用仓库 `supercodex-studio`，抽离迁移核心协议解析、轮次门禁与适配器资产，彻底剥离 Chrome/Firefox 扩展构建链  
> **构建分工**：本地开发机仅做当前宿主架构低负载增量编译与单实例验证；Windows / macOS / Linux 全架构安装包矩阵统一由 GitHub Actions 分平台原生 Runner 构建

---

## 目录

1. [总体交付策略与本机资源保护规范](#1-总体交付策略与本机资源保护规范)
2. [原仓库核心资产抽离与清洗清单](#2-原仓库核心资产抽离与清洗清单)
3. [分阶段研发里程碑与 WBS 任务拆解（Phase 0 ~ Phase 3）](#3-分阶段研发里程碑与-wbs-任务拆解phase-0--phase-3)
4. [关键路径与并行研发依赖拓扑](#4-关键路径与并行研发依赖拓扑)
5. [三端二进制供应链与 CI/CD 发布流水线计划](#5-三端二进制供应链与-cicd-发布流水线计划)
6. [分层测试体系与质量门禁计划](#6-分层测试体系与质量门禁计划)
7. [关键技术风险登记册与应对预案](#7-关键技术风险登记册与应对预案)

---

## 1. 总体交付策略与本机资源保护规范

### 1.1 渐进式交付策略（瀑布迭代 + 步步可验）

遵循「**先稳内核，再搭宿主，后扩生态**」的工程推进路线，避免推倒重写造成原扩展已修复的数十项聊天页竞态 Bug 回潮：

1. **零退化内核平移（Phase 0）**：先把不依赖 Electron UI 的 `shared` 契约与 `chat-engine`（JSONL 解析、SPA 轮次门禁、15+ 站点适配器、合批自动化、自愈预算）抽离至新仓库，剥离 `chrome.*` 依赖后，第一时间把原仓库全部核心单元测试与离线 DOM 回归测试跑绿。
2. **最小端到端闭环（Phase 1 / M1）**：优先打通 Electron 多 `WebContentsView` + 纯净 Google 登录会话 + 内嵌 WebCodex 零登录直连，在宿主机实测跑通「选本地文件夹 → 网页 AI 多轮读码/改码/跑终端命令 → 自动回填」。
3. **全栈能力增强（Phase 2 / M2）**：在稳定单机闭环之上，横向扩展第三方多协议 MCP 聚合、随包内置 RTK 省流面板以及本地预览分屏 `browser_*` 视觉闭环。
4. **跨端交付与平滑演进（Phase 3 / M3）**：补齐远程多机 Runner、旧版分体脚本一键迁移向导及 GitHub Actions 三端签名自动更新流水线。

### 1.2 本地开发机资源保护约束（低功耗与无风扇设备友好）

为兼顾无风扇轻薄笔记本（如 8 核 / 16GB 内存设备）在日常开发与自动化回归中的散热与内存余量，研发与测试脚本内建以下约束：

1. **按需单架构拉取二进制**：`pnpm fetch:binaries` 默认仅读取 `process.platform` 与 `process.arch`（本地默认仅下载当前宿主机架构的 `webcodex` / `webcodex-server` / `webcodex-runner` / `rtk`），避免本地无故拉取或交叉打包全平台安装包。
2. **限制编译与测试并发度**：
   - 单元测试与类型检查限制最大并发 Worker 数为 `4`（如 `vitest run --pool=forks --maxWorkers=4`，`tsc --build` 启用增量 `.tsbuildinfo`）；
   - 固定复用 `out/` 与 `node_modules/.cache` 构建缓存目录，日常迭代严禁无故执行全量 `clean`。
3. **单实例串行运行与即时清场**：
   - 本地开发启动（`pnpm dev`）与 Electron E2E 测试（`pnpm test:e2e`）通过单实例文件锁互斥，**同一时间本机只允许运行 1 个 Electron 实例与 1 组 `webcodex-server`/`runner`**，严禁使用 `nohup` 或 `&` 在后台并发跑多个测试实例；
   - 所有测试套件在 `afterAll` 与 `process.on('exit')` 中强制调用 `ProcessGuard.disposeAll()` 彻底关闭子进程组，防止后台残留进程导致持续发热降频。

---

## 2. 原仓库核心资产抽离与清洗清单

从当前 `MCP-SuperAssistant-G` 仓库向新仓库 `supercodex-studio` 迁移时，严格按以下三类边界执行裁剪：

### 2.1 四批次自底向上抽离表

| 批次 | 源路径（`MCP-SuperAssistant-G`） | 目标路径（`supercodex-studio`） | 清洗与改造动作 |
| --- | --- | --- | --- |
| **Batch 1：纯契约与指令层** | `packages/shared/lib/mcpToolTimeout.ts`<br/>`packages/shared/lib/mcpToolError.ts`<br/>`packages/shared/lib/i18n/`<br/>`pages/content/src/components/sidebar/Instructions/*` | `src/shared/constants/timeouts.ts`<br/>`src/shared/mcp/error-classifier.ts`<br/>`src/shared/i18n/`<br/>`src/shared/instructions/` | 移除 `@extension/*` workspace 别名，统一改为 `@shared/*`；为 RTK 指令生成器增加 `hostPlatform` 参数 |
| **Batch 2：网页协议闭环内核** | `pages/content/src/render_prescript/`<br/>`pages/content/src/services/`<br/>`pages/content/src/plugins/adapters/`<br/>`pages/content/src/core/metaTools.ts` | `src/chat-engine/render-prescript/`<br/>`src/chat-engine/services/`<br/>`src/chat-engine/adapters/`<br/>`src/chat-engine/mcp/meta-tools.ts` | 1. 以 `ChatIpcBridge` 替代 `ContextBridge`；<br/>2. 移除 `PluginContext.chrome`；<br/>3. 用主进程推送的 `ChatEngineSnapshot` 替代 Zustand 跨页 `chrome.storage.onChanged` 监听 |
| **Batch 3：页面提取脚本** | `chrome-extension/src/background/browser-tools/extractor.ts` | `src/main/browser-tools/page-extractor.ts` | 保留全部纯 DOM 提取与交互序列函数，改为通过预览视图 `webContents.executeJavaScript` 调用 |
| **Batch 4：核心回归测试集** | `instructionGeneratorCompact.test.ts`、`metaTools.test.ts`、`toolErrorMeta.test.ts`、`toolCallTimeout.test.ts`、`jsonFunctionParser.test.ts`、`spaNavigation.test.ts`、`scripts/dom-tests/` | `tests/unit/`<br/>`tests/dom/` | 解除对 `chrome.runtime` Mock 的依赖，补充命名空间路由、配置脱敏与 `ProcessGuard` 单元测试 |

### 2.2 明确废弃不再迁入的模块（减负清单）

- **扩展构建与热更新胶水**：`chrome-extension/manifest.ts`、`packages/hmr`、`packages/module-manager`、`packages/zipper`、`packages/vite-config`、`webextension-polyfill`、Firefox 兼容分支（`CLI_CEB_FIREFOX`）。
- **MV3 特有防御补丁**：`context-bridge.ts` 中的 `receiving end does not exist` 冷启动重试、`chrome.runtime.id` 30 秒周期存活定时器、`pages/content/src/index.ts` 中的 Shadow DOM `setupSidebarRecovery` 定时器。
- **外部代理依赖**：`@srbhptl39/mcp-superassistant-proxy` 及 `scripts/webcodex/start-mcp-webcodex*.mjs` 启动脚本（其服务标识符仅作为常量保留在 `legacy-migrator.ts` 中用于老用户环境检测与卸载）。

---

## 3. 分阶段研发里程碑与 WBS 任务拆解（Phase 0 ~ Phase 3）

### Phase 0：独立仓库脚手架、二进制供应链与内核平移

| 任务编号 | 任务名称 | 关联设计 | 前置依赖 | 交付物与完成定义（DoD） |
| --- | --- | --- | --- | --- |
| **T0.1** | 初始化独立仓库与低负载构建基座 | 第 1.1~1.2 节 | 无 | 建立 `supercodex-studio` 仓库，配妥 `electron-vite`（`main` / 3 个 `preload` / `renderer`）、`TypeScript 5.9`、`TailwindCSS`、ESLint/Prettier 及 `--maxWorkers=4` 测试脚本，`pnpm type-check` 与空壳启动通过 |
| **T0.2** | 编写上游原生二进制拉取与校验脚本 | 第 1.2、8.1 节 | T0.1 | 完成 `scripts/fetch-binaries.mjs`，锁定 `WebCodex v0.5.1+`（`webcodex` / `server` / `runner`）与 `RTK` 官方归档 URL 及 SHA256 清单；默认仅下载宿主机架构并赋予可执行权限（`chmod 755`） |
| **T0.3** | 抽离迁移 `shared` 与 `chat-engine` 及既有测试 | 第 1.3、4 章 | T0.1 | 完成第 2.1 节 Batch 1~4 代码抽离与无 `chrome.*` 改造；原仓库迁入的解析器、轮次门禁、指令生成、错误分类与离线流式 DOM 测试 100% 通过 |

### Phase 1（M1）：单机零配置一体化 MVP 闭环

| 任务编号 | 任务名称 | 关联设计 | 前置依赖 | 交付物与完成定义（DoD） |
| --- | --- | --- | --- | --- |
| **T1.1** | 实现三权分立类型化 IPC 总线与持久化底座 | 第 3、10.1~10.2 节 | T0.1 | 完成 `IpcRouter`（严格校验 `Shell` / `Chat` / `Preview` 发送方身份）、串行原子写入 `ConfigStore`、`safeStorage` 加密 `SecretVault`（含 `0600` 权限保障）与滚动 `LogManager` |
| **T1.2** | 实现多 `WebContentsView` 窗口布局与纯净登录会话 | 第 2.1~2.2 节 | T1.1 | 完成 `WorkspaceWindow` 动态矩形分割、`TabManager` 多 AI 标签保活切换、`persist:ai-workspace` 标准 Chrome UA 与 `Sec-CH-UA` 清洗及 OAuth 弹窗同分区承接；实测 Google AI Studio / Gemini / ChatGPT 登录成功且重启免重登 |
| **T1.3** | 实现三端环境嗅探、进程树守护与 `RuntimeSupervisor` | 第 5.1~5.3、9.1~9.3 节 | T0.2, T1.1 | 完成 `AppPaths`、边界标记版 `resolveNormalizedChildEnv`、`ProcessGuard`（Windows `koffi` Job Object + Unix 进程组）、零登录 Bootstrap、动态空闲端口分配、`ConfigRenderer`（`webcodex.env` + `runner.toml` + 高危目录拦截）与指数退避自愈状态机 |
| **T1.4** | 实现 `UnifiedMcpHub` 核心版（直连内置 WebCodex） | 第 6.1、6.3 节 | T1.3 | 基于 `@modelcontextprotocol/sdk` `StreamableHTTPClientTransport`（注入 `Bearer` 与 `X-WebCodex-MCP-Surface: cli`）直连内嵌 Server，打通 `tools/list` 缓存、4 层超时（`120/8/133/138s`）与 `McpToolErrorMeta` 边界分类 |
| **T1.5** | 开发原生壳层 UI MVP 与首次 30s 引导并跑通闭环 | 第 4.3 节、PRD 第 4 章 | T0.3, T1.2, T1.4 | 完成顶栏 AI 标签页管理、右侧固定侧栏（工作区项目增删、自动化三开关、Full/Compact/Remind 指令注入、工具列表开关、自定义指令与运行日志）及首次启动选目录引导；实测 Gemini / AI Studio 多轮自动读改代码与 `run_shell` 完整闭环 |

### Phase 2（M2）：多协议 MCP Hub、内置 RTK 与预览分屏视觉闭环

| 任务编号 | 任务名称 | 关联设计 | 前置依赖 | 交付物与完成定义（DoD） |
| --- | --- | --- | --- | --- |
| **T2.1** | 扩展 `UnifiedMcpHub` 多协议第三方 MCP 聚合 | 第 6.1~6.2 节 | T1.4 | 支持外部 `stdio`（托管子进程与 `stderr` 日志）、`SSE`、`Streamable HTTP`（自定义 Headers）、`WebSocket` 上游增删；实现 `mcp-config.json` 一键导入导出与工具重名命名空间冲突自动消解路由 |
| **T2.2** | 集成随包内置 RTK 与 `node:sqlite` 省流统计面板 | 第 8.1~8.2 节 | T1.3, T1.5 | 将内置 `rtk` 前置注入 Runner `PATH`，实现分平台防踩坑 RTK 指令拼装器，并基于 Node 22 `node:sqlite` 只读读取本机 `history.db` 在侧栏展示节省 Token 比例与命令明细 |
| **T2.3** | 实现本地预览分屏与 `PreviewBrowserTools` | 第 7.1~7.2 节 | T0.3, T1.2, T1.4 | 实现右侧可拖拽比例的 `persist:preview-sandbox` 预览标签组、`preview-preload` Console 环形缓冲采集、12 个只读/交互 `browser_*` 工具及物理自反隔离守卫（100% 屏蔽聊天标签页与内部端口） |
| **T2.4** | 实现异步长时间 `JobTracker` 与可视化任务管控 | 第 5.4 节 | T1.4, T1.5 | 被动捕获 >50s 转异步的 `job_id`，在侧栏「任务与省流」面板按需展示运行中 Job 增量输出、>5 分钟高负载提醒及手动 `stop_job` 终止按钮 |

### Phase 3（M3）：多机远程 Runner、旧环境迁移与三端自动化发布

| 任务编号 | 任务名称 | 关联设计 | 前置依赖 | 交付物与完成定义（DoD） |
| --- | --- | --- | --- | --- |
| **T3.1** | 实现远程多机 Runner 接入、外部 Server 模式与 Cookie 导入兜底 | 第 2.2、5.2 节、PRD 6.4 节 | T1.3, T1.5 | 支持开启局域网/隧道外部 Runner 配对（WSL2 / 容器 / 远程 Linux 接入）、切换连接既有外部 WebCodex Server，以及按用户显式授权导入本机 Chrome/Edge 指定域名会话 Cookie |
| **T3.2** | 实现三端旧版启动脚本检测与一键迁移向导 | 第 9.5 节 | T1.3, T2.1 | 完成 `LegacyMigrator`，首次启动自动识别 Windows 计划任务 / macOS `LaunchAgent` / Linux `systemd --user` 旧服务，一键导入 `runner.toml` 项目与第三方 MCP 并停用旧守护任务 |
| **T3.3** | 完善系统托盘、开机静默自启、排障包脱敏导出与许可合规 | 第 9.4、10.3 节、PRD 11 章 | T1.5, T2.1 | 完成三端托盘驻留与紧急暂停熔断开关、登录自启、macOS TCC 权限指引、正则脱敏诊断 `.zip` 导出及 `scripts/generate-notices.mjs`（GPLv3 + Apache-2.0 + MIT 合规页） |
| **T3.4** | 搭建 GitHub Actions 三端 6 架构打包签名与自动更新流水线 | 第 5 章（本计划） | T3.1~T3.3 | 配妥 `electron-builder.yml`、Ubuntu 24.04 AppArmor Profile、三端 CI 构建验收工作流、macOS 公证 / Windows 签名槽位及安全门禁自动更新（有在途工具或活跃 Job 时延迟重启） |

---

## 4. 关键路径与并行研发依赖拓扑

```mermaid
flowchart LR
    T01["T0.1 独立仓库脚手架"] --> T02["T0.2 原生二进制拉取脚本"]
    T01 --> T03["T0.3 协议内核与单测抽离"]
    T01 --> T11["T1.1 三权 IPC 与加密配置底座"]

    T11 --> T12["T1.2 多视图窗口与纯净登录会话"]
    T02 --> T13["T1.3 RuntimeSupervisor 与零孤儿守护"]
    T11 --> T13

    T13 --> T14["T1.4 UnifiedMcpHub 直连内置 WebCodex"]
    T03 --> T15["T1.5 原生壳层 UI 与 M1 单机闭环联调"]
    T12 --> T15
    T14 --> T15

    T14 --> T21["T2.1 多协议第三方 MCP 聚合"]
    T15 --> T22["T2.2 内置 RTK 与 node:sqlite 省流面板"]
    T12 --> T23["T2.3 预览分屏与 PreviewBrowserTools"]
    T14 --> T23
    T15 --> T24["T2.4 异步 JobTracker 监控与终止"]

    T15 --> T31["T3.1 远程多机 Runner 与外部兼容模式"]
    T21 --> T32["T3.2 三端旧环境检测与一键迁移"]
    T22 --> T33["T3.3 托盘/自启/脱敏排障包/合规清单"]
    T23 --> T34["T3.4 三端 CI 打包签名与自动更新"]
    T24 --> T34
    T31 --> T34
    T32 --> T34
    T33 --> T34
```

- **核心关键路径（Critical Path）**：`T0.1 → T1.1 → T1.3 → T1.4 → T1.5 → T2.3 / T3.3 → T3.4`。
- **高并行度切面**：
  - 在 `T0.1` 完成后，`T0.3`（纯 DOM `chat-engine` 抽离测试）、`T1.2`（窗口布局与登录会话）与 `T1.3`（后台 WebCodex 运行时守护）三个子系统完全解耦，可并行开发互不阻塞；
  - `T1.5`（M1 MVP）达成后，Phase 2 的四项能力（`T2.1` 第三方 MCP、`T2.2` RTK 省流、`T2.3` 预览分屏 `browser_*`、`T2.4` 异步 Job 面板）同样彼此独立。

---

## 5. 三端二进制供应链与 CI/CD 发布流水线计划

### 5.1 内嵌二进制版本锁定清单（`binaries.lock.json`）

仓库维护一份单一事实源 `binaries.lock.json`，显式记录 `WebCodex`（默认基线 `v0.5.1`）与 `RTK` 在 6 个目标平台架构（`win32-x64`、`win32-arm64`、`darwin-arm64`、`darwin-x64`、`linux-x64`、`linux-arm64`）的官方 Release 下载地址、归档内二进制提取路径以及 **SHA256 校验和**。任何 SHA256 不匹配的构建立即中止，杜绝供应链投毒。

### 5.2 GitHub Actions 分平台原生构建矩阵

不在本地或单一 Linux 容器内做跨平台 Wine 脆弱交叉打包，统一由 GitHub Actions 各操作系统原生 Runner 并行构建：

| CI 任务节点 | GitHub Runner 镜像 | 目标架构 | 产出安装包格式 | 平台专项流水线步骤 |
| --- | --- | --- | --- | --- |
| `build-macos-arm64` | `macos-14` (Apple Silicon) | `arm64` | `.dmg`, `.zip` | 对内置 `webcodex*`/`rtk` 逐一执行 `codesign --options runtime` 后再打包主 `.app` 并提交 Apple `notarytool` 公证 |
| `build-macos-x64` | `macos-13` / `macos-15-intel` | `x64` | `.dmg`, `.zip` | 同上（Intel 独立包，保持单包体积 ≤ 130MB，不打体积翻倍的 Universal 胖包） |
| `build-windows` | `windows-2022` | `x64`, `arm64` | NSIS `.exe`, `.msi`, `.zip` | 预编译 `koffi` 校验、对内嵌 `.exe` 与安装器执行 Authenticode 签名 |
| `build-linux` | `ubuntu-24.04` | `x64`, `arm64` | `.AppImage`, `.deb`, `.rpm` | 注入 `/etc/apparmor.d/supercodex-studio` 规则至 `.deb`，在真实 Xvfb/Wayland 下跑通无头启动冒烟校验 |

所有 Release 发布任务必须先通过 `verify-quality` 前置门禁（`pnpm type-check`、`pnpm lint`、`pnpm test:unit`、`pnpm test:dom` 及 Ubuntu/macOS Electron E2E 冒烟测试）。

---

## 6. 分层测试体系与质量门禁计划

| 测试层级 | 运行频率 | 工具与执行方式 | 核心覆盖范围 |
| --- | --- | --- | --- |
| **L1：纯逻辑单元测试** | 每次代码保存 / Pre-commit | `Vitest` (`--maxWorkers=4`，耗时 < 5s) | JSONL/XML 双协议解析、Compact/WEBCODEX/RTK 指令拼装、本地元工具前缀归一化、命名空间冲突消解算法、`McpToolErrorMeta` 边界分类、日志正则脱敏、高危目录拦截校验 |
| **L2：离线流式 DOM 与门禁回归** | 每次提交 / PR 必跑 | `JSDOM` / 单无头 Chromium 页面（串行） | Gemini / AI Studio (含 Apps) / ChatGPT 流式分块渲染、历史基线防自动回放、Redo 节点复用重绑、晚到用户气泡唤醒、多慢工具合批发送、`ComposerSnapshot` 用户改草稿中止提交、`<system>` 防误折叠 |
| **L3：Electron 端到端集成测试** | 每个里程碑合入 / CI 必跑 | `Playwright (_electron)` 单实例串行 | 真实拉起桌面主进程 + 内嵌 `webcodex-server` + `webcodex-runner`（指向临时沙箱测试仓库）+ 本地 Mock AI 聊天页：验证零登录自动配对、`list_projects` → `read_files` → `edit_project_files` → `run_shell` (含 `rtk`) 全链路回填，以及退出后子进程 PID 100% 归零 |
| **L4：三端纯净环境实机验收** | M1 / M2 / M3 发版前 | 全新无 Node/无 WebCodex 的 Win11、macOS、Ubuntu 24.04 桌面 | 验证 60 秒首次选目录上手、真实 Google 账号登录 Gemini / AI Studio、双击桌面图标启动时的 Homebrew/Cargo/NVM `PATH` 识别、macOS TCC 弹窗、预览分屏 `browser_*` 自反隔离与托盘退出清理 |

---

## 7. 关键技术风险登记册与应对预案

| 风险项 | 严重度 | 触发原因 | 工程缓解与兜底预案 |
| --- | --- | --- | --- |
| **1. Google 账号在嵌入式 Chromium 中的登录风控策略变更** | 高 | Google OAuth 检测 `Electron` UA、`Sec-CH-UA` 不一致或自动化标志 | **主防线**：`persist:ai-workspace` 严格对齐同版本标准 Chrome UA 与 `Sec-CH-UA` 全套请求头，OAuth 弹窗同分区无特权承接且零 `webdriver` 注入；<br/>**兜底防线**：T3.1 提供经用户系统钥匙串授权的「一键从本机 Chrome/Edge 导入指定 AI 站点会话 Cookie」能力 |
| **2. 宿主 AI 站点前端改版导致发送/输入框选择器失效** | 中 | Gemini / AI Studio / ChatGPT 更新页面 DOM class | 继承原项目优先基于 **ARIA 角色、Material 图标语义（`fonticon` / `data-mat-icon-name`）与活动输入容器局部作用域** 的识别架构；将站点选择器配置抽离为独立适配器模块，支持热修小版本快速发版 |
| **3. 上游 WebCodex 版本升级调整本地 CLI 初始化或配置字段** | 中 | WebCodex `v0.5.x → v0.6.x` 演进 | ① `binaries.lock.json` 严格锁定经集成测试验证的 WebCodex 版本，不随上游浮动破坏稳定版；② `RuntimeSupervisor` 抽象独立的 `WebCodexBootstrapAdapter`，并通过 L3 真实二进制 E2E 测试守护升级兼容性 |
| **4. Windows Defender / SmartScreen 对内嵌多 `.exe` 报未知应用拦截** | 中 | 未签名或新签名的 Electron 安装包拉起本地后台 `server.exe` / `runner.exe` | ① 全程废除易触发杀软警报的 PowerShell `.ps1` `-EncodedCommand` 计划任务注入，全部改为正规主进程直接 `spawn` + Win32 Job Object；② CI 接入代码签名证书并对主程序与内嵌二进制统一签名 |
| **5. 无风扇轻薄本上模型触发死循环构建/Watch 命令导致持续高热** | 中 | 模型在 `run_shell` 中跑了未带退出条件的 `npm run dev` 或卡死测试 | ① WebCodex 50s 自动转后台异步 `Job` 且受 `max_timeout_secs` 硬上限约束；② 侧栏 `JobTracker` 实时高亮活跃后台进程，单任务超 5 分钟主动提醒，支持用户一键 `Stop Job` 或托盘一键熔断清场 |
