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
      className="h-[36px] flex items-center gap-2 px-2.5 bg-sc-surface border-b border-sc-border text-[12px] shrink-0 select-none"
      data-testid="preview-header-bar"
    >
      {/* Preview tab pills */}
      <div className="flex items-center gap-1 overflow-x-auto max-w-[42%] shrink-0">
        {state.previewTabs.map(tab => {
          const active = tab.previewTabId === state.activePreviewTabId;
          return (
            <div
              key={tab.previewTabId}
              onClick={async () => onStateChange(await api.activatePreviewTab(tab.previewTabId))}
              className={`group flex items-center gap-1 h-[24px] px-2 rounded-[6px] text-[11px] cursor-pointer shrink-0 transition-all ${
                active
                  ? 'bg-sc-elevated text-sc-text border border-sc-border-default shadow-sc-pill font-medium'
                  : 'text-sc-muted hover:bg-sc-active hover:text-sc-text border border-transparent'
              }`}
            >
              <Globe className={`w-3 h-3 shrink-0 ${active ? 'text-sc-accent-text' : 'opacity-65'}`} />
              <span className="font-mono">#{tab.previewTabId}</span>
              <button
                type="button"
                onClick={async e => {
                  e.stopPropagation();
                  onStateChange(await api.closePreviewTab(tab.previewTabId));
                }}
                className="text-sc-muted hover:text-sc-rose transition-colors ml-0.5"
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
          className="w-[24px] h-[24px] flex items-center justify-center rounded-[6px] sc-btn-ghost"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Unified sleek address bar */}
      <form onSubmit={e => void handleSubmit(e)} className="flex-1 flex items-center gap-1.5 min-w-0">
        <div className="relative flex-1 min-w-0 flex items-center">
          <input
            value={urlInput}
            onChange={e => setUrlInput(e.target.value)}
            placeholder="http://127.0.0.1:3000"
            className="w-full h-[26px] pl-2.5 pr-8 font-mono text-[11px] rounded-[7px] sc-input"
          />
          <button
            type="submit"
            title="Navigate"
            className="absolute right-1 w-[20px] h-[20px] flex items-center justify-center rounded-[5px] sc-btn-ghost text-sc-muted hover:text-sc-text"
          >
            <ArrowRight className="w-3 h-3" />
          </button>
        </div>
      </form>
    </div>
  );
};
