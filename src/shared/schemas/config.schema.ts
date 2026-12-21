// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { z } from 'zod';

export const WorkspaceProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1),
  isDefault: z.boolean().default(false),
  readOnly: z.boolean().default(false),
  addedAt: z.string().datetime(),
});
export type WorkspaceProject = z.infer<typeof WorkspaceProjectSchema>;

export const RunnerPolicyConfigSchema = z.object({
  allowRawShell: z.boolean().default(true),
  allowFileWrite: z.boolean().default(true),
  readOnlySafeMode: z.boolean().default(false),
  maxTimeoutSecs: z.number().int().min(10).max(7200).default(3600),
  maxOutputBytes: z.number().int().min(4096).max(4 * 1024 * 1024).default(262144),
});
export type RunnerPolicyConfig = z.infer<typeof RunnerPolicyConfigSchema>;

export const McpUpstreamConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  namespace: z
    .string()
    .min(1)
    .regex(/^[a-zA-Z0-9_-]+$/),
  transport: z.enum(['stdio', 'streamable-http', 'sse', 'websocket']),
  enabled: z.boolean().default(true),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().url().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  hasSecretAuth: z.boolean().optional(),
});
export type McpUpstreamConfig = z.infer<typeof McpUpstreamConfigSchema>;

export const ChatTabSavedSchema = z.object({
  id: z.string().min(1),
  siteId: z.string().min(1),
  title: z.string().min(1),
  url: z.string().url(),
  pinned: z.boolean().optional(),
});
export type ChatTabSaved = z.infer<typeof ChatTabSavedSchema>;

export const AutomationConfigSchema = z.object({
  autoExecute: z.boolean().default(true),
  autoInsert: z.boolean().default(true),
  autoSubmit: z.boolean().default(true),
  autoExecuteDelayMs: z.number().int().min(0).max(30_000).default(300),
  autoInsertDelayMs: z.number().int().min(0).max(30_000).default(500),
  autoSubmitDelayMs: z.number().int().min(0).max(30_000).default(1000),
});
export type AutomationConfig = z.infer<typeof AutomationConfigSchema>;

export const PromptConfigSchema = z.object({
  mode: z.enum(['compact', 'full']).default('compact'),
  useRtkWithWebCodex: z.boolean().default(true),
  customInstructions: z.string().default(''),
  customInstructionsEnabled: z.boolean().default(false),
  autoSwitchGeminiTaskMode: z.boolean().default(true),
});
export type PromptConfig = z.infer<typeof PromptConfigSchema>;

export const PreviewBrowserConfigSchema = z.object({
  enabled: z.boolean().default(false),
  aiCanRead: z.boolean().default(true),
  aiCanControl: z.boolean().default(false),
  defaultUrl: z.string().default('http://127.0.0.1:3000'),
  blockedHosts: z.array(z.string()).default([]),
});
export type PreviewBrowserConfig = z.infer<typeof PreviewBrowserConfigSchema>;

export const RuntimeConfigSchema = z.object({
  mode: z.enum(['embedded', 'external']).default('embedded'),
  preferredPort: z.number().int().min(1024).max(65535).default(58240),
  externalServerUrl: z.string().default(''),
  externalUsername: z.string().default('studio'),
  preferBundledRtk: z.boolean().default(true),
  customBinDir: z.string().default(''),
  deviceName: z.string().default('studio-local'),
});
export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>;

export const CookieSyncBrowserSchema = z.enum(['chrome', 'edge']);
export type CookieSyncBrowser = z.infer<typeof CookieSyncBrowserSchema>;

export const DEFAULT_MUSE_KEEPALIVE_TIMES = ['09:00', '21:00'] as const;
export const MAX_MUSE_KEEPALIVE_TIMES = 12;
export const MUSE_KEEPALIVE_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function normalizeMuseKeepaliveTimes(times: readonly string[]): string[] {
  const unique = new Set<string>();
  for (const raw of times) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (MUSE_KEEPALIVE_TIME_RE.test(trimmed)) {
      unique.add(trimmed);
    }
  }
  return Array.from(unique).sort().slice(0, MAX_MUSE_KEEPALIVE_TIMES);
}

export const MuseGatewayConfigSchema = z.object({
  enabled: z.boolean().default(false),
  port: z.number().int().min(1024).max(65535).default(18610),
  allowLanAccess: z.boolean().default(false),
  maxConcurrency: z.number().int().min(1).max(4).default(2),
  useWorkspaceSession: z.boolean().default(true),
  keepaliveEnabled: z.boolean().default(true),
  keepaliveTimes: z
    .array(z.string().regex(MUSE_KEEPALIVE_TIME_RE))
    .max(MAX_MUSE_KEEPALIVE_TIMES)
    .default(() => [...DEFAULT_MUSE_KEEPALIVE_TIMES])
    .transform(arr => Array.from(new Set(arr)).sort()),
  estimateUsage: z.boolean().default(false),
  allowPrivateRefImages: z.boolean().default(false),
  mediaRetentionDays: z.number().int().min(0).max(365).default(7),
});
export type MuseGatewayConfig = z.infer<typeof MuseGatewayConfigSchema>;

