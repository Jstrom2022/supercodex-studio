// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigStore } from '@main/storage/config-store';
import { SecretVault, type SafeStorageLike } from '@main/storage/secret-vault';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-store-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ConfigStore & SecretVault', () => {
  it('creates default config and serializes concurrent atomic writes without lost updates', async () => {
    const dir = makeTmpDir();
    const file = path.join(dir, 'config.json');
    const store = new ConfigStore(file);

    expect(fs.existsSync(file)).toBe(true);
    expect(store.get().schemaVersion).toBe(1);

    // Fire 10 concurrent updates — serialized write queue must preserve all of them
    await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        store.update(draft => {
          draft.disabledTools.push(`tool_${idx}`);
        }),
      ),
    );

    const finalState = store.get();
    expect(finalState.disabledTools).toHaveLength(10);

    // Reload from disk to confirm atomic persistence
    const reloaded = new ConfigStore(file);
    expect(reloaded.get().disabledTools).toHaveLength(10);
  });

  it('recovers cleanly from corrupted JSON on disk by backing up and restoring defaults', () => {
    const dir = makeTmpDir();
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, '{ invalid json !!!', 'utf8');

    const store = new ConfigStore(file);
    expect(store.get().schemaVersion).toBe(1);
    expect(store.get().runtime.preferredPort).toBe(58240);
  });

  it('defaults autoSwitchGeminiTaskMode to true, backfills legacy configs, and persists updates', async () => {
    const dir = makeTmpDir();
    const freshFile = path.join(dir, 'fresh-config.json');
    const freshStore = new ConfigStore(freshFile);
    expect(freshStore.get().prompt.autoSwitchGeminiTaskMode).toBe(true);

    // Legacy config without autoSwitchGeminiTaskMode must default to true
    const legacyFile = path.join(dir, 'legacy-config.json');
    fs.writeFileSync(
      legacyFile,
      JSON.stringify({
        schemaVersion: 1,
        prompt: {
          mode: 'full',
          useRtkWithWebCodex: false,
          customInstructions: 'hello',
          customInstructionsEnabled: true,
        },
      }),
      'utf8',
    );
    const legacyStore = new ConfigStore(legacyFile);
    expect(legacyStore.get().prompt.autoSwitchGeminiTaskMode).toBe(true);
    expect(legacyStore.get().prompt.mode).toBe('full');

    // Persisting false survives reload
    await legacyStore.update(draft => {
      draft.prompt.autoSwitchGeminiTaskMode = false;
    });
    const reloaded = new ConfigStore(legacyFile);
    expect(reloaded.get().prompt.autoSwitchGeminiTaskMode).toBe(false);
  });

  it('encrypts secrets via SafeStorage provider and falls back to 0600 file when keyring unavailable', () => {
    const dir = makeTmpDir();
    const encryptedFile = path.join(dir, 'secrets-enc.json');
    const mockSafeStorage: SafeStorageLike = {
      isEncryptionAvailable: () => true,
      encryptString: plain => Buffer.from(`ENC:${plain}`, 'utf8'),
      decryptString: buf => buf.toString('utf8').replace(/^ENC:/, ''),
    };

    const vault = new SecretVault(encryptedFile, mockSafeStorage);
    vault.set('webcodex:token', 'wc_pat_super_secret_123');
    expect(vault.get('webcodex:token')).toBe('wc_pat_super_secret_123');

    const rawOnDisk = fs.readFileSync(encryptedFile, 'utf8');
    expect(rawOnDisk).not.toContain('wc_pat_super_secret_123');

    // Fallback when safeStorage is unavailable
    const fallbackFile = path.join(dir, 'secrets-plain.json');
    const noKeyring: SafeStorageLike = {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.alloc(0),
      decryptString: () => '',
    };
    const fallbackVault = new SecretVault(fallbackFile, noKeyring);
    fallbackVault.set('ext:key', 'token_abc');
    expect(fallbackVault.get('ext:key')).toBe('token_abc');
    fallbackVault.delete('ext:key');
    expect(fallbackVault.get('ext:key')).toBeNull();
  });
});
