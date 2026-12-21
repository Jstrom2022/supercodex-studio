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
  buildMacPrivacySettingsUrl,
  chromiumExpiresUtcToUnixSeconds,
  clearAuthSessionCookies,
  clearWorkspaceWebCache,
  configureAiWorkspaceSession,
  decryptMacChromiumCookieValue,
  deriveMacChromiumCookieKey,
  GOOGLE_ROTATING_COOKIE_SPECS,
  GOOGLE_SESSION_COOKIE_SPECS,
  importSystemBrowserCookies,
  isAuthPageUrl,
  isDedicatedAuthHost,
  isLoginBlockedPage,
  isPermissionDeniedError,
  locateBrowserCookieDbs,
  resolveChatWindowOpenAction,
  syncGoogleRotatingCookies,
} from '@main/window/clean-session';
import { CookieSyncManager, type CookieSyncRuntimeConfig, type PowerMonitorLike } from '@main/window/cookie-sync-manager';
import { SecretVault, type SafeStorageLike } from '@main/storage/secret-vault';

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
  vi.useRealTimers();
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

    const captured: { key: Buffer | null; profileName: string } = { key: null, profileName: '' };
    const result = await importSystemBrowserCookies(fakeSession, 'chrome', undefined, {
      baseDirOverride: baseDir,
      macSafeStoragePasswordOverride: password,
      onDerivedMacAesKey: (key, profileName) => {
        captured.key = Buffer.from(key);
        captured.profileName = profileName;
      },
    });

    expect(result.ok).toBe(true);
    expect(result.importedCount).toBe(3);
    expect(result.profileName).toBe('Profile 1');
    expect(captured.profileName).toBe('Profile 1');
    expect(captured.key?.equals(deriveMacChromiumCookieKey(password))).toBe(true);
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

function createGoogleCookiesTestDb(options: {
  baseDir: string;
  profileName?: string;
  password: string;
  psidValue?: string | null;
  psidExpiresSec?: number;
  sessionValues?: Partial<Record<string, { value: string; expiresSec?: number }>>;
  rotatingValues: Partial<Record<string, { value: string; expiresSec?: number }>>;
}): string {
  const profileName = options.profileName ?? 'Default';
  const profDir = path.join(options.baseDir, profileName);
  fs.mkdirSync(profDir, { recursive: true });
  fs.writeFileSync(
    path.join(options.baseDir, 'Local State'),
    JSON.stringify({ profile: { last_used: profileName, last_active_profiles: [profileName] } }),
    'utf8',
  );

  const dbPath = path.join(profDir, 'Cookies');
  const db = new DatabaseSync(dbPath);
  const defaultExpSec = Math.floor(Date.now() / 1000) + 86400 * 30;
  const toChromiumUtc = (unixSec: number) => (BigInt(unixSec) + 11_644_473_600n) * 1_000_000n;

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

    // Anchor cookie (__Secure-1PSID) unless explicitly omitted to simulate signed-out browser
    if (options.psidValue) {
      insert.run(
        '.google.com',
        '__Secure-1PSID',
        '',
        encryptMacV10Cookie(options.password, '.google.com', options.psidValue, true),
        '/',
        1,
        1,
        toChromiumUtc(options.psidExpiresSec ?? defaultExpSec),
        0,
      );
    }

    // Paired core Google session cookies
    if (options.sessionValues) {
      for (const spec of GOOGLE_SESSION_COOKIE_SPECS) {
        if (spec.name === '__Secure-1PSID') continue;
        const entry = options.sessionValues[spec.name];
        if (!entry) continue;
        insert.run(
          spec.hostKey,
          spec.name,
          '',
          encryptMacV10Cookie(options.password, spec.hostKey, entry.value, true),
          '/',
          1,
          spec.name.includes('PSID') || spec.name.startsWith('__Host-') ? 1 : 0,
          toChromiumUtc(entry.expiresSec ?? defaultExpSec),
          spec.name.includes('3P') ? 0 : 1,
        );
      }
    }

    // Rotating DBSC cookies
    for (const spec of GOOGLE_ROTATING_COOKIE_SPECS) {
      const entry = options.rotatingValues[spec.name];
      if (!entry) continue;
      insert.run(
        spec.hostKey,
        spec.name,
        '',
        encryptMacV10Cookie(options.password, spec.hostKey, entry.value, true),
        '/',
        1,
        1,
        toChromiumUtc(entry.expiresSec ?? defaultExpSec),
        spec.name.includes('3PSID') ? 0 : 1,
      );
    }

    // Non-whitelisted cookies that must never be touched by incremental sync
    insert.run(
      '.google.com',
      'NID',
      '',
      encryptMacV10Cookie(options.password, '.google.com', 'nid_should_ignore', true),
      '/',
      1,
      1,
      toChromiumUtc(defaultExpSec),
      0,
    );
    insert.run(
      '.claude.ai',
      'sessionKey',
      '',
      encryptMacV10Cookie(options.password, '.claude.ai', 'claude_should_ignore', true),
      '/',
      1,
      1,
      toChromiumUtc(defaultExpSec),
      1,
    );
  } finally {
    db.close();
  }

  return dbPath;
}

