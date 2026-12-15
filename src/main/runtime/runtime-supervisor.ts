// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  RemotePairingResult,
  RuntimeConfig,
  RuntimeState,
  RuntimeStatusDto,
  RunnerPolicyConfig,
  WorkspaceProject,
} from '@shared';
import { getHostPlatform, resolveExecutableName, type StudioAppPaths } from '../storage/app-paths';
import type { LogManager } from '../storage/log-manager';
import type { SecretVault } from '../storage/secret-vault';
import {
  parseRunnerTomlCredentials,
  syncWebCodexRunnerConfig,
  updateWebCodexEnvListenPort,
} from './config-renderer';
import { ProcessGuard, type ManagedProcessHandle } from './process-guard';
import { resolveNormalizedChildEnv } from './shell-env';

const VAULT_USER_TOKEN_KEY = 'webcodex:local-user-token';
const VAULT_RUNNER_TOKEN_KEY = 'webcodex:local-runner-token';
const VAULT_DEVICE_ID_KEY = 'webcodex:local-device-id';
const VAULT_EXTERNAL_TOKEN_KEY = 'webcodex:external-user-token';

const RESTART_BACKOFF_MS = [500, 1000, 2000, 5000];
const CRASH_WINDOW_MS = 60_000;
const MAX_CRASHES_IN_WINDOW = 4;
const MAX_LOG_LINE_BUFFER_CHARS = 64 * 1024;
const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, 'g');
const NOISY_WEBCODEX_HEARTBEAT_RE = /\bINFO\b.*\bruntime_metric\b.*\benvelope_kind="(?:ping|pong)"/;

/**
 * Identifies high-frequency WebSocket ping/pong telemetry INFO lines emitted every 30s
 * by embedded webcodex-server / webcodex-runner binaries while preserving WARN/ERROR
 * and all non-heartbeat diagnostic output.
 */
export function isNoisyWebCodexHeartbeatLog(line: string): boolean {
  const plain = line.includes('\u001b[') ? line.replace(ANSI_ESCAPE_RE, '') : line;
  return NOISY_WEBCODEX_HEARTBEAT_RE.test(plain);
}

/**
 * Line-buffered chunk writer that drops matching noisy lines across chunk boundaries
 * and flushes any trailing partial line on process exit.
 */
export function createFilteredLogWriter(
  appendLine: (line: string) => void,
  shouldDropLine: (line: string) => boolean = isNoisyWebCodexHeartbeatLog,
): { push: (chunk: string) => void; flush: () => void } {
  let pending = '';

  const emitLine = (raw: string) => {
    const trimmed = raw.replace(/\r$/, '');
    if (!trimmed.trim()) return;
    if (shouldDropLine(trimmed)) return;
    appendLine(trimmed);
  };

  return {
    push(chunk: string) {
      if (!chunk) return;
      pending += chunk;
      let nlIdx = pending.indexOf('\n');
      while (nlIdx !== -1) {
        emitLine(pending.slice(0, nlIdx));
        pending = pending.slice(nlIdx + 1);
        nlIdx = pending.indexOf('\n');
      }
      if (pending.length > MAX_LOG_LINE_BUFFER_CHARS) {
        emitLine(pending);
        pending = '';
      }
    },
    flush() {
      if (!pending) return;
      emitLine(pending);
      pending = '';
    },
  };
}

export interface RuntimeSupervisorOptions {
  paths: StudioAppPaths;
  vault: SecretVault;
  logManager: LogManager;
  processGuard: ProcessGuard;
  getRuntimeConfig: () => RuntimeConfig;
  getRunnerPolicy: () => RunnerPolicyConfig;
  getProjects: () => WorkspaceProject[];
  onPortAllocated?: (port: number) => void;
  onStatusChanged?: (status: RuntimeStatusDto) => void;
  onReadyForHub?: (endpoint: { mcpUrl: string; bearerToken: string; mode: 'embedded' | 'external' }) => Promise<void> | void;
}

