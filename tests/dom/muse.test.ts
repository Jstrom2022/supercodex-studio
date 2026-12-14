// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Muse (muse.ai) DOM regression coverage.
 *
 * Exercises the real MuseAdapter, InputChipManager, AutomationService, function-call renderer,
 * non-destructive user-bubble result folding, and first-turn `/thread/new` -> `/thread/<id>`
 * route continuity gate against Muse's real hatch DOM shape.
 */

import { MuseAdapter } from '@chat-engine/plugins/adapters/muse.adapter';
import { inputChips } from '@chat-engine/services/input-chips';
import { automationService } from '@chat-engine/services/automation.service';
import { CONFIG, getConfig } from '@chat-engine/render_prescript/src/core/config';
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
  performanceCleanup,
} from '@chat-engine/render_prescript/src/renderer/functionBlock';
import {
  renderFunctionResult,
  processedResultElements,
  renderedFunctionResults,
} from '@chat-engine/render_prescript/src/renderer/functionResult';
import {
  initializeMuseTurnGate,
  resetMuseTurnGateForTests,
} from '@chat-engine/render_prescript/src/provenance/museTurnGate';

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

interface MusePage {
  feed: HTMLElement;
  composerRoot: HTMLElement;
  composerChrome: HTMLElement;
  textarea: HTMLTextAreaElement;
  actionSlot: HTMLElement;
  fileInput: HTMLInputElement;
  sentMessages: string[];
  getSendButton: () => HTMLButtonElement | null;
  setStreaming: (streaming: boolean) => void;
}

function mountMusePage(): MusePage {
  document.body.innerHTML = '';

  const shell = document.createElement('div');
  shell.setAttribute('data-hatch-pane-frame', 'chat');

  const scroll = document.createElement('div');
  scroll.id = 'hatch-chat-scroll';
  scroll.setAttribute('role', 'region');

  const feed = document.createElement('div');
  feed.setAttribute('role', 'log');
  feed.setAttribute('data-hatch-chat-column', 'true');
  scroll.appendChild(feed);

  // Composer matching Muse's real hatch DOM: send button is absent when textarea is empty.
  const composerRoot = document.createElement('div');
  composerRoot.setAttribute('data-hatch-composer-root', 'true');

  const inputRow = document.createElement('div');
  inputRow.setAttribute('data-hatch-composer-input-row', 'true');

  const composerChrome = document.createElement('div');
  composerChrome.setAttribute('data-hatch-composer-chrome', 'true');
  composerChrome.setAttribute('data-hatch-composer-variant', 'default');
  composerChrome.style.display = 'flex';
  composerChrome.style.flexDirection = 'column';
  composerChrome.style.overflow = 'visible';

  const textarea = document.createElement('textarea');
  textarea.setAttribute('data-hatch-composer-prehydration-input', 'true');
  textarea.setAttribute('aria-label', '消息');
  textarea.setAttribute('placeholder', '消息');
  Object.assign(textarea.style, { width: '622px', height: '24px', display: 'block' });

  const attachBtn = document.createElement('button');
  attachBtn.type = 'button';
  attachBtn.setAttribute('aria-label', '附加文件');
  attachBtn.setAttribute('data-slot', 'button');
  attachBtn.setAttribute('data-pel-click', 'chat_tap_attachment');
  Object.assign(attachBtn.style, { width: '32px', height: '32px', display: 'inline-flex' });

  const dictationBtn = document.createElement('button');
  dictationBtn.type = 'button';
  dictationBtn.setAttribute('aria-label', '语音输入一条消息');
  dictationBtn.setAttribute('data-slot', 'button');
  dictationBtn.setAttribute('data-pel-click', 'chat_tap_dictation');
  Object.assign(dictationBtn.style, { width: '32px', height: '32px', display: 'inline-flex' });

  const actionSlot = document.createElement('div');
  actionSlot.setAttribute('data-hatch-composer-action-slot', 'closed');

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.multiple = true;
  fileInput.className = 'sr-only';

  let sendButton: HTMLButtonElement | null = null;
  let reactControlledValue = '';
  const sentMessages: string[] = [];

  const syncComposerActionSlot = () => {
    const hasText = reactControlledValue.trim().length > 0;
    if (hasText && !sendButton) {
      sendButton = document.createElement('button');
      sendButton.type = 'button';
      sendButton.setAttribute('aria-label', '发送');
      sendButton.setAttribute('data-slot', 'button');
      sendButton.setAttribute('data-pel-click', 'chat_send_message');
      Object.assign(sendButton.style, { width: '24px', height: '24px', display: 'inline-flex' });
      sendButton.addEventListener('click', () => {
        if (!reactControlledValue.trim()) return;
        sentMessages.push(reactControlledValue);
        reactControlledValue = '';
        textarea.value = '';
        syncComposerActionSlot();
      });
      actionSlot.setAttribute('data-hatch-composer-action-slot', 'open');
      actionSlot.appendChild(sendButton);
    } else if (!hasText && sendButton) {
      sendButton.remove();
      sendButton = null;
      actionSlot.setAttribute('data-hatch-composer-action-slot', 'closed');
    }
  };

  // Controlled React textarea simulation: only reacts when `input` event fires after native setter.
  textarea.addEventListener('input', () => {
    reactControlledValue = textarea.value;
    syncComposerActionSlot();
  });

  composerChrome.append(textarea, attachBtn, dictationBtn, actionSlot);
  inputRow.appendChild(composerChrome);
  composerRoot.append(inputRow, fileInput);
  shell.append(scroll, composerRoot);
  document.body.appendChild(shell);

  let streamingEl: HTMLElement | null = null;
  const setStreaming = (streaming: boolean) => {
    if (streaming) {
      if (!streamingEl) {
        streamingEl = document.createElement('div');
        streamingEl.setAttribute('data-hatch-markdown-streaming', 'true');
        feed.appendChild(streamingEl);
      } else {
        streamingEl.setAttribute('data-hatch-markdown-streaming', 'true');
      }
    } else if (streamingEl) {
      streamingEl.setAttribute('data-hatch-markdown-streaming', 'false');
    }
  };

  return {
    feed,
    composerRoot,
    composerChrome,
    textarea,
    actionSlot,
    fileInput,
    sentMessages,
    getSendButton: () => sendButton,
    setStreaming,
  };
}

