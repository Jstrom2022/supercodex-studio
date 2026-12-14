// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { execFile, spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import type { LogManager } from '../storage/log-manager';

interface Win32JobBinding {
  assignPid(pid: number): boolean;
  close(): void;
}

/**
 * Lazily initializes a Windows kernel Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`)
 * via `koffi` (zero node-gyp native compilation). When Electron terminates—even via SIGKILL
 * or Task Manager—the OS kernel immediately kills every child & grandchild assigned to the job.
 */
function createWin32JobObject(logManager?: LogManager): Win32JobBinding | null {
  if (process.platform !== 'win32') return null;

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi') as typeof import('koffi');
    const kernel32 = koffi.load('kernel32.dll');

    const CreateJobObjectW = kernel32.func('void* __stdcall CreateJobObjectW(void* lpJobAttributes, str16 lpName)');
    const SetInformationJobObject = kernel32.func(
      'int __stdcall SetInformationJobObject(void* hJob, int JobObjectInformationClass, void* lpJobObjectInformation, uint32 cbJobObjectInformationLength)',
    );
    const OpenProcess = kernel32.func(
      'void* __stdcall OpenProcess(uint32 dwDesiredAccess, int bInheritHandle, uint32 dwProcessId)',
    );
    const AssignProcessToJobObject = kernel32.func(
      'int __stdcall AssignProcessToJobObject(void* hJob, void* hProcess)',
    );
    const CloseHandle = kernel32.func('int __stdcall CloseHandle(void* hObject)');

    const hJob = CreateJobObjectW(null, null);
    if (!hJob) {
      logManager?.warn('studio-main', 'Win32 CreateJobObjectW returned null; falling back to taskkill.');
      return null;
    }

    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION (64-bit Windows = 144 bytes)
    // BasicLimitInformation.LimitFlags sits at byte offset 16 (DWORD)
    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
    const infoBuf = Buffer.alloc(144);
    infoBuf.writeUInt32LE(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 16);

    const ok = SetInformationJobObject(hJob, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, infoBuf, infoBuf.length);
    if (!ok) {
      CloseHandle(hJob);
      logManager?.warn('studio-main', 'Win32 SetInformationJobObject failed; falling back to taskkill.');
      return null;
    }

    const PROCESS_SET_QUOTA = 0x0100;
    const PROCESS_TERMINATE = 0x0001;

    return {
      assignPid(pid: number): boolean {
        const hProc = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if (!hProc) return false;
        try {
          return Boolean(AssignProcessToJobObject(hJob, hProc));
        } finally {
          CloseHandle(hProc);
        }
      },
      close(): void {
        try {
          CloseHandle(hJob);
        } catch {
          // ignore
        }
      },
    };
  } catch (err) {
    logManager?.warn('studio-main', `Win32 Job Object init unavailable: ${String(err)}`);
    return null;
  }
}

export interface ManagedProcessHandle {
  label: string;
  child: ChildProcess;
  pid: number;
  detachedGroup: boolean;
}

/**
 * Cross-platform zero-orphan child process supervisor.
 * - Windows: attaches every child to a Win32 Job Object (`KILL_ON_JOB_CLOSE`) and runs `taskkill /T /F` on shutdown.
 * - macOS / Linux: launches children in their own process group (`detached: true`) and performs
 *   staged process-group termination (`SIGTERM` -> wait 3s -> `SIGKILL`).
 */
export class ProcessGuard {
  private readonly logManager?: LogManager;
  private readonly managed = new Map<number, ManagedProcessHandle>();
  private readonly winJob: Win32JobBinding | null;

  constructor(logManager?: LogManager) {
    this.logManager = logManager;
    this.winJob = createWin32JobObject(logManager);
  }

  spawnManaged(
    label: string,
    command: string,
    args: string[],
    options: Omit<SpawnOptions, 'detached' | 'windowsHide'> = {},
  ): ManagedProcessHandle {
    const isWin = process.platform === 'win32';
    const child = spawn(command, args, {
      ...options,
      detached: !isWin,
      windowsHide: true,
    });

    const pid = child.pid ?? -1;
    const handle: ManagedProcessHandle = {
      label,
      child,
      pid,
      detachedGroup: !isWin,
    };

    if (pid > 0) {
      this.managed.set(pid, handle);
      if (isWin && this.winJob) {
        this.winJob.assignPid(pid);
      }
      child.once('exit', () => {
        this.managed.delete(pid);
      });
    }

    return handle;
  }

  async terminate(handle: ManagedProcessHandle | null | undefined, graceMs = 3000): Promise<void> {
    if (!handle || handle.pid <= 0) return;
    const { child, pid, detachedGroup, label } = handle;

    if (child.exitCode !== null || child.signalCode !== null) {
      this.managed.delete(pid);
      return;
    }

    const exitPromise = new Promise<void>(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once('exit', () => resolve());
    });

    // Closing stdin triggers `--stop-on-stdin-eof` cleanly on webcodex binaries
    try {
      child.stdin?.end();
    } catch {
      // ignore
    }

    if (process.platform === 'win32') {
      try {
        child.kill();
      } catch {
        // ignore
      }
      await Promise.race([exitPromise, new Promise<void>(r => setTimeout(r, Math.min(graceMs, 1500)))]);
      if (child.exitCode === null) {
        await new Promise<void>(resolve => {
          execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve());
        });
      }
      this.managed.delete(pid);
      return;
    }

    // Unix: send SIGTERM to entire process group (-pid), wait graceMs, escalate to SIGKILL
    const signalGroup = (sig: NodeJS.Signals) => {
      try {
        if (detachedGroup) {
          process.kill(-pid, sig);
        } else {
          process.kill(pid, sig);
        }
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== 'ESRCH') {
          this.logManager?.warn('studio-main', `ProcessGuard signal ${sig} on ${label}(${pid}) failed: ${String(err)}`);
        }
      }
    };

    signalGroup('SIGTERM');
    await Promise.race([exitPromise, new Promise<void>(r => setTimeout(r, graceMs))]);

    if (child.exitCode === null && child.signalCode === null) {
      signalGroup('SIGKILL');
      await Promise.race([exitPromise, new Promise<void>(r => setTimeout(r, 1000))]);
    }

    this.managed.delete(pid);
  }

  async disposeAll(graceMs = 3000): Promise<void> {
    const handles = Array.from(this.managed.values());
    await Promise.all(handles.map(h => this.terminate(h, graceMs)));
    this.winJob?.close();
  }

  getActivePids(): number[] {
    return Array.from(this.managed.keys());
  }
}
