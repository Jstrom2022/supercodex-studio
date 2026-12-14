// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ChatGPT conversation identity regression coverage.
 *
 * Real manual Run card -> mock mcpClient.callTool -> completion -> real AutomationService +
 * ChatGPTAdapter -> the adapter's actual Send click. Asserts the user-visible outcome (sent text,
 * click counts, chip/history state) rather than internal gate state.
 *
 * Positive: the site's own `/` -> `/c/<id>` first-ID allocation while the result is pending (both
 * while the tool is in flight and between completion and the delayed auto-insert/auto-submit)
 * must deliver and send the result exactly once.
 *
 * Negative: an explicit navigation (history link, back/forward, or hopping between concrete chat
 * ids) while the result is pending must not send anything into the destination or write its
 * history, even when the composer element is retained.
 */

import { ChatGPTAdapter } from '@chat-engine/plugins/adapters/chatgpt.adapter';
import { inputChips } from '@chat-engine/services/input-chips';
import { automationService } from '@chat-engine/services/automation.service';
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
  initializeChatGptTurnGate,
  resetChatGptTurnGateForTests,
} from '@chat-engine/render_prescript/src/provenance/chatgptTurnGate';

declare global {
  interface Window {
    __setMockHost: (h: string) => void;
    __setMockPath: (p: string) => void;
    __testResults?: Array<{ name: string; pass: boolean; error?: string }>;
    __testsDone?: boolean;
  }
}

const HISTORY_STORAGE_KEY = 'mcp_url_based_function_history';

const results: Array<{ name: string; pass: boolean; error?: string }> = [];
const assert = (cond: unknown, msg: string): void => {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

interface ChatGptPage {
  main: HTMLElement;
  editor: HTMLElement;
  sendButton: HTMLButtonElement;
  sentMessages: string[];
}

function mountChatGptPage(): ChatGptPage {
  document.body.innerHTML = '';
  const main = document.createElement('main');
  const form = document.createElement('form');
  const editor = document.createElement('div');
  editor.id = 'prompt-textarea';
  editor.setAttribute('contenteditable', 'true');
  Object.assign(editor.style, { width: '320px', height: '40px', display: 'block' });

  const sendButton = document.createElement('button');
  sendButton.type = 'button';
  sendButton.setAttribute('data-testid', 'send-button');
  sendButton.setAttribute('aria-label', 'Send prompt');
  Object.assign(sendButton.style, { width: '36px', height: '36px', display: 'inline-block' });

  const sentMessages: string[] = [];
  const syncButton = () => {
    sendButton.disabled = !(editor.textContent || '').trim();
  };
  editor.addEventListener('input', syncButton);
  // Stand-in for ProseMirror's native paste handler used by ChatGPTAdapter.insertText.
  editor.addEventListener('paste', (event: Event) => {
    const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '';
    if (!text) return;
    event.preventDefault();
    editor.textContent = (editor.textContent || '') + text;
    syncButton();
  });
  sendButton.addEventListener('click', () => {
    if (sendButton.disabled) return;
    sentMessages.push(editor.textContent || '');
    editor.textContent = '';
    syncButton();
  });

  syncButton();
  form.append(editor, sendButton);
  main.appendChild(form);
  document.body.appendChild(main);
  return { main, editor, sendButton, sentMessages };
}

function setupChatGptAdapter(): ChatGPTAdapter {
  const adapter = new ChatGPTAdapter();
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

async function runTest(name: string, fn: () => Promise<void>) {
  try {
    localStorage.clear();
    performanceCleanup.clearAllCaches();
    (window as any).__mcpExecPending = 0;
    (window as any).__mcpAutoExecScheduled = 0;
    renderedFunctionBlocks.clear();
    inputChips.teardown();
    automationService.cleanup();
    stopStalledStreamDetection();
    abruptlyEndedStreams.clear();
    completedStreams.clear();
    streamingObservers.forEach(o => o.disconnect());
    streamingObservers.clear();
    streamingLastUpdated.clear();
    resetChatGptTurnGateForTests();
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
    resetChatGptTurnGateForTests();
  }
}

const chipIsPresent = (): boolean =>
  !!document.getElementById('mcp-input-chips-host')?.shadowRoot?.querySelector('.chip');

const storedHistory = (): string => localStorage.getItem(HISTORY_STORAGE_KEY) || '';

/**
 * Run one manual tool card on the mounted page and return handles the caller uses to drive the
 * route transition at a precise stage.
 */
async function startManualRun(page: ChatGptPage, opts: { callId: number; payload: string; autoInsertDelay?: number }) {
  setupChatGptAdapter();
  // setupChatGptAdapter resets the automation preferences, so the delay is applied after it.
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

  const pre = document.createElement('pre');
  pre.textContent = [
    JSON.stringify({ type: 'function_call_start', name: 'run_shell', call_id: opts.callId }),
    JSON.stringify({ type: 'parameter', key: 'command', value: `fixture-${opts.callId}` }),
    JSON.stringify({ type: 'function_call_end', call_id: opts.callId }),
  ].join('\n');
  page.main.appendChild(pre);
  assert(renderFunctionCall(pre, { current: false }), 'production run card failed to render');

  const events: string[] = [];
  const listener = (evt: Event) => {
    const detail = (evt as CustomEvent).detail;
    if (String(detail?.callId) === String(opts.callId)) events.push(String(detail.result));
  };
  document.addEventListener('mcp:tool-execution-complete', listener);

  const button = document.querySelector<HTMLButtonElement>('.execute-button');
  assert(button, 'run control absent');
  button!.click();

  const deadline = performance.now() + 2500;
  while (calls === 0 && performance.now() < deadline) await sleep(25);
  assert(calls === 1, `tool should run exactly once, got ${calls}`);

  return {
    calls: () => calls,
    events,
    release: releaseTool,
    dispose: () => document.removeEventListener('mcp:tool-execution-complete', listener),
  };
}

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!predicate() && performance.now() < deadline) await sleep(40);
  assert(predicate(), `timed out waiting for ${label}`);
}

