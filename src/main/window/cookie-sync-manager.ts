// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { Session } from 'electron';
import type { CookieSyncBrowser, CookieSyncStatusDto } from '@shared';
import type { LogManager } from '../storage/log-manager';
import type { SecretVault } from '../storage/secret-vault';
import { syncGoogleRotatingCookies, type SyncGoogleRotatingCookiesResult } from './clean-session';

const DEFAULT_SYNC_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes (PSIDRTS lifetime is ~10 minutes)
const DEFAULT_RESUME_DELAY_MS = 8_000; // Give Chrome/Edge a few seconds after OS wake to rotate cookies
const MAX_BACKOFF_MS = 60 * 60 * 1000; // Cap error backoff at 1 hour

export interface PowerMonitorLike {
  on(event: 'resume', listener: () => void): unknown;
  removeListener(event: 'resume', listener: () => void): unknown;
}

export interface CookieSyncRuntimeConfig {
  enabled: boolean;
  browser: CookieSyncBrowser | null;
  profileName: string;
}

export interface CookieSyncManagerOptions {
  aiSession: Session;
  vault: SecretVault;
  logManager?: LogManager;
  getSyncConfig: () => CookieSyncRuntimeConfig;
  onStatusChanged?: () => void;
  intervalMs?: number;
  resumeDelayMs?: number;
  baseDirOverride?: string;
  syncFn?: typeof syncGoogleRotatingCookies;
  powerMonitorLike?: PowerMonitorLike | null;
}

function vaultKeyForBrowser(browser: CookieSyncBrowser): string {
  return `cookie-sync:mac-aes-key:${browser}`;
}

/**
 * Periodically and silently refreshes Google DBSC rotating cookies
 * (`__Secure-1PSIDTS`, `__Secure-3PSIDTS`, `__Secure-1PSIDRTS`, `__Secure-3PSIDRTS`, `__Host-GAPSTS`)
 * from the user's authorized Chrome/Edge profile into `persist:ai-workspace`.
 */
export class CookieSyncManager {
  private readonly opts: CookieSyncManagerOptions;
  private readonly intervalMs: number;
  private readonly resumeDelayMs: number;
  private readonly syncFn: typeof syncGoogleRotatingCookies;
  private readonly memoryKeys = new Map<CookieSyncBrowser, Buffer>();

  private syncTimer: NodeJS.Timeout | null = null;
  private resumeTimer: NodeJS.Timeout | null = null;
  private powerMonitor: PowerMonitorLike | null = null;
  private resumeListenerAttached = false;
  private inFlight: Promise<SyncGoogleRotatingCookiesResult | null> | null = null;
  private disposed = false;

  private lastDbMtimeMs = 0;
  private consecutiveErrors = 0;
  private lastLoggedWarningKey: string | null = null;

  private lastSyncedAt: number | null = null;
  private lastUpdatedCount = 0;
  private lastResult: CookieSyncStatusDto['lastResult'] = 'idle';
  private lastError: string | null = null;

