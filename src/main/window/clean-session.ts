// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shell, type CookiesSetDetails, type Session, type WebContents } from 'electron';
import {
  isAuthPageUrl,
  isDedicatedAuthHost,
  isLoginBlockedPage,
  type BrowserCookieImportErrorCode,
  type ImportBrowserCookiesResultDto,
  type MacPrivacySettingsPane,
} from '@shared';
import type { LogManager } from '../storage/log-manager';

export { isAuthPageUrl, isDedicatedAuthHost, isLoginBlockedPage };

const AUTH_COOKIE_CLEAR_DOMAINS = [
  'accounts.google.com',
  'google.com',
  'accounts.youtube.com',
  'auth.openai.com',
  'auth0.openai.com',
  'auth0.com',
  'auth.meta.com',
  'accountscenter.meta.com',
  'login.microsoftonline.com',
  'login.microsoft.com',
  'login.live.com',
  'appleid.apple.com',
  'challenges.cloudflare.com',
];

const AI_COOKIE_DOMAIN_PATTERNS = [
  'google.com',
  'googleusercontent.com',
  'googleapis.com',
  'openai.com',
  'chatgpt.com',
  'claude.ai',
  'anthropic.com',
  'deepseek.com',
  'grok.com',
  'x.ai',
  'x.com',
  'perplexity.ai',
  'github.com',
  'qwen.ai',
  'moonshot.cn',
  'kimi.com',
  'z.ai',
  'mistral.ai',
  'openrouter.ai',
  't3.chat',
  'muse.ai',
  'meta.com',
  'cloud.microsoft',
  'microsoft.com',
  'live.com',
  'microsoftonline.com',
  'office.com',
];

export function buildCleanChromeUserAgent(
  chromeVersion = process.versions.chrome || '134.0.6998.88',
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'darwin') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
  }
  if (platform === 'win32') {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
  }
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
}

export function buildCleanSecChUaHeaders(
  chromeVersion = process.versions.chrome || '134.0.6998.88',
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const major = chromeVersion.split('.')[0] || '134';
  const chPlatform = platform === 'darwin' ? '"macOS"' : platform === 'win32' ? '"Windows"' : '"Linux"';
  // Keep Client Hints brands strictly aligned with Chromium's native navigator.userAgentData
  // (Not:A-Brand + Chromium). Fabricating "Google Chrome" in HTTP headers while JS
  // navigator.userAgentData only exposes Chromium creates a header/JS mismatch.
  return {
    'Sec-CH-UA': `"Not:A-Brand";v="24", "Chromium";v="${major}"`,
    'Sec-CH-UA-Full-Version-List': `"Not:A-Brand";v="24.0.0.0", "Chromium";v="${chromeVersion}"`,
    'Sec-CH-UA-Mobile': '?0',
    'Sec-CH-UA-Platform': chPlatform,
  };
}

export function isOAuthPopupUrl(rawUrl: string): boolean {
  return isAuthPageUrl(rawUrl);
}

/**
 * Configures the dedicated `persist:ai-workspace` session with a clean desktop Chromium/Chrome
 * User-Agent while preserving strict HTTP <-> JS Client Hints consistency.
 */
export function configureAiWorkspaceSession(ses: Session, logManager?: LogManager): string {
  const cleanUa = buildCleanChromeUserAgent();
  const chHeaders = buildCleanSecChUaHeaders();

  ses.setUserAgent(cleanUa);

  ses.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*', 'https://*/*'] },
    (details, callback) => {
      const headers = { ...details.requestHeaders };
      headers['User-Agent'] = cleanUa;

      // Only normalize Sec-CH-UA headers if they leak Electron or app branding so we
      // never introduce a mismatch between HTTP Client Hints and JS navigator.userAgentData.
      for (const key of Object.keys(headers)) {
        const lower = key.toLowerCase();
        const rawVal = headers[key] ?? '';
        const leaksAppBrand = /electron|supercodex/i.test(rawVal);
        if (lower === 'sec-ch-ua' && leaksAppBrand) {
          headers[key] = chHeaders['Sec-CH-UA'];
        } else if (lower === 'sec-ch-ua-full-version-list' && leaksAppBrand) {
          headers[key] = chHeaders['Sec-CH-UA-Full-Version-List'];
        } else if (lower === 'sec-ch-ua-platform' && leaksAppBrand) {
          headers[key] = chHeaders['Sec-CH-UA-Platform'];
        } else if (lower === 'sec-ch-ua-mobile' && leaksAppBrand) {
          headers[key] = chHeaders['Sec-CH-UA-Mobile'];
        }
      }

      callback({ requestHeaders: headers });
    },
  );

  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed = new Set([
      'clipboard-read',
      'clipboard-sanitized-write',
      'media',
      'fullscreen',
      'pointerLock',
      'notifications',
    ]);
    callback(allowed.has(permission));
  });

  logManager?.info('studio-main', `Configured persist:ai-workspace session with clean Chrome UA (${process.versions.chrome})`);
  return cleanUa;
}

/**
 * Configures the physically isolated `persist:preview-sandbox` session used solely by
 * local preview tabs and `browser_*` tools. Denies sensitive OS/privacy permissions.
 */
export function configurePreviewSandboxSession(ses: Session, logManager?: LogManager): void {
  ses.setUserAgent(buildCleanChromeUserAgent());
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed = new Set(['fullscreen', 'clipboard-sanitized-write']);
    callback(allowed.has(permission));
  });
  logManager?.info('studio-main', 'Configured isolated persist:preview-sandbox session');
}

export type ChatWindowOpenAction =
  | { type: 'navigate-current'; url: string }
  | { type: 'allow-oauth-popup'; url: string }
  | { type: 'open-external'; url: string }
  | { type: 'deny' };

export interface ChatWindowOpenDetails {
  url: string;
  disposition?: string;
  features?: string;
  referrerUrl?: string;
}

const IN_TAB_ACCOUNT_ACTION_RE =
  /\/(AccountChooser|AddSession|ServiceLogin|InteractiveLogin|SignOutOptions|Logout|SignOut|SwitchAccount|SelectAccount|SessionChooser|CheckCookie)\b/i;

function isExplicitPopupWindow(disposition?: string, features?: string): boolean {
  const normalizedFeatures = (features || '').toLowerCase();
  if (/\b(width|height|left|top|popup)\b/.test(normalizedFeatures)) {
    return true;
  }
  return disposition === 'new-window';
}

