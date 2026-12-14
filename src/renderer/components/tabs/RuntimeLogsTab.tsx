// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useState } from 'react';
import {
  Archive,
  Copy,
  Link2,
  PauseOctagon,
  RefreshCw,
  RotateCcw,
  Server,
} from 'lucide-react';
import {
  useI18n,
  type LogStreamEntry,
  type RemotePairingResult,
  type ShellStateSnapshot,
} from '@shared';
import { getShellApi } from '../../shell-api';
import { SectionHeader, SegmentedControl } from '../ui';

interface RuntimeLogsTabProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
}

const STREAMS: Array<{ value: LogStreamEntry['stream']; label: string }> = [
  { value: 'studio-main', label: 'Studio' },
  { value: 'webcodex-server', label: 'Server' },
  { value: 'webcodex-runner', label: 'Runner' },
  { value: 'mcp-upstreams', label: 'MCP' },
];

export const RuntimeLogsTab: React.FC<RuntimeLogsTabProps> = ({ state, onStateChange }) => {
  const { t } = useI18n();
  const api = getShellApi();

  const [stream, setStream] = useState<LogStreamEntry['stream']>('studio-main');
  const [logLines, setLogLines] = useState<string[]>([]);
  const [pairing, setPairing] = useState<RemotePairingResult | null>(null);
  const [externalUrlDraft, setExternalUrlDraft] = useState(state.config.runtime.externalServerUrl);
  const [notice, setNotice] = useState<string | null>(null);

  const loadLogs = async (target: LogStreamEntry['stream']) => {
    const lines = await api.readLogs(target, 200);
    setLogLines(lines);
  };

  useEffect(() => {
    void loadLogs(stream);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stream]);

  const { runtime } = state;

  return (
    <div className="space-y-5 text-xs">
      {/* 1. Health & Controls */}
      <section className="space-y-2">
        <SectionHeader
          title={t('studio.runtime.status')}
          icon={<Server className="w-3.5 h-3.5 text-sc-accent-text" />}
          action={
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                runtime.state === 'ready'
                  ? 'bg-sc-emerald-soft text-sc-emerald border border-sc-emerald-border'
                  : runtime.state === 'circuit-broken'
                    ? 'bg-sc-rose-soft text-sc-rose border border-sc-rose-border'
                    : 'bg-sc-amber-soft text-sc-amber border border-sc-amber-border'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  runtime.state === 'ready'
                    ? 'bg-[var(--emerald-solid)]'
                    : runtime.state === 'circuit-broken'
                      ? 'bg-[var(--rose-solid)]'
                      : 'bg-[var(--amber-solid)]'
                }`}
              />
              <span>{runtime.state}</span>
            </span>
          }
        />

        <div className="sc-card p-3 space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <div className="p-2 sc-inset space-y-0.5">
              <div className="text-[10px] text-sc-muted">{t('studio.runtime.server')}</div>
              <div className="text-[11px] font-medium text-sc-text flex items-center gap-1.5">
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    runtime.serverHealthy ? 'bg-[var(--emerald-solid)]' : 'bg-sc-faint'
                  }`}
                />
                <span className="truncate">
                  {runtime.serverHealthy ? t('studio.runtime.healthy') : t('studio.runtime.offline')}
                </span>
              </div>
              {runtime.serverPid && (
                <div className="text-[10px] font-mono text-sc-muted tabular-nums">
                  PID {runtime.serverPid}
                </div>
              )}
            </div>

            <div className="p-2 sc-inset space-y-0.5">
              <div className="text-[10px] text-sc-muted">{t('studio.runtime.runner')}</div>
              <div className="text-[11px] font-medium text-sc-text flex items-center gap-1.5">
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    runtime.runnerConnected ? 'bg-[var(--emerald-solid)]' : 'bg-sc-faint'
                  }`}
                />
                <span className="truncate">
                  {runtime.runnerConnected
                    ? t('studio.runtime.connected')
                    : t('studio.runtime.offline')}
                </span>
              </div>
              {runtime.runnerPid && (
                <div className="text-[10px] font-mono text-sc-muted tabular-nums">
                  PID {runtime.runnerPid}
                </div>
              )}
            </div>
          </div>

          <div
            className="text-[10.5px] font-mono text-sc-muted truncate px-0.5"
            title={runtime.serverUrl || 'N/A'}
          >
            {runtime.serverUrl || 'N/A'}
          </div>

          {runtime.lastError && (
            <div className="p-2 rounded-[8px] bg-sc-rose-soft border border-sc-rose-border text-sc-rose text-[10.5px] leading-relaxed">
              {runtime.lastError}
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={async () => onStateChange(await api.restartRuntime())}
              className="flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[9px] sc-btn-secondary text-[11px] font-medium"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="truncate">{t('studio.runtime.restartRuntime')}</span>
            </button>
            <button
              type="button"
              onClick={async () =>
                onStateChange(await api.setEmergencyPause(!runtime.emergencyPaused))
              }
              className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-[9px] text-[11px] font-medium transition-all ${
                runtime.emergencyPaused
                  ? 'bg-[var(--rose-solid)] text-white hover:brightness-110'
                  : 'bg-sc-amber-soft text-sc-amber border border-sc-amber-border hover:brightness-110'
              }`}
            >
              <PauseOctagon className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {runtime.emergencyPaused
                  ? t('studio.runtime.resumeAuto')
                  : t('studio.runtime.pauseAuto')}
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* 2. Runtime Mode & Remote Runner Pairing */}
      <section className="space-y-2">
        <SectionHeader title={t('studio.runtime.mode')} />

        <div className="sc-card p-3 space-y-2.5">
          <SegmentedControl
            value={state.config.runtime.mode}
            onChange={async mode => onStateChange(await api.updateRuntimeConfig({ mode }))}
            options={[
              { value: 'embedded', label: t('studio.runtime.embeddedShort') },
              { value: 'external', label: t('studio.runtime.externalShort') },
            ]}
          />

          {state.config.runtime.mode === 'external' ? (
            <div className="space-y-2">
              <div className="flex gap-1.5">
                <input
                  value={externalUrlDraft}
                  onChange={e => setExternalUrlDraft(e.target.value)}
                  placeholder="http://127.0.0.1:8787"
                  className="flex-1 min-w-0 px-2.5 py-1.5 font-mono text-[11px] sc-input"
                />
                <button
                  type="button"
                  onClick={async () =>
                    onStateChange(
                      await api.updateRuntimeConfig({ externalServerUrl: externalUrlDraft }),
                    )
                  }
                  className="px-3 py-1.5 rounded-[8px] sc-btn-primary text-[11px] font-medium shrink-0"
                >
                  {t('studio.runtime.connect')}
                </button>
              </div>
              <button
                type="button"
                onClick={async () => {
                  const scan = await api.scanExternalServer();
                  if (scan.found && scan.url) {
                    setExternalUrlDraft(scan.url);
                    setNotice(`Detected existing WebCodex server at ${scan.url}`);
                  } else {
                    setNotice('No external WebCodex config found on this host.');
                  }
                }}
                className="text-[11px] text-sc-accent-text hover:underline"
              >
                {t('studio.runtime.autoScan')}
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await api.createRemotePairing();
                    setPairing(res);
                    setNotice('Generated one-time remote Runner pairing code.');
                  } catch (err) {
                    setNotice(err instanceof Error ? err.message : String(err));
                  }
                }}
                className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-[9px] sc-btn-secondary text-[11px] font-medium"
              >
                <Link2 className="w-3.5 h-3.5 text-sc-muted" />
                <span className="truncate">{t('studio.runtime.remotePairing')}</span>
              </button>

              {pairing && (
                <div className="p-2.5 sc-inset space-y-1.5">
                  <div className="flex items-center justify-between text-[10.5px] text-sc-emerald">
                    <span>Pairing ({pairing.clientId})</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(pairing.command).catch(() => {});
                        setNotice('Copied pairing command.');
                      }}
                      className="flex items-center gap-1 text-sc-secondary hover:text-sc-text"
                    >
                      <Copy className="w-3 h-3" />
                      <span>{t('common.copy')}</span>
                    </button>
                  </div>
                  <pre className="text-[10px] font-mono text-sc-secondary whitespace-pre-wrap break-all select-text">
                    {pairing.command}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 3. Rolling Log Viewer + Export Diagnostics */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-1.5">
          <SegmentedControl
            value={stream}
            onChange={setStream}
            options={STREAMS}
            size="xs"
            fullWidth={false}
          />
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => void loadLogs(stream)}
              className="p-1.5 rounded-lg sc-btn-ghost"
              title={t('common.refresh')}
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={async () => {
                const res = await api.exportDiagnosticsZip();
                setNotice(
                  res.ok
                    ? `Diagnostics exported to ${res.filePath}`
                    : res.error && res.error !== 'Canceled'
                      ? res.error
                      : null,
                );
              }}
              className="flex items-center gap-1 px-2 py-1 rounded-lg sc-btn-secondary text-[10.5px] font-medium"
              title={t('studio.runtime.exportDiag')}
            >
              <Archive className="w-3 h-3" />
              <span>.zip</span>
            </button>
          </div>
        </div>

        {notice && (
          <p className="px-2.5 py-1.5 rounded-lg bg-sc-accent-soft border border-sc-accent-border text-[11px] text-sc-accent-text">
            {notice}
          </p>
        )}

        <pre className="p-3 sc-inset text-[10px] font-mono text-sc-secondary h-52 overflow-auto whitespace-pre-wrap select-text leading-relaxed">
          {logLines.length > 0 ? logLines.join('\n') : t('studio.runtime.noLogs')}
        </pre>
      </section>
    </div>
  );
};
