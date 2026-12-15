// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it } from 'vitest';
import { harvestSetCookieHeaders, renewSessionHttp } from '@main/muse-gateway/session-keepalive';
import { MuseAuthError, MuseSessionUnavailableError, ONE_TAP_COOKIE } from '@main/muse-gateway/types';

function makeMockResponse(status: number, body: unknown, setCookies: string[] = []): Response {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const sc of setCookies) {
    headers.append('set-cookie', sc);
  }
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

describe('muse-gateway dual-layer session keepalive', () => {
  it('harvests Set-Cookie headers in order and preserves real expiry', () => {
    const headers = new Headers();
    headers.append('set-cookie', 'hatch_vml=; Max-Age=0; Path=/');
    headers.append('set-cookie', 'hatch_vml=fresh_vml; Max-Age=172800; Path=/; Secure');
    headers.append('set-cookie', `${ONE_TAP_COOKIE}=fresh_ot; Max-Age=7776000; Path=/; Secure`);

    const cookies: Record<string, string> = { hatch_vml: 'old_vml' };
    const exp: Record<string, number> = {};
    const rotated = harvestSetCookieHeaders(headers, cookies, exp, false, 1_800_000_000);

    expect(rotated).toBe(true);
    expect(cookies.hatch_vml).toBe('fresh_vml');
    expect(cookies[ONE_TAP_COOKIE]).toBe('fresh_ot');
    expect(exp.hatch_vml).toBe(1_800_000_000 + 172800);
    expect(exp[ONE_TAP_COOKIE]).toBe(1_800_000_000 + 7776000);
  });

  it('renews 48h hatch_vml and wakes VM via /api/session + /api/hatch/vm/wake', async () => {
    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calls.push(`${init?.method || 'GET'} ${url}`);
      if (url.endsWith('/api/session') && calls.length === 1) {
        return makeMockResponse(
          200,
          { status: 'assigned', vm_id: 'vm-1', vm_state: 'STOPPED' },
          ['hatch_vml=vml_new; Max-Age=172800; Path=/'],
        );
      }
      if (url.endsWith('/api/hatch/vm/wake')) {
        return makeMockResponse(200, { ok: true });
      }
      if (url.endsWith('/api/session')) {
        return makeMockResponse(200, { status: 'assigned', vm_id: 'vm-1', vm_state: 'RUNNING' });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await renewSessionHttp(
      { hatch_sess: 'sess_ok', hatch_vml: 'vml_old' },
      { hatch_sess: Math.floor(Date.now() / 1000) + 25 * 86400 },
      { fetchImpl: mockFetch },
    );

    expect(res.ok).toBe(true);
    expect(res.wakeOk).toBe(true);
    expect(res.vmState).toBe('RUNNING');
    expect(res.cookies.hatch_vml).toBe('vml_new');
    expect(calls).toHaveLength(3);
  });

  it('self-heals HTTP 401 via native One-Tap renewal flow', async () => {
    let sessionCalls = 0;
    const mockFetch: typeof fetch = async input => {
      const url = String(input);
      if (url.endsWith('/api/session')) {
        sessionCalls += 1;
        if (sessionCalls === 1) {
          return makeMockResponse(401, { error: 'expired' });
        }
        return makeMockResponse(
          200,
          { status: 'assigned', vm_id: 'vm-2', vm_state: 'RUNNING' },
          ['hatch_vml=vml_after_ot; Max-Age=172800; Path=/'],
        );
      }
      if (url.endsWith('/api/auth/native/restart')) {
        return makeMockResponse(200, {
          csrf_token: 'csrf_123',
          saved_accounts: [{ saved_account_id: 'sa_1', display_label: 'user@example.com', one_tap_available: true }],
        });
      }
      if (url.endsWith('/api/auth/native/one-tap-login')) {
        return makeMockResponse(200, { ok: true }, [
          'hatch_sess=sess_renewed_30d; Max-Age=2592000; Path=/',
          `${ONE_TAP_COOKIE}=ot_renewed_90d; Max-Age=7776000; Path=/`,
        ]);
      }
      if (url.endsWith('/api/hatch/vm/wake')) {
        return makeMockResponse(200, { ok: true });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const res = await renewSessionHttp(
      { hatch_sess: 'stale_sess', [ONE_TAP_COOKIE]: 'valid_ot' },
      { hatch_sess: Math.floor(Date.now() / 1000) + 25 * 86400 },
      { fetchImpl: mockFetch, wakeVm: false },
    );

    expect(res.ok).toBe(true);
    expect(res.oneTapRenewed).toBe(true);
    expect(res.cookies.hatch_sess).toBe('sess_renewed_30d');
    expect(res.cookies[ONE_TAP_COOKIE]).toBe('ot_renewed_90d');
    expect(res.cookies.hatch_vml).toBe('vml_after_ot');
  });

  it('throws MuseSessionUnavailableError with rotated cookies when workspace is unassigned', async () => {
    const mockFetch: typeof fetch = async () =>
      makeMockResponse(
        200,
        { status: 'unassigned' },
        ['hatch_sess=rotated_sess; Max-Age=2592000; Path=/'],
      );

    await expect(
      renewSessionHttp({ hatch_sess: 'old_sess' }, {}, { fetchImpl: mockFetch, allowOneTap: false }),
    ).rejects.toSatisfy(err => {
      return err instanceof MuseSessionUnavailableError && err.rotated && err.cookies.hatch_sess === 'rotated_sess';
    });
  });

  it('throws MuseAuthError on HTTP 401 without One-Tap token', async () => {
    const mockFetch: typeof fetch = async () => makeMockResponse(401, { error: 'unauthorized' });

    await expect(
      renewSessionHttp({ hatch_sess: 'dead' }, {}, { fetchImpl: mockFetch }),
    ).rejects.toBeInstanceOf(MuseAuthError);
  });
});