function appendMuseAssistantCodeBlock(feed: HTMLElement, lines: string[], useJoinedNewlines = false): HTMLPreElement {
  const item = document.createElement('div');
  item.setAttribute('data-message-item', 'true');
  item.setAttribute('data-message-role', 'assistant');
  item.setAttribute('data-message-side', 'agent');

  const body = document.createElement('div');
  body.setAttribute('data-hatch-assistant-message-body', 'true');

  const prose = document.createElement('div');
  prose.setAttribute('data-hatch-markdown-streaming', 'false');

  const codeWrap = document.createElement('div');
  codeWrap.className = 'hatch-md-code';
  codeWrap.setAttribute('data-hatch-code-block', 'true');

  const pre = document.createElement('pre');
  pre.className = 'chl';
  const group = document.createElement('div');
  group.className = 'chl-group';

  lines.forEach((line, idx) => {
    const span = document.createElement('span');
    span.className = 'chl-line';
    span.textContent = useJoinedNewlines && idx < lines.length - 1 ? `${line}\n` : line;
    group.appendChild(span);
  });

  pre.appendChild(group);
  codeWrap.appendChild(pre);
  prose.appendChild(codeWrap);
  body.appendChild(prose);
  item.appendChild(body);
  feed.appendChild(item);
  return pre;
}

function setupMuseAdapter(): MuseAdapter {
  const adapter = new MuseAdapter();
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
    availableTools: [{ name: 'run_shell', description: 'Run shell', schema: '{}' }],
    enabledTools: new Set(['run_shell']),
  }));
  useAdapterStore.setState(state => ({
    ...state,
    activeAdapterName: adapter.name,
    lastAdapterError: null,
    getActiveAdapter: () => ({
      plugin: adapter,
      instance: adapter,
      status: 'active',
    }),
  }) as any);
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
    resetMuseTurnGateForTests();
    await fn();
    results.push({ name, pass: true });
  } catch (err: any) {
    results.push({ name, pass: false, error: err?.stack || String(err) });
  } finally {
    delete (window as any).mcpClient;
    delete (window as any).__mcpAutomationState;
    performanceCleanup.clearAllCaches();
    (window as any).__mcpExecPending = 0;
    (window as any).__mcpAutoExecScheduled = 0;
    inputChips.teardown();
    automationService.cleanup();
    stopStalledStreamDetection();
    resetMuseTurnGateForTests();
  }
}

