// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';
import type {
  PreviewBrowserConfig,
  PreviewConsoleEntry,
  PreviewTabStateDto,
  UnifiedToolDescriptor,
} from '@shared';
import {
  buildDoInteractScript,
  buildExtractReadableScript,
  buildExtractSelectionScript,
  buildSnapshotInteractiveScript,
  buildWaitInPageScript,
  type ExtractedContent,
  type ExtractedSelection,
  type InteractResult,
  type InteractiveSnapshot,
  type WaitInPageResult,
} from './page-extractor';

const DEFAULT_MAX_CHARS = 20_000;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export interface PreviewTabHost {
  getTabsDto(): PreviewTabStateDto[];
  getTabDto(previewTabId: number): PreviewTabStateDto | null;
  getActivePreviewTabId(): number | null;
  openTab(url: string, activate?: boolean): PreviewTabStateDto;
  activateTab(previewTabId: number): boolean;
  closeTab(previewTabId: number): boolean;
  navigateTab(previewTabId: number, url: string): Promise<boolean>;
  goBack(previewTabId: number): boolean;
  goForward(previewTabId: number): boolean;
  reload(previewTabId: number): boolean;
  isLoading(previewTabId: number): boolean;
  getConsoleLogs(
    previewTabId: number,
    levelFilter?: 'warn' | 'error' | 'all',
    limit?: number,
  ): PreviewConsoleEntry[];
  executeJavaScript<T>(previewTabId: number, script: string): Promise<T>;
  captureScreenshotPng(
    previewTabId: number,
    maxWidth?: number,
  ): Promise<{ width: number; height: number; pngBuffer: Buffer }>;
}

interface RawToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const defineTool = (name: string, description: string, inputSchema: Record<string, unknown>): RawToolDef => ({
  name,
  description,
  inputSchema,
});

const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false } as const;

