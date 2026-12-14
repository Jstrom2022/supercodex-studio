// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Resolves clean raw source text for virtualized code-block hosts whose visible DOM
 * omits `<pre>/<code>` or truncates lines (e.g. Microsoft Copilot's
 * `<span id="code-block-text-*" hidden>` + `<div id="code-block-host-*" aria-describedby="...">`).
 */

const LINKED_TEXT_ID_PREFIX = 'code-block-text-';
const CODE_BLOCK_HOST_ID_PREFIX = 'code-block-host-';

/**
 * Returns the hidden sibling element holding the full un-virtualized source text for a
 * virtualized code-block host, or `null` for ordinary `<pre>/<code>` blocks.
 */
export const getLinkedCodeTextElement = (block: Element): HTMLElement | null => {
  if (typeof document === 'undefined') return null;

  const describedBy = block.getAttribute('aria-describedby');
  if (describedBy) {
    for (const rawId of describedBy.split(/\s+/)) {
      const id = rawId.trim();
      if (!id || !id.startsWith(LINKED_TEXT_ID_PREFIX)) continue;
      const candidate = document.getElementById(id);
      if (candidate && candidate !== block && !candidate.closest('.function-block')) {
        return candidate;
      }
    }
  }

  if (block.id && block.id.startsWith(CODE_BLOCK_HOST_ID_PREFIX)) {
    const suffix = block.id.slice(CODE_BLOCK_HOST_ID_PREFIX.length);
    if (suffix) {
      const byId = document.getElementById(`${LINKED_TEXT_ID_PREFIX}${suffix}`);
      if (byId && byId !== block && !byId.closest('.function-block')) {
        return byId;
      }
    }
    const prev = block.previousElementSibling;
    if (prev instanceof HTMLElement && prev.id.startsWith(LINKED_TEXT_ID_PREFIX)) {
      return prev;
    }
  }

  return null;
};

/**
 * Reads the cleanest raw code text for a target block element without mutating the DOM.
 * - Uses the linked hidden `<span id="code-block-text-*">` directly when present.
 * - Falls back to reconstructing line breaks for line-indexed virtualized editors or
 *   Grok-style `<span class="block">` lines.
 * - Falls back to `block.textContent ?? ''` for standard `<pre>/<code>` blocks.
 */
export const getCodeBlockRawText = (block: Element): string => {
  const linked = getLinkedCodeTextElement(block);
  if (linked) {
    return linked.textContent ?? '';
  }

  const virtualLines = block.querySelectorAll<HTMLElement>('.scriptor-component-code-block [data-line-index]');
  if (virtualLines.length > 0) {
    return Array.from(virtualLines, line => line.textContent ?? '').join('\n');
  }

  const text = block.textContent ?? '';
  if (text.includes('\n')) return text;

  const spanLines = block.querySelectorAll('code > span.block, span.chl-line');
  if (spanLines.length > 1) {
    return Array.from(spanLines, line => line.textContent ?? '').join('\n');
  }

  return text;
};
