// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Self-contained page extractor scripts executed inside isolated Preview `WebContentsView`
 * instances via `webContents.executeJavaScript()`.
 * Ported directly from `MCP-SuperAssistant-G/chrome-extension/src/background/browser-tools/extractor.ts`.
 */

export interface ExtractedContent {
  title: string;
  url: string;
  content: string;
  truncated: boolean;
}

export interface ExtractedSelection {
  title: string;
  url: string;
  selection: string;
}

export interface SnapshotRow {
  index: number;
  tag: string;
  type: string;
  label: string;
}

export interface InteractiveSnapshot {
  title: string;
  url: string;
  elements: SnapshotRow[];
}

export interface InteractResult {
  ok: boolean;
  note: string;
  url: string;
  title: string;
  urlChanged?: boolean;
  value?: string;
}

export interface WaitInPageResult {
  ok: boolean;
  matched: boolean;
  note: string;
  url: string;
  title: string;
}

export function buildExtractReadableScript(
  mode: 'article' | 'full_text',
  maxChars: number,
  includeLinks: boolean,
): string {
  return `((mode, maxChars, includeLinks) => {
    const stripSelectors = 'script,style,noscript,nav,header,footer,aside,svg,iframe,form,button,template';
    const clean = (root) => {
      const clone = root.cloneNode(true);
      clone.querySelectorAll(stripSelectors).forEach(n => n.remove());
      if (includeLinks) {
        const MAX_LINKS = 100;
        const pageBase = location.href.split('#')[0];
        const seen = new Set();
        let n = 0;
        clone.querySelectorAll('a[href]').forEach(a => {
          if (n >= MAX_LINKS) return;
          const text = (a.textContent || '').replace(/\\s+/g, ' ').trim();
          if (!text) return;
          const raw = a.getAttribute('href') || '';
          let abs;
          try { abs = new URL(raw, location.href).href; } catch { return; }
          if (!/^https?:/i.test(abs)) return;
          if (abs.split('#')[0] === pageBase) return;
          if (text === abs) return;
          if (seen.has(abs)) return;
          seen.add(abs);
          n++;
          a.replaceWith(document.createTextNode(' [' + text + '](' + abs + ') '));
        });
      }
      return (clone.textContent || '').replace(/\\s+/g, ' ').trim();
    };

    let root = document.body;
    if (mode === 'article' && root) {
      const articles = document.querySelectorAll('article');
      const main = document.querySelector('main') || document.querySelector('[role="main"]');
      if (articles.length === 1) {
        root = articles[0];
      } else if (articles.length > 1) {
        root = main || document.body;
      } else if (main) {
        root = main;
      } else {
        let best = null;
        let bestScore = 0;
        document.querySelectorAll('div,section,article,main').forEach(el => {
          let score = 0;
          el.querySelectorAll(':scope > p, :scope > h1, :scope > h2, :scope > h3, :scope > ul, :scope > ol').forEach(p => {
            score += (p.textContent || '').length;
          });
          if (score > bestScore) {
            bestScore = score;
            best = el;
          }
        });
        if (best && bestScore > 200) root = best;
      }
    }

    const full = root ? clean(root) : '';
    const truncated = full.length > maxChars;
    return {
      title: document.title || '',
      url: location.href,
      content: truncated ? full.slice(0, maxChars) : full,
      truncated,
    };
  })(${JSON.stringify(mode)}, ${JSON.stringify(maxChars)}, ${JSON.stringify(includeLinks)})`;
}

export function buildExtractSelectionScript(): string {
  return `(() => {
    const sel = window.getSelection();
    return {
      title: document.title || '',
      url: location.href,
      selection: sel ? sel.toString().replace(/\\s+/g, ' ').trim() : '',
    };
  })()`;
}

