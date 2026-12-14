// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Shared, locale-agnostic ChatGPT composer control detection helpers.
 *
 * Scopes Send / Stop / Voice / Dictation recognition strictly to the active composer
 * container so multilingual ChatGPT UIs (e.g. zh-CN "发送提示" / "启动语音模式" / "停止流式传输")
 * and shared button slots (such as `#composer-submit-button`) never mis-click or fail to send.
 */

export const DEFAULT_CHATGPT_CHAT_INPUT_SELECTOR =
  '#prompt-textarea, .ProseMirror[contenteditable="true"], div[contenteditable="true"][data-id*="prompt"], textarea#mobile-composer-prompt';

const EXTENSION_UI_SELECTOR =
  '.function-block, #mcp-input-chips-host, #mcp-input-chips-overlay, #mcp-popover-container, .mcp-sidebar';

const NON_COMPOSER_CHROME_SELECTOR = [
  'nav',
  'aside',
  'header',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  'dialog',
].join(', ');

const MESSAGE_TURN_SELECTOR =
  '[data-message-author-role], [data-content-search-unit-key], article[data-testid^="conversation-turn"]';

const COMPOSER_CONTAINER_SELECTOR =
  'form, .composer-parent, [data-composer-body], [data-testid="composer-text-input"]';

const STOP_TESTID_RE = /(?:^|[-_])(?:stop|abort|cancel-stream)(?:[-_]|$)/i;

const STOP_LABEL_RE =
  /(?:^|[\s_-])(?:stop(?:\s+(?:generating|streaming|response|responding))?|pause|arr[eê]ter|stopper|stoppen|anhalten|detener|parar|interrompi|ferma)(?:[\s_-]|$)|停止|中止|暂停|暫停|一時停止|중지|멈춤|остановить/i;

const NON_SEND_TESTID_RE =
  /(?:^|[-_])(?:speech|voice|dictat(?:e|ion)?|mic(?:rophone)?|audio|realtime|plus|upload|attach(?:ment)?|file|photo|image|think(?:ing)?|reason(?:ing)?|search|research|canvas|study|tool|tools|menu|more|model|setting|settings|close|cancel|remove|delete|edit|copy|share|retry|regenerate)(?:[-_]|$)/i;

const NON_SEND_LABEL_RE =
  /(?:^|[\s_-])(?:voice|speech|dictate|dictation|microphone|mic|audio|talk|live\s*voice|attach|attachment|upload|add\s*files?|add\s*photos?|think|thinking|reason|reasoning|web\s*search|search|deep\s*research|canvas|study|tools?|more|menu|model|settings|cancel|close|remove|delete|edit|copy|share|retry|regenerate|feedback)(?:[\s_-]|$)|语音|語音|听写|聽寫|麦克风|麥克風|录音|錄音|通话|通話|添加文件|添加照片|上传|上傳|附件|思考|推理|搜索|深度研究|画布|畫布|工具|更多|菜单|選單|模型|设置|設定|取消|关闭|關閉|移除|删除|刪除|编辑|編輯|复制|複製|分享|重新生成|反馈|反饋|マイク|音声|添付|アップロード|ファイルを追加|ツール|メニュー|마이크|음성|첨부|업로드|파일\s*추가|도구|메뉴/i;

const SEND_TESTID_RE = /^(?:send[-_]?button|composer[-_]?send[-_]?button|submit[-_]?button|send|submit)$/i;

