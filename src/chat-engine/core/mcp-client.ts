// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  contextBridge,
  isUndeliveredIpcError,
  type ContextBridgeError,
  type ContextBridgeErrorKind,
} from './context-bridge';
import { useConnectionStore } from '../stores/connection.store';
import { useToolStore } from '../stores/tool.store';
import { eventBus } from '../events/event-bus';
import type { ServerConfig, ConnectionStatus, Tool } from '../types/stores';
import { logMessage } from '../utils/helpers';
import { pluginRegistry } from '../plugins';
import { buildUnknownToolError, resolveMetaToolName, runMetaTool } from './metaTools';
import {
  buildLocalUnknownToolErrorMeta,
  classifyThrownToolError,
  isRecoverableToolErrorMeta,
  MCP_TOOL_CALL_BRIDGE_TIMEOUT_MS,
  type ChatEngineSnapshot,
  type McpToolErrorMeta,
} from '@shared';

const SCHEMA_HINT_TRIGGER = /invalid|requir|schema|argument|parameter|missing|must be|expected/i;

class McpClient {
  private static instance: McpClient | null = null;
  private isInitialized = false;

  private constructor() {
    this.initialize();
  }

  private initialize(): void {
    if (this.isInitialized) return;
    contextBridge.initialize();
    this.setupMessageListeners();
    this.isInitialized = true;
  }

  private setupMessageListeners(): void {
    contextBridge.onMessage('connection:status-changed', message => {
      const { status, error } = (message.payload ?? {}) as { status?: ConnectionStatus; error?: string };
      if (status) {
        this.handleConnectionStatusChange(status, error);
      }
    });

    contextBridge.onMessage('mcp:tool-update', message => {
      const payload = message.payload;
      const tools = Array.isArray(payload) ? payload : Array.isArray(payload?.tools) ? payload.tools : [];
      this.handleToolUpdate(tools);
    });

    contextBridge.onMessage('mcp:server-config-updated', message => {
      const { config } = (message.payload ?? {}) as { config?: Partial<ServerConfig> };
      if (config) {
        useConnectionStore.getState().setServerConfig(config);
      }
    });
  }

  /**
   * Applies an authoritative one-way state snapshot pushed from the Electron main process.
   */
  applySnapshot(snapshot: ChatEngineSnapshot): void {
    contextBridge.updateSnapshotCache(snapshot);

    const status: ConnectionStatus = snapshot.connected ? 'connected' : 'disconnected';
    const connStore = useConnectionStore.getState();
    if (connStore.status !== status) {
      if (status === 'connected') {
        connStore.setConnected(Date.now());
      } else {
        connStore.setDisconnected();
      }
      eventBus.emit('connection:status-changed', { status, error: undefined });
    }

    const normalizedTools: Tool[] = snapshot.tools.map(t => ({
      name: t.name,
      description: t.description || '',
      input_schema: t.inputSchema || {},
      schema: t.schemaJson || JSON.stringify(t.inputSchema || {}),
    }));

    const enabledSet = new Set(snapshot.tools.filter(t => t.enabled).map(t => t.name));

    useToolStore.setState({
      availableTools: normalizedTools,
      enabledTools: enabledSet,
      isLoadingEnablement: false,
    });

    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__mcpToolEnablement = Array.from(enabledSet);
      (window as unknown as Record<string, unknown>).__mcpAvailableToolNames = normalizedTools.map(t => t.name);
    }

