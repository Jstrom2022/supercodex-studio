// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import crypto from 'node:crypto';
import type { LogManager } from '../storage/log-manager';
import { cleanAuthCookies, needsOneTapRenewal } from './prompt-builder';
import {
  EPHEMERAL_AUTH_COOKIES,
  MuseAuthError,
  MuseGenerationError,
  MuseSessionUnavailableError,
  ONE_TAP_COOKIE,
  type MuseCookieExpiryMap,
  type MuseCookieMap,
} from './types';

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';

export interface OneTapRenewalResult {
  ok: true;
  oneTapRenewed: true;
  cookies: MuseCookieMap;
  cookiesExp: MuseCookieExpiryMap;
  displayLabel?: string;
}

export interface SessionRenewalResult {
  ok: boolean;
  status: string;
  vmId?: string;
  vmState?: string;
  wakeOk: boolean;
  wakeRequested: boolean;
  oneTapRenewed: boolean;
  cookies: MuseCookieMap;
  cookiesExp: MuseCookieExpiryMap;
}

export interface RenewSessionOptions {
  wakeVm?: boolean;
  allowOneTap?: boolean;
  userAgent?: string;
  fetchImpl?: typeof fetch;
  logManager?: LogManager;
}

function getSetCookieHeaders(headers: Headers): string[] {
  const extended = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof extended.getSetCookie === 'function') {
    return extended.getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

/**
 * Parses Set-Cookie headers in exact server order, merging updated values & real expiry timestamps.
 * Handles Max-Age=0 clearing preceding a refreshed value in the same response.
 */
export function harvestSetCookieHeaders(
  headers: Headers,
  curCookies: MuseCookieMap,
  curExp: MuseCookieExpiryMap,
  ignoreDeletions = false,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  let rotated = false;
  const rawList = getSetCookieHeaders(headers);

  for (const header of rawList) {
    const parts = header.split(';').map(p => p.trim()).filter(Boolean);
    if (parts.length === 0) continue;
    const first = parts[0]!;
    const eqIdx = first.indexOf('=');
    if (eqIdx <= 0) continue;

    const name = first.slice(0, eqIdx).trim();
    const val = first.slice(eqIdx + 1).trim();
    if (!name) continue;

    let maxAge: number | null = null;
    let expiresSec: number | null = null;

    for (let i = 1; i < parts.length; i++) {
      const attr = parts[i]!;
      const aEq = attr.indexOf('=');
      const aKey = (aEq === -1 ? attr : attr.slice(0, aEq)).trim().toLowerCase();
      const aVal = aEq === -1 ? '' : attr.slice(aEq + 1).trim();
      if (aKey === 'max-age') {
        const parsed = Number.parseInt(aVal, 10);
        if (Number.isFinite(parsed)) maxAge = parsed;
      } else if (aKey === 'expires' && aVal) {
        const ms = Date.parse(aVal);
        if (Number.isFinite(ms)) expiresSec = Math.floor(ms / 1000);
      }
    }

    const isDelete = val === '' || (maxAge !== null && maxAge <= 0);
    if (isDelete) {
      if (!ignoreDeletions) {
        delete curCookies[name];
        delete curExp[name];
      }
      continue;
    }

    if (curCookies[name] !== val && !EPHEMERAL_AUTH_COOKIES.has(name)) {
      rotated = true;
    }
    curCookies[name] = val;

    let expTs: number | null = null;
    if (maxAge !== null && maxAge > 0) {
      expTs = nowSec + maxAge;
    } else if (expiresSec !== null && expiresSec > 0) {
      expTs = expiresSec;
    }
    if (expTs !== null && expTs > 0) {
      curExp[name] = expTs;
    }
  }
  return rotated;
}

function serializeCookieHeader(cookies: MuseCookieMap, skipEphemeral = false): string {
  return Object.entries(cookies)
    .filter(([k, v]) => Boolean(v) && (!skipEphemeral || !EPHEMERAL_AUTH_COOKIES.has(k)))
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'manual' });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Performs muse.ai native One-Tap passwordless renewal to refresh:
 * - `hatch_sess` (+30d)
 * - `hatch_native_auth_device` (+30d)
 * - `__Host-hatch_one_tap` (+90d)
 */
