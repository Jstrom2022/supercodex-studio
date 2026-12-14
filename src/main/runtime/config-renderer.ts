// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RunnerPolicyConfig, WorkspaceProject } from '@shared';

export interface ProjectPathValidationResult {
  ok: boolean;
  normalizedPath?: string;
  errorCode?: 'NOT_FOUND' | 'NOT_DIRECTORY' | 'DANGEROUS_PATH' | 'MAC_TCC_DENIED' | 'NOT_READABLE';
  error?: string;
}

const UNIX_FORBIDDEN_EXACT = new Set([
  '/',
  '/etc',
  '/System',
  '/Library',
  '/bin',
  '/sbin',
  '/usr',
  '/var',
  '/private',
  '/private/etc',
  '/root',
  '/proc',
  '/sys',
  '/dev',
]);

const UNIX_FORBIDDEN_HOME_SUBDIRS = ['.ssh', '.aws', '.gnupg', '.kube', '.docker'];

const WIN_FORBIDDEN_PREFIXES = [
  'c:\\windows',
  'c:\\program files',
  'c:\\program files (x86)',
  'c:\\programdata',
];

function normalizeForComparison(p: string): string {
  const resolved = path.resolve(p);
  if (process.platform === 'win32') {
    return resolved.replace(/[\\/]+$/, '').toLowerCase();
  }
  return resolved === '/' ? '/' : resolved.replace(/\/+$/, '');
}

/**
 * Validates a user-selected project root before registering it with `webcodex-runner`:
 * - Resolves symlinks via `fs.realpathSync()` (required by `webcodex` v0.5.1).
 * - Blocks dangerous system roots (`/`, `C:\`, `os.homedir()`, `~/.ssh`, `~/.aws`, `~/.gnupg`, `/etc`, `/System`, `C:\Windows`).
 * - Verifies directory readability (returns `MAC_TCC_DENIED` on macOS EPERM/EACCES).
 */
