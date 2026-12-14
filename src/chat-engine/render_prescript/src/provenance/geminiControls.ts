// Copyright (c) 2026 andrewngcanton-gif
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Shared, locale-agnostic Gemini composer control detection and editable draft helpers.
 * Used by both GeminiAdapter and geminiTurnGate so send/stop/non-send recognition stays
 * consistent across locales, icon-only Angular Material controls, and Quill <p> layouts.
 */

export const GEMINI_COMPOSER_ROOT_SELECTOR =
  '.input-area-container, .chat-input-container, .input-area, .text-input-field, input-area-v2, input-container, form';

export const DEFAULT_GEMINI_CHAT_INPUT_SELECTOR =
  'div.ql-editor.textarea.new-input-ui p, .ql-editor p, div[contenteditable="true"]';

const GEMINI_EDITOR_SELECTOR = '.ql-editor, [contenteditable="true"], textarea';

const EXTENSION_UI_SELECTOR =
  '.function-block, #mcp-input-chips-host, #mcp-popover-container, .mcp-sidebar';

const NON_COMPOSER_CHROME_SELECTOR = [
  'model-response',
  'user-query',
  'nav',
  'aside',
  'header',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  'dialog',
  'mat-dialog-container',
  '.cdk-overlay-container',
].join(', ');

const NON_COMPOSER_BOUNDARY_SELECTOR =
  'main, [role="main"], .chat-web, .main-content, .conversation-container';

export interface GeminiComposerContext {
  input: HTMLElement;
  /** Nearest composer wrapper; send/stop controls are only ever searched inside this node. */
  root: Element;
}

const MIC_CONTAINER_SELECTOR =
  'speech-dictation-mic-button, .mic-button-container, [data-test-id*="mic" i], [data-testid*="mic" i]';

const ICON_ELEMENT_SELECTOR = [
  'mat-icon',
  '.mat-icon',
  '.material-icons',
  '.material-symbols-outlined',
  '.material-symbols-rounded',
  '.google-symbols',
  '[fonticon]',
  '[data-mat-icon-name]',
  '[svgicon]',
].join(', ');

const ICON_TOKEN_RE = /^[a-z0-9_ -]{1,40}$/i;

const SEND_ICON_NAMES = new Set([
  'send',
  'arrow_upward',
  'arrow_upward_alt',
  'north',
  'paper_plane',
]);

const STOP_ICON_NAMES = new Set([
  'stop',
  'stop_circle',
  'pause',
  'pause_circle',
  'pause_circle_filled',
  'pause_circle_outline',
  'square',
  'crop_square',
]);

const NON_SEND_ICON_NAMES = new Set([
  ...STOP_ICON_NAMES,
  // Voice / mic / Gemini Live
  'mic',
  'mic_none',
  'mic_off',
  'keyboard_voice',
  'settings_voice',
  'graphic_eq',
  'record_voice_over',
  'voice_chat',
  'hearing',
  'volume_up',
  // Attach / upload / add / media
  'add',
  'add_circle',
  'add_circle_outline',
  'add_photo_alternate',
  'attach_file',
  'attachment',
  'upload',
  'upload_file',
  'cloud_upload',
  'image',
  'photo_camera',
  'folder',
  'drive_file_move',
  // Tools / menus / settings / misc actions
  'tune',
  'build',
  'construction',
  'extension',
  'handyman',
  'apps',
  'widgets',
  'page_info',
  'more_vert',
  'more_horiz',
  'menu',
  'expand_more',
  'expand_less',
  'keyboard_arrow_down',
  'keyboard_arrow_up',
  'arrow_drop_down',
  'settings',
  'close',
  'cancel',
  'delete',
  'edit',
  'content_copy',
  'refresh',
  'replay',
  'thumb_up',
  'thumb_down',
  'flag',
  'share',
  'help',
  'info',
  'search',
  'code',
]);

