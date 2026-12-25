// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useState } from 'react';
import { CheckCircle2, Sparkles, X } from 'lucide-react';
import { useI18n, type MigrationReport, type ShellStateSnapshot } from '@shared';
import { getShellApi } from '../shell-api';
import { ModalShell, SwitchRow } from './ui';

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
    <ModalShell
      onClose={onClose}
      maxWidthClass="max-w-[520px]"
      testId="migration-modal"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-5 h-[52px] border-b border-sc-border">
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-[8px] bg-sc-amber-soft border border-sc-amber-border flex items-center justify-center text-sc-amber">
            <Sparkles className="w-3.5 h-3.5" />
          </div>
          <h2 className="text-[13.5px] font-semibold text-sc-text">
            {t('studio.migration.bannerTitle')}
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="w-7 h-7 flex items-center justify-center rounded-[7px] sc-btn-ghost"
          aria-label={t('common.close')}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Body */}
      <div className="p-5 space-y-4 text-[12px] text-sc-secondary">
        <p className="leading-relaxed">{t('studio.migration.bannerDesc')}</p>

        {detection && detection.items.length > 0 && (
          <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)] max-h-40 overflow-y-auto">
            {detection.items.map(item => (
              <div key={item.id} className="flex items-center justify-between gap-2 px-3 py-2 text-[11.5px]">
                <span className="font-medium text-sc-text truncate">{item.label}</span>
                <span className="text-sc-muted font-mono text-[10.5px] truncate max-w-[200px]">
                  {item.pathOrName}
                </span>
              </div>
            ))}
          </div>
        )}

        {!report ? (
          <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
            <SwitchRow
              label={t('studio.migration.importToggle', {
                projects: detection?.discoveredProjects.length ?? 0,
                mcps: detection?.discoveredMcpCount ?? 0,
              })}
              checked={importConfig}
              onChange={setImportConfig}
              className="px-3.5 py-2.5"
            />
            <SwitchRow
              label={t('studio.migration.disableToggle')}
              checked={disableLegacy}
              tone="amber"
              onChange={setDisableLegacy}
              className="px-3.5 py-2.5"
            />
          </div>
        ) : (
          <div className="p-3.5 rounded-[10px] bg-sc-emerald-soft border border-sc-emerald-border space-y-1.5 text-sc-text">
            <div className="flex items-center gap-1.5 text-sc-emerald font-semibold">
              <CheckCircle2 className="w-4 h-4" />
              <span>{t('studio.migration.completeTitle')}</span>
            </div>
            <div className="text-[11.5px] text-sc-secondary">
              {t('studio.migration.completeSummary', {
                projects: report.importedProjects,
                upstreams: report.importedUpstreams,
                services: report.disabledServices.length,
              })}
            </div>
            {report.errors.length > 0 && (
              <div className="text-sc-amber text-[11px] pt-1">
                {report.errors.join('; ')}
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-between pt-3 border-t border-sc-border">
          <button
            type="button"
            onClick={() => void handleDismiss()}
            className="text-[11.5px] text-sc-muted hover:text-sc-text transition-colors"
          >
            {t('common.dismiss')}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-[32px] px-3.5 rounded-[8px] sc-btn-secondary text-[12px]"
            >
              {t('common.close')}
            </button>
            {!report && (
              <button
                type="button"
                disabled={running}
                onClick={() => void handleRun()}
                className="h-[32px] px-4 rounded-[8px] sc-btn-primary text-[12px] font-semibold disabled:opacity-50"
              >
                {running ? t('studio.migration.running') : t('studio.migration.action')}
              </button>
            )}
          </div>
        </div>
      </div>
    </ModalShell>
  );
};
