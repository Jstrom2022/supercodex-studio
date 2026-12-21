// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  BrowserWindow: class {},
  session: { fromPartition: () => ({}) },
  powerMonitor: undefined,
}));

import {
  DEFAULT_MUSE_KEEPALIVE_TIMES,
  MuseGatewayConfigSchema,
  normalizeMuseKeepaliveTimes,
  type MuseGatewayConfig,
} from '@shared';
import type { WorkspaceCookieBridge } from '@main/muse-gateway/account-store';
import {
  computeLatestDueSlot,
  computeNextKeepaliveSlot,
  DailyKeepaliveScheduler,
  type KeepaliveSlot,
  type KeepaliveTriggerReason,
} from '@main/muse-gateway/keepalive-scheduler';
import { MuseGatewayService } from '@main/muse-gateway/muse-gateway-service';
import type { MuseWorkerPort } from '@main/muse-gateway/types';
import { SecretVault, type SafeStorageLike } from '@main/storage/secret-vault';
import type { PowerMonitorLike } from '@main/window/cookie-sync-manager';

const tmpDirs: string[] = [];
const activeServices: MuseGatewayService[] = [];
const activeSchedulers: DailyKeepaliveScheduler[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-muse-ka-test-'));
  tmpDirs.push(dir);
  return dir;
}

function localMs(year: number, month: number, day: number, hour: number, minute: number, second = 0): number {
  return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
}

