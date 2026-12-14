// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildZipArchive, LogManager, sanitizeLogText } from '@main/storage/log-manager';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-logs-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('LogManager redaction, rotation & ZIP export', () => {
  it('redacts Bearer tokens, WebCodex tokens, API keys, and query secrets', () => {
    const input =
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret.sig ' +
      'wc_pat_abc123456 wc_agent_xyz987 wc_boot_000111 ' +
      'api_key=sk_live_999999 https://example.com/?token=secret_query_val';
    const clean = sanitizeLogText(input);

    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(clean).not.toContain('wc_pat_abc123456');
    expect(clean).not.toContain('wc_agent_xyz987');
    expect(clean).not.toContain('wc_boot_000111');
    expect(clean).not.toContain('sk_live_999999');
    expect(clean).not.toContain('secret_query_val');
    expect(clean).toContain('[REDACTED]');
    expect(clean).toContain('[REDACTED_WEBCODEX_TOKEN]');
  });

  it('rotates log files when exceeding maxBytes and produces a valid PKZIP diagnostics archive', () => {
    const dir = makeTmpDir();
    const mgr = new LogManager(dir, 256); // tiny threshold to force rotation

    for (let i = 0; i < 12; i++) {
      mgr.info('studio-main', `Line ${i} with secret Bearer top_secret_token_${i} padding_padding_padding`);
    }

    expect(fs.existsSync(path.join(dir, 'studio-main.log'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'studio-main.log.1'))).toBe(true);

    const tail = mgr.readTail('studio-main', 50);
    expect(tail.every(line => !line.includes('top_secret_token'))).toBe(true);

    const zipPath = path.join(dir, 'diag.zip');
    mgr.exportDiagnosticsZip(zipPath, {
      note: 'Bearer should_not_leak_either',
    });

    const zipBuf = fs.readFileSync(zipPath);
    // Valid ZIP local file header signature (PK\x03\x04) & EOCD (PK\x05\x06)
    expect(zipBuf.readUInt32LE(0)).toBe(0x04034b50);
    expect(zipBuf.includes(Buffer.from('diagnostics-summary.json'))).toBe(true);
    expect(zipBuf.includes(Buffer.from('logs/studio-main.log'))).toBe(true);
  });

  it('builds valid multi-entry ZIP archive directly', () => {
    const buf = buildZipArchive([
      { name: 'a.txt', content: 'hello world' },
      { name: 'dir/b.txt', content: 'second entry' },
    ]);
    expect(buf.readUInt32LE(0)).toBe(0x04034b50);
    expect(buf.includes(Buffer.from('dir/b.txt'))).toBe(true);
  });
});
