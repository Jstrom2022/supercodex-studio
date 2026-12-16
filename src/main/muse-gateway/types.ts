// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { MuseQuotaDto } from '@shared';

export const WORKSPACE_ACCOUNT_ID = 'workspace';
export const MUSE_SITE_URL = 'https://muse.ai/';
export const MUSE_THREAD_NEW_URL = 'https://muse.ai/thread/new';

export const ESSENTIAL_MUSE_COOKIES = ['hatch_sess'] as const;
export const ONE_TAP_COOKIE = '__Host-hatch_one_tap';
export const DEVICE_COOKIE = 'hatch_native_auth_device';

/** Short-lived native auth handshake cookies that should never be persisted. */
export const EPHEMERAL_AUTH_COOKIES = new Set<string>([
  'hatch_native_auth_csrf',
  'hatch_native_auth_state',
  'hatch_native_auth_temp',
  'hatch_native_auth_save_login',
  'hatch_native_auth_provider_sso',
  'hatch_native_auth_provider_disclosure',
  'hatch_native_auth_provider_completion',
  'oauth_csrf_token',
  'hatch_post_login_oauth_url',
]);

/** Renewal thresholds (seconds) mirroring muse.ai cookie lifetimes. */
export const VML_TTL_SECS = 2 * 86_400; // 48h workspace lease
export const SESS_RENEW_THRESHOLD_SECS = 15 * 86_400; // 30d main session
export const DEVICE_RENEW_THRESHOLD_SECS = 15 * 86_400; // 30d native auth device
export const ONETAP_RENEW_THRESHOLD_SECS = 30 * 86_400; // 90d one-tap credential

export const MAX_REFERENCE_FILES = 10;
export const MAX_REFERENCE_FILE_BYTES = 40 * 1024 * 1024;
export const MAX_REFERENCE_TOTAL_BYTES = 100 * 1024 * 1024;
export const MAX_REFERENCE_VIDEO_SECONDS = 120;

export type MuseCookieMap = Record<string, string>;
export type MuseCookieExpiryMap = Record<string, number>;

export interface MuseSessionCredentials {
  cookies: MuseCookieMap;
  cookiesExp: MuseCookieExpiryMap;
}

export interface MuseAccountMeta {
  id: string;
  label: string;
  enabled: boolean;
  createdAt: number;
  expiryAnchor: number | null;
  expiresAt: number | null;
  lastUsed: number | null;
  lastKeepalive: number | null;
  checkedAt: number | null;
  useCount: number;
  ok: boolean | null;
  note: string;
  quota?: MuseQuotaDto | null;
}

export interface MuseResolvedAccount {
  id: string;
  label: string;
  source: 'workspace' | 'pool';
  enabled: boolean;
  cookies: MuseCookieMap;
  cookiesExp: MuseCookieExpiryMap;
  meta: MuseAccountMeta;
}

export interface MuseTaskResultMeta {
  filename: string;
  path: string;
  size: number;
  kind: 'image' | 'video';
  mime?: string;
  width?: number;
  height?: number;
}

export interface MuseTaskRecord {
  id: string;
  kind: 'image' | 'video';
  prompt: string;
  apiPrompt?: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  progress: number;
  createdAt: number;
  updatedAt: number;
  size?: string;
  responseFormat?: 'url' | 'b64_json';
  apiStyle?: 'openai' | 'xai';
  duration?: number;
  accountId?: string;
  idempotencyKeyHash?: string;
  requestHash?: string;
  result?: MuseTaskResultMeta | null;
  error?: string | null;
}

export interface MuseChatContentPart {
  type?: string;
  text?: string;
  image_url?: string | { url?: string };
}

export interface MuseChatMessage {
  role: string;
  content?: string | MuseChatContentPart[] | null;
  tool_calls?: unknown[];
}