async function main() {
  window.__setMockHost('chatgpt.com');

  await runTest('ChatGPT: assigned conversation URL delivers and sends the tool result exactly once', async () => {
    window.__setMockPath('/c/already-assigned');
    const page = mountChatGptPage();
    resetChatGptTurnGateForTests();
    const run = await startManualRun(page, { callId: 4101, payload: 'STABLE_RESULT_4101' });
    try {
      // Stage 1: tool in flight — nothing delivered, nothing sent.
      await sleep(200);
      assert(run.events.length === 0, `no delivery before completion, got ${run.events.length}`);
      assert(page.sentMessages.length === 0, `no send before completion, got ${page.sentMessages.length}`);

      run.release();

      // Stage 2: completion delivered, result inserted, still unsent.
      await waitFor(() => run.events.length > 0, 3000, 'tool-execution-complete');
      assert(run.events[0].includes('STABLE_RESULT_4101'), `event missing result: ${run.events[0]}`);
      assert(page.sentMessages.length === 0, 'must not send at completion stage');
      assert(chipIsPresent() || (page.editor.textContent || '').includes('STABLE_RESULT_4101'), 'result was not inserted');

      // Stage 3: exactly one reply containing the result.
      await waitFor(() => page.sentMessages.length > 0, 6000, 'auto submit');
      await sleep(300);
      assert(run.calls() === 1, `tool ran ${run.calls()} times`);
      assert(run.events.length === 1, `expected 1 delivery event, got ${run.events.length}`);
      assert(page.sentMessages.length === 1, `expected 1 send, got ${page.sentMessages.length}`);
      assert(page.sentMessages[0].includes('STABLE_RESULT_4101'), 'sent text missing the result');
      assert(storedHistory().includes('4101'), 'execution history was not persisted');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: site first-ID allocation while the tool runs keeps one delivery and one reply', async () => {
    window.__setMockPath('/');
    const page = mountChatGptPage();
    resetChatGptTurnGateForTests();
    initializeChatGptTurnGate();
    const run = await startManualRun(page, { callId: 4201, payload: 'FIRST_ID_INFLIGHT_4201' });
    try {
      assert(window.location.pathname === '/', `expected landing route, got ${window.location.pathname}`);
      window.__setMockPath('/c/first-id');
      // Let the route tracker observe the site's own assignment.
      await sleep(250);
      assert(run.events.length === 0, 'nothing may be delivered while the tool is still running');

      run.release();

      await waitFor(() => page.sentMessages.length > 0, 7000, 'auto submit after first-ID allocation');
      await sleep(300);
      assert(run.calls() === 1, `tool ran ${run.calls()} times`);
      assert(run.events.length === 1, `expected 1 delivery event, got ${run.events.length}`);
      assert(page.sentMessages.length === 1, `expected 1 send, got ${page.sentMessages.length}`);
      assert(page.sentMessages[0].includes('FIRST_ID_INFLIGHT_4201'), 'sent text missing the result');
      assert(window.location.pathname === '/c/first-id', `sent on unexpected route ${window.location.pathname}`);
      assert(!chipIsPresent(), 'result chip was not consumed by the send');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: first-ID allocation between completion and delayed insert/submit still replies once', async () => {
    window.__setMockPath('/');
    const page = mountChatGptPage();
    resetChatGptTurnGateForTests();
    initializeChatGptTurnGate();
    const run = await startManualRun(page, {
      callId: 4301,
      payload: 'FIRST_ID_DELAYED_4301',
      autoInsertDelay: 0.5,
    });
    try {
      run.release();
      await waitFor(() => run.events.length > 0, 3000, 'tool-execution-complete');
      assert(page.sentMessages.length === 0, 'must not send before the delayed insert');

      // The site assigns the first chat id while the delayed insert/submit is still pending.
      window.__setMockPath('/c/first-id');
      await sleep(250);

      await waitFor(() => page.sentMessages.length > 0, 7000, 'delayed auto submit');
      await sleep(300);
      assert(run.calls() === 1, `tool ran ${run.calls()} times`);
      assert(run.events.length === 1, `expected 1 delivery event, got ${run.events.length}`);
      assert(page.sentMessages.length === 1, `expected 1 send, got ${page.sentMessages.length}`);
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: explicit history navigation while the tool runs never sends the stale result', async () => {
    window.__setMockPath('/');
    const page = mountChatGptPage();
    resetChatGptTurnGateForTests();
    initializeChatGptTurnGate();

    const aside = document.createElement('aside');
    const link = document.createElement('a');
    link.setAttribute('href', '/c/history-target');
    link.textContent = 'Saved conversation';
    link.addEventListener('click', event => {
      event.preventDefault();
      window.history.pushState({}, '', '/c/history-target');
    });
    aside.appendChild(link);
    document.body.appendChild(aside);

    const run = await startManualRun(page, { callId: 4401, payload: 'NAV_INFLIGHT_4401' });
    try {
      link.click();
      await waitFor(() => window.location.pathname === '/c/history-target', 1500, 'history navigation');
      run.release();

      await sleep(2500);
      assert(run.calls() === 1, `tool ran ${run.calls()} times`);
      assert(run.events.length === 0, `stale delivery must be suppressed, got ${run.events.length}`);
      assert(page.sentMessages.length === 0, `stale result was sent ${page.sentMessages.length} time(s)`);
      assert(!chipIsPresent(), 'stale result chip leaked into the destination');
      assert(!(page.editor.textContent || '').includes('NAV_INFLIGHT_4401'), 'stale result leaked into the destination composer');
      assert(!storedHistory().includes('/c/history-target'), 'destination history was written');
      assert(!storedHistory().includes('4401'), 'stale invocation was persisted');
      // The result is still shown locally on the card it belongs to.
      assert((document.body.textContent || '').includes('NAV_INFLIGHT_4401'), 'completed result was not displayed locally');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: explicit navigation after completion (same composer) still blocks the delayed send', async () => {
    window.__setMockPath('/');
    const page = mountChatGptPage();
    resetChatGptTurnGateForTests();
    initializeChatGptTurnGate();

    const aside = document.createElement('aside');
    const row = document.createElement('div');
    row.setAttribute('role', 'listitem');
    row.setAttribute('data-test-id', 'conversation-row-history');
    const rowButton = document.createElement('button');
    rowButton.type = 'button';
    rowButton.textContent = 'Older conversation';
    rowButton.addEventListener('click', () => {
      window.history.pushState({}, '', '/c/history-target');
    });
    row.appendChild(rowButton);
    aside.appendChild(row);
    document.body.appendChild(aside);

    const run = await startManualRun(page, {
      callId: 4501,
      payload: 'NAV_POSTCOMPLETE_4501',
      autoInsertDelay: 0.5,
    });
    try {
      run.release();
      await waitFor(() => run.events.length > 0, 3000, 'tool-execution-complete');
      // Same mounted page and composer: only the explicit navigation gesture distinguishes it.
      rowButton.click();
      await waitFor(() => window.location.pathname === '/c/history-target', 1500, 'history navigation');

      await sleep(2500);
      assert(page.sentMessages.length === 0, `stale result was sent ${page.sentMessages.length} time(s)`);
      assert(!chipIsPresent(), 'stale result chip survived navigation');
      assert(!(page.editor.textContent || '').includes('NAV_POSTCOMPLETE_4501'), 'stale result leaked into the destination composer');
      assert(!storedHistory().includes('/c/history-target'), 'destination history was written');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: hopping from one concrete chat id to another never sends the old result', async () => {
    window.__setMockPath('/c/chat-a');
    const page = mountChatGptPage();
    resetChatGptTurnGateForTests();
    initializeChatGptTurnGate();
    const run = await startManualRun(page, { callId: 4601, payload: 'HOP_4601' });
    try {
      window.history.pushState({}, '', '/c/chat-b');
      await waitFor(() => window.location.pathname === '/c/chat-b', 1500, 'chat hop');
      run.release();

      await sleep(2500);
      assert(run.calls() === 1, `tool ran ${run.calls()} times`);
      assert(run.events.length === 0, `stale delivery must be suppressed, got ${run.events.length}`);
      assert(page.sentMessages.length === 0, `stale result was sent ${page.sentMessages.length} time(s)`);
      assert(!chipIsPresent(), 'stale result chip survived the hop');
      assert(!storedHistory().includes('/c/chat-b'), 'destination history was written');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: a replacement composer does not inherit a pending first-turn result', async () => {
    window.__setMockPath('/');
    const page = mountChatGptPage();
    resetChatGptTurnGateForTests();
    const run = await startManualRun(page, { callId: 4801, payload: 'REPLACED_EDITOR_4801' });
    try {
      // Routers can keep the old editor mounted while the new one is active.
      page.editor.removeAttribute('id');
      const replacement = document.createElement('div');
      replacement.id = 'prompt-textarea';
      replacement.contentEditable = 'true';
      page.main.prepend(replacement);
      window.history.replaceState({}, '', '/c/other-thread');
      run.release();
      await waitFor(() => !!page.main.textContent?.includes('REPLACED_EDITOR_4801'), 3000, 'tool result on its card');
      await sleep(1200);
      assert(!run.events.length && !page.sentMessages.length, 'old result delivered to a replacement composer');
      assert(!chipIsPresent() && !replacement.textContent, 'old result inserted for the replacement composer');
    } finally {
      run.dispose();
    }
  });

  for (const changeAt of ['selectionchange', 'paste'] as const) {
    await runTest('ChatGPT: navigation during ' + changeAt + ' cannot write or send into the destination', async () => {
      window.__setMockPath('/c/source');
      const page = mountChatGptPage();
      resetChatGptTurnGateForTests();
      const run = await startManualRun(page, { callId: 4802, payload: 'SOURCE_ONLY_4802' });
      const destinationDraft = 'existing draft in the destination';
      const openDestination = () => {
        window.history.pushState({}, '', '/c/destination');
        page.editor.textContent = destinationDraft;
        page.editor.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const target = changeAt === 'paste' ? page.editor : document;
      target.addEventListener(changeAt, openDestination, { once: true });
      try {
        run.release();
        await waitFor(() => window.location.pathname === '/c/destination', 6500, 'navigation during chip expansion');
        await sleep(850);
        assert(run.events.length === 1, 'result should already have completed in the source chat');
        assert(!page.sentMessages.length, 'extension sent the destination draft');
        assert(page.editor.textContent === destinationDraft, 'extension changed the destination draft');
        assert(!chipIsPresent(), 'stale chip leaked into the destination');
      } finally {
        target.removeEventListener(changeAt, openDestination);
        run.dispose();
      }
    });
  }

  await runTest('ChatGPT zh-CN: delayed localized send button & aria-disabled unlock without clicking voice mode', async () => {
    window.__setMockPath('/c/zh-locale');
    document.body.innerHTML = '';
    const main = document.createElement('main');
    const form = document.createElement('form');
    const editor = document.createElement('div');
    editor.id = 'prompt-textarea';
    editor.className = 'ProseMirror';
    editor.setAttribute('contenteditable', 'true');
    Object.assign(editor.style, { width: '320px', height: '40px', display: 'block' });

    const sentMessages: string[] = [];
    let voiceClicks = 0;
    let sendClicks = 0;

    // Empty state renders the blue Voice button reusing #composer-submit-button (no send button yet).
    const actionButton = document.createElement('button');
    actionButton.id = 'composer-submit-button';
    actionButton.type = 'button';
    actionButton.setAttribute('data-testid', 'composer-speech-button');
    actionButton.setAttribute('aria-label', '启动语音模式');
    Object.assign(actionButton.style, { width: '36px', height: '36px', display: 'inline-block' });

    actionButton.addEventListener('click', () => {
      const label = actionButton.getAttribute('aria-label') || '';
      if (label === '启动语音模式') {
        voiceClicks++;
        return;
      }
      if (actionButton.getAttribute('aria-disabled') === 'true' || actionButton.disabled) {
        return;
      }
      sendClicks++;
      sentMessages.push(editor.textContent || '');
      editor.textContent = '';
      actionButton.setAttribute('data-testid', 'composer-speech-button');
      actionButton.setAttribute('aria-label', '启动语音模式');
    });

    editor.addEventListener('paste', (event: Event) => {
      const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '';
      if (!text) return;
      event.preventDefault();
      editor.textContent = (editor.textContent || '') + text;
      // Simulate ChatGPT async React transition: voice button -> localized disabled send button -> enabled.
      setTimeout(() => {
        actionButton.removeAttribute('data-testid');
        actionButton.setAttribute('aria-label', '发送提示');
        actionButton.setAttribute('aria-disabled', 'true');
        setTimeout(() => {
          actionButton.removeAttribute('aria-disabled');
        }, 200);
      }, 250);
    });

    form.append(editor, actionButton);
    main.appendChild(form);
    document.body.appendChild(main);
    resetChatGptTurnGateForTests();

    const page: ChatGptPage = { main, editor, sendButton: actionButton, sentMessages };
    const run = await startManualRun(page, { callId: 5101, payload: 'ZH_LOCALE_RESULT_5101' });
    try {
      run.release();
      await waitFor(() => sentMessages.length > 0, 7000, 'zh-CN auto submit');
      await sleep(300);
      assert(voiceClicks === 0, `voice button was mistakenly clicked ${voiceClicks} time(s)`);
      assert(sendClicks === 1, `expected 1 localized send click, got ${sendClicks}`);
      assert(sentMessages.length === 1, `expected 1 sent message, got ${sentMessages.length}`);
      assert(sentMessages[0].includes('ZH_LOCALE_RESULT_5101'), 'sent message missing payload');
      assert(!chipIsPresent(), 'chip was not cleared after localized send');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: waits for visible Stop streaming control to clear before flushing and auto-submitting', async () => {
    window.__setMockPath('/c/streaming-tail');
    const page = mountChatGptPage();
    page.sendButton.id = 'composer-submit-button';
    let stopClicks = 0;

    // Simulate active streaming tail: shared slot shows Stop button first.
    const setStreaming = (streaming: boolean) => {
      if (streaming) {
        page.sendButton.disabled = false;
        page.sendButton.setAttribute('data-testid', 'stop-button');
        page.sendButton.setAttribute('aria-label', '停止流式传输');
      } else {
        page.sendButton.setAttribute('data-testid', 'send-button');
        page.sendButton.setAttribute('aria-label', '发送提示');
        page.sendButton.disabled = !(page.editor.textContent || '').trim();
      }
    };
    page.sendButton.addEventListener('click', () => {
      if (page.sendButton.getAttribute('data-testid') === 'stop-button') {
        stopClicks++;
      }
    });
    setStreaming(true);

    resetChatGptTurnGateForTests();
    const run = await startManualRun(page, { callId: 5201, payload: 'AFTER_STOP_CLEAR_5201' });
    try {
      const adapter = useAdapterStore.getState().getActiveAdapter()?.plugin;
      assert(adapter?.isGenerating?.() === true, 'ChatGPTAdapter.isGenerating() should report true while Stop button is visible');

      run.release();
      await waitFor(() => run.events.length > 0, 3000, 'tool completion while streaming');
      await sleep(1600);
      assert(stopClicks === 0, `Stop control was mistakenly clicked ${stopClicks} time(s)`);
      assert(page.sentMessages.length === 0, 'must not submit while ChatGPT is still streaming');

      // End streaming -> Stop control disappears and Send control takes over.
      setStreaming(false);
      assert(adapter?.isGenerating?.() === false, 'ChatGPTAdapter.isGenerating() should report false after Stop clears');

      await waitFor(() => page.sentMessages.length > 0, 7000, 'auto submit after Stop clears');
      await sleep(300);
      assert(stopClicks === 0, `Stop control should never be clicked, got ${stopClicks}`);
      assert(page.sentMessages.length === 1, `expected 1 send after stream ended, got ${page.sentMessages.length}`);
      assert(page.sentMessages[0].includes('AFTER_STOP_CLEAR_5201'), 'sent message missing payload');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: falls back cleanly when synthetic paste is ignored (unfocused ProseMirror) and still auto-submits', async () => {
    window.__setMockPath('/c/unfocused-fallback');
    document.body.innerHTML = '';
    const main = document.createElement('main');
    const form = document.createElement('form');
    const editor = document.createElement('div');
    editor.id = 'prompt-textarea';
    editor.className = 'ProseMirror';
    editor.setAttribute('contenteditable', 'true');
    editor.appendChild(document.createElement('p'));
    Object.assign(editor.style, { width: '320px', height: '40px', display: 'block' });

    const sendButton = document.createElement('button');
    sendButton.type = 'submit';
    sendButton.setAttribute('aria-label', '发送提示');
    Object.assign(sendButton.style, { width: '36px', height: '36px', display: 'inline-block' });

    const sentMessages: string[] = [];
    const syncButton = () => {
      sendButton.disabled = !(editor.textContent || '').trim();
    };
    editor.addEventListener('input', syncButton);
    // Deliberately NO paste handler on editor: simulates unfocused ProseMirror ignoring synthetic ClipboardEvent.
    sendButton.addEventListener('click', (e) => {
      e.preventDefault();
      if (sendButton.disabled) return;
      sentMessages.push(editor.textContent || '');
      editor.textContent = '';
      syncButton();
    });
    syncButton();
    form.append(editor, sendButton);
    main.appendChild(form);
    document.body.appendChild(main);

    resetChatGptTurnGateForTests();
    const page: ChatGptPage = { main, editor, sendButton, sentMessages };
    const run = await startManualRun(page, { callId: 5301, payload: 'UNFOCUSED_FALLBACK_5301' });
    try {
      run.release();
      await waitFor(() => sentMessages.length > 0, 7000, 'auto submit via fallback insertion');
      await sleep(300);
      assert(sentMessages.length === 1, `expected 1 send, got ${sentMessages.length}`);
      assert(sentMessages[0].includes('UNFOCUSED_FALLBACK_5301'), 'fallback-inserted payload missing');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: falls back to Enter submission when synthetic button.click is a no-op without double-sending', async () => {
    window.__setMockPath('/c/enter-fallback');
    document.body.innerHTML = '';
    const main = document.createElement('main');
    const form = document.createElement('form');
    const editor = document.createElement('div');
    editor.id = 'prompt-textarea';
    editor.setAttribute('contenteditable', 'true');
    Object.assign(editor.style, { width: '320px', height: '40px', display: 'block' });

    const sendButton = document.createElement('button');
    sendButton.type = 'button';
    sendButton.setAttribute('data-testid', 'send-button');
    Object.assign(sendButton.style, { width: '36px', height: '36px', display: 'inline-block' });

    const sentMessages: string[] = [];
    const syncButton = () => {
      sendButton.disabled = !(editor.textContent || '').trim();
    };
    editor.addEventListener('paste', (event: Event) => {
      const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '';
      if (!text) return;
      event.preventDefault();
      editor.textContent = (editor.textContent || '') + text;
      syncButton();
    });
    // Button click intentionally does nothing; Enter key triggers actual send.
    editor.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Enter' && (editor.textContent || '').trim()) {
        event.preventDefault();
        sentMessages.push(editor.textContent || '');
        editor.textContent = '';
        syncButton();
      }
    });
    syncButton();
    form.append(editor, sendButton);
    main.appendChild(form);
    document.body.appendChild(main);

    resetChatGptTurnGateForTests();
    const page: ChatGptPage = { main, editor, sendButton, sentMessages };
    const run = await startManualRun(page, { callId: 5401, payload: 'ENTER_FALLBACK_5401' });
    try {
      run.release();
      await waitFor(() => sentMessages.length > 0, 7000, 'auto submit via Enter fallback');
      await sleep(350);
      assert(sentMessages.length === 1, `expected exactly 1 send, got ${sentMessages.length}`);
      assert(sentMessages[0].includes('ENTER_FALLBACK_5401'), 'sent text missing payload');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: same-conversation composer remount after first-ID assignment keeps subsequent auto-submit working', async () => {
    window.__setMockPath('/');
    const page = mountChatGptPage();
    resetChatGptTurnGateForTests();
    initializeChatGptTurnGate();

    // First turn completes `/` -> `/c/settled-thread` using the initial composer.
    window.__setMockPath('/c/settled-thread');
    await sleep(250);

    // Later inside the same `/c/settled-thread` chat, React remounts `#prompt-textarea`.
    const form = page.editor.parentElement!;
    const newEditor = document.createElement('div');
    newEditor.id = 'prompt-textarea';
    newEditor.setAttribute('contenteditable', 'true');
    Object.assign(newEditor.style, { width: '320px', height: '40px', display: 'block' });
    const syncButton = () => {
      page.sendButton.disabled = !(newEditor.textContent || '').trim();
    };
    newEditor.addEventListener('input', syncButton);
    newEditor.addEventListener('paste', (event: Event) => {
      const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '';
      if (!text) return;
      event.preventDefault();
      newEditor.textContent = (newEditor.textContent || '') + text;
      syncButton();
    });
    page.editor.replaceWith(newEditor);
    page.editor = newEditor;

    // Rebind click handler to read from the remounted editor.
    const freshSend = page.sendButton.cloneNode(true) as HTMLButtonElement;
    freshSend.addEventListener('click', () => {
      if (freshSend.disabled) return;
      page.sentMessages.push(newEditor.textContent || '');
      newEditor.textContent = '';
      freshSend.disabled = true;
    });
    page.sendButton.replaceWith(freshSend);
    page.sendButton = freshSend;
    syncButton();
    await sleep(200);

    const run = await startManualRun(page, { callId: 5501, payload: 'REMOUNT_SAME_CHAT_5501' });
    try {
      run.release();
      await waitFor(() => page.sentMessages.length > 0, 7000, 'auto submit after same-chat remount');
      await sleep(300);
      assert(page.sentMessages.length === 1, `expected 1 send, got ${page.sentMessages.length}`);
      assert(page.sentMessages[0].includes('REMOUNT_SAME_CHAT_5501'), 'sent text missing payload');
      assert(form.contains(newEditor), 'remounted editor should remain connected');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: instruction chip forwards chipKey, supports empty-composer chip-send button, and intercepts localized send clicks', async () => {
    window.__setMockPath('/');
    document.body.innerHTML = '';
    const main = document.createElement('main');
    const form = document.createElement('form');
    const editor = document.createElement('div');
    editor.id = 'prompt-textarea';
    editor.setAttribute('contenteditable', 'true');
    Object.assign(editor.style, { width: '320px', height: '40px', display: 'block' });

    const actionButton = document.createElement('button');
    actionButton.type = 'button';
    actionButton.setAttribute('data-testid', 'composer-speech-button');
    actionButton.setAttribute('aria-label', '启动语音模式');
    const iconSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    actionButton.appendChild(iconSvg);
    Object.assign(actionButton.style, { width: '36px', height: '36px', display: 'inline-block' });

    const sentMessages: string[] = [];
    const syncControl = () => {
      if ((editor.textContent || '').trim()) {
        actionButton.removeAttribute('data-testid');
        actionButton.setAttribute('aria-label', '发送提示');
      } else {
        actionButton.setAttribute('data-testid', 'composer-speech-button');
        actionButton.setAttribute('aria-label', '启动语音模式');
      }
    };
    editor.addEventListener('input', syncControl);
    editor.addEventListener('paste', (event: Event) => {
      const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '';
      if (!text) return;
      event.preventDefault();
      editor.textContent = (editor.textContent || '') + text;
      syncControl();
    });
    actionButton.addEventListener('click', () => {
      if (actionButton.getAttribute('aria-label') !== '发送提示') return;
      sentMessages.push(editor.textContent || '');
      editor.textContent = '';
      syncControl();
    });

    form.append(editor, actionButton);
    main.appendChild(form);
    document.body.appendChild(main);
    resetChatGptTurnGateForTests();
    const adapter = setupChatGptAdapter();

    // 1. Insert instruction chip with chipKey on an empty composer (voice button shown).
    const ok = await adapter.insertText('[SuperAssistant Operational Instructions]\nTEST_INSTRUCTIONS_5601', {
      source: 'instructions',
      chipKey: 'studio:instructions',
    });
    assert(ok, 'instruction chip capture failed');
    assert(inputChips.hasChipKey('studio:instructions'), 'ChatGPTAdapter.insertText did not forward chipKey');
    assert(adapter.matchesNativeSendControl(actionButton) === false, 'voice button must not match native Send control');

    // Click the compact chip-send button to send directly from an empty composer.
    const chipSendBtn = document.getElementById('mcp-input-chips-host')?.shadowRoot?.querySelector<HTMLButtonElement>('.chip-send');
    assert(chipSendBtn, 'expected .chip-send quick-send button in ChatGPT chip bar');
    chipSendBtn!.click();
    await waitFor(() => sentMessages.length === 1, 5000, 'chip-send direct submit');
    assert(sentMessages[0].includes('TEST_INSTRUCTIONS_5601'), 'direct chip-send missing instructions');
    assert(!chipIsPresent(), 'chip bar should clear after chip-send');

    // 2. Capture another instruction chip, type user text, and click nested SVG inside localized Chinese send button.
    await adapter.insertText('[SuperAssistant Operational Instructions]\nTEST_INSTRUCTIONS_5602', {
      source: 'instructions',
      chipKey: 'studio:instructions',
    });
    editor.textContent = '帮我检查项目';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    assert(adapter.matchesNativeSendControl(iconSvg) === true, 'nested SVG inside localized Chinese send button must match');

    const trustedClick = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true });
    (trustedClick as any).__simTrusted = true;
    iconSvg.dispatchEvent(trustedClick);

    await waitFor(() => sentMessages.length === 2, 5000, 'localized send click with pending chip');
    assert(sentMessages[1].includes('帮我检查项目'), 'user draft missing from merged send');
    assert(sentMessages[1].includes('TEST_INSTRUCTIONS_5602'), 'pending instruction chip missing from merged send');
    assert(!chipIsPresent(), 'chip was not consumed by intercepted localized send click');
  });

  await runTest('ChatGPT: chunks large tool results so ChatGPT does not convert them into a pasted.txt attachment card', async () => {
    window.__setMockPath('/c/large-chunked-paste');
    document.body.innerHTML = '';
    const main = document.createElement('main');
    const form = document.createElement('form');
    const editor = document.createElement('div');
    editor.id = 'prompt-textarea';
    editor.className = 'ProseMirror';
    editor.setAttribute('contenteditable', 'true');
    Object.assign(editor.style, { width: '320px', height: '40px', display: 'block' });

    const sendButton = document.createElement('button');
    sendButton.type = 'button';
    sendButton.setAttribute('data-testid', 'send-button');
    sendButton.setAttribute('aria-label', '发送提示');
    Object.assign(sendButton.style, { width: '36px', height: '36px', display: 'inline-block' });

    const sentMessages: string[] = [];
    let attachmentConversions = 0;
    let pasteEvents = 0;
    const syncButton = () => {
      sendButton.disabled = !(editor.textContent || '').trim();
    };
    editor.addEventListener('paste', (event: Event) => {
      const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '';
      if (!text) return;
      event.preventDefault();
      pasteEvents++;
      // Simulate ChatGPT's single-paste length threshold that converts large pastes into `粘贴的文本 (1).txt`.
      if (text.length > 4000) {
        attachmentConversions++;
        const card = document.createElement('div');
        card.textContent = '粘贴的文本 (1).txt';
        form.prepend(card);
        sendButton.disabled = true;
        return;
      }
      editor.textContent = (editor.textContent || '') + text;
      syncButton();
    });
    sendButton.addEventListener('click', () => {
      if (sendButton.disabled) return;
      sentMessages.push(editor.textContent || '');
      editor.textContent = '';
      syncButton();
    });

    syncButton();
    form.append(editor, sendButton);
    main.appendChild(form);
    document.body.appendChild(main);
    resetChatGptTurnGateForTests();

    const lines = Array.from({ length: 160 }, (_, idx) => `LINE_${idx + 1}: ${'x'.repeat(70)}`);
    const largePayload = `START_MARKER_5701\n${lines.join('\n')}\nEND_MARKER_5701`;
    assert(largePayload.length > 12000, 'test payload should exceed ChatGPT paste threshold');

    const page: ChatGptPage = { main, editor, sendButton, sentMessages };
    const run = await startManualRun(page, { callId: 5701, payload: largePayload });
    try {
      run.release();
      await waitFor(() => sentMessages.length > 0, 8000, 'chunked large payload auto submit');
      await sleep(300);
      assert(attachmentConversions === 0, `expected 0 pasted.txt conversions, got ${attachmentConversions}`);
      assert(pasteEvents >= 6, `expected chunked paste events, got ${pasteEvents}`);
      assert(sentMessages.length === 1, `expected 1 sent message, got ${sentMessages.length}`);
      assert(sentMessages[0].includes('START_MARKER_5701'), 'sent payload missing start marker');
      assert(sentMessages[0].includes('END_MARKER_5701'), 'sent payload missing end marker');
    } finally {
      run.dispose();
    }
  });

  await runTest('ChatGPT: unlocks and sends when ChatGPT converts a paste into a 粘贴的文本 (1).txt card with empty text and disabled send button', async () => {
    window.__setMockPath('/c/pasted-txt-card');
    document.body.innerHTML = '';
    const main = document.createElement('main');
    const form = document.createElement('form');
    const editor = document.createElement('div');
    editor.id = 'prompt-textarea';
    editor.className = 'ProseMirror';
    editor.setAttribute('contenteditable', 'true');
    Object.assign(editor.style, { width: '320px', height: '40px', display: 'block' });

    const sendButton = document.createElement('button');
    sendButton.id = 'composer-submit-button';
    sendButton.type = 'button';
    sendButton.setAttribute('aria-label', '发送提示');
    Object.assign(sendButton.style, { width: '36px', height: '36px', display: 'inline-block' });

    const sentMessages: Array<{ text: string; attachments: number }> = [];
    let attachmentCard: HTMLElement | null = null;
    const syncButton = () => {
      // Simulate the broken ChatGPT state from the screenshot: attachment-only with empty
      // text keeps the Send button disabled until non-empty text is entered.
      sendButton.disabled = !(editor.textContent || '').trim();
    };

    let convertedOnce = false;
    editor.addEventListener('paste', (event: Event) => {
      const text = (event as ClipboardEvent).clipboardData?.getData('text/plain') ?? '';
      if (!text) return;
      event.preventDefault();
      if (!convertedOnce) {
        convertedOnce = true;
        // Render Tailwind-like card with NO `.file-preview` class and NO `data-testid`, just `粘贴的文本 (1).txt`.
        attachmentCard = document.createElement('div');
        const label = document.createElement('span');
        label.textContent = '粘贴的文本 (1).txt';
        attachmentCard.appendChild(label);
        form.prepend(attachmentCard);
        editor.textContent = '';
        syncButton();
        return;
      }
      editor.textContent = (editor.textContent || '') + text;
      syncButton();
    });

    sendButton.addEventListener('click', () => {
      if (sendButton.disabled) return;
      sentMessages.push({
        text: editor.textContent || '',
        attachments: attachmentCard && attachmentCard.isConnected ? 1 : 0,
      });
      editor.textContent = '';
      attachmentCard?.remove();
      attachmentCard = null;
      syncButton();
    });

    syncButton();
    form.append(editor, sendButton);
    main.appendChild(form);
    document.body.appendChild(main);
    resetChatGptTurnGateForTests();

    const page: ChatGptPage = { main, editor, sendButton, sentMessages: [] };
    const run = await startManualRun(page, { callId: 5801, payload: 'CONVERTED_ATTACHMENT_5801' });
    try {
      run.release();
      await waitFor(() => sentMessages.length > 0, 9000, 'attachment card unlock and auto submit');
      await sleep(300);
      assert(sentMessages.length === 1, `expected 1 sent message, got ${sentMessages.length}`);
      assert(sentMessages[0].attachments === 1, 'attachment card was not included in submission');
      assert(sentMessages[0].text.trim().length > 0, 'companion text should have unlocked the disabled send button');
      assert(!chipIsPresent(), 'companion text must not create a new pending chip');
    } finally {
      run.dispose();
    }
  });

  await runTest('non-ChatGPT host keeps its existing automation and drop-on-route-change behavior', async () => {
    window.__setMockHost('claude.ai');

    window.__setMockPath('/chat/stable');
    const stablePage = mountChatGptPage();
    resetChatGptTurnGateForTests();
    const stableRun = await startManualRun(stablePage, { callId: 4701, payload: 'GENERIC_STABLE_4701' });
    try {
      stableRun.release();
      await waitFor(() => stablePage.sentMessages.length > 0, 6000, 'generic host auto submit');
      await sleep(300);
      assert(stableRun.events.length === 1, `expected 1 delivery event, got ${stableRun.events.length}`);
      assert(stablePage.sentMessages.length === 1, `expected 1 send, got ${stablePage.sentMessages.length}`);
      assert(stablePage.sentMessages[0].includes('GENERIC_STABLE_4701'), 'generic host sent text missing the result');
    } finally {
      stableRun.dispose();
    }

    inputChips.teardown();
    automationService.cleanup();
    window.__setMockPath('/chat/start');
    const movedPage = mountChatGptPage();
    resetChatGptTurnGateForTests();
    const movedRun = await startManualRun(movedPage, { callId: 4702, payload: 'GENERIC_MOVED_4702' });
    try {
      window.history.pushState({}, '', '/chat/other');
      movedRun.release();
      await sleep(2500);
      assert(movedRun.events.length === 0, `generic host must drop on route change, got ${movedRun.events.length}`);
      assert(movedPage.sentMessages.length === 0, `generic host sent ${movedPage.sentMessages.length} time(s) after route change`);
    } finally {
      movedRun.dispose();
    }
  });

  window.__testResults = results;
  window.__testsDone = true;
}

void main();
