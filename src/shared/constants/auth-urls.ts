// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

const DEDICATED_AUTH_HOST_PATTERNS: readonly RegExp[] = [
  /(^|\.)accounts\.google\.com$/i,
  /(^|\.)accounts\.youtube\.com$/i,
  /(^|\.)myaccount\.google\.com$/i,
  /(^|\.)ogs\.google\.com$/i,
  /(^|\.)auth\.openai\.com$/i,
  /(^|\.)auth0\.openai\.com$/i,
  /(^|\.)auth0\.com$/i,
  /(^|\.)auth\.meta\.com$/i,
  /(^|\.)accountscenter\.meta\.com$/i,
  /(^|\.)auth\.muse\.ai$/i,
  /(^|\.)login\.microsoftonline\.com$/i,
  /(^|\.)login\.microsoft\.com$/i,
  /(^|\.)login\.live\.com$/i,
  /(^|\.)appleid\.apple\.com$/i,
  /(^|\.)idmsa\.apple\.com$/i,
  /(^|\.)challenges\.cloudflare\.com$/i,
  /(^|\.)sso\./i,
];

const SAME_ORIGIN_AUTH_PATH_HINTS: readonly RegExp[] = [
  /(^|\.)google\.com\/accounts\//i,
  /github\.com\/(login|sessions|oauth)/i,
  /claude\.ai\/(login|oauth)/i,
  /chatgpt\.com\/auth/i,
  /deepseek\.com\/.*(login|oauth)/i,
  /x\.com\/i\/flow\/login/i,
  /openrouter\.ai\/.*(auth|login)/i,
  /muse\.ai\/.*(login|auth|oauth)/i,
];

const LOGIN_BLOCKED_URL_PATTERNS: readonly RegExp[] = [
  /accounts\.google\.com\/.*signin\/rejected/i,
  /accounts\.google\.com\/v3\/signin\/rejected/i,
  /accounts\.google\.com\/.*\/error/i,
];

const LOGIN_BLOCKED_TITLE_PATTERNS: readonly RegExp[] = [
  /couldn['’]?t sign you in/i,
  /browser or app may not be secure/i,
  /无法登录/,
  /此浏览器或应用可能不安全/,
];

/**
 * Returns true only for standard `http:` / `https:` web pages.
 * Non-web documents such as `chrome-error://chromewebdata/`, `data:`, or `about:blank`
 * return false so preload scripts and main-world accessors skip them cleanly.
 */
export function isHttpPageUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Returns true when `hostname` belongs to a dedicated third-party identity/SSO provider
 * (e.g. `accounts.google.com`, `auth.openai.com`, `login.microsoftonline.com`) where
 * neither the chat engine nor main-world editor accessors should ever run.
 */
export function isDedicatedAuthHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) return false;
  return DEDICATED_AUTH_HOST_PATTERNS.some(re => re.test(normalized));
}

/**
 * Returns true for any OAuth / SSO / sign-in URL (dedicated auth hosts or known login paths).
 * Used to isolate authentication pages from script injection and to allow controlled OAuth popups.
 */
export function isAuthPageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (isDedicatedAuthHost(host)) return true;
    const combined = `${host}${parsed.pathname}${parsed.search}`;
    if (SAME_ORIGIN_AUTH_PATH_HINTS.some(re => re.test(combined))) return true;
    const lowerPath = parsed.pathname.toLowerCase();
    return lowerPath.includes('/oauth') || lowerPath.includes('/signin/rejected');
  } catch {
    return false;
  }
}

/**
 * Detects known identity provider sign-in rejection pages (such as Google's
 * "This browser or app may not be secure" / "无法登录" screen) so the desktop shell
 * can surface the external browser sign-in + cookie sync helper immediately.
 */
export function isLoginBlockedPage(rawUrl: string, pageTitle?: string): boolean {
  if (rawUrl && LOGIN_BLOCKED_URL_PATTERNS.some(re => re.test(rawUrl))) {
    return true;
  }
  if (pageTitle && isAuthPageUrl(rawUrl)) {
    return LOGIN_BLOCKED_TITLE_PATTERNS.some(re => re.test(pageTitle));
  }
  return false;
}
