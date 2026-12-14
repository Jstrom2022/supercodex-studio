// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useState } from 'react';
import { Copy, FileText, Save } from 'lucide-react';
import { generateInstructionsForPreferences, useI18n, type ShellStateSnapshot } from '@shared';
import { getShellApi } from '../../shell-api';
import { SectionHeader, SegmentedControl, Switch } from '../ui';

interface InstructionsTabProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
}

export const InstructionsTab: React.FC<InstructionsTabProps> = ({ state, onStateChange }) => {
  const { t } = useI18n();
  const api = getShellApi();
  const { prompt } = state.config;
  const [customDraft, setCustomDraft] = useState(prompt.customInstructions);
  const [savedNote, setSavedNote] = useState<string | null>(null);

  useEffect(() => {
    setCustomDraft(prompt.customInstructions);
  }, [prompt.customInstructions]);

  const enabledTools = state.tools
    .filter(tool => tool.enabled)
    .map(tool => ({
      name: tool.name,
      schema: tool.schemaJson,
      description: tool.description,
    }));

  const previewText = generateInstructionsForPreferences(
    {
      promptMode: prompt.mode,
      customInstructions: customDraft,
      customInstructionsEnabled: prompt.customInstructionsEnabled,
      useRtkWithWebCodex: prompt.useRtkWithWebCodex,
    },
    enabledTools,
    {
      hostPlatform: state.runtime.hostPlatform,
      workspaceProjects: state.config.projects.map(p => ({
        name: p.name,
        isDefault: p.isDefault,
        readOnly: p.readOnly,
      })),
    },
  );

  const handleSaveCustom = async () => {
    const next = await api.updatePrompt({ customInstructions: customDraft });
    onStateChange(next);
    setSavedNote(t('studio.instructions.savedNote'));
    setTimeout(() => setSavedNote(null), 2000);
  };

  return (
    <div className="space-y-5 text-xs">
      {/* 1. Default Prompt Mode */}
      <section className="space-y-2">
        <SectionHeader title={t('studio.instructions.modeTitle')} />
        <SegmentedControl
          value={prompt.mode}
          onChange={async mode => onStateChange(await api.updatePrompt({ mode }))}
          options={[
            { value: 'compact', label: t('studio.instructions.modeCompact') },
            { value: 'full', label: t('studio.instructions.modeFull') },
          ]}
        />
      </section>

      {/* 2. Custom Additional Instructions */}
      <section className="space-y-2">
        <div className="sc-card p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Switch
                checked={prompt.customInstructionsEnabled}
                size="sm"
                onChange={async checked =>
                  onStateChange(await api.updatePrompt({ customInstructionsEnabled: checked }))
                }
              />
              <span className="font-medium text-sc-text truncate">
                {t('studio.instructions.customToggle')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleSaveCustom()}
              className="flex items-center gap-1 px-2.5 py-1 rounded-[8px] sc-btn-primary text-[11px] font-medium shrink-0"
            >
              <Save className="w-3 h-3" />
              <span>{t('common.save')}</span>
            </button>
          </div>

          <textarea
            rows={5}
            value={customDraft}
            onChange={e => setCustomDraft(e.target.value)}
            placeholder={t('studio.instructions.customPlaceholder')}
            className="w-full p-2.5 font-mono text-[11px] sc-input resize-y leading-relaxed"
          />

          {savedNote && (
            <p className="text-[11px] text-sc-emerald">{savedNote}</p>
          )}
        </div>
      </section>

      {/* 3. Live Generated Prompt Preview */}
      <section className="space-y-2">
        <SectionHeader
          title={t('studio.instructions.previewTitle')}
          icon={<FileText className="w-3.5 h-3.5" />}
          action={
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono text-sc-muted tabular-nums">
                {t('studio.instructions.chars', { count: previewText.length.toLocaleString() })}
              </span>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(previewText).catch(() => {});
                  setSavedNote(t('studio.instructions.copiedNote'));
                  setTimeout(() => setSavedNote(null), 2000);
                }}
                className="flex items-center gap-1 px-2 py-0.5 rounded-md sc-btn-secondary text-[10.5px] font-medium"
              >
                <Copy className="w-3 h-3" />
                <span>{t('common.copy')}</span>
              </button>
            </div>
          }
        />

        <pre className="p-3 sc-inset text-[10.5px] font-mono text-sc-secondary max-h-60 overflow-auto whitespace-pre-wrap select-text leading-relaxed">
          {previewText}
        </pre>
      </section>
    </div>
  );
};
