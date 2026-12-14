// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import {
  applyLanguagePreferenceFromHost,
  createLogger,
  generateInstructionReminder,
  generateInstructionsForPreferences,
  isAuthPageUrl,
  isDedicatedAuthHost,
  isHttpPageUrl,
  t,
  type ChatEngineSnapshot,
  type ChatIpcBridgeApi,
  type InjectInstructionPayload,
} from '@shared';
import { contextBridge } from './core/context-bridge';
import { mcpClient } from './core/mcp-client';
import { initializeAllStores, useAppStore, useToolStore, useUIStore } from './stores';
import { initializePluginRegistry, pluginRegistry, DefaultAdapter } from './plugins';
import { automationService } from './services/automation.service';
import { inputChips } from './services/input-chips';
import { attachProjectFileDropTarget } from './services/project-file-drop';
import { initialize as initializeRenderer } from './render_prescript/src/index';
import { instructionsState } from './instructions/instructionsState';
import { eventBus } from './events/event-bus';

const logger = createLogger('ChatEngineBootstrap');
const STUDIO_INSTRUCTIONS_CHIP_KEY = 'studio:instructions';
const STUDIO_ACTIVE_WORKSPACE_CHIP_KEY = 'studio:active-workspace';
const QUICK_PROMPT_INJECTION_KINDS = new Set<InjectInstructionPayload['kind']>([
  'compact',
  'full',
  'reminder',
  'attach-file',
]);

let bootstrapped = false;
let cleanupDisposers: Array<() => void> = [];

function buildGeneratedInstructions(
  snapshot: ChatEngineSnapshot,
  forceMode?: 'compact' | 'full',
): string {
  const enabledTools = snapshot.tools
    .filter(tool => tool.enabled)
    .map(tool => ({
      name: tool.name,
      schema: tool.schemaJson || JSON.stringify(tool.inputSchema ?? {}),
      description: tool.description || '',
    }));

  const mode = forceMode ?? snapshot.prompt.mode;
  return generateInstructionsForPreferences(
    {
      promptMode: mode,
      customInstructions: snapshot.prompt.customInstructions,
      customInstructionsEnabled: snapshot.prompt.customInstructionsEnabled,
      useRtkWithWebCodex: snapshot.prompt.useRtkWithWebCodex,
    },
    enabledTools,
    {
      hostname: typeof window !== 'undefined' ? window.location.hostname : undefined,
      hostPlatform: snapshot.hostPlatform,
      workspaceProjects:
        snapshot.authorizedProjects ??
        (snapshot.defaultProjectName
          ? [{ name: snapshot.defaultProjectName, isDefault: true }]
          : undefined),
    },
  );
}

function applySnapshotToEngine(snapshot: ChatEngineSnapshot): void {
  // 1. Sync language preference from desktop shell
  applyLanguagePreferenceFromHost(snapshot.language);

  // 2. Sync connection + tool catalog & enablement
  mcpClient.applySnapshot(snapshot);

  // 3. Sync automation & prompt preferences into UIStore
  const currentPrefs = useUIStore.getState().preferences;
  const effectiveAutoExecute = snapshot.emergencyPaused ? false : snapshot.automation.autoExecute;
  const effectiveAutoInsert = snapshot.emergencyPaused ? false : snapshot.automation.autoInsert;
  const effectiveAutoSubmit = snapshot.emergencyPaused ? false : snapshot.automation.autoSubmit;

  const nextPrefs = {
    ...currentPrefs,
    autoExecute: effectiveAutoExecute,
    autoInsert: effectiveAutoInsert,
    autoSubmit: effectiveAutoSubmit,
    autoDiscovery: !snapshot.emergencyPaused,
    autoExecuteDelay: Math.round(snapshot.automation.autoExecuteDelayMs / 1000),
    autoInsertDelay: Math.round(snapshot.automation.autoInsertDelayMs / 1000),
    autoSubmitDelay: Math.round(snapshot.automation.autoSubmitDelayMs / 1000),
    promptMode: snapshot.prompt.mode,
    customInstructions: snapshot.prompt.customInstructions,
    customInstructionsEnabled: snapshot.prompt.customInstructionsEnabled,
    useRtkWithWebCodex: snapshot.prompt.useRtkWithWebCodex,
  };

  useUIStore.setState({ preferences: nextPrefs });
  eventBus.emit('ui:preferences-updated', { preferences: nextPrefs });

  // 4. Refresh live instruction cache used by Gemini recovery & injection actions
  const generated = buildGeneratedInstructions(snapshot);
  instructionsState.setInstructions(generated);

  // Keep any pending instructions chip in the input bar synced with the latest active project/tools
  if (generated.trim() && inputChips.hasChipKey(STUDIO_INSTRUCTIONS_CHIP_KEY)) {
    inputChips.updateChipByKey(STUDIO_INSTRUCTIONS_CHIP_KEY, generated);
  }
}

