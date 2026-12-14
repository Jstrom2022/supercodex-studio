// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';
import {
  createDefaultStudioConfig,
  StudioPersistedConfigSchema,
  type StudioPersistedConfig,
} from '@shared';

export type ConfigChangeListener = (config: StudioPersistedConfig) => void;

/**
 * Atomic, serialized JSON configuration store backed by Zod schema validation.
 *
 * All mutations flow through an in-memory promise queue and persist via
 * `write(tmp.<pid>) -> fsync -> rename` so concurrent IPC updates can never
 * lose updates or corrupt `config.json`.
 */
export class ConfigStore {
  private readonly configFile: string;
  private state: StudioPersistedConfig;
  private writeQueue: Promise<void> = Promise.resolve();
  private listeners = new Set<ConfigChangeListener>();
  private writeSeq = 0;

  constructor(configFile: string) {
    this.configFile = configFile;
    this.state = this.loadFromDisk();
  }

  private loadFromDisk(): StudioPersistedConfig {
    if (!fs.existsSync(this.configFile)) {
      const defaults = createDefaultStudioConfig();
      this.writeSyncAtomic(defaults);
      return defaults;
    }

    try {
      const raw = fs.readFileSync(this.configFile, 'utf8');
      const parsed = JSON.parse(raw) as unknown;
      const result = StudioPersistedConfigSchema.safeParse(parsed);
      if (result.success) {
        return result.data;
      }
      // Preserve a backup of corrupted/incompatible config before falling back
      try {
        fs.copyFileSync(this.configFile, `${this.configFile}.corrupt.${Date.now()}.bak`);
      } catch {
        // ignore backup error
      }
      const defaults = createDefaultStudioConfig();
      this.writeSyncAtomic(defaults);
      return defaults;
    } catch {
      const defaults = createDefaultStudioConfig();
      this.writeSyncAtomic(defaults);
      return defaults;
    }
  }

  private writeSyncAtomic(config: StudioPersistedConfig): void {
    const dir = path.dirname(this.configFile);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.writeSeq += 1;
    const tmpFile = `${this.configFile}.tmp.${process.pid}.${this.writeSeq}`;
    const payload = JSON.stringify(config, null, 2) + '\n';

    const fd = fs.openSync(tmpFile, 'w', 0o600);
    try {
      fs.writeSync(fd, payload, 0, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpFile, this.configFile);
  }

  get(): StudioPersistedConfig {
    return structuredClone(this.state);
  }

  onChange(listener: ConfigChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async update(
    updater: (draft: StudioPersistedConfig) => StudioPersistedConfig | void,
  ): Promise<StudioPersistedConfig> {
    let resultSnapshot: StudioPersistedConfig = this.state;

    const run = async () => {
      const draft = structuredClone(this.state);
      const returned = updater(draft);
      const candidate = returned ?? draft;
      const validated = StudioPersistedConfigSchema.parse(candidate);
      this.writeSyncAtomic(validated);
      this.state = validated;
      resultSnapshot = structuredClone(validated);
      for (const listener of this.listeners) {
        try {
          listener(structuredClone(validated));
        } catch {
          // isolate subscriber failures
        }
      }
    };

    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.catch(() => {});
    await next;
    return resultSnapshot;
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }
}
