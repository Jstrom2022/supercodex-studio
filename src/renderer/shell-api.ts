// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { ShellIpcBridgeApi } from '@shared';

declare global {
  interface Window {
    supercodexShell: ShellIpcBridgeApi;
  }
}

export function getShellApi(): ShellIpcBridgeApi {
  return window.supercodexShell;
}
