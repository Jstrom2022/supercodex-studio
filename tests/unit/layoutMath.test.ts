// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  computeWorkspaceBounds,
  STATUS_BAR_HEIGHT,
  TOP_BAR_HEIGHT,
} from '@main/window/layout-math';

describe('WorkspaceWindow Layout Math with Project File Editor Pane', () => {
  it('splits chatBounds and editorBounds cleanly when editorVisible is true', () => {
    const layout = computeWorkspaceBounds({
      contentWidth: 1440,
      contentHeight: 920,
      sidebarCollapsed: false,
      sidebarWidth: 320,
      previewVisible: false,
      previewRatio: 0.42,
      hasActivePreview: false,
      editorVisible: true,
      editorRatio: 0.5,
      editorMaximized: false,
      modalOpen: false,
    });

    const expectedWorkW = 1440 - 320;
    const expectedWorkH = 920 - TOP_BAR_HEIGHT - STATUS_BAR_HEIGHT;

    expect(layout.previewBounds).toBeNull();
    expect(layout.chatBounds).not.toBeNull();
    expect(layout.editorBounds).not.toBeNull();
    expect(layout.chatBounds!.x).toBe(0);
    expect(layout.chatBounds!.y).toBe(TOP_BAR_HEIGHT);
    expect(layout.chatBounds!.height).toBe(expectedWorkH);
    expect(layout.editorBounds!.x).toBe(layout.chatBounds!.width);
    expect(layout.chatBounds!.width + layout.editorBounds!.width).toBe(expectedWorkW);
    expect(layout.editorBounds!.width).toBe(560);
  });

  it('hides chatBounds and expands editorBounds across the full work area when editorMaximized is true', () => {
    const layout = computeWorkspaceBounds({
      contentWidth: 1440,
      contentHeight: 920,
      sidebarCollapsed: true,
      sidebarWidth: 320,
      previewVisible: true,
      previewRatio: 0.42,
      hasActivePreview: true,
      editorVisible: true,
      editorRatio: 0.5,
      editorMaximized: true,
      modalOpen: false,
    });

    expect(layout.chatBounds).toBeNull();
    expect(layout.previewBounds).toBeNull();
    expect(layout.editorBounds).toEqual({
      x: 0,
      y: TOP_BAR_HEIGHT,
      width: 1440,
      height: 920 - TOP_BAR_HEIGHT - STATUS_BAR_HEIGHT,
    });
  });

  it('gives modalOpen highest priority and hides all child bounds', () => {
    const layout = computeWorkspaceBounds({
      contentWidth: 1280,
      contentHeight: 800,
      sidebarCollapsed: false,
      sidebarWidth: 320,
      previewVisible: false,
      previewRatio: 0.42,
      hasActivePreview: false,
      editorVisible: true,
      editorRatio: 0.6,
      editorMaximized: false,
      modalOpen: true,
    });

    expect(layout.chatBounds).toBeNull();
    expect(layout.previewBounds).toBeNull();
    expect(layout.editorBounds).toBeNull();
  });
});
