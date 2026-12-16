// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cookie,
  Copy,
  Cpu,
  ExternalLink,
  FileText,
  KeyRound,
  RotateCcw,
  Settings,
  ShieldCheck,
  Sliders,
  Trash2,
  X,
} from 'lucide-react';
import {
  useI18n,
  type LanguagePreference,
  type MacPrivacySettingsPane,
  type ShellStateSnapshot,
} from '@shared';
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
  const [macGuideOpen, setMacGuideOpen] = useState(false);
  const [macGuideBrowser, setMacGuideBrowser] = useState<'chrome' | 'edge'>(
    state.cookieSyncStatus.browser ?? 'chrome',
  );
  const [macGuideFocusStep, setMacGuideFocusStep] = useState<'app-data' | 'keychain' | null>(null);
  const [macBrowserDataDirs, setMacBrowserDataDirs] = useState<Partial<Record<'chrome' | 'edge', string>>>({});
  const [copiedMacPath, setCopiedMacPath] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (initialSection === 'muse') {
      requestAnimationFrame(() => {
        document.getElementById('settings-muse-gateway')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }, [initialSection]);

  const { preferences, runtime } = state.config;
  const { cookieSyncStatus } = state;
  const isMac = state.runtime.hostPlatform === 'darwin';
  const macOsVersion = (state.osVersion || '').trim();
  const macMajorVersion = (() => {
    const match = macOsVersion.match(/^(\d+)/);
    return match ? Number(match[1]) : Number.NaN;
  })();
  const isMac27OrNewer = !Number.isFinite(macMajorVersion) || macMajorVersion >= 27;
  const macGuideBrowserShort = macGuideBrowser === 'chrome' ? 'Chrome' : 'Edge';
  const macGuideBrowserFull = macGuideBrowser === 'chrome' ? 'Google Chrome' : 'Microsoft Edge';
  const macGuideKeychainService =
    macGuideBrowser === 'chrome' ? 'Chrome Safe Storage' : 'Microsoft Edge Safe Storage';
  const macGuideDataPath =
    macBrowserDataDirs[macGuideBrowser] ||
    (macGuideBrowser === 'chrome'
      ? '~/Library/Application Support/Google/Chrome'
      : '~/Library/Application Support/Microsoft Edge');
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
    const browserShort = browser === 'chrome' ? 'Chrome' : 'Edge';
    const browserFull = browser === 'chrome' ? 'Google Chrome' : 'Microsoft Edge';
    const service = browser === 'chrome' ? 'Chrome Safe Storage' : 'Microsoft Edge Safe Storage';
    setMacGuideBrowser(browser);
    setBusyAction(browser);
    setCookieStatus({
      ok: null,
      message: isMac
        ? t('studio.settings.inspectingBrowserProfileMac', { browser: browserShort, service })
        : t('studio.settings.inspectingBrowserProfile', { browser: browserShort }),
    });
    try {
      const res = await api.importBrowserCookies(browser);
      if (res.browserDataDir) {
        setMacBrowserDataDirs(prev => ({ ...prev, [browser]: res.browserDataDir }));
      }
      if (res.ok) {
        setMacGuideFocusStep(null);
        setCookieStatus({ ok: true, message: res.message });
      } else if (isMac && res.errorCode === 'MAC_APP_DATA_DENIED') {
        setMacGuideOpen(true);
        setMacGuideFocusStep('app-data');
        setCookieStatus({
          ok: false,
          message: t('studio.settings.importDeniedAppDataMac', { browser: browserFull }),
        });
      } else if (isMac && res.errorCode === 'MAC_KEYCHAIN_DENIED') {
        setMacGuideOpen(true);
        setMacGuideFocusStep('keychain');
        setCookieStatus({
          ok: false,
          message: t('studio.settings.importDeniedKeychainMac', { service }),
        });
      } else {
        setMacGuideFocusStep(null);
        setCookieStatus({ ok: false, message: res.message });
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

  const handleOpenMacPrivacySettings = async (pane: MacPrivacySettingsPane) => {
    try {
      const res = await api.openMacPrivacySettings(pane);
      if (!res.ok && res.error) {
        setCookieStatus({
          ok: false,
          message: t('studio.settings.macPermOpenFailed', { error: res.error }),
        });
      }
    } catch (err) {
      setCookieStatus({
        ok: false,
        message: t('studio.settings.macPermOpenFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      });
    }
  };

  const handleCopyMacBrowserPath = async () => {
    let copied = false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(macGuideDataPath);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const input = document.createElement('textarea');
        input.value = macGuideDataPath;
        input.style.position = 'fixed';
        input.style.opacity = '0';
        document.body.appendChild(input);
        input.select();
        copied = document.execCommand('copy');
        document.body.removeChild(input);
      } catch {
        copied = false;
      }
    }
    if (copied) {
      setCopiedMacPath(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedMacPath(false);
      }, 2500);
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
          message: t('studio.settings.openExternalLoginDone', { url: res.url || 'AI platform' }),
        });
      } else {
        setCookieStatus({
          ok: false,
          message: res.error || t('studio.settings.openExternalLoginFailed'),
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
                    {busyAction === 'chrome'
                      ? t('studio.settings.importingBrowser', { browser: 'Chrome' })
                      : t('studio.settings.importFromChrome')}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleImportCookies('edge')}
                    data-testid="import-edge-cookies-btn"
                    className="px-3 py-1.5 rounded-[9px] sc-btn-secondary disabled:opacity-50 text-[11.5px]"
                  >
                    {busyAction === 'edge'
                      ? t('studio.settings.importingBrowser', { browser: 'Edge' })
                      : t('studio.settings.importFromEdge')}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleClearAuthCookies()}
                    data-testid="clear-auth-cookies-btn"
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-[9px] sc-btn-ghost disabled:opacity-50 text-[11.5px]"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>
                      {busyAction === 'clear-auth'
                        ? t('studio.settings.clearingAuthCache')
                        : t('studio.settings.clearAuthCache')}
                    </span>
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

                {isMac && (
                  <div
                    className={`rounded-[9px] border overflow-hidden ${
                      macGuideFocusStep
                        ? 'border-sc-amber-border bg-sc-amber-soft'
                        : 'border-sc-border sc-inset'
                    }`}
                    data-testid="mac-permission-guide"
                  >
                    <button
                      type="button"
                      onClick={() => setMacGuideOpen(open => !open)}
                      data-testid="mac-permission-guide-toggle"
                      className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-card-hover)] transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <ShieldCheck
                          className={`w-3.5 h-3.5 shrink-0 ${
                            macGuideFocusStep ? 'text-sc-amber' : 'text-sc-accent-text'
                          }`}
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[11.5px] font-medium text-sc-text">
                              {t('studio.settings.macPermGuideTitle')}
                            </span>
                            {macOsVersion && (
                              <span className="px-1.5 py-0.5 rounded text-[9.5px] font-mono bg-sc-accent-soft border border-sc-accent-border text-sc-accent-text leading-none">
                                macOS {macOsVersion}
                              </span>
                            )}
                          </div>
                          <span className="block text-[10.5px] text-sc-muted truncate">
                            {t('studio.settings.macPermGuideSubtitle', { browser: macGuideBrowserShort })}
                          </span>
                        </div>
                      </div>
                      {macGuideOpen ? (
                        <ChevronDown className="w-3.5 h-3.5 text-sc-muted shrink-0" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-sc-muted shrink-0" />
                      )}
                    </button>

                    {macGuideOpen && (
                      <div className="px-3 pb-3 pt-1.5 space-y-2.5 border-t border-[var(--border-subtle)] text-[11px] leading-relaxed">
                        {/* Step 1: App Data / Protected Folders / Full Disk Access */}
                        <div
                          className={`p-2.5 rounded-[8px] border space-y-1.5 ${
                            macGuideFocusStep === 'app-data'
                              ? 'bg-sc-amber-soft border-sc-amber-border'
                              : 'bg-[var(--bg-surface)] border-[var(--border-subtle)]'
                          }`}
                        >
                          <div className="font-medium text-sc-text">
                            {t('studio.settings.macPermGuideStep1Title', { browser: macGuideBrowserFull })}
                          </div>
                          <ul className="space-y-1 text-sc-secondary list-disc pl-4">
                            <li>
                              {t('studio.settings.macPermGuideStep1Prompt', { browser: macGuideBrowserFull })}
                            </li>
                            <li>
                              {t('studio.settings.macPermGuideStep1Files', { browser: macGuideBrowserFull })}
                            </li>
                            <li>
                              {isMac27OrNewer
                                ? t('studio.settings.macPermGuideStep1Fda27', { browser: macGuideBrowserShort })
                                : t('studio.settings.macPermGuideStep1FdaLegacy')}
                            </li>
                          </ul>
                          <div className="pt-1 flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleOpenMacPrivacySettings('files-and-folders')}
                              data-testid="open-mac-files-settings-btn"
                              className="flex items-center gap-1 px-2.5 py-1 rounded-[7px] sc-btn-secondary text-[10.5px] font-medium"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>{t('studio.settings.macPermOpenFilesBtn')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleOpenMacPrivacySettings('full-disk-access')}
                              data-testid="open-mac-fda-settings-btn"
                              className="flex items-center gap-1 px-2.5 py-1 rounded-[7px] sc-btn-secondary text-[10.5px]"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>{t('studio.settings.macPermOpenFdaBtn')}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleCopyMacBrowserPath()}
                              data-testid="copy-mac-browser-path-btn"
                              className="flex items-center gap-1 px-2.5 py-1 rounded-[7px] sc-btn-secondary text-[10.5px]"
                            >
                              {copiedMacPath ? (
                                <Check className="w-3 h-3 text-sc-emerald" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              <span>
                                {copiedMacPath
                                  ? t('studio.settings.macPermCopiedPath')
                                  : t('studio.settings.macPermCopyPathBtn', { browser: macGuideBrowserShort })}
                              </span>
                            </button>
                          </div>
                          <div className="px-2 py-1 rounded bg-[var(--bg-inset)] border border-[var(--border-subtle)] font-mono text-[10px] text-sc-muted select-all truncate">
                            {macGuideDataPath}
                          </div>
                        </div>

                        {/* Step 2: Keychain Safe Storage */}
                        <div
                          className={`p-2.5 rounded-[8px] border space-y-1 ${
                            macGuideFocusStep === 'keychain'
                              ? 'bg-sc-amber-soft border-sc-amber-border'
                              : 'bg-[var(--bg-surface)] border-[var(--border-subtle)]'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 font-medium text-sc-text">
                            <KeyRound className="w-3 h-3 text-sc-amber shrink-0" />
                            <span>
                              {t('studio.settings.macPermGuideStep2Title', {
                                service: macGuideKeychainService,
                              })}
                            </span>
                          </div>
                          <p className="text-sc-secondary">
                            {t('studio.settings.macPermGuideStep2Desc', {
                              service: macGuideKeychainService,
                            })}
                          </p>
                        </div>
                      </div>
                    )}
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
