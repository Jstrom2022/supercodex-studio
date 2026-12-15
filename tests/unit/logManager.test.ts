// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildZipArchive, LogManager, sanitizeLogText } from '@main/storage/log-manager';
import { createFilteredLogWriter, isNoisyWebCodexHeartbeatLog } from '@main/runtime/runtime-supervisor';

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

  it('redacts Muse API keys and session cookies', () => {
    const input =
      'x-api-key: my_secret_header_key sk-muse-abcdef123456 ' +
      'Cookie: hatch_sess=sess_secret_val; __Host-hatch_one_tap=onetap_secret_val; hatch_vml=vml_secret_val';
    const clean = sanitizeLogText(input);

    expect(clean).not.toContain('my_secret_header_key');
    expect(clean).not.toContain('sk-muse-abcdef123456');
    expect(clean).not.toContain('sess_secret_val');
    expect(clean).not.toContain('onetap_secret_val');
    expect(clean).not.toContain('vml_secret_val');
    expect(clean).toContain('[REDACTED_MUSE_KEY]');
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

  it('filters noisy WebCodex ping/pong telemetry INFO lines across chunks while keeping warnings and real events', () => {
    const pingLine =
      '2026-12-15T16:07:19.103Z  INFO webcodex_runner::webcodex_runner::transport::metrics: runtime_metric metric="runner_stream_outgoing_envelopes_total" value=1 transport="websocket" envelope_kind="ping" outcome="success"';
    const pongLine =
      '2026-12-15T16:03:19.102Z  INFO webcodex::runner_http::telemetry: runtime_metric metric="server_stream_outgoing_envelopes_total" value=1 transport="websocket" envelope_kind="pong" outcome="success"';
    const esc = String.fromCharCode(0x1b);
    const ansiPongLine =
      `${esc}[2m2026-12-15T16:39:54.172605Z${esc}[0m ${esc}[32m INFO${esc}[0m ${esc}[2mwebcodex::runner_http::telemetry${esc}[0m${esc}[2m:${esc}[0m runtime_metric ${esc}[3mmetric${esc}[0m${esc}[2m=${esc}[0m"server_stream_outgoing_envelopes_total" ${esc}[3menvelope_kind${esc}[0m${esc}[2m=${esc}[0m"pong"`;
    const taskMetricLine =
      '2026-12-15T16:03:19.102Z  INFO webcodex::runner_http::telemetry: runtime_metric metric="server_stream_incoming_envelopes_total" value=1 transport="websocket" envelope_kind="request"';
    const warnPingLine =
      '2026-12-15T16:03:19.102Z  WARN webcodex::runner_http::telemetry: runtime_metric metric="timeout" envelope_kind="ping"';
    const startupLine = '2026-12-15T16:00:00.000Z  INFO webcodex::server: listening on 127.0.0.1:58240';

    expect(isNoisyWebCodexHeartbeatLog(pingLine)).toBe(true);
    expect(isNoisyWebCodexHeartbeatLog(pongLine)).toBe(true);
    expect(isNoisyWebCodexHeartbeatLog(ansiPongLine)).toBe(true);
    expect(isNoisyWebCodexHeartbeatLog(taskMetricLine)).toBe(false);
    expect(isNoisyWebCodexHeartbeatLog(warnPingLine)).toBe(false);
    expect(isNoisyWebCodexHeartbeatLog(startupLine)).toBe(false);

    const emitted: string[] = [];
    const writer = createFilteredLogWriter(line => emitted.push(line));
    // Split ping line across two chunks to test line buffering
    writer.push(`${startupLine}\n${pingLine.slice(0, 60)}`);
    writer.push(`${pingLine.slice(60)}\n${pongLine}\r\n${ansiPongLine}\n${taskMetricLine}\n${warnPingLine}`);
    writer.flush();

    expect(emitted).toEqual([startupLine, taskMetricLine, warnPingLine]);
  });
});
