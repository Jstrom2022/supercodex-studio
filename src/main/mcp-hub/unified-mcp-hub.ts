// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import crypto from 'node:crypto';
import {
  McpUpstreamConfigSchema,
  type ChatToolCallResponse,
  type McpUpstreamConfig,
  type UnifiedToolDescriptor,
  type UpstreamStatusDto,
} from '@shared';
import type { PreviewBrowserTools } from '../browser-tools/preview-browser-tools';
import type { JobTracker } from '../runtime/job-tracker';
import type { LogManager } from '../storage/log-manager';
import type { SecretVault } from '../storage/secret-vault';
import { UpstreamClient, type RawUpstreamTool, type ResolvedUpstreamTarget } from './upstream-client';

const BUILTIN_WEBCODEX_ID = 'builtin:webcodex';
const BUILTIN_BROWSER_ID = 'builtin:browser';

export interface RouteTarget {
  sourceId: string;
  sourceType: 'builtin-webcodex' | 'builtin-browser' | 'external';
  originalName: string;
}

export interface CatalogBuildInput {
  builtinWebCodexTools: RawUpstreamTool[];
  browserTools: UnifiedToolDescriptor[];
  externalUpstreams: Array<{
    id: string;
    name: string;
    namespace: string;
    tools: RawUpstreamTool[];
  }>;
  disabledTools: Set<string>;
}

/**
 * Pure deterministic tool catalog & O(1) routing table builder:
 * 1. Built-in WebCodex tools always keep unprefixed canonical names (`list_projects`, `read_files`, `run_shell`, ...).
 * 2. Built-in Preview Browser tools always keep canonical `browser_*` names.
 * 3. External upstream tools keep their original name ONLY when there is zero collision with
 *    any built-in tool or another external upstream AND the user did not force a namespace conflict;
 *    otherwise they receive a deterministic `<namespace>__<toolName>` name.
 */
export function buildUnifiedToolCatalog(input: CatalogBuildInput): {
  tools: UnifiedToolDescriptor[];
  routeTable: Map<string, RouteTarget>;
} {
  const tools: UnifiedToolDescriptor[] = [];
  const routeTable = new Map<string, RouteTarget>();
  const takenNames = new Set<string>();

  // 1. Built-in WebCodex (highest priority, unprefixed)
  for (const t of input.builtinWebCodexTools) {
    if (takenNames.has(t.name)) continue;
    takenNames.add(t.name);
    tools.push({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      schemaJson: JSON.stringify(t.inputSchema),
      sourceId: BUILTIN_WEBCODEX_ID,
      sourceName: 'WebCodex (Embedded)',
      sourceType: 'builtin-webcodex',
      originalName: t.name,
      enabled: !input.disabledTools.has(t.name),
    });
    routeTable.set(t.name, {
      sourceId: BUILTIN_WEBCODEX_ID,
      sourceType: 'builtin-webcodex',
      originalName: t.name,
    });
  }

  // 2. Built-in Preview Browser tools
  for (const bt of input.browserTools) {
    if (takenNames.has(bt.name)) continue;
    takenNames.add(bt.name);
    tools.push({
      ...bt,
      enabled: !input.disabledTools.has(bt.name),
    });
    routeTable.set(bt.name, {
      sourceId: BUILTIN_BROWSER_ID,
      sourceType: 'builtin-browser',
      originalName: bt.originalName,
    });
  }

  // Count collisions across external upstreams
  const externalNameCount = new Map<string, number>();
  for (const ext of input.externalUpstreams) {
    for (const t of ext.tools) {
      externalNameCount.set(t.name, (externalNameCount.get(t.name) ?? 0) + 1);
    }
  }

  // 3. External upstreams (deterministic collision resolution)
  for (const ext of input.externalUpstreams) {
    const safeNs = ext.namespace.replace(/[^a-zA-Z0-9_-]/g, '_');
    for (const t of ext.tools) {
      const collides = takenNames.has(t.name) || (externalNameCount.get(t.name) ?? 0) > 1;
      let exposedName = collides ? `${safeNs}__${t.name}` : t.name;
      let suffix = 2;
      while (takenNames.has(exposedName)) {
        exposedName = `${safeNs}_${suffix}__${t.name}`;
        suffix += 1;
      }
      takenNames.add(exposedName);

      tools.push({
        name: exposedName,
        description: t.description,
        inputSchema: t.inputSchema,
        schemaJson: JSON.stringify(t.inputSchema),
        sourceId: ext.id,
        sourceName: ext.name,
        sourceType: 'external',
        originalName: t.name,
        enabled: !input.disabledTools.has(exposedName),
      });
      routeTable.set(exposedName, {
        sourceId: ext.id,
        sourceType: 'external',
        originalName: t.name,
      });
    }
  }

  return { tools, routeTable };
}