export async function handleInstructionInjection(
  payload: InjectInstructionPayload,
  latestSnapshotRef: { current: ChatEngineSnapshot | null },
  adapterOverride?: {
    name: string;
    ensureTaskMode?: (options?: { timeoutMs?: number }) => Promise<boolean>;
    attachFile?: (file: File, options?: { inputElement?: HTMLInputElement }) => Promise<boolean>;
    insertText?: (
      text: string,
      options?: {
        targetElement?: HTMLElement;
        source?: 'instructions' | 'tool-result' | 'capture' | 'tab-content' | 'unknown';
        label?: string;
        chipKey?: string;
      },
    ) => Promise<boolean>;
  } | null,
): Promise<{ ok: boolean; error?: string }> {
  const adapter = (adapterOverride ?? pluginRegistry.getActivePlugin()) as ReturnType<
    typeof pluginRegistry.getActivePlugin
  >;
  if (!adapter) {
    logger.warn('No active adapter available for instruction injection');
    return { ok: false, error: 'No active chat adapter available on this page.' };
  }

  let text = payload.text ?? '';
  const snapshot = latestSnapshotRef.current;

  if (!text) {
    if (payload.kind === 'reminder') {
      const enabledToolsForReminder = snapshot
        ? snapshot.tools
            .filter(t => t.enabled)
            .map(t => ({
              name: t.name,
              schema: t.schemaJson || JSON.stringify(t.inputSchema ?? {}),
              description: t.description || '',
            }))
        : Array.from(useToolStore.getState().enabledTools).map(name => ({ name }));
      text = generateInstructionReminder(enabledToolsForReminder, snapshot?.prompt.useRtkWithWebCodex);
    } else if (payload.kind === 'full' && snapshot) {
      text = buildGeneratedInstructions(snapshot, 'full');
    } else if (payload.kind === 'compact' && snapshot) {
      text = buildGeneratedInstructions(snapshot, 'compact');
    } else if (payload.kind === 'attach-file') {
      text = instructionsState.instructions || (snapshot ? buildGeneratedInstructions(snapshot) : '');
    } else {
      text = instructionsState.instructions;
    }
  }

  if (!text.trim()) {
    logger.warn('Skipping empty instruction injection');
    return { ok: false, error: 'Instruction payload is empty (no enabled tools or instructions ready).' };
  }

  try {
    if (payload.kind === 'workspace-switch') {
      // If a full/compact instructions chip is already pending in the composer, it already
      // refreshed in-place via applySnapshotToEngine — no duplicate workspace chip needed.
      if (inputChips.hasChipKey(STUDIO_INSTRUCTIONS_CHIP_KEY)) {
        inputChips.removeChipsByKey(STUDIO_ACTIVE_WORKSPACE_CHIP_KEY);
        return { ok: true };
      }

      const label = t('chips.activeWorkspace', {
        name: payload.projectName || snapshot?.defaultProjectName || 'Workspace',
      });
      if (inputChips.hasChipKey(STUDIO_ACTIVE_WORKSPACE_CHIP_KEY)) {
        inputChips.updateChipByKey(STUDIO_ACTIVE_WORKSPACE_CHIP_KEY, text, label);
        return { ok: true };
      }

      const captured = inputChips.tryCapture(adapter, text, {
        source: 'unknown',
        label,
        key: STUDIO_ACTIVE_WORKSPACE_CHIP_KEY,
      });
      return { ok: captured };
    }

    const shouldAutoSwitchTaskMode =
      QUICK_PROMPT_INJECTION_KINDS.has(payload.kind) &&
      snapshot?.prompt.autoSwitchGeminiTaskMode !== false;

    if (shouldAutoSwitchTaskMode && typeof adapter.ensureTaskMode === 'function') {
      try {
        await adapter.ensureTaskMode();
      } catch (switchError) {
        logger.warn('Auto-switching to Task mode failed; continuing instruction injection:', switchError);
      }
    }

    if (payload.kind === 'attach-file' && adapter.attachFile) {
      const file = new File([text], 'supercodex-instructions.md', {
        type: 'text/markdown',
        lastModified: Date.now(),
      });
      const attached = await adapter.attachFile(file);
      if (attached) return { ok: true };
    }

    if (adapter.insertText) {
      const isCustomText = payload.kind === 'custom-text';
      if (!isCustomText) {
        inputChips.removeChipsByKey(STUDIO_INSTRUCTIONS_CHIP_KEY);
        inputChips.removeChipsByKey(STUDIO_ACTIVE_WORKSPACE_CHIP_KEY);
      }
      const inserted = await adapter.insertText(text, {
        source: isCustomText ? 'unknown' : 'instructions',
        ...(isCustomText ? {} : { chipKey: STUDIO_INSTRUCTIONS_CHIP_KEY }),
      });
      if (!inserted) {
        return { ok: false, error: 'Could not find or write into the chat input box.' };
      }
      return { ok: true };
    }

    return { ok: false, error: `Adapter ${adapter.name} does not support text insertion.` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error('Instruction injection failed:', error);
    return { ok: false, error: message };
  }
}

async function activateAdapterForCurrentHost(bridgeApi: ChatIpcBridgeApi): Promise<void> {
  const hostname = window.location.hostname || '';
  const href = window.location.href || '';

  if (isDedicatedAuthHost(hostname) || isAuthPageUrl(href)) {
    bridgeApi.reportAdapterStatus({
      adapterName: null,
      url: href,
    });
    return;
  }

  useAppStore.getState().setCurrentSite({ site: href, host: hostname });
  await pluginRegistry.activatePluginForHostname(hostname, true);

  // Fallback to DefaultAdapter on custom / self-hosted / local test AI pages
  if (!pluginRegistry.getActivePlugin()) {
    if (!pluginRegistry.isPluginRegistered('DefaultAdapter')) {
      await pluginRegistry.register(new DefaultAdapter(), {
        id: 'DefaultAdapter',
        name: 'DefaultAdapter',
        description: 'Fallback adapter for custom or self-hosted AI web interfaces',
        version: '1.0.0',
        enabled: true,
        priority: 0,
      });
    }
    await pluginRegistry.activatePlugin('DefaultAdapter');
  }

  const active = pluginRegistry.getActivePlugin();
  bridgeApi.reportAdapterStatus({
    adapterName: active?.name ?? null,
    url: href,
  });
}

/**
 * Bootstraps the ported MCP-SuperAssistant chat engine inside an Electron Chat WebContentsView.
 */
export async function bootstrapChatEngine(bridgeApi: ChatIpcBridgeApi): Promise<() => void> {
  if (
    typeof window !== 'undefined' &&
    (!isHttpPageUrl(window.location.href || '') ||
      isDedicatedAuthHost(window.location.hostname || '') ||
      isAuthPageUrl(window.location.href || ''))
  ) {
    return () => {};
  }
  if (bootstrapped) {
    return () => {};
  }
  bootstrapped = true;

  contextBridge.bindBridge(bridgeApi);
  contextBridge.initialize();

  // Expose mcpClient and pluginRegistry on window inside preload's isolated context for render_prescript components
  (window as unknown as Record<string, unknown>).mcpClient = mcpClient;
  (window as unknown as Record<string, unknown>).pluginRegistry = pluginRegistry;

  await initializeAllStores();
  await initializePluginRegistry();

  const latestSnapshotRef: { current: ChatEngineSnapshot | null } = { current: null };

  const applyAndStore = (snapshot: ChatEngineSnapshot) => {
    latestSnapshotRef.current = snapshot;
    applySnapshotToEngine(snapshot);
  };

  // Subscribe to one-way main process pushes
  const unsubSnapshot = bridgeApi.onSnapshotUpdated(applyAndStore);
  const unsubInject = bridgeApi.onInjectInstruction(payload => {
    void handleInstructionInjection(payload, latestSnapshotRef).then(result => {
      if (payload.requestId) {
        bridgeApi.reportInjectResult({
          requestId: payload.requestId,
          ok: result.ok,
          error: result.error,
        });
      }
    });
  });
  const unsubProjectDrop = attachProjectFileDropTarget(bridgeApi);
  cleanupDisposers.push(unsubSnapshot, unsubInject, unsubProjectDrop);

  // Fetch initial snapshot from main process
  try {
    const initial = await bridgeApi.getSnapshot();
    applyAndStore(initial);
  } catch (error) {
    logger.warn('Failed to fetch initial chat engine snapshot:', error);
  }

  const startDomEngine = async () => {
    try {
      await activateAdapterForCurrentHost(bridgeApi);
      automationService.initialize();
      initializeRenderer();

      // Track SPA URL transitions so adapters & main process stay aligned
      let lastHref = window.location.href;
      const urlTimer = window.setInterval(() => {
        if (window.location.href !== lastHref) {
          lastHref = window.location.href;
          void activateAdapterForCurrentHost(bridgeApi);
        }
      }, 1500);
      cleanupDisposers.push(() => clearInterval(urlTimer));
    } catch (error) {
      logger.error('Failed to start chat DOM engine:', error);
    }
  };

  if (document.readyState === 'loading') {
    const onReady = () => {
      void startDomEngine();
    };
    document.addEventListener('DOMContentLoaded', onReady, { once: true });
    cleanupDisposers.push(() => document.removeEventListener('DOMContentLoaded', onReady));
  } else {
    await startDomEngine();
  }

  return () => {
    for (const dispose of cleanupDisposers) {
      try {
        dispose();
      } catch {
        // ignore cleanup error
      }
    }
    cleanupDisposers = [];
    bootstrapped = false;
  };
}

export { contextBridge } from './core/context-bridge';
export { mcpClient } from './core/mcp-client';
export { pluginRegistry } from './plugins';
export { CODEMIRROR_ACCESSOR_SOURCE } from './main-world/editor-accessor';
