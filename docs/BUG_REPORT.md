# SuperCodex Studio Bug 清单

- **审查版本**：`v1.0.2`（基线 commit `c329932`；当前工作区含未提交的 Muse 保活与 Cookie 同步改动，未涉及本清单所列缺陷模块）
- **初次审查日期**：2026-12-18
- **重新复查日期**：2026-12-21
- **范围**：Electron 主进程、React 编辑器、MCP Hub、对话自动化、文件系统、原生二进制与 CI 发布流程
- **复查结论**：原清单全部 **15 项问题均仍然存在**（0 项已修复，0 项误报）；本次复查将 **BUG-006** 从 P1 修正为 P2（更正为“文档功能宣称与实现不符”），将 **BUG-003 / 005 / 009 / 015** 的证据升级为“本机已复现”，并勘误补充了若干代码位置与行为细节。未修改业务代码。

## 1. 总结与优先级

| 编号 | 严重级别 | 复查状态 | 问题 | 证据 |
| --- | --- | --- | --- | --- |
| BUG-001 | P1 | 仍存在 | 关闭编辑器或切换预览会丢失全部未保存草稿 | 代码路径明确 |
| BUG-002 | P1 | 仍存在 | 子进程启动失败存在未处理的 `error` 事件，可终止主进程 | 本机已复现（`ENOENT` / `EACCES`） |
| BUG-003 | P1 | 仍存在 | 运行时重启/退出缺少代次隔离，旧进程事件与在途启动可误触发状态回弹或恢复 | 本机已复现 |
| BUG-004 | P1 | 仍存在 | Linux / 大小写敏感卷上重命名到仅大小写不同的已存在文件存在覆盖风险 | POSIX 路径明确，待 Linux 复验 |
| BUG-005 | P1 | 仍存在 | WebSocket MCP 上游静默丢弃鉴权头和自定义 headers | 本机已复现（SDK 源码已核实） |
| BUG-007 | P1 | 仍存在 | “全部关闭”后新发现的工具会自动启用 | 本机已复现 |
| BUG-006 | P2（原 P1） | 仍存在（定性修正） | README 宣称支持“全局内容检索”，实际仅实现文件名和路径搜索 | 本机已复现 |
| BUG-008 | P2 | 仍存在 | WebCodex MCP 初始化失败后运行时仍显示 `ready` | 本机已复现 |
| BUG-009 | P2 | 仍存在 | 工具在途计数不广播，状态栏和更新按钮长期陈旧 | 本机已复现 |
| BUG-010 | P2 | 仍存在 | 保存期间继续编辑会收到误导性的“已保存”提示且缺少请求代次校验 | 代码路径明确 |
| BUG-011 | P2 | 仍存在 | 原生二进制缓存只校验压缩包 stamp，不校验实际安装文件 | 本机已复现并恢复 |
| BUG-012 | P2 | 仍存在 | CI 锁文件校验失败后继续非冻结安装 | 工作流证据明确 |
| BUG-013 | P2 | 仍存在 | Release 未校验 Git tag 与应用版本及多平台更新元数据一致 | 工作流证据明确 |
| BUG-014 | P2 | 仍存在 | 覆盖 MCP 配置时旧凭据会被无条件继续复用 | 本机已复现（代码路径明确） |
| BUG-015 | P3 | 仍存在 | 文件搜索采用分批提前退出，可能遗漏已排序的高优先级结果 | 本机已复现 |

**建议优先处理顺序**：BUG-001 → BUG-002 → BUG-003/004 → BUG-005/007 → BUG-008/009/010 → BUG-011/012/013 → BUG-014/006/015。

> P1：可能造成数据丢失、主进程退出或核心功能不可用；P2：状态错误、误导用户、文档与实现不一致或影响发布可靠性；P3：边界条件下功能不完整。

## 2. Bug 详情

### BUG-001｜关闭编辑器或切换预览会丢失全部未保存草稿

**严重级别：P1｜复查状态：仍存在｜证据：代码路径明确**

