// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { McpToolErrorMeta } from '../mcp/error-classifier';
import type { LanguagePreference } from '../i18n/types';
import type { HostPlatform } from '../instructions/rtkInstructions';
import type { WorkspaceProjectPromptInfo } from '../instructions/workspaceContext';
import type {
  AppPreferences,
  AutomationConfig,
  CookieSyncBrowser,
  McpUpstreamConfig,
  MuseGatewayConfig,
  PreviewBrowserConfig,
  PromptConfig,
  RunnerPolicyConfig,
  RuntimeConfig,
  StudioPersistedConfig,
  WorkspaceProject,
} from '../schemas/config.schema';

export type IpcRole = 'shell' | 'chat' | 'preview';

export interface UnifiedToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  schemaJson: string;
  sourceId: string;
  sourceName: string;
  sourceType: 'builtin-webcodex' | 'builtin-browser' | 'external';
  originalName: string;
  enabled: boolean;
}

export interface UpstreamStatusDto {
  id: string;
  name: string;
  namespace: string;
  transport: McpUpstreamConfig['transport'] | 'builtin';
  enabled: boolean;
  connected: boolean;
  toolCount: number;
  lastError: string | null;
  sourceType: 'builtin-webcodex' | 'builtin-browser' | 'external';
}

export type RuntimeState =
  | 'idle'
  | 'bootstrapping'
  | 'starting-server'
  | 'waiting-server-ready'
  | 'starting-runner'
  | 'ready'
  | 'recovering'
  | 'circuit-broken'
  | 'stopping';

export interface RuntimeStatusDto {
  state: RuntimeState;
  mode: 'embedded' | 'external';
  serverUrl: string | null;
  serverPort: number | null;
  serverPid: number | null;
  runnerPid: number | null;
  serverHealthy: boolean;
  runnerConnected: boolean;
  rtkAvailable: boolean;
  rtkVersion: string | null;
  rtkSource: 'bundled' | 'system' | 'none';
  restartCount: number;
  lastError: string | null;
  hostPlatform: HostPlatform;
  emergencyPaused: boolean;
}

export interface ChatEngineSnapshot {
  connected: boolean;
  runtimeState: RuntimeState;
  emergencyPaused: boolean;
  language: LanguagePreference;
  hostPlatform: HostPlatform;
  tools: UnifiedToolDescriptor[];
  automation: AutomationConfig;
  prompt: PromptConfig;
  defaultProjectId?: string | null;
  defaultProjectName: string | null;
  defaultProjectRef?: string | null;
  authorizedProjects?: WorkspaceProjectPromptInfo[];
}

export interface ChatToolCallRequest {
  name: string;
  args: Record<string, unknown>;
  callId?: string;
}

export interface ChatToolCallResponse {
  ok: boolean;
  result?: unknown;
  error?: string;
  errorMeta?: McpToolErrorMeta | null;
  durationMs: number;
}

export interface ChatTabStateDto {
  id: string;
  siteId: string;
  title: string;
  url: string;
  originUrl?: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  adapterName: string | null;
  loginBlocked?: boolean;
}

export interface PreviewTabStateDto {
  previewTabId: number;
  title: string;
  url: string;
  loading: boolean;
}

export interface PreviewConsoleEntry {
  level: 'warn' | 'error';
  message: string;
  timestamp: number;
  source?: string;
}

export interface TrackedJobDto {
  jobId: string;
  project?: string;
  command?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped' | 'unknown';
  startedAt: number;
  updatedAt: number;
  elapsedMs: number;
  highLoadAlert: boolean;
  stdoutTail: string;
  stderrTail: string;
  exitCode?: number | null;
}

export interface RtkTopCommandDto {
  command: string;
  count: number;
  savedTokens: number;
  avgSavingsPct: number;
}

export interface RtkStatsSummaryDto {
  available: boolean;
  dbPath: string | null;
  totalCommands: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalSavedTokens: number;
  avgSavingsPct: number;
  topCommands: RtkTopCommandDto[];
  recentCommands: Array<{
    timestamp: string;
    originalCmd: string;
    rtkCmd: string;
    savedTokens: number;
    savingsPct: number;
    projectPath: string;
  }>;
  error?: string;
}

