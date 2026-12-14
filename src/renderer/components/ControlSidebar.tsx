// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useRef } from 'react';
import { Activity, FileCode2, FolderKanban, ScrollText, Wrench } from 'lucide-react';
import { useI18n, type ShellStateSnapshot } from '@shared';
import { InstructionsTab } from './tabs/InstructionsTab';
import { JobsRtkTab } from './tabs/JobsRtkTab';
import { RuntimeLogsTab } from './tabs/RuntimeLogsTab';
import { ToolsHubTab } from './tabs/ToolsHubTab';
import { WorkspaceTab } from './tabs/WorkspaceTab';

export type SidebarTabId = 'workspace' | 'tools' | 'jobs' | 'instructions' | 'logs';

interface ControlSidebarProps {
  state: ShellStateSnapshot;
  activeTab: SidebarTabId;
  onSelectTab: (tab: SidebarTabId) => void;
  onStateChange: (next: ShellStateSnapshot) => void;
  onOpenProjectFiles: (projectId: string) => void;
  onResizeWidth?: (nextWidth: number) => void;
  onActiveProjectSelected?: (projectId: string) => void;
}

export const ControlSidebar: React.FC<ControlSidebarProps> = ({
  state,
  activeTab,
  onSelectTab,
  onStateChange,
  onOpenProjectFiles,
  onResizeWidth,
  onActiveProjectSelected,
}) => {
  const { t } = useI18n();
  const width = state.config.preferences.sidebarWidth || 320;
  const activeJobsCount = state.jobs.filter(j => j.status === 'running').length;
  const dragRef = useRef<{ startX: number; startWidth: number; lastApplied: number } | null>(null);

  const tabs: Array<{
    id: SidebarTabId;
    shortLabel: string;
    fullLabel: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    {
      id: 'workspace',
      shortLabel: t('studio.nav.workspaceShort'),
      fullLabel: t('studio.nav.workspace'),
      icon: <FolderKanban className="w-[15px] h-[15px]" />,
    },
    {
      id: 'tools',
      shortLabel: t('studio.nav.toolsShort'),
      fullLabel: t('studio.nav.tools'),
      icon: <Wrench className="w-[15px] h-[15px]" />,
    },
    {
      id: 'jobs',
      shortLabel: t('studio.nav.jobsShort'),
      fullLabel: t('studio.nav.jobs'),
      icon: <Activity className="w-[15px] h-[15px]" />,
      badge: activeJobsCount > 0 ? activeJobsCount : undefined,
    },
    {
      id: 'instructions',
      shortLabel: t('studio.nav.instructionsShort'),
      fullLabel: t('studio.nav.instructions'),
      icon: <FileCode2 className="w-[15px] h-[15px]" />,
    },
    {
      id: 'logs',
      shortLabel: t('studio.nav.logsShort'),
      fullLabel: t('studio.nav.logs'),
      icon: <ScrollText className="w-[15px] h-[15px]" />,
    },
  ];

  const handleResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onResizeWidth) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startWidth: width, lastApplied: width };
  };

  const handleResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || !onResizeWidth) return;
    const nextWidth = Math.min(460, Math.max(280, Math.round(drag.startWidth + (drag.startX - e.clientX))));
    if (Math.abs(nextWidth - drag.lastApplied) >= 6) {
      drag.lastApplied = nextWidth;
      onResizeWidth(nextWidth);
    }
  };

  const handleResizeUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  return (
    <aside
      style={{ width }}
      data-testid="control-sidebar"
      className="relative h-full bg-sc-surface border-l border-sc-border flex flex-col shrink-0 overflow-hidden"
    >
      {/* Subtle left-edge resize handle */}
      {onResizeWidth && (
        <div
          onPointerDown={handleResizeDown}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeUp}
          title="Drag to resize sidebar"
          className="absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize z-20 hover:bg-sc-accent-border transition-colors"
        />
      )}

      {/* macOS segmented glass navigation dock */}
      <div className="px-3 pt-2.5 pb-2 border-b border-sc-border shrink-0">
        <nav className="grid grid-cols-5 gap-0.5 p-[3px] rounded-[11px] bg-sc-inset border border-sc-border">
          {tabs.map(tab => {
            const selected = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                data-testid={`sidebar-tab-${tab.id}`}
                title={tab.fullLabel}
                className={`relative flex flex-col items-center justify-center py-1.5 px-1 gap-0.5 rounded-[8px] text-[10.5px] font-medium transition-all duration-150 ${
                  selected
                    ? 'bg-sc-elevated text-sc-text shadow-sc-pill border border-sc-border'
                    : 'text-sc-muted hover:text-sc-text border border-transparent'
                }`}
              >
                <span className={selected ? 'text-sc-accent-text' : ''}>{tab.icon}</span>
                <span className="truncate max-w-full leading-tight">{tab.shortLabel}</span>
                {tab.badge !== undefined && (
                  <span className="absolute top-0.5 right-1 min-w-[14px] h-[14px] px-1 flex items-center justify-center rounded-full bg-[var(--accent)] text-white text-[9px] font-semibold tabular-nums shadow-sm">
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Active tab content */}
      <div className="flex-1 overflow-y-auto px-3.5 py-3.5">
        {activeTab === 'workspace' && (
          <WorkspaceTab
            state={state}
            onStateChange={onStateChange}
            onOpenProjectFiles={onOpenProjectFiles}
            onActiveProjectSelected={onActiveProjectSelected}
          />
        )}
        {activeTab === 'tools' && <ToolsHubTab state={state} onStateChange={onStateChange} />}
        {activeTab === 'jobs' && <JobsRtkTab state={state} onStateChange={onStateChange} />}
        {activeTab === 'instructions' && <InstructionsTab state={state} onStateChange={onStateChange} />}
        {activeTab === 'logs' && <RuntimeLogsTab state={state} onStateChange={onStateChange} />}
      </div>
    </aside>
  );
};