/**
 * Parses standard Claude Desktop / Cursor / CrewDispatch `mcp-config.json` (`{ "mcpServers": { ... } }`)
 * into validated `McpUpstreamConfig` objects plus optional extracted bearer secrets.
 */
export function parseStandardMcpConfigJson(rawJson: string): {
  upstreams: Array<{ config: McpUpstreamConfig; secretToken?: string }>;
  errors: string[];
} {
  const errors: string[] = [];
  const upstreams: Array<{ config: McpUpstreamConfig; secretToken?: string }> = [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      upstreams: [],
      errors: [`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`],
    };
  }

  const root =
    parsed && typeof parsed === 'object' && 'mcpServers' in parsed
      ? (parsed as { mcpServers: Record<string, unknown> }).mcpServers
      : (parsed as Record<string, unknown>);

  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    return { upstreams: [], errors: ['Expected an object containing "mcpServers".'] };
  }

  for (const [serverKey, rawEntry] of Object.entries(root)) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      errors.push(`Skipping "${serverKey}": entry is not an object.`);
      continue;
    }
    const entry = rawEntry as Record<string, unknown>;
    const namespace = serverKey.replace(/[^a-zA-Z0-9_-]/g, '_') || `mcp_${crypto.randomBytes(2).toString('hex')}`;
    const id = `ext:${namespace.toLowerCase()}`;

    const rawUrl = typeof entry.url === 'string' ? entry.url.trim() : undefined;
    const rawCommand = typeof entry.command === 'string' ? entry.command.trim() : undefined;
    const explicitType = String(entry.type ?? entry.transport ?? '').toLowerCase();

    let transport: McpUpstreamConfig['transport'];
    if (explicitType === 'sse') {
      transport = 'sse';
    } else if (explicitType === 'ws' || explicitType === 'websocket') {
      transport = 'websocket';
    } else if (explicitType === 'streamable-http' || explicitType === 'http') {
      transport = 'streamable-http';
    } else if (rawCommand) {
      transport = 'stdio';
    } else if (rawUrl) {
      transport = rawUrl.startsWith('ws://') || rawUrl.startsWith('wss://') ? 'websocket' : 'streamable-http';
    } else {
      errors.push(`Skipping "${serverKey}": neither command nor url provided.`);
      continue;
    }

    let secretToken: string | undefined;
    const headers: Record<string, string> = {};
    if (entry.headers && typeof entry.headers === 'object' && !Array.isArray(entry.headers)) {
      for (const [k, v] of Object.entries(entry.headers as Record<string, unknown>)) {
        if (typeof v !== 'string') continue;
        if (k.toLowerCase() === 'authorization' && /^Bearer\s+/i.test(v)) {
          secretToken = v.replace(/^Bearer\s+/i, '').trim();
        } else {
          headers[k] = v;
        }
      }
    }

    const candidate: McpUpstreamConfig = {
      id,
      name: serverKey,
      namespace,
      transport,
      enabled: entry.disabled === true ? false : true,
      ...(rawCommand ? { command: rawCommand } : {}),
      ...(Array.isArray(entry.args) ? { args: entry.args.map(String) } : {}),
      ...(typeof entry.cwd === 'string' && entry.cwd.trim() ? { cwd: entry.cwd.trim() } : {}),
      ...(entry.env && typeof entry.env === 'object' && !Array.isArray(entry.env)
        ? {
            env: Object.fromEntries(
              Object.entries(entry.env as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
            ),
          }
        : {}),
      ...(rawUrl ? { url: rawUrl } : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(secretToken ? { hasSecretAuth: true } : {}),
    };

    const validated = McpUpstreamConfigSchema.safeParse(candidate);
    if (!validated.success) {
      errors.push(`Skipping "${serverKey}": ${validated.error.issues[0]?.message ?? 'validation failed'}`);
      continue;
    }

    upstreams.push({ config: validated.data, secretToken });
  }

  return { upstreams, errors };
}

