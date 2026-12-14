// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { WebSocketClientTransport } from '@modelcontextprotocol/sdk/client/websocket.js';
import {
  classifyThrownToolError,
  formatMcpToolTimeoutMessage,
  isMcpTimeoutError,
  MCP_HEALTH_PING_TIMEOUT_MS,
  MCP_TOOL_CALL_TIMEOUT_MS,
  type McpToolErrorMeta,
  type McpUpstreamConfig,
} from '@shared';
import type { LogManager } from '../storage/log-manager';

export interface RawUpstreamTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface UpstreamCallResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  errorMeta?: McpToolErrorMeta | null;
  durationMs: number;
}

export interface ResolvedUpstreamTarget {
  id: string;
  name: string;
  namespace: string;
  sourceType: 'builtin-webcodex' | 'external';
  transport: McpUpstreamConfig['transport'];
  enabled: boolean;
  url?: string;
  headers?: Record<string, string>;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
}

/**
 * Single MCP upstream client wrapping `@modelcontextprotocol/sdk` directly inside the
 * Electron Node.js main process (eliminating `@srbhptl39/mcp-superassistant-proxy`).
 *
 * Implements the 4-layer timeout & boundary error classification contract:
 * - Tool calls run with `MCP_TOOL_CALL_TIMEOUT_MS` (120s).
 * - Tool-layer errors (JSON-RPC `-32602` / `-32601` / HTTP 400 JSON-RPC) return `errorMeta`
 *   without disconnecting or pinging.
 * - Timeouts return actionable messages without disconnecting.
 * - Suspected transport errors trigger a single `MCP_HEALTH_PING_TIMEOUT_MS` (8s) probe;
 *   only when that probe fails is THIS upstream marked disconnected (isolated fault domain).
 */
export class UpstreamClient {
  readonly target: ResolvedUpstreamTarget;
  private readonly logManager?: LogManager;
  private readonly getChildEnv: () => Promise<NodeJS.ProcessEnv>;
  private client: Client | null = null;
  private transport:
    | StreamableHTTPClientTransport
    | StdioClientTransport
    | SSEClientTransport
    | WebSocketClientTransport
    | null = null;
  private connected = false;
  private lastError: string | null = null;
  private cachedTools: RawUpstreamTool[] = [];

  constructor(opts: {
    target: ResolvedUpstreamTarget;
    logManager?: LogManager;
    getChildEnv: () => Promise<NodeJS.ProcessEnv>;
  }) {
    this.target = opts.target;
    this.logManager = opts.logManager;
    this.getChildEnv = opts.getChildEnv;
  }