- **位置**：`src/renderer/components/ProjectFilesPane.tsx:171-174, 541-551, 1259-1267`；`src/renderer/App.tsx:93-112, 181-185, 223-248`；`src/main/index.ts:372-385, 518-524, 708-719, 873-892, 1793-1800`。
- **原因**：所有文件标签和草稿只保存在 `ProjectFilesPane` 的局部 `useState` 中。`editorVisible=false` 或 `previewVisible=true` 会直接卸载该组件。只有“关闭单个文件标签”（`requestCloseTab`）检查了 dirty 状态；面板关闭按钮（`onClosePane`）、`Cmd/Ctrl+E`、顶部栏切换 Files/Preview、预览工具自动呼出预览分屏（`ensurePreviewSplitVisible`），以及关闭窗口/退出应用均没有统一拦截或持久化草稿。
- **复现**：
  1. 打开任意文本文件，输入内容但不保存。
  2. 点击文件面板关闭按钮，或按 `Cmd/Ctrl+E`，或打开 Preview（含 AI 调用 `browser_open_tab` / `browser_navigate` 自动打开预览）。
  3. 再打开文件编辑器：未保存的标签和内容全部消失，全程没有确认提示。
- **影响**：用户编辑内容不可恢复地丢失；多个 dirty 标签会同时丢失。
- **修复建议**：把标签与草稿状态提升至 `App`/独立 store，在面板隐藏时保留；或在所有隐藏/切换/退出入口统一扫描 dirty 标签并确认放弃。快捷键和工具触发的预览显示也要走同一保护逻辑。
- **建议测试**：分别覆盖关闭面板、`Cmd/Ctrl+E`、切换 Preview、工具触发 `ensurePreviewSplitVisible`、关闭应用五个入口，并覆盖多个 dirty 标签。

### BUG-002｜子进程启动失败可终止 Electron 主进程

**严重级别：P1｜复查状态：仍存在｜证据：本机已复现（`ENOENT` / `EACCES`）**

- **位置**：`src/main/runtime/process-guard.ts:107-139`；调用方 `src/main/runtime/runtime-supervisor.ts:470-500, 660-707`；主进程 `src/main/index.ts`（无 `uncaughtException` 兜底）。
- **原因**：`spawn()` 返回的 `ChildProcess` 只在 `pid > 0` 时监听了 `exit`，完全没有监听 `error`。Node.js 对没有 `error` 监听器的进程对象会抛出未处理异常；`pid` 为空时代码也不会注册任何清理逻辑。
- **最小复现**：
  1. 使用 `ProcessGuard.spawnManaged()` 启动不存在的 `/definitely/not/a/supercodex-binary`（`ENOENT`），进程抛出 `Unhandled 'error' event` 并以退出码 `1` 终止。
  2. 在临时目录创建权限 `0o644` 的非可执行文件后调用 `spawnManaged()`（`EACCES`），同样触发未处理 `error` 事件并以退出码 `1` 终止。
- **实际触发场景**：二进制被删除/损坏、权限不足、安装不完整、路径指向不可执行文件。自定义目录（`customBinDir`）中存在目标文件但不可执行时，`fs.existsSync()` 预检也无法排除。
- **影响**：主进程可能直接退出，绕过状态更新和正常的运行时错误提示；未保存编辑器内容也会随之丢失。
- **修复建议**：在 `spawnManaged()` 内同步注册 `error` 监听并转换为可观察的启动结果；启动流程必须等待 `spawn` 或 `error` 事件，失败时清理句柄并进入明确的错误状态，不能让异步异常逃逸。
- **建议测试**：覆盖 `ENOENT`、`EACCES`、参数错误及启动后立即退出，并断言主进程不退出、运行时显示可操作的错误信息。

### BUG-003｜运行时重启/退出缺少代次隔离

**严重级别：P1｜复查状态：仍存在｜证据：本机已复现**

- **位置**：`src/main/runtime/runtime-supervisor.ts:367-383, 385-419, 421-533, 489-500, 687-701, 714-763, 869-895`。
- **原因**：
  - `manualRestart()`、自动恢复 timer 与初始 `start()` 可并发调用 `start()`，没有启动互斥或 generation token。
  - `stop()` 只将 `this.stopping = true` 并取消尚未触发的 `recoveryTimer`，不会让正在进行的 `startExternalMode()` / `startEmbeddedMode()`、健康检查、凭据初始化和 `launchRunnerProcess()` 失效，且异步恢复后仍继续推进状态机。
  - server 的 `exit` 回调（`489-500`）未检查 `this.serverHandle === handle`（对比 runner 在 `690` 行检查了 `this.runnerHandle === handle`）；旧 server 退出时可在新启动之后误置 `serverHealthy = false` 并调用 `handleUnexpectedExit()`。
