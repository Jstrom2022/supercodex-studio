// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  app,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  session,
  shell,
  Tray,
} from 'electron';
import {
  buildActiveWorkspaceSwitchNotice,
  BUILTIN_AI_SITES,
  IPC_CHANNELS,
  McpUpstreamConfigSchema,
  translateForLocale,
  type AppPreferences,
  type AutomationConfig,
  type ChatEngineSnapshot,
  type ChatInjectResultPayload,
  type ChatToolCallRequest,
  type InjectInstructionPayload,
  type LegacyDetectionResult,
  type LogStreamEntry,
  type MacPrivacySettingsPane,
  type McpUpstreamConfig,
  type MuseAccountAddInput,
  type MuseAccountPatchInput,
  type MuseGatewayConfig,
  type PreviewBrowserConfig,
  type PreviewConsoleEntry,
  type PromptConfig,
  type RtkStatsSummaryDto,
  type RunnerPolicyConfig,
  type RuntimeConfig,
  type ShellStateSnapshot,
  type WorkspaceProject,
} from '@shared';
import { PreviewBrowserTools } from './browser-tools/preview-browser-tools';
import { IpcRouter } from './ipc/ipc-router';
import {
  exportStandardMcpConfigJson,
  parseStandardMcpConfigJson,
  UnifiedMcpHub,
} from './mcp-hub/unified-mcp-hub';
import { LegacyMigrator } from './migration/legacy-migrator';
import { MuseGatewayService } from './muse-gateway/muse-gateway-service';
import { createEmptyRtkSummary, RtkStatsReader } from './rtk/rtk-stats-reader';
import { readGitBranch, validateProjectPath } from './runtime/config-renderer';
import { JobTracker } from './runtime/job-tracker';
import { ProcessGuard } from './runtime/process-guard';
import { RuntimeSupervisor } from './runtime/runtime-supervisor';
import { getHostPlatform, resolveStudioAppPaths } from './storage/app-paths';
import { ConfigStore } from './storage/config-store';
import { LogManager } from './storage/log-manager';
import { SecretVault } from './storage/secret-vault';
import {
  buildCleanChromeUserAgent,
  buildMacPrivacySettingsUrl,
  clearAuthSessionCookies,
  clearWorkspaceWebCache,
  configureAiWorkspaceSession,
  configurePreviewSandboxSession,
  importSystemBrowserCookies,
} from './window/clean-session';
import { CookieSyncManager } from './window/cookie-sync-manager';
import { ChatTabRegistry, PreviewTabRegistry } from './window/tab-manager';
import { buildTrayMenuTemplate, resolveMainLocale } from './window/tray-menu';
import { WorkspaceWindow } from './window/workspace-window';
import {
  createProjectEntry,
  deleteProjectEntry,
  importExternalEntries,
  listProjectDirectory,
  moveProjectEntry,
  readProjectFile,
  readProjectFileForAttachment,
  renameProjectEntry,
  resolveSafeProjectPath,
  searchProjectFiles,
  writeProjectFile,
} from './workspace/project-fs';

// Valid 16x16 semi-transparent slate badge PNG used as guaranteed non-empty macOS startDrag fallback
const FALLBACK_DRAG_ICON_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKUlEQVR42mP8z8DwH4b/MzAw/Ifi/4wMDAwMjAwMjP8ZGBj+jxoAAwMAnqQICw1P1X8AAAAASUVORK5CYII=';

// Enable native Wayland auto-detection on Linux desktops while keeping X11 fallback
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
}

// Keep Chromium user-facing browser behavior clean before any session/view initializes:
// prevent AutomationControlled blink feature flag and strip Electron/app name from fallback UA.
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
// Cap Chromium HTTP disk cache per partition to prevent unbounded userData growth
app.commandLine.appendSwitch('disk-cache-size', String(150 * 1024 * 1024));
app.userAgentFallback = buildCleanChromeUserAgent();

// Honor SUPERCODEX_USER_DATA_DIR early (before single-instance lock & session creation)
if (process.env.SUPERCODEX_USER_DATA_DIR?.trim()) {
  const customUserData = path.resolve(process.env.SUPERCODEX_USER_DATA_DIR.trim());
  fs.mkdirSync(customUserData, { recursive: true, mode: 0o700 });
  app.setPath('userData', customUserData);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let isQuitting = false;
let shutdownPromise: Promise<void> | null = null;
let workspaceWindow: WorkspaceWindow | null = null;
let tray: Tray | null = null;
let updateReadyVersion: string | null = null;

function applyAutoLaunchSetting(enabled: boolean): void {
  if (process.platform === 'linux') {
    const autostartDir = path.join(os.homedir(), '.config', 'autostart');
    const desktopFile = path.join(autostartDir, 'supercodex-studio.desktop');
    try {
      if (enabled) {
        fs.mkdirSync(autostartDir, { recursive: true });
        const content = [
          '[Desktop Entry]',
          'Type=Application',
          'Name=SuperCodex Studio',
          `Exec=${process.execPath}`,
          'Hidden=false',
          'NoDisplay=false',
          'X-GNOME-Autostart-enabled=true',
          '',
        ].join('\n');
        fs.writeFileSync(desktopFile, content, 'utf8');
      } else if (fs.existsSync(desktopFile)) {
        fs.unlinkSync(desktopFile);
      }
    } catch {
      // Ignore autostart file errors on restricted Linux sandboxes
    }
    return;
  }

  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      openAsHidden: false,
    });
  } catch {
    // Unsupported in dev/unsigned contexts
  }
}