const SEND_LABEL_RE = new RegExp(
  [
    // English
    '^(?:send|submit)(?:\\s+(?:prompt|message|reply|query|text))?$',
    // Chinese (Simplified & Traditional)
    '^(?:发送|發送|传送|傳送|送出)(?:提示|消息|訊息|内容|內容|指令)?$',
    '^提交(?:提示|消息|訊息)?$',
    // Japanese
    '^(?:(?:メッセージ|プロンプト)を)?送信(?:する)?$',
    // Korean
    '^(?:(?:메시지|프롬프트)\\s*)?(?:보내기|전송)$',
    // French
    "^(?:envoyer|soumettre)(?:\\s+(?:(?:un|une|le|la|l')\\s*)?(?:message|prompt|requ[eê]te))?$",
    // German
    '^(?:(?:nachricht|prompt|eingabe|anfrage)\\s+)?(?:senden|absenden|abschicken)$',
    '^(?:senden|absenden|abschicken)(?:\\s+(?:der\\s+)?(?:nachricht|eingabe|anfrage))?$',
    // Spanish & Portuguese
    '^(?:enviar)(?:\\s+(?:(?:un|una|uma|el|la|o|a)\\s*)?(?:mensaje|mensagem|petici[oó]n|comando|prompt|consulta))?$',
    // Italian
    '^(?:invia)(?:\\s+(?:(?:un|il)\\s*)?(?:messaggio|prompt))?$',
    // Russian
    '^(?:отправить)(?:\\s+(?:сообщение|запрос))?$',
  ].join('|'),
  'i',
);

export interface ChatGptComposerContext {
  input: HTMLElement;
  root: Element;
}

export function isChatGptElementVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.hidden) return false;
  if (element.closest('[hidden]')) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }
  }
  return true;
}

export function isChatGptControlDisabled(button: HTMLButtonElement): boolean {
  const dataDisabled = button.getAttribute('data-disabled');
  return (
    button.disabled ||
    button.getAttribute('disabled') !== null ||
    button.getAttribute('aria-disabled') === 'true' ||
    (dataDisabled !== null && dataDisabled !== 'false') ||
    button.classList.contains('disabled')
  );
}

function getControlTestId(control: Element): string {
  return (control.getAttribute('data-testid') ?? control.getAttribute('data-test-id') ?? '').trim();
}

function getControlLabels(control: Element): string[] {
  return [
    (control.getAttribute('aria-label') ?? '').trim(),
    (control.getAttribute('title') ?? '').trim(),
    (control.textContent ?? '').replace(/\s+/g, ' ').trim(),
  ].filter(Boolean);
}

export function findChatGptChatInputElement(
  chatInputSelector: string = DEFAULT_CHATGPT_CHAT_INPUT_SELECTOR,
): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const selectors = chatInputSelector
    .split(',')
    .map(sel => sel.trim())
    .filter(Boolean);

  const isEligible = (el: HTMLElement): boolean =>
    !el.closest(EXTENSION_UI_SELECTOR) && !el.closest(NON_COMPOSER_CHROME_SELECTOR);

  let firstConnected: HTMLElement | null = null;
  for (const selector of selectors) {
    let matches: NodeListOf<HTMLElement>;
    try {
      matches = document.querySelectorAll<HTMLElement>(selector);
    } catch {
      continue;
    }
    for (const element of Array.from(matches)) {
      if (!isEligible(element)) continue;
      if (!firstConnected && element.isConnected) firstConnected = element;
      if (isChatGptElementVisible(element)) return element;
    }
  }

  return firstConnected;
}

/**
 * Resolve the nearest composer container wrapping the editor without leaking into
 * page chrome or transcript message turns.
 */
export function resolveChatGptComposerRoot(input: HTMLElement): Element {
  const form = input.closest('form');
  if (
    form &&
    form !== document.body &&
    form !== document.documentElement &&
    !form.closest(NON_COMPOSER_CHROME_SELECTOR)
  ) {
    if (form.querySelector('button') || !form.parentElement) {
      return form;
    }
  }

  let firstKnown: Element | null = form;
  let node: Element | null = input.parentElement;
  for (
    let depth = 0;
    node && depth < 8 && node !== document.body && node !== document.documentElement;
    depth++, node = node.parentElement
  ) {
    if (node.matches(NON_COMPOSER_CHROME_SELECTOR) || node.matches('main, [role="main"]')) break;
    if (node.querySelector(MESSAGE_TURN_SELECTOR)) break;
    if (!node.matches(COMPOSER_CONTAINER_SELECTOR)) continue;
    if (!firstKnown) firstKnown = node;
    if (node.querySelector('button')) return node;
  }

  if (firstKnown) return firstKnown;
  if (
    input.parentElement &&
    input.parentElement !== document.body &&
    input.parentElement !== document.documentElement &&
    !input.parentElement.matches(NON_COMPOSER_CHROME_SELECTOR)
  ) {
    return input.parentElement;
  }
  return input;
}

