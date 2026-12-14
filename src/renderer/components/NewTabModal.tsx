// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useState } from 'react';
import { Globe, Plus, X } from 'lucide-react';
import { BUILTIN_AI_SITES, useI18n, type BuiltinAiSite } from '@shared';
import { SectionHeader } from './ui';

interface NewTabModalProps {
  onClose: () => void;
  onCreateTab: (input: { siteId?: string; url: string; title?: string }) => void;
}

export const NewTabModal: React.FC<NewTabModalProps> = ({ onClose, onCreateTab }) => {
  const { t } = useI18n();
  const [customUrl, setCustomUrl] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleOpenCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = customUrl.trim();
    if (!trimmed) return;
    const url = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    onCreateTab({ siteId: 'custom', url, title: trimmed });
    onClose();
  };

  const primarySites = BUILTIN_AI_SITES.filter(s => s.category === 'primary');
  const secondarySites = BUILTIN_AI_SITES.filter(s => s.category === 'secondary');

  const renderSiteCard = (site: BuiltinAiSite) => (
    <button
      key={site.id}
      type="button"
      onClick={() => {
        onCreateTab({ siteId: site.id, url: site.url, title: site.name });
        onClose();
      }}
      className="group flex items-center gap-2.5 p-2.5 rounded-[11px] sc-card hover:bg-sc-card-hover hover:border-sc-accent-border text-left transition-all duration-150"
    >
      <span
        className="w-7 h-7 rounded-lg flex items-center justify-center text-[11px] font-bold text-white shrink-0 shadow-sm ring-1 ring-white/15"
        style={{ backgroundColor: site.badgeColor }}
      >
        {site.name.slice(0, 1).toUpperCase()}
      </span>
      <div className="min-w-0">
        <div className="text-[12px] font-semibold text-sc-text group-hover:text-sc-accent-text truncate transition-colors">
          {site.name}
        </div>
        <div className="text-[10px] text-sc-muted truncate">{site.hostname}</div>
      </div>
    </button>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-backdrop)] backdrop-blur-md p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl sc-modal overflow-hidden flex flex-col max-h-[82vh]"
        data-testid="new-tab-modal"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-sc-border shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-sc-accent-soft border border-sc-accent-border flex items-center justify-center text-sc-accent-text">
              <Plus className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[13.5px] font-semibold text-sc-text leading-tight">
                {t('studio.newTab.title')}
              </h2>
              <p className="text-[11px] text-sc-muted">{t('studio.newTab.subtitle')}</p>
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

        <div className="p-5 space-y-5 overflow-y-auto">
          <section className="space-y-2">
            <SectionHeader title={t('studio.newTab.primaryGroup')} />
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {primarySites.map(renderSiteCard)}
            </div>
          </section>

          <section className="space-y-2">
            <SectionHeader title={t('studio.newTab.moreGroup')} />
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {secondarySites.map(renderSiteCard)}
            </div>
          </section>

          <form onSubmit={handleOpenCustom} className="pt-4 border-t border-sc-border space-y-2">
            <label className="text-[11.5px] font-medium text-sc-secondary flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-sc-muted" />
              <span>{t('studio.newTab.customLabel')}</span>
            </label>
            <div className="flex gap-2">
              <input
                value={customUrl}
                onChange={e => setCustomUrl(e.target.value)}
                placeholder="https://my-ai.local or http://127.0.0.1:8080"
                className="flex-1 px-3 py-2 text-xs font-mono sc-input"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-[9px] sc-btn-primary text-xs font-medium shrink-0"
              >
                {t('studio.newTab.openTab')}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
