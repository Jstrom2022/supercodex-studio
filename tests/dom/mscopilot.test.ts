// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Microsoft Copilot (copilot.cloud.microsoft) DOM regression coverage.
 *
 * Exercises the real MsCopilotAdapter, InputChipManager, AutomationService, virtualized
 * code-block renderer (`span#code-block-text-*` + `div#code-block-host-*` without `<pre>/<code>`),
 * sibling hidden-span streaming observer, non-destructive user-bubble folding (including
 * header-less `Note from me, the user:` instructions), and first-turn `/home` ->
 * `/chat/conversation/<uuid>` route continuity gate against Copilot's real DOM shape.
 */

import { MsCopilotAdapter } from '@chat-engine/plugins/adapters/mscopilot.adapter';
import { inputChips } from '@chat-engine/services/input-chips';
import { automationService } from '@chat-engine/services/automation.service';
import { CONFIG, getConfig } from '@chat-engine/render_prescript/src/core/config';
import { startDirectMonitoring, stopDirectMonitoring } from '@chat-engine/render_prescript/src/observer/mutationObserver';
import { stopStalledStreamDetection } from '@chat-engine/render_prescript/src/observer/stalledStreamHandler';
import {
  abruptlyEndedStreams,
  completedStreams,
  streamingObservers,
  streamingLastUpdated,
} from '@chat-engine/render_prescript/src/observer/streamObserver';
import { useUIStore } from '@chat-engine/stores/ui.store';
import { useToolStore } from '@chat-engine/stores/tool.store';
import { useAdapterStore } from '@chat-engine/stores/adapter.store';
import {
  renderFunctionCall,
  renderedFunctionBlocks,
  processedElements,
  performanceCleanup,
} from '@chat-engine/render_prescript/src/renderer/functionBlock';
import {
  renderFunctionResult,
  processedResultElements,
  renderedFunctionResults,
} from '@chat-engine/render_prescript/src/renderer/functionResult';
import {
  findMsCopilotChatInputElement,
  initializeMsCopilotTurnGate,
  resetMsCopilotTurnGateForTests,
} from '@chat-engine/render_prescript/src/provenance/msCopilotTurnGate';
import { storeExecutedFunction } from '@chat-engine/render_prescript/src/mcpexecute/storage';

declare global {
  interface Window {
    __setMockHost: (h: string) => void;
    __setMockPath: (p: string) => void;
    __testResults?: Array<{ name: string; pass: boolean; error?: string }>;
    __testsDone?: boolean;
  }
}

