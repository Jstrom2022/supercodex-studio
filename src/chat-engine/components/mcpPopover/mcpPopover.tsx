// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type React from 'react';

export interface MCPPopoverProps {
  toggleStateManager?: unknown;
  adapterButtonConfig?: unknown;
  adapterName?: string;
}

/**
 * Desktop no-op stub for the legacy Chrome extension inline popover trigger.
 * In SuperCodex Studio, all automation toggles, instruction injection, and tool
 * controls live natively in the Electron Control Sidebar.
 */
export const MCPPopover: React.FC<MCPPopoverProps> = () => null;

export default MCPPopover;
