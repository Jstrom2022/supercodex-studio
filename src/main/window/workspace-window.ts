// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { BaseWindow, nativeTheme, WebContentsView } from 'electron';
import { IPC_CHANNELS, type ShellStateSnapshot } from '@shared';
import type { IpcRouter } from '../ipc/ipc-router';
import {
  computeWorkspaceBounds,
  PREVIEW_HEADER_HEIGHT,
  STATUS_BAR_HEIGHT,
  TOP_BAR_HEIGHT,
  type LayoutRect,
  type WorkspaceLayoutBounds,
  type WorkspaceLayoutInput,
} from './layout-math';

export {
  computeWorkspaceBounds,
  PREVIEW_HEADER_HEIGHT,
  STATUS_BAR_HEIGHT,
  TOP_BAR_HEIGHT,
  type LayoutRect,
  type WorkspaceLayoutBounds,
  type WorkspaceLayoutInput,
};

export type WindowThemePref = 'system' | 'light' | 'dark';

const DARK_WINDOW_BG = '#0b0c0e';
const LIGHT_WINDOW_BG = '#f2f3f6';

function resolveWindowBg(theme: WindowThemePref): string {
  if (theme === 'dark') return DARK_WINDOW_BG;
  if (theme === 'light') return LIGHT_WINDOW_BG;
  return nativeTheme.shouldUseDarkColors ? DARK_WINDOW_BG : LIGHT_WINDOW_BG;
}

export interface WorkspaceWindowOptions {
  shellPreloadPath: string;
  rendererUrl?: string;
  rendererHtmlPath: string;
  ipcRouter: IpcRouter;
  initialTheme?: WindowThemePref;
  initialLayout: {
    sidebarCollapsed: boolean;
    sidebarWidth: number;
    previewVisible: boolean;
    previewRatio: number;
    editorVisible: boolean;
    editorRatio: number;
    editorMaximized: boolean;
  };
  iconPath?: string;
  onCloseAttempt: (event: Electron.Event) => void;
  onFullScreenChange?: (fullScreen: boolean) => void;
}

/**
 * Native Electron `BaseWindow` composing:
 * 1. Bottom layer: `shellView` (full window, renders TopTabBar, StatusBar, ControlSidebar, Modals).
 * 2. Top layer left/center: `activeChatView` (untrusted AI chat page).
 * 3. Top layer right-middle (optional): `activePreviewView` (isolated local preview sandbox).
 */
export class WorkspaceWindow {
  readonly baseWindow: BaseWindow;
  readonly shellView: WebContentsView;
  private readonly ipcRouter: IpcRouter;
  private attachedChatView: WebContentsView | null = null;
  private attachedPreviewView: WebContentsView | null = null;
  private themePref: WindowThemePref;
  private readonly handleNativeThemeUpdated: () => void;
  private layoutState: {
    sidebarCollapsed: boolean;
    sidebarWidth: number;
    previewVisible: boolean;
    previewRatio: number;
    editorVisible: boolean;
    editorRatio: number;
    editorMaximized: boolean;
    modalOpen: boolean;
  };

  constructor(opts: WorkspaceWindowOptions) {
    this.ipcRouter = opts.ipcRouter;
    this.themePref = opts.initialTheme ?? 'dark';
    nativeTheme.themeSource = this.themePref;

    this.layoutState = {
      ...opts.initialLayout,
      modalOpen: false,
    };

    const isMac = process.platform === 'darwin';
    this.baseWindow = new BaseWindow({
      width: 1440,
      height: 920,
      minWidth: 1024,
      minHeight: 680,
      title: 'SuperCodex Studio',
      backgroundColor: resolveWindowBg(this.themePref),
      show: true,
      ...(isMac
        ? {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: { x: 14, y: 15 },
          }
        : {}),
      ...(opts.iconPath ? { icon: opts.iconPath } : {}),
    });

    this.shellView = new WebContentsView({
      webPreferences: {
        preload: opts.shellPreloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
      },
    });

    this.ipcRouter.registerWebContentsRole(this.shellView.webContents.id, 'shell');
    this.baseWindow.contentView.addChildView(this.shellView);

    this.shellView.webContents.on('destroyed', () => {
      this.ipcRouter.unregisterWebContents(this.shellView.webContents.id);
    });

    this.handleNativeThemeUpdated = () => {
      if (this.baseWindow.isDestroyed()) return;
      if (this.themePref === 'system') {
        this.baseWindow.setBackgroundColor(resolveWindowBg('system'));
      }
    };
    nativeTheme.on('updated', this.handleNativeThemeUpdated);
    this.baseWindow.on('closed', () => {
      nativeTheme.removeListener('updated', this.handleNativeThemeUpdated);
    });

    this.baseWindow.on('resize', () => this.relayout());
    this.baseWindow.on('maximize', () => this.relayout());
    this.baseWindow.on('unmaximize', () => this.relayout());
    this.baseWindow.on('enter-full-screen', () => {
      this.relayout();
      opts.onFullScreenChange?.(true);
    });
    this.baseWindow.on('leave-full-screen', () => {
      this.relayout();
      opts.onFullScreenChange?.(false);
    });
    this.baseWindow.on('close', opts.onCloseAttempt);

    if (opts.rendererUrl) {
      void this.shellView.webContents.loadURL(opts.rendererUrl);
    } else {
      void this.shellView.webContents.loadFile(opts.rendererHtmlPath);
    }

    this.relayout();
  }