- **最小复现**：启动本地 mock HTTP 服务（`/healthz` 延迟 80ms 返回 200），调用 `sup.start()` 并在 20ms 后调用 `await sup.stop()`；`stop()` 先把状态置为 `idle`，随后在途的 `start()` 完成健康检查并将最终状态重新覆盖为 `ready`。
- **影响**：退出后重新拉起子进程或状态回弹为 `ready`、重启后新旧配置/句柄互相覆盖、端口和凭证操作交错，表现为偶发无法启动或“已停止又复活”。
- **修复建议**：增加单调递增的生命周期代次（generation）；每次异步阶段、事件回调和恢复执行前核对代次与具体 handle；串行化手动重启、自动恢复和停止，停止后禁止任何在途启动继续拉起子进程或写入状态。
- **建议测试**：用可控 fake child/health probe 覆盖“启动中停止”“恢复等待中重启”“旧 server 在新 server 启动后退出”“退出时健康检查尚未结束”。

### BUG-004｜Linux / 大小写敏感卷上重命名存在覆盖同名目标文件风险

**严重级别：P1｜复查状态：仍存在｜证据：POSIX 路径明确，待 Linux 复验**

- **位置**：`src/main/workspace/project-fs.ts:823-877`，尤其是 `865-873`。
- **原因**：只要源、目标路径转为小写后相同（`oldResolved.fullPath.toLowerCase() === newResolved.fullPath.toLowerCase()`），就被当作 `caseOnlyChange` 并跳过 `fs.existsSync(newResolved.fullPath)` 检查。该判断未限制在大小写不敏感文件系统，也没有验证源和目标是否指向同一个 inode。
- **复现**：在 Linux（或 macOS APFS 大小写敏感卷）目录中创建 `a.txt=SOURCE`、`A.txt=DESTINATION`，执行 `renameProjectEntry(project, 'a.txt', 'A.txt')`；跳过存在检查后，POSIX `fs.renameSync()` 会静默覆盖目标文件 `A.txt`。
- **影响**：目标文件内容被直接覆盖，且无确认提示或回收站保护。
- **本机结果**：当前 macOS 默认 APFS（大小写不敏感）卷复测：`a.txt → b.txt` 返回 `Destination already exists: b.txt`，`a.txt → A.txt` 正常大小写重命名为 `A.txt`；不能据此推断 Linux 或大小写敏感卷安全。
- **修复建议**：不要仅凭小写路径判断 case-only rename；先用 `lstat` 检查目标是否存在，仅在源与目标的 `dev`/`ino` 一致（确为同一文件）时才放行大小写重命名，其余目标已存在情况一律拒绝。
- **建议测试**：Linux 上覆盖不同文件仅大小写冲突、目标完全同名、目录冲突；macOS/Windows 上覆盖合法的大小写重命名。

### BUG-005｜WebSocket MCP 上游不发送鉴权头和自定义 headers

**严重级别：P1｜复查状态：仍存在｜证据：本机已复现（项目与 SDK 源码均已核实）**

- **位置**：`src/main/mcp-hub/unified-mcp-hub.ts:513-533`；`src/main/mcp-hub/upstream-client.ts:160-169`；`src/renderer/components/tabs/ToolsHubTab.tsx:251-266`；本项目安装的 `node_modules/@modelcontextprotocol/sdk/dist/esm/client/websocket.js:6-16`。
- **原因**：Hub 为外部上游组装了包含 `Authorization` 和自定义 headers 的对象，但 `UpstreamClient.connect()` 的 `websocket` 分支只将 `new URL(this.target.url)` 传给 `WebSocketClientTransport`。SDK 内部使用 `new WebSocket(this._url, 'mcp')`，不接收 headers 参数。
- **最小复现**：启动本地 `ws` `WebSocketServer`，通过 `UpstreamClient.connect()` 配置 `transport: 'websocket'` 及 `headers: { Authorization: 'Bearer secret-123', 'X-Custom-Header': 'hello' }`；抓包记录 Upgrade 请求头：`authorization: null`、`x-custom-header: null`（仅收到 `sec-websocket-protocol: 'mcp'`）。
- **影响**：受保护的 WebSocket 上游无法通过鉴权或自定义头校验；UI 添加表单允许填写 `Optional Bearer Token` 并提示添加成功且写入 Vault，但建连时静默丢弃，问题难以排查。
- **修复建议**：使用项目已安装的 `ws` 实现支持自定义 headers 的 WebSocket Transport；若暂不支持，应在 UI、schema 校验与导入阶段明确拒绝 WebSocket headers/Token，而不是静默忽略。
- **建议测试**：本地 WebSocket 服务校验 Bearer 和自定义 header，并验证无鉴权服务仍能连接。