export interface LegacyDetectionResult {
  detected: boolean;
  items: Array<{
    id: string;
    kind: 'windows-task' | 'macos-launchagent' | 'linux-systemd' | 'webcodex-config' | 'proxy-config';
    label: string;
    pathOrName: string;
    canImport: boolean;
    canDisable: boolean;
  }>;
  discoveredProjects: string[];
  discoveredMcpCount: number;
}

export interface MigrationReport {
  importedProjects: number;
  importedUpstreams: number;
  disabledServices: string[];
  errors: string[];
}

export interface RemotePairingResult {
  pairingCode: string;
  expiresAt: number;
  command: string;
  serverUrl: string;
  clientId: string;
}

export interface LogStreamEntry {
  stream: 'studio-main' | 'webcodex-server' | 'webcodex-runner' | 'mcp-upstreams';
  line: string;
}

export type MacPrivacySettingsPane = 'files-and-folders' | 'full-disk-access';

export type BrowserCookieImportErrorCode =
  | 'MAC_APP_DATA_DENIED'
  | 'MAC_KEYCHAIN_DENIED'
  | 'DB_NOT_FOUND'
  | 'NO_COOKIES'
  | 'DECRYPT_FAILED'
  | 'EXPIRED'
  | 'READ_ERROR';

export interface ImportBrowserCookiesResultDto {
  ok: boolean;
  importedCount: number;
  message: string;
  profileName?: string;
  errorCode?: BrowserCookieImportErrorCode;
  browserDataDir?: string;
}

export interface CookieSyncStatusDto {
  enabled: boolean;
  browser: CookieSyncBrowser | null;
  profileName: string;
  hasCachedKey: boolean;
  lastSyncedAt: number | null;
  lastUpdatedCount: number;
  lastResult: 'idle' | 'synced' | 'unchanged' | 'signed-out' | 'needs-reauth' | 'error';
  lastError: string | null;
}

export interface MuseQuotaDto {
  plan?: string;
  weeklyUsedPct?: number;
  weeklyReset?: string;
  extraUsedPct?: number;
  extraLeft?: string;
  extraExpires?: string;
  checkedAt?: number;
}

export interface MuseAccountPublicDto {
  id: string;
  label: string;
  source: 'workspace' | 'pool';
  enabled: boolean;
  ok: boolean | null;
  note: string;
  cookieCount: number;
  essentialOk: boolean;
  oneTapReady: boolean;
  oneTapDue: boolean;
  expiresAt: number | null;
  vmlExpiresAt: number | null;
  sessExpiresAt: number | null;
  onetapExpiresAt: number | null;
  expiresEstimated: boolean;
  lastUsed: number | null;
  lastKeepalive: number | null;
  checkedAt: number | null;
  useCount: number;
  quota?: MuseQuotaDto | null;
}

export interface MuseTaskSummaryDto {
  id: string;
  kind: 'image' | 'video';
  status: 'queued' | 'processing' | 'completed' | 'failed';
  progress: number;
  prompt: string;
  createdAt: number;
  updatedAt: number;
  url?: string | null;
  error?: string | null;
}

export interface MuseGatewayStatusDto {
  running: boolean;
  bindHost: '127.0.0.1' | '0.0.0.0';
  port: number | null;
  localBaseUrl: string | null;
  lanBaseUrls: string[];
  hasApiKey: boolean;
  activeRequests: number;
  activeWorkers: number;
  lastError: string | null;
  lastKeepaliveAt: number | null;
  nextKeepaliveAt: number | null;
  keepaliveRunning: boolean;
  lastKeepaliveSummary: string | null;
  lastKeepaliveOk: boolean | null;
  mediaDir: string;
  mediaFileCount: number;
  accounts: MuseAccountPublicDto[];
  recentTasks: MuseTaskSummaryDto[];
}

export interface MuseAccountAddInput {
  label?: string;
  cookieText: string;
}

export interface MuseAccountPatchInput {
  id: string;
  label?: string;
  enabled?: boolean;
  cookieText?: string;
}

