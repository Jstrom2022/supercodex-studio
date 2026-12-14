// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

export const TOP_BAR_HEIGHT = 44;
export const STATUS_BAR_HEIGHT = 26;
export const PREVIEW_HEADER_HEIGHT = 36;

export interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorkspaceLayoutInput {
  contentWidth: number;
  contentHeight: number;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  previewVisible: boolean;
  previewRatio: number;
  hasActivePreview: boolean;
  editorVisible?: boolean;
  editorRatio?: number;
  editorMaximized?: boolean;
  modalOpen: boolean;
}

export interface WorkspaceLayoutBounds {
  shellBounds: LayoutRect;
  chatBounds: LayoutRect | null;
  previewBounds: LayoutRect | null;
  editorBounds: LayoutRect | null;
}

/**
 * Pure geometric layout calculation for the BaseWindow + multi-WebContentsView host.
 * Kept free of `electron` imports so unit tests can run in plain Node.js.
 */
export function computeWorkspaceBounds(input: WorkspaceLayoutInput): WorkspaceLayoutBounds {
  const width = Math.max(640, Math.round(input.contentWidth));
  const height = Math.max(400, Math.round(input.contentHeight));

  const shellBounds: LayoutRect = { x: 0, y: 0, width, height };
  if (input.modalOpen) {
    return { shellBounds, chatBounds: null, previewBounds: null, editorBounds: null };
  }

  const sideW = input.sidebarCollapsed ? 0 : Math.min(460, Math.max(260, Math.round(input.sidebarWidth)));
  const workW = Math.max(320, width - sideW);
  const workH = Math.max(200, height - TOP_BAR_HEIGHT - STATUS_BAR_HEIGHT);

  // Project file editor pane (rendered directly inside shellView, mutually exclusive with preview split)
  if (input.editorVisible) {
    if (input.editorMaximized) {
      return {
        shellBounds,
        chatBounds: null,
        previewBounds: null,
        editorBounds: {
          x: 0,
          y: TOP_BAR_HEIGHT,
          width: workW,
          height: workH,
        },
      };
    }

    const ratio = Math.min(0.78, Math.max(0.25, input.editorRatio ?? 0.5));
    const minChatW = workW >= 560 ? 240 : Math.floor(workW * 0.35);
    const minEditorW = workW >= 560 ? 300 : Math.floor(workW * 0.45);
    const editorW = Math.max(minEditorW, Math.min(workW - minChatW, Math.round(workW * ratio)));
    const chatW = Math.max(160, workW - editorW);

    return {
      shellBounds,
      chatBounds: {
        x: 0,
        y: TOP_BAR_HEIGHT,
        width: chatW,
        height: workH,
      },
      previewBounds: null,
      editorBounds: {
        x: chatW,
        y: TOP_BAR_HEIGHT,
        width: Math.max(160, workW - chatW),
        height: workH,
      },
    };
  }

  if (input.previewVisible && input.hasActivePreview) {
    const ratio = Math.min(0.75, Math.max(0.2, input.previewRatio));
    const previewW = Math.max(240, Math.min(workW - 240, Math.round(workW * ratio)));
    const chatW = Math.max(200, workW - previewW - 1);
    const previewBodyH = Math.max(120, workH - PREVIEW_HEADER_HEIGHT);

    return {
      shellBounds,
      chatBounds: {
        x: 0,
        y: TOP_BAR_HEIGHT,
        width: chatW,
        height: workH,
      },
      previewBounds: {
        x: chatW + 1,
        y: TOP_BAR_HEIGHT + PREVIEW_HEADER_HEIGHT,
        width: Math.max(180, workW - chatW - 1),
        height: previewBodyH,
      },
      editorBounds: null,
    };
  }

  return {
    shellBounds,
    chatBounds: {
      x: 0,
      y: TOP_BAR_HEIGHT,
      width: workW,
      height: workH,
    },
    previewBounds: null,
    editorBounds: null,
  };
}
