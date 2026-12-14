// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RunnerPolicyConfigSchema, type WorkspaceProject } from '@shared';
import {
  buildRunnerTomlContent,
  parseRunnerTomlCredentials,
  readGitBranch,
  syncWebCodexRunnerConfig,
  validateProjectPath,
} from '@main/runtime/config-renderer';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-cfg-render-'));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('ConfigRenderer & Project Path Security', () => {
  it('blocks filesystem root, home directory, and sensitive system paths', () => {
    expect(validateProjectPath('/').ok).toBe(false);
    expect(validateProjectPath('/').errorCode).toBe('DANGEROUS_PATH');

    expect(validateProjectPath(os.homedir()).ok).toBe(false);
    expect(validateProjectPath(os.homedir()).errorCode).toBe('DANGEROUS_PATH');

    if (process.platform !== 'win32' && fs.existsSync('/etc')) {
      expect(validateProjectPath('/etc').ok).toBe(false);
      expect(validateProjectPath('/etc').errorCode).toBe('DANGEROUS_PATH');
    }

    const validProj = makeTmpDir();
    const res = validateProjectPath(validProj);
    expect(res.ok).toBe(true);
    expect(res.normalizedPath).toBe(validProj);
  });

  it('never inserts home directory when projects list is empty and enforces readOnlySafeMode', () => {
    const policy = RunnerPolicyConfigSchema.parse({ readOnlySafeMode: true });
    const toml = buildRunnerTomlContent({
      serverUrl: 'http://127.0.0.1:58240',
      runnerToken: 'wc_agent_test',
      deviceId: 'studio-abc',
      deviceName: 'studio-local',
      projectRegistryDir: '/tmp/reg',
      projects: [],
      policy,
    });

    expect(toml).toContain('client_id = "studio-abc"');
    expect(toml).toContain('display_name = "studio-local"');
    expect(toml).toContain('owner = "studio"');
    expect(toml).toContain('transport = "websocket"');
    expect(toml).toContain('allowed_roots = []');
    expect(toml).toContain('shell = false');
    expect(toml).toContain('file_write = false');
    expect(toml).toContain('allow_raw_shell = false');
    expect(toml).not.toContain(os.homedir());
  });

  it('syncs project-registry/*.toml atomically and prunes deleted projects', () => {
    const dir = makeTmpDir();
    const regDir = path.join(dir, 'project-registry');
    const runnerFile = path.join(dir, 'runner.toml');

    const projA: WorkspaceProject = {
      id: 'proj-alpha',
      name: 'Alpha',
      path: path.join(dir, 'alpha'),
      isDefault: true,
      readOnly: false,
      addedAt: new Date().toISOString(),
    };
    const projB: WorkspaceProject = {
      id: 'proj-beta',
      name: 'Beta',
      path: path.join(dir, 'beta'),
      isDefault: false,
      readOnly: true,
      addedAt: new Date().toISOString(),
    };

    const policy = RunnerPolicyConfigSchema.parse({});
    syncWebCodexRunnerConfig(runnerFile, {
      serverUrl: 'http://127.0.0.1:58240',
      runnerToken: 'wc_agent_xyz',
      deviceId: 'dev-1',
      deviceName: 'local',
      projectRegistryDir: regDir,
      projects: [projA, projB],
      policy,
    });

    expect(fs.existsSync(path.join(regDir, 'proj-alpha.toml'))).toBe(true);
    expect(fs.readFileSync(path.join(regDir, 'proj-alpha.toml'), 'utf8')).toContain('allow_patch = true');
    expect(fs.readFileSync(path.join(regDir, 'proj-beta.toml'), 'utf8')).toContain('allow_patch = false');

    const parsed = parseRunnerTomlCredentials(runnerFile);
    expect(parsed.token).toBe('wc_agent_xyz');
    expect(parsed.deviceId).toBe('dev-1');

    // Remove projB -> its registry TOML must be pruned
    syncWebCodexRunnerConfig(runnerFile, {
      serverUrl: 'http://127.0.0.1:58240',
      runnerToken: 'wc_agent_xyz',
      deviceId: 'dev-1',
      deviceName: 'local',
      projectRegistryDir: regDir,
      projects: [projA],
      policy,
    });
    expect(fs.existsSync(path.join(regDir, 'proj-beta.toml'))).toBe(false);
  });

  it('reads Git branch from .git/HEAD without spawning subprocesses', () => {
    const repo = makeTmpDir();
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/feat/studio-v1\n', 'utf8');
    expect(readGitBranch(repo)).toBe('feat/studio-v1');
  });
});