export function exportStandardMcpConfigJson(upstreams: McpUpstreamConfig[]): string {
  const mcpServers: Record<string, Record<string, unknown>> = {};
  for (const u of upstreams) {
    const entry: Record<string, unknown> = {
      type: u.transport,
    };
    if (u.transport === 'stdio') {
      entry.command = u.command ?? '';
      if (u.args?.length) entry.args = u.args;
      if (u.cwd) entry.cwd = u.cwd;
      if (u.env && Object.keys(u.env).length > 0) entry.env = u.env;
    } else {
      entry.url = u.url ?? '';
      if (u.headers && Object.keys(u.headers).length > 0) entry.headers = u.headers;
    }
    if (!u.enabled) entry.disabled = true;
    mcpServers[u.name] = entry;
  }
  return JSON.stringify({ mcpServers }, null, 2) + '\n';
}

export interface ResolvedWorkspaceProjectRef {
  id: string;
  name: string;
  ref: string;
  path: string;
  isDefault: boolean;
  readOnly: boolean;
}

export interface WorkspaceRoutingContext {
  activeProject: ResolvedWorkspaceProjectRef | null;
  projects: ResolvedWorkspaceProjectRef[];
}

const DEFAULT_PROJECT_PLACEHOLDERS = new Set(['', '.', './', 'default', 'current', 'active']);

/**
 * Resolves and defaults the `project` (or `project_id`) argument on built-in WebCodex tools:
 * 1. If omitted or set to a placeholder (e.g. "", ".", "current"), injects the user's selected working directory.
 * 2. If the model supplies a project folder name, bare project id, or path matching an authorized project,
 *    normalizes it to the canonical WebCodex project ref (preferring the active project on name collision).
 * 3. Explicit refs to other authorized projects are preserved untouched.
 */
export function resolveWebCodexProjectArgs(
  inputSchema: Record<string, unknown> | undefined,
  args: Record<string, unknown>,
  workspace: WorkspaceRoutingContext | undefined,
): Record<string, unknown> {
  if (!workspace || workspace.projects.length === 0) return args;
  const props =
    inputSchema && typeof inputSchema.properties === 'object' && inputSchema.properties !== null
      ? (inputSchema.properties as Record<string, unknown>)
      : null;
  if (!props) return args;

  const projectField = 'project' in props ? 'project' : 'project_id' in props ? 'project_id' : null;
  if (!projectField) return args;

  const active = workspace.activeProject ?? workspace.projects[0] ?? null;
  const raw = args[projectField];

  if (raw === undefined || raw === null) {
    return active ? { ...args, [projectField]: active.ref } : args;
  }

  if (typeof raw !== 'string') return args;
  const trimmed = raw.trim();

  if (DEFAULT_PROJECT_PLACEHOLDERS.has(trimmed.toLowerCase())) {
    return active ? { ...args, [projectField]: active.ref } : args;
  }

  // Already an exact canonical ref
  if (workspace.projects.some(p => p.ref === trimmed)) {
    return args;
  }

  // Match by exact id or exact path
  const byIdOrPath = workspace.projects.find(p => p.id === trimmed || p.path === trimmed);
  if (byIdOrPath) {
    return { ...args, [projectField]: byIdOrPath.ref };
  }

  // Match by project folder name (case-insensitive); prefer active project when multiple share a name
  const lower = trimmed.toLowerCase();
  const byName = workspace.projects.filter(p => p.name.toLowerCase() === lower);
  if (byName.length > 0) {
    const chosen = (active && byName.find(p => p.id === active.id)) || byName[0]!;
    return { ...args, [projectField]: chosen.ref };
  }

  return args;
}

