// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  FileText,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Lock,
  Paperclip,
  Play,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  useI18n,
  type InjectInstructionPayload,
  type ShellStateSnapshot,
  type WorkspaceProject,
} from '@shared';
import { getShellApi } from '../../shell-api';
import { SectionHeader, SwitchRow } from '../ui';

interface WorkspaceTabProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
  onOpenProjectFiles: (projectId: string) => void;
  onActiveProjectSelected?: (projectId: string) => void;
}

function formatCompactPath(fullPath: string): string {
  return fullPath
    .replace(/^\/Users\/[^/]+/, '~')
    .replace(/^\/home\/[^/]+/, '~')
    .replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
}

export const WorkspaceTab: React.FC<WorkspaceTabProps> = ({
  state,
  onStateChange,
  onOpenProjectFiles,
  onActiveProjectSelected,
}) => {
  const { t } = useI18n();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [switchNotice, setSwitchNotice] = useState<string | null>(null);
  const [injectStatus, setInjectStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [showDelays, setShowDelays] = useState(false);
  const switchTimerRef = useRef<number | null>(null);
  const api = getShellApi();

  useEffect(() => {
    return () => {
      if (switchTimerRef.current !== null) {
        window.clearTimeout(switchTimerRef.current);
      }
    };
  }, []);

  const handleSelectWorkingDir = async (project: WorkspaceProject, isAlreadyActive: boolean) => {
    if (isAlreadyActive) return;
    const nextState = await api.setDefaultProject(project.id);
    onStateChange(nextState);
    onActiveProjectSelected?.(project.id);
    setSwitchNotice(t('studio.workspace.workingDirSwitched', { name: project.name }));
    if (switchTimerRef.current !== null) {
      window.clearTimeout(switchTimerRef.current);
    }
    switchTimerRef.current = window.setTimeout(() => {
      setSwitchNotice(null);
      switchTimerRef.current = null;
    }, 3500);
  };

  const handlePickProject = async () => {
    setErrorMsg(null);
    const res = await api.pickAndAddProject();
    onStateChange(res.state);
    if (!res.ok && res.error && res.error !== 'Canceled') {
      setErrorMsg(res.error);
    }
  };

  const handleInject = async (payload: InjectInstructionPayload) => {
    setInjectStatus(null);
    const res = await api.injectInstruction(payload);
    setInjectStatus(
      res.ok
        ? { ok: true, text: t('studio.workspace.injectSuccess') }
        : { ok: false, text: t('studio.workspace.injectFailed', { error: res.error || 'Unknown error' }) },
    );
    setTimeout(() => setInjectStatus(null), 4000);
  };

  const { projects, runnerPolicy, automation, prompt } = state.config;

  return (
    <div className="space-y-5 text-xs">
      {/* 1. Authorized Local Projects */}
      <section className="space-y-2">
        <SectionHeader
          title={t('studio.workspace.projects')}
          count={projects.length}
          action={
            <button
              type="button"
              onClick={() => void handlePickProject()}
              data-testid="add-project-btn"
              className="flex items-center gap-1 px-2.5 py-1 rounded-[8px] sc-btn-secondary text-[11px] font-medium"
            >
              <FolderPlus className="w-3.5 h-3.5 text-sc-accent-text" />
              <span>{t('studio.workspace.addProject')}</span>
            </button>
          }
        />

        {errorMsg && (
          <div className="px-3 py-2 rounded-[10px] bg-sc-rose-soft border border-sc-rose-border text-sc-rose text-[11px]">
            {errorMsg}
          </div>
        )}

        {projects.length === 0 ? (
          <div className="p-4 rounded-[12px] bg-sc-inset border border-dashed border-sc-border-default text-sc-muted text-[11.5px] leading-relaxed text-center">
            {t('studio.workspace.noProjects')}
          </div>
        ) : (
          <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
            {projects.map((project, idx) => {
              const branch = state.gitBranches[project.id];
              const isActive =
                project.isDefault || (!projects.some(p => p.isDefault) && idx === 0);
              return (
                <div
                  key={project.id}
                  data-testid={`project-card-${project.id}`}
                  data-active={isActive ? 'true' : 'false'}
                  role="button"
                  tabIndex={0}
                  onClick={() => void handleSelectWorkingDir(project, isActive)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void handleSelectWorkingDir(project, isActive);
                    }
                  }}
                  title={isActive ? t('studio.workspace.activeProject') : t('studio.workspace.selectAsWorkingDir')}
                  className={`group relative px-3 py-2.5 transition-colors cursor-pointer ${
                    isActive ? 'bg-sc-accent-soft' : 'hover:bg-sc-card-hover'
                  }`}
                >
                  {/* Active left accent pill bar */}
                  {isActive && (
                    <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[var(--accent)]" />
                  )}

                  {/* Row 1: Folder + Full Name + Hover Actions */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FolderGit2
                        className={`w-3.5 h-3.5 shrink-0 ${
                          isActive ? 'text-sc-accent-text' : 'text-sc-muted'
                        }`}
                      />
                      <span
                        className={`text-[12.5px] font-medium truncate ${
                          isActive ? 'text-sc-text' : 'text-sc-secondary group-hover:text-sc-text'
                        }`}
                      >
                        {project.name}
                      </span>
                      {project.readOnly && (
                        <Lock
                          className="w-3 h-3 text-sc-amber shrink-0"
                          aria-label={t('studio.workspace.projectReadOnly')}
                        />
                      )}
                    </div>

                    <div
                      className={`flex items-center gap-0.5 shrink-0 transition-opacity ${
                        isActive ? 'opacity-80 group-hover:opacity-100' : 'opacity-45 group-hover:opacity-100'
                      }`}
                      onClick={e => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => onOpenProjectFiles(project.id)}
                        data-testid={`open-project-files-${project.id}`}
                        title={t('studio.workspace.browseFiles')}
                        className="p-1 rounded-md hover:bg-sc-active text-sc-secondary hover:text-sc-accent-text transition-colors"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () =>
                          onStateChange(await api.toggleProjectReadOnly(project.id, !project.readOnly))
                        }
                        title={
                          project.readOnly
                            ? t('studio.workspace.projectReadOnlyHint')
                            : t('studio.workspace.projectWritableHint')
                        }
                        className={`p-1 rounded-md hover:bg-sc-active transition-colors ${
                          project.readOnly
                            ? 'text-sc-amber'
                            : 'text-sc-muted hover:text-sc-text'
                        }`}
                      >
                        <Lock className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => onStateChange(await api.removeProject(project.id))}
                        title={t('studio.workspace.removeProject')}
                        className="p-1 rounded-md hover:bg-sc-rose-soft text-sc-muted hover:text-sc-rose transition-colors"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {/* Row 2: Compact path + Git branch badge */}
                  <div className="mt-1 pl-[22px] flex items-center justify-between gap-2">
                    <span
                      className="text-[10.5px] font-mono text-sc-muted truncate"
                      title={project.path}
                    >
                      {formatCompactPath(project.path)}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {branch && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded-md bg-sc-emerald-soft text-sc-emerald text-[10px] font-mono max-w-[88px] truncate">
                          <GitBranch className="w-2.5 h-2.5 shrink-0 opacity-80" />
                          <span className="truncate">{branch}</span>
                        </span>
                      )}
                      {isActive && (
                        <span className="px-1.5 py-[1px] rounded-md bg-sc-accent-soft text-sc-accent-text text-[9.5px] font-medium">
                          {t('studio.workspace.activeProject')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {switchNotice && (
          <p
            className="px-2.5 py-1.5 rounded-lg bg-sc-emerald-soft border border-sc-emerald-border text-[11px] text-sc-emerald"
            data-testid="working-dir-switch-notice"
          >
            {switchNotice}
          </p>
        )}
      </section>

      {/* 2. Prompt Quick Actions */}
      <section className="space-y-2">
        <SectionHeader
          title={t('studio.workspace.instructions')}
          tip={t('studio.workspace.instructionsHint')}
          tipTitle={t('studio.workspace.usageTipTitle')}
        />

        <div className="space-y-1.5">
          <button
            type="button"
            onClick={() => void handleInject({ kind: 'compact' })}
            data-testid="insert-compact-btn"
            className="w-full h-[36px] flex items-center justify-center gap-2 px-3 rounded-[10px] sc-btn-primary text-[12px] font-medium"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{t('studio.workspace.insertCompact')}</span>
          </button>

          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => void handleInject({ kind: 'full' })}
              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-[9px] sc-btn-secondary text-[11px] font-medium text-sc-secondary hover:text-sc-text"
            >
              <FileText className="w-3 h-3 shrink-0 opacity-75" />
              <span className="truncate">{t('studio.workspace.insertFull')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleInject({ kind: 'reminder' })}
              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-[9px] sc-btn-secondary text-[11px] font-medium text-sc-secondary hover:text-sc-text"
            >
              <Play className="w-3 h-3 shrink-0 opacity-75" />
              <span className="truncate">{t('studio.workspace.insertReminder')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleInject({ kind: 'attach-file' })}
              className="flex items-center justify-center gap-1 py-1.5 px-2 rounded-[9px] sc-btn-secondary text-[11px] font-medium text-sc-secondary hover:text-sc-text"
            >
              <Paperclip className="w-3 h-3 shrink-0 opacity-75" />
              <span className="truncate">{t('studio.workspace.attachFile')}</span>
            </button>
          </div>
        </div>

        <div className="sc-card overflow-hidden" data-testid="auto-switch-gemini-task-mode">
          <SwitchRow
            label={t('studio.workspace.autoSwitchGeminiTaskMode')}
            description={t('studio.workspace.autoSwitchGeminiTaskModeHint')}
            checked={prompt.autoSwitchGeminiTaskMode}
            onChange={async checked =>
              onStateChange(await api.updatePrompt({ autoSwitchGeminiTaskMode: checked }))
            }
          />
        </div>

        {injectStatus && (
          <div
            className={`px-2.5 py-1.5 rounded-lg text-[11px] border ${
              injectStatus.ok
                ? 'bg-sc-emerald-soft border-sc-emerald-border text-sc-emerald'
                : 'bg-sc-rose-soft border-sc-rose-border text-sc-rose'
            }`}
          >
            {injectStatus.text}
          </div>
        )}
      </section>

      {/* 3. Global Read-Only Safe Mode */}
      <section>
        <div
          className={`sc-card overflow-hidden transition-colors ${
            runnerPolicy.readOnlySafeMode ? 'border-sc-amber-border bg-sc-amber-soft' : ''
          }`}
        >
          <SwitchRow
            icon={
              <ShieldAlert
                className={`w-4 h-4 ${
                  runnerPolicy.readOnlySafeMode ? 'text-sc-amber' : 'text-sc-muted'
                }`}
              />
            }
            label={t('studio.workspace.readOnlyMode')}
            description={t('studio.workspace.readOnlyHint')}
            checked={runnerPolicy.readOnlySafeMode}
            tone="amber"
            onChange={async checked =>
              onStateChange(await api.updateRunnerPolicy({ readOnlySafeMode: checked }))
            }
          />
        </div>
      </section>

      {/* 4. Automation Loop & RTK Compression */}
      <section className="space-y-2">
        <SectionHeader title={t('studio.workspace.automation')} />

        <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
          <SwitchRow
            label={t('studio.workspace.autoExecute')}
            checked={automation.autoExecute}
            onChange={async checked =>
              onStateChange(await api.updateAutomation({ autoExecute: checked }))
            }
          />
          <SwitchRow
            label={t('studio.workspace.autoInsert')}
            checked={automation.autoInsert}
            onChange={async checked =>
              onStateChange(await api.updateAutomation({ autoInsert: checked }))
            }
          />
          <SwitchRow
            label={t('studio.workspace.autoSubmit')}
            checked={automation.autoSubmit}
            onChange={async checked =>
              onStateChange(await api.updateAutomation({ autoSubmit: checked }))
            }
          />

          {/* Collapsible timing delays */}
          <div>
            <button
              type="button"
              onClick={() => setShowDelays(v => !v)}
              className="w-full flex items-center justify-between gap-2 px-3 py-2 text-[11.5px] text-sc-secondary hover:bg-sc-card-hover hover:text-sc-text transition-colors"
            >
              <span className="flex items-center gap-1.5">
                <SlidersHorizontal className="w-3.5 h-3.5 text-sc-muted" />
                <span>{t('studio.workspace.delaysLabel')}</span>
              </span>
              <span className="flex items-center gap-1.5 text-[10.5px] font-mono text-sc-muted tabular-nums">
                <span>
                  {automation.autoExecuteDelayMs}/{automation.autoInsertDelayMs}/
                  {automation.autoSubmitDelayMs}ms
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform duration-150 ${
                    showDelays ? 'rotate-180' : ''
                  }`}
                />
              </span>
            </button>

            {showDelays && (
              <div className="px-3 pb-3 pt-1.5 grid grid-cols-3 gap-2 bg-sc-inset">
                <label className="space-y-1">
                  <span className="block text-[10px] text-sc-muted">
                    {t('studio.workspace.delayExec')}
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={30000}
                    step={100}
                    value={automation.autoExecuteDelayMs}
                    onChange={async e =>
                      onStateChange(
                        await api.updateAutomation({
                          autoExecuteDelayMs: Math.max(0, Number(e.target.value) || 0),
                        }),
                      )
                    }
                    className="w-full px-2 py-1 text-[11px] font-mono tabular-nums sc-input"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-[10px] text-sc-muted">
                    {t('studio.workspace.delayInsert')}
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={30000}
                    step={100}
                    value={automation.autoInsertDelayMs}
                    onChange={async e =>
                      onStateChange(
                        await api.updateAutomation({
                          autoInsertDelayMs: Math.max(0, Number(e.target.value) || 0),
                        }),
                      )
                    }
                    className="w-full px-2 py-1 text-[11px] font-mono tabular-nums sc-input"
                  />
                </label>
                <label className="space-y-1">
                  <span className="block text-[10px] text-sc-muted">
                    {t('studio.workspace.delaySubmit')}
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={30000}
                    step={100}
                    value={automation.autoSubmitDelayMs}
                    onChange={async e =>
                      onStateChange(
                        await api.updateAutomation({
                          autoSubmitDelayMs: Math.max(0, Number(e.target.value) || 0),
                        }),
                      )
                    }
                    className="w-full px-2 py-1 text-[11px] font-mono tabular-nums sc-input"
                  />
                </label>
              </div>
            )}
          </div>

          {/* RTK Prompt Compression */}
          <SwitchRow
            icon={<Zap className="w-3.5 h-3.5 text-sc-emerald" />}
            label={
              <span className={prompt.useRtkWithWebCodex ? 'text-sc-emerald' : 'text-sc-text'}>
                {t('studio.workspace.enableRtk')}
              </span>
            }
            description={t('studio.workspace.enableRtkHint')}
            checked={prompt.useRtkWithWebCodex}
            tone="emerald"
            onChange={async checked =>
              onStateChange(await api.updatePrompt({ useRtkWithWebCodex: checked }))
            }
          />
        </div>
      </section>
    </div>
  );
};
