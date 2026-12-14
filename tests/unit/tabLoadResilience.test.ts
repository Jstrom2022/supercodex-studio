// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it } from 'vitest';
import { BUILTIN_AI_SITES, isHttpPageUrl } from '@shared';
import { buildLoadErrorDataUrl, buildLoadErrorHtml } from '@main/window/load-error-page';
import { pruneFunctionHistory } from '@chat-engine/render_prescript/src/mcpexecute/storage';

const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

afterEach(() => {
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(globalThis, 'localStorage', originalLocalStorageDescriptor);
  } else {
    delete (globalThis as Record<string, unknown>).localStorage;
  }
});

describe('Built-in AI presets, HTTP page guard & load error page', () => {
  it('excludes muse and includes Microsoft Copilot in primary built-in presets', () => {
    expect(BUILTIN_AI_SITES.some(site => site.id === 'muse' || site.hostname === 'muse.ai')).toBe(false);
    const primary = BUILTIN_AI_SITES.filter(site => site.category === 'primary');
    expect(primary).toHaveLength(7);
    expect(primary.some(site => site.id === 'microsoft-copilot' && site.hostname === 'copilot.cloud.microsoft')).toBe(
      true,
    );
  });

  it('recognizes only http and https URLs as web pages', () => {
    expect(isHttpPageUrl('https://chatgpt.com/')).toBe(true);
    expect(isHttpPageUrl('http://127.0.0.1:8080/chat')).toBe(true);
    expect(isHttpPageUrl('chrome-error://chromewebdata/')).toBe(false);
    expect(isHttpPageUrl('data:text/html;charset=utf-8,hello')).toBe(false);
    expect(isHttpPageUrl('about:blank')).toBe(false);
    expect(isHttpPageUrl('javascript:alert(1)')).toBe(false);
    expect(isHttpPageUrl('')).toBe(false);
  });

  it('builds localized, strictly escaped load error HTML and data URLs', () => {
    const zhHtml = buildLoadErrorHtml({
      locale: 'zh-CN',
      failedUrl: 'https://example.com/chat?q="><script>alert(1)</script>',
      errorCode: -7,
      errorDescription: 'ERR_TIMED_OUT',
      homeUrl: 'https://example.com/',
    });

    expect(zhHtml).toContain('无法加载页面');
    expect(zhHtml).toContain('ERR_TIMED_OUT (-7)');
    expect(zhHtml).toContain('重新加载');
    expect(zhHtml).toContain('返回站点首页');
    expect(zhHtml).not.toContain('<script>');
    expect(zhHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const sameHomeHtml = buildLoadErrorHtml({
      locale: 'en',
      failedUrl: 'https://example.com/',
      errorCode: -7,
      errorDescription: 'ERR_TIMED_OUT',
      homeUrl: 'https://example.com/',
    });
    expect(sameHomeHtml).toContain('Unable to load page');
    expect(sameHomeHtml).toContain('Retry');
    expect(sameHomeHtml).not.toContain('Open site home');

    const unsafeUrlHtml = buildLoadErrorHtml({
      locale: 'en',
      failedUrl: 'javascript:alert(1)',
      errorCode: -2,
      errorDescription: 'ERR_FAILED',
      homeUrl: 'data:text/html,evil',
    });
    expect(unsafeUrlHtml).not.toContain('href=');

    const dataUrl = buildLoadErrorDataUrl({
      locale: 'en',
      failedUrl: 'https://example.com/',
      errorCode: -7,
      errorDescription: 'ERR_TIMED_OUT',
    });
    expect(dataUrl.startsWith('data:text/html;charset=utf-8,')).toBe(true);
    expect(isHttpPageUrl(dataUrl)).toBe(false);
  });

  it('survives opaque-origin SecurityError in pruneFunctionHistory without throwing', () => {
    const throwingStorage = {
      getItem: () => {
        throw new DOMException("Failed to read 'localStorage'", 'SecurityError');
      },
      removeItem: () => {
        throw new DOMException("Failed to remove from 'localStorage'", 'SecurityError');
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: throwingStorage,
    });

    expect(() => pruneFunctionHistory()).not.toThrow();
  });
});
