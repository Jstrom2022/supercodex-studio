// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MuseAccountStore, type WorkspaceCookieBridge } from '@main/muse-gateway/account-store';
import { WORKSPACE_ACCOUNT_ID } from '@main/muse-gateway/types';
import { SecretVault, type SafeStorageLike } from '@main/storage/secret-vault';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-muse-store-test-'));
  tmpDirs.push(dir);
  return dir;
}

const mockSafeStorage: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: plain => Buffer.from(`VAULT:${plain}`, 'utf8'),
  decryptString: buf => buf.toString('utf8').replace(/^VAULT:/, ''),
};

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('MuseAccountStore vault encryption, workspace bridge & exclusive leasing', () => {
  it('encrypts pool cookies in SecretVault and syncs rotated cookies back to workspace bridge', async () => {
    const dir = makeTmpDir();
    const vault = new SecretVault(path.join(dir, 'secrets.json'), mockSafeStorage);
    let wsCookies: Record<string, string> = { hatch_sess: 'ws_sess_1' };
    let wsExp: Record<string, number> = { hatch_sess: 1_900_000_000 };

    const bridge: WorkspaceCookieBridge = {
      readMuseCookies: async () => ({ cookies: { ...wsCookies }, cookiesExp: { ...wsExp } }),
      writeMuseCookies: async (ck, ce) => {
        wsCookies = { ...ck };
        wsExp = { ...ce };
      },
    };

    const store = new MuseAccountStore({
      stateDir: dir,
      vault,
      workspaceBridge: bridge,
      getUseWorkspaceSession: () => true,
      getMaxConcurrency: () => 2,
    });

    const added = store.addPoolAccount({ cookies: { hatch_sess: 'pool_secret_cookie' }, cookiesExp: {} }, 'Alt #1');
    expect(added.source).toBe('pool');
    expect(added.essentialOk).toBe(true);

    // Ensure raw accounts.json never stores cookie values in plaintext
    const accountsJson = fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8');
    expect(accountsJson).not.toContain('pool_secret_cookie');

    // Rotate workspace cookie and verify bidirectional sync to bridge
    await store.refreshWorkspaceCookies();
    await store.persistRotatedCookies(WORKSPACE_ACCOUNT_ID, { hatch_vml: 'vml_rotated' }, { hatch_vml: 1_900_050_000 });
    expect(wsCookies.hatch_vml).toBe('vml_rotated');
    expect(wsExp.hatch_vml).toBe(1_900_050_000);

    // Reload from disk and verify pool account persists with encrypted cookies
    const reloaded = new MuseAccountStore({
      stateDir: dir,
      vault,
      workspaceBridge: bridge,
      getUseWorkspaceSession: () => true,
      getMaxConcurrency: () => 2,
    });
    const resolved = await reloaded.resolveAccount(added.id);
    expect(resolved?.cookies.hatch_sess).toBe('pool_secret_cookie');
  });

  it('enforces exclusive per-account leases and rotates across healthy accounts', async () => {
    const dir = makeTmpDir();
    const vault = new SecretVault(path.join(dir, 'secrets.json'), mockSafeStorage);
    const bridge: WorkspaceCookieBridge = {
      readMuseCookies: async () => ({ cookies: { hatch_sess: 'ws_sess' }, cookiesExp: {} }),
      writeMuseCookies: async () => {},
    };

    const store = new MuseAccountStore({
      stateDir: dir,
      vault,
      workspaceBridge: bridge,
      getUseWorkspaceSession: () => true,
      getMaxConcurrency: () => 2,
    });

    const poolAcc = store.addPoolAccount({ cookies: { hatch_sess: 'pool_sess' }, cookiesExp: {} }, 'Pool 1');

    const lease1 = await store.acquireAccountLease({ timeoutMs: 1000 });
    const lease2 = await store.acquireAccountLease({ timeoutMs: 1000 });
    expect(lease1).not.toBeNull();
    expect(lease2).not.toBeNull();
    expect(lease1!.id).not.toBe(lease2!.id);
    expect(store.getActiveRequestCount()).toBe(2);

    // Third lease times out while maxConcurrency (2) is saturated
    const lease3 = await store.acquireAccountLease({ timeoutMs: 80 });
    expect(lease3).toBeNull();

    store.releaseAccountLease(lease1!.id);
    store.releaseAccountLease(lease2!.id);
    expect(store.getActiveRequestCount()).toBe(0);

    // Mark workspace unhealthy -> scheduler prefers healthy pool account
    store.markAccountHealth(WORKSPACE_ACCOUNT_ID, false, '401 expired');
    const nextLease = await store.acquireAccountLease({ timeoutMs: 500 });
    expect(nextLease?.id).toBe(poolAcc.id);
    store.releaseAccountLease(nextLease!.id);
  });

  it('manages API keys and async task lifecycle cleanly', () => {
    const dir = makeTmpDir();
    const vault = new SecretVault(path.join(dir, 'secrets.json'), mockSafeStorage);
    const store = new MuseAccountStore({
      stateDir: dir,
      vault,
      getUseWorkspaceSession: () => false,
      getMaxConcurrency: () => 2,
    });

    expect(store.hasApiKey()).toBe(false);
    const key1 = store.ensureApiKey();
    expect(key1.startsWith('sk-muse-')).toBe(true);
    const key2 = store.rotateApiKey();
    expect(key2).not.toBe(key1);

    const task = store.createTask({ kind: 'video', prompt: 'sunset timelapse' });
    store.updateTask(task.id, { status: 'completed', progress: 100 });
    expect(store.getTask(task.id)?.status).toBe('completed');
    expect(store.clearFinishedTasks()).toBe(1);
    expect(store.getTask(task.id)).toBeNull();
  });
});