function parseHttpUrl(rawUrl: string | undefined): URL | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function isGoogleAccountSwitchTarget(target: URL, current: URL | null, referrer: URL | null): boolean {
  const targetHost = target.hostname.toLowerCase();
  const isGoogleAuthHost =
    targetHost === 'accounts.google.com' ||
    targetHost === 'accounts.youtube.com' ||
    ((targetHost === 'google.com' || targetHost.endsWith('.google.com')) &&
      target.pathname.toLowerCase().startsWith('/accounts/'));

  if (!isGoogleAuthHost) return false;
  // Cross-site OAuth flows (/o/oauth2/) need an independent popup so window.opener stays intact
  if (target.pathname.toLowerCase().includes('/o/oauth2')) return false;

  if (IN_TAB_ACCOUNT_ACTION_RE.test(target.pathname)) return true;

  if (referrer && /(^|\.)ogs\.google\.com$/i.test(referrer.hostname)) {
    return true;
  }

  if (current) {
    const currentHost = current.hostname.toLowerCase();
    if (currentHost === 'google.com' || currentHost.endsWith('.google.com')) {
      return true;
    }
    const continueParam = target.searchParams.get('continue');
    const continueUrl = parseHttpUrl(continueParam ?? undefined);
    if (continueUrl && continueUrl.hostname.toLowerCase() === currentHost) {
      return true;
    }
  }

  return false;
}

/**
 * Decides how a `window.open` / `target="_blank"` request from an AI chat tab should be routed:
 * - Same-host links (e.g. Gemini/AI Studio `/u/1/` account switch, `?authuser=1`, same-site nav)
 *   and non-popup Google account switcher actions navigate directly inside the current tab.
 * - Cross-site OAuth / SSO popups open in a controlled child window sharing `persist:ai-workspace`.
 * - External third-party `http(s)` links open in the OS default browser.
 * - Dangerous protocols (`file:`, `javascript:`, etc.) are denied.
 */
export function resolveChatWindowOpenAction(
  details: ChatWindowOpenDetails,
  currentTabUrl?: string,
): ChatWindowOpenAction {
  const target = parseHttpUrl(details.url);
  if (!target) {
    return { type: 'deny' };
  }

  const current = parseHttpUrl(currentTabUrl);
  const referrer = parseHttpUrl(details.referrerUrl);
  const explicitPopup = isExplicitPopupWindow(details.disposition, details.features);
  const targetHost = target.hostname.toLowerCase();
  const currentHost = current?.hostname.toLowerCase() ?? '';

  // 1. Same-host links (such as Google Gemini/AI Studio account switch `/u/1/`, `?authuser=1`,
  //    or same-site workspace switching) stay in the current tab instead of jumping to external browser.
  if (currentHost && targetHost === currentHost) {
    if (explicitPopup && isAuthPageUrl(target.toString())) {
      return { type: 'allow-oauth-popup', url: target.toString() };
    }
    return { type: 'navigate-current', url: target.toString() };
  }

  // 2. Google account switcher / AddSession / ServiceLogin / Logout links opened via target="_blank"
  //    (e.g. from the OneGoogleBar iframe) should navigate inside the current tab so the user
  //    returns smoothly to the active AI tab after switching or signing in.
  if (!explicitPopup && isGoogleAccountSwitchTarget(target, current, referrer)) {
    return { type: 'navigate-current', url: target.toString() };
  }

  // 3. Cross-site OAuth / SSO popups (e.g. "Continue with Google/GitHub" on ChatGPT/Claude)
  if (isOAuthPopupUrl(target.toString())) {
    return { type: 'allow-oauth-popup', url: target.toString() };
  }

  // 4. Genuine third-party external links open in the OS default browser
  return { type: 'open-external', url: target.toString() };
}

/**
 * Attaches an account-switch & OAuth-aware window-open handler to an AI chat WebContents:
 * - Same-host links & Google account switches navigate inside the current tab.
 * - OAuth / SSO popups open in a controlled child window sharing `persist:ai-workspace` & clean UA.
 * - Normal external http(s) links open in the OS default browser.
 * - Dangerous protocols (`file:`, `javascript:`, etc.) are denied.
 */
export function attachOAuthWindowHandler(
  webContents: WebContents,
  aiSession: Session,
  cleanUa: string,
  onOAuthWindowClosed?: () => void,
  onOAuthLoginBlocked?: () => void,
): void {
  webContents.setWindowOpenHandler(({ url, disposition, features, referrer }) => {
    const currentUrl = webContents.isDestroyed() ? '' : webContents.getURL();
    const action = resolveChatWindowOpenAction(
      {
        url,
        disposition,
        features,
        referrerUrl: referrer?.url,
      },
      currentUrl,
    );

    if (action.type === 'navigate-current') {
      queueMicrotask(() => {
        if (!webContents.isDestroyed()) {
          void webContents.loadURL(action.url).catch(() => {});
        }
      });
      return { action: 'deny' };
    }

    if (action.type === 'allow-oauth-popup') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 560,
          height: 720,
          autoHideMenuBar: true,
          title: 'Sign In - SuperCodex Studio',
          webPreferences: {
            session: aiSession,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
          },
        },
      };
    }

    if (action.type === 'open-external') {
      void shell.openExternal(action.url);
    }

    return { action: 'deny' };
  });

  webContents.on('did-create-window', childWindow => {
    childWindow.webContents.setUserAgent(cleanUa);
    const checkBlocked = () => {
      if (childWindow.isDestroyed() || childWindow.webContents.isDestroyed()) return;
      const currentUrl = childWindow.webContents.getURL();
      const currentTitle = childWindow.webContents.getTitle();
      if (isLoginBlockedPage(currentUrl, currentTitle)) {
        onOAuthLoginBlocked?.();
      }
    };
    childWindow.webContents.on('did-navigate', checkBlocked);
    childWindow.webContents.on('page-title-updated', checkBlocked);
    childWindow.on('closed', () => {
      onOAuthWindowClosed?.();
    });
  });
}

export function getBrowserBaseDir(
  browser: 'chrome' | 'edge',
  platform: NodeJS.Platform = process.platform,
): string {
  const home = os.homedir();
  if (platform === 'darwin') {
    return browser === 'chrome'
      ? path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')
      : path.join(home, 'Library', 'Application Support', 'Microsoft Edge');
  }
  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return browser === 'chrome'
      ? path.join(localAppData, 'Google', 'Chrome', 'User Data')
      : path.join(localAppData, 'Microsoft', 'Edge', 'User Data');
  }
  return browser === 'chrome'
    ? path.join(home, '.config', 'google-chrome')
    : path.join(home, '.config', 'microsoft-edge');
}

/**
 * Builds the System Settings deep-link URL for macOS Privacy & Security panes.
 * Uses the modern Settings extension scheme on macOS 13+ (including macOS 27.3),
 * with legacy fallback for macOS 12 and earlier.
 */
