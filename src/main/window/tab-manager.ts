// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import crypto from 'node:crypto';
import { WebContentsView, type Session } from 'electron';
import {
  BUILTIN_AI_SITES,
  IPC_CHANNELS,
  isAuthPageUrl,
  isHttpPageUrl,
  isLoginBlockedPage,
  type ChatEngineSnapshot,
  type ChatInjectResultPayload,
  type ChatProjectDragStateDto,
  type ChatTabStateDto,
  type InjectInstructionPayload,
  type PreviewConsoleEntry,
  type PreviewTabStateDto,
  type UiLocale,
} from '@shared';
import { CODEMIRROR_ACCESSOR_SOURCE } from '@chat-engine/main-world/editor-accessor';
import type { IpcRouter } from '../ipc/ipc-router';
import type { LogManager } from '../storage/log-manager';
import { attachOAuthWindowHandler } from './clean-session';
import { buildLoadErrorDataUrl } from './load-error-page';

const MAX_PREVIEW_CONSOLE_ENTRIES = 200;

interface ChatTabRecord {
  id: string;
  siteId: string;
  title: string;
  url: string;
  originUrl: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  adapterName: string | null;
  loginBlocked: boolean;
  oauthPopupBlocked: boolean;
  failedUrl: string | null;
  view: WebContentsView;
}

export interface ChatTabRegistryOptions {
  aiSession: Session;
  chatPreloadPath: string;
  cleanUa: string;
  ipcRouter: IpcRouter;
  logManager: LogManager;
  getLatestSnapshot: () => ChatEngineSnapshot;
  getLocale?: () => UiLocale;
  onChange: () => void;
}

/**
 * Manages AI chat tabs inside `persist:ai-workspace`.
 * Each tab owns an independent `WebContentsView` so background tabs stay alive
 * while streaming tool calls and responses.
 */
export class ChatTabRegistry {
  private readonly opts: ChatTabRegistryOptions;
  private readonly tabs = new Map<string, ChatTabRecord>();
  private readonly webContentsToTabId = new Map<number, string>();
  private readonly pendingInjections = new Map<
    string,
    {
      webContentsId: number;
      timer: NodeJS.Timeout;
      resolve: (result: { ok: boolean; error?: string }) => void;
    }
  >();
  private activeTabId = '';

  constructor(opts: ChatTabRegistryOptions) {
    this.opts = opts;
  }

  private resolveSiteIdFromUrl(url: string, explicitSiteId?: string): string {
    if (explicitSiteId) return explicitSiteId;
    try {
      const host = new URL(url).hostname.toLowerCase();
      const matched = BUILTIN_AI_SITES.find(
        site => host === site.hostname || host.endsWith(`.${site.hostname}`),
      );
      if (matched) return matched.id;
    } catch {
      // ignore
    }
    return 'custom';
  }

