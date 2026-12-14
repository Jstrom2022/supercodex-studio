// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useState } from 'react';
import { ArrowRight, Globe, Plus, X } from 'lucide-react';
import type { ShellStateSnapshot } from '@shared';
import { getShellApi } from '../shell-api';

interface PreviewHeaderBarProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
}

export const PreviewHeaderBar: React.FC<PreviewHeaderBarProps> = ({ state, onStateChange }) => {
  const api = getShellApi();
  const activePreview = state.previewTabs.find(t => t.previewTabId === state.activePreviewTabId) ?? null;
  const [urlInput, setUrlInput] = useState(
    activePreview?.url || state.config.preview.defaultUrl || 'http://127.0.0.1:3000',
  );

  useEffect(() => {
    if (activePreview?.url) {
      setUrlInput(activePreview.url);
    }
  }, [activePreview?.url]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim()) return;
    onStateChange(await api.navigatePreview(urlInput.trim()));
  };

  return (
    <div
      className="h-[36px] flex items-center gap-2 px-2.5 bg-sc-surface border-b border-sc-border text-xs shrink-0"
      data-testid="preview-header-bar"
    >
      <Globe className="w-3.5 h-3.5 text-sc-accent-text shrink-0" />

      {/* Preview tab pills */}
      <div className="flex items-center gap-1 overflow-x-auto max-w-[40%] shrink-0">
        {state.previewTabs.map(tab => {
          const active = tab.previewTabId === state.activePreviewTabId;
          return (
            <div
              key={tab.previewTabId}
              onClick={async () => onStateChange(await api.activatePreviewTab(tab.previewTabId))}
              className={`flex items-center gap-1 px-2 py-0.5 rounded-[7px] text-[11px] cursor-pointer shrink-0 transition-all ${
                active
                  ? 'bg-sc-elevated text-sc-accent-text border border-sc-border-default shadow-sc-pill'
                  : 'text-sc-secondary hover:bg-sc-active hover:text-sc-text border border-transparent'
              }`}
            >
              <span className="font-mono">#{tab.previewTabId}</span>
              <button
                type="button"
                onClick={async e => {
                  e.stopPropagation();
                  onStateChange(await api.closePreviewTab(tab.previewTabId));
                }}
                className="text-sc-muted hover:text-sc-rose transition-colors"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          onClick={async () =>
            onStateChange(
              await api.openPreviewTab(state.config.preview.defaultUrl || 'http://127.0.0.1:3000'),
            )
          }
          title="New preview tab"
          className="p-1 rounded-md sc-btn-ghost"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* URL bar */}
      <form onSubmit={e => void handleSubmit(e)} className="flex-1 flex items-center gap-1.5 min-w-0">
        <input
          value={urlInput}
          onChange={e => setUrlInput(e.target.value)}
          placeholder="http://127.0.0.1:3000"
          className="flex-1 min-w-0 px-2.5 py-0.5 font-mono text-[11px] sc-input"
        />
        <button
          type="submit"
          className="flex items-center justify-center px-2.5 py-0.5 h-[24px] rounded-[7px] sc-btn-primary text-[11px] font-medium shrink-0"
        >
          <ArrowRight className="w-3 h-3" />
        </button>
      </form>
    </div>
  );
};