/**
 * Appends a separate MCP text block to `list_projects` results identifying the user's selected
 * active working directory without mutating the original JSON payload block.
 */
export function annotateListProjectsResult(
  result: unknown,
  activeProject: ResolvedWorkspaceProjectRef | null | undefined,
): unknown {
  if (!activeProject) return result;

  const note = `[SuperCodex Studio Active Working Directory]\nCurrent selected working directory: "${activeProject.name}" (project ref: "${activeProject.ref}", id: "${activeProject.id}"${activeProject.readOnly ? ', read-only' : ''}). Use this project by default unless the user explicitly asks about another project.`;

  if (result && typeof result === 'object' && Array.isArray((result as { content?: unknown }).content)) {
    const existing = (result as { content: unknown[] }).content;
    return {
      ...(result as Record<string, unknown>),
      content: [...existing, { type: 'text', text: note }],
    };
  }

  if (typeof result === 'string') {
    return `${result}\n\n${note}`;
  }

  return result;
}

export interface UnifiedMcpHubOptions {
  vault: SecretVault;
  logManager: LogManager;
  previewBrowserTools: PreviewBrowserTools;
  getChildEnv: () => Promise<NodeJS.ProcessEnv>;
  getDisabledTools: () => string[];
  getExternalUpstreams: () => McpUpstreamConfig[];
  getWorkspaceContext?: () => WorkspaceRoutingContext;
  onCatalogChanged?: () => void;
}

/**
 * Multi-upstream MCP Hub aggregating:
 * 1. Embedded/External WebCodex (`builtin:webcodex`)
 * 2. Isolated Preview Browser 12 tools (`builtin:browser`)
 * 3. User-configured external MCP servers (`stdio` / `streamable-http` / `sse` / `websocket`)
 */
export class UnifiedMcpHub {
  private readonly opts: UnifiedMcpHubOptions;
  private webcodexClient: UpstreamClient | null = null;
  private readonly externalClients = new Map<string, UpstreamClient>();
  private catalog: UnifiedToolDescriptor[] = [];
  private routeTable = new Map<string, RouteTarget>();
  private inFlightToolCalls = 0;
  private jobTracker: JobTracker | null = null;

  constructor(opts: UnifiedMcpHubOptions) {
    this.opts = opts;
    this.rebuildCatalog();
  }

  attachJobTracker(tracker: JobTracker): void {
    this.jobTracker = tracker;
  }

  getInFlightToolCalls(): number {
    return this.inFlightToolCalls;
  }

  getTools(): UnifiedToolDescriptor[] {
    return this.catalog;
  }

  isPrimaryConnected(): boolean {
    return Boolean(this.webcodexClient?.isConnected()) || this.catalog.length > 0;
  }

  getUpstreamStatuses(): UpstreamStatusDto[] {
    const list: UpstreamStatusDto[] = [];

    list.push({
      id: BUILTIN_WEBCODEX_ID,
      name: 'WebCodex Runtime',
      namespace: 'webcodex',
      transport: 'streamable-http',
      enabled: true,
      connected: Boolean(this.webcodexClient?.isConnected()),
      toolCount: this.webcodexClient?.getCachedTools().length ?? 0,
      lastError: this.webcodexClient?.getLastError() ?? null,
      sourceType: 'builtin-webcodex',
    });

    const browserTools = this.opts.previewBrowserTools.getToolDescriptors(new Set());
    list.push({
      id: BUILTIN_BROWSER_ID,
      name: 'Preview Browser',
      namespace: 'browser',
      transport: 'builtin',
      enabled: browserTools.length > 0,
      connected: browserTools.length > 0,
      toolCount: browserTools.length,
      lastError: null,
      sourceType: 'builtin-browser',
    });

    for (const cfg of this.opts.getExternalUpstreams()) {
      const client = this.externalClients.get(cfg.id);
      list.push({
        id: cfg.id,
        name: cfg.name,
        namespace: cfg.namespace,
        transport: cfg.transport,
        enabled: cfg.enabled,
        connected: Boolean(client?.isConnected()),
        toolCount: client?.getCachedTools().length ?? 0,
        lastError: client?.getLastError() ?? null,
        sourceType: 'external',
      });
    }

    return list;
  }

