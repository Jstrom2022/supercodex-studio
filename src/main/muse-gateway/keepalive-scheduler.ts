// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { normalizeMuseKeepaliveTimes } from '@shared';
import type { PowerMonitorLike } from '../window/cookie-sync-manager';

const DEFAULT_MAX_SLICE_MS = 60_000;
const DEFAULT_STARTUP_CATCHUP_DELAY_MS = 3_000;
const DEFAULT_RESUME_DELAY_MS = 5_000;
const WAKE_JUMP_THRESHOLD_MS = 15_000;

export type KeepaliveTriggerReason = 'scheduled' | 'startup' | 'resume';

export interface KeepaliveSlot {
  /** Local date + time slot key, e.g. `2026-12-21@09:00` */
  key: string;
  /** Normalized 24h time string `HH:MM` */
  time: string;
  /** Local wall-clock epoch timestamp in milliseconds */
  timestampMs: number;
}

export interface DailyKeepaliveScheduleConfig {
  enabled: boolean;
  times: readonly string[];
}

export interface DailyKeepaliveSchedulerOptions {
  initialLastRunAt?: number | null;
  initialLastSlotKey?: string | null;
  now?: () => number;
  maxSliceMs?: number;
  startupCatchupDelayMs?: number;
  resumeDelayMs?: number;
  powerMonitorLike?: PowerMonitorLike | null;
  onTrigger: (slot: KeepaliveSlot, reason: KeepaliveTriggerReason) => Promise<void> | void;
  onScheduleChanged?: () => void;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalSlotKey(date: Date, time: string): string {
  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  return `${y}-${m}-${d}@${time}`;
}

function collectCandidateSlots(normalizedTimes: readonly string[], nowMs: number): KeepaliveSlot[] {
  if (normalizedTimes.length === 0) return [];
  const base = new Date(nowMs);
  const year = base.getFullYear();
  const month = base.getMonth();
  const day = base.getDate();

  const slots: KeepaliveSlot[] = [];
  for (const dayOffset of [-1, 0, 1]) {
    for (const time of normalizedTimes) {
      const [hhStr, mmStr] = time.split(':');
      const hh = Number.parseInt(hhStr!, 10);
      const mm = Number.parseInt(mmStr!, 10);
      const dt = new Date(year, month, day + dayOffset, hh, mm, 0, 0);
      slots.push({
        key: formatLocalSlotKey(dt, time),
        time,
        timestampMs: dt.getTime(),
      });
    }
  }
  slots.sort((a, b) => a.timestampMs - b.timestampMs);
  return slots;
}

/**
 * Returns the most recent scheduled slot at or before `nowMs`.
 */
export function computeLatestDueSlot(times: readonly string[], nowMs: number): KeepaliveSlot | null {
  const normalized = normalizeMuseKeepaliveTimes(times);
  if (normalized.length === 0) return null;
  const candidates = collectCandidateSlots(normalized, nowMs);
  let latest: KeepaliveSlot | null = null;
  for (const slot of candidates) {
    if (slot.timestampMs <= nowMs) {
      latest = slot;
    } else {
      break;
    }
  }
  return latest;
}

/**
 * Returns the next scheduled slot strictly after `nowMs`.
 */
export function computeNextKeepaliveSlot(times: readonly string[], nowMs: number): KeepaliveSlot | null {
  const normalized = normalizeMuseKeepaliveTimes(times);
  if (normalized.length === 0) return null;
  const candidates = collectCandidateSlots(normalized, nowMs);
  for (const slot of candidates) {
    if (slot.timestampMs > nowMs) {
      return slot;
    }
  }
  return null;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Wall-clock daily scheduler for Muse account keepalive:
 * - Runs at user-configured local `HH:MM` times regardless of HTTP gateway enabled state.
 * - Uses short timer slices + `powerMonitor.resume` so laptop sleep/hibernate never loses ticks.
 * - Performs at most one catch-up run when app downtime or OS sleep missed a scheduled slot.
 */
export class DailyKeepaliveScheduler {
  private readonly opts: DailyKeepaliveSchedulerOptions;
  private readonly now: () => number;
  private readonly maxSliceMs: number;
  private readonly startupCatchupDelayMs: number;
  private readonly resumeDelayMs: number;

  private powerMonitor: PowerMonitorLike | null = null;
  private resumeListenerAttached = false;
  private started = false;
  private disposed = false;

  private enabled = false;
  private times: string[] = [];
  private baselineMs: number;
  private lastExecutedSlotKey: string | null;
  private nextRunAt: number | null = null;

  private tickTimer: NodeJS.Timeout | null = null;
  private catchupTimer: NodeJS.Timeout | null = null;
  private lastTickExpectedAt: number | null = null;
  private inFlight = false;

  private readonly handleSystemResume = () => {
    if (this.disposed || !this.enabled || this.times.length === 0) return;
    this.stopTimers();
    this.scheduleDeferredCheck('resume', this.resumeDelayMs);
  };

  constructor(opts: DailyKeepaliveSchedulerOptions) {
    this.opts = opts;
    this.now = opts.now ?? (() => Date.now());
    this.maxSliceMs = Math.max(50, opts.maxSliceMs ?? DEFAULT_MAX_SLICE_MS);
    this.startupCatchupDelayMs = Math.max(0, opts.startupCatchupDelayMs ?? DEFAULT_STARTUP_CATCHUP_DELAY_MS);
    this.resumeDelayMs = Math.max(0, opts.resumeDelayMs ?? DEFAULT_RESUME_DELAY_MS);
    this.baselineMs =
      typeof opts.initialLastRunAt === 'number' && Number.isFinite(opts.initialLastRunAt) && opts.initialLastRunAt > 0
        ? opts.initialLastRunAt
        : this.now();
    this.lastExecutedSlotKey = opts.initialLastSlotKey ?? null;
    this.powerMonitor =
      opts.powerMonitorLike !== undefined ? opts.powerMonitorLike : this.resolveElectronPowerMonitor();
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

  getNextRunAt(): number | null {
    return this.nextRunAt;
  }

  getLastExecutedSlotKey(): string | null {
    return this.lastExecutedSlotKey;
  }

  /**
   * Starts or updates the daily schedule.
   * On first start, preserves persisted baseline so missed slots during app downtime can catch up once.
   * On subsequent config edits, advances baseline to now so past slots today do not fire unexpectedly.
   */
  configure(cfg: DailyKeepaliveScheduleConfig): void {
    if (this.disposed) return;

    const nextEnabled = Boolean(cfg.enabled);
    const nextTimes = normalizeMuseKeepaliveTimes(cfg.times);
    const isInitialStart = !this.started;
    const configChanged =
      isInitialStart || this.enabled !== nextEnabled || !sameStringArray(this.times, nextTimes);

    if (!configChanged) return;

    this.started = true;
    this.enabled = nextEnabled;
    this.times = nextTimes;

    if (!this.enabled || this.times.length === 0) {
      this.stopTimers();
      this.detachResumeListener();
      this.setNextRunAt(null);
      return;
    }

    this.attachResumeListener();
    this.stopTimers();

    if (isInitialStart) {
      const nowMs = this.now();
      const missed = this.findDueSlot(nowMs);
      this.recomputeNextSlot(nowMs);
      if (missed) {
        this.scheduleDeferredCheck('startup', this.startupCatchupDelayMs);
      } else {
        this.armSliceTimer(nowMs);
      }
      return;
    }

    // User toggled on or changed schedule times: start fresh from now without retroactive firing
    const nowMs = this.now();
    this.baselineMs = nowMs;
    this.recomputeNextSlot(nowMs);
    this.armSliceTimer(nowMs);
  }

  /**
   * Records a manual keepalive run so any already-passed slot will not trigger a redundant catch-up.
   */
  markExternalRun(timestampMs = this.now()): void {
    if (this.disposed) return;
    if (timestampMs > this.baselineMs) {
      this.baselineMs = timestampMs;
    }
    const due = computeLatestDueSlot(this.times, timestampMs);
    if (due) {
      this.lastExecutedSlotKey = due.key;
    }
  }

  private findDueSlot(nowMs: number): KeepaliveSlot | null {
    if (!this.enabled || this.times.length === 0) return null;
    const latest = computeLatestDueSlot(this.times, nowMs);
    if (!latest) return null;
    if (latest.timestampMs <= this.baselineMs) return null;
    if (this.lastExecutedSlotKey === latest.key) return null;
    return latest;
  }

  private setNextRunAt(next: number | null): void {
    if (this.nextRunAt === next) return;
    this.nextRunAt = next;
    this.opts.onScheduleChanged?.();
  }

  private recomputeNextSlot(nowMs: number): KeepaliveSlot | null {
    if (!this.enabled || this.times.length === 0) {
      this.setNextRunAt(null);
      return null;
    }
    const next = computeNextKeepaliveSlot(this.times, nowMs);
    this.setNextRunAt(next ? next.timestampMs : null);
    return next;
  }

  private scheduleDeferredCheck(reason: KeepaliveTriggerReason, delayMs: number): void {
    if (this.disposed || !this.enabled || this.times.length === 0) return;
    if (this.catchupTimer) {
      clearTimeout(this.catchupTimer);
      this.catchupTimer = null;
    }
    const runCheck = () => {
      this.catchupTimer = null;
      if (this.disposed || !this.enabled || this.times.length === 0) return;
      void this.checkAndTrigger(reason);
    };
    if (delayMs <= 0) {
      runCheck();
      return;
    }
    this.catchupTimer = setTimeout(runCheck, delayMs);
    this.catchupTimer.unref?.();
  }

  private armSliceTimer(nowMs = this.now()): void {
    if (this.disposed || !this.enabled || this.times.length === 0) return;
    if (this.tickTimer) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
    const next = this.recomputeNextSlot(nowMs);
    if (!next) return;

    const remaining = Math.max(50, next.timestampMs - nowMs);
    const sliceMs = Math.min(remaining, this.maxSliceMs);
    this.lastTickExpectedAt = nowMs + sliceMs;

    this.tickTimer = setTimeout(() => {
      this.tickTimer = null;
      if (this.disposed || !this.enabled || this.times.length === 0) return;
      const wakeNow = this.now();
      const expected = this.lastTickExpectedAt;
      this.lastTickExpectedAt = null;

      // Detect unnotified OS sleep/suspend clock jump and allow network a brief settle delay
      if (
        expected !== null &&
        wakeNow - expected > WAKE_JUMP_THRESHOLD_MS &&
        this.resumeDelayMs > 0 &&
        this.findDueSlot(wakeNow) !== null
      ) {
        this.scheduleDeferredCheck('resume', this.resumeDelayMs);
        return;
      }

      void this.checkAndTrigger('scheduled');
    }, sliceMs);
    this.tickTimer.unref?.();
  }

  private async checkAndTrigger(reason: KeepaliveTriggerReason): Promise<void> {
    if (this.disposed || !this.enabled || this.times.length === 0) return;
    const nowMs = this.now();
    const due = this.findDueSlot(nowMs);

    if (due && !this.inFlight) {
      this.inFlight = true;
      this.lastExecutedSlotKey = due.key;
      this.baselineMs = Math.max(this.baselineMs, due.timestampMs, nowMs);
      this.recomputeNextSlot(nowMs);
      try {
        await this.opts.onTrigger(due, reason);
      } catch {
        // Trigger handler owns error reporting; scheduler keeps advancing to next slot
      } finally {
        this.inFlight = false;
      }
    }

    if (!this.disposed && this.enabled && this.times.length > 0 && !this.catchupTimer) {
      this.armSliceTimer(this.now());
    }
  }

  private stopTimers(): void {
    if (this.tickTimer) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.catchupTimer) {
      clearTimeout(this.catchupTimer);
      this.catchupTimer = null;
    }
    this.lastTickExpectedAt = null;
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
    this.nextRunAt = null;
  }
}
