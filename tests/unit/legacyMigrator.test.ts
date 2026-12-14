// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { McpUpstreamConfig, WorkspaceProject } from '@shared';
import { LegacyMigrator, parseAllowedRootsFromToml } from '@main/migration/legacy-migrator';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-legacy-test-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('LegacyMigrator detection, safe import & service teardown', () => {
  it('parses allowed_roots arrays from legacy runner.toml', () => {
    const roots = parseAllowedRootsFromToml(`
      [policy]
      allowed_roots = [
        "/Users/dev/proj-a",
        "/Users/dev/proj-b"
      ]
    `);
    expect(roots).toEqual(['/Users/dev/proj-a', '/Users/dev/proj-b']);
  });

  it('detects legacy LaunchAgents + runner.toml + proxy JSON, imports non-webcodex upstreams & projects, and disables plists', async () => {
    const fakeHome = makeTmpDir();
    const sampleProj = path.join(fakeHome, 'my-repo');
    fs.mkdirSync(sampleProj, { recursive: true });

    // Create fake LaunchAgent plist
    const agentsDir = path.join(fakeHome, 'Library', 'LaunchAgents');
    fs.mkdirSync(agentsDir, { recursive: true });
    const plistFile = path.join(agentsDir, 'com.mcpsuperassistant.webcodex.plist');
    fs.writeFileSync(plistFile, '<plist/>', 'utf8');

    // Create fake legacy webcodex runner.toml
    const xdgConfig = path.join(fakeHome, '.config');
    fs.mkdirSync(path.join(xdgConfig, 'webcodex'), { recursive: true });
    fs.writeFileSync(
      path.join(xdgConfig, 'webcodex', 'runner.toml'),
      `[policy]\nallowed_roots = ["${sampleProj}"]\n`,
      'utf8',
    );

    // Create fake legacy proxy json containing webcodex (must be skipped) + github (must be imported)
    fs.writeFileSync(
      path.join(xdgConfig, 'mcp-superassistant-webcodex.json'),
      JSON.stringify({
        mcpServers: {
          webcodex: { type: 'streamable-http', url: 'http://127.0.0.1:8787/mcp' },
          memory: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] },
        },
      }),
      'utf8',
    );

    const invokedCommands: string[] = [];
    const migrator = new LegacyMigrator(undefined, {
      platform: 'darwin',
      homeDir: fakeHome,
      xdgConfigHome: xdgConfig,
      localAppData: path.join(fakeHome, 'localappdata'),
      runCommand: async (file, args) => {
        invokedCommands.push(`${file} ${args.join(' ')}`);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });

    const detected = await migrator.detect();
    expect(detected.detected).toBe(true);
    expect(detected.discoveredProjects).toContain(sampleProj);
    expect(detected.discoveredMcpCount).toBe(1);

    const addedProjects: WorkspaceProject[] = [];
    const addedUpstreams: Array<{ config: McpUpstreamConfig; secretToken?: string }> = [];

    const report = await migrator.executeMigration({
      importConfig: true,
      disableLegacy: true,
      existingProjects: [],
      existingUpstreams: [],
      onAddProjects: async list => {
        addedProjects.push(...list);
      },
      onAddUpstreams: async list => {
        addedUpstreams.push(...list);
      },
    });

    expect(report.importedProjects).toBe(1);
    expect(addedProjects[0]!.path).toBe(sampleProj);
    expect(report.importedUpstreams).toBe(1);
    expect(addedUpstreams[0]!.config.namespace).toBe('memory');
    expect(report.disabledServices).toHaveLength(1);
    expect(fs.existsSync(plistFile)).toBe(false);
    expect(invokedCommands.some(c => c.startsWith('launchctl bootout'))).toBe(true);
  });
});
