// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpCircle,
  Cpu,
  FolderGit2,
  Globe,
  PauseOctagon,
  Sparkles,
  Wrench,
  Zap,
} from 'lucide-react';
import { useI18n, type ShellStateSnapshot } from '@shared';

interface StatusBarProps {
  state: ShellStateSnapshot;
  onClearEmergencyPause: () => void;
  onInstallUpdate: () => void;
  onJumpToTab: (tab: 'workspace' | 'tools' | 'jobs' | 'instructions' | 'logs') => void;
  onOpenMuseSettings: () => void;
}

export const StatusBar: React.FC<StatusBarProps> = ({
  state,
  onClearEmergencyPause,
  onInstallUpdate,
  onJumpToTab,
  onOpenMuseSettings,
}) => {
  const { t } = useI18n();
  const { runtime, tools, upstreams, jobs, rtkStats, updateReadyVersion, inFlightToolCalls, museGateway } = state;

  const enabledToolsCount = tools.filter(tool => tool.enabled).length;
  const connectedUpstreams = upstreams.filter(u => u.connected).length;
  const activeJobs = jobs.filter(j => j.status === 'running');
  const hasHighLoadJob = activeJobs.some(j => j.highLoadAlert);
  const activeProject =
    state.config.projects.find(p => p.isDefault) ?? state.config.projects[0] ?? null;

  const statusDotColor =
    runtime.state === 'ready'
      ? 'bg-[var(--emerald-solid)]'
      : runtime.state === 'circuit-broken'
        ? 'bg-[var(--rose-solid)]'
        : 'bg-[var(--amber-solid)] animate-pulse';

  return (
    <footer
      className="h-[26px] w-full flex items-center justify-between px-3 bg-sc-surface border-t border-sc-border text-[11px] text-sc-muted tabular-nums shrink-0 select-none"
      data-testid="status-bar"
    >
      <div className="flex items-center gap-1 min-w-0">
        <button
          type="button"
          onClick={() => onJumpToTab('logs')}
          data-testid="status-runtime-pill"
          className="h-[20px] flex items-center gap-1.5 px-1.5 rounded-[5px] hover:bg-sc-active hover:text-sc-text transition-colors"
        >
          <span className={`w-[6px] h-[6px] rounded-full shrink-0 ${statusDotColor}`} />
          <span className="font-medium text-sc-secondary">
            WebCodex: {runtime.state}
            {runtime.serverPort ? ` · :${runtime.serverPort}` : ''}
          </span>
        </button>

        <span className="text-sc-faint px-0.5">·</span>

        <button
          type="button"
          onClick={() => onJumpToTab('tools')}
          data-testid="status-tools-pill"
          className="h-[20px] flex items-center gap-1 px-1.5 rounded-[5px] hover:bg-sc-active hover:text-sc-text transition-colors"
        >
          <Wrench className="w-3 h-3 opacity-65 shrink-0" />
          <span>
            {enabledToolsCount}/{tools.length} tools · {connectedUpstreams}/{upstreams.length} upstreams
          </span>
        </button>

        {activeProject && (
          <>
            <span className="text-sc-faint px-0.5">·</span>
            <button
              type="button"
              onClick={() => onJumpToTab('workspace')}
              data-testid="status-active-project-pill"
              title={activeProject.path}
              className="h-[20px] flex items-center gap-1.5 px-1.5 rounded-[5px] text-sc-text hover:bg-sc-active transition-colors max-w-[240px]"
            >
              <FolderGit2 className="w-3 h-3 text-sc-accent-text shrink-0" />
              <span className="truncate font-medium">
                {t('studio.status.workingDir', { name: activeProject.name })}
              </span>
            </button>
          </>
        )}

        {inFlightToolCalls > 0 && (
          <span className="h-[20px] flex items-center gap-1 px-1.5 ml-1 rounded-[5px] bg-sc-accent-soft text-sc-accent-text">
            <Activity className="w-3 h-3 animate-spin" />
            <span>{inFlightToolCalls} running</span>
          </span>
        )}

        {activeJobs.length > 0 && (
          <button
            type="button"
            onClick={() => onJumpToTab('jobs')}
            className={`h-[20px] flex items-center gap-1 px-1.5 ml-1 rounded-[5px] transition-colors ${
              hasHighLoadJob
                ? 'bg-sc-amber-soft text-sc-amber border border-sc-amber-border'
                : 'bg-sc-accent-soft text-sc-accent-text'
            }`}
          >
            {hasHighLoadJob ? <AlertTriangle className="w-3 h-3" /> : <Cpu className="w-3 h-3" />}
            <span>{activeJobs.length} active job(s)</span>
          </button>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0">
        {runtime.emergencyPaused && (
          <button
            type="button"
            onClick={onClearEmergencyPause}
            data-testid="emergency-pause-banner"
            className="h-[20px] flex items-center gap-1 px-2 mr-1 rounded-[5px] bg-[var(--rose-solid)] text-white font-semibold hover:brightness-110 transition-all"
          >
            <PauseOctagon className="w-3 h-3" />
            <span>{t('studio.runtime.emergencyPause')} (Click to Resume)</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenMuseSettings}
          data-testid="status-muse-pill"
          title={
            museGateway.running && museGateway.localBaseUrl
              ? `${museGateway.localBaseUrl}${museGateway.lanBaseUrls.length > 0 ? ` | LAN: ${museGateway.lanBaseUrls.join(', ')}` : ''}`
              : t('studio.muse.title')
          }
          className={`h-[20px] flex items-center gap-1.5 px-1.5 rounded-[5px] transition-colors ${
            museGateway.running
              ? 'hover:bg-sc-active text-sc-secondary hover:text-sc-text'
              : museGateway.lastError
                ? 'bg-sc-amber-soft text-sc-amber'
                : 'hover:bg-sc-active hover:text-sc-text'
          }`}
        >
          <span
            className={`w-[5px] h-[5px] rounded-full shrink-0 ${
              museGateway.running
                ? 'bg-[var(--emerald-solid)]'
                : museGateway.lastError
                  ? 'bg-[var(--rose-solid)]'
                  : 'bg-sc-faint'
            }`}
          />
          <Sparkles className="w-3 h-3 opacity-70 shrink-0" />
          <span>
            {museGateway.running && museGateway.port
              ? t('studio.muse.statusBarOn', { port: museGateway.port })
              : t('studio.muse.statusBarOff')}
          </span>
          {museGateway.running && museGateway.bindHost === '0.0.0.0' && (
            <span className="inline-flex items-center gap-0.5 px-1 rounded bg-sc-emerald-soft text-sc-emerald text-[9.5px] font-medium">
              <Globe className="w-2.5 h-2.5" />
              LAN
            </span>
          )}
          {museGateway.activeRequests > 0 && (
            <span className="text-sc-accent-text font-medium">· {museGateway.activeRequests}</span>
          )}
        </button>

        <span className="text-sc-faint px-0.5">·</span>

        <button
          type="button"
          onClick={() => onJumpToTab('jobs')}
          className="h-[20px] flex items-center gap-1 px-1.5 rounded-[5px] hover:bg-sc-active hover:text-sc-text transition-colors"
        >
          <Zap className="w-3 h-3 text-sc-emerald shrink-0" />
          <span>
            RTK{' '}
            {runtime.rtkAvailable
              ? rtkStats.totalCommands > 0
                ? `${rtkStats.avgSavingsPct.toFixed(1)}% (${rtkStats.totalSavedTokens.toLocaleString()} tok)`
                : runtime.rtkVersion || 'Ready'
              : 'Unavailable'}
          </span>
        </button>

        {updateReadyVersion && (
          <button
            type="button"
            onClick={onInstallUpdate}
            disabled={inFlightToolCalls > 0 || activeJobs.length > 0}
            title={
              inFlightToolCalls > 0 || activeJobs.length > 0
                ? 'Waiting for active tools/jobs to finish before installing update'
                : `Restart to install v${updateReadyVersion}`
            }
            className="h-[20px] flex items-center gap-1 px-1.5 ml-1 rounded-[5px] bg-sc-emerald-soft text-sc-emerald border border-sc-emerald-border hover:brightness-110 disabled:opacity-40"
          >
            <ArrowUpCircle className="w-3 h-3" />
            <span>v{updateReadyVersion}</span>
          </button>
        )}

        <span className="text-sc-faint font-mono text-[10.5px] pl-1.5">v{state.appVersion}</span>
      </div>
    </footer>
  );
};