export function buildSnapshotInteractiveScript(maxElements: number, query: string, scope: string): string {
  return `((maxElements, query, scope) => {
    document.querySelectorAll('[data-mcp-idx]').forEach(el => el.removeAttribute('data-mcp-idx'));
    let root = document;
    if (scope) {
      try { root = document.querySelector(scope) || document; } catch { root = document; }
    }
    const sel = 'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[contenteditable="true"]';
    const isVisible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
    };
    const typeOf = (el) => {
      const role = el.getAttribute('role');
      if (role) return role;
      const tag = el.tagName.toLowerCase();
      if (tag === 'a' && el.hasAttribute('href')) return 'link';
      if (tag === 'button') return 'button';
      if (tag === 'input') return el.getAttribute('type') || 'textbox';
      if (tag === 'select') return 'combobox';
      if (tag === 'textarea') return 'textbox';
      if (el.getAttribute('contenteditable') === 'true') return 'textbox';
      return el.getAttribute('type') || '';
    };
    const q = (query || '').toLowerCase();
    const rows = [];
    let i = 0;
    root.querySelectorAll(sel).forEach(el => {
      if (i >= maxElements || !isVisible(el)) return;
      const label = (
        el.getAttribute('aria-label') ||
        el.getAttribute('placeholder') ||
        el.value ||
        el.textContent ||
        el.getAttribute('name') ||
        ''
      ).replace(/\\s+/g, ' ').trim().slice(0, 80);
      if (q && label.toLowerCase().indexOf(q) < 0) return;
      el.setAttribute('data-mcp-idx', String(i));
      rows.push({ index: i, tag: el.tagName.toLowerCase(), type: typeOf(el), label });
      i++;
    });
    return { title: document.title || '', url: location.href, elements: rows };
  })(${JSON.stringify(maxElements)}, ${JSON.stringify(query)}, ${JSON.stringify(scope)})`;
}

