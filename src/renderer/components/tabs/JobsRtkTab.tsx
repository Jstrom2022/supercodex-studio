// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React from 'react';
import { AlertTriangle, RefreshCw, Square, Terminal, Zap } from 'lucide-react';
import { useI18n, type ShellStateSnapshot } from '@shared';
import { getShellApi } from '../../shell-api';
import { SectionHeader } from '../ui';

interface JobsRtkTabProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}

export const JobsRtkTab: React.FC<JobsRtkTabProps> = ({ state, onStateChange }) => {
  const { t } = useI18n();
  const api = getShellApi();
  const { jobs, rtkStats } = state;

  return (
    <div className="space-y-5 text-xs">
      {/* 1. Async Background Jobs */}
      <section className="space-y-2">
        <SectionHeader
          title={t('studio.jobs.activeJobs')}
          icon={<Terminal className="w-3.5 h-3.5 text-sc-accent-text" />}
          count={jobs.length > 0 ? jobs.length : undefined}
          action={
            <button
              type="button"
              onClick={async () => onStateChange(await api.refreshJobs())}
              className="p-1.5 rounded-lg sc-btn-ghost"
              title={t('common.refresh')}
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          }
        />

        {jobs.length === 0 ? (
          <div className="px-3.5 py-4 rounded-[12px] bg-sc-inset border border-sc-border text-sc-muted text-[11.5px] text-center">
            {t('studio.jobs.noJobs')}
          </div>
        ) : (
          <div className="space-y-2">
            {jobs.map(job => (
              <div
                key={job.jobId}
                className={`sc-card p-3 space-y-2 ${
                  job.highLoadAlert ? 'border-sc-amber-border bg-sc-amber-soft' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono font-semibold text-sc-text truncate">
                        {job.jobId}
                      </span>
                      <span
                        className={`px-1.5 py-[1px] rounded-md text-[10px] font-medium ${
                          job.status === 'running'
                            ? 'bg-sc-accent-soft text-sc-accent-text'
                            : job.status === 'completed'
                              ? 'bg-sc-emerald-soft text-sc-emerald'
                              : 'bg-sc-rose-soft text-sc-rose'
                        }`}
                      >
                        {job.status}
                      </span>
                    </div>
                    {job.command && (
                      <div className="text-[10.5px] font-mono text-sc-muted truncate">
                        $ {job.command}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10.5px] font-mono text-sc-muted tabular-nums">
                      {formatDuration(job.elapsedMs)}
                    </span>
                    {job.status === 'running' && (
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await api.stopJob(job.jobId);
                          onStateChange(res.state);
                        }}
                        className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--rose-solid)] hover:brightness-110 text-white text-[10.5px] font-medium"
                      >
                        <Square className="w-2.5 h-2.5" />
                        <span>{t('studio.jobs.stopJob')}</span>
                      </button>
                    )}
                  </div>
                </div>

                {job.highLoadAlert && (
                  <div className="flex items-center gap-1.5 text-[10.5px] text-sc-amber">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('studio.jobs.highLoadWarning')}</span>
                  </div>
                )}

                {job.stdoutTail && (
                  <pre className="p-2 sc-inset text-[10px] font-mono text-sc-secondary max-h-24 overflow-auto whitespace-pre-wrap">
                    {job.stdoutTail.slice(-400)}
                  </pre>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 2. RTK Token Savings Dashboard */}
      <section className="space-y-2.5">
        <SectionHeader
          title={t('studio.rtk.title')}
          icon={<Zap className="w-3.5 h-3.5 text-sc-emerald" />}
          action={
            <button
              type="button"
              onClick={async () => onStateChange(await api.refreshRtkStats())}
              className="p-1.5 rounded-lg sc-btn-ghost"
              title={t('common.refresh')}
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          }
        />

        {/* Hero KPI strip */}
        <div className="sc-card p-3 space-y-3">
          <div className="flex items-end justify-between gap-2">
            <div>
              <div className="text-[10.5px] text-sc-muted">{t('studio.rtk.avgRate')}</div>
              <div className="text-[22px] font-bold tracking-tight text-sc-emerald tabular-nums leading-none mt-1">
                {rtkStats.avgSavingsPct.toFixed(1)}%
              </div>
            </div>
            <div className="text-right">
              <div className="text-[10.5px] text-sc-muted">{t('studio.rtk.savedTokens')}</div>
              <div className="text-[15px] font-semibold text-sc-text tabular-nums leading-tight mt-0.5">
                {rtkStats.totalSavedTokens.toLocaleString()}
              </div>
            </div>
          </div>

          <div className="h-1.5 rounded-full bg-sc-inset overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[var(--emerald-solid)] to-[var(--accent)] transition-all duration-300"
              style={{ width: `${Math.min(100, Math.max(rtkStats.totalCommands > 0 ? 4 : 0, rtkStats.avgSavingsPct))}%` }}
            />
          </div>

          <div className="flex items-center justify-between pt-1 border-t border-sc-border text-[11px]">
            <span className="text-sc-muted">{t('studio.rtk.totalCommands')}</span>
            <span className="font-mono font-semibold text-sc-text tabular-nums">
              {rtkStats.totalCommands.toLocaleString()}
            </span>
          </div>
        </div>

        {rtkStats.totalCommands === 0 ? (
          <div className="px-3.5 py-3.5 rounded-[12px] bg-sc-inset border border-sc-border text-sc-muted text-[11px] leading-relaxed">
            {t('studio.rtk.noData')}
          </div>
        ) : (
          <>
            {rtkStats.topCommands.length > 0 && (
              <div className="sc-card p-3 space-y-2.5">
                <div className="text-[10.5px] font-semibold text-sc-muted tracking-wide">
                  {t('studio.rtk.topCommands')}
                </div>
                <div className="space-y-2">
                  {rtkStats.topCommands.slice(0, 6).map(item => (
                    <div key={item.command} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] gap-2">
                        <span className="font-mono text-sc-text truncate">{item.command}</span>
                        <span className="text-sc-emerald font-mono tabular-nums shrink-0">
                          -{item.savedTokens.toLocaleString()} ({item.avgSavingsPct.toFixed(0)}%)
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-sc-inset overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[var(--emerald-solid)] opacity-85"
                          style={{ width: `${Math.min(100, Math.max(5, item.avgSavingsPct))}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {rtkStats.recentCommands.length > 0 && (
              <div className="sc-card overflow-hidden">
                <div className="px-3 py-2 border-b border-sc-border text-[10.5px] font-semibold text-sc-muted tracking-wide">
                  {t('studio.rtk.recentRuns')}
                </div>
                <div className="max-h-40 overflow-y-auto divide-y divide-[var(--border-subtle)]">
                  {rtkStats.recentCommands.slice(0, 10).map((cmd, idx) => (
                    <div
                      key={`${cmd.timestamp}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3 py-1.5 text-[10.5px]"
                    >
                      <span className="font-mono text-sc-secondary truncate">{cmd.rtkCmd}</span>
                      <span className="text-sc-emerald font-mono tabular-nums shrink-0">
                        -{cmd.savingsPct.toFixed(0)}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
};
