// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  createLogger,
  getLocale,
  PROJECT_FILE_DRAG_TOKEN_PREFIX,
  t,
  type ChatIpcBridgeApi,
  type ChatProjectDragStateDto,
  type ChatProjectFileDropResult,
} from '@shared';
import { pluginRegistry } from '../plugins';

const logger = createLogger('ProjectFileDrop');
const OVERLAY_HOST_ID = 'supercodex-project-drop-overlay';

function decodeBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  if (!base64) return new Uint8Array(new ArrayBuffer(0));
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(new ArrayBuffer(len));
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function extractDragTokenFromEvent(
  event: DragEvent,
  activeState: ChatProjectDragStateDto | null,
): string | null {
  try {
    const plain = event.dataTransfer?.getData('text/plain') ?? '';
    if (plain.startsWith(PROJECT_FILE_DRAG_TOKEN_PREFIX)) {
      const parsed = plain.slice(PROJECT_FILE_DRAG_TOKEN_PREFIX.length).trim();
      if (parsed) return parsed;
    }
  } catch {
    // Ignore restricted dataTransfer access during drag events
  }
  return activeState?.token ?? null;
}

function buildReferenceFallbackText(
  projectName: string,
  relativePath: string,
  kind: 'file' | 'directory',
): string {
  const isZh = getLocale() === 'zh-CN';
  if (isZh) {
    const targetNoun = kind === 'directory' ? '文件夹' : '文件';
    return `请参考本地项目 \`${projectName}\` 中的${targetNoun} \`${relativePath}\`：`;
  }
  const targetNoun = kind === 'directory' ? 'folder' : 'file';
  return `Please refer to ${targetNoun} \`${relativePath}\` in project \`${projectName}\`:`;
}

class ProjectDropOverlay {
  private host: HTMLDivElement | null = null;
  private titleEl: HTMLDivElement | null = null;
  private pathEl: HTMLDivElement | null = null;
  private hintEl: HTMLDivElement | null = null;

