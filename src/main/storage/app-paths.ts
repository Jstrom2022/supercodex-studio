// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HostPlatform } from '@shared';

export interface StudioAppPaths {
  /** Root application userData directory (resolved to realpath). */
  userDataDir: string;
  /** Persistent JSON config file path. */
  configFile: string;
  /** Encrypted secrets file path. */
  secretsFile: string;
  /** WebCodex server/runner state directory (realpath, never symlinked). */
  runtimeDir: string;
  /** WebCodex server data directory. */
  webcodexDataDir: string;
  /** WebCodex env file path. */
  webcodexEnvFile: string;
  /** WebCodex local login connection directory (contains runner.toml & webcodex-user-token). */
  webcodexConnDir: string;
  /** WebCodex runner TOML config file. */
  runnerConfigFile: string;
  /** WebCodex project registry directory (*.toml per project). */
  projectRegistryDir: string;
  /** Rolling log directory. */
  logsDir: string;
  /** Lightweight Muse API Gateway state directory. */
  museGatewayDir: string;
  /** Local media storage directory for Muse API generated images & videos. */
  museMediaDir: string;
  /** Bundled native binaries directory for the current platform/arch. */
  bundledBinDir: string;
  /** Project root / packaged resources root for legal docs & icons. */
  resourcesDir: string;
}

export function getHostPlatform(): HostPlatform {
  if (process.platform === 'win32') return 'win32';
  if (process.platform === 'darwin') return 'darwin';
  return 'linux';
}

export function ensureRealDir(dirPath: string, mode = 0o700): string {
  fs.mkdirSync(dirPath, { recursive: true, mode });
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return path.resolve(dirPath);
  }
}

export function resolvePlatformTargetKey(): string {
  const plat = process.platform;
  const arch = process.arch;
  if (plat === 'darwin' && arch === 'arm64') return 'darwin-arm64';
  if (plat === 'darwin' && arch === 'x64') return 'darwin-x64';
  if (plat === 'win32') return 'win32-x64';
  return 'linux-x64';
}

export function resolveExecutableName(baseName: string): string {
  return process.platform === 'win32' ? `${baseName}.exe` : baseName;
}

export function resolveResourcesRoot(): string {
  const proc = process as NodeJS.Process & { resourcesPath?: string };
  if (proc.resourcesPath) {
    if (fs.existsSync(path.join(proc.resourcesPath, 'bin'))) {
      return proc.resourcesPath;
    }
    // Packaged Electron builds keep extraResources under Contents/Resources (never inside app.asar).
    if (__dirname.includes('app.asar') || fs.existsSync(path.join(proc.resourcesPath, 'app.asar'))) {
      return proc.resourcesPath;
    }
  }
  // Development / electron-vite build layout: repoRoot/resources
  const cwdResources = path.resolve(process.cwd(), 'resources');
  if (fs.existsSync(cwdResources)) {
    return cwdResources;
  }
  return path.resolve(__dirname, '../../resources');
}

export function resolveStudioAppPaths(electronUserDataDir?: string): StudioAppPaths {
  const envOverride = process.env.SUPERCODEX_USER_DATA_DIR?.trim();
  const baseDir = envOverride
    ? path.resolve(envOverride)
    : electronUserDataDir
      ? path.resolve(electronUserDataDir)
      : path.join(os.homedir(), '.supercodex-studio');

  const userDataDir = ensureRealDir(baseDir, 0o700);
  const runtimeDir = ensureRealDir(path.join(userDataDir, 'runtime'), 0o700);
  const webcodexDataDir = ensureRealDir(path.join(runtimeDir, 'webcodex-data'), 0o700);
  const webcodexConnDir = ensureRealDir(path.join(runtimeDir, 'webcodex-conn'), 0o700);
  const projectRegistryDir = ensureRealDir(path.join(webcodexConnDir, 'project-registry'), 0o700);
  const logsDir = ensureRealDir(path.join(userDataDir, 'logs'), 0o700);
  const museGatewayDir = ensureRealDir(path.join(userDataDir, 'muse-gateway'), 0o700);
  const museMediaDir = ensureRealDir(path.join(museGatewayDir, 'media'), 0o700);

  const resourcesDir = resolveResourcesRoot();
  const bundledBinDir = path.join(resourcesDir, 'bin', resolvePlatformTargetKey());

  return {
    userDataDir,
    configFile: path.join(userDataDir, 'config.json'),
    secretsFile: path.join(userDataDir, 'secrets.vault.json'),
    runtimeDir,
    webcodexDataDir,
    webcodexEnvFile: path.join(runtimeDir, 'webcodex.env'),
    webcodexConnDir,
    runnerConfigFile: path.join(webcodexConnDir, 'runner.toml'),
    projectRegistryDir,
    logsDir,
    museGatewayDir,
    museMediaDir,
    bundledBinDir,
    resourcesDir,
  };
}