export const STOP_CONTROL_RE =
  /(?:^|[\s_-])(?:stop|pause|arr[eê]ter|stopper|interrompre|mettre\s+en\s+pause|stoppen|anhalten|pausieren|detener|parar|pausar|interrompi|ferma|pausa)(?:[\s_-]|$)|停止|中止|暫停|暂停|一時停止|중지|멈춤|일시\s*중지|остановить|прервать|пауза/i;

const NON_SEND_CONTROL_RE =
  /(?:^|[\s_-])(?:stop|pause|microphone|micro|mic|voice|audio|dictation|dict[eé]e|voix|mikrofon|sprache|micr[oó]fono|voz|attach|attachment|upload|add\s*files?|joindre|importer|ajouter\s+des\s+fichiers|anh[aä]ngen|hochladen|dateien\s+hinzuf[uü]gen|adjuntar|subir|a[nñ]adir\s+archivos|tools?|outils?|werkzeuge|herramientas|model|settings|param[eè]tres|einstellungen|ajustes|menu|more|feedback|commentaires|comentarios)(?:[\s_-]|$)|反馈|反饋|意見回饋|麦克风|麥克風|语音|語音|附件|上传|上傳|添加文件|新增檔案|工具|菜单|選單|更多|マイク|音声|添付|アップロード|ファイルを追加|ツール|メニュー|フィードバック|마이크|음성|첨부|업로드|파일\s*추가|도구|메뉴|의견/i;

const SEND_HINT_RE = new RegExp(
  [
    // English & test-ids
    '^(?:send|submit)(?:[ _-]?(?:message|prompt|button))?$',
    // Chinese (Simplified & Traditional)
    '^(?:发送|發送|傳送|传送|送出)(?:消息|訊息|提示|指令|内容|內容)?$',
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

const MODE_TOGGLE_CONTROL_SELECTOR =
  'mat-button-toggle, button, [role="tab"], [role="radio"], [role="button"], label';

const MODE_TOGGLE_SEMANTIC_GROUP_SELECTOR =
  '[role="tablist"], [role="radiogroup"], mat-button-toggle-group';

const TASK_MODE_LABEL_RE = new RegExp(
  [
    // Chinese (Simplified & Traditional)
    '^(?:任务|任務)(?:模式)?$',
    // English
    '^(?:tasks?|task\\s+mode)$',
    // Japanese
    '^タスク(?:モード)?$',
    // Korean
    '^(?:작업|태스크)(?:\\s*모드)?$',
    // French
    '^t[âa]ches?$',
    // German
    '^aufgaben?$',
    // Spanish
    '^tareas?$',
    // Italian
    '^(?:attivit[àa]|compiti|compito)$',
    // Portuguese
    '^tarefas?$',
    // Russian
    '^задач[аи]?$',
  ].join('|'),
  'i',
);

const CHAT_MODE_LABEL_RE = new RegExp(
  [
    // Chinese (Simplified & Traditional)
    '^(?:对话|對話|聊天)(?:模式)?$',
    // English
    '^(?:chats?|chat\\s+mode|conversation)$',
    // Japanese
    '^(?:チャット|会話)(?:モード)?$',
    // Korean
    '^(?:채팅|대화)(?:\\s*모드)?$',
    // French
    '^(?:chat|discussion)$',
    // German
    '^(?:chat|unterhaltung)$',
    // Spanish
    '^(?:chat|conversaci[oó]n)$',
    // Italian
    '^(?:chat|conversazione)$',
    // Portuguese
    '^(?:chat|conversa)$',
    // Russian
    '^(?:чат|диалог)$',
  ].join('|'),
  'i',
);

const TASK_MODE_ATTR_RE = /^(?:tasks?|task[-_]?mode|mode[-_]?tasks?|gemini[-_]?tasks?)$/i;
const CHAT_MODE_ATTR_RE = /^(?:chats?|chat[-_]?mode|mode[-_]?chats?|conversation)$/i;

const SELECTED_CLASS_NAMES = [
  'mat-button-toggle-checked',
  'mdc-tab--active',
  'mat-mdc-tab-active',
  'is-selected',
  'is-active',
  'selected',
  'active',
  'checked',
  'toggled',
];

export type GeminiTaskModeSelectionState = 'selected' | 'unselected' | 'unknown';

export interface GeminiModeToggleGroup {
  container: HTMLElement;
  chatControl: HTMLElement | null;
  taskControl: HTMLElement;
}

const BLOCK_ELEMENT_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'DD',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'TABLE',
  'TR',
  'UL',
]);

