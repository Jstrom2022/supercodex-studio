// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { BaseAdapterPlugin } from './base.adapter';
import type { AdapterCapability, PluginContext, ChipAnchors, ComposerSnapshot } from '../plugin-types';
import { createLogger } from '@shared';
import { inputChips } from '../../services/input-chips';
import {
  getCurrentConversationSessionId,
  isFirstTurnIdMigration,
  isSameConversationContext,
  isSameConversationHref,
} from '../../render_prescript/src/provenance/conversationRoute';
import {
  DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR,
  findMsCopilotChatInputElement,
  isMsCopilotElementVisible,
  isMsCopilotHostname,
} from '../../render_prescript/src/provenance/msCopilotTurnGate';
import { registerSpaRouteListener } from '../../render_prescript/src/provenance/spaNavigation';

const logger = createLogger('MsCopilotAdapter');

const SUBMIT_READY_TIMEOUT_MS = 4000;
const STOP_CLEAR_TIMEOUT_MS = 15000;
const SUBMIT_POLL_INTERVAL_MS = 100;
const SUBMIT_VERIFY_TIMEOUT_MS = 180;
const LEXICAL_PASTE_WAIT_MS = 150;
const LEXICAL_PASTE_POLL_MS = 25;

const SEND_BUTTON_SELECTOR = [
  '#m365-chat-input-shared-container div[data-composer-send-slot] button',
  'div[data-composer-send-slot] button',
  '#m365-chat-input-shared-container button[type="submit"]',
  'button[aria-label="发送"]',
  'button[aria-label="Send"]',
  'button[aria-label="Send message"]',
  'button[aria-label="发送消息"]',
  'button[aria-label="提交"]',
].join(', ');

const STOP_LABEL_RE =
  /(?:^|[\s_-])(?:stop(?:\s+(?:generating|streaming|response|responding))?|abort|cancel)(?:[\s_-]|$)|停止生成|停止响应|停止|中止/i;
const SEND_LABEL_RE = /^(?:send(?:\s+(?:message|prompt))?|submit|发送|發送|发送消息|提交)$/i;
const NON_SEND_LABEL_RE = /(?:voice|mic|dictat|speech|attach|upload|add content|添加内容|上传|语音|麦克风|听写)/i;
const STOP_SQUARE_PATH_RE = /M4\.5\s*3C3\.67/i;
const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;

function isControlDisabled(button: HTMLButtonElement): boolean {
  const dataDisabled = button.getAttribute('data-disabled');
  return (
    button.disabled ||
    button.getAttribute('disabled') !== null ||
    button.getAttribute('aria-disabled') === 'true' ||
    (dataDisabled !== null && dataDisabled !== 'false') ||
    button.classList.contains('disabled') ||
    button.hasAttribute('inert') ||
    button.closest('[inert]') !== null
  );
}

function resolveComposerRoot(input: HTMLElement): Element {
  return (
    input.closest('#m365-chat-input-shared-container') ??
    input.closest('[data-test-id="chat-input-wrapper"]') ??
    input.closest('[data-chat-input-root]') ??
    input.closest('[data-chat-input-pill]') ??
    input.closest('form') ??
    input.parentElement ??
    document.body
  );
}

function getButtonLabel(button: HTMLButtonElement): string {
  return (
    button.getAttribute('aria-label') ??
    button.getAttribute('title') ??
    button.textContent ??
    ''
  ).trim();
}

function looksLikeStopControl(button: HTMLButtonElement): boolean {
  const testId = (button.getAttribute('data-testid') ?? button.getAttribute('data-test-id') ?? '').trim();
  if (testId && STOP_LABEL_RE.test(testId)) return true;

  const label = getButtonLabel(button);
  if (label && STOP_LABEL_RE.test(label)) return true;
  if (label && SEND_LABEL_RE.test(label)) return false;

  if (button.closest('[data-composer-send-slot]')) {
    const paths = button.querySelectorAll('svg path');
    for (const path of Array.from(paths)) {
      const d = path.getAttribute('d') ?? '';
      if (STOP_SQUARE_PATH_RE.test(d)) return true;
    }
  }
  return false;
}

