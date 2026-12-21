// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MuseAccountPublicDto, MuseQuotaDto, MuseTaskSummaryDto } from '@shared';
import type { SecretVault } from '../storage/secret-vault';
import {
  cleanAuthCookies,
  computeAccountExpiry,
  hasEssentialMuseCookies,
  needsOneTapRenewal,
} from './prompt-builder';
import {
  ONE_TAP_COOKIE,
  WORKSPACE_ACCOUNT_ID,
  type MuseAccountMeta,
  type MuseCookieExpiryMap,
  type MuseCookieMap,
  type MuseResolvedAccount,
  type MuseSessionCredentials,
  type MuseTaskRecord,
} from './types';

const VAULT_ACCOUNT_PREFIX = 'muse-gateway:acc:';
const VAULT_API_KEY = 'muse-gateway:api-key';
const MAX_STORED_TASKS = 200;

export interface WorkspaceCookieBridge {
  readMuseCookies(): Promise<MuseSessionCredentials>;
  writeMuseCookies(cookies: MuseCookieMap, cookiesExp: MuseCookieExpiryMap): Promise<void>;
}

export interface MuseKeepaliveStateRecord {
  lastRunAt: number | null;
  lastSlotKey: string | null;
  lastOk: boolean | null;
  lastSummary: string | null;
}

export interface MuseAccountStoreOptions {
  stateDir: string;
  vault: SecretVault;
  workspaceBridge?: WorkspaceCookieBridge;
  getUseWorkspaceSession: () => boolean;
  getMaxConcurrency: () => number;
  onChange?: () => void;
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    fs.writeSync(fd, JSON.stringify(data, null, 2) + '\n', 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, filePath);
}

export class MuseAccountStore {
  private readonly opts: MuseAccountStoreOptions;
  private readonly accountsFile: string;
  private readonly tasksFile: string;

  private poolMetas: MuseAccountMeta[] = [];
  private workspaceMeta: MuseAccountMeta;
  private keepaliveState: MuseKeepaliveStateRecord = {
    lastRunAt: null,
    lastSlotKey: null,
    lastOk: null,
    lastSummary: null,
  };
  private cachedWorkspaceCreds: MuseSessionCredentials = { cookies: {}, cookiesExp: {} };
  private tasks = new Map<string, MuseTaskRecord>();
  private lastTaskFlushMs = 0;

  // Concurrency & exclusive account leases
  private readonly inUseAccountIds = new Set<string>();
  private activeLeases = 0;
  private readonly waitQueue: Array<() => void> = [];

  constructor(opts: MuseAccountStoreOptions) {
    this.opts = opts;
    this.accountsFile = path.join(opts.stateDir, 'accounts.json');
    this.tasksFile = path.join(opts.stateDir, 'tasks.json');

    const nowSec = Math.floor(Date.now() / 1000);
    this.workspaceMeta = {
      id: WORKSPACE_ACCOUNT_ID,
      label: 'Studio Workspace (muse.ai)',
      enabled: true,
      createdAt: nowSec,
      expiryAnchor: null,
      expiresAt: null,
      lastUsed: null,
      lastKeepalive: null,
      checkedAt: null,
      useCount: 0,
      ok: null,
      note: '',
      quota: null,
    };

    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    const saved = readJsonFile<{
      workspace?: Partial<MuseAccountMeta>;
      pool?: MuseAccountMeta[];
      keepalive?: Partial<MuseKeepaliveStateRecord>;
    }>(this.accountsFile, {});

    if (saved.workspace && typeof saved.workspace === 'object') {
      this.workspaceMeta = { ...this.workspaceMeta, ...saved.workspace, id: WORKSPACE_ACCOUNT_ID };
    }
    if (Array.isArray(saved.pool)) {
      this.poolMetas = saved.pool.filter(
        a => a && typeof a === 'object' && typeof a.id === 'string' && a.id !== WORKSPACE_ACCOUNT_ID,
      );
    }
    if (saved.keepalive && typeof saved.keepalive === 'object') {
      const ka = saved.keepalive;
      this.keepaliveState = {
        lastRunAt: typeof ka.lastRunAt === 'number' && Number.isFinite(ka.lastRunAt) ? ka.lastRunAt : null,
        lastSlotKey: typeof ka.lastSlotKey === 'string' && ka.lastSlotKey.trim() ? ka.lastSlotKey.trim() : null,
        lastOk: typeof ka.lastOk === 'boolean' ? ka.lastOk : null,
        lastSummary: typeof ka.lastSummary === 'string' ? ka.lastSummary.slice(0, 300) : null,
      };
    }

    const savedTasks = readJsonFile<Record<string, MuseTaskRecord>>(this.tasksFile, {});
    if (savedTasks && typeof savedTasks === 'object') {
      for (const [tid, task] of Object.entries(savedTasks)) {
        if (task && typeof task === 'object' && typeof task.id === 'string') {
          // Tasks interrupted by previous app exit cannot remain in-flight
          if (task.status === 'queued' || task.status === 'processing') {
            task.status = 'failed';
            task.error = task.error || 'Interrupted by application restart';
          }
          this.tasks.set(tid, task);
        }
      }
    }
  }

