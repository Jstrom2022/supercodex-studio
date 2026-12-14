// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Layered timeout budget for MCP tool calls so inner timeouts settle cleanly
 * before outer transport or UI-queue guards fire:
 *
 *   SDK callTool (120s) + post-error health check (8s) < IPC bridge (133s) < auto-exec queue (138s)
 */
export const MCP_TOOL_CALL_TIMEOUT_MS = 120_000;
export const MCP_HEALTH_PING_TIMEOUT_MS = 8_000;
export const MCP_TOOL_CALL_BRIDGE_TIMEOUT_MS = MCP_TOOL_CALL_TIMEOUT_MS + MCP_HEALTH_PING_TIMEOUT_MS + 5_000;
export const MCP_TOOL_CALL_SETTLE_TIMEOUT_MS = MCP_TOOL_CALL_BRIDGE_TIMEOUT_MS + 5_000;

export function isMcpTimeoutError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === 'object' && 'code' in error && (error as { code?: unknown }).code === -32001) {
    return true;
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /MCP error -32001\b|request timed out|timed out after \d+/i.test(message);
}

export function formatMcpToolTimeoutMessage(toolName: string, timeoutMs: number): string {
  const secs = Math.round(timeoutMs / 1000);
  return (
    `Tool "${toolName}" timed out after ${secs}s waiting for the upstream MCP server. ` +
    `The upstream connection remains healthy; if this was a long-running command or WebCodex job, ` +
    `inspect its status with observe_jobs or narrow the scope before retrying.`
  );
}
