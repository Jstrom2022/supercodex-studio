// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RtkStatsSummaryDto, RtkTopCommandDto } from '@shared';

export function resolveRtkHistoryDbPath(explicitPath?: string): string | null {
  if (explicitPath) {
    return fs.existsSync(explicitPath) ? explicitPath : null;
  }

  const home = os.homedir();
  const candidates: string[] = [];

  if (process.env.RTK_DB_PATH?.trim()) {
    candidates.push(process.env.RTK_DB_PATH.trim());
  }

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(path.join(localAppData, 'rtk', 'history.db'));
  } else if (process.platform === 'darwin') {
    candidates.push(
      path.join(home, 'Library', 'Application Support', 'rtk', 'history.db'),
      path.join(home, '.local', 'share', 'rtk', 'history.db'),
    );
  } else {
    const xdgData = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
    candidates.push(path.join(xdgData, 'rtk', 'history.db'));
  }

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function createEmptyRtkSummary(dbPath: string | null = null, available = true, error?: string): RtkStatsSummaryDto {
  return {
    available,
    dbPath,
    totalCommands: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalSavedTokens: 0,
    avgSavingsPct: 0,
    topCommands: [],
    recentCommands: [],
    ...(error ? { error } : {}),
  };
}

/**
 * Zero-native-build read-only reader for RTK v1.3.0 `history.db` (`commands` table)
 * backed by Node 22 built-in `node:sqlite` (`DatabaseSync`).
 *
 * Opens in `readOnly: true` mode with `PRAGMA query_only = ON` and closes immediately
 * inside `finally` (<5ms handle lifetime) so concurrent CLI `rtk` writes are never blocked.
 */
export class RtkStatsReader {
  private readonly explicitDbPath?: string;

  constructor(explicitDbPath?: string) {
    this.explicitDbPath = explicitDbPath;
  }

  async readSummary(): Promise<RtkStatsSummaryDto> {
    const dbPath = resolveRtkHistoryDbPath(this.explicitDbPath);
    if (!dbPath) {
      return createEmptyRtkSummary(null, true);
    }

    try {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(dbPath, { readOnly: true });

      try {
        db.exec('PRAGMA query_only = ON;');

        const tableCheck = db
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='commands'")
          .get() as { name?: string } | undefined;

        if (!tableCheck?.name) {
          return createEmptyRtkSummary(dbPath, true);
        }

        const totals = db
          .prepare(
            `SELECT
              COUNT(*) AS totalCommands,
              COALESCE(SUM(input_tokens), 0) AS totalInputTokens,
              COALESCE(SUM(output_tokens), 0) AS totalOutputTokens,
              COALESCE(SUM(saved_tokens), 0) AS totalSavedTokens,
              COALESCE(AVG(savings_pct), 0) AS avgSavingsPct
             FROM commands`,
          )
          .get() as {
          totalCommands?: number;
          totalInputTokens?: number;
          totalOutputTokens?: number;
          totalSavedTokens?: number;
          avgSavingsPct?: number;
        };

        const topRows = db
          .prepare(
            `SELECT
              rtk_cmd AS command,
              COUNT(*) AS count,
              COALESCE(SUM(saved_tokens), 0) AS savedTokens,
              COALESCE(AVG(savings_pct), 0) AS avgSavingsPct
             FROM commands
             GROUP BY rtk_cmd
             ORDER BY savedTokens DESC, count DESC
             LIMIT 10`,
          )
          .all() as Array<{
          command: string;
          count: number;
          savedTokens: number;
          avgSavingsPct: number;
        }>;

        const recentRows = db
          .prepare(
            `SELECT
              timestamp,
              original_cmd AS originalCmd,
              rtk_cmd AS rtkCmd,
              saved_tokens AS savedTokens,
              savings_pct AS savingsPct,
              COALESCE(project_path, '') AS projectPath
             FROM commands
             ORDER BY id DESC
             LIMIT 20`,
          )
          .all() as Array<{
          timestamp: string;
          originalCmd: string;
          rtkCmd: string;
          savedTokens: number;
          savingsPct: number;
          projectPath: string;
        }>;

        const totalInput = Number(totals?.totalInputTokens ?? 0);
        const totalSaved = Number(totals?.totalSavedTokens ?? 0);
        const computedAvgPct =
          totalInput > 0 ? Math.round((totalSaved / totalInput) * 1000) / 10 : Math.round(Number(totals?.avgSavingsPct ?? 0) * 10) / 10;

        const topCommands: RtkTopCommandDto[] = topRows.map(r => ({
          command: String(r.command || ''),
          count: Number(r.count || 0),
          savedTokens: Number(r.savedTokens || 0),
          avgSavingsPct: Math.round(Number(r.avgSavingsPct || 0) * 10) / 10,
        }));

        return {
          available: true,
          dbPath,
          totalCommands: Number(totals?.totalCommands ?? 0),
          totalInputTokens: totalInput,
          totalOutputTokens: Number(totals?.totalOutputTokens ?? 0),
          totalSavedTokens: totalSaved,
          avgSavingsPct: computedAvgPct,
          topCommands,
          recentCommands: recentRows.map(r => ({
            timestamp: String(r.timestamp || ''),
            originalCmd: String(r.originalCmd || ''),
            rtkCmd: String(r.rtkCmd || ''),
            savedTokens: Number(r.savedTokens || 0),
            savingsPct: Math.round(Number(r.savingsPct || 0) * 10) / 10,
            projectPath: String(r.projectPath || ''),
          })),
        };
      } finally {
        db.close();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return createEmptyRtkSummary(dbPath, false, msg);
    }
  }
}