export function buildDoInteractScript(params: {
  action: string;
  index: number | null;
  selector: string | null;
  value: string | null;
  modifiers: string[];
  getKind: string | null;
  attrName: string | null;
}): string {
  return `((action, index, selector, value, modifiers, getKind, attrName) => {
    const before = location.href;
    let el = null;
    if (index != null && index !== '') el = document.querySelector('[data-mcp-idx="' + index + '"]');
    if (!el && selector) {
      try { el = document.querySelector(selector); } catch {}
    }
    const need = !(action === 'scroll' || action === 'press' || action === 'press_enter' || (action === 'get' && getKind === 'exists'));
    if (need && !el) {
      return { ok: false, note: 'No element matched index/selector. Run browser_snapshot_tab first.', url: before, title: document.title || '' };
    }
    const fire = (n, t) => n.dispatchEvent(new Event(t, { bubbles: true }));
    try {
      if (action === 'click') {
        el.scrollIntoView({ block: 'center' });
        el.click();
      } else if (action === 'fill') {
        el.focus();
        if ('value' in el) {
          el.value = value ?? '';
          fire(el, 'input');
          fire(el, 'change');
        } else {
          el.textContent = value ?? '';
          fire(el, 'input');
        }
      } else if (action === 'select') {
        const v = value ?? '';
        const opt = Array.from(el.options || []).find(o => o.value === v || (o.textContent || '').trim() === v);
        if (opt) {
          el.value = opt.value;
          fire(el, 'change');
        } else {
          return { ok: false, note: 'No matching option "' + v + '".', url: before, title: document.title || '' };
        }
      } else if (action === 'scroll') {
        const to = value === 'top' ? 0 : value === 'bottom' ? document.body.scrollHeight : parseInt(value ?? '', 10) || 600;
        window.scrollTo({ top: value === 'top' || value === 'bottom' ? to : window.scrollY + to, behavior: 'instant' });
      } else if (action === 'hover') {
        el.scrollIntoView({ block: 'center' });
        ['pointerover', 'mouseover', 'pointerenter', 'mouseenter', 'mousemove'].forEach(t =>
          el.dispatchEvent(new MouseEvent(t, { bubbles: true }))
        );
      } else if (action === 'check' || action === 'uncheck') {
        const want = action === 'check';
        if ('checked' in el) {
          if (el.checked !== want) {
            el.checked = want;
            fire(el, 'input');
            fire(el, 'change');
          }
        } else {
          return { ok: false, note: 'Element is not checkable.', url: before, title: document.title || '' };
        }
      } else if (action === 'get') {
        let v = '';
        if (getKind === 'exists') v = String(!!el);
        else if (!el) return { ok: false, note: 'No element matched.', url: before, title: document.title || '' };
        else if (getKind === 'value') v = ('value' in el ? el.value : el.textContent || '').trim();
        else if (getKind === 'attr') v = el.getAttribute(attrName || '') || '';
        else v = (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 2000);
        return { ok: true, note: 'get:' + getKind, value: v, url: before, title: document.title || '' };
      } else if (action === 'press' || action === 'press_enter') {
        const key = action === 'press_enter' ? 'Enter' : value || 'Enter';
        const tgt = el || document.activeElement || document.body;
        const mods = modifiers || [];
        const opts = {
          key,
          code: key.length === 1 ? 'Key' + key.toUpperCase() : key,
          keyCode: key === 'Enter' ? 13 : key === 'Tab' ? 9 : key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
          bubbles: true,
          ctrlKey: mods.indexOf('ctrl') >= 0,
          shiftKey: mods.indexOf('shift') >= 0,
          altKey: mods.indexOf('alt') >= 0,
          metaKey: mods.indexOf('meta') >= 0,
        };
        if (tgt.focus) tgt.focus();
        ['keydown', 'keypress', 'keyup'].forEach(t => tgt.dispatchEvent(new KeyboardEvent(t, opts)));
        if (key === 'Enter' && tgt.form && typeof tgt.form.requestSubmit === 'function') {
          try { tgt.form.requestSubmit(); } catch {}
        }
      }
    } catch (e) {
      return { ok: false, note: 'Interaction error: ' + (e && e.message), url: location.href, title: document.title || '' };
    }
    const label = el ? (el.getAttribute('aria-label') || el.textContent || el.getAttribute('name') || '').replace(/\\s+/g, ' ').trim().slice(0, 60) : '';
    return {
      ok: true,
      note: action + (el ? ' on [' + (index ?? selector) + '] ' + label : ''),
      url: location.href,
      urlChanged: location.href !== before,
      title: document.title || '',
    };
  })(${JSON.stringify(params.action)}, ${JSON.stringify(params.index)}, ${JSON.stringify(params.selector)}, ${JSON.stringify(params.value)}, ${JSON.stringify(params.modifiers)}, ${JSON.stringify(params.getKind)}, ${JSON.stringify(params.attrName)})`;
}

export function buildWaitInPageScript(kind: string, arg: string, timeoutMs: number): string {
  return `(async (kind, arg, timeoutMs) => {
    const deadline = Date.now() + Math.min(Math.max(timeoutMs || 6000, 100), 20000);
    const test = () => {
      try {
        if (kind === 'selector') return !!document.querySelector(arg);
        if (kind === 'text') return (document.body.innerText || '').toLowerCase().indexOf((arg || '').toLowerCase()) >= 0;
        if (kind === 'url_substring') return location.href.indexOf(arg || '') >= 0;
      } catch {
        return false;
      }
      return false;
    };
    while (Date.now() < deadline) {
      if (test()) return { ok: true, matched: true, note: 'matched ' + kind, url: location.href, title: document.title || '' };
      await new Promise(r => setTimeout(r, 150));
    }
    return { ok: false, matched: false, note: 'timeout waiting for ' + kind + ' "' + arg + '"', url: location.href, title: document.title || '' };
  })(${JSON.stringify(kind)}, ${JSON.stringify(arg)}, ${JSON.stringify(timeoutMs)})`;
}
