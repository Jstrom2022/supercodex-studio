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
  ShieldCheck,
  Sliders,
  Sparkles,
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
import { BrandMark } from './BrandMark';
import { MuseGatewaySettingsSection } from './MuseGatewaySettingsSection';
import { ModalShell, SegmentedControl, SwitchRow } from './ui';

export type SettingsNavId = 'appearance' | 'runtime' | 'login' | 'muse' | 'about';

interface SettingsModalProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
  onClose: () => void;
  initialSection?: SettingsNavId;
}

const ThemePreviewThumbnail: React.FC<{ variant: 'dark' | 'light' | 'system' }> = ({ variant }) => {
  if (variant === 'system') {
    return (
      <div className="w-full h-[54px] rounded-[7px] overflow-hidden border border-sc-border flex">
        <div className="w-1/2 h-full bg-[#111216] p-1.5 flex flex-col gap-1">
          <div className="flex items-center gap-0.5">
            <span className="w-1.5 h-1.5 rounded-full bg-white/25" />
            <span className="w-1.5 h-1.5 rounded-full bg-white/15" />
          </div>
          <div className="flex-1 rounded-[3px] bg-[#0b0c0e] border border-white/10" />
        </div>
        <div className="w-1/2 h-full bg-[#f8f9fb] p-1.5 flex flex-col gap-1 border-l border-sc-border">
          <div className="flex items-center justify-end gap-0.5">
            <span className="w-3 h-1.5 rounded-full bg-slate-900/15" />
          </div>
          <div className="flex-1 rounded-[3px] bg-white border border-slate-900/10" />
        </div>
      </div>
    );
  }

  const dark = variant === 'dark';
  return (
    <div
      className={`w-full h-[54px] rounded-[7px] overflow-hidden border p-1.5 flex flex-col gap-1 ${
        dark ? 'bg-[#111216] border-white/10' : 'bg-[#f8f9fb] border-slate-900/10'
      }`}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1">
          <span className={`w-1.5 h-1.5 rounded-full ${dark ? 'bg-white/25' : 'bg-slate-900/20'}`} />
          <span className={`w-1.5 h-1.5 rounded-full ${dark ? 'bg-white/15' : 'bg-slate-900/15'}`} />
          <span className={`w-6 h-1.5 rounded-full ml-1 ${dark ? 'bg-white/20' : 'bg-slate-900/15'}`} />
        </div>
        <span className={`w-4 h-1.5 rounded-full ${dark ? 'bg-[#6e8efb]/60' : 'bg-[#3b66f5]/50'}`} />
      </div>
      <div className="flex-1 flex gap-1">
        <div
          className={`flex-1 rounded-[3px] border ${
            dark ? 'bg-[#0b0c0e] border-white/10' : 'bg-white border-slate-900/10'
          }`}
        />
        <div
          className={`w-1/3 rounded-[3px] border p-1 space-y-1 ${
            dark ? 'bg-[#171920] border-white/10' : 'bg-[#f2f3f6] border-slate-900/10'
          }`}
        >
          <div className={`h-1 w-3/4 rounded-full ${dark ? 'bg-white/25' : 'bg-slate-900/20'}`} />
          <div className={`h-1 w-1/2 rounded-full ${dark ? 'bg-white/15' : 'bg-slate-900/15'}`} />
        </div>
      </div>
    </div>
  );
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  state,
  onStateChange,
  onClose,
  initialSection,
}) => {
  const { t } = useI18n();
  const api = getShellApi();

  const activeTab = state.tabs.find(tab => tab.id === state.activeTabId) ?? state.tabs[0];
  const hasBlockedLogin = Boolean(activeTab?.loginBlocked);

  const [activeNav, setActiveNav] = useState<SettingsNavId>(
    initialSection ?? (hasBlockedLogin ? 'login' : 'appearance'),
  );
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
    if (initialSection) {
      setActiveNav(initialSection);
    }
  }, [initialSection]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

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

  const navItems: Array<{
    id: SettingsNavId;
    label: string;
    icon: React.ReactNode;
    dot?: 'emerald' | 'amber';
  }> = [
    {
      id: 'appearance',
      label: t('studio.settings.navAppearance'),
      icon: <Sliders className="w-3.5 h-3.5" />,
    },
    {
      id: 'runtime',
      label: t('studio.settings.navRuntime'),
      icon: <Cpu className="w-3.5 h-3.5" />,
    },
    {
      id: 'login',
      label: t('studio.settings.navLogin'),
      icon: <Cookie className="w-3.5 h-3.5" />,
      dot: hasBlockedLogin ? 'amber' : undefined,
    },
    {
      id: 'muse',
      label: t('studio.settings.navMuse'),
      icon: <Sparkles className="w-3.5 h-3.5" />,
      dot: state.museGateway.running ? 'emerald' : undefined,
    },
    {
      id: 'about',
      label: t('studio.settings.navAbout'),
      icon: <FileText className="w-3.5 h-3.5" />,
    },
  ];

  const activeNavTitle = navItems.find(item => item.id === activeNav)?.label ?? t('studio.topbar.settings');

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
    if (cookieSyncStatus.lastResult === 'signed-out') {
      return {
        tone: 'warn' as const,
        text: t('studio.settings.cookieSyncStatusSignedOut', { source: sourceLabel }),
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
    <ModalShell
      onClose={onClose}
      maxWidthClass="max-w-[840px]"
      className="h-[640px] max-h-[86vh] flex"
      testId="settings-modal"
    >
      {/* Left Master Navigation Sidebar */}
      <aside className="w-[196px] shrink-0 bg-sc-surface border-r border-sc-border flex flex-col justify-between p-3 select-none">
        <div className="space-y-4">
          {/* Compact header */}
          <div className="flex items-center gap-2.5 px-2 pt-1">
            <BrandMark className="w-6 h-6 rounded-[6px] shrink-0" />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-sc-text leading-tight truncate">
                {t('studio.topbar.settings')}
              </div>
              <div className="text-[10.5px] font-mono text-sc-muted leading-tight mt-0.5">
                v{state.appVersion}
              </div>
            </div>
          </div>

          {/* Nav items */}
          <nav className="space-y-0.5">
            {navItems.map(item => {
              const selected = item.id === activeNav;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveNav(item.id)}
                  data-testid={`settings-nav-${item.id}`}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] text-[12px] transition-colors ${
                    selected
                      ? 'bg-sc-active text-sc-text font-medium'
                      : 'text-sc-secondary hover:bg-sc-card-hover hover:text-sc-text'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span className={selected ? 'text-sc-text' : 'text-sc-muted'}>{item.icon}</span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.dot && (
                    <span
                      className={`w-[6px] h-[6px] rounded-full shrink-0 ${
                        item.dot === 'emerald'
                          ? 'bg-[var(--emerald-solid)]'
                          : 'bg-[var(--amber-solid)]'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="px-2 pb-1 text-[10.5px] text-sc-faint font-mono">
          SuperCodex Studio
        </div>
      </aside>

      {/* Right Detail Content Pane */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Pane Header */}
        <div className="h-[52px] flex items-center justify-between px-6 border-b border-sc-border shrink-0">
          <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-sc-text">
            {activeNavTitle}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 flex items-center justify-center rounded-[7px] sc-btn-ghost"
            aria-label={t('common.close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Pane Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 text-[12px] text-sc-text">
          {/* TAB 1: Appearance & General */}
          {activeNav === 'appearance' && (
            <div className="space-y-6">
              {/* Visual Theme Selector Cards */}
              <section className="space-y-2.5">
                <div className="text-[12px] font-medium text-sc-text">
                  {t('studio.settings.theme')}
                </div>
                <div className="grid grid-cols-3 gap-2.5">
                  {(
                    [
                      {
                        value: 'dark' as const,
                        label: t('studio.settings.themeDark'),
                        desc: t('studio.settings.themeDarkDesc'),
                      },
                      {
                        value: 'light' as const,
                        label: t('studio.settings.themeLight'),
                        desc: t('studio.settings.themeLightDesc'),
                      },
                      {
                        value: 'system' as const,
                        label: t('studio.settings.themeSystem'),
                        desc: t('studio.settings.themeSystemDesc'),
                      },
                    ] as const
                  ).map(option => {
                    const selected = preferences.theme === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={async () =>
                          onStateChange(await api.updatePreferences({ theme: option.value }))
                        }
                        className={`p-2.5 rounded-[10px] border text-left space-y-2 transition-all ${
                          selected
                            ? 'bg-sc-active/60 border-[var(--accent)] ring-1 ring-[var(--accent-ring)]'
                            : 'sc-card hover:bg-sc-card-hover hover:border-sc-border-default'
                        }`}
                      >
                        <ThemePreviewThumbnail variant={option.value} />
                        <div className="flex items-center justify-between gap-1 px-0.5">
                          <div className="min-w-0">
                            <div className="text-[12px] font-medium text-sc-text truncate">
                              {option.label}
                            </div>
                            <div className="text-[10.5px] text-sc-muted truncate">{option.desc}</div>
                          </div>
                          {selected && (
                            <span className="w-4 h-4 rounded-full bg-[var(--accent)] text-white flex items-center justify-center shrink-0">
                              <Check className="w-2.5 h-2.5" />
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Language Row (appropriately sized control, never stretched 600px) */}
              <section className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
                <div className="flex items-center justify-between gap-4 px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-[12px] font-medium text-sc-text">
                      {t('studio.settings.language')}
                    </div>
                    <div className="text-[11px] text-sc-muted mt-0.5">{t('language.hint')}</div>
                  </div>
                  <div className="w-[240px] shrink-0">
                    <SegmentedControl
                      size="xs"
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

                <SwitchRow
                  label={t('studio.settings.closeToTray')}
                  checked={preferences.closeToTray}
                  onChange={async checked =>
                    onStateChange(await api.updatePreferences({ closeToTray: checked }))
                  }
                  className="px-4 py-3"
                />
                <SwitchRow
                  label={t('studio.settings.autoLaunch')}
                  checked={preferences.autoLaunch}
                  onChange={async checked =>
                    onStateChange(await api.updatePreferences({ autoLaunch: checked }))
                  }
                  className="px-4 py-3"
                />
              </section>
            </div>
          )}

          {/* TAB 2: Runtime & Cache */}
          {activeNav === 'runtime' && (
            <div className="space-y-5">
              <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
                <SwitchRow
                  label={t('studio.settings.preferBundledRtk')}
                  checked={runtime.preferBundledRtk}
                  tone="emerald"
                  onChange={async checked =>
                    onStateChange(await api.updateRuntimeConfig({ preferBundledRtk: checked }))
                  }
                  className="px-4 py-3"
                />

                <div className="px-4 py-3.5 space-y-2">
                  <span className="block text-[12px] font-medium text-sc-text">
                    {t('studio.settings.customBinDir')}
                  </span>
                  <div className="flex gap-2">
                    <input
                      value={customBinDir}
                      onChange={e => setCustomBinDir(e.target.value)}
                      placeholder={t('studio.settings.customBinPlaceholder')}
                      className="flex-1 h-[32px] px-3 font-mono text-[11.5px] sc-input"
                    />
                    <button
                      type="button"
                      onClick={async () =>
                        onStateChange(await api.updateRuntimeConfig({ customBinDir: customBinDir.trim() }))
                      }
                      className="h-[32px] px-3.5 rounded-[8px] sc-btn-secondary text-[12px] font-medium shrink-0"
                    >
                      {t('studio.settings.apply')}
                    </button>
                  </div>
                </div>

                <div className="px-4 py-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-4">
                    <div className="space-y-0.5 min-w-0">
                      <span className="block text-[12px] font-medium text-sc-text">
                        {t('studio.settings.webCacheLabel')}
                      </span>
                      <span className="block text-[11px] text-sc-secondary/80 leading-relaxed">
                        {t('studio.settings.webCacheHint')}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void handleClearWebCache()}
                      data-testid="clear-web-cache-btn"
                      className="flex items-center gap-1.5 h-[32px] px-3 rounded-[8px] sc-btn-secondary disabled:opacity-50 text-[12px] font-medium shrink-0"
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
                      className={`px-3 py-2 rounded-[8px] border text-[11px] leading-snug ${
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
            </div>
          )}

          {/* TAB 3: AI Login Session Helper */}
          {activeNav === 'login' && (
            <div className="space-y-5" data-testid="login-session-helper">
              <p className="text-sc-secondary text-[12px] leading-relaxed">
                {t('studio.settings.loginHelperDesc')}
              </p>

              {/* Action bar */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleOpenExternalLogin()}
                  data-testid="open-external-login-btn"
                  className="flex items-center gap-1.5 h-[32px] px-3.5 rounded-[8px] sc-btn-primary disabled:opacity-50 text-[12px] font-semibold"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{t('studio.settings.openSystemBrowser')}</span>
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => void handleImportCookies('chrome')}
                  data-testid="import-chrome-cookies-btn"
                  className="h-[32px] px-3 rounded-[8px] sc-btn-secondary disabled:opacity-50 text-[12px]"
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
                  className="h-[32px] px-3 rounded-[8px] sc-btn-secondary disabled:opacity-50 text-[12px]"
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
                  className="flex items-center gap-1.5 h-[32px] px-3 rounded-[8px] sc-btn-ghost disabled:opacity-50 text-[12px]"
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
                  className={`px-3.5 py-2.5 rounded-[9px] border text-[11.5px] leading-relaxed animate-sc-fade-in ${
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

              {/* Auto-keep Google session alive */}
              <div className="sc-card overflow-hidden" data-testid="cookie-sync-toggle">
                <SwitchRow
                  label={t('studio.settings.cookieSyncToggle')}
                  description={t('studio.settings.cookieSyncHint')}
                  checked={preferences.cookieSyncEnabled}
                  tone="emerald"
                  onChange={async checked =>
                    onStateChange(await api.updatePreferences({ cookieSyncEnabled: checked }))
                  }
                  className="px-4 py-3"
                />
                {cookieSyncSummary && (
                  <div
                    data-testid="cookie-sync-status"
                    className="px-4 py-2 border-t border-sc-border bg-sc-inset flex items-center gap-2 text-[11px] leading-snug"
                  >
                    <span
                      className={`w-[6px] h-[6px] rounded-full shrink-0 ${
                        cookieSyncSummary.tone === 'ok'
                          ? 'bg-[var(--emerald-solid)]'
                          : cookieSyncSummary.tone === 'warn'
                            ? 'bg-[var(--amber-solid)]'
                            : 'bg-sc-faint'
                      }`}
                    />
                    <span
                      className={
                        cookieSyncSummary.tone === 'warn' ? 'text-sc-amber' : 'text-sc-secondary'
                      }
                    >
                      {cookieSyncSummary.text}
                    </span>
                  </div>
                )}
              </div>

              {/* Clean, flat macOS Permission Guide (no 5-level nested boxes) */}
              {isMac && (
                <div
                  className={`sc-card overflow-hidden ${
                    macGuideFocusStep ? 'border-sc-amber-border' : ''
                  }`}
                  data-testid="mac-permission-guide"
                >
                  <button
                    type="button"
                    onClick={() => setMacGuideOpen(open => !open)}
                    data-testid="mac-permission-guide-toggle"
                    className="w-full px-4 py-3 flex items-center justify-between gap-2 text-left hover:bg-sc-card-hover transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <ShieldCheck
                        className={`w-4 h-4 shrink-0 ${
                          macGuideFocusStep ? 'text-sc-amber' : 'text-sc-muted'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[12px] font-medium text-sc-text">
                            {t('studio.settings.macPermGuideTitle')}
                          </span>
                          {macOsVersion && (
                            <span className="px-1.5 py-0.5 rounded-[5px] text-[10px] font-mono bg-sc-active text-sc-secondary leading-none">
                              macOS {macOsVersion}
                            </span>
                          )}
                        </div>
                        <span className="block text-[11px] text-sc-muted mt-0.5 truncate">
                          {t('studio.settings.macPermGuideSubtitle', { browser: macGuideBrowserShort })}
                        </span>
                      </div>
                    </div>
                    {macGuideOpen ? (
                      <ChevronDown className="w-4 h-4 text-sc-muted shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-sc-muted shrink-0" />
                    )}
                  </button>

                  {macGuideOpen && (
                    <div className="border-t border-sc-border divide-y divide-[var(--border-subtle)] text-[11.5px] leading-relaxed">
                      {/* Step 1 */}
                      <div
                        className={`px-4 py-3.5 space-y-2.5 ${
                          macGuideFocusStep === 'app-data' ? 'bg-sc-amber-soft/50' : ''
                        }`}
                      >
                        <div className="font-medium text-sc-text">
                          {t('studio.settings.macPermGuideStep1Title', { browser: macGuideBrowserFull })}
                        </div>
                        <ul className="space-y-1.5 text-sc-secondary list-disc pl-4">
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
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          <button
                            type="button"
                            onClick={() => void handleOpenMacPrivacySettings('files-and-folders')}
                            data-testid="open-mac-files-settings-btn"
                            className="flex items-center gap-1 h-[28px] px-2.5 rounded-[7px] sc-btn-secondary text-[11px] font-medium"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>{t('studio.settings.macPermOpenFilesBtn')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleOpenMacPrivacySettings('full-disk-access')}
                            data-testid="open-mac-fda-settings-btn"
                            className="flex items-center gap-1 h-[28px] px-2.5 rounded-[7px] sc-btn-secondary text-[11px]"
                          >
                            <ExternalLink className="w-3 h-3" />
                            <span>{t('studio.settings.macPermOpenFdaBtn')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopyMacBrowserPath()}
                            data-testid="copy-mac-browser-path-btn"
                            className="flex items-center gap-1 h-[28px] px-2.5 rounded-[7px] sc-btn-secondary text-[11px]"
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
                        <div className="px-2.5 py-1.5 rounded-[7px] bg-sc-inset font-mono text-[10.5px] text-sc-muted select-all truncate">
                          {macGuideDataPath}
                        </div>
                      </div>

                      {/* Step 2 */}
                      <div
                        className={`px-4 py-3.5 space-y-1.5 ${
                          macGuideFocusStep === 'keychain' ? 'bg-sc-amber-soft/50' : ''
                        }`}
                      >
                        <div className="flex items-center gap-1.5 font-medium text-sc-text">
                          <KeyRound className="w-3.5 h-3.5 text-sc-amber shrink-0" />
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
          )}

          {/* TAB 4: Muse API Gateway Dedicated Page */}
          {activeNav === 'muse' && (
            <MuseGatewaySettingsSection
              state={state}
              onStateChange={onStateChange}
              onCloseSettings={onClose}
            />
          )}

          {/* TAB 5: About & Open-Source Compliance */}
          {activeNav === 'about' && (
            <div className="space-y-5">
              <div className="sc-card p-5 flex items-start gap-4">
                <BrandMark className="w-11 h-11 rounded-[11px] shrink-0" />
                <div className="space-y-2 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-[14px] font-semibold text-sc-text">SuperCodex Studio</h3>
                    <span className="px-2 py-0.5 rounded-full bg-sc-active text-sc-secondary font-mono text-[10.5px]">
                      v{state.appVersion}
                    </span>
                  </div>
                  <p className="text-sc-secondary text-[12px] leading-relaxed">
                    {t('options.aboutNote', { version: state.appVersion })}
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleOpenLegalDoc('LICENSE')}
                      className={`h-[28px] px-3 rounded-[7px] text-[11.5px] font-medium transition-colors ${
                        legalTitle === 'LICENSE'
                          ? 'bg-sc-active text-sc-text border border-sc-border-default'
                          : 'sc-btn-secondary'
                      }`}
                    >
                      {t('options.viewGplLicense')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenLegalDoc('LICENSE-UPSTREAM-MIT')}
                      className={`h-[28px] px-3 rounded-[7px] text-[11.5px] font-medium transition-colors ${
                        legalTitle === 'LICENSE-UPSTREAM-MIT'
                          ? 'bg-sc-active text-sc-text border border-sc-border-default'
                          : 'sc-btn-secondary'
                      }`}
                    >
                      {t('options.viewUpstreamLicense')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleOpenLegalDoc('THIRD_PARTY_NOTICES.txt')}
                      className={`h-[28px] px-3 rounded-[7px] text-[11.5px] font-medium transition-colors ${
                        legalTitle === 'THIRD_PARTY_NOTICES.txt'
                          ? 'bg-sc-active text-sc-text border border-sc-border-default'
                          : 'sc-btn-secondary'
                      }`}
                    >
                      {t('options.viewThirdPartyNotices')}
                    </button>
                  </div>
                </div>
              </div>

              {legalTitle && legalContent !== null && (
                <div className="sc-card overflow-hidden animate-sc-fade-in">
                  <div className="flex items-center justify-between px-4 py-2 border-b border-sc-border bg-sc-inset text-[11px] text-sc-muted">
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
                  <pre className="p-4 text-[10.5px] font-mono text-sc-secondary max-h-72 overflow-auto whitespace-pre-wrap select-text leading-relaxed bg-sc-app/50">
                    {legalContent}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </ModalShell>
  );
};