export async function renewOneTapHttp(
  cookies: MuseCookieMap,
  expires: MuseCookieExpiryMap = {},
  options: { userAgent?: string; fetchImpl?: typeof fetch } = {},
): Promise<OneTapRenewalResult> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const { cookies: baseCookies, cookiesExp: baseExp } = cleanAuthCookies(cookies, expires);
  if (!baseCookies[ONE_TAP_COOKIE]) {
    throw new MuseAuthError('账号缺少 __Host-hatch_one_tap 免密凭据，无法自动免密续签');
  }

  // Handshake cookie jar excludes old hatch_sess / hatch_vml while preserving one_tap / device / datr
  const flowJar: MuseCookieMap = {};
  const flowExp: MuseCookieExpiryMap = {};
  for (const [k, v] of Object.entries(baseCookies)) {
    if (k !== 'hatch_sess' && k !== 'hatch_vml') {
      flowJar[k] = v;
      if (baseExp[k]) flowExp[k] = baseExp[k]!;
    }
  }

  const baseHeaders: Record<string, string> = {
    'User-Agent': options.userAgent || DEFAULT_UA,
    Accept: '*/*',
    'Content-Type': 'application/json',
    Origin: 'https://muse.ai',
    Referer: 'https://muse.ai/login',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
  };

  const postNative = async (
    endpoint: string,
    payload: Record<string, unknown>,
    csrfToken?: string,
    timeoutMs = 15_000,
  ): Promise<Response> => {
    const hdrs: Record<string, string> = {
      ...baseHeaders,
      Cookie: serializeCookieHeader(flowJar, false),
    };
    if (csrfToken) {
      hdrs['X-Hatch-CSRF-Token'] = csrfToken;
    }
    let resp: Response;
    try {
      resp = await fetchWithTimeout(
        fetchFn,
        `https://muse.ai/api/auth/native/${endpoint}`,
        {
          method: 'POST',
          headers: hdrs,
          body: JSON.stringify(payload),
        },
        timeoutMs,
      );
    } catch (err) {
      throw new MuseGenerationError(
        `One-Tap /${endpoint} 网络请求失败 (${err instanceof Error ? err.name : String(err)})`,
      );
    }
    harvestSetCookieHeaders(resp.headers, flowJar, flowExp, false);
    return resp;
  };

  const rRestart = await postNative('restart', {});
  if (rRestart.status !== 200 && rRestart.status !== 201) {
    throw new MuseGenerationError(`One-Tap /restart 返回 HTTP ${rRestart.status}`);
  }
  let jRestart: Record<string, unknown>;
  try {
    jRestart = (await rRestart.json()) as Record<string, unknown>;
  } catch {
    throw new MuseGenerationError('One-Tap /restart 返回非 JSON');
  }
  const csrf = typeof jRestart?.csrf_token === 'string' ? jRestart.csrf_token : '';
  if (!csrf) {
    throw new MuseGenerationError('One-Tap /restart 未返回有效 csrf_token');
  }

  let savedAccounts = Array.isArray(jRestart.saved_accounts)
    ? (jRestart.saved_accounts as Array<Record<string, unknown>>)
    : [];
  if (savedAccounts.length === 0) {
    const rSaved = await postNative('saved-accounts', {}, csrf);
    if (rSaved.status !== 200) {
      throw new MuseGenerationError(`One-Tap /saved-accounts 返回 HTTP ${rSaved.status}`);
    }
    try {
      const jSaved = (await rSaved.json()) as Record<string, unknown>;
      savedAccounts = Array.isArray(jSaved?.saved_accounts)
        ? (jSaved.saved_accounts as Array<Record<string, unknown>>)
        : [];
    } catch {
      throw new MuseGenerationError('One-Tap /saved-accounts 返回非 JSON');
    }
  }

  const candidate = savedAccounts.find(
    item =>
      item &&
      typeof item === 'object' &&
      typeof item.saved_account_id === 'string' &&
      item.saved_account_id.length > 0 &&
      item.one_tap_available !== false,
  );
  if (!candidate) {
    throw new MuseAuthError('One-Tap 免密卡片不可用或已失效，请在官网重新登录一次');
  }

  const rLogin = await postNative(
    'one-tap-login',
    {
      saved_account_id: candidate.saved_account_id,
      security_key_related_origins: false,
    },
    csrf,
    20_000,
  );
  if (![200, 201, 302, 303].includes(rLogin.status)) {
    throw new MuseAuthError(`One-Tap 免密续签被拒 (HTTP ${rLogin.status})`);
  }
  if (rLogin.status === 200 || rLogin.status === 201) {
    try {
      const jLogin = (await rLogin.json()) as Record<string, unknown>;
      if (jLogin && typeof jLogin === 'object') {
        if (jLogin.one_tap === 'unavailable') {
          throw new MuseAuthError(`One-Tap 免密续签不可用 (${String(jLogin.reason ?? 'unavailable')})`);
        }
        if (jLogin.registration_state === 'two_factor_required') {
          throw new MuseAuthError('One-Tap 免密续签需二次验证 (2FA)');
        }
        if (jLogin.reactivation_required === true) {
          throw new MuseAuthError('账号需在官网确认重新激活 (reactivation_required)');
        }
      }
    } catch (err) {
      if (err instanceof MuseAuthError) throw err;
    }
  }

  if (!flowJar.hatch_sess) {
    throw new MuseAuthError('One-Tap 免密续签未下发新 hatch_sess');
  }

  const mergedRawCookies: MuseCookieMap = { ...baseCookies };
  const mergedRawExp: MuseCookieExpiryMap = { ...baseExp };
  for (const [k, v] of Object.entries(flowJar)) {
    if (v && !EPHEMERAL_AUTH_COOKIES.has(k)) mergedRawCookies[k] = v;
  }
  for (const [k, v] of Object.entries(flowExp)) {
    if (v && !EPHEMERAL_AUTH_COOKIES.has(k)) mergedRawExp[k] = v;
  }

  const cleaned = cleanAuthCookies(mergedRawCookies, mergedRawExp);
  return {
    ok: true,
    oneTapRenewed: true,
    cookies: cleaned.cookies,
    cookiesExp: cleaned.cookiesExp,
    displayLabel: typeof candidate.display_label === 'string' ? candidate.display_label : undefined,
  };
}

