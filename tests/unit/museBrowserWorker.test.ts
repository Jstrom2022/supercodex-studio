// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as {
  JSDOM: new (
    html: string,
    opts?: { url?: string; runScripts?: 'dangerously' | 'outside-only' },
  ) => {
    window: Window & typeof globalThis & { eval: (code: string) => unknown; close: () => void };
  };
};

interface FakeCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  expirationDate?: number;
}

interface FakeWindowRecord {
  options: Record<string, unknown>;
  urls: string[];
  currentUrl: string;
  throttlingHistory: boolean[];
  executedScripts: string[];
  destroyed: boolean;
  domReadyListeners: Array<() => void>;
  cookieStore: FakeCookie[];
}

const createdWindows: FakeWindowRecord[] = [];
const partitionSessions = new Map<string, FakeCookie[]>();

vi.mock('electron', () => {
  class FakeBrowserWindow {
    readonly record: FakeWindowRecord;
    readonly webContents: Record<string, unknown>;

    constructor(options: Record<string, unknown>) {
      const ses = (options.webPreferences as { session?: { _cookieStore?: FakeCookie[] } } | undefined)?.session;
      const record: FakeWindowRecord = {
        options,
        urls: [],
        currentUrl: '',
        throttlingHistory: [],
        executedScripts: [],
        destroyed: false,
        domReadyListeners: [],
        cookieStore: ses?._cookieStore ?? [],
      };
      this.record = record;
      createdWindows.push(record);

      this.webContents = {
        debugger: {
          isAttached: () => false,
          attach: vi.fn(),
          detach: vi.fn(),
          sendCommand: vi.fn(async () => ({})),
        },
        setUserAgent: vi.fn(),
        setAudioMuted: vi.fn(),
        setWindowOpenHandler: vi.fn(),
        setBackgroundThrottling: vi.fn((allowed: boolean) => {
          record.throttlingHistory.push(allowed);
        }),
        getURL: () => record.currentUrl,
        on: (event: string, listener: () => void) => {
          if (event === 'dom-ready') record.domReadyListeners.push(listener);
        },
        sendInputEvent: vi.fn(),
        executeJavaScript: vi.fn(async (expr: string) => {
          record.executedScripts.push(expr);
          if (expr.includes("return 'ready'")) return 'ready';
          if (expr.includes("document.querySelector('textarea')") && expr.startsWith('!!')) {
            return record.currentUrl.startsWith('https://muse.ai');
          }
          if (expr.includes('window.location.pathname')) return false;
          if (expr.includes('getBoundingClientRect')) return JSON.stringify({ x: 100, y: 100 });
          if (expr.includes('HTMLTextAreaElement.prototype')) return 5;
          if (expr.includes("return 'clicked'")) return 'clicked';
          if (expr.includes('hatch-chat-attachment-presentation-') && expr.includes('JSON.stringify(list)')) {
            // Odd call = baseline before prompt (empty); even call = newly generated image with unique URL
            const listCalls = record.executedScripts.filter(s => s.includes('JSON.stringify(list)')).length;
            if (listCalls % 2 === 1) return '[]';
            const imgUrl = `https://muse.ai/gen/output-${listCalls}.png`;
            return JSON.stringify([
              {
                tid: 'hatch-chat-attachment-presentation-image',
                hasVideo: false,
                hasImg: true,
                src: imgUrl,
                vSrc: '',
                iSrc: imgUrl,
                w: 1024,
                h: 1024,
                videoWrapper: false,
                videoReady: '',
                label: '',
              },
            ]);
          }
          if (expr.includes('btoa(s)')) {
            return JSON.stringify({
              ok: true,
              mime: 'image/png',
              size: 4,
              url: 'https://muse.ai/gen/output.png',
              b64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'),
            });
          }
          return 0;
        }),
      };
    }

    isDestroyed(): boolean {
      return this.record.destroyed;
    }

    destroy(): void {
      this.record.destroyed = true;
    }

    async loadURL(url: string): Promise<void> {
      this.record.currentUrl = url;
      this.record.urls.push(url);
      for (const fn of this.record.domReadyListeners) {
        fn();
      }
    }
  }

  return {
    BrowserWindow: FakeBrowserWindow,
    session: {
      fromPartition: vi.fn((partition: string) => {
        let store = partitionSessions.get(partition);
        if (!store) {
          store = [];
          partitionSessions.set(partition, store);
        }
        return {
          _cookieStore: store,
          setUserAgent: vi.fn(),
          setPermissionRequestHandler: vi.fn(),
          webRequest: { onBeforeSendHeaders: vi.fn() },
          on: vi.fn(),
          removeListener: vi.fn(),
          cookies: {
            get: vi.fn(async () => [...store!]),
            set: vi.fn(async (details: FakeCookie) => {
              const idx = store!.findIndex(c => c.name === details.name);
              if (idx >= 0) store![idx] = details;
              else store!.push(details);
            }),
            remove: vi.fn(async (_url: string, name: string) => {
              const idx = store!.findIndex(c => c.name === name);
              if (idx >= 0) store!.splice(idx, 1);
            }),
          },
        };
      }),
    },
  };
});

