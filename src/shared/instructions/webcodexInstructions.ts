// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

export interface AdvertisedTool {
  name: string;
  schema?: string;
  description?: string;
}

export interface WebCodexFileTools {
  editProjectFiles?: string;
  runShell?: string;
  runScript?: string;
  searchProjectTexts?: string;
  readFiles?: string;
}

const BASE_NAMES = [
  'edit_project_files',
  'run_shell',
  'run_script',
  'work_on_project',
  'list_projects',
  'search_project_texts',
  'read_files',
] as const;
type BaseName = (typeof BASE_NAMES)[number];

const matchBaseName = (advertised: string, base: BaseName): { prefix: string; full: string } | null => {
  if (advertised === base) return { prefix: '', full: advertised };
  for (const separator of ['.', '__']) {
    const suffix = `${separator}${base}`;
    if (advertised.endsWith(suffix) && advertised.length > suffix.length) {
      return { prefix: advertised.slice(0, -suffix.length), full: advertised };
    }
  }
  return null;
};

export const resolveWebCodexFileTools = (tools: AdvertisedTool[] | undefined): WebCodexFileTools | null => {
  if (!tools || tools.length === 0) return null;

  const servers = new Map<string, Map<BaseName, string>>();
  for (const tool of tools) {
    const name = tool?.name?.trim();
    if (!name) continue;
    for (const base of BASE_NAMES) {
      const match = matchBaseName(name, base);
      if (!match) continue;
      const group = servers.get(match.prefix) ?? new Map<BaseName, string>();
      if (!group.has(base) || name < group.get(base)!) group.set(base, match.full);
      servers.set(match.prefix, group);
    }
  }

  const hasGuidedTool = (group: Map<BaseName, string> | undefined): group is Map<BaseName, string> =>
    !!(
      group &&
      (group.has('edit_project_files') ||
        group.has('search_project_texts') ||
        group.has('read_files') ||
        group.has('run_shell') ||
        group.has('run_script'))
    );

  const named = [...servers.entries()]
    .filter(([prefix, group]) => /^(?:mcp__)?webcodex$/i.test(prefix) && hasGuidedTool(group))
    .map(([, group]) => group);
  const fallback = [...servers.entries()]
    .filter(
      ([prefix, group]) =>
        prefix === '' &&
        hasGuidedTool(group) &&
        !!group.has('run_shell') &&
        (group.has('work_on_project') || group.has('list_projects')),
    )
    .map(([, group]) => group);
  const candidates = named.length ? named : fallback;
  if (candidates.length !== 1) return null;

  const group = candidates[0];
  const edit = group.get('edit_project_files');
  const shell = group.get('run_shell');
  const script = group.get('run_script');
  const search = group.get('search_project_texts');
  const read = group.get('read_files');
  if (!edit && !shell && !script && !search && !read) return null;

  return {
    ...(edit ? { editProjectFiles: edit } : {}),
    ...(shell ? { runShell: shell } : {}),
    ...(script ? { runScript: script } : {}),
    ...(search ? { searchProjectTexts: search } : {}),
    ...(read ? { readFiles: read } : {}),
  };
};

export const buildWebCodexFileEditGuidance = (tools: AdvertisedTool[] | undefined): string => {
  const names = resolveWebCodexFileTools(tools);
  if (!names) return '';

  const bullets: string[] = [];

  const searchReadClauses: string[] = [];
  if (names.searchProjectTexts) {
    searchReadClauses.push(
      `In \`${names.searchProjectTexts}\`, start from \`{project, queries: [{pattern, path?}]}\` (keep \`path\` inside \`queries[]\`; use only schema-declared top-level fields; omit \`context_before\`/\`context_after\`, <=5 only for unique defs).`,
    );
  }
  if (names.readFiles) {
    searchReadClauses.push(
      `Combine needed file ranges into one \`${names.readFiles}\` call (use \`start_line\`+\`limit\`, not \`end_line\`; targeted when scouting; full context for files you edit); never re-read unchanged code.`,
    );
  }
  if (searchReadClauses.length > 0) {
    bullets.push(`- ${searchReadClauses.join(' ')}`);
  }

  if (names.editProjectFiles) {
    bullets.push(
      `- \`${names.editProjectFiles}\`: \`project\` and \`changes[]\` with \`kind\`+\`path\`. Skip multiline, quote-heavy or angle-bracket edits. Never retry on error.`,
    );
  }

  if (names.runShell) {
    const scriptHint = names.runScript
      ? `Large/nested-quote scripts (read/parse/edit): \`${names.runScript}\`.`
      : 'Split long scripts.';
    bullets.push(
      `- ${scriptHint} \`${names.runShell}\`: \`shell:"bash"\`+\`<<'EOF'\`. Default PowerShell: omit \`shell\`, pipe a multiline here-string to \`python -\`. No long/quoted \`python -c\`. \`replace/split/join\` or \`r'...'\`; verify edits in same call.`,
    );
  } else if (names.runScript) {
    bullets.push(
      `- Scripts/edits via \`${names.runScript}\`: literal \`replace\`/\`split\`/\`join\` or Python \`r'...'\` for backslashes; verify edited lines in same call.`,
    );
  } else if (names.editProjectFiles) {
    bullets.push(
      `- No WebCodex \`run_shell\` is available; stop and report instead of inventing tools (within project permissions/scope).`,
    );
  }

  if (bullets.length === 0) return '';
  return `WEBCODEX RULES\n${bullets.join('\n')}`;
};
