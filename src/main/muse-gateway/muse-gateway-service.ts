// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Session } from 'electron';
import type {
  MuseAccountAddInput,
  MuseAccountPatchInput,
  MuseAccountPublicDto,
  MuseGatewayConfig,
  MuseGatewayStatusDto,
  MuseQuotaDto,
} from '@shared';
import type { LogManager } from '../storage/log-manager';
import type { SecretVault } from '../storage/secret-vault';
import type { PowerMonitorLike } from '../window/cookie-sync-manager';
import { MuseAccountStore, type WorkspaceCookieBridge } from './account-store';
import { ElectronMuseBrowserWorker } from './browser-worker';
import { MuseHttpServer } from './http-server';
import {
  DailyKeepaliveScheduler,
  type DailyKeepaliveSchedulerOptions,
  type KeepaliveTriggerReason,
} from './keepalive-scheduler';
import { cleanAuthCookies, hasEssentialMuseCookies, parseCookieInput } from './prompt-builder';
import { renewSessionHttp } from './session-keepalive';
import {
  MUSE_SITE_URL,
  MuseAuthError,
  MuseSessionUnavailableError,
  type MuseCookieExpiryMap,
  type MuseCookieMap,
  type MuseSessionCredentials,
  type MuseWorkerPort,
  WORKSPACE_ACCOUNT_ID,
} from './types';

const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export function detectLanIpv4Addresses(): string[] {
  const ifaces = os.networkInterfaces();
  const ips: string[] = [];
  for (const entries of Object.values(ifaces)) {
    for (const addr of entries ?? []) {
      if (
        addr.family === 'IPv4' &&
        !addr.internal &&
        addr.address &&
        !addr.address.startsWith('169.254.') &&
        !addr.address.startsWith('198.18.') &&
        !addr.address.startsWith('198.19.')
      ) {
        if (!ips.includes(addr.address)) ips.push(addr.address);
      }
    }
  }
  return ips;
}

export function createElectronWorkspaceCookieBridge(aiSession: Session): WorkspaceCookieBridge {
  return {
    async readMuseCookies(): Promise<MuseSessionCredentials> {
      const list = await aiSession.cookies.get({ url: MUSE_SITE_URL });
      const cookies: MuseCookieMap = {};
      const cookiesExp: MuseCookieExpiryMap = {};
      for (const c of list) {
        if (!c.name || !c.value) continue;
        cookies[c.name] = c.value;
        if (typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate) && c.expirationDate > 0) {
          cookiesExp[c.name] = Math.floor(c.expirationDate);
        }
      }
      return cleanAuthCookies(cookies, cookiesExp);
    },
    async writeMuseCookies(cookies: MuseCookieMap, cookiesExp: MuseCookieExpiryMap): Promise<void> {
      for (const [name, value] of Object.entries(cookies)) {
        if (!value) continue;
        const exp = cookiesExp[name];
        const isHostPrefixed = name.startsWith('__Host-');
        await aiSession.cookies
          .set({
            url: MUSE_SITE_URL,
            name,
            value,
            path: '/',
            secure: true,
            httpOnly: isHostPrefixed || name === 'hatch_sess' || name === 'hatch_vml',
            sameSite: isHostPrefixed ? 'strict' : 'lax',
            ...(isHostPrefixed ? {} : { domain: '.muse.ai' }),
            ...(exp && exp > 0 ? { expirationDate: exp } : {}),
          })
          .catch(() => {});
      }
    },
  };
}

export interface MuseGatewayServiceOptions {
  stateDir: string;
  mediaDir: string;
  aiSession?: Session;
  workspaceBridge?: WorkspaceCookieBridge;
  vault: SecretVault;
  logManager?: LogManager;
  cleanUa?: string;
  getConfig: () => MuseGatewayConfig;
  workerOverride?: MuseWorkerPort;
  fetchImpl?: typeof fetch;
  now?: () => number;
  powerMonitorLike?: PowerMonitorLike | null;
  keepaliveSchedulerOptions?: Partial<
    Pick<DailyKeepaliveSchedulerOptions, 'maxSliceMs' | 'startupCatchupDelayMs' | 'resumeDelayMs'>
  >;
  onStatusChanged?: () => void;
}

