// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Desktop IPC Context Bridge for the Chat Engine.
 *
 * Replaces the legacy Chrome extension `chrome.runtime.sendMessage` bridge with
 * Electron's `ChatIpcBridgeApi` exposed from `chat-preload.ts` (zero `chrome.*` APIs).
 */

import { createLogger, type ChatEngineSnapshot, type ChatIpcBridgeApi, type McpToolErrorMeta } from '@shared';
import type { BaseMessage, ResponseMessage } from '../types/messages';

const logger = createLogger('ChatIpcBridge');

export type MessageOrigin = 'content' | 'background' | 'popup' | 'options';
export type MessageHandler = (message: BaseMessage, sender?: unknown) => Promise<unknown> | unknown;

export type ContextBridgeErrorKind =
  | 'timeout'
  | 'ipc_undelivered'
  | 'ipc_port_closed'
  | 'ipc_error'
  | 'remote_error';

export type ContextBridgeError = Error & {
  bridgeErrorKind?: ContextBridgeErrorKind;
  toolErrorMeta?: McpToolErrorMeta;
};

export interface SendMessageOptions {
  timeout?: number;
  retries?: number;
  retryDelay?: number;
  shouldRetry?: (error: Error) => boolean;
}

export const isUndeliveredIpcError = (error: Error): boolean =>
  (error as ContextBridgeError).bridgeErrorKind === 'ipc_undelivered';

export type CustomBridgeTransport = (
  type: string,
  payload: Record<string, unknown>,
) => Promise<ResponseMessage>;

function createBridgeError(
  message: string,
  kind: ContextBridgeErrorKind,
  toolErrorMeta?: McpToolErrorMeta,
): ContextBridgeError {
  const err = new Error(message) as ContextBridgeError;
  err.bridgeErrorKind = kind;
  if (toolErrorMeta) {
    err.toolErrorMeta = toolErrorMeta;
  }
  return err;
}

function classifyIpcTransportError(error: unknown): ContextBridgeError {
  if (error instanceof Error && (error as ContextBridgeError).bridgeErrorKind) {
    return error as ContextBridgeError;
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/receiving end does not exist|not ready|bridge unavailable/i.test(message)) {
    return createBridgeError(message, 'ipc_undelivered');
  }
  if (/channel closed|port closed|destroyed/i.test(message)) {
    return createBridgeError(message, 'ipc_port_closed');
  }
  return createBridgeError(message, 'ipc_error');
}

class ChatIpcBridge {
  private bridgeApi: ChatIpcBridgeApi | null = null;
  private customTransport: CustomBridgeTransport | null = null;
  private handlers = new Map<string, Set<MessageHandler>>();
  private initialized = false;
  private latestSnapshot: ChatEngineSnapshot | null = null;

  initialize(): void {
    if (this.initialized) return;
    this.initialized = true;

    if (typeof window !== 'undefined') {
      const maybeGlobal = (window as unknown as { __supercodexChat?: ChatIpcBridgeApi }).__supercodexChat;
      if (maybeGlobal && !this.bridgeApi) {
        this.bridgeApi = maybeGlobal;
      }
    }
  }

  bindBridge(api: ChatIpcBridgeApi | null): void {
    this.bridgeApi = api;
  }

  getBridge(): ChatIpcBridgeApi | null {
    if (!this.bridgeApi && typeof window !== 'undefined') {
      const maybeGlobal = (window as unknown as { __supercodexChat?: ChatIpcBridgeApi }).__supercodexChat;
      if (maybeGlobal) {
        this.bridgeApi = maybeGlobal;
      }
    }
    return this.bridgeApi;
  }

  /**
   * Test/harness hook: overrides transport for offline DOM regression suites without touching `chrome.*`.
   */
  setCustomTransport(transport: CustomBridgeTransport | null): void {
    this.customTransport = transport;
  }

  getCustomTransport(): CustomBridgeTransport | null {
    return this.customTransport;
  }

  updateSnapshotCache(snapshot: ChatEngineSnapshot): void {
    this.latestSnapshot = snapshot;
  }