### BUG-006｜README 宣称支持“全局内容检索”，实际仅实现文件名和路径搜索

**严重级别：P2（原 P1，复查下调）｜复查状态：仍存在（定性修正）｜证据：本机已复现**

- **位置**：`src/main/workspace/project-fs.ts:461-554`；`src/renderer/components/ProjectFilesPane.tsx:279-311, 1320`；UI 文案 `src/shared/i18n/locales/zh-CN.ts:422`、`src/shared/i18n/locales/en.ts:421`；功能声明 `README.zh-CN.md:47`、`README.md:47`。
- **复查修正说明**：核查发现 UI 输入框占位符实际为 `按文件名快速搜索…`（英文：`Filter files by name...`），代码注释也明确写着 `Debounced filename search`，UI 与实现本身是一致的；真正矛盾在于 `README.zh-CN.md:47`（“全局内容检索”）与 `README.md:47`（`search file contents`）宣称支持正文搜索，但后端 `searchProjectFiles()` 只对 `dirent.name` 和相对路径执行 `includes()`，从未读取文件内容。因此从 P1 下调为 P2。
- **最小复现**：项目中创建 `target.txt`，正文为 `needle-in-content`，调用 `searchProjectFiles(project, 'needle-in-content')`；返回 `{ ok: true, matches: [], truncated: false }`。
- **影响**：按 README 预期使用内置编辑器进行代码正文/报错关键字检索的用户会持续得到空结果，容易误以为项目中不存在该文本。
- **修复建议**：二选一——（1）若暂不实现正文检索，更正 `README.md` 与 `README.zh-CN.md` 描述为“按文件名/路径快速检索”；（2）若要兑现文档能力，将文件名搜索与正文搜索分开建模，正文搜索限制文件大小、跳过二进制/忽略目录，提供行号、上下文、截断与取消机制。
- **建议测试**：若补齐正文搜索，需覆盖正文命中、文件名命中、二进制跳过、大文件上限、忽略目录、匹配截断和连续查询取消。

### BUG-007｜“全部关闭”后新发现的工具会自动启用

**严重级别：P1｜复查状态：仍存在｜证据：本机已复现**

- **位置**：`src/main/index.ts:1315-1340`；`src/main/mcp-hub/unified-mcp-hub.ts:47-132, 565-592, 608-617`；`src/shared/schemas/config.schema.ts:154`（对照：`src/chat-engine/stores/toolEnablement.ts:11-21` 与 `tests/unit/toolEnablement.test.ts:33-36` 仅覆盖 `chat-engine` 的已知列表重载，且桌面端以主进程 `disabledTools` 快照为权威来源）。
- **原因**：“全关”（`SHELL_TOOLS_SET_ALL_ENABLED(false)`）仅把当时的工具名快照写入 `disabledTools`，没有保存“全部禁用”策略。新工具名不在快照内，目录重建（`buildUnifiedToolCatalog`）后自动 `enabled=true`，且 `callTool()` 也仅检查 `disabledSet.has(exposedName)`。
- **最小复现**：先保存 `disabledTools = {'tool_a'}`，随后目录包含 `tool_a` 和新发现的 `tool_b_new`；`buildUnifiedToolCatalog()` 结果为 `tool_a.enabled=false`、`tool_b_new.enabled=true`。
- **影响**：用户点击“全关”后，运行时重连（例如断连期间点全关后再连上 WebCodex）、开启预览浏览器工具、上游刷新或新增外部 MCP 服务，新发现的工具会自动重新启用，违背用户的明确禁用意图。
- **修复建议**：配置中增加独立的 `allToolsDisabled`（或 `enablementPolicy`）字段，目录构建与 `callTool()` 执行层同时校验；从全关模式单独开启某个工具时明确切回白名单/自定义模式。不能仅靠保存禁用名称快照来模拟全局禁用。
- **建议测试**：全关后刷新、断连后重连、开启预览工具、新增外部上游、应用重启，以及从全关模式单独打开一个工具。

### BUG-008｜WebCodex MCP 初始化失败后运行时仍显示 `ready`

**严重级别：P2｜复查状态：仍存在｜证据：本机已复现**