  async connectBuiltinWebCodex(endpoint: {
    mcpUrl: string;
    bearerToken: string;
    mode: 'embedded' | 'external';
  }): Promise<void> {
    if (this.webcodexClient) {
      await this.webcodexClient.disconnect();
      this.webcodexClient = null;
    }

    const headers: Record<string, string> = {
      'X-WebCodex-MCP-Surface': 'cli',
    };
    if (endpoint.bearerToken) {
      headers.Authorization = `Bearer ${endpoint.bearerToken}`;
    }

    const target: ResolvedUpstreamTarget = {
      id: BUILTIN_WEBCODEX_ID,
      name: endpoint.mode === 'embedded' ? 'WebCodex (Embedded)' : 'WebCodex (External)',
      namespace: 'webcodex',
      sourceType: 'builtin-webcodex',
      transport: 'streamable-http',
      enabled: true,
      url: endpoint.mcpUrl,
      headers,
    };

    this.webcodexClient = new UpstreamClient({
      target,
      logManager: this.opts.logManager,
      getChildEnv: this.opts.getChildEnv,
    });
    await this.webcodexClient.connect();
    this.rebuildCatalog();
  }

  async syncExternalUpstreams(): Promise<void> {
    const configs = this.opts.getExternalUpstreams();
    const desiredIds = new Set(configs.map(c => c.id));

    // Disconnect removed upstreams
    for (const [id, client] of this.externalClients.entries()) {
      if (!desiredIds.has(id)) {
        await client.disconnect();
        this.externalClients.delete(id);
      }
    }

    // Reconnect enabled upstreams
    for (const cfg of configs) {
      const prev = this.externalClients.get(cfg.id);
      if (prev) {
        await prev.disconnect();
        this.externalClients.delete(cfg.id);
      }
      if (!cfg.enabled) continue;

      const secret = this.opts.vault.get(`mcp-upstream:${cfg.id}:token`);
      const headers: Record<string, string> = { ...(cfg.headers ?? {}) };
      if (secret && !headers.Authorization) {
        headers.Authorization = `Bearer ${secret}`;
      }

      const client = new UpstreamClient({
        target: {
          id: cfg.id,
          name: cfg.name,
          namespace: cfg.namespace,
          sourceType: 'external',
          transport: cfg.transport,
          enabled: cfg.enabled,
          url: cfg.url,
          headers,
          command: cfg.command,
          args: cfg.args,
          cwd: cfg.cwd,
          env: cfg.env,
        },
        logManager: this.opts.logManager,
        getChildEnv: this.opts.getChildEnv,
      });

      this.externalClients.set(cfg.id, client);
      await client.connect();
    }

    this.rebuildCatalog();
  }

  async refreshAllTools(): Promise<void> {
    if (this.webcodexClient?.isConnected()) {
      try {
        await this.webcodexClient.refreshTools();
      } catch (err) {
        this.opts.logManager.warn('mcp-upstreams', `Failed to refresh WebCodex tools: ${String(err)}`);
      }
    }
    for (const client of this.externalClients.values()) {
      if (client.isConnected()) {
        try {
          await client.refreshTools();
        } catch {
          // isolate single upstream failure
        }
      }
    }
    this.rebuildCatalog();
  }