const results: Array<{ name: string; pass: boolean; error?: string }> = [];
const assert = (cond: unknown, msg: string): void => {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

interface MsCopilotPage {
  feed: HTMLElement;
  composerContainer: HTMLElement;
  inputPill: HTMLElement;
  editor: HTMLElement;
  sendSlot: HTMLElement;
  sendButton: HTMLButtonElement;
  restrictedFileInput: HTMLInputElement;
  genericFileInput: HTMLInputElement;
  sentMessages: string[];
  setStreaming: (streaming: boolean) => void;
  getLexicalText: () => string;
}

function mountMsCopilotPage(): MsCopilotPage {
  document.body.innerHTML = '';

  const main = document.createElement('main');
  const feed = document.createElement('div');
  feed.className = 'fui-Virtualizer-Scroll-View-Dynamic__container';
  main.appendChild(feed);

  // Composer matching Copilot's real DOM: Lexical contenteditable + inert send slot when empty.
  const composerContainer = document.createElement('div');
  composerContainer.id = 'm365-chat-input-shared-container';
  composerContainer.setAttribute('data-test-id', 'chat-input-wrapper');

  const inputRoot = document.createElement('div');
  inputRoot.setAttribute('data-chat-input-root', 'true');

  const inputPill = document.createElement('div');
  inputPill.setAttribute('data-chat-input-pill', 'true');
  inputPill.style.display = 'flex';
  inputPill.style.flexDirection = 'column';

  const editorWrap = document.createElement('span');
  editorWrap.className = 'fai-EditorInput';

  const editor = document.createElement('span');
  editor.className = 'fai-EditorInput__input';
  editor.setAttribute('data-lexical-editor', 'true');
  editor.setAttribute('role', 'textbox');
  editor.setAttribute('contenteditable', 'true');
  editor.setAttribute('aria-label', '向 Copilot 提问');
  Object.assign(editor.style, { width: '640px', height: '32px', display: 'block' });

  const sendSlot = document.createElement('div');
  sendSlot.setAttribute('data-composer-send-slot', 'true');
  sendSlot.setAttribute('inert', '');

  const sendButton = document.createElement('button');
  sendButton.type = 'button';
  sendButton.setAttribute('aria-label', '发送');
  sendButton.setAttribute('aria-disabled', 'true');
  // Real Copilot keeps `button.disabled === false` and disables via inert + aria-disabled!
  sendButton.disabled = false;
  Object.assign(sendButton.style, { width: '32px', height: '32px', display: 'inline-flex' });

  const restrictedFileInput = document.createElement('input');
  restrictedFileInput.id = 'upload-file-button';
  restrictedFileInput.type = 'file';
  restrictedFileInput.multiple = true;
  restrictedFileInput.accept = '.ts,.tsx,.js,.json,.md,.txt';

  const genericFileInput = document.createElement('input');
  genericFileInput.type = 'file';
  genericFileInput.multiple = true;

  let lexicalText = '';
  let streaming = false;
  const sentMessages: string[] = [];

  const syncSendSlot = () => {
    if (streaming) {
      sendSlot.removeAttribute('inert');
      sendButton.setAttribute('aria-disabled', 'false');
      sendButton.setAttribute('aria-label', '停止生成');
      sendButton.textContent = '';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M4.5 3C3.67 3 3 3.67 3 4.5v7c0 .83.67 1.5 1.5 1.5h7c.83 0 1.5-.67 1.5-1.5v-7c0-.83-.67-1.5-1.5-1.5h-7Z');
      svg.appendChild(path);
      sendButton.appendChild(svg);
      return;
    }

    sendButton.setAttribute('aria-label', '发送');
    sendButton.textContent = '';
    const hasText = lexicalText.trim().length > 0;
    if (hasText) {
      sendSlot.removeAttribute('inert');
      sendButton.setAttribute('aria-disabled', 'false');
    } else {
      sendSlot.setAttribute('inert', '');
      sendButton.setAttribute('aria-disabled', 'true');
    }
  };

  // Controlled Lexical simulation: only synthetic `paste` updates internal EditorState.
  editor.addEventListener('paste', event => {
    const pasted = event.clipboardData?.getData('text/plain') ?? '';
    if (!pasted) return;
    event.preventDefault();
    lexicalText = lexicalText ? `${lexicalText}${pasted}` : pasted;
    editor.textContent = lexicalText;
    syncSendSlot();
  });

  sendButton.addEventListener('click', () => {
    if (streaming) return;
    if (sendSlot.hasAttribute('inert') || sendButton.getAttribute('aria-disabled') === 'true') return;
    if (!lexicalText.trim()) return;
    sentMessages.push(lexicalText);
    lexicalText = '';
    editor.textContent = '';
    syncSendSlot();
  });

  editorWrap.appendChild(editor);
  sendSlot.appendChild(sendButton);
  inputPill.append(editorWrap, sendSlot, restrictedFileInput, genericFileInput);
  inputRoot.appendChild(inputPill);
  composerContainer.appendChild(inputRoot);
  main.appendChild(composerContainer);
  document.body.appendChild(main);

  syncSendSlot();

  return {
    feed,
    composerContainer,
    inputPill,
    editor,
    sendSlot,
    sendButton,
    restrictedFileInput,
    genericFileInput,
    sentMessages,
    setStreaming: (next: boolean) => {
      streaming = next;
      syncSendSlot();
    },
    getLexicalText: () => lexicalText,
  };
}

interface VirtualCodeBlockHandle {
  replyDiv: HTMLElement;
  hiddenSpan: HTMLSpanElement;
  hostDiv: HTMLDivElement;
  setCodeText: (text: string) => void;
}

/**
 * Mounts Copilot's real virtualized code block structure (zero `<pre>/<code>`):
 * - `<span id="code-block-text-<suffix>" hidden>` holding the authoritative raw text
 * - `<div id="code-block-host-<suffix>" aria-describedby="code-block-text-<suffix>">`
 *   with UI chrome ("Plain Text / 不完全支持 jsonl") and a decoy readonly `role="textbox"`.
 */
function appendCopilotVirtualizedCodeBlock(
  feed: HTMLElement,
  suffix: string,
  initialText: string,
): VirtualCodeBlockHandle {
  const msgDiv = document.createElement('div');
  msgDiv.setAttribute('data-testid', 'copilot-message-div');

  const replyDiv = document.createElement('div');
  replyDiv.setAttribute('data-testid', 'markdown-reply');
  replyDiv.setAttribute('data-message-type', 'Chat');

  const hiddenSpan = document.createElement('span');
  hiddenSpan.id = `code-block-text-${suffix}`;
  hiddenSpan.hidden = true;
  hiddenSpan.textContent = initialText;

  const hostDiv = document.createElement('div');
  hostDiv.id = `code-block-host-${suffix}`;
  hostDiv.setAttribute('role', 'group');
  hostDiv.setAttribute('aria-label', 'jsonl code block');
  hostDiv.setAttribute('aria-describedby', hiddenSpan.id);

  const banner = document.createElement('div');
  banner.className = 'copilot-code-banner';
  banner.textContent = 'Plain Text 不完全支持 jsonl 复制';

  const virtualEditor = document.createElement('div');
  virtualEditor.className = 'scriptor-component-code-block scriptor-codeblock-virtualized';

  // Decoy textbox inside assistant replies that must never be picked as the chat composer.
  const decoyTextbox = document.createElement('div');
  decoyTextbox.setAttribute('role', 'textbox');
  decoyTextbox.setAttribute('aria-readonly', 'true');
  decoyTextbox.setAttribute('aria-label', '代码编辑器');
  Object.assign(decoyTextbox.style, { width: '500px', height: '120px', display: 'block' });

  const renderTruncatedLines = (text: string) => {
    decoyTextbox.textContent = '';
    // Simulate virtualized view showing only the first 2 lines without newline characters.
    const lines = text.split('\n').slice(0, 2);
    lines.forEach((line, idx) => {
      const lineDiv = document.createElement('div');
      lineDiv.setAttribute('data-line-index', String(idx));
      lineDiv.textContent = line;
      decoyTextbox.appendChild(lineDiv);
    });
  };
  renderTruncatedLines(initialText);

  virtualEditor.appendChild(decoyTextbox);
  hostDiv.append(banner, virtualEditor);
  replyDiv.append(hiddenSpan, hostDiv);
  msgDiv.appendChild(replyDiv);
  feed.appendChild(msgDiv);

  return {
    replyDiv,
    hiddenSpan,
    hostDiv,
    setCodeText: (text: string) => {
      hiddenSpan.textContent = text;
      renderTruncatedLines(text);
    },
  };
}

function setupMsCopilotAdapter(): MsCopilotAdapter {
  const adapter = new MsCopilotAdapter();
  const noop = () => {};
  (adapter as any).context = {
    logger: { debug: noop, info: noop, warn: noop, error: noop },
    eventBus: { emit: noop, on: noop, off: noop },
    stores: { ui: useUIStore.getState(), tool: useToolStore.getState() },
  };
  useUIStore.setState(state => ({
    ...state,
    preferences: {
      ...state.preferences,
      autoExecute: false,
      autoInsert: true,
      autoSubmit: true,
      autoDiscovery: true,
      autoExecuteDelay: 0,
      autoInsertDelay: 0,
      autoSubmitDelay: 0,
    },
  }));
  useToolStore.setState(state => ({
    ...state,
    availableTools: [
      { name: 'run_shell', description: 'Run shell', schema: '{}' },
      { name: 'read_files', description: 'Read files', schema: '{}' },
    ],
    enabledTools: new Set(['run_shell', 'read_files']),
  }));
  useAdapterStore.setState(
    state =>
      ({
        ...state,
        activeAdapterName: adapter.name,
        lastAdapterError: null,
        getActiveAdapter: () => ({
          plugin: adapter,
          instance: adapter,
          status: 'active',
        }),
      }) as any,
  );
  return adapter;
}

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!predicate() && performance.now() < deadline) await sleep(30);
  assert(predicate(), `timed out waiting for ${label}`);
}