export function buildMacPrivacySettingsUrl(pane: MacPrivacySettingsPane, osVersion?: string): string {
  const anchor = pane === 'full-disk-access' ? 'Privacy_AllFiles' : 'Privacy_FilesAndFolders';
  const majorMatch = typeof osVersion === 'string' ? osVersion.trim().match(/^(\d+)/) : null;
  const major = majorMatch ? Number(majorMatch[1]) : Number.NaN;
  const useLegacyScheme = Number.isFinite(major) && major > 0 && major < 13;
  const bundleId = useLegacyScheme
    ? 'com.apple.preference.security'
    : 'com.apple.settings.PrivacySecurity.extension';
  return `x-apple.systempreferences:${bundleId}?${anchor}`;
}

export function isPermissionDeniedError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object') {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(?:EPERM|EACCES)\b|operation not permitted|permission denied/i.test(msg);
}

function resolveProfileOrder(baseDir: string): { profiles: string[]; permissionDeniedError: string | null } {
  const ordered: string[] = [];
  let permissionDeniedError: string | null = null;
  const recordPermissionError = (err: unknown) => {
    if (!permissionDeniedError && isPermissionDeniedError(err)) {
      permissionDeniedError = err instanceof Error ? err.message : String(err);
    }
  };
  const pushUnique = (name: string | undefined | null) => {
    if (!name || typeof name !== 'string') return;
    const trimmed = name.trim();
    if (!trimmed || trimmed.includes('/') || trimmed.includes('\\') || trimmed === '.' || trimmed === '..') return;
    if (!ordered.includes(trimmed)) ordered.push(trimmed);
  };

  try {
    const localStatePath = path.join(baseDir, 'Local State');
    const raw = fs.readFileSync(localStatePath, 'utf8');
    const parsed = JSON.parse(raw) as {
      profile?: {
        last_used?: string;
        last_active_profiles?: string[];
      };
    };
    pushUnique(parsed.profile?.last_used);
    if (Array.isArray(parsed.profile?.last_active_profiles)) {
      for (const prof of parsed.profile.last_active_profiles) {
        pushUnique(prof);
      }
    }
  } catch (err) {
    recordPermissionError(err);
  }

  pushUnique('Default');
  pushUnique('Profile 1');
  pushUnique('Profile 2');
  pushUnique('Profile 3');

  try {
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
      if (entry.isDirectory() && /^Profile \d+$/i.test(entry.name)) {
        pushUnique(entry.name);
      }
    }
  } catch (err) {
    recordPermissionError(err);
  }

  return { profiles: ordered, permissionDeniedError };
}

function inspectBrowserCookieDbs(
  browser: 'chrome' | 'edge',
  baseDirOverride?: string,
  platform: NodeJS.Platform = process.platform,
): {
  baseDir: string;
  located: Array<{ dbPath: string; profileName: string }>;
  permissionDeniedError: string | null;
} {
  const baseDir = baseDirOverride || getBrowserBaseDir(browser, platform);
  const { profiles, permissionDeniedError: orderPermErr } = resolveProfileOrder(baseDir);
  let permissionDeniedError = orderPermErr;
  const located: Array<{ dbPath: string; profileName: string }> = [];

  for (const profileName of profiles) {
    const candidates =
      platform === 'win32'
        ? [path.join(baseDir, profileName, 'Network', 'Cookies'), path.join(baseDir, profileName, 'Cookies')]
        : [path.join(baseDir, profileName, 'Cookies'), path.join(baseDir, profileName, 'Network', 'Cookies')];

    for (const candidate of candidates) {
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile() && stat.size > 0) {
          located.push({ dbPath: candidate, profileName });
          break;
        }
      } catch (err) {
        if (!permissionDeniedError && isPermissionDeniedError(err)) {
          permissionDeniedError = err instanceof Error ? err.message : String(err);
        }
      }
    }
  }

  return { baseDir, located, permissionDeniedError };
}

export function locateBrowserCookieDbs(
  browser: 'chrome' | 'edge',
  baseDirOverride?: string,
): Array<{ dbPath: string; profileName: string }> {
  return inspectBrowserCookieDbs(browser, baseDirOverride).located;
}

export function locateBrowserCookieDb(
  browser: 'chrome' | 'edge',
  baseDirOverride?: string,
): { dbPath: string; profileName: string } | null {
  return locateBrowserCookieDbs(browser, baseDirOverride)[0] ?? null;
}

/**
 * Converts a Chromium `expires_utc` (microseconds since 1601-01-01 UTC) to Unix epoch seconds
 * using BigInt arithmetic so timestamps past `Number.MAX_SAFE_INTEGER` (2026+) never throw.
 */
export function chromiumExpiresUtcToUnixSeconds(
  expiresUtc: bigint | number | null | undefined,
): number | undefined {
  if (expiresUtc == null) return undefined;
  const raw = typeof expiresUtc === 'bigint' ? expiresUtc : BigInt(Math.trunc(expiresUtc));
  if (raw <= 0n) return undefined;
  const unixSec = raw / 1_000_000n - 11_644_473_600n;
  if (unixSec <= 0n) return undefined;
  // Cap far-future sentinel timestamps (e.g. year 9999) to year 2200 for Electron cookies.set()
  const maxSafeUnixSec = 7_258_118_400n;
  return Number(unixSec > maxSafeUnixSec ? maxSafeUnixSec : unixSec);
}

/**
 * Derives the AES-128-CBC key used by macOS Chromium (`v10` prefix) from the Keychain
 * Safe Storage password (`PBKDF2-HMAC-SHA1`, salt `"saltysalt"`, 1003 iterations, 16 bytes).
 */
export function deriveMacChromiumCookieKey(safeStoragePassword: string): Buffer {
  return crypto.pbkdf2Sync(safeStoragePassword, 'saltysalt', 1003, 16, 'sha1');
}

/**
 * Decrypts a single macOS Chromium `v10`/`v11` AES-128-CBC cookie blob.
 * Automatically strips the 32-byte `SHA256(host_key)` domain hash prefix introduced in Chromium 130+ (DB v24).
 */