function looksLikeSendControl(button: HTMLButtonElement): boolean {
  if (looksLikeStopControl(button)) return false;

  const label = getButtonLabel(button);
  if (label && NON_SEND_LABEL_RE.test(label)) return false;
  if (label && SEND_LABEL_RE.test(label)) return true;

  if (button.closest('[data-composer-send-slot]')) {
    return true;
  }

  return button.type === 'submit';
}

function findUsableSendControl(root: Element): HTMLButtonElement | null {
  const slotButtons = root.querySelectorAll<HTMLButtonElement>('div[data-composer-send-slot] button');
  for (const button of Array.from(slotButtons)) {
    if (!isMsCopilotElementVisible(button) || isControlDisabled(button)) continue;
    if (looksLikeSendControl(button)) return button;
  }

  const buttons = root.querySelectorAll<HTMLButtonElement>('button');
  for (const button of Array.from(buttons)) {
    if (!isMsCopilotElementVisible(button) || isControlDisabled(button)) continue;
    if (looksLikeSendControl(button)) return button;
  }
  return null;
}

function findVisibleStopControl(root: Element): HTMLButtonElement | null {
  const slotButtons = root.querySelectorAll<HTMLButtonElement>('div[data-composer-send-slot] button');
  for (const button of Array.from(slotButtons)) {
    if (!isMsCopilotElementVisible(button)) continue;
    if (looksLikeStopControl(button)) return button;
  }

  const buttons = root.querySelectorAll<HTMLButtonElement>('button');
  for (const button of Array.from(buttons)) {
    if (!isMsCopilotElementVisible(button)) continue;
    if (looksLikeStopControl(button)) return button;
  }
  return null;
}

function fileMatchesAccept(file: File, acceptAttr: string | null): boolean {
  const raw = (acceptAttr ?? '').trim();
  if (!raw || raw === '*' || raw === '*/*') return true;

  const lowerName = file.name.toLowerCase();
  const lowerType = (file.type || '').toLowerCase();

  for (const token of raw.split(',')) {
    const rule = token.trim().toLowerCase();
    if (!rule) continue;
    if (rule === '*' || rule === '*/*') return true;
    if (rule.startsWith('.')) {
      if (lowerName.endsWith(rule)) return true;
    } else if (rule.endsWith('/*')) {
      const prefix = rule.slice(0, -1);
      if (lowerType.startsWith(prefix)) return true;
    } else if (lowerType && lowerType === rule) {
      return true;
    }
  }
  return false;
}

function selectFileInputForFile(scope: ParentNode, file: File): HTMLInputElement | null {
  const seen = new Set<HTMLInputElement>();
  const collect = (root: ParentNode): HTMLInputElement[] => {
    const list: HTMLInputElement[] = [];
    for (const el of Array.from(root.querySelectorAll<HTMLInputElement>('input[type="file"]'))) {
      if (seen.has(el) || el.closest('.function-block')) continue;
      seen.add(el);
      list.push(el);
    }
    return list;
  };

  const candidates = [...collect(scope), ...collect(document)];
  if (candidates.length === 0) return null;

  // Prefer an unrestricted input (e.g. generic attachment input without accept filtering),
  // then an input whose accept list explicitly covers this file (e.g. #upload-file-button).
  const unrestricted = candidates.find(input => !input.accept || input.accept.trim() === '*/*');
  if (unrestricted) return unrestricted;

  const matchingAccept = candidates.find(input => fileMatchesAccept(file, input.accept));
  if (matchingAccept) return matchingAccept;

  return candidates.find(input => input.id === 'upload-file-button') ?? candidates[0];
}