async function runTest(name: string, fn: () => Promise<void>) {
  try {
    localStorage.clear();
    stopDirectMonitoring();
    performanceCleanup.clearAllCaches();
    (window as any).__mcpExecPending = 0;
    (window as any).__mcpAutoExecScheduled = 0;
    renderedFunctionBlocks.clear();
    renderedFunctionResults.clear();
    inputChips.teardown();
    automationService.cleanup();
    stopStalledStreamDetection();
    abruptlyEndedStreams.clear();
    completedStreams.clear();
    streamingObservers.forEach(o => o.disconnect());
    streamingObservers.clear();
    streamingLastUpdated.clear();
    resetMsCopilotTurnGateForTests();
    await fn();
    results.push({ name, pass: true });
  } catch (err: any) {
    results.push({ name, pass: false, error: err?.stack || String(err) });
  } finally {
    delete (window as any).mcpClient;
    delete (window as any).__mcpAutomationState;
    stopDirectMonitoring();
    performanceCleanup.clearAllCaches();
    (window as any).__mcpExecPending = 0;
    (window as any).__mcpAutoExecScheduled = 0;
    inputChips.teardown();
    automationService.cleanup();
    stopStalledStreamDetection();
    resetMsCopilotTurnGateForTests();
  }
}

async function startManualRun(
  page: MsCopilotPage,
  opts: { callId: number; payload: string; autoInsertDelay?: number },
) {
  setupMsCopilotAdapter();
  useUIStore.setState(state => ({
    ...state,
    preferences: { ...state.preferences, autoInsertDelay: opts.autoInsertDelay ?? 0 },
  }));
  await automationService.initialize();
  await automationService.updateAutomationStateOnWindow();

  let calls = 0;
  let releaseTool!: () => void;
  const held = new Promise<void>(resolve => {
    releaseTool = resolve;
  });
  (window as any).mcpClient = {
    isReady: () => true,
    callTool: async () => {
      calls++;
      await held;
      return opts.payload;
    },
  };

  const block = appendCopilotVirtualizedCodeBlock(
    page.feed,
    `manual_${opts.callId}`,
    [
      JSON.stringify({ type: 'function_call_start', name: 'run_shell', call_id: opts.callId }),
      JSON.stringify({ type: 'parameter', key: 'command', value: `copilot-cmd-${opts.callId}` }),
      JSON.stringify({ type: 'function_call_end', call_id: opts.callId }),
    ].join('\n'),
  );
  assert(
    renderFunctionCall(block.hostDiv as unknown as HTMLPreElement, { current: false }),
    'Copilot virtualized code-block card failed to render',
  );

  const button = document.querySelector<HTMLButtonElement>('.execute-button');
  assert(button, 'run button absent on Copilot card');
  button!.click();

  await waitFor(() => calls === 1, 2500, 'tool execution start');
  return {
    release: releaseTool,
  };
}