export function resolveActiveChatGptComposer(
  chatInputSelector: string = DEFAULT_CHATGPT_CHAT_INPUT_SELECTOR,
): ChatGptComposerContext | null {
  const input = findChatGptChatInputElement(chatInputSelector);
  if (!input) return null;
  return {
    input,
    root: resolveChatGptComposerRoot(input),
  };
}

export function isChatGptStopControl(control: Element): boolean {
  if (!(control instanceof HTMLButtonElement)) return false;
  if (control.closest(EXTENSION_UI_SELECTOR) || control.closest(NON_COMPOSER_CHROME_SELECTOR)) {
    return false;
  }
  const testId = getControlTestId(control);
  if (testId && STOP_TESTID_RE.test(testId)) return true;

  for (const label of getControlLabels(control)) {
    if (STOP_LABEL_RE.test(label)) return true;
  }
  return false;
}

export function isChatGptNonSendControl(control: Element): boolean {
  if (isChatGptStopControl(control)) return true;
  const testId = getControlTestId(control);
  if (testId && NON_SEND_TESTID_RE.test(testId)) return true;

  for (const label of getControlLabels(control)) {
    if (NON_SEND_LABEL_RE.test(label)) return true;
  }
  return false;
}

/**
 * Classifies whether a button inside a ChatGPT composer is the Send action.
 * Returns a priority score (>0 means Send control; higher score = stronger match).
 */
function scoreChatGptSendControl(control: Element, extraSelector?: string): number {
  if (!(control instanceof HTMLButtonElement)) return 0;
  if (control.closest(EXTENSION_UI_SELECTOR) || control.closest(NON_COMPOSER_CHROME_SELECTOR)) {
    return 0;
  }
  if (isChatGptNonSendControl(control)) return 0;

  const testId = getControlTestId(control);
  if (testId && SEND_TESTID_RE.test(testId)) return 4;

  if (control.id === 'composer-submit-button') return 4;

  const labels = getControlLabels(control);
  if (labels.some(label => SEND_LABEL_RE.test(label))) return 3;

  if (extraSelector) {
    try {
      if (control.matches(extraSelector)) return 2;
    } catch {
      // Ignore malformed custom selectors
    }
  }

  // Only treat an explicit `type="submit"` attribute as a fallback send button
  // (HTML buttons without a `type` attribute default to `.type === 'submit'`).
  if (control.getAttribute('type')?.toLowerCase() === 'submit') return 1;

  return 0;
}

export function looksLikeChatGptSendControl(
  control: Element,
  options?: { extraSelector?: string; insideComposer?: boolean; composerRoot?: Element | null },
): boolean {
  if (!(control instanceof HTMLButtonElement)) return false;
  if (options?.composerRoot) {
    if (!options.composerRoot.contains(control)) return false;
  } else if (!options?.insideComposer) {
    const composer = resolveActiveChatGptComposer();
    if (!composer || !composer.root.contains(control)) return false;
  }
  return scoreChatGptSendControl(control, options?.extraSelector) > 0;
}

export function findVisibleChatGptStopControl(root: ParentNode): HTMLButtonElement | null {
  for (const button of Array.from(root.querySelectorAll<HTMLButtonElement>('button'))) {
    if (!isChatGptElementVisible(button)) continue;
    if (isChatGptStopControl(button)) return button;
  }
  return null;
}

export function findUsableChatGptSendControl(
  root: ParentNode,
  extraSelector?: string,
): HTMLButtonElement | null {
  let best: HTMLButtonElement | null = null;
  let bestScore = 0;

  for (const button of Array.from(root.querySelectorAll<HTMLButtonElement>('button'))) {
    const score = scoreChatGptSendControl(button, extraSelector);
    if (score <= 0) continue;
    if (isChatGptControlDisabled(button)) continue;
    if (!isChatGptElementVisible(button)) continue;
    if (score > bestScore) {
      best = button;
      bestScore = score;
    }
  }

  return best;
}

