// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  buildActiveWorkspaceSwitchNotice,
  buildWorkspaceProjectContext,
} from '@shared';
import {
  annotateListProjectsResult,
  resolveWebCodexProjectArgs,
  type WorkspaceRoutingContext,
} from '@main/mcp-hub/unified-mcp-hub';

describe('Active Working Directory Routing & Context Generation', () => {
  const projA = {
    id: 'proj-aaaa',
    name: 'VibeDeck',
    ref: 'studio-dev1:proj-aaaa',
    path: '/Users/dev/VibeDeck',
    isDefault: false,
    readOnly: false,
  };
  const projB = {
    id: 'proj-bbbb',
    name: 'muse2api-extension',
    ref: 'studio-dev1:proj-bbbb',
    path: '/Users/dev/muse2api-extension',
    isDefault: true,
    readOnly: false,
  };
  const workspace: WorkspaceRoutingContext = {
    activeProject: projB,
    projects: [projA, projB],
  };

  const readFilesSchema = {
    type: 'object',
    properties: {
      project: { type: 'string' },
      items: { type: 'array' },
    },
  };

  const listProjectsSchema = {
    type: 'object',
    properties: {},
  };

  it('defaults omitted or placeholder project arguments to the active working directory', () => {
    expect(
      resolveWebCodexProjectArgs(readFilesSchema, { items: [{ path: 'package.json' }] }, workspace),
    ).toEqual({
      project: 'studio-dev1:proj-bbbb',
      items: [{ path: 'package.json' }],
    });

    for (const placeholder of ['', '.', 'default', 'current']) {
      expect(
        resolveWebCodexProjectArgs(readFilesSchema, { project: placeholder }, workspace),
      ).toEqual({ project: 'studio-dev1:proj-bbbb' });
    }
  });

  it('normalizes project folder name, bare id, or filesystem path to canonical WebCodex ref', () => {
    expect(
      resolveWebCodexProjectArgs(readFilesSchema, { project: 'muse2api-extension' }, workspace),
    ).toEqual({ project: 'studio-dev1:proj-bbbb' });

    expect(
      resolveWebCodexProjectArgs(readFilesSchema, { project: 'proj-aaaa' }, workspace),
    ).toEqual({ project: 'studio-dev1:proj-aaaa' });

    expect(
      resolveWebCodexProjectArgs(readFilesSchema, { project: '/Users/dev/VibeDeck' }, workspace),
    ).toEqual({ project: 'studio-dev1:proj-aaaa' });
  });

  it('preserves explicit cross-project refs and leaves tools without a project field untouched', () => {
    expect(
      resolveWebCodexProjectArgs(readFilesSchema, { project: 'studio-dev1:proj-aaaa' }, workspace),
    ).toEqual({ project: 'studio-dev1:proj-aaaa' });

    expect(resolveWebCodexProjectArgs(listProjectsSchema, {}, workspace)).toEqual({});
  });

  it('appends active working directory annotation to list_projects MCP result without corrupting original JSON block', () => {
    const rawResult = {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ projects: [{ id: projA.ref }, { id: projB.ref }] }),
        },
      ],
    };

    const annotated = annotateListProjectsResult(rawResult, projB) as {
      content: Array<{ type: string; text: string }>;
    };

    expect(annotated.content).toHaveLength(2);
    // Original JSON block remains valid JSON
    expect(() => JSON.parse(annotated.content[0]!.text)).not.toThrow();
    expect(annotated.content[1]!.text).toContain('Active Working Directory');
    expect(annotated.content[1]!.text).toContain('muse2api-extension');
    expect(annotated.content[1]!.text).toContain('studio-dev1:proj-bbbb');
  });

  it('emits active working directory and ref in workspace prompt context & switch notice', () => {
    const tools = [
      { name: 'list_projects' },
      { name: 'read_files' },
      { name: 'run_shell' },
    ];
    const ctx = buildWorkspaceProjectContext(tools, [projA, projB]);
    expect(ctx).toContain('Active working directory: "muse2api-extension"');
    expect(ctx).toContain('studio-dev1:proj-bbbb');
    expect(ctx).toContain('target "muse2api-extension"');

    const switchNotice = buildActiveWorkspaceSwitchNotice(projB);
    expect(switchNotice).toContain('muse2api-extension');
    expect(switchNotice).toContain('studio-dev1:proj-bbbb');
  });
});
