// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  buildUnifiedToolCatalog,
  exportStandardMcpConfigJson,
  parseStandardMcpConfigJson,
} from '@main/mcp-hub/unified-mcp-hub';
import { computeWorkspaceBounds, PREVIEW_HEADER_HEIGHT, STATUS_BAR_HEIGHT, TOP_BAR_HEIGHT } from '@main/window/layout-math';

describe('UnifiedMcpHub deterministic routing & mcp-config.json interop', () => {
  it('keeps builtin WebCodex tools unprefixed and deterministically namespaces colliding external tools', () => {
    const { tools, routeTable } = buildUnifiedToolCatalog({
      builtinWebCodexTools: [
        { name: 'list_projects', description: 'Builtin list', inputSchema: {} },
        { name: 'read_files', description: 'Builtin read', inputSchema: {} },
      ],
      browserTools: [
        {
          name: 'browser_list_tabs',
          description: 'List preview tabs',
          inputSchema: {},
          schemaJson: '{}',
          sourceId: 'builtin:browser',
          sourceName: 'Preview Browser',
          sourceType: 'builtin-browser',
          originalName: 'browser_list_tabs',
          enabled: true,
        },
      ],
      externalUpstreams: [
        {
          id: 'ext:github',
          name: 'GitHub',
          namespace: 'github',
          tools: [
            { name: 'read_files', description: 'Collides with builtin', inputSchema: {} },
            { name: 'search', description: 'Collides with linear', inputSchema: {} },
            { name: 'create_pr', description: 'Unique external', inputSchema: {} },
          ],
        },
        {
          id: 'ext:linear',
          name: 'Linear',
          namespace: 'linear',
          tools: [{ name: 'search', description: 'Collides with github', inputSchema: {} }],
        },
      ],
      disabledTools: new Set(['create_pr']),
    });

    const names = tools.map(t => t.name);
    expect(names).toContain('list_projects');
    expect(names).toContain('read_files');
    expect(names).toContain('browser_list_tabs');
    expect(names).toContain('github__read_files');
    expect(names).toContain('github__search');
    expect(names).toContain('linear__search');
    expect(names).toContain('create_pr');

    // O(1) route verification
    expect(routeTable.get('read_files')).toEqual({
      sourceId: 'builtin:webcodex',
      sourceType: 'builtin-webcodex',
      originalName: 'read_files',
    });
    expect(routeTable.get('github__read_files')).toEqual({
      sourceId: 'ext:github',
      sourceType: 'external',
      originalName: 'read_files',
    });

    // Disabled tool flag preserved
    expect(tools.find(t => t.name === 'create_pr')?.enabled).toBe(false);
  });

  it('imports and exports standard Claude Desktop / Cursor mcp-config.json cleanly', () => {
    const raw = JSON.stringify({
      mcpServers: {
        memory: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-memory'],
        },
        remoteApi: {
          type: 'streamable-http',
          url: 'https://mcp.example.com/mcp',
          headers: {
            Authorization: 'Bearer secret_123',
            'X-Custom': 'val',
          },
        },
      },
    });

    const parsed = parseStandardMcpConfigJson(raw);
    expect(parsed.errors).toEqual([]);
    expect(parsed.upstreams).toHaveLength(2);
    expect(parsed.upstreams[0]!.config.transport).toBe('stdio');
    expect(parsed.upstreams[1]!.config.transport).toBe('streamable-http');
    expect(parsed.upstreams[1]!.secretToken).toBe('secret_123');
    // Bearer token extracted out of plaintext headers
    expect(parsed.upstreams[1]!.config.headers?.Authorization).toBeUndefined();

    const exported = exportStandardMcpConfigJson(parsed.upstreams.map(u => u.config));
    const reParsed = JSON.parse(exported) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(reParsed.mcpServers)).toEqual(['memory', 'remoteApi']);
  });
});

describe('WorkspaceWindow geometric bounds engine', () => {
  it('computes exact bounds with sidebar open, preview split, and modal occlusion hiding', () => {
    const normal = computeWorkspaceBounds({
      contentWidth: 1400,
      contentHeight: 900,
      sidebarCollapsed: false,
      sidebarWidth: 320,
      previewVisible: false,
      previewRatio: 0.42,
      hasActivePreview: false,
      modalOpen: false,
    });

    expect(normal.chatBounds).toEqual({
      x: 0,
      y: TOP_BAR_HEIGHT,
      width: 1080,
      height: 900 - TOP_BAR_HEIGHT - STATUS_BAR_HEIGHT,
    });
    expect(normal.previewBounds).toBeNull();

    const split = computeWorkspaceBounds({
      contentWidth: 1400,
      contentHeight: 900,
      sidebarCollapsed: false,
      sidebarWidth: 320,
      previewVisible: true,
      previewRatio: 0.4,
      hasActivePreview: true,
      modalOpen: false,
    });

    expect(split.chatBounds).not.toBeNull();
    expect(split.previewBounds).not.toBeNull();
    expect(split.previewBounds!.y).toBe(TOP_BAR_HEIGHT + PREVIEW_HEADER_HEIGHT);
    expect(split.chatBounds!.width + 1 + split.previewBounds!.width).toBe(1080);

    const modal = computeWorkspaceBounds({
      contentWidth: 1400,
      contentHeight: 900,
      sidebarCollapsed: false,
      sidebarWidth: 320,
      previewVisible: true,
      previewRatio: 0.4,
      hasActivePreview: true,
      modalOpen: true,
    });
    expect(modal.chatBounds).toBeNull();
    expect(modal.previewBounds).toBeNull();
  });
});