/**
 * Dual-layer silent session keepalive:
 * 1. Proactive or 401-triggered native One-Tap renewal for 30d `hatch_sess` + 90d `__Host-hatch_one_tap`
 * 2. `GET /api/session` (renews 48h `hatch_vml`) + optional `POST /api/hatch/vm/wake` + state verification
 */
export async function renewSessionHttp(
  cookies: MuseCookieMap,
  expires: MuseCookieExpiryMap = {},
  options: RenewSessionOptions = {},
): Promise<SessionRenewalResult> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const wakeVm = options.wakeVm !== false;
  const allowOneTap = options.allowOneTap !== false;
  const userAgent = options.userAgent || DEFAULT_UA;

  const cleanedInit = cleanAuthCookies(cookies, expires);
  let curCookies = cleanedInit.cookies;
  let curExp = cleanedInit.cookiesExp;
  let oneTapRenewed = false;
  let oneTapPruned = false;
  let oneTapAttempted = false;

  if (allowOneTap && needsOneTapRenewal(curCookies, curExp)) {
    oneTapAttempted = true;
    try {
      const ot = await renewOneTapHttp(curCookies, curExp, { userAgent, fetchImpl: fetchFn });
      curCookies = ot.cookies;
      curExp = ot.cookiesExp;
      oneTapRenewed = true;
      options.logManager?.info(
        'studio-main',
        `[MuseGateway] One-Tap silent renewal succeeded (${ot.displayLabel || 'ok'})`,
      );
    } catch (err) {
      if (err instanceof MuseAuthError) {
        delete curCookies[ONE_TAP_COOKIE];
        delete curExp[ONE_TAP_COOKIE];
        oneTapPruned = true;
        if (!curCookies.hatch_sess) throw err;
        options.logManager?.warn(
          'studio-main',
          `[MuseGateway] Pruned dead One-Tap token; continuing with hatch_sess: ${err.message}`,
        );
      } else {
        if (!curCookies.hatch_sess) throw err;
        options.logManager?.warn(
          'studio-main',
          `[MuseGateway] Proactive One-Tap renewal skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  const buildHeaders = (): Record<string, string> => ({
    'User-Agent': userAgent,
    Origin: 'https://muse.ai',
    Referer: 'https://muse.ai/thread/new',
    'Sec-Fetch-Site': 'same-origin',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Dest': 'empty',
    Cookie: serializeCookieHeader(curCookies, true),
  });

  const fetchSession = async (): Promise<Response> => {
    try {
      return await fetchWithTimeout(
        fetchFn,
        'https://muse.ai/api/session',
        { method: 'GET', headers: buildHeaders() },
        12_000,
      );
    } catch (err) {
      throw new MuseGenerationError(
        `/api/session 网络请求失败 (${err instanceof Error ? err.name : String(err)})`,
      );
    }
  };

  let resp = await fetchSession();

  // Passive 401 self-healing via One-Tap
  if (resp.status === 401 && allowOneTap && !oneTapAttempted && curCookies[ONE_TAP_COOKIE]) {
    oneTapAttempted = true;
    try {
      const ot = await renewOneTapHttp(curCookies, curExp, { userAgent, fetchImpl: fetchFn });
      curCookies = ot.cookies;
      curExp = ot.cookiesExp;
      oneTapRenewed = true;
      options.logManager?.info(
        'studio-main',
        `[MuseGateway] Recovered expired hatch_sess via One-Tap (${ot.displayLabel || 'ok'})`,
      );
      resp = await fetchSession();
    } catch (err) {
      options.logManager?.warn(
        'studio-main',
        `[MuseGateway] One-Tap 401 recovery failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (resp.status === 401) {
    throw new MuseAuthError('会话认证失败 (/api/session HTTP 401)，请在官网重新登录或重新导入 Cookie');
  }
  if (resp.status !== 200) {
    const hint =
      resp.status === 403
        ? '访问被拒绝，请检查本机出口/地区限制；不能据此判定 Cookie 失效'
        : '上游请求未成功，请稍后重试';
    throw new MuseGenerationError(`/api/session HTTP ${resp.status}：${hint}`);
  }

  let body: Record<string, unknown>;
  try {
    const raw = (await resp.json()) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('not object');
    }
    body = raw as Record<string, unknown>;
  } catch {
    throw new MuseGenerationError('/api/session HTTP 200 返回非 JSON；会话状态未确认');
  }

  const rotated =
    harvestSetCookieHeaders(resp.headers, curCookies, curExp, true) || oneTapRenewed || oneTapPruned;
  const cleanedAfter = cleanAuthCookies(curCookies, curExp);
  curCookies = cleanedAfter.cookies;
  curExp = cleanedAfter.cookiesExp;

  const status = typeof body.status === 'string' ? body.status : String(body.status ?? 'unknown');
  if (status !== 'assigned') {
    throw new MuseSessionUnavailableError(
      `/api/session 返回 status=${status}（工作区暂未分配），已保留轮换后的新 Cookie`,
      curCookies,
      curExp,
      rotated,
    );
  }

  const vmId = typeof body.vm_id === 'string' ? body.vm_id : undefined;
  let vmState = typeof body.vm_state === 'string' ? body.vm_state : undefined;
  let wakeOk = vmState === 'RUNNING';
  let wakeRequested = false;

  if (wakeVm && vmId && vmState !== 'DISABLED') {
    try {
      const rw = await fetchWithTimeout(
        fetchFn,
        'https://muse.ai/api/hatch/vm/wake',
        {
          method: 'POST',
          headers: {
            ...buildHeaders(),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            vm_id: vmId,
            retry_count: 0,
            connect_attempt_id: crypto.randomUUID(),
          }),
        },
        8_000,
      );
      wakeRequested = rw.status === 200;
      harvestSetCookieHeaders(rw.headers, curCookies, curExp, true);
      if (wakeRequested) {
        const verify = await fetchSession();
        harvestSetCookieHeaders(verify.headers, curCookies, curExp, true);
        if (verify.status === 200) {
          const vj = (await verify.json()) as Record<string, unknown>;
          if (vj && typeof vj === 'object' && vj.status === 'assigned') {
            if (typeof vj.vm_state === 'string') vmState = vj.vm_state;
            wakeOk = vmState === 'RUNNING';
          }
        }
      }
    } catch {
      // VM wake failure does not invalidate session credentials
    }
  }

  const finalCleaned = cleanAuthCookies(curCookies, curExp);
  return {
    ok: true,
    status,
    vmId,
    vmState,
    wakeOk,
    wakeRequested,
    oneTapRenewed,
    cookies: finalCleaned.cookies,
    cookiesExp: finalCleaned.cookiesExp,
  };
}