export interface ShellStateSnapshot {
  appVersion: string;
  osVersion?: string;
  windowFullScreen?: boolean;
  config: StudioPersistedConfig;
  runtime: RuntimeStatusDto;
  tabs: ChatTabStateDto[];
  activeTabId: string;
  previewTabs: PreviewTabStateDto[];
  activePreviewTabId: number | null;
  upstreams: UpstreamStatusDto[];
  tools: UnifiedToolDescriptor[];
  jobs: TrackedJobDto[];
  rtkStats: RtkStatsSummaryDto;
  legacyDetection: LegacyDetectionResult | null;
  gitBranches: Record<string, string | null>;
  updateReadyVersion: string | null;
  inFlightToolCalls: number;
  cookieSyncStatus: CookieSyncStatusDto;
  museGateway: MuseGatewayStatusDto;
}

export interface InjectInstructionPayload {
  kind: 'compact' | 'full' | 'reminder' | 'attach-file' | 'custom-text' | 'workspace-switch';
  text?: string;
  projectName?: string;
  requestId?: string;
}

export interface ChatInjectResultPayload {
  requestId: string;
  ok: boolean;
  error?: string;
}

export interface ProjectFsEntryDto {
  name: string;
  relativePath: string;
  kind: 'file' | 'directory';
  size: number;
  mtimeMs: number;
  isIgnored: boolean;
}

export interface ProjectFsListResult {
  ok: boolean;
  entries: ProjectFsEntryDto[];
  relativePath: string;
  readOnly: boolean;
  error?: string;
}

export interface ProjectFsSearchMatchDto {
  name: string;
  relativePath: string;
  kind: 'file' | 'directory';
}

export interface ProjectFsSearchResult {
  ok: boolean;
  matches: ProjectFsSearchMatchDto[];
  truncated: boolean;
  error?: string;
}

export interface ProjectFsReadResult {
  ok: boolean;
  relativePath: string;
  kind?: 'text' | 'image' | 'binary' | 'too-large';
  content?: string;
  mimeType?: string;
  size?: number;
  mtimeMs?: number;
  readOnly?: boolean;
  error?: string;
}

export interface ProjectFsWriteResult {
  ok: boolean;
  relativePath: string;
  mtimeMs?: number;
  size?: number;
  conflict?: boolean;
  diskMtimeMs?: number;
  error?: string;
}

export interface ProjectFsMutationResult {
  ok: boolean;
  relativePath?: string;
  error?: string;
}

export interface ProjectFsMoveResult {
  ok: boolean;
  oldRelativePath?: string;
  relativePath?: string;
  renamed?: boolean;
  noop?: boolean;
  error?: string;
}

export interface ProjectFsImportedItemDto {
  sourceName: string;
  relativePath: string;
  kind: 'file' | 'directory';
  renamed: boolean;
}

export interface ProjectFsImportResult {
  ok: boolean;
  imported: ProjectFsImportedItemDto[];
  errors: string[];
}

export const PROJECT_FILE_DRAG_TOKEN_PREFIX = 'supercodex-project-drag:';

export interface ChatProjectDragStateDto {
  token: string;
  projectName: string;
  relativePath: string;
  name: string;
  kind: 'file' | 'directory';
}

export interface ChatProjectFileDropResult {
  ok: boolean;
  projectName?: string;
  relativePath?: string;
  name?: string;
  kind?: 'file' | 'directory';
  mimeType?: string;
  bytesBase64?: string;
  tooLarge?: boolean;
  size?: number;
  error?: string;
}

