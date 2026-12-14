// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { createLogger } from '@shared';

const logger = createLogger('logMessage');

export const logMessage = (message: string): void => {
  logger.debug(`: ${message}`);
};

export const injectCSSIntoShadowDOM = async (shadowRoot: ShadowRoot, cssText: string): Promise<void> => {
  if (!shadowRoot) {
    throw new Error('Shadow root is not available for style injection');
  }
  const styleElement = document.createElement('style');
  styleElement.textContent = cssText;
  shadowRoot.appendChild(styleElement);
};

export const debugShadowDomStyles = (_shadowRoot: ShadowRoot): void => {
  // No-op in desktop mode
};