function normalizeIconName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || !ICON_TOKEN_RE.test(trimmed)) return null;
  return trimmed.toLowerCase().replace(/[\s-]+/g, '_');
}

function isDescendantHidden(el: Element, stopAt: Element): boolean {
  let node: Element | null = el;
  while (node && node !== stopAt) {
    if ((node as HTMLElement).hidden || node.getAttribute('hidden') !== null) return true;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

function readVisibleControlText(control: Element): string {
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue?.trim();
      if (value) parts.push(value);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    // Skip hidden nodes and icon elements so ligature names like `<mat-icon>send</mat-icon>`
    // are classified strictly as icons (within composer scope), never as button label text.
    if (el !== control && (isDescendantHidden(el, control) || el.matches(ICON_ELEMENT_SELECTOR))) return;
    for (let child = el.firstChild; child; child = child.nextSibling) {
      walk(child);
    }
  };
  walk(control);
  return parts.join(' ');
}

function extractVisibleIconNames(control: Element): string[] {
  const icons = new Set<string>();
  const candidates: Element[] = [];
  if (control.matches(ICON_ELEMENT_SELECTOR)) candidates.push(control);
  control.querySelectorAll(ICON_ELEMENT_SELECTOR).forEach(el => candidates.push(el));

  for (const el of candidates) {
    if (el !== control && isDescendantHidden(el, control)) continue;
    for (const attr of ['fonticon', 'data-mat-icon-name', 'svgicon']) {
      const normalized = normalizeIconName(el.getAttribute(attr));
      if (normalized) icons.add(normalized);
    }
    const textIcon = normalizeIconName(el.textContent);
    if (textIcon) icons.add(textIcon);
  }
  return Array.from(icons);
}

function hasVisibleDescendantMatching(control: Element, selector: string): boolean {
  for (const el of Array.from(control.querySelectorAll(selector))) {
    if (!isDescendantHidden(el, control)) return true;
  }
  return false;
}

function controlVocabulary(control: Element): string {
  const className = typeof (control as HTMLElement).className === 'string'
    ? (control as HTMLElement).className
    : '';
  return [
    control.getAttribute('aria-label'),
    control.getAttribute('title'),
    control.getAttribute('data-test-id'),
    control.getAttribute('data-testid'),
    className,
    readVisibleControlText(control),
  ]
    .filter(Boolean)
    .join(' ');
}

export function isGeminiElementVisible(element: HTMLElement): boolean {
  if (!element.isConnected || element.hidden) return false;
  if (element.closest('[hidden]')) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(element);
  return style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse';
}

export function isGeminiControlDisabled(button: HTMLButtonElement): boolean {
  return (
    button.disabled ||
    button.getAttribute('disabled') !== null ||
    button.getAttribute('aria-disabled') === 'true' ||
    button.classList.contains('disabled') ||
    button.classList.contains('mat-mdc-button-disabled')
  );
}

export function findGeminiChatInputElement(
  chatInputSelector: string = DEFAULT_GEMINI_CHAT_INPUT_SELECTOR,
): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const selectors = chatInputSelector
    .split(',')
    .map(selector => selector.trim())
    .filter(Boolean);
  let firstConnected: HTMLElement | null = null;

  const isEligibleEditor = (el: HTMLElement): boolean =>
    !el.closest(EXTENSION_UI_SELECTOR) && !el.closest(NON_COMPOSER_CHROME_SELECTOR);

  for (const selector of selectors) {
    let matches: NodeListOf<HTMLElement>;
    try {
      matches = document.querySelectorAll<HTMLElement>(selector);
    } catch {
      continue;
    }
    for (const element of Array.from(matches)) {
      if (!isEligibleEditor(element)) continue;
      if (!firstConnected && element.isConnected) firstConnected = element;
      if (isGeminiElementVisible(element)) return element;
    }
  }

  if (firstConnected) return firstConnected;

  for (const fallback of Array.from(document.querySelectorAll<HTMLElement>(GEMINI_EDITOR_SELECTOR))) {
    if (isEligibleEditor(fallback)) return fallback;
  }
  return null;
}

