// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { RuntimeState } from '@shared';
import {
  buildTrayMenuTemplate,
  getRuntimeStateLabel,
  resolveMainLocale,
} from '@main/window/tray-menu';

const ALL_RUNTIME_STATES: readonly RuntimeState[] = [
  'idle',
  'bootstrapping',
  'starting-server',
  'waiting-server-ready',
  'starting-runner',
  'ready',
  'recovering',
  'circuit-broken',
  'stopping',
];

function createNoopHandlers() {
  return {
    onShowWorkbench: () => {},
    onToggleEmergencyPause: () => {},
    onRestartRuntime: () => {},
    onQuit: () => {},
  };
}

test('resolveMainLocale resolves explicit preferences and system language fallbacks', () => {
  assert.equal(resolveMainLocale('zh-CN', ['en-US'], 'en'), 'zh-CN');
  assert.equal(resolveMainLocale('en', ['zh-Hans-CN'], 'zh-CN'), 'en');
  assert.equal(resolveMainLocale('auto', ['zh-Hans-CN', 'en-US'], 'en'), 'zh-CN');
  assert.equal(resolveMainLocale('auto', ['en-US', 'zh-CN'], 'zh-CN'), 'en');
  assert.equal(resolveMainLocale('auto', [], 'zh-CN'), 'zh-CN');
  assert.equal(resolveMainLocale('auto', ['  '], 'zh-TW'), 'zh-CN');
  assert.equal(resolveMainLocale('auto', [], 'fr-FR'), 'en');
  assert.equal(resolveMainLocale('auto', undefined, undefined), 'en');
});

test('getRuntimeStateLabel translates all RuntimeState values in zh-CN and en', () => {
  for (const state of ALL_RUNTIME_STATES) {
    const zh = getRuntimeStateLabel('zh-CN', state);
    const en = getRuntimeStateLabel('en', state);
    assert.ok(zh.trim().length > 0, `Empty zh-CN runtime state label for ${state}`);
    assert.ok(en.trim().length > 0, `Empty en runtime state label for ${state}`);
    assert.notEqual(zh, en, `Expected distinct zh-CN and en labels for ${state}`);
  }
  assert.equal(getRuntimeStateLabel('zh-CN', 'ready'), '就绪');
  assert.equal(getRuntimeStateLabel('en', 'ready'), 'Ready');
});

test('buildTrayMenuTemplate renders Chinese tray menu labels and emergency pause toggle', () => {
  const normalMenu = buildTrayMenuTemplate({
    locale: 'zh-CN',
    runtimeState: 'ready',
    emergencyPaused: false,
    handlers: createNoopHandlers(),
  });

  assert.equal(normalMenu[0]?.label, 'SuperCodex Studio（就绪）');
  assert.equal(normalMenu[0]?.enabled, false);
  assert.equal(normalMenu[1]?.type, 'separator');
  assert.equal(normalMenu[2]?.label, '显示工作台');
  assert.equal(normalMenu[3]?.label, '紧急暂停自动执行');
  assert.equal(normalMenu[3]?.type, 'checkbox');
  assert.equal(normalMenu[3]?.checked, false);
  assert.equal(normalMenu[4]?.label, '重启内置运行时');
  assert.equal(normalMenu[5]?.type, 'separator');
  assert.equal(normalMenu[6]?.label, '退出 SuperCodex Studio');

  const pausedMenu = buildTrayMenuTemplate({
    locale: 'zh-CN',
    runtimeState: 'recovering',
    emergencyPaused: true,
    handlers: createNoopHandlers(),
  });

  assert.equal(pausedMenu[0]?.label, 'SuperCodex Studio（恢复中）');
  assert.equal(pausedMenu[3]?.label, '恢复自动执行');
  assert.equal(pausedMenu[3]?.checked, true);
});

test('buildTrayMenuTemplate renders English tray menu labels and invokes handlers', () => {
  const invoked: string[] = [];
  const menu = buildTrayMenuTemplate({
    locale: 'en',
    runtimeState: 'circuit-broken',
    emergencyPaused: true,
    handlers: {
      onShowWorkbench: () => invoked.push('show'),
      onToggleEmergencyPause: () => invoked.push('pause'),
      onRestartRuntime: () => invoked.push('restart'),
      onQuit: () => invoked.push('quit'),
    },
  });

  assert.equal(menu[0]?.label, 'SuperCodex Studio (Circuit Broken)');
  assert.equal(menu[2]?.label, 'Show Workbench');
  assert.equal(menu[3]?.label, 'Resume Auto-Execute');
  assert.equal(menu[3]?.checked, true);
  assert.equal(menu[4]?.label, 'Restart Embedded Runtime');
  assert.equal(menu[6]?.label, 'Quit SuperCodex Studio');

  (menu[2]?.click as (() => void) | undefined)?.();
  (menu[3]?.click as (() => void) | undefined)?.();
  (menu[4]?.click as (() => void) | undefined)?.();
  (menu[6]?.click as (() => void) | undefined)?.();
  assert.deepEqual(invoked, ['show', 'pause', 'restart', 'quit']);
});