function resolveLegalDocPath(
  resourcesDir: string,
  doc: 'LICENSE' | 'LICENSE-UPSTREAM-MIT' | 'THIRD_PARTY_NOTICES.txt',
): string | null {
  const candidates = [
    path.join(resourcesDir, doc),
    path.resolve(process.cwd(), doc),
    path.resolve(__dirname, '../../', doc),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function bootstrapApplication(): Promise<void> {
  const paths = resolveStudioAppPaths(app.getPath('userData'));
  const logManager = new LogManager(paths.logsDir);
  const configStore = new ConfigStore(paths.configFile);
  const vault = new SecretVault(paths.secretsFile);
  const processGuard = new ProcessGuard(logManager);
  const ipcRouter = new IpcRouter({ ipcMain, logManager });
  const rtkStatsReader = new RtkStatsReader();
  const legacyMigrator = new LegacyMigrator(logManager);

  let cachedRtkStats: RtkStatsSummaryDto = createEmptyRtkSummary();
  let cachedLegacyDetection: LegacyDetectionResult | null = null;

  logManager.info(
    'studio-main',
    `Starting SuperCodex Studio v${app.getVersion()} (${process.platform}/${process.arch}, userData=${paths.userDataDir})`,
  );

  // Configure isolated Chromium session partitions
  const aiSession = session.fromPartition('persist:ai-workspace');
  const previewSession = session.fromPartition('persist:preview-sandbox');
  const cleanUa = configureAiWorkspaceSession(aiSession, logManager);
  configurePreviewSandboxSession(previewSession, logManager);

  const preloadDir = path.join(__dirname, '../preload');
  const shellPreloadPath = path.join(preloadDir, 'shell-preload.cjs');
  const chatPreloadPath = path.join(preloadDir, 'chat-preload.cjs');
  const previewPreloadPath = path.join(preloadDir, 'preview-preload.cjs');
  const rendererHtmlPath = path.join(__dirname, '../renderer/index.html');
  const rendererUrl = process.env.ELECTRON_RENDERER_URL;

  const iconCandidate = path.join(paths.resourcesDir, 'icons', 'icon.png');
  const iconPath = fs.existsSync(iconCandidate) ? iconCandidate : undefined;

  // Pre-cache a non-empty NativeImage synchronously for OS startDrag (mandatory on macOS)
  let nativeDragIcon = nativeImage.createFromDataURL(FALLBACK_DRAG_ICON_DATA_URL);
  if (iconPath) {
    try {
      const loaded = nativeImage.createFromPath(iconPath);
      if (!loaded.isEmpty()) {
        nativeDragIcon = loaded.resize({ width: 32, height: 32 });
      }
    } catch {
      // Keep fallback data URL image
    }
  }

  interface PendingChatDragSession {
    token: string;
    projectId: string;
    projectName: string;
    relativePath: string;
    name: string;
    kind: 'file' | 'directory';
    expiresAt: number;
    cleanupTimer: NodeJS.Timeout;
  }
  const pendingChatDragSessions = new Map<string, PendingChatDragSession>();
  let activeChatDragToken: string | null = null;
  let clearBroadcastTimer: NodeJS.Timeout | null = null;

  const clearPendingChatDragSession = (token: string, broadcastNullIfActive: boolean) => {
    const sessionRecord = pendingChatDragSessions.get(token);
    if (sessionRecord) {
      clearTimeout(sessionRecord.cleanupTimer);
      pendingChatDragSessions.delete(token);
    }
    if (activeChatDragToken === token) {
      activeChatDragToken = null;
      if (broadcastNullIfActive) {
        chatTabs.broadcastProjectDragState(null);
      }
    }
  };

  if (process.platform === 'darwin' && !app.isPackaged && iconPath && app.dock) {
    try {
      const dockImg = nativeImage.createFromPath(iconPath);
      if (!dockImg.isEmpty()) {
        app.dock.setIcon(dockImg);
      }
    } catch {
      // Ignore dock icon errors in headless/dev environments
    }
  }

  let broadcastScheduled = false;
  const scheduleBroadcast = () => {
    if (broadcastScheduled) return;
    broadcastScheduled = true;
    queueMicrotask(() => {
      broadcastScheduled = false;
      broadcastAllStates();
    });
  };

  // Forward declarations resolved once registries & hub are instantiated
  // eslint-disable-next-line prefer-const
  let chatTabs!: ChatTabRegistry;
  // eslint-disable-next-line prefer-const
  let previewTabs!: PreviewTabRegistry;
  // eslint-disable-next-line prefer-const
  let runtimeSupervisor!: RuntimeSupervisor;
  // eslint-disable-next-line prefer-const
  let mcpHub!: UnifiedMcpHub;
  // eslint-disable-next-line prefer-const
  let jobTracker!: JobTracker;
  // eslint-disable-next-line prefer-const
  let cookieSyncManager!: CookieSyncManager;
  // eslint-disable-next-line prefer-const
  let museGateway!: MuseGatewayService;

  const getResolvedWorkspaceContext = () => {
    const cfg = configStore.get();
    const deviceId = runtimeSupervisor.getDeviceId();
    const projects = cfg.projects.map(p => ({
      id: p.id,
      name: p.name,
      path: p.path,
      ref: deviceId ? `${deviceId}:${p.id}` : p.id,
      isDefault: p.isDefault,
      readOnly: p.readOnly || cfg.runnerPolicy.readOnlySafeMode,
    }));
    const activeProject = projects.find(p => p.isDefault) ?? projects[0] ?? null;
    return { activeProject, projects };
  };

  const buildChatSnapshot = (): ChatEngineSnapshot => {
    const cfg = configStore.get();
    const runtime = runtimeSupervisor.getStatus();
    const { activeProject, projects } = getResolvedWorkspaceContext();
    return {
      connected: mcpHub.isPrimaryConnected(),
      runtimeState: runtime.state,
      emergencyPaused: runtime.emergencyPaused,
      language: cfg.preferences.language,
      hostPlatform: getHostPlatform(),
      tools: mcpHub.getTools(),
      automation: cfg.automation,
      prompt: cfg.prompt,
      defaultProjectId: activeProject?.id ?? null,
      defaultProjectName: activeProject?.name ?? null,
      defaultProjectRef: activeProject?.ref ?? null,
      authorizedProjects: projects.map(p => ({
        id: p.id,
        name: p.name,
        ref: p.ref,
        isDefault: p.isDefault,
        readOnly: p.readOnly,
      })),
    };
  };

  const currentOsVersion =
    typeof process.getSystemVersion === 'function' ? process.getSystemVersion() : os.release();

  const buildShellSnapshot = (): ShellStateSnapshot => {
    const cfg = configStore.get();
    const gitBranches: Record<string, string | null> = {};
    for (const proj of cfg.projects) {
      gitBranches[proj.id] = readGitBranch(proj.path);
    }

    return {
      appVersion: app.getVersion(),
      osVersion: currentOsVersion,
      windowFullScreen: workspaceWindow?.isFullScreen() ?? false,
      config: cfg,
      runtime: runtimeSupervisor.getStatus(),
      tabs: chatTabs.getTabsDto(),
      activeTabId: chatTabs.getActiveTabId(),
      previewTabs: previewTabs.getTabsDto(),
      activePreviewTabId: previewTabs.getActivePreviewTabId(),
      upstreams: mcpHub.getUpstreamStatuses(),
      tools: mcpHub.getTools(),
      jobs: jobTracker.getJobs(),
      rtkStats: cachedRtkStats,
      legacyDetection: cachedLegacyDetection,
      gitBranches,
      updateReadyVersion,
      inFlightToolCalls: mcpHub.getInFlightToolCalls(),
      cookieSyncStatus: cookieSyncManager.getStatus(),
      museGateway: museGateway.getStatus(),
    };
  };

  const broadcastAllStates = () => {
    const shellSnap = buildShellSnapshot();
    const chatSnap = buildChatSnapshot();

    workspaceWindow?.syncActiveViews(chatTabs.getActiveView(), previewTabs.getActiveView());
    workspaceWindow?.sendShellState(shellSnap);
    chatTabs.broadcastSnapshot(chatSnap);
    refreshTrayMenu();
  };

  const ensurePreviewSplitVisible = () => {
    const cfg = configStore.get();
    if (!cfg.preferences.previewVisible || cfg.preferences.editorVisible) {
      void configStore.update(draft => {
        draft.preferences.previewVisible = true;
        draft.preferences.editorVisible = false;
      }).then(() => {
        workspaceWindow?.updateLayout({ previewVisible: true, editorVisible: false });
        scheduleBroadcast();
      });
    } else {
      workspaceWindow?.updateLayout({ previewVisible: true, editorVisible: false });
    }
  };

  const getMainLocale = () =>
    resolveMainLocale(
      configStore.get().preferences.language,
      app.getPreferredSystemLanguages(),
      app.getLocale(),
    );

  chatTabs = new ChatTabRegistry({
    aiSession,
    chatPreloadPath,
    cleanUa,
    ipcRouter,
    logManager,
    getLatestSnapshot: buildChatSnapshot,
    getLocale: getMainLocale,
    onChange: () => {
      // Persist open tabs & active tab asynchronously
      const tabsDto = chatTabs.getTabsDto();
      const activeId = chatTabs.getActiveTabId();
      void configStore.update(draft => {
        draft.openTabs = tabsDto
          .filter(t => /^https?:\/\//i.test(t.url))
          .map(t => ({
            id: t.id,
            siteId: t.siteId,
            title: t.title || t.url,
            url: t.url,
          }));
        draft.activeTabId = activeId;
      });
      scheduleBroadcast();
    },
  });

  previewTabs = new PreviewTabRegistry({
    previewSession,
    previewPreloadPath,
    ipcRouter,
    logManager,
    onChange: scheduleBroadcast,
  });

  const previewBrowserTools = new PreviewBrowserTools({
    registry: previewTabs,
    getConfig: () => configStore.get().preview,
    getEmbeddedWebCodexPort: () => runtimeSupervisor.getActiveServerPort(),
    screenshotsDir: path.join(paths.logsDir, 'screenshots'),
    onEnsurePreviewVisible: ensurePreviewSplitVisible,
  });

  runtimeSupervisor = new RuntimeSupervisor({
    paths,
    vault,
    logManager,
    processGuard,
    getRuntimeConfig: () => configStore.get().runtime,
    getRunnerPolicy: () => configStore.get().runnerPolicy,
    getProjects: () => configStore.get().projects,
    onPortAllocated: port => {
      void configStore.update(draft => {
        draft.runtime.preferredPort = port;
      });
    },
    onStatusChanged: () => scheduleBroadcast(),
    onReadyForHub: async endpoint => {
      await mcpHub.connectBuiltinWebCodex(endpoint);
      scheduleBroadcast();
    },
  });

  mcpHub = new UnifiedMcpHub({
    vault,
    logManager,
    previewBrowserTools,
    getChildEnv: () => runtimeSupervisor.getChildEnv(),
    getDisabledTools: () => configStore.get().disabledTools,
    getExternalUpstreams: () => configStore.get().upstreams,
    getWorkspaceContext: getResolvedWorkspaceContext,
    onCatalogChanged: scheduleBroadcast,
  });

  jobTracker = new JobTracker({
    executor: mcpHub,
    logManager,
    onChange: scheduleBroadcast,
  });
  mcpHub.attachJobTracker(jobTracker);

  cookieSyncManager = new CookieSyncManager({
    aiSession,
    vault,
    logManager,
    getSyncConfig: () => {
      const p = configStore.get().preferences;
      return {
        enabled: p.cookieSyncEnabled,
        browser: p.cookieSyncBrowser,
        profileName: p.cookieSyncProfile,
      };
    },
    onStatusChanged: scheduleBroadcast,
  });

  museGateway = new MuseGatewayService({
    stateDir: paths.museGatewayDir,
    mediaDir: paths.museMediaDir,
    aiSession,
    vault,
    logManager,
    cleanUa,
    getConfig: () => configStore.get().museGateway,
    onStatusChanged: scheduleBroadcast,
  });

  // Create native BaseWindow + Shell WebContentsView
  const initialConfig = configStore.get();
  workspaceWindow = new WorkspaceWindow({
    shellPreloadPath,
    rendererUrl,
    rendererHtmlPath,
    ipcRouter,
    initialTheme: initialConfig.preferences.theme,
    iconPath,
    initialLayout: {
      sidebarCollapsed: initialConfig.preferences.sidebarCollapsed,
      sidebarWidth: initialConfig.preferences.sidebarWidth,
      previewVisible: initialConfig.preferences.previewVisible,
      previewRatio: initialConfig.preferences.previewRatio,
      editorVisible: initialConfig.preferences.editorVisible,
      editorRatio: initialConfig.preferences.editorRatio,
      editorMaximized: initialConfig.preferences.editorMaximized,
    },
    onFullScreenChange: () => scheduleBroadcast(),
    onCloseAttempt: event => {
      const closeToTray = configStore.get().preferences.closeToTray;
      if (!isQuitting && closeToTray && tray && process.env.SUPERCODEX_DISABLE_TRAY !== '1') {
        event.preventDefault();
        workspaceWindow?.baseWindow.hide();
      }
    },
  });

  // Restore saved AI tabs (or open initial tab from env override / default ChatGPT)
  const initialTabUrlOverride = process.env.SUPERCODEX_INITIAL_CHAT_URL?.trim();
  if (initialTabUrlOverride) {
    chatTabs.createTab({
      siteId: 'custom',
      url: initialTabUrlOverride,
      title: 'Workspace Chat',
      activate: true,
    });
  } else if (initialConfig.openTabs.length > 0) {
    for (const saved of initialConfig.openTabs) {
      chatTabs.createTab({
        id: saved.id,
        siteId: saved.siteId,
        url: saved.url,
        title: saved.title,
        activate: saved.id === initialConfig.activeTabId,
      });
    }
    if (initialConfig.activeTabId) {
      chatTabs.activateTab(initialConfig.activeTabId);
    }
  } else {
    const defaultSite = BUILTIN_AI_SITES[0]!;
    chatTabs.createTab({
      siteId: defaultSite.id,
      url: defaultSite.url,
      title: defaultSite.name,
      activate: true,
    });
  }

  // System Tray with Emergency Pause circuit-breaker switch
  const refreshTrayMenu = () => {
    if (!tray) return;
    const paused = runtimeSupervisor.isEmergencyPaused();
    const status = runtimeSupervisor.getStatus();
    const menu = Menu.buildFromTemplate(
      buildTrayMenuTemplate({
        locale: getMainLocale(),
        runtimeState: status.state,
        emergencyPaused: paused,
        handlers: {
          onShowWorkbench: () => workspaceWindow?.showAndFocus(),
          onToggleEmergencyPause: () => {
            runtimeSupervisor.setEmergencyPaused(!paused);
            scheduleBroadcast();
          },
          onRestartRuntime: () => {
            void runtimeSupervisor.manualRestart();
          },
          onQuit: () => {
            isQuitting = true;
            app.quit();
          },
        },
      }),
    );
    tray.setContextMenu(menu);
  };

  if (process.env.SUPERCODEX_DISABLE_TRAY !== '1') {
    try {
      const trayIconPath = path.join(
        paths.resourcesDir,
        'icons',
        process.platform === 'darwin' ? 'tray-template.png' : 'icon.png',
      );
      let img = fs.existsSync(trayIconPath)
        ? nativeImage.createFromPath(trayIconPath)
        : nativeImage.createEmpty();
      if (process.platform === 'darwin' && !img.isEmpty()) {
        // Keep paired @1x (18x18) + @2x (36x36) representations intact for Retina crispness
        const { width, height } = img.getSize();
        if (width !== 18 || height !== 18) {
          img = img.resize({ width: 18, height: 18 });
        }
        img.setTemplateImage(true);
      }
      tray = new Tray(img);
      tray.setToolTip('SuperCodex Studio');
      tray.on('click', () => workspaceWindow?.showAndFocus());
      refreshTrayMenu();
    } catch (err) {
      logManager.warn('studio-main', `System tray unavailable: ${String(err)}`);
    }
  }

  // =========================================================================
  // Least-privilege IPC channel registration (chat / preview / shell)
  // =========================================================================

  // --- CHAT ROLE (untrusted AI web pages) ---
  ipcRouter.handle(IPC_CHANNELS.CHAT_GET_SNAPSHOT, ['chat'], () => buildChatSnapshot());

  ipcRouter.handle(
    IPC_CHANNELS.CHAT_CALL_TOOL,
    ['chat'],
    async (_event, req: ChatToolCallRequest) => {
      const start = Date.now();
      if (!req || typeof req.name !== 'string') {
        return { ok: false, error: 'Invalid tool call request.', durationMs: Date.now() - start };
      }
      const res = await mcpHub.callTool(req.name, req.args ?? {});
      // Refresh RTK stats opportunistically after shell runs
      if (req.name === 'run_shell' || req.name.endsWith('__run_shell')) {
        void rtkStatsReader.readSummary().then(summary => {
          cachedRtkStats = summary;
          scheduleBroadcast();
        });
      }
      return res;
    },
  );

  ipcRouter.on(
    IPC_CHANNELS.CHAT_REPORT_ADAPTER_STATUS,
    ['chat'],
    (event, payload: { adapterName: string | null; url: string }) => {
      chatTabs.updateAdapterStatus(event.sender.id, payload?.adapterName ?? null, payload?.url);
    },
  );

  ipcRouter.on(
    IPC_CHANNELS.CHAT_INJECT_RESULT,
    ['chat'],
    (event, payload: ChatInjectResultPayload) => {
      chatTabs.resolveInjectionResult(event.sender.id, payload);
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.CHAT_DROP_PROJECT_FILE,
    ['chat'],
    (_event, token: string) => {
      if (typeof token !== 'string' || !token.trim()) {
        return { ok: false, error: 'Missing drag token.' };
      }
      const sessionRecord = pendingChatDragSessions.get(token);
      if (!sessionRecord || Date.now() > sessionRecord.expiresAt) {
        clearPendingChatDragSession(token, true);
        return { ok: false, error: 'Drag session expired or invalid.' };
      }
      if (clearBroadcastTimer) {
        clearTimeout(clearBroadcastTimer);
        clearBroadcastTimer = null;
      }
      clearPendingChatDragSession(token, true);

      const project = findAuthorizedProject(sessionRecord.projectId);
      if (!project) {
        return { ok: false, error: 'Project not found.' };
      }
      return readProjectFileForAttachment(project, sessionRecord.relativePath);
    },
  );

  // --- PREVIEW ROLE (isolated preview sandbox) ---
  ipcRouter.on(
    IPC_CHANNELS.PREVIEW_CONSOLE_LOG,
    ['preview'],
    (event, entry: PreviewConsoleEntry) => {
      if (entry && typeof entry.message === 'string') {
        previewTabs.recordConsoleFromPreload(event.sender.id, entry);
      }
    },
  );

  ipcRouter.on(
    IPC_CHANNELS.PREVIEW_PAGE_ERROR,
    ['preview'],
    (event, entry: PreviewConsoleEntry) => {
      if (entry && typeof entry.message === 'string') {
        previewTabs.recordConsoleFromPreload(event.sender.id, { ...entry, level: 'error' });
      }
    },
  );

  // --- SHELL ROLE (privileged native desktop UI) ---
  ipcRouter.handle(IPC_CHANNELS.SHELL_GET_STATE, ['shell'], () => buildShellSnapshot());

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_UPDATE_PREFERENCES,
    ['shell'],
    async (_event, patch: Partial<AppPreferences>) => {
      const updated = await configStore.update(draft => {
        Object.assign(draft.preferences, patch);
        // Keep middle split panes mutually exclusive
        if (patch.editorVisible === true) {
          draft.preferences.previewVisible = false;
        } else if (patch.previewVisible === true) {
          draft.preferences.editorVisible = false;
        }
      });
      if (patch.theme !== undefined) {
        workspaceWindow?.applyTheme(updated.preferences.theme);
      }
      if (patch.autoLaunch !== undefined) {
        applyAutoLaunchSetting(updated.preferences.autoLaunch);
      }
      if (
        patch.cookieSyncEnabled !== undefined ||
        patch.cookieSyncBrowser !== undefined ||
        patch.cookieSyncProfile !== undefined
      ) {
        if (patch.cookieSyncEnabled === false) {
          cookieSyncManager.clearCachedKeys();
        } else {
          cookieSyncManager.reconfigure(true);
        }
      }
      workspaceWindow?.updateLayout({
        sidebarCollapsed: updated.preferences.sidebarCollapsed,
        sidebarWidth: updated.preferences.sidebarWidth,
        previewVisible: updated.preferences.previewVisible,
        previewRatio: updated.preferences.previewRatio,
        editorVisible: updated.preferences.editorVisible,
        editorRatio: updated.preferences.editorRatio,
        editorMaximized: updated.preferences.editorMaximized,
      });
      scheduleBroadcast();
      return buildShellSnapshot();
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_UPDATE_AUTOMATION,
    ['shell'],
    async (_event, patch: Partial<AutomationConfig>) => {
      await configStore.update(draft => {
        Object.assign(draft.automation, patch);
      });
      scheduleBroadcast();
      return buildShellSnapshot();
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_UPDATE_PROMPT,
    ['shell'],
    async (_event, patch: Partial<PromptConfig>) => {
      await configStore.update(draft => {
        Object.assign(draft.prompt, patch);
      });
      scheduleBroadcast();
      return buildShellSnapshot();
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_UPDATE_PREVIEW_CONFIG,
    ['shell'],
    async (_event, patch: Partial<PreviewBrowserConfig>) => {
      await configStore.update(draft => {
        Object.assign(draft.preview, patch);
      });
      mcpHub.rebuildCatalog();
      scheduleBroadcast();
      return buildShellSnapshot();
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_UPDATE_RUNNER_POLICY,
    ['shell'],
    async (_event, patch: Partial<RunnerPolicyConfig>) => {
      await configStore.update(draft => {
        Object.assign(draft.runnerPolicy, patch);
      });
      await runtimeSupervisor.syncProjectsAndPolicy();
      scheduleBroadcast();
      return buildShellSnapshot();
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_UPDATE_RUNTIME_CONFIG,
    ['shell'],
    async (_event, patch: Partial<RuntimeConfig>) => {
      const prev = configStore.get().runtime;
      const next = await configStore.update(draft => {
        Object.assign(draft.runtime, patch);
      });
      const needsRestart =
        prev.mode !== next.runtime.mode ||
        prev.externalServerUrl !== next.runtime.externalServerUrl ||
        prev.preferBundledRtk !== next.runtime.preferBundledRtk ||
        prev.customBinDir !== next.runtime.customBinDir;
      if (needsRestart) {
        await runtimeSupervisor.manualRestart();
      }
      scheduleBroadcast();
      return buildShellSnapshot();
    },
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_SET_EMERGENCY_PAUSE, ['shell'], (_event, paused: boolean) => {
    runtimeSupervisor.setEmergencyPaused(Boolean(paused));
    scheduleBroadcast();
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_SET_MODAL_OPEN, ['shell'], (_event, open: boolean) => {
    workspaceWindow?.setModalOpen(Boolean(open));
  });

  // Tabs & Preview management
  ipcRouter.handle(
    IPC_CHANNELS.SHELL_TAB_CREATE,
    ['shell'],
    (_event, input: { siteId?: string; url: string; title?: string }) => {
      chatTabs.createTab({ ...input, activate: true });
      return buildShellSnapshot();
    },
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_TAB_ACTIVATE, ['shell'], (_event, tabId: string) => {
    chatTabs.activateTab(tabId);
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_TAB_CLOSE, ['shell'], (_event, tabId: string) => {
    chatTabs.closeTab(tabId);
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_TAB_NAVIGATE, ['shell'], (_event, tabId: string, url: string) => {
    chatTabs.navigateTab(tabId, url);
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_TAB_RELOAD, ['shell'], (_event, tabId: string) => {
    chatTabs.reloadTab(tabId);
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_TAB_GO_BACK, ['shell'], (_event, tabId: string) => {
    chatTabs.goBack(tabId);
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_TAB_GO_FORWARD, ['shell'], (_event, tabId: string) => {
    chatTabs.goForward(tabId);
  });

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_TAB_INJECT_INSTRUCTION,
    ['shell'],
    async (_event, payload: InjectInstructionPayload) => chatTabs.injectInstructionToActiveTab(payload),
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_PREVIEW_TOGGLE, ['shell'], async (_event, visible?: boolean) => {
    const cfg = configStore.get();
    const nextVisible = visible !== undefined ? Boolean(visible) : !cfg.preferences.previewVisible;
    await configStore.update(draft => {
      draft.preferences.previewVisible = nextVisible;
      if (nextVisible) {
        draft.preferences.editorVisible = false;
      }
    });
    if (nextVisible && previewTabs.getTabsDto().length === 0) {
      previewTabs.openTab(cfg.preview.defaultUrl || 'http://127.0.0.1:3000', true);
    }
    workspaceWindow?.updateLayout({
      previewVisible: nextVisible,
      ...(nextVisible ? { editorVisible: false } : {}),
    });
    scheduleBroadcast();
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_PREVIEW_NAVIGATE, ['shell'], async (_event, rawUrl: string) => {
    const normalized = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `http://${rawUrl.trim()}`;
    const activeId = previewTabs.getActivePreviewTabId();
    if (activeId === null) {
      previewTabs.openTab(normalized, true);
    } else {
      await previewTabs.navigateTab(activeId, normalized);
    }
    ensurePreviewSplitVisible();
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_PREVIEW_OPEN_TAB, ['shell'], (_event, rawUrl: string) => {
    const normalized = /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : `http://${rawUrl.trim()}`;
    previewTabs.openTab(normalized, true);
    ensurePreviewSplitVisible();
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_PREVIEW_CLOSE_TAB, ['shell'], (_event, previewTabId: number) => {
    previewTabs.closeTab(previewTabId);
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_PREVIEW_ACTIVATE_TAB, ['shell'], (_event, previewTabId: number) => {
    previewTabs.activateTab(previewTabId);
    return buildShellSnapshot();
  });

  // Projects & Workspace
  const addValidatedProjectPath = async (
    rawDirPath: string,
  ): Promise<{ ok: boolean; project?: WorkspaceProject; error?: string; state: ShellStateSnapshot }> => {
    const check = validateProjectPath(rawDirPath);
    if (!check.ok || !check.normalizedPath) {
      if (check.errorCode === 'MAC_TCC_DENIED' && process.platform === 'darwin') {
        void shell.openExternal(buildMacPrivacySettingsUrl('files-and-folders', currentOsVersion));
      }
      return { ok: false, error: check.error || 'Invalid directory path.', state: buildShellSnapshot() };
    }

    const existing = configStore.get().projects.find(p => p.path === check.normalizedPath);
    if (existing) {
      return { ok: true, project: existing, state: buildShellSnapshot() };
    }

    const project: WorkspaceProject = {
      id: `proj-${crypto.randomBytes(4).toString('hex')}`,
      name: path.basename(check.normalizedPath) || 'Project',
      path: check.normalizedPath,
      isDefault: configStore.get().projects.length === 0,
      readOnly: false,
      addedAt: new Date().toISOString(),
    };

    await configStore.update(draft => {
      draft.projects.push(project);
    });
    await runtimeSupervisor.syncProjectsAndPolicy();
    scheduleBroadcast();
    return { ok: true, project, state: buildShellSnapshot() };
  };

  ipcRouter.handle(IPC_CHANNELS.SHELL_PROJECT_PICK_AND_ADD, ['shell'], async () => {
    const res = await dialog.showOpenDialog(workspaceWindow!.baseWindow, {
      title: translateForLocale(getMainLocale(), 'studio.dialog.selectProjectTitle'),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) {
      return { ok: false, error: 'Canceled', state: buildShellSnapshot() };
    }
    return addValidatedProjectPath(res.filePaths[0]);
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_PROJECT_ADD_PATH, ['shell'], (_event, dirPath: string) =>
    addValidatedProjectPath(dirPath),
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_PROJECT_REMOVE, ['shell'], async (_event, projectId: string) => {
    await configStore.update(draft => {
      draft.projects = draft.projects.filter(p => p.id !== projectId);
      if (draft.projects.length > 0 && !draft.projects.some(p => p.isDefault)) {
        draft.projects[0]!.isDefault = true;
      }
    });
    await runtimeSupervisor.syncProjectsAndPolicy();
    scheduleBroadcast();
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_PROJECT_SET_DEFAULT, ['shell'], async (_event, projectId: string) => {
    const prevDefaultId =
      configStore.get().projects.find(p => p.isDefault)?.id ?? configStore.get().projects[0]?.id ?? null;

    await configStore.update(draft => {
      for (const p of draft.projects) {
        p.isDefault = p.id === projectId;
      }
    });

    // Push updated snapshot immediately so any pending instruction chip refreshes synchronously
    broadcastAllStates();

    const { activeProject } = getResolvedWorkspaceContext();
    if (activeProject && activeProject.id !== prevDefaultId) {
      const notice = buildActiveWorkspaceSwitchNotice({
        id: activeProject.id,
        name: activeProject.name,
        ref: activeProject.ref,
        isDefault: true,
        readOnly: activeProject.readOnly,
      });
      if (notice) {
        chatTabs.notifyWorkspaceSwitchedToActiveTab(activeProject.name, notice);
      }
    }

    return buildShellSnapshot();
  });

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_PROJECT_TOGGLE_READONLY,
    ['shell'],
    async (_event, projectId: string, readOnly: boolean) => {
      await configStore.update(draft => {
        const target = draft.projects.find(p => p.id === projectId);
        if (target) target.readOnly = Boolean(readOnly);
      });
      await runtimeSupervisor.syncProjectsAndPolicy();
      scheduleBroadcast();
      return buildShellSnapshot();
    },
  );

  // Project Local File Explorer & Editor (strictly shell-only)
  const findAuthorizedProject = (projectId: string): WorkspaceProject | null => {
    if (typeof projectId !== 'string' || !projectId) return null;
    return configStore.get().projects.find(p => p.id === projectId) ?? null;
  };

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_LIST_DIR,
    ['shell'],
    (_event, projectId: string, relativePath?: string) => {
      const project = findAuthorizedProject(projectId);
      const safeMode = configStore.get().runnerPolicy.readOnlySafeMode;
      if (!project) {
        return { ok: false, entries: [], relativePath: '', readOnly: true, error: 'Project not found.' };
      }
      return listProjectDirectory(project, typeof relativePath === 'string' ? relativePath : '', safeMode);
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_SEARCH_FILES,
    ['shell'],
    async (_event, projectId: string, query: string, limit?: number) => {
      const project = findAuthorizedProject(projectId);
      if (!project) {
        return { ok: false, matches: [], truncated: false, error: 'Project not found.' };
      }
      return searchProjectFiles(project, query, limit);
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_READ_FILE,
    ['shell'],
    (_event, projectId: string, relativePath: string) => {
      const project = findAuthorizedProject(projectId);
      const safeMode = configStore.get().runnerPolicy.readOnlySafeMode;
      if (!project) {
        return { ok: false, relativePath, readOnly: true, error: 'Project not found.' };
      }
      return readProjectFile(project, relativePath, safeMode);
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_WRITE_FILE,
    ['shell'],
    (
      _event,
      projectId: string,
      relativePath: string,
      content: string,
      options?: { expectedMtimeMs?: number; force?: boolean },
    ) => {
      const project = findAuthorizedProject(projectId);
      const safeMode = configStore.get().runnerPolicy.readOnlySafeMode;
      if (!project) {
        return { ok: false, relativePath, error: 'Project not found.' };
      }
      return writeProjectFile(project, relativePath, content, {
        expectedMtimeMs: options?.expectedMtimeMs,
        force: options?.force,
        globalReadOnlySafeMode: safeMode,
      });
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_CREATE_ENTRY,
    ['shell'],
    (_event, projectId: string, relativePath: string, kind: 'file' | 'directory') => {
      const project = findAuthorizedProject(projectId);
      const safeMode = configStore.get().runnerPolicy.readOnlySafeMode;
      if (!project) {
        return { ok: false, error: 'Project not found.' };
      }
      return createProjectEntry(project, relativePath, kind === 'directory' ? 'directory' : 'file', safeMode);
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_RENAME_ENTRY,
    ['shell'],
    (_event, projectId: string, oldRelativePath: string, newRelativePath: string) => {
      const project = findAuthorizedProject(projectId);
      const safeMode = configStore.get().runnerPolicy.readOnlySafeMode;
      if (!project) {
        return { ok: false, error: 'Project not found.' };
      }
      return renameProjectEntry(project, oldRelativePath, newRelativePath, safeMode);
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_MOVE_ENTRY,
    ['shell'],
    (_event, projectId: string, sourceRelativePath: string, targetDirRelativePath: string) => {
      const project = findAuthorizedProject(projectId);
      const safeMode = configStore.get().runnerPolicy.readOnlySafeMode;
      if (!project) {
        return { ok: false, error: 'Project not found.' };
      }
      return moveProjectEntry(
        project,
        sourceRelativePath,
        typeof targetDirRelativePath === 'string' ? targetDirRelativePath : '',
        safeMode,
      );
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_IMPORT_EXTERNAL,
    ['shell'],
    (_event, projectId: string, sourcePaths: string[], targetDirRelativePath: string) => {
      const project = findAuthorizedProject(projectId);
      const safeMode = configStore.get().runnerPolicy.readOnlySafeMode;
      if (!project) {
        return { ok: false, imported: [], errors: ['Project not found.'] };
      }
      return importExternalEntries(
        project,
        sourcePaths,
        typeof targetDirRelativePath === 'string' ? targetDirRelativePath : '',
        safeMode,
      );
    },
  );

  ipcRouter.on(
    IPC_CHANNELS.SHELL_FS_START_NATIVE_DRAG,
    ['shell'],
    (event, projectId: string, relativePath: string) => {
      const project = findAuthorizedProject(projectId);
      if (!project) return;
      const resolved = resolveSafeProjectPath(project.path, relativePath);
      if (!resolved.ok || !resolved.fullPath || !fs.existsSync(resolved.fullPath)) return;
      try {
        event.sender.startDrag({
          file: resolved.fullPath,
          icon: nativeDragIcon,
        });
      } catch (err) {
        logManager.warn('studio-main', `Native file drag failed for ${resolved.relativePath}: ${String(err)}`);
      }
    },
  );

  ipcRouter.on(
    IPC_CHANNELS.SHELL_FS_BEGIN_CHAT_DRAG,
    ['shell'],
    (_event, token: string, projectId: string, relativePath: string) => {
      if (typeof token !== 'string' || !token.trim()) return;
      const project = findAuthorizedProject(projectId);
      if (!project) return;
      const resolved = resolveSafeProjectPath(project.path, relativePath);
      if (!resolved.ok || !resolved.fullPath || !resolved.relativePath) return;

      let stat: fs.Stats;
      try {
        stat = fs.statSync(resolved.fullPath);
      } catch {
        return;
      }
      const kind: 'file' | 'directory' | null = stat.isDirectory()
        ? 'directory'
        : stat.isFile()
          ? 'file'
          : null;
      if (!kind) return;

      if (clearBroadcastTimer) {
        clearTimeout(clearBroadcastTimer);
        clearBroadcastTimer = null;
      }

      if (activeChatDragToken && activeChatDragToken !== token) {
        clearPendingChatDragSession(activeChatDragToken, false);
      }

      const name = path.basename(resolved.fullPath);
      const cleanupTimer = setTimeout(() => {
        clearPendingChatDragSession(token, true);
      }, 60_000);

      pendingChatDragSessions.set(token, {
        token,
        projectId: project.id,
        projectName: project.name,
        relativePath: resolved.relativePath,
        name,
        kind,
        expiresAt: Date.now() + 60_000,
        cleanupTimer,
      });
      activeChatDragToken = token;

      chatTabs.broadcastProjectDragState({
        token,
        projectName: project.name,
        relativePath: resolved.relativePath,
        name,
        kind,
      });
    },
  );

  ipcRouter.on(
    IPC_CHANNELS.SHELL_FS_END_CHAT_DRAG,
    ['shell'],
    (_event, token: string, immediate?: boolean) => {
      if (typeof token !== 'string' || !token.trim()) return;
      if (immediate) {
        if (clearBroadcastTimer) {
          clearTimeout(clearBroadcastTimer);
          clearBroadcastTimer = null;
        }
        clearPendingChatDragSession(token, true);
        return;
      }

      // Give cross-process chat drop a brief grace window in case dragend arrives slightly before drop IPC
      const existing = pendingChatDragSessions.get(token);
      if (existing) {
        clearTimeout(existing.cleanupTimer);
        existing.expiresAt = Math.min(existing.expiresAt, Date.now() + 1500);
        existing.cleanupTimer = setTimeout(() => {
          clearPendingChatDragSession(token, false);
        }, 1500);
      }

      if (activeChatDragToken === token) {
        if (clearBroadcastTimer) clearTimeout(clearBroadcastTimer);
        clearBroadcastTimer = setTimeout(() => {
          clearBroadcastTimer = null;
          if (activeChatDragToken === token) {
            activeChatDragToken = null;
            chatTabs.broadcastProjectDragState(null);
          }
        }, 200);
      }
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_DELETE_ENTRY,
    ['shell'],
    async (_event, projectId: string, relativePath: string) => {
      const project = findAuthorizedProject(projectId);
      const safeMode = configStore.get().runnerPolicy.readOnlySafeMode;
      if (!project) {
        return { ok: false, error: 'Project not found.' };
      }
      return deleteProjectEntry(project, relativePath, fullPath => shell.trashItem(fullPath), safeMode);
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_REVEAL_IN_FOLDER,
    ['shell'],
    (_event, projectId: string, relativePath?: string) => {
      const project = findAuthorizedProject(projectId);
      if (!project) return { ok: false, error: 'Project not found.' };
      const resolved = resolveSafeProjectPath(project.path, typeof relativePath === 'string' ? relativePath : '');
      if (!resolved.ok || !resolved.fullPath) {
        return { ok: false, error: resolved.error || 'Target path not found.' };
      }
      shell.showItemInFolder(resolved.fullPath);
      return { ok: true, relativePath: resolved.relativePath };
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_FS_OPEN_EXTERNAL,
    ['shell'],
    async (_event, projectId: string, relativePath: string) => {
      const project = findAuthorizedProject(projectId);
      if (!project) return { ok: false, error: 'Project not found.' };
      const resolved = resolveSafeProjectPath(project.path, relativePath);
      if (!resolved.ok || !resolved.fullPath) {
        return { ok: false, error: resolved.error || 'Target path not found.' };
      }
      const errMsg = await shell.openPath(resolved.fullPath);
      if (errMsg) return { ok: false, error: errMsg };
      return { ok: true, relativePath: resolved.relativePath };
    },
  );

  // MCP Hub & Tools
  ipcRouter.handle(
    IPC_CHANNELS.SHELL_TOOLS_SET_ENABLED,
    ['shell'],
    async (_event, toolName: string, enabled: boolean) => {
      await configStore.update(draft => {
        const set = new Set(draft.disabledTools);
        if (enabled) set.delete(toolName);
        else set.add(toolName);
        draft.disabledTools = Array.from(set);
      });
      mcpHub.rebuildCatalog();
      scheduleBroadcast();
      return buildShellSnapshot();
    },
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_TOOLS_SET_ALL_ENABLED, ['shell'], async (_event, enabled: boolean) => {
    const allNames = mcpHub.getTools().map(t => t.name);
    await configStore.update(draft => {
      draft.disabledTools = enabled ? [] : allNames;
    });
    mcpHub.rebuildCatalog();
    scheduleBroadcast();
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_TOOLS_REFRESH, ['shell'], async () => {
    await mcpHub.refreshAllTools();
    scheduleBroadcast();
    return buildShellSnapshot();
  });

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_UPSTREAM_UPSERT,
    ['shell'],
    async (_event, rawUpstream: McpUpstreamConfig, secretToken?: string) => {
      const validated = McpUpstreamConfigSchema.parse(rawUpstream);
      if (secretToken && secretToken.trim()) {
        vault.set(`mcp-upstream:${validated.id}:token`, secretToken.trim());
        validated.hasSecretAuth = true;
      }
      await configStore.update(draft => {
        const idx = draft.upstreams.findIndex(u => u.id === validated.id);
        if (idx >= 0) draft.upstreams[idx] = validated;
        else draft.upstreams.push(validated);
      });
      await mcpHub.syncExternalUpstreams();
      scheduleBroadcast();
      return buildShellSnapshot();
    },
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_UPSTREAM_REMOVE, ['shell'], async (_event, upstreamId: string) => {
    vault.delete(`mcp-upstream:${upstreamId}:token`);
    await configStore.update(draft => {
      draft.upstreams = draft.upstreams.filter(u => u.id !== upstreamId);
    });
    await mcpHub.syncExternalUpstreams();
    scheduleBroadcast();
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_UPSTREAM_IMPORT_JSON, ['shell'], async (_event, jsonText: string) => {
    const parsed = parseStandardMcpConfigJson(jsonText);
    if (parsed.upstreams.length > 0) {
      for (const entry of parsed.upstreams) {
        if (entry.secretToken) {
          vault.set(`mcp-upstream:${entry.config.id}:token`, entry.secretToken);
        }
      }
      await configStore.update(draft => {
        for (const entry of parsed.upstreams) {
          const idx = draft.upstreams.findIndex(u => u.id === entry.config.id);
          if (idx >= 0) draft.upstreams[idx] = entry.config;
          else draft.upstreams.push(entry.config);
        }
      });
      await mcpHub.syncExternalUpstreams();
      scheduleBroadcast();
    }
    return {
      imported: parsed.upstreams.length,
      errors: parsed.errors,
      state: buildShellSnapshot(),
    };
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_UPSTREAM_EXPORT_JSON, ['shell'], () =>
    exportStandardMcpConfigJson(configStore.get().upstreams),
  );

  // Runtime, Jobs, RTK, Logs, Migration, Cookies, Legal, Updates
  ipcRouter.handle(IPC_CHANNELS.SHELL_RUNTIME_RESTART, ['shell'], async () => {
    await runtimeSupervisor.manualRestart();
    scheduleBroadcast();
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_RUNTIME_CREATE_PAIRING, ['shell'], (_event, clientId?: string) =>
    runtimeSupervisor.createRemotePairing(clientId),
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_RUNTIME_SCAN_EXTERNAL, ['shell'], () =>
    runtimeSupervisor.scanExternalWebCodex(),
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_JOBS_REFRESH, ['shell'], async () => {
    await jobTracker.refreshNow();
    scheduleBroadcast();
    return buildShellSnapshot();
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_JOBS_STOP, ['shell'], async (_event, jobId: string) => {
    const res = await jobTracker.stopJob(jobId);
    scheduleBroadcast();
    return { ...res, state: buildShellSnapshot() };
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_RTK_REFRESH, ['shell'], async () => {
    cachedRtkStats = await rtkStatsReader.readSummary();
    scheduleBroadcast();
    return buildShellSnapshot();
  });

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_LOGS_READ,
    ['shell'],
    (_event, stream: LogStreamEntry['stream'], maxLines: number = 200) => logManager.readTail(stream, maxLines),
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_LOGS_EXPORT_ZIP, ['shell'], async () => {
    const defaultName = `supercodex-diagnostics-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
    const locale = getMainLocale();
    const saveRes = await dialog.showSaveDialog(workspaceWindow!.baseWindow, {
      title: translateForLocale(locale, 'studio.dialog.exportDiagTitle'),
      defaultPath: path.join(os.homedir(), 'Desktop', defaultName),
      filters: [{ name: translateForLocale(locale, 'studio.dialog.zipFilterName'), extensions: ['zip'] }],
    });
    if (saveRes.canceled || !saveRes.filePath) {
      return { ok: false, error: 'Canceled' };
    }
    try {
      const cfg = configStore.get();
      const filePath = logManager.exportDiagnosticsZip(saveRes.filePath, {
        appVersion: app.getVersion(),
        runtime: runtimeSupervisor.getStatus(),
        projectCount: cfg.projects.length,
        upstreamCount: cfg.upstreams.length,
        toolCount: mcpHub.getTools().length,
      });
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_MIGRATION_DETECT, ['shell'], async () => {
    cachedLegacyDetection = await legacyMigrator.detect();
    scheduleBroadcast();
    return cachedLegacyDetection;
  });

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_MIGRATION_EXECUTE,
    ['shell'],
    async (_event, options: { importConfig: boolean; disableLegacy: boolean }) => {
      const cfg = configStore.get();
      const report = await legacyMigrator.executeMigration({
        importConfig: options.importConfig,
        disableLegacy: options.disableLegacy,
        existingProjects: cfg.projects,
        existingUpstreams: cfg.upstreams,
        onAddProjects: async projects => {
          await configStore.update(draft => {
            draft.projects.push(...projects);
          });
          await runtimeSupervisor.syncProjectsAndPolicy();
        },
        onAddUpstreams: async entries => {
          for (const e of entries) {
            if (e.secretToken) {
              vault.set(`mcp-upstream:${e.config.id}:token`, e.secretToken);
            }
          }
          await configStore.update(draft => {
            draft.upstreams.push(...entries.map(e => e.config));
          });
          await mcpHub.syncExternalUpstreams();
        },
      });
      cachedLegacyDetection = await legacyMigrator.detect();
      scheduleBroadcast();
      return report;
    },
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_COOKIES_IMPORT, ['shell'], async (_event, browser: 'chrome' | 'edge') => {
    const captured: { key: Buffer | null; profile: string } = { key: null, profile: '' };
    const result = await importSystemBrowserCookies(aiSession, browser, logManager, {
      onDerivedMacAesKey: (key, profileName) => {
        captured.key = Buffer.from(key);
        captured.profile = profileName;
      },
    });
    try {
      if (result.ok && result.importedCount > 0) {
        const resolvedProfile = result.profileName || captured.profile || '';
        await configStore.update(draft => {
          draft.preferences.cookieSyncEnabled = true;
          draft.preferences.cookieSyncBrowser = browser;
          draft.preferences.cookieSyncProfile = resolvedProfile;
        });
        cookieSyncManager.recordManualImport(browser, captured.key);
        chatTabs.reloadAllTabs();
        void museGateway.refreshWorkspaceSession();
        scheduleBroadcast();
      }
    } finally {
      if (captured.key) {
        captured.key.fill(0);
        captured.key = null;
      }
    }
    return result;
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_COOKIES_CLEAR_AUTH, ['shell'], async () => {
    const result = await clearAuthSessionCookies(aiSession, logManager);
    if (result.ok) {
      await configStore.update(draft => {
        draft.preferences.cookieSyncEnabled = false;
      });
      cookieSyncManager.clearCachedKeys();
      chatTabs.reloadAllTabs();
      void museGateway.refreshWorkspaceSession();
      scheduleBroadcast();
    }
    return result;
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_CACHE_CLEAR_WEB, ['shell'], async () => {
    return clearWorkspaceWebCache([aiSession, previewSession], logManager);
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_OPEN_EXTERNAL_LOGIN, ['shell'], async (_event, rawUrl?: string) => {
    const targetUrl =
      (rawUrl && /^https?:\/\//i.test(rawUrl.trim()) ? rawUrl.trim() : null) ??
      chatTabs.getActiveTabExternalLoginUrl() ??
      BUILTIN_AI_SITES[0]!.url;
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: 'Only http(s) URLs can be opened in the system browser.' };
      }
      await shell.openExternal(parsed.toString());
      return { ok: true, url: parsed.toString() };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_OPEN_MAC_PRIVACY_SETTINGS,
    ['shell'],
    async (_event, pane: MacPrivacySettingsPane) => {
      if (process.platform !== 'darwin') {
        return { ok: false, error: 'macOS Privacy & Security settings are only available on macOS.' };
      }
      if (pane !== 'files-and-folders' && pane !== 'full-disk-access') {
        return { ok: false, error: 'Unsupported privacy settings pane.' };
      }
      const url = buildMacPrivacySettingsUrl(pane, currentOsVersion);
      try {
        await shell.openExternal(url);
        return { ok: true, url };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_LEGAL_READ_DOC,
    ['shell'],
    (_event, doc: 'LICENSE' | 'LICENSE-UPSTREAM-MIT' | 'THIRD_PARTY_NOTICES.txt') => {
      const docPath = resolveLegalDocPath(paths.resourcesDir, doc);
      if (!docPath) {
        return `Document "${doc}" not found.`;
      }
      return fs.readFileSync(docPath, 'utf8');
    },
  );

  // Safe auto-updater idle gate: never restart while tool calls or background jobs are running
  ipcRouter.handle(IPC_CHANNELS.SHELL_UPDATE_INSTALL_NOW, ['shell'], async () => {
    if (!app.isPackaged || !updateReadyVersion) return;
    if (mcpHub.getInFlightToolCalls() > 0 || jobTracker.getActiveJobCount() > 0) {
      logManager.warn(
        'studio-main',
        'Deferred update installation because tool calls or async jobs are still active.',
      );
      return;
    }
    try {
      const { autoUpdater } = await import('electron-updater');
      isQuitting = true;
      await performGracefulShutdown();
      autoUpdater.quitAndInstall();
    } catch (err) {
      logManager.warn('studio-main', `Update install failed: ${String(err)}`);
    }
  });

  // --- MUSE API GATEWAY (strictly shell-only) ---
  ipcRouter.handle(
    IPC_CHANNELS.SHELL_MUSE_UPDATE_CONFIG,
    ['shell'],
    async (_event, patch: Partial<MuseGatewayConfig>) => {
      await configStore.update(draft => {
        Object.assign(draft.museGateway, patch);
      });
      await museGateway.applyConfig();
      scheduleBroadcast();
      return buildShellSnapshot();
    },
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_MUSE_GET_API_KEY, ['shell'], () => museGateway.getApiKey());

  ipcRouter.handle(IPC_CHANNELS.SHELL_MUSE_SET_API_KEY, ['shell'], (_event, apiKey: string) => {
    const res = museGateway.setApiKey(typeof apiKey === 'string' ? apiKey : '');
    scheduleBroadcast();
    return { ...res, state: buildShellSnapshot() };
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_MUSE_ROTATE_API_KEY, ['shell'], () => {
    const res = museGateway.rotateApiKey();
    scheduleBroadcast();
    return { ...res, state: buildShellSnapshot() };
  });

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_MUSE_ADD_ACCOUNT,
    ['shell'],
    (_event, input: MuseAccountAddInput) => {
      const res = museGateway.addAccount(input);
      scheduleBroadcast();
      return { ...res, state: buildShellSnapshot() };
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_MUSE_CAPTURE_WORKSPACE_ACCOUNT,
    ['shell'],
    async (_event, label?: string) => {
      const res = await museGateway.captureWorkspaceAccount(label);
      scheduleBroadcast();
      return { ...res, state: buildShellSnapshot() };
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_MUSE_UPDATE_ACCOUNT,
    ['shell'],
    (_event, patch: MuseAccountPatchInput) => {
      const res = museGateway.updateAccount(patch);
      scheduleBroadcast();
      return { ...res, state: buildShellSnapshot() };
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_MUSE_REMOVE_ACCOUNT,
    ['shell'],
    async (_event, accountId: string) => {
      const res = await museGateway.removeAccount(accountId);
      scheduleBroadcast();
      return { ...res, state: buildShellSnapshot() };
    },
  );

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_MUSE_TEST_ACCOUNT,
    ['shell'],
    async (_event, accountId: string) => {
      const res = await museGateway.testAccount(accountId);
      scheduleBroadcast();
      return { ...res, state: buildShellSnapshot() };
    },
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_MUSE_KEEPALIVE_ALL, ['shell'], async () => {
    const res = await museGateway.keepaliveAllAccounts();
    scheduleBroadcast();
    return { ...res, state: buildShellSnapshot() };
  });

  ipcRouter.handle(
    IPC_CHANNELS.SHELL_MUSE_QUERY_QUOTA,
    ['shell'],
    async (_event, accountId: string) => {
      const res = await museGateway.queryAccountQuota(accountId);
      scheduleBroadcast();
      return { ...res, state: buildShellSnapshot() };
    },
  );

  ipcRouter.handle(IPC_CHANNELS.SHELL_MUSE_OPEN_MEDIA_DIR, ['shell'], async () => {
    try {
      fs.mkdirSync(paths.museMediaDir, { recursive: true, mode: 0o700 });
      const errMsg = await shell.openPath(paths.museMediaDir);
      return errMsg ? { ok: false, error: errMsg } : { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcRouter.handle(IPC_CHANNELS.SHELL_MUSE_CLEAR_TASKS, ['shell'], () => {
    const res = museGateway.clearTasks();
    scheduleBroadcast();
    return { ...res, state: buildShellSnapshot() };
  });

  // Start background subsystems asynchronously
  cookieSyncManager.start();
  void museGateway.bootstrap();
  void runtimeSupervisor.start();
  void mcpHub.syncExternalUpstreams();
  void rtkStatsReader.readSummary().then(summary => {
    cachedRtkStats = summary;
    scheduleBroadcast();
  });
  void legacyMigrator.detect().then(result => {
    cachedLegacyDetection = result;
    scheduleBroadcast();
  });

  // Optional auto-updater in packaged production builds
  if (app.isPackaged && process.env.SUPERCODEX_DISABLE_AUTO_UPDATE !== '1') {
    void import('electron-updater')
      .then(({ autoUpdater }) => {
        autoUpdater.autoDownload = true;
        autoUpdater.autoInstallOnAppQuit = false;
        autoUpdater.on('update-downloaded', info => {
          updateReadyVersion = info.version;
          logManager.info('studio-main', `Update v${info.version} downloaded and ready (gated on idle).`);
          scheduleBroadcast();
        });
        void autoUpdater.checkForUpdates().catch(() => {});
      })
      .catch(() => {});
  }

  // Graceful zero-orphan shutdown sequence
  const performGracefulShutdown = async (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      logManager.info('studio-main', 'Performing graceful shutdown and child process cleanup...');
      cookieSyncManager.dispose();
      jobTracker.dispose();
      await Promise.allSettled([
        mcpHub.dispose(),
        runtimeSupervisor.stop(),
        museGateway.dispose(),
      ]);
      await processGuard.disposeAll(3000);
      chatTabs.disposeAll();
      previewTabs.disposeAll();
      ipcRouter.dispose();
      await configStore.flush();
      tray?.destroy();
      tray = null;
      logManager.info('studio-main', 'Graceful shutdown complete.');
    })();
    return shutdownPromise;
  };

  app.on('before-quit', event => {
    if (isQuitting && shutdownPromise) return;
    event.preventDefault();
    isQuitting = true;
    void performGracefulShutdown().finally(() => {
      app.exit(0);
    });
  });

  const handleOsSignal = (signal: NodeJS.Signals) => {
    logManager.warn('studio-main', `Received ${signal}; terminating managed subprocesses...`);
    isQuitting = true;
    void performGracefulShutdown().finally(() => {
      process.exit(0);
    });
  };
  process.once('SIGINT', () => handleOsSignal('SIGINT'));
  process.once('SIGTERM', () => handleOsSignal('SIGTERM'));

  broadcastAllStates();
}

app.on('second-instance', () => {
  workspaceWindow?.showAndFocus();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !tray) {
    isQuitting = true;
    app.quit();
  }
});

app.on('activate', () => {
  workspaceWindow?.showAndFocus();
});

if (gotSingleInstanceLock) {
  void app.whenReady().then(() => bootstrapApplication());
}