    eventBus.emit('tool:list-updated', { tools: normalizedTools });
  }

  private handleConnectionStatusChange(status: ConnectionStatus, error?: string): void {
    const store = useConnectionStore.getState();
    switch (status) {
      case 'connected':
        store.setConnected(Date.now());
        eventBus.emit('connection:status-changed', { status, error: undefined });
        break;
      case 'reconnecting':
        store.startReconnecting();
        eventBus.emit('connection:status-changed', { status, error: undefined });
        break;
      case 'error':
        store.setDisconnected(error ?? 'Unknown connection error');
        eventBus.emit('connection:status-changed', { status, error: error ?? 'Unknown connection error' });
        break;
      case 'disconnected':
      default:
        store.setDisconnected(error);
        eventBus.emit('connection:status-changed', { status: 'disconnected', error });
    }
  }

  private handleToolUpdate(tools: any[]): void {
    const normalizedTools: Tool[] = tools.map(tool => ({
      name: tool.name,
      description: tool.description || '',
      input_schema: tool.input_schema || tool.inputSchema || tool.schema || {},
      schema: typeof tool.schema === 'string' ? tool.schema : JSON.stringify(tool.input_schema || tool.inputSchema || {}),
    }));

    useToolStore.getState().setAvailableTools(normalizedTools);
    eventBus.emit('tool:list-updated', { tools: normalizedTools });
  }

  async callTool(toolName: string, args: Record<string, unknown>): Promise<any> {
    if (!this.isInitialized) {
      this.initialize();
    }

    if (!toolName || typeof toolName !== 'string') {
      throw new Error('Tool name is required and must be a string');
    }

    const { availableTools, enabledTools, isLoadingEnablement } = useToolStore.getState();
    const resolvedMetaTool = resolveMetaToolName(toolName, availableTools);
    if (resolvedMetaTool) {
      logMessage(`[McpClient] Handling meta-tool locally: ${toolName} -> ${resolvedMetaTool}`);
      return runMetaTool(resolvedMetaTool, args || {});
    }

    const connectionStore = useConnectionStore.getState();
    if (!toolName.startsWith('browser_') && connectionStore.status !== 'connected') {
      throw new Error(
        `Not connected to MCP server. Current status: ${connectionStore.status}. Please check your connection.`,
      );
    }

    const unknownToolError = buildUnknownToolError(toolName, availableTools, enabledTools, isLoadingEnablement);
    if (unknownToolError) {
      logMessage(`[McpClient] Intercepted unknown tool locally: ${toolName}`);
      const error = new Error(unknownToolError);
      (error as Error & { toolErrorMeta?: McpToolErrorMeta }).toolErrorMeta =
        buildLocalUnknownToolErrorMeta(toolName);
      throw error;
    }

    const adapterName = pluginRegistry.getActivePlugin()?.name || 'unknown';
    const executionId = useToolStore.getState().startToolExecution(toolName, args);

    try {
      const result = await contextBridge.sendMessage(
        'background',
        'mcp:call-tool',
        { toolName, args, adapterName },
        {
          timeout: MCP_TOOL_CALL_BRIDGE_TIMEOUT_MS,
          retries: 1,
          shouldRetry: isUndeliveredIpcError,
        },
      );

      this.appendSchemaHint(toolName, result);
      useToolStore.getState().completeToolExecution(executionId, result, 'success');
      eventBus.emit('tool:execution-completed', {
        execution: {
          id: executionId,
          toolName,
          parameters: args,
          result,
          timestamp: Date.now(),
          status: 'success' as const,
        },
      });
      return result;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      useToolStore.getState().completeToolExecution(executionId, null, 'error', errorMessage);
      eventBus.emit('tool:execution-failed', {
        toolName,
        error: errorMessage,
        callId: executionId,
      });

      const errorMeta =
        (error as Error & { toolErrorMeta?: McpToolErrorMeta }).toolErrorMeta ??
        (toolName.startsWith('browser_') ? undefined : classifyThrownToolError(error)) ??
        undefined;
      const bridgeErrorKind = (error as ContextBridgeError)?.bridgeErrorKind;

      if (this.isConnectionError(errorMessage, { errorMeta, bridgeErrorKind })) {
        connectionStore.setDisconnected(`Tool call failed: ${errorMessage}`);
      }

      const failedTool = useToolStore.getState().availableTools.find(x => x.name === toolName);
      if (failedTool && SCHEMA_HINT_TRIGGER.test(errorMessage)) {
        const enriched = new Error(
          `${errorMessage}\n\nExpected input_schema for ${toolName}:\n` +
            JSON.stringify(failedTool.input_schema, null, 2),
        );
        if (errorMeta) (enriched as Error & { toolErrorMeta?: McpToolErrorMeta }).toolErrorMeta = errorMeta;
        throw enriched;
      }

      if (errorMeta && !(error as Error & { toolErrorMeta?: McpToolErrorMeta }).toolErrorMeta) {
        (error as Error & { toolErrorMeta?: McpToolErrorMeta }).toolErrorMeta = errorMeta;
      }
      throw error;
    }
  }

  private appendSchemaHint(toolName: string, result: any): void {
    const item = Array.isArray(result?.content)
      ? result.content.find((c: any) => c?.type === 'text' && typeof c.text === 'string')
      : undefined;
    if (!item) return;
    const text: string = item.text;
    const looksLikeError =
      result?.isError === true || text.startsWith('Error') || text.startsWith(`${toolName} `);
    if (!looksLikeError || text.length > 600 || text.includes('Expected input_schema')) return;
    if (!SCHEMA_HINT_TRIGGER.test(text)) return;
    const tool = useToolStore.getState().availableTools.find(t => t.name === toolName);
    if (!tool) return;
    item.text = `${text}\n\nExpected input_schema for ${toolName}:\n${JSON.stringify(tool.input_schema, null, 2)}`;
  }

  private isConnectionError(
    errorMessage: string,
    context?: { errorMeta?: McpToolErrorMeta; bridgeErrorKind?: ContextBridgeErrorKind },
  ): boolean {
    if (context?.bridgeErrorKind === 'timeout' || context?.bridgeErrorKind === 'ipc_error' || context?.bridgeErrorKind === 'ipc_port_closed') {
      return false;
    }
    if (isRecoverableToolErrorMeta(context?.errorMeta)) return false;
    if (context?.errorMeta?.source === 'http' && context?.errorMeta?.httpStatus === 400) return false;
    if (/MCP error -32001\b/i.test(errorMessage)) return false;

    const connectionErrorPatterns = [
      /connection refused/i,
      /econnrefused/i,
      /etimedout/i,
      /network error/i,
      /server unavailable/i,
      /could not connect/i,
      /connection failed/i,
      /transport error/i,
      /fetch failed/i,
      /not connected to any mcp server/i,
    ];

    return connectionErrorPatterns.some(pattern => pattern.test(errorMessage));
  }

  async getAvailableTools(forceRefresh = false): Promise<Tool[]> {
    if (!this.isInitialized) this.initialize();
    const tools = await contextBridge.sendMessage(
      'background',
      'mcp:get-tools',
      { forceRefresh },
      { timeout: 10_000 },
    );
    const validatedTools = Array.isArray(tools) ? tools : [];
    const normalizedTools: Tool[] = validatedTools.map((tool: any) => ({
      name: tool.name,
      description: tool.description || '',
      input_schema: tool.input_schema || tool.inputSchema || tool.schema || {},
      schema: typeof tool.schema === 'string' ? tool.schema : JSON.stringify(tool.input_schema || tool.inputSchema || {}),
    }));
    useToolStore.getState().setAvailableTools(normalizedTools);
    return normalizedTools;
  }

  async forceReconnect(): Promise<boolean> {
    if (!this.isInitialized) this.initialize();
    const connectionStore = useConnectionStore.getState();
    connectionStore.startReconnecting();
    eventBus.emit('connection:status-changed', { status: 'reconnecting', error: undefined });
    const response = await contextBridge.sendMessage('background', 'mcp:force-reconnect', {}, { timeout: 25_000 });
    const isConnected = Boolean(response?.isConnected);
    if (isConnected) {
      connectionStore.setConnected(Date.now());
      eventBus.emit('connection:status-changed', { status: 'connected', error: undefined });
    } else {
      const errorMsg = response?.error || 'Reconnect attempt failed';
      connectionStore.setDisconnected(errorMsg);
      eventBus.emit('connection:status-changed', { status: 'disconnected', error: errorMsg });
    }
    return isConnected;
  }

  async getServerConfig(): Promise<ServerConfig> {
    if (!this.isInitialized) this.initialize();
    return contextBridge.sendMessage('background', 'mcp:get-server-config', {}, { timeout: 5_000, retries: 1 });
  }

  async getCurrentConnectionStatus(): Promise<{ status: string; isConnected: boolean; timestamp: number }> {
    if (!this.isInitialized) this.initialize();
    return contextBridge.sendMessage('background', 'mcp:get-connection-status', {}, { timeout: 5_000, retries: 1 });
  }

  async forceConnectionStatusCheck(): Promise<boolean> {
    const res = await this.getCurrentConnectionStatus();
    const connected = Boolean(res?.isConnected);
    const store = useConnectionStore.getState();
    if (connected) {
      store.setConnected(Date.now());
    } else {
      store.setDisconnected();
    }
    return connected;
  }

  async updateServerConfig(config: Partial<ServerConfig>): Promise<boolean> {
    useConnectionStore.getState().setServerConfig(config);
    return true;
  }

  getConnectionStatus(): ConnectionStatus {
    return useConnectionStore.getState().status;
  }

  isReady(): boolean {
    return this.isInitialized;
  }

  cleanup(): void {
    this.isInitialized = false;
  }

  static getInstance(): McpClient {
    if (!McpClient.instance) {
      McpClient.instance = new McpClient();
    }
    return McpClient.instance;
  }
}

export const mcpClient = McpClient.getInstance();
export { McpClient };
export default mcpClient;