export async function allocateLoopbackPort(preferredPort = 58240): Promise<number> {
  const tryListen = (port: number): Promise<number | null> =>
    new Promise(resolve => {
      const server = net.createServer();
      server.unref();
      server.once('error', () => {
        try {
          server.close();
        } catch {
          // ignore
        }
        resolve(null);
      });
      server.listen(port, '127.0.0.1', () => {
        const addr = server.address();
        const bound = typeof addr === 'object' && addr ? addr.port : port;
        server.close(() => resolve(bound));
      });
    });

  if (preferredPort >= 1024 && preferredPort <= 65535) {
    const boundPreferred = await tryListen(preferredPort);
    if (boundPreferred !== null) return boundPreferred;
  }

  const ephemeral = await tryListen(0);
  if (ephemeral === null) {
    throw new Error('Failed to allocate a free loopback TCP port on 127.0.0.1.');
  }
  return ephemeral;
}

function runCliCommand(
  binary: string,
  args: string[],
  options: {
    env: NodeJS.ProcessEnv;
    stdinText?: string;
    timeoutMs?: number;
  },
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      env: options.env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let finished = false;

    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      reject(new Error(`Command timed out after ${options.timeoutMs ?? 15000}ms: ${binary} ${args.join(' ')}`));
    }, options.timeoutMs ?? 15000);

    child.stdout?.on('data', chunk => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', chunk => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', err => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', code => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? -1 });
    });

    if (options.stdinText !== undefined) {
      child.stdin?.write(options.stdinText);
    }
    child.stdin?.end();
  });
}

async function probeServerHealth(serverUrl: string, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const healthUrl = `${serverUrl.replace(/\/+$/, '')}/healthz`;
  while (Date.now() < deadline) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1200);
      const res = await fetch(healthUrl, { signal: controller.signal });
      clearTimeout(t);
      if (res.ok) return true;
    } catch {
      // retry until deadline
    }
    await new Promise(r => setTimeout(r, 150));
  }
  return false;
}

/**
 * Supervises the embedded WebCodex runtime (`webcodex-server` + `webcodex-runner`)
 * and RTK environment integration.
 *
 * State machine:
 *   idle -> bootstrapping -> starting-server -> waiting-server-ready -> starting-runner -> ready
 *   (unexpected crash) -> recovering (0.5s/1s/2s/5s backoff) -> circuit-broken (>4 crashes / 60s)
 */
export class RuntimeSupervisor {
  private readonly opts: RuntimeSupervisorOptions;
  private state: RuntimeState = 'idle';
  private serverHandle: ManagedProcessHandle | null = null;
  private runnerHandle: ManagedProcessHandle | null = null;
  private activePort: number | null = null;
  private activeServerUrl: string | null = null;
  private serverHealthy = false;
  private runnerConnected = false;
  private emergencyPaused = false;
  private lastError: string | null = null;
  private rtkInfo: { available: boolean; version: string | null; source: 'bundled' | 'system' | 'none' } = {
    available: false,
    version: null,
    source: 'none',
  };
  private crashTimestamps: number[] = [];
  private restartCount = 0;
  private stopping = false;
  private suppressCrashRecovery = false;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private cachedChildEnv: NodeJS.ProcessEnv | null = null;

  constructor(opts: RuntimeSupervisorOptions) {
    this.opts = opts;
  }

  getStatus(): RuntimeStatusDto {
    const cfg = this.opts.getRuntimeConfig();
    return {
      state: this.state,
      mode: cfg.mode,
      serverUrl: this.activeServerUrl,
      serverPort: this.activePort,
      serverPid: this.serverHandle?.pid ?? null,
      runnerPid: this.runnerHandle?.pid ?? null,
      serverHealthy: this.serverHealthy,
      runnerConnected: this.runnerConnected,
      rtkAvailable: this.rtkInfo.available,
      rtkVersion: this.rtkInfo.version,
      rtkSource: this.rtkInfo.source,
      restartCount: this.restartCount,
      lastError: this.lastError,
      hostPlatform: getHostPlatform(),
      emergencyPaused: this.emergencyPaused,
    };
  }

  getActiveServerPort(): number | null {
    return this.activePort;
  }

  getDeviceId(): string | null {
    return this.opts.vault.get(VAULT_DEVICE_ID_KEY);
  }

  setEmergencyPaused(paused: boolean): void {
    this.emergencyPaused = paused;
    this.emitStatus();
  }

  isEmergencyPaused(): boolean {
    return this.emergencyPaused;
  }

  private setState(next: RuntimeState, error: string | null = null): void {
    this.state = next;
    if (error !== undefined) {
      this.lastError = error;
    }
    this.emitStatus();
  }

