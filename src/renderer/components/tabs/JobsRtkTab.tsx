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
    <div className="space-y-6 text-[12px]">
      {/* 1. Async Background Jobs */}
      <section className="space-y-2.5">
        <SectionHeader
          title={t('studio.jobs.activeJobs')}
          icon={<Terminal className="w-3.5 h-3.5" />}
          count={jobs.length > 0 ? jobs.length : undefined}
          action={
            <button
              type="button"
              onClick={async () => onStateChange(await api.refreshJobs())}
              className="p-1 rounded-[6px] sc-btn-ghost"
              title={t('common.refresh')}
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          }
        />

        {jobs.length === 0 ? (
          <div className="px-4 py-5 rounded-[10px] border border-dashed border-sc-border text-sc-muted text-[11.5px] text-center">
            {t('studio.jobs.noJobs')}
          </div>
        ) : (
          <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
            {jobs.map(job => (
              <div
                key={job.jobId}
                className={`p-3 space-y-2 ${job.highLoadAlert ? 'bg-sc-amber-soft/50' : ''}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-[6px] h-[6px] rounded-full shrink-0 ${
                          job.status === 'running'
                            ? 'bg-[var(--accent)] animate-pulse'
                            : job.status === 'completed'
                              ? 'bg-[var(--emerald-solid)]'
                              : 'bg-[var(--rose-solid)]'
                        }`}
                      />
                      <span className="font-mono font-medium text-sc-text truncate">
                        {job.jobId}
                      </span>
                      <span className="text-[10.5px] text-sc-muted shrink-0">{job.status}</span>
                    </div>
                    {job.command && (
                      <div className="pl-3.5 text-[11px] font-mono text-sc-muted truncate">
                        $ {job.command}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] font-mono text-sc-muted tabular-nums">
                      {formatDuration(job.elapsedMs)}
                    </span>
                    {job.status === 'running' && (
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await api.stopJob(job.jobId);
                          onStateChange(res.state);
                        }}
                        className="flex items-center gap-1 px-2 py-0.5 rounded-[6px] bg-sc-rose-soft border border-sc-rose-border text-sc-rose hover:brightness-110 text-[11px] font-medium"
                      >
                        <Square className="w-2.5 h-2.5" />
                        <span>{t('studio.jobs.stopJob')}</span>
                      </button>
                    )}
                  </div>
                </div>

                {job.highLoadAlert && (
                  <div className="flex items-center gap-1.5 text-[11px] text-sc-amber">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{t('studio.jobs.highLoadWarning')}</span>
                  </div>
                )}

                {job.stdoutTail && (
                  <pre className="p-2.5 sc-inset text-[10.5px] font-mono text-sc-secondary max-h-24 overflow-auto whitespace-pre-wrap leading-relaxed">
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
              className="p-1 rounded-[6px] sc-btn-ghost"
              title={t('common.refresh')}
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          }
        />

        {/* Hero telemetry card */}
        <div className="sc-card p-3.5 space-y-3.5">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <div className="text-[11px] text-sc-muted">{t('studio.rtk.avgRate')}</div>
              <div className="text-[24px] font-semibold tracking-[-0.02em] text-sc-text tabular-nums leading-none mt-1.5">
                {rtkStats.avgSavingsPct.toFixed(1)}
                <span className="text-[14px] font-medium text-sc-emerald ml-0.5">%</span>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sc-emerald-soft text-sc-emerald text-[10.5px] font-medium">
              <Zap className="w-3 h-3" />
              RTK
            </span>
          </div>

          <div className="h-[5px] rounded-full bg-sc-active overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--emerald-solid)] transition-all duration-300"
              style={{
                width: `${Math.min(100, Math.max(rtkStats.totalCommands > 0 ? 4 : 0, rtkStats.avgSavingsPct))}%`,
              }}
            />
          </div>

          <div className="grid grid-cols-2 gap-3 pt-2.5 border-t border-sc-border">
            <div>
              <div className="text-[10.5px] text-sc-muted">{t('studio.rtk.savedTokens')}</div>
              <div className="text-[14px] font-semibold font-mono text-sc-text tabular-nums mt-0.5">
                {rtkStats.totalSavedTokens.toLocaleString()}
              </div>
            </div>
            <div className="border-l border-sc-border pl-3">
              <div className="text-[10.5px] text-sc-muted">{t('studio.rtk.totalCommands')}</div>
              <div className="text-[14px] font-semibold font-mono text-sc-text tabular-nums mt-0.5">
                {rtkStats.totalCommands.toLocaleString()}
              </div>
            </div>
          </div>
        </div>

        {rtkStats.totalCommands === 0 ? (
          <div className="px-3.5 py-4 rounded-[10px] border border-dashed border-sc-border text-sc-muted text-[11.5px] leading-relaxed">
            {t('studio.rtk.noData')}
          </div>
        ) : (
          <>
            {rtkStats.topCommands.length > 0 && (
              <div className="sc-card p-3.5 space-y-3">
                <div className="text-[11px] font-medium text-sc-muted">
                  {t('studio.rtk.topCommands')}
                </div>
                <div className="space-y-2.5">
                  {rtkStats.topCommands.slice(0, 6).map(item => (
                    <div key={item.command} className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] gap-2">
                        <span className="font-mono text-sc-text truncate">{item.command}</span>
                        <span className="text-sc-emerald font-mono tabular-nums shrink-0">
                          -{item.savedTokens.toLocaleString()} ({item.avgSavingsPct.toFixed(0)}%)
                        </span>
                      </div>
                      <div className="h-[4px] rounded-full bg-sc-active overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[var(--emerald-solid)] opacity-80"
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
                <div className="px-3.5 py-2 border-b border-sc-border text-[11px] font-medium text-sc-muted">
                  {t('studio.rtk.recentRuns')}
                </div>
                <div className="divide-y divide-[var(--border-subtle)]">
                  {rtkStats.recentCommands.slice(0, 8).map((cmd, idx) => (
                    <div
                      key={`${cmd.timestamp}-${idx}`}
                      className="flex items-center justify-between gap-2 px-3.5 py-2 text-[11px]"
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