const READ_TOOL_DEFS: RawToolDef[] = [
  defineTool(
    'browser_list_tabs',
    'List open isolated preview tabs (previewTabId starts at 101; AI chat tabs are physically excluded). Returns JSON array of {tabId, title, url, active}.',
    NO_ARGS,
  ),
  defineTool(
    'browser_read_tab',
    'Read readable text content of a preview tab. Optional mode ("article" | "full_text"), maxChars (default 20000), include_links (default true).',
    {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Preview tabId from browser_list_tabs.' },
        mode: { type: 'string', enum: ['article', 'full_text'] },
        maxChars: { type: 'number' },
        include_links: { type: 'boolean' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
  ),
  defineTool(
    'browser_snapshot_tab',
    'Snapshot visible interactive elements in a preview tab and tag them with stable data-mcp-idx indices for browser_interact_tab.',
    {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        maxElements: { type: 'number' },
        query: { type: 'string' },
        scope: { type: 'string' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
  ),
  defineTool(
    'browser_get_selection',
    'Get the user-selected text in a preview tab (defaults to active preview tab).',
    {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
      },
      additionalProperties: false,
    },
  ),
  defineTool(
    'browser_wait',
    "Wait for a condition in a preview tab: wait = 'selector' | 'text' | 'url_substring' | 'ms' | 'load' (timeout max 20000ms).",
    {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        wait: { type: 'string', enum: ['selector', 'text', 'url_substring', 'ms', 'load'] },
        value: { type: 'string' },
        timeout: { type: 'number' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
  ),
  defineTool(
    'browser_console_logs',
    'Read recent console warn/error entries and uncaught page exceptions captured from a preview tab (ring buffer up to 200 entries).',
    {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Preview tabId (defaults to active preview tab).' },
        level: { type: 'string', enum: ['all', 'warn', 'error'] },
        limit: { type: 'number', description: 'Max entries to return (default 50, max 200).' },
      },
      additionalProperties: false,
    },
  ),
  defineTool(
    'browser_screenshot_tab',
    'Capture a PNG screenshot of a preview tab (resized to <= 1280px width) and save it to the diagnostics folder or return base64 summary.',
    {
      type: 'object',
      properties: {
        tabId: { type: 'number', description: 'Preview tabId (defaults to active preview tab).' },
        maxWidth: { type: 'number', description: 'Maximum width in pixels (default 1280).' },
        includeBase64: { type: 'boolean', description: 'If true, include base64 PNG data (truncated if large).' },
      },
      additionalProperties: false,
    },
  ),
];

const ACT_TOOL_DEFS: RawToolDef[] = [
  defineTool(
    'browser_open_tab',
    'Open a new isolated preview tab at an http/https URL (auto-shows the preview split pane). Returns {tabId, url}.',
    {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute http(s) URL to open.' },
        background: { type: 'boolean' },
      },
      required: ['url'],
      additionalProperties: false,
    },
  ),
  defineTool(
    'browser_navigate',
    "Navigate a preview tab to an http/https URL or execute action 'back' | 'forward' | 'reload'.",
    {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        url: { type: 'string' },
        action: { type: 'string', enum: ['back', 'forward', 'reload'] },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
  ),
  defineTool(
    'browser_focus_tab',
    'Switch the active isolated preview tab to tabId.',
    {
      type: 'object',
      properties: { tabId: { type: 'number' } },
      required: ['tabId'],
      additionalProperties: false,
    },
  ),
  defineTool(
    'browser_close_tab',
    'Close an isolated preview tab by tabId.',
    {
      type: 'object',
      properties: { tabId: { type: 'number' } },
      required: ['tabId'],
      additionalProperties: false,
    },
  ),
  defineTool(
    'browser_interact_tab',
    'Execute one or a batched sequence of DOM actions (click, fill, select, hover, check/uncheck, press, scroll, get, wait) on a preview tab.',
    {
      type: 'object',
      properties: {
        tabId: { type: 'number' },
        actions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: ['click', 'fill', 'select', 'hover', 'check', 'uncheck', 'press', 'press_enter', 'scroll', 'get', 'wait'],
              },
              index: { type: 'number' },
              selector: { type: 'string' },
              value: { type: 'string' },
              modifiers: { type: 'array', items: { type: 'string', enum: ['ctrl', 'shift', 'alt', 'meta'] } },
              get: { type: 'string', enum: ['text', 'value', 'attr', 'exists'] },
              attr: { type: 'string' },
              wait: { type: 'string', enum: ['selector', 'text', 'url_substring', 'ms', 'load'] },
              timeout: { type: 'number' },
            },
            required: ['action'],
            additionalProperties: false,
          },
        },
        action: { type: 'string' },
        index: { type: 'number' },
        selector: { type: 'string' },
        value: { type: 'string' },
        modifiers: { type: 'array', items: { type: 'string' } },
        get: { type: 'string' },
        attr: { type: 'string' },
        wait: { type: 'string' },
        timeout: { type: 'number' },
      },
      required: ['tabId'],
      additionalProperties: false,
    },
  ),
];

const ACT_TOOL_NAMES = new Set(ACT_TOOL_DEFS.map(t => t.name));
const ALL_TOOL_NAMES = new Set([...READ_TOOL_DEFS, ...ACT_TOOL_DEFS].map(t => t.name));

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0']);

export function validatePreviewTargetUrl(
  rawUrl: string,
  opts: { blockedHosts: string[]; embeddedWebCodexPort: number | null },
): { ok: true; url: string } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: `Invalid absolute URL: "${rawUrl}".` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      reason: `Blocked protocol "${parsed.protocol}". Preview browser tools only allow http: and https: URLs.`,
    };
  }

  const host = parsed.hostname.toLowerCase();
  const effectivePort = parsed.port
    ? Number(parsed.port)
    : parsed.protocol === 'https:'
      ? 443
      : 80;

  if (
    opts.embeddedWebCodexPort !== null &&
    effectivePort === opts.embeddedWebCodexPort &&
    LOOPBACK_HOSTS.has(host)
  ) {
    return {
      ok: false,
      reason: `Refusing to access internal embedded WebCodex Server port (${opts.embeddedWebCodexPort}) from preview browser.`,
    };
  }

  for (const rawBlocked of opts.blockedHosts) {
    const blocked = rawBlocked.trim().toLowerCase().replace(/^\*\./, '');
    if (!blocked) continue;
    if (host === blocked || host.endsWith(`.${blocked}`)) {
      return { ok: false, reason: `Host "${host}" is on the preview browser blockedHosts denylist.` };
    }
  }

  return { ok: true, url: parsed.href };
}