- **位置**：`src/main/runtime/runtime-supervisor.ts:411-418, 517-533`；`src/main/mcp-hub/upstream-client.ts:173-192`；`src/main/mcp-hub/unified-mcp-hub.ts:405-407, 456-489`；`src/main/index.ts:304-327, 451-454`。
- **原因**：`UpstreamClient.connect()` 捕获全部连接与 `refreshTools()` 错误并返回空数组，不向调用方抛错或返回失败标志；`RuntimeSupervisor` 在 `await onReadyForHub` 之前就已设置 `runnerConnected=true` 和 `state='ready'`。此外，`UnifiedMcpHub.isPrimaryConnected()` 实现为 `Boolean(this.webcodexClient?.isConnected()) || this.catalog.length > 0`，导致开启其他工具源时甚至会掩盖主上游断连。
- **最小复现**：启动本地 mock HTTP 服务，使 `/healthz` 返回 `200 ok`、`/mcp` 返回 `500 mcp broken`，以 `external` 模式运行 `sup.start()`；最终 `sup.getStatus()` 为 `state='ready', runnerConnected=true, lastError=null`，而 `hub.isPrimaryConnected()=false`，`webcodexUpstream` 为 `connected=false, toolCount=0, lastError='Streamable HTTP error: Error POSTing to endpoint: mcp broken'`。
- **影响**：UI 同时出现“WebCodex: ready / Runner connected”和“工具未连接 / 0 tools”，重启 IPC 正常返回，自动恢复也不会针对 MCP 初始化失败触发。
- **修复建议**：`connect()` 返回结构化结果或抛出错误；只有工具目录初始化成功才切至 `ready`，失败时保留明确错误并进入降级/可重试状态；同时将 `isPrimaryConnected()` 与“存在其他非主上游工具”解耦。
- **建议测试**：健康检查成功但 MCP initialize 失败、tools/list 失败、认证失败，以及恢复后状态一致性。

### BUG-009｜工具在途计数不广播，状态栏和更新按钮陈旧

**严重级别：P2｜复查状态：仍存在｜证据：本机已复现**

- **位置**：`src/main/mcp-hub/unified-mcp-hub.ts:385-399, 628-671`；`src/main/index.ts:333-360, 622-640, 1609-1617`；`src/renderer/components/StatusBar.tsx:102-107, 199-209`。
- **原因**：`inFlightToolCalls` 递增和 `finally` 递减均不触发状态通知；`CHAT_CALL_TOOL` 在调用开始时及普通工具结束时也不统一广播（仅 `run_shell` 结束后异步刷新 RTK 统计会顺带触发 `scheduleBroadcast()`）。
- **最小复现**：构造耗时 40ms 的 `browser_wait` 工具并调用 `hub.callTool('browser_wait', {})`；执行期间 `getInFlightToolCalls()` 为 `1`，结束后回到 `0`，但全程未触发任何回调通知（`midNotified=0, endNotified=0`）。
- **影响**：状态栏不显示 `N running`，或被其他无关广播拍到快照后长期滞留旧计数；安装更新按钮的禁用态与真实任务状态不一致。主进程 `SHELL_UPDATE_INSTALL_NOW`（`index.ts:1611`）在安装前仍有实时门禁检查，因此不构成门禁绕过。
- **修复建议**：在 `UnifiedMcpHub` 增加 `onInFlightChanged` 回调，计数变化时立即通知；`CHAT_CALL_TOOL` 的 `finally` 做兜底同步，如需避免高频全量快照可推送轻量计数事件。
- **建议测试**：长调用开始/结束、并发计数、异常返回、无其他事件时 UI 同步。

### BUG-010｜保存期间继续编辑会收到误导性的“已保存”提示且缺少请求代次校验

**严重级别：P2｜复查状态：仍存在｜证据：代码路径明确**

- **位置**：`src/renderer/components/ProjectFilesPane.tsx:459-526, 1694-1707`。
- **原因**：`handleSaveTab()` 在发起异步 `api.fsWriteFile()` 前捕获快照 `target.content`；等待期间编辑器未锁定且允许继续输入。请求成功后，回调将 `savedContent` 设为旧快照 `target.content`（因此若内容已被改为 `AB`，dirty 徽章本身仍为未保存），但第 492 行无条件弹出绿色 `已保存` Toast，未区分“较早快照已落盘，当前仍有新改动”。同时，保存过程缺少 per-tab revision / requestId 校验：若保存期间文件被重新加载（`reload`）或被重命名/移动（`tab.key` 变化），旧保存响应可能覆盖新加载的 `savedContent`/`mtimeMs`，或因 `tab.key` 不匹配而丢弃结果。
- **复现**：给 `fsWriteFile` 加延迟；点击保存时内容为 `A`，等待期间改为 `AB`，随后返回成功。磁盘仅写入 `A`，顶部却弹出绿色“已保存”提示，`AB` 不会自动再次保存。
- **影响**：用户容易被绿色“已保存”提示误导，以为最新修改已落盘；与 BUG-001 叠加时，后续输入会在关闭面板时直接丢失。
- **修复建议**：为每个标签维护编辑 revision 和保存请求 id；仅当响应属于当前最新请求且文档未被重载时更新 `mtimeMs` 与提示；若返回时已有新编辑，应提示“已保存较早版本，当前仍有未保存修改”或支持自动续存；重命名时同步关联在途保存。
- **建议测试**：保存中输入、连续保存、保存失败、保存期间重载/重命名/关闭标签，以及慢 IPC 下的提示与 dirty 状态。

