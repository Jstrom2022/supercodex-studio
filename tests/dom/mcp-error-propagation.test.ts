// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Bounded integration check for the desktop tool-call error metadata path:
 * main-process-shaped ResponseMessage -> production ChatIpcBridge ->
 * production mcpClient.callTool -> schema hint with authoritative metadata.
 */

import { contextBridge } from '@chat-engine/core/context-bridge';
import { mcpClient } from '@chat-engine/core/mcp-client';
import { useConnectionStore } from '@chat-engine/stores/connection.store';
import { useToolStore } from '@chat-engine/stores/tool.store';
import { classifyThrownToolError } from '@shared';

declare global {
  interface Window {
    __testResults?: Array<{ name: string; pass: boolean; error?: string }>;
    __testsDone?: boolean;
  }
}

const results: Array<{ name: string; pass: boolean; error?: string }> = [];
const assert = (cond: unknown, msg: string): void => {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
};

const runTest = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    results.push({ name, pass: true });
  } catch (error: any) {
    results.push({ name, pass: false, error: error?.stack || String(error) });
  }
};

const installTool = (): void => {
  useConnectionStore.setState(state => ({ ...state, status: 'connected' }));
  useToolStore.setState(state => ({
    ...state,
    availableTools: [
      {
        name: 'webcodex.run_shell',
        description: 'Run shell',
        schema: JSON.stringify({
          type: 'object',
          properties: { project: { type: 'string' }, command: { type: 'string' } },
          required: ['project', 'command'],
        }),
        input_schema: {
          type: 'object',
          properties: { project: { type: 'string' }, command: { type: 'string' } },
          required: ['project', 'command'],
        },
      },
    ] as any,
    enabledTools: new Set(['webcodex.run_shell']),
    isLoadingEnablement: false,
  }));
};

const makeSdk400 = (): Error => {
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 7,
    error: {
      code: -32602,
      message: 'Input validation error: invalid arguments; expected project, received project_id',
      data: { expected: { project: 'string' } },
    },
  });
  const error = new Error(`Streamable HTTP error: Error POSTing to endpoint: ${body}`) as Error & { code?: number };
  error.code = 400;
  return error;
};

const callWithResponse = async (
  response: Record<string, any>,
  toolName = 'webcodex.run_shell',
): Promise<{ result?: any; error?: any; calls: number }> => {
  let calls = 0;
  contextBridge.setCustomTransport(async type => {
    if (type !== 'mcp:call-tool') {
      return { type: `${type}:response`, payload: {}, success: true, origin: 'background', timestamp: Date.now() };
    }
    calls++;
    return response as any;
  });
  try {
    try {
      const result = await mcpClient.callTool(toolName, { project_id: '~p1', command: 'x' });
      return { result, calls };
    } catch (error) {
      return { error, calls };
    }
  } finally {
    contextBridge.setCustomTransport(null);
  }
};

