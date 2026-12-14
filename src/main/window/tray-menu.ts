// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { MenuItemConstructorOptions } from 'electron';
import {
  resolveLocale,
  translateForLocale,
  type LanguagePreference,
  type MessageKey,
  type RuntimeState,
  type UiLocale,
} from '@shared';

const RUNTIME_STATE_MESSAGE_KEYS: Record<RuntimeState, MessageKey> = {
  idle: 'studio.runtime.state.idle',
  bootstrapping: 'studio.runtime.state.bootstrapping',
  'starting-server': 'studio.runtime.state.startingServer',
  'waiting-server-ready': 'studio.runtime.state.waitingServerReady',
  'starting-runner': 'studio.runtime.state.startingRunner',
  ready: 'studio.runtime.state.ready',
  recovering: 'studio.runtime.state.recovering',
  'circuit-broken': 'studio.runtime.state.circuitBroken',
  stopping: 'studio.runtime.state.stopping',
};

export interface TrayMenuHandlers {
  onShowWorkbench: () => void;
  onToggleEmergencyPause: () => void;
  onRestartRuntime: () => void;
  onQuit: () => void;
}

export interface BuildTrayMenuOptions {
  locale: UiLocale;
  runtimeState: RuntimeState;
  emergencyPaused: boolean;
  handlers: TrayMenuHandlers;
}

export function resolveMainLocale(
  preference: LanguagePreference,
  preferredLanguages?: readonly string[],
  fallbackLocale?: string,
): UiLocale {
  const candidates: string[] = [];
  if (Array.isArray(preferredLanguages)) {
    for (const lang of preferredLanguages) {
      if (typeof lang === 'string' && lang.trim().length > 0) {
        candidates.push(lang);
      }
    }
  }
  if (typeof fallbackLocale === 'string' && fallbackLocale.trim().length > 0) {
    candidates.push(fallbackLocale);
  }
  return resolveLocale(preference, candidates);
}

export function getRuntimeStateLabel(locale: UiLocale, state: RuntimeState): string {
  return translateForLocale(locale, RUNTIME_STATE_MESSAGE_KEYS[state]);
}

export function buildTrayMenuTemplate(options: BuildTrayMenuOptions): MenuItemConstructorOptions[] {
  const { locale, runtimeState, emergencyPaused, handlers } = options;
  const stateLabel = getRuntimeStateLabel(locale, runtimeState);

  return [
    {
      label: translateForLocale(locale, 'studio.tray.statusTitle', { state: stateLabel }),
      enabled: false,
    },
    { type: 'separator' },
    {
      label: translateForLocale(locale, 'studio.tray.showWorkbench'),
      click: handlers.onShowWorkbench,
    },
    {
      label: translateForLocale(
        locale,
        emergencyPaused ? 'studio.tray.resumeAutoExecute' : 'studio.tray.pauseAutoExecute',
      ),
      type: 'checkbox',
      checked: emergencyPaused,
      click: handlers.onToggleEmergencyPause,
    },
    {
      label: translateForLocale(locale, 'studio.tray.restartRuntime'),
      click: handlers.onRestartRuntime,
    },
    { type: 'separator' },
    {
      label: translateForLocale(locale, 'studio.tray.quit'),
      click: handlers.onQuit,
    },
  ];
}
