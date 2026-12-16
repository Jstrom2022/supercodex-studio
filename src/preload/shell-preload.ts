// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc/channels';
import type {
  AppPreferences,
  AutomationConfig,
  InjectInstructionPayload,
  LogStreamEntry,
  McpUpstreamConfig,
  MuseAccountAddInput,
  MuseAccountPatchInput,
  MuseGatewayConfig,
  PreviewBrowserConfig,
  PromptConfig,
  RunnerPolicyConfig,
  RuntimeConfig,
  ShellIpcBridgeApi,
  ShellStateSnapshot,
} from '@shared';

const shellApi: ShellIpcBridgeApi = {
  getState: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_GET_STATE),
  onStateUpdated: listener => {
    const wrapped = (_event: Electron.IpcRendererEvent, snapshot: ShellStateSnapshot) => {
      listener(snapshot);
    };
    ipcRenderer.on(IPC_CHANNELS.PUSH_SHELL_STATE_UPDATED, wrapped);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.PUSH_SHELL_STATE_UPDATED, wrapped);
  },
  updatePreferences: (patch: Partial<AppPreferences>) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPDATE_PREFERENCES, patch),
  updateAutomation: (patch: Partial<AutomationConfig>) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPDATE_AUTOMATION, patch),
  updatePrompt: (patch: Partial<PromptConfig>) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPDATE_PROMPT, patch),
  updatePreviewConfig: (patch: Partial<PreviewBrowserConfig>) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPDATE_PREVIEW_CONFIG, patch),
  updateRunnerPolicy: (patch: Partial<RunnerPolicyConfig>) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPDATE_RUNNER_POLICY, patch),
  updateRuntimeConfig: (patch: Partial<RuntimeConfig>) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPDATE_RUNTIME_CONFIG, patch),
  setEmergencyPause: (paused: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_SET_EMERGENCY_PAUSE, paused),
  setModalOpen: (open: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_SET_MODAL_OPEN, open),

  createTab: input => ipcRenderer.invoke(IPC_CHANNELS.SHELL_TAB_CREATE, input),
  activateTab: tabId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_TAB_ACTIVATE, tabId),
  closeTab: tabId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_TAB_CLOSE, tabId),
  navigateTab: (tabId, url) => ipcRenderer.invoke(IPC_CHANNELS.SHELL_TAB_NAVIGATE, tabId, url),
  reloadTab: tabId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_TAB_RELOAD, tabId),
  goBackTab: tabId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_TAB_GO_BACK, tabId),
  goForwardTab: tabId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_TAB_GO_FORWARD, tabId),
  injectInstruction: (payload: InjectInstructionPayload) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_TAB_INJECT_INSTRUCTION, payload),

  togglePreview: visible => ipcRenderer.invoke(IPC_CHANNELS.SHELL_PREVIEW_TOGGLE, visible),
  navigatePreview: url => ipcRenderer.invoke(IPC_CHANNELS.SHELL_PREVIEW_NAVIGATE, url),
  openPreviewTab: url => ipcRenderer.invoke(IPC_CHANNELS.SHELL_PREVIEW_OPEN_TAB, url),
  closePreviewTab: previewTabId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_PREVIEW_CLOSE_TAB, previewTabId),
  activatePreviewTab: previewTabId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_PREVIEW_ACTIVATE_TAB, previewTabId),

  pickAndAddProject: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_PROJECT_PICK_AND_ADD),
  addProjectPath: dirPath => ipcRenderer.invoke(IPC_CHANNELS.SHELL_PROJECT_ADD_PATH, dirPath),
  removeProject: projectId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_PROJECT_REMOVE, projectId),
  setDefaultProject: projectId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_PROJECT_SET_DEFAULT, projectId),
  toggleProjectReadOnly: (projectId, readOnly) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_PROJECT_TOGGLE_READONLY, projectId, readOnly),

  fsListDir: (projectId, relativePath = '') =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_LIST_DIR, projectId, relativePath),
  fsSearchFiles: (projectId, query, limit) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_SEARCH_FILES, projectId, query, limit),
  fsReadFile: (projectId, relativePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_READ_FILE, projectId, relativePath),
  fsWriteFile: (projectId, relativePath, content, options) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_WRITE_FILE, projectId, relativePath, content, options),
  fsCreateEntry: (projectId, relativePath, kind) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_CREATE_ENTRY, projectId, relativePath, kind),
  fsRenameEntry: (projectId, oldRelativePath, newRelativePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_RENAME_ENTRY, projectId, oldRelativePath, newRelativePath),
  fsMoveEntry: (projectId, sourceRelativePath, targetDirRelativePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_MOVE_ENTRY, projectId, sourceRelativePath, targetDirRelativePath),
  fsImportExternal: (projectId, sourcePaths, targetDirRelativePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_IMPORT_EXTERNAL, projectId, sourcePaths, targetDirRelativePath),
  fsStartNativeDrag: (projectId, relativePath) => {
    ipcRenderer.send(IPC_CHANNELS.SHELL_FS_START_NATIVE_DRAG, projectId, relativePath);
  },
  fsBeginChatDrag: (token, projectId, relativePath) => {
    ipcRenderer.send(IPC_CHANNELS.SHELL_FS_BEGIN_CHAT_DRAG, token, projectId, relativePath);
  },
  fsEndChatDrag: (token, immediate = false) => {
    ipcRenderer.send(IPC_CHANNELS.SHELL_FS_END_CHAT_DRAG, token, immediate);
  },
  getPathsForFiles: files => {
    const paths: string[] = [];
    for (const file of files) {
      try {
        const resolvedPath = webUtils.getPathForFile(file);
        if (resolvedPath) paths.push(resolvedPath);
      } catch {
        // Ignore non-disk-backed File instances
      }
    }
    return paths;
  },
  fsDeleteEntry: (projectId, relativePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_DELETE_ENTRY, projectId, relativePath),
  fsRevealInFolder: (projectId, relativePath = '') =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_REVEAL_IN_FOLDER, projectId, relativePath),
  fsOpenExternal: (projectId, relativePath) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_FS_OPEN_EXTERNAL, projectId, relativePath),

  setToolEnabled: (toolName, enabled) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_TOOLS_SET_ENABLED, toolName, enabled),
  setAllToolsEnabled: enabled => ipcRenderer.invoke(IPC_CHANNELS.SHELL_TOOLS_SET_ALL_ENABLED, enabled),
  refreshTools: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_TOOLS_REFRESH),
  upsertUpstream: (upstream: McpUpstreamConfig, secretToken?: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPSTREAM_UPSERT, upstream, secretToken),
  removeUpstream: upstreamId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPSTREAM_REMOVE, upstreamId),
  importUpstreamsJson: jsonText => ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPSTREAM_IMPORT_JSON, jsonText),
  exportUpstreamsJson: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPSTREAM_EXPORT_JSON),

  restartRuntime: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_RUNTIME_RESTART),
  createRemotePairing: clientId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_RUNTIME_CREATE_PAIRING, clientId),
  scanExternalServer: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_RUNTIME_SCAN_EXTERNAL),
  refreshJobs: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_JOBS_REFRESH),
  stopJob: jobId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_JOBS_STOP, jobId),
  refreshRtkStats: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_RTK_REFRESH),
  readLogs: (stream: LogStreamEntry['stream'], maxLines?: number) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_LOGS_READ, stream, maxLines),
  exportDiagnosticsZip: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_LOGS_EXPORT_ZIP),
  detectLegacy: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MIGRATION_DETECT),
  executeMigration: options => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MIGRATION_EXECUTE, options),
  importBrowserCookies: browser => ipcRenderer.invoke(IPC_CHANNELS.SHELL_COOKIES_IMPORT, browser),
  clearAuthCookies: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_COOKIES_CLEAR_AUTH),
  clearWebCache: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_CACHE_CLEAR_WEB),
  openExternalLogin: url => ipcRenderer.invoke(IPC_CHANNELS.SHELL_OPEN_EXTERNAL_LOGIN, url),
  openMacPrivacySettings: pane => ipcRenderer.invoke(IPC_CHANNELS.SHELL_OPEN_MAC_PRIVACY_SETTINGS, pane),
  readLegalDoc: doc => ipcRenderer.invoke(IPC_CHANNELS.SHELL_LEGAL_READ_DOC, doc),
  installUpdateNow: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_UPDATE_INSTALL_NOW),

  updateMuseGatewayConfig: (patch: Partial<MuseGatewayConfig>) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_UPDATE_CONFIG, patch),
  getMuseGatewayApiKey: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_GET_API_KEY),
  setMuseGatewayApiKey: apiKey => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_SET_API_KEY, apiKey),
  rotateMuseGatewayApiKey: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_ROTATE_API_KEY),
  addMuseAccount: (input: MuseAccountAddInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_ADD_ACCOUNT, input),
  captureWorkspaceMuseAccount: label =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_CAPTURE_WORKSPACE_ACCOUNT, label),
  updateMuseAccount: (patch: MuseAccountPatchInput) =>
    ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_UPDATE_ACCOUNT, patch),
  removeMuseAccount: accountId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_REMOVE_ACCOUNT, accountId),
  testMuseAccount: accountId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_TEST_ACCOUNT, accountId),
  keepaliveAllMuseAccounts: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_KEEPALIVE_ALL),
  queryMuseAccountQuota: accountId => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_QUERY_QUOTA, accountId),
  openMuseMediaDir: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_OPEN_MEDIA_DIR),
  clearMuseTasks: () => ipcRenderer.invoke(IPC_CHANNELS.SHELL_MUSE_CLEAR_TASKS),
};

contextBridge.exposeInMainWorld('supercodexShell', shellApi);
