// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { isHttpPageUrl, translateForLocale, type UiLocale } from '@shared';

export interface LoadErrorPageOptions {
  locale: UiLocale;
  failedUrl: string;
  errorCode: number;
  errorDescription: string;
  homeUrl?: string;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Builds a self-contained, zero-script HTML document for failed AI tab navigations
 * (e.g. `ERR_TIMED_OUT` / proxy hiccups) so users never see an unexplained blank white screen.
 */
export function buildLoadErrorHtml(options: LoadErrorPageOptions): string {
  const { locale, failedUrl, errorCode, errorDescription, homeUrl } = options;
  const title = translateForLocale(locale, 'studio.tabError.title');
  const hint = translateForLocale(locale, 'studio.tabError.hint');
  const codeLabel = translateForLocale(locale, 'studio.tabError.codeLabel');
  const retryLabel = translateForLocale(locale, 'studio.tabError.retry');
  const backHomeLabel = translateForLocale(locale, 'studio.tabError.backHome');

  const safeFailedUrl = isHttpPageUrl(failedUrl) ? failedUrl : '';
  const safeHomeUrl =
    homeUrl && isHttpPageUrl(homeUrl) && homeUrl !== safeFailedUrl ? homeUrl : '';
  const codeText = errorDescription
    ? `${errorDescription} (${errorCode})`
    : String(errorCode);
  const langAttr = locale === 'zh-CN' ? 'zh-CN' : 'en';

  const actionsHtml = [
    safeFailedUrl
      ? `<a class="btn primary" href="${escapeHtml(safeFailedUrl)}">${escapeHtml(retryLabel)}</a>`
      : '',
    safeHomeUrl
      ? `<a class="btn secondary" href="${escapeHtml(safeHomeUrl)}">${escapeHtml(backHomeLabel)}</a>`
      : '',
  ]
    .filter(Boolean)
    .join('');

  return `<!doctype html>
<html lang="${langAttr}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f2f3f6;
    --card: #ffffff;
    --inset: rgba(15, 23, 42, 0.032);
    --border: rgba(15, 23, 42, 0.085);
    --border-strong: rgba(15, 23, 42, 0.16);
    --text: #111318;
    --secondary: #4c5262;
    --muted: #767d8e;
    --btn-bg: #14161b;
    --btn-hover: #252934;
    --btn-text: #ffffff;
    --warn-bg: rgba(245, 158, 11, 0.1);
    --warn-border: rgba(245, 158, 11, 0.25);
    --warn-text: #b45309;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0b0c0e;
      --card: #12141a;
      --inset: rgba(255, 255, 255, 0.03);
      --border: rgba(255, 255, 255, 0.08);
      --border-strong: rgba(255, 255, 255, 0.16);
      --text: #f0f1f4;
      --secondary: #a1a7b5;
      --muted: #72788a;
      --btn-bg: #eceef2;
      --btn-hover: #ffffff;
      --btn-text: #0f1115;
      --warn-bg: rgba(245, 158, 11, 0.12);
      --warn-border: rgba(245, 158, 11, 0.26);
      --warn-text: #fbbf24;
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    min-height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "PingFang SC", "Segoe UI", Roboto, sans-serif;
    -webkit-font-smoothing: antialiased;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }
  .card {
    width: 100%;
    max-width: 480px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 28px;
    box-shadow: 0 20px 56px -16px rgba(0, 0, 0, 0.28);
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 9px;
    margin-bottom: 14px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 500;
    background: var(--warn-bg);
    border: 1px solid var(--warn-border);
    color: var(--warn-text);
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
  }
  h1 {
    margin: 0 0 8px;
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.015em;
    line-height: 1.35;
  }
  p {
    margin: 0 0 18px;
    font-size: 12.5px;
    line-height: 1.6;
    color: var(--secondary);
  }
  .meta {
    background: var(--inset);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 11px 13px;
    margin-bottom: 20px;
    font-family: "JetBrains Mono", "SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 11.5px;
    line-height: 1.6;
    word-break: break-all;
    color: var(--secondary);
  }
  .meta-row + .meta-row {
    margin-top: 4px;
  }
  .meta-label {
    color: var(--muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 34px;
    padding: 0 16px;
    border-radius: 8px;
    font-size: 12.5px;
    font-weight: 600;
    text-decoration: none;
    transition: background-color 0.14s ease, border-color 0.14s ease;
  }
  .btn.primary {
    background: var(--btn-bg);
    color: var(--btn-text);
  }
  .btn.primary:hover {
    background: var(--btn-hover);
  }
  .btn.secondary {
    background: transparent;
    color: var(--text);
    font-weight: 500;
    border: 1px solid var(--border-strong);
  }
  .btn.secondary:hover {
    background: var(--inset);
  }
</style>
</head>
<body>
  <main class="card" role="alert">
    <div class="badge"><span class="dot"></span><span>${escapeHtml(codeLabel)}</span></div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(hint)}</p>
    <div class="meta">
      ${safeFailedUrl ? `<div class="meta-row">${escapeHtml(safeFailedUrl)}</div>` : ''}
      <div class="meta-row"><span class="meta-label">${escapeHtml(codeLabel)}:</span> ${escapeHtml(codeText)}</div>
    </div>
    <div class="actions">${actionsHtml}</div>
  </main>
</body>
</html>`;
}

export function buildLoadErrorDataUrl(options: LoadErrorPageOptions): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(buildLoadErrorHtml(options))}`;
}
