// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserWindow, session, type Session } from 'electron';
import type { MuseQuotaDto } from '@shared';
import type { LogManager } from '../storage/log-manager';
import { buildCleanChromeUserAgent, buildCleanSecChUaHeaders } from '../window/clean-session';
import { cleanAuthCookies, parseMuseQuotaText, REFERENCE_MIME_EXT } from './prompt-builder';
import {
  EPHEMERAL_AUTH_COOKIES,
  MUSE_SITE_URL,
  MUSE_THREAD_NEW_URL,
  MuseAuthError,
  MuseCancelledError,
  MuseGenerationError,
  MuseModelRefusalError,
  MuseServiceBusyError,
  type MuseChatStreamParams,
  type MuseCookieExpiryMap,
  type MuseCookieMap,
  type MuseGenerateMediaParams,
  type MuseGenerationOutput,
  type MusePreparedReference,
  type MuseSessionCredentials,
  type MuseWorkerPort,
} from './types';

export const WORKER_IDLE_TTL_MS = 2 * 60 * 1000; // Reclaim idle hidden Chromium windows after 2 min
export const WORKER_IDLE_SWEEP_MS = 30_000;
export const HIDDEN_WINDOW_WIDTH = 1024;
export const HIDDEN_WINDOW_HEIGHT = 640;
const DEFAULT_LOGIN_WAIT_MS = 60_000;

/**
 * Injected into hidden muse.ai windows on dom-ready to prevent continuous offscreen
 * GPU video decoding and decorative CSS animations while preserving full <video>
 * metadata loading (videoWidth / videoHeight / duration / currentSrc).
 */
export const HIDDEN_PAGE_OPTIMIZE_JS = `(function(){
  if (window.__scMuseHiddenOptimized) return;
  window.__scMuseHiddenOptimized = true;
  try {
    if (!document.getElementById('__sc-muse-no-anim')) {
      var st = document.createElement('style');
      st.id = '__sc-muse-no-anim';
      st.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; }';
      (document.head || document.documentElement).appendChild(st);
    }
  } catch (e) {}
  function stopPlayback(v) {
    try {
      if (!v || v.tagName !== 'VIDEO') return;
      v.removeAttribute('autoplay');
      v.removeAttribute('loop');
      v.autoplay = false;
      v.loop = false;
      v.muted = true;
      if (!v.paused) v.pause();
    } catch (e) {}
  }
  document.querySelectorAll('video').forEach(stopPlayback);
  document.addEventListener('playing', function(e) { stopPlayback(e.target); }, true);
  document.addEventListener('loadedmetadata', function(e) { stopPlayback(e.target); }, true);
  document.addEventListener('play', function(e) {
    var v = e.target;
    if (v && v.tagName === 'VIDEO' && v.readyState >= 1) stopPlayback(v);
  }, true);
})()`;

export const PAUSE_PAGE_MEDIA_JS = `(function(){
  document.querySelectorAll('video,audio').forEach(function(m){
    try {
      m.removeAttribute('autoplay');
      m.removeAttribute('loop');
      m.autoplay = false;
      m.loop = false;
      if (!m.paused) m.pause();
    } catch (e) {}
  });
})()`;

interface WorkerSlot {
  accountId: string;
  win: BrowserWindow;
  ses: Session;
  lastUsedMs: number;
  cookieHash: string;
  busy: boolean;
  parked: boolean;
}

interface AttachmentInfo {
  tid: string;
  hasVideo: boolean;
  hasImg: boolean;
  src: string;
  vSrc: string;
  iSrc: string;
  w: number;
  h: number;
  videoWrapper: boolean;
  videoReady: string;
  label: string;
  viewer?: boolean;
}

const COMPOSER_ROOTS_FN = `
function __composerRoots(){
  var ov = document.querySelector('[data-testid="hatch-composer-placeholder-overlay"]');
  var legacy = ov ? (ov.closest('form') || (ov.parentElement && ov.parentElement.parentElement && ov.parentElement.parentElement.parentElement)) : null;
  if (legacy) return [legacy];
  var ta = document.querySelector('textarea');
  if (!ta) return [];
  var form = ta.closest('form');
  if (form) return [form];
  var out = [], el = ta.parentElement;
  for (var i = 0; i < 4 && el && el !== document.body; i++) { out.push(el); el = el.parentElement; }
  return out;
}
`;

const FILE_INPUT_JS = `(function(){${COMPOSER_ROOTS_FN}
  var inputs = Array.from(document.querySelectorAll('input[type="file"]'));
  var roots = __composerRoots();
  for (var i = 0; i < roots.length; i++) {
    var r = roots[i];
    var hit = inputs.find(function(x){ return r.contains(x); });
    if (hit) return hit;
  }
  return inputs[0] || null;
})()`;

const ATTACHED_COUNT_JS = `(function(){${COMPOSER_ROOTS_FN}
  var rx = /remove\\s*attachment|移除附件|删除附件/i;
  var bubble = '[class*=chat-user-bubble], [class*="group/msg"], [class*=hatch-chat-groupable-bubble]';
  var roots = __composerRoots();
  for (var i = 0; i < roots.length; i++) {
    var r = roots[i];
    var n = Array.from(r.querySelectorAll('button[aria-label]')).filter(function(b){
      return rx.test(b.getAttribute('aria-label') || '') && !b.closest(bubble);
    }).length;
    if (n) return n;
  }
  return 0;
})()`;

const SEND_BUTTON_EXPR = `(function(){
  function visible(e){
    return e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  }
  var ta = document.activeElement;
  if (!ta || !ta.matches('textarea') || !visible(ta)) {
    ta = Array.from(document.querySelectorAll('textarea')).find(visible);
  }
  if (!ta) return null;
  var label = /^(?:send(?:\\s+message)?|发送(?:消息)?|發送(?:訊息)?|傳送(?:訊息)?|送出)$/i;
  var testId = /^(?:hatch-composer-send-button|composer-send-button|send-button)$/i;
  function isSend(b){
    if (!visible(b) || b.closest('aside,nav,[role="navigation"],div[class*="chat-user-bubble"],div[class*="group/msg"],div[class*="hatch-chat-groupable-bubble"]')) return false;
    return b.getAttribute('data-pel-click') === 'chat_send_message'
      || label.test((b.getAttribute('aria-label') || '').trim())
      || testId.test((b.getAttribute('data-testid') || '').trim())
      || label.test((b.innerText || '').trim());
  }
  for (var r = ta.parentElement; r && r !== document.body; r = r.parentElement) {
    var b = Array.from(r.querySelectorAll('button,[role="button"]')).find(isSend);
    if (b) return b;
    if (r.matches('form,main,[role="main"]')) break;
  }
  return null;
})()`;

const CLICK_SEND_JS = `(function(){
  var b = ${SEND_BUTTON_EXPR};
  if (!b) return 'no-button';
  if (b.disabled || b.matches(':disabled') || b.getAttribute('aria-disabled') === 'true' || b.closest('[inert]')) return 'disabled';
  b.click();
  return 'clicked';
})()`;

const ATT_LIST_JS = `(function(){
  var list = []; var seen = new Set();
  function addEl(el, tid){
    if (!el || seen.has(el)) return;
    seen.add(el);
    if (el.closest('form, [class*=chat-user-bubble], [class*="group/msg"]')) return;
    var v = el.querySelector('video') || (el.tagName === 'VIDEO' ? el : null);
    var img = el.querySelector('img') || (el.tagName === 'IMG' ? el : null);
    var isVid = (tid || '').includes('video') || !!v;
    var primary = isVid ? (v || img) : (img || v);
    var src = primary ? (primary.currentSrc || primary.src || '') : '';
    var wrap = el.querySelector('[data-hatch-video-wrapper]');
    if (src && !seen.has(src)) {
      seen.add(src);
      list.push({
        tid: tid || el.getAttribute('data-testid') || (isVid ? 'video' : 'image'),
        hasVideo: !!v,
        hasImg: !!img,
        src: src,
        vSrc: v ? (v.currentSrc || v.src || '') : '',
        iSrc: img ? (img.currentSrc || img.src || '') : '',
        w: primary ? (primary.videoWidth || primary.naturalWidth || 0) : 0,
        h: primary ? (primary.videoHeight || primary.naturalHeight || 0) : 0,
        videoWrapper: !!wrap,
        videoReady: wrap ? (wrap.getAttribute('data-hatch-video-ready') || '') : '',
        label: (wrap || el).getAttribute('aria-label') || ''
      });
    }
  }
  document.querySelectorAll('[data-testid^="hatch-chat-attachment-presentation-"]').forEach(function(a){
    addEl(a, a.getAttribute('data-testid'));
  });
  document.querySelectorAll('div[class*="hatch-agent-bubble-bg"] img, div[class*="hatch-agent-bubble-bg"] video').forEach(function(m){
    var s = m.currentSrc || m.src || '';
    if (s && !s.includes('avatar') && !s.includes('emoji')) addEl(m.parentElement || m, 'agent-media');
  });
  return JSON.stringify(list);
})()`;

