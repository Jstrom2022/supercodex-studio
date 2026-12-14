// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PreviewBrowserConfigSchema, type PreviewConsoleEntry, type PreviewTabStateDto } from '@shared';
import {
  PreviewBrowserTools,
  validatePreviewTargetUrl,
  type PreviewTabHost,
} from '@main/browser-tools/preview-browser-tools';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-preview-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

function createFakePreviewHost(): PreviewTabHost & {
  tabs: Map<number, PreviewTabStateDto>;
  consoleMap: Map<number, PreviewConsoleEntry[]>;
} {
  let nextId = 101;
  let activeId: number | null = null;
  const tabs = new Map<number, PreviewTabStateDto>();
  const consoleMap = new Map<number, PreviewConsoleEntry[]>();

  return {
    tabs,
    consoleMap,
    getTabsDto: () => Array.from(tabs.values()),
    getTabDto: id => tabs.get(id) ?? null,
    getActivePreviewTabId: () => activeId,
    openTab: (url: string, activate = true) => {
      const id = nextId++;
      const dto: PreviewTabStateDto = { previewTabId: id, title: 'Preview Page', url, loading: false };
      tabs.set(id, dto);
      consoleMap.set(id, []);
      if (activate || activeId === null) activeId = id;
      return dto;
    },
    activateTab: id => {
      if (!tabs.has(id)) return false;
      activeId = id;
      return true;
    },
    closeTab: id => {
      if (!tabs.delete(id)) return false;
      if (activeId === id) activeId = null;
      return true;
    },
    navigateTab: async (id, url) => {
      const t = tabs.get(id);
      if (!t) return false;
      t.url = url;
      return true;
    },
    goBack: id => tabs.has(id),
    goForward: id => tabs.has(id),
    reload: id => tabs.has(id),
    isLoading: () => false,
    getConsoleLogs: (id, level, limit = 50) => {
      const list = consoleMap.get(id) ?? [];
      const filtered = level && level !== 'all' ? list.filter(e => e.level === level) : list;
      return filtered.slice(-limit);
    },
    executeJavaScript: async <T,>(_id: number, script: string): Promise<T> => {
      if (script.includes('includeLinks')) {
        return { title: 'Demo App', url: 'http://127.0.0.1:3000/', content: 'Hello Preview', truncated: false } as T;
      }
      return { ok: true, note: 'clicked', url: 'http://127.0.0.1:3000/', title: 'Demo App' } as T;
    },
    captureScreenshotPng: async () => ({
      width: 800,
      height: 600,
      pngBuffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    }),
  };
}

describe('PreviewBrowserTools security isolation & dual-level gating', () => {
  it('blocks non-http(s) protocols, embedded webcodex port, and denylisted hosts', () => {
    const opts = { blockedHosts: ['mail.google.com', '*.bank.local'], embeddedWebCodexPort: 58240 };

    expect(validatePreviewTargetUrl('file:///etc/passwd', opts).ok).toBe(false);
    expect(validatePreviewTargetUrl('javascript:alert(1)', opts).ok).toBe(false);
    expect(validatePreviewTargetUrl('chrome://settings', opts).ok).toBe(false);
    expect(validatePreviewTargetUrl('data:text/html,hi', opts).ok).toBe(false);

    // Embedded webcodex server port must be blocked on loopback
    expect(validatePreviewTargetUrl('http://127.0.0.1:58240/mcp', opts).ok).toBe(false);
    expect(validatePreviewTargetUrl('http://localhost:58240/healthz', opts).ok).toBe(false);

    // Denylisted domains blocked
    expect(validatePreviewTargetUrl('https://mail.google.com/mail', opts).ok).toBe(false);
    expect(validatePreviewTargetUrl('https://portal.bank.local/login', opts).ok).toBe(false);

    // Legitimate local dev server allowed
    expect(validatePreviewTargetUrl('http://127.0.0.1:3000/dashboard', opts).ok).toBe(true);
  });

  it('exposes 7 read tools when aiCanRead=true and all 12 tools when aiCanControl=true', () => {
    const host = createFakePreviewHost();
    let cfg = PreviewBrowserConfigSchema.parse({ enabled: true, aiCanRead: true, aiCanControl: false });
    const tools = new PreviewBrowserTools({
      registry: host,
      getConfig: () => cfg,
      getEmbeddedWebCodexPort: () => 58240,
      screenshotsDir: makeTmpDir(),
    });

    const readOnly = tools.getToolDescriptors(new Set());
    expect(readOnly).toHaveLength(7);
    expect(readOnly.map(t => t.name)).toContain('browser_console_logs');
    expect(readOnly.map(t => t.name)).toContain('browser_screenshot_tab');

    cfg = PreviewBrowserConfigSchema.parse({ enabled: true, aiCanRead: true, aiCanControl: true });
    const full = tools.getToolDescriptors(new Set());
    expect(full).toHaveLength(12);
    expect(full.map(t => t.name)).toContain('browser_open_tab');
    expect(full.map(t => t.name)).toContain('browser_interact_tab');
  });

  it('isolates preview tabs (>=101), reads console logs & saves screenshots, and rejects unknown/chat IDs', async () => {
    const host = createFakePreviewHost();
    const shotsDir = makeTmpDir();
    let cfg = PreviewBrowserConfigSchema.parse({ enabled: true, aiCanRead: true, aiCanControl: false });
    const tools = new PreviewBrowserTools({
      registry: host,
      getConfig: () => cfg,
      getEmbeddedWebCodexPort: () => 58240,
      screenshotsDir: shotsDir,
    });

    // Control disabled -> browser_open_tab rejected
    const blockedAct = await tools.executeTool('browser_open_tab', { url: 'http://127.0.0.1:3000/' });
    expect(blockedAct.content[0]!.text).toContain('control is disabled');

    // Enable control and open tab -> receives previewTabId 101
    cfg = PreviewBrowserConfigSchema.parse({ enabled: true, aiCanRead: true, aiCanControl: true });
    const opened = await tools.executeTool('browser_open_tab', { url: 'http://127.0.0.1:3000/' });
    expect(JSON.parse(opened.content[0]!.text).tabId).toBe(101);

    // Chat tab id (e.g. 1 or 2) does not exist in PreviewTabRegistry
    const unknownTab = await tools.executeTool('browser_read_tab', { tabId: 1 });
    expect(unknownTab.content[0]!.text).toContain('does not exist');

    // Console logs & screenshot work on previewTabId 101
    host.consoleMap.get(101)!.push({ level: 'error', message: 'TypeError: boom', timestamp: Date.now() });
    const logsRes = await tools.executeTool('browser_console_logs', { tabId: 101, level: 'error' });
    expect(logsRes.content[0]!.text).toContain('TypeError: boom');

    const shotRes = await tools.executeTool('browser_screenshot_tab', { tabId: 101 });
    const shotMeta = JSON.parse(shotRes.content[0]!.text) as { savedPath: string; width: number };
    expect(shotMeta.width).toBe(800);
    expect(fs.existsSync(shotMeta.savedPath)).toBe(true);
  });
});