  private emitStatus(): void {
    this.opts.onStatusChanged?.(this.getStatus());
  }

  private resolveBinaryPath(baseName: string): string {
    const exe = resolveExecutableName(baseName);
    const customDir = this.opts.getRuntimeConfig().customBinDir?.trim();
    if (customDir) {
      const candidate = path.join(customDir, exe);
      if (fs.existsSync(candidate)) return candidate;
    }
    const bundled = path.join(this.opts.paths.bundledBinDir, exe);
    if (fs.existsSync(bundled)) return bundled;
    return exe; // fallback to PATH
  }

  async getChildEnv(forceRefresh = false): Promise<NodeJS.ProcessEnv> {
    if (!this.cachedChildEnv || forceRefresh) {
      const cfg = this.opts.getRuntimeConfig();
      this.cachedChildEnv = await resolveNormalizedChildEnv({
        bundledBinDir: this.opts.paths.bundledBinDir,
        preferBundledRtk: cfg.preferBundledRtk,
        customBinDir: cfg.customBinDir,
      });
    }
    return { ...this.cachedChildEnv };
  }

  async detectRtk(): Promise<{ available: boolean; version: string | null; source: 'bundled' | 'system' | 'none' }> {
    const cfg = this.opts.getRuntimeConfig();
    const bundledPath = path.join(this.opts.paths.bundledBinDir, resolveExecutableName('rtk'));
    const env = await this.getChildEnv();

    const probe = (cmd: string): Promise<string | null> =>
      new Promise(resolve => {
        execFile(cmd, ['--version'], { env, timeout: 3000, windowsHide: true }, (err, stdout) => {
          if (err) {
            resolve(null);
            return;
          }
          resolve(String(stdout || '').trim() || 'unknown');
        });
      });

    if (cfg.preferBundledRtk && fs.existsSync(bundledPath)) {
      const ver = await probe(bundledPath);
      if (ver) {
        this.rtkInfo = { available: true, version: ver, source: 'bundled' };
        this.emitStatus();
        return this.rtkInfo;
      }
    }

    const sysVer = await probe(resolveExecutableName('rtk'));
    if (sysVer) {
      const isBundled = fs.existsSync(bundledPath) && cfg.preferBundledRtk;
      this.rtkInfo = { available: true, version: sysVer, source: isBundled ? 'bundled' : 'system' };
      this.emitStatus();
      return this.rtkInfo;
    }

    if (fs.existsSync(bundledPath)) {
      const ver = await probe(bundledPath);
      if (ver) {
        this.rtkInfo = { available: true, version: ver, source: 'bundled' };
        this.emitStatus();
        return this.rtkInfo;
      }
    }

    this.rtkInfo = { available: false, version: null, source: 'none' };
    this.emitStatus();
    return this.rtkInfo;
  }

  async start(): Promise<void> {
    this.stopping = false;
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }

    await this.detectRtk();

    const cfg = this.opts.getRuntimeConfig();
    if (cfg.mode === 'external') {
      await this.startExternalMode(cfg);
      return;
    }

