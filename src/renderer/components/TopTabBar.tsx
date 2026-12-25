// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Columns2,
  FileCode2,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCw,
  Settings,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { BUILTIN_AI_SITES, useI18n, type ShellStateSnapshot } from '@shared';
import { BrandMark } from './BrandMark';

interface TopTabBarProps {
  state: ShellStateSnapshot;
  onActivateTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onOpenNewTabModal: () => void;
  onReloadTab: (tabId: string) => void;
  onGoBackTab: (tabId: string) => void;
  onGoForwardTab: (tabId: string) => void;
  onToggleFiles: () => void;
  onTogglePreview: () => void;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  onOpenMigration: () => void;
}

export const TopTabBar: React.FC<TopTabBarProps> = ({
  state,
  onActivateTab,
  onCloseTab,
  onOpenNewTabModal,
  onReloadTab,
  onGoBackTab,
  onGoForwardTab,
  onToggleFiles,
  onTogglePreview,
  onToggleSidebar,
  onOpenSettings,
  onOpenMigration,
}) => {
  const { t } = useI18n();
  const activeTab = state.tabs.find(tab => tab.id === state.activeTabId) ?? state.tabs[0];
  const showMigrationBadge =
    Boolean(state.legacyDetection?.detected) && !state.config.preferences.migrationBannerDismissed;
  const reserveMacTrafficLights =
    state.runtime.hostPlatform === 'darwin' && !state.windowFullScreen;

  return (
    <header
      className={`sc-drag-region h-[44px] w-full flex items-center gap-2 pr-2.5 bg-sc-surface border-b border-sc-border text-sc-text shrink-0 select-none ${
        reserveMacTrafficLights ? 'pl-[78px]' : 'pl-3'
      }`}
      data-testid="top-tab-bar"
    >
      {/* Brand identity (compact, serene) */}
      <div className="sc-no-drag flex items-center gap-2 pr-1 shrink-0">
        <BrandMark className="w-[20px] h-[20px] shrink-0 rounded-[5px]" />
        <span className="text-[12px] font-semibold tracking-[-0.015em] text-sc-text/90 hidden md:inline">
          SuperCodex
        </span>
      </div>

      {/* Subtle hairline divider */}
      <span className="w-px h-3.5 bg-sc-border shrink-0 hidden md:block" />

      {/* History & reload controls */}
      <div className="sc-no-drag flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={() => activeTab && onGoBackTab(activeTab.id)}
          disabled={!activeTab?.canGoBack}
          title={t('studio.topbar.back')}
          className="w-[26px] h-[26px] flex items-center justify-center rounded-[7px] sc-btn-ghost disabled:opacity-25 disabled:pointer-events-none"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => activeTab && onGoForwardTab(activeTab.id)}
          disabled={!activeTab?.canGoForward}
          title={t('studio.topbar.forward')}
          className="w-[26px] h-[26px] flex items-center justify-center rounded-[7px] sc-btn-ghost disabled:opacity-25 disabled:pointer-events-none"
        >
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => activeTab && onReloadTab(activeTab.id)}
          disabled={!activeTab}
          title={t('studio.topbar.reloadTab')}
          className="w-[26px] h-[26px] flex items-center justify-center rounded-[7px] sc-btn-ghost disabled:opacity-25"
        >
          <RotateCw
            className={`w-3.5 h-3.5 ${activeTab?.loading ? 'animate-spin text-sc-accent-text' : ''}`}
          />
        </button>
      </div>

      {/* AI Chat Tabs Strip — empty space remains draggable */}
      <div className="flex-1 flex items-center gap-1 overflow-x-auto min-w-0 py-1">
        {state.tabs.map(tab => {
          const isActive = tab.id === state.activeTabId;
          const site = BUILTIN_AI_SITES.find(s => s.id === tab.siteId);
          return (
            <div
              key={tab.id}
              onClick={() => onActivateTab(tab.id)}
              data-testid={`chat-tab-${tab.id}`}
              className={`sc-no-drag group flex items-center gap-1.5 h-[28px] px-2.5 rounded-[8px] text-[12px] cursor-pointer max-w-[184px] shrink-0 transition-all duration-150 ${
                isActive
                  ? 'bg-sc-elevated text-sc-text border border-sc-border-default shadow-sc-pill'
                  : 'text-sc-muted border border-transparent hover:bg-sc-active/70 hover:text-sc-text'
              }`}
            >
              <span
                className="w-[7px] h-[7px] rounded-full shrink-0"
                style={{ backgroundColor: site?.badgeColor ?? '#6e8efb' }}
              />
              <span className={`truncate ${isActive ? 'font-medium' : 'font-normal'}`}>
                {tab.title || site?.name || 'AI Tab'}
              </span>
              {tab.adapterName && (
                <span
                  className="w-[5px] h-[5px] rounded-full bg-[var(--emerald-solid)] shrink-0 opacity-90"
                  title={`Adapter: ${tab.adapterName}`}
                />
              )}
              {state.tabs.length > 1 && (
                <button
                  type="button"
                  onClick={e => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  aria-label="Close tab"
                  className={`ml-0.5 p-0.5 rounded-[5px] hover:bg-sc-active text-sc-muted hover:text-sc-text transition-opacity ${
                    isActive ? 'opacity-55 hover:opacity-100' : 'opacity-0 group-hover:opacity-100'
                  }`}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={onOpenNewTabModal}
          title={t('studio.topbar.newTab')}
          data-testid="new-tab-btn"
          className="sc-no-drag flex items-center gap-1 h-[28px] px-2 rounded-[8px] text-[12px] font-medium sc-btn-ghost shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span className="hidden lg:inline">{t('studio.topbar.newTab')}</span>
        </button>
      </div>

      {/* Right actions */}
      <div className="sc-no-drag flex items-center gap-1.5 shrink-0">
        {activeTab?.loginBlocked && (
          <button
            type="button"
            onClick={onOpenSettings}
            data-testid="login-blocked-badge-btn"
            className="flex items-center gap-1.5 h-[26px] px-2.5 rounded-[7px] text-[11px] font-medium bg-sc-amber-soft text-sc-amber border border-sc-amber-border hover:brightness-110 transition-all"
          >
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>{t('studio.topbar.loginBlocked')}</span>
          </button>
        )}

        {showMigrationBadge && (
          <button
            type="button"
            onClick={onOpenMigration}
            data-testid="migration-badge-btn"
            className="flex items-center gap-1 h-[26px] px-2.5 rounded-[7px] text-[11px] font-medium bg-sc-amber-soft text-sc-amber border border-sc-amber-border hover:brightness-110 transition-all"
          >
            <Sparkles className="w-3 h-3" />
            <span>{t('studio.migration.action')}</span>
          </button>
        )}

        {/* Segmented pane toggle cluster (Files / Preview) */}
        <div className="flex items-center p-[2px] rounded-[8px] bg-sc-inset border border-sc-border">
          <button
            type="button"
            onClick={onToggleFiles}
            data-testid="toggle-files-btn"
            title={`${t('studio.topbar.filesToggle')} (Cmd/Ctrl+E)`}
            className={`flex items-center gap-1.5 h-[24px] px-2 rounded-[6px] text-[11.5px] font-medium transition-all duration-150 ${
              state.config.preferences.editorVisible
                ? 'bg-sc-elevated text-sc-text shadow-sc-pill border border-sc-border'
                : 'text-sc-muted hover:text-sc-text border border-transparent'
            }`}
          >
            <FileCode2
              className={`w-3.5 h-3.5 ${
                state.config.preferences.editorVisible ? 'text-sc-accent-text' : ''
              }`}
            />
            <span className="hidden lg:inline">{t('studio.topbar.filesToggle')}</span>
          </button>

          <button
            type="button"
            onClick={onTogglePreview}
            data-testid="toggle-preview-btn"
            title={t('studio.topbar.previewToggle')}
            className={`flex items-center gap-1.5 h-[24px] px-2 rounded-[6px] text-[11.5px] font-medium transition-all duration-150 ${
              state.config.preferences.previewVisible
                ? 'bg-sc-elevated text-sc-text shadow-sc-pill border border-sc-border'
                : 'text-sc-muted hover:text-sc-text border border-transparent'
            }`}
          >
            <Columns2
              className={`w-3.5 h-3.5 ${
                state.config.preferences.previewVisible ? 'text-sc-accent-text' : ''
              }`}
            />
            <span className="hidden lg:inline">{t('studio.topbar.previewToggle')}</span>
          </button>
        </div>

        <span className="w-px h-3.5 bg-sc-border shrink-0 mx-0.5" />

        <button
          type="button"
          onClick={onToggleSidebar}
          data-testid="toggle-sidebar-btn"
          title={`${t('studio.topbar.sidebarToggle')} (Cmd/Ctrl+B)`}
          className={`w-[28px] h-[28px] flex items-center justify-center rounded-[7px] transition-colors ${
            !state.config.preferences.sidebarCollapsed
              ? 'text-sc-text bg-sc-active'
              : 'sc-btn-ghost'
          }`}
        >
          {state.config.preferences.sidebarCollapsed ? (
            <PanelRightOpen className="w-[15px] h-[15px]" />
          ) : (
            <PanelRightClose className="w-[15px] h-[15px]" />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          data-testid="open-settings-btn"
          title={t('studio.topbar.settings')}
          className="w-[28px] h-[28px] flex items-center justify-center rounded-[7px] sc-btn-ghost"
        >
          <Settings className="w-[15px] h-[15px]" />
        </button>
      </div>
    </header>
  );
};
