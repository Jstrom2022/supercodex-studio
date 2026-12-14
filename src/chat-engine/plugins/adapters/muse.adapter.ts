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
  DEFAULT_MUSE_CHAT_INPUT_SELECTOR,
  findMuseChatInputElement,
  isMuseElementVisible,
  isMuseHostname,
} from '../../render_prescript/src/provenance/museTurnGate';
import { registerSpaRouteListener } from '../../render_prescript/src/provenance/spaNavigation';

const logger = createLogger('MuseAdapter');

const SUBMIT_READY_TIMEOUT_MS = 4000;
const STOP_CLEAR_TIMEOUT_MS = 15000;
const SUBMIT_POLL_INTERVAL_MS = 100;
const SUBMIT_VERIFY_TIMEOUT_MS = 180;

const SEND_BUTTON_SELECTOR = [
  'button[data-pel-click="chat_send_message"]',
  'button[type="submit"]',
  'button[aria-label="发送"]',
  'button[aria-label="Send"]',
  'button[aria-label="Send message"]',
  'button[aria-label="发送消息"]',
].join(', ');

const NON_SEND_PEL_CLICK_RE = /(?:attachment|dictation|voice|mic|stop|abort|cancel|overflow|menu)/i;
const STOP_PEL_CLICK_RE = /(?:stop|abort|cancel)/i;
const STOP_LABEL_RE = /(?:^|[\s_-])(?:stop(?:\s+(?:generating|streaming|response|responding))?|abort|cancel)(?:[\s_-]|$)|停止|中止/i;
const SEND_LABEL_RE = /^(?:send(?:\s+(?:message|prompt))?|submit|发送|發送|发送消息|提交)$/i;

function isControlDisabled(button: HTMLButtonElement): boolean {
  const dataDisabled = button.getAttribute('data-disabled');
  return (
    button.disabled ||
    button.getAttribute('disabled') !== null ||
    button.getAttribute('aria-disabled') === 'true' ||
    (dataDisabled !== null && dataDisabled !== 'false') ||
    button.classList.contains('disabled')
  );
}

function resolveComposerRoot(input: HTMLElement): Element {
  return (
    input.closest('[data-hatch-composer-root="true"]') ??
    input.closest('[data-hatch-composer-chrome="true"]') ??
    input.closest('form') ??
    input.parentElement ??
    document.body
  );
}

function looksLikeStopControl(button: HTMLButtonElement): boolean {
  const pelClick = (button.getAttribute('data-pel-click') ?? '').trim();
  if (pelClick && STOP_PEL_CLICK_RE.test(pelClick)) return true;
  const testId = (button.getAttribute('data-testid') ?? '').trim();
  if (testId && STOP_PEL_CLICK_RE.test(testId)) return true;
  const label = (button.getAttribute('aria-label') ?? button.getAttribute('title') ?? '').trim();
  return !!label && STOP_LABEL_RE.test(label);
}

function looksLikeSendControl(button: HTMLButtonElement): boolean {
  const pelClick = (button.getAttribute('data-pel-click') ?? '').trim();
  if (pelClick === 'chat_send_message') return true;
  if (pelClick && NON_SEND_PEL_CLICK_RE.test(pelClick)) return false;
  if (looksLikeStopControl(button)) return false;
  if (button.type === 'submit') return true;
  const label = (button.getAttribute('aria-label') ?? button.getAttribute('title') ?? '').trim();
  return !!label && SEND_LABEL_RE.test(label);
}

function findUsableSendControl(root: Element): HTMLButtonElement | null {
  const preferred = root.querySelector<HTMLButtonElement>('button[data-pel-click="chat_send_message"]');
  if (preferred && isMuseElementVisible(preferred) && !isControlDisabled(preferred)) {
    return preferred;
  }
  const buttons = root.querySelectorAll<HTMLButtonElement>('button');
  for (const button of Array.from(buttons)) {
    if (!isMuseElementVisible(button) || isControlDisabled(button)) continue;
    if (looksLikeSendControl(button)) return button;
  }
  return null;
}