  createTab(input: { id?: string; siteId?: string; url: string; title?: string; activate?: boolean }): ChatTabStateDto {
    const id = input.id || `tab-${crypto.randomBytes(4).toString('hex')}`;
    const url = input.url;
    const siteId = this.resolveSiteIdFromUrl(url, input.siteId);
    const matchedSite = BUILTIN_AI_SITES.find(s => s.id === siteId);
    const title = input.title || matchedSite?.name || url;

    const view = new WebContentsView({
      webPreferences: {
        session: this.opts.aiSession,
        preload: this.opts.chatPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        spellcheck: true,
      },
    });

    const wc = view.webContents;
    wc.setUserAgent(this.opts.cleanUa);
    this.opts.ipcRouter.registerWebContentsRole(wc.id, 'chat');
    this.webContentsToTabId.set(wc.id, id);

    const record: ChatTabRecord = {
      id,
      siteId,
      title,
      url,
      originUrl: matchedSite?.url ?? url,
      loading: true,
      canGoBack: false,
      canGoForward: false,
      adapterName: null,
      loginBlocked: false,
      oauthPopupBlocked: false,
      failedUrl: null,
      view,
    };
    this.tabs.set(id, record);

    attachOAuthWindowHandler(
      wc,
      this.opts.aiSession,
      this.opts.cleanUa,
      () => {
        if (!wc.isDestroyed()) {
          wc.reload();
        }
      },
      () => {
        record.oauthPopupBlocked = true;
        this.opts.onChange();
      },
    );

    const syncNavFlags = () => {
      if (wc.isDestroyed()) return;
      record.canGoBack = wc.navigationHistory.canGoBack();
      record.canGoForward = wc.navigationHistory.canGoForward();
      const currentUrl = wc.getURL();
      if (currentUrl && isHttpPageUrl(currentUrl)) {
        record.url = currentUrl;
        if (!isAuthPageUrl(currentUrl)) {
          record.siteId = this.resolveSiteIdFromUrl(currentUrl, record.siteId === 'custom' ? undefined : record.siteId);
          const resolvedSite = BUILTIN_AI_SITES.find(s => s.id === record.siteId);
          if (resolvedSite) {
            record.originUrl = resolvedSite.url;
          } else if (record.siteId === 'custom') {
            record.originUrl = currentUrl;
          }
        }
        record.loginBlocked = isLoginBlockedPage(currentUrl, record.title);
      }
    };

    wc.on('page-title-updated', (_event, nextTitle) => {
      if (wc.isDestroyed()) return;
      const currentUrl = wc.getURL();
      if (currentUrl && !isHttpPageUrl(currentUrl)) return;
      if (nextTitle && nextTitle.trim()) {
        record.title = nextTitle.trim();
        record.loginBlocked = isLoginBlockedPage(currentUrl || record.url, record.title);
        this.opts.onChange();
      }
    });

    wc.on('did-start-loading', () => {
      record.loading = true;
      syncNavFlags();
      this.opts.onChange();
    });

    wc.on('did-stop-loading', () => {
      record.loading = false;
      syncNavFlags();
      this.opts.onChange();
    });

    wc.on('did-navigate', (_event, nextUrl) => {
      if (isHttpPageUrl(nextUrl)) {
        record.failedUrl = null;
        record.url = nextUrl;
        if (isAuthPageUrl(nextUrl)) {
          record.adapterName = null;
        }
      } else {
        record.adapterName = null;
      }
      syncNavFlags();
      this.opts.onChange();
    });

    wc.on('did-navigate-in-page', (_event, nextUrl) => {
      if (isHttpPageUrl(nextUrl)) {
        record.failedUrl = null;
        record.url = nextUrl;
      }
      syncNavFlags();
      this.opts.onChange();
    });

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || wc.isDestroyed()) return;
      const targetUrl = isHttpPageUrl(validatedURL) ? validatedURL : record.url;
      if (!isHttpPageUrl(targetUrl)) return;

      record.loading = false;
      record.adapterName = null;
      record.failedUrl = targetUrl;
      this.opts.logManager.warn(
        'studio-main',
        `Chat tab ${id} main-frame load failed (${errorDescription} ${errorCode}) for ${targetUrl}`,
      );
      this.opts.onChange();

