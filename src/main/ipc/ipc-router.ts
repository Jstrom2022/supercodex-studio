// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import type { IpcRole } from '@shared';
import type { LogManager } from '../storage/log-manager';

export interface IpcRouterOptions {
  ipcMain: Pick<IpcMain, 'handle' | 'on' | 'removeHandler' | 'removeAllListeners'>;
  logManager?: LogManager;
}

export class IpcForbiddenError extends Error {
  readonly code = 'IPC_FORBIDDEN';

  constructor(channel: string, senderId: number, actualRole: IpcRole | 'unknown', allowedRoles: IpcRole[]) {
    super(
      `IPC_FORBIDDEN: sender=${senderId} (role=${actualRole}) attempted to invoke "${channel}" (allowed: ${allowedRoles.join(', ')})`,
    );
    this.name = 'IpcForbiddenError';
  }
}

/**
 * Three-way least-privilege IPC router (`shell` / `chat` / `preview`).
 *
 * Every registered channel verifies `event.sender.id` against the WebContents role map.
 * Any cross-privilege call (e.g., an untrusted AI web page attempting `shell:*`) is
 * immediately rejected with `IPC_FORBIDDEN` and recorded in the security audit log.
 */
export class IpcRouter {
  private readonly ipcMain: IpcRouterOptions['ipcMain'];
  private readonly logManager?: LogManager;
  private readonly roleMap = new Map<number, IpcRole>();
  private readonly registeredHandleChannels = new Set<string>();
  private readonly registeredOnChannels = new Set<string>();

  constructor(options: IpcRouterOptions) {
    this.ipcMain = options.ipcMain;
    this.logManager = options.logManager;
  }

  registerWebContentsRole(webContentsId: number, role: IpcRole): void {
    this.roleMap.set(webContentsId, role);
  }

  unregisterWebContents(webContentsId: number): void {
    this.roleMap.delete(webContentsId);
  }

  getWebContentsRole(webContentsId: number): IpcRole | undefined {
    return this.roleMap.get(webContentsId);
  }

  assertAllowed(channel: string, senderId: number, allowedRoles: IpcRole[]): IpcRole {
    const role = this.roleMap.get(senderId);
    if (!role || !allowedRoles.includes(role)) {
      const err = new IpcForbiddenError(channel, senderId, role ?? 'unknown', allowedRoles);
      this.logManager?.warn('studio-main', `[SECURITY] ${err.message}`);
      throw err;
    }
    return role;
  }

  handle<TArgs extends unknown[], TResult>(
    channel: string,
    allowedRoles: IpcRole[],
    handler: (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> | TResult,
  ): void {
    if (this.registeredHandleChannels.has(channel)) {
      this.ipcMain.removeHandler(channel);
    }
    this.registeredHandleChannels.add(channel);
    this.ipcMain.handle(channel, async (event, ...args) => {
      this.assertAllowed(channel, event.sender.id, allowedRoles);
      return handler(event, ...(args as TArgs));
    });
  }

  on<TArgs extends unknown[]>(
    channel: string,
    allowedRoles: IpcRole[],
    listener: (event: IpcMainEvent, ...args: TArgs) => void,
  ): void {
    this.registeredOnChannels.add(channel);
    this.ipcMain.on(channel, (event, ...args) => {
      try {
        this.assertAllowed(channel, event.sender.id, allowedRoles);
      } catch {
        return;
      }
      listener(event, ...(args as TArgs));
    });
  }

  dispose(): void {
    for (const channel of this.registeredHandleChannels) {
      this.ipcMain.removeHandler(channel);
    }
    for (const channel of this.registeredOnChannels) {
      this.ipcMain.removeAllListeners(channel);
    }
    this.registeredHandleChannels.clear();
    this.registeredOnChannels.clear();
    this.roleMap.clear();
  }
}