/**
 * Nearest known composer wrapper around the editor. If that wrapper has no send-like or stop
 * control yet, keep climbing known wrappers (up to depth 10) so a nested button wrapper sharing
 * an outer composer container is still included. Never probes document/body, chrome, or bubbles.
 */
export function resolveGeminiComposerRoot(
  input: HTMLElement,
  extraSubmitSelector?: string,
): Element {
  let firstKnown: Element | null = null;
  let node: Element | null = input.parentElement;

  for (
    let depth = 0;
    node && depth < 10 && node !== document.body && node !== document.documentElement;
    depth++, node = node.parentElement
  ) {
    if (node.matches(NON_COMPOSER_CHROME_SELECTOR) || node.matches(NON_COMPOSER_BOUNDARY_SELECTOR)) break;
    if (node.querySelector('model-response, user-query')) break;
    if (!node.matches(GEMINI_COMPOSER_ROOT_SELECTOR)) continue;
    if (!firstKnown) firstKnown = node;
    if (hasGeminiSendLikeControl(node, extraSubmitSelector) || findVisibleGeminiStopControl(node)) {
      return node;
    }
  }

  if (firstKnown) return firstKnown;
  if (
    input.parentElement &&
    input.parentElement !== document.body &&
    input.parentElement !== document.documentElement &&
    !input.parentElement.matches(NON_COMPOSER_CHROME_SELECTOR) &&
    !input.parentElement.matches(NON_COMPOSER_BOUNDARY_SELECTOR)
  ) {
    return input.parentElement;
  }
  return input;
}

export function resolveActiveGeminiComposer(options?: {
  chatInputSelector?: string;
  extraSubmitSelector?: string;
}): GeminiComposerContext | null {
  const found = findGeminiChatInputElement(options?.chatInputSelector);
  if (!found) return null;
  const input = (found.closest('.ql-editor') as HTMLElement | null) ?? found;
  return {
    input,
    root: resolveGeminiComposerRoot(input, options?.extraSubmitSelector),
  };
}

export function isInsideGeminiComposer(element: Element, extraSubmitSelector?: string): boolean {
  if (element.closest(EXTENSION_UI_SELECTOR) || element.closest(NON_COMPOSER_CHROME_SELECTOR)) {
    return false;
  }
  const composer = resolveActiveGeminiComposer({ extraSubmitSelector });
  return !!composer && composer.root.contains(element);
}

export function isGeminiComposerEditorTarget(target: Element | null): boolean {
  if (!target) return false;
  if (target.closest(EXTENSION_UI_SELECTOR) || target.closest(NON_COMPOSER_CHROME_SELECTOR)) {
    return false;
  }
  const editor = target.closest(GEMINI_EDITOR_SELECTOR);
  if (!editor) return false;
  const composer = resolveActiveGeminiComposer();
  if (!composer) return true;
  return composer.input === editor || composer.input.contains(editor) || composer.root.contains(editor);
}

export function isGeminiStopControl(control: Element): boolean {
  if (control.closest(EXTENSION_UI_SELECTOR) || control.closest(NON_COMPOSER_CHROME_SELECTOR)) {
    return false;
  }
  if (hasVisibleDescendantMatching(control, '.stop-icon')) return true;
  const icons = extractVisibleIconNames(control);
  if (icons.some(name => STOP_ICON_NAMES.has(name))) return true;
  return STOP_CONTROL_RE.test(controlVocabulary(control));
}