  isConnected(): boolean {
    return this.connected;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  getCachedTools(): RawUpstreamTool[] {
    return this.cachedTools;
  }

  async connect(): Promise<RawUpstreamTool[]> {
    await this.disconnect();

    if (!this.target.enabled) {
      this.connected = false;
      this.cachedTools = [];
      return [];
    }

    try {
      const client = new Client(
        { name: 'supercodex-studio', version: '1.0.0' },
        { capabilities: {} },
      );

      let transport:
        | StreamableHTTPClientTransport
        | StdioClientTransport
        | SSEClientTransport
        | WebSocketClientTransport;

      switch (this.target.transport) {
        case 'streamable-http': {
          if (!this.target.url) {
            throw new Error(`Upstream "${this.target.name}" requires a URL for streamable-http transport.`);
          }
          transport = new StreamableHTTPClientTransport(new URL(this.target.url), {
            requestInit: {
              headers: this.target.headers ?? {},
            },
          });
          break;
        }
        case 'stdio': {
          if (!this.target.command) {
            throw new Error(`Upstream "${this.target.name}" requires a command for stdio transport.`);
          }
          const baseEnv = await this.getChildEnv();
          const mergedEnv: Record<string, string> = {};
          for (const [k, v] of Object.entries({ ...baseEnv, ...(this.target.env ?? {}) })) {
            if (typeof v === 'string') mergedEnv[k] = v;
          }
          const stdio = new StdioClientTransport({
            command: this.target.command,
            args: this.target.args ?? [],
            cwd: this.target.cwd || undefined,
            env: mergedEnv,
            stderr: 'pipe',
          });
          stdio.stderr?.on('data', chunk => {
            this.logManager?.append('mcp-upstreams', `[${this.target.namespace}] ${String(chunk)}`);
          });
          transport = stdio;
          break;
        }
        case 'sse': {
          if (!this.target.url) {
            throw new Error(`Upstream "${this.target.name}" requires a URL for sse transport.`);
          }
          transport = new SSEClientTransport(new URL(this.target.url), {
            requestInit: {
              headers: this.target.headers ?? {},
            },
          });
          break;
        }
        case 'websocket': {
          if (!this.target.url) {
            throw new Error(`Upstream "${this.target.name}" requires a URL for websocket transport.`);
          }
          transport = new WebSocketClientTransport(new URL(this.target.url));
          break;
        }
      }

      await client.connect(transport);
      this.client = client;
      this.transport = transport;
      this.connected = true;
      this.lastError = null;

      await this.refreshTools();
      this.logManager?.info(
        'mcp-upstreams',
        `Connected MCP upstream "${this.target.name}" (${this.target.transport}), discovered ${this.cachedTools.length} tool(s).`,
      );
      return this.cachedTools;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.connected = false;
      this.lastError = msg;
      this.cachedTools = [];
      this.logManager?.error('mcp-upstreams', `Failed to connect upstream "${this.target.name}": ${msg}`);
      await this.disconnect();
      return [];
    }
  }

  async refreshTools(): Promise<RawUpstreamTool[]> {
    if (!this.client || !this.connected) return [];
    const list = await this.client.listTools(undefined, { timeout: 15_000 });
    this.cachedTools = (list.tools ?? []).map(t => ({
      name: t.name,
      description: t.description ?? '',
      inputSchema:
        t.inputSchema && typeof t.inputSchema === 'object'
          ? (t.inputSchema as Record<string, unknown>)
          : { type: 'object', properties: {} },
    }));
    return this.cachedTools;
  }

  private async probeHealth(): Promise<boolean> {
    if (!this.client) return false;
    try {
      await this.client.ping({ timeout: MCP_HEALTH_PING_TIMEOUT_MS });
      return true;
    } catch {
      try {
        await this.client.listTools(undefined, { timeout: MCP_HEALTH_PING_TIMEOUT_MS });
        return true;
      } catch {
        return false;
      }
    }
  }

  async callTool(originalName: string, args: Record<string, unknown>): Promise<UpstreamCallResult> {
    const start = Date.now();
    if (!this.client || !this.connected) {
      return {
        ok: false,
        error: `Upstream "${this.target.name}" is not connected.`,
        durationMs: Date.now() - start,
      };
    }

    try {
      const result = await this.client.callTool(
        { name: originalName, arguments: args },
        undefined,
        { timeout: MCP_TOOL_CALL_TIMEOUT_MS },
      );
      return {
        ok: true,
        result,
        durationMs: Date.now() - start,
      };
    } catch (err) {
      const durationMs = Date.now() - start;

      // 1. Trusted tool-layer JSON-RPC / validation errors never disconnect the client
      const meta = classifyThrownToolError(err);
      if (meta) {
        const message = err instanceof Error ? err.message : String(err);
        return { ok: false, error: message, errorMeta: meta, durationMs };
      }

      // 2. Timeouts preserve connection state and include job recovery hint
      if (isMcpTimeoutError(err)) {
        const msg = formatMcpToolTimeoutMessage(originalName, MCP_TOOL_CALL_TIMEOUT_MS);
        return { ok: false, error: msg, errorMeta: null, durationMs };
      }

      // 3. Suspected transport error: run bounded 8s health probe before flipping connection state
      const rawMessage = err instanceof Error ? err.message : String(err);
      const stillAlive = await this.probeHealth();
      if (!stillAlive) {
        this.connected = false;
        this.lastError = rawMessage;
        this.logManager?.warn(
          'mcp-upstreams',
          `Upstream "${this.target.name}" failed health probe after error: ${rawMessage}`,
        );
      }

      return {
        ok: false,
        error: rawMessage,
        errorMeta: null,
        durationMs,
      };
    }
  }

  async disconnect(): Promise<void> {
    const c = this.client;
    const t = this.transport;
    this.client = null;
    this.transport = null;
    this.connected = false;
    try {
      await c?.close();
    } catch {
      // ignore
    }
    try {
      await t?.close();
    } catch {
      // ignore
    }
  }
}