  applyTheme(theme: WindowThemePref): void {
    this.themePref = theme;
    nativeTheme.themeSource = theme;
    if (!this.baseWindow.isDestroyed()) {
      this.baseWindow.setBackgroundColor(resolveWindowBg(theme));
    }
  }

  isFullScreen(): boolean {
    if (this.baseWindow.isDestroyed()) return false;
    return this.baseWindow.isFullScreen();
  }

  updateLayout(patch: Partial<WorkspaceWindow['layoutState']>): void {
    this.layoutState = { ...this.layoutState, ...patch };
    this.relayout();
  }

  setModalOpen(open: boolean): void {
    if (this.layoutState.modalOpen === open) return;
    this.layoutState.modalOpen = open;
    this.relayout();
  }

  syncActiveViews(activeChatView: WebContentsView | null, activePreviewView: WebContentsView | null): void {
    if (this.attachedChatView !== activeChatView) {
      if (this.attachedChatView) {
        try {
          this.baseWindow.contentView.removeChildView(this.attachedChatView);
        } catch {
          // ignore if already removed
        }
      }
      this.attachedChatView = activeChatView;
    }

    if (this.attachedPreviewView !== activePreviewView) {
      if (this.attachedPreviewView) {
        try {
          this.baseWindow.contentView.removeChildView(this.attachedPreviewView);
        } catch {
          // ignore
        }
      }
      this.attachedPreviewView = activePreviewView;
    }

    this.relayout();
  }

  relayout(): void {
    if (this.baseWindow.isDestroyed()) return;
    const contentBounds = this.baseWindow.getContentBounds();
    const layout = computeWorkspaceBounds({
      contentWidth: contentBounds.width,
      contentHeight: contentBounds.height,
      sidebarCollapsed: this.layoutState.sidebarCollapsed,
      sidebarWidth: this.layoutState.sidebarWidth,
      previewVisible: this.layoutState.previewVisible,
      previewRatio: this.layoutState.previewRatio,
      hasActivePreview: Boolean(this.attachedPreviewView),
      editorVisible: this.layoutState.editorVisible,
      editorRatio: this.layoutState.editorRatio,
      editorMaximized: this.layoutState.editorMaximized,
      modalOpen: this.layoutState.modalOpen,
    });

    this.shellView.setBounds(layout.shellBounds);

    const children = this.baseWindow.contentView.children;

    if (this.attachedChatView && !this.attachedChatView.webContents.isDestroyed()) {
      if (layout.chatBounds) {
        if (!children.includes(this.attachedChatView)) {
          this.baseWindow.contentView.addChildView(this.attachedChatView);
        }
        this.attachedChatView.setBounds(layout.chatBounds);
      } else if (children.includes(this.attachedChatView)) {
        this.baseWindow.contentView.removeChildView(this.attachedChatView);
      }
    }

    if (this.attachedPreviewView && !this.attachedPreviewView.webContents.isDestroyed()) {
      if (layout.previewBounds) {
        if (!children.includes(this.attachedPreviewView)) {
          this.baseWindow.contentView.addChildView(this.attachedPreviewView);
        }
        this.attachedPreviewView.setBounds(layout.previewBounds);
      } else if (children.includes(this.attachedPreviewView)) {
        this.baseWindow.contentView.removeChildView(this.attachedPreviewView);
      }
    }
  }

  sendShellState(snapshot: ShellStateSnapshot): void {
    if (this.shellView.webContents.isDestroyed()) return;
    try {
      this.shellView.webContents.send(IPC_CHANNELS.PUSH_SHELL_STATE_UPDATED, snapshot);
    } catch {
      // ignore during shutdown
    }
  }

  showAndFocus(): void {
    if (this.baseWindow.isDestroyed()) return;
    if (this.baseWindow.isMinimized()) {
      this.baseWindow.restore();
    }
    this.baseWindow.show();
    this.baseWindow.focus();
  }
}