const POLL_CHAT_JS = `(function(){
  var els = Array.from(document.querySelectorAll('*')).filter(function(e){
    var s = getComputedStyle(e);
    return (s.overflowY === 'auto' || s.overflowY === 'scroll') && e.scrollHeight > e.clientHeight + 100;
  });
  els.sort(function(a, b){ return b.scrollHeight - a.scrollHeight; });
  if (els[0]) els[0].scrollTop = els[0].scrollHeight;
  var scope = document.querySelector('main,[class*="chat-scroll"],[class*="hatch-chat-scroll"]') || document.body;
  var bs = Array.from(scope.querySelectorAll('div[class*="hatch-chat-groupable-bubble"]'))
    .filter(function(b){ return /hatch-agent-bubble-bg/.test(b.className || ''); });
  var nonEmpty = bs.filter(function(b){ return ((b.innerText || '').trim().length) > 0; });
  var txt = nonEmpty.length ? (nonEmpty[nonEmpty.length - 1].innerText || '').trim() : '';
  var stop = !!(document.querySelector('[data-testid="hatch-composer-stop-button"]')
    || document.querySelector('button[aria-label*="Stop" i]')
    || document.querySelector('button[aria-label*="停止"]'));
  return JSON.stringify({ cnt: nonEmpty.length, total: bs.length, txt: txt, stop: stop });
})()`;

const SCROLL_BOTTOM_JS = `(function(){
  var els = Array.from(document.querySelectorAll('*')).filter(function(e){
    var s = getComputedStyle(e);
    return (s.overflowY === 'auto' || s.overflowY === 'scroll') && e.scrollHeight > e.clientHeight + 100;
  });
  els.sort(function(a, b){ return b.scrollHeight - a.scrollHeight; });
  if (els[0]) els[0].scrollTop = els[0].scrollHeight;
  var s = document.scrollingElement || document.body;
  if (s) s.scrollTop = s.scrollHeight;
  var ta = document.querySelector('textarea');
  if (ta) ta.scrollIntoView({ block: 'end' });
  return 1;
})()`;

const SERVICE_BUSY_RE =
  /(?:\b50[234]\b|过载|超载|繁忙|拥挤|(?:服务|接口|后端|那边)[^。！？!?\n]{0,12}(?:暂时)?(?:不可用|无法使用|出错|返回(?:了)?(?:错误|不可用))|暂时不可用|暂不可用|\boverload(?:ed)?\b|\btemporarily unavailable\b|\bservice unavailable\b|\b(?:service|server|backend)\b[^.\n]{0,40}\b(?:unavailable|down|busy|error)\b)/i;

