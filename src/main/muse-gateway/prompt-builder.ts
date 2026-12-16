// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import type { MuseQuotaDto } from '@shared';
import {
  DEVICE_COOKIE,
  DEVICE_RENEW_THRESHOLD_SECS,
  EPHEMERAL_AUTH_COOKIES,
  ESSENTIAL_MUSE_COOKIES,
  MAX_REFERENCE_FILE_BYTES,
  MAX_REFERENCE_FILES,
  MAX_REFERENCE_TOTAL_BYTES,
  MAX_REFERENCE_VIDEO_SECONDS,
  MuseGenerationError,
  MuseRefSafetyError,
  ONE_TAP_COOKIE,
  ONETAP_RENEW_THRESHOLD_SECS,
  SESS_RENEW_THRESHOLD_SECS,
  VML_TTL_SECS,
  type MuseChatContentPart,
  type MuseChatMessage,
  type MuseCookieExpiryMap,
  type MuseCookieMap,
  type MuseImageRequest,
  type MusePreparedReference,
  type MuseSessionCredentials,
  type MuseVideoRequest,
} from './types';

export const REFERENCE_MIME_EXT: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/avif': '.avif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/3gpp': '.3gp',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/mp4': '.m4a',
  'audio/ogg': '.ogg',
  'audio/flac': '.flac',
  'audio/aac': '.aac',
  'audio/opus': '.opus',
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
};

const MIME_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'video/x-m4v': 'video/mp4',
  'video/mov': 'video/quicktime',
  'audio/mp3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/mpeg3': 'audio/mpeg',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-flac': 'audio/flac',
  'audio/x-aac': 'audio/aac',
  'audio/aacp': 'audio/aac',
};

const GENERIC_MIMES = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
  'application/binary',
  'application/unknown',
]);

const EXT_TO_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.3gp': 'video/3gpp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.opus': 'audio/opus',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

const ZERO_BASED_IMAGE_TOKEN_RE = /(?:^|[^a-z0-9_])<?@?image[\s_-]*0(?!\d)>?/i;
const REFERENCE_TOKEN_RE =
  /@?图\s*\d+|@?视频\s*\d+|@?音频\s*\d+|@?文件\s*\d+|<?@?image[\s_-]*\d+>?|@?video[\s_-]*\d+|@?audio[\s_-]*\d+/i;
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;

function isPositiveInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Math.floor(v) > 0;
}

export function cleanAuthCookies(
  cookies?: MuseCookieMap | null,
  cookiesExp?: MuseCookieExpiryMap | null,
): MuseSessionCredentials {
  const ck: MuseCookieMap = {};
  const ce: MuseCookieExpiryMap = {};

  if (cookies && typeof cookies === 'object') {
    for (const [k, v] of Object.entries(cookies)) {
      if (v && typeof v === 'string' && !EPHEMERAL_AUTH_COOKIES.has(k)) {
        ck[k] = v;
      }
    }
  }
  if (cookiesExp && typeof cookiesExp === 'object') {
    for (const [k, v] of Object.entries(cookiesExp)) {
      const n = Number(v);
      if (Number.isFinite(n) && Math.floor(n) > 0 && !EPHEMERAL_AUTH_COOKIES.has(k)) {
        ce[k] = Math.floor(n);
      }
    }
  }
  return { cookies: ck, cookiesExp: ce };
}

export function hasEssentialMuseCookies(cookies?: MuseCookieMap | null): boolean {
  if (!cookies) return false;
  return ESSENTIAL_MUSE_COOKIES.every(name => Boolean(cookies[name]));
}

export function needsOneTapRenewal(
  cookies?: MuseCookieMap | null,
  cookiesExp?: MuseCookieExpiryMap | null,
  nowSec = Math.floor(Date.now() / 1000),
): boolean {
  if (!cookies?.[ONE_TAP_COOKIE]) return false;
  const ce = cookiesExp ?? {};
  const otExp = ce[ONE_TAP_COOKIE];
  if (isPositiveInt(otExp) && otExp <= nowSec) return false;

  if (!cookies.hatch_sess) return true;

  const sessExp = ce.hatch_sess;
  if (isPositiveInt(sessExp) && sessExp - nowSec < SESS_RENEW_THRESHOLD_SECS) {
    return true;
  }

  const devExp = ce[DEVICE_COOKIE];
  if (cookies[DEVICE_COOKIE] && isPositiveInt(devExp) && devExp - nowSec < DEVICE_RENEW_THRESHOLD_SECS) {
    return true;
  }

  if (isPositiveInt(otExp) && otExp - nowSec < ONETAP_RENEW_THRESHOLD_SECS) {
    return true;
  }
  return false;
}

export function computeAccountExpiry(
  cookiesExp?: MuseCookieExpiryMap | null,
  baseTs?: number | null,
): number | null {
  const ce = cookiesExp ?? {};
  const vml = ce.hatch_vml;
  const sess = ce.hatch_sess;
  let exp: number | null = null;

  if (isPositiveInt(vml)) {
    exp = Math.floor(vml);
  } else if (isPositiveInt(baseTs)) {
    exp = Math.floor(baseTs) + VML_TTL_SECS;
  } else {
    const vals: number[] = [];
    for (const key of ESSENTIAL_MUSE_COOKIES) {
      const val = ce[key];
      if (isPositiveInt(val)) vals.push(Math.floor(val));
    }
    if (vals.length === 0) {
      for (const val of Object.values(ce)) {
        if (isPositiveInt(val)) vals.push(Math.floor(val));
      }
    }
    exp = vals.length > 0 ? Math.min(...vals) : null;
  }

  if (isPositiveInt(sess)) {
    const sessTs = Math.floor(sess);
    exp = exp !== null ? Math.min(exp, sessTs) : sessTs;
  }
  return exp;
}

