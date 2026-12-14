// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useState } from 'react';
import { CheckCircle2, Sparkles, X } from 'lucide-react';
import { useI18n, type MigrationReport, type ShellStateSnapshot } from '@shared';
import { getShellApi } from '../shell-api';
import { SwitchRow } from './ui';

interface MigrationModalProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
  onClose: () => void;
}

export const MigrationModal: React.FC<MigrationModalProps> = ({
  state,
  onStateChange,
  onClose,
}) => {
  const { t } = useI18n();
  const api = getShellApi();
  const [importConfig, setImportConfig] = useState(true);
  const [disableLegacy, setDisableLegacy] = useState(true);
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<MigrationReport | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const detection = state.legacyDetection;

  const handleRun = async () => {
    setRunning(true);
    try {
      const res = await api.executeMigration({ importConfig, disableLegacy });
      setReport(res);
      const next = await api.getState();
      onStateChange(next);
    } finally {
      setRunning(false);
    }
  };

  const handleDismiss = async () => {
    const next = await api.updatePreferences({ migrationBannerDismissed: true });
    onStateChange(next);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-backdrop)] backdrop-blur-md p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg sc-modal overflow-hidden"
        data-testid="migration-modal"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-sc-border">
          <div className="flex items-center gap-2.5 text-sc-amber">
            <div className="w-7 h-7 rounded-lg bg-sc-amber-soft border border-sc-amber-border flex items-center justify-center">
              <Sparkles className="w-3.5 h-3.5" />
            </div>
            <h2 className="text-[13.5px] font-semibold text-sc-text">
              {t('studio.migration.bannerTitle')}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg sc-btn-ghost"
            aria-label={t('common.close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs text-sc-secondary">
          <p className="leading-relaxed">{t('studio.migration.bannerDesc')}</p>

          {detection && detection.items.length > 0 && (
            <div className="p-3 sc-inset space-y-1.5 max-h-40 overflow-y-auto">
              {detection.items.map(item => (
                <div key={item.id} className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-medium text-sc-text truncate">{item.label}</span>
                  <span className="text-sc-muted font-mono text-[10px] truncate max-w-[190px]">
                    {item.pathOrName}
                  </span>
                </div>
              ))}
            </div>
          )}

          {!report ? (
            <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
              <SwitchRow
                label={`Import ${detection?.discoveredProjects.length ?? 0} project(s) and ${detection?.discoveredMcpCount ?? 0} external MCP server(s)`}
                checked={importConfig}
                onChange={setImportConfig}
              />
              <SwitchRow
                label="Disable legacy background auto-start services to prevent port conflicts"
                checked={disableLegacy}
                tone="amber"
                onChange={setDisableLegacy}
              />
            </div>
          ) : (
            <div className="p-3.5 rounded-[12px] bg-sc-emerald-soft border border-sc-emerald-border space-y-1.5 text-sc-text">
              <div className="flex items-center gap-1.5 text-sc-emerald font-semibold">
                <CheckCircle2 className="w-4 h-4" />
                <span>Migration Complete</span>
              </div>
              <div className="text-[11.5px] text-sc-secondary">
                Imported projects: {report.importedProjects} · MCP upstreams: {report.importedUpstreams} · Disabled services: {report.disabledServices.length}
              </div>
              {report.errors.length > 0 && (
                <div className="text-sc-amber text-[11px] pt-1">
                  Warnings: {report.errors.join('; ')}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-3 border-t border-sc-border">
            <button
              type="button"
              onClick={() => void handleDismiss()}
              className="text-sc-muted hover:text-sc-text transition-colors"
            >
              {t('common.dismiss')}
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-1.5 rounded-[9px] sc-btn-secondary text-xs"
              >
                {t('common.close')}
              </button>
              {!report && (
                <button
                  type="button"
                  disabled={running}
                  onClick={() => void handleRun()}
                  className="px-4 py-1.5 rounded-[9px] bg-[var(--amber-solid)] hover:brightness-110 text-white text-xs font-semibold disabled:opacity-50 transition-all"
                >
                  {running ? 'Migrating…' : t('studio.migration.action')}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
