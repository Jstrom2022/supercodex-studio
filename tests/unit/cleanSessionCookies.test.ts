// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CookiesSetDetails, Session } from 'electron';

vi.mock('electron', () => ({
  shell: { openExternal: vi.fn() },
}));

import {
  buildCleanChromeUserAgent,
  buildCleanSecChUaHeaders,
  chromiumExpiresUtcToUnixSeconds,
  clearAuthSessionCookies,
  configureAiWorkspaceSession,
  decryptMacChromiumCookieValue,
  deriveMacChromiumCookieKey,
  importSystemBrowserCookies,
  isAuthPageUrl,
  isDedicatedAuthHost,
  isLoginBlockedPage,
  locateBrowserCookieDbs,
  resolveChatWindowOpenAction,
} from '@main/window/clean-session';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-cookie-test-'));
  tmpDirs.push(dir);
  return dir;
}

function encryptMacV10Cookie(password: string, hostKey: string, plaintext: string, includeV24Hash: boolean): Buffer {
  const key = deriveMacChromiumCookieKey(password);
  const iv = Buffer.alloc(16, 0x20);
  const cipher = crypto.createCipheriv('aes-128-cbc', key, iv);
  const body = includeV24Hash
    ? Buffer.concat([crypto.createHash('sha256').update(hostKey, 'utf8').digest(), Buffer.from(plaintext, 'utf8')])
    : Buffer.from(plaintext, 'utf8');
  return Buffer.concat([Buffer.from('v10', 'ascii'), cipher.update(body), cipher.final()]);
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('macOS Browser Session Cookie Importer', () => {
  it('converts 64-bit Chromium expires_utc BigInts above MAX_SAFE_INTEGER without overflow', () => {
    // Exact timestamp value observed on macOS Chrome 2026+ that overflowed Number.MAX_SAFE_INTEGER
    const unixSec = chromiumExpiresUtcToUnixSeconds(13440565734546000n);
    expect(unixSec).toBe(1796092134);

    // Session cookie (0) -> undefined
    expect(chromiumExpiresUtcToUnixSeconds(0n)).toBeUndefined();

    // Far-future sentinel year 9999 -> capped safely for Electron cookies.set()
    expect(chromiumExpiresUtcToUnixSeconds(265046774399000000n)).toBe(7_258_118_400);
  });

  it('decrypts both legacy v10 and Chromium 130+ DB v24 SHA256-prefixed cookies', () => {
    const pass = 'test-chrome-safe-storage-secret';
    const key = deriveMacChromiumCookieKey(pass);

    const legacyEnc = encryptMacV10Cookie(pass, '.google.com', 'SID_LEGACY_VALUE', false);
    expect(decryptMacChromiumCookieValue(legacyEnc, key, '.google.com', 20)).toBe('SID_LEGACY_VALUE');

    const v24Enc = encryptMacV10Cookie(pass, '.google.com', 'SID_V24_VALUE_123', true);
    expect(decryptMacChromiumCookieValue(v24Enc, key, '.google.com', 24)).toBe('SID_V24_VALUE_123');

    // Wrong host hash under DB v24 must fail closed instead of returning corrupted bytes
    expect(decryptMacChromiumCookieValue(v24Enc, key, '.other.com', 24)).toBeNull();

    // Wrong key must return null
    const wrongKey = deriveMacChromiumCookieKey('wrong-password');
    expect(decryptMacChromiumCookieValue(v24Enc, wrongKey, '.google.com', 24)).toBeNull();
  });

  it('reads Local State active profile, handles BigInt expires_utc + WAL + v24 decryption, and sets Electron cookies properly', async () => {
    const baseDir = makeTmpDir();
    const profDir = path.join(baseDir, 'Profile 1');
    fs.mkdirSync(profDir, { recursive: true });
    fs.writeFileSync(
      path.join(baseDir, 'Local State'),
      JSON.stringify({ profile: { last_used: 'Profile 1', last_active_profiles: ['Profile 1', 'Default'] } }),
      'utf8',
    );

    const dbPath = path.join(profDir, 'Cookies');
    const db = new DatabaseSync(dbPath);
    const password = 'mock-keychain-safe-storage-pwd';
    const futureExpires = (BigInt(Math.floor(Date.now() / 1000) + 86400 * 30) + 11_644_473_600n) * 1_000_000n;
    const pastExpires = (BigInt(Math.floor(Date.now() / 1000) - 3600) + 11_644_473_600n) * 1_000_000n;

    try {
      db.exec('PRAGMA journal_mode = WAL;');
      db.exec('CREATE TABLE meta (key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR)');
      db.prepare("INSERT INTO meta (key, value) VALUES ('version', '24')").run();
      db.exec(`
        CREATE TABLE cookies (
          host_key TEXT NOT NULL,
          name TEXT NOT NULL,
          value TEXT NOT NULL,
          encrypted_value BLOB NOT NULL,
          path TEXT NOT NULL,
          is_secure INTEGER NOT NULL,
          is_httponly INTEGER NOT NULL,
          expires_utc INTEGER NOT NULL,
          samesite INTEGER NOT NULL
        )
      `);

      const insert = db.prepare(
        'INSERT INTO cookies (host_key, name, value, encrypted_value, path, is_secure, is_httponly, expires_utc, samesite) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );

      // 1. Subdomain encrypted cookie with large 64-bit expires_utc
      insert.run(
        '.google.com',
        '__Secure-1PSID',
        '',
        encryptMacV10Cookie(password, '.google.com', 'g_session_token_abc', true),
        '/',
        1,
        1,
        13440565734546000n > futureExpires ? 13440565734546000n : futureExpires,
        0,
      );

      // 2. Host-only __Host- cookie (must NOT set domain property)
      insert.run(
        'chatgpt.com',
        '__Host-next-auth.csrf-token',
        '',
        encryptMacV10Cookie(password, 'chatgpt.com', 'csrf_xyz_987', true),
        '/',
        1,
        1,
        futureExpires,
        1,
      );

      // 3. Expired AI cookie (must be skipped)
      insert.run(
        '.claude.ai',
        'sessionKey',
        '',
        encryptMacV10Cookie(password, '.claude.ai', 'expired_tok', true),
        '/',
        1,
        1,
        pastExpires,
        1,
      );

      // 4. Non-AI domain cookie (must be ignored)
      insert.run(
        '.example.com',
        'irrelevant',
        'plain',
        Buffer.alloc(0),
        '/',
        1,
        0,
        futureExpires,
        1,
      );

      // 5. Microsoft Copilot domain cookie (must be imported)
      insert.run(
        '.cloud.microsoft',
        'CopilotAuth',
        '',
        encryptMacV10Cookie(password, '.cloud.microsoft', 'ms_copilot_tok_456', true),
        '/',
        1,
        1,
        futureExpires,
        1,
      );
    } finally {
      db.close();
    }

    const found = locateBrowserCookieDbs('chrome', baseDir);
    expect(found[0]?.profileName).toBe('Profile 1');

    const storedCookies: CookiesSetDetails[] = [];
    const flushStore = vi.fn(async () => {});
    const fakeSession = {
      cookies: {
        set: vi.fn(async (details: CookiesSetDetails) => {
          storedCookies.push(details);
        }),
        flushStore,
      },
    } as unknown as Session;

    const result = await importSystemBrowserCookies(fakeSession, 'chrome', undefined, {
      baseDirOverride: baseDir,
      macSafeStoragePasswordOverride: password,
    });

    expect(result.ok).toBe(true);
    expect(result.importedCount).toBe(3);
    expect(flushStore).toHaveBeenCalledTimes(1);

    const msCookie = storedCookies.find(c => c.name === 'CopilotAuth');
    expect(msCookie).toBeTruthy();
    expect(msCookie?.value).toBe('ms_copilot_tok_456');
    expect(msCookie?.domain).toBe('.cloud.microsoft');

    const googleCookie = storedCookies.find(c => c.name === '__Secure-1PSID');
    expect(googleCookie).toBeTruthy();
    expect(googleCookie?.value).toBe('g_session_token_abc');
    expect(googleCookie?.domain).toBe('.google.com');
    expect(googleCookie?.secure).toBe(true);
    expect(googleCookie?.httpOnly).toBe(true);
    expect(googleCookie?.sameSite).toBe('no_restriction');
    expect(googleCookie?.expirationDate).toBeGreaterThan(Math.floor(Date.now() / 1000));

    const hostCookie = storedCookies.find(c => c.name === '__Host-next-auth.csrf-token');
    expect(hostCookie).toBeTruthy();
    expect(hostCookie?.value).toBe('csrf_xyz_987');
    expect(hostCookie?.domain).toBeUndefined();
    expect(hostCookie?.url).toBe('https://chatgpt.com/');
    expect(hostCookie?.path).toBe('/');
    expect(hostCookie?.sameSite).toBe('lax');
  });
});

describe('Auth Page Isolation, Client Hints Consistency & Auth Cache Clearing', () => {
  it('identifies dedicated auth hosts, OAuth URLs, and Google login-blocked screens accurately', () => {
    expect(isDedicatedAuthHost('accounts.google.com')).toBe(true);
    expect(isDedicatedAuthHost('auth.openai.com')).toBe(true);
    expect(isDedicatedAuthHost('auth.meta.com')).toBe(true);
    expect(isDedicatedAuthHost('accountscenter.meta.com')).toBe(true);
    expect(isDedicatedAuthHost('auth.muse.ai')).toBe(true);
    expect(isDedicatedAuthHost('login.microsoftonline.com')).toBe(true);
    expect(isDedicatedAuthHost('login.microsoft.com')).toBe(true);
    expect(isDedicatedAuthHost('login.live.com')).toBe(true);
    expect(isDedicatedAuthHost('copilot.cloud.microsoft')).toBe(false);
    expect(isDedicatedAuthHost('gemini.google.com')).toBe(false);
    expect(isDedicatedAuthHost('chatgpt.com')).toBe(false);
    expect(isDedicatedAuthHost('muse.ai')).toBe(false);

    expect(isAuthPageUrl('https://accounts.google.com/v3/signin/identifier')).toBe(true);
    expect(isAuthPageUrl('https://chatgpt.com/auth/login')).toBe(true);
    expect(isAuthPageUrl('https://auth.meta.com/login')).toBe(true);
    expect(isAuthPageUrl('https://muse.ai/login')).toBe(true);
    expect(isAuthPageUrl('https://login.microsoftonline.com/common/oauth2/v2.0/authorize')).toBe(true);
    expect(isAuthPageUrl('https://copilot.cloud.microsoft/home')).toBe(false);
    expect(isAuthPageUrl('https://gemini.google.com/app')).toBe(false);
    expect(isAuthPageUrl('https://claude.ai/new')).toBe(false);
    expect(isAuthPageUrl('https://muse.ai/thread/new')).toBe(false);

    expect(isLoginBlockedPage('https://accounts.google.com/v3/signin/rejected?dsh=123')).toBe(true);
    expect(isLoginBlockedPage('https://accounts.google.com/v3/signin/identifier', '无法登录 - Google 账号')).toBe(true);
    expect(isLoginBlockedPage('https://accounts.google.com/v3/signin/identifier', "Couldn't sign you in")).toBe(true);
    expect(isLoginBlockedPage('https://gemini.google.com/app', '无法登录')).toBe(false);
    expect(isLoginBlockedPage('https://accounts.google.com/v3/signin/identifier', 'Sign in - Google Accounts')).toBe(false);
  });

  it('produces clean Chrome UA and Chromium-aligned Sec-CH-UA headers without fabricating Google Chrome brand', () => {
    const ua = buildCleanChromeUserAgent('134.0.6998.205', 'darwin');
    expect(ua).toContain('Chrome/134.0.6998.205');
    expect(ua).not.toMatch(/electron|supercodex/i);

    const ch = buildCleanSecChUaHeaders('134.0.6998.205', 'darwin');
    expect(ch['Sec-CH-UA']).toBe('"Not:A-Brand";v="24", "Chromium";v="134"');
    expect(ch['Sec-CH-UA']).not.toContain('Google Chrome');
    expect(ch['Sec-CH-UA-Platform']).toBe('"macOS"');

    // Verify configureAiWorkspaceSession only rewrites Sec-CH-UA when Electron/SuperCodex brand leaks
    let headerHook: ((details: { requestHeaders: Record<string, string> }, cb: (res: { requestHeaders: Record<string, string> }) => void) => void) | null = null;
    const fakeSession = {
      setUserAgent: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      webRequest: {
        onBeforeSendHeaders: vi.fn((_filter, listener) => {
          headerHook = listener;
        }),
      },
    } as unknown as Session;

    const cleanUa = configureAiWorkspaceSession(fakeSession);
    expect(headerHook).toBeTypeOf('function');

    // Native Chromium Client Hints must pass through untouched so HTTP matches JS navigator.userAgentData
    let resultHeaders: Record<string, string> = {};
    headerHook!(
      {
        requestHeaders: {
          'User-Agent': 'Mozilla/5.0 Electron/35.7.5',
          'Sec-CH-UA': '"Not:A-Brand";v="24", "Chromium";v="134"',
        },
      },
      res => {
        resultHeaders = res.requestHeaders;
      },
    );
    expect(resultHeaders['User-Agent']).toBe(cleanUa);
    expect(resultHeaders['Sec-CH-UA']).toBe('"Not:A-Brand";v="24", "Chromium";v="134"');

    // Electron-branded Sec-CH-UA is sanitized cleanly
    headerHook!(
      {
        requestHeaders: {
          'User-Agent': 'Electron/35.7.5',
          'Sec-CH-UA': '"Electron";v="35", "Chromium";v="134"',
        },
      },
      res => {
        resultHeaders = res.requestHeaders;
      },
    );
    expect(resultHeaders['Sec-CH-UA']).not.toMatch(/electron/i);
    expect(resultHeaders['Sec-CH-UA']).not.toContain('Google Chrome');
  });

  it('clears cached Google/OAuth cookies while preserving unrelated AI platform cookies', async () => {
    const removed: Array<{ url: string; name: string }> = [];
    const clearAuthCache = vi.fn(async () => {});
    const flushStore = vi.fn(async () => {});
    const fakeSession = {
      cookies: {
        get: vi.fn(async () => [
          { domain: 'accounts.google.com', name: '__Host-GAPS', path: '/', secure: true },
          { domain: '.google.com', name: 'NID', path: '/', secure: true },
          { domain: '.auth.openai.com', name: 'auth_state', path: '/', secure: true },
          { domain: 'auth.meta.com', name: 'meta_auth_state', path: '/', secure: true },
          { domain: '.claude.ai', name: 'sessionKey', path: '/', secure: true },
          { domain: 'chatgpt.com', name: '__Secure-next-auth.session-token', path: '/', secure: true },
          { domain: '.muse.ai', name: 'muse_session', path: '/', secure: true },
        ]),
        remove: vi.fn(async (url: string, name: string) => {
          removed.push({ url, name });
        }),
        flushStore,
      },
      clearAuthCache,
    } as unknown as Session;

    const res = await clearAuthSessionCookies(fakeSession);
    expect(res.ok).toBe(true);
    expect(res.clearedCount).toBe(4);
    expect(removed).toEqual([
      { url: 'https://accounts.google.com/', name: '__Host-GAPS' },
      { url: 'https://google.com/', name: 'NID' },
      { url: 'https://auth.openai.com/', name: 'auth_state' },
      { url: 'https://auth.meta.com/', name: 'meta_auth_state' },
    ]);
    expect(clearAuthCache).toHaveBeenCalledTimes(1);
    expect(flushStore).toHaveBeenCalledTimes(1);
  });

  it('keeps same-host account switches and Google account chooser in the current tab while routing OAuth popups and third-party links properly', () => {
    // 1. Gemini multi-account switch via target="_blank" (/u/1/ or ?authuser=1) -> navigate in current tab
    expect(
      resolveChatWindowOpenAction(
        {
          url: 'https://gemini.google.com/u/1/',
          disposition: 'foreground-tab',
          referrerUrl: 'https://ogs.google.com/',
        },
        'https://gemini.google.com/app',
      ),
    ).toEqual({
      type: 'navigate-current',
      url: 'https://gemini.google.com/u/1/',
    });

    expect(
      resolveChatWindowOpenAction(
        {
          url: 'https://gemini.google.com/app?authuser=2',
          disposition: 'foreground-tab',
        },
        'https://gemini.google.com/app',
      ),
    ).toEqual({
      type: 'navigate-current',
      url: 'https://gemini.google.com/app?authuser=2',
    });

    // 2. Google OneGoogleBar AddSession / AccountChooser / SignOutOptions -> navigate in current tab
    expect(
      resolveChatWindowOpenAction(
        {
          url: 'https://accounts.google.com/AddSession?continue=https%3A%2F%2Fgemini.google.com%2Fapp',
          disposition: 'foreground-tab',
          referrerUrl: 'https://ogs.google.com/',
        },
        'https://gemini.google.com/app',
      ),
    ).toEqual({
      type: 'navigate-current',
      url: 'https://accounts.google.com/AddSession?continue=https%3A%2F%2Fgemini.google.com%2Fapp',
    });

    expect(
      resolveChatWindowOpenAction(
        {
          url: 'https://www.google.com/accounts/AccountChooser?continue=https%3A%2F%2Fgemini.google.com%2F',
          disposition: 'foreground-tab',
        },
        'https://gemini.google.com/app',
      ),
    ).toEqual({
      type: 'navigate-current',
      url: 'https://www.google.com/accounts/AccountChooser?continue=https%3A%2F%2Fgemini.google.com%2F',
    });

    // 3. Cross-site OAuth popup (e.g. ChatGPT "Continue with Google") -> controlled OAuth child window
    expect(
      resolveChatWindowOpenAction(
        {
          url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc',
          disposition: 'new-window',
          features: 'width=500,height=600',
        },
        'https://chatgpt.com/',
      ),
    ).toEqual({
      type: 'allow-oauth-popup',
      url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc',
    });

    // 3b. Cross-site Meta OAuth popup from Muse -> controlled OAuth child window
    expect(
      resolveChatWindowOpenAction(
        {
          url: 'https://auth.meta.com/oauth?client_id=muse',
          disposition: 'new-window',
          features: 'width=500,height=600',
        },
        'https://muse.ai/',
      ),
    ).toEqual({
      type: 'allow-oauth-popup',
      url: 'https://auth.meta.com/oauth?client_id=muse',
    });

    // 4. Genuine external reference link -> system default browser
    expect(
      resolveChatWindowOpenAction(
        {
          url: 'https://docs.python.org/3/',
          disposition: 'foreground-tab',
        },
        'https://gemini.google.com/app',
      ),
    ).toEqual({
      type: 'open-external',
      url: 'https://docs.python.org/3/',
    });

    // 5. Dangerous protocol -> deny
    expect(
      resolveChatWindowOpenAction(
        {
          url: 'file:///etc/passwd',
          disposition: 'foreground-tab',
        },
        'https://gemini.google.com/app',
      ),
    ).toEqual({ type: 'deny' });
  });
});