### BUG-011｜原生二进制“已验证”缓存不校验实际文件

**严重级别：P2｜复查状态：仍存在｜证据：本机已复现并恢复**

- **位置**：`scripts/fetch-binaries.mjs:292-312, 321-370`；打包入口 `package.json:43-49`。
- **原因**：快速路径只检查文件是否存在（`fs.existsSync`）以及 `.stamp.json` 记录的版本和**压缩包** SHA256，不记录也不校验解压安装后各二进制文件本身的 hash；`--check` 直接复用该逻辑。此外，安装过程逐个 `copyFileSync` 覆盖旧文件后再写 stamp，不是原子替换。
- **复现与核查**：
  - 初次审查已复现：备份 `resources/bin/darwin-arm64/rtk`，追加 1 字节后运行 `node scripts/fetch-binaries.mjs --check`，仍输出 `rtk v1.3.0 (darwin-arm64) already verified.` 并返回 0（已恢复，SHA256 为 `86e575f14dfe86a5c45a8128c8bd956a7160e9fd55b4b41aa682ee7d79c9664a`）。
  - 本次复查核实 `.rtk.stamp.json` / `.webcodex.stamp.json` 仍只包含压缩包 `sha256`、`fetch-binaries.mjs` 逻辑未改动，`rtk` 文件哈希保持一致且 `--check` 通过。
- **影响**：被截断、替换或部分写入的二进制可混入安装包，导致运行时崩溃或错误架构程序发布；`--check` 校验结果具有误导性。
- **修复建议**：stamp 记录每个安装后文件的 SHA256、大小及 target，快速路径逐一计算并比对；`--check` 必须校验实际二进制文件，失败时不得信任 stamp；安装采用临时目录就绪后整组原子替换。
- **建议测试**：单文件篡改、文件截断、stamp 篡改、缺文件、错误架构及整组安装失败回滚。

### BUG-012｜CI 锁文件校验失败后仍继续非冻结安装

**严重级别：P2｜复查状态：仍存在｜证据：工作流证据明确**

- **位置**：`.github/workflows/ci-release.yml:41-42, 118-119`。
- **原因**：`verify` 与 `package` 两处安装步骤均为 `pnpm install --frozen-lockfile || pnpm install`。当锁文件与 `package.json` 不一致、损坏或冻结安装因任何原因失败时，后半条命令会掩盖错误并重新解析依赖。
- **复现**：在测试分支修改 `package.json` 依赖范围而不同步 `pnpm-lock.yaml`；冻结安装失败后工作流会回退为非冻结安装并继续执行，而非立即失败。
- **影响**：验证与各平台打包 runner 可能解析出不同依赖树，发布产物不再由已审查的 lockfile 唯一决定。
- **修复建议**：两处仅执行 `pnpm install --frozen-lockfile`，失败即终止；可增加安装后 `git diff --exit-code pnpm-lock.yaml package.json` 防止漂移。
- **建议测试**：故意制造 lockfile 不一致，要求 verify/package 均失败且不发布资产。

### BUG-013｜Release 未校验 Git tag 与应用版本一致

**严重级别：P2｜复查状态：仍存在｜证据：工作流证据明确**

