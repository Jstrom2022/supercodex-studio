// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { TrackedJobDto } from '@shared';
import type { LogManager } from '../storage/log-manager';

const POLL_INTERVAL_MS = 3_000;
const HIGH_LOAD_THRESHOLD_MS = 5 * 60 * 1000; // 5 minutes
const MAX_HISTORY_JOBS = 40;

export interface JobTrackerExecutor {
  callBuiltinTool(name: string, args: Record<string, unknown>): Promise<unknown>;
}

export function extractTextFromMcpResult(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    const obj = result as { content?: Array<{ type?: string; text?: string }>; text?: string };
    if (Array.isArray(obj.content)) {
      return obj.content
        .map(item => (typeof item?.text === 'string' ? item.text : JSON.stringify(item)))
        .join('\n');
    }
    if (typeof obj.text === 'string') return obj.text;
    try {
      return JSON.stringify(result);
    } catch {
      return String(result);
    }
  }
  return String(result ?? '');
}

/**
 * Extracts an asynchronous WebCodex `job_id` from a `run_shell` / `run_process` result payload
 * (supports both structured JSON responses and text responses containing `job_id`).
 */
export function extractAsyncJobInfo(result: unknown): {
  jobId: string;
  status?: TrackedJobDto['status'];
  stdoutTail?: string;
  stderrTail?: string;
} | null {
  const text = extractTextFromMcpResult(result);
  if (!text) return null;

  // Try structured JSON first
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const rawId = parsed.job_id ?? parsed.jobId;
    if (typeof rawId === 'string' && rawId.trim()) {
      const status = normalizeJobStatus(parsed.status ?? parsed.state);
      return {
        jobId: rawId.trim(),
        status,
        stdoutTail: typeof parsed.stdout === 'string' ? parsed.stdout.slice(-1500) : undefined,
        stderrTail: typeof parsed.stderr === 'string' ? parsed.stderr.slice(-1500) : undefined,
      };
    }
  } catch {
    // Not raw JSON — check inline JSON or text pattern
  }

  const jsonIdMatch = text.match(/["']?job_id["']?\s*[:=]\s*["']?([a-zA-Z0-9._-]{4,64})["']?/i);
  if (jsonIdMatch?.[1]) {
    return {
      jobId: jsonIdMatch[1],
      status: text.toLowerCase().includes('completed') ? 'completed' : 'running',
      stdoutTail: text.slice(-1500),
    };
  }
  return null;
}

export function normalizeJobStatus(raw: unknown): TrackedJobDto['status'] {
  const s = String(raw ?? '').toLowerCase();
  if (s.includes('run') || s.includes('pend') || s.includes('queue') || s.includes('start')) return 'running';
  if (s.includes('stop') || s.includes('cancel') || s.includes('kill') || s.includes('abort')) return 'stopped';
  if (s.includes('fail') || s.includes('err') || s.includes('timeout')) return 'failed';
  if (s.includes('complet') || s.includes('done') || s.includes('succ') || s.includes('exit')) return 'completed';
  return 'unknown';
}

/**
 * Tracks long-running asynchronous WebCodex jobs with zero idle polling:
 * - Passively captures `job_id` returned by `run_shell` / `run_process` / `observe_jobs`.
 * - Starts a 3s poll loop ONLY while at least one job is `running`; clears the timer the
 *   moment all jobs reach a terminal state (0% idle CPU).
 * - Flags any running job exceeding 5 minutes (`highLoadAlert: true`).
 * - Allows immediate user termination via WebCodex `stop_job`.
 */
export class JobTracker {
  private readonly executor: JobTrackerExecutor;
  private readonly logManager?: LogManager;
  private readonly onChange?: () => void;
  private readonly jobs = new Map<string, TrackedJobDto>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollingInFlight = false;

  constructor(opts: {
    executor: JobTrackerExecutor;
    logManager?: LogManager;
    onChange?: () => void;
  }) {
    this.executor = opts.executor;
    this.logManager = opts.logManager;
    this.onChange = opts.onChange;
  }

  observeToolExecution(toolName: string, args: Record<string, unknown>, result: unknown): void {
    const base = toolName.includes('__') ? toolName.split('__').pop() || toolName : toolName;
    if (base !== 'run_shell' && base !== 'run_process' && base !== 'observe_jobs' && base !== 'start_job') {
      return;
    }

    const extracted = extractAsyncJobInfo(result);
    if (!extracted) return;

    const now = Date.now();
    const existing = this.jobs.get(extracted.jobId);
    const status = extracted.status === 'unknown' ? 'running' : extracted.status ?? 'running';

    const record: TrackedJobDto = {
      jobId: extracted.jobId,
      project: typeof args.project === 'string' ? args.project : existing?.project,
      command:
        typeof args.command === 'string'
          ? args.command
          : Array.isArray(args.argv)
            ? args.argv.join(' ')
            : existing?.command,
      status,
      startedAt: existing?.startedAt ?? now,
      updatedAt: now,
      elapsedMs: existing ? now - existing.startedAt : 0,
      highLoadAlert: status === 'running' && existing ? now - existing.startedAt >= HIGH_LOAD_THRESHOLD_MS : false,
      stdoutTail: extracted.stdoutTail ?? existing?.stdoutTail ?? '',
      stderrTail: extracted.stderrTail ?? existing?.stderrTail ?? '',
      exitCode: existing?.exitCode ?? null,
    };

    this.jobs.set(record.jobId, record);
    this.trimHistory();
    this.reconcilePollTimer();
    this.onChange?.();
  }

  getJobs(): TrackedJobDto[] {
    const now = Date.now();
    return Array.from(this.jobs.values())
      .map(j => {
        const elapsedMs = j.status === 'running' ? now - j.startedAt : j.elapsedMs;
        return {
          ...j,
          elapsedMs,
          highLoadAlert: j.status === 'running' && elapsedMs >= HIGH_LOAD_THRESHOLD_MS,
        };
      })
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  getActiveJobCount(): number {
    let count = 0;
    for (const j of this.jobs.values()) {
      if (j.status === 'running') count += 1;
    }
    return count;
  }

  hasPollTimer(): boolean {
    return this.pollTimer !== null;
  }

  async refreshNow(): Promise<TrackedJobDto[]> {
    if (this.pollingInFlight) return this.getJobs();
    const runningIds = Array.from(this.jobs.values())
      .filter(j => j.status === 'running')
      .map(j => j.jobId);

    if (runningIds.length === 0) {
      this.reconcilePollTimer();
      return this.getJobs();
    }

    this.pollingInFlight = true;
    try {
      const raw = await this.executor.callBuiltinTool('observe_jobs', { job_ids: runningIds });
      this.applyObserveJobsResponse(raw, runningIds);
    } catch (err) {
      this.logManager?.warn('studio-main', `JobTracker observe_jobs failed: ${String(err)}`);
    } finally {
      this.pollingInFlight = false;
      this.reconcilePollTimer();
      this.onChange?.();
    }
    return this.getJobs();
  }

  private applyObserveJobsResponse(raw: unknown, queriedIds: string[]): void {
    const text = extractTextFromMcpResult(raw);
    const now = Date.now();

    try {
      const parsed = JSON.parse(text) as unknown;
      const list: Array<Record<string, unknown>> = Array.isArray(parsed)
        ? (parsed as Array<Record<string, unknown>>)
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { jobs?: unknown[] }).jobs)
          ? ((parsed as { jobs: Array<Record<string, unknown>> }).jobs)
          : parsed && typeof parsed === 'object'
            ? [parsed as Record<string, unknown>]
            : [];

      for (const item of list) {
        const id = String(item.job_id ?? item.jobId ?? item.id ?? '').trim();
        if (!id) continue;
        const prev = this.jobs.get(id);
        if (!prev) continue;
        const nextStatus = normalizeJobStatus(item.status ?? item.state ?? prev.status);
        const elapsedMs = now - prev.startedAt;
        this.jobs.set(id, {
          ...prev,
          status: nextStatus === 'unknown' ? prev.status : nextStatus,
          updatedAt: now,
          elapsedMs,
          highLoadAlert: nextStatus === 'running' && elapsedMs >= HIGH_LOAD_THRESHOLD_MS,
          stdoutTail: typeof item.stdout === 'string' ? item.stdout.slice(-1500) : prev.stdoutTail,
          stderrTail: typeof item.stderr === 'string' ? item.stderr.slice(-1500) : prev.stderrTail,
          exitCode: typeof item.exit_code === 'number' ? item.exit_code : prev.exitCode,
        });
      }
      return;
    } catch {
      // Fallback: update tails with raw text for queried jobs
      for (const id of queriedIds) {
        const prev = this.jobs.get(id);
        if (!prev) continue;
        const elapsedMs = now - prev.startedAt;
        const nextStatus = normalizeJobStatus(text);
        this.jobs.set(id, {
          ...prev,
          status: nextStatus === 'unknown' ? prev.status : nextStatus,
          updatedAt: now,
          elapsedMs,
          highLoadAlert: (nextStatus === 'running' || nextStatus === 'unknown') && elapsedMs >= HIGH_LOAD_THRESHOLD_MS,
          stdoutTail: text.slice(-1500),
        });
      }
    }
  }

  async stopJob(jobId: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.executor.callBuiltinTool('stop_job', { job_id: jobId });
      const prev = this.jobs.get(jobId);
      if (prev) {
        const now = Date.now();
        this.jobs.set(jobId, {
          ...prev,
          status: 'stopped',
          updatedAt: now,
          elapsedMs: now - prev.startedAt,
          highLoadAlert: false,
        });
      }
      this.reconcilePollTimer();
      this.onChange?.();
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, error: msg };
    }
  }

  private reconcilePollTimer(): void {
    const activeCount = this.getActiveJobCount();
    if (activeCount > 0 && !this.pollTimer) {
      this.pollTimer = setInterval(() => {
        void this.refreshNow();
      }, POLL_INTERVAL_MS);
    } else if (activeCount === 0 && this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private trimHistory(): void {
    if (this.jobs.size <= MAX_HISTORY_JOBS) return;
    const finished = Array.from(this.jobs.values())
      .filter(j => j.status !== 'running')
      .sort((a, b) => a.startedAt - b.startedAt);
    while (this.jobs.size > MAX_HISTORY_JOBS && finished.length > 0) {
      const oldest = finished.shift();
      if (oldest) this.jobs.delete(oldest.jobId);
    }
  }

  dispose(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