export function decryptMacChromiumCookieValue(
  encryptedValue: Uint8Array | Buffer,
  key: Buffer,
  hostKey: string,
  dbMetaVersion?: number,
): string | null {
  const buf = Buffer.isBuffer(encryptedValue) ? encryptedValue : Buffer.from(encryptedValue);
  if (buf.length < 3 + 16) return null;

  const prefix = buf.subarray(0, 3).toString('ascii');
  if (prefix !== 'v10' && prefix !== 'v11') return null;

  const ciphertext = buf.subarray(3);
  if (ciphertext.length === 0 || ciphertext.length % 16 !== 0) return null;

  try {
    const iv = Buffer.alloc(16, 0x20); // 16 ASCII spaces
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

    let payload = plain;
    const isDbV24Plus = dbMetaVersion !== undefined && dbMetaVersion >= 24;
    if (plain.length >= 32) {
      const prefixBytes = plain.subarray(0, 32);
      const exactDigest = crypto.createHash('sha256').update(hostKey, 'utf8').digest();
      const lowerDigest = crypto.createHash('sha256').update(hostKey.toLowerCase(), 'utf8').digest();
      const strippedDigest = crypto
        .createHash('sha256')
        .update(hostKey.toLowerCase().replace(/^\./, ''), 'utf8')
        .digest();

      if (prefixBytes.equals(exactDigest) || prefixBytes.equals(lowerDigest) || prefixBytes.equals(strippedDigest)) {
        payload = plain.subarray(32);
      } else if (isDbV24Plus) {
        // DB v24+ prepends a 32-byte SHA256(host_key) domain hash; reject mismatch to avoid corrupted bytes
        return null;
      }
    } else if (isDbV24Plus) {
      return null;
    }

    const decoded = payload.toString('utf8');
    // Guard against wrong key producing control-byte garbage (cookies cannot contain NUL/CR/LF/CTL)
    for (let i = 0; i < decoded.length; i += 1) {
      const code = decoded.charCodeAt(i);
      if (code < 0x20 && code !== 0x09) {
        return null;
      }
    }
    return decoded;
  } catch {
    return null;
  }
}

function readMacKeychainSafeStoragePassword(
  browser: 'chrome' | 'edge',
): Promise<{ ok: true; password: string } | { ok: false; error: string }> {
  const service = browser === 'chrome' ? 'Chrome Safe Storage' : 'Microsoft Edge Safe Storage';

  return new Promise(resolve => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-w', '-s', service],
      { timeout: 60_000, maxBuffer: 64 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || err.message || '').trim();
          resolve({
            ok: false,
            error: detail || `Keychain denied access to "${service}".`,
          });
          return;
        }
        const password = String(stdout || '').replace(/[\r\n]+$/, '');
        if (!password) {
          resolve({
            ok: false,
            error: `Empty password returned from macOS Keychain for "${service}".`,
          });
          return;
        }
        resolve({ ok: true, password });
      },
    );
  });
}

function mapChromiumSameSite(
  raw: bigint | number | null | undefined,
  secure: boolean,
): CookiesSetDetails['sameSite'] {
  const val = raw == null ? -1 : Number(raw);
  if (val === 0) return secure ? 'no_restriction' : 'unspecified';
  if (val === 1) return 'lax';
  if (val === 2) return 'strict';
  return 'unspecified';
}

export interface ImportCookiesOptions {
  /** Optional override for tests: browser User Data root directory. */
  baseDirOverride?: string;
  /** Optional override for tests: bypasses `/usr/bin/security` and supplies a Safe Storage password directly. */
  macSafeStoragePasswordOverride?: string;
  /** Optional override for tests: simulates macOS Keychain lookup result without invoking `/usr/bin/security`. */
  macKeychainLookupOverride?: (
    browser: 'chrome' | 'edge',
  ) => Promise<{ ok: true; password: string } | { ok: false; error: string }>;
  /** Optional override for tests: simulates host platform (defaults to `process.platform`). */
  platformOverride?: NodeJS.Platform;
  /** Optional callback receiving the derived macOS AES key and matched profile after successful decryption. */
  onDerivedMacAesKey?: (key: Buffer, profileName: string) => void;
}

export type ImportCookiesResult = ImportBrowserCookiesResultDto;

interface RawCookieRow {
  host_key: string;
  name: string;
  value: string;
  encrypted_value: Uint8Array | null;
  path: string;
  is_secure: bigint | number;
  is_httponly: bigint | number;
  expires_utc: bigint | number;
  samesite: bigint | number;
}

/**
 * Google cookies protected by Chrome/Edge Device Bound Session Credentials (DBSC)
 * that rotate periodically in the background (`sidts_session` & `gapsts_session`).
 */
export const GOOGLE_ROTATING_COOKIE_SPECS = [
  { hostKey: '.google.com', name: '__Secure-1PSIDTS' },
  { hostKey: '.google.com', name: '__Secure-3PSIDTS' },
  { hostKey: '.google.com', name: '__Secure-1PSIDRTS' },
  { hostKey: '.google.com', name: '__Secure-3PSIDRTS' },
  { hostKey: 'accounts.google.com', name: '__Host-GAPSTS' },
] as const;

/**
 * Paired core Google authentication cookies synced together with DBSC rotating cookies
 * whenever Chrome/Edge re-issues `__Secure-1PSID` (e.g. multi-account switching,
 * `AddSession`, or `SetSID` session refresh) so Studio never gets stranded on an
 * orphaned PSID that can no longer be renewed.
 */
export const GOOGLE_SESSION_COOKIE_SPECS = [
  { hostKey: '.google.com', name: 'SID' },
  { hostKey: '.google.com', name: 'HSID' },
  { hostKey: '.google.com', name: 'SSID' },
  { hostKey: '.google.com', name: 'APISID' },
  { hostKey: '.google.com', name: 'SAPISID' },
  { hostKey: '.google.com', name: '__Secure-1PSID' },
  { hostKey: '.google.com', name: '__Secure-3PSID' },
  { hostKey: '.google.com', name: '__Secure-1PAPISID' },
  { hostKey: '.google.com', name: '__Secure-3PAPISID' },
  { hostKey: '.google.com', name: 'SIDCC' },
  { hostKey: '.google.com', name: '__Secure-1PSIDCC' },
  { hostKey: '.google.com', name: '__Secure-3PSIDCC' },
  { hostKey: 'accounts.google.com', name: 'LSID' },
  { hostKey: 'accounts.google.com', name: '__Host-1PLSID' },
  { hostKey: 'accounts.google.com', name: '__Host-3PLSID' },
  { hostKey: 'accounts.google.com', name: '__Host-GAPS' },
  { hostKey: 'accounts.google.com', name: 'ACCOUNT_CHOOSER' },
] as const;

const GOOGLE_ALL_SYNC_COOKIE_SPECS = [
  ...GOOGLE_SESSION_COOKIE_SPECS,
  ...GOOGLE_ROTATING_COOKIE_SPECS,
] as const;

const GOOGLE_SESSION_ANCHOR_HOST = '.google.com';
const GOOGLE_SESSION_ANCHOR_NAME = '__Secure-1PSID';

export function getBrowserCookieDbMtimeMs(dbPath: string): number {
  let maxMtime = 0;
  for (const targetPath of [dbPath, `${dbPath}-wal`]) {
    try {
      const stat = fs.statSync(targetPath);
      if (stat.mtimeMs > maxMtime) {
        maxMtime = stat.mtimeMs;
      }
    } catch {
      // File or WAL sidecar may not exist
    }
  }
  return maxMtime;
}

