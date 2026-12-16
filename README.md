<div align="center">
  <img src="resources/icons/logo.svg" alt="SuperCodex Studio Logo" width="88" height="88" />
  <h1>SuperCodex Studio</h1>
  <p>
    <strong>Cross-Platform All-in-One AI Coding Workbench</strong><br />
    Unifying Web AI Chat Automation (MCP SuperAssistant G) &times; Local Code Runtime (WebCodex) &times; Terminal Token Compression (RTK)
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

## Overview

**SuperCodex Studio** is a standalone, cross-platform desktop AI coding workbench built with Electron, React, and TypeScript. It eliminates the fragmented multi-component setup of browser extensions, external Node.js SSE proxies, and OS-specific background scripts by bundling everything into a single desktop application:

- **Use your existing Web AI accounts** (Gemini, Google AI Studio, ChatGPT, Claude, DeepSeek, Grok, etc.) to run multi-turn codebase inspection, file editing, terminal commands, and live UI verification **without API billing**.
- **Zero manual runtime configuration**: The main process automatically manages the embedded [`webcodex`](https://github.com/yyjeqhc/webcodex) (`webcodex`, `webcodex-server`, `webcodex-runner`) and [`rtk`](https://github.com/rtk-ai/rtk) binaries, loopback ports, ephemeral tokens, and process lifecycle.

---

## Key Features

- **Embedded WebCodex Runtime & Process Guard**
  - Automatically downloads and SHA256-verifies pinned `webcodex` (v0.5.1) and `rtk` (v1.3.0) binaries via `binaries.lock.json`.
  - Allocates dynamic loopback ports on `127.0.0.1` and stores credentials in OS Keychain / DPAPI / libsecret via Electron `safeStorage` (with `0600` file fallback on headless Linux).
  - Prevents orphan child processes using Windows Kernel Job Objects (`KILL_ON_JOB_CLOSE` via `koffi`) on Windows and process-group staged termination (`SIGTERM` &rarr; `SIGKILL`) on macOS/Linux.
  - Supports pairing with an external or remote `webcodex-server` instance when working across containers, WSL2, or remote servers.

- **Web Chat Protocol & Automation Engine (`src/chat-engine`)**
  - Parses structured tool calls from web AI responses, executes them via IPC, and batches tool results back into the chat composer with configurable delays (`autoExecute`, `autoInsert`, `autoSubmit`) and an emergency pause switch.
  - Includes SPA navigation tracking, turn-gate guards, Gemini shorthand recovery budget, and `Compact` / `Full` / `Custom` instruction generation modes.

- **Unified MCP Hub (`src/main/mcp-hub`)**
  - Aggregates built-in WebCodex tools, isolated preview browser tools (`browser_*`), and external MCP upstreams over `stdio`, `streamable-http`, `sse`, and `websocket`.
  - Deterministic `<namespace>__<toolName>` collision resolution, standard MCP JSON config import/export, per-tool enable/disable toggles, and built-in `tool_lookup` / `get_tool_schema` meta-tools.

- **Built-in Project Explorer & CodeMirror 6 Editor (`Cmd/Ctrl + E`)**
  - Inspect project directory trees, search file contents, edit source files with syntax highlighting across 13+ languages, preview images, and detect external file modification conflicts.
  - Respects per-project read-only flags and global safe read-only mode.

- **Isolated Live Preview & Browser Tools**
  - Side-by-side preview pane running in an isolated Chromium session (`persist:preview-sandbox`), completely separated from AI workspace cookies (`persist:ai-workspace`).
  - Exposes `browser_*` tools (`browser_list_tabs`, `browser_read_tab`, `browser_snapshot_tab`, `browser_interact_tab`, `browser_screenshot`, console log inspection, etc.) with granular read/control permission switches.

- **RTK Integration & Background Job Tracker**
  - Built-in Rust Token Killer (`rtk`) instructions and token-savings telemetry dashboard.
  - Tracks long-running async jobs with high-load duration alerts and one-click termination.

- **Clean Auth Sessions & Legacy Migration**
  - Consistent Chromium User-Agent and Client Hints headers to minimize embedded browser rejection, plus a built-in Chrome/Edge session import helper (recommended for strict OAuth flows).
  - Built-in `LegacyMigrator` to detect and clean up legacy split-script WebCodex / `mcp-superassistant-proxy` installations.

- **Bilingual UI & Themes**
  - Full English and Simplified Chinese (`en`, `zh-CN`, `auto`) UI, Light/Dark/System themes, system tray support, and collapsible sidebar (`Cmd/Ctrl + B`).

---

## Supported AI Platforms

Built-in presets and site adapters (`src/shared/schemas/config.schema.ts` & `src/chat-engine/plugins/adapters`):

| Primary Presets | Secondary Presets |
| --- | --- |
| ChatGPT (`chatgpt.com`) | Perplexity (`www.perplexity.ai`) |
| Claude (`claude.ai`) | Qwen Chat (`chat.qwen.ai`) |
| Gemini (`gemini.google.com`) | Kimi (`kimi.moonshot.cn`) |
| Google AI Studio (`aistudio.google.com`, incl. Apps) | Z.ai / GLM (`chat.z.ai`) |
| DeepSeek (`chat.deepseek.com`) | Mistral Le Chat (`chat.mistral.ai`) |
| Grok (`grok.com`) | GitHub Copilot (`github.com/copilot`) |
| Microsoft Copilot (`copilot.cloud.microsoft`) | OpenRouter Chat (`openrouter.ai/chat`) |
| | T3 Chat (`t3.chat`) |

Custom web UI endpoints can also be opened via the **New Tab** dialog and handled by `DefaultAdapter`. (Note: `muse.ai` is omitted from built-in presets because its platform safety policy blocks external local tool execution, though its adapter remains available for chat & file attachments via a custom URL.)

### Sign-In Tip (Recommended: Import Session from Browser)

> [!IMPORTANT]
> **Prefer importing your login session from your system browser instead of signing in directly inside the embedded AI tab.**
> Strict security policies on providers such as Google (Gemini / Google AI Studio) may block direct embedded sign-in and display errors like **"This browser or app may not be secure"**.

Recommended steps:

1. Click the **Settings** (gear icon) in the top-right bar and locate **AI Login Session Helper**.
2. Click **Sign in via System Browser** (or sign in to your target AI platform directly in Chrome or Edge).
3. Return to SuperCodex Studio and click **Import from Chrome** or **Import from Edge** to import your session and refresh active AI tabs.
4. **macOS Permissions (macOS 27.3 ready)**:
   - **Browser Data Access**: Click **Allow** if prompted to access Chrome/Edge data. If blocked, open **System Settings → Privacy & Security → Files & Folders** and enable browser data access for **SuperCodex Studio** (or add the folder under **Access to Protected Folders**). In **Full Disk Access** on macOS 27.3+, when prompted to **Choose Folders Instead of Full Disk Access**, click **Choose Folders** and press `⌘⇧G` to paste `~/Library/Application Support/Google/Chrome` (or the Edge path) rather than broad parent folders like `~/Library`; if you choose **Bypass System Protections → Turn On Full Disk Access**, quit and reopen the app for it to take effect.
   - **Keychain Access**: Enter your Mac login password and click **Allow** when prompted for `Chrome Safe Storage` / `Microsoft Edge Safe Storage` so cookies can be decrypted locally (cached safely for silent refresh). If a previous direct sign-in attempt was blocked, click **Clear Auth Cache & Retry** first.

<p align="center">
  <img src="docs/images/login-session-helper.png" alt="Settings - AI Login Session Helper" width="420" />
</p>

---

## Architecture & Security Model

```text
+-------------------------------------------------------------------------+
| SuperCodex Studio (Electron BaseWindow)                                 |
|                                                                         |
|  [Shell UI: React 19 + Tailwind + CodeMirror 6]  <-- shell-preload.cjs  |
|  [AI Chat View: persist:ai-workspace]            <-- chat-preload.cjs   |
|  [Preview View: persist:preview-sandbox]         <-- preview-preload.cjs|
+-----------------------------------+-------------------------------------+
                                    | Three-way Least-Privilege IpcRouter
                                    v (shell / chat / preview role checks)
+-------------------------------------------------------------------------+
| Main Process (Node.js 22)                                               |
|  - RuntimeSupervisor & ProcessGuard                                     |
|  - UnifiedMcpHub (WebCodex + BrowserTools + External MCP Upstreams)     |
|  - SecretVault (safeStorage) & LogManager (auto secret scrubbing + ZIP) |
+-----------------------------------+-------------------------------------+
                                    | Loopback HTTP + Bearer Token
                                    v
+-------------------------------------------------------------------------+
| Embedded Native Binaries (resources/bin/<platform>-<arch>)              |
|  - webcodex-server & webcodex-runner (allowed_roots validated)          |
|  - rtk (Rust Token Killer)                                              |
+-------------------------------------------------------------------------+
```

- **Least-Privilege IPC (`src/main/ipc/ipc-router.ts`)**: Every channel strictly validates `event.sender.id` against `shell`, `chat`, or `preview` roles; untrusted chat/preview views cannot invoke privileged shell channels (`IPC_FORBIDDEN`).
- **Path Safety (`src/main/runtime/config-renderer.ts`)**: Resolves realpaths and blocks mounting sensitive directories (`/`, `C:\`, user home root, `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, `~/.docker`, `/etc`, `/System`, etc.).
- **Diagnostic Privacy (`src/main/storage/log-manager.ts`)**: Rolling log files automatically scrub Bearer tokens, WebCodex tokens, API keys, and query secrets before hitting disk or exporting diagnostic ZIP archives.

---

## Quick Start (Development)

### Prerequisites

- **Node.js**: `>= 22.13.0`
- **pnpm**: `9.15.9` (or Corepack enabled)
- **Google Chrome / Chromium**: Required only if running `pnpm test:dom`

### 1. Clone and Install Dependencies

```bash
git clone https://github.com/Jstrom2022/supercodex-studio.git
cd supercodex-studio
pnpm install
```

### 2. Fetch and Verify Native Binaries

Downloads the pinned `webcodex` and `rtk` binaries for your current OS/architecture into `resources/bin/<platform>-<arch>/` and verifies their SHA256 checksums against `binaries.lock.json`:

```bash
pnpm fetch:binaries
```

Optional flags:

```bash
# Fetch for a specific platform target (e.g. darwin-arm64, darwin-x64, linux-x64, win32-x64)
node scripts/fetch-binaries.mjs --target linux-x64

# Verify existing binaries without downloading
node scripts/fetch-binaries.mjs --check
```

### 3. Run in Development Mode

```bash
pnpm dev
```

---

## Build, Test & Packaging

| Command | Description |
| --- | --- |
| `pnpm type-check` | Run TypeScript incremental type checking (`tsc --build`) |
| `pnpm lint` | Run ESLint across `src/**/*.{ts,tsx}` |
| `pnpm format` | Format source files and scripts with Prettier |
| `pnpm test:unit` | Run Vitest unit tests (`tests/unit`, `--maxWorkers=4`) |
| `pnpm test:dom` | Run offline headless Chrome DOM regression suites (`tests/dom`) |
| `pnpm test` | Run both `test:unit` and `test:dom` |
| `pnpm test:e2e` | Run Playwright Electron E2E tests (`tests/e2e`, requires built app or `pnpm build`) |
| `pnpm build` | Build Electron main, sandboxed single-file preloads, and renderer bundles into `out/` |
| `pnpm generate:notices` | Regenerate `THIRD_PARTY_NOTICES.txt` from `package.json` & `binaries.lock.json` |
| `pnpm package:dir` | Build unpacked application directory into `release/` |
| `pnpm package:mac` | Build macOS `.dmg` and `.zip` packages |
| `pnpm package:win` | Build Windows NSIS installer and `.zip` packages |
| `pnpm package:linux` | Build Linux `AppImage`, `.deb`, and `.rpm` packages |

Cross-platform release builds are automated in [`.github/workflows/ci-release.yml`](.github/workflows/ci-release.yml) on tags matching `v*`.

---

## Project Structure

```text
supercodex-studio/
├── .github/workflows/        # CI verification & multi-OS release workflow
├── build/                    # Packaging resources (macOS entitlements, Linux post-install)
├── docs/                     # Architecture & design docs (PRD, Plan, Detailed Design)
├── resources/
│   ├── apparmor/             # Ubuntu 24.04+ AppArmor profile for Chromium sandbox
│   ├── icons/                # App icons & SVG brand mark
│   └── bin/                  # Git-ignored pinned native binaries (populated by fetch:binaries)
├── scripts/                  # Binary fetcher, third-party notice generator, DOM test runner
├── src/
│   ├── shared/               # Cross-process schemas, IPC contracts, i18n, instruction generators
│   ├── chat-engine/          # Web chat protocol parser, turn gates, 15+ site adapters
│   ├── preload/              # Sandboxed preload scripts (shell / chat / preview)
│   ├── main/                 # Electron main process (RuntimeSupervisor, UnifiedMcpHub, Vault, Tabs)
│   └── renderer/             # React 19 UI shell, sidebar tabs, CodeMirror 6 workspace pane
├── tests/
│   ├── unit/                 # Vitest unit test suites
│   ├── dom/                  # Headless Chrome offline DOM protocol tests
│   └── e2e/                  # Playwright Electron end-to-end tests
├── binaries.lock.json        # Pinned WebCodex & RTK versions, URLs, and SHA256 hashes
├── electron.vite.config.ts   # electron-vite build configuration
└── electron-builder.yml      # Cross-platform installer packaging configuration
```

### Design Documentation

- [Product Requirements Document (zh-CN)](docs/PRD.md)
- [Implementation Plan (zh-CN)](docs/PLAN.md)
- [Detailed Engineering Design (zh-CN)](docs/DETAILED_DESIGN.md)

---

## License & Acknowledgments

SuperCodex Studio is licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)**. See [LICENSE](LICENSE) for details.

This project builds upon and bundles the following open-source works (see [LICENSE-UPSTREAM-MIT](LICENSE-UPSTREAM-MIT) and [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)):

- **MCP SuperAssistant G** (`GPL-3.0-or-later`) — Web chat protocol engine, provenance turn gates, Gemini recovery, and site adapters.
- **MCP SuperAssistant** (`MIT`) — Original browser extension foundation by Saurabh Patel & contributors.
- **WebCodex** (`Apache-2.0`) — Local/remote code workspace runtime (`webcodex`, `webcodex-server`, `webcodex-runner`).
- **RTK — Rust Token Killer** (`Apache-2.0`) — Terminal command output compressor for LLM context efficiency.

Thanks to <a href="https://linux.do" rel="nofollow">Linux DO</a> for providing a promotional platform.