function textResult(text: string): { content: Array<{ type: 'text'; text: string }> } {
  return { content: [{ type: 'text', text }] };
}

function parseTabId(val: unknown): number | null {
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export interface PreviewBrowserToolsOptions {
  registry: PreviewTabHost;
  getConfig: () => PreviewBrowserConfig;
  getEmbeddedWebCodexPort: () => number | null;
  screenshotsDir: string;
  onEnsurePreviewVisible?: () => void;
}

/**
 * Isolated 12-tool Preview Browser MCP provider (`builtin:browser`).
 * Strictly scoped to `PreviewTabRegistry` (previewTabId >= 101); physically incapable
 * of discovering, reading, or mutating any AI Chat tab or Shell view.
 */
export class PreviewBrowserTools {
  private readonly opts: PreviewBrowserToolsOptions;

  constructor(opts: PreviewBrowserToolsOptions) {
    this.opts = opts;
  }

  isBrowserTool(name: string): boolean {
    return ALL_TOOL_NAMES.has(name);
  }

  getToolDescriptors(disabledSet: Set<string>): UnifiedToolDescriptor[] {
    const cfg = this.opts.getConfig();
    if (!cfg.enabled || !cfg.aiCanRead) {
      return [];
    }

    const activeDefs = cfg.aiCanControl ? [...READ_TOOL_DEFS, ...ACT_TOOL_DEFS] : [...READ_TOOL_DEFS];
    return activeDefs.map(def => ({
      name: def.name,
      description: def.description,
      inputSchema: def.inputSchema,
      schemaJson: JSON.stringify(def.inputSchema),
      sourceId: 'builtin:browser',
      sourceName: 'Preview Browser',
      sourceType: 'builtin-browser',
      originalName: def.name,
      enabled: !disabledSet.has(def.name),
    }));
  }

  private checkUrlAllowed(rawUrl: string): { ok: true; url: string } | { ok: false; reason: string } {
    const cfg = this.opts.getConfig();
    return validatePreviewTargetUrl(rawUrl, {
      blockedHosts: cfg.blockedHosts,
      embeddedWebCodexPort: this.opts.getEmbeddedWebCodexPort(),
    });
  }

  private resolvePreviewTab(tabIdArg: unknown, allowActiveFallback = false): {
    ok: true;
    tab: PreviewTabStateDto;
  } | {
    ok: false;
    error: string;
  } {
    let tabId = tabIdArg != null ? parseTabId(tabIdArg) : null;
    if (tabId === null && allowActiveFallback) {
      tabId = this.opts.registry.getActivePreviewTabId();
    }
    if (tabId === null) {
      return { ok: false, error: 'A valid preview tabId (>= 101) is required. Call browser_list_tabs or browser_open_tab first.' };
    }
    const tab = this.opts.registry.getTabDto(tabId);
    if (!tab) {
      return { ok: false, error: `Preview tab ${tabId} does not exist. Only isolated preview tabs are accessible.` };
    }
    const urlCheck = this.checkUrlAllowed(tab.url);
    if (!urlCheck.ok) {
      return { ok: false, error: urlCheck.reason };
    }
    return { ok: true, tab };
  }

  private async waitForLoadComplete(tabId: number, timeoutMs = 10_000): Promise<void> {
    const deadline = Date.now() + Math.min(20_000, Math.max(200, timeoutMs));
    while (Date.now() < deadline && this.opts.registry.isLoading(tabId)) {
      await sleep(150);
    }
  }

  private async runWait(
    tabId: number,
    kind: string,
    arg: string,
    timeoutMs: number,
  ): Promise<{ note: string; matched: boolean }> {
    const clampedTimeout = Math.min(Math.max(timeoutMs || 6000, 100), 20_000);
    if (kind === 'ms') {
      await sleep(Math.min(Number(arg) || 1000, 20_000));
      return { note: 'wait ms: done', matched: true };
    }
    if (kind === 'load') {
      await this.waitForLoadComplete(tabId, clampedTimeout);
      return { note: 'wait load: complete', matched: true };
    }
    if (kind === 'url_substring') {
      const deadline = Date.now() + clampedTimeout;
      while (Date.now() < deadline) {
        const cur = this.opts.registry.getTabDto(tabId);
        if (cur && cur.url.includes(arg)) {
          return { note: 'wait url_substring: matched', matched: true };
        }
        await sleep(150);
      }
      return { note: `wait url_substring: timeout for "${arg}"`, matched: false };
    }

    const res = await this.opts.registry.executeJavaScript<WaitInPageResult>(
      tabId,
      buildWaitInPageScript(kind, arg, clampedTimeout),
    );
    return { note: `wait ${kind}: ${res?.note ?? 'no result'}`, matched: Boolean(res?.matched) };
  }

  async executeTool(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ content: Array<{ type: 'text'; text: string }> }> {
    const cfg = this.opts.getConfig();
    if (!cfg.enabled || !cfg.aiCanRead) {
      return textResult(
        'Preview browser tools are disabled. Ask the user to enable Preview Browser read access in the sidebar.',
      );
    }
    if (ACT_TOOL_NAMES.has(toolName) && !cfg.aiCanControl) {
      return textResult(
        'Preview browser interaction control is disabled. Ask the user to enable "AI can control preview tabs" in Tools & Hub.',
      );
    }

    try {
      switch (toolName) {
        case 'browser_list_tabs': {
          const activeId = this.opts.registry.getActivePreviewTabId();
          const list = this.opts.registry
            .getTabsDto()
            .filter(t => this.checkUrlAllowed(t.url).ok)
            .map(t => ({
              tabId: t.previewTabId,
              title: t.title,
              url: t.url,
              active: t.previewTabId === activeId,
            }));
          return textResult(JSON.stringify(list, null, 2));
        }

        case 'browser_read_tab': {
          const resolved = this.resolvePreviewTab(args.tabId);
          if (!resolved.ok) return textResult(resolved.error);
          await this.waitForLoadComplete(resolved.tab.previewTabId, 6000);
          const mode = args.mode === 'full_text' ? 'full_text' : 'article';
          const maxChars = parseTabId(args.maxChars) ?? DEFAULT_MAX_CHARS;
          const includeLinks = args.include_links !== false;
          const data = await this.opts.registry.executeJavaScript<ExtractedContent>(
            resolved.tab.previewTabId,
            buildExtractReadableScript(mode, maxChars, includeLinks),
          );
          const header = `Title: ${data.title}\nURL: ${data.url}\nTruncated: ${data.truncated}\n\n`;
          return textResult(header + (data.content || '(no readable text found on this page)'));
        }

        case 'browser_snapshot_tab': {
          const resolved = this.resolvePreviewTab(args.tabId);
          if (!resolved.ok) return textResult(resolved.error);
          await this.waitForLoadComplete(resolved.tab.previewTabId, 6000);
          const maxElements = parseTabId(args.maxElements) ?? 60;
          const query = args.query != null ? String(args.query) : '';
          const scope = args.scope != null ? String(args.scope) : '';
          const data = await this.opts.registry.executeJavaScript<InteractiveSnapshot>(
            resolved.tab.previewTabId,
            buildSnapshotInteractiveScript(maxElements, query, scope),
          );
          const header = `Title: ${data.title}\nURL: ${data.url}\nInteractive elements: ${data.elements.length}\n\n`;
          return textResult(header + JSON.stringify(data.elements, null, 2));
        }

        case 'browser_get_selection': {
          const resolved = this.resolvePreviewTab(args.tabId, true);
          if (!resolved.ok) return textResult(resolved.error);
          const data = await this.opts.registry.executeJavaScript<ExtractedSelection>(
            resolved.tab.previewTabId,
            buildExtractSelectionScript(),
          );
          if (!data.selection) {
            return textResult(`No text is currently selected in "${data.title}".`);
          }
          return textResult(`Selection from "${data.title}" (${data.url}):\n\n${data.selection}`);
        }

        case 'browser_wait': {
          const resolved = this.resolvePreviewTab(args.tabId);
          if (!resolved.ok) return textResult(resolved.error);
          const kind = String(args.wait ?? 'load');
          const arg = args.value != null ? String(args.value) : '';
          const timeout = Number(args.timeout) || 6000;
          const w = await this.runWait(resolved.tab.previewTabId, kind, arg, timeout);
          const finalTab = this.opts.registry.getTabDto(resolved.tab.previewTabId);
          return textResult(`${w.note}\nURL: ${finalTab?.url ?? resolved.tab.url}`);
        }

        case 'browser_console_logs': {
          const resolved = this.resolvePreviewTab(args.tabId, true);
          if (!resolved.ok) return textResult(resolved.error);
          const level = args.level === 'warn' || args.level === 'error' ? args.level : 'all';
          const limit = parseTabId(args.limit) ?? 50;
          const logs = this.opts.registry.getConsoleLogs(resolved.tab.previewTabId, level, limit);
          return textResult(
            JSON.stringify(
              {
                tabId: resolved.tab.previewTabId,
                url: resolved.tab.url,
                count: logs.length,
                entries: logs,
              },
              null,
              2,
            ),
          );
        }

        case 'browser_screenshot_tab': {
          const resolved = this.resolvePreviewTab(args.tabId, true);
          if (!resolved.ok) return textResult(resolved.error);
          const maxWidth = Math.min(1280, Math.max(320, parseTabId(args.maxWidth) ?? 1280));
          const shot = await this.opts.registry.captureScreenshotPng(resolved.tab.previewTabId, maxWidth);
          fs.mkdirSync(this.opts.screenshotsDir, { recursive: true, mode: 0o700 });
          const filename = `preview-${resolved.tab.previewTabId}-${Date.now()}.png`;
          const filePath = path.join(this.opts.screenshotsDir, filename);
          fs.writeFileSync(filePath, shot.pngBuffer);
          const summary: Record<string, unknown> = {
            tabId: resolved.tab.previewTabId,
            url: resolved.tab.url,
            width: shot.width,
            height: shot.height,
            bytes: shot.pngBuffer.length,
            savedPath: filePath,
          };
          if (args.includeBase64 === true) {
            const b64 = shot.pngBuffer.toString('base64');
            summary.base64Png = b64.length > 60_000 ? `${b64.slice(0, 60_000)}...(truncated)` : b64;
          }
          return textResult(JSON.stringify(summary, null, 2));
        }

        case 'browser_open_tab': {
          const rawUrl = String(args.url ?? '').trim();
          const check = this.checkUrlAllowed(rawUrl);
          if (!check.ok) return textResult(check.reason);
          this.opts.onEnsurePreviewVisible?.();
          const tab = this.opts.registry.openTab(check.url, !args.background);
          return textResult(JSON.stringify({ tabId: tab.previewTabId, url: tab.url }, null, 2));
        }

        case 'browser_navigate': {
          const resolved = this.resolvePreviewTab(args.tabId);
          if (!resolved.ok) return textResult(resolved.error);
          const action = args.action != null ? String(args.action) : '';
          if (action === 'back') {
            this.opts.registry.goBack(resolved.tab.previewTabId);
            return textResult(`Preview tab ${resolved.tab.previewTabId}: back.`);
          }
          if (action === 'forward') {
            this.opts.registry.goForward(resolved.tab.previewTabId);
            return textResult(`Preview tab ${resolved.tab.previewTabId}: forward.`);
          }
          if (action === 'reload') {
            this.opts.registry.reload(resolved.tab.previewTabId);
            return textResult(`Preview tab ${resolved.tab.previewTabId}: reload.`);
          }
          const rawUrl = String(args.url ?? '').trim();
          const check = this.checkUrlAllowed(rawUrl);
          if (!check.ok) return textResult(check.reason);
          await this.opts.registry.navigateTab(resolved.tab.previewTabId, check.url);
          return textResult(`Navigated preview tab ${resolved.tab.previewTabId} to ${check.url}.`);
        }

        case 'browser_focus_tab': {
          const resolved = this.resolvePreviewTab(args.tabId);
          if (!resolved.ok) return textResult(resolved.error);
          this.opts.onEnsurePreviewVisible?.();
          this.opts.registry.activateTab(resolved.tab.previewTabId);
          return textResult(`Focused preview tab ${resolved.tab.previewTabId}.`);
        }

        case 'browser_close_tab': {
          const resolved = this.resolvePreviewTab(args.tabId);
          if (!resolved.ok) return textResult(resolved.error);
          this.opts.registry.closeTab(resolved.tab.previewTabId);
          return textResult(`Closed preview tab ${resolved.tab.previewTabId}.`);
        }

        case 'browser_interact_tab': {
          const resolved = this.resolvePreviewTab(args.tabId);
          if (!resolved.ok) return textResult(resolved.error);
          const tabId = resolved.tab.previewTabId;

          const steps =
            Array.isArray(args.actions) && args.actions.length > 0
              ? (args.actions as Array<Record<string, unknown>>)
              : [args];

          const validActions = new Set([
            'click',
            'fill',
            'select',
            'hover',
            'check',
            'uncheck',
            'press',
            'press_enter',
            'scroll',
            'get',
            'wait',
          ]);

          const results: string[] = [];
          for (let i = 0; i < steps.length; i++) {
            const s = steps[i]!;
            const action = String(s.action ?? '');

            // Re-check target tab URL before every step to prevent redirect escape onto blocked host
            const liveTab = this.opts.registry.getTabDto(tabId);
            if (!liveTab) {
              results.push(`step ${i + 1}: stopped (tab closed)`);
              break;
            }
            const recheck = this.checkUrlAllowed(liveTab.url);
            if (!recheck.ok) {
              results.push(`step ${i + 1}: stopped (${recheck.reason})`);
              break;
            }

            if (!validActions.has(action)) {
              results.push(`step ${i + 1} ${action || '(none)'}: invalid action`);
              break;
            }

            if (action === 'wait') {
              const kind = String(s.wait ?? 'ms');
              const arg = s.value != null ? String(s.value) : '';
              const timeout = Number(s.timeout) || 6000;
              const w = await this.runWait(tabId, kind, arg, timeout);
              results.push(`step ${i + 1} ${w.note}`);
              if (!w.matched) break;
              continue;
            }

            const r = await this.opts.registry.executeJavaScript<InteractResult>(
              tabId,
              buildDoInteractScript({
                action,
                index: s.index != null ? parseTabId(s.index) : null,
                selector: s.selector != null ? String(s.selector) : null,
                value: s.value != null ? String(s.value) : null,
                modifiers: Array.isArray(s.modifiers) ? s.modifiers.map(String) : [],
                getKind: s.get != null ? String(s.get) : null,
                attrName: s.attr != null ? String(s.attr) : null,
              }),
            );

            results.push(
              `step ${i + 1} ${action}: ${r.note}${r.value != null ? ` => ${r.value}` : ''}${r.urlChanged ? ' (url changed)' : ''}`,
            );
            if (r.urlChanged) {
              await this.waitForLoadComplete(tabId, 4000);
            }
            if (!r.ok) break;
          }

          const finalTab = this.opts.registry.getTabDto(tabId);
          return textResult(`${results.join('\n')}\nFinal URL: ${finalTab?.url ?? resolved.tab.url}`);
        }

        default:
          return textResult(`Unknown preview browser tool: ${toolName}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return textResult(`Error running ${toolName}: ${message}`);
    }
  }
}