export function isGeminiNonSendControl(control: Element): boolean {
  if (isGeminiStopControl(control)) return true;
  if (control.closest(MIC_CONTAINER_SELECTOR)) return true;
  const icons = extractVisibleIconNames(control);
  if (icons.some(name => NON_SEND_ICON_NAMES.has(name))) return true;
  return NON_SEND_CONTROL_RE.test(controlVocabulary(control));
}

export function looksLikeGeminiSendControl(
  control: Element,
  options?: { extraSelector?: string; insideComposer?: boolean },
): boolean {
  if (!(control instanceof HTMLButtonElement)) return false;
  if (control.closest(EXTENSION_UI_SELECTOR) || control.closest(NON_COMPOSER_CHROME_SELECTOR)) return false;

  // Every Gemini Send control (label, class, slot, or icon) must belong to the active composer
  // so buttons in standalone dialogs/popups can never arm the turn gate or trigger auto-execute.
  const inComposer = options?.insideComposer ?? isInsideGeminiComposer(control, options?.extraSelector);
  if (!inComposer) return false;

  if (isGeminiNonSendControl(control)) return false;

  const className = typeof control.className === 'string' ? control.className : '';
  const testId = (control.getAttribute('data-test-id') ?? control.getAttribute('data-testid') ?? '').trim();
  const ariaLabel = (control.getAttribute('aria-label') ?? '').trim();
  const title = (control.getAttribute('title') ?? '').trim();
  const visibleText = readVisibleControlText(control).trim();

  if (
    /(?:^|\s)send-button(?:\s|$)/.test(className) ||
    SEND_HINT_RE.test(testId) ||
    SEND_HINT_RE.test(ariaLabel) ||
    SEND_HINT_RE.test(title) ||
    SEND_HINT_RE.test(visibleText)
  ) {
    return true;
  }

  if (options?.extraSelector) {
    try {
      if (control.matches(options.extraSelector)) return true;
    } catch {
      // Ignore malformed remote selector configs.
    }
  }

  if (hasVisibleDescendantMatching(control, '.send-button-icon')) return true;
  if (control.closest('.send-button-container')) return true;

  const icons = extractVisibleIconNames(control);
  if (icons.some(name => SEND_ICON_NAMES.has(name))) return true;

  return false;
}

export function findVisibleGeminiStopControl(root: ParentNode): HTMLButtonElement | null {
  for (const control of Array.from(root.querySelectorAll<HTMLButtonElement>('button'))) {
    if (!isGeminiElementVisible(control)) continue;
    if (isGeminiStopControl(control)) return control;
  }
  return null;
}

export function findUsableGeminiSendControl(
  root: ParentNode,
  extraSelector?: string,
): HTMLButtonElement | null {
  for (const control of Array.from(root.querySelectorAll<HTMLButtonElement>('button'))) {
    if (
      looksLikeGeminiSendControl(control, { extraSelector, insideComposer: true }) &&
      !isGeminiControlDisabled(control) &&
      isGeminiElementVisible(control)
    ) {
      return control;
    }
  }
  return null;
}

export function hasGeminiSendLikeControl(root: ParentNode, extraSelector?: string): boolean {
  return Array.from(root.querySelectorAll('button')).some(control =>
    looksLikeGeminiSendControl(control, { extraSelector, insideComposer: true }),
  );
}

function isGeminiModeControlDisabled(control: HTMLElement): boolean {
  if (control instanceof HTMLButtonElement && isGeminiControlDisabled(control)) return true;
  if (
    control.getAttribute('disabled') !== null ||
    control.getAttribute('aria-disabled') === 'true' ||
    control.classList.contains('disabled') ||
    control.classList.contains('mat-button-toggle-disabled') ||
    control.classList.contains('mat-mdc-button-disabled')
  ) {
    return true;
  }
  const innerBtn = control.querySelector<HTMLButtonElement>('button');
  if (innerBtn && isGeminiControlDisabled(innerBtn)) return true;
  const innerInput = control.querySelector<HTMLInputElement>('input[type="radio"], input[type="checkbox"]');
  return !!innerInput && innerInput.disabled;
}