function createFakePowerMonitor(): PowerMonitorLike & {
  emitResume: () => void;
  listenerCount: () => number;
} {
  const listeners = new Set<() => void>();
  return {
    on(_event, listener) {
      listeners.add(listener);
    },
    removeListener(_event, listener) {
      listeners.delete(listener);
    },
    emitResume() {
      for (const listener of Array.from(listeners)) {
        listener();
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

const mockSafeStorage: SafeStorageLike = {
  isEncryptionAvailable: () => false,
  encryptString: () => Buffer.alloc(0),
  decryptString: () => '',
};

function createStubWorker(): MuseWorkerPort {
  return {
    async *chatStream() {
      yield '';
    },
    async generateMedia() {
      throw new Error('not used');
    },
    async verifySessionPage() {
      return { ok: true };
    },
    async queryQuota() {
      return {};
    },
    async readRotatedCookies() {
      return null;
    },
    async closeAccountWorker() {},
    async closeAllWorkers() {},
    async disposeAll() {},
    getActiveWorkerCount() {
      return 0;
    },
  };
}

afterEach(async () => {
  vi.useRealTimers();
  while (activeSchedulers.length > 0) {
    activeSchedulers.pop()!.dispose();
  }
  while (activeServices.length > 0) {
    await activeServices.pop()!.dispose();
  }
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('DailyKeepaliveScheduler & slot calculation', () => {
  it('normalizes and validates keepalive times with backwards-compatible schema defaults', () => {
    const parsedDefault = MuseGatewayConfigSchema.parse({});
    expect(parsedDefault.keepaliveTimes).toEqual([...DEFAULT_MUSE_KEEPALIVE_TIMES]);

    const parsedCustom = MuseGatewayConfigSchema.parse({
      keepaliveTimes: ['21:00', '08:30', '21:00'],
    });
    expect(parsedCustom.keepaliveTimes).toEqual(['08:30', '21:00']);

    expect(normalizeMuseKeepaliveTimes(['23:59', 'invalid', '00:00', '24:00', '09:00', '09:00'])).toEqual([
      '00:00',
      '09:00',
      '23:59',
    ]);

    expect(() => MuseGatewayConfigSchema.parse({ keepaliveTimes: ['25:00'] })).toThrow();
  });

  it('computes next and latest due slots accurately across day boundaries', () => {
    const times = ['21:00', '09:00'];

    // Before first slot today
    const morning = localMs(2026, 12, 21, 8, 30);
    expect(computeNextKeepaliveSlot(times, morning)).toEqual({
      key: '2026-12-21@09:00',
      time: '09:00',
      timestampMs: localMs(2026, 12, 21, 9, 0),
    });
    expect(computeLatestDueSlot(times, morning)).toEqual({
      key: '2026-12-20@21:00',
      time: '21:00',
      timestampMs: localMs(2026, 12, 20, 21, 0),
    });

    // Exactly on a slot
    const exact = localMs(2026, 12, 21, 9, 0);
    expect(computeLatestDueSlot(times, exact)?.key).toBe('2026-12-21@09:00');
    expect(computeNextKeepaliveSlot(times, exact)?.key).toBe('2026-12-21@21:00');

    // After last slot today -> rolls over to tomorrow
    const night = localMs(2026, 12, 21, 22, 15);
    expect(computeNextKeepaliveSlot(times, night)).toEqual({
      key: '2026-12-22@09:00',
      time: '09:00',
      timestampMs: localMs(2026, 12, 22, 9, 0),
    });
    expect(computeLatestDueSlot(times, night)?.key).toBe('2026-12-21@21:00');
  });

  it('triggers exactly once at scheduled daily times and advances to next slot', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(localMs(2026, 12, 21, 8, 59, 0));

    const triggers: Array<{ slot: KeepaliveSlot; reason: KeepaliveTriggerReason }> = [];
    const pm = createFakePowerMonitor();
    const scheduler = new DailyKeepaliveScheduler({
      powerMonitorLike: pm,
      maxSliceMs: 10_000,
      onTrigger: (slot, reason) => {
        triggers.push({ slot, reason });
      },
    });
    activeSchedulers.push(scheduler);

    scheduler.configure({ enabled: true, times: ['09:00', '21:00'] });
    expect(scheduler.getNextRunAt()).toBe(localMs(2026, 12, 21, 9, 0));
    expect(pm.listenerCount()).toBe(1);

    // Advance 59 seconds -> not due yet
    await vi.advanceTimersByTimeAsync(59_000);
    expect(triggers).toHaveLength(0);

    // Advance across 09:00 -> fires once and advances nextRunAt to 21:00
    await vi.advanceTimersByTimeAsync(2_000);
    expect(triggers).toHaveLength(1);
    expect(triggers[0]?.slot.key).toBe('2026-12-21@09:00');
    expect(triggers[0]?.reason).toBe('scheduled');
    expect(scheduler.getNextRunAt()).toBe(localMs(2026, 12, 21, 21, 0));

    // Advance several more slices -> must not re-fire 09:00
    await vi.advanceTimersByTimeAsync(60_000);
    expect(triggers).toHaveLength(1);
  });

  it('performs at most one catch-up run on startup when downtime missed one or more slots', async () => {
    vi.useFakeTimers();
    // Last run was yesterday at 09:00; app starts today at 22:00 (missed 2026-12-20@21:00, 2026-12-21@09:00, 2026-12-21@21:00)
    vi.setSystemTime(localMs(2026, 12, 21, 22, 0, 0));

    const triggers: Array<{ slot: KeepaliveSlot; reason: KeepaliveTriggerReason }> = [];
    const scheduler = new DailyKeepaliveScheduler({
      initialLastRunAt: localMs(2026, 12, 20, 9, 0, 0),
      initialLastSlotKey: '2026-12-20@09:00',
      startupCatchupDelayMs: 1_000,
      powerMonitorLike: createFakePowerMonitor(),
      onTrigger: (slot, reason) => {
        triggers.push({ slot, reason });
      },
    });
    activeSchedulers.push(scheduler);

    scheduler.configure({ enabled: true, times: ['09:00', '21:00'] });
    expect(triggers).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1_100);
    expect(triggers).toHaveLength(1);
    expect(triggers[0]?.reason).toBe('startup');
    expect(triggers[0]?.slot.key).toBe('2026-12-21@21:00');
    expect(scheduler.getNextRunAt()).toBe(localMs(2026, 12, 22, 9, 0));
  });

  it('catches up after OS sleep resume when a scheduled time passed during sleep', async () => {
    vi.useFakeTimers();
    let currentMs = localMs(2026, 12, 21, 8, 50, 0);
    vi.setSystemTime(currentMs);

    const pm = createFakePowerMonitor();
    const triggers: Array<{ slot: KeepaliveSlot; reason: KeepaliveTriggerReason }> = [];
    const scheduler = new DailyKeepaliveScheduler({
      now: () => currentMs,
      powerMonitorLike: pm,
      resumeDelayMs: 2_000,
      maxSliceMs: 30_000,
      onTrigger: (slot, reason) => {
        triggers.push({ slot, reason });
      },
    });
    activeSchedulers.push(scheduler);

    scheduler.configure({ enabled: true, times: ['09:00', '21:00'] });

    // Laptop sleeps from 08:50 until 10:15, then emits powerMonitor resume
    currentMs = localMs(2026, 12, 21, 10, 15, 0);
    vi.setSystemTime(currentMs);
    pm.emitResume();

    expect(triggers).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(triggers).toHaveLength(1);
    expect(triggers[0]?.reason).toBe('resume');
    expect(triggers[0]?.slot.key).toBe('2026-12-21@09:00');
    expect(scheduler.getNextRunAt()).toBe(localMs(2026, 12, 21, 21, 0));
  });

  it('does not retroactively fire past slots when user edits schedule times or toggles back on', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(localMs(2026, 12, 21, 15, 0, 0));

    const triggers: Array<{ slot: KeepaliveSlot; reason: KeepaliveTriggerReason }> = [];
    const pm = createFakePowerMonitor();
    const scheduler = new DailyKeepaliveScheduler({
      powerMonitorLike: pm,
      maxSliceMs: 10_000,
      onTrigger: (slot, reason) => {
        triggers.push({ slot, reason });
      },
    });
    activeSchedulers.push(scheduler);

    scheduler.configure({ enabled: true, times: ['21:00'] });
    // User adds an earlier time (10:00) at 15:00 -> should not fire retroactively for 10:00
    scheduler.configure({ enabled: true, times: ['10:00', '21:00'] });

    await vi.advanceTimersByTimeAsync(30_000);
    expect(triggers).toHaveLength(0);
    expect(scheduler.getNextRunAt()).toBe(localMs(2026, 12, 21, 21, 0));

    // Disabling clears nextRunAt and detaches resume listener
    scheduler.configure({ enabled: false, times: ['10:00', '21:00'] });
    expect(scheduler.getNextRunAt()).toBeNull();
    expect(pm.listenerCount()).toBe(0);
  });

  it('catches up when wall clock jumps past a slot without powerMonitor resume event', async () => {
    vi.useFakeTimers();
    let currentMs = localMs(2026, 12, 21, 8, 59, 0);
    vi.setSystemTime(currentMs);

    const triggers: Array<{ slot: KeepaliveSlot; reason: KeepaliveTriggerReason }> = [];
    const scheduler = new DailyKeepaliveScheduler({
      now: () => currentMs,
      powerMonitorLike: null,
      maxSliceMs: 10_000,
      resumeDelayMs: 2_000,
      onTrigger: (slot, reason) => {
        triggers.push({ slot, reason });
      },
    });
    activeSchedulers.push(scheduler);

    scheduler.configure({ enabled: true, times: ['09:00', '21:00'] });

    // Simulate OS suspend jumping wall clock 30 minutes forward before next slice fires
    currentMs = localMs(2026, 12, 21, 9, 30, 0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(triggers).toHaveLength(0); // waiting resumeDelayMs

    await vi.advanceTimersByTimeAsync(2_100);
    expect(triggers).toHaveLength(1);
    expect(triggers[0]?.reason).toBe('resume');
    expect(triggers[0]?.slot.key).toBe('2026-12-21@09:00');
  });
});

describe('MuseGatewayService independent daily keepalive integration', () => {
  it('runs daily keepalive + VM wake independently even when HTTP gateway is disabled, deduplicates in-flight runs, and persists status', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(localMs(2026, 12, 21, 8, 59, 50));

    const dir = makeTmpDir();
    const mediaDir = path.join(dir, 'media');
    const vault = new SecretVault(path.join(dir, 'secrets.json'), mockSafeStorage);
    const bridge: WorkspaceCookieBridge = {
      readMuseCookies: async () => ({
        cookies: { hatch_sess: 'ws_sess_ok', hatch_vml: 'ws_vml_old' },
        cookiesExp: { hatch_sess: Math.floor(Date.now() / 1000) + 25 * 86400 },
      }),
      writeMuseCookies: async () => {},
    };

    const cfg: MuseGatewayConfig = MuseGatewayConfigSchema.parse({
      enabled: false, // Gateway HTTP server is OFF
      keepaliveEnabled: true,
      keepaliveTimes: ['09:00', '21:00'],
      useWorkspaceSession: true,
    });

    const requestedEndpoints: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      requestedEndpoints.push(`${init?.method || 'GET'} ${new URL(url).pathname}`);
      if (url.endsWith('/api/session')) {
        return new Response(
          JSON.stringify({ status: 'assigned', vm_id: 'vm-101', vm_state: 'RUNNING' }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'set-cookie': 'hatch_vml=ws_vml_fresh; Max-Age=172800; Path=/',
            },
          },
        );
      }
      if (url.endsWith('/api/hatch/vm/wake')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const service = new MuseGatewayService({
      stateDir: dir,
      mediaDir,
      workspaceBridge: bridge,
      vault,
      getConfig: () => cfg,
      workerOverride: createStubWorker(),
      fetchImpl: mockFetch,
      powerMonitorLike: createFakePowerMonitor(),
      keepaliveSchedulerOptions: { maxSliceMs: 5_000 },
    });
    activeServices.push(service);

    await service.bootstrap();

    // HTTP gateway remains stopped, yet daily keepalive schedule is active
    const initialStatus = service.getStatus();
    expect(initialStatus.running).toBe(false);
    expect(initialStatus.nextKeepaliveAt).toBe(localMs(2026, 12, 21, 9, 0, 0));

    // Advance past 09:00 -> triggers automatic keepalive + VM wake
    await vi.advanceTimersByTimeAsync(11_000);

    expect(requestedEndpoints).toContain('GET /api/session');
    expect(requestedEndpoints).toContain('POST /api/hatch/vm/wake');

    const afterStatus = service.getStatus();
    expect(afterStatus.running).toBe(false);
    expect(afterStatus.keepaliveRunning).toBe(false);
    expect(afterStatus.lastKeepaliveOk).toBe(true);
    expect(afterStatus.lastKeepaliveAt).toBeGreaterThanOrEqual(localMs(2026, 12, 21, 9, 0, 0));
    expect(afterStatus.lastKeepaliveSummary).toContain('1 个正常');
    expect(afterStatus.nextKeepaliveAt).toBe(localMs(2026, 12, 21, 21, 0, 0));

    // Verify single-flight deduplication on concurrent manual calls
    const countBefore = requestedEndpoints.length;
    const [r1, r2] = await Promise.all([service.keepaliveAllAccounts(), service.keepaliveAllAccounts()]);
    expect(r1).toEqual(r2);
    // One account keepalive makes 3 calls (session + wake + verify session), not 6
    expect(requestedEndpoints.length - countBefore).toBe(3);

    const statusBeforeRestart = service.getStatus();
    await service.dispose();

    // Recreate service from same stateDir -> persisted keepalive status survives restart
    const reloaded = new MuseGatewayService({
      stateDir: dir,
      mediaDir,
      workspaceBridge: bridge,
      vault,
      getConfig: () => cfg,
      workerOverride: createStubWorker(),
      fetchImpl: mockFetch,
      powerMonitorLike: createFakePowerMonitor(),
    });
    activeServices.push(reloaded);

    const reloadedStatus = reloaded.getStatus();
    expect(reloadedStatus.lastKeepaliveAt).toBe(statusBeforeRestart.lastKeepaliveAt);
    expect(reloadedStatus.lastKeepaliveOk).toBe(true);
    expect(reloadedStatus.lastKeepaliveSummary).toBe(statusBeforeRestart.lastKeepaliveSummary);
  });
});