async function readCookieRowsFromSqlite(
  dbPath: string,
  querySql: string,
): Promise<{ dbMetaVersion?: number; rows: RawCookieRow[] }> {
  const { DatabaseSync } = await import('node:sqlite');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'supercodex-cookie-scan-'));
  try {
    try {
      fs.chmodSync(tmpDir, 0o700);
    } catch {
      // Ignore on platforms without POSIX chmod
    }
    const tmpCopy = path.join(tmpDir, 'Cookies');

    fs.copyFileSync(dbPath, tmpCopy);
    // Copy WAL/SHM/rollback-journal sidecars if present so recent logins/rotations are included cleanly
    for (const suffix of ['-wal', '-shm', '-journal']) {
      const sidecar = `${dbPath}${suffix}`;
      if (fs.existsSync(sidecar)) {
        try {
          fs.copyFileSync(sidecar, `${tmpCopy}${suffix}`);
        } catch {
          // Best-effort sidecar copy
        }
      }
    }

    const db = new DatabaseSync(tmpCopy);
    try {
      let dbMetaVersion: number | undefined;
      try {
        const metaRow = db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as
          | { value?: string | number | bigint }
          | undefined;
        if (metaRow?.value != null) {
          const parsedVer = Number(metaRow.value);
          if (Number.isFinite(parsedVer)) dbMetaVersion = parsedVer;
        }
      } catch {
        // Older or custom test DB without `meta` table
      }

      const stmt = db.prepare(querySql);
      // Chrome expires_utc timestamps exceed Number.MAX_SAFE_INTEGER (2^53 - 1) from 2026 onward;
      // reading integers as BigInt prevents node:sqlite overflow exceptions.
      if (typeof stmt.setReadBigInts === 'function') {
        stmt.setReadBigInts(true);
      }

      const rows = stmt.all() as unknown as RawCookieRow[];
      return { dbMetaVersion, rows };
    } finally {
      db.close();
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

function buildElectronCookieDetails(
  row: RawCookieRow,
  cookieValue: string,
  expirationDate: number | undefined,
): CookiesSetDetails {
  const host = String(row.host_key || '').trim();
  const name = String(row.name || '').trim();
  const isDomainCookie = host.startsWith('.');
  const cleanHost = host.replace(/^\./, '');
  const isHostPrefixed = name.startsWith('__Host-');
  const isSecurePrefixed = name.startsWith('__Secure-');
  const secure = Boolean(Number(row.is_secure)) || isHostPrefixed || isSecurePrefixed;
  const httpOnly = Boolean(Number(row.is_httponly));
  const cookiePath = isHostPrefixed ? '/' : row.path && row.path.startsWith('/') ? row.path : '/';
  const scheme = secure ? 'https' : 'http';

  return {
    url: `${scheme}://${cleanHost}${cookiePath}`,
    name,
    value: cookieValue,
    path: cookiePath,
    secure,
    httpOnly,
    sameSite: mapChromiumSameSite(row.samesite, secure),
    ...(isDomainCookie && !isHostPrefixed ? { domain: host } : {}),
    ...(expirationDate !== undefined ? { expirationDate } : {}),
  };
}

/**
 * User-triggered helper that copies a local Chrome/Edge Cookies SQLite database (plus WAL/SHM)
 * into a private temporary directory, filters AI platform cookies, decrypts macOS Keychain
 * `v10` entries when authorized by the user, and imports them into `persist:ai-workspace`.
 */
export async function importSystemBrowserCookies(
  ses: Session,
  browser: 'chrome' | 'edge',
  logManager?: LogManager,
  options?: ImportCookiesOptions,
): Promise<ImportCookiesResult> {
  const platform = options?.platformOverride ?? process.platform;
  const isMac = platform === 'darwin';
  const browserLabel = browser === 'chrome' ? 'Google Chrome' : 'Microsoft Edge';
  const inspected = inspectBrowserCookieDbs(browser, options?.baseDirOverride, platform);
  const locatedList = inspected.located;
  const browserDataDir = inspected.baseDir;

  if (locatedList.length === 0) {
    if (inspected.permissionDeniedError) {
      logManager?.warn(
        'studio-main',
        `Permission denied while locating ${browserLabel} cookies: ${inspected.permissionDeniedError}`,
      );
      const errorCode: BrowserCookieImportErrorCode = isMac ? 'MAC_APP_DATA_DENIED' : 'READ_ERROR';
      return {
        ok: false,
        importedCount: 0,
        errorCode,
        browserDataDir,
        message: isMac
          ? `macOS blocked access to ${browserLabel} data (${inspected.permissionDeniedError}). Allow ${browserLabel} data access in System Settings -> Privacy & Security -> Files & Folders (or choose the ${browserLabel} folder in Full Disk Access), then retry.`
          : `Unable to read ${browserLabel} Cookies database (${inspected.permissionDeniedError}).`,
      };
    }
    return {
      ok: false,
      importedCount: 0,
      errorCode: 'DB_NOT_FOUND',
      browserDataDir,
      message: `No local ${browserLabel} Cookies database found on this machine.`,
    };
  }

  let selectedProfile = locatedList[0]!.profileName;
  let dbMetaVersion: number | undefined;
  let matchedRows: RawCookieRow[] = [];
  let lastReadError: string | null = null;
  let sawPermissionError = Boolean(inspected.permissionDeniedError);

  for (const candidate of locatedList) {
    try {
      const result = await readCookieRowsFromSqlite(
        candidate.dbPath,
        'SELECT host_key, name, value, encrypted_value, path, is_secure, is_httponly, expires_utc, samesite FROM cookies',
      );
      const rows = result.rows.filter(row => {
        const host = String(row.host_key || '').toLowerCase();
        const normalizedHost = host.replace(/^\./, '');
        return AI_COOKIE_DOMAIN_PATTERNS.some(
          domain => normalizedHost === domain || normalizedHost.endsWith(`.${domain}`),
        );
      });

      if (rows.length > 0) {
        selectedProfile = candidate.profileName;
        dbMetaVersion = result.dbMetaVersion;
        matchedRows = rows;
        break;
      }
    } catch (err) {
      lastReadError = err instanceof Error ? err.message : String(err);
      if (isPermissionDeniedError(err)) {
        sawPermissionError = true;
      }
    }
  }

  if (matchedRows.length === 0) {
    if (lastReadError) {
      logManager?.warn('studio-main', `Failed to inspect ${browserLabel} cookies: ${lastReadError}`);
      const errorCode: BrowserCookieImportErrorCode =
        isMac && sawPermissionError ? 'MAC_APP_DATA_DENIED' : 'READ_ERROR';
      return {
        ok: false,
        importedCount: 0,
        errorCode,
        browserDataDir,
        message:
          errorCode === 'MAC_APP_DATA_DENIED'
            ? `macOS blocked access to ${browserLabel} Cookies database (${lastReadError}). Allow ${browserLabel} data access in System Settings -> Privacy & Security -> Files & Folders (or choose the ${browserLabel} folder in Full Disk Access), then retry.`
            : `Unable to read ${browserLabel} Cookies database (${lastReadError}). Close ${browserLabel} or grant macOS disk access, or sign in directly in the AI tab.`,
      };
    }
    return {
      ok: false,
      importedCount: 0,
      errorCode: 'NO_COOKIES',
      browserDataDir,
      message: `No matching AI platform cookies were found in ${browserLabel} (${selectedProfile}).`,
    };
  }

  try {
    const hasEncryptedRows = matchedRows.some(
      row => (!row.value || row.value.length === 0) && row.encrypted_value && row.encrypted_value.byteLength > 0,
    );

    let macAesKey: Buffer | null = null;
    let macKeychainError: string | null = null;

    if (
      hasEncryptedRows &&
      (isMac || options?.macSafeStoragePasswordOverride !== undefined || options?.macKeychainLookupOverride)
    ) {
      if (options?.macSafeStoragePasswordOverride !== undefined) {
        macAesKey = deriveMacChromiumCookieKey(options.macSafeStoragePasswordOverride);
      } else {
        const keyRes = options?.macKeychainLookupOverride
          ? await options.macKeychainLookupOverride(browser)
          : await readMacKeychainSafeStoragePassword(browser);
        if (keyRes.ok) {
          macAesKey = deriveMacChromiumCookieKey(keyRes.password);
        } else {
          macKeychainError = keyRes.error;
          logManager?.warn(
            'studio-main',
            `macOS Keychain lookup for ${browserLabel} Safe Storage did not succeed: ${keyRes.error}`,
          );
        }
      }
    }

    const nowSec = Math.floor(Date.now() / 1000);
    let importedCount = 0;
    let decryptedCount = 0;
    let encryptedSkippedCount = 0;
    let expiredSkippedCount = 0;
    let setFailedCount = 0;
    const importedDomains = new Set<string>();

    for (const row of matchedRows) {
      const host = String(row.host_key || '').trim();
      const name = String(row.name || '').trim();
      if (!host || !name) continue;

      const expirationDate = chromiumExpiresUtcToUnixSeconds(row.expires_utc);
      if (expirationDate !== undefined && expirationDate <= nowSec) {
        expiredSkippedCount += 1;
        continue;
      }

      let cookieValue: string | null = row.value && row.value.length > 0 ? String(row.value) : null;
      if (cookieValue === null && row.encrypted_value && row.encrypted_value.byteLength > 0) {
        if (macAesKey) {
          cookieValue = decryptMacChromiumCookieValue(row.encrypted_value, macAesKey, host, dbMetaVersion);
        }
        if (cookieValue === null) {
          encryptedSkippedCount += 1;
          continue;
        }
        decryptedCount += 1;
      }

      if (cookieValue === null) continue;

      const cleanHost = host.replace(/^\./, '');
      const details = buildElectronCookieDetails(row, cookieValue, expirationDate);

      try {
        await ses.cookies.set(details);
        importedCount += 1;
        importedDomains.add(cleanHost);
      } catch {
        setFailedCount += 1;
      }
    }

    if (macAesKey) {
      if (decryptedCount > 0) {
        try {
          options?.onDerivedMacAesKey?.(macAesKey, selectedProfile);
        } catch {
          // Non-fatal callback error
        }
      }
      macAesKey.fill(0);
    }

    if (importedCount > 0 && typeof ses.cookies.flushStore === 'function') {
      try {
        await ses.cookies.flushStore();
      } catch {
        // Non-fatal; Electron flushes cookie store periodically anyway
      }
    }

    logManager?.info(
      'studio-main',
      `Cookie import (${browserLabel}/${selectedProfile}, dbV=${dbMetaVersion ?? '?'}): imported=${importedCount}, encryptedSkipped=${encryptedSkippedCount}, expiredSkipped=${expiredSkippedCount}, setFailed=${setFailedCount}`,
    );

    if (importedCount > 0) {
      const domainSummary = importedDomains.size > 0 ? ` across ${importedDomains.size} host(s)` : '';
      const skippedHint =
        encryptedSkippedCount > 0
          ? ` (${encryptedSkippedCount} encrypted/unreadable cookie(s) skipped)`
          : '';
      return {
        ok: true,
        importedCount,
        profileName: selectedProfile,
        message: `Imported ${importedCount} cookie(s) from ${browserLabel} (${selectedProfile})${domainSummary}${skippedHint}. Active AI tabs have been refreshed.`,
      };
    }

    if (macKeychainError) {
      return {
        ok: false,
        importedCount: 0,
        errorCode: 'MAC_KEYCHAIN_DENIED',
        browserDataDir,
        message: `macOS Keychain authorization is required to decrypt ${browserLabel} cookies (${macKeychainError}). Enter your Mac login password and click Allow in the Keychain prompt, then retry.`,
      };
    }

    if (encryptedSkippedCount > 0) {
      return {
        ok: false,
        importedCount: 0,
        errorCode: 'DECRYPT_FAILED',
        browserDataDir,
        message: `Found ${encryptedSkippedCount} OS-encrypted AI cookie(s) in ${browserLabel} (${selectedProfile}) that could not be decrypted on this platform. Please sign in directly inside the AI tab (clean Chrome UA & OAuth popup are pre-enabled).`,
      };
    }

    if (expiredSkippedCount > 0) {
      return {
        ok: false,
        importedCount: 0,
        errorCode: 'EXPIRED',
        browserDataDir,
        message: `All matching AI cookies in ${browserLabel} (${selectedProfile}) were expired (${expiredSkippedCount}). Please sign in directly inside the AI tab.`,
      };
    }

    return {
      ok: false,
      importedCount: 0,
      errorCode: 'NO_COOKIES',
      browserDataDir,
      message: `No active AI platform cookies could be imported from ${browserLabel} (${selectedProfile}).`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logManager?.warn('studio-main', `Failed to inspect ${browserLabel} cookies: ${msg}`);
    return {
      ok: false,
      importedCount: 0,
      errorCode: isMac && isPermissionDeniedError(err) ? 'MAC_APP_DATA_DENIED' : 'READ_ERROR',
      browserDataDir,
      message: `Failed to inspect ${browserLabel} cookies: ${msg}`,
    };
  }
}

export interface SyncGoogleRotatingCookiesOptions {
  /** Preferred browser profile name (e.g. 'Default', 'Profile 1'). */
  profileName?: string;
  /** Optional override for tests: browser User Data root directory. */
  baseDirOverride?: string;
  /** Pre-derived 16-byte AES-128-CBC key cached from user-authorized import (never prompts Keychain). */
  macAesKey?: Buffer | null;
  /** Last observed Cookies/WAL mtimeMs to short-circuit unchanged DB files. */
  lastDbMtimeMs?: number;
  /** Bypass mtime short-circuit check when true. */
  force?: boolean;
}

export interface SyncGoogleRotatingCookiesResult {
  ok: boolean;
  status: 'synced' | 'unchanged' | 'signed-out' | 'needs-reauth' | 'error';
  updatedCount: number;
  /** True when the browser re-issued `__Secure-1PSID` and paired core Google session cookies were synced alongside rotating tokens. */
  sessionRotated?: boolean;
  profileName?: string;
  dbMtimeMs?: number;
  error?: string;
}

function buildGoogleSyncQuerySql(): string {
  const byHost = new Map<string, string[]>();
  for (const spec of GOOGLE_ALL_SYNC_COOKIE_SPECS) {
    const list = byHost.get(spec.hostKey) ?? [];
    list.push(`'${spec.name}'`);
    byHost.set(spec.hostKey, list);
  }
  const clauses = [...byHost.entries()].map(
    ([hostKey, names]) => `(host_key = '${hostKey}' AND name IN (${names.join(', ')}))`,
  );
  return `
  SELECT host_key, name, value, encrypted_value, path, is_secure, is_httponly, expires_utc, samesite
  FROM cookies
  WHERE ${clauses.join('\n     OR ')}
`;
}

const GOOGLE_SYNC_QUERY_SQL = buildGoogleSyncQuerySql();

/**
 * Silently syncs Google DBSC rotating cookies (`__Secure-1PSIDTS`, `__Secure-3PSIDTS`,
 * `__Secure-1PSIDRTS`, `__Secure-3PSIDRTS`, `__Host-GAPSTS`) from the authorized Chrome/Edge
 * profile into `persist:ai-workspace` without reloading tabs or triggering OS Keychain prompts.
 *
 * - Fast path (same `__Secure-1PSID`): updates only the 5 rotating DBSC cookies.
 * - Session-rotation path (browser re-issued `__Secure-1PSID`, e.g. multi-account switch /
 *   `AddSession` / `SetSID`): atomically syncs the paired core Google session cookies together
 *   with the new rotating tokens so Studio stays logged in instead of stalling until expiry.
 * - Signed-out guard: if the source browser has no active `__Secure-1PSID`, skips writes so
 *   Studio's current session is preserved.
 */
export async function syncGoogleRotatingCookies(
  ses: Session,
  browser: 'chrome' | 'edge',
  options?: SyncGoogleRotatingCookiesOptions,
): Promise<SyncGoogleRotatingCookiesResult> {
  const browserLabel = browser === 'chrome' ? 'Google Chrome' : 'Microsoft Edge';
  const locatedList = locateBrowserCookieDbs(browser, options?.baseDirOverride);
  if (locatedList.length === 0) {
    return {
      ok: false,
      status: 'error',
      updatedCount: 0,
      error: `No local ${browserLabel} Cookies database found.`,
    };
  }

  const target =
    (options?.profileName ? locatedList.find(item => item.profileName === options.profileName) : undefined) ??
    locatedList[0]!;

  const dbMtimeMs = getBrowserCookieDbMtimeMs(target.dbPath);
  if (
    !options?.force &&
    options?.lastDbMtimeMs !== undefined &&
    options.lastDbMtimeMs > 0 &&
    dbMtimeMs > 0 &&
    dbMtimeMs <= options.lastDbMtimeMs
  ) {
    return {
      ok: true,
      status: 'unchanged',
      updatedCount: 0,
      profileName: target.profileName,
      dbMtimeMs,
    };
  }

  let dbMetaVersion: number | undefined;
  let rows: RawCookieRow[];
  try {
    const read = await readCookieRowsFromSqlite(target.dbPath, GOOGLE_SYNC_QUERY_SQL);
    dbMetaVersion = read.dbMetaVersion;
    rows = read.rows;
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      updatedCount: 0,
      profileName: target.profileName,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (rows.length === 0) {
    return {
      ok: true,
      status: 'signed-out',
      updatedCount: 0,
      profileName: target.profileName,
      dbMtimeMs,
    };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const hasEncryptedRows = rows.some(
    row => (!row.value || row.value.length === 0) && row.encrypted_value && row.encrypted_value.byteLength > 0,
  );
  const macAesKey = options?.macAesKey ?? null;

  if (hasEncryptedRows && !macAesKey) {
    return {
      ok: false,
      status: 'needs-reauth',
      updatedCount: 0,
      profileName: target.profileName,
      error: `Cached decryption key is unavailable for ${browserLabel}.`,
    };
  }

  interface DecodedRow {
    row: RawCookieRow;
    host: string;
    name: string;
    path: string;
    value: string;
    expirationDate: number | undefined;
  }

  const decodedRows: DecodedRow[] = [];
  let encryptedAttempts = 0;
  let decryptedSuccess = 0;

  for (const row of rows) {
    const host = String(row.host_key || '').trim().toLowerCase();
    const name = String(row.name || '').trim();
    if (!host || !name) continue;

    const expirationDate = chromiumExpiresUtcToUnixSeconds(row.expires_utc);
    if (expirationDate !== undefined && expirationDate <= nowSec) continue;

    let cookieValue: string | null = row.value && row.value.length > 0 ? String(row.value) : null;
    if (cookieValue === null && row.encrypted_value && row.encrypted_value.byteLength > 0) {
      encryptedAttempts += 1;
      if (macAesKey) {
        cookieValue = decryptMacChromiumCookieValue(row.encrypted_value, macAesKey, row.host_key, dbMetaVersion);
      }
      if (cookieValue !== null) {
        decryptedSuccess += 1;
      }
    }

    if (cookieValue !== null) {
      const cookiePath = row.path && row.path.startsWith('/') ? row.path : '/';
      decodedRows.push({ row, host, name, path: cookiePath, value: cookieValue, expirationDate });
    }
  }

  if (encryptedAttempts > 0 && decryptedSuccess === 0) {
    return {
      ok: false,
      status: 'needs-reauth',
      updatedCount: 0,
      profileName: target.profileName,
      error: `Cached decryption key could not decrypt ${browserLabel} cookies.`,
    };
  }

  const findDecodedCookie = (hostKey: string, name: string): DecodedRow | undefined =>
    decodedRows.find(d => d.host === hostKey && d.name === name && d.path === '/') ??
    decodedRows.find(d => d.host === hostKey && d.name === name);

  // Skip when source browser has signed out of Google so we never clobber Studio's existing session
  const browserAnchor = findDecodedCookie(GOOGLE_SESSION_ANCHOR_HOST, GOOGLE_SESSION_ANCHOR_NAME);
  if (!browserAnchor) {
    return {
      ok: true,
      status: 'signed-out',
      updatedCount: 0,
      profileName: target.profileName,
      dbMtimeMs,
    };
  }

  let existingStudioCookies: Electron.Cookie[];
  try {
    existingStudioCookies = await ses.cookies.get({});
  } catch (err) {
    return {
      ok: false,
      status: 'error',
      updatedCount: 0,
      profileName: target.profileName,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const studioAnchor =
    existingStudioCookies.find(
      c =>
        (c.domain || '').toLowerCase() === GOOGLE_SESSION_ANCHOR_HOST &&
        c.name === GOOGLE_SESSION_ANCHOR_NAME &&
        (c.path || '/') === '/',
    ) ??
    existingStudioCookies.find(
      c => (c.domain || '').toLowerCase() === GOOGLE_SESSION_ANCHOR_HOST && c.name === GOOGLE_SESSION_ANCHOR_NAME,
    );

  // When Chrome/Edge re-issues __Secure-1PSID (multi-account switch, AddSession, SetSID),
  // rotating DBSC tokens are bound to the new PSID — sync the full paired Google session set.
  const sessionRotated = !studioAnchor || studioAnchor.value !== browserAnchor.value;
  const targetSpecs = sessionRotated ? GOOGLE_ALL_SYNC_COOKIE_SPECS : GOOGLE_ROTATING_COOKIE_SPECS;

  // Build lookup map for existing cookies inside Studio
  const studioCookieMap = new Map<string, Electron.Cookie>();
  for (const cookie of existingStudioCookies) {
    const dom = (cookie.domain || '').toLowerCase();
    const cookiePath = cookie.path || '/';
    studioCookieMap.set(`${dom}|${cookie.name}|${cookiePath}`, cookie);
  }

  let updatedCount = 0;
  for (const spec of targetSpecs) {
    const incoming = findDecodedCookie(spec.hostKey, spec.name);
    if (!incoming) continue;

    const details = buildElectronCookieDetails(incoming.row, incoming.value, incoming.expirationDate);
    const lookupDomain = details.domain ? details.domain.toLowerCase() : spec.hostKey;
    const lookupPath = details.path || '/';
    const current = studioCookieMap.get(`${lookupDomain}|${spec.name}|${lookupPath}`);

    const valueChanged = !current || current.value !== incoming.value;
    const expiryExtended =
      incoming.expirationDate !== undefined &&
      (current?.expirationDate === undefined || incoming.expirationDate - current.expirationDate > 30);

    if (!valueChanged && !expiryExtended) {
      continue;
    }

    try {
      await ses.cookies.set(details);
      updatedCount += 1;
    } catch {
      // Non-fatal single cookie set failure
    }
  }

  if (updatedCount > 0 && typeof ses.cookies.flushStore === 'function') {
    try {
      await ses.cookies.flushStore();
    } catch {
      // Non-fatal
    }
  }

  return {
    ok: true,
    status: updatedCount > 0 ? 'synced' : 'unchanged',
    updatedCount,
    sessionRotated: sessionRotated && updatedCount > 0,
    profileName: target.profileName,
    dbMtimeMs,
  };
}

/**
 * Clears cached authentication/rejection cookies for Google and major OAuth identity
 * providers inside `persist:ai-workspace` without wiping unrelated AI platform sessions.
 */
export async function clearAuthSessionCookies(
  ses: Session,
  logManager?: LogManager,
): Promise<{ ok: boolean; clearedCount: number; message: string }> {
  try {
    const allCookies = await ses.cookies.get({});
    let clearedCount = 0;

    for (const cookie of allCookies) {
      const normalizedDomain = (cookie.domain || '').replace(/^\./, '').toLowerCase();
      const matchesAuthDomain = AUTH_COOKIE_CLEAR_DOMAINS.some(
        domain => normalizedDomain === domain || normalizedDomain.endsWith(`.${domain}`),
      );
      if (!matchesAuthDomain) continue;

      const scheme = cookie.secure ? 'https' : 'http';
      const cookiePath = cookie.path && cookie.path.startsWith('/') ? cookie.path : '/';
      const removalUrl = `${scheme}://${normalizedDomain}${cookiePath}`;
      try {
        await ses.cookies.remove(removalUrl, cookie.name);
        clearedCount += 1;
      } catch {
        // Ignore individual removal failures
      }
    }

    if (typeof ses.clearAuthCache === 'function') {
      try {
        await ses.clearAuthCache();
      } catch {
        // Non-fatal
      }
    }

    if (clearedCount > 0 && typeof ses.cookies.flushStore === 'function') {
      try {
        await ses.cookies.flushStore();
      } catch {
        // Non-fatal
      }
    }

    logManager?.info('studio-main', `Cleared ${clearedCount} cached Google/OAuth authentication cookie(s).`);
    return {
      ok: true,
      clearedCount,
      message:
        clearedCount > 0
          ? `Cleared ${clearedCount} authentication/rejection cookie(s) and refreshed AI tabs.`
          : 'No cached authentication cookies found; AI tabs have been refreshed.',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logManager?.warn('studio-main', `Failed to clear authentication cookies: ${msg}`);
    return {
      ok: false,
      clearedCount: 0,
      message: `Failed to clear authentication cookies: ${msg}`,
    };
  }
}

function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Clears HTTP disk cache and compiled JS/WASM code caches for the provided Electron sessions
 * without touching Cookies, LocalStorage, or IndexedDB login state.
 */
export async function clearWorkspaceWebCache(
  sessions: Session[],
  logManager?: LogManager,
): Promise<{ ok: boolean; clearedBytes: number; message: string }> {
  try {
    let totalBytes = 0;
    for (const ses of sessions) {
      if (typeof ses.getCacheSize === 'function') {
        try {
          const size = await ses.getCacheSize();
          if (Number.isFinite(size) && size > 0) totalBytes += size;
        } catch {
          // Non-fatal
        }
      }
      if (typeof ses.clearCache === 'function') {
        await ses.clearCache();
      }
      if (typeof ses.clearCodeCaches === 'function') {
        await ses.clearCodeCaches({});
      }
    }

    const formatted = formatCacheBytes(totalBytes);
    logManager?.info('studio-main', `Cleared workspace web & code cache (~${formatted} HTTP cache freed; sessions preserved).`);
    return {
      ok: true,
      clearedBytes: totalBytes,
      message: `Cleared web & code cache (~${formatted} HTTP cache freed). Login sessions preserved.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logManager?.warn('studio-main', `Failed to clear workspace web cache: ${msg}`);
    return {
      ok: false,
      clearedBytes: 0,
      message: `Failed to clear web cache: ${msg}`,
    };
  }
}