    await this.startEmbeddedMode(cfg);
  }

  private async startExternalMode(cfg: RuntimeConfig): Promise<void> {
    await this.stopProcessesOnly();
    this.setState('bootstrapping', null);

    const serverUrl = cfg.externalServerUrl.trim().replace(/\/+$/, '');
    if (!serverUrl) {
      this.setState('idle', 'External WebCodex Server URL is not configured.');
      return;
    }

    this.activeServerUrl = serverUrl;
    try {
      const parsed = new URL(serverUrl);
      this.activePort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
    } catch {
      this.setState('idle', `Invalid external server URL: ${serverUrl}`);
      return;
    }

    const healthy = await probeServerHealth(serverUrl, 5000);
    this.serverHealthy = healthy;
    if (!healthy) {
      this.setState('idle', `External WebCodex Server unreachable at ${serverUrl}/healthz`);
      return;
    }

    const externalToken = this.opts.vault.get(VAULT_EXTERNAL_TOKEN_KEY) || this.discoverExternalUserToken() || '';
    this.runnerConnected = true;
    this.setState('ready', null);
    await this.opts.onReadyForHub?.({
      mcpUrl: `${serverUrl}/mcp`,
      bearerToken: externalToken,
      mode: 'external',
    });
  }

  private async startEmbeddedMode(cfg: RuntimeConfig): Promise<void> {
    await this.stopProcessesOnly();
    this.setState('bootstrapping', null);

    const env = await this.getChildEnv();
    const cliBin = this.resolveBinaryPath('webcodex');
    const serverBin = this.resolveBinaryPath('webcodex-server');

    if (!fs.existsSync(cliBin) || !fs.existsSync(serverBin)) {
      const msg = `Bundled WebCodex binaries missing in ${this.opts.paths.bundledBinDir}. Run "pnpm fetch:binaries".`;
      this.opts.logManager.error('studio-main', msg);
      this.setState('circuit-broken', msg);
      return;
    }

    try {
      const port = await allocateLoopbackPort(cfg.preferredPort || 58240);
      this.activePort = port;
      this.activeServerUrl = `http://127.0.0.1:${port}`;
      this.opts.onPortAllocated?.(port);

      // Step 1: Initialize webcodex.env if first launch, else update listen port in place
      if (!fs.existsSync(this.opts.paths.webcodexEnvFile)) {
        this.opts.logManager.info('studio-main', `Bootstrapping embedded webcodex-server on 127.0.0.1:${port}`);
        const initRes = await runCliCommand(
          cliBin,
          [
            'server',
            'init',
            '--listen',
            `127.0.0.1:${port}`,
            '--data-dir',
            this.opts.paths.webcodexDataDir,
            '--env-file',
            this.opts.paths.webcodexEnvFile,
            '--json',
          ],
          { env, timeoutMs: 15_000 },
        );
        if (initRes.exitCode !== 0) {
          throw new Error(`webcodex server init failed (${initRes.exitCode}): ${initRes.stderr || initRes.stdout}`);
        }
      } else {
        updateWebCodexEnvListenPort(this.opts.paths.webcodexEnvFile, port);
      }

      // Step 2: Spawn webcodex-server
      this.setState('starting-server', null);
      this.suppressCrashRecovery = false;
      this.serverHandle = this.opts.processGuard.spawnManaged(
        'webcodex-server',
        serverBin,
        ['--env-file', this.opts.paths.webcodexEnvFile, '--stop-on-stdin-eof'],
        { env, stdio: ['pipe', 'pipe', 'pipe'] },
      );

      const serverStdoutLog = createFilteredLogWriter(line =>
        this.opts.logManager.append('webcodex-server', line),
      );
      const serverStderrLog = createFilteredLogWriter(line =>
        this.opts.logManager.append('webcodex-server', line),
      );
      this.serverHandle.child.stdout?.on('data', chunk => {
        serverStdoutLog.push(chunk.toString('utf8'));
      });
      this.serverHandle.child.stderr?.on('data', chunk => {
        serverStderrLog.push(chunk.toString('utf8'));
      });
      this.serverHandle.child.once('exit', (code, signal) => {
        serverStdoutLog.flush();
        serverStderrLog.flush();
        this.serverHealthy = false;
        this.opts.logManager.warn(
          'webcodex-server',
          `webcodex-server exited (code=${code}, signal=${signal})`,
        );
        if (!this.stopping && !this.suppressCrashRecovery) {
          this.handleUnexpectedExit(`webcodex-server exited unexpectedly (code=${code}, signal=${signal})`);
        }
      });

      // Step 3: Poll /healthz until server is listening
      this.setState('waiting-server-ready', null);
      const healthy = await probeServerHealth(this.activeServerUrl, 12_000);
      if (!healthy) {
        throw new Error(`webcodex-server failed health check at ${this.activeServerUrl}/healthz within 12s.`);
      }
      this.serverHealthy = true;

      // Step 4: Ensure zero-login local credentials exist (pairing create + login --code-stdin)
      const creds = await this.ensureLocalCredentials(cliBin, this.activeServerUrl, env);

      // Step 5: Render runner.toml & project-registry/*.toml, then launch webcodex-runner
      this.setState('starting-runner', null);
      await this.launchRunnerProcess(this.activeServerUrl, creds.runnerToken, creds.deviceId, env);

      this.runnerConnected = true;
      this.setState('ready', null);
      this.opts.logManager.info(
        'studio-main',
        `Embedded WebCodex runtime ready at ${this.activeServerUrl} (server pid=${this.serverHandle?.pid}, runner pid=${this.runnerHandle?.pid})`,
      );

      await this.opts.onReadyForHub?.({
        mcpUrl: `${this.activeServerUrl}/mcp`,
        bearerToken: creds.userToken,
        mode: 'embedded',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.opts.logManager.error('studio-main', `RuntimeSupervisor startup failed: ${message}`);
      this.handleUnexpectedExit(message);
    }
  }

  private async ensureLocalCredentials(
    cliBin: string,
    serverUrl: string,
    env: NodeJS.ProcessEnv,
  ): Promise<{ userToken: string; runnerToken: string; deviceId: string }> {
    const existingUserToken = this.opts.vault.get(VAULT_USER_TOKEN_KEY);
    const existingRunnerToken = this.opts.vault.get(VAULT_RUNNER_TOKEN_KEY);
    const existingDeviceId = this.opts.vault.get(VAULT_DEVICE_ID_KEY);

    if (existingUserToken && existingRunnerToken && existingDeviceId) {
      return {
        userToken: existingUserToken,
        runnerToken: existingRunnerToken,
        deviceId: existingDeviceId,
      };
    }

    const deviceId = existingDeviceId || `studio-${crypto.randomBytes(4).toString('hex')}`;
    this.opts.logManager.info('studio-main', `Running zero-login WebCodex pairing for device=${deviceId}`);

    const pairRes = await runCliCommand(
      cliBin,
      [
        'pairing',
        'create',
        '--server-url',
        serverUrl,
        '--env-file',
        this.opts.paths.webcodexEnvFile,
        '--username',
        'studio',
        '--client-id',
        deviceId,
        '--no-system-proxy',
        '--json',
      ],
      { env, timeoutMs: 15_000 },
    );

    if (pairRes.exitCode !== 0) {
      throw new Error(`webcodex pairing create failed (${pairRes.exitCode}): ${pairRes.stderr || pairRes.stdout}`);
    }

    const pairJson = JSON.parse(pairRes.stdout) as { pairing_code?: string };
    const pairingCode = pairJson.pairing_code?.trim();
    if (!pairingCode) {
      throw new Error('webcodex pairing create succeeded but returned no pairing_code.');
    }

    const loginRes = await runCliCommand(
      cliBin,
      [
        'login',
        serverUrl,
        '--code-stdin',
        '--device',
        deviceId,
        '--dir',
        this.opts.paths.webcodexConnDir,
        '--overwrite',
        '--no-system-proxy',
        '--json',
      ],
      { env, stdinText: `${pairingCode}\n`, timeoutMs: 15_000 },
    );

    if (loginRes.exitCode !== 0) {
      throw new Error(`webcodex login failed (${loginRes.exitCode}): ${loginRes.stderr || loginRes.stdout}`);
    }

    const loginJson = JSON.parse(loginRes.stdout) as {
      user_token_file?: string;
      runner_config?: string;
    };

    const userTokenFile =
      loginJson.user_token_file || path.join(this.opts.paths.webcodexConnDir, 'webcodex-user-token');
    const runnerConfigPath = loginJson.runner_config || this.opts.paths.runnerConfigFile;

    const userToken = fs.readFileSync(userTokenFile, 'utf8').trim();
    const parsedRunner = parseRunnerTomlCredentials(runnerConfigPath);
    const runnerToken = parsedRunner.token?.trim();

    if (!userToken || !runnerToken) {
      throw new Error('Failed to extract local WebCodex user/runner tokens after pairing.');
    }

    this.opts.vault.set(VAULT_USER_TOKEN_KEY, userToken);
    this.opts.vault.set(VAULT_RUNNER_TOKEN_KEY, runnerToken);
    this.opts.vault.set(VAULT_DEVICE_ID_KEY, deviceId);

    // Best-effort cleanup of raw plaintext token file once safely vaulted
    try {
      fs.chmodSync(userTokenFile, 0o600);
    } catch {
      // ignore
    }

    return { userToken, runnerToken, deviceId };
  }

  private async launchRunnerProcess(
    serverUrl: string,
    runnerToken: string,
    deviceId: string,
    env: NodeJS.ProcessEnv,
  ): Promise<void> {
    if (this.runnerHandle) {
      const old = this.runnerHandle;
      this.runnerHandle = null;
      await this.opts.processGuard.terminate(old, 2500);
    }

    const cfg = this.opts.getRuntimeConfig();
    syncWebCodexRunnerConfig(this.opts.paths.runnerConfigFile, {
      serverUrl,
      runnerToken,
      deviceId,
      deviceName: cfg.deviceName || 'studio-local',
      projectRegistryDir: this.opts.paths.projectRegistryDir,
      projects: this.opts.getProjects(),
      policy: this.opts.getRunnerPolicy(),
    });

    const runnerBin = this.resolveBinaryPath('webcodex-runner');
    if (!fs.existsSync(runnerBin)) {
      throw new Error(`webcodex-runner binary not found at ${runnerBin}`);
    }

    const handle = this.opts.processGuard.spawnManaged(
      'webcodex-runner',
      runnerBin,
      ['--config', this.opts.paths.runnerConfigFile, '--server-url', serverUrl, '--stop-on-stdin-eof'],
      { env, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.runnerHandle = handle;

    const runnerStdoutLog = createFilteredLogWriter(line =>
      this.opts.logManager.append('webcodex-runner', line),
    );
    const runnerStderrLog = createFilteredLogWriter(line =>
      this.opts.logManager.append('webcodex-runner', line),
    );
    handle.child.stdout?.on('data', chunk => {
      runnerStdoutLog.push(chunk.toString('utf8'));
    });
    handle.child.stderr?.on('data', chunk => {
      runnerStderrLog.push(chunk.toString('utf8'));
    });

    let earlyExitDetail: string | null = null;
    handle.child.once('exit', (code, signal) => {
      runnerStdoutLog.flush();
      runnerStderrLog.flush();
      earlyExitDetail = `code=${code}, signal=${signal}`;
      if (this.runnerHandle === handle) {
        this.runnerConnected = false;
        this.opts.logManager.warn(
          'webcodex-runner',
          `webcodex-runner exited (code=${code}, signal=${signal})`,
        );
        if (!this.stopping && !this.suppressCrashRecovery) {
          this.handleUnexpectedExit(`webcodex-runner exited unexpectedly (code=${code}, signal=${signal})`);
        }
      }
    });

    // Brief settle window so runner finishes websocket registration with server
    await new Promise(r => setTimeout(r, 450));
    if (earlyExitDetail !== null || handle.child.exitCode !== null || handle.child.killed) {
      throw new Error(`webcodex-runner terminated immediately after launch (${earlyExitDetail ?? `exitCode=${handle.child.exitCode}`})`);
    }
  }

  /**
   * Re-renders `runner.toml` and `project-registry/*.toml` and smoothly reloads `webcodex-runner`
   * whenever the user adds/removes projects or toggles read-only safe mode.
   */
  async syncProjectsAndPolicy(): Promise<void> {
    const cfg = this.opts.getRuntimeConfig();
    if (cfg.mode !== 'embedded' || !this.activeServerUrl || !this.serverHealthy) {
      return;
    }

    const runnerToken = this.opts.vault.get(VAULT_RUNNER_TOKEN_KEY);
    const deviceId = this.opts.vault.get(VAULT_DEVICE_ID_KEY);
    if (!runnerToken || !deviceId) return;

    this.suppressCrashRecovery = true;
    try {
      const env = await this.getChildEnv();
      await this.launchRunnerProcess(this.activeServerUrl, runnerToken, deviceId, env);
      this.runnerConnected = true;
      this.opts.logManager.info('studio-main', 'Reloaded webcodex-runner with updated projects/policy.');
      this.emitStatus();
    } finally {
      this.suppressCrashRecovery = false;
    }
  }

  private handleUnexpectedExit(reason: string): void {
    if (this.stopping) return;

    const now = Date.now();
    this.crashTimestamps = this.crashTimestamps.filter(ts => now - ts <= CRASH_WINDOW_MS);
    this.crashTimestamps.push(now);

    if (this.crashTimestamps.length > MAX_CRASHES_IN_WINDOW) {
      this.setState(
        'circuit-broken',
        `Runtime crashed ${this.crashTimestamps.length} times within 60s. Last error: ${reason}. Click Restart Runtime to retry.`,
      );
      this.opts.logManager.error('studio-main', `Runtime circuit-broken: ${reason}`);
      return;
    }

    const backoffMs = RESTART_BACKOFF_MS[Math.min(this.crashTimestamps.length - 1, RESTART_BACKOFF_MS.length - 1)] ?? 5000;
    this.restartCount += 1;
    this.setState('recovering', `${reason} (retrying in ${backoffMs}ms)`);
    this.opts.logManager.warn('studio-main', `Scheduling runtime recovery #${this.restartCount} in ${backoffMs}ms`);

    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
    this.recoveryTimer = setTimeout(() => {
      if (!this.stopping) {
        void this.start();
      }
    }, backoffMs);
  }

  async manualRestart(): Promise<void> {
    this.crashTimestamps = [];
    this.cachedChildEnv = null;
    await this.start();
  }

  async createRemotePairing(clientId?: string): Promise<RemotePairingResult> {
    if (!this.activeServerUrl || !this.serverHealthy) {
      throw new Error('Embedded WebCodex Server is not running.');
    }
    const env = await this.getChildEnv();
    const cliBin = this.resolveBinaryPath('webcodex');
    const resolvedClientId = (clientId || `remote-${crypto.randomBytes(3).toString('hex')}`).trim();

    const res = await runCliCommand(
      cliBin,
      [
        'pairing',
        'create',
        '--server-url',
        this.activeServerUrl,
        '--env-file',
        this.opts.paths.webcodexEnvFile,
        '--username',
        'studio',
        '--client-id',
        resolvedClientId,
        '--no-system-proxy',
        '--json',
      ],
      { env, timeoutMs: 12_000 },
    );

    if (res.exitCode !== 0) {
      throw new Error(`Failed to create remote pairing: ${res.stderr || res.stdout}`);
    }

    const parsed = JSON.parse(res.stdout) as { pairing_code: string; expires_at?: string | number };
    const expiresAt =
      typeof parsed.expires_at === 'number'
        ? parsed.expires_at
        : parsed.expires_at
          ? Date.parse(parsed.expires_at)
          : Date.now() + 10 * 60 * 1000;

    const command = `webcodex login ${this.activeServerUrl} --code ${parsed.pairing_code} --device ${resolvedClientId}`;
    return {
      pairingCode: parsed.pairing_code,
      expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + 10 * 60 * 1000,
      command,
      serverUrl: this.activeServerUrl,
      clientId: resolvedClientId,
    };
  }

  private discoverExternalUserToken(): string | null {
    const home = os.homedir();
    const candidates = [
      path.join(home, '.config', 'webcodex', 'webcodex-user-token'),
      path.join(home, 'Library', 'Application Support', 'dev.webcodex.desktop', 'webcodex-user-token'),
      path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'dev.webcodex.desktop', 'webcodex-user-token'),
    ];
    for (const file of candidates) {
      if (fs.existsSync(file)) {
        try {
          const val = fs.readFileSync(file, 'utf8').trim();
          if (val) return val;
        } catch {
          // ignore
        }
      }
    }
    return null;
  }

  scanExternalWebCodex(): { found: boolean; url?: string; tokenAvailable?: boolean } {
    const home = os.homedir();
    const runnerFiles = [
      path.join(home, '.config', 'webcodex', 'runner.toml'),
      path.join(home, 'Library', 'Application Support', 'dev.webcodex.desktop', 'runner.toml'),
      path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'dev.webcodex.desktop', 'runner.toml'),
    ];

    for (const file of runnerFiles) {
      const creds = parseRunnerTomlCredentials(file);
      if (creds.serverUrl) {
        return {
          found: true,
          url: creds.serverUrl,
          tokenAvailable: Boolean(this.discoverExternalUserToken()),
        };
      }
    }
    return { found: false };
  }

  setExternalToken(token: string): void {
    if (token.trim()) {
      this.opts.vault.set(VAULT_EXTERNAL_TOKEN_KEY, token.trim());
    } else {
      this.opts.vault.delete(VAULT_EXTERNAL_TOKEN_KEY);
    }
  }

  private async stopProcessesOnly(): Promise<void> {
    this.suppressCrashRecovery = true;
    try {
      const r = this.runnerHandle;
      const s = this.serverHandle;
      this.runnerHandle = null;
      this.serverHandle = null;
      await this.opts.processGuard.terminate(r, 2500);
      await this.opts.processGuard.terminate(s, 2500);
      this.runnerConnected = false;
      this.serverHealthy = false;
    } finally {
      this.suppressCrashRecovery = false;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
    this.setState('stopping', null);
    await this.stopProcessesOnly();
    this.setState('idle', null);
  }
}