export interface MuseImageRequest {
  prompt: string;
  model?: string;
  size?: string;
  aspect_ratio?: string;
  ratio?: string;
  resolution?: string;
  response_format?: 'url' | 'b64_json';
  timeout?: number;
  extra?: string;
  async?: boolean;
  images?: unknown[];
  reference_images?: unknown[];
  reference_image_urls?: unknown[];
  image_urls?: unknown[];
  input_images?: unknown[];
  reference_image?: unknown;
  image_url?: unknown;
  image?: unknown;
  input_reference?: unknown;
  first_frame_image?: unknown;
  video?: unknown;
  videos?: unknown[];
  audios?: unknown[];
  files?: unknown[];
}

export interface MuseVideoRequest {
  prompt: string;
  model?: string;
  size?: string;
  aspect_ratio?: string;
  ratio?: string;
  duration?: number;
  resolution?: string;
  timeout?: number;
  extra?: string;
  images?: unknown[];
  reference_images?: unknown[];
  reference_image_urls?: unknown[];
  image_urls?: unknown[];
  input_images?: unknown[];
  reference_image?: unknown;
  image_url?: unknown;
  image?: unknown;
  input_reference?: unknown;
  first_frame_image?: unknown;
  video?: unknown;
  videos?: unknown[];
  audios?: unknown[];
  files?: unknown[];
}

export interface MusePreparedReference {
  dataUrl: string;
  mime: string;
  kind: 'image' | 'video' | 'audio' | 'document';
  bytes: Buffer;
  sha256: string;
}

export interface MuseGenerationOutput {
  path: string;
  filename: string;
  size: number;
  ext: string;
  mime: string;
  kind: 'image' | 'video';
  width?: number;
  height?: number;
}

export interface MuseModelDescriptor {
  id: string;
  object: 'model';
  owned_by: 'muse';
  description: string;
}

export const MUSE_MODELS: readonly MuseModelDescriptor[] = [
  {
    id: 'muse-spark',
    object: 'model',
    owned_by: 'muse',
    description: 'Muse Spark — Text & code chat (web session, streaming SSE & vision)',
  },
  {
    id: 'muse-image',
    object: 'model',
    owned_by: 'muse',
    description: 'Muse Image — Text-to-image & reference image editing',
  },
  {
    id: 'muse-video',
    object: 'model',
    owned_by: 'muse',
    description: 'Muse Video — Text-to-video & image-to-video generation',
  },
] as const;

export const MUSE_MODEL_ALIASES: Record<string, string> = {
  // Chat / code -> muse-spark
  'muse-text': 'muse-spark',
  'muse-chat': 'muse-spark',
  'muse-llm': 'muse-spark',
  koda: 'muse-spark',
  'gpt-3.5-turbo': 'muse-spark',
  'gpt-4': 'muse-spark',
  'gpt-4-turbo': 'muse-spark',
  'gpt-4o': 'muse-spark',
  'gpt-4o-mini': 'muse-spark',
  'gpt-4.1': 'muse-spark',
  'gpt-4.1-mini': 'muse-spark',
  'gpt-5': 'muse-spark',
  'gpt-5-codex': 'muse-spark',
  o1: 'muse-spark',
  'o1-mini': 'muse-spark',
  o3: 'muse-spark',
  'o3-mini': 'muse-spark',
  'o4-mini': 'muse-spark',
  codex: 'muse-spark',
  'codex-mini-latest': 'muse-spark',
  'claude-3-5-sonnet': 'muse-spark',
  'claude-3-5-sonnet-latest': 'muse-spark',
  'claude-3-5-sonnet-20241022': 'muse-spark',
  'claude-3-7-sonnet': 'muse-spark',
  'claude-sonnet-4': 'muse-spark',
  'claude-opus-4': 'muse-spark',
  'claude-3-opus': 'muse-spark',
  'claude-3-haiku': 'muse-spark',
  'deepseek-chat': 'muse-spark',
  'deepseek-coder': 'muse-spark',
  'deepseek-reasoner': 'muse-spark',
  'qwen-coder': 'muse-spark',
  'gemini-2.5-pro': 'muse-spark',
  'gemini-2.5-flash': 'muse-spark',
  // Image -> muse-image
  'muse-img': 'muse-image',
  'dall-e': 'muse-image',
  'dall-e-3': 'muse-image',
  'gpt-image-1': 'muse-image',
  flux: 'muse-image',
  midjourney: 'muse-image',
  // Video -> muse-video
  'muse-vid': 'muse-video',
  'muse-videos': 'muse-video',
  sora: 'muse-video',
  'sora-2': 'muse-video',
  veo: 'muse-video',
  'veo-3': 'muse-video',
  kling: 'muse-video',
  runway: 'muse-video',
};