export class MuseGatewayService {
  private readonly opts: MuseGatewayServiceOptions;
  private readonly store: MuseAccountStore;
  private readonly worker: MuseWorkerPort;
  private readonly httpServer: MuseHttpServer;
  private readonly keepaliveScheduler: DailyKeepaliveScheduler;

  private lastError: string | null = null;
  private keepaliveRunning = false;
  private keepaliveInFlight: Promise<{ ok: boolean; summary: string }> | null = null;
  private cleanupTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(opts: MuseGatewayServiceOptions) {
    this.opts = opts;
    fs.mkdirSync(opts.stateDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(opts.mediaDir, { recursive: true, mode: 0o700 });

    const workspaceBridge =
      opts.workspaceBridge ?? (opts.aiSession ? createElectronWorkspaceCookieBridge(opts.aiSession) : undefined);

    this.store = new MuseAccountStore({
      stateDir: opts.stateDir,
      vault: opts.vault,
      workspaceBridge,
      getUseWorkspaceSession: () => opts.getConfig().useWorkspaceSession,
      getMaxConcurrency: () => opts.getConfig().maxConcurrency,
      onChange: () => opts.onStatusChanged?.(),
    });

    const persistedKeepalive = this.store.getKeepaliveState();
    this.keepaliveScheduler = new DailyKeepaliveScheduler({
      initialLastRunAt: persistedKeepalive.lastRunAt,
      initialLastSlotKey: persistedKeepalive.lastSlotKey,
      now: opts.now,
      powerMonitorLike: opts.powerMonitorLike,
      maxSliceMs: opts.keepaliveSchedulerOptions?.maxSliceMs,
      startupCatchupDelayMs: opts.keepaliveSchedulerOptions?.startupCatchupDelayMs,
      resumeDelayMs: opts.keepaliveSchedulerOptions?.resumeDelayMs,
      onTrigger: async (slot, reason) => {
        await this.keepaliveAllAccounts({ slotKey: slot.key, reason });
      },
      onScheduleChanged: () => opts.onStatusChanged?.(),
    });

    this.worker =
      opts.workerOverride ??
      new ElectronMuseBrowserWorker({
        logManager: opts.logManager,
        cleanUa: opts.cleanUa,
        getMaxWorkers: () => opts.getConfig().maxConcurrency,
      });

    this.httpServer = new MuseHttpServer({
      store: this.store,
      worker: this.worker,
      mediaDir: opts.mediaDir,
      getConfig: opts.getConfig,
      logManager: opts.logManager,
      fetchImpl: opts.fetchImpl,
      onStatusChanged: () => opts.onStatusChanged?.(),
    });
  }

  async bootstrap(): Promise<void> {
    await this.store.refreshWorkspaceCookies();
    await this.applyConfig();
  }

  async applyConfig(): Promise<void> {
    if (this.disposed) return;
    const cfg = this.opts.getConfig();
    this.lastError = null;

    // Daily keepalive runs independently of whether the HTTP API gateway is enabled
    this.syncKeepaliveScheduler();

    if (!cfg.enabled) {
      this.stopCleanupTimer();
      await Promise.allSettled([this.httpServer.stop(), this.worker.closeAllWorkers?.()]);
      this.opts.onStatusChanged?.();
      return;
    }

    // Ensure an API key exists automatically on first enable or when LAN access is active
    if (!this.store.hasApiKey()) {
      this.store.ensureApiKey();
    }

    const desiredHost: '127.0.0.1' | '0.0.0.0' = cfg.allowLanAccess ? '0.0.0.0' : '127.0.0.1';
    const needsRestart =
      !this.httpServer.isRunning() ||
      this.httpServer.getBoundHost() !== desiredHost ||
      this.httpServer.getBoundPort() !== cfg.port;

    if (needsRestart) {
      try {
        await this.httpServer.start(desiredHost, cfg.port);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = `无法在 ${desiredHost}:${cfg.port} 启动 Muse API 服务: ${msg}`;
        this.opts.logManager?.error('studio-main', `[MuseGateway] ${this.lastError}`);
      }
    }

    this.syncCleanupTimer();
    await this.store.refreshWorkspaceCookies();
    this.opts.onStatusChanged?.();
  }

  private syncKeepaliveScheduler(): void {
    const cfg = this.opts.getConfig();
    this.keepaliveScheduler.configure({
      enabled: cfg.keepaliveEnabled,
      times: cfg.keepaliveTimes,
    });
  }

  private syncCleanupTimer(): void {
    const cfg = this.opts.getConfig();
    if (cfg.enabled) {
      if (!this.cleanupTimer) {
        this.cleanupTimer = setInterval(() => {
          this.cleanupExpiredMedia();
        }, CLEANUP_INTERVAL_MS);
        this.cleanupTimer.unref();
        this.cleanupExpiredMedia();
      }
    } else {
      this.stopCleanupTimer();
    }
  }

  private stopCleanupTimer(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  private cleanupExpiredMedia(): void {
    const days = this.opts.getConfig().mediaRetentionDays;
    if (!days || days <= 0) return;
    const cutoffMs = Date.now() - days * 86_400_000;
    try {
      for (const name of fs.readdirSync(this.opts.mediaDir)) {
        const fp = path.join(this.opts.mediaDir, name);
        try {
          const stat = fs.statSync(fp);
          if (stat.isFile() && stat.mtimeMs < cutoffMs) {
            fs.unlinkSync(fp);
          }
        } catch {
          // Ignore per-file cleanup failures
        }
      }
    } catch {
      // Ignore missing media dir
    }
  }

  private countMediaFiles(): number {
    try {
      return fs.readdirSync(this.opts.mediaDir).filter(f => !f.startsWith('.')).length;
    } catch {
      return 0;
    }
  }

  getStatus(): MuseGatewayStatusDto {
    const running = this.httpServer.isRunning();
    const bindHost = this.httpServer.getBoundHost();
    const port = this.httpServer.getBoundPort();
    const localBaseUrl = running && port ? `http://127.0.0.1:${port}/v1` : null;
    const lanBaseUrls =
      running && port && bindHost === '0.0.0.0'
        ? detectLanIpv4Addresses().map(ip => `http://${ip}:${port}/v1`)
        : [];

    const keepalive = this.store.getKeepaliveState();

    return {
      running,
      bindHost,
      port,
      localBaseUrl,
      lanBaseUrls,
      hasApiKey: this.store.hasApiKey(),
      activeRequests: this.store.getActiveRequestCount(),
      activeWorkers: this.worker.getActiveWorkerCount(),
      lastError: this.lastError,
      lastKeepaliveAt: keepalive.lastRunAt,
      nextKeepaliveAt: this.keepaliveScheduler.getNextRunAt(),
      keepaliveRunning: this.keepaliveRunning,
      lastKeepaliveSummary: keepalive.lastSummary,
      lastKeepaliveOk: keepalive.lastOk,
      mediaDir: this.opts.mediaDir,
      mediaFileCount: this.countMediaFiles(),
      accounts: this.store.getPublicAccountsSync(),
      recentTasks: this.store.listTaskSummaries(12),
    };
  }

  // ---------------- Shell Management Actions ----------------

  getApiKey(): string {
    return this.store.getApiKey();
  }

  setApiKey(nextKey: string): { ok: boolean; apiKey: string; error?: string } {
    const trimmed = nextKey.trim();
    if (!trimmed && this.opts.getConfig().allowLanAccess) {
      return {
        ok: false,
        apiKey: this.store.getApiKey(),
        error: '局域网访问模式下不允许清空 API Key，请先关闭局域网访问或设置有效密钥。',
      };
    }
    const saved = this.store.setApiKey(trimmed);
    return { ok: true, apiKey: saved };
  }

  rotateApiKey(): { ok: boolean; apiKey: string } {
    return { ok: true, apiKey: this.store.rotateApiKey() };
  }

  addAccount(input: MuseAccountAddInput): { ok: boolean; account?: MuseAccountPublicDto; error?: string } {
    const parsed = parseCookieInput(input.cookieText);
    if (!hasEssentialMuseCookies(parsed.cookies)) {
      return {
        ok: false,
        error: '未检测到必需的 hatch_sess Cookie。请粘贴完整的 muse.ai Cookie 字符串或导出的 JSON。',
      };
    }
    const account = this.store.addPoolAccount(parsed, input.label);
    return { ok: true, account };
  }

  async captureWorkspaceAccount(
    label?: string,
  ): Promise<{ ok: boolean; account?: MuseAccountPublicDto; error?: string }> {
    const creds = await this.store.refreshWorkspaceCookies();
    if (!hasEssentialMuseCookies(creds.cookies)) {
      return {
        ok: false,
        error: '当前 Studio 工作区未检测到 muse.ai 登录态（缺少 hatch_sess），请先登录 muse.ai 或从 Chrome/Edge 导入会话。',
      };
    }
    const account = this.store.addPoolAccount(creds, label || `Workspace Snapshot ${new Date().toLocaleDateString()}`);
    return { ok: true, account };
  }

  updateAccount(patch: MuseAccountPatchInput): { ok: boolean; account?: MuseAccountPublicDto; error?: string } {
    if (patch.id === WORKSPACE_ACCOUNT_ID) {
      return { ok: false, error: '工作区直连会话请通过上方的「复用 Studio 登录态」开关控制。' };
    }
    let creds: MuseSessionCredentials | undefined;
    if (patch.cookieText !== undefined && patch.cookieText.trim()) {
      const parsed = parseCookieInput(patch.cookieText);
      if (!hasEssentialMuseCookies(parsed.cookies)) {
        return { ok: false, error: '更新的 Cookie 缺少必需的 hatch_sess。' };
      }
      creds = parsed;
    }
    const updated = this.store.updatePoolAccount(patch.id, {
      label: patch.label,
      enabled: patch.enabled,
      creds,
    });
    if (!updated) return { ok: false, error: '未找到指定账号。' };
    if (patch.enabled === false) {
      void this.worker.closeAccountWorker(patch.id);
    }
    return { ok: true, account: updated };
  }

  async removeAccount(accountId: string): Promise<{ ok: boolean }> {
    await this.worker.closeAccountWorker(accountId);
    const removed = this.store.removePoolAccount(accountId);
    return { ok: removed };
  }

  async testAccount(accountId: string): Promise<{ ok: boolean; message: string }> {
    const acc = await this.store.resolveAccount(accountId);
    if (!acc) return { ok: false, message: '未找到指定账号。' };
    if (!hasEssentialMuseCookies(acc.cookies)) {
      this.store.markAccountHealth(accountId, false, '缺少 hatch_sess 登录凭据');
      return { ok: false, message: '缺少 hatch_sess 登录凭据，请先登录 muse.ai 或导入有效 Cookie。' };
    }

    try {
      const res = await renewSessionHttp(acc.cookies, acc.cookiesExp, {
        wakeVm: true,
        allowOneTap: true,
        fetchImpl: this.opts.fetchImpl,
        logManager: this.opts.logManager,
      });
      await this.store.persistRotatedCookies(accountId, res.cookies, res.cookiesExp);
      const vmLabel =
        res.vmState && res.vmState.toUpperCase() !== 'UNKNOWN'
          ? `VM=${res.vmState}`
          : res.wakeRequested
            ? 'VM 已发送唤醒'
            : 'VM 待首次对话唤醒';
      const summary = [
        '会话有效',
        vmLabel,
        res.oneTapRenewed ? 'One-Tap 已续签 30d' : '',
      ]
        .filter(Boolean)
        .join(' · ');
      this.store.markAccountHealth(accountId, true, summary, true);
      return { ok: true, message: summary };
    } catch (err) {
      if (err instanceof MuseSessionUnavailableError) {
        if (err.rotated && Object.keys(err.cookies).length > 0) {
          await this.store.persistRotatedCookies(accountId, err.cookies, err.cookiesExp);
        }
        this.store.markAccountHealth(accountId, null, err.message);
        return { ok: false, message: err.message };
      }
      if (err instanceof MuseAuthError) {
        this.store.markAccountHealth(accountId, false, err.message);
        return { ok: false, message: err.message };
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.store.markAccountHealth(accountId, null, msg);
      return { ok: false, message: msg };
    }
  }

  async keepaliveAllAccounts(meta?: {
    slotKey?: string | null;
    reason?: 'manual' | KeepaliveTriggerReason;
  }): Promise<{ ok: boolean; summary: string }> {
    if (this.keepaliveInFlight) {
      return this.keepaliveInFlight;
    }

    const reason = meta?.reason ?? 'manual';
    const run = (async (): Promise<{ ok: boolean; summary: string }> => {
      this.keepaliveRunning = true;
      this.opts.onStatusChanged?.();
      try {
        await this.store.refreshWorkspaceCookies();
        const accounts = await this.store.listResolvedAccounts();
        const targets = accounts.filter(a => a.enabled && hasEssentialMuseCookies(a.cookies));
        const nowMs = (this.opts.now ?? Date.now)();

        if (targets.length === 0) {
          const summary = '没有可保活的 Muse 账号（请先登录 muse.ai 或添加账号）。';
          if (reason === 'manual') {
            this.keepaliveScheduler.markExternalRun(nowMs);
          }
          this.store.recordKeepaliveResult({
            runAt: nowMs,
            slotKey: meta?.slotKey ?? this.keepaliveScheduler.getLastExecutedSlotKey(),
            ok: false,
            summary,
          });
          this.opts.logManager?.info('studio-main', `[MuseGateway] Keepalive (${reason}): ${summary}`);
          return { ok: false, summary };
        }

        let okCount = 0;
        let failCount = 0;
        for (const acc of targets) {
          if (this.disposed) break;
          const res = await this.testAccount(acc.id);
          if (res.ok) okCount += 1;
          else failCount += 1;
        }

        const finishedAt = (this.opts.now ?? Date.now)();
        const ok = failCount === 0;
        const summary = `已完成全池保活：${okCount} 个正常${failCount > 0 ? `，${failCount} 个异常` : ''}`;
        if (reason === 'manual') {
          this.keepaliveScheduler.markExternalRun(finishedAt);
        }
        this.store.recordKeepaliveResult({
          runAt: finishedAt,
          slotKey: meta?.slotKey ?? this.keepaliveScheduler.getLastExecutedSlotKey(),
          ok,
          summary,
        });
        this.opts.logManager?.info('studio-main', `[MuseGateway] Keepalive (${reason}): ${summary}`);
        return { ok, summary };
      } finally {
        this.keepaliveRunning = false;
        this.keepaliveInFlight = null;
        this.opts.onStatusChanged?.();
      }
    })();

    this.keepaliveInFlight = run;
    return run;
  }

  async queryAccountQuota(accountId: string): Promise<{ ok: boolean; quota?: MuseQuotaDto; error?: string }> {
    const acc = await this.store.resolveAccount(accountId);
    if (!acc || !hasEssentialMuseCookies(acc.cookies)) {
      return { ok: false, error: '该账号缺少有效登录凭据，无法查询额度。' };
    }
    try {
      const quota = await this.worker.queryQuota(acc.id, acc.cookies, acc.cookiesExp);
      this.store.saveAccountQuota(acc.id, quota);
      return { ok: true, quota };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  clearTasks(): { ok: boolean; removed: number } {
    const removed = this.store.clearFinishedTasks();
    return { ok: true, removed };
  }

  async refreshWorkspaceSession(): Promise<void> {
    await this.store.refreshWorkspaceCookies();
    this.opts.onStatusChanged?.();
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.keepaliveScheduler.dispose();
    this.stopCleanupTimer();
    await Promise.allSettled([this.httpServer.stop(), this.worker.disposeAll()]);
    this.store.flush();
  }
}
