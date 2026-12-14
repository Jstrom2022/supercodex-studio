// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { generateInstructionsCompact, generateInstructionReminder } from './instructionGeneratorCompact';
import { generateInstructionsJson } from './instructionGeneratorJson';
import type { HostPlatform } from './rtkInstructions';
import type { WorkspaceProjectPromptInfo } from './workspaceContext';

export interface InstructionTool {
  name: string;
  schema: string;
  description: string;
}

export interface InstructionGenerationOptions {
  hostname?: string;
  hostPlatform?: HostPlatform;
  workspaceProjects?: WorkspaceProjectPromptInfo[];
}

export const generateInstructionsForMode = (
  mode: 'full' | 'compact',
  tools: InstructionTool[],
  customInstructions?: string,
  customInstructionsEnabled?: boolean,
  useRtkWithWebCodex?: boolean,
  options?: InstructionGenerationOptions,
): string =>
  mode === 'full'
    ? generateInstructionsJson(tools, customInstructions, customInstructionsEnabled, useRtkWithWebCodex, options)
    : generateInstructionsCompact(tools, customInstructions, customInstructionsEnabled, useRtkWithWebCodex, options);

export const generateInstructionsForPreferences = (
  preferences: {
    promptMode: 'full' | 'compact';
    customInstructions?: string;
    customInstructionsEnabled?: boolean;
    useRtkWithWebCodex?: boolean;
  },
  tools: InstructionTool[],
  options?: InstructionGenerationOptions,
): string =>
  generateInstructionsForMode(
    preferences.promptMode,
    tools,
    preferences.customInstructions,
    preferences.customInstructionsEnabled,
    preferences.useRtkWithWebCodex,
    options,
  );

export { generateInstructionReminder };
