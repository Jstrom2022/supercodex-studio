// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import type { PreviewConsoleEntry } from '@shared';

/**
 * Minimal-privilege preload for isolated local Preview WebContentsViews.
 * Captures page `console.warn`/`console.error`, runtime errors, and unhandled promise
 * rejections and streams them into the PreviewTabRegistry ring buffer in the main process.
 */
function formatArgs(args: unknown[]): string {
  return args
    .map(arg => {
      if (typeof arg === 'string') return arg;
      if (arg instanceof Error) return arg.stack || arg.message;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(' ')
    .slice(0, 2000);
}

function sendEntry(channel: string, level: 'warn' | 'error', message: string, source?: string): void {
  const entry: PreviewConsoleEntry = {
    level,
    message,
    timestamp: Date.now(),
    source,
  };
  try {
    ipcRenderer.send(channel, entry);
  } catch {
    // ignore when view is tearing down
  }
}

const origWarn = console.warn.bind(console);
console.warn = (...args: unknown[]) => {
  sendEntry(IPC_CHANNELS.PREVIEW_CONSOLE_LOG, 'warn', formatArgs(args));
  origWarn(...args);
};

const origError = console.error.bind(console);
console.error = (...args: unknown[]) => {
  sendEntry(IPC_CHANNELS.PREVIEW_CONSOLE_LOG, 'error', formatArgs(args));
  origError(...args);
};

window.addEventListener('error', event => {
  const msg = event.error instanceof Error ? event.error.stack || event.error.message : event.message;
  sendEntry(IPC_CHANNELS.PREVIEW_PAGE_ERROR, 'error', msg || 'Unknown page error', event.filename);
});

window.addEventListener('unhandledrejection', event => {
  const reason = event.reason instanceof Error ? event.reason.stack || event.reason.message : String(event.reason);
  sendEntry(IPC_CHANNELS.PREVIEW_PAGE_ERROR, 'error', `Unhandled rejection: ${reason}`);
});
