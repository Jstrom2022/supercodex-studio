// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ENV_BOUNDARY_MARKER = '__SUPERCODEX_ENV_BOUNDARY_9f8a__';

export function extractBetweenMarkers(raw: string, marker: string): string | null {
  const first = raw.indexOf(marker);
  if (first < 0) return null;
  const start = first + marker.length;
  const second = raw.indexOf(marker, start);
  if (second < 0) return null;
  return raw.slice(start, second);
}

export function dedupePathEntries(entries: string[], caseInsensitive = process.platform === 'win32'): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of entries) {
    const cleaned = raw.trim();
    if (!cleaned) continue;
    const key = caseInsensitive ? cleaned.toLowerCase() : cleaned;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

function execFileWithTimeout(
  file: string,
  args: string[],
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env,
      },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(String(stdout || ''));
      },
    );
    child.stdin?.end();
  });
}

async function readWindowsRegistryPath(fallbackPath: string): Promise<string> {
  const queries = [
    ['query', 'HKCU\\Environment', '/v', 'Path'],
    ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', '/v', 'Path'],
  ];

  const collected: string[] = [];
  for (const args of queries) {
    try {
      const out = await execFileWithTimeout('reg', args, 1500, process.env);
      const match = out.match(/REG_(?:EXPAND_)?SZ\s+(.+)/i);
      if (match && match[1]) {
        collected.push(...match[1].trim().split(';'));
      }
    } catch {
      // Ignore registry access failure
    }
  }

  collected.push(...fallbackPath.split(';'));
  const home = os.homedir();
  collected.push(
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.local', 'bin'),
    path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'Microsoft VS Code', 'bin'),
  );
  return dedupePathEntries(collected, true).join(';');
}

function discoverUnixFallbackDirs(): string[] {
  const home = os.homedir();
  const dirs = [
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    '/usr/local/sbin',
    path.join(home, '.local', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.asdf', 'shims'),
    path.join(home, '.bun', 'bin'),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
  ];

  // Include active nvm node version bin if present
  const nvmDir = path.join(home, '.nvm', 'versions', 'node');
  try {
    if (fs.existsSync(nvmDir)) {
      const versions = fs.readdirSync(nvmDir).sort().reverse();
      if (versions[0]) {
        dirs.unshift(path.join(nvmDir, versions[0], 'bin'));
      }
    }
  } catch {
    // ignore
  }

  return dirs;
}

export interface ResolveChildEnvOptions {
  bundledBinDir: string;
  preferBundledRtk?: boolean;
  customBinDir?: string;
}

/**
 * Resolves a clean, developer-ready environment for `webcodex-runner` and stdio MCP children:
 * - On macOS/Linux: probes the user's login interactive shell (`env -0` framed by a unique marker,
 *   1500ms hard timeout) so GUI launches inherit Homebrew/nvm/cargo/pyenv PATH without MOTD corruption.
 * - On Windows: merges HKCU + HKLM registry `Path` and unifies to the canonical `Path` key.
 * - Places `bundledBinDir` ahead of or behind system PATH according to `preferBundledRtk`.
 */
export async function resolveNormalizedChildEnv(opts: ResolveChildEnvOptions): Promise<NodeJS.ProcessEnv> {
  const baseEnv: NodeJS.ProcessEnv = { ...process.env };
  const preferBundled = opts.preferBundledRtk !== false;
  const extraDirs = [opts.customBinDir?.trim() || '', opts.bundledBinDir].filter(Boolean);

  if (process.platform === 'win32') {
    const existingWinPath = baseEnv.Path || baseEnv.PATH || '';
    const freshWinPath = await readWindowsRegistryPath(existingWinPath);
    const parts = preferBundled
      ? [...extraDirs, ...freshWinPath.split(';')]
      : [...freshWinPath.split(';'), ...extraDirs];
    baseEnv.Path = dedupePathEntries(parts, true).join(';');
    delete baseEnv.PATH;
    return baseEnv;
  }

  const userShell = baseEnv.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  let probedPath = '';
  try {
    const raw = await execFileWithTimeout(
      userShell,
      ['-ilc', `printf '${ENV_BOUNDARY_MARKER}'; env -0; printf '${ENV_BOUNDARY_MARKER}'`],
      1500,
      baseEnv,
    );
    const between = extractBetweenMarkers(raw, ENV_BOUNDARY_MARKER);
    if (between) {
      for (const entry of between.split('\0')) {
        if (entry.startsWith('PATH=')) {
          probedPath = entry.slice(5);
          break;
        }
      }
    }
  } catch {
    // Timeout or non-POSIX shell: gracefully fall back to deterministic developer directories
  }

  const systemParts = [
    ...probedPath.split(':'),
    ...(baseEnv.PATH || '').split(':'),
    ...discoverUnixFallbackDirs(),
  ];

  const ordered = preferBundled
    ? [...extraDirs, ...systemParts]
    : [...systemParts, ...extraDirs];

  return {
    ...baseEnv,
    PATH: dedupePathEntries(ordered, false).join(':'),
  };
}