function normalizeModeControl(el: HTMLElement): HTMLElement {
  const toggleHost = el.closest<HTMLElement>('mat-button-toggle');
  if (toggleHost && isGeminiElementVisible(toggleHost)) return toggleHost;
  return el;
}

function collectVisibleModeControls(root: ParentNode): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  const controls: HTMLElement[] = [];
  for (const raw of Array.from(root.querySelectorAll<HTMLElement>(MODE_TOGGLE_CONTROL_SELECTOR))) {
    if (raw.tagName === 'LABEL' && !raw.querySelector('input[type="radio"]')) continue;
    const control = normalizeModeControl(raw);
    if (seen.has(control)) continue;
    seen.add(control);
    if (!isGeminiElementVisible(control)) continue;
    if (control.closest(EXTENSION_UI_SELECTOR) || control.closest(NON_COMPOSER_CHROME_SELECTOR)) continue;
    controls.push(control);
  }
  // Drop nested controls whose ancestor is already in the list (e.g. a button inside mat-button-toggle).
  return controls.filter(control => !controls.some(other => other !== control && other.contains(control)));
}

function collectModeControlAttributes(control: Element): string[] {
  const values: string[] = [];
  const targets: Element[] = [control];
  const inner = control.querySelector('button, [role="tab"], [role="radio"], [role="button"], input');
  if (inner) targets.push(inner);
  for (const target of targets) {
    for (const attr of ['value', 'data-mode', 'data-value', 'data-test-id', 'data-testid']) {
      const val = target.getAttribute(attr)?.trim();
      if (val) values.push(val);
    }
  }
  return values;
}

function collectModeControlLabels(control: Element): string[] {
  const labels: string[] = [];
  const visibleText = readVisibleControlText(control).replace(/\s+/g, ' ').trim();
  if (visibleText) labels.push(visibleText);
  const targets: Element[] = [control];
  const inner = control.querySelector('button, [role="tab"], [role="radio"], [role="button"]');
  if (inner) targets.push(inner);
  for (const target of targets) {
    for (const attr of ['aria-label', 'title']) {
      const val = target.getAttribute(attr)?.replace(/\s+/g, ' ').trim();
      if (val) labels.push(val);
    }
  }
  return labels;
}

function matchesGeminiModeControl(control: Element, kind: 'task' | 'chat'): boolean {
  const labelRe = kind === 'task' ? TASK_MODE_LABEL_RE : CHAT_MODE_LABEL_RE;
  const attrRe = kind === 'task' ? TASK_MODE_ATTR_RE : CHAT_MODE_ATTR_RE;

  const visibleText = readVisibleControlText(control).replace(/\s+/g, ' ').trim();
  if (visibleText && visibleText.length > 32) return false;

  const labels = collectModeControlLabels(control);
  if (labels.some(label => labelRe.test(label))) return true;

  const attrs = collectModeControlAttributes(control);
  return attrs.some(attr => attrRe.test(attr));
}

function readExplicitControlSelection(control: Element): boolean | null {
  const targets: Element[] = [control];
  const inner = control.querySelector('button, [role="tab"], [role="radio"], [role="button"]');
  if (inner) targets.push(inner);

  for (const target of targets) {
    for (const attr of ['aria-selected', 'aria-pressed', 'aria-checked', 'data-selected', 'data-active', 'data-checked']) {
      const val = target.getAttribute(attr)?.trim().toLowerCase();
      if (val === 'true') return true;
      if (val === 'false') return false;
    }
    const dataState = target.getAttribute('data-state')?.trim().toLowerCase();
    if (dataState === 'active' || dataState === 'on' || dataState === 'checked' || dataState === 'selected') {
      return true;
    }
    if (dataState === 'inactive' || dataState === 'off' || dataState === 'unchecked' || dataState === 'unselected') {
      return false;
    }
  }

  const input = control.querySelector<HTMLInputElement>('input[type="radio"], input[type="checkbox"]');
  if (input) return input.checked;

  for (const target of targets) {
    if (SELECTED_CLASS_NAMES.some(cls => target.classList.contains(cls))) {
      return true;
    }
  }

  return null;
}