export const IPC_CHANNELS = {
  // Chat renderer (untrusted AI web pages, minimum privilege)
  CHAT_GET_SNAPSHOT: 'chat:get-snapshot',
  CHAT_CALL_TOOL: 'chat:call-tool',
  CHAT_REPORT_ADAPTER_STATUS: 'chat:report-adapter-status',
  CHAT_INJECT_RESULT: 'chat:inject-result',
  CHAT_DROP_PROJECT_FILE: 'chat:drop-project-file',

  // Preview renderer (isolated local preview sandbox, minimum privilege)
  PREVIEW_CONSOLE_LOG: 'preview:console-log',
  PREVIEW_PAGE_ERROR: 'preview:page-error',

  // Shell renderer (privileged native desktop UI)
  SHELL_GET_STATE: 'shell:get-state',
  SHELL_UPDATE_PREFERENCES: 'shell:update-preferences',
  SHELL_UPDATE_AUTOMATION: 'shell:update-automation',
  SHELL_UPDATE_PROMPT: 'shell:update-prompt',
  SHELL_UPDATE_PREVIEW_CONFIG: 'shell:update-preview-config',
  SHELL_UPDATE_RUNNER_POLICY: 'shell:update-runner-policy',
  SHELL_UPDATE_RUNTIME_CONFIG: 'shell:update-runtime-config',
  SHELL_SET_EMERGENCY_PAUSE: 'shell:set-emergency-pause',
  SHELL_SET_MODAL_OPEN: 'shell:set-modal-open',

  // Tabs & Preview view management
  SHELL_TAB_CREATE: 'shell:tab-create',
  SHELL_TAB_ACTIVATE: 'shell:tab-activate',
  SHELL_TAB_CLOSE: 'shell:tab-close',
  SHELL_TAB_NAVIGATE: 'shell:tab-navigate',
  SHELL_TAB_RELOAD: 'shell:tab-reload',
  SHELL_TAB_GO_BACK: 'shell:tab-go-back',
  SHELL_TAB_GO_FORWARD: 'shell:tab-go-forward',
  SHELL_TAB_INJECT_INSTRUCTION: 'shell:tab-inject-instruction',
  SHELL_PREVIEW_TOGGLE: 'shell:preview-toggle',
  SHELL_PREVIEW_NAVIGATE: 'shell:preview-navigate',
  SHELL_PREVIEW_OPEN_TAB: 'shell:preview-open-tab',
  SHELL_PREVIEW_CLOSE_TAB: 'shell:preview-close-tab',
  SHELL_PREVIEW_ACTIVATE_TAB: 'shell:preview-activate-tab',

  // Projects & Workspace
  SHELL_PROJECT_PICK_AND_ADD: 'shell:project-pick-and-add',
  SHELL_PROJECT_ADD_PATH: 'shell:project-add-path',
  SHELL_PROJECT_REMOVE: 'shell:project-remove',
  SHELL_PROJECT_SET_DEFAULT: 'shell:project-set-default',
  SHELL_PROJECT_TOGGLE_READONLY: 'shell:project-toggle-readonly',

  // Project Local File Explorer & Editor (strictly shell-only)
  SHELL_FS_LIST_DIR: 'shell:fs-list-dir',
  SHELL_FS_SEARCH_FILES: 'shell:fs-search-files',
  SHELL_FS_READ_FILE: 'shell:fs-read-file',
  SHELL_FS_WRITE_FILE: 'shell:fs-write-file',
  SHELL_FS_CREATE_ENTRY: 'shell:fs-create-entry',
  SHELL_FS_RENAME_ENTRY: 'shell:fs-rename-entry',
  SHELL_FS_MOVE_ENTRY: 'shell:fs-move-entry',
  SHELL_FS_IMPORT_EXTERNAL: 'shell:fs-import-external',
  SHELL_FS_START_NATIVE_DRAG: 'shell:fs-start-native-drag',
  SHELL_FS_BEGIN_CHAT_DRAG: 'shell:fs-begin-chat-drag',
  SHELL_FS_END_CHAT_DRAG: 'shell:fs-end-chat-drag',
  SHELL_FS_DELETE_ENTRY: 'shell:fs-delete-entry',
  SHELL_FS_REVEAL_IN_FOLDER: 'shell:fs-reveal-in-folder',
  SHELL_FS_OPEN_EXTERNAL: 'shell:fs-open-external',

  // MCP Hub & Tools
  SHELL_TOOLS_SET_ENABLED: 'shell:tools-set-enabled',
  SHELL_TOOLS_SET_ALL_ENABLED: 'shell:tools-set-all-enabled',
  SHELL_TOOLS_REFRESH: 'shell:tools-refresh',
  SHELL_UPSTREAM_UPSERT: 'shell:upstream-upsert',
  SHELL_UPSTREAM_REMOVE: 'shell:upstream-remove',
  SHELL_UPSTREAM_IMPORT_JSON: 'shell:upstream-import-json',
  SHELL_UPSTREAM_EXPORT_JSON: 'shell:upstream-export-json',

  // Runtime, Jobs, RTK, Logs, Migration, Updates, Legal
  SHELL_RUNTIME_RESTART: 'shell:runtime-restart',
  SHELL_RUNTIME_CREATE_PAIRING: 'shell:runtime-create-pairing',
  SHELL_RUNTIME_SCAN_EXTERNAL: 'shell:runtime-scan-external',
  SHELL_JOBS_REFRESH: 'shell:jobs-refresh',
  SHELL_JOBS_STOP: 'shell:jobs-stop',
  SHELL_RTK_REFRESH: 'shell:rtk-refresh',
  SHELL_LOGS_READ: 'shell:logs-read',
  SHELL_LOGS_EXPORT_ZIP: 'shell:logs-export-zip',
  SHELL_MIGRATION_DETECT: 'shell:migration-detect',
  SHELL_MIGRATION_EXECUTE: 'shell:migration-execute',
  SHELL_COOKIES_IMPORT: 'shell:cookies-import',
  SHELL_COOKIES_CLEAR_AUTH: 'shell:cookies-clear-auth',
  SHELL_CACHE_CLEAR_WEB: 'shell:cache-clear-web',
  SHELL_OPEN_EXTERNAL_LOGIN: 'shell:open-external-login',
  SHELL_OPEN_MAC_PRIVACY_SETTINGS: 'shell:open-mac-privacy-settings',
  SHELL_LEGAL_READ_DOC: 'shell:legal-read-doc',
  SHELL_UPDATE_INSTALL_NOW: 'shell:update-install-now',

  // Muse API Gateway (strictly shell-only)
  SHELL_MUSE_UPDATE_CONFIG: 'shell:muse-update-config',
  SHELL_MUSE_GET_API_KEY: 'shell:muse-get-api-key',
  SHELL_MUSE_SET_API_KEY: 'shell:muse-set-api-key',
  SHELL_MUSE_ROTATE_API_KEY: 'shell:muse-rotate-api-key',
  SHELL_MUSE_ADD_ACCOUNT: 'shell:muse-add-account',
  SHELL_MUSE_CAPTURE_WORKSPACE_ACCOUNT: 'shell:muse-capture-workspace-account',
  SHELL_MUSE_UPDATE_ACCOUNT: 'shell:muse-update-account',
  SHELL_MUSE_REMOVE_ACCOUNT: 'shell:muse-remove-account',
  SHELL_MUSE_TEST_ACCOUNT: 'shell:muse-test-account',
  SHELL_MUSE_KEEPALIVE_ALL: 'shell:muse-keepalive-all',
  SHELL_MUSE_QUERY_QUOTA: 'shell:muse-query-quota',
  SHELL_MUSE_OPEN_MEDIA_DIR: 'shell:muse-open-media-dir',
  SHELL_MUSE_CLEAR_TASKS: 'shell:muse-clear-tasks',

  // Main -> Renderer push channels
  PUSH_CHAT_SNAPSHOT_UPDATED: 'push:chat-snapshot-updated',
  PUSH_CHAT_INJECT_INSTRUCTION: 'push:chat-inject-instruction',
  PUSH_CHAT_PROJECT_DRAG_STATE: 'push:chat-project-drag-state',
  PUSH_SHELL_STATE_UPDATED: 'push:shell-state-updated',
} as const;

