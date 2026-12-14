// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useMemo, useState } from 'react';
import { Download, Globe, Plus, RefreshCw, Search, Trash2, Upload, X } from 'lucide-react';
import { useI18n, type McpUpstreamConfig, type ShellStateSnapshot } from '@shared';
import { getShellApi } from '../../shell-api';
import { SectionHeader, Switch, SwitchRow } from '../ui';

interface ToolsHubTabProps {
  state: ShellStateSnapshot;
  onStateChange: (next: ShellStateSnapshot) => void;
}

export const ToolsHubTab: React.FC<ToolsHubTabProps> = ({ state, onStateChange }) => {
  const { t } = useI18n();
  const api = getShellApi();

  const [query, setQuery] = useState('');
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

  return (
    <div className="space-y-5 text-xs">
      {/* 1. Preview Browser Dual-Gate Controls */}
      <section className="space-y-2">
        <div className="sc-card overflow-hidden divide-y divide-[var(--border-subtle)]">
          <SwitchRow
            icon={<Globe className="w-3.5 h-3.5 text-sc-accent-text" />}
            label={t('studio.hub.builtinBrowser')}
            checked={preview.enabled}
            onChange={async checked =>
              onStateChange(await api.updatePreviewConfig({ enabled: checked }))
            }
          />

          {preview.enabled && (
            <>
              <SwitchRow
                label={<span className="text-[11.5px] font-normal text-sc-secondary">{t('options.aiCanReadLabel')}</span>}
                checked={preview.aiCanRead}
                onChange={async checked =>
                  onStateChange(await api.updatePreviewConfig({ aiCanRead: checked }))
                }
                className="py-2"
              />
              <SwitchRow
                label={<span className="text-[11.5px] font-normal text-sc-secondary">{t('options.aiCanControlLabel')}</span>}
                checked={preview.aiCanControl}
                tone="amber"
                onChange={async checked =>
                  onStateChange(await api.updatePreviewConfig({ aiCanControl: checked }))
                }
                className="py-2"
              />
              <div className="px-3 py-2 bg-sc-inset text-[10.5px] text-sc-muted leading-relaxed">
                {t('studio.hub.previewIsolationHint')}
              </div>
            </>
          )}
        </div>
      </section>

      {/* 2. External MCP Upstreams */}
      <section className="space-y-2">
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
                className={`p-1.5 rounded-lg transition-colors ${
                  showAddForm ? 'bg-sc-accent-soft text-sc-accent-text' : 'sc-btn-ghost'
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
                className={`p-1.5 rounded-lg transition-colors ${
                  showImportBox ? 'bg-sc-accent-soft text-sc-accent-text' : 'sc-btn-ghost'
                }`}
                title={t('studio.hub.importJson')}
              >
                <Upload className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleExportJson()}
                className="p-1.5 rounded-lg sc-btn-ghost"
                title={t('studio.hub.exportJson')}
              >
                <Download className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={async () => onStateChange(await api.refreshTools())}
                className="p-1.5 rounded-lg sc-btn-ghost"
                title={t('tools.refreshTooltip')}
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
            </div>
          }
        />

        {feedback && (
          <div className="px-3 py-2 rounded-[10px] bg-sc-accent-soft border border-sc-accent-border text-[11px] text-sc-accent-text">
            {feedback}
          </div>
        )}

        {showAddForm && (
          <form onSubmit={e => void handleAddUpstream(e)} className="sc-card p-3 space-y-2">
            <div className="grid grid-cols-2 gap-1.5">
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
            <select
              value={newTransport}
              onChange={e => setNewTransport(e.target.value as McpUpstreamConfig['transport'])}
              className="w-full px-2.5 py-1.5 text-[11.5px] sc-input"
            >
              <option value="stdio">stdio (Local CLI)</option>
              <option value="streamable-http">streamable-http</option>
              <option value="sse">sse</option>
              <option value="websocket">websocket</option>
            </select>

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
              className="w-full py-1.5 rounded-[9px] sc-btn-primary text-[11.5px] font-medium"
            >
              {t('studio.hub.saveConnect')}
            </button>
          </form>
        )}

        {showImportBox && (
          <div className="sc-card p-3 space-y-2">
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
              className="w-full py-1.5 rounded-[9px] sc-btn-primary text-[11.5px] font-medium"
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
                  className={`w-[7px] h-[7px] rounded-full shrink-0 ${
                    up.connected
                      ? 'bg-[var(--emerald-solid)] shadow-[0_0_6px_rgba(52,211,153,0.5)]'
                      : up.enabled
                        ? 'bg-[var(--amber-solid)]'
                        : 'bg-sc-faint'
                  }`}
                />
                <span className="font-medium text-sc-text truncate">{up.name}</span>
                <span className="px-1.5 py-[1px] rounded-full bg-sc-active text-sc-muted text-[10px] tabular-nums shrink-0">
                  {up.toolCount}
                </span>
              </div>
              {up.sourceType === 'external' && (
                <button
                  type="button"
                  onClick={async () => onStateChange(await api.removeUpstream(up.id))}
                  className="p-1 rounded-md opacity-45 group-hover:opacity-100 hover:bg-sc-rose-soft text-sc-muted hover:text-sc-rose transition-all"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 3. Tool Catalog */}
      <section className="space-y-2">
        <SectionHeader
          title={t('tools.enabledSummary', { enabled: enabledCount, total: state.tools.length })}
          action={
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={async () => onStateChange(await api.setAllToolsEnabled(true))}
                className="px-2 py-0.5 rounded-md sc-btn-ghost text-[10.5px] font-medium"
              >
                {t('studio.hub.allOn')}
              </button>
              <button
                type="button"
                onClick={async () => onStateChange(await api.setAllToolsEnabled(false))}
                className="px-2 py-0.5 rounded-md sc-btn-ghost text-[10.5px] font-medium"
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
            className="w-full pl-8 pr-7 py-1.5 text-[11.5px] sc-input"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-sc-muted hover:text-sc-text"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="sc-card overflow-hidden">
          {filteredTools.length === 0 ? (
            <div className="py-6 px-3 text-center text-[11px] text-sc-muted">
              {t('studio.hub.noToolsMatch')}
            </div>
          ) : (
            <div className="max-h-[340px] overflow-y-auto divide-y divide-[var(--border-subtle)]">
              {filteredTools.map(tool => (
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
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`font-mono text-[11.5px] font-medium truncate ${
                          tool.enabled ? 'text-sc-text' : 'text-sc-muted'
                        }`}
                      >
                        {tool.name}
                      </span>
                      <span className="text-[9.5px] px-1.5 py-[1px] rounded-md bg-sc-active text-sc-muted shrink-0">
                        {tool.sourceType === 'builtin-webcodex'
                          ? 'webcodex'
                          : tool.sourceType === 'builtin-browser'
                            ? 'preview'
                            : tool.sourceName}
                      </span>
                    </div>
                    {tool.description && (
                      <p className="text-[10.5px] text-sc-muted line-clamp-2 leading-relaxed">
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
      </section>
    </div>
  );
};
