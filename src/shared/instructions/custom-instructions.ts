// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

export const CUSTOM_INSTRUCTIONS_STORAGE_KEY = 'mcp_custom_instructions';
export const CUSTOM_INSTRUCTIONS_MUTATION_MESSAGE = 'custom-instructions:mutate';

export interface CustomInstructionsValue {
  customInstructions: string;
  customInstructionsEnabled: boolean;
}

export interface CustomInstructionsRecord extends CustomInstructionsValue {
  updatedAt?: number;
}

export type CustomInstructionsMutationMode = 'migrate' | 'edit';

export interface CustomInstructionsMutationRequest {
  type: typeof CUSTOM_INSTRUCTIONS_MUTATION_MESSAGE;
  mode: CustomInstructionsMutationMode;
  value: CustomInstructionsValue;
}

export type CustomInstructionsMutationError = 'invalid_request' | 'storage_error';

export type CustomInstructionsMutationResponse =
  | { ok: true; record: CustomInstructionsRecord | null; written: boolean }
  | { ok: false; error: CustomInstructionsMutationError };

export type CustomInstructionsSource = 'chrome' | 'legacy' | 'default';

export interface CustomInstructionsResolution {
  value: CustomInstructionsValue;
  shouldPersistToChrome: boolean;
  source: CustomInstructionsSource;
}

export function isDefaultCustomInstructions(value: CustomInstructionsValue): boolean {
  return value.customInstructions.length === 0 && value.customInstructionsEnabled === false;
}

export function sanitizeCustomInstructionsValue(value: unknown): CustomInstructionsValue | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Partial<CustomInstructionsValue>;
  if (typeof candidate.customInstructions !== 'string' || typeof candidate.customInstructionsEnabled !== 'boolean') {
    return null;
  }
  return {
    customInstructions: candidate.customInstructions,
    customInstructionsEnabled: candidate.customInstructionsEnabled,
  };
}

export function isValidCustomInstructionsRecord(value: unknown): value is CustomInstructionsRecord {
  return sanitizeCustomInstructionsValue(value) !== null;
}

export function resolveInitialCustomInstructions(
  stored: unknown,
  legacyLocalStored: CustomInstructionsValue | null | undefined,
): CustomInstructionsResolution {
  const existing = sanitizeCustomInstructionsValue(stored);
  if (existing) {
    return {
      value: existing,
      shouldPersistToChrome: false,
      source: 'chrome',
    };
  }

  const legacy = sanitizeCustomInstructionsValue(legacyLocalStored);
  if (legacy && !isDefaultCustomInstructions(legacy)) {
    return {
      value: legacy,
      shouldPersistToChrome: true,
      source: 'legacy',
    };
  }

  return {
    value: { customInstructions: '', customInstructionsEnabled: false },
    shouldPersistToChrome: false,
    source: 'default',
  };
}