async function main(): Promise<void> {
  await runTest('desktop ResponseMessage errorMeta survives ChatIpcBridge and mcpClient schema hint', async () => {
    installTool();
    const raw = makeSdk400();
    const meta = classifyThrownToolError(raw);
    assert(meta?.kind === 'invalid_params', 'the production classifier must classify the SDK-shaped 400');

    const { error, calls } = await callWithResponse({
      type: 'mcp:call-tool:response',
      error: raw.message,
      errorMeta: meta,
      success: false,
      origin: 'background',
      timestamp: Date.now(),
    });

    assert(!!error, 'mcpClient.callTool must reject');
    assert(calls === 1, `invalid_params must not be retried by the IPC bridge, got ${calls}`);
    assert(error.toolErrorMeta?.kind === 'invalid_params', 'authoritative kind must survive mcpClient');
    assert(error.toolErrorMeta?.code === -32602, 'JSON-RPC code must survive');
    assert(error.toolErrorMeta?.httpStatus === 400, 'HTTP status must survive');
    assert(String(error.message).includes('-32602'), 'native JSON-RPC error must be preserved');
    assert(String(error.message).includes('Expected input_schema'), 'schema hint must be appended with metadata intact');
  });

  await runTest('successful tool text mentioning errors is returned without any recovery classification', async () => {
    installTool();
    const { result, error } = await callWithResponse({
      type: 'mcp:call-tool:response',
      payload: {
        content: [{ type: 'text', text: 'Unknown tool 400 invalid arguments from project stdout' }],
        isError: false,
      },
      success: true,
      origin: 'background',
      timestamp: Date.now(),
    });
    assert(!error, 'successful text must not reject');
    assert(String(result?.content?.[0]?.text).includes('Unknown tool 400'), 'success text must be preserved');
  });

  await runTest('browser tool errors are not classified from their message text', async () => {
    installTool();
    const raw = makeSdk400();
    const { error } = await callWithResponse(
      {
        type: 'mcp:call-tool:response',
        error: raw.message,
        success: false,
        origin: 'background',
        timestamp: Date.now(),
      },
      'browser_read_tab',
    );
    assert(!!error, 'browser tool error must reject');
    assert(!error.toolErrorMeta, 'browser tool errors must not receive remote-tool recovery classification');
  });

  await runTest('MCP -32001 request timeout is not retried and does not falsely disconnect the client', async () => {
    installTool();
    const { error, calls } = await callWithResponse({
      type: 'mcp:call-tool:response',
      error: 'MCP error -32001: Request timed out',
      success: false,
      origin: 'background',
      timestamp: Date.now(),
    });
    assert(!!error, 'timeout must reject');
    assert(calls === 1, `timed-out tool call must not be retried, got ${calls}`);
    assert(
      useConnectionStore.getState().status === 'connected',
      `per-call timeout must keep connection connected, got ${useConnectionStore.getState().status}`,
    );
  });

  await runTest('non-400 tool runtime error is not retried and keeps the connection connected', async () => {
    installTool();
    const { error, calls } = await callWithResponse({
      type: 'mcp:call-tool:response',
      error: 'Command exited with code 1',
      success: false,
      origin: 'background',
      timestamp: Date.now(),
    });
    assert(!!error, 'runtime tool error must reject');
    assert(calls === 1, `runtime tool error must not be retried, got ${calls}`);
    assert(
      useConnectionStore.getState().status === 'connected',
      `runtime tool error must keep connection connected, got ${useConnectionStore.getState().status}`,
    );
  });

  await runTest('HTTP 400 -32602 mentioning timeout_secs and connection keeps the client connected', async () => {
    installTool();
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 9,
      error: {
        code: -32602,
        message: 'invalid arguments: timeout_secs and connection fields are invalid',
      },
    });
    const raw = new Error(`Streamable HTTP error: Error POSTing to endpoint: ${body}`) as Error & { code?: number };
    raw.code = 400;
    const meta = classifyThrownToolError(raw);
    assert(meta?.kind === 'invalid_params', '400 -32602 must classify as invalid_params');

    const { error, calls } = await callWithResponse({
      type: 'mcp:call-tool:response',
      error: raw.message,
      errorMeta: meta,
      success: false,
      origin: 'background',
      timestamp: Date.now(),
    });
    assert(!!error, 'structured 400 must reject');
    assert(calls === 1, `structured 400 must not be retried, got ${calls}`);
    assert(
      useConnectionStore.getState().status === 'connected',
      `structured 400 mentioning timeout_secs/connection must keep connection connected, got ${useConnectionStore.getState().status}`,
    );
  });

  await runTest('undelivered IPC bridge error retries mcp:call-tool once and succeeds', async () => {
    installTool();
    let calls = 0;
    contextBridge.setCustomTransport(async type => {
      if (type !== 'mcp:call-tool') {
        return { type: `${type}:response`, payload: {}, success: true, origin: 'background', timestamp: Date.now() };
      }
      calls++;
      if (calls === 1) {
        throw new Error('SuperCodex IPC bridge unavailable');
      }
      return {
        type: 'mcp:call-tool:response',
        payload: { content: [{ type: 'text', text: 'woke up ok' }], isError: false },
        success: true,
        origin: 'background',
        timestamp: Date.now(),
      };
    });
    try {
      const result = await mcpClient.callTool('webcodex.run_shell', { project: '~p1', command: 'echo ok' });
      assert(calls === 2, `undelivered IPC error should retry once (2 attempts), got ${calls}`);
      assert(result?.content?.[0]?.text === 'woke up ok', 'retry should return tool result');
      assert(useConnectionStore.getState().status === 'connected', 'client should remain connected');
    } finally {
      contextBridge.setCustomTransport(null);
    }
  });

  await runTest('ambiguous port-closed IPC error does not retry mcp:call-tool and does not disconnect', async () => {
    installTool();
    let calls = 0;
    contextBridge.setCustomTransport(async type => {
      if (type !== 'mcp:call-tool') {
        return { type: `${type}:response`, payload: {}, success: true, origin: 'background', timestamp: Date.now() };
      }
      calls++;
      throw new Error('The message channel closed before a response was received');
    });
    try {
      let caught: any;
      try {
        await mcpClient.callTool('webcodex.run_shell', { project: '~p1', command: 'echo ok' });
      } catch (error) {
        caught = error;
      }
      assert(!!caught, 'port-closed IPC error must reject');
      assert(calls === 1, `port-closed tool call must not be retried, got ${calls}`);
      assert(
        useConnectionStore.getState().status === 'connected',
        `port-closed IPC error must keep connection connected, got ${useConnectionStore.getState().status}`,
      );
    } finally {
      contextBridge.setCustomTransport(null);
    }
  });

  await runTest('genuine connection error still marks client disconnected without retrying tool execution', async () => {
    installTool();
    const { error, calls } = await callWithResponse({
      type: 'mcp:call-tool:response',
      error: 'connect ECONNREFUSED 127.0.0.1:58240',
      success: false,
      origin: 'background',
      timestamp: Date.now(),
    });
    assert(!!error, 'ECONNREFUSED must reject');
    assert(calls === 1, `connection error on tool call must not retry, got ${calls}`);
    assert(
      useConnectionStore.getState().status !== 'connected',
      `ECONNREFUSED should mark client disconnected/error, got ${useConnectionStore.getState().status}`,
    );
  });

  await runTest('control messages like getServerConfig still retry transient IPC failures', async () => {
    installTool();
    let calls = 0;
    contextBridge.setCustomTransport(async type => {
      if (type !== 'mcp:get-server-config') {
        return { type: `${type}:response`, payload: {}, success: true, origin: 'background', timestamp: Date.now() };
      }
      calls++;
      if (calls === 1) {
        throw new Error('The message port closed before a response was received.');
      }
      return {
        type: 'mcp:get-server-config:response',
        payload: { uri: 'http://127.0.0.1:58240/mcp', connectionType: 'streamable-http' },
        success: true,
        origin: 'background',
        timestamp: Date.now(),
      };
    });
    try {
      const cfg = await mcpClient.getServerConfig();
      assert(calls === 2, `control message should still retry transient IPC error, got ${calls}`);
      assert(cfg.uri === 'http://127.0.0.1:58240/mcp', 'control message should return config after retry');
    } finally {
      contextBridge.setCustomTransport(null);
    }
  });

  window.__testResults = results;
  window.__testsDone = true;
}

void main();
