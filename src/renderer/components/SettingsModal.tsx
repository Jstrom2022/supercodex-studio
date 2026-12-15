// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useState } from 'react';
import { Cookie, Cpu, ExternalLink, FileText, RotateCcw, Settings, Sliders, Trash2, X } from 'lucide-react';
import { useI18n, type LanguagePreference, type ShellStateSnapshot } from '@shared';
import { getShellApi } from '../shell-api';
import { MuseGatewaySettingsSection } from './MuseGatewaySettingsSection';
import { SectionHeader, SegmentedControl, SwitchRow } from './ui';

interface SettingsModalProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
  onClose: () => void;
  initialSection?: 'muse';
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  state,
  onStateChange,
  onClose,
  initialSection,
}) => {
  const { t } = useI18n();
  const api = getShellApi();

  const [cookieStatus, setCookieStatus] = useState<{ ok: boolean | null; message: string } | null>(null);
  const [cacheStatus, setCacheStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [busyAction, setBusyAction] = useState<
    'chrome' | 'edge' | 'clear-auth' | 'clear-cache' | 'open-external' | null
  >(null);
  const [legalTitle, setLegalTitle] = useState<string | null>(null);
  const [legalContent, setLegalContent] = useState<string | null>(null);
  const [customBinDir, setCustomBinDir] = useState(state.config.runtime.customBinDir);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (initialSection === 'muse') {
      requestAnimationFrame(() => {
        document.getElementById('settings-muse-gateway')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }, [initialSection]);

  const { preferences, runtime } = state.config;
  const { cookieSyncStatus } = state;
  const activeTab = state.tabs.find(tab => tab.id === state.activeTabId) ?? state.tabs[0];
  const hasBlockedLogin = Boolean(activeTab?.loginBlocked);

  const cookieSyncSummary = (() => {
    if (!preferences.cookieSyncEnabled) return null;
    const browserLabel = cookieSyncStatus.browser === 'edge' ? 'Edge' : 'Chrome';
    const sourceLabel = cookieSyncStatus.profileName
      ? `${browserLabel} (${cookieSyncStatus.profileName})`
      : browserLabel;

    if (!cookieSyncStatus.browser || cookieSyncStatus.lastResult === 'needs-reauth') {
      return {
        tone: 'warn' as const,
        text: t('studio.settings.cookieSyncStatusNeedsReauth'),
      };
    }
    if (cookieSyncStatus.lastResult === 'account-mismatch') {
      return {
        tone: 'warn' as const,
        text: t('studio.settings.cookieSyncStatusMismatch', { source: sourceLabel }),
      };
    }
    if (cookieSyncStatus.lastResult === 'error') {
      return {
        tone: 'warn' as const,
        text: t('studio.settings.cookieSyncStatusError', {
          source: sourceLabel,
          error: cookieSyncStatus.lastError || '',
        }),
      };
    }
    if (
      (cookieSyncStatus.lastResult === 'synced' || cookieSyncStatus.lastResult === 'unchanged') &&
      cookieSyncStatus.lastSyncedAt
    ) {
      const timeLabel = new Date(cookieSyncStatus.lastSyncedAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
      return {
        tone: 'ok' as const,
        text: t('studio.settings.cookieSyncStatusSynced', {
          source: sourceLabel,
          time: timeLabel,
          count: cookieSyncStatus.lastUpdatedCount,
        }),
      };
    }
    return {
      tone: 'idle' as const,
      text: t('studio.settings.cookieSyncStatusIdle', { source: sourceLabel }),
    };
  })();

  const handleImportCookies = async (browser: 'chrome' | 'edge') => {
    if (busyAction) return;
    setBusyAction(browser);
    setCookieStatus({
      ok: null,
      message: `Inspecting local ${browser === 'chrome' ? 'Chrome' : 'Edge'} profile... If macOS prompts for Keychain access, click Allow.`,
    });
    try {
      const res = await api.importBrowserCookies(browser);
      setCookieStatus({ ok: res.ok, message: res.message });
    } catch (err) {
      setCookieStatus({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenExternalLogin = async () => {
    if (busyAction) return;
    setBusyAction('open-external');
    try {
      const res = await api.openExternalLogin();
      if (res.ok) {
        setCookieStatus({
          ok: true,
          message: `Opened ${res.url || 'AI platform'} in your system browser. After completing Google sign-in there, click Import from Chrome or Edge below.`,
        });
      } else {
        setCookieStatus({
          ok: false,
          message: res.error || 'Failed to open system browser.',
        });
      }
    } catch (err) {
      setCookieStatus({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearAuthCookies = async () => {
    if (busyAction) return;
    setBusyAction('clear-auth');
    try {
      const res = await api.clearAuthCookies();
      setCookieStatus({ ok: res.ok, message: res.message });
    } catch (err) {
      setCookieStatus({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearWebCache = async () => {
    if (busyAction) return;
    setBusyAction('clear-cache');
    try {
      const res = await api.clearWebCache();
      const sizeLabel =
        res.clearedBytes >= 1024 * 1024
          ? `${(res.clearedBytes / (1024 * 1024)).toFixed(1)} MB`
          : res.clearedBytes >= 1024
            ? `${(res.clearedBytes / 1024).toFixed(1)} KB`
            : `${Math.max(0, Math.round(res.clearedBytes))} B`;
      setCacheStatus({
        ok: res.ok,
        message: res.ok ? t('studio.settings.clearWebCacheDone', { size: sizeLabel }) : res.message,
      });
    } catch (err) {
      setCacheStatus({
        ok: false,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenLegalDoc = async (doc: 'LICENSE' | 'LICENSE-UPSTREAM-MIT' | 'THIRD_PARTY_NOTICES.txt') => {
    setLegalTitle(doc);
    setLegalContent(t('options.aboutLoading'));
    const text = await api.readLegalDoc(doc);
    setLegalContent(text);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-backdrop)] backdrop-blur-md p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl sc-modal overflow-hidden flex flex-col max-h-[86vh]"
        data-testid="settings-modal"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-sc-border shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-sc-accent-soft border border-sc-accent-border flex items-center justify-center text-sc-accent-text">
              <Settings className="w-3.5 h-3.5" />
            </div>
            <div>
              <h2 className="text-[13.5px] font-semibold text-sc-text leading-tight">
                {t('studio.topbar.settings')}
              </h2>
              <p className="text-[10.5px] text-sc-muted font-mono">SuperCodex Studio v{state.appVersion}</p>
            </div>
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

        {/* Body */}
        <div className="p-5 space-y-6 overflow-y-auto text-xs text-sc-text">
          {/* 1. Appearance & General */}
          <section className="space-y-3">
            <SectionHeader
              title={t('studio.settings.appearance')}
              icon={<Sliders className="w-3.5 h-3.5" />}
            />

            <div className="sc-card p-3.5 space-y-3.5">
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-sc-secondary">
                  {t('studio.settings.theme')}
                </span>
                <SegmentedControl
                  value={preferences.theme}
                  onChange={async theme =>
                    onStateChange(await api.updatePreferences({ theme }))
                  }
                  options={[
                    { value: 'dark', label: t('studio.settings.themeDark') },
                    { value: 'light', label: t('studio.settings.themeLight') },
                    { value: 'system', label: t('studio.settings.themeSystem') },
                  ]}
                />
              </div>

              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-sc-secondary">
                  {t('studio.settings.language')}
                </span>
                <SegmentedControl
                  value={preferences.language}
                  onChange={async language =>
                    onStateChange(
                      await api.updatePreferences({ language: language as LanguagePreference }),
                    )
                  }
                  options={[
                    { value: 'auto', label: t('language.auto') },
                    { value: 'zh-CN', label: t('language.zhCN') },
                    { value: 'en', label: t('language.en') },
                  ]}
                />
              </div>
            </div>

            <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
              <SwitchRow
                label={t('studio.settings.closeToTray')}
                checked={preferences.closeToTray}
                onChange={async checked =>
                  onStateChange(await api.updatePreferences({ closeToTray: checked }))
                }
              />
              <SwitchRow
                label={t('studio.settings.autoLaunch')}
                checked={preferences.autoLaunch}
                onChange={async checked =>
                  onStateChange(await api.updatePreferences({ autoLaunch: checked }))
                }
              />
            </div>
          </section>

          {/* 2. Runtime & Binaries */}
          <section className="space-y-2.5">
            <SectionHeader
              title={t('studio.settings.runtimeTitle')}
              icon={<Cpu className="w-3.5 h-3.5" />}
            />

            <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
              <SwitchRow
                label={t('studio.settings.preferBundledRtk')}
                checked={runtime.preferBundledRtk}
                tone="emerald"
                onChange={async checked =>
                  onStateChange(await api.updateRuntimeConfig({ preferBundledRtk: checked }))
                }
              />

              <div className="p-3 space-y-2">
                <span className="block text-[11px] text-sc-secondary">
                  {t('studio.settings.customBinDir')}
                </span>
                <div className="flex gap-2">
                  <input
                    value={customBinDir}
                    onChange={e => setCustomBinDir(e.target.value)}
                    placeholder={t('studio.settings.customBinPlaceholder')}
                    className="flex-1 px-2.5 py-1.5 font-mono text-[11px] sc-input"
                  />
                  <button
                    type="button"
                    onClick={async () =>
                      onStateChange(await api.updateRuntimeConfig({ customBinDir: customBinDir.trim() }))
                    }
                    className="px-3.5 py-1.5 rounded-[8px] sc-btn-secondary text-[11.5px] font-medium shrink-0"
                  >
                    {t('studio.settings.apply')}
                  </button>
                </div>
              </div>

              <div className="p-3 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="space-y-0.5 min-w-0">
                    <span className="block text-[11.5px] font-medium text-sc-text">
                      {t('studio.settings.webCacheLabel')}
                    </span>
                    <span className="block text-[11px] text-sc-muted leading-snug">
                      {t('studio.settings.webCacheHint')}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleClearWebCache()}
                    data-testid="clear-web-cache-btn"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] sc-btn-secondary disabled:opacity-50 text-[11.5px] font-medium shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>
                      {busyAction === 'clear-cache'
                        ? t('studio.settings.clearingWebCache')
                        : t('studio.settings.clearWebCache')}
                    </span>
                  </button>
                </div>
                {cacheStatus && (
                  <div
                    className={`p-2 rounded-[8px] border text-[11px] leading-snug ${
                      cacheStatus.ok
                        ? 'bg-sc-emerald-soft border-sc-emerald-border text-sc-emerald'
                        : 'bg-sc-amber-soft border-sc-amber-border text-sc-amber'
                    }`}
                  >
                    {cacheStatus.message}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* 3. AI Login Session Helper */}
          <section className="space-y-2.5" data-testid="login-session-helper">
            <SectionHeader
              title={t('studio.settings.loginHelperTitle')}
              icon={<Cookie className="w-3.5 h-3.5 text-sc-amber" />}
            />

            <div
              className={`sc-card overflow-hidden divide-y divide-[var(--border-subtle)] ${
                hasBlockedLogin ? 'border-sc-amber-border bg-sc-amber-soft' : ''
              }`}
            >
              <div className="p-3.5 space-y-3">
                <p className="text-sc-secondary text-[11.5px] leading-relaxed">
                  {t('studio.settings.loginHelperDesc')}
                </p>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleOpenExternalLogin()}
                    data-testid="open-external-login-btn"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-[9px] sc-btn-primary disabled:opacity-50 text-[11.5px] font-medium"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>{t('studio.settings.openSystemBrowser')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleImportCookies('chrome')}
                    data-testid="import-chrome-cookies-btn"
                    className="px-3 py-1.5 rounded-[9px] sc-btn-secondary disabled:opacity-50 text-[11.5px]"
                  >
                    {busyAction === 'chrome' ? 'Importing Chrome…' : t('studio.settings.importFromChrome')}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleImportCookies('edge')}
                    data-testid="import-edge-cookies-btn"
                    className="px-3 py-1.5 rounded-[9px] sc-btn-secondary disabled:opacity-50 text-[11.5px]"
                  >
                    {busyAction === 'edge' ? 'Importing Edge…' : t('studio.settings.importFromEdge')}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleClearAuthCookies()}
                    data-testid="clear-auth-cookies-btn"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-[9px] sc-btn-ghost disabled:opacity-50 text-[11.5px]"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{busyAction === 'clear-auth' ? 'Clearing…' : t('studio.settings.clearAuthCache')}</span>
                  </button>
                </div>

                {cookieStatus && (
                  <div
                    className={`p-2.5 rounded-[9px] border text-[11px] leading-relaxed ${
                      cookieStatus.ok === true
                        ? 'bg-sc-emerald-soft border-sc-emerald-border text-sc-emerald'
                        : cookieStatus.ok === false
                          ? 'bg-sc-amber-soft border-sc-amber-border text-sc-amber'
                          : 'bg-sc-accent-soft border-sc-accent-border text-sc-accent-text'
                    }`}
                  >
                    {cookieStatus.message}
                  </div>
                )}
              </div>

              <div data-testid="cookie-sync-toggle">
                <SwitchRow
                  label={t('studio.settings.cookieSyncToggle')}
                  description={t('studio.settings.cookieSyncHint')}
                  checked={preferences.cookieSyncEnabled}
                  tone="emerald"
                  onChange={async checked =>
                    onStateChange(await api.updatePreferences({ cookieSyncEnabled: checked }))
                  }
                />
                {cookieSyncSummary && (
                  <div
                    data-testid="cookie-sync-status"
                    className="px-3 pb-2.5 -mt-0.5 flex items-center gap-1.5 text-[11px] leading-snug"
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        cookieSyncSummary.tone === 'ok'
                          ? 'bg-[var(--emerald-solid)]'
                          : cookieSyncSummary.tone === 'warn'
                            ? 'bg-[var(--amber-solid)]'
                            : 'bg-sc-faint'
                      }`}
                    />
                    <span
                      className={
                        cookieSyncSummary.tone === 'warn' ? 'text-sc-amber' : 'text-sc-muted'
                      }
                    >
                      {cookieSyncSummary.text}
                    </span>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* 4. Muse API Gateway */}
          <MuseGatewaySettingsSection
            state={state}
            onStateChange={onStateChange}
            onCloseSettings={onClose}
          />

          {/* 5. About & Open-Source Compliance */}
          <section className="space-y-2.5">
            <SectionHeader
              title={t('options.aboutTitle')}
              icon={<FileText className="w-3.5 h-3.5" />}
            />

            <div className="sc-card p-3.5 space-y-3">
              <p className="text-sc-secondary text-[11.5px] leading-relaxed">
                {t('options.aboutNote', { version: state.appVersion })}
              </p>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleOpenLegalDoc('LICENSE')}
                  className="px-2.5 py-1 rounded-[8px] sc-btn-secondary text-[11px]"
                >
                  {t('options.viewGplLicense')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenLegalDoc('LICENSE-UPSTREAM-MIT')}
                  className="px-2.5 py-1 rounded-[8px] sc-btn-secondary text-[11px]"
                >
                  {t('options.viewUpstreamLicense')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenLegalDoc('THIRD_PARTY_NOTICES.txt')}
                  className="px-2.5 py-1 rounded-[8px] sc-btn-secondary text-[11px]"
                >
                  {t('options.viewThirdPartyNotices')}
                </button>
              </div>

              {legalTitle && legalContent !== null && (
                <div className="space-y-1.5 pt-2 border-t border-sc-border">
                  <div className="flex items-center justify-between text-[11px] text-sc-muted">
                    <span className="font-mono">{legalTitle}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setLegalTitle(null);
                        setLegalContent(null);
                      }}
                      className="text-sc-secondary hover:text-sc-text"
                    >
                      {t('common.close')}
                    </button>
                  </div>
                  <pre className="p-3 sc-inset text-[10px] font-mono text-sc-secondary max-h-48 overflow-auto whitespace-pre-wrap select-text leading-relaxed">
                    {legalContent}
                  </pre>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
