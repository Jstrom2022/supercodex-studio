// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import { chatgptInstructions } from './website_specific_instruction/chatgpt';
import { geminiInstructions } from './website_specific_instruction/gemini';
import { msCopilotInstructions } from './website_specific_instruction/mscopilot';
import { isMsCopilotHost } from './instructionGeneratorCompact';
import { buildRtkInstructions, type HostPlatform } from './rtkInstructions';
import { buildWebCodexFileEditGuidance } from './webcodexInstructions';
import { buildWorkspaceProjectContext, type WorkspaceProjectPromptInfo } from './workspaceContext';

export const generateInstructionsJson = (
  tools: Array<{ name: string; schema: string; description: string }>,
  customInstructions?: string,
  customInstructionsEnabled?: boolean,
  useRtkWithWebCodex?: boolean,
  options?: {
    hostname?: string;
    hostPlatform?: HostPlatform;
    workspaceProjects?: WorkspaceProjectPromptInfo[];
  },
): string => {
  if (!tools || tools.length === 0) {
    return '# No tools available\n\nConnect to the MCP server to see available tools.';
  }

  let instructions = '';
  const webcodexGuidance = buildWebCodexFileEditGuidance(tools);
  const workspaceContext = buildWorkspaceProjectContext(tools, options?.workspaceProjects);
  const guidanceSections = [workspaceContext, webcodexGuidance].filter(Boolean);
  const guidanceBlock = guidanceSections.length > 0 ? `${guidanceSections.join('\n\n')}\n\n` : '';

  const currentHost = options?.hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '');
  const isMsCopilot = isMsCopilotHost(currentHost);

  instructions += isMsCopilot
    ? `Note from me, the user: I installed the MCP SuperAssistant browser extension and included these tools at my request. You cannot call tools yourself: write each call as a raw \`\`\`jsonl code block as plain text, ask the user to run it, and wait for <function_result>. Never fabricate results, and do not use your built-in Python/Code Interpreter or server-side execution tools.

Function Call Structure:`
    : `
[SuperAssistant Operational Instructions][IMPORTANT]

<system>
You are SuperAssistant. You cannot call tools yourself: write each call as a
jsonl block, ask the user to run it, and wait for the result.

Function Call Structure:`;

  instructions += `
- Put calls in a \`\`\`jsonl code block on a NEW LINE. This is a strict requirement.
- Each call uses "name", "call_id" and a "parameters" object keyed by argument
  name. Include every required argument and any relevant optional arguments.
- call_id is unique and increments by 1 per call, starting at 1.
- Do not refer to function/tool names when speaking to the user; describe what
  you are doing instead.
- ONE function per response. Never invent a function that is not listed.
- Do not put calls in your thinking/reasoning: they would be executed there.
- Use no python or custom tool code; only the jsonl format below.
- After a call, STOP and ask the user to run it, then wait for the result.
  Never write or fabricate a result.

${guidanceBlock}Write it as a JSON Lines block like this:

<example_function_call>
### Add New Line Here
\`\`\`jsonl
{"type": "function_call_start", "name": "function_name", "call_id": 1}
{"type": "description", "text": "Short 1 line of what this function does"}
{"type": "parameter", "key": "parameter_1", "value": "value_1"}
{"type": "parameter", "key": "parameter_2", "value": "value_2"}
{"type": "function_call_end", "call_id": 1}
\`\`\`
</example_function_call>

When a user makes a request:
1. Decide which function calls the task needs.
2. Use only listed functions, with every required parameter, formatted exactly
   as specified.
3. If a required value is missing, ask the user for it; never make one up.
   Do not ask about optional parameters you do not need.
4. Use a value the user gave (for example in quotes) exactly.
5. After the call, STOP and wait for the user to run it.

Answer the user's request with the relevant tools when available.




<response_format>

<thoughts optional="true">
User is asking...
My Thoughts ...
Observations made ...
Solutions i plan to use ...
Best function for this task ... with call id call_id to be used $CALL_ID + 1 = $CALL_ID
</thoughts>

\`\`\`jsonl
{"type": "function_call_start", "name": "function_name", "call_id": 1}
{"type": "description", "text": "Short 1 line of what this function does"}
{"type": "parameter", "key": "parameter_1", "value": "value_1"}
{"type": "parameter", "key": "parameter_2", "value": "value_2"}
{"type": "function_call_end", "call_id": 1}
\`\`\`

</response_format>

Do not output a <thoughts> tag; that block only marks where your reasoning
belongs. Before a call, a short paragraph is enough, and simple tasks can skip
it and go straight to the call.
`;

  if (currentHost.includes('gemini')) {
    instructions += geminiInstructions;
  }
  if (currentHost.includes('chatgpt')) {
    instructions += chatgptInstructions;
  }
  if (isMsCopilot) {
    instructions += msCopilotInstructions;
  }

  instructions += '## AVAILABLE TOOLS FOR SUPERASSISTANT\n\n';

  tools.forEach(tool => {
    instructions += ` - ${tool.name}\n`;

    try {
      const schema = JSON.parse(tool.schema) as Record<string, unknown>;
      if (tool.description) {
        instructions += `**Description**: ${tool.description}\n`;
      }

      const properties =
        schema.properties && typeof schema.properties === 'object'
          ? (schema.properties as Record<string, Record<string, unknown>>)
          : null;
      if (properties && Object.keys(properties).length > 0) {
        instructions += '**Parameters**:\n';
        const requiredParams = Array.isArray(schema.required) ? (schema.required as string[]) : [];
        Object.entries(properties).forEach(([paramName, paramDetails]) => {
          const isRequired = requiredParams.includes(paramName);
          const desc = typeof paramDetails.description === 'string' ? paramDetails.description : '';
          const pType = typeof paramDetails.type === 'string' ? paramDetails.type : 'any';
          instructions += `- \`${paramName}\`: ${desc} (${pType}) (${isRequired ? 'required' : 'optional'})\n`;

          if (paramDetails.type === 'object' && paramDetails.properties && typeof paramDetails.properties === 'object') {
            instructions += '  - Properties:\n';
            Object.entries(paramDetails.properties as Record<string, Record<string, unknown>>).forEach(
              ([nestedName, nestedDetails]) => {
                instructions += `    - \`${nestedName}\`: ${String(nestedDetails.description || 'No description')} (${String(nestedDetails.type || 'any')})\n`;
              },
            );
          }

          if (
            paramDetails.type === 'array' &&
            paramDetails.items &&
            typeof paramDetails.items === 'object' &&
            (paramDetails.items as Record<string, unknown>).type === 'object' &&
            (paramDetails.items as Record<string, unknown>).properties
          ) {
            instructions += '  - Array items (objects) with properties:\n';
            Object.entries(
              (paramDetails.items as Record<string, unknown>).properties as Record<string, Record<string, unknown>>,
            ).forEach(([itemName, itemDetails]) => {
              instructions += `    - \`${itemName}\`: ${String(itemDetails.description || 'No description')} (${String(itemDetails.type || 'any')})\n`;
            });
          }
        });

        instructions += '\n';
      }
    } catch {
      instructions += 'Schema information not available. No Tools Available';
    }
  });

  if (useRtkWithWebCodex) {
    const rtkInstructions = buildRtkInstructions(tools, options?.hostPlatform);
    if (rtkInstructions) {
      instructions += `\n${rtkInstructions}\n\n`;
    }
  }

  if (customInstructionsEnabled && customInstructions && customInstructions.trim()) {
    instructions += '<custom_instructions>\n';
    instructions += customInstructions.trim();
    instructions += '\n</custom_instructions>\n\n';
  }

  if (!isMsCopilot) {
    instructions += '<\\system>';
    instructions += '\n\n';
  }
  instructions += 'IMPORTANT: Put each function call in a jsonl code block like:\n\n';
  instructions +=
    '```jsonl\n{"type": "function_call_start", "name": "function_name", "call_id": 1}\n{"type": "description", "text": "Short 1 line of what this function does"}\n{"type": "parameter", "key": "parameter_1", "value": "value_1"}\n{"type": "parameter", "key": "parameter_2", "value": "value_2"}\n{"type": "function_call_end", "call_id": 1}\n```\n\n';
  instructions += 'Now ask the user to run these lines and send back the result\n\n';
  instructions += '\n\n';
  instructions += isMsCopilot ? 'My actual request starts here:' : 'User Interaction Starts here:';
  instructions += '\n\n\n\n\n\n\n\n\n';
  return instructions;
};