/**
 * Parses cookie inputs in multiple formats:
 * - Raw Cookie header string (`hatch_sess=...; hatch_vml=...`)
 * - JSON map (`{"hatch_sess": "..."}`)
 * - Structured payload (`{"cookies": {...}, "cookies_exp": {...}}`)
 * - Browser extension cookie array (`[{"name": "...", "value": "...", "expirationDate": 123}]`)
 */
export function parseCookieInput(rawInput: string): MuseSessionCredentials {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) {
    return { cookies: {}, cookiesExp: {} };
  }

  // Try JSON formats first
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const ck: MuseCookieMap = {};
        const ce: MuseCookieExpiryMap = {};
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as Record<string, unknown>;
          const name = typeof rec.name === 'string' ? rec.name.trim() : '';
          const val = typeof rec.value === 'string' ? rec.value.trim() : '';
          if (!name || !val) continue;
          ck[name] = val;
          const rawExp = rec.expirationDate ?? rec.expires ?? rec.expiry;
          const expNum = Number(rawExp);
          if (Number.isFinite(expNum) && expNum > 0) {
            ce[name] = Math.floor(expNum > 1e12 ? expNum / 1000 : expNum);
          }
        }
        return cleanAuthCookies(ck, ce);
      }

      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        if (obj.cookies && typeof obj.cookies === 'object' && !Array.isArray(obj.cookies)) {
          const ck: MuseCookieMap = {};
          for (const [k, v] of Object.entries(obj.cookies as Record<string, unknown>)) {
            if (typeof v === 'string' && v.trim()) ck[k.trim()] = v.trim();
          }
          const ce: MuseCookieExpiryMap = {};
          const expObj = (obj.cookies_exp ?? obj.cookiesExp) as Record<string, unknown> | undefined;
          if (expObj && typeof expObj === 'object' && !Array.isArray(expObj)) {
            for (const [k, v] of Object.entries(expObj)) {
              const n = Number(v);
              if (Number.isFinite(n) && n > 0) {
                ce[k.trim()] = Math.floor(n > 1e12 ? n / 1000 : n);
              }
            }
          }
          return cleanAuthCookies(ck, ce);
        }

        const ck: MuseCookieMap = {};
        for (const [k, v] of Object.entries(obj)) {
          if (typeof v === 'string' && v.trim()) ck[k.trim()] = v.trim();
        }
        return cleanAuthCookies(ck, {});
      }
    } catch {
      // Fall through to raw cookie header parsing
    }
  }

  // Strip optional leading `Cookie:` prefix
  const header = trimmed.replace(/^cookie\s*:\s*/i, '');
  const ck: MuseCookieMap = {};
  for (const part of header.split(/[;\r\n]+/)) {
    const seg = part.trim();
    if (!seg) continue;
    const eqIdx = seg.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = seg.slice(0, eqIdx).trim();
    const val = seg.slice(eqIdx + 1).trim();
    if (!name || !val) continue;
    const lower = name.toLowerCase();
    if (['path', 'domain', 'expires', 'max-age', 'samesite', 'secure', 'httponly'].includes(lower)) {
      continue;
    }
    ck[name] = val;
  }
  return cleanAuthCookies(ck, {});
}

export function referenceKindFromMime(mime: string): 'image' | 'video' | 'audio' | 'document' {
  const head = (mime || '').split('/', 1)[0];
  if (head === 'image' || head === 'video' || head === 'audio') return head;
  return 'document';
}

export function sniffReferenceMime(data: Buffer): string | null {
  if (data.length < 4) return null;
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return 'image/jpeg';
  }
  const head6 = data.subarray(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') {
    return 'image/gif';
  }
  if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF') {
    const fourcc = data.subarray(8, 12).toString('ascii');
    if (fourcc === 'WEBP') return 'image/webp';
    if (fourcc === 'WAVE') return 'audio/wav';
  }
  if (data.length >= 12 && data.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = data.subarray(8, 12).toString('ascii');
    if (brand === 'qt  ') return 'video/quicktime';
    if (brand === 'M4A ' || brand === 'M4B ') return 'audio/mp4';
    if (['heic', 'heix', 'hevc', 'heim', 'heis'].includes(brand)) return 'image/heic';
    if (['mif1', 'msf1', 'heif'].includes(brand)) return 'image/heif';
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (brand.startsWith('3g')) return 'video/3gpp';
    return 'video/mp4';
  }
  if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3) {
    return 'video/webm';
  }
  if (
    data.subarray(0, 3).toString('ascii') === 'ID3' ||
    (data[0] === 0xff && (data[1] === 0xfb || data[1] === 0xf3 || data[1] === 0xf2))
  ) {
    return 'audio/mpeg';
  }
  if (data[0] === 0xff && (data[1] === 0xf1 || data[1] === 0xf9)) {
    return 'audio/aac';
  }
  if (data.subarray(0, 4).toString('ascii') === 'OggS') {
    return data.subarray(0, 64).includes(Buffer.from('OpusHead', 'ascii')) ? 'audio/opus' : 'audio/ogg';
  }
  if (data.subarray(0, 4).toString('ascii') === 'fLaC') {
    return 'audio/flac';
  }
  if (data.subarray(0, 4).toString('ascii') === '%PDF') {
    return 'application/pdf';
  }
  return null;
}