function readControlTabIndex(control: Element): string | null {
  const direct = control.getAttribute('tabindex');
  if (direct !== null) return direct.trim();
  const inner = control.querySelector('button, [role="tab"], [role="radio"], [role="button"]');
  return inner?.getAttribute('tabindex')?.trim() ?? null;
}

export function getGeminiTaskModeSelectionState(
  taskControl: Element,
  chatControl?: Element | null,
): GeminiTaskModeSelectionState {
  const taskExplicit = readExplicitControlSelection(taskControl);
  if (taskExplicit === true) return 'selected';
  if (taskExplicit === false) return 'unselected';

  if (chatControl) {
    const chatExplicit = readExplicitControlSelection(chatControl);
    if (chatExplicit === true) return 'unselected';

    const taskTabIndex = readControlTabIndex(taskControl);
    const chatTabIndex = readControlTabIndex(chatControl);
    if (taskTabIndex === '0' && chatTabIndex === '-1') return 'selected';
    if (taskTabIndex === '-1' && chatTabIndex === '0') return 'unselected';
  }

  return 'unknown';
}

export function isGeminiTaskModeControlSelected(
  taskControl: Element,
  chatControl?: Element | null,
): boolean {
  return getGeminiTaskModeSelectionState(taskControl, chatControl) === 'selected';
}

export function resolveGeminiModeClickTarget(control: HTMLElement): HTMLElement {
  if (control.tagName === 'MAT-BUTTON-TOGGLE') {
    const innerBtn = control.querySelector<HTMLElement>('button, [role="button"], [role="radio"], [role="tab"]');
    if (innerBtn && isGeminiElementVisible(innerBtn)) return innerBtn;
  }
  return control;
}

