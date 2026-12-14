// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RtkStatsReader } from '@main/rtk/rtk-stats-reader';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-rtk-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('RtkStatsReader (node:sqlite read-only)', () => {
  it('returns empty summary cleanly when history.db does not exist yet', async () => {
    const dir = makeTmpDir();
    const reader = new RtkStatsReader(path.join(dir, 'nonexistent.db'));
    const summary = await reader.readSummary();

    expect(summary.available).toBe(true);
    expect(summary.totalCommands).toBe(0);
    expect(summary.totalSavedTokens).toBe(0);
    expect(summary.topCommands).toEqual([]);
  });

  it('aggregates real RTK v1.3.0 commands table metrics without modifying the database', async () => {
    const dir = makeTmpDir();
    const dbPath = path.join(dir, 'history.db');

    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE commands (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        original_cmd TEXT NOT NULL,
        rtk_cmd TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        saved_tokens INTEGER NOT NULL,
        savings_pct REAL NOT NULL,
        exec_time_ms INTEGER DEFAULT 0,
        project_path TEXT DEFAULT '',
        invocation_id TEXT DEFAULT ''
      );
      INSERT INTO commands (timestamp, original_cmd, rtk_cmd, input_tokens, output_tokens, saved_tokens, savings_pct, project_path)
      VALUES
        ('2026-12-10T10:00:00Z', 'git status', 'rtk git status', 1000, 200, 800, 80.0, '/proj/a'),
        ('2026-12-10T10:01:00Z', 'git diff', 'rtk git diff', 2000, 500, 1500, 75.0, '/proj/a'),
        ('2026-12-10T10:02:00Z', 'git status', 'rtk git status', 1000, 300, 700, 70.0, '/proj/b');
    `);
    db.close();

    const reader = new RtkStatsReader(dbPath);
    const summary = await reader.readSummary();

    expect(summary.available).toBe(true);
    expect(summary.dbPath).toBe(dbPath);
    expect(summary.totalCommands).toBe(3);
    expect(summary.totalInputTokens).toBe(4000);
    expect(summary.totalOutputTokens).toBe(1000);
    expect(summary.totalSavedTokens).toBe(3000);
    expect(summary.avgSavingsPct).toBe(75);
    expect(summary.topCommands).toHaveLength(2);
    expect(summary.topCommands[0]!.command).toBe('rtk git status');
    expect(summary.topCommands[0]!.savedTokens).toBe(1500);
    expect(summary.recentCommands).toHaveLength(3);
  });
});