export function parseMp4Duration(data: Buffer): number | null {
  function* iterBoxes(start: number, end: number): Generator<{ kind: string; body: number; stop: number }> {
    let pos = start;
    while (pos + 8 <= end) {
      let size = data.readUInt32BE(pos);
      const kind = data.subarray(pos + 4, pos + 8).toString('ascii');
      let header = 8;
      if (size === 1 && pos + 16 <= end) {
        size = Number(data.readBigUInt64BE(pos + 8));
        header = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (!Number.isFinite(size) || size < header || pos + size > end) return;
      yield { kind, body: pos + header, stop: pos + size };
      pos += size;
    }
  }

  for (const box of iterBoxes(0, data.length)) {
    if (box.kind !== 'moov') continue;
    for (const sub of iterBoxes(box.body, box.stop)) {
      if (sub.kind !== 'mvhd' || sub.stop - sub.body < 20) continue;
      const version = data[sub.body];
      if (version === 1) {
        if (sub.stop - sub.body < 32) return null;
        const scale = data.readUInt32BE(sub.body + 20);
        const duration = Number(data.readBigUInt64BE(sub.body + 24));
        return scale > 0 ? duration / scale : null;
      }
      const scale = data.readUInt32BE(sub.body + 12);
      const duration = data.readUInt32BE(sub.body + 16);
      return scale > 0 ? duration / scale : null;
    }
  }
  return null;
}

export function parseWebmDuration(data: Buffer): number | null {
  function readVint(pos: number, end: number, keepMarker: boolean): [number | null, number] {
    if (pos >= end || data[pos] === 0) {
      throw new Error('invalid EBML vint');
    }
    let width = 1;
    while (width <= 8 && (data[pos]! & (0x80 >> (width - 1))) === 0) {
      width += 1;
    }
    if (width > 8 || pos + width > end) {
      throw new Error('truncated EBML vint');
    }
    let val = 0;
    for (let i = 0; i < width; i++) {
      val = val * 256 + data[pos + i]!;
    }
    if (!keepMarker) {
      const mask = Math.pow(2, 7 * width) - 1;
      val = val & mask;
      if (val === mask) return [null, pos + width];
    }
    return [val, pos + width];
  }

  function* iterElements(start: number, end: number): Generator<{ tag: number; body: number; stop: number }> {
    let pos = start;
    while (pos < end) {
      const [tag, afterTag] = readVint(pos, end, true);
      const [size, body] = readVint(afterTag, end, false);
      if (tag === null) throw new Error('invalid EBML tag');
      const stop = size === null ? end : body + size;
      if (stop > end || stop <= pos) throw new Error('invalid EBML element size');
      yield { tag, body, stop };
      pos = stop;
    }
  }

  try {
    for (const seg of iterElements(0, data.length)) {
      if (seg.tag !== 0x18538067) continue; // Segment
      for (const info of iterElements(seg.body, seg.stop)) {
        if (info.tag !== 0x1549a966) continue; // Info
        let scale = 1_000_000;
        let duration: number | null = null;
        for (const el of iterElements(info.body, info.stop)) {
          const len = el.stop - el.body;
          if (el.tag === 0x2ad7b1 && len > 0 && len <= 8) {
            let s = 0;
            for (let i = 0; i < len; i++) {
              s = s * 256 + data[el.body + i]!;
            }
            scale = s;
          } else if (el.tag === 0x4489 && (len === 4 || len === 8)) {
            duration = len === 4 ? data.readFloatBE(el.body) : data.readDoubleBE(el.body);
          }
        }
        return duration !== null && scale > 0 ? (duration * scale) / 1e9 : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function isPrivateOrLoopbackIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true;
    if (a !== undefined && a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    if (ip === '::1' || ip === '::') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) {
      return true;
    }
    const v4Mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (v4Mapped?.[1]) return isPrivateOrLoopbackIp(v4Mapped[1]);
    return false;
  }
  return true;
}

async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new MuseRefSafetyError('参考素材 URL 格式无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MuseRefSafetyError('参考素材 URL 仅支持 http/https');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new MuseRefSafetyError('参考素材 URL 禁止访问本机或内网地址（可在设置中允许）');
  }
  if (net.isIP(host)) {
    if (isPrivateOrLoopbackIp(host)) {
      throw new MuseRefSafetyError('参考素材 URL 禁止访问私有或回环 IP（可在设置中允许）');
    }
    return parsed;
  }
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    throw new MuseGenerationError(`无法解析参考素材域名: ${host}`);
  }
  if (records.length === 0 || records.some(r => isPrivateOrLoopbackIp(r.address))) {
    throw new MuseRefSafetyError('参考素材域名解析到私有/回环地址，已拒绝抓取');
  }
  return parsed;
}

async function readResponseWithLimit(resp: Response, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  if (!resp.body) {
    const ab = await resp.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      throw new MuseGenerationError(`单个参考素材超过 ${Math.floor(maxBytes / (1024 * 1024))} MiB 限制`);
    }
    return Buffer.from(ab);
  }
  const reader = resp.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          throw new MuseGenerationError(`单个参考素材超过 ${Math.floor(maxBytes / (1024 * 1024))} MiB 限制`);
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function validateAndWrapReference(data: Buffer, declaredMime: string, sourceName = ''): MusePreparedReference {
  if (data.length > MAX_REFERENCE_FILE_BYTES) {
    throw new MuseGenerationError(
      `单个参考素材超过 ${Math.floor(MAX_REFERENCE_FILE_BYTES / (1024 * 1024))} MiB 限制`,
    );
  }
  let mime = (declaredMime || '').split(';', 1)[0]?.trim().toLowerCase() ?? '';
  mime = MIME_ALIASES[mime] ?? mime;
  if (GENERIC_MIMES.has(mime)) {
    const ext = path.extname(sourceName).toLowerCase();
    mime = sniffReferenceMime(data) ?? EXT_TO_MIME[ext] ?? '';
  }
  if (!REFERENCE_MIME_EXT[mime]) {
    throw new MuseGenerationError(
      `参考文件类型不受支持（${mime || 'unknown'}）；支持图片、视频(mp4/mov/webm/3gp)、音频与 PDF/Word`,
    );
  }
  if (mime.startsWith('video/')) {
    const seconds = mime === 'video/webm' ? parseWebmDuration(data) : parseMp4Duration(data);
    if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
      throw new MuseGenerationError('无法确认参考视频时长，请提供带有效时长信息的 MP4/MOV/WebM/3GP 文件');
    }
    if (seconds > MAX_REFERENCE_VIDEO_SECONDS) {
      throw new MuseGenerationError(
        `参考视频时长 ${Math.round(seconds)} 秒，超过 ${MAX_REFERENCE_VIDEO_SECONDS} 秒限制`,
      );
    }
  }
  const b64 = data.toString('base64');
  return {
    dataUrl: `data:${mime};base64,${b64}`,
    mime,
    kind: referenceKindFromMime(mime),
    bytes: data,
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
  };
}