export function resolveMuseModel(name: string | undefined | null, defaultModel = 'muse-spark'): string {
  const normalized = (name ?? '').trim().toLowerCase();
  if (!normalized) return defaultModel;
  return MUSE_MODEL_ALIASES[normalized] ?? normalized;
}

export class MuseAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MuseAuthError';
  }
}

export class MuseGenerationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MuseGenerationError';
  }
}

export class MuseSessionUnavailableError extends MuseGenerationError {
  readonly cookies: MuseCookieMap;
  readonly cookiesExp: MuseCookieExpiryMap;
  readonly rotated: boolean;

  constructor(
    message: string,
    cookies: MuseCookieMap = {},
    cookiesExp: MuseCookieExpiryMap = {},
    rotated = false,
  ) {
    super(message);
    this.name = 'MuseSessionUnavailableError';
    this.cookies = cookies;
    this.cookiesExp = cookiesExp;
    this.rotated = rotated;
  }
}

export class MuseModelRefusalError extends MuseGenerationError {
  constructor(message: string) {
    super(message);
    this.name = 'MuseModelRefusalError';
  }
}

export class MuseServiceBusyError extends MuseGenerationError {
  constructor(message: string) {
    super(message);
    this.name = 'MuseServiceBusyError';
  }
}

export class MuseRefSafetyError extends MuseGenerationError {
  constructor(message: string) {
    super(message);
    this.name = 'MuseRefSafetyError';
  }
}

export class MuseCancelledError extends MuseGenerationError {
  constructor(message = 'Request cancelled') {
    super(message);
    this.name = 'MuseCancelledError';
  }
}

export interface MuseChatStreamParams {
  accountId: string;
  cookies: MuseCookieMap;
  cookiesExp: MuseCookieExpiryMap;
  prompt: string;
  timeoutMs: number;
  referenceFiles?: MusePreparedReference[];
  signal?: AbortSignal;
}

export interface MuseGenerateMediaParams {
  accountId: string;
  cookies: MuseCookieMap;
  cookiesExp: MuseCookieExpiryMap;
  prompt: string;
  expect: 'image' | 'video';
  timeoutMs: number;
  mediaDir: string;
  referenceFiles?: MusePreparedReference[];
  onProgress?: (progress: number) => void;
  signal?: AbortSignal;
}

export interface MuseWorkerPort {
  chatStream(params: MuseChatStreamParams): AsyncGenerator<string, void, unknown>;
  generateMedia(params: MuseGenerateMediaParams): Promise<MuseGenerationOutput>;
  verifySessionPage(
    accountId: string,
    cookies: MuseCookieMap,
    cookiesExp: MuseCookieExpiryMap,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; rotatedCookies?: MuseSessionCredentials }>;
  queryQuota(
    accountId: string,
    cookies: MuseCookieMap,
    cookiesExp: MuseCookieExpiryMap,
    signal?: AbortSignal,
  ): Promise<MuseQuotaDto>;
  readRotatedCookies(accountId: string): Promise<MuseSessionCredentials | null>;
  closeAccountWorker(accountId: string): Promise<void>;
  closeAllWorkers?(): Promise<void>;
  disposeAll(): Promise<void>;
  getActiveWorkerCount(): number;
}
