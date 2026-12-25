// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Globe, Search, X } from 'lucide-react';
import { BUILTIN_AI_SITES, useI18n, type BuiltinAiSite } from '@shared';
import { ModalShell, SectionHeader } from './ui';

interface NewTabModalProps {
  onClose: () => void;
  onCreateTab: (input: { siteId?: string; url: string; title?: string }) => void;
}

export const NewTabModal: React.FC<NewTabModalProps> = ({ onClose, onCreateTab }) => {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [customUrl, setCustomUrl] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredSites = useMemo(() => {
    if (!normalizedQuery) return BUILTIN_AI_SITES;
    return BUILTIN_AI_SITES.filter(
      site =>
        site.name.toLowerCase().includes(normalizedQuery) ||
        site.hostname.toLowerCase().includes(normalizedQuery) ||
        site.id.toLowerCase().includes(normalizedQuery),
    );
  }, [normalizedQuery]);

  const primarySites = filteredSites.filter(s => s.category === 'primary');
  const secondarySites = filteredSites.filter(s => s.category === 'secondary');

  const openAsUrl = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const url = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    onCreateTab({ siteId: 'custom', url, title: trimmed });
    onClose();
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (filteredSites.length === 1) {
        const single = filteredSites[0]!;
        onCreateTab({ siteId: single.id, url: single.url, title: single.name });
        onClose();
      } else if (filteredSites.length === 0 && query.trim()) {
        openAsUrl(query);
      } else if (/^(https?:\/\/|[a-z0-9.-]+\.[a-z]{2,}|localhost(:\d+)?|127\.0\.0\.1)/i.test(query.trim())) {
        openAsUrl(query);
      }
    }
  };

  const handleOpenCustom = (e: React.FormEvent) => {
    e.preventDefault();
    openAsUrl(customUrl);
  };

  const renderSiteCard = (site: BuiltinAiSite) => (
    <button
      key={site.id}
      type="button"
      onClick={() => {
        onCreateTab({ siteId: site.id, url: site.url, title: site.name });
        onClose();
      }}
      className="group flex items-center justify-between gap-2.5 p-2.5 rounded-[10px] sc-card hover:bg-sc-card-hover hover:border-sc-border-default text-left transition-all duration-150"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span
          className="w-7 h-7 rounded-[8px] flex items-center justify-center text-[11px] font-semibold text-white shrink-0"
          style={{ backgroundColor: site.badgeColor }}
        >
          {site.name.slice(0, 1).toUpperCase()}
        </span>
        <div className="min-w-0">
          <div className="text-[12.5px] font-medium text-sc-text truncate">{site.name}</div>
          <div className="text-[10.5px] font-mono text-sc-muted truncate">{site.hostname}</div>
        </div>
      </div>
      <ArrowUpRight className="w-3.5 h-3.5 text-sc-faint opacity-0 group-hover:opacity-100 group-hover:text-sc-secondary transition-all shrink-0" />
    </button>
  );

  return (
    <ModalShell
      onClose={onClose}
      maxWidthClass="max-w-[640px]"
      className="flex flex-col max-h-[82vh]"
      testId="new-tab-modal"
    >
      {/* Command-palette style search header */}
      <div className="flex items-center gap-2.5 px-4 h-[52px] border-b border-sc-border shrink-0">
        <Search className="w-4 h-4 text-sc-muted shrink-0" />
        <input
          ref={searchInputRef}
          autoFocus
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={handleSearchKeyDown}
          placeholder={t('studio.newTab.searchPlaceholder')}
          className="flex-1 bg-transparent text-[13px] text-sc-text placeholder:text-sc-muted outline-none"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            className="p-1 rounded-[6px] sc-btn-ghost text-sc-muted"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
        <span className="sc-kbd">ESC</span>
        <button
          type="button"
          onClick={onClose}
          className="w-7 h-7 flex items-center justify-center rounded-[7px] sc-btn-ghost"
          aria-label={t('common.close')}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Platform Grid */}
      <div className="p-5 space-y-5 overflow-y-auto">
        {filteredSites.length === 0 ? (
          <div className="py-8 text-center space-y-3">
            <p className="text-[12px] text-sc-muted">{t('studio.newTab.noMatches')}</p>
            {query.trim() && (
              <button
                type="button"
                onClick={() => openAsUrl(query)}
                className="h-[32px] px-4 rounded-[8px] sc-btn-primary text-[12px] font-semibold"
              >
                {t('studio.newTab.openTab')}: {query.trim()}
              </button>
            )}
          </div>
        ) : (
          <>
            {primarySites.length > 0 && (
              <section className="space-y-2.5">
                <SectionHeader title={t('studio.newTab.primaryGroup')} count={primarySites.length} />
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {primarySites.map(renderSiteCard)}
                </div>
              </section>
            )}

            {secondarySites.length > 0 && (
              <section className="space-y-2.5">
                <SectionHeader title={t('studio.newTab.moreGroup')} count={secondarySites.length} />
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {secondarySites.map(renderSiteCard)}
                </div>
              </section>
            )}
          </>
        )}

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
              className="flex-1 h-[34px] px-3 text-[12px] font-mono sc-input"
            />
            <button
              type="submit"
              className="h-[34px] px-4 rounded-[8px] sc-btn-primary text-[12px] font-semibold shrink-0"
            >
              {t('studio.newTab.openTab')}
            </button>
          </div>
        </form>
      </div>
    </ModalShell>
  );
};
