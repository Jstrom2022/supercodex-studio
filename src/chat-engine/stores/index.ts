import { useAppStore } from './app.store';
import { useConnectionStore } from './connection.store';
import { useToolStore } from './tool.store';
import { useUIStore } from './ui.store';
import { useAdapterStore } from './adapter.store';
import { useConfigStore } from './config.store';
import { createLogger } from '@shared';

const logger = createLogger('Stores');

// Export all stores
export { useAppStore } from './app.store';
export type { AppState } from './app.store';

export { useConnectionStore } from './connection.store';
export type { ConnectionState } from './connection.store';

export { useToolStore } from './tool.store';
export type { ToolState } from './tool.store';

export { useUIStore } from './ui.store';
export type { UIState } from './ui.store';

export { useAdapterStore } from './adapter.store';
export type { AdapterState } from './adapter.store';

export { useConfigStore } from './config.store';
export type { ConfigState, FeatureFlag, UserProperties, NotificationConfig, RemoteNotification } from './config.store';

// Potentially a root store or combined state if needed, though Zustand encourages individual store usage.
// For now, individual exports are fine.

// Example of a combined state selector hook (if needed for components that use multiple stores)
/*
import { shallow } from 'zustand/shallow';

export const useRootStoreState = () => {
  const appState = useAppStore(state => ({ ...state }), shallow);
  const uiState = useUIStore(state => ({ ...state }), shallow);
  // ... other stores

  return {
    app: appState,
    ui: uiState,
    // ... other store states
  };
};
*/

export async function initializeAllStores(): Promise<void> {
  logger.debug('Initializing all stores...');
  useConnectionStore.getState();
  useToolStore.getState();
  useUIStore.getState();
  useAdapterStore.getState();

  const configStore = useConfigStore.getState();
  configStore.setUserProperties({
    extensionVersion: '1.0.0',
    lastActiveDate: new Date().toISOString(),
    browserVersion: navigator.userAgent,
    platform: navigator.platform,
    language: navigator.language,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

  if (!useAppStore.getState().isInitialized) {
    await useAppStore.getState().initialize();
  }

  logger.debug('All stores accessed/initialized.');
}
