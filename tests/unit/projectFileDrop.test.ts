// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import {
  PROJECT_FILE_DRAG_TOKEN_PREFIX,
  type ChatIpcBridgeApi,
  type ChatProjectDragStateDto,
  type ChatProjectFileDropResult,
} from '@shared';

const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom') as {
  JSDOM: new (
    html: string,
    opts?: { url?: string },
  ) => {
    window: Window & typeof globalThis & { close: () => void };
  };
};

describe('Chat-engine project file drag-drop receiver (Trusted Types safe)', () => {
  it('shows overlay without innerHTML, attaches dropped files, and falls back to reference when unsupported', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="app"></div></body></html>', {
      url: 'https://gemini.google.com/app',
    });

    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevElement = globalThis.Element;
    const prevHTMLElement = globalThis.HTMLElement;
    const prevNode = globalThis.Node;
    const prevFile = globalThis.File;

    const origElementInnerHtml = Object.getOwnPropertyDescriptor(dom.window.Element.prototype, 'innerHTML');
    const origShadowInnerHtml = Object.getOwnPropertyDescriptor(dom.window.ShadowRoot.prototype, 'innerHTML');
    const throwTrustedHtml = () => {
      throw new TypeError("This document requires 'TrustedHTML' assignment.");
    };
    Object.defineProperty(dom.window.Element.prototype, 'innerHTML', {
      configurable: true,
      get: () => '',
      set: throwTrustedHtml,
    });
    Object.defineProperty(dom.window.ShadowRoot.prototype, 'innerHTML', {
      configurable: true,
      get: () => '',
      set: throwTrustedHtml,
    });

    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      Element: dom.window.Element,
      HTMLElement: dom.window.HTMLElement,
      Node: dom.window.Node,
      File: dom.window.File,
    });

    try {
      const { pluginRegistry } = await import('@chat-engine/plugins');
      const { attachProjectFileDropTarget, deliverDroppedProjectFile } = await import(
        '@chat-engine/services/project-file-drop'
      );

      const attachedFiles: Array<{ name: string; type: string; size: number }> = [];
      const insertedTexts: string[] = [];
      let supportsUpload = true;

      const fakeAdapter = {
        name: 'MockDropAdapter',
        version: '1.0.0',
        hostnames: ['gemini.google.com'],
        capabilities: ['text-insertion', 'file-attachment'],
        supportsFileUpload: () => supportsUpload,
        attachFile: async (file: File) => {
          attachedFiles.push({ name: file.name, type: file.type, size: file.size });
          return true;
        },
        insertText: async (text: string) => {
          insertedTexts.push(text);
          return true;
        },
      };

      const spy = vi.spyOn(pluginRegistry, 'getActivePlugin').mockReturnValue(fakeAdapter as never);

      try {
        const dragListeners: Array<(state: ChatProjectDragStateDto | null) => void> = [];
        const dropCalls: string[] = [];
        let dropPayload: ChatProjectFileDropResult = {
          ok: true,
          projectName: 'demo-repo',
          relativePath: 'src/app.ts',
          name: 'app.ts',
          kind: 'file',
          mimeType: 'text/typescript',
          bytesBase64: Buffer.from('export const ok = true;\n', 'utf8').toString('base64'),
          size: 24,
        };

        const bridgeApi: ChatIpcBridgeApi = {
          getSnapshot: async () => ({}) as never,
          callTool: async () => ({ ok: true, durationMs: 1 }),
          reportAdapterStatus: () => {},
          reportInjectResult: () => {},
          dropProjectFile: async (token: string) => {
            dropCalls.push(token);
            return dropPayload;
          },
          onSnapshotUpdated: () => () => {},
          onInjectInstruction: () => () => {},
          onProjectDragStateChanged: listener => {
            dragListeners.push(listener);
            return () => {
              const idx = dragListeners.indexOf(listener);
              if (idx >= 0) dragListeners.splice(idx, 1);
            };
          },
        };

        const dispose = attachProjectFileDropTarget(bridgeApi);

        // 1. Main process signals drag start; dragover mounts overlay without innerHTML
        for (const fn of dragListeners) {
          fn({
            token: 'tok-123',
            projectName: 'demo-repo',
            relativePath: 'src/app.ts',
            name: 'app.ts',
            kind: 'file',
          });
        }

        const dragOverEvent = new dom.window.Event('dragover', { cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dragOverEvent, 'dataTransfer', {
          value: { dropEffect: 'none', getData: () => '' },
        });
        dom.window.dispatchEvent(dragOverEvent);

        const overlayHost = dom.window.document.getElementById('supercodex-project-drop-overlay');
        assert.ok(overlayHost, 'Drop overlay should be mounted during active project drag');
        expect(overlayHost.style.display).toBe('block');
        expect(overlayHost.shadowRoot?.textContent).toContain('demo-repo/src/app.ts');

        // 2. Drop event consumes dragToken and invokes adapter.attachFile
        const dropEvent = new dom.window.Event('drop', { cancelable: true }) as unknown as DragEvent;
        Object.defineProperty(dropEvent, 'dataTransfer', {
          value: {
            getData: (mime: string) => (mime === 'text/plain' ? `${PROJECT_FILE_DRAG_TOKEN_PREFIX}tok-123` : ''),
          },
        });
        dom.window.dispatchEvent(dropEvent);
        await new Promise(resolve => setTimeout(resolve, 20));

        expect(dropCalls).toEqual(['tok-123']);
        expect(attachedFiles).toEqual([{ name: 'app.ts', type: 'text/typescript', size: 24 }]);
        expect(overlayHost.style.display).toBe('none');

        // 3. Fallback to path reference when adapter does not support upload
        supportsUpload = false;
        const fallbackOutcome = await deliverDroppedProjectFile(dropPayload);
        expect(fallbackOutcome).toEqual({ ok: true, mode: 'reference' });
        expect(insertedTexts[0]).toContain('src/app.ts');
        expect(insertedTexts[0]).toContain('demo-repo');

        // 4. Folder drops always insert path reference
        supportsUpload = true;
        dropPayload = {
          ok: true,
          projectName: 'demo-repo',
          relativePath: 'src/components',
          name: 'components',
          kind: 'directory',
        };
        const dirOutcome = await deliverDroppedProjectFile(dropPayload);
        expect(dirOutcome).toEqual({ ok: true, mode: 'reference' });
        expect(insertedTexts[1]).toContain('src/components');

        dispose();
        expect(dom.window.document.getElementById('supercodex-project-drop-overlay')).toBeNull();
      } finally {
        spy.mockRestore();
      }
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
        Element: prevElement,
        HTMLElement: prevHTMLElement,
        Node: prevNode,
        File: prevFile,
      });
      dom.window.close();
    }
  });
});