  onMessage(type: string, handler: MessageHandler): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
      if (set && set.size === 0) {
        this.handlers.delete(type);
      }
    };
  }

  dispatchIncoming(type: string, payload: unknown): void {
    const set = this.handlers.get(type);
    if (!set) return;
    const message: BaseMessage = {
      type,
      payload,
      origin: 'background',
      timestamp: Date.now(),
    };
    for (const handler of set) {
      try {
        void handler(message);
      } catch (error) {
        logger.error(`Incoming message handler failed for ${type}:`, error);
      }
    }
  }

  async sendMessage<T = any>(
    _target: MessageOrigin,
    type: string,
    payload: Record<string, unknown> = {},
    options: SendMessageOptions = {},
  ): Promise<T> {
    const timeout = options.timeout ?? 15_000;
    const maxRetries = options.retries ?? 0;
    const retryDelay = options.retryDelay ?? 200;
    const shouldRetry = options.shouldRetry;

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await this.sendOnce<T>(type, payload, timeout);
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        lastError = error;

        const canRetry =
          attempt < maxRetries &&
          (shouldRetry ? shouldRetry(error) : (error as ContextBridgeError).bridgeErrorKind !== 'remote_error');

        if (!canRetry) {
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, retryDelay));
      }
    }

    throw lastError ?? createBridgeError(`IPC request failed: ${type}`, 'ipc_error');
  }

  private async sendOnce<T>(
    type: string,
    payload: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<T> {
    const execute = async (): Promise<T> => {
      if (this.customTransport) {
        const response = await this.customTransport(type, payload);
        return this.unwrapResponse<T>(response);
      }

      const api = this.getBridge();
      if (!api) {
        if (type === 'mcp:get-connection-status') {
          return {
            status: this.latestSnapshot?.connected ? 'connected' : 'disconnected',
            isConnected: Boolean(this.latestSnapshot?.connected),
            timestamp: Date.now(),
          } as T;
        }
        if (type === 'mcp:get-tools') {
          return (this.latestSnapshot?.tools ?? []) as T;
        }
        if (type === 'mcp:get-server-config') {
          return {
            uri: 'http://127.0.0.1:58240/mcp',
            connectionType: 'streamable-http',
            timeout: 120_000,
            retryAttempts: 1,
            retryDelay: 500,
          } as T;
        }
        if (type === 'mcp:heartbeat') {
          return {
            timestamp: Date.now(),
            isConnected: Boolean(this.latestSnapshot?.connected),
            receivedTimestamp: Date.now(),
          } as T;
        }
        throw createBridgeError('SuperCodex IPC bridge unavailable', 'ipc_undelivered');
      }

      switch (type) {
        case 'mcp:call-tool': {
          const toolName = String(payload.toolName ?? '');
          const args = (payload.args as Record<string, unknown>) ?? {};
          const res = await api.callTool({ name: toolName, args });
          if (!res.ok) {
            throw createBridgeError(
              res.error || `Tool call failed: ${toolName}`,
              'remote_error',
              res.errorMeta ?? undefined,
            );
          }
          return res.result as T;
        }

        case 'mcp:get-tools': {
          const snapshot = await api.getSnapshot();
          this.latestSnapshot = snapshot;
          return snapshot.tools.map(t => ({
            name: t.name,
            description: t.description,
            input_schema: t.inputSchema,
            schema: t.schemaJson,
          })) as T;
        }

        case 'mcp:get-connection-status': {
          const snapshot = await api.getSnapshot();
          this.latestSnapshot = snapshot;
          return {
            status: snapshot.connected ? 'connected' : 'disconnected',
            isConnected: snapshot.connected,
            timestamp: Date.now(),
          } as T;
        }

        case 'mcp:get-server-config': {
          return {
            uri: 'http://127.0.0.1:58240/mcp',
            connectionType: 'streamable-http',
            timeout: 120_000,
            retryAttempts: 1,
            retryDelay: 500,
          } as T;
        }

        case 'mcp:force-reconnect': {
          const snapshot = await api.getSnapshot();
          this.latestSnapshot = snapshot;
          return {
            isConnected: snapshot.connected,
          } as T;
        }

        case 'mcp:heartbeat': {
          const snapshot = this.latestSnapshot ?? (await api.getSnapshot());
          this.latestSnapshot = snapshot;
          return {
            timestamp: Date.now(),
            isConnected: snapshot.connected,
            receivedTimestamp: Date.now(),
          } as T;
        }

        default:
          return {} as T;
      }
    };

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      return await Promise.race([
        execute().catch(err => {
          throw classifyIpcTransportError(err);
        }),
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            reject(createBridgeError(`IPC request timed out after ${timeoutMs}ms (${type})`, 'timeout'));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private unwrapResponse<T>(response: ResponseMessage): T {
    if (!response) {
      throw createBridgeError('Empty IPC response', 'ipc_error');
    }
    if (response.success === false || response.error) {
      throw createBridgeError(
        response.error || 'IPC call failed',
        'remote_error',
        response.errorMeta ?? undefined,
      );
    }
    return response.payload as T;
  }

  cleanup(): void {
    this.handlers.clear();
    this.initialized = false;
  }
}

export const contextBridge = new ChatIpcBridge();
export { ChatIpcBridge };
export default contextBridge;