- **位置**：`.github/workflows/ci-release.yml:75-84, 139-184`；`package.json:3`；`scripts/merge-release-artifacts.mjs:82-109`。
- **原因**：任意 `v*` tag 都会触发打包与发布，应用与产物版本独立取自 `package.json`，流程未校验 `GITHUB_REF_NAME === v${package.json.version}`；`merge-release-artifacts.mjs` 合并多份 `latest-mac.yml` 时直接沿用 `parsedList[0].meta`，也未校验不同架构/平台的 `latest*.yml` 版本一致；对已有 Release 使用 `gh release upload --clobber` 直接覆盖资产。
- **复现**：`package.json.version=1.0.2` 时推送 `v9.9.9`；流程可将 `SuperCodex Studio-1.0.2-*` 发布到 `v9.9.9` Release。
- **影响**：Release 标题/tag、安装包与自动更新元数据版本互相矛盾，客户端可能无法收到预期更新，重跑还会覆盖既有发布资产。
- **修复建议**：在 `package` 和 `release` 前置步骤强制校验 `tag === v${package.json.version}`，并校验各平台 `latest*.yml` 版本完全一致；不匹配立即终止，谨慎控制 `--clobber` 覆盖策略。
- **建议测试**：正确 tag、错误 tag、预发布 tag、重复发布和跨平台元数据版本不一致。

### BUG-014｜覆盖 MCP 配置时旧凭据被无条件复用

**严重级别：P2｜复查状态：仍存在｜证据：本机已复现（代码路径明确）**

- **位置**：`src/main/index.ts:1348-1405`；`src/main/mcp-hub/unified-mcp-hub.ts:242-260, 513-517`。
- **原因**：
  - `SHELL_UPSTREAM_UPSERT` 与 `SHELL_UPSTREAM_IMPORT_JSON` 仅在新 `secretToken` 非空时才更新 Vault；未提供 token 时不会删除 Vault 中已存旧值，但覆盖后的配置对象 `hasSecretAuth` 已被清为 `undefined`。
  - `syncExternalUpstreams()` 只检查 `vault.get("mcp-upstream:${cfg.id}:token")` 且 `!headers.Authorization` 就无条件注入旧 `Authorization: Bearer ...`，既不校验 `cfg.hasSecretAuth`，且键名检查区分大小写（若配置含小写 `authorization` 会产生重复授权头）。
  - `exportStandardMcpConfigJson()` 导出不含 secret，使“导出 → 删改鉴权 → 再导入”的行为极具误导性。
- **最小复现**：对含 `hasSecretAuth: true` 的 `ext:foo` 执行 `exportStandardMcpConfigJson()` 再执行 `parseStandardMcpConfigJson()`，返回 `exportedHasAuth: false, reimportedSecretToken: null, reimportedHasSecretAuth: null`；导入覆盖该 id 后，Vault 中旧 token A 未被删除，重连仍继续发送 `Bearer A`。
- **影响**：无法通过覆盖配置去除旧授权，可能持续访问错误账号或使用本应撤销的凭据。
- **修复建议**：定义显式 secret patch 语义（如 `undefined=保留`、`null/空串=删除`），同步维护 `hasSecretAuth`；UI 明示“保留已有凭据 / 清除凭据”；同步连接时按大小写无关方式检查 `Authorization` 头且遵守显式策略。
- **建议测试**：保留、替换、清除 token，同 id 脱敏导入，大小写不同的 `Authorization` header 与 Vault secret 共存场景。

### BUG-015｜文件搜索分批提前退出，可能遗漏高优先级结果

**严重级别：P3｜复查状态：仍存在｜证据：本机已复现**

- **位置**：`src/main/workspace/project-fs.ts:477-552`。
- **原因**：BFS 扫描中，未排序候选数达到 `maxResults * 3`（默认 240）就立即设置 `truncated = true` 并中止遍历，之后才对已收集的浅层候选排序。即使精确文件名排名最高（`rank = 0`），只要位于尚未遍历到的目录，就会彻底缺失。
- **最小复现**：在临时项目创建 `aaa_match/file_0.txt` .. `file_249.txt`（250 个路径模糊命中）与 `zzz_deep/nested/match`（精确文件名命中），调用 `searchProjectFiles(project, 'match', 80)`；返回 `{ total: 80, truncated: true, hasExact: false }`，精确文件名 `match` 完全缺失。
- **影响**：大项目搜索返回的 80 条并非全项目最优结果，精确文件名命中也可能消失。
- **修复建议**：在总遍历上限（`MAX_SEARCH_VISITED`）内持续扫描并用有界优先队列/堆维护最优 `maxResults` 条，或拆分高优先级精确/前缀匹配，并在 UI 明确区分“遍历达上限（结果可能不完整）”与“仅展示前 N 条”。
- **建议测试**：精确命中位于深层/后扫描目录、候选数超过 `maxResults * 3`，以及截断提示准确性。

## 3. 验证记录（2026-12-21 复查）

