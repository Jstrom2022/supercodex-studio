// Re-export all utility functions
import { createLogger } from '@shared';
import {
  detectTheme,
  forceThemeRedetection,
  isDarkTheme,
  updateAllFunctionBlockThemes,
} from './themeDetector';

const logger = createLogger('RenderPrescriptUtils');

export * from './dom';
export * from './svgDom';
export * from './codeBlockText';
export * from './performance';
export * from './themeDetector';

// Add a global utility for theme control that can be accessed from the console
if (typeof window !== 'undefined') {
  (window as any).themeControl = {
    reset: () => {
      forceThemeRedetection();
      updateAllFunctionBlockThemes();
      logger.debug('Theme detection reset.');
    },
    detect: () => {
      const theme = detectTheme();
      const isDark = isDarkTheme();
      logger.debug(`Detected theme: ${theme}`);
      logger.debug(`Using ${isDark ? 'dark' : 'light'} theme`);
      return { theme, isDark };
    },
  };

  logger.debug('[Theme Detector] Global theme control available via window.themeControl');
}
