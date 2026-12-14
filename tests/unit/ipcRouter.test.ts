// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '@shared';
import { IpcForbiddenError, IpcRouter } from '@main/ipc/ipc-router';

function createMockIpcMain() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const listeners = new Map<string, Array<(event: unknown, ...args: unknown[]) => void>>();

  return {
    handlers,
    listeners,
    ipcMain: {
      handle(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) {
        handlers.set(channel, fn);
      },
      on(channel: string, fn: (event: unknown, ...args: unknown[]) => void) {
        const list = listeners.get(channel) ?? [];
        list.push(fn);
        listeners.set(channel, list);
      },
      removeHandler(channel: string) {
        handlers.delete(channel);
      },
      removeAllListeners(channel: string) {
        listeners.delete(channel);
      },
    },
  };
}

describe('IpcRouter three-way least-privilege isolation', () => {
  it('blocks chat and preview webContents from invoking privileged shell:* channels', async () => {
    const mock = createMockIpcMain();
    const router = new IpcRouter({ ipcMain: mock.ipcMain as never });

    router.registerWebContentsRole(1, 'shell');
    router.registerWebContentsRole(2, 'chat');
    router.registerWebContentsRole(3, 'preview');

    router.handle(IPC_CHANNELS.SHELL_PROJECT_ADD_PATH, ['shell'], (_e, dir: string) => ({ added: dir }));
    router.handle(IPC_CHANNELS.CHAT_CALL_TOOL, ['chat'], (_e, name: string) => ({ called: name }));

    const shellHandler = mock.handlers.get(IPC_CHANNELS.SHELL_PROJECT_ADD_PATH)!;
    const chatHandler = mock.handlers.get(IPC_CHANNELS.CHAT_CALL_TOOL)!;

    // Allowed: shell -> shell:*
    await expect(shellHandler({ sender: { id: 1 } }, '/tmp/proj')).resolves.toEqual({ added: '/tmp/proj' });

    // Forbidden: chat -> shell:*
    await expect(shellHandler({ sender: { id: 2 } }, '/tmp/proj')).rejects.toThrow(IpcForbiddenError);

    // Forbidden: preview -> shell:*
    await expect(shellHandler({ sender: { id: 3 } }, '/tmp/proj')).rejects.toThrow(/IPC_FORBIDDEN/);

    // Forbidden: unregistered unknown sender
    await expect(shellHandler({ sender: { id: 999 } }, '/tmp/proj')).rejects.toThrow(/IPC_FORBIDDEN/);

    // Allowed: chat -> chat:call-tool
    await expect(chatHandler({ sender: { id: 2 } }, 'list_projects')).resolves.toEqual({
      called: 'list_projects',
    });

    // Forbidden: preview -> chat:call-tool
    await expect(chatHandler({ sender: { id: 3 } }, 'list_projects')).rejects.toThrow(/IPC_FORBIDDEN/);
  });

  it('drops unauthorized one-way ipcMain.on events silently without invoking handler', () => {
    const mock = createMockIpcMain();
    const router = new IpcRouter({ ipcMain: mock.ipcMain as never });
    router.registerWebContentsRole(10, 'preview');
    router.registerWebContentsRole(11, 'chat');

    const received: string[] = [];
    router.on(IPC_CHANNELS.PREVIEW_CONSOLE_LOG, ['preview'], (_e, msg: string) => {
      received.push(msg);
    });

    const listener = mock.listeners.get(IPC_CHANNELS.PREVIEW_CONSOLE_LOG)![0]!;
    listener({ sender: { id: 10 } }, 'valid preview log');
    listener({ sender: { id: 11 } }, 'forged chat log');

    expect(received).toEqual(['valid preview log']);
  });
});
