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
    --bg: #f6f7f9;
    --card: #ffffff;
    --border: rgba(15, 23, 42, 0.1);
    --text: #0f172a;
    --muted: #475569;
    --code-bg: #f1f5f9;
    --accent: #2563eb;
    --accent-hover: #1d4ed8;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #111317;
      --card: #181b21;
      --border: rgba(255, 255, 255, 0.1);
      --text: #f1f5f9;
      --muted: #94a3b8;
      --code-bg: #0f1115;
      --accent: #3b82f6;
      --accent-hover: #2563eb;
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    min-height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
  }
  .card {
    width: 100%;
    max-width: 520px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 28px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.08);
  }
  h1 {
    margin: 0 0 10px;
    font-size: 18px;
    font-weight: 600;
    line-height: 1.35;
  }
  p {
    margin: 0 0 16px;
    font-size: 13.5px;
    line-height: 1.6;
    color: var(--muted);
  }
  .meta {
    background: var(--code-bg);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 12px 14px;
    margin-bottom: 20px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
    line-height: 1.55;
    word-break: break-all;
  }
  .meta-row + .meta-row {
    margin-top: 6px;
  }
  .meta-label {
    color: var(--muted);
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 8px 16px;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 500;
    text-decoration: none;
    transition: background-color 0.15s ease, border-color 0.15s ease;
  }
  .btn.primary {
    background: var(--accent);
    color: #ffffff;
  }
  .btn.primary:hover {
    background: var(--accent-hover);
  }
  .btn.secondary {
    background: transparent;
    color: var(--text);
    border: 1px solid var(--border);
  }
  .btn.secondary:hover {
    background: var(--code-bg);
  }
</style>
</head>
<body>
  <main class="card" role="alert">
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