  private readonly handleSystemResume = () => {
    if (this.disposed) return;
    const cfg = this.opts.getSyncConfig();
    if (!cfg.enabled || !cfg.browser) return;

    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
    }
    this.resumeTimer = setTimeout(() => {
      this.resumeTimer = null;
      if (!this.disposed) {
        void this.syncNow('resume', true);
      }
    }, this.resumeDelayMs);
  };

  constructor(opts: CookieSyncManagerOptions) {
    this.opts = opts;
    this.intervalMs = opts.intervalMs ?? DEFAULT_SYNC_INTERVAL_MS;
    this.resumeDelayMs = opts.resumeDelayMs ?? DEFAULT_RESUME_DELAY_MS;
    this.syncFn = opts.syncFn ?? syncGoogleRotatingCookies;
    this.powerMonitor = opts.powerMonitorLike !== undefined ? opts.powerMonitorLike : this.resolveElectronPowerMonitor();
  }

  private resolveElectronPowerMonitor(): PowerMonitorLike | null {
    try {
      // Dynamic require keeps unit tests decoupled from Electron runtime
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as { powerMonitor?: PowerMonitorLike };
      return electron?.powerMonitor ?? null;
    } catch {
      return null;
    }
  }

  private getCachedKey(browser: CookieSyncBrowser): Buffer | null {
    const cached = this.memoryKeys.get(browser);
    if (cached && cached.length === 16) return cached;

    const stored = this.opts.vault.get(vaultKeyForBrowser(browser));
    if (!stored) return null;
    try {
      const buf = Buffer.from(stored, 'base64');
      if (buf.length === 16) {
        this.memoryKeys.set(browser, buf);
        return buf;
      }
    } catch {
      // Ignore malformed stored key
    }
    return null;
  }

  private deleteCachedKey(browser: CookieSyncBrowser): void {
    const existing = this.memoryKeys.get(browser);
    if (existing) {
      existing.fill(0);
      this.memoryKeys.delete(browser);
    }
    this.opts.vault.delete(vaultKeyForBrowser(browser));
  }

  saveCachedKey(browser: CookieSyncBrowser, key: Buffer): void {
    if (!Buffer.isBuffer(key) || key.length !== 16) return;
    const copy = Buffer.from(key);
    const prev = this.memoryKeys.get(browser);
    if (prev) prev.fill(0);
    this.memoryKeys.set(browser, copy);
    this.opts.vault.set(vaultKeyForBrowser(browser), copy.toString('base64'));
  }

  clearCachedKeys(): void {
    for (const browser of ['chrome', 'edge'] as const) {
      this.deleteCachedKey(browser);
    }
    this.stopTimers();
    this.detachResumeListener();
    this.lastDbMtimeMs = 0;
    this.consecutiveErrors = 0;
    this.lastLoggedWarningKey = null;
    this.lastSyncedAt = null;
    this.lastUpdatedCount = 0;
    this.lastResult = 'idle';
    this.lastError = null;
    this.opts.onStatusChanged?.();
  }

  recordManualImport(browser: CookieSyncBrowser, derivedMacKey?: Buffer | null): void {
    if (derivedMacKey && derivedMacKey.length === 16) {
      this.saveCachedKey(browser, derivedMacKey);
    }
    this.lastDbMtimeMs = 0;
    this.consecutiveErrors = 0;
    this.lastLoggedWarningKey = null;
    this.lastSyncedAt = null;
    this.lastUpdatedCount = 0;
    this.lastResult = 'idle';
    this.lastError = null;
    this.reconfigure(false);
  }

  start(): void {
    if (this.disposed) return;
    const cfg = this.opts.getSyncConfig();
    if (!cfg.enabled || !cfg.browser) {
      this.stopTimers();
      this.detachResumeListener();
      return;
    }

    this.attachResumeListener();
    // Run a silent startup sync to refresh cookies rotated while the app was closed
    void this.syncNow('startup', true);
  }

  reconfigure(triggerImmediateSync = true): void {
    if (this.disposed) return;
    const cfg = this.opts.getSyncConfig();
    if (!cfg.enabled || !cfg.browser) {
      this.stopTimers();
      this.detachResumeListener();
      this.consecutiveErrors = 0;
      this.lastLoggedWarningKey = null;
      this.lastError = null;
      this.lastResult = 'idle';
      this.opts.onStatusChanged?.();
      return;
    }

    this.attachResumeListener();
    this.consecutiveErrors = 0;
    this.lastLoggedWarningKey = null;
    if (triggerImmediateSync) {
      void this.syncNow('manual', true);
    } else {
      this.scheduleNext(this.intervalMs);
      this.opts.onStatusChanged?.();
    }
  }

  getStatus(): CookieSyncStatusDto {
    const cfg = this.opts.getSyncConfig();
    const hasCachedKey = cfg.browser ? this.getCachedKey(cfg.browser) !== null : false;
    return {
      enabled: cfg.enabled,
      browser: cfg.browser,
      profileName: cfg.profileName,
      hasCachedKey,
      lastSyncedAt: this.lastSyncedAt,
      lastUpdatedCount: this.lastUpdatedCount,
      lastResult: this.lastResult,
      lastError: this.lastError,
    };
  }

  async syncNow(
    reason: 'startup' | 'interval' | 'resume' | 'manual' = 'interval',
    force = false,
  ): Promise<SyncGoogleRotatingCookiesResult | null> {
    if (this.disposed) return null;
    if (this.inFlight) return this.inFlight;

    const cfg = this.opts.getSyncConfig();
    if (!cfg.enabled || !cfg.browser) {
      this.stopTimers();
      return null;
    }

    const browser = cfg.browser;
    const macAesKey = this.getCachedKey(browser);

    const run = (async (): Promise<SyncGoogleRotatingCookiesResult | null> => {
      try {
        const res = await this.syncFn(this.opts.aiSession, browser, {
          profileName: cfg.profileName || undefined,
          baseDirOverride: this.opts.baseDirOverride,
          macAesKey,
          lastDbMtimeMs: this.lastDbMtimeMs,
          force,
        });

        if (this.disposed) return res;

        if ((res.status === 'synced' || res.status === 'unchanged') && res.dbMtimeMs && res.dbMtimeMs > 0) {
          this.lastDbMtimeMs = res.dbMtimeMs;
        }

        if (res.status === 'synced') {
          this.consecutiveErrors = 0;
          this.lastLoggedWarningKey = null;
          this.lastSyncedAt = Date.now();
          this.lastUpdatedCount = res.updatedCount;
          this.lastResult = 'synced';
          this.lastError = null;
          this.opts.logManager?.info(
            'studio-main',
            res.sessionRotated
              ? `Cookie sync (${browser}/${res.profileName || cfg.profileName || 'Default'}, ${reason}): Google session refreshed in browser; synced ${res.updatedCount} paired Google cookie(s).`
              : `Cookie sync (${browser}/${res.profileName || cfg.profileName || 'Default'}, ${reason}): updated ${res.updatedCount} rotating Google cookie(s).`,
          );
          this.scheduleNext(this.intervalMs);
        } else if (res.status === 'unchanged') {
          this.consecutiveErrors = 0;
          this.lastLoggedWarningKey = null;
          this.lastSyncedAt = Date.now();
          this.lastUpdatedCount = 0;
          this.lastResult = 'unchanged';
          this.lastError = null;
          this.scheduleNext(this.intervalMs);
        } else if (res.status === 'signed-out') {
          this.consecutiveErrors = 0;
          this.lastUpdatedCount = 0;
          this.lastResult = 'signed-out';
          this.lastError = null;
          const warnKey = `signed-out:${browser}`;
          if (this.lastLoggedWarningKey !== warnKey) {
            this.lastLoggedWarningKey = warnKey;
            this.opts.logManager?.warn(
              'studio-main',
              `Cookie sync (${browser}/${res.profileName || cfg.profileName || 'Default'}) skipped: no active Google __Secure-1PSID found in browser.`,
            );
          }
          this.scheduleNext(this.intervalMs);
        } else if (res.status === 'needs-reauth') {
          this.deleteCachedKey(browser);
          this.consecutiveErrors = 0;
          this.lastUpdatedCount = 0;
          this.lastResult = 'needs-reauth';
          this.lastError = res.error ?? 'Re-authorization required.';
          this.stopTimers();
          const warnKey = `reauth:${browser}`;
          if (this.lastLoggedWarningKey !== warnKey) {
            this.lastLoggedWarningKey = warnKey;
            this.opts.logManager?.warn(
              'studio-main',
              `Cookie sync (${browser}) paused: ${this.lastError} Re-import once from Settings to re-authorize.`,
            );
          }
        } else {
          this.consecutiveErrors += 1;
          this.lastUpdatedCount = 0;
          this.lastResult = 'error';
          this.lastError = res.error ?? 'Unknown cookie sync error.';
          const warnKey = `error:${browser}:${this.lastError}`;
          if (this.lastLoggedWarningKey !== warnKey) {
            this.lastLoggedWarningKey = warnKey;
            this.opts.logManager?.warn(
              'studio-main',
              `Cookie sync (${browser}, ${reason}) failed (#${this.consecutiveErrors}): ${this.lastError}`,
            );
          }
          const backoffMs = Math.min(
            this.intervalMs * Math.pow(2, Math.min(this.consecutiveErrors, 4)),
            MAX_BACKOFF_MS,
          );
          this.scheduleNext(backoffMs);
        }

        this.opts.onStatusChanged?.();
        return res;
      } catch (err) {
        if (this.disposed) return null;
        this.consecutiveErrors += 1;
        this.lastUpdatedCount = 0;
        this.lastResult = 'error';
        this.lastError = err instanceof Error ? err.message : String(err);
        this.opts.logManager?.warn(
          'studio-main',
          `Cookie sync (${browser}, ${reason}) threw error (#${this.consecutiveErrors}): ${this.lastError}`,
        );
        const backoffMs = Math.min(
          this.intervalMs * Math.pow(2, Math.min(this.consecutiveErrors, 4)),
          MAX_BACKOFF_MS,
        );
        this.scheduleNext(backoffMs);
        this.opts.onStatusChanged?.();
        return null;
      } finally {
        this.inFlight = null;
      }
    })();

    this.inFlight = run;
    return run;
  }

  private scheduleNext(delayMs: number): void {
    if (this.disposed) return;
    const cfg = this.opts.getSyncConfig();
    if (!cfg.enabled || !cfg.browser) {
      this.stopTimers();
      return;
    }
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
    }
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      if (!this.disposed) {
        void this.syncNow('interval', false);
      }
    }, delayMs);
  }

  private stopTimers(): void {
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.resumeTimer) {
      clearTimeout(this.resumeTimer);
      this.resumeTimer = null;
    }
  }

  private attachResumeListener(): void {
    if (this.resumeListenerAttached || !this.powerMonitor) return;
    this.powerMonitor.on('resume', this.handleSystemResume);
    this.resumeListenerAttached = true;
  }

  private detachResumeListener(): void {
    if (!this.resumeListenerAttached || !this.powerMonitor) return;
    this.powerMonitor.removeListener('resume', this.handleSystemResume);
    this.resumeListenerAttached = false;
  }

  dispose(): void {
    this.disposed = true;
    this.stopTimers();
    this.detachResumeListener();
    for (const buf of this.memoryKeys.values()) {
      buf.fill(0);
    }
    this.memoryKeys.clear();
  }
}
