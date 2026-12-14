// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { resolveWebCodexFileTools, type AdvertisedTool } from './webcodexInstructions';

export interface WorkspaceProjectPromptInfo {
  id?: string;
  name: string;
  ref?: string;
  isDefault?: boolean;
  readOnly?: boolean;
}

/**
 * Builds a concise English workspace project summary for WebCodex-enabled prompts so the model
 * immediately knows which local projects are authorized and which one is the active working
 * directory when the user says "this project" / "analyze the repo".
 */
export const buildWorkspaceProjectContext = (
  tools: AdvertisedTool[] | undefined,
  projects: WorkspaceProjectPromptInfo[] | undefined,
): string => {
  if (!projects || projects.length === 0) return '';
  if (!resolveWebCodexFileTools(tools)) return '';

  const normalized = projects
    .map(project => ({
      id: project.id?.trim() || undefined,
      name: project.name.trim(),
      ref: project.ref?.trim() || undefined,
      isDefault: Boolean(project.isDefault),
      readOnly: Boolean(project.readOnly),
    }))
    .filter(project => project.name.length > 0);

  if (normalized.length === 0) return '';

  const defaultProject = normalized.find(project => project.isDefault) ?? normalized[0]!;
  const projectList = normalized
    .map(project => {
      const tags: string[] = [];
      if (project === defaultProject) tags.push('default');
      if (project.readOnly) tags.push('read-only');
      return tags.length > 0 ? `${project.name} (${tags.join(', ')})` : project.name;
    })
    .join(', ');

  const refHint = defaultProject.ref
    ? ` (project ref: "${defaultProject.ref}"; call \`list_projects\` if you need to re-verify)`
    : ' (call `list_projects` first to confirm its exact `project` ref, then inspect with `search_project_texts` / `read_files` / `run_shell`)';

  return [
    'WORKSPACE PROJECTS',
    `- Active working directory: "${defaultProject.name}"${defaultProject.readOnly ? ' (read-only)' : ''}.`,
    `- Authorized local projects: ${projectList}.`,
    `- Unless the user explicitly names another project, target "${defaultProject.name}" as the current working directory${refHint}.`,
  ].join('\n');
};

/**
 * Builds a concise context-switch payload attached as an input chip when the user selects
 * a different project folder mid-conversation.
 */
export const buildActiveWorkspaceSwitchNotice = (
  project: WorkspaceProjectPromptInfo,
): string => {
  const name = project.name.trim();
  if (!name) return '';
  const refPart = project.ref?.trim() ? `, project ref: "${project.ref.trim()}"` : '';
  const modePart = project.readOnly ? ' [read-only]' : '';
  return [
    `[SuperCodex Studio — Active Working Directory Switched]`,
    `Current working directory is now "${name}"${modePart}${refPart}.`,
    `Use "${project.ref?.trim() || name}" as the target \`project\` for all subsequent file, search, and shell tool calls unless the user explicitly asks about a different project.`,
  ].join('\n');
};
