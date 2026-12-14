// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { describe, expect, it, vi } from 'vitest';
import { extractAsyncJobInfo, JobTracker } from '@main/runtime/job-tracker';

describe('JobTracker zero-idle-CPU polling & manual stop', () => {
  it('extracts job_id from both structured JSON and text payloads', () => {
    expect(
      extractAsyncJobInfo({
        content: [{ type: 'text', text: JSON.stringify({ job_id: 'job_42', status: 'running', stdout: 'building...' }) }],
      }),
    ).toEqual({
      jobId: 'job_42',
      status: 'running',
      stdoutTail: 'building...',
      stderrTail: undefined,
    });

    expect(extractAsyncJobInfo('Async command handed off: job_id=job_99 still running')).toMatchObject({
      jobId: 'job_99',
      status: 'running',
    });
  });

  it('starts polling only when an async job is active and clears timer immediately once finished or stopped', async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const tracker = new JobTracker({
      executor: {
        callBuiltinTool: vi.fn(async (name: string, args: Record<string, unknown>) => {
          calls.push({ name, args });
          if (name === 'observe_jobs') {
            return {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    jobs: [{ job_id: 'job_abc', status: 'completed', exit_code: 0, stdout: 'done' }],
                  }),
                },
              ],
            };
          }
          return { ok: true };
        }),
      },
    });

    expect(tracker.hasPollTimer()).toBe(false);
    expect(tracker.getActiveJobCount()).toBe(0);

    // Observe an async run_shell response -> timer turns on
    tracker.observeToolExecution(
      'run_shell',
      { project: 'demo', command: 'npm test' },
      { content: [{ type: 'text', text: JSON.stringify({ job_id: 'job_abc', status: 'running' }) }] },
    );

    expect(tracker.getActiveJobCount()).toBe(1);
    expect(tracker.hasPollTimer()).toBe(true);

    // Refresh completes the job -> timer turns off (0% idle CPU)
    await tracker.refreshNow();
    expect(tracker.getActiveJobCount()).toBe(0);
    expect(tracker.hasPollTimer()).toBe(false);
    expect(tracker.getJobs()[0]!.status).toBe('completed');

    // Test manual stop_job on a second running job
    tracker.observeToolExecution(
      'run_shell',
      { project: 'demo', command: 'npm run dev' },
      { content: [{ type: 'text', text: JSON.stringify({ job_id: 'job_watch', status: 'running' }) }] },
    );
    expect(tracker.hasPollTimer()).toBe(true);

    const stopRes = await tracker.stopJob('job_watch');
    expect(stopRes.ok).toBe(true);
    expect(calls.some(c => c.name === 'stop_job' && c.args.job_id === 'job_watch')).toBe(true);
    expect(tracker.getActiveJobCount()).toBe(0);
    expect(tracker.hasPollTimer()).toBe(false);

    tracker.dispose();
  });
});