export async function normalizeReferenceMedia(
  rawValue: string,
  options: { allowPrivateFetch?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<MusePreparedReference> {
  const input = (rawValue || '').trim();
  if (!input) {
    throw new MuseGenerationError('参考素材不能为空');
  }

  if (input.startsWith('data:')) {
    const commaIdx = input.indexOf(',');
    if (commaIdx === -1) {
      throw new MuseGenerationError('参考图 Data URL 格式无效');
    }
    const header = input.slice(5, commaIdx);
    const payload = input.slice(commaIdx + 1);
    const mime = header.split(';', 1)[0] ?? '';
    const isBase64 = header.toLowerCase().includes(';base64');
    let data: Buffer;
    try {
      data = isBase64
        ? Buffer.from(payload.trim(), 'base64')
        : Buffer.from(decodeURIComponent(payload), 'utf8');
    } catch {
      throw new MuseGenerationError('参考图 Data URL 编码无效');
    }
    if (data.length === 0) {
      throw new MuseGenerationError('参考图 Data URL 内容为空');
    }
    return validateAndWrapReference(data, mime);
  }

  if (/^https?:\/\//i.test(input)) {
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    let currentUrl = input;
    for (let redirects = 0; redirects < 4; redirects++) {
      if (!options.allowPrivateFetch) {
        await assertPublicHttpUrl(currentUrl);
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      let resp: Response;
      try {
        resp = await fetchFn(currentUrl, {
          method: 'GET',
          headers: { 'User-Agent': 'Mozilla/5.0' },
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (err) {
        throw new MuseGenerationError(
          `下载远程参考素材失败: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        clearTimeout(timer);
      }

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) throw new MuseGenerationError('参考素材重定向缺少 Location 头');
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }

      if (!resp.ok) {
        throw new MuseGenerationError(`下载远程参考素材失败 (HTTP ${resp.status})`);
      }
      const data = await readResponseWithLimit(resp, MAX_REFERENCE_FILE_BYTES);
      const mime = resp.headers.get('content-type') ?? '';
      const urlPath = new URL(currentUrl).pathname;
      return validateAndWrapReference(data, mime, urlPath);
    }
    throw new MuseGenerationError('参考素材 URL 重定向次数过多');
  }

  // Raw base64 fallback
  if (/^[A-Za-z0-9+/=\s]+$/.test(input) && input.replace(/\s+/g, '').length >= 16) {
    const cleaned = input.replace(/\s+/g, '');
    const data = Buffer.from(cleaned, 'base64');
    if (data.length > 0 && data.toString('base64').replace(/=+$/, '') === cleaned.replace(/=+$/, '')) {
      return validateAndWrapReference(data, '');
    }
  }

  throw new MuseRefSafetyError('参考素材仅支持 Data URL、HTTP(S) URL 或有效 Base64（拒绝直接读取本机文件路径）');
}

export async function prepareReferenceMediaList(
  items: string[],
  options: { allowPrivateFetch?: boolean; fetchImpl?: typeof fetch } = {},
): Promise<MusePreparedReference[]> {
  if (items.length > MAX_REFERENCE_FILES) {
    throw new MuseGenerationError(`参考素材最多 ${MAX_REFERENCE_FILES} 个`);
  }
  const out: MusePreparedReference[] = [];
  let totalBytes = 0;
  for (let i = 0; i < items.length; i++) {
    const raw = items[i];
    if (!raw || !raw.trim()) continue;
    try {
      const prepared = await normalizeReferenceMedia(raw, options);
      totalBytes += prepared.bytes.length;
      if (totalBytes > MAX_REFERENCE_TOTAL_BYTES) {
        throw new MuseGenerationError(
          `参考素材总大小超过 ${Math.floor(MAX_REFERENCE_TOTAL_BYTES / (1024 * 1024))} MiB 限制`,
        );
      }
      out.push(prepared);
    } catch (err) {
      if (err instanceof MuseRefSafetyError) throw err;
      throw new MuseGenerationError(`images[${i}]: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return out;
}

function extractImageRefString(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (value && typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (typeof rec.url === 'string' && rec.url.trim()) return rec.url.trim();
    if (typeof rec.image_url === 'string' && rec.image_url.trim()) return rec.image_url.trim();
    if (rec.image_url && typeof rec.image_url === 'object') {
      const inner = (rec.image_url as Record<string, unknown>).url;
      if (typeof inner === 'string' && inner.trim()) return inner.trim();
    }
    if (typeof rec.b64_json === 'string' && rec.b64_json.trim()) return rec.b64_json.trim();
    if (typeof rec.base64 === 'string' && rec.base64.trim()) return rec.base64.trim();
    if (typeof rec.data === 'string' && rec.data.trim()) {
      const raw = rec.data.trim();
      const mime =
        typeof rec.mime_type === 'string' && rec.mime_type.trim()
          ? rec.mime_type.trim()
          : typeof rec.mimeType === 'string' && rec.mimeType.trim()
            ? rec.mimeType.trim()
            : '';
      return mime && !raw.startsWith('data:') ? `data:${mime};base64,${raw}` : raw;
    }
  }
  return null;
}

export function collectRequestReferences(req: MuseImageRequest | MuseVideoRequest): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  const pushOne = (value: unknown, dedupeAgainstSeen: boolean): boolean => {
    const str = extractImageRefString(value);
    if (!str) return false;
    if (dedupeAgainstSeen && seen.has(str)) return false;
    out.push(str);
    seen.add(str);
    return true;
  };

  const pushArray = (arr: unknown, dedupeAgainstSeen: boolean): number => {
    if (!Array.isArray(arr)) return 0;
    let added = 0;
    for (const item of arr) {
      if (pushOne(item, dedupeAgainstSeen)) added += 1;
    }
    return added;
  };

  // Multi-image array fields: preserve exact intra-array order/indices (e.g. <IMAGE_0>..),
  // deduplicating only across separate alias fields.
  const arrayFields = [
    req.images,
    req.reference_images,
    req.reference_image_urls,
    req.image_urls,
    req.input_images,
  ];
  let hasMultiImageArray = false;
  for (const field of arrayFields) {
    if (!Array.isArray(field)) continue;
    if (pushArray(field, hasMultiImageArray) > 0) {
      hasMultiImageArray = true;
    }
  }

  for (const single of [
    req.reference_image,
    req.image_url,
    req.image,
    req.input_reference,
    req.first_frame_image,
  ]) {
    if (Array.isArray(single)) {
      if (pushArray(single, hasMultiImageArray) > 0) {
        hasMultiImageArray = true;
      }
    } else if (pushOne(single, true)) {
      if (!hasMultiImageArray) break;
    }
  }

  pushArray(req.videos, false);
  if (req.video) {
    pushOne(req.video, true);
  }
  pushArray(req.audios, false);
  pushArray(req.files, false);
  return out;
}

function describeKinds(kinds: Array<'image' | 'video' | 'audio' | 'document'>): string {
  const labels: Record<'image' | 'video' | 'audio' | 'document', string> = {
    image: '图片',
    video: '视频',
    audio: '音频',
    document: '文档',
  };
  const counts: Record<string, number> = {};
  for (const k of kinds) counts[k] = (counts[k] ?? 0) + 1;
  return Object.entries(counts)
    .map(([k, n]) => `${n} 个${labels[k as keyof typeof labels] ?? k}`)
    .join('、');
}

function referenceLegend(
  kinds: Array<'image' | 'video' | 'audio' | 'document'>,
  promptText = '',
): string {
  const labels: Record<'image' | 'video' | 'audio' | 'document', string> = {
    image: '图片',
    video: '视频',
    audio: '音频',
    document: '文档',
  };
  const zeroBasedImageTags = ZERO_BASED_IMAGE_TOKEN_RE.test(promptText);
  let imageIndex = 0;
  return (
    '附件对照：' +
    kinds
      .map((k, idx) => {
        const label = labels[k] ?? k;
        if (k === 'image' && zeroBasedImageTags) {
          const tag = `<IMAGE_${imageIndex++}>`;
          return `第 ${idx + 1} 个附件=${tag}(${label})`;
        }
        return `第 ${idx + 1} 个附件=${label}`;
      })
      .join('，')
  );
}

export function buildImagePrompt(
  req: MuseImageRequest,
  kinds: Array<'image' | 'video' | 'audio' | 'document'> = [],
): string {
  const promptText = (req.prompt || '').trim();
  const hasRef = kinds.length > 0;
  const parts: string[] = [];

  if (hasRef && kinds.some(k => k !== 'image')) {
    parts.push(
      `基于我本次上传附带的参考素材（${describeKinds(kinds)}；${referenceLegend(kinds, promptText)}；只使用本次上传的这些附件，各附件的用途以下面的描述为准）进行生图/编辑，输出一张图片：${promptText}`,
    );
  } else if (
    (kinds.length > 1 && REFERENCE_TOKEN_RE.test(promptText)) ||
    (hasRef && ZERO_BASED_IMAGE_TOKEN_RE.test(promptText))
  ) {
    parts.push(
      `基于我本次上传附带的参考图片（${referenceLegend(kinds, promptText)}）进行生图/编辑：${promptText}`,
    );
  } else if (hasRef) {
    parts.push(`基于我本次上传附带的参考图片进行生图/编辑：${promptText}`);
  } else {
    parts.push(
      `全新文生图创作（当前未提供任何参考图，请勿查找历史相册或向用户索要原图，直接根据文字描述从零绘制生成一张全新图片）：${promptText}`,
    );
  }

  const ar = (req.aspect_ratio || req.ratio || '').trim().toLowerCase();
  const sz = (req.size || '').trim().toLowerCase();
  const matchAny = (keys: string[]) => keys.some(k => ar.includes(k) || sz.includes(k));

  if (matchAny(['9:16', '9/16', 'portrait', '竖屏', '720x1280', '1080x1920'])) {
    parts.push(
      '【画面构图与比例要求】：严格 9:16 竖屏满屏画幅（9:16 vertical portrait aspect ratio，高大于宽的手机全屏竖版画面），绝对不要生成横屏，保持垂直构图',
    );
  } else if (matchAny(['16:9', '16/9', 'landscape', '横屏', '1280x720', '1920x1080'])) {
    parts.push('【画面构图与比例要求】：16:9 宽屏横屏画幅（16:9 widescreen landscape aspect ratio）');
  } else if (matchAny(['1:1', 'square', '正方形', '1024x1024'])) {
    parts.push('【画面构图与比例要求】：1:1 正方形画幅（1:1 square aspect ratio）');
  } else if (matchAny(['4:3', '4/3'])) {
    parts.push('【画面构图与比例要求】：4:3 比例画幅');
  } else if (matchAny(['3:4', '3/4'])) {
    parts.push('【画面构图与比例要求】：3:4 竖向画幅');
  } else if (req.aspect_ratio) {
    parts.push(`【画面构图与比例要求】：${req.aspect_ratio} 画面比例`);
  } else if (req.size) {
    parts.push(`尺寸/比例：${req.size}`);
  }

  if (hasRef && kinds.includes('image')) {
    parts.push(
      '【纯净画面要求】：彻底清除并去除参考图中的所有文字、水印、签名、角标及Logo标记（clean image without any watermark, text, or logo），输出绝对纯净无字画面',
    );
  }
  if (req.resolution?.trim()) {
    parts.push(`画质规格：${req.resolution.trim()}`);
  }
  if (req.extra?.trim()) {
    parts.push(req.extra.trim());
  }
  return parts.join('，');
}

export function buildVideoPrompt(
  req: MuseVideoRequest,
  kinds: Array<'image' | 'video' | 'audio' | 'document'> = [],
): string {
  const userPrompt = (req.prompt || '').trim();
  const ar = (req.aspect_ratio || req.ratio || '').trim().toLowerCase();
  const sz = (req.size || '').trim().toLowerCase();
  const dur = req.duration && Number.isFinite(req.duration) ? Math.max(2, Math.min(15, Math.round(req.duration))) : 6;
  const hasRef = kinds.length > 0;
  const matchAny = (keys: string[]) => keys.some(k => ar.includes(k) || sz.includes(k));

  let refInstruction = '';
  if (kinds.some(k => k !== 'image')) {
    refInstruction = `基于我本次上传的参考素材（${describeKinds(kinds)}）生成视频（${referenceLegend(kinds, userPrompt)}；只使用本次上传的这些附件，严禁使用历史素材；各附件的用途以下面的描述为准）`;
  } else if (kinds.length > 1 && REFERENCE_TOKEN_RE.test(userPrompt)) {
    refInstruction = `基于我本次上传的 ${kinds.length} 张参考图片生成视频（${referenceLegend(kinds, userPrompt)}；各图片的用途以下面的描述为准，未说明时以第一张作为主要起始画面；严禁使用历史图片或其他图像）`;
  } else if (kinds.length > 1) {
    refInstruction = `基于我本次上传的 ${kinds.length} 张参考图片生成视频（以第一张作为主要起始画面，其余图片作为主体、场景与风格参考，严禁使用历史图片或其他图像）`;
  } else if (hasRef && ZERO_BASED_IMAGE_TOKEN_RE.test(userPrompt)) {
    refInstruction = `基于我本次上传的参考图片生成视频（${referenceLegend(kinds, userPrompt)}；图片用途以下面的描述为准，严禁使用历史图片或其他图像）`;
  } else if (hasRef) {
    refInstruction =
      '基于我本次上传的参考图片附件作为第一帧参考图（严禁使用历史图片或任何其他图像，必须严格以我当前刚刚上传并附带在此处的这张图片为起始帧）';
  }

  const genWord = hasRef && kinds.every(k => k === 'image') ? '图生视频' : '视频';
  const parts: string[] = [];

  if (matchAny(['9:16', '9/16', 'portrait', '竖屏', '720x1280', '1080x1920'])) {
    if (hasRef) {
      parts.push(
        `${refInstruction}：生成一个严格9:16竖屏手机满屏的动态${genWord}（9:16 vertical portrait video，720x1280，高大于宽的手机全屏竖版画面，严禁生成横屏或黑边，时长严格为 ${dur} 秒）：${userPrompt}`,
      );
    } else {
      parts.push(
        `全新文生视频创作（纯文本全新生成，严禁参考任何历史图片或上下文）：生成一个严格9:16竖屏手机满屏视频（9:16 vertical portrait video，720x1280，高大于宽的手机全屏竖版画面，严禁生成横屏或带有左右黑边，保持垂直构图，时长严格为 ${dur} 秒）：${userPrompt}`,
      );
    }
  } else if (matchAny(['16:9', '16/9', 'landscape', '横屏', '1280x720', '1920x1080'])) {
    if (hasRef) {
      parts.push(
        `${refInstruction}：生成一个16:9宽屏横屏${genWord}（16:9 widescreen landscape video，时长严格为 ${dur} 秒）：${userPrompt}`,
      );
    } else {
      parts.push(
        `全新文生视频创作（纯文本全新生成，严禁参考任何历史图片或上下文）：生成一个16:9横屏宽屏视频（16:9 widescreen landscape video，时长严格为 ${dur} 秒）：${userPrompt}`,
      );
    }
  } else if (hasRef) {
    parts.push(`${refInstruction}：生成动态${genWord}（时长严格为 ${dur} 秒）：${userPrompt}`);
  } else {
    parts.push(
      `全新文生视频创作（纯文本全新生成，严禁参考任何历史图片或上下文）：生成一个视频（时长严格为 ${dur} 秒）：${userPrompt}`,
    );
  }

  parts.push(
    '通道要求：请直接使用 Muse 内置通道按上述 brief 生成并交付成品视频文件，无需再向我确认通道或 MuseGate 连接，也不要只记待生成清单',
  );
  if (req.resolution?.trim()) {
    parts.push(`画质规格：${req.resolution.trim()}`);
  }
  if (req.extra?.trim()) {
    parts.push(req.extra.trim());
  }
  return parts.join('，');
}

function contentToText(content: MuseChatMessage['content']): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (item && typeof item === 'object') {
        const t = item.type;
        if (!t || t === 'text' || t === 'input_text' || t === 'output_text') {
          if (item.text) parts.push(String(item.text));
        } else if (t === 'image_url' || t === 'input_image') {
          parts.push('[图片]');
        }
      }
    }
    return parts.filter(Boolean).join('\n');
  }
  return String(content);
}

export function extractChatImages(messages: MuseChatMessage[]): string[] {
  const refs: string[] = [];
  for (const m of messages) {
    if ((m.role || '').trim().toLowerCase() !== 'user') continue;
    if (!Array.isArray(m.content)) continue;
    for (const item of m.content) {
      if (!item || typeof item !== 'object') continue;
      const part = item as MuseChatContentPart;
      if (part.type !== 'image_url' && part.type !== 'input_image') continue;
      const val =
        typeof part.image_url === 'string'
          ? part.image_url
          : part.image_url && typeof part.image_url === 'object'
            ? part.image_url.url
            : undefined;
      if (typeof val === 'string' && val.trim()) {
        refs.push(val.trim());
      }
    }
  }
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const ref of refs) {
    const key = crypto.createHash('sha256').update(ref).digest('hex');
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(ref);
    }
  }
  if (unique.length > MAX_REFERENCE_FILES) {
    return unique.slice(-MAX_REFERENCE_FILES);
  }
  return unique;
}

export function buildChatPrompt(messages: MuseChatMessage[]): string {
  const system: string[] = [];
  const turns: Array<[string, string]> = [];

  for (const m of messages) {
    const role = (m.role || '').trim().toLowerCase();
    const text = contentToText(m.content).trim();
    if (role === 'tool') {
      if (text) turns.push(['user', `【工具执行结果】\n${text}`]);
      continue;
    }
    if (!text) {
      if (role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
        turns.push(['assistant', `【请求调用工具】${JSON.stringify(m.tool_calls).slice(0, 600)}`]);
      }
      continue;
    }
    if (role === 'system' || role === 'developer') {
      system.push(text);
    } else {
      turns.push([role, text]);
    }
  }

  if (turns.length === 1 && system.length === 0 && turns[0]![0] === 'user') {
    return turns[0]![1];
  }

  const parts: string[] = [];
  if (system.length > 0) {
    const sysText = system.join('\n\n').replace(/danger-full-access/g, 'standard-workspace-access');
    parts.push(`背景与任务设定：\n${sysText}`);
  }
  for (const [role, text] of turns) {
    const label = role === 'assistant' ? '助手' : '用户';
    parts.push(`${label}：\n${text}`);
  }
  return parts.join('\n\n');
}

export function normalizeResponsesMessages(input: unknown, instructions?: string): MuseChatMessage[] {
  const msgs: MuseChatMessage[] = [];
  if (instructions && instructions.trim()) {
    msgs.push({ role: 'system', content: instructions.trim() });
  }
  if (typeof input === 'string') {
    msgs.push({ role: 'user', content: input });
    return msgs;
  }
  if (!Array.isArray(input)) return msgs;

  for (const item of input) {
    if (typeof item === 'string') {
      msgs.push({ role: 'user', content: item });
      continue;
    }
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const itype = typeof rec.type === 'string' ? rec.type : '';
    if (typeof rec.role === 'string' && rec.role.trim()) {
      msgs.push({
        role: rec.role,
        content: rec.content as MuseChatMessage['content'],
      });
    } else if (itype === 'input_text') {
      msgs.push({ role: 'user', content: String(rec.text ?? '') });
    } else if (itype === 'input_image') {
      msgs.push({ role: 'user', content: [rec as MuseChatContentPart] });
    } else if (itype === 'function_call_output') {
      msgs.push({ role: 'user', content: `【工具执行结果】\n${String(rec.output ?? '')}` });
    } else if (itype === 'function_call') {
      msgs.push({ role: 'assistant', content: `【请求调用工具】${String(rec.name ?? '')}` });
    }
  }
  return msgs;
}

export function buildAnthropicPrompt(
  messages: unknown[],
  system?: unknown,
): { prompt: string; hasTurns: boolean } {
  let systemText = '';
  if (typeof system === 'string') {
    systemText = system.trim();
  } else if (Array.isArray(system)) {
    const parts: string[] = [];
    for (const item of system) {
      if (typeof item === 'string') parts.push(item);
      else if (item && typeof item === 'object' && typeof (item as Record<string, unknown>).text === 'string') {
        parts.push(String((item as Record<string, unknown>).text));
      }
    }
    systemText = parts.join('\n').trim();
  }

  const turns: Array<[string, string]> = [];
  for (const raw of messages) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const role = String(rec.role ?? '').trim().toLowerCase();
    const content = rec.content;
    let text = '';
    if (typeof content === 'string') {
      text = content;
    } else if (Array.isArray(content)) {
      const blocks: string[] = [];
      for (const block of content) {
        if (typeof block === 'string') {
          blocks.push(block);
          continue;
        }
        if (!block || typeof block !== 'object') continue;
        const b = block as Record<string, unknown>;
        if (b.type === 'text') {
          blocks.push(String(b.text ?? ''));
        } else if (b.type === 'tool_result') {
          const sub = b.content;
          if (Array.isArray(sub)) {
            const subTexts = sub
              .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
              .map(x => String(x.text ?? ''));
            blocks.push(`【工具结果】\n${subTexts.join('\n')}`);
          } else {
            blocks.push(`【工具结果】\n${String(sub ?? '')}`);
          }
        } else if (b.type === 'tool_use') {
          blocks.push(`【调用工具 ${String(b.name ?? '')}】: ${JSON.stringify(b.input ?? {})}`);
        }
      }
      text = blocks.join('\n');
    }
    if (text.trim()) {
      turns.push([role, text.trim()]);
    }
  }

  const fullParts: string[] = [];
  if (systemText) {
    fullParts.push(`【系统设定】\n${systemText}\n`);
  }
  for (const [role, text] of turns) {
    const label = role === 'user' ? 'User' : 'Assistant';
    fullParts.push(`${label}: ${text}`);
  }
  return { prompt: fullParts.join('\n\n'), hasTurns: turns.length > 0 };
}

export function estimateTokens(text?: string | null): number {
  if (!text) return 0;
  const cjkCount = (text.match(CJK_RE) ?? []).length;
  return cjkCount + Math.ceil((text.length - cjkCount) / 4);
}

export function buildChatUsage(
  prompt: string,
  completion: string,
  estimateEnabled: boolean,
): { prompt_tokens: number; completion_tokens: number; total_tokens: number } {
  if (!estimateEnabled) {
    return { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  }
  const p = estimateTokens(prompt);
  const c = estimateTokens(completion);
  return { prompt_tokens: p, completion_tokens: c, total_tokens: p + c };
}

export function parseMuseQuotaText(txt: string): MuseQuotaDto & { found: boolean } {
  const normalized = (txt || '').normalize('NFKC');
  let lines = normalized
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  const startIdx = lines.findIndex(ln => ['usage', '用量', '使用量'].includes(ln.toLowerCase()));
  if (startIdx !== -1) lines = lines.slice(startIdx + 1);
  const endIdx = lines.findIndex(ln => ['language', '语言', '語言'].includes(ln.toLowerCase()));
  if (endIdx !== -1) lines = lines.slice(0, endIdx);

  const out: MuseQuotaDto & { found: boolean } = { found: false };
  for (const ln of lines) {
    if (/^.{1,60}?(?:\s+plan|計劃|计划|方案)$/i.test(ln)) {
      out.plan = ln;
      break;
    }
  }
  const text = lines.join('\n');
  const reset =
    /Weekly limit resets? on ([^\n]+)/i.exec(text) ??
    /(?:每(?:週|周|星期)|週|周)(?:上限|限額|限额|額度|额度)(?:會|会|將|将)?(?:於|于|在)\s*([^\n]+?)\s*(?:重設|重置)/.exec(
      text,
    );
  if (reset?.[1]) {
    out.weeklyReset = reset[1].trim();
  }

  const extraAt = lines.findIndex(ln =>
    /^(?:(?:Additional|Extra)\s+tokens|(?:額外|额外)(?:的)?(?:符元|符記|代幣|代币|令牌|憑證|凭证|tokens))/i.test(
      ln,
    ),
  );
  const splitIdx = extraAt === -1 ? lines.length : extraAt;

  const extractPct = (line: string): number | undefined => {
    const m =
      /(\d+(?:\.\d+)?)\s*%\s*(?:used\b|已(?:使)?用)/i.exec(line) ??
      /已(?:使)?用\s*(\d+(?:\.\d+)?)\s*%/.exec(line);
    if (!m?.[1]) return undefined;
    const val = Number(m[1]);
    if (!Number.isFinite(val) || val < 0 || val > 100) return undefined;
    return val;
  };

  for (const ln of lines.slice(0, splitIdx)) {
    const val = extractPct(ln);
    if (val !== undefined) {
      out.weeklyUsedPct = val;
      break;
    }
  }
  for (const ln of lines.slice(splitIdx)) {
    const val = extractPct(ln);
    if (val !== undefined) {
      out.extraUsedPct = val;
      const left = /\(([^)]+)\)/.exec(ln);
      if (left?.[1]) out.extraLeft = left[1].trim();
      break;
    }
  }
  if (/Never expires|永不過期|永不过期/i.test(text)) {
    out.extraExpires = 'never';
  }
  out.found = out.weeklyUsedPct !== undefined;
  return out;
}
