// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface StoredSecretEntry {
  enc: 'safeStorage' | 'plain-0600';
  value: string;
}

type SecretVaultFile = Record<string, StoredSecretEntry>;

/**
 * OS-keychain-backed secret vault (Electron `safeStorage`) with automatic `0600` file
 * fallback on headless Linux environments without a keyring daemon.
 */
export class SecretVault {
  private readonly filePath: string;
  private readonly safeStorageProvider?: SafeStorageLike;
  private cache: SecretVaultFile;

  constructor(filePath: string, safeStorageProvider?: SafeStorageLike) {
    this.filePath = filePath;
    this.safeStorageProvider = safeStorageProvider;
    this.cache = this.load();
  }

  private getSafeStorage(): SafeStorageLike | null {
    if (this.safeStorageProvider) {
      return this.safeStorageProvider.isEncryptionAvailable() ? this.safeStorageProvider : null;
    }
    try {
      // Dynamic require so unit tests outside Electron do not fail at import time.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as { safeStorage?: SafeStorageLike };
      if (electron?.safeStorage?.isEncryptionAvailable()) {
        return electron.safeStorage;
      }
    } catch {
      // Outside Electron or keyring unavailable
    }
    return null;
  }

  private load(): SecretVaultFile {
    if (!fs.existsSync(this.filePath)) return {};
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as SecretVaultFile;
      }
    } catch {
      // Corrupt vault starts clean
    }
    return {};
  }

  private persist(): void {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.filePath}.tmp.${process.pid}`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeSync(fd, JSON.stringify(this.cache, null, 2) + '\n', 0, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, this.filePath);
    try {
      fs.chmodSync(this.filePath, 0o600);
    } catch {
      // Windows does not enforce POSIX chmod bits
    }
  }

  set(key: string, secret: string): void {
    const ss = this.getSafeStorage();
    if (ss) {
      const buf = ss.encryptString(secret);
      this.cache[key] = { enc: 'safeStorage', value: buf.toString('base64') };
    } else {
      this.cache[key] = { enc: 'plain-0600', value: Buffer.from(secret, 'utf8').toString('base64') };
    }
    this.persist();
  }

  get(key: string): string | null {
    const entry = this.cache[key];
    if (!entry) return null;
    try {
      if (entry.enc === 'safeStorage') {
        const ss = this.getSafeStorage();
        if (!ss) return null;
        return ss.decryptString(Buffer.from(entry.value, 'base64'));
      }
      return Buffer.from(entry.value, 'base64').toString('utf8');
    } catch {
      return null;
    }
  }

  has(key: string): boolean {
    return Boolean(this.cache[key]);
  }

  delete(key: string): void {
    if (key in this.cache) {
      delete this.cache[key];
      this.persist();
    }
  }

  clear(): void {
    this.cache = {};
    this.persist();
  }
}
