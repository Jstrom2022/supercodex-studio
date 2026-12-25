// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  Gauge,
  Globe,
  KeyRound,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  MAX_MUSE_KEEPALIVE_TIMES,
  MUSE_KEEPALIVE_TIME_RE,
  normalizeMuseKeepaliveTimes,
  useI18n,
  type MessageKey,
  type MuseAccountPublicDto,
  type ShellStateSnapshot,
} from '@shared';
import { getShellApi } from '../shell-api';
import { Switch, SwitchRow } from './ui';

interface MuseGatewaySettingsSectionProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
  onCloseSettings?: () => void;
}

function formatRemainingExpiry(expiresAt: number | null, estimated: boolean): string {
  if (!expiresAt) return '';
  const diffSec = expiresAt - Math.floor(Date.now() / 1000);
  if (diffSec <= 0) return '已过期 / Expired';
  const hours = Math.floor(diffSec / 3600);
  const days = Math.floor(hours / 24);
  const label = days >= 1 ? `${days}d ${hours % 24}h` : `${Math.max(1, hours)}h`;
  return estimated ? `~${label}` : label;
}

function formatClockHHMM(timestampMs: number): string {
  const dt = new Date(timestampMs);
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatNextKeepaliveLabel(
  timestampMs: number,
  t: (key: MessageKey, params?: Record<string, string | number>) => string,
): string {
  const target = new Date(timestampMs);
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const dayDiff = Math.round((targetStart - todayStart) / 86_400_000);
  const hhmm = formatClockHHMM(timestampMs);
  if (dayDiff === 0) return t('studio.muse.keepaliveToday', { time: hhmm });
  if (dayDiff === 1) return t('studio.muse.keepaliveTomorrow', { time: hhmm });
  const m = String(target.getMonth() + 1).padStart(2, '0');
  const d = String(target.getDate()).padStart(2, '0');
  return `${m}-${d} ${hhmm}`;
}

export const MuseGatewaySettingsSection: React.FC<MuseGatewaySettingsSectionProps> = ({
  state,
  onStateChange,
  onCloseSettings,
}) => {
  const { t } = useI18n();
  const api = getShellApi();
  const cfg = state.config.museGateway;
  const status = state.museGateway;

  const [portInput, setPortInput] = useState(String(cfg.port));
  const [apiKeyValue, setApiKeyValue] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newAccLabel, setNewAccLabel] = useState('');
  const [newAccCookies, setNewAccCookies] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [concurrencyInput, setConcurrencyInput] = useState(String(cfg.maxConcurrency));
  const [retentionInput, setRetentionInput] = useState(String(cfg.mediaRetentionDays));
  const [newKeepaliveTime, setNewKeepaliveTime] = useState('12:00');

  const keepaliveTimes = normalizeMuseKeepaliveTimes(cfg.keepaliveTimes ?? []);

  useEffect(() => {
    setPortInput(String(cfg.port));
  }, [cfg.port]);

  useEffect(() => {
    setConcurrencyInput(String(cfg.maxConcurrency));
  }, [cfg.maxConcurrency]);

  useEffect(() => {
    setRetentionInput(String(cfg.mediaRetentionDays));
  }, [cfg.mediaRetentionDays]);

  useEffect(() => {
    void api.getMuseGatewayApiKey().then(k => setApiKeyValue(k || '')).catch(() => {});
  }, [api, status.hasApiKey, cfg.enabled]);

  const copyText = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId(prev => (prev === id ? null : prev)), 1500);
    });
  };

  const applyPort = async () => {
    const parsed = Number.parseInt(portInput.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 1024 || parsed > 65535) {
      setNotice({ ok: false, text: 'Port must be between 1024 and 65535.' });
      return;
    }
    setBusyKey('port');
    try {
      const next = await api.updateMuseGatewayConfig({ port: parsed });
      onStateChange(next);
      setNotice({ ok: true, text: `Port updated to ${parsed}.` });
    } finally {
      setBusyKey(null);
    }
  };

  const saveApiKey = async () => {
    setBusyKey('apikey');
    try {
      const res = await api.setMuseGatewayApiKey(apiKeyValue);
      onStateChange(res.state);
      setApiKeyValue(res.apiKey);
      setNotice({ ok: res.ok, text: res.ok ? 'API Key saved.' : res.error || 'Failed to update API Key.' });
    } finally {
      setBusyKey(null);
    }
  };

  const rotateApiKey = async () => {
    setBusyKey('rotate-key');
    try {
      const res = await api.rotateMuseGatewayApiKey();
      onStateChange(res.state);
      setApiKeyValue(res.apiKey);
      setShowApiKey(true);
      setNotice({ ok: true, text: 'Generated new Muse API Key.' });
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenMuseTab = async () => {
    const next = await api.createTab({ siteId: 'custom', url: 'https://muse.ai/', title: 'Muse' });
    onStateChange(next);
    onCloseSettings?.();
  };

  const handleAddAccount = async () => {
    if (!newAccCookies.trim()) return;
    setBusyKey('add-account');
    try {
      const res = await api.addMuseAccount({
        label: newAccLabel.trim() || undefined,
        cookieText: newAccCookies,
      });
      onStateChange(res.state);
      if (res.ok) {
        setNewAccLabel('');
        setNewAccCookies('');
        setShowAddForm(false);
        setNotice({ ok: true, text: `Imported account "${res.account?.label}".` });
      } else {
        setNotice({ ok: false, text: res.error || 'Import failed.' });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleCaptureWorkspace = async () => {
    setBusyKey('capture-ws');
    try {
      const res = await api.captureWorkspaceMuseAccount();
      onStateChange(res.state);
      setNotice({
        ok: res.ok,
        text: res.ok ? `Captured workspace session into pool ("${res.account?.label}").` : res.error || 'Capture failed.',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestAccount = async (accountId: string) => {
    setBusyKey(`test:${accountId}`);
    try {
      const res = await api.testMuseAccount(accountId);
      onStateChange(res.state);
      setNotice({ ok: res.ok, text: res.message });
    } finally {
      setBusyKey(null);
    }
  };

  const handleQueryQuota = async (accountId: string) => {
    setBusyKey(`quota:${accountId}`);
    try {
      const res = await api.queryMuseAccountQuota(accountId);
      onStateChange(res.state);
      if (res.ok && res.quota) {
        const pct = res.quota.weeklyUsedPct !== undefined ? `${res.quota.weeklyUsedPct}% used` : 'ok';
        setNotice({
          ok: true,
          text: `${res.quota.plan ? `${res.quota.plan} · ` : ''}Weekly ${pct}${res.quota.weeklyReset ? ` (resets ${res.quota.weeklyReset})` : ''}`,
        });
      } else {
        setNotice({ ok: false, text: res.error || 'Quota check failed.' });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleKeepaliveAll = async () => {
    setBusyKey('keepalive-all');
    try {
      const res = await api.keepaliveAllMuseAccounts();
      onStateChange(res.state);
      setNotice({ ok: res.ok, text: res.summary });
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddKeepaliveTime = async () => {
    const candidate = newKeepaliveTime.trim();
    if (!MUSE_KEEPALIVE_TIME_RE.test(candidate)) {
      setNotice({ ok: false, text: t('studio.muse.keepaliveInvalidTime') });
      return;
    }
    if (keepaliveTimes.includes(candidate)) {
      setNotice({ ok: false, text: t('studio.muse.keepaliveDuplicateTime', { time: candidate }) });
      return;
    }
    if (keepaliveTimes.length >= MAX_MUSE_KEEPALIVE_TIMES) {
      setNotice({ ok: false, text: t('studio.muse.keepaliveMaxTimes', { max: MAX_MUSE_KEEPALIVE_TIMES }) });
      return;
    }
    setBusyKey('keepalive-times');
    try {
      const nextTimes = normalizeMuseKeepaliveTimes([...keepaliveTimes, candidate]);
      const next = await api.updateMuseGatewayConfig({ keepaliveTimes: nextTimes });
      onStateChange(next);
      setNotice(null);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemoveKeepaliveTime = async (targetTime: string) => {
    setBusyKey('keepalive-times');
    try {
      const nextTimes = keepaliveTimes.filter(item => item !== targetTime);
      const next = await api.updateMuseGatewayConfig({ keepaliveTimes: nextTimes });
      onStateChange(next);
      setNotice(null);
    } finally {
      setBusyKey(null);
    }
  };

  const handleToggleAccount = async (acc: MuseAccountPublicDto, enabled: boolean) => {
    const res = await api.updateMuseAccount({ id: acc.id, enabled });
    onStateChange(res.state);
  };

  const handleDeleteAccount = async (accountId: string) => {
    setBusyKey(`del:${accountId}`);
    try {
      const res = await api.removeMuseAccount(accountId);
      onStateChange(res.state);
    } finally {
      setBusyKey(null);
    }
  };

  const applyAdvancedNumbers = async () => {
    const mc = Math.min(4, Math.max(1, Number.parseInt(concurrencyInput, 10) || 2));
    const days = Math.min(365, Math.max(0, Number.parseInt(retentionInput, 10) || 0));
    const next = await api.updateMuseGatewayConfig({ maxConcurrency: mc, mediaRetentionDays: days });
    onStateChange(next);
    setNotice({ ok: true, text: `Updated concurrency=${mc}, retention=${days}d.` });
  };

  return (
    <section className="space-y-5" id="settings-muse-gateway" data-testid="muse-gateway-settings">
      {/* Intro + Live status badge row */}
      <div className="flex items-start justify-between gap-4">
        <p className="text-[12px] text-sc-secondary leading-relaxed">{t('studio.muse.desc')}</p>
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium shrink-0 ${
            status.running
              ? 'bg-sc-emerald-soft text-sc-emerald border border-sc-emerald-border'
              : 'bg-sc-active text-sc-muted border border-sc-border'
          }`}
        >
          <span
            className={`w-[6px] h-[6px] rounded-full ${
              status.running ? 'bg-[var(--emerald-solid)]' : 'bg-sc-faint'
            }`}
          />
          <span className="font-mono tabular-nums">
            {status.running && status.port
              ? t('studio.muse.statusRunning', { host: status.bindHost, port: status.port })
              : t('studio.muse.statusStopped')}
          </span>
        </span>
      </div>

      {status.lastError && (
        <div className="px-3.5 py-2.5 rounded-[9px] border bg-sc-amber-soft border-sc-amber-border text-sc-amber text-[11.5px]">
          {status.lastError}
        </div>
      )}

      {notice && (
        <div
          className={`px-3.5 py-2.5 rounded-[9px] border text-[11.5px] leading-snug animate-sc-fade-in ${
            notice.ok
              ? 'bg-sc-emerald-soft border-sc-emerald-border text-sc-emerald'
              : 'bg-sc-amber-soft border-sc-amber-border text-sc-amber'
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* 1. Service, Network & Auth */}
      <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
        <SwitchRow
          label={t('studio.muse.enableToggle')}
          description={t('studio.muse.enableHint')}
          checked={cfg.enabled}
          tone="emerald"
          onChange={async checked =>
            onStateChange(await api.updateMuseGatewayConfig({ enabled: checked }))
          }
          className="px-4 py-3"
        />

        <SwitchRow
          label={t('studio.muse.lanToggle')}
          description={t('studio.muse.lanHint')}
          checked={cfg.allowLanAccess}
          tone="emerald"
          onChange={async checked =>
            onStateChange(await api.updateMuseGatewayConfig({ allowLanAccess: checked }))
          }
          className="px-4 py-3"
        />

        {/* Port + Quick Shortcuts */}
        <div className="px-4 py-3.5 space-y-3.5">
          <div className="flex flex-wrap items-end gap-2">
            <div className="w-28 space-y-1">
              <label className="block text-[11px] text-sc-muted">{t('studio.muse.portLabel')}</label>
              <input
                value={portInput}
                onChange={e => setPortInput(e.target.value)}
                inputMode="numeric"
                className="w-full h-[30px] px-2.5 font-mono text-[11.5px] sc-input"
                data-testid="muse-port-input"
              />
            </div>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void applyPort()}
              className="h-[30px] px-3 rounded-[8px] sc-btn-secondary text-[11.5px] font-medium"
            >
              {t('studio.settings.apply')}
            </button>
            <div className="flex-1" />
            <button
              type="button"
              onClick={() => void handleOpenMuseTab()}
              className="h-[30px] px-3 rounded-[8px] sc-btn-secondary text-[11.5px]"
            >
              {t('studio.muse.openMuseTab')}
            </button>
            <button
              type="button"
              onClick={() => void api.openMuseMediaDir()}
              className="flex items-center gap-1.5 h-[30px] px-2.5 rounded-[8px] sc-btn-ghost text-[11.5px]"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>{t('studio.muse.openMediaDir', { count: status.mediaFileCount })}</span>
            </button>
          </div>

          {status.running && status.localBaseUrl && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-[8px] bg-sc-inset border border-sc-border">
                <div className="min-w-0">
                  <span className="block text-[10.5px] text-sc-muted">{t('studio.muse.localEndpoint')}</span>
                  <code className="text-[11.5px] font-mono text-sc-text select-all">{status.localBaseUrl}</code>
                </div>
                <button
                  type="button"
                  onClick={() => copyText('local-url', status.localBaseUrl!)}
                  className="flex items-center gap-1 px-2 py-1 rounded-[6px] sc-btn-ghost text-[11px] shrink-0"
                >
                  {copiedId === 'local-url' ? <Check className="w-3 h-3 text-sc-emerald" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedId === 'local-url' ? t('studio.muse.copied') : t('studio.muse.copy')}</span>
                </button>
              </div>

              {cfg.allowLanAccess && (
                <div className="px-3 py-2 rounded-[8px] bg-sc-inset border border-sc-border space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[10.5px] text-sc-muted">
                    <Globe className="w-3 h-3 text-sc-emerald" />
                    <span>{t('studio.muse.lanEndpoints')}</span>
                  </div>
                  {status.lanBaseUrls.length > 0 ? (
                    status.lanBaseUrls.map((url, idx) => (
                      <div key={url} className="flex items-center justify-between gap-2">
                        <code className="text-[11.5px] font-mono text-sc-emerald select-all truncate">{url}</code>
                        <button
                          type="button"
                          onClick={() => copyText(`lan-${idx}`, url)}
                          className="flex items-center gap-1 px-2 py-0.5 rounded-[6px] sc-btn-ghost text-[11px] shrink-0"
                        >
                          {copiedId === `lan-${idx}` ? (
                            <Check className="w-3 h-3 text-sc-emerald" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{copiedId === `lan-${idx}` ? t('studio.muse.copied') : t('studio.muse.copy')}</span>
                        </button>
                      </div>
                    ))
                  ) : (
                    <p className="text-[11px] text-sc-amber">{t('studio.muse.lanNoneDetected')}</p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* API Key row */}
          <div className="space-y-1.5">
            <label className="flex items-center gap-1.5 text-[11px] text-sc-muted">
              <KeyRound className="w-3 h-3" />
              <span>{t('studio.muse.apiKeyLabel')}</span>
            </label>
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <input
                  type={showApiKey ? 'text' : 'password'}
                  value={apiKeyValue}
                  onChange={e => setApiKeyValue(e.target.value)}
                  placeholder={t('studio.muse.apiKeyPlaceholder')}
                  className="w-full h-[30px] pl-2.5 pr-8 font-mono text-[11.5px] sc-input"
                  data-testid="muse-apikey-input"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey(v => !v)}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 text-sc-muted hover:text-sc-text"
                  aria-label="Toggle key visibility"
                >
                  {showApiKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              <button
                type="button"
                disabled={!apiKeyValue}
                onClick={() => copyText('api-key', apiKeyValue)}
                className="h-[30px] px-2.5 rounded-[8px] sc-btn-secondary disabled:opacity-40 text-[11.5px]"
              >
                {copiedId === 'api-key' ? t('studio.muse.copied') : t('studio.muse.copy')}
              </button>
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void saveApiKey()}
                className="h-[30px] px-2.5 rounded-[8px] sc-btn-secondary disabled:opacity-40 text-[11.5px]"
              >
                {t('studio.muse.save')}
              </button>
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void rotateApiKey()}
                className="h-[30px] px-2 rounded-[8px] sc-btn-ghost disabled:opacity-40 text-[11.5px]"
                title={t('studio.muse.rotateKey')}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busyKey === 'rotate-key' ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 2. Session Reuse & Scheduled Keepalive */}
      <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
        <SwitchRow
          label={t('studio.muse.useWorkspaceToggle')}
          description={t('studio.muse.useWorkspaceHint')}
          checked={cfg.useWorkspaceSession}
          tone="emerald"
          onChange={async checked =>
            onStateChange(await api.updateMuseGatewayConfig({ useWorkspaceSession: checked }))
          }
          className="px-4 py-3"
        />

        <div data-testid="muse-keepalive-section">
          <SwitchRow
            label={t('studio.muse.keepaliveToggle')}
            description={t('studio.muse.keepaliveHint')}
            checked={cfg.keepaliveEnabled}
            tone="emerald"
            onChange={async checked =>
              onStateChange(await api.updateMuseGatewayConfig({ keepaliveEnabled: checked }))
            }
            className="px-4 py-3"
          />

          {cfg.keepaliveEnabled && (
            <div className="px-4 pb-3.5 pt-2 border-t border-sc-border bg-sc-inset space-y-2.5" data-testid="muse-keepalive-schedule">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-sc-secondary">
                  <Clock className="w-3.5 h-3.5 opacity-70" />
                  <span>{t('studio.muse.keepaliveTimesLabel')}</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <input
                    type="time"
                    value={newKeepaliveTime}
                    onChange={e => setNewKeepaliveTime(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleAddKeepaliveTime();
                      }
                    }}
                    className="h-[28px] px-2 font-mono text-[11.5px] sc-input"
                    data-testid="muse-keepalive-time-input"
                  />
                  <button
                    type="button"
                    disabled={busyKey !== null || keepaliveTimes.length >= MAX_MUSE_KEEPALIVE_TIMES}
                    onClick={() => void handleAddKeepaliveTime()}
                    data-testid="muse-keepalive-add-time-btn"
                    className="flex items-center gap-1 h-[28px] px-2.5 rounded-[7px] sc-btn-secondary disabled:opacity-45 text-[11.5px]"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{t('studio.muse.keepaliveAddTime')}</span>
                  </button>
                </div>
              </div>

              {keepaliveTimes.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5" data-testid="muse-keepalive-time-chips">
                  {keepaliveTimes.map(time => (
                    <span
                      key={time}
                      className="inline-flex items-center gap-1 pl-2.5 pr-1 py-0.5 rounded-[7px] bg-sc-elevated border border-sc-border text-[11.5px] font-mono text-sc-text"
                    >
                      <span>{time}</span>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void handleRemoveKeepaliveTime(time)}
                        aria-label={t('studio.muse.keepaliveRemoveTimeAria', { time })}
                        className="p-0.5 rounded text-sc-muted hover:text-sc-rose disabled:opacity-40"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <p className="text-[11px] text-sc-amber leading-snug">
                  {t('studio.muse.keepaliveEmptyHint')}
                </p>
              )}

              {(status.keepaliveRunning || status.nextKeepaliveAt || status.lastKeepaliveAt) && (
                <div
                  data-testid="muse-keepalive-status"
                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] leading-snug"
                >
                  <span
                    className={`w-[6px] h-[6px] rounded-full shrink-0 ${
                      status.keepaliveRunning
                        ? 'bg-[var(--emerald-solid)] animate-pulse'
                        : status.lastKeepaliveOk === false
                          ? 'bg-[var(--amber-solid)]'
                          : status.nextKeepaliveAt
                            ? 'bg-[var(--emerald-solid)]'
                            : 'bg-sc-faint'
                    }`}
                  />
                  {status.keepaliveRunning ? (
                    <span className="text-sc-emerald">{t('studio.muse.keepaliveRunning')}</span>
                  ) : (
                    <>
                      {status.nextKeepaliveAt && (
                        <span className="text-sc-secondary">
                          {t('studio.muse.keepaliveNext', {
                            time: formatNextKeepaliveLabel(status.nextKeepaliveAt, t),
                          })}
                        </span>
                      )}
                      {status.nextKeepaliveAt && status.lastKeepaliveAt && status.lastKeepaliveSummary && (
                        <span className="text-sc-faint">·</span>
                      )}
                      {status.lastKeepaliveAt && status.lastKeepaliveSummary && (
                        <span
                          className={
                            status.lastKeepaliveOk === false ? 'text-sc-amber' : 'text-sc-muted'
                          }
                        >
                          {t('studio.muse.keepaliveLast', {
                            time: formatClockHHMM(status.lastKeepaliveAt),
                            summary: status.lastKeepaliveSummary,
                          })}
                        </span>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 3. Multi-Account Pool */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="text-[12px] font-medium text-sc-text">
              {t('studio.muse.accountsTitle')}
            </span>
            <span className="text-[11px] font-mono text-sc-muted tabular-nums">
              {status.accounts.length}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busyKey !== null || status.keepaliveRunning}
              onClick={() => void handleKeepaliveAll()}
              className="flex items-center gap-1.5 h-[28px] px-2.5 rounded-[7px] sc-btn-secondary disabled:opacity-50 text-[11.5px]"
            >
              <RefreshCw
                className={`w-3 h-3 ${busyKey === 'keepalive-all' || status.keepaliveRunning ? 'animate-spin' : ''}`}
              />
              <span>{t('studio.muse.keepaliveAll')}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm(v => !v)}
              className="flex items-center gap-1 h-[28px] px-2.5 rounded-[7px] sc-btn-primary text-[11.5px] font-semibold"
              data-testid="muse-add-account-toggle"
            >
              <Plus className="w-3 h-3" />
              <span>{t('studio.muse.addAccount')}</span>
            </button>
          </div>
        </div>

        {showAddForm && (
          <div className="sc-card p-3.5 space-y-2.5 animate-sc-fade-in">
            <input
              value={newAccLabel}
              onChange={e => setNewAccLabel(e.target.value)}
              placeholder={t('studio.muse.accountLabelPlaceholder')}
              className="w-full h-[30px] px-2.5 text-[11.5px] sc-input"
            />
            <textarea
              value={newAccCookies}
              onChange={e => setNewAccCookies(e.target.value)}
              rows={3}
              placeholder={t('studio.muse.accountCookiePlaceholder')}
              className="w-full px-2.5 py-2 font-mono text-[11px] sc-input resize-y"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setShowAddForm(false)}
                className="h-[28px] px-2.5 rounded-[7px] sc-btn-ghost text-[11.5px]"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={!newAccCookies.trim() || busyKey !== null}
                onClick={() => void handleAddAccount()}
                className="h-[28px] px-3 rounded-[7px] sc-btn-primary disabled:opacity-50 text-[11.5px] font-semibold"
              >
                {t('studio.muse.importAccount')}
              </button>
            </div>
          </div>
        )}

        <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
          {status.accounts.map(acc => {
            const dotClass = !acc.essentialOk
              ? 'bg-sc-faint'
              : acc.ok === true
                ? 'bg-[var(--emerald-solid)]'
                : acc.ok === false
                  ? 'bg-[var(--rose-solid)]'
                  : 'bg-[var(--amber-solid)]';
            const expiryLabel = formatRemainingExpiry(acc.expiresAt, acc.expiresEstimated);

            return (
              <div
                key={acc.id}
                className="px-4 py-3 flex flex-col gap-1.5 hover:bg-sc-card-hover transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={`w-[7px] h-[7px] rounded-full shrink-0 ${dotClass}`} />
                    <span className="text-[12px] font-medium text-sc-text truncate">{acc.label}</span>
                    <span className="px-1.5 py-0.5 rounded-[5px] text-[10px] bg-sc-active text-sc-secondary shrink-0">
                      {acc.source === 'workspace' ? t('studio.muse.badgeWorkspace') : t('studio.muse.badgePool')}
                    </span>
                    {acc.oneTapReady && (
                      <span className="px-1.5 py-0.5 rounded-[5px] text-[10px] bg-sc-emerald-soft text-sc-emerald shrink-0">
                        {t('studio.muse.badgeOneTap')}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {acc.source === 'pool' && (
                      <Switch
                        checked={acc.enabled}
                        onChange={checked => void handleToggleAccount(acc, checked)}
                        tone="emerald"
                      />
                    )}
                    <button
                      type="button"
                      disabled={busyKey !== null || !acc.essentialOk}
                      onClick={() => void handleTestAccount(acc.id)}
                      className="h-[24px] px-2 rounded-[6px] sc-btn-secondary disabled:opacity-40 text-[11px]"
                    >
                      {busyKey === `test:${acc.id}` ? '…' : t('studio.muse.testAccount')}
                    </button>
                    <button
                      type="button"
                      disabled={busyKey !== null || !acc.essentialOk}
                      onClick={() => void handleQueryQuota(acc.id)}
                      className="flex items-center gap-1 h-[24px] px-2 rounded-[6px] sc-btn-ghost disabled:opacity-40 text-[11px]"
                      title={t('studio.muse.queryQuota')}
                    >
                      <Gauge className="w-3 h-3" />
                      <span>{busyKey === `quota:${acc.id}` ? '…' : t('studio.muse.queryQuota')}</span>
                    </button>
                    {acc.source === 'workspace' && acc.essentialOk && (
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void handleCaptureWorkspace()}
                        className="h-[24px] px-2 rounded-[6px] sc-btn-ghost disabled:opacity-40 text-[11px]"
                      >
                        {t('studio.muse.cloneToPool')}
                      </button>
                    )}
                    {acc.source === 'pool' && (
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void handleDeleteAccount(acc.id)}
                        className="p-1 rounded-[6px] text-sc-muted hover:text-sc-rose hover:bg-sc-rose-soft transition-colors"
                        title={t('studio.muse.deleteAccount')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] font-mono text-sc-muted pl-4 tabular-nums">
                  {!acc.essentialOk ? (
                    <span className="font-sans">{t('studio.muse.notSignedIn')}</span>
                  ) : (
                    <>
                      {expiryLabel && <span>TTL {expiryLabel}</span>}
                      <span>Cookies {acc.cookieCount}</span>
                      {acc.useCount > 0 && <span>Calls {acc.useCount}</span>}
                      {acc.quota?.weeklyUsedPct !== undefined && (
                        <span className="text-sc-secondary">
                          Weekly {acc.quota.weeklyUsedPct}%
                          {acc.quota.weeklyReset ? ` (${acc.quota.weeklyReset})` : ''}
                        </span>
                      )}
                    </>
                  )}
                  {acc.note && (
                    <span className="font-sans truncate max-w-[280px] text-sc-secondary">· {acc.note}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 4. Collapsible Advanced Options */}
      <div className="sc-card overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced(v => !v)}
          className="w-full flex items-center justify-between px-4 py-3 text-[12px] font-medium text-sc-secondary hover:text-sc-text hover:bg-sc-card-hover transition-colors"
        >
          <span>{t('studio.muse.advancedToggle')}</span>
          {showAdvanced ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>

        {showAdvanced && (
          <div className="border-t border-sc-border divide-y divide-[var(--border-subtle)]">
            <div className="px-4 py-3.5 flex flex-wrap items-end gap-3">
              <div className="w-36 space-y-1">
                <label className="block text-[11px] text-sc-muted">{t('studio.muse.maxConcurrency')}</label>
                <input
                  type="number"
                  min={1}
                  max={4}
                  value={concurrencyInput}
                  onChange={e => setConcurrencyInput(e.target.value)}
                  className="w-full h-[30px] px-2.5 font-mono text-[11.5px] sc-input"
                />
              </div>
              <div className="w-44 space-y-1">
                <label className="block text-[11px] text-sc-muted">{t('studio.muse.mediaRetentionDays')}</label>
                <input
                  type="number"
                  min={0}
                  max={365}
                  value={retentionInput}
                  onChange={e => setRetentionInput(e.target.value)}
                  className="w-full h-[30px] px-2.5 font-mono text-[11.5px] sc-input"
                />
              </div>
              <button
                type="button"
                onClick={() => void applyAdvancedNumbers()}
                className="h-[30px] px-3 rounded-[8px] sc-btn-secondary text-[11.5px] font-medium"
              >
                {t('studio.settings.apply')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  const res = await api.clearMuseTasks();
                  onStateChange(res.state);
                  setNotice({ ok: true, text: `Cleared ${res.removed} finished task(s).` });
                }}
                className="h-[30px] px-2.5 rounded-[8px] sc-btn-ghost text-[11.5px]"
              >
                {t('studio.muse.clearTasks')}
              </button>
            </div>

            <SwitchRow
              label={t('studio.muse.estimateUsageToggle')}
              description={t('studio.muse.estimateUsageHint')}
              checked={cfg.estimateUsage}
              onChange={async checked =>
                onStateChange(await api.updateMuseGatewayConfig({ estimateUsage: checked }))
              }
              className="px-4 py-3"
            />

            <SwitchRow
              label={t('studio.muse.allowPrivateRefToggle')}
              description={t('studio.muse.allowPrivateRefHint')}
              checked={cfg.allowPrivateRefImages}
              onChange={async checked =>
                onStateChange(await api.updateMuseGatewayConfig({ allowPrivateRefImages: checked }))
              }
              className="px-4 py-3"
            />
          </div>
        )}
      </div>
    </section>
  );
};
