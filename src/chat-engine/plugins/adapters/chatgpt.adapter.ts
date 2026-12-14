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
import { readEditableText } from '../../render_prescript/src/provenance/geminiControls';
import {
  DEFAULT_CHATGPT_CHAT_INPUT_SELECTOR,
  countChatGptComposerAttachments,
  findChatGptChatInputElement,
  findUsableChatGptSendControl,
  findVisibleChatGptDisabledSendControl,
  findVisibleChatGptStopControl,
  isChatGptControlDisabled,
  isChatGptElementVisible,
  looksLikeChatGptSendControl,
  resolveActiveChatGptComposer,
  resolveChatGptComposerRoot,
} from '../../render_prescript/src/provenance/chatgptControls';

/**
 * ChatGPT Adapter for OpenAI ChatGPT (chatgpt.com)
 *
 * This adapter provides specialized functionality for interacting with ChatGPT's
 * chat interface, including text insertion, form submission, and file attachment capabilities.
 *
 * Migrated from the legacy adapter system to the new plugin architecture.
 * Maintains compatibility with existing functionality while integrating with Zustand stores.
 */

const logger = createLogger('ChatGPTAdapter');

/** Bound for waiting on ChatGPT to render/enable the send control after a chip flush. */
const SUBMIT_READY_TIMEOUT_MS = 4000;
/** Extended bound when ChatGPT is uploading/processing a pasted text attachment card. */
const ATTACHMENT_READY_TIMEOUT_MS = 15000;
/** Delay before inserting a short companion note if an attachment-only composer keeps Send disabled. */
const ATTACHMENT_COMPANION_PROMPT_DELAY_MS = 1500;
/** Bound for waiting on ChatGPT's Stop control to clear when a tool finishes before streaming ends. */
const STOP_CLEAR_TIMEOUT_MS = 15000;
/** Re-evaluation cadence while waiting for the composer to settle. */
const SUBMIT_POLL_INTERVAL_MS = 100;
/** Brief window to confirm a synthetic button click actually triggered submission. */
const SUBMIT_VERIFY_TIMEOUT_MS = 180;
/**
 * Max characters per synthetic `paste` event.
 * ChatGPT automatically converts single large pastes (~4k-10k+ chars) into a `pasted.txt` /
 * `粘贴的文本 (1).txt` attachment card, which often leaves the composer empty and the send button
 * disabled. Keeping each paste chunk well below that threshold preserves inline text cleanly.
 */
const PASTE_CHUNK_MAX_CHARS = 2000;
/** Companion prompt used only when an attachment-only composer keeps Send disabled with empty text. */
const ATTACHMENT_COMPANION_TEXT = 'Please review the attached content and continue.';

/** Split text into lossless chunks of at most `maxChars`, preferring newline boundaries. */
function splitTextForPasteChunks(text: string, maxChars: number = PASTE_CHUNK_MAX_CHARS): string[] {
  if (text.length <= maxChars) return [text];
  const chunks: string[] = [];
  let offset = 0;
  while (offset < text.length) {
    const remaining = text.length - offset;
    if (remaining <= maxChars) {
      chunks.push(text.slice(offset));
      break;
    }
    const windowEnd = offset + maxChars;
    const lastNewline = text.lastIndexOf('\n', windowEnd - 1);
    const splitAt = lastNewline > offset + Math.floor(maxChars * 0.4) ? lastNewline + 1 : windowEnd;
    chunks.push(text.slice(offset, splitAt));
    offset = splitAt;
  }
  return chunks;
}

export class ChatGPTAdapter extends BaseAdapterPlugin {
  readonly name = 'ChatGPTAdapter';
  readonly version = '2.0.0'; // Incremented for new architecture
  readonly hostnames = ['chatgpt.com'];
  readonly capabilities: AdapterCapability[] = [
    'text-insertion',
    'form-submission',
    'file-attachment',
    'dom-manipulation'
  ];

  // CSS selectors for ChatGPT's UI elements
  // Updated selectors based on current ChatGPT interface
  private readonly selectors = {
    // Primary chat input selector (ProseMirror contenteditable)
    // Logged-out chatgpt.com renders a plain <textarea id="mobile-composer-prompt"> instead of ProseMirror.
    CHAT_INPUT: DEFAULT_CHATGPT_CHAT_INPUT_SELECTOR,
    // Submit button selectors (multiple locale & DOM fallbacks). Verified live: the send button only
    // renders once the composer has text (an empty composer shows a voice/dictation button instead).
    // Kept selectors are combinator-free so they're safe inside inputChips' target.closest() interceptor.
    SUBMIT_BUTTON: 'button[data-testid="send-button"], button[data-testid="composer-send-button"], button#composer-submit-button, button[aria-label="Send"], button[aria-label="Send prompt"], button[aria-label="Send message"], button[aria-label*="Send"], button[aria-label="发送提示"], button[aria-label="发送"], button[aria-label="发送消息"], button[aria-label*="发送"], button[aria-label*="發送"], button[aria-label*="傳送"]',
    // File upload related selectors
    FILE_UPLOAD_BUTTON: '#upload-file-btn, button[aria-label^="Add files"], button[aria-label^="添加文件"], button[aria-label*="Add photos"], button[data-testid="composer-action-file-upload"] button',
    FILE_INPUT: 'input[type="file"][multiple]',
    // Main panel and container selectors
    MAIN_PANEL: 'main, [role="region"][aria-label="Conversation"], .chat-container, [data-testid="conversation-turn-wrapper"]',
    // Drop zones for file attachment
    DROP_ZONE: '#prompt-textarea, .ProseMirror, [data-composer-body], [data-testid="composer-text-input"], .composer-parent',
    // File preview elements
    FILE_PREVIEW: '.file-preview, .attachment-preview, [data-testid="file-attachment"], [data-testid*="attachment"]',
    // Button insertion points (for MCP popover) - targeting leading area next to plus button
    BUTTON_INSERTION_CONTAINER: '[grid-area="leading"], .composer-leading-actions, [data-testid="composer-plus-btn"], button[aria-label^="Add files"], button[aria-label^="添加文件"]',
    // Alternative insertion points
    FALLBACK_INSERTION: '.composer-parent, .relative.flex.w-full.items-end, [data-testid="composer-trailing-actions"]'
  };

  // URL patterns for navigation tracking
  private lastUrl: string = '';
  private urlCheckInterval: NodeJS.Timeout | null = null;

  // State management integration
  private mcpPopoverContainer: HTMLElement | null = null;
  private mcpPopoverRoot: any = null; // Store React root to prevent multiple roots
  private mutationObserver: MutationObserver | null = null;
  private popoverCheckInterval: NodeJS.Timeout | null = null;
  
  // Setup state tracking
  private storeEventListenersSetup: boolean = false;
  private domObserversSetup: boolean = false;
  private uiIntegrationSetup: boolean = false;
  
  // Instance tracking for debugging
  private static instanceCount = 0;
  private instanceId: number;
  
  // Styling state tracking
  private chatgptStylesInjected: boolean = false;

  // Guards against overlapping submit attempts (auto-submit + chip interceptor) clicking twice.
  private submitInFlight: boolean = false;
  // Active callback invoked synchronously when flushBeforeSubmit writes chips into the editor.
  private onFlushSnapshot: ((snapshot: ComposerSnapshot | null) => void) | null = null;

  constructor() {
    super();
    ChatGPTAdapter.instanceCount++;
    this.instanceId = ChatGPTAdapter.instanceCount;
    logger.debug(`Instance #${this.instanceId} created. Total instances: ${ChatGPTAdapter.instanceCount}`);
  }

  async initialize(context: PluginContext): Promise<void> {
    // Guard against multiple initialization
    if (this.currentStatus === 'initializing' || this.currentStatus === 'active') {
      this.context?.logger.warn(`ChatGPT adapter instance #${this.instanceId} already initialized or active, skipping re-initialization`);
      return;
    }

    await super.initialize(context);
    this.context.logger.debug(`Initializing ChatGPT adapter instance #${this.instanceId}...`);

    // Initialize URL tracking
    this.lastUrl = window.location.href;
    this.setupUrlTracking();

    // Set up event listeners for the new architecture
    this.setupStoreEventListeners();
  }

  async activate(): Promise<void> {
    // Guard against multiple activation
    if (this.currentStatus === 'active') {
      this.context?.logger.warn(`ChatGPT adapter instance #${this.instanceId} already active, skipping re-activation`);
      return;
    }

    await super.activate();
    this.context.logger.debug(`Activating ChatGPT adapter instance #${this.instanceId}...`);

    // Inject ChatGPT-specific button styles
    this.injectChatGPTButtonStyles();

    // Set up DOM observers and UI integration
    this.setupDOMObservers();
    this.setupUIIntegration();

    // Emit activation event for store synchronization
    this.context.eventBus.emit('adapter:activated', {
      pluginName: this.name,
      timestamp: Date.now()
    });
  }