| 检查 | 结果 |
| --- | --- |
| `pnpm type-check` | 通过 |
| `pnpm lint --no-cache` | 完成，0 errors、84 warnings；告警未直接作为 Bug 依据 |
| `pnpm test:unit` | 30 个测试文件、149 项测试全部通过（较 12-18 新增工作区 Muse 保活调度器与 Cookie 同步测试） |
| `pnpm build` | 通过（产出 `out/main/index.js`、`out/preload/*.cjs`、`out/renderer/*`） |
| `pnpm test:dom` | 8 个套件、170 项测试全部通过（Total 170, Passed 170, Failed 0） |
| `pnpm test:e2e` | 环境阻塞未解除：只读核查确认 `node_modules/electron/path.txt` 仍缺失（`dist/Electron.app` 存在，本地 Node `v26.8.2`），沿用 12-18 实测阻塞结论（`electron.launch` 12ms 启动前报错）。未计为项目 Bug，也不视为通过 |
| `node scripts/fetch-binaries.mjs --check` | 通过（输出 `webcodex v0.5.1`、`rtk v1.3.0` `already verified`）；核对 `.stamp.json` 仍不含安装后二进制文件哈希 |
| BUG-002 最小脚本（`ENOENT` / `EACCES`） | 均复现未处理 `error` 异常，退出码 1 |
| BUG-003 最小脚本（启动中调用 `stop()`） | 复现 `stop()` 置为 `idle` 后，在途 `start()` 仍将最终状态覆盖为 `ready` |
| BUG-004 macOS 对照脚本 | `a.txt → b.txt` 返回 `Destination already exists: b.txt`；`a.txt → A.txt` 正常大小写重命名；不能替代 Linux / 大小写敏感卷复验 |
| BUG-005 WebSocket 抓包脚本 | 复现 Upgrade 请求缺失 `Authorization` 与 `X-Custom-Header` |
| BUG-006 正文搜索最小脚本 | 复现正文关键字返回 `{ ok: true, matches: [], truncated: false }` |
| BUG-007 工具目录重建脚本 | 复现新增工具 `tool_b_new` 在 `disabledTools={'tool_a'}` 后自动启用 |
| BUG-008 Runtime/Hub 状态脚本 | 复现 `/healthz` 200 但 `/mcp` 500 时 Runtime 仍为 `ready`、`runnerConnected=true`、`lastError=null`，而 `isPrimaryConnected()=false` |
| BUG-009 在途计数回调脚本 | 复现 `browser_wait` 执行期间 `inFlightToolCalls` `0→1→0` 全程 `0` 通知 |
| BUG-014 导出再导入脚本 | 复现导出剥离 secret、再导入 `secretToken=null` 与 `hasSecretAuth=null`，结合主进程逻辑确认旧 Vault 凭据被沿用 |
| BUG-015 搜索提前退出脚本 | 复现 250 个浅层模糊命中导致深层精确文件名 `match` 完全丢失（`total=80, truncated=true, hasExact=false`） |

### 测试覆盖缺口

现有单元测试对纯函数和正常路径覆盖较好，但仍缺少以下高风险场景：

1. `ProcessGuard` 的 `error` 事件（`ENOENT` / `EACCES`）和 `RuntimeSupervisor` 跨代次异步事件。
2. React 面板卸载、慢保存（含重载/重命名并发）和 dirty buffer 生命周期。
3. Hub 连接失败与 Runtime 状态的跨模块一致性。
4. 全关模式下的新增/重连上游工具与预览工具切换。
5. WebSocket Upgrade headers 的真实传输验证。
6. 正文搜索（或文档修正）、截断后的全局排序与 Linux 大小写敏感重命名。
7. 发布版本一致性、多架构 `latest-mac.yml` 版本校验、真实二进制文件完整性与 lockfile 失败路径。

## 4. 边界说明

- 本次复查仅更新 `docs/BUG_REPORT.md`，未修改任何业务代码、配置 schema、测试逻辑或 `node_modules`（工作区已有未提交的 Muse 保活与 Cookie 同步改动，本次未触碰）。
- Windows 和 Linux 未在本机执行实际构建/运行；BUG-004 明确标为待 Linux / 大小写敏感卷复验，其他跨平台结论不代替目标平台测试。
- 本机 `node_modules/electron/path.txt` 缺失导致 `pnpm test:e2e` 仍处于启动前环境阻塞状态，未计入项目缺陷，也不视为 E2E 通过。
- 所有复现均在独立临时目录和本地 loopback 替身服务上无副作用执行，未触碰仓库内二进制文件或真实外部服务凭据。
- 不将“缺少某项加固措施”本身计为漏洞；安全相关条目均描述了具体可触发行为。