async function startManualRun(page: MusePage, opts: { callId: number; payload: string; autoInsertDelay?: number }) {
  setupMuseAdapter();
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

  const pre = appendMuseAssistantCodeBlock(page.feed, [
    JSON.stringify({ type: 'function_call_start', name: 'run_shell', call_id: opts.callId }),
    JSON.stringify({ type: 'parameter', key: 'command', value: `muse-cmd-${opts.callId}` }),
    JSON.stringify({ type: 'function_call_end', call_id: opts.callId }),
  ]);
  assert(renderFunctionCall(pre, { current: false }), 'Muse pre.chl card failed to render');

  const events: string[] = [];
  const listener = (evt: Event) => {
    const detail = (evt as CustomEvent).detail;
    if (String(detail?.callId) === String(opts.callId)) events.push(String(detail.result));
  };
  document.addEventListener('mcp:tool-execution-complete', listener);

  const button = document.querySelector<HTMLButtonElement>('.execute-button');
  assert(button, 'run button absent on Muse card');
  button!.click();

  await waitFor(() => calls === 1, 2500, 'tool execution start');
  return {
    events,
    release: releaseTool,
    dispose: () => document.removeEventListener('mcp:tool-execution-complete', listener),
  };
}

async function main() {
  window.__setMockHost('muse.ai');
  Object.assign(CONFIG, getConfig());

  await runTest('Muse: website config selects pre blocks and preserves React children on user bubbles', async () => {
    const cfg = getConfig();
    assert(cfg.targetSelectors.includes('pre'), 'targetSelectors should include pre');
    assert(!cfg.targetSelectors.includes('code'), 'targetSelectors should not scan inline code');
    assert(
      cfg.function_result_selector?.includes('[data-message-item="true"][data-message-role="user"]'),
      'function_result_selector should target Muse user message items',
    );
    assert(cfg.preserveOriginalChildren === true, 'Muse config must enable preserveOriginalChildren');
  });

  await runTest('Muse: controlled textarea insertion, chip direct-send on empty composer, and file attach', async () => {
    window.__setMockPath('/thread/new');
    const page = mountMusePage();
    const adapter = setupMuseAdapter();

    assert(adapter.isSupported() === true, 'MuseAdapter.isSupported() should be true on muse.ai');
    assert(page.getSendButton() === null, 'Muse send button should be absent when composer is empty');

    // Capture an instruction chip with an empty composer -> direct-send button should render in shadow bar.
    const captured = await adapter.insertText('[SuperAssistant Operational Instructions]\nMuse test', {
      source: 'instructions',
      chipKey: 'studio:instructions',
    });
    assert(captured === true, 'insertText should capture instructions chip');
    assert(inputChips.hasChipKey('studio:instructions'), 'chipKey should be forwarded to inputChips');

    const host = document.getElementById('mcp-input-chips-host');
    assert(host && host.parentElement === page.composerChrome, 'chip host should mount inside data-hatch-composer-chrome');
    const directSend = host?.shadowRoot?.querySelector<HTMLButtonElement>('.chip-send');
    assert(directSend, 'direct-send button must appear on Muse when composer is empty');

    // One-click direct send should flush chip into React textarea, spawn send button, and click it.
    directSend!.click();
    await waitFor(() => page.sentMessages.length === 1, 4000, 'Muse chip direct send');
    assert(
      page.sentMessages[0]!.includes('[SuperAssistant Operational Instructions]'),
      'sent payload should contain flushed instructions',
    );

    // Attachment via native hidden <input type="file" multiple>.
    let changeCount = 0;
    page.fileInput.addEventListener('change', () => {
      changeCount++;
    });
    const file = new File(['hello muse'], 'note.txt', { type: 'text/plain' });
    const attached = await adapter.attachFile(file);
    assert(attached === true, 'attachFile should succeed');
    assert(changeCount === 1, 'file input change event should fire');
    assert(page.fileInput.files?.length === 1 && page.fileInput.files[0]?.name === 'note.txt', 'attached file mismatch');
  });

  await runTest('Muse: first-turn /thread/new -> /thread/<id> migration delivers and sends tool result once', async () => {
    window.__setMockPath('/thread/new');
    const page = mountMusePage();
    initializeMuseTurnGate();
    const run = await startManualRun(page, { callId: 7101, payload: 'MUSE_FIRST_TURN_7101' });
    try {
      // Muse assigns a concrete thread ID during the in-flight tool run (no explicit navigation).
      window.history.replaceState({}, '', '/thread/9c3fec98-2b8f-4050-a2fd-057dd2753896');
      run.release();
      await waitFor(() => page.sentMessages.length === 1, 6000, 'Muse first-turn auto submit');
      await sleep(250);
      assert(page.sentMessages.length === 1, `expected 1 send, got ${page.sentMessages.length}`);
      assert(page.sentMessages[0]!.includes('MUSE_FIRST_TURN_7101'), 'sent message missing tool result');
    } finally {
      run.dispose();
    }
  });

  await runTest('Muse: switching to another thread via history link blocks stale tool result delivery', async () => {
    window.__setMockPath('/thread/thread-aaa');
    const page = mountMusePage();
    initializeMuseTurnGate();

    const historyLink = document.createElement('a');
    historyLink.href = '/thread/thread-bbb';
    historyLink.textContent = 'Other thread';
    document.body.appendChild(historyLink);

    const run = await startManualRun(page, { callId: 7102, payload: 'MUSE_STALE_7102' });
    try {
      const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
      (ev as any).__simTrusted = true;
      historyLink.addEventListener('click', e => {
        e.preventDefault();
        window.history.pushState({}, '', '/thread/thread-bbb');
      });
      historyLink.dispatchEvent(ev);
      run.release();
      await sleep(1200);
      assert(page.sentMessages.length === 0, `expected 0 sends after thread switch, got ${page.sentMessages.length}`);
    } finally {
      run.dispose();
    }
  });

  await runTest('Muse: waits for data-hatch-markdown-streaming="true" to finish before submitting', async () => {
    window.__setMockPath('/thread/stream-thread');
    const page = mountMusePage();
    const adapter = setupMuseAdapter();

    page.setStreaming(true);
    assert(adapter.isGenerating() === true, 'isGenerating() must be true while markdown streaming attribute is true');

    await adapter.insertText('<function_result call_id="7103">WAIT_STREAM_OK</function_result>', {
      source: 'tool-result',
    });

    const submitPromise = adapter.submitForm({ readinessTimeoutMs: 3000 });
    await sleep(250);
    assert(page.sentMessages.length === 0, 'must not submit while Muse is still streaming');

    page.setStreaming(false);
    const ok = await submitPromise;
    assert(ok === true, 'submitForm should succeed once streaming completes');
    assert(page.sentMessages.length === 1 && page.sentMessages[0]!.includes('WAIT_STREAM_OK'), 'result not submitted after stream end');
  });

  await runTest('Muse: user bubble result folding is non-destructive and blocks auto-execution inside user messages', async () => {
    window.__setMockPath('/thread/user-bubble');
    const page = mountMusePage();
    setupMuseAdapter();

    // 1. Non-destructive folding: original React child remains connected (only hidden by CSS class).
    const userItem = document.createElement('div');
    userItem.setAttribute('data-message-item', 'true');
    userItem.setAttribute('data-message-role', 'user');
    const reactOriginalChild = document.createElement('div');
    reactOriginalChild.className = 'react-managed-user-bubble';
    reactOriginalChild.textContent = '<function_result call_id="88">{"ok":true}</function_result>';
    userItem.appendChild(reactOriginalChild);
    page.feed.appendChild(userItem);

    processedResultElements.delete(userItem);
    const folded = renderFunctionResult(userItem, { current: false });
    assert(folded === true, 'user bubble containing <function_result> should fold');
    assert(
      reactOriginalChild.parentElement === userItem,
      'original React child must remain mounted to avoid removeChild crashes on route change',
    );
    assert(
      reactOriginalChild.classList.contains('mcp-preserved-source-hidden'),
      'original React child should be hidden via CSS class',
    );
    assert(
      userItem.querySelector('.function-result-container') !== null,
      'folded result card should be appended inside user message container',
    );

    // 2. Example tool call inside a user bubble must never auto-execute even when autoExecute is true.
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
    userWithCode.setAttribute('data-message-item', 'true');
    userWithCode.setAttribute('data-message-role', 'user');
    const userPre = document.createElement('pre');
    userPre.className = 'chl';
    userPre.textContent = [
      JSON.stringify({ type: 'function_call_start', name: 'run_shell', call_id: 9901 }),
      JSON.stringify({ type: 'parameter', key: 'command', value: 'echo nope' }),
      JSON.stringify({ type: 'function_call_end', call_id: 9901 }),
    ].join('\n');
    userWithCode.appendChild(userPre);
    page.feed.appendChild(userWithCode);

    renderFunctionCall(userPre, { current: false });
    await sleep(300);
    assert(called === 0, `user-message code block must never auto-execute, got ${called}`);
  });

  window.__testResults = results;
  window.__testsDone = true;
}

void main();
