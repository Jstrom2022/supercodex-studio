// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';

interface ShellStateSnapshotLike {
  runtime: {
    state: string;
    serverUrl: string | null;
    serverPort: number | null;
    serverPid: number | null;
    runnerPid: number | null;
    serverHealthy: boolean;
    runnerConnected: boolean;
    rtkAvailable: boolean;
    rtkVersion: string | null;
    rtkSource: 'bundled' | 'system' | 'none';
    emergencyPaused: boolean;
    lastError: string | null;
  };
  upstreams: Array<{
    id: string;
    connected: boolean;
    toolCount: number;
    lastError: string | null;
  }>;
  tools: Array<{
    name: string;
    enabled: boolean;
    sourceType: string;
    inputSchema: Record<string, unknown>;
  }>;
  config: {
    projects: Array<{ id: string; name: string; path: string; isDefault: boolean; readOnly: boolean }>;
    preview: { enabled: boolean; aiCanRead: boolean; aiCanControl: boolean };
  };
  previewTabs: Array<{ previewTabId: number; url: string; title: string; active: boolean }>;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

async function startMockHttpServer(): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  const mockAiHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Mock AI Workspace</title>
  <style>
    body { font-family: sans-serif; padding: 16px; background: #111827; color: #f3f4f6; }
    #messages { min-height: 120px; border: 1px solid #374151; padding: 8px; margin-bottom: 12px; }
    textarea { width: 100%; height: 100px; }
  </style>
</head>
<body>
  <h1>Mock AI Chat</h1>
  <div id="messages"></div>
  <form id="chat-form">
    <input id="chat-file-input" type="file" />
    <textarea id="chat-input" placeholder="Message AI..."></textarea>
    <button id="send-btn" type="submit" data-submit="true">Send</button>
  </form>
  <script>
    window.__submittedMessages = [];
    window.__attachedFiles = [];
    document.getElementById('chat-file-input').addEventListener('change', function(e) {
      var files = e.target.files || [];
      for (var i = 0; i < files.length; i++) {
        window.__attachedFiles.push({ name: files[i].name, size: files[i].size, type: files[i].type });
      }
    });
    document.getElementById('chat-form').addEventListener('submit', function(e) {
      e.preventDefault();
      var input = document.getElementById('chat-input');
      var text = input.value || '';
      if (text.trim()) {
        window.__submittedMessages.push(text);
        input.value = '';
      }
    });

    window.__emitAiToolCall = function(callId, toolName, params) {
      var lines = [
        JSON.stringify({ type: 'function_call_start', name: toolName, call_id: callId })
      ];
      var entries = Object.entries(params || {});
      for (var i = 0; i < entries.length; i++) {
        lines.push(JSON.stringify({ type: 'parameter', key: entries[i][0], value: entries[i][1] }));
      }
      lines.push(JSON.stringify({ type: 'function_call_end', call_id: callId }));

      var turn = document.createElement('div');
      turn.className = 'assistant-turn';
      var pre = document.createElement('pre');
      var code = document.createElement('code');
      code.className = 'language-jsonl';
      code.textContent = lines.join('\\n');
      pre.appendChild(code);
      turn.appendChild(pre);
      document.getElementById('messages').appendChild(turn);
    };
  </script>
</body>
</html>`;

  const mockPreviewHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Local Dev Preview</title>
</head>
<body>
  <main>
    <h1 id="title">Preview Sandbox App</h1>
    <p id="desc">Hello from isolated preview server.</p>
    <input id="name-input" type="text" placeholder="Enter name" />
    <button id="action-btn" type="button">Run Action</button>
    <div id="status">IDLE</div>
  </main>
  <script>
    console.error('PREVIEW_ERR_CHECK: simulated console error for diagnostics');
    document.getElementById('action-btn').addEventListener('click', function() {
      var val = document.getElementById('name-input').value || 'anon';
      document.getElementById('status').textContent = 'CLICKED_OK:' + val;
    });
  </script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    if (req.url === '/mock-ai') {
      // Enforce Trusted Types CSP just like gemini.google.com and aistudio.google.com
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "require-trusted-types-for 'script'",
      });
      res.end(mockAiHtml);
      return;
    }
    if (req.url === '/mock-preview') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(mockPreviewHtml);
      return;
    }
    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function waitForPageByUrl(
  electronApp: ElectronApplication,
  predicate: (url: string) => boolean,
  timeoutMs = 20_000,
): Promise<Page> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const win of electronApp.windows()) {
      const url = win.url();
      if (predicate(url)) {
        return win;
      }
    }
    await new Promise(r => setTimeout(r, 200));
  }
  const urls = electronApp.windows().map(w => w.url());
  throw new Error(`Timed out waiting for matching Electron page. Open URLs: ${JSON.stringify(urls)}`);
}

async function emitToolCallAndWaitResult(
  chatPage: Page,
  callId: number,
  toolName: string,
  params: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<string> {
  const beforeCount = await chatPage.evaluate(
    () => ((window as unknown as { __submittedMessages?: string[] }).__submittedMessages ?? []).length,
  );

  await chatPage.evaluate(
    ({ id, name, args }) => {
      const fn = (window as unknown as {
        __emitAiToolCall?: (c: number, n: string, p: Record<string, unknown>) => void;
      }).__emitAiToolCall;
      if (!fn) throw new Error('__emitAiToolCall missing on mock AI page');
      fn(id, name, args);
    },
    { id: callId, name: toolName, args: params },
  );

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const msgs = await chatPage.evaluate(
      () => (window as unknown as { __submittedMessages?: string[] }).__submittedMessages ?? [],
    );
    if (msgs.length > beforeCount) {
      return msgs[msgs.length - 1]!;
    }
    await new Promise(r => setTimeout(r, 150));
  }

  // Diagnostic dump on timeout
  const domSnippet = await chatPage.evaluate(() => ({
    inputVal: (document.getElementById('chat-input') as HTMLTextAreaElement | null)?.value ?? '',
    blocks: document.querySelectorAll('.function-block').length,
    submitted: (window as unknown as { __submittedMessages?: string[] }).__submittedMessages ?? [],
    bodyText: document.body.innerText.slice(0, 600),
  }));
  throw new Error(
    `Timed out waiting for tool "${toolName}" (callId=${callId}) auto-execution result. State: ${JSON.stringify(domSnippet)}`,
  );
}

test.describe('SuperCodex Studio Real Desktop E2E', () => {
  test('boots embedded WebCodex + RTK, enforces security boundaries, executes real tools & isolated preview, and exits with zero orphan processes', async () => {
    const repoRoot = path.resolve(__dirname, '../..');
    const mainEntry = path.join(repoRoot, 'out/main/index.js');
    expect(fs.existsSync(mainEntry), 'out/main/index.js must be built before running E2E').toBe(true);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'supercodex-e2e-'));
    const userDataDir = path.join(tmpRoot, 'user-data');
    const sandboxProjectDir = path.join(tmpRoot, 'sandbox-repo');
    const secondProjectDir = path.join(tmpRoot, 'second-repo');
    fs.mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(sandboxProjectDir, { recursive: true });
    fs.mkdirSync(secondProjectDir, { recursive: true });
    const helloFilePath = path.join(sandboxProjectDir, 'hello.txt');
    fs.writeFileSync(helloFilePath, 'ORIGINAL_HELLO_CONTENT\nline-two\n', 'utf8');
    fs.writeFileSync(path.join(secondProjectDir, 'hello.txt'), 'SECOND_REPO_WORKING_DIR_CONTENT\n', 'utf8');

    // Pre-seed config so onboarding modal does not obscure views and auto-exec delays are crisp
    fs.writeFileSync(
      path.join(userDataDir, 'config.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          preferences: {
            onboardingCompleted: true,
            closeToTray: false,
          },
          automation: {
            autoExecute: true,
            autoInsert: true,
            autoSubmit: true,
            autoExecuteDelayMs: 100,
            autoInsertDelayMs: 100,
            autoSubmitDelayMs: 150,
          },
        },
        null,
        2,
      ),
      'utf8',
    );

    const { server: mockServer, baseUrl } = await startMockHttpServer();
    const mockAiUrl = `${baseUrl}/mock-ai`;
    const mockPreviewUrl = `${baseUrl}/mock-preview`;

    const launchEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string' && k !== 'ELECTRON_RUN_AS_NODE') {
        launchEnv[k] = v;
      }
    }
    launchEnv.SUPERCODEX_USER_DATA_DIR = userDataDir;
    launchEnv.SUPERCODEX_INITIAL_CHAT_URL = mockAiUrl;
    launchEnv.SUPERCODEX_DISABLE_TRAY = '1';
    launchEnv.SUPERCODEX_DISABLE_AUTO_UPDATE = '1';

    let electronApp: ElectronApplication | null = null;
    let recordedServerPid = 0;
    let recordedRunnerPid = 0;

    try {
      electronApp = await electron.launch({
        args: [mainEntry],
        cwd: repoRoot,
        env: launchEnv,
      });

      // 1. Locate Shell UI view & Mock AI Chat view
      const shellPage = await waitForPageByUrl(electronApp, url => url.includes('renderer/index.html'));
      const chatPage = await waitForPageByUrl(electronApp, url => url.startsWith(mockAiUrl));
      const chatTrustedTypeErrors: string[] = [];
      chatPage.on('console', msg => {
        if (msg.type() === 'error' && /TrustedHTML|TrustedScript/i.test(msg.text())) {
          chatTrustedTypeErrors.push(msg.text());
        }
      });
      chatPage.on('pageerror', err => {
        if (/TrustedHTML|TrustedScript/i.test(err.message)) {
          chatTrustedTypeErrors.push(err.message);
        }
      });
      await shellPage.waitForLoadState('domcontentloaded');
      await chatPage.waitForLoadState('domcontentloaded');

      // 2. Wait for embedded WebCodex runtime + MCP Hub connection to become ready
      let state!: ShellStateSnapshotLike;
      const readyDeadline = Date.now() + 45_000;
      while (Date.now() < readyDeadline) {
        state = await shellPage.evaluate(async () => {
          const api = (window as unknown as { supercodexShell?: { getState: () => Promise<unknown> } }).supercodexShell;
          if (!api) return null;
          return api.getState();
        }) as ShellStateSnapshotLike;

        if (
          state &&
          state.runtime.state === 'ready' &&
          state.upstreams.some(u => u.id === 'builtin:webcodex' && u.connected) &&
          state.tools.length > 0
        ) {
          break;
        }
        await new Promise(r => setTimeout(r, 300));
      }

      expect(state).toBeTruthy();
      expect(state.runtime.state, `Runtime lastError: ${state.runtime.lastError}`).toBe('ready');
      expect(state.runtime.serverHealthy).toBe(true);
      expect(state.runtime.runnerConnected).toBe(true);
      expect(state.runtime.serverPort).toBeGreaterThan(1024);
      expect(state.runtime.serverPid).toBeGreaterThan(0);
      expect(state.runtime.runnerPid).toBeGreaterThan(0);
      expect(state.runtime.rtkAvailable).toBe(true);
      expect(state.runtime.rtkSource).toBe('bundled');

      recordedServerPid = state.runtime.serverPid!;
      recordedRunnerPid = state.runtime.runnerPid!;

      const toolNames = state.tools.map(t => t.name);
      expect(toolNames).toContain('list_projects');
      expect(toolNames).toContain('read_files');
      expect(toolNames).toContain('run_shell');

      // 3. Security Boundary 1: Unauthenticated POST /mcp MUST return HTTP 401
      const unauthRes = await fetch(`http://127.0.0.1:${state.runtime.serverPort}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
      expect(unauthRes.status).toBe(401);

      // 4. Security Boundary 2: Untrusted Chat Main World MUST NOT see supercodexShell or Node APIs
      const chatWorldCheck = await chatPage.evaluate(() => ({
        hasShellBridge: typeof (window as unknown as Record<string, unknown>).supercodexShell !== 'undefined',
        hasRequire: typeof (window as unknown as Record<string, unknown>).require !== 'undefined',
        hasProcess: typeof (window as unknown as Record<string, unknown>).process !== 'undefined',
      }));
      expect(chatWorldCheck.hasShellBridge).toBe(false);
      expect(chatWorldCheck.hasRequire).toBe(false);
      expect(chatWorldCheck.hasProcess).toBe(false);

      // 5. Security Boundary 3: High-risk root directory MUST be blocked from project registration
      const rootBlock = await shellPage.evaluate(async () => {
        const api = (window as unknown as {
          supercodexShell: { addProjectPath: (p: string) => Promise<{ ok: boolean; error?: string }> };
        }).supercodexShell;
        return api.addProjectPath('/');
      });
      expect(rootBlock.ok).toBe(false);
      expect(rootBlock.error || '').toMatch(/dangerous|root|blocked/i);

      // 6. Add temporary sandbox project via Shell IPC & allow runner hot-reload to settle
      const addRes = await shellPage.evaluate(async dir => {
        const api = (window as unknown as {
          supercodexShell: {
            addProjectPath: (p: string) => Promise<{ ok: boolean; error?: string; state: ShellStateSnapshotLike }>;
          };
        }).supercodexShell;
        return api.addProjectPath(dir);
      }, sandboxProjectDir);
      expect(addRes.ok, `addProjectPath failed: ${addRes.error}`).toBe(true);
      expect(addRes.state.config.projects.length).toBe(1);
      // Runner hot-reloads on project registration; capture updated PID and wait briefly for WS reconnect
      await new Promise(r => setTimeout(r, 800));
      const postAddState = (await shellPage.evaluate(async () =>
        (window as unknown as { supercodexShell: { getState: () => Promise<unknown> } }).supercodexShell.getState(),
      )) as ShellStateSnapshotLike;
      recordedRunnerPid = postAddState.runtime.runnerPid!;
      expect(recordedRunnerPid).toBeGreaterThan(0);

      // 7. Instruction Injection from Shell -> Chat Engine -> Mock AI textarea (with real ack roundtrip)
      const injectRes = await shellPage.evaluate(async () => {
        const api = (window as unknown as {
          supercodexShell: { injectInstruction: (p: { kind: string }) => Promise<{ ok: boolean; error?: string }> };
        }).supercodexShell;
        return api.injectInstruction({ kind: 'compact' });
      });
      expect(injectRes.ok, `injectInstruction failed: ${injectRes.error}`).toBe(true);

      // Because injectInstruction now awaits real execution feedback from chat-preload,
      // the textarea is already populated when the promise resolves.
      const injectedValue = await chatPage.evaluate(
        () => (document.getElementById('chat-input') as HTMLTextAreaElement | null)?.value ?? '',
      );
      expect(injectedValue).toContain('list_projects');
      expect(injectedValue).toContain('sandbox-repo');

      // Clear injected text before testing tool auto-execution loop
      await chatPage.evaluate(() => {
        const input = document.getElementById('chat-input') as HTMLTextAreaElement;
        input.value = '';
      });

      // 8. Real E2E Tool Execution through Chat DOM -> chat-preload -> IPC -> UnifiedMcpHub -> WebCodex
      const listProjectsOutput = await emitToolCallAndWaitResult(chatPage, 1, 'list_projects', {});
      expect(listProjectsOutput).toContain('<function_result');
      expect(listProjectsOutput).toContain('sandbox-repo');

      // Extract the project identifier returned by list_projects for subsequent WebCodex tool calls
      const projectMatch =
        listProjectsOutput.match(/"project_id"\s*:\s*"([^"]+)"/) ||
        listProjectsOutput.match(/"id"\s*:\s*"([^"]+)"/) ||
        listProjectsOutput.match(/"ref"\s*:\s*"([^"]+)"/) ||
        listProjectsOutput.match(/\b(?:project|ref|id):\s*([a-zA-Z0-9._:/-]+)\b/) ||
        listProjectsOutput.match(/\b([a-zA-Z0-9._-]+:proj-[a-f0-9]+)\b/) ||
        listProjectsOutput.match(/\b(proj-[a-f0-9]+)\b/) ||
        listProjectsOutput.match(/"name"\s*:\s*"([^"]*sandbox-repo[^"]*)"/);
      const projectRef = projectMatch?.[1] || addRes.state.config.projects[0]?.id || 'sandbox-repo';

      // Inspect read_files & run_shell schemas so arguments conform to exact v0.5.1 contract
      const readFilesSchema = postAddState.tools.find(t => t.name === 'read_files')?.inputSchema as
        | { properties?: Record<string, unknown> }
        | undefined;
      const readProps = Object.keys(readFilesSchema?.properties ?? {});
      const readArgs: Record<string, unknown> = readProps.includes('items')
        ? { project: projectRef, items: [{ path: 'hello.txt' }] }
        : readProps.includes('paths')
          ? { project: projectRef, paths: ['hello.txt'] }
          : readProps.includes('files')
            ? { project: projectRef, files: [{ path: 'hello.txt' }] }
            : { project: projectRef, path: 'hello.txt' };

      const readOutput = await emitToolCallAndWaitResult(chatPage, 2, 'read_files', readArgs);
      expect(readOutput).toContain('ORIGINAL_HELLO_CONTENT');

      // Execute bundled `rtk --version` & edit hello.txt via real WebCodex `run_shell`
      const runShellSchema = postAddState.tools.find(t => t.name === 'run_shell')?.inputSchema as
        | { properties?: Record<string, unknown> }
        | undefined;
      const shellProps = Object.keys(runShellSchema?.properties ?? {});
      const cmdKey = shellProps.includes('command') ? 'command' : shellProps.includes('script') ? 'script' : 'cmd';
      const shellArgs: Record<string, unknown> = {
        project: projectRef,
        [cmdKey]: `rtk --version && printf 'UPDATED_BY_E2E\\n' > hello.txt`,
      };
      const shellOutput = await emitToolCallAndWaitResult(chatPage, 3, 'run_shell', shellArgs);
      expect(shellOutput).toMatch(/rtk\s+\d+\.\d+/i);
      expect(fs.readFileSync(helloFilePath, 'utf8')).toContain('UPDATED_BY_E2E');

      // 9. Isolated Preview Browser 12-tool loop & physical isolation from AI chat tabs
      const previewEnabledState = (await shellPage.evaluate(async () => {
        const api = (window as unknown as {
          supercodexShell: {
            updatePreviewConfig: (p: { enabled: boolean; aiCanRead: boolean; aiCanControl: boolean }) => Promise<unknown>;
          };
        }).supercodexShell;
        return api.updatePreviewConfig({ enabled: true, aiCanRead: true, aiCanControl: true });
      })) as ShellStateSnapshotLike;
      expect(previewEnabledState.tools.some(t => t.name === 'browser_open_tab')).toBe(true);
      expect(previewEnabledState.tools.some(t => t.name === 'browser_console_logs')).toBe(true);

      // Give chat-preload a tick to receive updated snapshot with preview tools enabled
      await new Promise(r => setTimeout(r, 300));

      const openPreviewOut = await emitToolCallAndWaitResult(chatPage, 4, 'browser_open_tab', {
        url: mockPreviewUrl,
      });
      const tabIdMatch = openPreviewOut.match(/"tabId"\s*:\s*(\d+)/);
      expect(tabIdMatch, `browser_open_tab output: ${openPreviewOut}`).toBeTruthy();
      const previewTabId = Number(tabIdMatch![1]);
      expect(previewTabId).toBeGreaterThanOrEqual(101);

      // Wait briefly for preview page script & console.error to execute
      await new Promise(r => setTimeout(r, 600));

      // browser_list_tabs MUST ONLY expose preview tabs, NEVER /mock-ai chat tabs
      const listTabsOut = await emitToolCallAndWaitResult(chatPage, 5, 'browser_list_tabs', {});
      expect(listTabsOut).toContain('/mock-preview');
      expect(listTabsOut).not.toContain('/mock-ai');

      // browser_read_tab reads preview DOM text
      const readPreviewOut = await emitToolCallAndWaitResult(chatPage, 6, 'browser_read_tab', {
        tabId: previewTabId,
      });
      expect(readPreviewOut).toContain('Preview Sandbox App');
      expect(readPreviewOut).toContain('Hello from isolated preview server');

      // browser_console_logs captures console.error from preview-preload
      const consoleOut = await emitToolCallAndWaitResult(chatPage, 7, 'browser_console_logs', {
        tabId: previewTabId,
        level: 'error',
      });
      expect(consoleOut).toContain('PREVIEW_ERR_CHECK');

      // browser_interact_tab fills input, clicks button, reads updated status
      const interactOut = await emitToolCallAndWaitResult(chatPage, 8, 'browser_interact_tab', {
        tabId: previewTabId,
        actions: [
          { action: 'fill', selector: '#name-input', value: 'Studio' },
          { action: 'click', selector: '#action-btn' },
          { action: 'get', selector: '#status', get: 'text' },
        ],
      });
      expect(interactOut).toContain('CLICKED_OK:Studio');

      // Preview security boundary: file:// and embedded WebCodex port MUST be blocked
      const fileBlockedOut = await emitToolCallAndWaitResult(chatPage, 9, 'browser_open_tab', {
        url: 'file:///etc/passwd',
      });
      expect(fileBlockedOut).toMatch(/blocked|only http/i);

      const webcodexPortBlockedOut = await emitToolCallAndWaitResult(chatPage, 10, 'browser_open_tab', {
        url: `http://127.0.0.1:${state.runtime.serverPort}/mcp`,
      });
      expect(webcodexPortBlockedOut).toMatch(/blocked|internal|webcodex/i);

      // 10. Built-in Local Project File Explorer & Code Editor E2E roundtrip
      const sandboxProjectId = postAddState.config.projects.find(p => p.name === 'sandbox-repo')?.id;
      expect(sandboxProjectId, 'sandbox-repo project id must exist').toBeTruthy();

      // Open project file pane from the project card button
      await shellPage.getByTestId(`open-project-files-${sandboxProjectId}`).click();
      await shellPage.getByTestId('project-files-pane').waitFor({ state: 'visible', timeout: 8_000 });

      // Directory tree shows hello.txt; clicking it loads file in CodeMirror 6 editor
      const helloTreeNode = shellPage.getByTestId('fs-tree-entry-hello.txt');
      await helloTreeNode.waitFor({ state: 'visible', timeout: 8_000 });
      await helloTreeNode.click();
      await shellPage.getByTestId('code-editor-host').waitFor({ state: 'visible', timeout: 8_000 });
      await expect(shellPage.getByTestId('code-editor-host')).toContainText('UPDATED_BY_E2E');

      // Verify shell-only FS IPC write, conflict detection, create, and path-traversal rejection
      const fsCheck = await shellPage.evaluate(async (projId: string) => {
        const api = (window as unknown as {
          supercodexShell: {
            fsReadFile: (p: string, r: string) => Promise<{ ok: boolean; content?: string; mtimeMs?: number }>;
            fsWriteFile: (
              p: string,
              r: string,
              c: string,
              o?: { expectedMtimeMs?: number; force?: boolean },
            ) => Promise<{ ok: boolean; conflict?: boolean; mtimeMs?: number }>;
            fsCreateEntry: (p: string, r: string, k: 'file' | 'directory') => Promise<{ ok: boolean }>;
          };
        }).supercodexShell;

        const initial = await api.fsReadFile(projId, 'hello.txt');
        const written = await api.fsWriteFile(projId, 'hello.txt', 'EDITED_IN_STUDIO_EDITOR\n', {
          expectedMtimeMs: initial.mtimeMs,
        });
        const conflict = await api.fsWriteFile(projId, 'hello.txt', 'STALE_OVERWRITE\n', {
          expectedMtimeMs: (initial.mtimeMs ?? 0) - 5000,
        });
        const created = await api.fsCreateEntry(projId, 'notes/todo.md', 'file');
        const escaped = await api.fsReadFile(projId, '../user-data/config.json');
        return { initial, written, conflict, created, escaped };
      }, sandboxProjectId!);

      expect(fsCheck.written.ok).toBe(true);
      expect(fsCheck.conflict.ok).toBe(false);
      expect(fsCheck.conflict.conflict).toBe(true);
      expect(fsCheck.created.ok).toBe(true);
      expect(fsCheck.escaped.ok).toBe(false);
      expect(fs.readFileSync(helloFilePath, 'utf8')).toBe('EDITED_IN_STUDIO_EDITOR\n');
      expect(fs.existsSync(path.join(sandboxProjectDir, 'notes/todo.md'))).toBe(true);

      // Reference current file into the active AI chat input
      await shellPage.getByTestId('fs-send-to-chat-btn').click();
      await expect
        .poll(
          async () =>
            chatPage.evaluate(
              () => (document.getElementById('chat-input') as HTMLTextAreaElement | null)?.value ?? '',
            ),
          { timeout: 5_000 },
        )
        .toContain('hello.txt');

      // 10.2. File tree drag-and-drop: intra-tree move, auto-numbered conflict rename, external import, and drop to AI chat
      await shellPage.getByTestId('fs-refresh-tree-btn').click();
      const notesDirNode = shellPage.getByTestId('fs-tree-entry-notes');
      await notesDirNode.waitFor({ state: 'visible', timeout: 8_000 });

      // Drag hello.txt onto notes folder via real HTML5 drag-and-drop
      await shellPage.getByTestId('fs-tree-entry-hello.txt').dragTo(notesDirNode);
      await expect
        .poll(() => fs.existsSync(path.join(sandboxProjectDir, 'notes', 'hello.txt')), { timeout: 8_000 })
        .toBe(true);
      expect(fs.existsSync(helloFilePath)).toBe(false);
      // Open editor tab path should update automatically to notes/hello.txt
      await shellPage.getByTestId('editor-tab-notes/hello.txt').waitFor({ state: 'visible', timeout: 8_000 });

      // Re-create hello.txt at root and drag into notes again -> auto-numbered "hello (1).txt"
      fs.writeFileSync(helloFilePath, 'DUPLICATE_HELLO_CONTENT\n', 'utf8');
      await shellPage.getByTestId('fs-refresh-tree-btn').click();
      await shellPage.getByTestId('fs-tree-entry-hello.txt').waitFor({ state: 'visible', timeout: 8_000 });
      await shellPage.getByTestId('fs-tree-entry-hello.txt').dragTo(notesDirNode);
      await expect
        .poll(() => fs.existsSync(path.join(sandboxProjectDir, 'notes', 'hello (1).txt')), { timeout: 8_000 })
        .toBe(true);
      expect(fs.readFileSync(path.join(sandboxProjectDir, 'notes', 'hello (1).txt'), 'utf8')).toBe(
        'DUPLICATE_HELLO_CONTENT\n',
      );

      // External file import via shell IPC with auto-rename on second import
      const externalDropFile = path.join(tmpRoot, 'external-drop.txt');
      fs.writeFileSync(externalDropFile, 'FROM_FINDER_DROP\n', 'utf8');
      const importCheck = await shellPage.evaluate(
        async ({ projId, extFile }) => {
          const api = (window as unknown as {
            supercodexShell: {
              fsImportExternal: (
                p: string,
                sources: string[],
                targetDir: string,
              ) => Promise<{ ok: boolean; imported: Array<{ relativePath: string; renamed: boolean }>; errors: string[] }>;
            };
          }).supercodexShell;
          const first = await api.fsImportExternal(projId, [extFile], 'notes');
          const second = await api.fsImportExternal(projId, [extFile], 'notes');
          return { first, second };
        },
        { projId: sandboxProjectId!, extFile: externalDropFile },
      );
      expect(importCheck.first.ok).toBe(true);
      expect(importCheck.first.imported[0]).toMatchObject({ relativePath: 'notes/external-drop.txt', renamed: false });
      expect(importCheck.second.ok).toBe(true);
      expect(importCheck.second.imported[0]).toMatchObject({
        relativePath: 'notes/external-drop (1).txt',
        renamed: true,
      });
      expect(fs.readFileSync(path.join(sandboxProjectDir, 'notes', 'external-drop (1).txt'), 'utf8')).toBe(
        'FROM_FINDER_DROP\n',
      );

      // Drag project file out to AI chat view -> consumed via single-use drag token and attached to <input type="file">
      const dragToken = 'e2e-chat-drop-token';
      await shellPage.evaluate(
        ({ token, projId }) => {
          const api = (window as unknown as {
            supercodexShell: { fsBeginChatDrag: (t: string, p: string, r: string) => void };
          }).supercodexShell;
          api.fsBeginChatDrag(token, projId, 'notes/hello.txt');
        },
        { token: dragToken, projId: sandboxProjectId! },
      );
      await new Promise(r => setTimeout(r, 150));

      await chatPage.evaluate((token: string) => {
        const dt = new DataTransfer();
        dt.setData('text/plain', `supercodex-project-drag:${token}`);
        window.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      }, dragToken);

      await expect
        .poll(
          async () =>
            chatPage.evaluate(
              () =>
                (
                  window as unknown as {
                    __attachedFiles?: Array<{ name: string; size: number; type: string }>;
                  }
                ).__attachedFiles ?? [],
            ),
          { timeout: 6_000 },
        )
        .toEqual(expect.arrayContaining([expect.objectContaining({ name: 'hello.txt' })]));

      // Close editor pane cleanly before switching working directory
      await shellPage.getByTestId('close-files-pane-btn').click();

      // 10.5. Multi-folder working directory switching: add second-repo, click card to select,
      // verify status bar, list_projects annotation, and omitted-project read_files auto-routing
      const addSecondRes = await shellPage.evaluate(async dir => {
        const api = (window as unknown as {
          supercodexShell: {
            addProjectPath: (p: string) => Promise<{ ok: boolean; project?: { id: string }; error?: string }>;
          };
        }).supercodexShell;
        return api.addProjectPath(dir);
      }, secondProjectDir);
      expect(addSecondRes.ok, `addProjectPath(second-repo) failed: ${addSecondRes.error}`).toBe(true);
      const secondProjectId = addSecondRes.project?.id;
      expect(secondProjectId).toBeTruthy();

      // Allow runner reload to settle after registering second project
      await new Promise(r => setTimeout(r, 900));
      const postSecondAddState = (await shellPage.evaluate(async () =>
        (window as unknown as { supercodexShell: { getState: () => Promise<unknown> } }).supercodexShell.getState(),
      )) as ShellStateSnapshotLike;
      recordedRunnerPid = postSecondAddState.runtime.runnerPid!;

      // Click second-repo project card directly to select it as the active working directory
      const secondCard = shellPage.getByTestId(`project-card-${secondProjectId}`);
      await secondCard.waitFor({ state: 'visible', timeout: 8_000 });
      await secondCard.click();
      await expect(secondCard).toHaveAttribute('data-active', 'true');
      await expect(shellPage.getByTestId('status-active-project-pill')).toContainText('second-repo');

      // Re-injecting compact instructions targets the newly selected second-repo
      await chatPage.evaluate(() => {
        const input = document.getElementById('chat-input') as HTMLTextAreaElement;
        input.value = '';
      });
      const reinjectRes = await shellPage.evaluate(async () => {
        const api = (window as unknown as {
          supercodexShell: { injectInstruction: (p: { kind: string }) => Promise<{ ok: boolean; error?: string }> };
        }).supercodexShell;
        return api.injectInstruction({ kind: 'compact' });
      });
      expect(reinjectRes.ok).toBe(true);
      const reinjectedText = await chatPage.evaluate(
        () => (document.getElementById('chat-input') as HTMLTextAreaElement | null)?.value ?? '',
      );
      expect(reinjectedText).toContain('Active working directory: "second-repo"');
      await chatPage.evaluate(() => {
        const input = document.getElementById('chat-input') as HTMLTextAreaElement;
        input.value = '';
      });

      // list_projects explicitly annotates second-repo as the active working directory
      const listAfterSwitch = await emitToolCallAndWaitResult(chatPage, 11, 'list_projects', {});
      expect(listAfterSwitch).toContain('Active Working Directory');
      expect(listAfterSwitch).toContain('second-repo');

      // Omitting `project` in read_files automatically defaults to the selected second-repo
      const readOmittedProjectArgs: Record<string, unknown> = readProps.includes('items')
        ? { items: [{ path: 'hello.txt' }] }
        : readProps.includes('paths')
          ? { paths: ['hello.txt'] }
          : readProps.includes('files')
            ? { files: [{ path: 'hello.txt' }] }
            : { path: 'hello.txt' };
      const autoRoutedRead = await emitToolCallAndWaitResult(
        chatPage,
        12,
        'read_files',
        readOmittedProjectArgs,
      );
      expect(autoRoutedRead).toContain('SECOND_REPO_WORKING_DIR_CONTENT');

      // 11. Emergency Pause circuit-breaker toggle roundtrip
      const pausedState = (await shellPage.evaluate(async () => {
        const api = (window as unknown as {
          supercodexShell: { setEmergencyPause: (p: boolean) => Promise<ShellStateSnapshotLike> };
        }).supercodexShell;
        return api.setEmergencyPause(true);
      })) as ShellStateSnapshotLike;
      expect(pausedState.runtime.emergencyPaused).toBe(true);

      await shellPage.evaluate(async () => {
        const api = (window as unknown as {
          supercodexShell: { setEmergencyPause: (p: boolean) => Promise<ShellStateSnapshotLike> };
        }).supercodexShell;
        await api.setEmergencyPause(false);
      });

      // Confirm zero TrustedHTML / TrustedScript CSP violations occurred on the strict CSP AI page
      expect(
        chatTrustedTypeErrors,
        `Unexpected Trusted Types CSP errors on chat page: ${chatTrustedTypeErrors.join(' | ')}`,
      ).toEqual([]);

      // 11. Graceful exit -> Zero orphan processes assertion
      await electronApp.close();
      electronApp = null;

      const exitDeadline = Date.now() + 4_000;
      while (
        Date.now() < exitDeadline &&
        (isProcessAlive(recordedServerPid) || isProcessAlive(recordedRunnerPid))
      ) {
        await new Promise(r => setTimeout(r, 150));
      }

      expect(isProcessAlive(recordedServerPid), `Orphan webcodex-server PID ${recordedServerPid} still alive`).toBe(
        false,
      );
      expect(isProcessAlive(recordedRunnerPid), `Orphan webcodex-runner PID ${recordedRunnerPid} still alive`).toBe(
        false,
      );
    } finally {
      if (electronApp) {
        try {
          await electronApp.close();
        } catch {
          // ignore
        }
      }
      // Last-resort cleanup if a test assertion failed before app closed
      for (const pid of [recordedServerPid, recordedRunnerPid]) {
        if (pid > 0 && isProcessAlive(pid)) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // ignore
          }
        }
      }
      await new Promise<void>(resolve => mockServer.close(() => resolve()));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
