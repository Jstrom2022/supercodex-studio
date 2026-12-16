// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MuseGatewayConfigSchema, type MuseGatewayConfig } from '@shared';
import { MuseAccountStore, type WorkspaceCookieBridge } from '@main/muse-gateway/account-store';
import { MuseHttpServer } from '@main/muse-gateway/http-server';
import type { MuseGenerateMediaParams, MuseWorkerPort } from '@main/muse-gateway/types';
import { SecretVault, type SafeStorageLike } from '@main/storage/secret-vault';

const tmpDirs: string[] = [];
const activeServers: MuseHttpServer[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-muse-http-test-'));
  tmpDirs.push(dir);
  return dir;
}

const mockSafeStorage: SafeStorageLike = {
  isEncryptionAvailable: () => false,
  encryptString: () => Buffer.alloc(0),
  decryptString: () => '',
};

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function createMockWorker(capturedGenerateCalls: MuseGenerateMediaParams[] = []): MuseWorkerPort {
  return {
    async *chatStream(params) {
      yield `Echo: `;
      yield params.prompt.slice(0, 40);
    },
    async generateMedia(params) {
      capturedGenerateCalls.push(params);
      fs.mkdirSync(params.mediaDir, { recursive: true });
      const isVid = params.expect === 'video';
      const filename = isVid ? 'sample_video.mp4' : 'sample_image.png';
      const filePath = path.join(params.mediaDir, filename);
      const bytes = isVid ? Buffer.from('FAKE_MP4_STREAM_DATA') : TINY_PNG;
      fs.writeFileSync(filePath, bytes);
      params.onProgress?.(60);
      return {
        path: filePath,
        filename,
        size: bytes.length,
        ext: isVid ? '.mp4' : '.png',
        mime: isVid ? 'video/mp4' : 'image/png',
        kind: params.expect,
        width: 1024,
        height: 1024,
      };
    },
    async verifySessionPage() {
      return { ok: true };
    },
    async queryQuota() {
      return { plan: 'Free plan', weeklyUsedPct: 10 };
    },
    async readRotatedCookies() {
      return null;
    },
    async closeAccountWorker() {},
    async disposeAll() {},
    getActiveWorkerCount() {
      return 1;
    },
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.stop();
  }
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

async function setupServer(configPatch: Partial<MuseGatewayConfig> = {}) {
  const dir = makeTmpDir();
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const cfg = MuseGatewayConfigSchema.parse({ enabled: true, estimateUsage: true, ...configPatch });
  const vault = new SecretVault(path.join(dir, 'secrets.json'), mockSafeStorage);
  const bridge: WorkspaceCookieBridge = {
    readMuseCookies: async () => ({
      cookies: { hatch_sess: 'test_sess', hatch_vml: 'test_vml' },
      cookiesExp: { hatch_sess: Math.floor(Date.now() / 1000) + 25 * 86400 },
    }),
    writeMuseCookies: async () => {},
  };

  const store = new MuseAccountStore({
    stateDir: dir,
    vault,
    workspaceBridge: bridge,
    getUseWorkspaceSession: () => cfg.useWorkspaceSession,
    getMaxConcurrency: () => cfg.maxConcurrency,
  });
  await store.refreshWorkspaceCookies();
  const apiKey = store.setApiKey('sk-muse-testkey-123');

  const mockFetch: typeof fetch = async input => {
    const url = String(input);
    if (url.endsWith('/api/session')) {
      return new Response(JSON.stringify({ status: 'assigned', vm_id: 'vm-test', vm_state: 'RUNNING' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const capturedGenerateCalls: MuseGenerateMediaParams[] = [];
  const server = new MuseHttpServer({
    store,
    worker: createMockWorker(capturedGenerateCalls),
    mediaDir,
    getConfig: () => cfg,
    fetchImpl: mockFetch,
  });
  const bound = await server.start(cfg.allowLanAccess ? '0.0.0.0' : '127.0.0.1', 0);
  activeServers.push(server);
  return { server, store, cfg, apiKey, capturedGenerateCalls, baseUrl: `http://127.0.0.1:${bound.port}` };
}

describe('MuseHttpServer OpenAI / Anthropic endpoints & LAN behavior', () => {
  it('enforces Bearer / x-api-key auth and serves healthz + models', async () => {
    const { baseUrl, apiKey } = await setupServer();

    const health = await fetch(`${baseUrl}/healthz`);
    expect(health.status).toBe(200);

    const unauth = await fetch(`${baseUrl}/v1/models`);
    expect(unauth.status).toBe(401);
    const unauthJson = (await unauth.json()) as { error?: { type?: string } };
    expect(unauthJson.error?.type).toBe('authentication_error');

    const authed = await fetch(`${baseUrl}/v1/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    expect(authed.status).toBe(200);
    const data = (await authed.json()) as { data: Array<{ id: string }> };
    expect(data.data.map(m => m.id)).toEqual(['muse-spark', 'muse-image', 'muse-video']);
  });

  it('supports /v1/chat/completions (non-stream & SSE), /v1/responses, and /v1/messages', async () => {
    const { baseUrl, apiKey } = await setupServer();

    // Non-stream Chat Completions
    const chatRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4o', messages: [{ role: 'user', content: 'Hello!' }] }),
    });
    expect(chatRes.status).toBe(200);
    expect(chatRes.headers.get('x-muse2api-usage')).toBe('estimated');
    const chatBody = (await chatRes.json()) as { model: string; choices: Array<{ message: { content: string } }> };
    expect(chatBody.model).toBe('muse-spark');
    expect(chatBody.choices[0]?.message.content).toBe('Echo: Hello!');

    // Stream Chat Completions SSE
    const sseRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'muse-spark',
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'user', content: 'Stream test' }],
      }),
    });
    expect(sseRes.status).toBe(200);
    const sseText = await sseRes.text();
    expect(sseText).toContain('"role":"assistant"');
    expect(sseText).toContain('Echo: ');
    expect(sseText).toContain('data: [DONE]');

    // OpenAI Responses API (Codex)
    const respRes = await fetch(`${baseUrl}/v1/responses`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-5-codex', input: 'Ping Codex' }),
    });
    expect(respRes.status).toBe(200);
    const respJson = (await respRes.json()) as { object: string; status: string; output: Array<{ content: Array<{ text: string }> }> };
    expect(respJson.object).toBe('response');
    expect(respJson.status).toBe('completed');
    expect(respJson.output[0]?.content[0]?.text).toBe('Echo: Ping Codex');

    // Anthropic Messages API (x-api-key)
    const anthRes = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'claude-sonnet-4',
        messages: [{ role: 'user', content: 'Hello Claude format' }],
      }),
    });
    expect(anthRes.status).toBe(200);
    const anthJson = (await anthRes.json()) as { type: string; stop_reason: string; content: Array<{ text: string }> };
    expect(anthJson.type).toBe('message');
    expect(anthJson.stop_reason).toBe('end_turn');
    expect(anthJson.content[0]?.text).toContain('Echo:');
  });

  it('serves image generations, multipart edits, async tasks, videos, video content, and host-derived LAN media URLs', async () => {
    const { baseUrl, apiKey } = await setupServer({ allowLanAccess: true });

    // Image generation (sync URL derived from request Host)
    const imgRes = await fetch(`${baseUrl}/v1/images/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Cyberpunk cat', response_format: 'url' }),
    });
    expect(imgRes.status).toBe(200);
    const imgJson = (await imgRes.json()) as { data: Array<{ url: string }> };
    expect(imgJson.data[0]?.url).toBe(`${baseUrl}/v1/media/sample_image.png`);

    // Direct fetch of /v1/media/* succeeds without API key
    const mediaFetch = await fetch(imgJson.data[0]!.url);
    expect(mediaFetch.status).toBe(200);
    expect(mediaFetch.headers.get('content-type')).toBe('image/png');

    // Multipart /v1/images/edits
    const form = new FormData();
    form.set('prompt', 'Make it neon');
    form.set('image', new Blob([TINY_PNG], { type: 'image/png' }), 'ref.png');
    const editRes = await fetch(`${baseUrl}/v1/images/edits`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
    expect(editRes.status).toBe(200);

    // Async image task with idempotency
    const task1 = await fetch(`${baseUrl}/v1/images/tasks`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-key-1',
      },
      body: JSON.stringify({ prompt: 'Async landscape' }),
    });
    expect(task1.status).toBe(202);
    const task1Json = (await task1.json()) as { id: string };

    const taskDup = await fetch(`${baseUrl}/v1/images/tasks`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-key-1',
      },
      body: JSON.stringify({ prompt: 'Async landscape' }),
    });
    expect(taskDup.status).toBe(202);
    const taskDupJson = (await taskDup.json()) as { id: string };
    expect(taskDupJson.id).toBe(task1Json.id);

    // Async video task + polling + /content stream
    const vidCreate = await fetch(`${baseUrl}/v1/videos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Drone flyover', duration: 6 }),
    });
    expect(vidCreate.status).toBe(200);
    const vidTask = (await vidCreate.json()) as { id: string };

    // Wait briefly for mock async worker to finish
    let status = 'queued';
    for (let i = 0; i < 20; i++) {
      const poll = await fetch(`${baseUrl}/v1/videos/${vidTask.id}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const pj = (await poll.json()) as { status: string; url?: string };
      status = pj.status;
      if (status === 'completed') {
        expect(pj.url).toBe(`${baseUrl}/v1/media/sample_video.mp4`);
        break;
      }
      await new Promise(r => setTimeout(r, 25));
    }
    expect(status).toBe('completed');

    const contentRes = await fetch(`${baseUrl}/v1/videos/${vidTask.id}/content`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    expect(contentRes.status).toBe(200);
    expect(contentRes.headers.get('content-type')).toBe('video/mp4');
    expect(await contentRes.text()).toBe('FAKE_MP4_STREAM_DATA');

    // Path traversal blocked
    const traversal = await fetch(`${baseUrl}/v1/media/..%2Fsecrets.json`);
    expect([400, 404]).toContain(traversal.status);
  });

  it('rejects requests without API key when allowLanAccess is enabled even if key was cleared', async () => {
    const { baseUrl, store } = await setupServer({ allowLanAccess: true });
    store.setApiKey('');

    const res = await fetch(`${baseUrl}/v1/models`);
    expect(res.status).toBe(401);
  });

  it('responds with Chrome Private Network Access CORS preflight headers and normalizes double slashes', async () => {
    const { baseUrl, apiKey } = await setupServer();

    const preflight = await fetch(`${baseUrl}//v1/images/generations`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://studio-frontend.example.com',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization, content-type, x-custom-header',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://studio-frontend.example.com');
    expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');
    expect(preflight.headers.get('access-control-allow-headers')).toContain('x-custom-header');

    const imgRes = await fetch(`${baseUrl}//v1/images/generations`, {
      method: 'POST',
      headers: {
        Origin: 'https://studio-frontend.example.com',
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ prompt: 'Double slash test', resolution: '2k' }),
    });
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('access-control-allow-private-network')).toBe('true');

    // xAI Video API style (/v1/videos/generations -> request_id -> pending -> done)
    const xaiCreate = await fetch(`${baseUrl}/v1/videos/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'muse-video',
        prompt: 'Ocean waves',
        duration: 10,
        ratio: '16:9',
        resolution: '1080p',
      }),
    });
    expect(xaiCreate.status).toBe(200);
    const xaiJson = (await xaiCreate.json()) as { request_id: string; status: string };
    expect(xaiJson.request_id).toBeTruthy();
    expect(xaiJson.status).toBe('pending');

    let finalStatus = 'pending';
    for (let i = 0; i < 20; i++) {
      const poll = await fetch(`${baseUrl}/v1/videos/${xaiJson.request_id}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const pj = (await poll.json()) as {
        request_id: string;
        status: string;
        video?: { url?: string; duration?: number };
      };
      expect(pj.request_id).toBe(xaiJson.request_id);
      finalStatus = pj.status;
      if (finalStatus === 'done') {
        expect(pj.video?.url).toBe(`${baseUrl}/v1/media/sample_video.mp4`);
        expect(pj.video?.duration).toBe(10);
        break;
      }
      await new Promise(r => setTimeout(r, 25));
    }
    expect(finalStatus).toBe('done');
  });

  it('forwards xAI /v1/videos/generations reference_images and maps <IMAGE_0> tags to worker attachments', async () => {
    const { baseUrl, apiKey, capturedGenerateCalls } = await setupServer();
    const img1 = `data:image/png;base64,${TINY_PNG.toString('base64')}`;
    const img2Bytes = Buffer.concat([TINY_PNG, Buffer.from([0x01, 0x02])]);
    const img2 = `data:image/png;base64,${img2Bytes.toString('base64')}`;

    const createRes = await fetch(`${baseUrl}/v1/videos/generations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'muse-video',
        prompt: '人物穿着服装：<IMAGE_0> 是人物照片；<IMAGE_1> 是服装',
        duration: 10,
        aspect_ratio: '9:16',
        resolution: '720p',
        reference_images: [{ url: img1 }, { url: img2 }],
      }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as { request_id: string; status: string };
    expect(created.request_id).toBeTruthy();

    let status = 'pending';
    for (let i = 0; i < 20; i++) {
      const poll = await fetch(`${baseUrl}/v1/videos/${created.request_id}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      const pj = (await poll.json()) as { status: string };
      status = pj.status;
      if (status === 'done') break;
      await new Promise(r => setTimeout(r, 25));
    }
    expect(status).toBe('done');
    expect(capturedGenerateCalls).toHaveLength(1);
    const call = capturedGenerateCalls[0]!;
    expect(call.expect).toBe('video');
    expect(call.referenceFiles).toHaveLength(2);
    expect(call.referenceFiles?.[0]?.mime).toBe('image/png');
    expect(call.referenceFiles?.[1]?.mime).toBe('image/png');
    expect(call.prompt).not.toContain('全新文生视频创作');
    expect(call.prompt).toContain('第 1 个附件=<IMAGE_0>(图片)');
    expect(call.prompt).toContain('第 2 个附件=<IMAGE_1>(图片)');
  });
});
