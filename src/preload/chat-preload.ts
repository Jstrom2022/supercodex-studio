// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { ipcRenderer } from 'electron';
import {
  IPC_CHANNELS,
  isAuthPageUrl,
  isDedicatedAuthHost,
  isHttpPageUrl,
  type ChatEngineSnapshot,
  type ChatIpcBridgeApi,
  type ChatProjectDragStateDto,
  type ChatToolCallRequest,
  type InjectInstructionPayload,
} from '@shared';
import { bootstrapChatEngine } from '@chat-engine/index';

/**
 * Least-privilege preload for untrusted AI WebContentsViews (`sandbox: true`, `contextIsolation: true`).
 *
 * Notice:
 * - Does NOT expose any `shell:*` IPC API to the web page's Main World.
 * - Runs the ported MCP-SuperAssistant chat engine strictly inside the isolated preload context.
 * - Completely skips bootstrapping on non-HTTP(S) documents (e.g. `chrome-error://`, `data:`, `about:blank`)
 *   and on OAuth / SSO authentication pages (e.g. `accounts.google.com`)
 *   so error pages never throw opaque-origin storage errors and identity providers see a clean browser page.
 * - Only communicates with the main process via the least-privilege `chat:*` channels.
 */
const currentHref = typeof window !== 'undefined' ? window.location.href : '';
const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
const shouldSkipBootstrap =
  !isHttpPageUrl(currentHref) || isDedicatedAuthHost(currentHost) || isAuthPageUrl(currentHref);

if (!shouldSkipBootstrap) {
  const chatBridge: ChatIpcBridgeApi = {
    getSnapshot: () => ipcRenderer.invoke(IPC_CHANNELS.CHAT_GET_SNAPSHOT),
    callTool: (req: ChatToolCallRequest) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_CALL_TOOL, req),
    reportAdapterStatus: payload => {
      ipcRenderer.send(IPC_CHANNELS.CHAT_REPORT_ADAPTER_STATUS, payload);
    },
    reportInjectResult: payload => {
      ipcRenderer.send(IPC_CHANNELS.CHAT_INJECT_RESULT, payload);
    },
    dropProjectFile: (token: string) => ipcRenderer.invoke(IPC_CHANNELS.CHAT_DROP_PROJECT_FILE, token),
    onSnapshotUpdated: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, snapshot: ChatEngineSnapshot) => {
        listener(snapshot);
      };
      ipcRenderer.on(IPC_CHANNELS.PUSH_CHAT_SNAPSHOT_UPDATED, wrapped);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.PUSH_CHAT_SNAPSHOT_UPDATED, wrapped);
    },
    onInjectInstruction: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, payload: InjectInstructionPayload) => {
        listener(payload);
      };
      ipcRenderer.on(IPC_CHANNELS.PUSH_CHAT_INJECT_INSTRUCTION, wrapped);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.PUSH_CHAT_INJECT_INSTRUCTION, wrapped);
    },
    onProjectDragStateChanged: listener => {
      const wrapped = (_event: Electron.IpcRendererEvent, state: ChatProjectDragStateDto | null) => {
        listener(state);
      };
      ipcRenderer.on(IPC_CHANNELS.PUSH_CHAT_PROJECT_DRAG_STATE, wrapped);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.PUSH_CHAT_PROJECT_DRAG_STATE, wrapped);
    },
  };

  // Bootstrap chat engine inside the isolated preload world (never leaking privileged APIs into Main World).
  void bootstrapChatEngine(chatBridge);
}