      const errorDataUrl = buildLoadErrorDataUrl({
        locale: this.opts.getLocale ? this.opts.getLocale() : 'en',
        failedUrl: targetUrl,
        errorCode,
        errorDescription,
        homeUrl: isHttpPageUrl(record.originUrl) && !isAuthPageUrl(record.originUrl) ? record.originUrl : undefined,
      });
      void wc.loadURL(errorDataUrl).catch(() => {});
    });

    wc.on('dom-ready', () => {
      if (wc.isDestroyed()) return;
      const currentUrl = wc.getURL() || record.url;

      // Never inject main-world scripts or chat-engine state into non-HTTP(S) documents
      // (such as chrome-error:// or built-in retry error pages) or OAuth / SSO authentication pages.
      if (!isHttpPageUrl(currentUrl) || isAuthPageUrl(currentUrl)) {
        record.loginBlocked = isHttpPageUrl(currentUrl) ? isLoginBlockedPage(currentUrl, record.title) : false;
        record.adapterName = null;
        this.opts.onChange();
        return;
      }

      record.loginBlocked = isLoginBlockedPage(currentUrl, record.title);

      // Inject main-world CodeMirror / Qwen Monaco accessor script cleanly (no extension URL)
      void wc.executeJavaScript(CODEMIRROR_ACCESSOR_SOURCE, true).catch(() => {});
      // Push fresh snapshot immediately to isolated preload chat-engine
      try {
        wc.send(IPC_CHANNELS.PUSH_CHAT_SNAPSHOT_UPDATED, this.opts.getLatestSnapshot());
      } catch {
        // ignore if view closing
      }
    });

    wc.on('console-message', (_event, level, message, line, sourceId) => {
      // Log preload / chat-engine runtime errors (especially CSP / TrustedHTML / adapter faults)
      if (
        level >= 3 &&
        (sourceId.includes('chat-preload') ||
          /TrustedHTML|InputChips|ChatEngine|Adapter|FunctionBlock|FunctionResult|MCP/i.test(message))
      ) {
        this.opts.logManager.warn(
          'studio-main',
          `[chat-tab:${id}] console error (${sourceId || 'page'}:${line}): ${message.slice(0, 600)}`,
        );
      }
    });

    wc.on('destroyed', () => {
      this.rejectPendingInjectionsForWebContents(wc.id, 'AI chat tab closed before injection completed.');
      this.opts.ipcRouter.unregisterWebContents(wc.id);
      this.webContentsToTabId.delete(wc.id);
    });

    if (input.activate !== false || !this.activeTabId) {
      this.activeTabId = id;
    }

    void wc.loadURL(url).catch(err => {
      this.opts.logManager.warn('studio-main', `Chat tab ${id} failed to load ${url}: ${String(err)}`);
    });

    this.opts.onChange();
    return this.toDto(record);
  }

  activateTab(tabId: string): boolean {
    if (!this.tabs.has(tabId)) return false;
    this.activeTabId = tabId;
    this.opts.onChange();
    return true;
  }

  closeTab(tabId: string): boolean {
    const record = this.tabs.get(tabId);
    if (!record) return false;

    const orderedIds = Array.from(this.tabs.keys());
    const closingIdx = orderedIds.indexOf(tabId);
    this.tabs.delete(tabId);

    if (!record.view.webContents.isDestroyed()) {
      this.opts.ipcRouter.unregisterWebContents(record.view.webContents.id);
      this.webContentsToTabId.delete(record.view.webContents.id);
      record.view.webContents.close({ waitForBeforeUnload: false });
    }

    if (this.activeTabId === tabId) {
      const remaining = Array.from(this.tabs.keys());
      if (remaining.length > 0) {
        const nextIdx = Math.min(closingIdx, remaining.length - 1);
        this.activeTabId = remaining[nextIdx]!;
      } else {
        this.activeTabId = '';
      }
    }

    this.opts.onChange();
    return true;
  }

  navigateTab(tabId: string, rawUrl: string): boolean {
    const record = this.tabs.get(tabId);
    if (!record || record.view.webContents.isDestroyed()) return false;
    const normalized = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    record.failedUrl = null;
    record.url = normalized;
    void record.view.webContents.loadURL(normalized).catch(err => {
      this.opts.logManager.warn('studio-main', `Failed to navigate tab ${tabId} to ${normalized}: ${String(err)}`);
    });
    this.opts.onChange();
    return true;
  }

  reloadTab(tabId: string): void {
    const record = this.tabs.get(tabId);
    if (!record || record.view.webContents.isDestroyed()) return;
    const currentUrl = record.view.webContents.getURL();
    if (record.failedUrl || !isHttpPageUrl(currentUrl)) {
      const retryUrl =
        record.failedUrl ||
        (isHttpPageUrl(record.url) ? record.url : isHttpPageUrl(record.originUrl) ? record.originUrl : '');
      if (retryUrl) {
        record.failedUrl = null;
        void record.view.webContents.loadURL(retryUrl).catch(() => {});
        return;
      }
    }
    record.view.webContents.reload();
  }

  reloadAllTabs(): void {
    for (const record of this.tabs.values()) {
      record.oauthPopupBlocked = false;
      if (!record.view.webContents.isDestroyed()) {
        const currentUrl = record.view.webContents.getURL() || record.url;
        // If a tab is stuck on an error page or a rejected auth page, reload the real target URL.
        if (record.failedUrl || !isHttpPageUrl(currentUrl)) {
          const retryUrl =
            record.failedUrl ||
            (isHttpPageUrl(record.url) ? record.url : isHttpPageUrl(record.originUrl) ? record.originUrl : '');
          if (retryUrl) {
            record.failedUrl = null;
            void record.view.webContents.loadURL(retryUrl).catch(() => {});
            continue;
          }
        }
        if (record.loginBlocked && record.originUrl && !isAuthPageUrl(record.originUrl)) {
          record.loginBlocked = false;
          void record.view.webContents.loadURL(record.originUrl).catch(() => {});
        } else if (isAuthPageUrl(currentUrl) && record.originUrl && !isAuthPageUrl(record.originUrl)) {
          void record.view.webContents.loadURL(record.originUrl).catch(() => {});
        } else {
          record.view.webContents.reload();
        }
      }
    }
    this.opts.onChange();
  }

  getActiveTabExternalLoginUrl(): string | null {
    const active = this.tabs.get(this.activeTabId);
    if (!active) return null;
    const site = BUILTIN_AI_SITES.find(s => s.id === active.siteId);
    if (site) return site.url;
    if (active.originUrl && /^https?:\/\//i.test(active.originUrl) && !isAuthPageUrl(active.originUrl)) {
      return active.originUrl;
    }
    if (active.url && /^https?:\/\//i.test(active.url)) {
      return active.url;
    }
    return null;
  }

  goBack(tabId: string): void {
    const record = this.tabs.get(tabId);
    if (record && !record.view.webContents.isDestroyed() && record.view.webContents.navigationHistory.canGoBack()) {
      record.view.webContents.navigationHistory.goBack();
    }
  }

  goForward(tabId: string): void {
    const record = this.tabs.get(tabId);
    if (record && !record.view.webContents.isDestroyed() && record.view.webContents.navigationHistory.canGoForward()) {
      record.view.webContents.navigationHistory.goForward();
    }
  }

  updateAdapterStatus(webContentsId: number, adapterName: string | null, url?: string): void {
    const tabId = this.webContentsToTabId.get(webContentsId);
    if (!tabId) return;
    const record = this.tabs.get(tabId);
    if (!record) return;
    const changed = record.adapterName !== adapterName || (url && record.url !== url);
    record.adapterName = adapterName;
    if (url) record.url = url;
    if (changed) {
      this.opts.onChange();
    }
  }

  broadcastSnapshot(snapshot: ChatEngineSnapshot): void {
    for (const record of this.tabs.values()) {
      if (!record.view.webContents.isDestroyed()) {
        try {
          record.view.webContents.send(IPC_CHANNELS.PUSH_CHAT_SNAPSHOT_UPDATED, snapshot);
        } catch {
          // ignore race during teardown
        }
      }
    }
  }

  broadcastProjectDragState(state: ChatProjectDragStateDto | null): void {
    for (const record of this.tabs.values()) {
      if (!record.view.webContents.isDestroyed()) {
        try {
          record.view.webContents.send(IPC_CHANNELS.PUSH_CHAT_PROJECT_DRAG_STATE, state);
        } catch {
          // ignore race during teardown
        }
      }
    }
  }

  /**
   * Notifies the currently active AI chat tab that the user selected a different working directory
   * so its input chip bar automatically updates or attaches the active workspace context chip.
   */
  notifyWorkspaceSwitchedToActiveTab(projectName: string, text: string): boolean {
    const active = this.tabs.get(this.activeTabId);
    if (!active || active.view.webContents.isDestroyed() || !active.adapterName) {
      return false;
    }
    try {
      active.view.webContents.send(IPC_CHANNELS.PUSH_CHAT_INJECT_INSTRUCTION, {
        kind: 'workspace-switch',
        projectName,
        text,
      } satisfies InjectInstructionPayload);
      return true;
    } catch {
      return false;
    }
  }

  resolveInjectionResult(webContentsId: number, payload: ChatInjectResultPayload): void {
    if (!payload?.requestId) return;
    const pending = this.pendingInjections.get(payload.requestId);
    if (!pending || pending.webContentsId !== webContentsId) return;
    clearTimeout(pending.timer);
    this.pendingInjections.delete(payload.requestId);
    pending.resolve({ ok: Boolean(payload.ok), error: payload.error });
  }

  private rejectPendingInjectionsForWebContents(webContentsId: number, error: string): void {
    for (const [requestId, pending] of this.pendingInjections.entries()) {
      if (pending.webContentsId === webContentsId) {
        clearTimeout(pending.timer);
        this.pendingInjections.delete(requestId);
        pending.resolve({ ok: false, error });
      }
    }
  }

  async injectInstructionToActiveTab(
    payload: InjectInstructionPayload,
    timeoutMs = 5000,
  ): Promise<{ ok: boolean; error?: string }> {
    const active = this.tabs.get(this.activeTabId);
    if (!active || active.view.webContents.isDestroyed()) {
      return { ok: false, error: 'No active AI chat tab available.' };
    }
    if (!active.adapterName) {
      return {
        ok: false,
        error: 'AI chat page is not ready yet. Finish signing in or wait for the chat page to finish loading.',
      };
    }

    const requestId = `inj-${crypto.randomBytes(6).toString('hex')}`;
    const wc = active.view.webContents;

    return new Promise<{ ok: boolean; error?: string }>(resolve => {
      const timer = setTimeout(() => {
        if (this.pendingInjections.delete(requestId)) {
          this.opts.logManager.warn(
            'studio-main',
            `Instruction injection (${payload.kind}) timed out on tab ${active.id} (${active.adapterName})`,
          );
          resolve({
            ok: false,
            error: 'Timed out waiting for the AI chat page to accept the instructions. Try refreshing the tab.',
          });
        }
      }, timeoutMs);

      this.pendingInjections.set(requestId, {
        webContentsId: wc.id,
        timer,
        resolve,
      });

      try {
        wc.send(IPC_CHANNELS.PUSH_CHAT_INJECT_INSTRUCTION, { ...payload, requestId });
      } catch (err) {
        clearTimeout(timer);
        this.pendingInjections.delete(requestId);
        resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  getActiveTabId(): string {
    return this.activeTabId;
  }

  getActiveView(): WebContentsView | null {
    const active = this.tabs.get(this.activeTabId);
    if (!active || active.view.webContents.isDestroyed()) return null;
    return active.view;
  }

  getTabsDto(): ChatTabStateDto[] {
    return Array.from(this.tabs.values()).map(r => this.toDto(r));
  }

  disposeAll(): void {
    for (const [requestId, pending] of this.pendingInjections.entries()) {
      clearTimeout(pending.timer);
      this.pendingInjections.delete(requestId);
      pending.resolve({ ok: false, error: 'Chat tabs disposed.' });
    }
    for (const record of this.tabs.values()) {
      if (!record.view.webContents.isDestroyed()) {
        this.opts.ipcRouter.unregisterWebContents(record.view.webContents.id);
        record.view.webContents.close({ waitForBeforeUnload: false });
      }
    }
    this.tabs.clear();
    this.webContentsToTabId.clear();
    this.activeTabId = '';
  }

  private toDto(record: ChatTabRecord): ChatTabStateDto {
    return {
      id: record.id,
      siteId: record.siteId,
      title: record.title,
      url: record.url,
      originUrl: record.originUrl,
      loading: record.loading,
      canGoBack: record.canGoBack,
      canGoForward: record.canGoForward,
      adapterName: record.adapterName,
      loginBlocked: record.loginBlocked || record.oauthPopupBlocked,
    };
  }
}

interface PreviewTabRecord {
  previewTabId: number;
  title: string;
  url: string;
  loading: boolean;
  view: WebContentsView;
  consoleLogs: PreviewConsoleEntry[];
}

export interface PreviewTabRegistryOptions {
  previewSession: Session;
  previewPreloadPath: string;
  ipcRouter: IpcRouter;
  logManager: LogManager;
  onChange: () => void;
}

/**
 * Physically isolated preview tab registry (`persist:preview-sandbox`).
 * Uses independent integer IDs starting at 101 and holds ZERO references to `ChatTabRegistry`.
 */
export class PreviewTabRegistry {
  private readonly opts: PreviewTabRegistryOptions;
  private readonly tabs = new Map<number, PreviewTabRecord>();
  private readonly webContentsToPreviewId = new Map<number, number>();
  private nextPreviewTabId = 101;
  private activePreviewTabId: number | null = null;

  constructor(opts: PreviewTabRegistryOptions) {
    this.opts = opts;
  }

  openTab(url: string, activate = true): PreviewTabStateDto {
    const previewTabId = this.nextPreviewTabId++;
    const view = new WebContentsView({
      webPreferences: {
        session: this.opts.previewSession,
        preload: this.opts.previewPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });

    const wc = view.webContents;
    this.opts.ipcRouter.registerWebContentsRole(wc.id, 'preview');
    this.webContentsToPreviewId.set(wc.id, previewTabId);

    const record: PreviewTabRecord = {
      previewTabId,
      title: url,
      url,
      loading: true,
      view,
      consoleLogs: [],
    };
    this.tabs.set(previewTabId, record);

    wc.setWindowOpenHandler(() => ({ action: 'deny' }));

    wc.on('page-title-updated', (_event, nextTitle) => {
      if (nextTitle) {
        record.title = nextTitle;
        this.opts.onChange();
      }
    });

    wc.on('did-start-loading', () => {
      record.loading = true;
      this.opts.onChange();
    });

    wc.on('did-stop-loading', () => {
      record.loading = false;
      const cur = wc.getURL();
      if (cur) record.url = cur;
      this.opts.onChange();
    });

    wc.on('did-navigate', (_event, nextUrl) => {
      record.url = nextUrl;
      this.opts.onChange();
    });

    wc.on('did-navigate-in-page', (_event, nextUrl) => {
      record.url = nextUrl;
      this.opts.onChange();
    });

    wc.on('console-message', (_event, level, message, line, sourceId) => {
      // Electron console-message levels: 0=verbose, 1=info, 2=warning, 3=error
      if (level >= 2) {
        this.pushConsoleEntry(record, {
          level: level === 2 ? 'warn' : 'error',
          message: message.slice(0, 2000),
          timestamp: Date.now(),
          source: sourceId ? `${sourceId}:${line}` : undefined,
        });
      }
    });

    wc.on('destroyed', () => {
      this.opts.ipcRouter.unregisterWebContents(wc.id);
      this.webContentsToPreviewId.delete(wc.id);
    });

    if (activate || this.activePreviewTabId === null) {
      this.activePreviewTabId = previewTabId;
    }

    void wc.loadURL(url).catch(err => {
      this.opts.logManager.warn('studio-main', `Preview tab ${previewTabId} failed to load ${url}: ${String(err)}`);
    });

    this.opts.onChange();
    return this.toDto(record);
  }

  private pushConsoleEntry(record: PreviewTabRecord, entry: PreviewConsoleEntry): void {
    const last = record.consoleLogs[record.consoleLogs.length - 1];
    // Avoid duplicating identical messages arriving from both preload hook & Electron console-message
    if (
      last &&
      last.level === entry.level &&
      last.message === entry.message &&
      Math.abs(entry.timestamp - last.timestamp) < 150
    ) {
      return;
    }
    record.consoleLogs.push(entry);
    if (record.consoleLogs.length > MAX_PREVIEW_CONSOLE_ENTRIES) {
      record.consoleLogs.shift();
    }
  }

  recordConsoleFromPreload(webContentsId: number, entry: PreviewConsoleEntry): void {
    const previewTabId = this.webContentsToPreviewId.get(webContentsId);
    if (previewTabId == null) return;
    const record = this.tabs.get(previewTabId);
    if (!record) return;
    this.pushConsoleEntry(record, entry);
  }

  activateTab(previewTabId: number): boolean {
    if (!this.tabs.has(previewTabId)) return false;
    this.activePreviewTabId = previewTabId;
    this.opts.onChange();
    return true;
  }

  closeTab(previewTabId: number): boolean {
    const record = this.tabs.get(previewTabId);
    if (!record) return false;
    this.tabs.delete(previewTabId);
    if (!record.view.webContents.isDestroyed()) {
      this.opts.ipcRouter.unregisterWebContents(record.view.webContents.id);
      this.webContentsToPreviewId.delete(record.view.webContents.id);
      record.view.webContents.close({ waitForBeforeUnload: false });
    }
    if (this.activePreviewTabId === previewTabId) {
      const remaining = Array.from(this.tabs.keys());
      this.activePreviewTabId = remaining.length > 0 ? remaining[remaining.length - 1]! : null;
    }
    this.opts.onChange();
    return true;
  }

  async navigateTab(previewTabId: number, url: string): Promise<boolean> {
    const record = this.tabs.get(previewTabId);
    if (!record || record.view.webContents.isDestroyed()) return false;
    record.url = url;
    await record.view.webContents.loadURL(url);
    this.opts.onChange();
    return true;
  }

  goBack(previewTabId: number): boolean {
    const record = this.tabs.get(previewTabId);
    if (!record || record.view.webContents.isDestroyed()) return false;
    if (record.view.webContents.navigationHistory.canGoBack()) {
      record.view.webContents.navigationHistory.goBack();
      return true;
    }
    return false;
  }

  goForward(previewTabId: number): boolean {
    const record = this.tabs.get(previewTabId);
    if (!record || record.view.webContents.isDestroyed()) return false;
    if (record.view.webContents.navigationHistory.canGoForward()) {
      record.view.webContents.navigationHistory.goForward();
      return true;
    }
    return false;
  }

  reload(previewTabId: number): boolean {
    const record = this.tabs.get(previewTabId);
    if (!record || record.view.webContents.isDestroyed()) return false;
    record.view.webContents.reload();
    return true;
  }

  getTabDto(previewTabId: number): PreviewTabStateDto | null {
    const record = this.tabs.get(previewTabId);
    return record ? this.toDto(record) : null;
  }

  getTabsDto(): PreviewTabStateDto[] {
    return Array.from(this.tabs.values()).map(r => this.toDto(r));
  }

  getActivePreviewTabId(): number | null {
    return this.activePreviewTabId;
  }

  getActiveView(): WebContentsView | null {
    if (this.activePreviewTabId === null) return null;
    const record = this.tabs.get(this.activePreviewTabId);
    if (!record || record.view.webContents.isDestroyed()) return null;
    return record.view;
  }

  isLoading(previewTabId: number): boolean {
    const record = this.tabs.get(previewTabId);
    if (!record || record.view.webContents.isDestroyed()) return false;
    return record.view.webContents.isLoading();
  }

  getConsoleLogs(
    previewTabId: number,
    levelFilter?: 'warn' | 'error' | 'all',
    limit = 50,
  ): PreviewConsoleEntry[] {
    const record = this.tabs.get(previewTabId);
    if (!record) return [];
    const filtered =
      levelFilter && levelFilter !== 'all'
        ? record.consoleLogs.filter(entry => entry.level === levelFilter)
        : record.consoleLogs;
    return filtered.slice(-Math.max(1, Math.min(200, limit)));
  }

  async executeJavaScript<T>(previewTabId: number, script: string): Promise<T> {
    const record = this.tabs.get(previewTabId);
    if (!record || record.view.webContents.isDestroyed()) {
      throw new Error(`Preview tab ${previewTabId} not found.`);
    }
    return (await record.view.webContents.executeJavaScript(script, true)) as T;
  }

  async captureScreenshotPng(previewTabId: number, maxWidth = 1280): Promise<{
    width: number;
    height: number;
    pngBuffer: Buffer;
  }> {
    const record = this.tabs.get(previewTabId);
    if (!record || record.view.webContents.isDestroyed()) {
      throw new Error(`Preview tab ${previewTabId} not found.`);
    }
    let image = await record.view.webContents.capturePage();
    const size = image.getSize();
    if (size.width > maxWidth && maxWidth > 0) {
      image = image.resize({ width: maxWidth });
    }
    const finalSize = image.getSize();
    return {
      width: finalSize.width,
      height: finalSize.height,
      pngBuffer: image.toPNG(),
    };
  }

  disposeAll(): void {
    for (const record of this.tabs.values()) {
      if (!record.view.webContents.isDestroyed()) {
        this.opts.ipcRouter.unregisterWebContents(record.view.webContents.id);
        record.view.webContents.close({ waitForBeforeUnload: false });
      }
    }
    this.tabs.clear();
    this.webContentsToPreviewId.clear();
    this.activePreviewTabId = null;
  }

  private toDto(record: PreviewTabRecord): PreviewTabStateDto {
    const currentUrl = !record.view.webContents.isDestroyed() ? record.view.webContents.getURL() : record.url;
    return {
      previewTabId: record.previewTabId,
      title: record.title,
      url: currentUrl || record.url,
      loading: record.loading,
    };
  }
}