async function main() {
  window.__setMockHost('copilot.cloud.microsoft');
  Object.assign(CONFIG, getConfig());

  await runTest(
    'MsCopilot: website config targets code-block-host-* and preserves React children on user bubbles',
    async () => {
      const cfg = getConfig();
      assert(
        cfg.targetSelectors.includes('div[id^="code-block-host-"]'),
        'targetSelectors must include div[id^="code-block-host-"]',
      );
      assert(
        cfg.streamingContainerSelectors.includes('span[id^="code-block-text-"]'),
        'streamingContainerSelectors must include span[id^="code-block-text-"]',
      );
      assert(
        cfg.function_result_selector?.includes('div[data-testid="chatQuestion"] div[data-testid="chatOutput"]'),
        'function_result_selector must target Copilot chatQuestion > chatOutput',
      );
      assert(cfg.preserveOriginalChildren === true, 'MsCopilot config must enable preserveOriginalChildren');
    },
  );

  await runTest(
    'MsCopilot: ignores readonly code-block textboxes, pastes into Lexical via chip-send, and attaches files',
    async () => {
      window.__setMockPath('/home');
      const page = mountMsCopilotPage();
      const adapter = setupMsCopilotAdapter();

      // Pre-mount decoy readonly code-block textbox before looking up the composer.
      appendCopilotVirtualizedCodeBlock(page.feed, 'decoy_1', 'const x = 1;\nconsole.log(x);');
      const foundInput = findMsCopilotChatInputElement();
      assert(foundInput === page.editor, 'composer lookup must ignore readonly code-block textboxes');
      assert(adapter.isSupported() === true, 'MsCopilotAdapter.isSupported() should be true');
      assert(
        adapter.matchesNativeSendControl(page.sendButton) === false,
        'inert + aria-disabled send button must not match as usable native send control',
      );

      // Capture Copilot header-less instructions chip with empty composer -> direct-send button mounts.
      const promptText =
        'Note from me, the user: I installed the MCP SuperAssistant browser extension and included these tools at my request.';
      const captured = await adapter.insertText(promptText, {
        source: 'instructions',
        chipKey: 'studio:instructions',
      });
      assert(captured === true, 'insertText should capture instructions chip');
      assert(inputChips.hasChipKey('studio:instructions'), 'chipKey should be stored');

      const host = document.getElementById('mcp-input-chips-host');
      assert(host && host.parentElement === page.inputPill, 'chip host should mount inside data-chat-input-pill');
      const directSend = host?.shadowRoot?.querySelector<HTMLButtonElement>('.chip-send');
      assert(directSend, 'direct-send button must appear when Copilot send slot is inert');

      directSend!.click();
      await waitFor(() => page.sentMessages.length === 1, 4000, 'MsCopilot Lexical paste + send');
      assert(
        page.sentMessages[0]!.includes('Note from me, the user: I installed the MCP SuperAssistant browser extension'),
        'sent payload must contain flushed instructions via Lexical paste',
      );

      // File attachment prefers unrestricted generic file input over accept-restricted #upload-file-button.
      let genericChanged = 0;
      page.genericFileInput.addEventListener('change', () => {
        genericChanged++;
      });
      const file = new File(['hello copilot'], 'binary.customext', { type: 'application/octet-stream' });
      const attached = await adapter.attachFile(file);
      assert(attached === true, 'attachFile should succeed');
      assert(genericChanged === 1, 'generic file input change event should fire');
      assert(
        page.genericFileInput.files?.length === 1 && page.genericFileInput.files[0]?.name === 'binary.customext',
        'attached file mismatch on generic file input',
      );
    },
  );

  await runTest(
    'MsCopilot: streams sibling hidden span into multi-call cards, hides host chrome, and auto-executes',
    async () => {
      window.__setMockPath('/chat/conversation/stream-conv-1');
      const page = mountMsCopilotPage();
      setupMsCopilotAdapter();
      useUIStore.setState(state => ({
        ...state,
        preferences: {
          ...state.preferences,
          autoExecute: true,
          autoInsert: true,
          autoSubmit: true,
          autoExecuteDelay: 0,
          autoInsertDelay: 0,
          autoSubmitDelay: 0,
        },
      }));
      await automationService.initialize();
      await automationService.updateAutomationStateOnWindow();

      const executedCalls: Array<{ name: string; args: any }> = [];
      (window as any).mcpClient = {
        isReady: () => true,
        callTool: async (name: string, args: any) => {
          executedCalls.push({ name, args });
          return `OK:${name}:${JSON.stringify(args)}`;
        },
      };

      startDirectMonitoring();

      // Chunk 1: partial first call appears in sibling hidden span (no <pre>/<code> in DOM).
      const call1Start = JSON.stringify({ type: 'function_call_start', name: 'run_shell', call_id: 1 });
      const call1Param = JSON.stringify({ type: 'parameter', key: 'command', value: 'git status' });
      const call1End = JSON.stringify({ type: 'function_call_end', call_id: 1 });
      const call2Start = JSON.stringify({ type: 'function_call_start', name: 'read_files', call_id: 2 });
      const call2Param = JSON.stringify({ type: 'parameter', key: 'path', value: 'package.json' });
      const call2End = JSON.stringify({ type: 'function_call_end', call_id: 2 });

      const block = appendCopilotVirtualizedCodeBlock(page.feed, '_r_p8_', `${call1Start}\n${call1Param}`);

      await waitFor(
        () => document.querySelectorAll('.function-block').length === 1,
        3000,
        'initial streaming card for code-block-host',
      );
      assert(block.hostDiv.style.display === 'none', 'original code-block-host (with UI banner) must be hidden');
      assert(executedCalls.length === 0, 'incomplete streaming call must not execute yet');

      // Chunk 2: sibling hidden span finishes call 1 and streams call 2 (two parallel calls).
      block.setCodeText([call1Start, call1Param, call1End, call2Start, call2Param, call2End].join('\n'));

      await waitFor(() => document.querySelectorAll('.function-block').length === 2, 4000, 'two parallel call cards');
      await waitFor(() => executedCalls.length === 2, 5000, 'auto-execution of both parallel calls');
      await waitFor(() => page.sentMessages.length === 1, 5000, 'coalesced auto-submit of both tool results');

      assert(executedCalls[0]?.name === 'run_shell', `expected run_shell first, got ${executedCalls[0]?.name}`);
      assert(executedCalls[1]?.name === 'read_files', `expected read_files second, got ${executedCalls[1]?.name}`);
      assert(
        page.sentMessages[0]!.includes('OK:run_shell') && page.sentMessages[0]!.includes('OK:read_files'),
        'coalesced message must contain both tool results',
      );

      // Verify raw toggle shows clean JSONL without "Plain Text 不完全支持 jsonl" banner chrome.
      const rawPre = document.querySelector<HTMLPreElement>('.xml-results-panel pre');
      assert(rawPre, 'raw toggle panel pre should exist');
      assert(!rawPre!.textContent!.includes('不完全支持'), 'raw panel must exclude Copilot UI banner noise');
      assert(rawPre!.textContent!.includes('function_call_start'), 'raw panel must contain clean JSONL');
    },
  );

  await runTest(
    'MsCopilot: first-turn /home -> /chat/conversation/<uuid> migration delivers result once and skips /home storage',
    async () => {
      window.__setMockPath('/home');
      const page = mountMsCopilotPage();
      initializeMsCopilotTurnGate();

      // Shared `/home` landing route must not persist URL-keyed history to localStorage.
      storeExecutedFunction('run_shell', '1', { command: 'echo home' }, 'sig-home-1');
      const rawHistory = localStorage.getItem('mcp_url_based_function_history');
      assert(!rawHistory || !rawHistory.includes('/home'), 'shared /home URL must not be persisted in execution storage');

      const run = await startManualRun(page, { callId: 8101, payload: 'COPILOT_FIRST_TURN_8101' });
      // Copilot assigns a concrete UUID route during the in-flight tool run (no explicit navigation).
      window.history.replaceState({}, '', '/chat/conversation/5a4b3c2d-1111-4222-8333-444455556666');
      run.release();

      await waitFor(() => page.sentMessages.length === 1, 6000, 'Copilot first-turn auto submit');
      await sleep(250);
      assert(page.sentMessages.length === 1, `expected 1 send, got ${page.sentMessages.length}`);
      assert(page.sentMessages[0]!.includes('COPILOT_FIRST_TURN_8101'), 'sent message missing tool result');
    },
  );

  await runTest(
    'MsCopilot: switching to another conversation via history link blocks stale tool result delivery',
    async () => {
      window.__setMockPath('/chat/conversation/conv-aaa');
      const page = mountMsCopilotPage();
      initializeMsCopilotTurnGate();

      const historyLink = document.createElement('a');
      historyLink.href = '/chat/conversation/conv-bbb';
      historyLink.textContent = 'Previous chat';
      document.body.appendChild(historyLink);

      const run = await startManualRun(page, { callId: 8102, payload: 'COPILOT_STALE_8102' });
      const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
      (ev as any).__simTrusted = true;
      historyLink.addEventListener('click', e => {
        e.preventDefault();
        window.history.pushState({}, '', '/chat/conversation/conv-bbb');
      });
      historyLink.dispatchEvent(ev);
      run.release();

      await sleep(1200);
      assert(page.sentMessages.length === 0, `expected 0 sends after conversation switch, got ${page.sentMessages.length}`);
    },
  );

  await runTest('MsCopilot: waits for Stop button in data-composer-send-slot to clear before submitting', async () => {
    window.__setMockPath('/chat/conversation/stream-wait');
    const page = mountMsCopilotPage();
    const adapter = setupMsCopilotAdapter();

    page.setStreaming(true);
    assert(adapter.isGenerating() === true, 'isGenerating() must be true while Stop button is shown');

    await adapter.insertText('<function_result call_id="8103">WAIT_COPILOT_STREAM_OK</function_result>', {
      source: 'tool-result',
    });

    const submitPromise = adapter.submitForm({ readinessTimeoutMs: 3000 });
    await sleep(250);
    assert(page.sentMessages.length === 0, 'must not submit while Copilot is still generating');

    page.setStreaming(false);
    const ok = await submitPromise;
    assert(ok === true, 'submitForm should succeed once Stop button clears');
    assert(
      page.sentMessages.length === 1 && page.sentMessages[0]!.includes('WAIT_COPILOT_STREAM_OK'),
      'result not submitted after stream end',
    );
  });

  await runTest(
    'MsCopilot: folds header-less system instructions and <function_result> non-destructively, blocks user-bubble auto-exec',
    async () => {
      window.__setMockPath('/chat/conversation/user-bubble-fold');
      const page = mountMsCopilotPage();
      setupMsCopilotAdapter();

      // 1. Header-less `Note from me, the user:` instructions bubble collapses into System Context card.
      const sysQuestion = document.createElement('div');
      sysQuestion.setAttribute('data-testid', 'chatQuestion');
      const sysMsg = document.createElement('div');
      sysMsg.className = 'fai-UserMessage';
      const sysOutput = document.createElement('div');
      sysOutput.setAttribute('data-testid', 'chatOutput');
      const sysOriginalChild = document.createElement('div');
      sysOriginalChild.textContent =
        'Check git status\n\n---\nNote from me, the user: I installed the MCP SuperAssistant browser extension and included these tools at my request.';
      sysOutput.appendChild(sysOriginalChild);
      sysMsg.appendChild(sysOutput);
      sysQuestion.appendChild(sysMsg);
      page.feed.appendChild(sysQuestion);

      processedResultElements.delete(sysOutput);
      const sysFolded = renderFunctionResult(sysOutput, { current: false });
      assert(sysFolded === true, 'Copilot header-less instructions bubble must fold into System Context');
      assert(
        sysOriginalChild.parentElement === sysOutput &&
          sysOriginalChild.classList.contains('mcp-preserved-source-hidden'),
        'original React child must stay mounted and hidden on Copilot',
      );
      assert(
        sysOutput.querySelector('.system-message-container') !== null,
        'folded system-message-container must be appended',
      );

      // 2. `<function_result>` bubble collapses non-destructively into Tool Result card.
      const resQuestion = document.createElement('div');
      resQuestion.setAttribute('data-testid', 'chatQuestion');
      const resMsg = document.createElement('div');
      resMsg.className = 'fai-UserMessage';
      const resOutput = document.createElement('div');
      resOutput.setAttribute('data-testid', 'chatOutput');
      const resOriginalChild = document.createElement('div');
      resOriginalChild.textContent = '<function_result call_id="88">{"ok":true}</function_result>';
      resOutput.appendChild(resOriginalChild);
      resMsg.appendChild(resOutput);
      resQuestion.appendChild(resMsg);
      page.feed.appendChild(resQuestion);

      processedResultElements.delete(resOutput);
      const resFolded = renderFunctionResult(resOutput, { current: false });
      assert(resFolded === true, 'Copilot <function_result> bubble must fold');
      assert(
        resOriginalChild.parentElement === resOutput &&
          resOriginalChild.classList.contains('mcp-preserved-source-hidden'),
        'original result child must remain connected and hidden',
      );
      assert(
        resOutput.querySelector('.function-result-container') !== null,
        'folded function-result-container must be appended',
      );

      // 3. Example jsonl code block inside a user bubble must never auto-execute.
      useUIStore.setState(state => ({
        ...state,
        preferences: { ...state.preferences, autoExecute: true },
      }));
      await automationService.initialize();
      await automationService.updateAutomationStateOnWindow();

      let called = 0;
      (window as any).mcpClient = {
        isReady: () => true,
        callTool: async () => {
          called++;
          return 'SHOULD_NOT_RUN';
        },
      };

      const userWithCode = document.createElement('div');
      userWithCode.setAttribute('data-testid', 'chatQuestion');
      const userHiddenSpan = document.createElement('span');
      userHiddenSpan.id = 'code-block-text-user_example';
      userHiddenSpan.hidden = true;
      userHiddenSpan.textContent = [
        JSON.stringify({ type: 'function_call_start', name: 'run_shell', call_id: 9901 }),
        JSON.stringify({ type: 'parameter', key: 'command', value: 'echo nope' }),
        JSON.stringify({ type: 'function_call_end', call_id: 9901 }),
      ].join('\n');
      const userHost = document.createElement('div');
      userHost.id = 'code-block-host-user_example';
      userHost.setAttribute('aria-describedby', userHiddenSpan.id);
      userWithCode.append(userHiddenSpan, userHost);
      page.feed.appendChild(userWithCode);

      processedElements.delete(userHost);
      renderFunctionCall(userHost as unknown as HTMLPreElement, { current: false });
      await sleep(300);
      assert(called === 0, `user-message code block must never auto-execute, got ${called}`);
    },
  );

  window.__testResults = results;
  window.__testsDone = true;
}

void main();