import {
  ElectronMuseBrowserWorker,
  HIDDEN_PAGE_OPTIMIZE_JS,
  HIDDEN_WINDOW_HEIGHT,
  HIDDEN_WINDOW_WIDTH,
  PAUSE_PAGE_MEDIA_JS,
} from '@main/muse-gateway/browser-worker';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-muse-worker-test-'));
  tmpDirs.push(dir);
  return dir;
}

beforeEach(() => {
  createdWindows.length = 0;
  partitionSessions.clear();
});

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('ElectronMuseBrowserWorker resource & lifecycle optimizations', () => {
  it('creates hidden windows at 1024x640, injects optimization script on http(s) dom-ready, and parks media workers to about:blank', async () => {
    const worker = new ElectronMuseBrowserWorker({ getMaxWorkers: () => 2, idleTtlMs: 120_000 });
    const mediaDir = makeTmpDir();

    try {
      const out = await worker.generateMedia({
        accountId: 'acc_1',
        cookies: { hatch_sess: 'sess-token-1' },
        cookiesExp: {},
        prompt: 'draw a cat',
        expect: 'image',
        timeoutMs: 15_000,
        mediaDir,
      });

      expect(out.kind).toBe('image');
      expect(fs.existsSync(out.path)).toBe(true);
      expect(createdWindows).toHaveLength(1);

      const win = createdWindows[0]!;
      expect(win.options.width).toBe(HIDDEN_WINDOW_WIDTH);
      expect(win.options.height).toBe(HIDDEN_WINDOW_HEIGHT);
      expect(win.options.show).toBe(false);

      // Injected on https://muse.ai/thread/new, not on about:blank
      const optInjections = win.executedScripts.filter(s => s.includes('__scMuseHiddenOptimized'));
      expect(optInjections.length).toBe(1);

      // Parked to about:blank and throttled after generateMedia finishes
      expect(win.currentUrl).toBe('about:blank');
      expect(win.throttlingHistory[win.throttlingHistory.length - 1]).toBe(true);

      // Session cookies remain readable even while parked on about:blank
      const rotated = await worker.readRotatedCookies('acc_1');
      expect(rotated?.cookies.hatch_sess).toBe('sess-token-1');

      // Next media request for same account reuses the parked window without spawning a new one
      const out2 = await worker.generateMedia({
        accountId: 'acc_1',
        cookies: { hatch_sess: 'sess-token-1' },
        cookiesExp: {},
        prompt: 'draw a dog',
        expect: 'image',
        timeoutMs: 15_000,
        mediaDir,
      });
      expect(out2.kind).toBe('image');
      expect(createdWindows).toHaveLength(1);
      // Unthrottled during work, then re-throttled & parked again
      expect(win.throttlingHistory).toEqual([true, false, true]);
      expect(win.currentUrl).toBe('about:blank');
    } finally {
      await worker.disposeAll();
    }
  });

  it('keeps page loaded for verifySessionPage while pausing media and enabling background throttling', async () => {
    const worker = new ElectronMuseBrowserWorker({ getMaxWorkers: () => 2 });
    try {
      const res = await worker.verifySessionPage('acc_verify', { hatch_sess: 'sess-v' }, {});
      expect(res.ok).toBe(true);
      expect(createdWindows).toHaveLength(1);

      const win = createdWindows[0]!;
      expect(win.currentUrl).toBe('https://muse.ai/thread/new');
      expect(win.throttlingHistory[win.throttlingHistory.length - 1]).toBe(true);
      expect(win.executedScripts.some(s => s === PAUSE_PAGE_MEDIA_JS)).toBe(true);
    } finally {
      await worker.disposeAll();
    }
  });

  it('evicts oldest idle workers when exceeding maxWorkers and never reclaims busy slots on idle sweep', async () => {
    const worker = new ElectronMuseBrowserWorker({ getMaxWorkers: () => 2, idleTtlMs: 5_000 });
    try {
      await worker.verifySessionPage('acc_a', { hatch_sess: 'a' }, {});
      await new Promise(r => setTimeout(r, 10));
      await worker.verifySessionPage('acc_b', { hatch_sess: 'b' }, {});
      expect(worker.getActiveWorkerCount()).toBe(2);

      // Opening a 3rd account must evict the oldest idle worker (acc_a)
      await worker.verifySessionPage('acc_c', { hatch_sess: 'c' }, {});
      expect(worker.getActiveWorkerCount()).toBe(2);
      expect(createdWindows[0]!.destroyed).toBe(true);
      expect(createdWindows[1]!.destroyed).toBe(false);
      expect(createdWindows[2]!.destroyed).toBe(false);

      // Mark acc_b busy internally to simulate a long-running task (> idleTtlMs)
      const slotsMap = (worker as unknown as { slots: Map<string, { busy: boolean; lastUsedMs: number }> }).slots;
      const slotB = slotsMap.get('acc_b')!;
      const slotC = slotsMap.get('acc_c')!;
      slotB.busy = true;
      slotB.lastUsedMs = Date.now() - 60_000;
      slotC.lastUsedMs = Date.now() - 60_000;

      const reclaimed = await worker.reclaimIdleSlots(Date.now());
      expect(reclaimed).toBe(1);
      expect(worker.getActiveWorkerCount()).toBe(1);
      expect(createdWindows[1]!.destroyed).toBe(false); // busy slot protected
      expect(createdWindows[2]!.destroyed).toBe(true); // idle expired slot reclaimed

      // closeAllWorkers destroys remaining slots cleanly
      await worker.closeAllWorkers();
      expect(worker.getActiveWorkerCount()).toBe(0);
      expect(createdWindows[1]!.destroyed).toBe(true);
    } finally {
      await worker.disposeAll();
    }
  });

  it('suppresses video autoplay/loop playback and decorative animations while preserving video metadata', () => {
    const dom = new JSDOM(
      `<!doctype html><html><head></head><body><video autoplay loop src="https://muse.ai/v.mp4"></video></body></html>`,
      { runScripts: 'outside-only' },
    );
    const { window } = dom;
    const video = window.document.querySelector('video')!;

    let paused = false;
    const pauseSpy = vi.fn(() => {
      paused = true;
    });
    Object.defineProperty(video, 'paused', { get: () => paused, configurable: true });
    Object.defineProperty(video, 'readyState', { get: () => 2, configurable: true });
    Object.defineProperty(video, 'videoWidth', { get: () => 1280, configurable: true });
    Object.defineProperty(video, 'videoHeight', { get: () => 720, configurable: true });
    Object.defineProperty(video, 'duration', { get: () => 5.0, configurable: true });
    video.pause = pauseSpy;

    // Evaluate twice to verify idempotency
    window.eval(HIDDEN_PAGE_OPTIMIZE_JS);
    window.eval(HIDDEN_PAGE_OPTIMIZE_JS);

    expect(window.document.querySelectorAll('#__sc-muse-no-anim')).toHaveLength(1);
    expect(video.hasAttribute('autoplay')).toBe(false);
    expect(video.hasAttribute('loop')).toBe(false);
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    // Simulate page JS attempting to play video again after metadata loads
    paused = false;
    video.setAttribute('loop', '');
    video.dispatchEvent(new window.Event('playing'));
    expect(video.hasAttribute('loop')).toBe(false);
    expect(pauseSpy).toHaveBeenCalledTimes(2);

    // Metadata required by openVideoViewer stays completely intact
    expect(video.videoWidth).toBe(1280);
    expect(video.videoHeight).toBe(720);
    expect(video.duration).toBe(5.0);

    // PAUSE_PAGE_MEDIA_JS pauses any newly active media element
    paused = false;
    window.eval(PAUSE_PAGE_MEDIA_JS);
    expect(pauseSpy).toHaveBeenCalledTimes(3);
  });
});