  rebuildCatalog(): void {
    const disabledSet = new Set(this.opts.getDisabledTools());
    const builtinWebCodexTools = this.webcodexClient?.isConnected()
      ? this.webcodexClient.getCachedTools()
      : [];
    const browserTools = this.opts.previewBrowserTools.getToolDescriptors(disabledSet);

    const externalUpstreams = this.opts
      .getExternalUpstreams()
      .filter(u => u.enabled)
      .map(u => ({
        id: u.id,
        name: u.name,
        namespace: u.namespace,
        tools: this.externalClients.get(u.id)?.getCachedTools() ?? [],
      }));

    const { tools, routeTable } = buildUnifiedToolCatalog({
      builtinWebCodexTools,
      browserTools,
      externalUpstreams,
      disabledTools: disabledSet,
    });

    this.catalog = tools;
    this.routeTable = routeTable;
    this.opts.onCatalogChanged?.();
  }

  /**
   * Direct helper used by `JobTracker` to call built-in WebCodex tools (`observe_jobs` / `stop_job`).
   */
  async callBuiltinTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.webcodexClient?.isConnected()) {
      throw new Error('Embedded WebCodex client is not connected.');
    }
    const res = await this.webcodexClient.callTool(name, args);
    if (!res.ok) {
      throw new Error(res.error || `Builtin tool ${name} failed`);
    }
    return res.result;
  }

  async callTool(exposedName: string, args: Record<string, unknown>): Promise<ChatToolCallResponse> {
    const start = Date.now();
    const disabledSet = new Set(this.opts.getDisabledTools());
    if (disabledSet.has(exposedName)) {
      return {
        ok: false,
        error: `Tool "${exposedName}" is currently disabled in SuperCodex Studio.`,
        durationMs: Date.now() - start,
      };
    }

    const route = this.routeTable.get(exposedName);
    if (!route) {
      return {
        ok: false,
        error: `Unknown tool "${exposedName}". Call tool_lookup to list available tools.`,
        durationMs: Date.now() - start,
      };
    }

    this.inFlightToolCalls += 1;
    try {
      if (route.sourceType === 'builtin-browser') {
        const result = await this.opts.previewBrowserTools.executeTool(route.originalName, args);
        return {
          ok: true,
          result,
          durationMs: Date.now() - start,
        };
      }

      const client =
        route.sourceType === 'builtin-webcodex'
          ? this.webcodexClient
          : this.externalClients.get(route.sourceId);

      if (!client) {
        return {
          ok: false,
          error: `MCP upstream "${route.sourceId}" is not available.`,
          durationMs: Date.now() - start,
        };
      }

      let effectiveArgs = args;
      const workspaceCtx =
        route.sourceType === 'builtin-webcodex' ? this.opts.getWorkspaceContext?.() : undefined;

      if (route.sourceType === 'builtin-webcodex' && workspaceCtx) {
        const descriptor = this.catalog.find(t => t.name === exposedName);
        effectiveArgs = resolveWebCodexProjectArgs(descriptor?.inputSchema, args, workspaceCtx);
      }

      const response = await client.callTool(route.originalName, effectiveArgs);
      if (response.ok && route.sourceType === 'builtin-webcodex') {
        if (route.originalName === 'list_projects' && workspaceCtx?.activeProject) {
          response.result = annotateListProjectsResult(response.result, workspaceCtx.activeProject);
        }
        this.jobTracker?.observeToolExecution(route.originalName, effectiveArgs, response.result);
      }
      return response;
    } finally {
      this.inFlightToolCalls = Math.max(0, this.inFlightToolCalls - 1);
    }
  }

  async dispose(): Promise<void> {
    const disconnects: Promise<void>[] = [];
    if (this.webcodexClient) {
      disconnects.push(this.webcodexClient.disconnect());
      this.webcodexClient = null;
    }
    for (const client of this.externalClients.values()) {
      disconnects.push(client.disconnect());
    }
    this.externalClients.clear();
    await Promise.allSettled(disconnects);
  }
}
