// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { MuseGatewayConfig } from '@shared';
import type { LogManager } from '../storage/log-manager';
import type { MuseAccountStore } from './account-store';
import {
  buildAnthropicPrompt,
  buildChatPrompt,
  buildChatUsage,
  buildImagePrompt,
  buildVideoPrompt,
  collectRequestReferences,
  extractChatImages,
  normalizeResponsesMessages,
  prepareReferenceMediaList,
  REFERENCE_MIME_EXT,
} from './prompt-builder';
import { renewSessionHttp } from './session-keepalive';
import {
  MAX_REFERENCE_FILE_BYTES,
  MAX_REFERENCE_FILES,
  MAX_REFERENCE_TOTAL_BYTES,
  MUSE_MODELS,
  MuseAuthError,
  MuseCancelledError,
  MuseGenerationError,
  MuseModelRefusalError,
  MuseRefSafetyError,
  MuseServiceBusyError,
  MuseSessionUnavailableError,
  resolveMuseModel,
  type MuseChatMessage,
  type MuseGenerationOutput,
  type MuseImageRequest,
  type MusePreparedReference,
  type MuseResolvedAccount,
  type MuseTaskRecord,
  type MuseVideoRequest,
  type MuseWorkerPort,
} from './types';

const DEFAULT_CHAT_TIMEOUT_MS = 300_000;
const DEFAULT_IMAGE_TIMEOUT_MS = 240_000;
const DEFAULT_VIDEO_TIMEOUT_MS = 600_000;
const MAX_JSON_BODY_BYTES = 128 * 1024 * 1024;
const PRE_RENEW_INTERVAL_MS = 10 * 60 * 1000;
const MAX_ACTIVE_IMAGE_TASKS = 8;

const MEDIA_MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export interface MuseHttpServerOptions {
  store: MuseAccountStore;
  worker: MuseWorkerPort;
  mediaDir: string;
  getConfig: () => MuseGatewayConfig;
  logManager?: LogManager;
  fetchImpl?: typeof fetch;
  onStatusChanged?: () => void;
}

class HttpRouteError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function errorTypeForStatus(status: number): string {
  if (status === 401) return 'authentication_error';
  if (status === 404) return 'not_found_error';
  if (status === 429) return 'rate_limit_error';
  if (status >= 500) return 'server_error';
  return 'invalid_request_error';
}

function setCorsHeaders(res: http.ServerResponse, req?: http.IncomingMessage): void {
  const origin = typeof req?.headers.origin === 'string' && req.headers.origin.trim() ? req.headers.origin.trim() : '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  if (origin !== '*') {
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS');
  const requestedHeaders = req?.headers['access-control-request-headers'];
  res.setHeader(
    'Access-Control-Allow-Headers',
    typeof requestedHeaders === 'string' && requestedHeaders.trim()
      ? requestedHeaders.trim()
      : 'Authorization, Content-Type, X-Api-Key, Idempotency-Key',
  );
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
  req?: http.IncomingMessage,
): void {
  if (res.writableEnded) return;
  if (!res.hasHeader('Access-Control-Allow-Origin')) {
    setCorsHeaders(res, req);
  }
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.end(JSON.stringify(body));
}

function sendOpenAiError(
  res: http.ServerResponse,
  status: number,
  message: string,
  req?: http.IncomingMessage,
): void {
  sendJson(
    res,
    status,
    {
      error: {
        message,
        type: errorTypeForStatus(status),
        param: null,
        code: status,
      },
    },
    undefined,
    req,
  );
}

function sseLine(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function sseEvent(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function resolveRequestBaseUrl(req: http.IncomingMessage, fallbackPort: number): string {
  const host = (req.headers.host || '').trim() || `127.0.0.1:${fallbackPort}`;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0]?.trim();
  const proto = forwardedProto === 'https' ? 'https' : 'http';
  return `${proto}://${host}`;
}

async function readBodyBuffer(req: http.IncomingMessage, limitBytes: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;

    req.on('data', (chunk: Buffer) => {
      if (done) return;
      total += chunk.length;
      if (total > limitBytes) {
        done = true;
        reject(new HttpRouteError(413, `请求体超过 ${Math.floor(limitBytes / (1024 * 1024))} MiB 限制`));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks, total));
    });
    req.on('error', err => {
      if (done) return;
      done = true;
      reject(err);
    });
  });
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const buf = await readBodyBuffer(req, MAX_JSON_BODY_BYTES);
  if (buf.length === 0) return {};
  try {
    const parsed = JSON.parse(buf.toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected JSON object');
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpRouteError(400, '请求体不是有效的 JSON 对象');
  }
}

function safeTimingEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export class MuseHttpServer {
  private readonly opts: MuseHttpServerOptions;
  private server: http.Server | null = null;
  private boundHost: '127.0.0.1' | '0.0.0.0' = '127.0.0.1';
  private boundPort: number | null = null;
  private readonly lastPreRenewMs = new Map<string, number>();
  private lastWarmAccountId: string | undefined;

  constructor(opts: MuseHttpServerOptions) {
    this.opts = opts;
  }

  isRunning(): boolean {
    return this.server !== null && this.server.listening;
  }

  getBoundHost(): '127.0.0.1' | '0.0.0.0' {
    return this.boundHost;
  }

  getBoundPort(): number | null {
    return this.boundPort;
  }

  async start(host: '127.0.0.1' | '0.0.0.0', port: number): Promise<{ host: '127.0.0.1' | '0.0.0.0'; port: number }> {
    await this.stop();

    const srv = http.createServer((req, res) => {
      setCorsHeaders(res, req);
      void this.handleRequest(req, res).catch(err => {
        if (err instanceof HttpRouteError) {
          sendOpenAiError(res, err.status, err.message, req);
          return;
        }
        if (err instanceof MuseAuthError) {
          sendOpenAiError(res, 401, err.message, req);
          return;
        }
        if (err instanceof MuseRefSafetyError) {
          sendOpenAiError(res, 400, err.message, req);
          return;
        }
        if (err instanceof MuseGenerationError) {
          sendOpenAiError(res, 502, err.message, req);
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        this.opts.logManager?.warn('studio-main', `[MuseHTTP] Unhandled route error: ${msg}`);
        sendOpenAiError(res, 500, `内部错误: ${msg}`, req);
      });
    });

    // Long timeouts for image/video generation & streaming SSE
    srv.requestTimeout = 0;
    srv.headersTimeout = 60_000;
    srv.keepAliveTimeout = 65_000;

    await new Promise<void>((resolve, reject) => {
      const onErr = (err: Error) => {
        srv.removeListener('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        srv.removeListener('error', onErr);
        resolve();
      };
      srv.once('error', onErr);
      srv.once('listening', onListen);
      srv.listen(port, host);
    });

    const addr = srv.address() as AddressInfo | null;
    this.server = srv;
    this.boundHost = host;
    this.boundPort = addr?.port ?? port;
    this.opts.logManager?.info(
      'studio-main',
      `[MuseHTTP] Listening on http://${this.boundHost}:${this.boundPort}`,
    );
    this.opts.onStatusChanged?.();
    return { host: this.boundHost, port: this.boundPort };
  }

  async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.boundPort = null;
    await new Promise<void>(resolve => {
      try {
        srv.close(() => resolve());
        srv.closeAllConnections?.();
      } catch {
        resolve();
      }
    });
    this.opts.onStatusChanged?.();
  }

  private checkAuth(req: http.IncomingMessage): void {
    const expected = this.opts.store.getApiKey().trim();
    const cfg = this.opts.getConfig();
    if (!expected) {
      if (cfg.allowLanAccess) {
        throw new HttpRouteError(401, '已开启局域网访问，必须先配置 Muse API Key 后才允许外部请求');
      }
      return;
    }

    let token = '';
    const xKey = req.headers['x-api-key'];
    if (typeof xKey === 'string' && xKey.trim()) {
      token = xKey.trim();
    } else if (typeof req.headers.authorization === 'string') {
      const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization.trim());
      if (m?.[1]) token = m[1].trim();
    }

    if (!token || !safeTimingEqual(token, expected)) {
      throw new HttpRouteError(401, 'API key 无效或缺失 (需提供 x-api-key 或 Authorization: Bearer)');
    }
  }

  private usageHeaders(): Record<string, string> {
    return this.opts.getConfig().estimateUsage ? { 'X-Muse2api-Usage': 'estimated' } : {};
  }

  private async maybePreRenewAccount(acc: MuseResolvedAccount): Promise<MuseResolvedAccount> {
    const now = Date.now();
    const last = this.lastPreRenewMs.get(acc.id) ?? 0;
    if (now - last < PRE_RENEW_INTERVAL_MS) return acc;

    try {
      const res = await renewSessionHttp(acc.cookies, acc.cookiesExp, {
        wakeVm: true,
        allowOneTap: true,
        fetchImpl: this.opts.fetchImpl,
        logManager: this.opts.logManager,
      });
      this.lastPreRenewMs.set(acc.id, now);
      await this.opts.store.persistRotatedCookies(acc.id, res.cookies, res.cookiesExp);
      return {
        ...acc,
        cookies: res.cookies,
        cookiesExp: res.cookiesExp,
      };
    } catch (err) {
      if (err instanceof MuseAuthError) {
        this.opts.store.markAccountHealth(acc.id, false, err.message);
        throw err;
      }
      if (err instanceof MuseSessionUnavailableError) {
        this.lastPreRenewMs.set(acc.id, now);
        if (err.rotated && Object.keys(err.cookies).length > 0) {
          await this.opts.store.persistRotatedCookies(acc.id, err.cookies, err.cookiesExp);
          return { ...acc, cookies: err.cookies, cookiesExp: err.cookiesExp };
        }
        return acc;
      }
      // Network glitches do not abort the browser attempt
      return acc;
    }
  }

  private async syncWorkerCookies(accountId: string): Promise<void> {
    try {
      const rotated = await this.opts.worker.readRotatedCookies(accountId);
      if (rotated && Object.keys(rotated.cookies).length > 0) {
        await this.opts.store.persistRotatedCookies(accountId, rotated.cookies, rotated.cookiesExp);
      }
    } catch {
      // Best-effort sync
    }
  }

  private async *runChatStreamWithFailover(params: {
    prompt: string;
    timeoutMs: number;
    referenceFiles?: MusePreparedReference[];
    signal?: AbortSignal;
  }): AsyncGenerator<string, void, unknown> {
    const excludeIds = new Set<string>();
    let lastErr: unknown = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (params.signal?.aborted) throw new MuseCancelledError();
      const acc = await this.opts.store.acquireAccountLease({
        preferredId: attempt === 0 ? this.lastWarmAccountId : undefined,
        excludeIds,
        timeoutMs: Math.min(params.timeoutMs, 60_000),
        signal: params.signal,
      });
      if (!acc) {
        if (lastErr) throw lastErr;
        throw new HttpRouteError(
          400,
          '没有可用的 Muse 账号。请在 SuperCodex Studio 登录 muse.ai 或在设置中导入账号 Cookie。',
        );
      }

      let yieldedAny = false;
      try {
        const freshAcc = await this.maybePreRenewAccount(acc);
        const gen = this.opts.worker.chatStream({
          accountId: freshAcc.id,
          cookies: freshAcc.cookies,
          cookiesExp: freshAcc.cookiesExp,
          prompt: params.prompt,
          timeoutMs: params.timeoutMs,
          referenceFiles: params.referenceFiles,
          signal: params.signal,
        });

        for await (const delta of gen) {
          yieldedAny = true;
          yield delta;
        }

        this.lastWarmAccountId = freshAcc.id;
        this.opts.store.markAccountHealth(freshAcc.id, true, '');
        await this.syncWorkerCookies(freshAcc.id);
        return;
      } catch (err) {
        lastErr = err;
        if (err instanceof MuseCancelledError) {
          throw err;
        }
        if (err instanceof MuseAuthError) {
          this.opts.store.markAccountHealth(acc.id, false, err.message);
          await this.opts.worker.closeAccountWorker(acc.id);
          excludeIds.add(acc.id);
          if (yieldedAny) throw err;
          continue;
        }
        if (err instanceof MuseGenerationError) {
          this.opts.store.markAccountHealth(acc.id, null, err.message.slice(0, 120));
          excludeIds.add(acc.id);
          if (yieldedAny) throw err;
          continue;
        }
        throw err;
      } finally {
        this.opts.store.releaseAccountLease(acc.id);
      }
    }

    throw lastErr ?? new MuseGenerationError('所有可用 Muse 账号均请求失败');
  }

  private async runGenerationWithFailover(params: {
    prompt: string;
    expect: 'image' | 'video';
    timeoutMs: number;
    referenceFiles?: MusePreparedReference[];
    onProgress?: (p: number) => void;
    onAcquired?: (accountId: string) => void;
    signal?: AbortSignal;
  }): Promise<{ output: MuseGenerationOutput; accountId: string }> {
    const excludeIds = new Set<string>();
    let lastErr: unknown = null;
    const deadline = Date.now() + params.timeoutMs;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (params.signal?.aborted) throw new MuseCancelledError();
      const remaining = deadline - Date.now();
      if (remaining <= 5_000) break;

      const acc = await this.opts.store.acquireAccountLease({
        excludeIds,
        timeoutMs: Math.min(remaining, 120_000),
        signal: params.signal,
      });
      if (!acc) {
        if (lastErr) throw lastErr;
        throw new HttpRouteError(
          400,
          '没有可用的 Muse 账号。请在 SuperCodex Studio 登录 muse.ai 或在设置中导入账号 Cookie。',
        );
      }

      try {
        params.onAcquired?.(acc.id);
        const freshAcc = await this.maybePreRenewAccount(acc);
        const output = await this.opts.worker.generateMedia({
          accountId: freshAcc.id,
          cookies: freshAcc.cookies,
          cookiesExp: freshAcc.cookiesExp,
          prompt: params.prompt,
          expect: params.expect,
          timeoutMs: Math.max(15_000, deadline - Date.now()),
          mediaDir: this.opts.mediaDir,
          referenceFiles: params.referenceFiles,
          onProgress: params.onProgress,
          signal: params.signal,
        });
        this.opts.store.markAccountHealth(freshAcc.id, true, '');
        await this.syncWorkerCookies(freshAcc.id);
        return { output, accountId: freshAcc.id };
      } catch (err) {
        lastErr = err;
        if (err instanceof MuseCancelledError || err instanceof MuseModelRefusalError) {
          throw err;
        }
        if (err instanceof MuseAuthError) {
          this.opts.store.markAccountHealth(acc.id, false, err.message);
          await this.opts.worker.closeAccountWorker(acc.id);
          excludeIds.add(acc.id);
          continue;
        }
        if (err instanceof MuseServiceBusyError) {
          // Transient upstream 503 overload: brief pause before retry
          await new Promise(r => setTimeout(r, 3_000));
          continue;
        }
        excludeIds.add(acc.id);
        this.opts.store.markAccountHealth(
          acc.id,
          null,
          err instanceof Error ? err.message.slice(0, 120) : String(err),
        );
      } finally {
        this.opts.store.releaseAccountLease(acc.id);
      }
    }

    throw lastErr ?? new MuseGenerationError('生成任务未能完成');
  }

  private formatImageResponse(
    prompt: string,
    size: string | undefined,
    responseFormat: 'url' | 'b64_json',
    result: { filename: string; path: string; size: number; kind: string },
    baseUrl: string,
  ): Record<string, unknown> {
    const item: Record<string, unknown> = {
      revised_prompt: prompt,
      url: `${baseUrl}/v1/media/${result.filename}`,
      size: size || 'auto',
      kind: result.kind,
      bytes: result.size,
    };
    if (responseFormat === 'b64_json') {
      const fpath = result.path || path.join(this.opts.mediaDir, result.filename);
      if (fs.existsSync(fpath)) {
        item.b64_json = fs.readFileSync(fpath).toString('base64');
        delete item.url;
      }
    }
    return {
      created: Math.floor(Date.now() / 1000),
      data: [item],
    };
  }

  private queueImageTask(
    reqBody: MuseImageRequest,
    apiPrompt: string,
    refs: MusePreparedReference[],
    idempotencyKey?: string,
  ): { status: number; payload: Record<string, unknown> } {
    if (idempotencyKey && idempotencyKey.length > 256) {
      throw new HttpRouteError(400, 'Idempotency-Key 过长');
    }
    const keyHash = idempotencyKey
      ? crypto.createHash('sha256').update(idempotencyKey).digest('hex')
      : undefined;
    const requestHash = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          prompt: reqBody.prompt,
          size: reqBody.size,
          aspect_ratio: reqBody.aspect_ratio,
          response_format: reqBody.response_format || 'url',
          refHashes: refs.map(r => r.sha256),
        }),
      )
      .digest('hex');

    if (keyHash) {
      const existing = this.opts.store.findTaskByIdempotencyKey(keyHash);
      if (existing) {
        if (existing.requestHash && existing.requestHash !== requestHash) {
          throw new HttpRouteError(409, 'Idempotency-Key reused with different request');
        }
        return {
          status: 202,
          payload: {
            id: existing.id,
            task_id: existing.id,
            object: 'image.task',
            status: existing.status,
            progress: existing.progress,
            created_at: existing.createdAt,
          },
        };
      }
    }

    if (this.opts.store.countActiveTasks('image') >= MAX_ACTIVE_IMAGE_TASKS) {
      throw new HttpRouteError(429, '图片任务队列已满，请稍后再试');
    }

    const task = this.opts.store.createTask({
      kind: 'image',
      prompt: reqBody.prompt,
      apiPrompt,
      size: reqBody.size,
      responseFormat: reqBody.response_format === 'b64_json' ? 'b64_json' : 'url',
      idempotencyKeyHash: keyHash,
      requestHash,
    });

    const timeoutMs = (reqBody.timeout && reqBody.timeout > 0 ? reqBody.timeout : 240) * 1000;
    void this.runGenerationWithFailover({
      prompt: apiPrompt,
      expect: 'image',
      timeoutMs,
      referenceFiles: refs,
      onAcquired: accountId => {
        this.opts.store.updateTask(task.id, { status: 'processing', progress: 10, accountId });
      },
      onProgress: progress => {
        this.opts.store.updateTask(task.id, { status: 'processing', progress });
      },
    })
      .then(({ output, accountId }) => {
        this.opts.store.updateTask(task.id, {
          status: 'completed',
          progress: 100,
          accountId,
          result: {
            filename: output.filename,
            path: output.path,
            size: output.size,
            kind: output.kind,
            mime: output.mime,
            width: output.width,
            height: output.height,
          },
        });
      })
      .catch(err => {
        this.opts.store.updateTask(task.id, {
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        });
      });

    return {
      status: 202,
      payload: {
        id: task.id,
        task_id: task.id,
        object: 'image.task',
        status: 'queued',
        progress: 0,
        created_at: task.createdAt,
      },
    };
  }

  private async serveStaticMediaFile(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    filePath: string,
    overrideMime?: string,
  ): Promise<void> {
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      throw new HttpRouteError(404, '媒体文件不存在');
    }
    const stat = fs.statSync(filePath);
    const ext = path.extname(filePath).toLowerCase();
    const contentType = overrideMime || MEDIA_MIME_BY_EXT[ext] || 'application/octet-stream';

    setCorsHeaders(res, req);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');

    const rangeHeader = req.headers.range;
    if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
      const [startStr, endStr] = rangeHeader.trim().slice(6).split('-');
      const start = startStr ? Number.parseInt(startStr, 10) : 0;
      const end = endStr ? Math.min(stat.size - 1, Number.parseInt(endStr, 10)) : stat.size - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${stat.size}`);
        res.end();
        return;
      }
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      res.setHeader('Content-Length', String(end - start + 1));
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Length', String(stat.size));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath).pipe(res);
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = (req.method || 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      setCorsHeaders(res, req);
      res.statusCode = 204;
      res.end();
      return;
    }

    const rawReqUrl = (req.url || '/').replace(/^\/+/, '/');
    const urlObj = new URL(rawReqUrl, 'http://localhost');
    const pathname = urlObj.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/';
    const baseUrl = resolveRequestBaseUrl(req, this.boundPort ?? this.opts.getConfig().port);
    if (pathname.startsWith('/v1/') && !pathname.startsWith('/v1/media/')) {
      this.opts.logManager?.info('studio-main', `[MuseHTTP] ${method} ${pathname}`);
    }

    // Health endpoints (unauthenticated)
    if (method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, { ok: true, service: 'supercodex-muse-gateway' });
      return;
    }
    if (method === 'GET' && pathname === '/readyz') {
      const accounts = this.opts.store.getPublicAccountsSync();
      const readyAccounts = accounts.filter(a => a.enabled && a.essentialOk && a.ok !== false).length;
      sendJson(res, 200, {
        ready: readyAccounts > 0,
        accounts: readyAccounts,
        active_requests: this.opts.store.getActiveRequestCount(),
        active_workers: this.opts.worker.getActiveWorkerCount(),
      });
      return;
    }

    // Public media endpoint (unauthenticated so image/video clients can render URLs directly)
    const mediaMatch = /^\/v1\/media\/([^/]+)$/.exec(pathname);
    if ((method === 'GET' || method === 'HEAD') && mediaMatch?.[1]) {
      const safeName = path.basename(decodeURIComponent(mediaMatch[1]));
      if (!safeName || safeName.startsWith('.') || safeName.includes('..')) {
        throw new HttpRouteError(400, '非法文件名');
      }
      await this.serveStaticMediaFile(req, res, path.join(this.opts.mediaDir, safeName));
      return;
    }

    // All /v1/* endpoints require authentication
    if (pathname.startsWith('/v1/')) {
      this.checkAuth(req);
    }

    // Models list
    if (method === 'GET' && pathname === '/v1/models') {
      sendJson(res, 200, { object: 'list', data: MUSE_MODELS });
      return;
    }

    // Chat Completions
    if (method === 'POST' && pathname === '/v1/chat/completions') {
      await this.handleChatCompletions(req, res);
      return;
    }

    // OpenAI Responses API
    if (method === 'POST' && pathname === '/v1/responses') {
      await this.handleResponsesApi(req, res);
      return;
    }

    // Anthropic Messages API
    if (method === 'POST' && pathname === '/v1/messages') {
      await this.handleAnthropicMessages(req, res);
      return;
    }

    // Image tasks
    if (method === 'POST' && pathname === '/v1/images/tasks') {
      await this.handleCreateImageTask(req, res);
      return;
    }
    const imgTaskMatch = /^\/v1\/images\/tasks\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && imgTaskMatch?.[1]) {
      this.handleGetImageTask(imgTaskMatch[1], res, baseUrl);
      return;
    }

    // Image generations & edits
    if (method === 'POST' && pathname === '/v1/images/generations') {
      await this.handleImageGenerations(req, res, baseUrl);
      return;
    }
    if (method === 'POST' && pathname === '/v1/images/edits') {
      await this.handleImageEdits(req, res, baseUrl);
      return;
    }

    // Videos
    if (method === 'POST' && (pathname === '/v1/videos' || pathname === '/v1/videos/generations')) {
      await this.handleCreateVideo(req, res, pathname === '/v1/videos/generations');
      return;
    }
    const videoContentMatch = /^\/v1\/videos\/([^/]+)\/content$/.exec(pathname);
    if ((method === 'GET' || method === 'HEAD') && videoContentMatch?.[1]) {
      await this.handleGetVideoContent(videoContentMatch[1], req, res);
      return;
    }
    const videoTaskMatch = /^\/v1\/videos(?:\/generations)?\/([^/]+)$/.exec(pathname);
    if (method === 'GET' && videoTaskMatch?.[1]) {
      this.handleGetVideoTask(videoTaskMatch[1], res, baseUrl);
      return;
    }

    throw new HttpRouteError(404, `未找到路由: ${method} ${pathname}`);
  }

  private attachDisconnectController(req: http.IncomingMessage, res: http.ServerResponse): AbortController {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    req.once('aborted', onClose);
    res.once('close', onClose);
    return controller;
  }

  private async handleChatCompletions(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    const messages = Array.isArray(body.messages) ? (body.messages as MuseChatMessage[]) : [];
    const fallbackPrompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const prompt = buildChatPrompt(messages) || fallbackPrompt;
    if (!prompt) {
      throw new HttpRouteError(400, 'messages 不能为空');
    }

    const cfg = this.opts.getConfig();
    const rawRefs = extractChatImages(messages);
    const refFiles =
      rawRefs.length > 0
        ? await prepareReferenceMediaList(rawRefs, {
            allowPrivateFetch: cfg.allowPrivateRefImages,
            fetchImpl: this.opts.fetchImpl,
          })
        : [];

    const model = resolveMuseModel(typeof body.model === 'string' ? body.model : undefined, 'muse-spark');
    const timeoutMs =
      typeof body.timeout === 'number' && body.timeout > 0 ? body.timeout * 1000 : DEFAULT_CHAT_TIMEOUT_MS;
    const stream = Boolean(body.stream);
    const includeUsage = Boolean(
      body.stream_options &&
        typeof body.stream_options === 'object' &&
        (body.stream_options as Record<string, unknown>).include_usage,
    );

    const cid = `chatcmpl-${crypto.randomBytes(12).toString('hex')}`;
    const created = Math.floor(Date.now() / 1000);
    const controller = this.attachDisconnectController(req, res);

    if (stream) {
      setCorsHeaders(res, req);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      for (const [k, v] of Object.entries(this.usageHeaders())) res.setHeader(k, v);

      const chunkObj = (delta: Record<string, unknown>, finish: string | null = null) => ({
        id: cid,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta, finish_reason: finish }],
      });

      res.write(sseLine(chunkObj({ role: 'assistant' })));
      let fullText = '';
      try {
        for await (const delta of this.runChatStreamWithFailover({
          prompt,
          timeoutMs,
          referenceFiles: refFiles,
          signal: controller.signal,
        })) {
          if (controller.signal.aborted) break;
          fullText += delta;
          res.write(sseLine(chunkObj({ content: delta })));
        }
        if (!controller.signal.aborted) {
          res.write(sseLine(chunkObj({}, 'stop')));
          if (includeUsage) {
            res.write(
              sseLine({
                id: cid,
                object: 'chat.completion.chunk',
                created,
                model,
                choices: [],
                usage: buildChatUsage(prompt, fullText, cfg.estimateUsage),
              }),
            );
          }
          res.write('data: [DONE]\n\n');
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          const code = err instanceof MuseAuthError ? 401 : err instanceof HttpRouteError ? err.status : 502;
          res.write(
            sseLine({
              error: {
                message: err instanceof Error ? err.message : String(err),
                type: errorTypeForStatus(code),
                code,
              },
            }),
          );
        }
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    let fullText = '';
    for await (const delta of this.runChatStreamWithFailover({
      prompt,
      timeoutMs,
      referenceFiles: refFiles,
      signal: controller.signal,
    })) {
      fullText += delta;
    }

    sendJson(
      res,
      200,
      {
        id: cid,
        object: 'chat.completion',
        created,
        model,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: { role: 'assistant', content: fullText },
          },
        ],
        usage: buildChatUsage(prompt, fullText, cfg.estimateUsage),
      },
      this.usageHeaders(),
    );
  }

  private async handleResponsesApi(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    const messages = normalizeResponsesMessages(
      body.input,
      typeof body.instructions === 'string' ? body.instructions : undefined,
    );
    const prompt = buildChatPrompt(messages);
    if (!prompt) {
      throw new HttpRouteError(400, 'input 不能为空');
    }

    const cfg = this.opts.getConfig();
    const rawRefs = extractChatImages(messages);
    const refFiles =
      rawRefs.length > 0
        ? await prepareReferenceMediaList(rawRefs, {
            allowPrivateFetch: cfg.allowPrivateRefImages,
            fetchImpl: this.opts.fetchImpl,
          })
        : [];

    const model = resolveMuseModel(typeof body.model === 'string' ? body.model : undefined, 'muse-spark');
    const timeoutMs =
      typeof body.timeout === 'number' && body.timeout > 0 ? body.timeout * 1000 : DEFAULT_CHAT_TIMEOUT_MS;
    const stream = Boolean(body.stream);

    const rid = `resp_${crypto.randomBytes(12).toString('hex')}`;
    const mid = `msg_${crypto.randomBytes(12).toString('hex')}`;
    const created = Math.floor(Date.now() / 1000);
    const controller = this.attachDisconnectController(req, res);

    const envelope = (status: string, text = '') => {
      const done = status === 'completed';
      const u = done ? buildChatUsage(prompt, text, cfg.estimateUsage) : { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
      return {
        id: rid,
        object: 'response',
        created_at: created,
        status,
        model,
        output: [
          {
            type: 'message',
            id: mid,
            role: 'assistant',
            status: done ? 'completed' : 'in_progress',
            content: text ? [{ type: 'output_text', text, annotations: [] }] : [],
          },
        ],
        usage: {
          input_tokens: u.prompt_tokens,
          output_tokens: u.completion_tokens,
          total_tokens: u.total_tokens,
        },
      };
    };

    if (stream) {
      setCorsHeaders(res, req);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      for (const [k, v] of Object.entries(this.usageHeaders())) res.setHeader(k, v);

      try {
        res.write(sseEvent('response.created', { type: 'response.created', response: envelope('in_progress') }));
        res.write(
          sseEvent('response.output_item.added', {
            type: 'response.output_item.added',
            output_index: 0,
            item: { id: mid, type: 'message', role: 'assistant', status: 'in_progress', content: [] },
          }),
        );
        res.write(
          sseEvent('response.content_part.added', {
            type: 'response.content_part.added',
            item_id: mid,
            output_index: 0,
            content_index: 0,
            part: { type: 'output_text', text: '', annotations: [] },
          }),
        );

        let full = '';
        for await (const delta of this.runChatStreamWithFailover({
          prompt,
          timeoutMs,
          referenceFiles: refFiles,
          signal: controller.signal,
        })) {
          if (controller.signal.aborted) break;
          full += delta;
          res.write(
            sseEvent('response.output_text.delta', {
              type: 'response.output_text.delta',
              item_id: mid,
              output_index: 0,
              content_index: 0,
              delta,
            }),
          );
        }

        if (!controller.signal.aborted) {
          res.write(
            sseEvent('response.output_text.done', {
              type: 'response.output_text.done',
              item_id: mid,
              output_index: 0,
              content_index: 0,
              text: full,
            }),
          );
          res.write(
            sseEvent('response.output_item.done', {
              type: 'response.output_item.done',
              output_index: 0,
              item: {
                id: mid,
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: full, annotations: [] }],
              },
            }),
          );
          res.write(
            sseEvent('response.completed', {
              type: 'response.completed',
              response: envelope('completed', full),
            }),
          );
        }
      } catch {
        if (!controller.signal.aborted) {
          res.write(sseEvent('response.failed', { type: 'response.failed', response: envelope('failed') }));
        }
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    let full = '';
    for await (const delta of this.runChatStreamWithFailover({
      prompt,
      timeoutMs,
      referenceFiles: refFiles,
      signal: controller.signal,
    })) {
      full += delta;
    }
    sendJson(res, 200, envelope('completed', full), this.usageHeaders());
  }

  private async handleAnthropicMessages(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const { prompt, hasTurns } = buildAnthropicPrompt(messages, body.system);
    if (!hasTurns || !prompt) {
      throw new HttpRouteError(400, 'messages 不能为空');
    }

    const cfg = this.opts.getConfig();
    const model = resolveMuseModel(typeof body.model === 'string' ? body.model : undefined, 'muse-spark');
    const stream = Boolean(body.stream);
    const msgId = `msg_${crypto.randomBytes(12).toString('hex')}`;
    const controller = this.attachDisconnectController(req, res);

    if (stream) {
      setCorsHeaders(res, req);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      for (const [k, v] of Object.entries(this.usageHeaders())) res.setHeader(k, v);

      try {
        const startUsage = buildChatUsage(prompt, '', cfg.estimateUsage);
        res.write(
          sseEvent('message_start', {
            type: 'message_start',
            message: {
              id: msgId,
              type: 'message',
              role: 'assistant',
              content: [],
              model,
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: startUsage.prompt_tokens, output_tokens: 0 },
            },
          }),
        );
        res.write(
          sseEvent('content_block_start', {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
          }),
        );

        let full = '';
        for await (const delta of this.runChatStreamWithFailover({
          prompt,
          timeoutMs: DEFAULT_CHAT_TIMEOUT_MS,
          signal: controller.signal,
        })) {
          if (controller.signal.aborted) break;
          full += delta;
          res.write(
            sseEvent('content_block_delta', {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'text_delta', text: delta },
            }),
          );
        }

        if (!controller.signal.aborted) {
          const endUsage = buildChatUsage(prompt, full, cfg.estimateUsage);
          res.write(sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }));
          res.write(
            sseEvent('message_delta', {
              type: 'message_delta',
              delta: { stop_reason: 'end_turn', stop_sequence: null },
              usage: { output_tokens: endUsage.completion_tokens },
            }),
          );
          res.write(sseEvent('message_stop', { type: 'message_stop' }));
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          res.write(
            sseEvent('error', {
              type: 'error',
              error: {
                type: 'api_error',
                message: err instanceof Error ? err.message : String(err),
              },
            }),
          );
        }
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    let full = '';
    for await (const delta of this.runChatStreamWithFailover({
      prompt,
      timeoutMs: DEFAULT_CHAT_TIMEOUT_MS,
      signal: controller.signal,
    })) {
      full += delta;
    }
    const usage = buildChatUsage(prompt, full, cfg.estimateUsage);
    sendJson(
      res,
      200,
      {
        id: msgId,
        type: 'message',
        role: 'assistant',
        model,
        content: [{ type: 'text', text: full }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: {
          input_tokens: usage.prompt_tokens,
          output_tokens: usage.completion_tokens,
        },
      },
      this.usageHeaders(),
    );
  }

  private async handleCreateImageTask(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const body = (await readJsonBody(req)) as unknown as MuseImageRequest;
    if (!body.prompt || !String(body.prompt).trim()) {
      throw new HttpRouteError(400, 'prompt 不能为空');
    }
    const cfg = this.opts.getConfig();
    const refs = await prepareReferenceMediaList(collectRequestReferences(body), {
      allowPrivateFetch: cfg.allowPrivateRefImages,
      fetchImpl: this.opts.fetchImpl,
    });
    this.opts.logManager?.info('studio-main', `[MuseHTTP] Image task queued (refs=${refs.length})`);
    const fullPrompt = buildImagePrompt(
      body,
      refs.map(r => r.kind),
    );
    const idempotencyKey =
      typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'].trim() : undefined;
    const queued = this.queueImageTask(body, fullPrompt, refs, idempotencyKey);
    sendJson(res, queued.status, queued.payload);
  }

  private handleGetImageTask(taskId: string, res: http.ServerResponse, baseUrl: string): void {
    const task = this.opts.store.getTask(taskId);
    if (!task || task.kind !== 'image') {
      throw new HttpRouteError(404, 'image task 不存在');
    }
    const out: Record<string, unknown> = {
      id: task.id,
      task_id: task.id,
      object: 'image.task',
      kind: task.kind,
      prompt: task.prompt,
      status: task.status,
      progress: task.progress,
      created_at: task.createdAt,
      updated_at: task.updatedAt,
      error: task.error ?? null,
    };
    if (task.status === 'completed' && task.result) {
      out.url = `${baseUrl}/v1/media/${task.result.filename}`;
      Object.assign(
        out,
        this.formatImageResponse(
          task.prompt,
          task.size,
          task.responseFormat || 'url',
          task.result,
          baseUrl,
        ),
      );
    }
    sendJson(res, 200, out);
  }

  private async handleImageGenerations(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    baseUrl: string,
  ): Promise<void> {
    const body = (await readJsonBody(req)) as unknown as MuseImageRequest;
    if (!body.prompt || !String(body.prompt).trim()) {
      throw new HttpRouteError(400, 'prompt 不能为空');
    }
    const cfg = this.opts.getConfig();
    const refs = await prepareReferenceMediaList(collectRequestReferences(body), {
      allowPrivateFetch: cfg.allowPrivateRefImages,
      fetchImpl: this.opts.fetchImpl,
    });
    this.opts.logManager?.info(
      'studio-main',
      `[MuseHTTP] Image generation (async=${Boolean(body.async)}, refs=${refs.length})`,
    );
    const fullPrompt = buildImagePrompt(
      body,
      refs.map(r => r.kind),
    );

    if (body.async) {
      const queued = this.queueImageTask(body, fullPrompt, refs);
      sendJson(res, queued.status, queued.payload);
      return;
    }

    const controller = this.attachDisconnectController(req, res);
    const timeoutMs =
      body.timeout && body.timeout > 0 ? body.timeout * 1000 : DEFAULT_IMAGE_TIMEOUT_MS;
    const { output } = await this.runGenerationWithFailover({
      prompt: fullPrompt,
      expect: 'image',
      timeoutMs,
      referenceFiles: refs,
      signal: controller.signal,
    });

    sendJson(
      res,
      200,
      this.formatImageResponse(
        body.prompt,
        body.size,
        body.response_format === 'b64_json' ? 'b64_json' : 'url',
        output,
        baseUrl,
      ),
    );
  }

  private async handleImageEdits(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    baseUrl: string,
  ): Promise<void> {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    const cfg = this.opts.getConfig();
    let reqObj: MuseImageRequest;
    let rawRefs: string[] = [];

    if (contentType.includes('multipart/form-data')) {
      const rawBuf = await readBodyBuffer(req, MAX_REFERENCE_TOTAL_BYTES + 2 * 1024 * 1024);
      const webReq = new Request('http://localhost/v1/images/edits', {
        method: 'POST',
        headers: { 'content-type': String(req.headers['content-type'] || '') },
        body: new Uint8Array(rawBuf),
      });
      let form: FormData;
      try {
        form = await webReq.formData();
      } catch {
        throw new HttpRouteError(400, 'multipart/form-data 解析失败');
      }

      const getStr = (k: string): string | undefined => {
        const v = form.get(k);
        return typeof v === 'string' && v.trim() ? v.trim() : undefined;
      };
      const asyncFlag = getStr('async');
      const timeoutStr = getStr('timeout');
      reqObj = {
        prompt: getStr('prompt') || '参考此图片并进行生图创作',
        model: getStr('model') || 'muse-image',
        size: getStr('size'),
        aspect_ratio: getStr('aspect_ratio'),
        response_format: getStr('response_format') === 'b64_json' ? 'b64_json' : 'url',
        timeout: timeoutStr ? Number.parseInt(timeoutStr, 10) || undefined : undefined,
        async: asyncFlag === 'true' || asyncFlag === '1',
      };

      const fileEntries: FormDataEntryValue[] = [];
      for (const fieldName of ['image', 'image[]', 'video', 'audio', 'file']) {
        for (const val of form.getAll(fieldName)) {
          fileEntries.push(val);
        }
      }
      if (fileEntries.length > MAX_REFERENCE_FILES) {
        throw new HttpRouteError(400, `参考素材最多 ${MAX_REFERENCE_FILES} 个`);
      }

      let totalBytes = 0;
      for (const entry of fileEntries) {
        if (typeof entry === 'string') {
          if (entry.trim()) rawRefs.push(entry.trim());
          continue;
        }
        const ab = await entry.arrayBuffer();
        if (ab.byteLength > MAX_REFERENCE_FILE_BYTES) {
          throw new HttpRouteError(400, `单个参考素材超过 ${Math.floor(MAX_REFERENCE_FILE_BYTES / (1024 * 1024))} MiB 限制`);
        }
        totalBytes += ab.byteLength;
        if (totalBytes > MAX_REFERENCE_TOTAL_BYTES) {
          throw new HttpRouteError(400, `参考素材总大小超过 ${Math.floor(MAX_REFERENCE_TOTAL_BYTES / (1024 * 1024))} MiB 限制`);
        }
        const mime = (entry.type || 'application/octet-stream').split(';', 1)[0]!.trim().toLowerCase();
        if (
          mime &&
          mime !== 'application/octet-stream' &&
          mime !== 'binary/octet-stream' &&
          !REFERENCE_MIME_EXT[mime] &&
          !mime.startsWith('image/')
        ) {
          throw new HttpRouteError(400, `不支持的参考素材类型: ${mime}`);
        }
        rawRefs.push(`data:${mime};base64,${Buffer.from(ab).toString('base64')}`);
      }
    } else {
      const body = (await readJsonBody(req)) as unknown as MuseImageRequest;
      reqObj = {
        ...body,
        prompt: (body.prompt || '').trim() || '参考此图片并进行生图创作',
      };
      rawRefs = collectRequestReferences(reqObj);
    }

    const refs = await prepareReferenceMediaList(rawRefs, {
      allowPrivateFetch: cfg.allowPrivateRefImages,
      fetchImpl: this.opts.fetchImpl,
    });
    this.opts.logManager?.info(
      'studio-main',
      `[MuseHTTP] Image edit (async=${Boolean(reqObj.async)}, refs=${refs.length})`,
    );
    const fullPrompt = buildImagePrompt(
      reqObj,
      refs.map(r => r.kind),
    );

    if (reqObj.async) {
      const queued = this.queueImageTask(reqObj, fullPrompt, refs);
      sendJson(res, queued.status, queued.payload);
      return;
    }

    const controller = this.attachDisconnectController(req, res);
    const timeoutMs =
      reqObj.timeout && reqObj.timeout > 0 ? reqObj.timeout * 1000 : DEFAULT_IMAGE_TIMEOUT_MS;
    const { output } = await this.runGenerationWithFailover({
      prompt: fullPrompt,
      expect: 'image',
      timeoutMs,
      referenceFiles: refs,
      signal: controller.signal,
    });

    sendJson(
      res,
      200,
      this.formatImageResponse(
        reqObj.prompt,
        reqObj.size,
        reqObj.response_format === 'b64_json' ? 'b64_json' : 'url',
        output,
        baseUrl,
      ),
    );
  }

  private async handleCreateVideo(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    isXaiStyle = false,
  ): Promise<void> {
    const body = (await readJsonBody(req)) as unknown as MuseVideoRequest;
    if (!body.prompt || !String(body.prompt).trim()) {
      throw new HttpRouteError(400, 'prompt 不能为空');
    }
    const cfg = this.opts.getConfig();
    const refs = await prepareReferenceMediaList(collectRequestReferences(body), {
      allowPrivateFetch: cfg.allowPrivateRefImages,
      fetchImpl: this.opts.fetchImpl,
    });
    const fullPrompt = buildVideoPrompt(
      body,
      refs.map(r => r.kind),
    );
    const requestedDuration =
      body.duration && Number.isFinite(body.duration) ? Math.max(2, Math.min(15, Math.round(body.duration))) : 6;
    this.opts.logManager?.info(
      'studio-main',
      `[MuseHTTP] Video task queued (style=${isXaiStyle ? 'xai' : 'openai'}, refs=${refs.length}, duration=${requestedDuration}s)`,
    );

    const task = this.opts.store.createTask({
      kind: 'video',
      prompt: body.prompt,
      apiPrompt: fullPrompt,
      size: body.size,
      apiStyle: isXaiStyle ? 'xai' : 'openai',
      duration: requestedDuration,
    });
    this.opts.store.updateTask(task.id, { progress: 10 });

    const timeoutMs =
      body.timeout && body.timeout > 0 ? body.timeout * 1000 : DEFAULT_VIDEO_TIMEOUT_MS;
    void this.runGenerationWithFailover({
      prompt: fullPrompt,
      expect: 'video',
      timeoutMs,
      referenceFiles: refs,
      onAcquired: accountId => {
        this.opts.store.updateTask(task.id, { status: 'processing', progress: 15, accountId });
      },
      onProgress: progress => {
        this.opts.store.updateTask(task.id, { status: 'processing', progress: Math.max(15, progress) });
      },
    })
      .then(({ output, accountId }) => {
        this.opts.store.updateTask(task.id, {
          status: 'completed',
          progress: 100,
          accountId,
          result: {
            filename: output.filename,
            path: output.path,
            size: output.size,
            kind: output.kind,
            mime: output.mime,
            width: output.width,
            height: output.height,
          },
        });
      })
      .catch(err => {
        this.opts.store.updateTask(task.id, {
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        });
      });

    sendJson(res, 200, {
      id: task.id,
      task_id: task.id,
      request_id: task.id,
      object: 'video.task',
      status: isXaiStyle ? 'pending' : 'queued',
      progress: 10,
      created_at: task.createdAt,
    });
  }

  private handleGetVideoTask(taskId: string, res: http.ServerResponse, baseUrl: string): void {
    const task: MuseTaskRecord | null = this.opts.store.getTask(taskId);
    if (!task) {
      throw new HttpRouteError(404, 'task 不存在');
    }
    const vurl = task.result?.filename ? `${baseUrl}/v1/media/${task.result.filename}` : null;
    const isXai = task.apiStyle === 'xai';
    const externalStatus = isXai
      ? task.status === 'completed'
        ? 'done'
        : task.status === 'failed'
          ? 'failed'
          : 'pending'
      : task.status;

    sendJson(res, 200, {
      id: task.id,
      task_id: task.id,
      request_id: task.id,
      object: 'video.task',
      kind: task.kind,
      prompt: task.prompt,
      status: externalStatus,
      progress: task.status === 'completed' ? 100 : task.status === 'processing' ? Math.max(task.progress, 15) : task.progress,
      created_at: task.createdAt,
      updated_at: task.updatedAt,
      error: task.error ?? null,
      ...(vurl
        ? {
            url: vurl,
            video: {
              url: vurl,
              duration: task.duration ?? 6,
            },
            result: {
              url: vurl,
              filename: task.result?.filename,
              bytes: task.result?.size,
              kind: task.result?.kind,
            },
          }
        : {}),
    });
  }

  private async handleGetVideoContent(
    taskId: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const task = this.opts.store.getTask(taskId);
    if (!task) throw new HttpRouteError(404, 'task 不存在');
    if (task.kind !== 'video') throw new HttpRouteError(404, '该任务不是视频任务');
    const filename = task.result?.filename ? path.basename(task.result.filename) : '';
    if (!filename) throw new HttpRouteError(404, '该任务还没有可用的视频文件');
    const filePath = path.join(this.opts.mediaDir, filename);
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    await this.serveStaticMediaFile(req, res, filePath, 'video/mp4');
  }
}