  async deactivate(): Promise<void> {
    // Guard against double deactivation
    if (this.currentStatus === 'inactive' || this.currentStatus === 'disabled') {
      this.context?.logger.warn('ChatGPT adapter already inactive, skipping deactivation');
      return;
    }

    await super.deactivate();
    this.context.logger.debug('Deactivating ChatGPT adapter...');

    // Clean up UI integration
    this.cleanupUIIntegration();
    this.cleanupDOMObservers();
    inputChips.teardown();

    // Reset setup flags
    this.storeEventListenersSetup = false;
    this.domObserversSetup = false;
    this.uiIntegrationSetup = false;

    // Emit deactivation event
    this.context.eventBus.emit('adapter:deactivated', {
      pluginName: this.name,
      timestamp: Date.now()
    });
  }

  async cleanup(): Promise<void> {
    await super.cleanup();
    this.context.logger.debug('Cleaning up ChatGPT adapter...');

    // Clear URL tracking interval
    if (this.urlCheckInterval) {
      clearInterval(this.urlCheckInterval);
      this.urlCheckInterval = null;
    }

    // Clear popover check interval
    if (this.popoverCheckInterval) {
      clearInterval(this.popoverCheckInterval);
      this.popoverCheckInterval = null;
    }

    // Final cleanup
    this.cleanupUIIntegration();
    this.cleanupDOMObservers();
    inputChips.teardown();

    // Remove injected ChatGPT styles
    const styleElement = document.getElementById('mcp-chatgpt-button-styles');
    if (styleElement) {
      styleElement.remove();
      this.chatgptStylesInjected = false;
    }
    
    // Reset all setup flags
    this.storeEventListenersSetup = false;
    this.domObserversSetup = false;
    this.uiIntegrationSetup = false;
    this.chatgptStylesInjected = false;
  }

  /**
   * Insert text into the ChatGPT chat input field (ProseMirror editor)
   * Enhanced with better selector handling, chipKey forwarding, and unfocused fallback insertion
   */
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

    this.context.logger.debug(`Attempting to insert text into ChatGPT chat input: ${text.substring(0, 50)}${text.length > 50 ? '...' : ''}`);

    const targetElement: HTMLElement | null =
      options?.targetElement ?? findChatGptChatInputElement(this.selectors.CHAT_INPUT);

    if (!targetElement) {
      this.context.logger.error('Could not find ChatGPT chat input element');
      this.emitExecutionFailed('insertText', 'Chat input element not found');
      return false;
    }

    try {
      if (targetElement instanceof HTMLTextAreaElement) {
        // Logged-out composer: set the value through the native setter so the page's input
        // binding sees it, then notify it.
        const before = targetElement.value;
        const next = before ? `${before}\n\n${text}` : text;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(targetElement, next);
        targetElement.dispatchEvent(new Event('input', { bubbles: true }));
        targetElement.focus();
        this.notifyFlushedSnapshot();
        this.emitExecutionCompleted('insertText', { text }, { success: true, method: 'textarea' });
        return true;
      }

      const beforeRaw = this.readDraft(targetElement);
      const beforeNormalized = this.normalizeDraft(beforeRaw);
      const attachmentsBefore = this.countComposerAttachments(targetElement);

      // ChatGPT's composer is a ProseMirror contenteditable. A synthetic InputEvent or direct
      // innerHTML write is NOT reliably reconciled into ProseMirror's internal document state
      // (it can look right in the DOM yet submit empty). Instead we drive PM's native paste
      // handler first: move the caret to the end (so we append after any user-typed text), let
      // PM's selectionchange observer adopt the DOM caret, then dispatch a paste ClipboardEvent.
      const originHref = window.location.href;
      const sessionId = getCurrentConversationSessionId();
      const isStillSameTarget = (): boolean =>
        targetElement.isConnected &&
        isSameConversationContext(originHref, window.location.href, sessionId) &&
        (!!options?.targetElement || this.getChipAnchors()?.input === targetElement);

      this.placeCaretAtEnd(targetElement);
      // Give ProseMirror a tick to adopt the DOM caret before we paste into it.
      await new Promise(r => setTimeout(r, 40));

      if (!isStillSameTarget()) return false;

      let insertMethod = 'prosemirror-paste';
      const chunks = splitTextForPasteChunks(text, PASTE_CHUNK_MAX_CHARS);
      let convertedToAttachment = false;
      let accepted = false;

      for (let i = 0; i < chunks.length; i++) {
        if (i > 0) {
          this.placeCaretAtEnd(targetElement);
        }
        if (!isStillSameTarget()) return false;

        const chunkBefore = this.normalizeDraft(this.readDraft(targetElement));
        const chunkAttachmentsBefore = this.countComposerAttachments(targetElement);
        const dataTransfer = new DataTransfer();
        dataTransfer.setData('text/plain', chunks[i]!);
        targetElement.dispatchEvent(
          new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dataTransfer,
          }),
        );

        // Give ProseMirror time to commit each paste transaction before the next chunk.
        await new Promise(r => setTimeout(r, i === chunks.length - 1 ? 50 : 25));
        if (!isStillSameTarget()) return false;

        const chunkAttachmentsAfter = this.countComposerAttachments(targetElement);
        if (chunkAttachmentsAfter > chunkAttachmentsBefore) {
          convertedToAttachment = true;
          accepted = true;
          insertMethod = 'prosemirror-paste-attachment';
          break;
        }

        const chunkAfter = this.normalizeDraft(this.readDraft(targetElement));
        if (chunkAfter.length <= chunkBefore.length) {
          // First chunk was a no-op -> break out to execCommand / beforeinput fallbacks.
          if (i === 0) {
            accepted = false;
            break;
          }
          // Later chunk did not append via paste -> retry remaining text via execCommand.
          const remainder = chunks.slice(i).join('');
          this.placeCaretAtEnd(targetElement);
          try {
            if (typeof document.execCommand === 'function') {
              document.execCommand('insertText', false, remainder);
            }
          } catch {
            // ignore
          }
          await new Promise(r => setTimeout(r, 40));
          if (!isStillSameTarget()) return false;
          accepted = this.didComposerAcceptInsert(targetElement, beforeNormalized, attachmentsBefore);
          if (accepted) insertMethod = 'prosemirror-paste+execCommand';
          break;
        }