function findVisibleStopControl(root: Element): HTMLButtonElement | null {
  const buttons = root.querySelectorAll<HTMLButtonElement>('button');
  for (const button of Array.from(buttons)) {
    if (!isMuseElementVisible(button)) continue;
    if (looksLikeStopControl(button)) return button;
  }
  return null;
}

/**
 * Adapter for Meta Muse (muse.ai).
 *
 * Uses Muse's controlled React `<textarea>` composer, `data-pel-click="chat_send_message"` send
 * button, native `<input type="file">` upload control, and first-turn `/thread/new` -> `/thread/<id>`
 * route continuity guard. Strictly Trusted-Types-safe (zero `innerHTML`).
 */
export class MuseAdapter extends BaseAdapterPlugin {
  readonly name = 'MuseAdapter';
  readonly version = '1.0.0';
  readonly hostnames = ['muse.ai', 'www.muse.ai'];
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
    return isMuseHostname(window.location.hostname);
  }

  getChipAnchors(): ChipAnchors | null {
    const input = findMuseChatInputElement(DEFAULT_MUSE_CHAT_INPUT_SELECTOR);
    if (!input) return null;
    // `div[data-hatch-composer-chrome="true"]` is a `flex-col` pill with `overflow: visible`,
    // so prepending the chip host places chips cleanly above the textarea inside the composer.
    const container = (
      input.closest('[data-hatch-composer-chrome="true"]') ??
      input.closest('[data-hatch-composer-root="true"]') ??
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

    const input = findMuseChatInputElement(DEFAULT_MUSE_CHAT_INPUT_SELECTOR);
    if (!input) return false;
    const root = resolveComposerRoot(input);
    if (!root.contains(button)) return false;
    return looksLikeSendControl(button) && !isControlDisabled(button);
  }

  isGenerating(): boolean {
    if (typeof document === 'undefined') return false;
    if (document.querySelector('[data-hatch-markdown-streaming="true"]')) return true;
    const input = findMuseChatInputElement(DEFAULT_MUSE_CHAT_INPUT_SELECTOR);
    if (!input) return false;
    return findVisibleStopControl(resolveComposerRoot(input)) !== null;
  }

  captureComposerSnapshot(): ComposerSnapshot | null {
    const input = findMuseChatInputElement(DEFAULT_MUSE_CHAT_INPUT_SELECTOR);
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
      options?.targetElement ?? findMuseChatInputElement(DEFAULT_MUSE_CHAT_INPUT_SELECTOR);

    if (!targetElement) {
      logger.error('Could not find Muse chat input element');
      this.emitExecutionFailed('insertText', 'Chat input element not found');
      return false;
    }

    try {
      if (targetElement instanceof HTMLTextAreaElement) {
        const before = targetElement.value;
        const next = before ? `${before}\n\n${text}` : text;
        const nativeSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        if (nativeSetter) {
          nativeSetter.call(targetElement, next);
        } else {
          targetElement.value = next;
        }
        try {
          targetElement.focus({ preventScroll: true });
        } catch {
          targetElement.focus();
        }
        targetElement.selectionStart = targetElement.selectionEnd = targetElement.value.length;
        try {
          targetElement.dispatchEvent(
            new InputEvent('input', {
              bubbles: true,
              inputType: 'insertText',
              data: text,
            }),
          );
        } catch {
          targetElement.dispatchEvent(new Event('input', { bubbles: true }));
        }
        targetElement.dispatchEvent(new Event('change', { bubbles: true }));
        this.notifyFlushedSnapshot();
        this.emitExecutionCompleted(
          'insertText',
          { text },
          { success: true, method: 'textarea-native-setter', totalLength: targetElement.value.length },
        );
        return true;
      }

      // Defensive fallback if Muse ever renders a contenteditable composer.
      const before = targetElement.textContent || '';
      const next = before ? `${before}\n\n${text}` : text;
      targetElement.focus();
      targetElement.textContent = next;
      targetElement.dispatchEvent(new Event('input', { bubbles: true }));
      targetElement.dispatchEvent(new Event('change', { bubbles: true }));
      this.notifyFlushedSnapshot();
      this.emitExecutionCompleted('insertText', { text }, { success: true, method: 'textContent-fallback' });
      return true;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Error inserting text into Muse input: ${errorMessage}`);
      this.emitExecutionFailed('insertText', errorMessage);
      return false;
    }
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
      logger.debug('Muse submit already in flight; ignoring re-entrant call');
      return false;
    }
    this.submitInFlight = true;

    try {
      const originHref = window.location.href;
      const sessionId = getCurrentConversationSessionId();
      const composerInput = findMuseChatInputElement(DEFAULT_MUSE_CHAT_INPUT_SELECTOR);
      const canSend = (): boolean =>
        !!composerInput &&
        composerInput.isConnected &&
        findMuseChatInputElement(DEFAULT_MUSE_CHAT_INPUT_SELECTOR) === composerInput &&
        isSameConversationContext(originHref, window.location.href, sessionId) &&
        (options?.canProceed?.() ?? true);

      inputChips.reconcileToolResultChips(originHref);
      if (!canSend()) return false;
      if (options?.composerSnapshot) {
        const preChange = this.getComposerChange(options.composerSnapshot);
        if (preChange) {
          logger.debug(`Muse submit aborted before flush (${preChange})`);
          return false;
        }
      }

      // Wait for an active stream to finish before expanding chips.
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
            logger.debug(`Muse submit aborted while waiting for stream end (${changed})`);
            return false;
          }
          const remaining = stopDeadline - Date.now();
          if (remaining <= 0) {
            logger.warn('Muse is still generating; deferring submit');
            this.emitExecutionFailed('submitForm', 'Muse is still generating');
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
        logger.debug(`Muse submit aborted after chip flush (${postFlushChange})`);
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
          logger.debug(`Muse submit aborted while waiting for send button (${changed})`);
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
                buttonId: submitButton.getAttribute('data-pel-click') || submitButton.id || 'muse-send',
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
        ? 'Muse is generating; cannot submit'
        : 'Could not find usable Muse submit button';
      logger.error(reason);
      this.emitExecutionFailed('submitForm', reason);
      return false;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Error submitting Muse chat input: ${errorMessage}`);
      this.emitExecutionFailed('submitForm', errorMessage);
      return false;
    } finally {
      this.submitInFlight = false;
    }
  }

  async attachFile(file: File, options?: { inputElement?: HTMLInputElement }): Promise<boolean> {
    try {
      const composerInput = findMuseChatInputElement(DEFAULT_MUSE_CHAT_INPUT_SELECTOR);
      const scope: ParentNode = composerInput ? resolveComposerRoot(composerInput) : document;
      const fileInput =
        options?.inputElement ??
        scope.querySelector<HTMLInputElement>('input[type="file"][multiple]') ??
        scope.querySelector<HTMLInputElement>('input[type="file"]') ??
        document.querySelector<HTMLInputElement>('input[type="file"][multiple]') ??
        document.querySelector<HTMLInputElement>('input[type="file"]');

      if (fileInput) {
        const dt = new DataTransfer();
        dt.items.add(file);
        fileInput.files = dt.files;
        fileInput.dispatchEvent(new Event('input', { bubbles: true }));
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        this.emitExecutionCompleted(
          'attachFile',
          { fileName: file.name, fileType: file.type, fileSize: file.size },
          { success: true, method: 'file-input' },
        );
        return true;
      }

      // Fallback: synthetic drag-and-drop onto the composer chrome/textarea.
      const dropTarget =
        (composerInput?.closest('[data-hatch-composer-chrome="true"]') as HTMLElement | null) ?? composerInput;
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

      this.emitExecutionFailed('attachFile', 'Could not find Muse file input or drop target');
      return false;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`Error attaching file on Muse: ${errorMessage}`);
      this.emitExecutionFailed('attachFile', errorMessage);
      return false;
    }
  }

  private readDraft(input: HTMLElement): string {
    if (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) {
      return input.value;
    }
    return input.textContent || '';
  }

  private normalizeDraft(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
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
    if (clickedButton && (!clickedButton.isConnected || isControlDisabled(clickedButton) || !isMuseElementVisible(clickedButton))) {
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
    try {
      composerInput.focus({ preventScroll: true });
    } catch {
      composerInput.focus();
    }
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
    return `muse-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
  }
}
