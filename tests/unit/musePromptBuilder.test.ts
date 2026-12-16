// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import {
  buildAnthropicPrompt,
  buildChatPrompt,
  buildChatUsage,
  buildImagePrompt,
  buildVideoPrompt,
  cleanAuthCookies,
  collectRequestReferences,
  computeAccountExpiry,
  estimateTokens,
  extractChatImages,
  isPrivateOrLoopbackIp,
  needsOneTapRenewal,
  normalizeReferenceMedia,
  normalizeResponsesMessages,
  parseCookieInput,
  parseMp4Duration,
  parseMuseQuotaText,
  sniffReferenceMime,
} from '@main/muse-gateway/prompt-builder';
import { MuseRefSafetyError, ONE_TAP_COOKIE, resolveMuseModel } from '@main/muse-gateway/types';

function makeMinimalMp4WithDuration(timescale: number, duration: number): Buffer {
  const ftyp = Buffer.from([
    0x00, 0x00, 0x00, 0x10,
    0x66, 0x74, 0x79, 0x70, // ftyp
    0x69, 0x73, 0x6f, 0x6d, // isom
    0x00, 0x00, 0x00, 0x00,
  ]);
  const mvhd = Buffer.alloc(32);
  mvhd.writeUInt32BE(32, 0);
  mvhd.write('mvhd', 4, 'ascii');
  mvhd[8] = 0; // version 0
  mvhd.writeUInt32BE(timescale, 20);
  mvhd.writeUInt32BE(duration, 24);

  const moov = Buffer.alloc(8 + mvhd.length);
  moov.writeUInt32BE(moov.length, 0);
  moov.write('moov', 4, 'ascii');
  mvhd.copy(moov, 8);

  return Buffer.concat([ftyp, moov]);
}