        accepted = true;
        if (chunks.length > 1) {
          insertMethod = 'prosemirror-chunked-paste';
        }
      }

      if (!accepted && !convertedToAttachment) {
        accepted = this.didComposerAcceptInsert(targetElement, beforeNormalized, attachmentsBefore);
      }

      // Fallback 1: when the Electron Chat WebContentsView is unfocused (e.g. focus in ControlSidebar
      // or background tab), ProseMirror may ignore a synthetic paste event. Retry via execCommand.
      if (!accepted) {
        this.placeCaretAtEnd(targetElement);
        const toInsert = beforeNormalized && !text.startsWith('\n') ? `\n\n${text}` : text;
        try {
          if (typeof document.execCommand === 'function') {
            document.execCommand('insertText', false, toInsert);
          }
        } catch {
          // Ignore deprecated execCommand errors and continue to beforeinput fallback
        }
        await new Promise(r => setTimeout(r, 40));
        if (!isStillSameTarget()) return false;
        accepted = this.didComposerAcceptInsert(targetElement, beforeNormalized, attachmentsBefore);
        if (accepted) insertMethod = 'execCommand-insertText';
      }

      // Fallback 2: synthetic beforeinput / Trusted-Types-safe paragraph DOM write + input event
      if (!accepted) {
        const toInsert = beforeNormalized && !text.startsWith('\n') ? `\n\n${text}` : text;
        this.placeCaretAtEnd(targetElement);
        try {
          targetElement.dispatchEvent(
            new InputEvent('beforeinput', {
              inputType: 'insertText',
              data: toInsert,
              bubbles: true,
              cancelable: true,
            }),
          );
        } catch {
          // InputEvent constructor may reject certain init properties in older engines
        }
        await new Promise(r => setTimeout(r, 30));
        if (!isStillSameTarget()) return false;
        accepted = this.didComposerAcceptInsert(targetElement, beforeNormalized, attachmentsBefore);
        if (accepted) {
          insertMethod = 'beforeinput-insertText';
        } else {
          this.appendTextParagraphsSafely(targetElement, toInsert, beforeNormalized.length === 0);
          targetElement.dispatchEvent(
            new InputEvent('input', {
              inputType: 'insertText',
              data: toInsert,
              bubbles: true,
            }),
          );
          targetElement.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise(r => setTimeout(r, 40));
          if (!isStillSameTarget()) return false;
          accepted = this.didComposerAcceptInsert(targetElement, beforeNormalized, attachmentsBefore);
          if (accepted) insertMethod = 'dom-paragraph-fallback';
        }
      }

      if (!accepted) {
        this.context.logger.error('ChatGPT insertText no-op: ProseMirror content did not grow after paste and fallbacks');
        this.emitExecutionFailed('insertText', 'ProseMirror did not accept inserted text');
        return false;
      }

      this.notifyFlushedSnapshot();

      const after = this.readDraft(targetElement);
      // Emit success event to the new event system
      this.emitExecutionCompleted(
        'insertText',
        { text },
        {
          success: true,
          method: insertMethod,
          originalLength: beforeRaw.length,
          newLength: text.length,
          totalLength: after.length,
        },
      );

      this.context.logger.debug(
        `Text inserted successfully via ${insertMethod}. Original: ${beforeRaw.length}, Added: ${text.length}, Total: ${after.length}`,
      );
      return true;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.context.logger.error(`Error inserting text into ChatGPT chat input: ${errorMessage}`);
      this.emitExecutionFailed('insertText', errorMessage);
      return false;
    }
  }

  getChipAnchors(): ChipAnchors | null {
    const input = findChatGptChatInputElement(this.selectors.CHAT_INPUT);
    if (!input) return null;
    // The <form> wraps both the ProseMirror input and the action buttons (plus/send) and has
    // overflow: visible, so prepending the chip bar sits it above the input without being clipped.
    const form = input.closest('form');
    // The logged-out composer form is a grid with named areas; an extra child reflows it, so
    // put the chip bar just above the form instead.
    const container = (form?.matches('[data-logged-out]') ? form.parentElement : form ?? input.parentElement) as HTMLElement | null;
    if (!container) return null;
    return { input, container, submitButtonSelector: this.selectors.SUBMIT_BUTTON };
  }

  /**
   * Chip-click interception: recognize the active composer's real Send control across locales
   * while rejecting Stop / Voice / Dictation / Plus / Think controls.
   */
  matchesNativeSendControl(target: EventTarget | null): boolean {
    const element = target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;
    if (!element) return false;

    const control = element.closest('button');
    if (!(control instanceof HTMLButtonElement)) return false;

    const composer = resolveActiveChatGptComposer(this.selectors.CHAT_INPUT);
    if (!composer || !composer.root.contains(control)) return false;
    if (
      !looksLikeChatGptSendControl(control, {
        extraSelector: this.selectors.SUBMIT_BUTTON,
        composerRoot: composer.root,
      })
    ) {
      return false;
    }
    return !isChatGptControlDisabled(control);
  }

  /** True while ChatGPT's active composer displays a visible Stop streaming control. */
  isGenerating(): boolean {
    const composer = resolveActiveChatGptComposer(this.selectors.CHAT_INPUT);
    if (!composer) return false;
    return findVisibleChatGptStopControl(composer.root) !== null;
  }

  /** Capture URL, connected editor node, and draft text for edit/navigation detection. */
  captureComposerSnapshot(): ComposerSnapshot | null {
    const composer = resolveActiveChatGptComposer(this.selectors.CHAT_INPUT);
    if (!composer) return null;
    return {
      href: window.location.href,
      input: composer.input,
      draft: this.readDraft(composer.input),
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

  /**
   * Submit the current text in the ChatGPT chat input.
   *
   * State-aware submission lifecycle:
   *  - prevents concurrent double-submissions with `submitInFlight`;
   *  - waits for any active Stop control to clear *before* flushing chips so tool results
   *    finishing at the tail end of streaming are not expanded prematurely and abandoned;
   *  - flushes pending chips and polls briefly inside the active composer for a visible,
   *    enabled, locale-agnostic Send control (strictly excluding Stop / Voice / Dictation);
   *  - verifies submission actually took effect after clicking, falling back to `requestSubmit`
   *    or Enter-key dispatch only when the click was a verified no-op.
   */
  async submitForm(options?: {
    formElement?: HTMLFormElement;
    readinessTimeoutMs?: number;
    canProceed?: () => boolean;
    composerSnapshot?: ComposerSnapshot;
    onChipsFlushed?: (snapshot: ComposerSnapshot | null) => void;
    submissionKind?: 'user' | 'tool-result' | 'recovery';
  }): Promise<boolean> {
    if (this.submitInFlight) {
      this.context.logger.debug('ChatGPT submit already in flight; ignoring re-entrant call');
      return false;
    }
    this.submitInFlight = true;

    try {
      const originHref = window.location.href;
      const sessionId = getCurrentConversationSessionId();
      const initialComposer = resolveActiveChatGptComposer(this.selectors.CHAT_INPUT);
      const composerInput = initialComposer?.input ?? null;
      const canSend = () =>
        !!composerInput &&
        composerInput.isConnected &&
        findChatGptChatInputElement(this.selectors.CHAT_INPUT) === composerInput &&
        isSameConversationContext(originHref, window.location.href, sessionId) &&
        (options?.canProceed?.() ?? true);

      inputChips.reconcileToolResultChips(originHref);
      if (!canSend()) return false;
      if (options?.composerSnapshot) {
        const preChange = this.getComposerChange(options.composerSnapshot);
        if (preChange) {
          this.context.logger.debug(`ChatGPT submit aborted before flush (${preChange})`);
          return false;
        }
      }

      // Wait for an active Stop control to clear *before* flushing chips so a fast local tool
      // finishing while ChatGPT is still closing its stream does not expand chips and give up.
      if (initialComposer && findVisibleChatGptStopControl(initialComposer.root)) {
        const preSnapshot: ComposerSnapshot = options?.composerSnapshot ?? {
          href: window.location.href,
          input: composerInput!,
          draft: this.readDraft(composerInput!),
        };
        const stopWaitMs = options?.readinessTimeoutMs !== undefined
          ? Math.max(0, options.readinessTimeoutMs)
          : STOP_CLEAR_TIMEOUT_MS;
        const stopDeadline = Date.now() + stopWaitMs;
        while (true) {
          if (!canSend()) return false;
          const changed = this.getComposerChange(preSnapshot);
          if (changed) {
            this.context.logger.debug(`ChatGPT submit aborted while waiting for stream end (${changed})`);
            return false;
          }
          const root = resolveChatGptComposerRoot(composerInput!);
          if (!root.isConnected || !root.contains(composerInput!)) return false;
          if (!findVisibleChatGptStopControl(root)) break;
          const remaining = stopDeadline - Date.now();
          if (remaining <= 0) {
            this.context.logger.warn('ChatGPT is still generating (stop control present); deferring submit');
            this.emitExecutionFailed('submitForm', 'ChatGPT is still generating');
            return false;
          }
          await new Promise(resolve => setTimeout(resolve, Math.min(SUBMIT_POLL_INTERVAL_MS, remaining)));
        }
      }

      if (!canSend()) return false;

      const attachmentsBeforeFlush = this.countComposerAttachments(composerInput!);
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

      this.context.logger.debug('Attempting to submit ChatGPT chat input');

      if (!canSend()) return false;

      const expectedSnapshot: ComposerSnapshot =
        flushedSnapshot ??
        options?.composerSnapshot ?? {
          href: window.location.href,
          input: composerInput!,
          draft: this.readDraft(composerInput!),
        };
      const initialAttachments = this.countComposerAttachments(composerInput!);
      if (
        initialAttachments > attachmentsBeforeFlush &&
        expectedSnapshot.draft.trim() &&
        !this.normalizeDraft(this.readDraft(composerInput!))
      ) {
        // ChatGPT asynchronously converted the flushed text into a `pasted.txt` /
        // `粘贴的文本 (1).txt` attachment during the 300ms chip-flush settle window.
        expectedSnapshot.draft = '';
      }
      const postFlushChange = this.getComposerChange(expectedSnapshot);
      if (postFlushChange) {
        this.context.logger.debug(`ChatGPT submit aborted after chip flush (${postFlushChange})`);
        return false;
      }

      const baseTimeoutMs = options?.readinessTimeoutMs !== undefined
        ? Math.max(0, options.readinessTimeoutMs)
        : SUBMIT_READY_TIMEOUT_MS;
      const initialTimeoutMs =
        options?.readinessTimeoutMs === undefined && initialAttachments > 0
          ? Math.max(baseTimeoutMs, ATTACHMENT_READY_TIMEOUT_MS)
          : baseTimeoutMs;
      let deadline = Date.now() + initialTimeoutMs;
      let extendedForAttachment = initialAttachments > 0;
      let sawStopControl = false;
      let attachmentDisabledSince: number | null = null;
      let companionTextInserted = false;

      while (true) {
        if (!canSend()) return false;
        const root = resolveChatGptComposerRoot(composerInput!);
        if (!root.isConnected || !root.contains(composerInput!)) return false;

        const currentAttachments = this.countComposerAttachments(composerInput!);
        if (
          currentAttachments > 0 &&
          !extendedForAttachment &&
          options?.readinessTimeoutMs === undefined
        ) {
          // ChatGPT asynchronously converted the flushed text into a `pasted.txt` /
          // `粘贴的文本 (1).txt` attachment card; extend readiness window for upload completion
          // and adopt the post-conversion empty draft so we don't abort as a "user edit".
          extendedForAttachment = true;
          deadline = Math.max(deadline, Date.now() + ATTACHMENT_READY_TIMEOUT_MS);
          const currentDraftNow = this.normalizeDraft(this.readDraft(composerInput!));
          if (!currentDraftNow && expectedSnapshot.draft.trim()) {
            expectedSnapshot.draft = '';
          }
        }

        const changed = this.getComposerChange(expectedSnapshot);
        if (changed) {
          this.context.logger.debug(`ChatGPT submit aborted while waiting for send button (${changed})`);
          return false;
        }

        if (findVisibleChatGptStopControl(root)) {
          sawStopControl = true;
          attachmentDisabledSince = null;
        } else {
          sawStopControl = false;
          const submitButton = findUsableChatGptSendControl(root, this.selectors.SUBMIT_BUTTON);
          if (submitButton) {
            if (!canSend()) return false;
            const lateChange = this.getComposerChange(expectedSnapshot);
            if (lateChange) return false;

            const draftBeforeClick = this.normalizeDraft(this.readDraft(composerInput!));
            const attachmentsBeforeClick = this.countComposerAttachments(composerInput!);
            const hrefBeforeClick = window.location.href;

            submitButton.click();

            const observedClick = await this.waitForSubmissionEffect(
              composerInput!,
              root,
              submitButton,
              draftBeforeClick,
              attachmentsBeforeClick,
              hrefBeforeClick,
              SUBMIT_VERIFY_TIMEOUT_MS,
            );

            let method = 'submitButton.click';
            if (!observedClick && canSend() && !this.getComposerChange(expectedSnapshot) && !findVisibleChatGptStopControl(root)) {
              // Synthetic click had zero effect (e.g. React form handler requires Enter or SubmitEvent).
              const fallbackMethod = await this.tryFallbackSubmission(
                composerInput!,
                root,
                submitButton,
                draftBeforeClick,
                attachmentsBeforeClick,
                hrefBeforeClick,
              );
              if (fallbackMethod) {
                method = fallbackMethod;
              }
            }

            this.emitExecutionCompleted(
              'submitForm',
              {
                formElement: options?.formElement?.tagName || 'unknown',
              },
              {
                success: true,
                method,
                buttonId: submitButton.id || submitButton.getAttribute('data-testid') || 'composer-send',
              },
            );

            this.context.logger.debug(`ChatGPT chat input submitted successfully via ${method}`);
            return true;
          }

          // Attachment-only empty-composer unlock: when ChatGPT holds an attachment card
          // (such as `粘贴的文本 (1).txt`) with an empty text box and keeps the Send button
          // disabled, insert a minimal companion prompt once to unlock submission.
          const disabledSend = findVisibleChatGptDisabledSendControl(root, this.selectors.SUBMIT_BUTTON);
          if (
            currentAttachments > 0 &&
            disabledSend &&
            !companionTextInserted &&
            this.normalizeDraft(this.readDraft(composerInput!)).length === 0
          ) {
            if (attachmentDisabledSince === null) {
              attachmentDisabledSince = Date.now();
            } else if (Date.now() - attachmentDisabledSince >= ATTACHMENT_COMPANION_PROMPT_DELAY_MS) {
              companionTextInserted = true;
              const unlocked = await this.insertText(ATTACHMENT_COMPANION_TEXT, {
                targetElement: composerInput!,
                bypassChips: true,
              });
              if (unlocked) {
                expectedSnapshot.draft = this.readDraft(composerInput!);
              }
            }
          } else {
            attachmentDisabledSince = null;
          }
        }

        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await new Promise(resolve => setTimeout(resolve, Math.min(SUBMIT_POLL_INTERVAL_MS, remaining)));
      }

      // Final fallback when no send button matched after polling, composer is idle (no Stop button),
      // and there is actual content to submit.
      if (!sawStopControl && canSend() && !this.getComposerChange(expectedSnapshot)) {
        const root = resolveChatGptComposerRoot(composerInput!);
        const draftBeforeFallback = this.normalizeDraft(this.readDraft(composerInput!));
        const attachmentsBeforeFallback = this.countComposerAttachments(composerInput!);
        const hrefBeforeFallback = window.location.href;
        if (draftBeforeFallback.length > 0 || attachmentsBeforeFallback > 0) {
          const fallbackMethod = await this.tryFallbackSubmission(
            composerInput!,
            root,
            null,
            draftBeforeFallback,
            attachmentsBeforeFallback,
            hrefBeforeFallback,
          );
          if (fallbackMethod) {
            this.emitExecutionCompleted(
              'submitForm',
              { formElement: options?.formElement?.tagName || 'unknown' },
              { success: true, method: fallbackMethod },
            );
            this.context.logger.debug(`ChatGPT chat input submitted via fallback (${fallbackMethod})`);
            return true;
          }
        }
      }

      const reason = sawStopControl ? 'ChatGPT is generating (stop control present)' : 'Could not find usable ChatGPT submit button';
      this.context.logger.error(reason);
      this.emitExecutionFailed('submitForm', reason);
      return false;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.context.logger.error(`Error submitting ChatGPT chat input: ${errorMessage}`);
      this.emitExecutionFailed('submitForm', errorMessage);
      return false;
    } finally {
      this.submitInFlight = false;
    }
  }

  private readDraft(input: HTMLElement): string {
    return readEditableText(input);
  }

  private normalizeDraft(text: string): string {
    return text.replace(/\s+/g, ' ').trim();
  }

  private countComposerAttachments(input: HTMLElement): number {
    const scope = resolveChatGptComposerRoot(input);
    return countChatGptComposerAttachments(scope, input, this.selectors.FILE_PREVIEW);
  }

  private didComposerAcceptInsert(
    input: HTMLElement,
    beforeNormalized: string,
    attachmentsBefore: number,
  ): boolean {
    const afterNormalized = this.normalizeDraft(this.readDraft(input));
    if (afterNormalized.length > beforeNormalized.length) return true;
    return this.countComposerAttachments(input) > attachmentsBefore;
  }

  private notifyFlushedSnapshot(): void {
    if (!this.onFlushSnapshot) return;
    const callback = this.onFlushSnapshot;
    this.onFlushSnapshot = null;
    callback(this.captureComposerSnapshot());
  }

  private placeCaretAtEnd(targetElement: HTMLElement): void {
    try {
      targetElement.focus({ preventScroll: true });
    } catch {
      targetElement.focus();
    }
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    const lastBlock = targetElement.lastElementChild;
    if (lastBlock && (lastBlock.tagName === 'P' || lastBlock.tagName === 'DIV')) {
      range.selectNodeContents(lastBlock);
    } else {
      range.selectNodeContents(targetElement);
    }
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  }

  /**
   * Trusted-Types-safe paragraph fallback when both synthetic paste and execCommand no-op
   * (zero innerHTML usage).
   */
  private appendTextParagraphsSafely(targetElement: HTMLElement, text: string, wasEmpty: boolean): void {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (wasEmpty) {
      while (targetElement.firstChild) {
        targetElement.removeChild(targetElement.firstChild);
      }
    }
    const fragment = document.createDocumentFragment();
    for (const line of lines) {
      const p = document.createElement('p');
      if (line.length > 0) {
        p.textContent = line;
      } else {
        p.appendChild(document.createElement('br'));
      }
      fragment.appendChild(p);
    }
    targetElement.appendChild(fragment);
  }

  private isSubmissionObserved(
    composerInput: HTMLElement,
    root: Element,
    clickedButton: HTMLButtonElement | null,
    draftBefore: string,
    attachmentsBefore: number,
    hrefBefore: string,
  ): boolean {
    if (!composerInput.isConnected || window.location.href !== hrefBefore) return true;
    if (findVisibleChatGptStopControl(root) !== null) return true;
    if (draftBefore.length > 0) {
      const currentDraft = this.normalizeDraft(this.readDraft(composerInput));
      if (currentDraft !== draftBefore) return true;
    }
    if (attachmentsBefore > 0 && this.countComposerAttachments(composerInput) < attachmentsBefore) {
      return true;
    }
    if (clickedButton) {
      if (!clickedButton.isConnected || isChatGptControlDisabled(clickedButton) || !isChatGptElementVisible(clickedButton)) {
        return true;
      }
    }
    return false;
  }

  private async waitForSubmissionEffect(
    composerInput: HTMLElement,
    root: Element,
    clickedButton: HTMLButtonElement | null,
    draftBefore: string,
    attachmentsBefore: number,
    hrefBefore: string,
    timeoutMs: number,
  ): Promise<boolean> {
    if (this.isSubmissionObserved(composerInput, root, clickedButton, draftBefore, attachmentsBefore, hrefBefore)) {
      return true;
    }
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 45));
      if (this.isSubmissionObserved(composerInput, root, clickedButton, draftBefore, attachmentsBefore, hrefBefore)) {
        return true;
      }
    }
    return false;
  }

  private dispatchEnterSubmit(composerInput: HTMLElement): void {
    try {
      composerInput.focus({ preventScroll: true });
    } catch {
      composerInput.focus();
    }
    const eventInit: KeyboardEventInit = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    composerInput.dispatchEvent(new KeyboardEvent('keydown', eventInit));
    composerInput.dispatchEvent(new KeyboardEvent('keyup', eventInit));
  }

  private async tryFallbackSubmission(
    composerInput: HTMLElement,
    root: Element,
    submitButton: HTMLButtonElement | null,
    draftBefore: string,
    attachmentsBefore: number,
    hrefBefore: string,
  ): Promise<string | null> {
    // Prefer ProseMirror's native Enter-to-submit keydown first (never triggers native browser
    // form navigation/reload like form.requestSubmit() can when a form has no onSubmit handler).
    this.dispatchEnterSubmit(composerInput);
    const enterOk = await this.waitForSubmissionEffect(
      composerInput,
      root,
      submitButton,
      draftBefore,
      attachmentsBefore,
      hrefBefore,
      200,
    );
    if (enterOk) return 'enterKey';

    // Secondary fallback: synthetic submit event only invokes JS/React listeners without
    // triggering a full-page browser navigation if uncanceled.
    const form = composerInput.closest('form');
    if (form) {
      try {
        form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
        const formOk = await this.waitForSubmissionEffect(
          composerInput,
          root,
          submitButton,
          draftBefore,
          attachmentsBefore,
          hrefBefore,
          150,
        );
        if (formOk) return 'form.submitEvent';
      } catch {
        // Ignore SubmitEvent construction failures on constrained environments
      }
    }

    return null;
  }

  /**
   * Attach a file to the ChatGPT chat input
   * Enhanced with better error handling and integration with new architecture
   */
  async attachFile(file: File, options?: { inputElement?: HTMLInputElement }): Promise<boolean> {
    this.context.logger.debug(`Attempting to attach file: ${file.name} (${file.size} bytes, ${file.type})`);

    try {
      // Validate file before attempting attachment
      if (!file || file.size === 0) {
        this.emitExecutionFailed('attachFile', 'Invalid file: file is empty or null');
        return false;
      }

      // Check if file upload is supported on current page
      if (!this.supportsFileUpload()) {
        this.emitExecutionFailed('attachFile', 'File upload not supported on current page');
        return false;
      }

      // Try to find file input element
      let fileInput: HTMLInputElement | null = options?.inputElement || null;
      
      if (!fileInput) {
        fileInput = document.querySelector(this.selectors.FILE_INPUT) as HTMLInputElement;
      }

      if (fileInput) {
        // Use the direct file input approach
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(file);
        fileInput.files = dataTransfer.files;

        // Trigger change event
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        // Fallback to drag-drop simulation
        const success = await this.simulateFileDrop(file);
        if (!success) {
          this.emitExecutionFailed('attachFile', 'Failed to simulate file drop');
          return false;
        }
      }

      // Check for file preview to confirm success
      const previewFound = await this.checkFilePreview();

      if (previewFound) {
        this.emitExecutionCompleted('attachFile', {
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size,
          inputElement: options?.inputElement?.tagName || 'unknown'
        }, {
          success: true,
          previewFound: true,
          method: fileInput ? 'file-input' : 'drag-drop-simulation'
        });
        this.context.logger.debug(`File attached successfully: ${file.name}`);
        return true;
      } else {
        // Still consider it successful even if preview not found (optimistic)
        this.emitExecutionCompleted('attachFile', {
          fileName: file.name,
          fileType: file.type,
          fileSize: file.size
        }, {
          success: true,
          previewFound: false,
          method: fileInput ? 'file-input' : 'drag-drop-simulation'
        });
        this.context.logger.debug(`File attachment initiated (preview not confirmed): ${file.name}`);
        return true;
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.context.logger.error(`Error attaching file to ChatGPT: ${errorMessage}`);
      this.emitExecutionFailed('attachFile', errorMessage);
      return false;
    }
  }

  /**
   * Check if the current page/URL is supported by this adapter
   * Enhanced with better pattern matching and logging
   */
  isSupported(): boolean | Promise<boolean> {
    const currentHost = window.location.hostname;
    const currentUrl = window.location.href;

    this.context.logger.debug(`Checking if ChatGPT adapter supports: ${currentUrl}`);

    // Check hostname first
    const isChatGPTHost = this.hostnames.some(hostname => {
      if (typeof hostname === 'string') {
        return currentHost.includes(hostname);
      }
      // hostname is RegExp if it's not a string
      return (hostname as RegExp).test(currentHost);
    });

    if (!isChatGPTHost) {
      this.context.logger.debug(`Host ${currentHost} not supported by ChatGPT adapter`);
      return false;
    }

    // Check if we're on a supported ChatGPT page
    const supportedPatterns = [
      /^https:\/\/chatgpt\.com\/$/,           // Main page
      /^https:\/\/chatgpt\.com\/c\/.*/,      // Specific conversations
      /^https:\/\/chatgpt\.com\/g\/.*/,      // Custom GPTs
      /^https:\/\/chatgpt\.com\/\?.*/        // Chat with query params
    ];

    const isSupported = supportedPatterns.some(pattern => pattern.test(currentUrl));

    if (isSupported) {
      this.context.logger.debug(`ChatGPT adapter supports current page: ${currentUrl}`);
    } else {
      this.context.logger.debug(`URL pattern not supported: ${currentUrl}`);
    }

    return isSupported;
  }

  /**
   * Check if file upload is supported on the current page
   * Enhanced with multiple selector checking and better detection
   */
  supportsFileUpload(): boolean {
    this.context.logger.debug('Checking file upload support for ChatGPT');

    // Check for drop zones
    const dropZoneSelectors = this.selectors.DROP_ZONE.split(', ');
    for (const selector of dropZoneSelectors) {
      const dropZone = document.querySelector(selector.trim());
      if (dropZone) {
        this.context.logger.debug(`Found drop zone with selector: ${selector.trim()}`);
        return true;
      }
    }

    // Check for file upload buttons
    const uploadButtonSelectors = this.selectors.FILE_UPLOAD_BUTTON.split(', ');
    for (const selector of uploadButtonSelectors) {
      const uploadButton = document.querySelector(selector.trim());
      if (uploadButton) {
        this.context.logger.debug(`Found upload button with selector: ${selector.trim()}`);
        return true;
      }
    }

    // Check for file input elements
    const fileInput = document.querySelector(this.selectors.FILE_INPUT);
    if (fileInput) {
      this.context.logger.debug('Found file input element');
      return true;
    }

    this.context.logger.debug('No file upload support detected');
    return false;
  }

  // Private helper methods

  /**
   * Get ChatGPT-specific button styles that match the composer button design
   * Based on ChatGPT's current design system with dark/light theme support
   */
  private getChatGPTButtonStyles(): string {
    return `
      /* ChatGPT MCP Button Styles - Matching composer-btn design */
      .mcp-chatgpt-button-base {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        position: relative;
        box-sizing: border-box;
        min-width: 36px;
        height: 36px;
        padding: 8px;
        margin: 0 2px;
        border: none;
        border-radius: 8px;
        background: transparent;
        color: #8e8ea0;
        font-family: "Söhne", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, Cantarell, "Noto Sans", sans-serif;
        font-size: 14px;
        font-weight: 500;
        line-height: 20px;
        text-decoration: none;
        cursor: pointer;
        transition: all 0.15s ease;
        overflow: hidden;
        user-select: none;
        -webkit-tap-highlight-color: transparent;
        outline: none;
        text-align: center;
        white-space: nowrap;
      }

      /* Hover state - matches ChatGPT's composer button hover */
      .mcp-chatgpt-button-base:hover {
        background-color: rgba(142, 142, 160, 0.1);
        color: #acacbe;
      }

      /* Active/pressed state */
      .mcp-chatgpt-button-base:active {
        background-color: rgba(142, 142, 160, 0.15);
        transform: scale(0.98);
      }

      /* Focus state for accessibility */
      .mcp-chatgpt-button-base:focus-visible {
        outline: 2px solid #1e90ff;
        outline-offset: 2px;
      }

      /* Active toggle state - matches ChatGPT's active button state */
      .mcp-chatgpt-button-base.mcp-button-active {
        background-color: rgba(30, 144, 255, 0.1);
        color: #1e90ff;
      }

      .mcp-chatgpt-button-base.mcp-button-active:hover {
        background-color: rgba(30, 144, 255, 0.15);
      }

      /* Button content container */
      .mcp-chatgpt-button-content {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        position: relative;
        z-index: 1;
      }

      /* Text styling to match ChatGPT's typography */
      .mcp-chatgpt-button-text {
        font-size: 14px;
        font-weight: 500;
        line-height: 20px;
        white-space: nowrap;
      }

      /* Icon styling matching ChatGPT's icon system */
      .mcp-chatgpt-button-base .mcp-button-icon {
        width: 20px;
        height: 20px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: 20px;
        line-height: 1;
        flex-shrink: 0;
      }

      /* Dark mode support - ChatGPT's dark theme */
      @media (prefers-color-scheme: dark) {
        .mcp-chatgpt-button-base {
          color: #c5c5d2;
        }

        .mcp-chatgpt-button-base:hover {
          background-color: rgba(197, 197, 210, 0.1);
          color: #ececf1;
        }

        .mcp-chatgpt-button-base:active {
          background-color: rgba(197, 197, 210, 0.15);
        }

        .mcp-chatgpt-button-base.mcp-button-active {
          background-color: rgba(30, 144, 255, 0.15);
          color: #4da6ff;
        }

        .mcp-chatgpt-button-base.mcp-button-active:hover {
          background-color: rgba(30, 144, 255, 0.2);
        }
      }

      /* High contrast mode support */
      @media (prefers-contrast: high) {
        .mcp-chatgpt-button-base {
          border: 1px solid currentColor;
        }

        .mcp-chatgpt-button-base:focus-visible {
          outline-width: 3px;
        }
      }

      /* Reduced motion support */
      @media (prefers-reduced-motion: reduce) {
        .mcp-chatgpt-button-base {
          transition: none;
        }

        .mcp-chatgpt-button-base:active {
          transform: none;
        }
      }

      /* Integration with ChatGPT's composer layout */
      [data-testid="composer-footer-actions"] .mcp-chatgpt-button-base,
      .composer-footer-actions .mcp-chatgpt-button-base,
      [grid-area="leading"] .mcp-chatgpt-button-base {
        margin: 0 4px;
      }

      /* Specific styling for leading area placement next to plus button */
      [grid-area="leading"] .mcp-chatgpt-button-base {
        margin-left: 8px;
        margin-right: 4px;
      }

      /* Ensure proper stacking with ChatGPT's UI elements */
      .mcp-chatgpt-button-base {
        position: relative;
        z-index: 1;
      }

      /* Responsive design for mobile */
      @media (max-width: 768px) {
        .mcp-chatgpt-button-base {
          min-width: 32px;
          height: 32px;
          padding: 6px;
        }

        .mcp-chatgpt-button-base .mcp-button-icon {
          width: 18px;
          height: 18px;
          font-size: 18px;
        }

        .mcp-chatgpt-button-text {
          font-size: 13px;
        }
      }

      /* Tooltip styling for better UX */
      .mcp-chatgpt-button-base[title]:hover::after {
        content: attr(title);
        position: absolute;
        bottom: 100%;
        left: 50%;
        transform: translateX(-50%);
        background: rgba(0, 0, 0, 0.8);
        color: white;
        padding: 4px 8px;
        border-radius: 4px;
        font-size: 12px;
        white-space: nowrap;
        z-index: 1000;
        pointer-events: none;
        margin-bottom: 4px;
      }

      /* Ensure button looks consistent with ChatGPT's composer */
      .relative.flex.w-full.items-end .mcp-chatgpt-button-base {
        align-self: flex-end;
        margin-bottom: 2px;
      }
    `;
  }

  /**
   * Inject ChatGPT-specific button styles into the page
   */
  private injectChatGPTButtonStyles(): void {
    if (this.chatgptStylesInjected) {
      this.context.logger.debug('ChatGPT button styles already injected, skipping');
      return;
    }

    try {
      const styleId = 'mcp-chatgpt-button-styles';
      const existingStyles = document.getElementById(styleId);
      if (existingStyles) {
        existingStyles.remove();
      }

      const styleElement = document.createElement('style');
      styleElement.id = styleId;
      styleElement.textContent = this.getChatGPTButtonStyles();
      document.head.appendChild(styleElement);

      this.chatgptStylesInjected = true;
      this.context.logger.debug('ChatGPT button styles injected successfully');
    } catch (error) {
      this.context.logger.error('Failed to inject ChatGPT button styles:', error);
    }
  }

  private setupUrlTracking(): void {
    if (!this.urlCheckInterval) {
      this.urlCheckInterval = setInterval(() => {
        const currentUrl = window.location.href;
        if (currentUrl !== this.lastUrl) {
          this.context.logger.debug(`URL changed from ${this.lastUrl} to ${currentUrl}`);

          // Emit page changed event
          if (this.onPageChanged) {
            this.onPageChanged(currentUrl, this.lastUrl);
          }

          this.lastUrl = currentUrl;
        }
      }, 1000); // Check every second
    }
  }

  // New architecture integration methods

  private setupStoreEventListeners(): void {
    if (this.storeEventListenersSetup) {
      this.context.logger.warn(`Store event listeners already set up for instance #${this.instanceId}, skipping`);
      return;
    }

    this.context.logger.debug(`Setting up store event listeners for ChatGPT adapter instance #${this.instanceId}`);

    // Listen for tool execution events from the store
    this.context.eventBus.on('tool:execution-completed', (data) => {
      this.context.logger.debug('Tool execution completed:', data);
      // Handle auto-actions based on store state
      this.handleToolExecutionCompleted(data);
    });

    // Listen for UI state changes
    this.context.eventBus.on('ui:sidebar-toggle', (data) => {
      this.context.logger.debug('Sidebar toggled:', data);
    });

    this.storeEventListenersSetup = true;
  }

  private setupDOMObservers(): void {
    if (this.domObserversSetup) {
      this.context.logger.warn(`DOM observers already set up for instance #${this.instanceId}, skipping`);
      return;
    }

    this.context.logger.debug(`Setting up DOM observers for ChatGPT adapter instance #${this.instanceId}`);

    // Set up mutation observer to detect page changes and re-inject UI if needed
    this.mutationObserver = new MutationObserver((mutations) => {
      let shouldReinject = false;

      mutations.forEach((mutation) => {
        if (mutation.type === 'childList') {
          // Check if our MCP popover was removed
          if (!document.getElementById('mcp-popover-container')) {
            shouldReinject = true;
          }
        }
      });

      if (shouldReinject) {
        // Only attempt re-injection if we can find an insertion point
        const insertionPoint = this.findButtonInsertionPoint();
        if (insertionPoint) {
          this.context.logger.debug('MCP popover removed, attempting to re-inject');
          this.setupUIIntegration();
        }
      }
    });

    // Start observing
    this.mutationObserver.observe(document.body, {
      childList: true,
      subtree: true
    });
    
    this.domObserversSetup = true;
  }

  private setupUIIntegration(): void {
    // Allow multiple calls for UI integration (for re-injection after page changes)
    // but log it for debugging
    if (this.uiIntegrationSetup) {
      this.context.logger.debug(`UI integration already set up for instance #${this.instanceId}, re-injecting for page changes`);
    } else {
      this.context.logger.debug(`Setting up UI integration for ChatGPT adapter instance #${this.instanceId}`);
      this.uiIntegrationSetup = true;
    }

    // Wait for page to be ready, then inject MCP popover
    this.waitForPageReady().then(() => {
      this.injectMCPPopoverWithRetry();
    }).catch((error) => {
      this.context.logger.warn('Failed to wait for page ready:', error);
      // Don't retry if we can't find insertion point
    });

    // Set up periodic check to ensure popover stays injected
    // this.setupPeriodicPopoverCheck();
  }

  private async waitForPageReady(): Promise<void> {
    return new Promise((resolve, reject) => {
      let attempts = 0;
      const maxAttempts = 5; // Maximum 10 seconds (20 * 500ms)
      
      const checkReady = () => {
        attempts++;
        const insertionPoint = this.findButtonInsertionPoint();
        if (insertionPoint) {
          this.context.logger.debug('Page ready for MCP popover injection');
          resolve();
        } else if (attempts >= maxAttempts) {
          this.context.logger.warn('Page ready check timed out - no insertion point found');
          reject(new Error('No insertion point found after maximum attempts'));
        } else {
          setTimeout(checkReady, 500);
        }
      };
      setTimeout(checkReady, 100);
    });
  }

  private injectMCPPopoverWithRetry(maxRetries: number = 5): void {
    const attemptInjection = (attempt: number) => {
      this.context.logger.debug(`Attempting MCP popover injection (attempt ${attempt}/${maxRetries})`);

      // Check if popover already exists
      if (document.getElementById('mcp-popover-container')) {
        this.context.logger.debug('MCP popover already exists');
        return;
      }

      // Find insertion point
      const insertionPoint = this.findButtonInsertionPoint();
      if (insertionPoint) {
        this.injectMCPPopover(insertionPoint);
      } else if (attempt < maxRetries) {
        // Retry after delay
        this.context.logger.debug(`Insertion point not found, retrying in 1 second (attempt ${attempt}/${maxRetries})`);
        setTimeout(() => attemptInjection(attempt + 1), 1000);
      } else {
        this.context.logger.warn('Failed to inject MCP popover after maximum retries');
      }
    };

    attemptInjection(1);
  }

  private setupPeriodicPopoverCheck(): void {
    // Check every 5 seconds if the popover is still there
    if (!this.popoverCheckInterval) {
      this.popoverCheckInterval = setInterval(() => {
        if (!document.getElementById('mcp-popover-container')) {
          // Only attempt re-injection if we can find an insertion point
          const insertionPoint = this.findButtonInsertionPoint();
          if (insertionPoint) {
            this.context.logger.debug('MCP popover missing, attempting to re-inject');
            this.injectMCPPopoverWithRetry(3); // Fewer retries for periodic checks
          }
        }
      }, 5000);
    }
  }

  private cleanupDOMObservers(): void {
    this.context.logger.debug('Cleaning up DOM observers for ChatGPT adapter');

    if (this.mutationObserver) {
      this.mutationObserver.disconnect();
      this.mutationObserver = null;
    }
  }

  private cleanupUIIntegration(): void {
    this.context.logger.debug('Cleaning up UI integration for ChatGPT adapter');

    try {
      // Clean up React root first
      if (this.mcpPopoverRoot) {
        try {
          this.mcpPopoverRoot.unmount();
          this.context.logger.debug('React root unmounted successfully');
        } catch (unmountError) {
          this.context.logger.warn('Error unmounting React root during cleanup:', unmountError);
        }
        this.mcpPopoverRoot = null;
      }

      // Remove MCP popover if it exists with proper error handling
      const popoverContainer = document.getElementById('mcp-popover-container');
      if (popoverContainer) {
        // Check if element is still connected to DOM before attempting removal
        if (popoverContainer.isConnected && popoverContainer.parentNode) {
          try {
            popoverContainer.parentNode.removeChild(popoverContainer);
            this.context.logger.debug('MCP popover container removed successfully');
          } catch (removeError) {
            this.context.logger.warn('Error removing popover container, trying alternative method:', removeError);
            // Alternative removal method
            try {
              popoverContainer.remove();
              this.context.logger.debug('MCP popover container removed using alternative method');
            } catch (altRemoveError) {
              this.context.logger.error('Failed to remove popover container with both methods:', altRemoveError);
            }
          }
        } else {
          this.context.logger.debug('MCP popover container already disconnected from DOM');
        }
      }
    } catch (error) {
      this.context.logger.error('Error during UI integration cleanup:', error);
    }

    this.mcpPopoverContainer = null;
  }

  private handleToolExecutionCompleted(data: any): void {
    this.context.logger.debug('Handling tool execution completion in ChatGPT adapter:', data);

    // Use the base class method to check if we should handle events
    if (!this.shouldHandleEvents()) {
      this.context.logger.debug('ChatGPT adapter should not handle events, ignoring tool execution event');
      return;
    }

    // Get current UI state from stores to determine auto-actions
    const uiState = this.context.stores.ui;
    if (uiState && data.execution) {
      // Handle auto-insert, auto-submit based on store state
      // This integrates with the new architecture's state management
      this.context.logger.debug('Tool execution handled with new architecture integration');
    }
  }

  private findButtonInsertionPoint(): { container: Element; insertAfter: Element | null; insertBefore?: Element } | null {
    this.context.logger.debug('Finding button insertion point for MCP popover next to plus button');

    // Try to find the plus button first
    // Nov 2026 UI dropped the data-testid; the button is now labelled "Add files and more" (or localized).
    const plusButton = document.querySelector('[data-testid="composer-plus-btn"], button[aria-label^="Add files"], button[aria-label^="添加文件"]');
    // The logged-out composer overlays its "+" cell on the text box, so there is no room
    // beside it; sit before the dictation button on the right instead.
    const dictation = plusButton?.closest('form[data-logged-out]')?.querySelector('button[aria-label="Start dictation"]');
    if (dictation?.parentElement) {
      return { container: dictation.parentElement, insertAfter: dictation.previousElementSibling, insertBefore: dictation };
    }
    if (plusButton && plusButton.parentElement) {
      this.context.logger.debug('Found plus button, inserting MCP button after it');
      return { container: plusButton.parentElement, insertAfter: plusButton };
    }

    // Try to find the leading area container
    const leadingArea = document.querySelector('[grid-area="leading"]');
    if (leadingArea) {
      this.context.logger.debug('Found leading area, looking for plus button within it');
      const plusButtonInLeading = leadingArea.querySelector('button');
      if (plusButtonInLeading) {
        return { container: leadingArea, insertAfter: plusButtonInLeading };
      }
      // If no button found in leading area, append to the end
      return { container: leadingArea, insertAfter: null };
    }

    // Fallback to original trailing area selectors if leading area not found
    const fallbackSelectors = [
      '[data-testid="composer-footer-actions"]',
      '.composer-footer-actions',
      '.flex.items-center[data-testid*="composer"]',
      '.relative.flex.w-full.items-end',
      '[data-testid="composer-trailing-actions"]'
    ];

    for (const selector of fallbackSelectors) {
      const container = document.querySelector(selector);
      if (container) {
        this.context.logger.debug(`Found fallback insertion point: ${selector}`);
        const buttons = container.querySelectorAll('button');
        const lastButton = buttons.length > 0 ? buttons[buttons.length - 1] : null;
        return { container, insertAfter: lastButton };
      }
    }

    this.context.logger.debug('Could not find suitable insertion point for MCP popover');
    return null;
  }

  private injectMCPPopover(insertionPoint: { container: Element; insertAfter: Element | null; insertBefore?: Element }): void {
    this.context.logger.debug('Injecting MCP popover into ChatGPT interface');

    try {
      // Check if popover already exists
      if (document.getElementById('mcp-popover-container')) {
        this.context.logger.debug('MCP popover already exists, skipping injection');
        return;
      }

      // Create container for the popover
      const reactContainer = document.createElement('div');
      reactContainer.id = 'mcp-popover-container';
      reactContainer.style.display = 'inline-block';
      
      // Adjust margin based on container type
      const { container, insertAfter, insertBefore } = insertionPoint;
      if (container.matches('[grid-area="leading"]') || container.closest('[grid-area="leading"]')) {
        reactContainer.style.margin = '0 0 0 8px'; // More space from plus button
      } else {
        reactContainer.style.margin = '0 4px'; // Default spacing
      }

      // Insert at appropriate location
      if (insertBefore && insertBefore.parentNode === container) {
        container.insertBefore(reactContainer, insertBefore);
      } else if (insertAfter && insertAfter.parentNode === container) {
        container.insertBefore(reactContainer, insertAfter.nextSibling);
        this.context.logger.debug('Inserted popover container after specified element');
      } else {
        container.appendChild(reactContainer);
        this.context.logger.debug('Appended popover container to container element');
      }

      // Store reference
      this.mcpPopoverContainer = reactContainer;

      // Render the React MCP Popover using the new architecture
      this.renderMCPPopover(reactContainer);

      this.context.logger.debug('MCP popover injected and rendered successfully');
    } catch (error) {
      this.context.logger.error('Failed to inject MCP popover:', error);
    }
  }

  private renderMCPPopover(_container: HTMLElement): void {
    // Desktop shell renders all MCP controls natively in ControlSidebar.
    this.context.logger.debug("Skipping legacy extension MCPPopover mount in desktop runtime");
  }

  private createToggleStateManager() {
    const context = this.context;
    const adapterName = this.name;

    // Create the state manager object
    const stateManager = {
      getState: () => {
        try {
          // Get state from UI store - MCP enabled state should be the persistent MCP toggle state
          const uiState = context.stores.ui;
          
          // Get the persistent MCP enabled state and other preferences
          const mcpEnabled = uiState?.mcpEnabled ?? false;
          const autoSubmitEnabled = uiState?.preferences?.autoSubmit ?? false;

          context.logger.debug(`Getting MCP toggle state: mcpEnabled=${mcpEnabled}, autoSubmit=${autoSubmitEnabled}`);

          return {
            mcpEnabled: mcpEnabled, // Use the persistent MCP state
            autoInsert: autoSubmitEnabled,
            autoSubmit: autoSubmitEnabled,
            autoExecute: false // Default for now, can be extended
          };
        } catch (error) {
          context.logger.error('Error getting toggle state:', error);
          // Return safe defaults in case of error
          return {
            mcpEnabled: false,
            autoInsert: false,
            autoSubmit: false,
            autoExecute: false
          };
        }
      },

      setMCPEnabled: (enabled: boolean) => {
        context.logger.debug(`Setting MCP ${enabled ? 'enabled' : 'disabled'} - controlling sidebar visibility via MCP state`);

        try {
          // Primary method: Control MCP state through UI store (which will automatically control sidebar)
          if (context.stores.ui?.setMCPEnabled) {
            context.stores.ui.setMCPEnabled(enabled, 'mcp-popover-toggle');
            context.logger.debug(`MCP state set to: ${enabled} via UI store`);
          } else {
            context.logger.warn('UI store setMCPEnabled method not available');
            
            // Fallback: Control sidebar visibility directly if MCP state setter not available
            if (context.stores.ui?.setSidebarVisibility) {
              context.stores.ui.setSidebarVisibility(enabled, 'mcp-popover-toggle-fallback');
              context.logger.debug(`Sidebar visibility set to: ${enabled} via UI store fallback`);
            }
          }

          // Secondary method: Control through global sidebar manager as additional safeguard
          const sidebarManager = (window as any).activeSidebarManager;
          if (sidebarManager) {
            if (enabled) {
              context.logger.debug('Showing sidebar via activeSidebarManager');
              sidebarManager.show().catch((error: any) => {
                context.logger.error('Error showing sidebar:', error);
              });
            } else {
              context.logger.debug('Hiding sidebar via activeSidebarManager');
              sidebarManager.hide().catch((error: any) => {
                context.logger.error('Error hiding sidebar:', error);
              });
            }
          } else {
            context.logger.warn('activeSidebarManager not available on window - will rely on UI store only');
          }

          context.logger.debug(`MCP toggle completed: MCP ${enabled ? 'enabled' : 'disabled'}, sidebar ${enabled ? 'shown' : 'hidden'}`);
        } catch (error) {
          context.logger.error('Error in setMCPEnabled:', error);
        }

        stateManager.updateUI();
      },

      setAutoInsert: (enabled: boolean) => {
        context.logger.debug(`Setting Auto Insert ${enabled ? 'enabled' : 'disabled'}`);

        // Update preferences through store
        if (context.stores.ui?.updatePreferences) {
          context.stores.ui.updatePreferences({ autoSubmit: enabled });
        }

        stateManager.updateUI();
      },

      setAutoSubmit: (enabled: boolean) => {
        context.logger.debug(`Setting Auto Submit ${enabled ? 'enabled' : 'disabled'}`);

        // Update preferences through store
        if (context.stores.ui?.updatePreferences) {
          context.stores.ui.updatePreferences({ autoSubmit: enabled });
        }

        stateManager.updateUI();
      },

      setAutoExecute: (enabled: boolean) => {
        context.logger.debug(`Setting Auto Execute ${enabled ? 'enabled' : 'disabled'}`);
        // Can be extended to handle auto execute functionality
        stateManager.updateUI();
      },

      updateUI: () => {
        context.logger.debug('Updating MCP popover UI');

        // Dispatch custom event to update the popover
        const popoverContainer = document.getElementById('mcp-popover-container');
        if (popoverContainer) {
          const currentState = stateManager.getState();
          const event = new CustomEvent('mcp:update-toggle-state', {
            detail: { toggleState: currentState }
          });
          popoverContainer.dispatchEvent(event);
        }
      }
    };

    return stateManager;
  }

  /**
   * Public method to manually inject MCP popover (for debugging or external calls)
   */
  public injectMCPPopoverManually(): void {
    this.context.logger.debug('Manual MCP popover injection requested');
    this.injectMCPPopoverWithRetry();
  }

  /**
   * Check if MCP popover is currently injected
   */
  public isMCPPopoverInjected(): boolean {
    return !!document.getElementById('mcp-popover-container');
  }

  private async simulateFileDrop(file: File): Promise<boolean> {
    try {
      // Find drop zone
      const dropZoneSelectors = this.selectors.DROP_ZONE.split(', ');
      let dropZone: Element | null = null;
      
      for (const selector of dropZoneSelectors) {
        dropZone = document.querySelector(selector.trim());
        if (dropZone) break;
      }

      if (!dropZone) {
        this.context.logger.error('No drop zone found for file simulation');
        return false;
      }

      // Create drag events
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(file);

      // Simulate drag events
      const dragEnterEvent = new DragEvent('dragenter', {
        bubbles: true,
        dataTransfer: dataTransfer
      });
      const dragOverEvent = new DragEvent('dragover', {
        bubbles: true,
        dataTransfer: dataTransfer
      });
      const dropEvent = new DragEvent('drop', {
        bubbles: true,
        dataTransfer: dataTransfer
      });

      // Dispatch events
      dropZone.dispatchEvent(dragEnterEvent);
      dropZone.dispatchEvent(dragOverEvent);
      dropZone.dispatchEvent(dropEvent);

      return true;
    } catch (error) {
      this.context.logger.error('Error simulating file drop:', error);
      return false;
    }
  }

  private async checkFilePreview(): Promise<boolean> {
    return new Promise(resolve => {
      setTimeout(() => {
        const filePreview = document.querySelector(this.selectors.FILE_PREVIEW);
        if (filePreview) {
          this.context.logger.debug('File preview element found after attachment');
          resolve(true);
        } else {
          this.context.logger.warn('File preview element not found after attachment');
          resolve(false);
        }
      }, 500);
    });
  }

  private emitExecutionCompleted(toolName: string, parameters: any, result: any): void {
    this.context.eventBus.emit('tool:execution-completed', {
      execution: {
        id: this.generateCallId(),
        toolName,
        parameters,
        result,
        timestamp: Date.now(),
        status: 'success'
      }
    });
  }

  private emitExecutionFailed(toolName: string, error: string): void {
    this.context.eventBus.emit('tool:execution-failed', {
      toolName,
      error,
      callId: this.generateCallId()
    });
  }

  private generateCallId(): string {
    return `chatgpt-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
  }

  /**
   * Check if the sidebar is properly available after navigation
   */
  private checkAndRestoreSidebar(): void {
    this.context.logger.debug('Checking sidebar state after page navigation');

    try {
      // Check if there's an active sidebar manager
      const activeSidebarManager = (window as any).activeSidebarManager;
      
      if (!activeSidebarManager) {
        this.context.logger.warn('No active sidebar manager found after navigation');
        return;
      }

      // Sidebar manager exists, just ensure MCP popover connection is working
      this.ensureMCPPopoverConnection();
      
    } catch (error) {
      this.context.logger.error('Error checking sidebar state after navigation:', error);
    }
  }

  /**
   * Ensure MCP popover is properly connected to the sidebar after navigation
   */
  private ensureMCPPopoverConnection(): void {
    this.context.logger.debug('Ensuring MCP popover connection after navigation');
    
    try {
      // Check if MCP popover is still injected
      if (!this.isMCPPopoverInjected()) {
        this.context.logger.debug('MCP popover missing after navigation, re-injecting');
        this.injectMCPPopoverWithRetry(3);
      } else {
        this.context.logger.debug('MCP popover is still present after navigation');
      }
    } catch (error) {
      this.context.logger.error('Error ensuring MCP popover connection:', error);
    }
  }

  // Event handlers - Enhanced for new architecture integration
  onPageChanged?(url: string, oldUrl?: string): void {
    this.context.logger.debug(`ChatGPT page changed: from ${oldUrl || 'N/A'} to ${url}`);

    // Update URL tracking
    this.lastUrl = url;

    // Re-check support and re-inject UI if needed
    const stillSupported = this.isSupported();
    if (stillSupported) {
      // Re-inject styles after page change
      this.injectChatGPTButtonStyles();
      
      // Re-setup UI integration after page change
      setTimeout(() => {
        this.setupUIIntegration();
      }, 1000); // Give page time to load

      // Check if sidebar exists and restore it if needed
      setTimeout(() => {
        this.checkAndRestoreSidebar();
      }, 1500); // Additional delay to ensure page is fully loaded
    } else {
      this.context.logger.warn('Page no longer supported after navigation');
    }

    // Emit page change event to stores
    this.context.eventBus.emit('app:site-changed', {
      site: url,
      hostname: window.location.hostname
    });
  }

  onHostChanged?(newHost: string, oldHost?: string): void {
    this.context.logger.debug(`ChatGPT host changed: from ${oldHost || 'N/A'} to ${newHost}`);

    // Re-check if the adapter is still supported
    const stillSupported = this.isSupported();
    if (!stillSupported) {
      this.context.logger.warn('ChatGPT adapter no longer supported on this host/page');
      // Emit deactivation event using available event type
      this.context.eventBus.emit('adapter:deactivated', {
        pluginName: this.name,
        timestamp: Date.now()
      });
    } else {
      // Re-setup for new host
      this.setupUIIntegration();
    }
  }

  onToolDetected?(tools: any[]): void {
    this.context.logger.debug(`Tools detected in ChatGPT adapter:`, tools);

    // Forward to tool store
    tools.forEach(tool => {
      this.context.stores.tool?.addDetectedTool?.(tool);
    });
  }
}