function rectDistanceSquared(a: Element, b: Element): number {
  const ra = a.getBoundingClientRect();
  const rb = b.getBoundingClientRect();
  const ax = ra.left + ra.width / 2;
  const ay = ra.top + ra.height / 2;
  const bx = rb.left + rb.width / 2;
  const by = rb.top + rb.height / 2;
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

/**
 * Locate Gemini's "Chat / Task" mode toggle bar (typically a compact pill group right below the
 * composer on the new-conversation view). Requires a compact paired container (or explicit ARIA /
 * Material toggle semantics) and excludes navigation, dialogs, extension UI, and message bubbles so
 * unrelated "Task" buttons can never be clicked by mistake.
 */
export function findGeminiModeToggleGroup(options?: {
  chatInputSelector?: string;
  extraSubmitSelector?: string;
}): GeminiModeToggleGroup | null {
  if (typeof document === 'undefined') return null;

  const composer = resolveActiveGeminiComposer(options);
  const allControls = collectVisibleModeControls(document);
  const candidates: Array<{ group: GeminiModeToggleGroup; paired: boolean; score: number }> = [];

  for (const taskControl of allControls) {
    if (isGeminiModeControlDisabled(taskControl)) continue;
    if (!matchesGeminiModeControl(taskControl, 'task')) continue;

    let bestForControl: { group: GeminiModeToggleGroup; paired: boolean } | null = null;
    let ancestor: HTMLElement | null = taskControl.parentElement;

    for (
      let depth = 0;
      ancestor && depth < 4 && ancestor !== document.body && ancestor !== document.documentElement;
      depth++, ancestor = ancestor.parentElement
    ) {
      if (
        ancestor.matches(EXTENSION_UI_SELECTOR) ||
        ancestor.matches(NON_COMPOSER_CHROME_SELECTOR) ||
        ancestor.matches(NON_COMPOSER_BOUNDARY_SELECTOR)
      ) {
        break;
      }
      if (ancestor.querySelector('model-response, user-query')) break;

      const groupControls = collectVisibleModeControls(ancestor);
      if (groupControls.length < 2) continue;
      if (groupControls.length > 6) break;

      const chatControl =
        groupControls.find(other => other !== taskControl && matchesGeminiModeControl(other, 'chat')) ?? null;

      if (chatControl) {
        bestForControl = {
          group: { container: ancestor, chatControl, taskControl },
          paired: true,
        };
        break;
      }

      if (
        !bestForControl &&
        ancestor.matches(MODE_TOGGLE_SEMANTIC_GROUP_SELECTOR) &&
        (collectModeControlAttributes(taskControl).some(attr => TASK_MODE_ATTR_RE.test(attr)) ||
          readExplicitControlSelection(taskControl) !== null)
      ) {
        bestForControl = {
          group: { container: ancestor, chatControl: null, taskControl },
          paired: false,
        };
      }
    }

    if (!bestForControl) continue;

    const anchor = composer?.root ?? composer?.input ?? null;
    const distance = anchor ? rectDistanceSquared(bestForControl.group.container, anchor) : 0;
    candidates.push({ ...bestForControl, score: distance });
  }

  if (!candidates.length) return null;

  candidates.sort((a, b) => {
    if (a.paired !== b.paired) return a.paired ? -1 : 1;
    return a.score - b.score;
  });

  return candidates[0].group;
}

export function findGeminiTaskModeControl(options?: {
  chatInputSelector?: string;
  extraSubmitSelector?: string;
}): HTMLElement | null {
  return findGeminiModeToggleGroup(options)?.taskControl ?? null;
}

/**
 * Read text from an input/textarea or contenteditable editor while preserving line breaks
 * across block boundaries (e.g. Quill splitting `\n` into separate `<p>` paragraphs and
 * `<p><br></p>` empty lines) without inserting artificial breaks between inline nodes.
 */
export function readEditableText(root: HTMLElement): string {
  if (root.tagName === 'TEXTAREA' || root.tagName === 'INPUT') {
    return (root as HTMLTextAreaElement).value;
  }

  const lines: string[] = [];
  let current = '';
  let hasInlineContent = false;

  const flushLine = (): void => {
    lines.push(current);
    current = '';
    hasInlineContent = false;
  };

  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? '';
      if (value.length > 0) {
        current += value;
        hasInlineContent = true;
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node as HTMLElement;
    const tag = el.tagName;

    if (tag === 'BR') {
      // A lone or trailing <br> directly inside a block element (such as Quill's <p><br></p>)
      // is a line placeholder rather than an extra line break.
      const parentTag = el.parentElement?.tagName;
      const isTrailingBlockBr = !!parentTag && BLOCK_ELEMENT_TAGS.has(parentTag) && !el.nextSibling;
      if (!isTrailingBlockBr) {
        flushLine();
      }
      return;
    }

    if (BLOCK_ELEMENT_TAGS.has(tag)) {
      if (hasInlineContent) {
        flushLine();
      }
      const beforeBlockLines = lines.length;
      for (let child = el.firstChild; child; child = child.nextSibling) {
        walk(child);
      }
      // Leaf blocks (including empty <p><br></p>) contribute one line; container blocks whose
      // children already emitted lines (e.g. <ul><li>...</li></ul>) do not emit an extra empty line.
      if (hasInlineContent || lines.length === beforeBlockLines) {
        flushLine();
      }
      return;
    }

    for (let child = el.firstChild; child; child = child.nextSibling) {
      walk(child);
    }
  };

  for (let child = root.firstChild; child; child = child.nextSibling) {
    walk(child);
  }
  if (hasInlineContent) {
    flushLine();
  }

  return lines.join('\n');
}
