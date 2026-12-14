import { createLogger } from '@shared';

const logger = createLogger('Index');

export * from './plugin-types';
export { pluginRegistry, initializePluginRegistry, cleanupPluginRegistry } from './plugin-registry';
export { BaseAdapterPlugin } from './adapters/base.adapter';
export { DefaultAdapter } from './adapters/default.adapter';
export { GeminiAdapter } from './adapters/gemini.adapter';
export { GrokAdapter } from './adapters/grok.adapter';
export { PerplexityAdapter } from './adapters/perplexity.adapter';
export { OpenRouterAdapter } from './adapters/openrouter.adapter';
export { DeepSeekAdapter } from './adapters/deepseek.adapter';
export { T3ChatAdapter } from './adapters/t3chat.adapter';
export { AIStudioAdapter } from './adapters/aistudio.adapter';
export { MistralAdapter } from './adapters/mistral.adapter';
export { GitHubCopilotAdapter } from './adapters/ghcopilot.adapter';
export { ClaudeAdapter } from './adapters/claude.adapter';
export { ChatGPTAdapter } from './adapters/chatgpt.adapter';
export { KimiAdapter } from './adapters/kimi.adapter';
export { QwenAdapter } from './adapters/qwenchat.adapter';
export { ZAdapter } from './adapters/z.adapter';
export { MuseAdapter } from './adapters/muse.adapter';
export { MsCopilotAdapter } from './adapters/mscopilot.adapter';
export { createPluginContext } from './plugin-context';

// Plugin cleanup function
export async function cleanupPluginSystem(): Promise<void> {
  try {
    const { pluginRegistry } = await import('./plugin-registry');
    await pluginRegistry.cleanup();
    logger.debug('[Plugin System] Cleaned up successfully');
  } catch (error) {
    logger.error('[Plugin System] Failed to cleanup:', error);
  }
}

// Development utilities
if (process.env.NODE_ENV === 'development') {
  (window as any).__pluginSystem = {
    async getRegistry() {
      const { pluginRegistry } = await import('./plugin-registry');
      return pluginRegistry;
    },
    cleanup: cleanupPluginSystem,
    async initialize() {
      const { initializePluginRegistry } = await import('./plugin-registry');
      return initializePluginRegistry();
    },
  };
}
