// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  LegacyDetectionResult,
  McpUpstreamConfig,
  MigrationReport,
  WorkspaceProject,
} from '@shared';
import { parseStandardMcpConfigJson } from '../mcp-hub/unified-mcp-hub';
import { validateProjectPath } from '../runtime/config-renderer';
import type { LogManager } from '../storage/log-manager';

export interface LegacyScanContext {
  platform?: NodeJS.Platform;
  homeDir?: string;
  localAppData?: string;
  xdgConfigHome?: string;
  runCommand?: (file: string, args: string[]) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

function defaultRunCommand(
  file: string,
  args: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  return new Promise(resolve => {
    execFile(file, args, { timeout: 5000, windowsHide: true }, (err, stdout, stderr) => {
      const code = err && typeof (err as { code?: unknown }).code === 'number'
        ? ((err as { code: number }).code)
        : err
          ? 1
          : 0;
      resolve({ exitCode: code, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/**
 * Extracts `allowed_roots = [...]` paths from a legacy `runner.toml` file.
 */
export function parseAllowedRootsFromToml(tomlContent: string): string[] {
  const match = tomlContent.match(/allowed_roots\s*=\s*\[([\s\S]*?)\]/m);
  if (!match?.[1]) return [];
  const roots: string[] = [];
  const strRegex = /"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = strRegex.exec(match[1])) !== null) {
    if (m[1]) {
      roots.push(m[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"'));
    }
  }
  return roots;
}

/**
 * Extracts project paths from `project-registry/*.toml` files in a legacy WebCodex directory.
 */
function parseLegacyProjectRegistryDir(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) return [];
  const paths: string[] = [];
  try {
    for (const file of fs.readdirSync(dirPath)) {
      if (!file.endsWith('.toml')) continue;
      const content = fs.readFileSync(path.join(dirPath, file), 'utf8');
      const m = content.match(/^\s*path\s*=\s*"((?:[^"\\]|\\.)*)"/m);
      if (m?.[1]) {
        paths.push(m[1].replace(/\\\\/g, '\\').replace(/\\"/g, '"'));
      }
    }
  } catch {
    // ignore unreadable dir
  }
  return paths;
}

/**
 * Detects legacy split-script WebCodex / MCP-SuperAssistant-Proxy installations across
 * Windows Scheduled Tasks, macOS LaunchAgents, Linux systemd user units, and config files.
 */
export class LegacyMigrator {
  private readonly logManager?: LogManager;
  private readonly ctx: Required<LegacyScanContext>;

  constructor(logManager?: LogManager, ctx: LegacyScanContext = {}) {
    this.logManager = logManager;
    const home = ctx.homeDir ?? os.homedir();
    this.ctx = {
      platform: ctx.platform ?? process.platform,
      homeDir: home,
      localAppData: ctx.localAppData ?? (process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')),
      xdgConfigHome: ctx.xdgConfigHome ?? (process.env.XDG_CONFIG_HOME || path.join(home, '.config')),
      runCommand: ctx.runCommand ?? defaultRunCommand,
    };
  }

  private getLegacyWebCodexConfigPaths(): string[] {
    const { homeDir, localAppData, xdgConfigHome } = this.ctx;
    return [
      path.join(xdgConfigHome, 'webcodex', 'runner.toml'),
      path.join(homeDir, 'Library', 'Application Support', 'dev.webcodex.desktop', 'runner.toml'),
      path.join(localAppData, 'dev.webcodex.desktop', 'runner.toml'),
    ];
  }

  private getLegacyProxyConfigPaths(): string[] {
    const { localAppData, xdgConfigHome } = this.ctx;
    return [
      path.join(localAppData, 'mcp-superassistant-webcodex.json'),
      path.join(xdgConfigHome, 'mcp-superassistant-webcodex.json'),
    ];
  }

  async detect(): Promise<LegacyDetectionResult> {
    const items: LegacyDetectionResult['items'] = [];
    const discoveredProjectsSet = new Set<string>();
    let discoveredMcpCount = 0;

    // 1. OS-specific background services
    if (this.ctx.platform === 'win32') {
      for (const taskName of ['\\McpSuperAssistantWebCodex', '\\McpSuperAssistantProxy']) {
        const res = await this.ctx.runCommand('schtasks', ['/Query', '/TN', taskName]);
        if (res.exitCode === 0) {
          items.push({
            id: `win-task:${taskName}`,
            kind: 'windows-task',
            label: `Windows Scheduled Task (${taskName})`,
            pathOrName: taskName,
            canImport: false,
            canDisable: true,
          });
        }
      }
    } else if (this.ctx.platform === 'darwin') {
      const agentsDir = path.join(this.ctx.homeDir, 'Library', 'LaunchAgents');
      for (const plist of [
        'com.mcpsuperassistant.webcodex.plist',
        'com.mcpsuperassistant.proxy.plist',
      ]) {
        const full = path.join(agentsDir, plist);
        if (fs.existsSync(full)) {
          items.push({
            id: `macos-launchagent:${plist}`,
            kind: 'macos-launchagent',
            label: `macOS LaunchAgent (${plist})`,
            pathOrName: full,
            canImport: false,
            canDisable: true,
          });
        }
      }
    } else {
      const systemdDir = path.join(this.ctx.xdgConfigHome, 'systemd', 'user');
      for (const unit of ['mcp-superassistant-webcodex.service', 'mcp-superassistant-proxy.service']) {
        const full = path.join(systemdDir, unit);
        if (fs.existsSync(full)) {
          items.push({
            id: `linux-systemd:${unit}`,
            kind: 'linux-systemd',
            label: `Linux systemd user unit (${unit})`,
            pathOrName: full,
            canImport: false,
            canDisable: true,
          });
        }
      }
    }

    // 2. Legacy WebCodex runner.toml & project-registry
    for (const runnerFile of this.getLegacyWebCodexConfigPaths()) {
      if (!fs.existsSync(runnerFile)) continue;
      items.push({
        id: `webcodex-config:${runnerFile}`,
        kind: 'webcodex-config',
        label: `Legacy WebCodex config (${path.basename(path.dirname(runnerFile))}/runner.toml)`,
        pathOrName: runnerFile,
        canImport: true,
        canDisable: false,
      });
      try {
        const raw = fs.readFileSync(runnerFile, 'utf8');
        for (const root of parseAllowedRootsFromToml(raw)) {
          discoveredProjectsSet.add(root);
        }
        const regDir = path.join(path.dirname(runnerFile), 'project-registry');
        for (const p of parseLegacyProjectRegistryDir(regDir)) {
          discoveredProjectsSet.add(p);
        }
      } catch {
        // ignore parse errors
      }
    }

    // 3. Legacy MCP proxy config (mcp-superassistant-webcodex.json)
    for (const proxyFile of this.getLegacyProxyConfigPaths()) {
      if (!fs.existsSync(proxyFile)) continue;
      items.push({
        id: `proxy-config:${proxyFile}`,
        kind: 'proxy-config',
        label: `Legacy MCP Proxy config (${path.basename(proxyFile)})`,
        pathOrName: proxyFile,
        canImport: true,
        canDisable: false,
      });
      try {
        const raw = fs.readFileSync(proxyFile, 'utf8');
        const parsed = parseStandardMcpConfigJson(raw);
        for (const u of parsed.upstreams) {
          if (u.config.namespace.toLowerCase() !== 'webcodex') {
            discoveredMcpCount += 1;
          }
        }
      } catch {
        // ignore
      }
    }

    return {
      detected: items.length > 0,
      items,
      discoveredProjects: Array.from(discoveredProjectsSet),
      discoveredMcpCount,
    };
  }

  async executeMigration(options: {
    importConfig: boolean;
    disableLegacy: boolean;
    existingProjects: WorkspaceProject[];
    existingUpstreams: McpUpstreamConfig[];
    onAddProjects: (projects: WorkspaceProject[]) => Promise<void>;
    onAddUpstreams: (upstreams: Array<{ config: McpUpstreamConfig; secretToken?: string }>) => Promise<void>;
  }): Promise<MigrationReport> {
    const detection = await this.detect();
    const report: MigrationReport = {
      importedProjects: 0,
      importedUpstreams: 0,
      disabledServices: [],
      errors: [],
    };

    if (options.importConfig) {
      // Import projects safely (validate paths, skip dangerous or duplicate paths)
      const existingPaths = new Set(options.existingProjects.map(p => p.path));
      const projectsToAdd: WorkspaceProject[] = [];

      for (const rawPath of detection.discoveredProjects) {
        const validation = validateProjectPath(rawPath);
        if (!validation.ok || !validation.normalizedPath) {
          report.errors.push(`Skipped project "${rawPath}": ${validation.error ?? 'invalid path'}`);
          continue;
        }
        if (existingPaths.has(validation.normalizedPath)) continue;
        existingPaths.add(validation.normalizedPath);
        projectsToAdd.push({
          id: `proj-${crypto.randomBytes(4).toString('hex')}`,
          name: path.basename(validation.normalizedPath) || 'Project',
          path: validation.normalizedPath,
          isDefault: options.existingProjects.length === 0 && projectsToAdd.length === 0,
          readOnly: false,
          addedAt: new Date().toISOString(),
        });
      }

      if (projectsToAdd.length > 0) {
        await options.onAddProjects(projectsToAdd);
        report.importedProjects = projectsToAdd.length;
      }

      // Import non-webcodex external MCP servers from legacy proxy configs
      const existingNames = new Set(options.existingUpstreams.map(u => u.namespace.toLowerCase()));
      const upstreamsToAdd: Array<{ config: McpUpstreamConfig; secretToken?: string }> = [];

      for (const item of detection.items) {
        if (item.kind !== 'proxy-config') continue;
        try {
          const raw = fs.readFileSync(item.pathOrName, 'utf8');
          const parsed = parseStandardMcpConfigJson(raw);
          for (const entry of parsed.upstreams) {
            const ns = entry.config.namespace.toLowerCase();
            if (ns === 'webcodex' || existingNames.has(ns)) continue;
            existingNames.add(ns);
            upstreamsToAdd.push(entry);
          }
          report.errors.push(...parsed.errors);
        } catch (err) {
          report.errors.push(`Failed reading ${item.pathOrName}: ${String(err)}`);
        }
      }

      if (upstreamsToAdd.length > 0) {
        await options.onAddUpstreams(upstreamsToAdd);
        report.importedUpstreams = upstreamsToAdd.length;
      }
    }

    if (options.disableLegacy) {
      for (const item of detection.items) {
        if (!item.canDisable) continue;
        try {
          if (item.kind === 'windows-task') {
            const res = await this.ctx.runCommand('schtasks', ['/Delete', '/TN', item.pathOrName, '/F']);
            if (res.exitCode === 0) {
              report.disabledServices.push(item.label);
            } else {
              report.errors.push(`Failed to disable ${item.label}: ${res.stderr || res.stdout}`);
            }
          } else if (item.kind === 'macos-launchagent') {
            const uid = typeof process.getuid === 'function' ? process.getuid() : 501;
            await this.ctx.runCommand('launchctl', ['bootout', `gui/${uid}`, item.pathOrName]);
            if (fs.existsSync(item.pathOrName)) {
              fs.unlinkSync(item.pathOrName);
            }
            report.disabledServices.push(item.label);
          } else if (item.kind === 'linux-systemd') {
            const unitName = path.basename(item.pathOrName);
            await this.ctx.runCommand('systemctl', ['--user', 'disable', '--now', unitName]);
            if (fs.existsSync(item.pathOrName)) {
              fs.unlinkSync(item.pathOrName);
            }
            report.disabledServices.push(item.label);
          }
        } catch (err) {
          report.errors.push(`Failed disabling ${item.label}: ${String(err)}`);
        }
      }
    }

    this.logManager?.info(
      'studio-main',
      `Legacy migration executed: projects=${report.importedProjects}, upstreams=${report.importedUpstreams}, disabled=${report.disabledServices.length}`,
    );
    return report;
  }
}
