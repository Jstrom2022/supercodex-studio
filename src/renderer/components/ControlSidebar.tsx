// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useRef, useState } from 'react';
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
  const [resizing, setResizing] = useState(false);
  const dragRef = useRef<{ startX: number; startWidth: number; lastApplied: number } | null>(null);

  const tabs: Array<{
    id: SidebarTabId;
    shortLabel: string;
    fullLabel: string;
    badge?: number;
  }> = [
    {
      id: 'workspace',
      shortLabel: t('studio.nav.workspaceShort'),
      fullLabel: t('studio.nav.workspace'),
    },
    {
      id: 'tools',
      shortLabel: t('studio.nav.toolsShort'),
      fullLabel: t('studio.nav.tools'),
    },
    {
      id: 'jobs',
      shortLabel: t('studio.nav.jobsShort'),
      fullLabel: t('studio.nav.jobs'),
      badge: activeJobsCount > 0 ? activeJobsCount : undefined,
    },
    {
      id: 'instructions',
      shortLabel: t('studio.nav.instructionsShort'),
      fullLabel: t('studio.nav.instructions'),
    },
    {
      id: 'logs',
      shortLabel: t('studio.nav.logsShort'),
      fullLabel: t('studio.nav.logs'),
    },
  ];

  const handleResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!onResizeWidth) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setResizing(true);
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
    setResizing(false);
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
      {/* Precision left-edge resize rail */}
      {onResizeWidth && (
        <div
          onPointerDown={handleResizeDown}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeUp}
          title="Drag to resize sidebar"
          className={`absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize z-20 transition-colors ${
            resizing ? 'bg-[var(--accent)]/60' : 'hover:bg-[var(--accent)]/40'
          }`}
        />
      )}

      {/* Sleek single-row underline navigation bar (Linear / Cursor style) */}
      <div className="px-3 border-b border-sc-border shrink-0">
        <nav className="flex items-center justify-between h-[40px]">
          {tabs.map(tab => {
            const selected = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                data-testid={`sidebar-tab-${tab.id}`}
                title={tab.fullLabel}
                className={`relative h-full flex-1 flex items-center justify-center gap-1 px-1 text-[12px] transition-colors ${
                  selected
                    ? 'text-sc-text font-medium'
                    : 'text-sc-muted hover:text-sc-secondary font-normal'
                }`}
              >
                <span className="truncate">{tab.shortLabel}</span>
                {tab.badge !== undefined && (
                  <span className="min-w-[15px] h-[15px] px-1 flex items-center justify-center rounded-full bg-sc-accent-soft text-sc-accent-text text-[10px] font-mono font-semibold tabular-nums">
                    {tab.badge}
                  </span>
                )}
                {selected && (
                  <span className="absolute left-2 right-2 bottom-0 h-[1.5px] rounded-full bg-sc-text" />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Active tab content */}
      <div className="flex-1 overflow-y-auto px-4 py-4">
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
