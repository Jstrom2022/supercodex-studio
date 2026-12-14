// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Desktop client does not send remote telemetry; kept as a zero-overhead no-op
 * to preserve call-site compatibility across ported chat-engine modules.
 */
export const telemetry = (_feature: string): void => {
  // Intentionally disabled in SuperCodex Studio.
};
