// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export type LogStreamName = 'studio-main' | 'webcodex-server' | 'webcodex-runner' | 'mcp-upstreams';

const LOG_STREAMS: LogStreamName[] = [
  'studio-main',
  'webcodex-server',
  'webcodex-runner',
  'mcp-upstreams',
];

const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5MB per file
const MAX_ROTATIONS = 2;
const RING_BUFFER_LIMIT = 400;

/**
 * Scrubs bearer tokens, WebCodex bootstrap/PAT/agent/pairing tokens, API keys,
 * and authorization headers before logs hit disk or leave via diagnostic export.
 */
export function sanitizeLogText(input: string): string {
  return input
    .replace(/\bwc_(?:boot|pat|agent|pair)_[A-Za-z0-9._-]+/gi, '[REDACTED_WEBCODEX_TOKEN]')
    .replace(/\bsk-muse-[A-Za-z0-9._-]+/gi, '[REDACTED_MUSE_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:Authorization|x-api-key)\s*[:=]\s*)(?:(?:Bearer|Basic|Token)\s+)?([^\s"',;\r\n]+)/gi, '$1[REDACTED]')
    .replace(/((?:__Host-hatch_one_tap|hatch_sess|hatch_vml|hatch_gw|hatch_native_auth_device)\s*=\s*)([^\s"',;\r\n]+)/gi, '$1[REDACTED]')
    .replace(/(["']?(?:WEBCODEX_TOKEN|MUSE2API_KEY|access_token|refresh_token|api_key|apiKey|password|secret|token)["']?\s*[:=]\s*["']?)([^\s"',}\r\n]+)/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|key|secret|auth|code)=)([^&\s]+)/gi, '$1[REDACTED]');
}

/**
 * Pure-Node standards-compliant ZIP builder (Deflate + CRC32) with zero external zip binaries.
 */
function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function buildZipArchive(entries: Array<{ name: string; content: Buffer | string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
    const compressed = zlib.deflateRawSync(rawBuf);
    const checksum = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(8, 8); // compression method: deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central dir signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuffer, eocd]);
}

export class LogManager {
  private readonly logsDir: string;
  private readonly maxBytes: number;
  private readonly ringBuffers = new Map<LogStreamName, string[]>();

  constructor(logsDir: string, maxBytes = MAX_FILE_BYTES) {
    this.logsDir = logsDir;
    this.maxBytes = maxBytes;
    fs.mkdirSync(this.logsDir, { recursive: true, mode: 0o700 });
    for (const stream of LOG_STREAMS) {
      this.ringBuffers.set(stream, []);
    }
  }

  getLogFilePath(stream: LogStreamName): string {
    return path.join(this.logsDir, `${stream}.log`);
  }

  append(stream: LogStreamName, rawLine: string, level?: 'INFO' | 'WARN' | 'ERROR' | 'DEBUG'): void {
    const timestamp = new Date().toISOString();
    const lines = rawLine.replace(/\r\n/g, '\n').split('\n');
    const filePath = this.getLogFilePath(stream);
    this.rotateIfNeeded(filePath);

    const formattedLines: string[] = [];
    const buf = this.ringBuffers.get(stream) ?? [];

    for (const line of lines) {
      if (!line.trim()) continue;
      const sanitized = sanitizeLogText(line);
      const entry = level ? `[${timestamp}] [${level}] ${sanitized}` : `[${timestamp}] ${sanitized}`;
      formattedLines.push(entry);
      buf.push(entry);
      if (buf.length > RING_BUFFER_LIMIT) {
        buf.shift();
      }
    }

    if (formattedLines.length === 0) return;
    this.ringBuffers.set(stream, buf);

    try {
      fs.appendFileSync(filePath, formattedLines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Do not crash host if disk write temporarily fails
    }
  }

  info(stream: LogStreamName, message: string): void {
    this.append(stream, message, 'INFO');
  }

  warn(stream: LogStreamName, message: string): void {
    this.append(stream, message, 'WARN');
  }

  error(stream: LogStreamName, message: string): void {
    this.append(stream, message, 'ERROR');
  }

  readTail(stream: LogStreamName, maxLines = 200): string[] {
    const ring = this.ringBuffers.get(stream) ?? [];
    if (ring.length > 0) {
      return ring.slice(-maxLines);
    }
    const filePath = this.getLogFilePath(stream);
    if (!fs.existsSync(filePath)) return [];
    try {
      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content.split(/\r?\n/).filter(Boolean);
      return lines.slice(-maxLines).map(sanitizeLogText);
    } catch {
      return [];
    }
  }

  private rotateIfNeeded(filePath: string): void {
    try {
      if (!fs.existsSync(filePath)) return;
      const stat = fs.statSync(filePath);
      if (stat.size < this.maxBytes) return;

      for (let i = MAX_ROTATIONS; i >= 1; i--) {
        const src = i === 1 ? filePath : `${filePath}.${i - 1}`;
        const dst = `${filePath}.${i}`;
        if (fs.existsSync(src)) {
          if (i === MAX_ROTATIONS && fs.existsSync(dst)) {
            fs.unlinkSync(dst);
          }
          fs.renameSync(src, dst);
        }
      }
    } catch {
      // Ignore rotation error
    }
  }

  exportDiagnosticsZip(
    targetZipPath: string,
    extraMetadata: Record<string, unknown> = {},
  ): string {
    const entries: Array<{ name: string; content: string }> = [];

    const metaJson = sanitizeLogText(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
          ...extraMetadata,
        },
        null,
        2,
      ),
    );
    entries.push({ name: 'diagnostics-summary.json', content: metaJson });

    for (const stream of LOG_STREAMS) {
      const filePath = this.getLogFilePath(stream);
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        entries.push({ name: `logs/${stream}.log`, content: sanitizeLogText(raw) });
      } else {
        const tail = this.readTail(stream, 400);
        if (tail.length > 0) {
          entries.push({ name: `logs/${stream}.log`, content: tail.join('\n') + '\n' });
        }
      }
    }

    const zipBuffer = buildZipArchive(entries);
    fs.mkdirSync(path.dirname(targetZipPath), { recursive: true });
    fs.writeFileSync(targetZipPath, zipBuffer);
    return targetZipPath;
  }
}
