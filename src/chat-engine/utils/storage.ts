// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { logMessage } from './helpers';

export interface SidebarPreferences {
  isPushMode: boolean;
  sidebarWidth: number;
  isMinimized: boolean;
  autoSubmit: boolean;
  theme: 'light' | 'dark' | 'system';
  customInstructions: string;
  customInstructionsEnabled: boolean;
}

export interface ToolPermission {
  serverName: string;
  toolName: string;
  permission: 'always' | 'once' | 'never';
  url: string;
  timestamp: number;
}

const TOOL_PERMISSIONS_KEY = 'mcp_tool_permissions';
const TOOL_PERMISSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
let permissionsPruned = false;

const DEFAULT_PREFERENCES: SidebarPreferences = {
  isPushMode: false,
  sidebarWidth: 320,
  isMinimized: false,
  autoSubmit: false,
  theme: 'system',
  customInstructions: '',
  customInstructionsEnabled: false,
};

// In-memory state (in Electron desktop app, authoritative persistence lives in main process config.json)
let inMemoryPrefs: SidebarPreferences = { ...DEFAULT_PREFERENCES };
let inMemoryEnabledTools: Set<string> = new Set();
let inMemoryKnownTools: Set<string> | null = null;

export const getSidebarPreferences = async (): Promise<SidebarPreferences> => ({ ...inMemoryPrefs });

export const saveSidebarPreferences = async (preferences: Partial<SidebarPreferences>): Promise<void> => {
  inMemoryPrefs = { ...inMemoryPrefs, ...preferences };
};

export const getToolPermissions = (): ToolPermission[] => {
  try {
    const storedData = localStorage.getItem(TOOL_PERMISSIONS_KEY);
    if (!storedData) return [];
    const permissions = JSON.parse(storedData) as ToolPermission[];
    if (!permissionsPruned) {
      permissionsPruned = true;
      const cutoff = Date.now() - TOOL_PERMISSION_TTL_MS;
      const fresh = permissions.filter(p => p.timestamp >= cutoff);
      if (fresh.length < permissions.length) {
        localStorage.setItem(TOOL_PERMISSIONS_KEY, JSON.stringify(fresh));
        return fresh;
      }
    }
    return permissions;
  } catch (error) {
    logMessage(`[Storage] Error retrieving tool permissions: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
};

export const saveToolPermission = (permission: ToolPermission): void => {
  if (permission.permission === 'once' || permission.permission === 'never') return;
  try {
    const currentPermissions = getToolPermissions();
    const filteredPermissions = currentPermissions.filter(
      p => !(p.serverName === permission.serverName && p.toolName === permission.toolName && p.url === permission.url),
    );
    if (permission.permission === 'always') {
      filteredPermissions.push(permission);
    }
    localStorage.setItem(TOOL_PERMISSIONS_KEY, JSON.stringify(filteredPermissions));
  } catch (error) {
    logMessage(`[Storage] Error saving tool permission: ${error instanceof Error ? error.message : String(error)}`);
  }
};

export const checkToolPermission = (serverName: string, toolName: string): 'always' | null => {
  try {
    const permissions = getToolPermissions();
    const currentUrl = window.location.href;
    const permission = permissions.find(
      p => p.serverName === serverName && p.toolName === toolName && p.url === currentUrl,
    );
    return permission?.permission === 'always' ? 'always' : null;
  } catch {
    return null;
  }
};

export const clearToolPermission = (serverName: string, toolName: string, url: string): void => {
  try {
    const permissions = getToolPermissions();
    const updated = permissions.filter(
      p => !(p.serverName === serverName && p.toolName === toolName && p.url === url),
    );
    localStorage.setItem(TOOL_PERMISSIONS_KEY, JSON.stringify(updated));
  } catch (error) {
    logMessage(`[Storage] Error clearing tool permission: ${error instanceof Error ? error.message : String(error)}`);
  }
};

export const getToolEnablementState = async (): Promise<Set<string>> => new Set(inMemoryEnabledTools);

export const saveToolEnablementState = async (enabledTools: Set<string>): Promise<void> => {
  inMemoryEnabledTools = new Set(enabledTools);
};

export const getKnownTools = async (): Promise<Set<string> | null> =>
  inMemoryKnownTools ? new Set(inMemoryKnownTools) : null;

export const saveKnownTools = async (known: Set<string>): Promise<void> => {
  inMemoryKnownTools = new Set(known);
};

export const clearToolEnablementState = async (): Promise<void> => {
  inMemoryEnabledTools = new Set();
};
