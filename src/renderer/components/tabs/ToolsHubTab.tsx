// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Globe,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  useI18n,
  type McpUpstreamConfig,
  type ShellStateSnapshot,
  type UnifiedToolDescriptor,
} from '@shared';
import { getShellApi } from '../../shell-api';
import { SectionHeader, Select, Switch, SwitchRow } from '../ui';

interface ToolsHubTabProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
}

const TRANSPORT_OPTIONS: Array<{ value: McpUpstreamConfig['transport']; label: string }> = [
  { value: 'stdio', label: 'stdio (Local CLI)' },
  { value: 'streamable-http', label: 'streamable-http' },
  { value: 'sse', label: 'sse' },
  { value: 'websocket', label: 'websocket' },
];

export const ToolsHubTab: React.FC<ToolsHubTabProps> = ({ state, onStateChange }) => {
  const { t } = useI18n();
  const api = getShellApi();

  const [query, setQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [showAddForm, setShowAddForm] = useState(false);
  const [showImportBox, setShowImportBox] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const [newName, setNewName] = useState('');
  const [newNs, setNewNs] = useState('');
  const [newTransport, setNewTransport] = useState<McpUpstreamConfig['transport']>('stdio');
  const [newCommand, setNewCommand] = useState('');
  const [newArgs, setNewArgs] = useState('');
  const [newUrl, setNewUrl] = useState('');
  const [newToken, setNewToken] = useState('');

  const filteredTools = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return state.tools;
    return state.tools.filter(
      tool =>
        tool.name.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q) ||
        tool.sourceName.toLowerCase().includes(q),
    );
  }, [state.tools, query]);

  const groupedTools = useMemo(() => {
    const buckets = new Map<
      string,
      { id: string; label: string; items: UnifiedToolDescriptor[] }
    >();
    const order = (tool: UnifiedToolDescriptor) => {
      if (tool.sourceType === 'builtin-webcodex') {
        return { id: 'builtin-webcodex', label: t('studio.hub.groupWebcodex') };
      }
      if (tool.sourceType === 'builtin-browser') {
        return { id: 'builtin-browser', label: t('studio.hub.groupPreview') };
      }
      return { id: `ext:${tool.sourceId}`, label: tool.sourceName || t('studio.hub.groupExternal') };
    };

    for (const tool of filteredTools) {
      const meta = order(tool);
      const existing = buckets.get(meta.id);
      if (existing) {
        existing.items.push(tool);
      } else {
        buckets.set(meta.id, { id: meta.id, label: meta.label, items: [tool] });
      }
    }
    return Array.from(buckets.values());
  }, [filteredTools, t]);

  const handleAddUpstream = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const ns = (newNs || newName).trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    if (!newName.trim() || !ns) {
      setFeedback('Server name and namespace are required.');
      return;
    }
    const cfg: McpUpstreamConfig = {
      id: `ext:${ns.toLowerCase()}`,
      name: newName.trim(),
      namespace: ns,
      transport: newTransport,
      enabled: true,
      ...(newTransport === 'stdio'
        ? {
            command: newCommand.trim(),
            args: newArgs
              .trim()
              .split(/\s+/)
              .filter(Boolean),
          }
        : {
            url: newUrl.trim(),
          }),
    };
    try {
      const next = await api.upsertUpstream(cfg, newToken.trim() || undefined);
      onStateChange(next);
      setShowAddForm(false);
      setNewName('');
      setNewNs('');
      setNewCommand('');
      setNewArgs('');
      setNewUrl('');
      setNewToken('');
      setFeedback(`Added MCP upstream "${cfg.name}".`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportJson = async () => {
    setFeedback(null);
    const res = await api.importUpstreamsJson(importJson);
    onStateChange(res.state);
    setShowImportBox(false);
    setImportJson('');
    setFeedback(
      res.errors.length > 0
        ? `Imported ${res.imported}. Warnings: ${res.errors.join('; ')}`
        : `Successfully imported ${res.imported} MCP server(s).`,
    );
  };

  const handleExportJson = async () => {
    const text = await api.exportUpstreamsJson();
    await navigator.clipboard?.writeText(text).catch(() => {});
    setFeedback('Exported mcp-config.json copied to clipboard.');
  };

  const { preview } = state.config;
  const enabledCount = state.tools.filter(tool => tool.enabled).length;
  const isSearching = query.trim().length > 0;

  return (
    <div className="space-y-6 text-[12px]">
      {/* 1. Preview Browser Dual-Gate Controls */}
      <section className="space-y-2.5">
        <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
          <SwitchRow
            icon={<Globe className="w-3.5 h-3.5 text-sc-muted" />}
            label={t('studio.hub.builtinBrowser')}
            checked={preview.enabled}
            onChange={async checked =>
              onStateChange(await api.updatePreviewConfig({ enabled: checked }))
            }
          />

          {preview.enabled && (
            <>
              <SwitchRow
                label={<span className="font-normal text-sc-secondary">{t('options.aiCanReadLabel')}</span>}
                checked={preview.aiCanRead}
                onChange={async checked =>
                  onStateChange(await api.updatePreviewConfig({ aiCanRead: checked }))
                }
                className="py-2"
              />
              <SwitchRow
                label={<span className="font-normal text-sc-secondary">{t('options.aiCanControlLabel')}</span>}
                checked={preview.aiCanControl}
                tone="amber"
                onChange={async checked =>
                  onStateChange(await api.updatePreviewConfig({ aiCanControl: checked }))
                }
                className="py-2"
              />
              <div className="px-3 py-2 bg-sc-inset text-[11px] text-sc-muted leading-relaxed">
                {t('studio.hub.previewIsolationHint')}
              </div>
            </>
          )}
        </div>
      </section>

      {/* 2. External MCP Upstreams */}
      <section className="space-y-2.5">
        <SectionHeader
          title={t('studio.hub.upstreams')}
          count={state.upstreams.length}
          action={
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => {
                  setShowAddForm(v => !v);
                  setShowImportBox(false);
                }}
                className={`p-1 rounded-[6px] transition-colors ${
                  showAddForm ? 'bg-sc-active text-sc-text' : 'sc-btn-ghost'
                }`}
                title={t('studio.hub.addUpstream')}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowImportBox(v => !v);
                  setShowAddForm(false);
                }}
                className={`p-1 rounded-[6px] transition-colors ${
                  showImportBox ? 'bg-sc-active text-sc-text' : 'sc-btn-ghost'
                }`}
                title={t('studio.hub.importJson')}
              >
                <Upload className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleExportJson()}
                className="p-1 rounded-[6px] sc-btn-ghost"
                title={t('studio.hub.exportJson')}
              >
                <Download className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={async () => onStateChange(await api.refreshTools())}
                className="p-1 rounded-[6px] sc-btn-ghost"
                title={t('tools.refreshTooltip')}
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          }
        />

        {feedback && (
          <div className="px-3 py-2 rounded-[8px] bg-sc-accent-soft border border-sc-accent-border text-[11px] text-sc-accent-text animate-sc-fade-in">
            {feedback}
          </div>
        )}

        {showAddForm && (
          <form onSubmit={e => void handleAddUpstream(e)} className="sc-card p-3 space-y-2.5 animate-sc-fade-in">
            <div className="grid grid-cols-2 gap-2">
              <input
                value={newName}
                onChange={e => setNewName(e.target.value)}
                placeholder="Name (e.g. GitHub)"
                className="px-2.5 py-1.5 text-[11.5px] sc-input"
              />
              <input
                value={newNs}
                onChange={e => setNewNs(e.target.value)}
                placeholder="Namespace (github)"
                className="px-2.5 py-1.5 text-[11.5px] sc-input"
              />
            </div>

            <Select
              value={newTransport}
              options={TRANSPORT_OPTIONS}
              onChange={setNewTransport}
            />

            {newTransport === 'stdio' ? (
              <>
                <input
                  value={newCommand}
                  onChange={e => setNewCommand(e.target.value)}
                  placeholder="Command (e.g. npx)"
                  className="w-full px-2.5 py-1.5 text-[11.5px] font-mono sc-input"
                />
                <input
                  value={newArgs}
                  onChange={e => setNewArgs(e.target.value)}
                  placeholder="Args (e.g. -y @modelcontextprotocol/server-memory)"
                  className="w-full px-2.5 py-1.5 text-[11.5px] font-mono sc-input"
                />
              </>
            ) : (
              <>
                <input
                  value={newUrl}
                  onChange={e => setNewUrl(e.target.value)}
                  placeholder="Endpoint URL (https://...)"
                  className="w-full px-2.5 py-1.5 text-[11.5px] font-mono sc-input"
                />
                <input
                  type="password"
                  value={newToken}
                  onChange={e => setNewToken(e.target.value)}
                  placeholder="Optional Bearer Token (OS Keychain)"
                  className="w-full px-2.5 py-1.5 text-[11.5px] sc-input"
                />
              </>
            )}

            <button
              type="submit"
              className="w-full h-[32px] rounded-[8px] sc-btn-primary text-[11.5px] font-semibold"
            >
              {t('studio.hub.saveConnect')}
            </button>
          </form>
        )}

        {showImportBox && (
          <div className="sc-card p-3 space-y-2.5 animate-sc-fade-in">
            <textarea
              rows={5}
              value={importJson}
              onChange={e => setImportJson(e.target.value)}
              placeholder='Paste { "mcpServers": { ... } } JSON here'
              className="w-full p-2.5 font-mono text-[11px] sc-input resize-y"
            />
            <button
              type="button"
              onClick={() => void handleImportJson()}
              className="w-full h-[32px] rounded-[8px] sc-btn-primary text-[11.5px] font-semibold"
            >
              {t('studio.hub.importServers')}
            </button>
          </div>
        )}

        <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
          {state.upstreams.map(up => (
            <div
              key={up.id}
              className="group flex items-center justify-between px-3 py-2 hover:bg-sc-card-hover transition-colors"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-[6px] h-[6px] rounded-full shrink-0 ${
                    up.connected
                      ? 'bg-[var(--emerald-solid)]'
                      : up.enabled
                        ? 'bg-[var(--amber-solid)]'
                        : 'bg-sc-faint'
                  }`}
                />
                <span className="font-medium text-sc-text truncate">{up.name}</span>
                <span className="text-[11px] font-mono text-sc-muted tabular-nums shrink-0">
                  {up.toolCount}
                </span>
              </div>
              {up.sourceType === 'external' && (
                <button
                  type="button"
                  onClick={async () => onStateChange(await api.removeUpstream(up.id))}
                  className="p-1 rounded-[6px] opacity-0 group-hover:opacity-100 hover:bg-sc-rose-soft text-sc-muted hover:text-sc-rose transition-all"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 3. Tool Catalog (Grouped cleanly in natural scroll flow — zero nested scrollbars) */}
      <section className="space-y-2.5">
        <SectionHeader
          title={t('tools.enabledSummary', { enabled: enabledCount, total: state.tools.length })}
          action={
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={async () => onStateChange(await api.setAllToolsEnabled(true))}
                className="px-2 py-0.5 rounded-[6px] sc-btn-ghost text-[11px] font-medium"
              >
                {t('studio.hub.allOn')}
              </button>
              <button
                type="button"
                onClick={async () => onStateChange(await api.setAllToolsEnabled(false))}
                className="px-2 py-0.5 rounded-[6px] sc-btn-ghost text-[11px] font-medium"
              >
                {t('studio.hub.allOff')}
              </button>
            </div>
          }
        />

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-sc-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('studio.hub.filterTools', { count: state.tools.length })}
            className="w-full h-[32px] pl-8 pr-7 text-[12px] sc-input"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-sc-muted hover:text-sc-text"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {groupedTools.length === 0 ? (
          <div className="py-8 px-3 rounded-[10px] border border-dashed border-sc-border text-center text-[11.5px] text-sc-muted">
            {t('studio.hub.noToolsMatch')}
          </div>
        ) : (
          <div className="space-y-2.5">
            {groupedTools.map(group => {
              const collapsed = !isSearching && Boolean(collapsedGroups[group.id]);
              const groupEnabled = group.items.filter(item => item.enabled).length;
              return (
                <div key={group.id} className="sc-card overflow-hidden">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedGroups(prev => ({ ...prev, [group.id]: !prev[group.id] }))
                    }
                    className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left bg-sc-inset hover:bg-sc-card-hover transition-colors"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {collapsed ? (
                        <ChevronRight className="w-3.5 h-3.5 text-sc-muted shrink-0" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5 text-sc-muted shrink-0" />
                      )}
                      <span className="text-[11px] font-medium text-sc-secondary truncate">
                        {group.label}
                      </span>
                    </div>
                    <span className="text-[10.5px] font-mono text-sc-muted tabular-nums shrink-0">
                      {groupEnabled}/{group.items.length}
                    </span>
                  </button>

                  {!collapsed && (
                    <div className="divide-y divide-[var(--border-subtle)] border-t border-sc-border">
                      {group.items.map(tool => (
                        <div
                          key={tool.name}
                          role="button"
                          tabIndex={0}
                          onClick={async () =>
                            onStateChange(await api.setToolEnabled(tool.name, !tool.enabled))
                          }
                          onKeyDown={async e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onStateChange(await api.setToolEnabled(tool.name, !tool.enabled));
                            }
                          }}
                          className="flex items-start justify-between gap-2.5 px-3 py-2.5 hover:bg-sc-card-hover transition-colors cursor-pointer"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div
                              className={`font-mono text-[11.5px] font-medium truncate ${
                                tool.enabled ? 'text-sc-text' : 'text-sc-muted'
                              }`}
                            >
                              {tool.name}
                            </div>
                            {tool.description && (
                              <p className="text-[11px] text-sc-secondary/75 line-clamp-2 leading-relaxed">
                                {tool.description}
                              </p>
                            )}
                          </div>
                          <div className="pt-0.5 shrink-0">
                            <Switch
                              checked={tool.enabled}
                              size="sm"
                              onChange={async checked =>
                                onStateChange(await api.setToolEnabled(tool.name, checked))
                              }
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