describe('Google DBSC Rotating Cookie Incremental Sync', () => {
  it('syncs only the 5 whitelisted rotating Google cookies when __Secure-1PSID matches and skips redundant writes', async () => {
    const baseDir = makeTmpDir();
    const password = 'dbsc-sync-test-password';
    const aesKey = deriveMacChromiumCookieKey(password);
    const expSec = Math.floor(Date.now() / 1000) + 3600 * 12;

    createGoogleCookiesTestDb({
      baseDir,
      password,
      psidValue: 'anchor_psid_same_account',
      sessionValues: {
        SID: { value: 'sid_should_not_touch_on_fast_path', expiresSec: expSec },
        SAPISID: { value: 'sapisid_should_not_touch_on_fast_path', expiresSec: expSec },
        SIDCC: { value: 'sidcc_should_not_touch_on_fast_path', expiresSec: expSec },
        '__Host-GAPS': { value: 'gaps_should_not_touch_on_fast_path', expiresSec: expSec },
      },
      rotatingValues: {
        '__Secure-1PSIDTS': { value: 'ts1_new', expiresSec: expSec },
        '__Secure-3PSIDTS': { value: 'ts3_new', expiresSec: expSec },
        '__Secure-1PSIDRTS': { value: 'rts1_new', expiresSec: expSec },
        '__Secure-3PSIDRTS': { value: 'rts3_new', expiresSec: expSec },
        '__Host-GAPSTS': { value: 'gapsts_new', expiresSec: expSec },
      },
    });

    const jar: Array<Partial<Electron.Cookie>> = [
      { domain: '.google.com', name: '__Secure-1PSID', value: 'anchor_psid_same_account', path: '/', expirationDate: expSec },
      { domain: '.google.com', name: '__Secure-1PSIDTS', value: 'ts1_old', path: '/', expirationDate: expSec - 600 },
      { domain: '.google.com', name: '__Secure-3PSIDTS', value: 'ts3_old', path: '/', expirationDate: expSec - 600 },
      { domain: '.google.com', name: '__Secure-1PSIDRTS', value: 'rts1_old', path: '/', expirationDate: expSec - 600 },
      { domain: '.google.com', name: '__Secure-3PSIDRTS', value: 'rts3_old', path: '/', expirationDate: expSec - 600 },
      { domain: 'accounts.google.com', name: '__Host-GAPSTS', value: 'gapsts_old', path: '/', expirationDate: expSec - 600 },
    ];

    const setCalls: CookiesSetDetails[] = [];
    const getSpy = vi.fn(async () => jar as Electron.Cookie[]);
    const setSpy = vi.fn(async (details: CookiesSetDetails) => {
      setCalls.push(details);
      const dom = details.domain ?? new URL(details.url).hostname;
      const idx = jar.findIndex(c => c.domain === dom && c.name === details.name && (c.path || '/') === (details.path || '/'));
      const updated = {
        domain: dom,
        name: details.name,
        value: details.value,
        path: details.path || '/',
        expirationDate: details.expirationDate,
      };
      if (idx >= 0) jar[idx] = updated;
      else jar.push(updated);
    });
    const flushStore = vi.fn(async () => {});
    const fakeSession = { cookies: { get: getSpy, set: setSpy, flushStore } } as unknown as Session;

    // 1. First sync updates all 5 rotating cookies and never touches core session / NID / claude.ai
    const res1 = await syncGoogleRotatingCookies(fakeSession, 'chrome', {
      baseDirOverride: baseDir,
      profileName: 'Default',
      macAesKey: aesKey,
    });
    expect(res1.ok).toBe(true);
    expect(res1.status).toBe('synced');
    expect(res1.sessionRotated).toBe(false);
    expect(res1.updatedCount).toBe(5);
    expect(res1.dbMtimeMs).toBeGreaterThan(0);
    expect(flushStore).toHaveBeenCalledTimes(1);
    expect(setCalls.map(c => c.name).sort()).toEqual([
      '__Host-GAPSTS',
      '__Secure-1PSIDRTS',
      '__Secure-1PSIDTS',
      '__Secure-3PSIDRTS',
      '__Secure-3PSIDTS',
    ]);
    const gapstsCall = setCalls.find(c => c.name === '__Host-GAPSTS');
    expect(gapstsCall?.domain).toBeUndefined();
    expect(gapstsCall?.url).toBe('https://accounts.google.com/');

    // 2. Short-circuit when dbMtimeMs has not advanced (should not even call ses.cookies.get)
    getSpy.mockClear();
    setSpy.mockClear();
    flushStore.mockClear();
    const res2 = await syncGoogleRotatingCookies(fakeSession, 'chrome', {
      baseDirOverride: baseDir,
      profileName: 'Default',
      macAesKey: aesKey,
      lastDbMtimeMs: res1.dbMtimeMs,
    });
    expect(res2.status).toBe('unchanged');
    expect(res2.updatedCount).toBe(0);
    expect(getSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();

    // 3. Forced re-read with identical values & expiry -> zero redundant writes
    const res3 = await syncGoogleRotatingCookies(fakeSession, 'chrome', {
      baseDirOverride: baseDir,
      profileName: 'Default',
      macAesKey: aesKey,
      lastDbMtimeMs: res1.dbMtimeMs,
      force: true,
    });
    expect(res3.status).toBe('unchanged');
    expect(res3.updatedCount).toBe(0);
    expect(getSpy).toHaveBeenCalledTimes(1);
    expect(setSpy).not.toHaveBeenCalled();
    expect(flushStore).not.toHaveBeenCalled();
  });

  it('syncs paired Google core session + rotating cookies when browser re-issues __Secure-1PSID without touching unrelated domains', async () => {
    const baseDir = makeTmpDir();
    const password = 'dbsc-rotation-password';
    const aesKey = deriveMacChromiumCookieKey(password);
    const expSec = Math.floor(Date.now() / 1000) + 3600 * 12;

    createGoogleCookiesTestDb({
      baseDir,
      password,
      psidValue: 'psid_reissued_after_multi_account_switch',
      sessionValues: {
        SID: { value: 'sid_new', expiresSec: expSec },
        HSID: { value: 'hsid_new', expiresSec: expSec },
        SSID: { value: 'ssid_new', expiresSec: expSec },
        APISID: { value: 'apisid_new', expiresSec: expSec },
        SAPISID: { value: 'sapisid_new', expiresSec: expSec },
        '__Secure-3PSID': { value: 'psid3_new', expiresSec: expSec },
        '__Secure-1PAPISID': { value: 'papisid1_new', expiresSec: expSec },
        '__Secure-3PAPISID': { value: 'papisid3_new', expiresSec: expSec },
        SIDCC: { value: 'sidcc_new', expiresSec: expSec },
        '__Secure-1PSIDCC': { value: 'psidcc1_new', expiresSec: expSec },
        '__Secure-3PSIDCC': { value: 'psidcc3_new', expiresSec: expSec },
        LSID: { value: 'lsid_new', expiresSec: expSec },
        '__Host-1PLSID': { value: 'plsid1_new', expiresSec: expSec },
        '__Host-3PLSID': { value: 'plsid3_new', expiresSec: expSec },
        '__Host-GAPS': { value: 'gaps_new', expiresSec: expSec },
        ACCOUNT_CHOOSER: { value: 'chooser_new', expiresSec: expSec },
      },
      rotatingValues: {
        '__Secure-1PSIDTS': { value: 'ts1_reissued', expiresSec: expSec },
        '__Secure-3PSIDTS': { value: 'ts3_reissued', expiresSec: expSec },
        '__Secure-1PSIDRTS': { value: 'rts1_reissued', expiresSec: expSec },
        '__Secure-3PSIDRTS': { value: 'rts3_reissued', expiresSec: expSec },
        '__Host-GAPSTS': { value: 'gapsts_reissued', expiresSec: expSec },
      },
    });

    const jar: Array<Partial<Electron.Cookie>> = [
      { domain: '.google.com', name: '__Secure-1PSID', value: 'psid_old_before_switch', path: '/', expirationDate: expSec },
      { domain: '.google.com', name: 'SAPISID', value: 'sapisid_old', path: '/', expirationDate: expSec },
      { domain: '.google.com', name: '__Secure-1PSIDTS', value: 'ts1_old', path: '/', expirationDate: expSec - 600 },
      { domain: '.claude.ai', name: 'sessionKey', value: 'claude_untouched', path: '/', expirationDate: expSec },
    ];

    const setCalls: CookiesSetDetails[] = [];
    const setSpy = vi.fn(async (details: CookiesSetDetails) => {
      setCalls.push(details);
      const dom = details.domain ?? new URL(details.url).hostname;
      const idx = jar.findIndex(c => c.domain === dom && c.name === details.name && (c.path || '/') === (details.path || '/'));
      const updated = {
        domain: dom,
        name: details.name,
        value: details.value,
        path: details.path || '/',
        expirationDate: details.expirationDate,
      };
      if (idx >= 0) jar[idx] = updated;
      else jar.push(updated);
    });
    const flushStore = vi.fn(async () => {});
    const fakeSession = {
      cookies: {
        get: vi.fn(async () => jar as Electron.Cookie[]),
        set: setSpy,
        flushStore,
      },
    } as unknown as Session;

    const res = await syncGoogleRotatingCookies(fakeSession, 'chrome', {
      baseDirOverride: baseDir,
      macAesKey: aesKey,
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('synced');
    expect(res.sessionRotated).toBe(true);
    expect(res.updatedCount).toBe(22);
    expect(flushStore).toHaveBeenCalledTimes(1);

    const writtenNames = new Set(setCalls.map(c => c.name));
    expect(writtenNames.has('__Secure-1PSID')).toBe(true);
    expect(writtenNames.has('SAPISID')).toBe(true);
    expect(writtenNames.has('__Host-GAPS')).toBe(true);
    expect(writtenNames.has('__Secure-1PSIDTS')).toBe(true);
    expect(writtenNames.has('__Host-GAPSTS')).toBe(true);
    expect(writtenNames.has('NID')).toBe(false);
    expect(writtenNames.has('sessionKey')).toBe(false);

    // Host-only cookies under accounts.google.com must omit domain
    const gapsCall = setCalls.find(c => c.name === '__Host-GAPS');
    expect(gapsCall?.domain).toBeUndefined();
    expect(gapsCall?.url).toBe('https://accounts.google.com/');

    // Claude cookie remains completely untouched
    expect(jar.find(c => c.domain === '.claude.ai')?.value).toBe('claude_untouched');

    // Subsequent forced sync with matching __Secure-1PSID takes the fast path with zero writes
    setCalls.length = 0;
    const resNext = await syncGoogleRotatingCookies(fakeSession, 'chrome', {
      baseDirOverride: baseDir,
      macAesKey: aesKey,
      force: true,
    });
    expect(resNext.ok).toBe(true);
    expect(resNext.status).toBe('unchanged');
    expect(resNext.sessionRotated).toBe(false);
    expect(setCalls).toHaveLength(0);
  });

  it('skips all writes with signed-out when source browser has no active __Secure-1PSID', async () => {
    const baseDir = makeTmpDir();
    const password = 'dbsc-signed-out-password';
    const aesKey = deriveMacChromiumCookieKey(password);

    createGoogleCookiesTestDb({
      baseDir,
      password,
      psidValue: null,
      rotatingValues: {
        '__Secure-1PSIDTS': { value: 'stale_ts1_without_psid' },
      },
    });

    const setSpy = vi.fn(async () => {});
    const fakeSession = {
      cookies: {
        get: vi.fn(async () => [
          { domain: '.google.com', name: '__Secure-1PSID', value: 'studio_existing_session', path: '/' },
        ]),
        set: setSpy,
        flushStore: vi.fn(async () => {}),
      },
    } as unknown as Session;

    const res = await syncGoogleRotatingCookies(fakeSession, 'chrome', {
      baseDirOverride: baseDir,
      macAesKey: aesKey,
    });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('signed-out');
    expect(res.updatedCount).toBe(0);
    expect(setSpy).not.toHaveBeenCalled();
  });

  it('returns needs-reauth when cached AES key is missing or fails to decrypt encrypted cookies', async () => {
    const baseDir = makeTmpDir();
    const password = 'dbsc-reauth-password';

    createGoogleCookiesTestDb({
      baseDir,
      password,
      psidValue: 'anchor_psid',
      rotatingValues: {
        '__Secure-1PSIDTS': { value: 'ts1_val' },
      },
    });

    const fakeSession = {
      cookies: {
        get: vi.fn(async () => []),
        set: vi.fn(async () => {}),
        flushStore: vi.fn(async () => {}),
      },
    } as unknown as Session;

    const missingKeyRes = await syncGoogleRotatingCookies(fakeSession, 'chrome', {
      baseDirOverride: baseDir,
      macAesKey: null,
    });
    expect(missingKeyRes.ok).toBe(false);
    expect(missingKeyRes.status).toBe('needs-reauth');

    const wrongKeyRes = await syncGoogleRotatingCookies(fakeSession, 'chrome', {
      baseDirOverride: baseDir,
      macAesKey: deriveMacChromiumCookieKey('wrong-password'),
    });
    expect(wrongKeyRes.ok).toBe(false);
    expect(wrongKeyRes.status).toBe('needs-reauth');
  });
});

describe('CookieSyncManager Scheduler & Key Lifecycle', () => {
  function createTestVault(dir: string): SecretVault {
    const mockSafeStorage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: plain => Buffer.from(`enc:${plain}`, 'utf8'),
      decryptString: buf => {
        const text = buf.toString('utf8');
        if (!text.startsWith('enc:')) throw new Error('bad ciphertext');
        return text.slice(4);
      },
    };
    return new SecretVault(path.join(dir, 'secrets.vault.json'), mockSafeStorage);
  }

  function createFakePowerMonitor() {
    const listeners = new Set<() => void>();
    const monitor: PowerMonitorLike & { emitResume: () => void; listenerCount: () => number } = {
      on: (_event, listener) => {
        listeners.add(listener);
      },
      removeListener: (_event, listener) => {
        listeners.delete(listener);
      },
      emitResume: () => {
        for (const fn of listeners) fn();
      },
      listenerCount: () => listeners.size,
    };
    return monitor;
  }

  it('persists derived key in SecretVault, syncs on startup/interval/resume, and cleans up on dispose', async () => {
    vi.useFakeTimers();
    const dir = makeTmpDir();
    const vault = createTestVault(dir);
    const powerMonitor = createFakePowerMonitor();
    const aesKey = deriveMacChromiumCookieKey('manager-test-pass');

    let runtimeCfg: CookieSyncRuntimeConfig = {
      enabled: true,
      browser: 'chrome',
      profileName: 'Default',
    };

    const syncFn = vi.fn<typeof syncGoogleRotatingCookies>(async () => ({
      ok: true,
      status: 'synced' as const,
      updatedCount: 2,
      profileName: 'Default',
      dbMtimeMs: 1_700_000_000_000,
    }));
    const onStatusChanged = vi.fn();

    const manager1 = new CookieSyncManager({
      aiSession: {} as Session,
      vault,
      getSyncConfig: () => runtimeCfg,
      onStatusChanged,
      intervalMs: 60_000,
      resumeDelayMs: 8_000,
      syncFn,
      powerMonitorLike: powerMonitor,
    });

    manager1.recordManualImport('chrome', aesKey);
    expect(manager1.getStatus().hasCachedKey).toBe(true);
    expect(vault.has('cookie-sync:mac-aes-key:chrome')).toBe(true);
    manager1.dispose();
    expect(powerMonitor.listenerCount()).toBe(0);

    // Simulate app restart with a fresh CookieSyncManager reading the key from SecretVault
    const manager2 = new CookieSyncManager({
      aiSession: {} as Session,
      vault,
      getSyncConfig: () => runtimeCfg,
      onStatusChanged,
      intervalMs: 60_000,
      resumeDelayMs: 8_000,
      syncFn,
      powerMonitorLike: powerMonitor,
    });

    manager2.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(syncFn).toHaveBeenCalledTimes(1);
    expect(syncFn.mock.calls[0]?.[2]?.macAesKey?.equals(aesKey)).toBe(true);
    expect(syncFn.mock.calls[0]?.[2]?.force).toBe(true);
    expect(manager2.getStatus().lastResult).toBe('synced');
    expect(manager2.getStatus().lastUpdatedCount).toBe(2);

    // Next scheduled interval triggers with force=false and cached lastDbMtimeMs
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncFn).toHaveBeenCalledTimes(2);
    expect(syncFn.mock.calls[1]?.[2]?.force).toBe(false);
    expect(syncFn.mock.calls[1]?.[2]?.lastDbMtimeMs).toBe(1_700_000_000_000);

    // OS resume triggers forced sync after resumeDelayMs
    powerMonitor.emitResume();
    await vi.advanceTimersByTimeAsync(7_999);
    expect(syncFn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(syncFn).toHaveBeenCalledTimes(3);
    expect(syncFn.mock.calls[2]?.[2]?.force).toBe(true);

    // Dispose detaches listener and cancels future intervals
    manager2.dispose();
    expect(powerMonitor.listenerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(syncFn).toHaveBeenCalledTimes(3);
    runtimeCfg = { enabled: false, browser: null, profileName: '' };
    expect(runtimeCfg.enabled).toBe(false);
  });

  it('clears cached key and pauses scheduling on needs-reauth, and backs off on transient errors', async () => {
    vi.useFakeTimers();
    const dir = makeTmpDir();
    const vault = createTestVault(dir);
    const powerMonitor = createFakePowerMonitor();
    const aesKey = deriveMacChromiumCookieKey('reauth-mgr-pass');

    const syncFn = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 'error' as const,
        updatedCount: 0,
        error: 'SQLITE_BUSY',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 'needs-reauth' as const,
        updatedCount: 0,
        error: 'Key rotated',
      });

    const manager = new CookieSyncManager({
      aiSession: {} as Session,
      vault,
      getSyncConfig: () => ({ enabled: true, browser: 'chrome', profileName: 'Default' }),
      intervalMs: 10_000,
      syncFn,
      powerMonitorLike: powerMonitor,
    });

    manager.saveCachedKey('chrome', aesKey);
    manager.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(syncFn).toHaveBeenCalledTimes(1);
    expect(manager.getStatus().lastResult).toBe('error');

    // First error backs off to 2x interval (20s), not 10s
    await vi.advanceTimersByTimeAsync(10_000);
    expect(syncFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(syncFn).toHaveBeenCalledTimes(2);

    // Second response was needs-reauth: key deleted from vault and timer stopped
    expect(manager.getStatus().lastResult).toBe('needs-reauth');
    expect(manager.getStatus().hasCachedKey).toBe(false);
    expect(vault.has('cookie-sync:mac-aes-key:chrome')).toBe(false);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(syncFn).toHaveBeenCalledTimes(2);

    manager.clearCachedKeys();
    expect(powerMonitor.listenerCount()).toBe(0);
    manager.dispose();
  });

  it('keeps cached key and resumes syncing after browser recovers from signed-out state', async () => {
    vi.useFakeTimers();
    const dir = makeTmpDir();
    const vault = createTestVault(dir);
    const powerMonitor = createFakePowerMonitor();
    const aesKey = deriveMacChromiumCookieKey('signed-out-mgr-pass');
    const logInfo = vi.fn();
    const logWarn = vi.fn();

    const syncFn = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 'signed-out' as const,
        updatedCount: 0,
        profileName: 'Default',
        dbMtimeMs: 1_700_000_000_100,
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 'synced' as const,
        updatedCount: 18,
        sessionRotated: true,
        profileName: 'Default',
        dbMtimeMs: 1_700_000_000_200,
      });

    const manager = new CookieSyncManager({
      aiSession: {} as Session,
      vault,
      logManager: { info: logInfo, warn: logWarn } as never,
      getSyncConfig: () => ({ enabled: true, browser: 'chrome', profileName: 'Default' }),
      intervalMs: 10_000,
      syncFn,
      powerMonitorLike: powerMonitor,
    });

    manager.saveCachedKey('chrome', aesKey);
    manager.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(manager.getStatus().lastResult).toBe('signed-out');
    expect(manager.getStatus().hasCachedKey).toBe(true);
    expect(logWarn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(manager.getStatus().lastResult).toBe('synced');
    expect(manager.getStatus().lastUpdatedCount).toBe(18);
    expect(logInfo).toHaveBeenCalledWith(
      'studio-main',
      expect.stringContaining('Google session refreshed in browser; synced 18 paired Google cookie(s).'),
    );

    manager.dispose();
  });
});

describe('clearWorkspaceWebCache', () => {
  it('clears HTTP disk cache and code caches across sessions without touching cookies or storage', async () => {
    const removeCookieSpy = vi.fn();
    const clearStorageSpy = vi.fn();
    const s1 = {
      getCacheSize: vi.fn(async () => 400 * 1024 * 1024),
      clearCache: vi.fn(async () => {}),
      clearCodeCaches: vi.fn(async () => {}),
      clearStorageData: clearStorageSpy,
      cookies: { remove: removeCookieSpy },
    };
    const s2 = {
      getCacheSize: vi.fn(async () => 2 * 1024 * 1024),
      clearCache: vi.fn(async () => {}),
      clearCodeCaches: vi.fn(async () => {}),
      clearStorageData: clearStorageSpy,
      cookies: { remove: removeCookieSpy },
    };

    const res = await clearWorkspaceWebCache([s1 as unknown as Session, s2 as unknown as Session]);

    expect(res.ok).toBe(true);
    expect(res.clearedBytes).toBe(402 * 1024 * 1024);
    expect(s1.clearCache).toHaveBeenCalledTimes(1);
    expect(s1.clearCodeCaches).toHaveBeenCalledWith({});
    expect(s2.clearCache).toHaveBeenCalledTimes(1);
    expect(s2.clearCodeCaches).toHaveBeenCalledWith({});
    expect(removeCookieSpy).not.toHaveBeenCalled();
    expect(clearStorageSpy).not.toHaveBeenCalled();
  });
});

describe('macOS 27.3 permission guidance & structured cookie import errors', () => {
  it('builds modern PrivacySecurity extension URLs for macOS 27.3 and legacy URLs for macOS 12', () => {
    expect(buildMacPrivacySettingsUrl('files-and-folders', '27.3')).toBe(
      'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_FilesAndFolders',
    );
    expect(buildMacPrivacySettingsUrl('full-disk-access', '27.3')).toBe(
      'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles',
    );
    expect(buildMacPrivacySettingsUrl('files-and-folders')).toBe(
      'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_FilesAndFolders',
    );
    expect(buildMacPrivacySettingsUrl('files-and-folders', '12.7.6')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
    );
    expect(buildMacPrivacySettingsUrl('full-disk-access', '12.7.6')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
    );
  });

  it('distinguishes EPERM/EACCES from ENOENT', () => {
    expect(isPermissionDeniedError(Object.assign(new Error('denied'), { code: 'EPERM' }))).toBe(true);
    expect(isPermissionDeniedError(Object.assign(new Error('denied'), { code: 'EACCES' }))).toBe(true);
    expect(isPermissionDeniedError(new Error('EPERM: operation not permitted, open Cookies'))).toBe(true);
    expect(isPermissionDeniedError(Object.assign(new Error('missing'), { code: 'ENOENT' }))).toBe(false);
  });

  it('returns DB_NOT_FOUND when the browser data directory has no Cookies database', async () => {
    const emptyBase = makeTmpDir();
    const fakeSession = { cookies: { set: vi.fn() } } as unknown as Session;

    const res = await importSystemBrowserCookies(fakeSession, 'chrome', undefined, {
      baseDirOverride: emptyBase,
      platformOverride: 'darwin',
    });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('DB_NOT_FOUND');
    expect(res.browserDataDir).toBe(emptyBase);
  });

  it('returns MAC_APP_DATA_DENIED when Chrome data directory triggers EACCES/EPERM instead of misreporting DB_NOT_FOUND', async () => {
    const baseDir = makeTmpDir();
    const fakeSession = { cookies: { set: vi.fn() } } as unknown as Session;
    const permError = Object.assign(new Error(`EPERM: operation not permitted, scandir '${baseDir}'`), {
      code: 'EPERM',
    });

    const origReadFileSync = fs.readFileSync;
    const origReaddirSync = fs.readdirSync;
    const origStatSync = fs.statSync;
    const readFileSpy = vi.spyOn(fs, 'readFileSync').mockImplementation((p, ...rest) => {
      if (String(p).startsWith(baseDir)) throw permError;
      return (origReadFileSync as (...args: unknown[]) => unknown)(p, ...rest) as ReturnType<typeof fs.readFileSync>;
    });
    const readdirSpy = vi.spyOn(fs, 'readdirSync').mockImplementation((p, ...rest) => {
      if (String(p).startsWith(baseDir)) throw permError;
      return (origReaddirSync as (...args: unknown[]) => unknown)(p, ...rest) as ReturnType<typeof fs.readdirSync>;
    });
    const statSpy = vi.spyOn(fs, 'statSync').mockImplementation((p, ...rest) => {
      if (String(p).startsWith(baseDir)) throw permError;
      return (origStatSync as (...args: unknown[]) => unknown)(p, ...rest) as ReturnType<typeof fs.statSync>;
    });

    try {
      const res = await importSystemBrowserCookies(fakeSession, 'chrome', undefined, {
        baseDirOverride: baseDir,
        platformOverride: 'darwin',
      });

      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe('MAC_APP_DATA_DENIED');
      expect(res.browserDataDir).toBe(baseDir);
    } finally {
      readFileSpy.mockRestore();
      readdirSpy.mockRestore();
      statSpy.mockRestore();
    }
  });

  it('returns MAC_KEYCHAIN_DENIED when macOS Keychain lookup for Chrome Safe Storage is denied', async () => {
    const baseDir = makeTmpDir();
    const profDir = path.join(baseDir, 'Default');
    fs.mkdirSync(profDir, { recursive: true });
    const dbPath = path.join(profDir, 'Cookies');
    const db = new DatabaseSync(dbPath);
    const futureExpires = (BigInt(Math.floor(Date.now() / 1000) + 86400 * 30) + 11_644_473_600n) * 1_000_000n;
    try {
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
      const encrypted = encryptMacV10Cookie('secret', '.google.com', 'VAL', true);
      db.prepare(
        'INSERT INTO cookies (host_key, name, value, encrypted_value, path, is_secure, is_httponly, expires_utc, samesite) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).run('.google.com', '__Secure-1PSID', '', encrypted, '/', 1, 1, futureExpires, 1);
    } finally {
      db.close();
    }

    const fakeSession = { cookies: { set: vi.fn() } } as unknown as Session;
    const res = await importSystemBrowserCookies(fakeSession, 'chrome', undefined, {
      baseDirOverride: baseDir,
      platformOverride: 'darwin',
      macKeychainLookupOverride: async () => ({
        ok: false,
        error: 'User interaction is not allowed.',
      }),
    });

    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('MAC_KEYCHAIN_DENIED');
    expect(res.browserDataDir).toBe(baseDir);
  });
});