/**
 * Adapter for Microsoft Copilot (`copilot.cloud.microsoft`).
 *
 * Handles Copilot's Lexical contenteditable composer (`#m365-chat-input-shared-container`),
 * synthetic `ClipboardEvent('paste')` text insertion, `div[data-composer-send-slot]` inert /
 * `aria-disabled` send-and-stop state machine, native `<input type="file">` attachment upload,
 * and first-turn `/home` -> `/chat/conversation/<uuid>` route continuity. Strictly zero `innerHTML`.
 */
export class MsCopilotAdapter extends BaseAdapterPlugin {
  readonly name = 'MsCopilotAdapter';
  readonly version = '1.0.0';
  readonly hostnames = ['copilot.cloud.microsoft'];
  readonly capabilities: AdapterCapability[] = [
    'text-insertion',
    'form-submission',
    'file-attachment',
  ];

  private lastUrl = '';
  private unsubSpaRoute: (() => void) | null = null;
  private submitInFlight = false;
  private onFlushSnapshot: ((snapshot: ComposerSnapshot | null) => void) | null = null;

  async initialize(context: PluginContext): Promise<void> {
    if (this.currentStatus === 'initializing' || this.currentStatus === 'active') {
      return;
    }
    await super.initialize(context);
    this.lastUrl = window.location.href;
    if (!this.unsubSpaRoute && typeof window !== 'undefined') {
      this.unsubSpaRoute = registerSpaRouteListener(() => {
        const nextUrl = window.location.href;
        if (nextUrl !== this.lastUrl) {
          const prevUrl = this.lastUrl;
          this.lastUrl = nextUrl;
          inputChips.reconcileToolResultChips(nextUrl);
          this.onPageChanged?.(nextUrl, prevUrl);
        }
      });
    }
  }

  async activate(): Promise<void> {
    if (this.currentStatus === 'active') return;
    await super.activate();
    this.context.eventBus.emit('adapter:activated', {
      pluginName: this.name,
      timestamp: Date.now(),
    });
  }

  async deactivate(): Promise<void> {
    if (this.currentStatus === 'inactive' || this.currentStatus === 'disabled') return;
    await super.deactivate();
    inputChips.teardown();
    this.context.eventBus.emit('adapter:deactivated', {
      pluginName: this.name,
      timestamp: Date.now(),
    });
  }

  async cleanup(): Promise<void> {
    await super.cleanup();
    if (this.unsubSpaRoute) {
      this.unsubSpaRoute();
      this.unsubSpaRoute = null;
    }
    inputChips.teardown();
  }

  isSupported(): boolean {
    if (typeof window === 'undefined') return false;
    return isMsCopilotHostname(window.location.hostname);
  }

  getChipAnchors(): ChipAnchors | null {
    const input = findMsCopilotChatInputElement(DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR);
    if (!input) return null;
    const container = (
      input.closest('[data-chat-input-pill]') ??
      input.closest('[data-chat-input-root]') ??
      input.closest('#m365-chat-input-shared-container') ??
      input.closest('[data-test-id="chat-input-wrapper"]') ??
      input.parentElement
    ) as HTMLElement | null;
    if (!container) return null;
    return { input, container, submitButtonSelector: SEND_BUTTON_SELECTOR };
  }

  matchesNativeSendControl(target: EventTarget | null): boolean {
    const element =
      target instanceof Element
        ? target
        : target instanceof Node
          ? target.parentElement
          : null;
    if (!element) return false;
    const button = element.closest('button');
    if (!(button instanceof HTMLButtonElement)) return false;

    const input = findMsCopilotChatInputElement(DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR);
    if (!input) return false;
    const root = resolveComposerRoot(input);
    if (!root.contains(button)) return false;
    return looksLikeSendControl(button) && !isControlDisabled(button);
  }

  isGenerating(): boolean {
    if (typeof document === 'undefined') return false;
    const input = findMsCopilotChatInputElement(DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR);
    if (!input) return false;
    return findVisibleStopControl(resolveComposerRoot(input)) !== null;
  }

  captureComposerSnapshot(): ComposerSnapshot | null {
    const input = findMsCopilotChatInputElement(DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR);
    if (!input) return null;
    return {
      href: window.location.href,
      input,
      draft: this.readDraft(input),
    };
  }

