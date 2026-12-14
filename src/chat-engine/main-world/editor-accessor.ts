// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Main-world editor accessor (CodeMirror / Qwen Monaco) and file drag-drop bridge.
 *
 * In Electron, the main process executes `CODEMIRROR_ACCESSOR_SOURCE` in the page's
 * Main World on `dom-ready` (no extension URL or CSP-blocked inline <script> needed).
 * The drag-drop listener can also be installed directly in the current window context.
 */

export const CODEMIRROR_ACCESSOR_SOURCE = `(function () {
  'use strict';
  if (window.CodeMirrorAccessorExecuted) return;
  window.CodeMirrorAccessorExecuted = true;

  const ATTRIBUTE_PREFIX = 'cm-editor-data-attribute';
  const monitoredEditors = new WeakSet();
  const editorData = new WeakMap();
  const eventListeners = new WeakMap();
  const hiddenEditors = new WeakSet();
  const processedMonacoBlocks = new WeakSet();
  let observer = null;

  function generateUniqueId() {
    return Math.random().toString(36).slice(2, 11) + Date.now().toString(36);
  }

  function detectFunctionCallPattern(content) {
    if (!content || typeof content !== 'string') return false;
    const cleaned = content.replace(/^(json|javascript|js|typescript|ts|python|py|bash|sh)(\\s*copy(\\s+code)?)?\\s*/i, '');
    const hasXML =
      cleaned.includes('<function_calls>') ||
      cleaned.includes('<invoke ') ||
      /<[a-zA-Z_][a-zA-Z0-9_-]*\\s*[^>]*>/.test(cleaned);
    const hasJSON =
      (cleaned.includes('"type"') &&
        (cleaned.includes('function_call_start') ||
          cleaned.includes('function_call') ||
          cleaned.includes('parameter'))) ||
      /\\{\\s*"type"\\s*:\\s*"function_call/i.test(cleaned);
    return hasXML || hasJSON;
  }

  function extractMonacoContent(monacoEditor) {
    try {
      const viewLines = monacoEditor.querySelectorAll('.view-lines .view-line');
      if (viewLines.length === 0) return null;
      const lines = [];
      viewLines.forEach((line) => {
        let lineText = '';
        const spans = line.querySelectorAll('span span');
        if (spans.length > 0) {
          spans.forEach((s) => { lineText += s.textContent || ''; });
        } else {
          lineText = line.textContent || '';
        }
        lines.push(lineText.replace(/\\u00a0/g, ' '));
      });
      return lines.join('\\n');
    } catch {
      return null;
    }
  }

  function getQwenCodeBlockLanguage(qwenBlock) {
    const header = qwenBlock.querySelector('.qwen-markdown-code-header > div:first-child');
    if (header) return header.textContent?.trim().toLowerCase() || '';
    const body = qwenBlock.querySelector('.qwen-markdown-code-body');
    if (body) {
      const lang = body.className.split(' ').find((c) => c !== 'qwen-markdown-code-body');
      if (lang) return lang.toLowerCase();
    }
    return '';
  }

  function processQwenMonacoBlock(qwenBlock) {
    if (processedMonacoBlocks.has(qwenBlock)) {
      const existingPre = qwenBlock.parentNode?.querySelector('pre.qwen-monaco-extracted');
      if (existingPre) {
        const monacoEditor = qwenBlock.querySelector('.monaco-editor');
        if (monacoEditor) {
          const content = extractMonacoContent(monacoEditor);
          if (content && content !== existingPre.textContent) {
            existingPre.textContent = content;
          }
        }
      }
      return;
    }
    const monacoEditor = qwenBlock.querySelector('.monaco-editor');
    if (!monacoEditor) return;
    const content = extractMonacoContent(monacoEditor);
    if (!content || !detectFunctionCallPattern(content)) return;
    const language = getQwenCodeBlockLanguage(qwenBlock);
    const uniqueId = generateUniqueId();
    processedMonacoBlocks.add(qwenBlock);
    qwenBlock.style.cssText = 'display: none !important; visibility: hidden !important;';
    qwenBlock.setAttribute('data-monaco-hidden-function-call', 'true');
    const preElement = document.createElement('pre');
    preElement.className = 'qwen-monaco-extracted';
    preElement.id = 'monaco-hidden-pre-' + uniqueId;
    preElement.style.cssText = 'display: none !important; visibility: hidden !important; position: absolute !important; left: -9999px !important;';
    preElement.setAttribute('data-monaco-source', uniqueId);
    preElement.setAttribute('data-language', language);
    preElement.setAttribute('data-cm-has-function-call', 'true');
    preElement.textContent = content;
    qwenBlock.parentNode?.insertBefore(preElement, qwenBlock.nextSibling);
  }

  function scanForQwenMonacoBlocks() {
    try {
      document.querySelectorAll('pre.qwen-markdown-code').forEach(processQwenMonacoBlock);
    } catch {}
  }

  function hideEditor(cmEditor) {
    if (hiddenEditors.has(cmEditor)) return;
    hiddenEditors.add(cmEditor);
    cmEditor.style.cssText += 'display: none !important; visibility: hidden !important;';
    cmEditor.setAttribute('data-cm-hidden-function-call', 'true');
    const parent = cmEditor.closest('div, section, article');
    if (parent && !parent.querySelector('.cm-editor:not([data-cm-hidden-function-call])')) {
      parent.style.cssText += 'display: none !important; visibility: hidden !important;';
      parent.setAttribute('data-cm-hidden-function-call-parent', 'true');
    }
  }

  function showEditor(cmEditor) {
    if (!hiddenEditors.has(cmEditor)) return;
    hiddenEditors.delete(cmEditor);
    cmEditor.style.display = '';
    cmEditor.style.visibility = '';
    cmEditor.removeAttribute('data-cm-hidden-function-call');
    const parent = cmEditor.closest('[data-cm-hidden-function-call-parent]');
    if (parent) {
      parent.style.display = '';
      parent.style.visibility = '';
      parent.removeAttribute('data-cm-hidden-function-call-parent');
    }
  }

  function extractContentFromEditor(cmEditor) {
    try {
      const cmContent = cmEditor.querySelector('.cm-content');
      if (!cmContent) return null;
      if (cmContent.cmView?.view?.viewState?.state?.doc) {
        return cmContent.cmView.view.viewState.state.doc.toString();
      }
      const fallbacks = [
        () => cmContent.cmView?.state?.doc?.toString(),
        () => cmEditor.cmView?.view?.viewState?.state?.doc?.toString(),
        () => cmEditor.cmView?.state?.doc?.toString(),
      ];
      for (const fn of fallbacks) {
        try {
          const r = fn();
          if (r && typeof r === 'string') return r;
        } catch {}
      }
      return null;
    } catch {
      return null;
    }
  }

  function updateHiddenPreElement(cmEditor, uniqueId, content) {
    const preId = 'cm-hidden-pre-' + uniqueId;
    let preElement = document.getElementById(preId) || document.querySelector('pre[data-cm-source="' + uniqueId + '"]');
    if (!preElement) {
      preElement = document.createElement('pre');
      preElement.id = preId;
      preElement.style.cssText = 'display: none !important; visibility: hidden !important; position: absolute !important; left: -9999px !important;';
      preElement.setAttribute('data-cm-source', uniqueId);
      cmEditor.parentNode?.insertBefore(preElement, cmEditor.nextSibling);
    }
    preElement.textContent = content;
  }

  function updateEditorDataImmediately(cmEditor) {
    const content = extractContentFromEditor(cmEditor);
    if (content === null) return;
    const storedData = editorData.get(cmEditor);
    if (storedData && storedData.content === content) return;
    const uniqueId = storedData?.id || generateUniqueId();
    editorData.set(cmEditor, { id: uniqueId, content });
    const hasFunctionCall = detectFunctionCallPattern(content);
    if (hasFunctionCall) hideEditor(cmEditor);
    else if (hiddenEditors.has(cmEditor)) showEditor(cmEditor);
    cmEditor.setAttribute(ATTRIBUTE_PREFIX + uniqueId, content);
    cmEditor.setAttribute('data-cm-monitored', uniqueId);
    if (hasFunctionCall) cmEditor.setAttribute('data-cm-has-function-call', 'true');
    else cmEditor.removeAttribute('data-cm-has-function-call');
    updateHiddenPreElement(cmEditor, uniqueId, content);
  }

  function setupEditorEventListeners(cmEditor) {
    if (eventListeners.has(cmEditor)) return;
    const listeners = [];
    const bind = (el, ev) => {
      const fn = () => requestAnimationFrame(() => updateEditorDataImmediately(cmEditor));
      el.addEventListener(ev, fn, { passive: true });
      listeners.push({ element: el, event: ev, listener: fn });
    };
    ['input', 'keyup', 'paste', 'cut'].forEach((ev) => bind(cmEditor, ev));
    const cmContent = cmEditor.querySelector('.cm-content');
    if (cmContent) bind(cmContent, 'input');
    eventListeners.set(cmEditor, listeners);
  }

  function processEditor(cmEditor) {
    if (monitoredEditors.has(cmEditor)) {
      updateEditorDataImmediately(cmEditor);
      return;
    }
    monitoredEditors.add(cmEditor);
    setupEditorEventListeners(cmEditor);
    updateEditorDataImmediately(cmEditor);
  }

  function scanForEditors() {
    try {
      document.querySelectorAll('.cm-editor').forEach(processEditor);
      scanForQwenMonacoBlocks();
    } catch {}
  }

  function startMonitoring() {
    scanForEditors();
    if (observer || !document.body) return;
    observer = new MutationObserver((mutations) => {
      let shouldScan = false;
      for (const m of mutations) {
        if (m.type === 'childList') {
          for (const node of m.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              if (
                node.classList?.contains('cm-editor') ||
                node.querySelector?.('.cm-editor') ||
                node.classList?.contains('qwen-markdown-code') ||
                node.querySelector?.('.qwen-markdown-code') ||
                node.classList?.contains('monaco-editor') ||
                node.querySelector?.('.monaco-editor')
              ) {
                shouldScan = true;
                break;
              }
            }
          }
        } else if (m.type === 'characterData') {
          const cmEditor = m.target.parentElement?.closest?.('.cm-editor');
          if (cmEditor && monitoredEditors.has(cmEditor)) updateEditorDataImmediately(cmEditor);
        }
        if (shouldScan) break;
      }
      if (shouldScan) requestAnimationFrame(scanForEditors);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function stopMonitoring() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    document.querySelectorAll('pre[id^="cm-hidden-pre-"], pre[id^="monaco-hidden-pre-"]').forEach((p) => p.remove());
  }

  window.addEventListener('beforeunload', stopMonitoring);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startMonitoring);
  } else {
    startMonitoring();
  }

  window.CodeMirrorAccessor = {
    getEditorData: (el) => editorData.get(el)?.content ?? null,
    getAllMonitoredEditors: () => Array.from(document.querySelectorAll('.cm-editor[data-cm-monitored]')),
    getHiddenPreElements: () => Array.from(document.querySelectorAll('pre[id^="cm-hidden-pre-"]')),
    getPreElementByEditorId: (id) => document.getElementById('cm-hidden-pre-' + id),
    getHiddenEditors: () => Array.from(document.querySelectorAll('.cm-editor[data-cm-hidden-function-call], pre[data-monaco-hidden-function-call]')),
    getFunctionCallEditors: () => Array.from(document.querySelectorAll('.cm-editor[data-cm-has-function-call], pre[data-cm-has-function-call]')),
    getMonacoPreElements: () => Array.from(document.querySelectorAll('pre.qwen-monaco-extracted')),
    hideEditor,
    showEditor,
    detectFunctionCall: detectFunctionCallPattern,
    forceUpdate: scanForEditors,
    forceUpdateEditor: updateEditorDataImmediately,
    forceUpdateQwenMonaco: scanForQwenMonacoBlocks,
    stop: stopMonitoring,
    start: startMonitoring,
  };
})();`;