  private saveAccounts(): void {
    writeJsonAtomic(this.accountsFile, {
      workspace: this.workspaceMeta,
      pool: this.poolMetas,
      keepalive: this.keepaliveState,
    });
  }

  getKeepaliveState(): MuseKeepaliveStateRecord {
    return { ...this.keepaliveState };
  }

  recordKeepaliveResult(input: {
    runAt: number;
    slotKey?: string | null;
    ok: boolean;
    summary: string;
  }): void {
    this.keepaliveState = {
      lastRunAt: input.runAt,
      lastSlotKey: input.slotKey !== undefined ? input.slotKey : this.keepaliveState.lastSlotKey,
      lastOk: input.ok,
      lastSummary: input.summary.slice(0, 300),
    };
    this.saveAccounts();
    this.opts.onChange?.();
  }

  private saveTasks(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastTaskFlushMs < 2500) return;
    this.lastTaskFlushMs = now;

    // Trim oldest tasks to avoid unbounded file growth
    const sorted = Array.from(this.tasks.values()).sort((a, b) => b.createdAt - a.createdAt);
    const trimmed = sorted.slice(0, MAX_STORED_TASKS);
    this.tasks = new Map(trimmed.map(t => [t.id, t]));
    writeJsonAtomic(this.tasksFile, Object.fromEntries(this.tasks.entries()));
  }

  // ---------------- API Key (Vault-backed) ----------------

  getApiKey(): string {
    return this.opts.vault.get(VAULT_API_KEY) ?? '';
  }

  hasApiKey(): boolean {
    return this.getApiKey().trim().length > 0;
  }

  ensureApiKey(): string {
    const existing = this.getApiKey().trim();
    if (existing) return existing;
    return this.rotateApiKey();
  }

  setApiKey(nextKey: string): string {
    const trimmed = nextKey.trim();
    if (!trimmed) {
      this.opts.vault.delete(VAULT_API_KEY);
    } else {
      this.opts.vault.set(VAULT_API_KEY, trimmed);
    }
    this.opts.onChange?.();
    return trimmed;
  }

  rotateApiKey(): string {
    const generated = `sk-muse-${crypto.randomBytes(18).toString('base64url')}`;
    this.opts.vault.set(VAULT_API_KEY, generated);
    this.opts.onChange?.();
    return generated;
  }

  // ---------------- Credentials (Vault + Workspace Bridge) ----------------

  private readPoolCreds(accountId: string): MuseSessionCredentials {
    const raw = this.opts.vault.get(`${VAULT_ACCOUNT_PREFIX}${accountId}`);
    if (!raw) return { cookies: {}, cookiesExp: {} };
    try {
      const parsed = JSON.parse(raw) as { cookies?: MuseCookieMap; cookiesExp?: MuseCookieExpiryMap };
      return cleanAuthCookies(parsed.cookies, parsed.cookiesExp);
    } catch {
      return { cookies: {}, cookiesExp: {} };
    }
  }

  private writePoolCreds(accountId: string, creds: MuseSessionCredentials): void {
    const cleaned = cleanAuthCookies(creds.cookies, creds.cookiesExp);
    this.opts.vault.set(`${VAULT_ACCOUNT_PREFIX}${accountId}`, JSON.stringify(cleaned));
  }

  async refreshWorkspaceCookies(): Promise<MuseSessionCredentials> {
    if (!this.opts.workspaceBridge) {
      return this.cachedWorkspaceCreds;
    }
    try {
      const raw = await this.opts.workspaceBridge.readMuseCookies();
      const cleaned = cleanAuthCookies(raw.cookies, raw.cookiesExp);
      this.cachedWorkspaceCreds = cleaned;
      if (hasEssentialMuseCookies(cleaned.cookies)) {
        const exp = computeAccountExpiry(
          cleaned.cookiesExp,
          this.workspaceMeta.expiryAnchor ?? this.workspaceMeta.createdAt,
        );
        this.workspaceMeta.expiresAt = exp;
      } else {
        this.workspaceMeta.expiresAt = null;
      }
      return cleaned;
    } catch {
      return this.cachedWorkspaceCreds;
    }
  }

  async resolveAccount(accountId: string): Promise<MuseResolvedAccount | null> {
    if (accountId === WORKSPACE_ACCOUNT_ID) {
      const creds = await this.refreshWorkspaceCookies();
      return {
        id: WORKSPACE_ACCOUNT_ID,
        label: this.workspaceMeta.label,
        source: 'workspace',
        enabled: this.opts.getUseWorkspaceSession(),
        cookies: creds.cookies,
        cookiesExp: creds.cookiesExp,
        meta: this.workspaceMeta,
      };
    }

    const meta = this.poolMetas.find(a => a.id === accountId);
    if (!meta) return null;
    const creds = this.readPoolCreds(meta.id);
    return {
      id: meta.id,
      label: meta.label,
      source: 'pool',
      enabled: meta.enabled,
      cookies: creds.cookies,
      cookiesExp: creds.cookiesExp,
      meta,
    };
  }

  async listResolvedAccounts(): Promise<MuseResolvedAccount[]> {
    const out: MuseResolvedAccount[] = [];
    const ws = await this.resolveAccount(WORKSPACE_ACCOUNT_ID);
    if (ws) out.push(ws);
    for (const meta of this.poolMetas) {
      const creds = this.readPoolCreds(meta.id);
      out.push({
        id: meta.id,
        label: meta.label,
        source: 'pool',
        enabled: meta.enabled,
        cookies: creds.cookies,
        cookiesExp: creds.cookiesExp,
        meta,
      });
    }
    return out;
  }

  private toPublicDto(
    meta: MuseAccountMeta,
    source: 'workspace' | 'pool',
    creds: MuseSessionCredentials,
    enabledOverride?: boolean,
  ): MuseAccountPublicDto {
    const nowSec = Math.floor(Date.now() / 1000);
    const ck = creds.cookies;
    const ce = creds.cookiesExp;
    const vmlExp = ce.hatch_vml && ce.hatch_vml > 0 ? ce.hatch_vml : null;
    const sessExp = ce.hatch_sess && ce.hatch_sess > 0 ? ce.hatch_sess : null;
    const otExp = ce[ONE_TAP_COOKIE] && ce[ONE_TAP_COOKIE] > 0 ? ce[ONE_TAP_COOKIE] : null;

    const expiresAt =
      hasEssentialMuseCookies(ck)
        ? computeAccountExpiry(ce, meta.expiryAnchor ?? meta.createdAt)
        : null;

    return {
      id: meta.id,
      label: meta.label,
      source,
      enabled: enabledOverride ?? meta.enabled,
      ok: meta.ok,
      note: meta.note,
      cookieCount: Object.keys(ck).length,
      essentialOk: hasEssentialMuseCookies(ck),
      oneTapReady: Boolean(ck[ONE_TAP_COOKIE]) && (otExp === null || otExp > nowSec),
      oneTapDue: needsOneTapRenewal(ck, ce, nowSec),
      expiresAt,
      vmlExpiresAt: vmlExp,
      sessExpiresAt: sessExp,
      onetapExpiresAt: otExp,
      expiresEstimated: vmlExp === null,
      lastUsed: meta.lastUsed,
      lastKeepalive: meta.lastKeepalive,
      checkedAt: meta.checkedAt,
      useCount: meta.useCount,
      quota: meta.quota ?? null,
    };
  }

  getPublicAccountsSync(): MuseAccountPublicDto[] {
    const list: MuseAccountPublicDto[] = [
      this.toPublicDto(
        this.workspaceMeta,
        'workspace',
        this.cachedWorkspaceCreds,
        this.opts.getUseWorkspaceSession(),
      ),
    ];
    for (const meta of this.poolMetas) {
      list.push(this.toPublicDto(meta, 'pool', this.readPoolCreds(meta.id)));
    }
    return list;
  }

  addPoolAccount(creds: MuseSessionCredentials, label?: string): MuseAccountPublicDto {
    const cleaned = cleanAuthCookies(creds.cookies, creds.cookiesExp);
    const id = `acc_${crypto.randomBytes(6).toString('hex')}`;
    const nowSec = Math.floor(Date.now() / 1000);
    const meta: MuseAccountMeta = {
      id,
      label: (label || '').trim() || `Muse #${this.poolMetas.length + 1}`,
      enabled: true,
      createdAt: nowSec,
      expiryAnchor: cleaned.cookiesExp.hatch_vml ? null : nowSec,
      expiresAt: computeAccountExpiry(cleaned.cookiesExp, nowSec),
      lastUsed: null,
      lastKeepalive: null,
      checkedAt: null,
      useCount: 0,
      ok: null,
      note: '',
      quota: null,
    };
    this.poolMetas.push(meta);
    this.writePoolCreds(id, cleaned);
    this.saveAccounts();
    this.opts.onChange?.();
    return this.toPublicDto(meta, 'pool', cleaned);
  }

  updatePoolAccount(
    accountId: string,
    patch: { label?: string; enabled?: boolean; creds?: MuseSessionCredentials },
  ): MuseAccountPublicDto | null {
    const meta = this.poolMetas.find(a => a.id === accountId);
    if (!meta) return null;
    if (patch.label !== undefined && patch.label.trim()) {
      meta.label = patch.label.trim();
    }
    if (patch.enabled !== undefined) {
      meta.enabled = patch.enabled;
    }
    let creds = this.readPoolCreds(accountId);
    if (patch.creds) {
      creds = cleanAuthCookies(patch.creds.cookies, patch.creds.cookiesExp);
      this.writePoolCreds(accountId, creds);
      const nowSec = Math.floor(Date.now() / 1000);
      meta.expiryAnchor = creds.cookiesExp.hatch_vml ? null : nowSec;
      meta.expiresAt = computeAccountExpiry(creds.cookiesExp, meta.expiryAnchor ?? meta.createdAt);
      meta.ok = null;
      meta.note = '';
    }
    this.saveAccounts();
    this.opts.onChange?.();
    return this.toPublicDto(meta, 'pool', creds);
  }

  removePoolAccount(accountId: string): boolean {
    if (accountId === WORKSPACE_ACCOUNT_ID) return false;
    const prevLen = this.poolMetas.length;
    this.poolMetas = this.poolMetas.filter(a => a.id !== accountId);
    if (this.poolMetas.length === prevLen) return false;
    this.opts.vault.delete(`${VAULT_ACCOUNT_PREFIX}${accountId}`);
    this.saveAccounts();
    this.opts.onChange?.();
    return true;
  }

  async persistRotatedCookies(
    accountId: string,
    cookies: MuseCookieMap,
    cookiesExp: MuseCookieExpiryMap,
  ): Promise<void> {
    if (!cookies || Object.keys(cookies).length === 0) return;

    if (accountId === WORKSPACE_ACCOUNT_ID) {
      const merged = cleanAuthCookies(
        { ...this.cachedWorkspaceCreds.cookies, ...cookies },
        { ...this.cachedWorkspaceCreds.cookiesExp, ...cookiesExp },
      );
      this.cachedWorkspaceCreds = merged;
      if (this.opts.workspaceBridge) {
        try {
          await this.opts.workspaceBridge.writeMuseCookies(merged.cookies, merged.cookiesExp);
        } catch {
          // Best-effort sync back to Electron aiSession
        }
      }
      if (merged.cookiesExp.hatch_vml) {
        this.workspaceMeta.expiryAnchor = null;
      } else if (!this.workspaceMeta.expiryAnchor) {
        this.workspaceMeta.expiryAnchor = Math.floor(Date.now() / 1000);
      }
      this.workspaceMeta.expiresAt = computeAccountExpiry(
        merged.cookiesExp,
        this.workspaceMeta.expiryAnchor ?? this.workspaceMeta.createdAt,
      );
      this.saveAccounts();
      this.opts.onChange?.();
      return;
    }

    const meta = this.poolMetas.find(a => a.id === accountId);
    if (!meta) return;
    const prev = this.readPoolCreds(accountId);
    const merged = cleanAuthCookies(
      { ...prev.cookies, ...cookies },
      { ...prev.cookiesExp, ...cookiesExp },
    );
    this.writePoolCreds(accountId, merged);
    if (merged.cookiesExp.hatch_vml) {
      meta.expiryAnchor = null;
    } else if (!meta.expiryAnchor) {
      meta.expiryAnchor = Math.floor(Date.now() / 1000);
    }
    meta.expiresAt = computeAccountExpiry(merged.cookiesExp, meta.expiryAnchor ?? meta.createdAt);
    this.saveAccounts();
    this.opts.onChange?.();
  }

  markAccountHealth(accountId: string, ok: boolean | null, note: string, isKeepalive = false): void {
    const meta =
      accountId === WORKSPACE_ACCOUNT_ID
        ? this.workspaceMeta
        : this.poolMetas.find(a => a.id === accountId);
    if (!meta) return;

    const nowSec = Math.floor(Date.now() / 1000);
    if (ok !== null) meta.ok = ok;
    if (isKeepalive && ok === true) {
      meta.lastKeepalive = nowSec;
    }
    meta.note = note.slice(0, 300);
    meta.checkedAt = nowSec;
    this.saveAccounts();
    this.opts.onChange?.();
  }

  saveAccountQuota(accountId: string, quota: MuseQuotaDto): void {
    const meta =
      accountId === WORKSPACE_ACCOUNT_ID
        ? this.workspaceMeta
        : this.poolMetas.find(a => a.id === accountId);
    if (!meta) return;
    meta.quota = { ...quota, checkedAt: Math.floor(Date.now() / 1000) };
    this.saveAccounts();
    this.opts.onChange?.();
  }

  // ---------------- Exclusive Account Scheduling ----------------

  getActiveRequestCount(): number {
    return this.activeLeases;
  }

  private async pickAvailableAccount(options: {
    accountId?: string;
    preferredId?: string;
    excludeIds?: Set<string>;
    recordUse?: boolean;
  }): Promise<MuseResolvedAccount | null> {
    const all = await this.listResolvedAccounts();
    let eligible = all.filter(acc => acc.enabled && hasEssentialMuseCookies(acc.cookies));

    if (options.accountId) {
      const target = eligible.find(a => a.id === options.accountId);
      if (!target || this.inUseAccountIds.has(target.id)) return null;
      return target;
    }

    eligible = eligible.filter(
      a => !this.inUseAccountIds.has(a.id) && !(options.excludeIds?.has(a.id) ?? false),
    );
    if (eligible.length === 0) return null;

    // Prefer healthy accounts (ok !== false)
    const healthy = eligible.filter(a => a.meta.ok !== false);
    const pool = healthy.length > 0 ? healthy : eligible;

    // Warm affinity if preferredId is free and healthy
    if (options.preferredId) {
      const preferred = pool.find(a => a.id === options.preferredId && a.meta.ok !== false);
      if (preferred) {
        if (options.recordUse !== false) this.recordUsage(preferred.meta);
        return preferred;
      }
    }

    // LRU rotation across healthy accounts
    pool.sort((a, b) => {
      const la = a.meta.lastUsed ?? 0;
      const lb = b.meta.lastUsed ?? 0;
      if (la !== lb) return la - lb;
      return (a.meta.useCount ?? 0) - (b.meta.useCount ?? 0);
    });
    const chosen = pool[0]!;
    if (options.recordUse !== false) this.recordUsage(chosen.meta);
    return chosen;
  }

  private recordUsage(meta: MuseAccountMeta): void {
    meta.lastUsed = Math.floor(Date.now() / 1000);
    meta.useCount = (meta.useCount ?? 0) + 1;
    this.saveAccounts();
  }

  async acquireAccountLease(options: {
    accountId?: string;
    preferredId?: string;
    excludeIds?: Set<string>;
    timeoutMs?: number;
    signal?: AbortSignal;
    recordUse?: boolean;
  }): Promise<MuseResolvedAccount | null> {
    const timeoutMs = options.timeoutMs ?? 60_000;
    const deadline = Date.now() + timeoutMs;

    while (true) {
      if (options.signal?.aborted) return null;
      const maxConc = Math.max(1, this.opts.getMaxConcurrency());
      if (this.activeLeases < maxConc) {
        const picked = await this.pickAvailableAccount(options);
        if (picked) {
          this.inUseAccountIds.add(picked.id);
          this.activeLeases += 1;
          this.opts.onChange?.();
          return picked;
        }
        // Check if there are literally zero configured/enabled accounts with cookies
        const all = await this.listResolvedAccounts();
        const totalConfigured = all.filter(
          a => a.enabled && hasEssentialMuseCookies(a.cookies) && !(options.excludeIds?.has(a.id) ?? false),
        );
        if (totalConfigured.length === 0) {
          return null;
        }
        if (options.accountId && !totalConfigured.some(a => a.id === options.accountId)) {
          return null;
        }
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;

      await new Promise<void>(resolve => {
        const onAbort = () => {
          cleanup();
          resolve();
        };
        const onWake = () => {
          cleanup();
          resolve();
        };
        const timer = setTimeout(() => {
          cleanup();
          resolve();
        }, Math.min(remaining, 1000));

        const cleanup = () => {
          clearTimeout(timer);
          options.signal?.removeEventListener('abort', onAbort);
          const idx = this.waitQueue.indexOf(onWake);
          if (idx !== -1) this.waitQueue.splice(idx, 1);
        };

        this.waitQueue.push(onWake);
        options.signal?.addEventListener('abort', onAbort, { once: true });
      });
    }
  }

  releaseAccountLease(accountId: string): void {
    if (this.inUseAccountIds.delete(accountId)) {
      this.activeLeases = Math.max(0, this.activeLeases - 1);
      const waiters = this.waitQueue.splice(0, this.waitQueue.length);
      for (const wake of waiters) wake();
      this.opts.onChange?.();
    }
  }

  // ---------------- Async Tasks ----------------

  createTask(input: {
    kind: 'image' | 'video';
    prompt: string;
    apiPrompt?: string;
    size?: string;
    responseFormat?: 'url' | 'b64_json';
    apiStyle?: 'openai' | 'xai';
    duration?: number;
    idempotencyKeyHash?: string;
    requestHash?: string;
  }): MuseTaskRecord {
    const nowSec = Math.floor(Date.now() / 1000);
    const task: MuseTaskRecord = {
      id: `task_${crypto.randomBytes(10).toString('hex')}`,
      kind: input.kind,
      prompt: input.prompt,
      apiPrompt: input.apiPrompt,
      status: 'queued',
      progress: 0,
      createdAt: nowSec,
      updatedAt: nowSec,
      size: input.size,
      responseFormat: input.responseFormat,
      apiStyle: input.apiStyle,
      duration: input.duration,
      idempotencyKeyHash: input.idempotencyKeyHash,
      requestHash: input.requestHash,
      result: null,
      error: null,
    };
    this.tasks.set(task.id, task);
    this.saveTasks(true);
    this.opts.onChange?.();
    return task;
  }

  updateTask(taskId: string, patch: Partial<MuseTaskRecord>): MuseTaskRecord | null {
    const task = this.tasks.get(taskId);
    if (!task) return null;
    const prevStatus = task.status;
    Object.assign(task, patch, { updatedAt: Math.floor(Date.now() / 1000) });
    this.saveTasks(patch.status !== undefined && patch.status !== prevStatus);
    this.opts.onChange?.();
    return task;
  }

  getTask(taskId: string): MuseTaskRecord | null {
    return this.tasks.get(taskId) ?? null;
  }

  findTaskByIdempotencyKey(keyHash: string): MuseTaskRecord | null {
    for (const task of this.tasks.values()) {
      if (task.idempotencyKeyHash === keyHash) return task;
    }
    return null;
  }

  countActiveTasks(kind: 'image' | 'video'): number {
    let count = 0;
    for (const task of this.tasks.values()) {
      if (task.kind === kind && (task.status === 'queued' || task.status === 'processing')) {
        count += 1;
      }
    }
    return count;
  }

  listTaskSummaries(limit = 20): MuseTaskSummaryDto[] {
    return Array.from(this.tasks.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map(t => ({
        id: t.id,
        kind: t.kind,
        status: t.status,
        progress: t.progress,
        prompt: t.prompt.slice(0, 120),
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        url: t.result?.filename ? `/v1/media/${t.result.filename}` : null,
        error: t.error ?? null,
      }));
  }

  clearFinishedTasks(): number {
    let removed = 0;
    for (const [id, task] of this.tasks.entries()) {
      if (task.status === 'completed' || task.status === 'failed') {
        this.tasks.delete(id);
        removed += 1;
      }
    }
    if (removed > 0) {
      this.saveTasks(true);
      this.opts.onChange?.();
    }
    return removed;
  }

  flush(): void {
    this.saveAccounts();
    this.saveTasks(true);
  }
}