export const AppPreferencesSchema = z.object({
  language: z.enum(['auto', 'en', 'zh-CN']).default('auto'),
  theme: z.enum(['system', 'light', 'dark']).default('dark'),
  sidebarCollapsed: z.boolean().default(false),
  sidebarWidth: z.number().int().min(280).max(460).default(320),
  previewVisible: z.boolean().default(false),
  previewRatio: z.number().min(0.2).max(0.75).default(0.42),
  editorVisible: z.boolean().default(false),
  editorRatio: z.number().min(0.25).max(0.78).default(0.5),
  editorMaximized: z.boolean().default(false),
  closeToTray: z.boolean().default(true),
  autoLaunch: z.boolean().default(false),
  onboardingCompleted: z.boolean().default(false),
  migrationBannerDismissed: z.boolean().default(false),
  cookieSyncEnabled: z.boolean().default(false),
  cookieSyncBrowser: CookieSyncBrowserSchema.nullable().default(null),
  cookieSyncProfile: z.string().default(''),
});
export type AppPreferences = z.infer<typeof AppPreferencesSchema>;

export const StudioPersistedConfigSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  preferences: AppPreferencesSchema.default(() => AppPreferencesSchema.parse({})),
  runtime: RuntimeConfigSchema.default(() => RuntimeConfigSchema.parse({})),
  runnerPolicy: RunnerPolicyConfigSchema.default(() => RunnerPolicyConfigSchema.parse({})),
  projects: z.array(WorkspaceProjectSchema).default([]),
  automation: AutomationConfigSchema.default(() => AutomationConfigSchema.parse({})),
  prompt: PromptConfigSchema.default(() => PromptConfigSchema.parse({})),
  preview: PreviewBrowserConfigSchema.default(() => PreviewBrowserConfigSchema.parse({})),
  museGateway: MuseGatewayConfigSchema.default(() => MuseGatewayConfigSchema.parse({})),
  upstreams: z.array(McpUpstreamConfigSchema).default([]),
  disabledTools: z.array(z.string()).default([]),
  openTabs: z.array(ChatTabSavedSchema).default([]),
  activeTabId: z.string().default(''),
});

export type StudioPersistedConfig = z.infer<typeof StudioPersistedConfigSchema>;

export function createDefaultStudioConfig(): StudioPersistedConfig {
  return StudioPersistedConfigSchema.parse({});
}

export interface BuiltinAiSite {
  id: string;
  name: string;
  url: string;
  hostname: string;
  badgeColor: string;
  category: 'primary' | 'secondary';
}

export const BUILTIN_AI_SITES: readonly BuiltinAiSite[] = [
  { id: 'chatgpt', name: 'ChatGPT', url: 'https://chatgpt.com/', hostname: 'chatgpt.com', badgeColor: '#10a37f', category: 'primary' },
  { id: 'claude', name: 'Claude', url: 'https://claude.ai/new', hostname: 'claude.ai', badgeColor: '#d97757', category: 'primary' },
  { id: 'gemini', name: 'Gemini', url: 'https://gemini.google.com/app', hostname: 'gemini.google.com', badgeColor: '#4285f4', category: 'primary' },
  { id: 'aistudio', name: 'AI Studio', url: 'https://aistudio.google.com/', hostname: 'aistudio.google.com', badgeColor: '#1a73e8', category: 'primary' },
  { id: 'deepseek', name: 'DeepSeek', url: 'https://chat.deepseek.com/', hostname: 'chat.deepseek.com', badgeColor: '#4d6bfe', category: 'primary' },
  { id: 'grok', name: 'Grok', url: 'https://grok.com/', hostname: 'grok.com', badgeColor: '#111827', category: 'primary' },
  {
    id: 'microsoft-copilot',
    name: 'Microsoft Copilot',
    url: 'https://copilot.cloud.microsoft/',
    hostname: 'copilot.cloud.microsoft',
    badgeColor: '#0078d4',
    category: 'primary',
  },
  { id: 'perplexity', name: 'Perplexity', url: 'https://www.perplexity.ai/', hostname: 'www.perplexity.ai', badgeColor: '#20b2aa', category: 'secondary' },
  { id: 'qwen', name: 'Qwen Chat', url: 'https://chat.qwen.ai/', hostname: 'chat.qwen.ai', badgeColor: '#6366f1', category: 'secondary' },
  { id: 'kimi', name: 'Kimi', url: 'https://kimi.moonshot.cn/', hostname: 'kimi.moonshot.cn', badgeColor: '#2563eb', category: 'secondary' },
  { id: 'zhipu', name: 'Z.ai / GLM', url: 'https://chat.z.ai/', hostname: 'chat.z.ai', badgeColor: '#0ea5e9', category: 'secondary' },
  { id: 'mistral', name: 'Mistral Le Chat', url: 'https://chat.mistral.ai/', hostname: 'chat.mistral.ai', badgeColor: '#f97316', category: 'secondary' },
  { id: 'github-copilot', name: 'GitHub Copilot', url: 'https://github.com/copilot', hostname: 'github.com', badgeColor: '#24292f', category: 'secondary' },
  { id: 'openrouter', name: 'OpenRouter Chat', url: 'https://openrouter.ai/chat', hostname: 'openrouter.ai', badgeColor: '#7c3aed', category: 'secondary' },
  { id: 't3chat', name: 'T3 Chat', url: 'https://t3.chat/', hostname: 't3.chat', badgeColor: '#ec4899', category: 'secondary' },
] as const;