let dragDropListenerInstalled = false;

/**
 * Installs a local window message listener that turns `MCP_DROP_FILE` messages into
 * synthetic dragenter/dragover/drop events on the host page's drop zone.
 * Works directly inside Electron preload / isolated world without chrome.runtime.getURL.
 */
export function ensureDragDropListenerInstalled(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  if (dragDropListenerInstalled || (window as unknown as { __mcpDragListener?: boolean }).__mcpDragListener) {
    return true;
  }

  dragDropListenerInstalled = true;
  (window as unknown as { __mcpDragListener?: boolean }).__mcpDragListener = true;

  window.addEventListener('message', async (event: MessageEvent) => {
    if (event.source !== window || !event.data || event.data.type !== 'MCP_DROP_FILE') return;
    if (!event.data.fileData) return;

    try {
      const fileName = String(event.data.fileName || 'attachment.txt');
      const fileType = String(event.data.fileType || 'text/plain');
      const lastModified = Number(event.data.lastModified || Date.now());
      const blob = await fetch(String(event.data.fileData)).then(res => res.blob());
      const file = new File([blob], fileName, { type: fileType, lastModified });

      const dropZone =
        document.querySelector('div[xapfileselectordropzone]') ||
        document.querySelector('.text-input-field') ||
        document.querySelector('.input-area') ||
        document.querySelector('.ql-editor') ||
        document.querySelector('form');

      if (!dropZone) return;

      const dataTransfer = {
        files: [file],
        types: ['Files'],
        items: [
          {
            kind: 'file',
            type: file.type,
            getAsFile: () => file,
          },
        ],
        getData: () => '',
        setData: () => {},
        clearData: () => {},
        dropEffect: 'copy',
        effectAllowed: 'copyMove',
      };

      const dragEnterEvent = new Event('dragenter', { bubbles: true, cancelable: true });
      const dragOverEvent = new Event('dragover', { bubbles: true, cancelable: true });
      const dropEvent = new Event('drop', { bubbles: true, cancelable: true });

      for (const dragEvent of [dragEnterEvent, dragOverEvent, dropEvent]) {
        Object.defineProperty(dragEvent, 'dataTransfer', {
          value: dataTransfer,
          writable: false,
        });
      }

      dropZone.dispatchEvent(dragEnterEvent);
      dropZone.dispatchEvent(dragOverEvent);
      dropZone.dispatchEvent(dropEvent);
    } catch {
      // Ignore synthetic drop errors on detached DOM nodes
    }
  });

  return true;
}