  private ensureMounted(): void {
    if (this.host && this.host.isConnected) return;
    const existing = document.getElementById(OVERLAY_HOST_ID);
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.id = OVERLAY_HOST_ID;
    host.style.position = 'fixed';
    host.style.inset = '0';
    host.style.zIndex = '2147483647';
    host.style.pointerEvents = 'none';
    host.style.display = 'none';

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      .backdrop {
        position: fixed;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        background: rgba(15, 23, 42, 0.36);
        backdrop-filter: blur(4px);
        -webkit-backdrop-filter: blur(4px);
        box-sizing: border-box;
        padding: 20px;
      }
      .card {
        max-width: 420px;
        width: 100%;
        padding: 20px 24px;
        border-radius: 16px;
        border: 2px dashed rgba(91, 141, 239, 0.78);
        background: rgba(23, 24, 30, 0.92);
        color: #f2f3f6;
        box-shadow: 0 20px 50px rgba(0, 0, 0, 0.45);
        text-align: center;
        font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', 'PingFang SC', sans-serif;
      }
      .title {
        font-size: 14px;
        font-weight: 600;
        color: #f2f3f6;
        margin-bottom: 6px;
        word-break: break-word;
      }
      .path {
        font-size: 11.5px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        color: #9bc0ff;
        background: rgba(91, 141, 239, 0.14);
        border: 1px solid rgba(91, 141, 239, 0.3);
        border-radius: 8px;
        padding: 4px 10px;
        display: inline-block;
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        margin-bottom: 8px;
      }
      .hint {
        font-size: 11.5px;
        color: #a4a7b4;
        line-height: 1.45;
      }
    `;

    const backdrop = document.createElement('div');
    backdrop.className = 'backdrop';
    const card = document.createElement('div');
    card.className = 'card';

    const titleEl = document.createElement('div');
    titleEl.className = 'title';
    const pathEl = document.createElement('div');
    pathEl.className = 'path';
    const hintEl = document.createElement('div');
    hintEl.className = 'hint';

    card.appendChild(titleEl);
    card.appendChild(pathEl);
    card.appendChild(hintEl);
    backdrop.appendChild(card);
    shadow.appendChild(style);
    shadow.appendChild(backdrop);
    (document.body || document.documentElement).appendChild(host);

    this.host = host;
    this.titleEl = titleEl;
    this.pathEl = pathEl;
    this.hintEl = hintEl;
  }

  show(state: ChatProjectDragStateDto): void {
    this.ensureMounted();
    if (!this.host || !this.titleEl || !this.pathEl || !this.hintEl) return;
    this.titleEl.textContent = t('studio.files.dropToChatTitle', { name: state.name });
    this.pathEl.textContent = `${state.projectName}/${state.relativePath}`;
    this.hintEl.textContent =
      state.kind === 'directory'
        ? t('studio.files.dropToChatFolderHint')
        : t('studio.files.dropToChatFileHint');
    this.host.style.display = 'block';
  }

  hide(): void {
    if (this.host) {
      this.host.style.display = 'none';
    }
  }

  destroy(): void {
    if (this.host) {
      this.host.remove();
      this.host = null;
      this.titleEl = null;
      this.pathEl = null;
      this.hintEl = null;
    }
  }
}

export async function deliverDroppedProjectFile(
  result: ChatProjectFileDropResult,
): Promise<{ ok: boolean; mode: 'attached' | 'reference' | 'none'; error?: string }> {
  if (!result.ok || !result.projectName || !result.relativePath || !result.name || !result.kind) {
    return { ok: false, mode: 'none', error: result.error || 'Invalid dropped project file payload.' };
  }

  const adapter = pluginRegistry.getActivePlugin();
  if (!adapter) {
    logger.warn('No active chat adapter available to receive dropped project file.');
    return { ok: false, mode: 'none', error: 'No active chat adapter available.' };
  }

  if (result.kind === 'file' && !result.tooLarge && typeof result.bytesBase64 === 'string') {
    const bytes = decodeBase64ToUint8Array(result.bytesBase64);
    if (bytes.byteLength > 0 && typeof adapter.attachFile === 'function') {
      const maybeUploadChecker = adapter as { supportsFileUpload?: () => boolean };
      const supportsUpload =
        typeof maybeUploadChecker.supportsFileUpload === 'function'
          ? maybeUploadChecker.supportsFileUpload()
          : true;
      if (supportsUpload) {
        try {
          const file = new File([bytes], result.name, {
            type: result.mimeType || 'application/octet-stream',
            lastModified: Date.now(),
          });
          const attached = await adapter.attachFile(file);
          if (attached) {
            return { ok: true, mode: 'attached' };
          }
        } catch (err) {
          logger.warn('Adapter attachFile failed for dropped project file; falling back to reference:', err);
        }
      }
    }
  }

  if (typeof adapter.insertText === 'function') {
    const refText = buildReferenceFallbackText(result.projectName, result.relativePath, result.kind);
    const inserted = await adapter.insertText(refText, { source: 'unknown' });
    if (inserted) {
      return { ok: true, mode: 'reference' };
    }
  }

  return { ok: false, mode: 'none', error: 'Active adapter could neither attach file nor insert reference.' };
}

export function attachProjectFileDropTarget(bridgeApi: ChatIpcBridgeApi): () => void {
  const overlay = new ProjectDropOverlay();
  let activeDragState: ChatProjectDragStateDto | null = null;

  const unsubDragState = bridgeApi.onProjectDragStateChanged(nextState => {
    activeDragState = nextState;
    if (!nextState) {
      overlay.hide();
    }
  });

  const handleDragEnter = (event: DragEvent) => {
    if (!activeDragState) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    overlay.show(activeDragState);
  };

  const handleDragOver = (event: DragEvent) => {
    if (!activeDragState) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    overlay.show(activeDragState);
  };

  const handleDragLeave = (event: DragEvent) => {
    if (!activeDragState) return;
    const outOfBounds =
      event.relatedTarget === null ||
      event.clientX <= 0 ||
      event.clientY <= 0 ||
      event.clientX >= window.innerWidth ||
      event.clientY >= window.innerHeight;
    if (outOfBounds) {
      overlay.hide();
    }
  };

  const handleDrop = (event: DragEvent) => {
    const token = extractDragTokenFromEvent(event, activeDragState);
    if (!token) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    overlay.hide();
    activeDragState = null;

    void bridgeApi
      .dropProjectFile(token)
      .then(result => deliverDroppedProjectFile(result))
      .then(outcome => {
        if (!outcome.ok) {
          logger.warn('Project file drop delivery did not succeed:', outcome.error);
        }
      })
      .catch(err => {
        logger.error('Failed to process dropped project file:', err);
      });
  };

  window.addEventListener('dragenter', handleDragEnter, true);
  window.addEventListener('dragover', handleDragOver, true);
  window.addEventListener('dragleave', handleDragLeave, true);
  window.addEventListener('drop', handleDrop, true);

  return () => {
    unsubDragState();
    window.removeEventListener('dragenter', handleDragEnter, true);
    window.removeEventListener('dragover', handleDragOver, true);
    window.removeEventListener('dragleave', handleDragLeave, true);
    window.removeEventListener('drop', handleDrop, true);
    overlay.destroy();
  };
}
