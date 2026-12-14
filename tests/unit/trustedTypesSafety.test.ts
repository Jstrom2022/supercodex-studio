// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { decodeHtml } from '@chat-engine/render_prescript/src/utils/dom';
import {
  clearElement,
  createChevronSvg,
  createSvgElement,
  setButtonIconAndLabel,
} from '@chat-engine/render_prescript/src/utils/svgDom';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as {
  JSDOM: new (html: string, opts?: { url?: string }) => { window: Window & typeof globalThis & { close: () => void } };
};

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, '../..');

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(fullPath));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

test('chat-engine and preload contain zero raw innerHTML/outerHTML/insertAdjacentHTML sinks', () => {
  const dirs = [
    path.join(repoRoot, 'src/chat-engine'),
    path.join(repoRoot, 'src/preload'),
  ];
  const forbidden = /\.(?:innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(/;
  const violations: string[] = [];

  for (const dir of dirs) {
    for (const filePath of collectTsFiles(dir)) {
      const cleaned = stripComments(fs.readFileSync(filePath, 'utf8'));
      const lines = cleaned.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (forbidden.test(line)) {
          violations.push(`${path.relative(repoRoot, filePath)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found forbidden HTML string sinks that break Trusted Types CSP:\n${violations.join('\n')}`,
  );
});

test('decodeHtml decodes named, decimal, and hex HTML entities without innerHTML', () => {
  assert.equal(
    decodeHtml('&lt;invoke name=&quot;read_files&quot;&gt;&#39;a&apos; &amp; &#x41; &#66;&lt;/invoke&gt;'),
    '<invoke name="read_files">\'a\' & A B</invoke>',
  );
  assert.equal(decodeHtml('plain text without entities'), 'plain text without entities');
  assert.equal(decodeHtml('&unknown_entity; stays intact'), '&unknown_entity; stays intact');
});

test('svgDom helpers and InputChipManager render chips cleanly even when innerHTML throws TrustedHTML TypeError', async () => {
  const dom = new JSDOM(
    '<!doctype html><html><body><div class="input-area"><div class="ql-editor" contenteditable="true"><p><br></p></div><button class="send-button" type="button">Send</button></div></body></html>',
    { url: 'https://gemini.google.com/app' },
  );

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const prevGetComputedStyle = globalThis.getComputedStyle;
  const prevElement = globalThis.Element;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevNode = globalThis.Node;
  const prevCustomEvent = globalThis.CustomEvent;

  // Enforce Chromium's Trusted Types behavior: ANY raw innerHTML write throws immediately.
  const origElementInnerHtml = Object.getOwnPropertyDescriptor(dom.window.Element.prototype, 'innerHTML');
  const origShadowInnerHtml = Object.getOwnPropertyDescriptor(dom.window.ShadowRoot.prototype, 'innerHTML');
  const throwTrustedHtml = () => {
    throw new TypeError(
      "Failed to set the 'innerHTML' property on 'Element': This document requires 'TrustedHTML' assignment.",
    );
  };
  Object.defineProperty(dom.window.Element.prototype, 'innerHTML', {
    configurable: true,
    get() {
      return '';
    },
    set: throwTrustedHtml,
  });
  Object.defineProperty(dom.window.ShadowRoot.prototype, 'innerHTML', {
    configurable: true,
    get() {
      return '';
    },
    set: throwTrustedHtml,
  });

  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    CustomEvent: dom.window.CustomEvent,
  });

  try {
    // 1. Verify svgDom helpers directly under strict TrustedHTML lock
    const chevron = createChevronSvg('result-chevron');
    assert.equal(chevron.tagName.toLowerCase(), 'svg');
    assert.equal(chevron.getAttribute('class'), 'result-chevron');
    assert.equal(chevron.querySelector('path')?.getAttribute('d'), 'M8 10l4 4 4-4');

    const btn = dom.window.document.createElement('button');
    const label = setButtonIconAndLabel(
      btn,
      createSvgElement({
        viewBox: '0 0 24 24',
        children: [{ tag: 'path', attrs: { d: 'M0 0h24v24H0z' } }],
      }),
    );
    label.textContent = 'Run';
    assert.equal(btn.querySelectorAll('svg').length, 1);
    assert.equal(btn.querySelector('span')?.textContent, 'Run');
    clearElement(btn);
    assert.equal(btn.childNodes.length, 0);

    // 2. Verify InputChipManager captures instruction chip, renders shadow SVG icons, opens preview, and cleans up
    const { inputChips } = await import('@chat-engine/services/input-chips');
    inputChips.teardown();

    const container = dom.window.document.querySelector<HTMLElement>('.input-area')!;
    const input = dom.window.document.querySelector<HTMLElement>('.ql-editor')!;
    const insertedTexts: string[] = [];
    const fakeAdapter = {
      name: 'GeminiAdapter',
      version: '2.0.0',
      hostnames: ['gemini.google.com'],
      capabilities: ['text-insertion', 'form-submission'],
      getChipAnchors: () => ({ input, container, submitButtonSelector: 'button.send-button' }),
      insertText: async (text: string) => {
        insertedTexts.push(text);
        return true;
      },
      submitForm: async () => true,
    } as any;

    const captured = inputChips.tryCapture(
      fakeAdapter,
      '[SuperAssistant Operational Instructions]\nDefault project: VibeDeck',
      { source: 'instructions', key: 'studio:instructions' },
    );
    assert.equal(captured, true);
    assert.equal(inputChips.hasPendingChips(), true);

    const host = dom.window.document.getElementById('mcp-input-chips-host');
    assert.ok(host, '#mcp-input-chips-host should be mounted inside composer container');
    assert.equal(host.parentElement, container);

    const chips = host.shadowRoot?.querySelectorAll('.chip') ?? [];
    assert.equal(chips.length, 1, 'Expected exactly one rendered instruction chip');
    assert.equal(chips[0]!.querySelectorAll('.chip-roundel svg').length, 1);
    assert.equal(chips[0]!.querySelectorAll('.chip-eye svg').length, 1);

    // Clicking the chip opens the preview popover with an SVG roundel (also zero innerHTML)
    (chips[0] as HTMLElement).click();
    const overlay = dom.window.document.getElementById('mcp-input-chips-overlay');
    assert.ok(overlay, '#mcp-input-chips-overlay should open when chip is clicked');
    assert.equal(overlay.shadowRoot?.querySelectorAll('.preview-roundel svg').length, 1);
    assert.match(overlay.shadowRoot?.querySelector('.preview-body')?.textContent ?? '', /VibeDeck/);

    // In-place update refreshes both text and label without duplicating chips or using innerHTML
    const updated = inputChips.updateChipByKey(
      'studio:instructions',
      '[SuperAssistant Operational Instructions]\nActive working directory: muse2api-extension',
      'Workspace: muse2api-extension',
    );
    assert.equal(updated, true);
    assert.equal(host.shadowRoot?.querySelectorAll('.chip').length, 1);
    assert.match(host.shadowRoot?.textContent ?? '', /Workspace: muse2api-extension/);
    assert.match(overlay.shadowRoot?.querySelector('.preview-body')?.textContent ?? '', /muse2api-extension/);

    // Re-injecting with the same key replaces cleanly without throwing
    inputChips.removeChipsByKey('studio:instructions');
    assert.equal(inputChips.hasPendingChips(), false);
    assert.equal(dom.window.document.getElementById('mcp-input-chips-host'), null);

    inputChips.teardown();
  } finally {
    if (origElementInnerHtml) {
      Object.defineProperty(dom.window.Element.prototype, 'innerHTML', origElementInnerHtml);
    }
    if (origShadowInnerHtml) {
      Object.defineProperty(dom.window.ShadowRoot.prototype, 'innerHTML', origShadowInnerHtml);
    }
    Object.assign(globalThis, {
      window: prevWindow,
      document: prevDocument,
      location: prevLocation,
      getComputedStyle: prevGetComputedStyle,
      Element: prevElement,
      HTMLElement: prevHTMLElement,
      Node: prevNode,
      CustomEvent: prevCustomEvent,
    });
    dom.window.close();
  }
});