  getComposerChange(snapshot: ComposerSnapshot): string | null {
    if (window.location.href !== snapshot.href) {
      if (isFirstTurnIdMigration(snapshot.href, window.location.href)) {
        snapshot.href = window.location.href;
      } else if (isSameConversationHref(snapshot.href, window.location.href)) {
        snapshot.href = window.location.href;
      } else {
        return 'navigation';
      }
    }
    if (!snapshot.input.isConnected) return 'editor node replaced';
    if (this.normalizeDraft(this.readDraft(snapshot.input)) !== this.normalizeDraft(snapshot.draft)) {
      return 'draft text changed';
    }
    return null;
  }

  async insertText(
    text: string,
    options?: {
      targetElement?: HTMLElement;
      source?: 'instructions' | 'tool-result' | 'capture' | 'tab-content' | 'unknown';
      label?: string;
      chipKey?: string;
      bypassChips?: boolean;
    },
  ): Promise<boolean> {
    if (
      !options?.bypassChips &&
      inputChips.tryCapture(this, text, {
        targetElement: options?.targetElement,
        source: options?.source,
        label: options?.label,
        key: options?.chipKey,
      })
    ) {
      this.emitExecutionCompleted('insertText', { text }, { success: true, method: 'chip-capture' });
      return true;
    }

    const targetElement: HTMLElement | null =
      options?.targetElement ?? findMsCopilotChatInputElement(DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR);

    if (!targetElement) {
      logger.error('Could not find Microsoft Copilot chat input element');
      this.emitExecutionFailed('insertText', 'Chat input element not found');
      return false;
    }

    try {
      if (targetElement instanceof HTMLTextAreaElement || targetElement instanceof HTMLInputElement) {
        const before = targetElement.value;
        const next = before.trim() ? `${before}\n\n${text}` : text;
        const proto =
          targetElement instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (nativeSetter) {
          nativeSetter.call(targetElement, next);
        } else {
          targetElement.value = next;
        }
        this.focusElement(targetElement);
        targetElement.dispatchEvent(new Event('input', { bubbles: true }));
        targetElement.dispatchEvent(new Event('change', { bubbles: true }));
        this.notifyFlushedSnapshot();
        this.emitExecutionCompleted(
          'insertText',
          { text },
          { success: true, method: 'input-native-setter', totalLength: targetElement.value.length },
        );
        return true;
      }

      return await this.insertTextViaLexicalPaste(targetElement, text);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Error inserting text into Microsoft Copilot input: ${errorMessage}`);
      this.emitExecutionFailed('insertText', errorMessage);
      return false;
    }
  }

  /**
   * Inserts text into Copilot's Lexical contenteditable editor via synthetic `paste`.
   *
   * Direct `textContent` mutations bypass Lexical's internal `EditorState` and leave
   * `div[data-composer-send-slot]` stuck in `inert` / `aria-disabled="true"`. Dispatching a
   * `ClipboardEvent('paste')` with `text/plain` updates Lexical state, preserves newlines,
   * supports 25,000+ chars cleanly, and enables the native send slot.
   */
  private async insertTextViaLexicalPaste(element: HTMLElement, text: string): Promise<boolean> {
    const beforeRaw = this.readDraft(element);
    const beforeNorm = this.normalizeDraft(beforeRaw);
    const toInsert = beforeNorm.length > 0 ? `\n\n${text}` : text;

    this.focusElement(element);
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }

    const dataTransfer = new DataTransfer();
    dataTransfer.setData('text/plain', toInsert);
    element.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dataTransfer,
      }),
    );

    const deadline = Date.now() + LEXICAL_PASTE_WAIT_MS;
    let afterRaw = this.readDraft(element);
    let afterNorm = this.normalizeDraft(afterRaw);
    while (afterNorm.length <= beforeNorm.length && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, LEXICAL_PASTE_POLL_MS));
      afterRaw = this.readDraft(element);
      afterNorm = this.normalizeDraft(afterRaw);
    }

    if (afterNorm.length <= beforeNorm.length) {
      logger.error('Microsoft Copilot Lexical paste did not change composer content');
      this.emitExecutionFailed('insertText', 'Composer content unchanged after Lexical paste');
      return false;
    }

    this.notifyFlushedSnapshot();
    this.emitExecutionCompleted(
      'insertText',
      { text },
      {
        success: true,
        method: 'lexical-paste',
        originalLength: beforeRaw.length,
        newLength: text.length,
        totalLength: afterRaw.length,
      },
    );
    return true;
  }

  async submitForm(options?: {
    formElement?: HTMLFormElement;
    readinessTimeoutMs?: number;
    canProceed?: () => boolean;
    composerSnapshot?: ComposerSnapshot;
    onChipsFlushed?: (snapshot: ComposerSnapshot | null) => void;
    submissionKind?: 'user' | 'tool-result' | 'recovery';
  }): Promise<boolean> {
    if (this.submitInFlight) {
      logger.debug('Microsoft Copilot submit already in flight; ignoring re-entrant call');
      return false;
    }
    this.submitInFlight = true;

    try {
      const originHref = window.location.href;
      const sessionId = getCurrentConversationSessionId();
      const composerInput = findMsCopilotChatInputElement(DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR);
      const canSend = (): boolean =>
        !!composerInput &&
        composerInput.isConnected &&
        findMsCopilotChatInputElement(DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR) === composerInput &&
        isSameConversationContext(originHref, window.location.href, sessionId) &&
        (options?.canProceed?.() ?? true);

      inputChips.reconcileToolResultChips(originHref);
      if (!canSend()) return false;
      if (options?.composerSnapshot) {
        const preChange = this.getComposerChange(options.composerSnapshot);
        if (preChange) {
          logger.debug(`Microsoft Copilot submit aborted before flush (${preChange})`);
          return false;
        }
      }

      // Wait for an active response stream to finish before expanding chips into Lexical.
      if (this.isGenerating()) {
        const preSnapshot: ComposerSnapshot = options?.composerSnapshot ?? {
          href: window.location.href,
          input: composerInput!,
          draft: this.readDraft(composerInput!),
        };
        const stopWaitMs =
          options?.readinessTimeoutMs !== undefined
            ? Math.max(0, options.readinessTimeoutMs)
            : STOP_CLEAR_TIMEOUT_MS;
        const stopDeadline = Date.now() + stopWaitMs;
        while (this.isGenerating()) {
          if (!canSend()) return false;
          const changed = this.getComposerChange(preSnapshot);
          if (changed) {
            logger.debug(`Microsoft Copilot submit aborted while waiting for stream end (${changed})`);
            return false;
          }
          const remaining = stopDeadline - Date.now();
          if (remaining <= 0) {
            logger.warn('Microsoft Copilot is still generating; deferring submit');
            this.emitExecutionFailed('submitForm', 'Microsoft Copilot is still generating');
            return false;
          }
          await new Promise(resolve => setTimeout(resolve, Math.min(SUBMIT_POLL_INTERVAL_MS, remaining)));
        }
      }

      if (!canSend()) return false;

      let flushedSnapshot: ComposerSnapshot | null = null;
      this.onFlushSnapshot = snap => {
        flushedSnapshot = snap;
        options?.onChipsFlushed?.(snap);
      };
      let flushed = false;
      try {
        flushed = await inputChips.flushBeforeSubmit(this);
      } finally {
        this.onFlushSnapshot = null;
      }
      if (!flushed) {
        inputChips.reconcileToolResultChips();
        return false;
      }

      if (!canSend()) return false;

      const expectedSnapshot: ComposerSnapshot =
        flushedSnapshot ??
        options?.composerSnapshot ?? {
          href: window.location.href,
          input: composerInput!,
          draft: this.readDraft(composerInput!),
        };
      const postFlushChange = this.getComposerChange(expectedSnapshot);
      if (postFlushChange) {
        logger.debug(`Microsoft Copilot submit aborted after chip flush (${postFlushChange})`);
        return false;
      }

      const timeoutMs =
        options?.readinessTimeoutMs !== undefined
          ? Math.max(0, options.readinessTimeoutMs)
          : SUBMIT_READY_TIMEOUT_MS;
      const deadline = Date.now() + timeoutMs;

      while (true) {
        if (!canSend()) return false;
        const root = resolveComposerRoot(composerInput!);
        if (!root.isConnected || !root.contains(composerInput!)) return false;

        const changed = this.getComposerChange(expectedSnapshot);
        if (changed) {
          logger.debug(`Microsoft Copilot submit aborted while waiting for send button (${changed})`);
          return false;
        }

        if (!this.isGenerating()) {
          const submitButton = findUsableSendControl(root);
          if (submitButton) {
            const draftBeforeClick = this.normalizeDraft(this.readDraft(composerInput!));
            const hrefBeforeClick = window.location.href;
            submitButton.click();

            const observedClick = await this.waitForSubmissionEffect(
              composerInput!,
              submitButton,
              draftBeforeClick,
              hrefBeforeClick,
              SUBMIT_VERIFY_TIMEOUT_MS,
            );
            let method = 'submitButton.click';
            if (!observedClick && canSend() && !this.getComposerChange(expectedSnapshot) && !this.isGenerating()) {
              this.dispatchEnterSubmit(composerInput!);
              const enterOk = await this.waitForSubmissionEffect(
                composerInput!,
                submitButton,
                draftBeforeClick,
                hrefBeforeClick,
                200,
              );
              if (enterOk) method = 'enterKey';
            }

            this.emitExecutionCompleted(
              'submitForm',
              { formElement: options?.formElement?.tagName || 'unknown' },
              {
                success: true,
                method,
                buttonId: submitButton.id || submitButton.getAttribute('aria-label') || 'mscopilot-send',
              },
            );
            return true;
          }
        }

        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await new Promise(resolve => setTimeout(resolve, Math.min(SUBMIT_POLL_INTERVAL_MS, remaining)));
      }

      // Final Enter fallback when composer has non-empty text and is idle.
      if (!this.isGenerating() && canSend() && !this.getComposerChange(expectedSnapshot)) {
        const draftBeforeFallback = this.normalizeDraft(this.readDraft(composerInput!));
        const hrefBeforeFallback = window.location.href;
        if (draftBeforeFallback.length > 0) {
          this.dispatchEnterSubmit(composerInput!);
          const enterOk = await this.waitForSubmissionEffect(
            composerInput!,
            null,
            draftBeforeFallback,
            hrefBeforeFallback,
            200,
          );
          if (enterOk) {
            this.emitExecutionCompleted(
              'submitForm',
              { formElement: options?.formElement?.tagName || 'unknown' },
              { success: true, method: 'enterKey' },
            );
            return true;
          }
        }
      }

      const reason = this.isGenerating()
        ? 'Microsoft Copilot is generating; cannot submit'
        : 'Could not find usable Microsoft Copilot submit button';
      logger.error(reason);
      this.emitExecutionFailed('submitForm', reason);
      return false;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Error submitting Microsoft Copilot chat input: ${errorMessage}`);
      this.emitExecutionFailed('submitForm', errorMessage);
      return false;
    } finally {
      this.submitInFlight = false;
    }
  }

  async attachFile(file: File, options?: { inputElement?: HTMLInputElement }): Promise<boolean> {
    try {
      const composerInput = findMsCopilotChatInputElement(DEFAULT_MS_COPILOT_CHAT_INPUT_SELECTOR);
      const scope: ParentNode = composerInput ? resolveComposerRoot(composerInput) : document;
      const fileInput = options?.inputElement ?? selectFileInputForFile(scope, file);

      if (fileInput) {
        const dt = new DataTransfer();
        dt.items.add(file);
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event('input', { bubbles: true }));
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        this.emitExecutionCompleted(
          'attachFile',
          { fileName: file.name, fileType: file.type, fileSize: file.size },
          { success: true, method: 'file-input', inputId: fileInput.id || undefined },
        );
        return true;
      }

      const dropTarget =
        (composerInput?.closest('[data-chat-input-pill]') as HTMLElement | null) ??
        (composerInput?.closest('[data-chat-input-root]') as HTMLElement | null) ??
        composerInput;
      if (dropTarget) {
        const dt = new DataTransfer();
        dt.items.add(file);
        for (const type of ['dragenter', 'dragover', 'drop'] as const) {
          dropTarget.dispatchEvent(
            new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }),
          );
        }
        this.emitExecutionCompleted(
          'attachFile',
          { fileName: file.name, fileType: file.type, fileSize: file.size },
          { success: true, method: 'drag-drop' },
        );
        return true;
      }

      this.emitExecutionFailed('attachFile', 'Could not find Microsoft Copilot file input or drop target');
      return false;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Error attaching file on Microsoft Copilot: ${errorMessage}`);
      this.emitExecutionFailed('attachFile', errorMessage);
      return false;
    }
  }

  private focusElement(element: HTMLElement): void {
    try {
      element.focus({ preventScroll: true });
    } catch {
      element.focus();
    }
  }

  private readDraft(input: HTMLElement): string {
    if (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) {
      return input.value;
    }
    return (input.innerText || input.textContent || '').replace(ZERO_WIDTH_RE, '');
  }

  private normalizeDraft(text: string): string {
    return text.replace(ZERO_WIDTH_RE, '').replace(/\s+/g, ' ').trim();
  }

  private notifyFlushedSnapshot(): void {
    if (!this.onFlushSnapshot) return;
    const callback = this.onFlushSnapshot;
    this.onFlushSnapshot = null;
    callback(this.captureComposerSnapshot());
  }

  private isSubmissionObserved(
    composerInput: HTMLElement,
    clickedButton: HTMLButtonElement | null,
    draftBefore: string,
    hrefBefore: string,
  ): boolean {
    if (!composerInput.isConnected || window.location.href !== hrefBefore) return true;
    if (this.isGenerating()) return true;
    if (draftBefore.length > 0 && this.normalizeDraft(this.readDraft(composerInput)) !== draftBefore) {
      return true;
    }
    if (
      clickedButton &&
      (!clickedButton.isConnected ||
        isControlDisabled(clickedButton) ||
        !isMsCopilotElementVisible(clickedButton) ||
        looksLikeStopControl(clickedButton))
    ) {
      return true;
    }
    return false;
  }

  private async waitForSubmissionEffect(
    composerInput: HTMLElement,
    clickedButton: HTMLButtonElement | null,
    draftBefore: string,
    hrefBefore: string,
    timeoutMs: number,
  ): Promise<boolean> {
    if (this.isSubmissionObserved(composerInput, clickedButton, draftBefore, hrefBefore)) return true;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 45));
      if (this.isSubmissionObserved(composerInput, clickedButton, draftBefore, hrefBefore)) return true;
    }
    return false;
  }

  private dispatchEnterSubmit(composerInput: HTMLElement): void {
    this.focusElement(composerInput);
    const init: KeyboardEventInit = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    composerInput.dispatchEvent(new KeyboardEvent('keydown', init));
    composerInput.dispatchEvent(new KeyboardEvent('keyup', init));
  }

  private emitExecutionCompleted(toolName: string, parameters: any, result: any): void {
    if (!this.context?.eventBus) return;
    this.context.eventBus.emit('tool:execution-completed', {
      execution: {
        id: this.generateExecutionId(),
        toolName,
        parameters,
        result,
        timestamp: Date.now(),
        status: 'success',
      },
    });
  }

  private emitExecutionFailed(toolName: string, error: string): void {
    if (!this.context?.eventBus) return;
    this.context.eventBus.emit('tool:execution-failed', {
      toolName,
      error,
      callId: this.generateExecutionId(),
    });
  }

  private generateExecutionId(): string {
    return `mscopilot-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
  }
}