export function validateProjectPath(rawPath: string): ProjectPathValidationResult {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { ok: false, errorCode: 'NOT_FOUND', error: 'Project path cannot be empty.' };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(trimmed);
  } catch {
    return { ok: false, errorCode: 'NOT_FOUND', error: `Directory does not exist: ${trimmed}` };
  }

  if (!stat.isDirectory()) {
    return { ok: false, errorCode: 'NOT_DIRECTORY', error: `Path is not a directory: ${trimmed}` };
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(trimmed);
  } catch {
    realPath = path.resolve(trimmed);
  }

  const cmp = normalizeForComparison(realPath);
  let homeReal = os.homedir();
  try {
    homeReal = fs.realpathSync(homeReal);
  } catch {
    // ignore
  }
  const homeCmp = normalizeForComparison(homeReal);

  // Reject filesystem roots (Unix '/' or Windows drive roots like 'c:')
  if (cmp === '/' || /^[a-z]:$/i.test(cmp) || cmp === homeCmp) {
    return {
      ok: false,
      errorCode: 'DANGEROUS_PATH',
      error: `Refusing to expose high-risk root or home directory: ${realPath}. Please choose a specific project subdirectory.`,
    };
  }

  if (process.platform === 'win32') {
    for (const forbidden of WIN_FORBIDDEN_PREFIXES) {
      if (cmp === forbidden || cmp.startsWith(`${forbidden}\\`)) {
        return {
          ok: false,
          errorCode: 'DANGEROUS_PATH',
          error: `Refusing to expose protected system directory: ${realPath}.`,
        };
      }
    }
  } else {
    if (UNIX_FORBIDDEN_EXACT.has(cmp)) {
      return {
        ok: false,
        errorCode: 'DANGEROUS_PATH',
        error: `Refusing to expose protected system directory: ${realPath}.`,
      };
    }
    if (cmp.startsWith('/etc/') || cmp.startsWith('/private/etc/') || cmp.startsWith('/System/')) {
      return {
        ok: false,
        errorCode: 'DANGEROUS_PATH',
        error: `Refusing to expose protected system directory: ${realPath}.`,
      };
    }
  }

  // Reject sensitive credential subdirectories under home
  for (const sub of UNIX_FORBIDDEN_HOME_SUBDIRS) {
    const subCmp = normalizeForComparison(path.join(homeReal, sub));
    const sep = process.platform === 'win32' ? '\\' : '/';
    if (cmp === subCmp || cmp.startsWith(`${subCmp}${sep}`)) {
      return {
        ok: false,
        errorCode: 'DANGEROUS_PATH',
        error: `Refusing to expose sensitive credential directory: ${realPath}.`,
      };
    }
  }

  // Verify readability (catches macOS TCC denial on ~/Desktop, ~/Documents, ~/Downloads)
  try {
    fs.readdirSync(realPath);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (process.platform === 'darwin' && (code === 'EPERM' || code === 'EACCES')) {
      return {
        ok: false,
        errorCode: 'MAC_TCC_DENIED',
        error: `macOS denied access to ${realPath}. Grant Files & Folders access in System Settings -> Privacy & Security.`,
      };
    }
    return {
      ok: false,
      errorCode: 'NOT_READABLE',
      error: `Cannot read directory ${realPath}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  return { ok: true, normalizedPath: realPath };
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
}

function atomicWriteFile(filePath: string, content: string, mode = 0o600): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  const fd = fs.openSync(tmp, 'w', mode);
  try {
    fs.writeSync(fd, content, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    // ignore on Windows
  }
}

export interface RunnerTomlRenderOptions {
  serverUrl: string;
  runnerToken: string;
  deviceId: string;
  deviceName: string;
  owner?: string;
  projectRegistryDir: string;
  projects: WorkspaceProject[];
  policy: RunnerPolicyConfig;
}

/**
 * Generates an authoritative `runner.toml` compatible with WebCodex v0.5.1.
 * Respects global `readOnlySafeMode` as well as per-project `readOnly` flags,
 * and NEVER falls back to `os.homedir()` when `projects` is empty.
 */
export function buildRunnerTomlContent(opts: RunnerTomlRenderOptions): string {
  const readOnly = opts.policy.readOnlySafeMode;
  const allowShell = !readOnly && opts.policy.allowRawShell;
  const allowFileWrite = !readOnly && opts.policy.allowFileWrite;
  const owner = opts.owner?.trim() || 'studio';

  const allowedRoots = opts.projects.map(p => `  "${escapeTomlString(p.path)}"`).join(',\n');
  const rootsBlock = allowedRoots ? `[\n${allowedRoots}\n]` : '[]';

  return [
    '# Auto-generated by SuperCodex Studio. Manual edits will be overwritten.',
    `server_url = "${escapeTomlString(opts.serverUrl)}"`,
    `token = "${escapeTomlString(opts.runnerToken)}"`,
    `client_id = "${escapeTomlString(opts.deviceId)}"`,
    `display_name = "${escapeTomlString(opts.deviceName)}"`,
    `owner = "${escapeTomlString(owner)}"`,
    'transport = "websocket"',
    'poll_interval_ms = 1000',
    `project_registry_dir = "${escapeTomlString(opts.projectRegistryDir)}"`,
    '',
    '[capabilities]',
    `shell = ${allowShell}`,
    'file_read = true',
    `file_write = ${allowFileWrite}`,
    'git = true',
    `jobs = ${allowShell}`,
    `async_jobs = ${allowShell}`,
    `async_shell_jobs = ${allowShell}`,
    'ssh_shell = false',
    'persistent_shell = false',
    'ssh_persistent_shell = false',
    `structured_validation_argv = ${allowShell}`,
    'project_validation_v1 = false',
    `structured_process_argv = ${allowShell}`,
    `structured_script_payload = ${allowShell}`,
    `structured_execution_jobs = ${allowShell}`,
    'lsp_read_only_navigation = true',
    'lsp_call_hierarchy = true',
    'project_lifecycle = false',
    'project_path_registration = false',
    '',
    '[policy]',
    `allow_raw_shell = ${allowShell}`,
    'allow_cwd_anywhere = false',
    `allowed_roots = ${rootsBlock}`,
    `max_timeout_secs = ${Math.max(10, Math.min(7200, Math.round(opts.policy.maxTimeoutSecs)))}`,
    `max_output_bytes = ${Math.max(4096, Math.round(opts.policy.maxOutputBytes))}`,
    '',
  ].join('\n');
}

export function buildProjectRegistryToml(project: WorkspaceProject, globalReadOnly: boolean): string {
  const allowPatch = !globalReadOnly && !project.readOnly;
  return [
    `id = "${escapeTomlString(project.id)}"`,
    `path = "${escapeTomlString(project.path)}"`,
    `name = "${escapeTomlString(project.name)}"`,
    `allow_patch = ${allowPatch}`,
    'disabled = false',
    '',
  ].join('\n');
}

/**
 * Atomically writes `runner.toml` and reconciles `project-registry/*.toml` so deleted
 * projects are immediately removed and active projects reflect latest policy flags.
 */
export function syncWebCodexRunnerConfig(
  runnerConfigFile: string,
  opts: RunnerTomlRenderOptions,
): void {
  fs.mkdirSync(opts.projectRegistryDir, { recursive: true, mode: 0o700 });

  const desiredFilenames = new Set<string>();
  for (const project of opts.projects) {
    const safeId = project.id.replace(/[^a-zA-Z0-9._-]/g, '_');
    const filename = `${safeId}.toml`;
    desiredFilenames.add(filename);
    const toml = buildProjectRegistryToml(project, opts.policy.readOnlySafeMode);
    atomicWriteFile(path.join(opts.projectRegistryDir, filename), toml, 0o600);
  }

  // Remove stale registry entries for removed projects
  try {
    for (const existing of fs.readdirSync(opts.projectRegistryDir)) {
      if (existing.endsWith('.toml') && !desiredFilenames.has(existing)) {
        try {
          fs.unlinkSync(path.join(opts.projectRegistryDir, existing));
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }

  const runnerToml = buildRunnerTomlContent(opts);
  atomicWriteFile(runnerConfigFile, runnerToml, 0o600);
}

/**
 * Lightweight, subprocess-free Git branch reader that inspects `.git/HEAD`
 * (including git worktree `.git` pointer files).
 */
export function readGitBranch(projectPath: string): string | null {
  try {
    const dotGit = path.join(projectPath, '.git');
    if (!fs.existsSync(dotGit)) return null;

    let gitDir = dotGit;
    const stat = fs.statSync(dotGit);
    if (stat.isFile()) {
      const ptr = fs.readFileSync(dotGit, 'utf8').trim();
      const match = ptr.match(/^gitdir:\s*(.+)$/i);
      if (!match || !match[1]) return null;
      gitDir = path.resolve(projectPath, match[1].trim());
    }

    const headFile = path.join(gitDir, 'HEAD');
    if (!fs.existsSync(headFile)) return null;
    const head = fs.readFileSync(headFile, 'utf8').trim();
    if (head.startsWith('ref: refs/heads/')) {
      return head.slice('ref: refs/heads/'.length);
    }
    if (head.startsWith('ref: ')) {
      return head.slice('ref: '.length);
    }
    return head.slice(0, 7) || null;
  } catch {
    return null;
  }
}

/**
 * Parses `runner.toml` to extract `token = "..."` and `client_id` (or legacy `device_id`) generated by `webcodex login`.
 */
export function parseRunnerTomlCredentials(filePath: string): {
  token: string | null;
  deviceId: string | null;
  serverUrl: string | null;
} {
  if (!fs.existsSync(filePath)) {
    return { token: null, deviceId: null, serverUrl: null };
  }
  try {
    const content = fs.readFileSync(filePath, 'utf8');
    const matchField = (name: string): string | null => {
      const m = content.match(new RegExp(`^\\s*${name}\\s*=\\s*"([^"]+)"`, 'm'));
      return m?.[1] ?? null;
    };
    return {
      token: matchField('token'),
      deviceId: matchField('client_id') ?? matchField('device_id'),
      serverUrl: matchField('server_url'),
    };
  } catch {
    return { token: null, deviceId: null, serverUrl: null };
  }
}

/**
 * Reads `WEBCODEX_ADDR` or updates port in `webcodex.env` while preserving `WEBCODEX_TOKEN`.
 */
export function updateWebCodexEnvListenPort(envFilePath: string, port: number): void {
  if (!fs.existsSync(envFilePath)) return;
  const raw = fs.readFileSync(envFilePath, 'utf8');
  const nextAddr = `127.0.0.1:${port}`;
  const updated = raw.match(/^WEBCODEX_ADDR=/m)
    ? raw.replace(/^WEBCODEX_ADDR=.*/m, `WEBCODEX_ADDR=${nextAddr}`)
    : `${raw.trimEnd()}\nWEBCODEX_ADDR=${nextAddr}\n`;
  atomicWriteFile(envFilePath, updated, 0o600);
}