const SERVICE_BUSY_EXCLUDE_RE =
  /国家|地区|country|region|违规|政策|policy|安全|safety|不允许|not allowed|额度|积分|credits?\b|quota|上限|limit reached/i;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new MuseCancelledError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new MuseCancelledError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function cleanModelText(text: string, limit = 240): string {
  return (text || '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function isMediaStatusPending(text: string): boolean {
  if (
    /(?:未|没(?:有)?|无法|不能|未能)[^。！？!?\n]{0,16}(?:生成|制作|提供|完成)|(?:生成|制作|渲染|处理)[^。！？!?\n]{0,12}(?:失败|未成功)|\b(?:not|never|hasn['’]t|wasn['’]t|isn['’]t)\s+(?:(?:be|been|successfully)\s+){0,3}(?:generated|created|completed|ready)|\b(?:no|without)\s+(?:video|clip|image|picture|animation)\b[^.\n]{0,60}\b(?:generated|created|ready)|\b(?:failed|cannot|can['’]t|could not|couldn['’]t|unable to)\b[^.\n]{0,60}\b(?:generat(?:e|ed|ing)|creat(?:e|ed|ing)|render|provide|video|image)\b|\b(?:video|image|render|upload)\b[^.\n]{0,32}\bfailed\b/i.test(
      text,
    )
  ) {
    return false;
  }
  return /\.(?:webp|png|jpe?g|mp4|webm)|imagine_media|deliverable|generated\s+.*image|verified\s+generated|artifact|(?:^|[。.!！\n])\s*我?已经?按照?[^，,。.!！？?；;\n]{1,48}(?:作为|用作)(?:第一帧|首帧)(?:参考图)?生成了?(?:视频)?(?=\s*(?:[，,。.!！；;]|$))|^(?:已(?:经)?(?:成功)?生成|生成好了|生成完毕|已完成|做好了)(?:[，。！\s]|$)|(?:视频|影片|短片|图片|图像)[^。！？!?\n]{0,40}(?:已(?:经)?(?:成功)?生成|生成(?:成功|好了|完毕|完成)|已(?:经)?完成|做好了)|(?:已(?:经)?(?:成功)?生成|生成好了|生成完毕|已完成|做好了)[^。！？!?\n]{0,32}(?:视频|影片|短片|图片|图像)|\b(?:video|clip|image|picture|animation)\b[^.\n]{0,60}\b(?:generated|created|rendered|completed|ready)\b|\b(?:generated|created|rendered|completed)\b[^.\n]{0,32}\b(?:video|clip|image|picture|animation)\b/i.test(
    text,
  );
}

function isMediaServiceBusy(text: string): boolean {
  const clean = cleanModelText(text, 2000);
  if (!clean || SERVICE_BUSY_EXCLUDE_RE.test(clean)) return false;
  return SERVICE_BUSY_RE.test(clean);
}

function detectMediaRefusalText(text: string, expect: 'image' | 'video'): string {
  if (!text) return '';
  const patterns =
    expect === 'video'
      ? [
          /^(?:没生成成|视频没生成成功|视频未生成成功|视频生成失败)[^\n]{0,240}(?:国家|地区|country|region)[^\n]{0,160}(?:不支持|不可用|无法|not available|unavailable|not supported)/i,
          /^(?:could not|couldn't|cannot|can't|unable to)[^\n]{0,120}video[^\n]{0,160}(?:country|region|not available|unavailable|not supported)/i,
        ]
      : [
          /^(?:图片没生成成功|图片未生成成功|图片生成失败|无法生成图片)/i,
          /^(?:could not|couldn't|cannot|can't|unable to)[^\n]{0,120}image/i,
        ];
  const lines = text.split(/\r?\n/).reverse();
  for (const line of lines) {
    const clean = cleanModelText(line);
    if (clean && patterns.some(re => re.test(clean))) return clean;
  }
  return '';
}

function pickMediaExt(mime: string, url: string, expect: 'image' | 'video'): string {
  const m = (mime || '').toLowerCase();
  const pairs: Array<[string, string]> = [
    ['mp4', '.mp4'],
    ['webm', '.webm'],
    ['png', '.png'],
    ['jpeg', '.jpg'],
    ['jpg', '.jpg'],
    ['webp', '.webp'],
    ['gif', '.gif'],
  ];
  for (const [key, ext] of pairs) {
    if (m.includes(key)) return ext;
  }
  const u = (url || '').toLowerCase();
  for (const ext of ['.mp4', '.webm', '.png', '.jpg', '.webp']) {
    if (u.includes(ext)) return ext;
  }
  return expect === 'video' ? '.mp4' : '.png';
}

function hashCookies(cookies: MuseCookieMap): string {
  const entries = Object.entries(cookies)
    .filter(([, v]) => Boolean(v))
    .sort(([a], [b]) => a.localeCompare(b));
  return crypto.createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}

export class ElectronMuseBrowserWorker implements MuseWorkerPort {
  private readonly logManager?: LogManager;
  private readonly cleanUa: string;
  private readonly getMaxWorkers: () => number;
  private readonly idleTtlMs: number;
  private readonly slots = new Map<string, WorkerSlot>();
  private readonly idleTimer: NodeJS.Timeout;

  constructor(
    opts: {
      logManager?: LogManager;
      cleanUa?: string;
      getMaxWorkers?: () => number;
      idleTtlMs?: number;
      idleSweepMs?: number;
    } = {},
  ) {
    this.logManager = opts.logManager;
    this.cleanUa = opts.cleanUa || buildCleanChromeUserAgent();
    this.getMaxWorkers = opts.getMaxWorkers ?? (() => 2);
    this.idleTtlMs = Math.max(1_000, opts.idleTtlMs ?? WORKER_IDLE_TTL_MS);

    this.idleTimer = setInterval(() => {
      void this.reclaimIdleSlots();
    }, Math.max(1_000, opts.idleSweepMs ?? WORKER_IDLE_SWEEP_MS));
    this.idleTimer.unref();
  }

  getActiveWorkerCount(): number {
    return this.slots.size;
  }

  async reclaimIdleSlots(now = Date.now()): Promise<number> {
    const expiredIds: string[] = [];
    for (const [accountId, slot] of this.slots.entries()) {
      if (slot.busy) continue;
      if (now - slot.lastUsedMs > this.idleTtlMs) {
        expiredIds.push(accountId);
      }
    }
    for (const accountId of expiredIds) {
      this.logManager?.info('studio-main', `[MuseWorker] Reclaiming idle hidden worker for ${accountId}`);
      await this.closeAccountWorker(accountId);
    }
    return expiredIds.length;
  }

  private resolveMaxWorkers(): number {
    const raw = Number(this.getMaxWorkers());
    return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
  }

  private setSlotThrottling(win: BrowserWindow, allowed: boolean): void {
    try {
      if (!win.isDestroyed() && typeof win.webContents.setBackgroundThrottling === 'function') {
        win.webContents.setBackgroundThrottling(allowed);
      }
    } catch {
      // Ignore teardown races
    }
  }

  private async evictExcessIdleSlots(reserveExtra = 0, preserveAccountId?: string): Promise<void> {
    const maxSlots = this.resolveMaxWorkers();
    const targetSize = Math.max(0, maxSlots - reserveExtra);
    if (this.slots.size <= targetSize) return;

    const idleCandidates = Array.from(this.slots.values())
      .filter(s => !s.busy && s.accountId !== preserveAccountId)
      .sort((a, b) => a.lastUsedMs - b.lastUsedMs);

    let excess = this.slots.size - targetSize;
    for (const candidate of idleCandidates) {
      if (excess <= 0) break;
      this.logManager?.info(
        'studio-main',
        `[MuseWorker] Evicting oldest idle hidden worker for ${candidate.accountId} (limit=${maxSlots})`,
      );
      await this.closeAccountWorker(candidate.accountId);
      excess -= 1;
    }
  }

  private async releaseSlot(slot: WorkerSlot, opts: { parkToBlank: boolean }): Promise<void> {
    slot.busy = false;
    slot.lastUsedMs = Date.now();
    if (this.slots.get(slot.accountId) !== slot || slot.win.isDestroyed()) {
      return;
    }

    try {
      await this.evalJs(slot.win, PAUSE_PAGE_MEDIA_JS, false, 3_000).catch(() => {});
      if (opts.parkToBlank && !slot.win.isDestroyed()) {
        await this.navigateUrl(slot.win, 'about:blank', 3_000).catch(() => {});
        slot.parked = true;
      }
    } finally {
      this.setSlotThrottling(slot.win, true);
      await this.evictExcessIdleSlots(0, slot.accountId);
    }
  }

  private async cdpSend<T = unknown>(
    win: BrowserWindow,
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 15_000,
  ): Promise<T> {
    if (win.isDestroyed()) throw new MuseGenerationError('Muse 隐藏浏览器窗口已关闭');
    const dbg = win.webContents.debugger;
    if (!dbg.isAttached()) {
      dbg.attach('1.3');
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        dbg.sendCommand(method, params) as Promise<T>,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new MuseGenerationError(`CDP 命令超时: ${method}`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async evalJs<T = unknown>(
    win: BrowserWindow,
    expr: string,
    _awaitPromise = false,
    timeoutMs = 30_000,
  ): Promise<T> {
    if (win.isDestroyed()) throw new MuseGenerationError('Muse 隐藏浏览器窗口已关闭');
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        win.webContents.executeJavaScript(expr, true) as Promise<T>,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new MuseGenerationError('页面脚本执行超时'));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async navigateUrl(win: BrowserWindow, url: string, timeoutMs = 20_000): Promise<void> {
    if (win.isDestroyed()) throw new MuseGenerationError('Muse 隐藏浏览器窗口已关闭');
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        win.loadURL(url).catch(err => {
          // Ignore ERR_ABORTED (-3) caused by SPA redirects during navigation
          const code = (err as { code?: string; errno?: number })?.errno;
          if (code === -3) return;
          throw err;
        }),
        new Promise<void>(resolve => {
          // Do not block forever waiting for subresources; waitWsReady handles readiness
          timer = setTimeout(() => resolve(), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async createSlot(accountId: string, ephemeralSuffix?: string): Promise<WorkerSlot> {
    // Non-persistent partition ensures in-memory isolation per account with zero disk profile bloat
    const partition = ephemeralSuffix
      ? `muse-worker-${accountId}-${ephemeralSuffix}`
      : `muse-worker-${accountId}`;
    const ses = session.fromPartition(partition);
    const chHeaders = buildCleanSecChUaHeaders();
    ses.setUserAgent(this.cleanUa);
    ses.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
      const headers = { ...details.requestHeaders };
      headers['User-Agent'] = this.cleanUa;
      for (const key of Object.keys(headers)) {
        const lower = key.toLowerCase();
        const rawVal = headers[key] ?? '';
        if (!/electron|supercodex/i.test(rawVal)) continue;
        if (lower === 'sec-ch-ua') headers[key] = chHeaders['Sec-CH-UA'];
        else if (lower === 'sec-ch-ua-full-version-list') headers[key] = chHeaders['Sec-CH-UA-Full-Version-List'];
        else if (lower === 'sec-ch-ua-platform') headers[key] = chHeaders['Sec-CH-UA-Platform'];
        else if (lower === 'sec-ch-ua-mobile') headers[key] = chHeaders['Sec-CH-UA-Mobile'];
      }
      callback({ requestHeaders: headers });
    });
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

    const win = new BrowserWindow({
      show: false,
      width: HIDDEN_WINDOW_WIDTH,
      height: HIDDEN_WINDOW_HEIGHT,
      backgroundColor: '#111111',
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
      },
    });

    const wc = win.webContents;
    wc.setUserAgent(this.cleanUa);
    wc.setAudioMuted(true);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('dom-ready', () => {
      try {
        if (win.isDestroyed()) return;
        const url = wc.getURL();
        if (!url || !/^https?:\/\//i.test(url)) return;
        void wc.executeJavaScript(HIDDEN_PAGE_OPTIMIZE_JS, true).catch(() => {});
      } catch {
        // Ignore teardown races
      }
    });

    // Initialize renderer frame before any CDP or executeJavaScript call (avoids Electron 35 CDP hang)
    await this.navigateUrl(win, 'about:blank', 5_000);

    return {
      accountId,
      win,
      ses,
      lastUsedMs: Date.now(),
      cookieHash: '',
      busy: true,
      parked: true,
    };
  }

  private async destroySlot(slot: WorkerSlot): Promise<void> {
    try {
      if (!slot.win.isDestroyed()) {
        if (slot.win.webContents.debugger.isAttached()) {
          slot.win.webContents.debugger.detach();
        }
        slot.win.destroy();
      }
    } catch {
      // Ignore teardown races
    }
  }

  async closeAccountWorker(accountId: string): Promise<void> {
    const slot = this.slots.get(accountId);
    if (!slot) return;
    this.slots.delete(accountId);
    await this.destroySlot(slot);
  }

  async closeAllWorkers(): Promise<void> {
    const all = Array.from(this.slots.values());
    this.slots.clear();
    await Promise.allSettled(all.map(s => this.destroySlot(s)));
  }

  async disposeAll(): Promise<void> {
    clearInterval(this.idleTimer);
    await this.closeAllWorkers();
  }

  private async applyCookies(
    ses: Session,
    cookies: MuseCookieMap,
    cookiesExp: MuseCookieExpiryMap,
  ): Promise<void> {
    try {
      const existing = await ses.cookies.get({ url: MUSE_SITE_URL });
      for (const c of existing) {
        const host = (c.domain || 'muse.ai').replace(/^\./, '');
        const scheme = c.secure ? 'https' : 'http';
        await ses.cookies.remove(`${scheme}://${host}${c.path || '/'}`, c.name).catch(() => {});
      }
    } catch {
      // Ignore
    }

    const nowSec = Math.floor(Date.now() / 1000);
    for (const [name, value] of Object.entries(cookies)) {
      if (!value || EPHEMERAL_AUTH_COOKIES.has(name)) continue;
      const rawExp = cookiesExp[name];
      const expVal =
        rawExp && Number.isFinite(rawExp) && rawExp > 0
          ? rawExp > nowSec + 300
            ? rawExp
            : nowSec + 300
          : undefined;

      if (name.startsWith('__Host-')) {
        await ses.cookies
          .set({
            url: MUSE_SITE_URL,
            name,
            value,
            path: '/',
            secure: true,
            httpOnly: true,
            sameSite: 'strict',
            ...(expVal !== undefined ? { expirationDate: expVal } : {}),
          })
          .catch(() => {});
        continue;
      }

      await ses.cookies
        .set({
          url: MUSE_SITE_URL,
          name,
          value,
          domain: '.muse.ai',
          path: '/',
          secure: true,
          httpOnly: name === 'hatch_sess' || name === 'hatch_vml',
          sameSite: 'lax',
          ...(expVal !== undefined ? { expirationDate: expVal } : {}),
        })
        .catch(() => {});
    }
  }

  private async readCookiesFromSession(ses: Session): Promise<MuseSessionCredentials> {
    try {
      const list = await ses.cookies.get({ url: MUSE_SITE_URL });
      const cookies: MuseCookieMap = {};
      const cookiesExp: MuseCookieExpiryMap = {};
      for (const c of list) {
        if (!c.name || !c.value) continue;
        cookies[c.name] = c.value;
        if (typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate) && c.expirationDate > 0) {
          cookiesExp[c.name] = Math.floor(c.expirationDate);
        }
      }
      return cleanAuthCookies(cookies, cookiesExp);
    } catch {
      return { cookies: {}, cookiesExp: {} };
    }
  }

  async readRotatedCookies(accountId: string): Promise<MuseSessionCredentials | null> {
    const slot = this.slots.get(accountId);
    if (!slot || slot.win.isDestroyed()) return null;
    const creds = await this.readCookiesFromSession(slot.ses);
    return Object.keys(creds.cookies).length > 0 ? creds : null;
  }

  private async waitWsReady(win: BrowserWindow, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new MuseCancelledError();
      try {
        const state = await this.evalJs<string>(
          win,
          `(function(){
            if (document.readyState !== 'complete') return 'loading';
            var ta = document.querySelector('textarea');
            if (!ta) return 'no-ta';
            var h = document.querySelector('[data-hatch-shell-hydration-state]');
            if (h && h.getAttribute('data-hatch-shell-hydration-state') !== 'hydrated') return 'hydrating';
            var b = document.body ? (document.body.innerText || '') : '';
            if (b.indexOf('Connecting...') !== -1) return 'connecting';
            if (ta.disabled) return 'input-disabled';
            return 'ready';
          })()`,
        );
        if (state === 'ready') return true;
      } catch {
        // Page may still be navigating
      }
      await sleep(120, signal);
    }
    return false;
  }

  private async ensurePageReady(
    accountId: string,
    cookies: MuseCookieMap,
    cookiesExp: MuseCookieExpiryMap,
    signal?: AbortSignal,
  ): Promise<WorkerSlot> {
    const nextHash = hashCookies(cookies);
    const existing = this.slots.get(accountId);

    if (existing && !existing.win.isDestroyed() && existing.cookieHash === nextHash) {
      existing.busy = true;
      existing.lastUsedMs = Date.now();
      this.setSlotThrottling(existing.win, false);
      try {
        if (existing.parked) {
          await this.navigateUrl(existing.win, MUSE_THREAD_NEW_URL, 20_000);
          const firstWait = Math.min(35_000, DEFAULT_LOGIN_WAIT_MS * 0.5);
          if (await this.waitWsReady(existing.win, firstWait, signal)) {
            existing.parked = false;
            existing.lastUsedMs = Date.now();
            return existing;
          }
        } else {
          const hasTa = await this.evalJs<boolean>(existing.win, `!!document.querySelector('textarea')`);
          if (hasTa && (await this.waitWsReady(existing.win, 8_000, signal))) {
            return existing;
          }
        }
      } catch (err) {
        if (err instanceof MuseCancelledError) {
          await this.releaseSlot(existing, { parkToBlank: existing.parked });
          throw err;
        }
        // Recreate stale worker below
      }
    }

    await this.closeAccountWorker(accountId);
    await this.evictExcessIdleSlots(1, accountId);
    const slot = await this.createSlot(accountId);
    slot.cookieHash = nextHash;
    slot.busy = true;
    this.slots.set(accountId, slot);

    try {
      this.logManager?.info('studio-main', `[MuseWorker] Initializing hidden muse.ai session for ${accountId}`);
      await this.applyCookies(slot.ses, cookies, cookiesExp);
      await this.navigateUrl(slot.win, MUSE_THREAD_NEW_URL, 20_000);

      const firstWait = Math.min(35_000, DEFAULT_LOGIN_WAIT_MS * 0.5);
      if (await this.waitWsReady(slot.win, firstWait, signal)) {
        slot.parked = false;
        slot.lastUsedMs = Date.now();
        this.logManager?.info('studio-main', `[MuseWorker] Page ready for ${accountId}`);
        return slot;
      }

      const earlyBody = (
        await this.evalJs<string>(
          slot.win,
          `document.body ? document.body.innerText.slice(0, 1200) : ''`,
        ).catch(() => '')
      ).toLowerCase();

      const loggedOutEarly = /log in|sign in|create an account|登录|use another account/i.test(earlyBody);
      if (!loggedOutEarly) {
        this.logManager?.warn(
          'studio-main',
          `[MuseWorker] First navigation to muse.ai not ready in ${Math.round(firstWait / 1000)}s; retrying navigation`,
        );
        await this.navigateUrl(slot.win, MUSE_THREAD_NEW_URL, 15_000).catch(() => {});
        const restWait = Math.max(15_000, DEFAULT_LOGIN_WAIT_MS - firstWait);
        if (await this.waitWsReady(slot.win, restWait, signal)) {
          slot.parked = false;
          slot.lastUsedMs = Date.now();
          this.logManager?.info('studio-main', `[MuseWorker] Page ready after retry for ${accountId}`);
          return slot;
        }
      }

      const body = (
        await this.evalJs<string>(
          slot.win,
          `document.body ? document.body.innerText.slice(0, 1200) : ''`,
        ).catch(() => '')
      ).toLowerCase();

      await this.closeAccountWorker(accountId);
      if (body.includes('connecting...')) {
        throw new MuseGenerationError('muse.ai 页面网关连接超时 (Connecting...)');
      }
      if (/log in|sign in|create an account|登录|use another account/i.test(body)) {
        throw new MuseAuthError('Muse 会话已失效或被登出，请在 Studio 中重新登录 muse.ai 或更新账号 Cookie');
      }
      throw new MuseGenerationError('muse.ai 页面加载超时（未出现聊天输入框），请检查本机网络后重试');
    } catch (err) {
      await this.closeAccountWorker(accountId);
      throw err;
    }
  }

  private async resetThread(win: BrowserWindow, forChat: boolean, signal?: AbortSignal): Promise<void> {
    try {
      const needsNav = await this.evalJs<boolean>(
        win,
        `(function(forChat){
          var d = document.querySelector('[role="dialog"]');
          if (d) {
            var c = d.querySelector('button[aria-label*="close" i], button[aria-label*="关闭"], [data-testid*="close" i]');
            if (c) c.click();
            else if (d.querySelector('video')) {
              var t = document.activeElement || document.body;
              t.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', code:'Escape', keyCode:27, which:27, bubbles:true, cancelable:true }));
            } else {
              var b = d.querySelector('button');
              if (b) b.click();
            }
          }
          var scope = document.querySelector('main,[class*="chat-scroll"],[class*="hatch-chat-scroll"]') || document.body;
          var bubbleCount = scope ? scope.querySelectorAll('div[class*="hatch-chat-groupable-bubble"]').length : 0;
          var hasAtts = document.querySelectorAll('[data-testid^="hatch-chat-attachment-presentation-"]').length > 0;
          var hasStop = !!(document.querySelector('[data-testid="hatch-composer-stop-button"]')
            || document.querySelector('button[aria-label*="Stop" i]')
            || document.querySelector('button[aria-label*="停止"]'));
          var bodyTxt = document.body ? (document.body.innerText || '') : '';
          var hasStuck = bodyTxt.indexOf('Still sending') !== -1 || bodyTxt.indexOf('Connecting...') !== -1;
          if (hasStop || hasStuck || hasAtts) return true;
          if (forChat) return bubbleCount >= 24;
          return (window.location.pathname !== '/thread/new') || bubbleCount > 0;
        })(${forChat ? 'true' : 'false'})`,
      );
      if (needsNav) {
        await this.navigateUrl(win, MUSE_THREAD_NEW_URL, 10_000);
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          await sleep(80, signal);
          const ready = await this.evalJs<boolean>(
            win,
            `(function(){
              return document.readyState === 'complete'
                && !!document.querySelector('textarea')
                && document.querySelectorAll('div[class*="hatch-chat-groupable-bubble"]').length === 0;
            })()`,
          ).catch(() => false);
          if (ready) break;
        }
        await this.waitWsReady(win, 12_000, signal);
      }
    } catch (err) {
      if (err instanceof MuseCancelledError) throw err;
    }
  }

  private async clickPoint(win: BrowserWindow, x: number, y: number): Promise<void> {
    if (win.isDestroyed()) return;
    const rx = Math.round(x);
    const ry = Math.round(y);
    win.webContents.sendInputEvent({ type: 'mouseDown', x: rx, y: ry, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: rx, y: ry, button: 'left', clickCount: 1 });
  }

  private async dispatchEscapeKey(win: BrowserWindow): Promise<void> {
    if (win.isDestroyed()) return;
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  }

  private async clearAttachments(win: BrowserWindow, signal?: AbortSignal): Promise<void> {
    try {
      await this.evalJs(
        win,
        `(function(){
          var btns = Array.from(document.querySelectorAll('button[aria-label]')).filter(function(b){
            return /remove\\s*attachment|移除附件|删除附件|移除|删除/i.test(b.getAttribute('aria-label') || '');
          });
          btns.forEach(function(b){ b.click(); });
          Array.from(document.querySelectorAll('input[type="file"]')).forEach(function(inp){ inp.value = ''; });
          return btns.length;
        })()`,
      );
      await sleep(250, signal);
    } catch (err) {
      if (err instanceof MuseCancelledError) throw err;
    }
  }

  private async setInputFiles(win: BrowserWindow, filePaths: string[]): Promise<void> {
    const res = await this.cdpSend<{ result?: { objectId?: string } }>(win, 'Runtime.evaluate', {
      expression: FILE_INPUT_JS,
      returnByValue: false,
    });
    const objectId = res.result?.objectId;
    if (!objectId) {
      throw new MuseGenerationError('找不到 muse.ai 上传控件，已停止生成');
    }
    await this.cdpSend(win, 'DOM.setFileInputFiles', { files: filePaths, objectId });
  }

  private async attachReferenceFiles(
    win: BrowserWindow,
    refs: MusePreparedReference[],
    signal?: AbortSignal,
  ): Promise<{ dir: string; hashes: Set<string> } | null> {
    if (refs.length === 0) return null;
    await this.clearAttachments(win, signal);

    const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supercodex-muse-refs-'));
    const hashes = new Set<string>();
    const filePaths: string[] = [];

    try {
      for (let i = 0; i < refs.length; i++) {
        const ref = refs[i]!;
        const ext = REFERENCE_MIME_EXT[ref.mime] ?? '.bin';
        const fp = path.join(uploadDir, `reference_${i + 1}${ext}`);
        fs.writeFileSync(fp, ref.bytes);
        hashes.add(ref.sha256);
        filePaths.push(fp);
      }

      const deadline = Date.now() + Math.max(30_000, 15_000 * filePaths.length);
      for (let idx = 0; idx < filePaths.length; idx++) {
        const expected = idx + 1;
        const fp = filePaths[idx]!;
        await this.setInputFiles(win, [fp]);
        const retryAt = Date.now() + 8_000;
        let retried = false;
        let confirmed = false;

        while (Date.now() < deadline) {
          const attached = Number(await this.evalJs<number>(win, ATTACHED_COUNT_JS).catch(() => 0));
          if (attached >= expected) {
            confirmed = true;
            break;
          }
          if (!retried && Date.now() >= retryAt) {
            retried = true;
            await this.setInputFiles(win, [fp]);
          }
          await sleep(300, signal);
        }
        if (!confirmed) {
          throw new MuseGenerationError(`参考素材上传未确认（${idx}/${filePaths.length}），已停止生成`);
        }
        if (expected < filePaths.length) {
          await sleep(250, signal);
        }
      }
      await sleep(450, signal);
      return { dir: uploadDir, hashes };
    } catch (err) {
      fs.rmSync(uploadDir, { recursive: true, force: true });
      throw err;
    }
  }

  private async sendPrompt(win: BrowserWindow, prompt: string, signal?: AbortSignal): Promise<string> {
    await this.evalJs(
      win,
      `(function(){
        var ta = document.querySelector('textarea');
        if (ta) { ta.scrollIntoView({ block: 'center', inline: 'nearest' }); ta.focus(); }
      })()`,
    ).catch(() => {});
    await sleep(80, signal);

    const rectRaw = await this.evalJs<string | null>(
      win,
      `(function(){
        var t = document.querySelector('textarea');
        if (!t) return null;
        var r = t.getBoundingClientRect();
        return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
      })()`,
    );
    if (!rectRaw) throw new MuseGenerationError('找不到 muse.ai 聊天输入框');
    const pt = JSON.parse(rectRaw) as { x: number; y: number };
    await this.clickPoint(win, pt.x, pt.y);
    await sleep(80, signal);

    const setExpr = `(function(t){
      var ta = document.querySelector('textarea');
      if (!ta) return 0;
      ta.focus();
      var setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(ta, t);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.dispatchEvent(new Event('change', { bubbles: true }));
      return (ta.value || '').length;
    })(${JSON.stringify(prompt)})`;

    const len = Number((await this.evalJs<number>(win, setExpr)) ?? 0);
    if (!len && prompt.length < 500) {
      await this.cdpSend(win, 'Input.insertText', { text: prompt });
      await this.evalJs(win, setExpr);
    }

    let clicked = 'no-button';
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const res = String(await this.evalJs<string>(win, CLICK_SEND_JS).catch(() => 'error'));
      if (res === 'clicked') {
        clicked = 'clicked';
        break;
      }
      await sleep(80, signal);
    }

    if (clicked !== 'clicked') {
      for (const useCtrl of [true, false]) {
        const modifiers: Array<'control'> = useCtrl ? ['control'] : [];
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return', modifiers });
        win.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return', modifiers });
        await sleep(900, signal);
        const cleared = await this.evalJs<boolean>(
          win,
          `!(document.querySelector('textarea') || { value: '' }).value`,
        ).catch(() => false);
        if (cleared) {
          clicked = 'enter-sent';
          break;
        }
      }
    }

    await sleep(250, signal);
    return clicked;
  }

  private async pollChat(win: BrowserWindow): Promise<{ cnt: number; txt: string; stop: boolean }> {
    try {
      const raw = await this.evalJs<string>(win, POLL_CHAT_JS);
      if (raw) {
        const d = JSON.parse(raw) as { cnt?: number; txt?: string; stop?: boolean };
        return { cnt: Number(d.cnt ?? 0), txt: (d.txt ?? '').trim(), stop: Boolean(d.stop) };
      }
    } catch {
      // Ignore transient poll errors
    }
    return { cnt: 0, txt: '', stop: false };
  }

  private async listAttachments(win: BrowserWindow): Promise<AttachmentInfo[]> {
    try {
      const raw = await this.evalJs<string>(win, ATT_LIST_JS);
      return raw ? (JSON.parse(raw) as AttachmentInfo[]) : [];
    } catch {
      return [];
    }
  }

  private async composerUnsentSummary(win: BrowserWindow): Promise<string> {
    try {
      const n = Number((await this.evalJs<number>(win, ATTACHED_COUNT_JS)) ?? 0);
      const t = Number(
        (await this.evalJs<number>(win, `(document.querySelector('textarea') || { value: '' }).value.length`)) ?? 0,
      );
      const parts: string[] = [];
      if (n > 0) parts.push(`${n} 个附件`);
      if (t > 0) parts.push(`${t} 字提示词`);
      return parts.join('、');
    } catch {
      return '';
    }
  }

  private async closeViewer(win: BrowserWindow, signal?: AbortSignal): Promise<void> {
    const state = await this.evalJs<string>(
      win,
      `(function(){
        var d = document.querySelector('[role=dialog],[aria-modal=true]');
        if (!d) return 'none';
        var b = d.querySelector('button[aria-label="Close" i],button[aria-label*="close" i],button[aria-label*="关闭"]');
        if (!b) return 'no-button';
        b.click();
        return 'clicked';
      })()`,
    ).catch(() => 'error');
    if (state === 'none') return;

    for (const attempt of ['button', 'key'] as const) {
      if (attempt === 'key') {
        await this.dispatchEscapeKey(win);
      }
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const open = await this.evalJs<boolean>(
          win,
          `!!document.querySelector('[role=dialog],[aria-modal=true]')`,
        ).catch(() => false);
        if (!open) return;
        await sleep(180, signal).catch(() => {});
      }
    }
  }

  private async openVideoViewer(
    win: BrowserWindow,
    posterSrc: string,
    signal?: AbortSignal,
  ): Promise<{ src: string; w: number; h: number } | null> {
    const staleRaw = await this.evalJs<string>(
      win,
      `JSON.stringify(Array.from(document.querySelectorAll('[role=dialog] video,[aria-modal=true] video')).map(function(v){ return v.currentSrc || v.src || ''; }))`,
    ).catch(() => '[]');
    const stale = JSON.parse(staleRaw || '[]') as string[];

    const opened = await this.evalJs<string>(
      win,
      `(function(src){
        var img = Array.from(document.querySelectorAll('img')).find(function(m){ return (m.currentSrc || m.src || '') === src; });
        if (!img) return 'no-poster';
        var box = img.closest('[data-testid^="hatch-chat-attachment-presentation-"]');
        var b = img.closest('button,[role=button]');
        if (!b || !box || !box.contains(b)) return 'no-button';
        if (b.disabled || b.getAttribute('aria-disabled') === 'true') return 'disabled';
        b.click();
        return 'clicked';
      })(${JSON.stringify(posterSrc)})`,
    ).catch(() => 'error');
    if (opened !== 'clicked') return null;

    let best: { src: string; w: number; h: number } | null = null;
    let stable = 0;
    const deadline = Date.now() + 25_000;

    while (Date.now() < deadline) {
      await sleep(500, signal);
      const raw = await this.evalJs<string | null>(
        win,
        `(function(stale){
          var best = null;
          document.querySelectorAll('video').forEach(function(v){
            var s = v.currentSrc || v.src || '';
            if (!s || stale.indexOf(s) !== -1) return;
            if (!v.closest('[role=dialog],[aria-modal=true]')) return;
            if (!(v.videoWidth > 0) || !(v.videoHeight > 0)) return;
            if (!(v.duration > 0) || !isFinite(v.duration)) return;
            var area = v.videoWidth * v.videoHeight;
            if (!best || area > best.area) best = { src: s, w: v.videoWidth, h: v.videoHeight, area: area };
          });
          return JSON.stringify(best);
        })(${JSON.stringify(stale)})`,
      ).catch(() => null);
      const cur = raw ? (JSON.parse(raw) as { src: string; w: number; h: number } | null) : null;
      if (!cur) continue;
      if (best && cur.src === best.src) {
        stable += 1;
      } else {
        best = cur;
        stable = 0;
      }
      if (stable >= 2) break;
    }

    if (!best) {
      await this.closeViewer(win, signal);
      return null;
    }
    return best;
  }

  private async openFullImageViewer(
    win: BrowserWindow,
    att: AttachmentInfo,
    signal?: AbortSignal,
  ): Promise<{ src: string; w: number; h: number } | null> {
    if (!att.src || !att.w || Math.max(att.w, att.h) >= 1000) return null;

    const opened = await this.evalJs<string>(
      win,
      `(function(src){
        var img = Array.from(document.querySelectorAll('img')).find(function(m){ return (m.currentSrc || m.src || '') === src; });
        if (!img) return 'no-thumbnail';
        var box = img.closest('[data-testid^="hatch-chat-attachment-presentation-"]');
        var b = img.closest('button,[role=button]');
        if (!b || !box || !box.contains(b)) return 'no-button';
        if (b.disabled || b.getAttribute('aria-disabled') === 'true') return 'disabled';
        b.click();
        return 'clicked';
      })(${JSON.stringify(att.src)})`,
    ).catch(() => 'error');
    if (opened !== 'clicked') return null;

    let best: { src: string; w: number; h: number } | null = null;
    let stable = 0;
    const deadline = Date.now() + 20_000;

    while (Date.now() < deadline) {
      await sleep(500, signal);
      const raw = await this.evalJs<string | null>(
        win,
        `(function(src, minW){
          var best = null;
          document.querySelectorAll('img').forEach(function(m){
            var s = m.currentSrc || m.src || '';
            if (!s || s === src || !m.complete || !(m.naturalWidth > minW)) return;
            if (m.closest('[data-testid^="hatch-chat-attachment-presentation-"]')) return;
            var area = m.naturalWidth * m.naturalHeight;
            if (!best || area > best.area) best = { src: s, w: m.naturalWidth, h: m.naturalHeight, area: area };
          });
          return JSON.stringify(best);
        })(${JSON.stringify(att.src)}, ${Math.floor(att.w)})`,
      ).catch(() => null);
      const cur = raw ? (JSON.parse(raw) as { src: string; w: number; h: number } | null) : null;
      if (!cur) continue;
      if (best && cur.src === best.src) {
        stable += 1;
      } else {
        best = cur;
        stable = 0;
      }
      if (stable >= 2) break;
    }
    return best;
  }

  private async clickBuiltinVideoOption(win: BrowserWindow, signal?: AbortSignal): Promise<string> {
    const activityExpr = `(function(){
      var bs = Array.from(document.querySelectorAll('div[class*="hatch-chat-groupable-bubble"]'))
        .filter(function(b){ return /hatch-agent-bubble-bg/.test(b.className || ''); });
      var lastTxt = bs.length ? (bs[bs.length - 1].innerText || '') : '';
      var stop = !!(document.querySelector('[data-testid="hatch-composer-stop-button"]')
        || document.querySelector('button[aria-label*="Stop" i]')
        || document.querySelector('button[aria-label*="停止"]'));
      return JSON.stringify({ cnt: bs.length, len: lastTxt.length, stop: stop });
    })()`;

    const before = await this.evalJs<string>(win, activityExpr).catch(() => '');
    const raw = await this.evalJs<string>(
      win,
      `(function(){
        var bs = Array.from(document.querySelectorAll('div[class*="hatch-chat-groupable-bubble"]'))
          .filter(function(b){ return /hatch-agent-bubble-bg/.test(b.className || ''); });
        if (!bs.length) return '';
        var last = bs[bs.length - 1];
        function txt(e){ return (e.innerText || e.textContent || '').replace(/\\s+/g, ' ').trim(); }
        var cands = Array.from(last.querySelectorAll('button,a,[role="button"],[role="option"],[role="menuitem"],[tabindex]'));
        var hits = cands.filter(function(e){
          var t = txt(e);
          if (!t || t.length > 160 || !e.getClientRects().length) return false;
          if (/MuseGate|不接|没接|待生成清单|拒绝|不要用|不用内置/.test(t)) return false;
          return /内置|built[-\\s]?in/i.test(t);
        });
        var best = hits.filter(function(e){ return !hits.some(function(o){ return o !== e && e.contains(o); }); })[0];
        if (!best) return '';
        if (best.disabled || best.getAttribute('aria-disabled') === 'true') return '';
        var r = best.getBoundingClientRect();
        best.click();
        return JSON.stringify({ t: txt(best), x: r.left + r.width / 2, y: r.top + r.height / 2 });
      })()`,
    ).catch(() => '');

    if (!raw) return '';
    const info = JSON.parse(raw) as { t?: string; x?: number; y?: number };
    await sleep(1500, signal);
    const after = await this.evalJs<string>(win, activityExpr).catch(() => before);
    if (after === before && typeof info.x === 'number' && typeof info.y === 'number') {
      await this.clickPoint(win, info.x, info.y).catch(() => {});
      await sleep(900, signal);
    }
    return (info.t || '').trim() || '内置通道';
  }

  private async extractBytesFromPage(
    win: BrowserWindow,
    src: string,
    signal?: AbortSignal,
  ): Promise<{ bytes: Buffer; mime: string; url: string }> {
    let lastErr = 'unknown';
    for (let attempt = 0; attempt < 4; attempt++) {
      if (signal?.aborted) throw new MuseCancelledError();
      try {
        const raw = await this.evalJs<string>(
          win,
          `(async function(u){
            try {
              if (!u) return JSON.stringify({ ok: false, err: 'no-media-src' });
              var r = await fetch(u);
              if (!r.ok) return JSON.stringify({ ok: false, err: 'media-http-' + r.status });
              var b = await r.blob();
              var ab = await b.arrayBuffer();
              var bytes = new Uint8Array(ab);
              var s = '';
              for (var i = 0; i < bytes.length; i += 65536) {
                s += String.fromCharCode.apply(null, bytes.subarray(i, i + 65536));
              }
              return JSON.stringify({ ok: true, mime: b.type || '', size: b.size, url: u, b64: btoa(s) });
            } catch (e) {
              return JSON.stringify({ ok: false, err: String(e) });
            }
          })(${JSON.stringify(src)})`,
          true,
        );
        const parsed = JSON.parse(raw) as { ok?: boolean; b64?: string; mime?: string; url?: string; err?: string };
        if (parsed.ok && parsed.b64) {
          return {
            bytes: Buffer.from(parsed.b64, 'base64'),
            mime: parsed.mime || '',
            url: parsed.url || src,
          };
        }
        lastErr = parsed.err || 'empty-payload';
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
      await sleep(1500, signal);
    }
    throw new MuseGenerationError(`未能取回生成结果: ${lastErr}`);
  }

  private async downloadFallback(
    slot: WorkerSlot,
    src: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supercodex-muse-dl-'));
    return new Promise<string | null>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        slot.ses.removeListener('will-download', onWillDownload);
      };
      const finish = (result: string | null, err?: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) {
          fs.rmSync(tmpDir, { recursive: true, force: true });
          reject(err);
        } else {
          if (!result) fs.rmSync(tmpDir, { recursive: true, force: true });
          resolve(result);
        }
      };

      const onAbort = () => finish(null, new MuseCancelledError());
      const timer = setTimeout(() => finish(null), timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });

      const onWillDownload = (_event: Electron.Event, item: Electron.DownloadItem) => {
        const safeName = path.basename(item.getFilename() || `muse_${Date.now()}.bin`);
        const savePath = path.join(tmpDir, safeName);
        item.setSavePath(savePath);
        item.once('done', (_e, state) => {
          if (state === 'completed' && fs.existsSync(savePath) && fs.statSync(savePath).size > 0) {
            finish(savePath);
          } else {
            finish(null);
          }
        });
      };

      slot.ses.on('will-download', onWillDownload);

      void this.evalJs<string>(
        slot.win,
        `(function(src){
          var media = Array.from(document.querySelectorAll('img,video')).find(function(m){
            return (m.currentSrc || m.src || '') === src;
          });
          var node = media && media.closest('[data-testid^="hatch-chat-attachment-presentation-"]');
          if (!node) return 'none';
          node = node.closest('[class*="group/widget-presentation"]') || node;
          var b = Array.from(node.querySelectorAll('button,[role=button]')).find(function(x){
            return /下载|保存|download/i.test(x.getAttribute('aria-label') || '');
          });
          if (!b) return 'none';
          b.click();
          return 'ok';
        })(${JSON.stringify(src)})`,
      )
        .then(clicked => {
          if (clicked !== 'ok') finish(null);
        })
        .catch(() => finish(null));
    });
  }

  // ---------------- Public Port Methods ----------------

  async *chatStream(params: MuseChatStreamParams): AsyncGenerator<string, void, unknown> {
    const slot = await this.ensurePageReady(params.accountId, params.cookies, params.cookiesExp, params.signal);
    let upload: { dir: string; hashes: Set<string> } | null = null;

    try {
      await this.resetThread(slot.win, true, params.signal);
      upload = params.referenceFiles?.length
        ? await this.attachReferenceFiles(slot.win, params.referenceFiles, params.signal)
        : null;

      const base = await this.pollChat(slot.win);
      const sendRes = await this.sendPrompt(slot.win, params.prompt, params.signal);
      this.logManager?.info(
        'studio-main',
        `[MuseWorker] Chat prompt submitted for ${params.accountId} (${sendRes}, len=${params.prompt.length})`,
      );
      if (sendRes !== 'clicked' && sendRes !== 'enter-sent') {
        throw new MuseGenerationError('提示词发送未确认，请检查 muse.ai 页面状态');
      }

      const tSent = Date.now();
      const deadline = tSent + Math.max(15_000, params.timeoutMs);
      const firstTokenDeadline = Math.min(deadline, tSent + 40_000);
      let sent = '';
      let last: string | null = null;
      let stable = 0;
      let gotFirst = false;

      // 1. Wait for first token (60ms sampling)
      while (Date.now() < firstTokenDeadline) {
        if (params.signal?.aborted) throw new MuseCancelledError();
        await sleep(60, params.signal);
        const cur = await this.pollChat(slot.win);
        if (!cur.txt || (cur.cnt <= base.cnt && cur.txt === base.txt)) {
          if (Date.now() - tSent > 14_000) {
            const tail = await this.evalJs<string>(
              slot.win,
              `document.body ? document.body.innerText.slice(-500) : ''`,
            ).catch(() => '');
            if (tail.includes('Still sending') || tail.includes('Connecting...')) {
              throw new MuseGenerationError('云端 VM 连接超时 (Still sending)');
            }
          }
          continue;
        }
        const delta = cur.txt.startsWith(sent) ? cur.txt.slice(sent.length) : cur.txt;
        if (delta) {
          sent = cur.txt;
          last = cur.txt;
          gotFirst = true;
          yield delta;
          break;
        }
      }

      if (!gotFirst) {
        throw new MuseGenerationError('等待 Muse 助手首字响应超时');
      }

      // 2. Stream incremental deltas until Stop clears (or 90s retrieval budget with Stop active)
      while (Date.now() < deadline) {
        if (params.signal?.aborted) throw new MuseCancelledError();
        await sleep(60, params.signal);
        const cur = await this.pollChat(slot.win);
        if (!cur.txt) continue;

        if (cur.txt !== last) {
          const delta = cur.txt.startsWith(sent) ? cur.txt.slice(sent.length) : cur.txt;
          if (delta) {
            sent = cur.txt;
            yield delta;
          }
          last = cur.txt;
          stable = 0;
        } else {
          stable += 1;
          if (!cur.stop && stable >= 10) {
            slot.lastUsedMs = Date.now();
            return;
          }
          if (cur.stop && stable >= 1500) {
            slot.lastUsedMs = Date.now();
            return;
          }
        }
      }
      throw new MuseGenerationError('等待 Muse 助手回复超时');
    } finally {
      if (upload) {
        fs.rmSync(upload.dir, { recursive: true, force: true });
      }
      await this.releaseSlot(slot, { parkToBlank: false });
    }
  }

  private async waitAttachment(
    win: BrowserWindow,
    opts: {
      baselineSources: Set<string>;
      timeoutMs: number;
      expect: 'image' | 'video';
      baseAgentCnt: number;
      baseAttCnt: number;
      onProgress?: (p: number) => void;
      signal?: AbortSignal;
    },
  ): Promise<AttachmentInfo | null> {
    const tStart = Date.now();
    const deadline = tStart + opts.timeoutMs;
    let stableSrc = '';
    let stableN = 0;
    let lastTxt = '';
    let txtStable = 0;
    let refusalLast = '';
    let refusalStable = 0;
    let seenStop = false;
    let prevStateKey = '';
    let lastActivity = tStart;
    let progressSent = 0;
    let resent = false;
    let viewerRetryAt = 0;
    let optionClicks = 0;
    let optionTxt = '';
    let optionStable = 0;
    let optionRetryAt = 0;

    while (Date.now() < deadline) {
      if (opts.signal?.aborted) throw new MuseCancelledError();
      await sleep(600, opts.signal);
      await this.evalJs(win, SCROLL_BOTTOM_JS).catch(() => {});

      const atts = await this.listAttachments(win);
      const matching = atts.filter(a => {
        const tid = (a.tid || '').toLowerCase();
        const src = a.src || '';
        const vSrc = a.vSrc || '';
        if (opts.expect === 'video') {
          return (
            a.hasVideo ||
            Boolean(vSrc) ||
            /\.(?:mp4|webm|mov)$/i.test(src) ||
            Boolean(a.videoWrapper)
          );
        }
        return tid.includes('image') || (!a.hasVideo && !/\.(?:mp4|webm|mov)$/i.test(src));
      });

      const att = matching.length > 0 ? matching[matching.length - 1]! : null;
      if (att) {
        const checkSrc =
          opts.expect === 'video'
            ? att.vSrc || (/\.(?:mp4|webm|mov)$/i.test(att.src) ? att.src : '')
            : att.src;
        if (checkSrc && !opts.baselineSources.has(checkSrc)) {
          if (att.w > 0 && att.h > 0) return att;
          if (checkSrc === stableSrc) {
            stableN += 1;
          } else {
            stableSrc = checkSrc;
            stableN = 0;
          }
          if (stableN >= 1) return att;
        } else if (
          opts.expect === 'video' &&
          !checkSrc &&
          att.videoWrapper &&
          att.src &&
          !opts.baselineSources.has(att.src) &&
          Date.now() >= viewerRetryAt
        ) {
          viewerRetryAt = Date.now() + 20_000;
          const resolved = await this.openVideoViewer(win, att.src, opts.signal);
          if (resolved) {
            return { ...att, vSrc: resolved.src, w: resolved.w, h: resolved.h, viewer: true };
          }
        }
      }

      const elapsed = Date.now() - tStart;
      const stRaw = await this.evalJs<string>(
        win,
        `(function(){
          var bs = Array.from(document.querySelectorAll('div[class*="hatch-chat-groupable-bubble"]'))
            .filter(function(b){ return /hatch-agent-bubble-bg/.test(b.className || ''); });
          var lastTxt = bs.length ? (bs[bs.length - 1].innerText || '').trim() : '';
          var hasStop = !!(document.querySelector('[data-testid="hatch-composer-stop-button"]')
            || document.querySelector('button[aria-label*="Stop" i]')
            || document.querySelector('button[aria-label*="停止"]'));
          var tail = document.body ? (document.body.innerText || '').slice(-1200) : '';
          return JSON.stringify({ cnt: bs.length, txt: lastTxt, stop: hasStop, tail: tail, path: location.pathname || '' });
        })()`,
      ).catch(() => '{}');
      const st = JSON.parse(stRaw || '{}') as {
        cnt?: number;
        txt?: string;
        stop?: boolean;
        tail?: string;
        path?: string;
      };
      const curCnt = Number(st.cnt ?? opts.baseAgentCnt);
      const curTxt = st.txt ?? '';
      const hasStop = Boolean(st.stop);
      const tail = st.tail ?? '';
      const locPath = st.path ?? '';

      seenStop = seenStop || hasStop;
      const stateKey = `${curCnt}|${curTxt.length}|${atts.length}|${hasStop}|${locPath}`;
      if (stateKey !== prevStateKey) {
        prevStateKey = stateKey;
        lastActivity = Date.now();
      }

      if (opts.onProgress) {
        let milestone = seenStop ? 25 : 20;
        if (curCnt > opts.baseAgentCnt) milestone = 40;
        if (milestone > progressSent) {
          progressSent = milestone;
          opts.onProgress(milestone);
        }
      }

      // Unsent prompt watchdog (25s resend, 60s abort)
      if (elapsed > 25_000 && curCnt === opts.baseAgentCnt) {
        const unsent = await this.composerUnsentSummary(win);
        if (unsent && !resent) {
          resent = true;
          this.logManager?.warn('studio-main', `[MuseWorker] Resending stuck prompt (${unsent})`);
          await this.evalJs(win, CLICK_SEND_JS).catch(() => {});
        } else if (unsent && elapsed > 60_000) {
          throw new MuseGenerationError(`提示词未能发出（${unsent} 仍在输入框），终止等待`);
        }
      }

      if (/额度不足|积分不足|out of credits|达到上限|token limit/i.test(tail)) {
        throw new MuseGenerationError('Muse 账号额度不足');
      }
      if (
        elapsed > 30_000 &&
        curCnt === opts.baseAgentCnt &&
        /Still sending|Delivery not confirmed|正在发送|未确认送达/i.test(tail)
      ) {
        throw new MuseGenerationError('提示词未成功送达后端 (Still sending / Delivery not confirmed)');
      }

      // Auto-pick built-in video channel when prompted
      if (
        opts.expect === 'video' &&
        optionClicks < 3 &&
        curCnt > opts.baseAgentCnt &&
        curTxt &&
        !hasStop &&
        atts.length <= opts.baseAttCnt
      ) {
        if (curTxt === optionTxt) {
          optionStable += 1;
        } else {
          optionTxt = curTxt;
          optionStable = 0;
        }
        if (optionStable >= 3 && Date.now() >= optionRetryAt) {
          optionRetryAt = Date.now() + 3_000;
          const clicked = await this.clickBuiltinVideoOption(win, opts.signal);
          if (clicked) {
            optionClicks += 1;
            optionTxt = '';
            optionStable = 0;
            lastTxt = '';
            txtStable = 0;
            refusalLast = '';
            refusalStable = 0;
            this.logManager?.info('studio-main', `[MuseWorker] Auto-clicked built-in video channel: ${clicked}`);
          }
        }
      } else {
        optionTxt = '';
        optionStable = 0;
      }

      const refusalSource =
        curCnt > opts.baseAgentCnt ? curTxt : seenStop && !hasStop && elapsed > 20_000 ? tail : '';
      const refusal = detectMediaRefusalText(refusalSource, opts.expect);
      if (refusal && !hasStop && atts.length <= opts.baseAttCnt) {
        if (refusal === refusalLast) refusalStable += 1;
        else {
          refusalLast = refusal;
          refusalStable = 0;
        }
        if (refusalStable >= 4 && elapsed > 8_000) {
          throw new MuseModelRefusalError(`模型未生成媒体，仅返回文本: ${refusal}`);
        }
      } else {
        refusalLast = '';
        refusalStable = 0;
      }

      if (curCnt > opts.baseAgentCnt && curTxt && !hasStop && atts.length <= opts.baseAttCnt) {
        if (!isMediaStatusPending(curTxt)) {
          if (curTxt === lastTxt) txtStable += 1;
          else {
            lastTxt = curTxt;
            txtStable = 0;
          }
          if (txtStable >= 15 && elapsed > 8_000) {
            const clean = cleanModelText(curTxt);
            if (isMediaServiceBusy(curTxt)) {
              throw new MuseServiceBusyError(`Muse 媒体服务暂时过载/不可用: ${clean}`);
            }
            throw new MuseModelRefusalError(`模型未生成媒体，仅返回文本: ${clean}`);
          }
        } else {
          txtStable = 0;
        }
      } else {
        txtStable = 0;
      }

      if (
        opts.expect === 'video' &&
        seenStop &&
        !hasStop &&
        locPath.replace(/\/+$/, '').endsWith('/thread/new') &&
        curCnt <= opts.baseAgentCnt &&
        atts.length <= opts.baseAttCnt &&
        elapsed >= 180_000 &&
        Date.now() - lastActivity >= 90_000
      ) {
        throw new MuseGenerationError('Muse 未建立视频任务线程，页面持续无响应');
      }
    }
    return null;
  }

  async generateMedia(params: MuseGenerateMediaParams): Promise<MuseGenerationOutput> {
    const deadline = Date.now() + params.timeoutMs;
    const slot = await this.ensurePageReady(params.accountId, params.cookies, params.cookiesExp, params.signal);
    let upload: { dir: string; hashes: Set<string> } | null = null;

    try {
      await this.resetThread(slot.win, false, params.signal);
      await this.evalJs(slot.win, SCROLL_BOTTOM_JS).catch(() => {});

      const refs = params.referenceFiles ?? [];
      upload = refs.length > 0 ? await this.attachReferenceFiles(slot.win, refs, params.signal) : null;
      if (refs.length === 0) {
        await this.clearAttachments(slot.win, params.signal);
      }

      const attsBefore = await this.listAttachments(slot.win);
      const baselineSources = new Set<string>();
      for (const a of attsBefore) {
        if (a.src) baselineSources.add(a.src);
        if (a.vSrc) baselineSources.add(a.vSrc);
        if (a.iSrc) baselineSources.add(a.iSrc);
      }
      const baseAgentCnt = Number(
        (await this.evalJs<number>(
          slot.win,
          `Array.from(document.querySelectorAll('div[class*="hatch-chat-groupable-bubble"]')).filter(function(b){ return /hatch-agent-bubble-bg/.test(b.className || ''); }).length`,
        ).catch(() => 0)) ?? 0,
      );

      if (Date.now() >= deadline) {
        throw new MuseGenerationError('任务准备超时，已停止发送');
      }
      const sendRes = await this.sendPrompt(slot.win, params.prompt, params.signal);
      if (sendRes !== 'clicked' && sendRes !== 'enter-sent') {
        throw new MuseGenerationError('提示词发送未确认，已停止生成');
      }

      fs.mkdirSync(params.mediaDir, { recursive: true, mode: 0o700 });
      const uploadHashes = upload?.hashes ?? new Set<string>();

      while (Date.now() < deadline) {
        const remainingMs = Math.max(0, deadline - Date.now());
        const att = await this.waitAttachment(slot.win, {
          baselineSources,
          timeoutMs: remainingMs,
          expect: params.expect,
          baseAgentCnt,
          baseAttCnt: attsBefore.length,
          onProgress: params.onProgress,
          signal: params.signal,
        });
        if (!att) {
          throw new MuseGenerationError('等待生成超时，未出现新的生成结果');
        }

        try {
          const selectedSrc = (params.expect === 'video' ? att.vSrc : '') || att.src;
          let outW = att.w;
          let outH = att.h;
          let extracted: { bytes: Buffer; mime: string; url: string } | null = null;

          if (params.expect === 'image') {
            const full = await this.openFullImageViewer(slot.win, att, params.signal);
            if (full) {
              try {
                extracted = await this.extractBytesFromPage(slot.win, full.src, params.signal);
                outW = full.w;
                outH = full.h;
              } catch {
                extracted = null;
              }
              await this.closeViewer(slot.win, params.signal);
            }
          }

          if (!extracted) {
            try {
              extracted = await this.extractBytesFromPage(slot.win, selectedSrc, params.signal);
            } catch {
              extracted = null;
            }
          }

          if (extracted) {
            const digest = crypto.createHash('sha256').update(extracted.bytes).digest('hex');
            if (uploadHashes.has(digest)) {
              this.logManager?.warn('studio-main', '[MuseWorker] Skipping echoed reference attachment');
              if (att.src) baselineSources.add(att.src);
              if (att.vSrc) baselineSources.add(att.vSrc);
              if (att.iSrc) baselineSources.add(att.iSrc);
              await sleep(150, params.signal);
              continue;
            }

            const ext = pickMediaExt(extracted.mime, extracted.url, params.expect);
            const kind: 'image' | 'video' = ['.mp4', '.webm', '.mov'].includes(ext) ? 'video' : 'image';
            if (params.expect === 'video' && kind !== 'video') {
              throw new MuseGenerationError(`期望生成视频，但提取成品为图片 (${ext})，拒绝误交付`);
            }
            const filename = `${crypto.randomBytes(16).toString('hex')}${ext}`;
            const dst = path.join(params.mediaDir, filename);
            fs.writeFileSync(dst, extracted.bytes);
            return {
              path: dst,
              filename,
              size: extracted.bytes.length,
              ext,
              mime: extracted.mime,
              kind,
              width: outW || undefined,
              height: outH || undefined,
            };
          }

          // Fallback via Electron download listener
          const dlPath = await this.downloadFallback(slot, selectedSrc, 120_000, params.signal);
          if (!dlPath) {
            throw new MuseGenerationError('已生成但未能取回媒体文件');
          }
          const dlBytes = fs.readFileSync(dlPath);
          const dlDigest = crypto.createHash('sha256').update(dlBytes).digest('hex');
          if (uploadHashes.has(dlDigest)) {
            fs.rmSync(path.dirname(dlPath), { recursive: true, force: true });
            if (att.src) baselineSources.add(att.src);
            if (att.vSrc) baselineSources.add(att.vSrc);
            await sleep(150, params.signal);
            continue;
          }
          const ext = path.extname(dlPath).toLowerCase() || (params.expect === 'video' ? '.mp4' : '.png');
          const kind: 'image' | 'video' = ['.mp4', '.webm', '.mov'].includes(ext) ? 'video' : 'image';
          if (params.expect === 'video' && kind !== 'video') {
            fs.rmSync(path.dirname(dlPath), { recursive: true, force: true });
            throw new MuseGenerationError(`期望生成视频，但下载成品为图片 (${ext})，拒绝误交付`);
          }
          const filename = `${crypto.randomBytes(16).toString('hex')}${ext}`;
          const dst = path.join(params.mediaDir, filename);
          fs.copyFileSync(dlPath, dst);
          fs.rmSync(path.dirname(dlPath), { recursive: true, force: true });
          return {
            path: dst,
            filename,
            size: dlBytes.length,
            ext,
            mime: '',
            kind,
            width: outW || undefined,
            height: outH || undefined,
          };
        } finally {
          if (att.viewer) {
            await this.closeViewer(slot.win, params.signal).catch(() => {});
          }
        }
      }

      throw new MuseGenerationError('页面只返回了参考素材，未出现新的生成结果');
    } finally {
      if (upload) {
        fs.rmSync(upload.dir, { recursive: true, force: true });
      }
      await this.releaseSlot(slot, { parkToBlank: true });
    }
  }

  async verifySessionPage(
    accountId: string,
    cookies: MuseCookieMap,
    cookiesExp: MuseCookieExpiryMap,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; rotatedCookies?: MuseSessionCredentials }> {
    const slot = await this.ensurePageReady(accountId, cookies, cookiesExp, signal);
    try {
      const rotated = await this.readCookiesFromSession(slot.ses);
      return {
        ok: true,
        rotatedCookies: Object.keys(rotated.cookies).length > 0 ? rotated : undefined,
      };
    } finally {
      await this.releaseSlot(slot, { parkToBlank: false });
    }
  }

  async queryQuota(
    accountId: string,
    cookies: MuseCookieMap,
    cookiesExp: MuseCookieExpiryMap,
    signal?: AbortSignal,
  ): Promise<MuseQuotaDto> {
    const tempSlot = await this.createSlot(accountId, `quota-${Date.now()}`);
    try {
      await this.applyCookies(tempSlot.ses, cookies, cookiesExp);
      await this.navigateUrl(tempSlot.win, MUSE_THREAD_NEW_URL, 20_000);
      const ready = await this.waitWsReady(tempSlot.win, 35_000, signal);
      if (!ready) {
        throw new MuseGenerationError('muse.ai 页面未就绪，无法读取额度');
      }

      const clickUntilFound = async (expr: string, errMsg: string): Promise<void> => {
        const deadline = Date.now() + 8_000;
        while (Date.now() < deadline) {
          const raw = await this.evalJs<string | null>(tempSlot.win, expr).catch(() => null);
          if (raw) {
            const pt = JSON.parse(raw) as { x: number; y: number };
            await this.clickPoint(tempSlot.win, pt.x, pt.y);
            return;
          }
          await sleep(150, signal);
        }
        throw new MuseGenerationError(errMsg);
      };

      await clickUntilFound(
        `(() => {
          const visible = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
          const labels = ['Settings', '設定', '设置'];
          const b = [...document.querySelectorAll('[data-testid="hatch-dock-more"]')].find(visible)
            || [...document.querySelectorAll('button,[role=button]')].find(e =>
              visible(e) && labels.includes((e.getAttribute('aria-label') || '').trim()));
          if (!b) return null;
          const r = b.getBoundingClientRect();
          return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
        })()`,
        '找不到设置入口（Settings / 设置）',
      );

      await clickUntilFound(
        `(() => {
          const visible = e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
          const labels = ['Settings', '設定', '设置'];
          const exact = e => labels.includes((e.textContent || '').trim());
          const b = [...document.querySelectorAll('[role=menuitem]')].find(e =>
            visible(e) && (exact(e) || [...e.querySelectorAll('span,div')].some(exact)))
            || [...document.querySelectorAll('[role=menu] button,[role=menu] span,[role=menu] div')].find(e => visible(e) && exact(e));
          if (!b) return null;
          const r = b.getBoundingClientRect();
          return JSON.stringify({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
        })()`,
        '设置菜单未出现可识别的设置项',
      );

      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline) {
        const dialogText = await this.evalJs<string>(
          tempSlot.win,
          `(() => {
            const d = [...document.querySelectorAll('[role=dialog],[aria-modal=true]')]
              .find(e => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');
            return d ? (d.innerText || '') : '';
          })()`,
        ).catch(() => '');
        const parsed = parseMuseQuotaText(dialogText);
        if (parsed.found) {
          const { found: _found, ...quota } = parsed;
          return quota;
        }
        await sleep(200, signal);
      }
      throw new MuseGenerationError('额度面板未读到有效用量');
    } finally {
      await this.destroySlot(tempSlot);
    }
  }
}