export function hasAnyChatGptSendControl(root: ParentNode, extraSelector?: string): boolean {
  for (const button of Array.from(root.querySelectorAll<HTMLButtonElement>('button'))) {
    if (scoreChatGptSendControl(button, extraSelector) > 0 && isChatGptElementVisible(button)) {
      return true;
    }
  }
  return false;
}

/** Find a visible Send control inside the composer even while it is currently disabled (e.g. uploading attachment or empty draft). */
export function findVisibleChatGptDisabledSendControl(
  root: ParentNode,
  extraSelector?: string,
): HTMLButtonElement | null {
  let best: HTMLButtonElement | null = null;
  let bestScore = 0;

  for (const button of Array.from(root.querySelectorAll<HTMLButtonElement>('button'))) {
    const score = scoreChatGptSendControl(button, extraSelector);
    if (score <= 0) continue;
    if (!isChatGptControlDisabled(button)) continue;
    if (!isChatGptElementVisible(button)) continue;
    if (score > bestScore) {
      best = button;
      bestScore = score;
    }
  }

  return best;
}

const PASTED_FILE_CARD_TEXT_RE =
  /^(?:粘贴的文本|貼上的文字|pasted(?:\s+text)?)(?:\s*\(\d+\))?\.txt$/i;

const REMOVE_ATTACHMENT_LABEL_RE =
  /(?:remove|delete)\s+(?:file|attachment|image|photo|pasted)|移除|删除|刪除/i;

/**
 * Count attachment/pasted-text cards currently inside the ChatGPT composer while
 * excluding the editable prose input itself and extension-injected chip UI.
 */
export function countChatGptComposerAttachments(
  root: Element,
  composerInput: HTMLElement,
  filePreviewSelector: string,
): number {
  const seen = new Set<Element>();
  const isExternalComposerNode = (el: Element): boolean =>
    !composerInput.contains(el) &&
    !el.contains(composerInput) &&
    !el.closest(EXTENSION_UI_SELECTOR);

  if (filePreviewSelector) {
    try {
      for (const el of Array.from(root.querySelectorAll(filePreviewSelector))) {
        if (isExternalComposerNode(el)) seen.add(el);
      }
    } catch {
      // Ignore malformed custom selectors
    }
  }

  // Modern ChatGPT converts long pastes into Tailwind-styled cards showing
  // `粘贴的文本 (1).txt` / `pasted.txt` without legacy `.file-preview` classes.
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('div, span, p, a, button'))) {
    if (!isExternalComposerNode(el)) continue;
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 80) continue;
    if (PASTED_FILE_CARD_TEXT_RE.test(text)) {
      // Count only leaf-most label elements so wrapper divs aren't double-counted.
      const hasMatchingChild = Array.from(el.children).some(child =>
        PASTED_FILE_CARD_TEXT_RE.test((child.textContent ?? '').replace(/\s+/g, ' ').trim()),
      );
      if (!hasMatchingChild) {
        seen.add(el);
      }
    }
  }

  // Also detect attachment cards via their localized "Remove file" / "移除文件" button
  // when neither legacy classes nor `pasted.txt` label matched (e.g. arbitrary uploaded files).
  if (seen.size === 0) {
    for (const btn of Array.from(root.querySelectorAll<HTMLButtonElement>('button'))) {
      if (!isExternalComposerNode(btn)) continue;
      const aria = (btn.getAttribute('aria-label') ?? '').trim();
      const title = (btn.getAttribute('title') ?? '').trim();
      if (REMOVE_ATTACHMENT_LABEL_RE.test(aria) || REMOVE_ATTACHMENT_LABEL_RE.test(title)) {
        seen.add(btn);
      }
    }
  }

  return seen.size;
}
