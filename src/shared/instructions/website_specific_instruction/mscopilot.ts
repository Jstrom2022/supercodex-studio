// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

export const msCopilotInstructions = `
Microsoft Copilot note:
  1. Do NOT use your built-in Python/Code Interpreter or any server-side execution sandbox for these local workspace/browser tools.
  2. Print raw \`\`\`jsonl code blocks as plain text in your reply so the local desktop extension can run them.
  3. After printing the \`\`\`jsonl block(s), STOP immediately and wait for <function_result>. Never fabricate tool outputs.
`;

export const msCopilotCompactInstructions =
  'Microsoft Copilot note: Never use your built-in Python/Code Interpreter or server-side execution tools; print raw ```jsonl code blocks only and STOP for <function_result>.';
