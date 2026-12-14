// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import type { AdvertisedTool } from './webcodexInstructions';

export type HostPlatform = 'win32' | 'darwin' | 'linux';

export interface WebCodexRtkTools {
  runProcess?: string;
  runShell?: string;
  workOnProject?: string;
  listProjects?: string;
}

const BASE_NAMES = ['run_process', 'run_shell', 'work_on_project', 'list_projects', 'edit_project_files'] as const;
type BaseName = (typeof BASE_NAMES)[number];

const matchBaseName = (advertised: string, base: BaseName): { prefix: string; full: string } | null => {
  if (advertised === base) {
    return { prefix: '', full: advertised };
  }
  for (const separator of ['.', '__']) {
    const suffix = `${separator}${base}`;
    if (advertised.endsWith(suffix) && advertised.length > suffix.length) {
      return { prefix: advertised.slice(0, -suffix.length), full: advertised };
    }
  }
  return null;
};

export const resolveWebCodexRtkTools = (tools: AdvertisedTool[] | undefined): WebCodexRtkTools | null => {
  if (!tools || tools.length === 0) return null;

  const servers = new Map<string, Map<BaseName, string>>();
  for (const tool of tools) {
    const name = tool?.name?.trim();
    if (!name) continue;
    for (const base of BASE_NAMES) {
      const match = matchBaseName(name, base);
      if (!match) continue;
      const group = servers.get(match.prefix) ?? new Map<BaseName, string>();
      if (!group.has(base) || name < group.get(base)!) {
        group.set(base, match.full);
      }
      servers.set(match.prefix, group);
    }
  }

  const hasRunner = (group: Map<BaseName, string>) => group.has('run_process') || group.has('run_shell');

  const named = [...servers.entries()]
    .filter(([prefix, group]) => /^(?:mcp__)?webcodex$/i.test(prefix) && hasRunner(group))
    .map(([, group]) => group);
  const fallback = [...servers.entries()]
    .filter(
      ([prefix, group]) =>
        prefix === '' &&
        hasRunner(group) &&
        (group.has('work_on_project') || (group.has('list_projects') && group.has('edit_project_files'))),
    )
    .map(([, group]) => group);
  const candidates = named.length ? named : fallback;
  if (candidates.length !== 1) return null;

  const [group] = candidates;
  return {
    ...(group.has('run_process') ? { runProcess: group.get('run_process')! } : {}),
    ...(group.has('run_shell') ? { runShell: group.get('run_shell')! } : {}),
    ...(group.has('work_on_project') ? { workOnProject: group.get('work_on_project')! } : {}),
    ...(group.has('list_projects') ? { listProjects: group.get('list_projects')! } : {}),
  };
};

/**
 * Concise shared English RTK section; returns '' when there is no WebCodex surface.
 * When `hostPlatform` is provided (desktop runtime), tailors platform-specific ls/PowerShell guidance.
 */
export const buildRtkInstructions = (
  tools: AdvertisedTool[] | undefined,
  hostPlatform?: HostPlatform,
): string => {
  const names = resolveWebCodexRtkTools(tools);
  if (!names) return '';

  const setup = [
    names.listProjects && `discover project via \`${names.listProjects}\``,
    names.workOnProject && `call \`${names.workOnProject}\` before the first command and follow its instructions`,
  ]
    .filter(Boolean)
    .join('; ');

  if (names.runShell) {
    const shellSetup = names.listProjects ? ` First: discover project via \`${names.listProjects}\`.` : '';
    const platformClause =
      hostPlatform === 'win32'
        ? '(on Windows avoid `rtk ls`, `rtk tree`/`grep`, and PowerShell `Get-ChildItem`/`Select-String`)'
        : hostPlatform === 'darwin' || hostPlatform === 'linux'
          ? '(on macOS/Linux `rtk ls` also works; avoid `rtk tree`/`grep`)'
          : '(on macOS/Linux `rtk ls` also works; avoid `rtk tree`/`grep`, and on Windows also avoid `rtk ls` and PowerShell `Get-ChildItem`/`Select-String`)';
    const pipNote = hostPlatform === 'darwin' || hostPlatform === 'linux' ? '' : ' Windows pip: `rtk python -m pip`.';

    return `RTK OUTPUT COMPRESSION (WebCodex \`${names.runShell}\`)
- Always prefix verbose read-only/test CLI commands with \`rtk\`: \`rtk git\` (\`status\`/\`diff\`/\`log\`), \`rtk rg\`, \`rtk find "*" <dir>\`, \`rtk tsc\`/\`pytest\`/\`cargo\`/\`docker\`, and wrap verbose custom test scripts with \`rtk test <cmd>\` ${platformClause}.${shellSetup}
- NEVER wrap file edits, \`python -c\`, heredocs, redirects, pipes, short commands, \`--json\`/\`--porcelain\`, full/audit logs, or slow multi-package builds (like \`pnpm build\`) in \`rtk\`/\`rtk err\`—for slow builds, run raw (or capture stdout/stderr to a temp log and inspect that log on failure instead of re-running).${pipNote}
- Never install RTK or alter trust/telemetry; run \`rtk trust\` only with explicit user consent.`;
  }

  if (names.runProcess) {
    const pipNote = hostPlatform === 'darwin' || hostPlatform === 'linux' ? '' : ' Windows pip: `rtk python -m pip`.';
    return `RTK OUTPUT COMPRESSION (WebCodex \`${names.runProcess}\` only)
- Use executable \`rtk\` with original args (e.g. \`["git","log","-12"]\`) for supported commands with long human-readable output; include required schema params.${setup ? ` First: ${setup}.` : ''}
- Use raw commands for unsupported, short, structured/machine-readable, full-log, hash, audit output, or slow multi-package builds (like \`pnpm build\`; on failure, inspect saved temp logs instead of re-running).${pipNote}
- Never install RTK or alter trust/telemetry; run \`rtk trust\` only with explicit user consent.`;
  }

  return '';
};
