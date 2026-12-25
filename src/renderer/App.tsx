// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { applyLanguagePreferenceFromHost, useI18n, type ShellStateSnapshot } from '@shared';
import { BrandMark } from './components/BrandMark';
import { ControlSidebar, type SidebarTabId } from './components/ControlSidebar';
import { MigrationModal } from './components/MigrationModal';
import { NewTabModal } from './components/NewTabModal';
import { OnboardingModal } from './components/OnboardingModal';
import { PreviewHeaderBar } from './components/PreviewHeaderBar';
import { ProjectFilesPane } from './components/ProjectFilesPane';
import { SettingsModal } from './components/SettingsModal';
import { StatusBar } from './components/StatusBar';
import { TopTabBar } from './components/TopTabBar';
import { getShellApi } from './shell-api';

type ActiveModal = null | 'new-tab' | 'settings' | 'migration' | 'onboarding';

function resolveIsDark(theme: 'system' | 'light' | 'dark'): boolean {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

export const App: React.FC = () => {
  const { t } = useI18n();
  const [state, setState] = useState<ShellStateSnapshot | null>(null);
  const [sidebarTab, setSidebarTab] = useState<SidebarTabId>('workspace');
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [settingsInitialSection, setSettingsInitialSection] = useState<'muse' | undefined>(undefined);
  const [editorProjectId, setEditorProjectId] = useState<string | null>(null);
  const [workAreaWidth, setWorkAreaWidth] = useState<number>(0);
  const workAreaRef = useRef<HTMLDivElement | null>(null);
  const api = getShellApi();

  const applySnapshot = useCallback((snapshot: ShellStateSnapshot) => {
    applyLanguagePreferenceFromHost(snapshot.config.preferences.language);
    document.documentElement.classList.toggle('dark', resolveIsDark(snapshot.config.preferences.theme));
    setState(snapshot);
  }, []);

  useEffect(() => {
    let mounted = true;
    void api.getState().then(initial => {
      if (!mounted) return;
      applySnapshot(initial);
      if (!initial.config.preferences.onboardingCompleted && initial.config.projects.length === 0) {
        if (window.location.search.includes('skipOnboarding=1')) return;
        setActiveModal('onboarding');
      }
    });
    const unsub = api.onStateUpdated(next => {
      if (mounted) applySnapshot(next);
    });
    return () => {
      mounted = false;
      unsub();
    };
  }, [api, applySnapshot]);

  // Follow OS theme changes smoothly when user selects "system"
  const themePref = state?.config.preferences.theme ?? 'dark';
  useEffect(() => {
    if (themePref !== 'system' || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => document.documentElement.classList.toggle('dark', media.matches);
    sync();
    media.addEventListener?.('change', sync);
    return () => media.removeEventListener?.('change', sync);
  }, [themePref]);

  // Hide native child WebContentsViews whenever a React modal is open so it never gets occluded
  useEffect(() => {
    void api.setModalOpen(activeModal !== null);
  }, [activeModal, api]);

  // Prevent OS file drops outside drop zones from navigating the Electron shell view
  useEffect(() => {
    const preventFileNavigation = (e: DragEvent) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files')) {
        e.preventDefault();
      }
    };
    window.addEventListener('dragover', preventFileNavigation);
    window.addEventListener('drop', preventFileNavigation);
    return () => {
      window.removeEventListener('dragover', preventFileNavigation);
      window.removeEventListener('drop', preventFileNavigation);
    };
  }, []);

  // Global keyboard shortcuts: Cmd/Ctrl + B (sidebar) and Cmd/Ctrl + E (project files)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || !state) return;
      const key = e.key.toLowerCase();
      if (key === 'b') {
        e.preventDefault();
        void api
          .updatePreferences({ sidebarCollapsed: !state.config.preferences.sidebarCollapsed })
          .then(applySnapshot);
      } else if (key === 'e') {
        e.preventDefault();
        void api
          .updatePreferences({ editorVisible: !state.config.preferences.editorVisible })
          .then(applySnapshot);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [api, applySnapshot, state]);

  const hasState = state !== null;
  // Track work area width so split-pane width matches native BaseWindow layout-math.ts pixel-for-pixel
  useEffect(() => {
    const el = workAreaRef.current;
    if (!el) return;
    const syncWidth = () => setWorkAreaWidth(el.clientWidth);
    syncWidth();
    const observer = new ResizeObserver(syncWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasState]);

  const handleOpenProjectFiles = useCallback(
    (projectId: string) => {
      setEditorProjectId(projectId);
      void api.updatePreferences({ editorVisible: true }).then(applySnapshot);
    },
    [api, applySnapshot],
  );

  const handleResizeSidebar = useCallback(
    (nextWidth: number) => {
      const clamped = Math.min(460, Math.max(280, Math.round(nextWidth)));
      void api.updatePreferences({ sidebarWidth: clamped }).then(applySnapshot);
    },
    [api, applySnapshot],
  );

  if (!state) {
    return (
      <div className="w-full h-full flex flex-col items-center justify-center gap-3.5 bg-sc-app text-sc-muted text-[12px]">
        <BrandMark className="w-9 h-9 opacity-90 rounded-[9px]" />
        <span className="tracking-wide text-sc-secondary">SuperCodex Studio</span>
      </div>
    );
  }

  const { sidebarCollapsed, previewVisible, previewRatio, editorVisible, editorRatio, editorMaximized } =
    state.config.preferences;
  const hasEditor = Boolean(editorVisible);
  const hasPreview = !hasEditor && previewVisible && state.previewTabs.length > 0;
  const previewPct = Math.round(Math.min(75, Math.max(20, previewRatio * 100)));

  // Mirror layout-math.ts split calculation so native chatBounds aligns cleanly with ProjectFilesPane
  let splitChatPx: number | null = null;
  let splitEditorPx: number | null = null;
  if (hasEditor && !editorMaximized && workAreaWidth > 0) {
    const workW = Math.max(320, Math.round(workAreaWidth));
    const ratio = Math.min(0.78, Math.max(0.25, editorRatio ?? 0.5));
    const minChatW = workW >= 560 ? 240 : Math.floor(workW * 0.35);
    const minEditorW = workW >= 560 ? 300 : Math.floor(workW * 0.45);
    const editorW = Math.max(minEditorW, Math.min(workW - minChatW, Math.round(workW * ratio)));
    splitChatPx = Math.max(160, workW - editorW);
    splitEditorPx = Math.max(160, workW - splitChatPx);
  }

  return (
    <div className="w-full h-full flex flex-col bg-sc-app text-sc-text overflow-hidden">
      {/* Top 44px AI Tab Bar */}
      <TopTabBar
        state={state}
        onActivateTab={tabId => void api.activateTab(tabId).then(applySnapshot)}
        onCloseTab={tabId => void api.closeTab(tabId).then(applySnapshot)}
        onOpenNewTabModal={() => setActiveModal('new-tab')}
        onReloadTab={tabId => void api.reloadTab(tabId)}
        onGoBackTab={tabId => void api.goBackTab(tabId)}
        onGoForwardTab={tabId => void api.goForwardTab(tabId)}
        onToggleFiles={() =>
          void api.updatePreferences({ editorVisible: !editorVisible }).then(applySnapshot)
        }
        onTogglePreview={() => void api.togglePreview().then(applySnapshot)}
        onToggleSidebar={() =>
          void api
            .updatePreferences({ sidebarCollapsed: !sidebarCollapsed })
            .then(applySnapshot)
        }
        onOpenSettings={() => {
          setSettingsInitialSection(undefined);
          setActiveModal('settings');
        }}
        onOpenMigration={() => setActiveModal('migration')}
      />

      {/* Middle region: native view host area + optional Editor / Preview + ControlSidebar */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        <div ref={workAreaRef} className="flex-1 flex min-w-0 min-h-0">
          {/* Native Chat WebContentsView renders over this slot (hidden when editor is maximized) */}
          {!(hasEditor && editorMaximized) && (
            <div
              className="h-full bg-sc-app flex items-center justify-center text-sc-muted text-xs shrink-0"
              style={{
                width: hasEditor
                  ? splitChatPx !== null
                    ? `${splitChatPx}px`
                    : `${Math.round((1 - Math.min(0.78, Math.max(0.25, editorRatio ?? 0.5))) * 100)}%`
                  : hasPreview
                    ? `${100 - previewPct}%`
                    : '100%',
              }}
            >
              {state.tabs.length === 0 && (
                <div className="flex flex-col items-center gap-4 px-8 py-7 rounded-2xl sc-card max-w-sm text-center">
                  <BrandMark className="w-10 h-10 opacity-85 rounded-[10px]" />
                  <p className="text-[12.5px] text-sc-secondary leading-relaxed">
                    {t('studio.emptyChat')}
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveModal('new-tab')}
                    className="h-[32px] px-4 rounded-[8px] sc-btn-primary text-[12px] font-medium"
                  >
                    {t('studio.topbar.newTab')}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Built-in Local Project File Explorer & Code Editor */}
          {hasEditor && (
            <div
              className="h-full min-w-0 flex-1"
              style={
                !editorMaximized && splitEditorPx !== null
                  ? { width: `${splitEditorPx}px`, flex: '0 0 auto' }
                  : undefined
              }
            >
              <ProjectFilesPane
                state={state}
                selectedProjectId={editorProjectId}
                onSelectProjectId={setEditorProjectId}
                onClosePane={() =>
                  void api.updatePreferences({ editorVisible: false }).then(applySnapshot)
                }
                onToggleMaximize={() =>
                  void api.updatePreferences({ editorMaximized: !editorMaximized }).then(applySnapshot)
                }
                onChangeSplitRatio={nextRatio =>
                  void api.updatePreferences({ editorRatio: nextRatio }).then(applySnapshot)
                }
              />
            </div>
          )}

          {/* Native Preview WebContentsView renders below this 36px header when previewVisible */}
          {hasPreview && (
            <div
              className="h-full flex flex-col border-l border-sc-border bg-sc-app"
              style={{ width: `${previewPct}%` }}
            >
              <PreviewHeaderBar state={state} onStateChange={applySnapshot} />
              <div className="flex-1" />
            </div>
          )}
        </div>

        {/* Right Resizable Control Sidebar */}
        {!sidebarCollapsed && (
          <ControlSidebar
            state={state}
            activeTab={sidebarTab}
            onSelectTab={setSidebarTab}
            onStateChange={applySnapshot}
            onOpenProjectFiles={handleOpenProjectFiles}
            onResizeWidth={handleResizeSidebar}
            onActiveProjectSelected={projectId => {
              if (hasEditor) {
                setEditorProjectId(projectId);
              }
            }}
          />
        )}
      </div>

      {/* Bottom 26px Status Bar */}
      <StatusBar
        state={state}
        onClearEmergencyPause={() => void api.setEmergencyPause(false).then(applySnapshot)}
        onInstallUpdate={() => void api.installUpdateNow()}
        onJumpToTab={tab => {
          setSidebarTab(tab);
          if (sidebarCollapsed) {
            void api.updatePreferences({ sidebarCollapsed: false }).then(applySnapshot);
          }
        }}
        onOpenMuseSettings={() => {
          setSettingsInitialSection('muse');
          setActiveModal('settings');
        }}
      />

      {/* Modals (auto-hide native child views via setModalOpen) */}
      {activeModal === 'new-tab' && (
        <NewTabModal
          onClose={() => setActiveModal(null)}
          onCreateTab={input => void api.createTab(input).then(applySnapshot)}
        />
      )}
      {activeModal === 'onboarding' && (
        <OnboardingModal
          state={state}
          onStateChange={applySnapshot}
          onComplete={() => setActiveModal(null)}
        />
      )}
      {activeModal === 'migration' && (
        <MigrationModal
          state={state}
          onStateChange={applySnapshot}
          onClose={() => setActiveModal(null)}
        />
      )}
      {activeModal === 'settings' && (
        <SettingsModal
          state={state}
          onStateChange={applySnapshot}
          initialSection={settingsInitialSection}
          onClose={() => {
            setSettingsInitialSection(undefined);
            setActiveModal(null);
          }}
        />
      )}
    </div>
  );
};