export type ChatIpcBridgeApi = {
  getSnapshot: () => Promise<ChatEngineSnapshot>;
  callTool: (req: ChatToolCallRequest) => Promise<ChatToolCallResponse>;
  reportAdapterStatus: (payload: { adapterName: string | null; url: string }) => void;
  reportInjectResult: (payload: ChatInjectResultPayload) => void;
  dropProjectFile: (token: string) => Promise<ChatProjectFileDropResult>;
  onSnapshotUpdated: (listener: (snapshot: ChatEngineSnapshot) => void) => () => void;
  onInjectInstruction: (listener: (payload: InjectInstructionPayload) => void) => () => void;
  onProjectDragStateChanged: (listener: (state: ChatProjectDragStateDto | null) => void) => () => void;
};

export type PreviewIpcBridgeApi = {
  reportConsole: (entry: PreviewConsoleEntry) => void;
  reportPageError: (entry: PreviewConsoleEntry) => void;
};

export type ShellIpcBridgeApi = {
  getState: () => Promise<ShellStateSnapshot>;
  onStateUpdated: (listener: (snapshot: ShellStateSnapshot) => void) => () => void;
  updatePreferences: (patch: Partial<AppPreferences>) => Promise<ShellStateSnapshot>;
  updateAutomation: (patch: Partial<AutomationConfig>) => Promise<ShellStateSnapshot>;
  updatePrompt: (patch: Partial<PromptConfig>) => Promise<ShellStateSnapshot>;
  updatePreviewConfig: (patch: Partial<PreviewBrowserConfig>) => Promise<ShellStateSnapshot>;
  updateRunnerPolicy: (patch: Partial<RunnerPolicyConfig>) => Promise<ShellStateSnapshot>;
  updateRuntimeConfig: (patch: Partial<RuntimeConfig>) => Promise<ShellStateSnapshot>;
  setEmergencyPause: (paused: boolean) => Promise<ShellStateSnapshot>;
  setModalOpen: (open: boolean) => Promise<void>;

  createTab: (input: { siteId?: string; url: string; title?: string }) => Promise<ShellStateSnapshot>;
  activateTab: (tabId: string) => Promise<ShellStateSnapshot>;
  closeTab: (tabId: string) => Promise<ShellStateSnapshot>;
  navigateTab: (tabId: string, url: string) => Promise<ShellStateSnapshot>;
  reloadTab: (tabId: string) => Promise<void>;
  goBackTab: (tabId: string) => Promise<void>;
  goForwardTab: (tabId: string) => Promise<void>;
  injectInstruction: (payload: InjectInstructionPayload) => Promise<{ ok: boolean; error?: string }>;

  togglePreview: (visible?: boolean) => Promise<ShellStateSnapshot>;
  navigatePreview: (url: string) => Promise<ShellStateSnapshot>;
  openPreviewTab: (url: string) => Promise<ShellStateSnapshot>;
  closePreviewTab: (previewTabId: number) => Promise<ShellStateSnapshot>;
  activatePreviewTab: (previewTabId: number) => Promise<ShellStateSnapshot>;

  pickAndAddProject: () => Promise<{ ok: boolean; project?: WorkspaceProject; error?: string; state: ShellStateSnapshot }>;
  addProjectPath: (dirPath: string) => Promise<{ ok: boolean; project?: WorkspaceProject; error?: string; state: ShellStateSnapshot }>;
  removeProject: (projectId: string) => Promise<ShellStateSnapshot>;
  setDefaultProject: (projectId: string) => Promise<ShellStateSnapshot>;
  toggleProjectReadOnly: (projectId: string, readOnly: boolean) => Promise<ShellStateSnapshot>;

  fsListDir: (projectId: string, relativePath?: string) => Promise<ProjectFsListResult>;
  fsSearchFiles: (projectId: string, query: string, limit?: number) => Promise<ProjectFsSearchResult>;
  fsReadFile: (projectId: string, relativePath: string) => Promise<ProjectFsReadResult>;
  fsWriteFile: (
    projectId: string,
    relativePath: string,
    content: string,
    options?: { expectedMtimeMs?: number; force?: boolean },
  ) => Promise<ProjectFsWriteResult>;
  fsCreateEntry: (
    projectId: string,
    relativePath: string,
    kind: 'file' | 'directory',
  ) => Promise<ProjectFsMutationResult>;
  fsRenameEntry: (
    projectId: string,
    oldRelativePath: string,
    newRelativePath: string,
  ) => Promise<ProjectFsMutationResult>;
  fsMoveEntry: (
    projectId: string,
    sourceRelativePath: string,
    targetDirRelativePath: string,
  ) => Promise<ProjectFsMoveResult>;
  fsImportExternal: (
    projectId: string,
    sourcePaths: string[],
    targetDirRelativePath: string,
  ) => Promise<ProjectFsImportResult>;
  fsStartNativeDrag: (projectId: string, relativePath: string) => void;
  fsBeginChatDrag: (token: string, projectId: string, relativePath: string) => void;
  fsEndChatDrag: (token: string, immediate?: boolean) => void;
  getPathsForFiles: (files: File[]) => string[];
  fsDeleteEntry: (projectId: string, relativePath: string) => Promise<ProjectFsMutationResult>;
  fsRevealInFolder: (projectId: string, relativePath?: string) => Promise<ProjectFsMutationResult>;
  fsOpenExternal: (projectId: string, relativePath: string) => Promise<ProjectFsMutationResult>;

  setToolEnabled: (toolName: string, enabled: boolean) => Promise<ShellStateSnapshot>;
  setAllToolsEnabled: (enabled: boolean) => Promise<ShellStateSnapshot>;
  refreshTools: () => Promise<ShellStateSnapshot>;
  upsertUpstream: (upstream: McpUpstreamConfig, secretToken?: string) => Promise<ShellStateSnapshot>;
  removeUpstream: (upstreamId: string) => Promise<ShellStateSnapshot>;
  importUpstreamsJson: (jsonText: string) => Promise<{ imported: number; errors: string[]; state: ShellStateSnapshot }>;
  exportUpstreamsJson: () => Promise<string>;

  restartRuntime: () => Promise<ShellStateSnapshot>;
  createRemotePairing: (clientId?: string) => Promise<RemotePairingResult>;
  scanExternalServer: () => Promise<{ found: boolean; url?: string; tokenAvailable?: boolean }>;
  refreshJobs: () => Promise<ShellStateSnapshot>;
  stopJob: (jobId: string) => Promise<{ ok: boolean; error?: string; state: ShellStateSnapshot }>;
  refreshRtkStats: () => Promise<ShellStateSnapshot>;
  readLogs: (stream: LogStreamEntry['stream'], maxLines?: number) => Promise<string[]>;
  exportDiagnosticsZip: () => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  detectLegacy: () => Promise<LegacyDetectionResult>;
  executeMigration: (options: { importConfig: boolean; disableLegacy: boolean }) => Promise<MigrationReport>;
  importBrowserCookies: (browser: 'chrome' | 'edge') => Promise<ImportBrowserCookiesResultDto>;
  clearAuthCookies: () => Promise<{ ok: boolean; clearedCount: number; message: string }>;
  clearWebCache: () => Promise<{ ok: boolean; clearedBytes: number; message: string }>;
  openExternalLogin: (url?: string) => Promise<{ ok: boolean; url?: string; error?: string }>;
  openMacPrivacySettings: (
    pane: MacPrivacySettingsPane,
  ) => Promise<{ ok: boolean; url?: string; error?: string }>;
  readLegalDoc: (doc: 'LICENSE' | 'LICENSE-UPSTREAM-MIT' | 'THIRD_PARTY_NOTICES.txt') => Promise<string>;
  installUpdateNow: () => Promise<void>;

  updateMuseGatewayConfig: (patch: Partial<MuseGatewayConfig>) => Promise<ShellStateSnapshot>;
  getMuseGatewayApiKey: () => Promise<string>;
  setMuseGatewayApiKey: (apiKey: string) => Promise<{ ok: boolean; apiKey: string; error?: string; state: ShellStateSnapshot }>;
  rotateMuseGatewayApiKey: () => Promise<{ ok: boolean; apiKey: string; state: ShellStateSnapshot }>;
  addMuseAccount: (input: MuseAccountAddInput) => Promise<{ ok: boolean; account?: MuseAccountPublicDto; error?: string; state: ShellStateSnapshot }>;
  captureWorkspaceMuseAccount: (label?: string) => Promise<{ ok: boolean; account?: MuseAccountPublicDto; error?: string; state: ShellStateSnapshot }>;
  updateMuseAccount: (patch: MuseAccountPatchInput) => Promise<{ ok: boolean; account?: MuseAccountPublicDto; error?: string; state: ShellStateSnapshot }>;
  removeMuseAccount: (accountId: string) => Promise<{ ok: boolean; state: ShellStateSnapshot }>;
  testMuseAccount: (accountId: string) => Promise<{ ok: boolean; message: string; state: ShellStateSnapshot }>;
  keepaliveAllMuseAccounts: () => Promise<{ ok: boolean; summary: string; state: ShellStateSnapshot }>;
  queryMuseAccountQuota: (accountId: string) => Promise<{ ok: boolean; quota?: MuseQuotaDto; error?: string; state: ShellStateSnapshot }>;
  openMuseMediaDir: () => Promise<{ ok: boolean; error?: string }>;
  clearMuseTasks: () => Promise<{ ok: boolean; removed: number; state: ShellStateSnapshot }>;
};