describe('muse-gateway prompt-builder & protocol helpers', () => {
  it('resolves common OpenAI / Anthropic / Sora / Flux model aliases', () => {
    expect(resolveMuseModel('gpt-5-codex')).toBe('muse-spark');
    expect(resolveMuseModel('claude-sonnet-4')).toBe('muse-spark');
    expect(resolveMuseModel('dall-e-3')).toBe('muse-image');
    expect(resolveMuseModel('sora-2')).toBe('muse-video');
    expect(resolveMuseModel('')).toBe('muse-spark');
  });

  it('parses raw cookie strings, JSON maps, structured objects, and cookie arrays while filtering ephemeral keys', () => {
    const raw = parseCookieInput(
      'Cookie: hatch_sess=s1; hatch_vml=v1; hatch_native_auth_csrf=drop_me; Path=/',
    );
    expect(raw.cookies).toEqual({ hatch_sess: 's1', hatch_vml: 'v1' });
    expect(raw.cookies.hatch_native_auth_csrf).toBeUndefined();

    const arr = parseCookieInput(
      JSON.stringify([
        { name: 'hatch_sess', value: 's2', expirationDate: 1900000000 },
        { name: ONE_TAP_COOKIE, value: 'ot2', expirationDate: 1905000000 },
      ]),
    );
    expect(arr.cookies).toEqual({ hatch_sess: 's2', [ONE_TAP_COOKIE]: 'ot2' });
    expect(arr.cookiesExp).toEqual({ hatch_sess: 1900000000, [ONE_TAP_COOKIE]: 1905000000 });

    const cleaned = cleanAuthCookies(
      { hatch_sess: 'ok', oauth_csrf_token: 'ephemeral' },
      { hatch_sess: 1900000000, oauth_csrf_token: 1900000000 },
    );
    expect(cleaned.cookies).toEqual({ hatch_sess: 'ok' });
    expect(cleaned.cookiesExp).toEqual({ hatch_sess: 1900000000 });
  });

  it('determines One-Tap renewal windows and effective account expiry accurately', () => {
    const now = 1_800_000_000;
    expect(
      needsOneTapRenewal(
        { hatch_sess: 's', [ONE_TAP_COOKIE]: 'ot' },
        { hatch_sess: now + 10 * 86400, [ONE_TAP_COOKIE]: now + 60 * 86400 },
        now,
      ),
    ).toBe(true);
    expect(
      needsOneTapRenewal(
        { hatch_sess: 's', [ONE_TAP_COOKIE]: 'ot' },
        { hatch_sess: now + 25 * 86400, [ONE_TAP_COOKIE]: now + 60 * 86400 },
        now,
      ),
    ).toBe(false);
    // Effective expiry = min(hatch_vml, hatch_sess)
    expect(
      computeAccountExpiry({ hatch_vml: now + 2 * 86400, hatch_sess: now + 1 * 86400 }, now),
    ).toBe(now + 1 * 86400);
  });

  it('builds chat, responses, anthropic, image, and video prompts cleanly', () => {
    expect(buildChatPrompt([{ role: 'user', content: 'Hello Muse' }])).toBe('Hello Muse');
    const multi = buildChatPrompt([
      { role: 'system', content: 'Be helpful (danger-full-access)' },
      { role: 'user', content: [{ type: 'text', text: 'Describe this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } }] },
    ]);
    expect(multi).toContain('standard-workspace-access');
    expect(multi).toContain('[图片]');

    const imgs = extractChatImages([
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } },
          { type: 'input_image', image_url: 'data:image/png;base64,BBB' },
        ],
      },
    ]);
    expect(imgs).toEqual(['data:image/png;base64,AAA', 'data:image/png;base64,BBB']);

    const respMsgs = normalizeResponsesMessages(
      [{ type: 'input_text', text: 'Hi from Codex' }],
      'You are an assistant',
    );
    expect(respMsgs).toHaveLength(2);
    expect(respMsgs[0]!.role).toBe('system');

    const anth = buildAnthropicPrompt(
      [{ role: 'user', content: [{ type: 'text', text: 'Explain closures' }] }],
      'Concise please',
    );
    expect(anth.hasTurns).toBe(true);
    expect(anth.prompt).toContain('【系统设定】');
    expect(anth.prompt).toContain('User: Explain closures');

    const imgPrompt = buildImagePrompt({ prompt: 'A red fox', aspect_ratio: '16:9' }, []);
    expect(imgPrompt).toContain('全新文生图创作');
    expect(imgPrompt).toContain('16:9');

    const vidPrompt = buildVideoPrompt({ prompt: 'Waves crashing', duration: 8, aspect_ratio: '9:16' }, ['image']);
    expect(vidPrompt).toContain('第一帧参考图');
    expect(vidPrompt).toContain('8 秒');
    expect(vidPrompt).toContain('Muse 内置通道');

    const xaiMultiRefPrompt = buildVideoPrompt(
      {
        prompt: '<IMAGE_0> 是人物照片；<IMAGE_1> 是服装；<IMAGE_2> 是姿势正面',
        duration: 10,
        aspect_ratio: '9:16',
        resolution: '720p',
      },
      ['image', 'image', 'image'],
    );
    expect(xaiMultiRefPrompt).not.toContain('全新文生视频创作');
    expect(xaiMultiRefPrompt).toContain('3 张参考图片');
    expect(xaiMultiRefPrompt).toContain('第 1 个附件=<IMAGE_0>(图片)');
    expect(xaiMultiRefPrompt).toContain('第 2 个附件=<IMAGE_1>(图片)');
    expect(xaiMultiRefPrompt).toContain('第 3 个附件=<IMAGE_2>(图片)');
    expect(xaiMultiRefPrompt).toContain('各图片的用途以下面的描述为准');

    const xaiSingleTagPrompt = buildVideoPrompt(
      { prompt: '<IMAGE_0> 是人物参考，不要以该构图开场', duration: 6 },
      ['image'],
    );
    expect(xaiSingleTagPrompt).toContain('第 1 个附件=<IMAGE_0>(图片)');
    expect(xaiSingleTagPrompt).not.toContain('第一帧参考图');
  });

  it('collects xAI reference_images and multi-image aliases while preserving order and deduplicating cross-field aliases', () => {
    const xaiRefs = collectRequestReferences({
      prompt: '<IMAGE_0> wears <IMAGE_1>',
      reference_images: [
        { url: 'data:image/png;base64,AAA' },
        'data:image/png;base64,BBB',
        { image_url: { url: 'data:image/png;base64,CCC' } },
        { data: 'DDD', mime_type: 'image/webp' },
      ],
    });
    expect(xaiRefs).toEqual([
      'data:image/png;base64,AAA',
      'data:image/png;base64,BBB',
      'data:image/png;base64,CCC',
      'data:image/webp;base64,DDD',
    ]);

    // Deduplicate identical cross-field alias while keeping distinct image_urls / single-frame refs
    const mergedRefs = collectRequestReferences({
      prompt: 'test',
      reference_images: [{ url: 'https://example.com/1.png' }, { url: 'https://example.com/2.png' }],
      image_urls: ['https://example.com/1.png', 'https://example.com/3.png'],
      image: { url: 'https://example.com/1.png' },
    });
    expect(mergedRefs).toEqual([
      'https://example.com/1.png',
      'https://example.com/2.png',
      'https://example.com/3.png',
    ]);

    // Legacy single-image object form (xAI image-to-video) and OpenAI input_reference
    expect(
      collectRequestReferences({
        prompt: 'animate',
        image: { url: 'https://example.com/start.jpg' },
      }),
    ).toEqual(['https://example.com/start.jpg']);
    expect(
      collectRequestReferences({
        prompt: 'animate',
        input_reference: 'https://example.com/sora-ref.jpg',
      }),
    ).toEqual(['https://example.com/sora-ref.jpg']);
  });

  it('sniffs MIME types, parses MP4 duration, rejects private SSRF URLs, and estimates tokens', async () => {
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(sniffReferenceMime(pngBytes)).toBe('image/png');

    const mp4 = makeMinimalMp4WithDuration(1000, 8500);
    expect(sniffReferenceMime(mp4)).toBe('video/mp4');
    expect(parseMp4Duration(mp4)).toBeCloseTo(8.5, 2);

    const prepared = await normalizeReferenceMedia(`data:image/png;base64,${pngBytes.toString('base64')}`);
    expect(prepared.mime).toBe('image/png');
    expect(prepared.kind).toBe('image');

    expect(isPrivateOrLoopbackIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrLoopbackIp('192.168.1.5')).toBe(true);
    expect(isPrivateOrLoopbackIp('10.0.0.2')).toBe(true);
    expect(isPrivateOrLoopbackIp('8.8.8.8')).toBe(false);

    await expect(normalizeReferenceMedia('http://127.0.0.1:18610/v1/media/a.png')).rejects.toBeInstanceOf(
      MuseRefSafetyError,
    );
    await expect(normalizeReferenceMedia('/etc/passwd')).rejects.toBeInstanceOf(MuseRefSafetyError);

    expect(estimateTokens('你好世界test')).toBe(5);
    expect(buildChatUsage('hello', 'world', false)).toEqual({
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    });
    expect(buildChatUsage('你好', 'world', true).total_tokens).toBeGreaterThan(0);
  });

  it('parses bilingual Muse quota usage panel text', () => {
    const enQuota = parseMuseQuotaText(
      'General\nUsage\nFree plan\nWeekly limit resets on Sep 30\n12% used\nAdditional tokens\nNever expires\n5% used (1.9B tokens left)\nLanguage\nEnglish',
    );
    expect(enQuota.found).toBe(true);
    expect(enQuota.plan).toBe('Free plan');
    expect(enQuota.weeklyUsedPct).toBe(12);
    expect(enQuota.weeklyReset).toBe('Sep 30');
    expect(enQuota.extraUsedPct).toBe(5);
    expect(enQuota.extraLeft).toBe('1.9B tokens left');
    expect(enQuota.extraExpires).toBe('never');

    const zhQuota = parseMuseQuotaText('用量\n免费计划\n每周限额将于 12月20日 重置\n已使用 45%\n语言');
    expect(zhQuota.found).toBe(true);
    expect(zhQuota.weeklyUsedPct).toBe(45);
    expect(zhQuota.weeklyReset).toBe('12月20日');
  });
});
