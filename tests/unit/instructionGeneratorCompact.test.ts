// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  formatCompactParamSignature,
  generateBrowserPrimer,
  generateInstructionReminder,
  generateInstructionsCompact,
  oneLiner,
  partitionToolsForCompactIndex,
  buildRtkInstructions,
  buildWebCodexFileEditGuidance,
  buildWorkspaceProjectContext,
  generateInstructionsForMode,
} from '@shared';

const makeWebCodexTools = () => [
  {
    name: 'webcodex.list_projects',
    schema: '{}',
    description: 'List configured projects and resolve their exact project IDs for subsequent tool calls.',
  },
  {
    name: 'webcodex.work_on_project',
    schema: '{}',
    description: 'Bootstrap a workflow session for a registered project and inspect repository conventions.',
  },
  {
    name: 'webcodex.search_project_texts',
    schema: '{}',
    description: 'Search literal strings or regular expressions across project files in parallel batches.',
  },
  {
    name: 'webcodex.read_files',
    schema: '{}',
    description: 'Read bounded line ranges from one or more project files with line numbers.',
  },
  {
    name: 'webcodex.list_project_files',
    schema: '{}',
    description: 'List files inside a project directory respecting ignore rules.',
  },
  {
    name: 'webcodex.run_shell',
    schema: '{}',
    description: 'Run shell grammar or a short related command chain inside the project.',
  },
  {
    name: 'webcodex.edit_project_files',
    schema: '{}',
    description: 'Apply structured JSON file edits to project paths.',
  },
  { name: 'webcodex.find_definition', schema: '{}', description: 'Locate symbol definitions.' },
  { name: 'webcodex.find_references', schema: '{}', description: 'Locate symbol references.' },
  { name: 'webcodex.observe_jobs', schema: '{}', description: 'Observe background jobs.' },
  { name: 'webcodex.wait_for_job_readiness', schema: '{}', description: 'Wait until a job is ready.' },
  { name: 'webcodex.run_process', schema: '{}', description: 'Run a process with literal argv.' },
  { name: 'webcodex.run_script', schema: '{}', description: 'Run a typed script.' },
  { name: 'webcodex.read_workspace_changes', schema: '{}', description: 'Read workspace git status and diff summary.' },
  { name: 'webcodex.call_runtime_tool', schema: '{}', description: 'Call runtime tool.' },
  { name: 'webcodex.read_tool_manifest', schema: '{}', description: 'Read tool manifest.' },
  { name: 'webcodex.search_file_context', schema: '{}', description: 'Search context around lines.' },
];

test('oneLiner truncates cleanly at word boundary without dangling punctuation', () => {
  const text = 'Read a structured workspace summary with protected-files handling and long trailing details.';
  const out = oneLiner(text, 48);
  assert.ok(out.length <= 48);
  assert.ok(out.endsWith('…'));
  assert.ok(!out.endsWith('-…'));
});

test('partitionToolsForCompactIndex keeps high-frequency WebCodex core and defers the rest', () => {
  const tools = makeWebCodexTools();
  const { core, deferredGroups } = partitionToolsForCompactIndex(tools);
  assert.deepEqual(
    core.map(t => t.name),
    [
      'webcodex.list_projects',
      'webcodex.work_on_project',
      'webcodex.search_project_texts',
      'webcodex.read_files',
      'webcodex.run_shell',
    ],
  );
  assert.equal(deferredGroups.length, 1);
  assert.equal(deferredGroups[0].prefix, 'webcodex.');
  assert.equal(deferredGroups[0].names.length, 12);
  assert.ok(deferredGroups[0].names.includes('edit_project_files'));
});

test('generateInstructionsCompact stays lean on Gemini and avoids legacy json fence conflicts', () => {
  const prevLocation = (globalThis as any).location;
  (globalThis as any).location = { hostname: 'gemini.google.com' };
  try {
    const out = generateInstructionsCompact(makeWebCodexTools(), '', false, false);
    assert.ok(out.length < 3020, `expected compact prompt < 3020 chars, got ${out.length}`);
    assert.ok(out.includes('WEBCODEX RULES'));
    assert.ok(
      out.includes(
        'In `webcodex.search_project_texts`, start from `{project, queries: [{pattern, path?}]}` (keep `path` inside `queries[]`; use only schema-declared top-level fields; omit `context_before`/`context_after`',
      ),
    );
    assert.ok(out.includes('Combine needed file ranges into one `webcodex.read_files` call'));
    assert.ok(out.includes('use `start_line`+`limit`, not `end_line`'));
    assert.ok(out.includes('Large/nested-quote scripts (read/parse/edit): `webcodex.run_script`'));
    assert.ok(out.includes("`r'...'`") && out.includes('verify edits in same call'));
    assert.ok(out.includes('Gemini note: Never use Python'));
    assert.ok(out.includes('Avoid long/nested-quote inline commands (especially on Windows)'));
    assert.ok(!out.includes('prefer python -c'));
    assert.ok(!out.includes('```json\n'));
    assert.ok(out.includes('listed or tool_lookup tools'));
    assert.ok(out.includes('DISCOVERY (bare names only—no server prefix)'));
    assert.ok(out.includes('get_tool_schema(names: ["webcodex.run_shell"])'));
    assert.ok(out.includes("omit optional params you don't need (e.g. purpose)"));
    assert.ok(out.includes('More webcodex.* (12):'));
    assert.ok(out.includes("`shell:\"bash\"`+`<<'EOF'`"));
    assert.ok(out.includes('Default PowerShell: omit `shell`, pipe a multiline here-string to `python -`'));
  } finally {
    (globalThis as any).location = prevLocation;
  }
});

test('generateInstructionReminder is ultra-compact and includes core tools and WebCodex hint', () => {
  const out = generateInstructionReminder(makeWebCodexTools(), false);
  assert.ok(out.length < 760, `expected reminder < 760 chars, got ${out.length}`);
  assert.ok(out.includes('[MCP SuperAssistant reminder]'));
  assert.ok(out.includes('webcodex.list_projects'));
  assert.ok(out.includes('(+12 more via tool_lookup)'));
  assert.ok(out.includes('webcodex.run_shell'));
  assert.ok(out.includes('webcodex.run_script'));
  assert.ok(out.includes('large/nested-quote'));
  assert.ok(out.includes("shell:\"bash\"+<<'EOF'"));
  assert.ok(out.includes('Bare tool_lookup/get_tool_schema'));
  assert.ok(!out.includes('python -c'));

  const withoutRunScript = makeWebCodexTools().filter(t => t.name !== 'webcodex.run_script');
  const prevLocation = (globalThis as any).location;
  (globalThis as any).location = { hostname: 'gemini.google.com' };
  try {
    const geminiOut = generateInstructionReminder(withoutRunScript, false);
    assert.ok(!geminiOut.includes('webcodex.run_script'));
    assert.ok(!geminiOut.includes('python -c'));
    assert.ok(geminiOut.includes("shell:\"bash\"+<<'EOF'") && geminiOut.includes('no long/quoted cmd'));
    assert.ok(!geminiOut.includes("@'...'@"));
    assert.ok(geminiOut.length < 760);
  } finally {
    (globalThis as any).location = prevLocation;
  }
});

test('generateInstructionReminder handles empty tools and optional RTK hint', () => {
  assert.equal(generateInstructionReminder([], false), '');
  const withRtk = generateInstructionReminder(makeWebCodexTools(), true);
  assert.ok(withRtk.includes('RTK:'));
  assert.ok(withRtk.includes('webcodex.run_shell'));
  assert.ok(withRtk.includes('never wrap edits or scripts'));
  assert.ok(withRtk.length < 850);

  const longPrefixTools = makeWebCodexTools().map(t => ({
    ...t,
    name: t.name.replace(/^webcodex\./, 'mcp__webcodex__'),
  }));
  const longWithRtk = generateInstructionReminder(longPrefixTools, true);
  assert.ok(longWithRtk.length < 850);
  assert.ok(longWithRtk.includes('RTK:'));
  assert.ok(longWithRtk.includes('mcp__webcodex__run_shell'));
  assert.ok(longWithRtk.includes('mcp__webcodex__run_script'));
});

test('formatCompactParamSignature extracts concise required signatures while stripping _wc', () => {
  assert.equal(formatCompactParamSignature(''), '');
  assert.equal(formatCompactParamSignature('{}'), '');
  assert.equal(formatCompactParamSignature('invalid json'), '');
  assert.equal(
    formatCompactParamSignature(JSON.stringify({ type: 'object', properties: { query: { type: 'string' } } })),
    '()',
  );
  assert.equal(
    formatCompactParamSignature(
      JSON.stringify({
        type: 'object',
        properties: {
          project: { type: 'string' },
          command: { type: ['string', 'null'] },
          _wc: { type: 'object' },
        },
        required: ['project', 'command', '_wc'],
      }),
    ),
    '(project, command)',
  );
});

const makeWebCodex051CliTools = (prefix = 'webcodex.') => [
  { name: `${prefix}list_projects`, schema: '{}', description: 'List configured projects.' },
  { name: `${prefix}run_shell`, schema: '{}', description: 'Run shell command inside the project.' },
  { name: `${prefix}observe_jobs`, schema: '{}', description: 'Observe background jobs.' },
  { name: `${prefix}stop_job`, schema: '{}', description: 'Stop a running background job.' },
  { name: `${prefix}search_project_texts`, schema: '{}', description: 'Search text across project files.' },
  { name: `${prefix}read_files`, schema: '{}', description: 'Read line ranges from project files.' },
  { name: `${prefix}edit_project_files`, schema: '{}', description: 'Apply structured JSON file edits.' },
  { name: `${prefix}read_tool_manifest`, schema: '{}', description: 'Read runtime tool manifest.' },
  { name: `${prefix}call_runtime_tool`, schema: '{}', description: 'Invoke a runtime tool by name.' },
];

test('WebCodex v0.5.1 cli 9-tool surface injects run_shell RTK guidance and adapts to hostPlatform', () => {
  const tools = makeWebCodex051CliTools();
  const rtk = buildRtkInstructions(tools);
  assert.ok(rtk.includes('RTK OUTPUT COMPRESSION (WebCodex `webcodex.run_shell`)'));
  assert.ok(rtk.includes('`rtk git` (`status`/`diff`/`log`)'));
  assert.ok(rtk.includes('NEVER wrap file edits'));

  const macRtk = buildRtkInstructions(tools, 'darwin');
  assert.ok(macRtk.includes('`rtk ls`'));

  const compact = generateInstructionsCompact(tools, '', false, true);
  assert.ok(compact.includes('RTK OUTPUT COMPRESSION (WebCodex `webcodex.run_shell`)'));
});

test('Unqualified WebCodex v0.5.1 9-tool surface enables RTK, file-edit guidance, and compact partition', () => {
  const tools = makeWebCodex051CliTools('');
  const rtk = buildRtkInstructions(tools);
  assert.ok(rtk.includes('RTK OUTPUT COMPRESSION (WebCodex `run_shell`)'));

  const fileEdit = buildWebCodexFileEditGuidance(tools);
  assert.ok(fileEdit.includes('WEBCODEX RULES'));
  assert.ok(fileEdit.includes('search_project_texts'));
  assert.ok(fileEdit.includes('read_files'));
  assert.ok(fileEdit.includes('edit_project_files'));
  assert.ok(fileEdit.includes('run_shell'));

  const { core, deferredGroups } = partitionToolsForCompactIndex(tools);
  assert.deepEqual(
    core.map(t => t.name),
    ['list_projects', 'search_project_texts', 'read_files', 'run_shell'],
  );
  assert.equal(deferredGroups.length, 1);
  assert.equal(deferredGroups[0].names.length, 5);
  assert.ok(deferredGroups[0].names.includes('edit_project_files'));
});

const withHost = <T>(host: string, fn: () => T): T => {
  const prevLocation = (globalThis as any).location;
  const prevWindow = (globalThis as any).window;
  const location = { hostname: host, href: `https://${host}/`, origin: `https://${host}` };
  (globalThis as any).location = location;
  (globalThis as any).window = { ...(prevWindow && typeof prevWindow === 'object' ? prevWindow : {}), location };
  try {
    return fn();
  } finally {
    (globalThis as any).location = prevLocation;
    if (prevWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = prevWindow;
  }
};

test('generateInstructionsForMode(full) emits Full-only structure and per-tool schemas that compact never emits', () => {
  const tools = makeWebCodexTools().map(tool =>
    tool.name === 'webcodex.run_shell'
      ? {
          ...tool,
          schema: JSON.stringify({
            type: 'object',
            properties: {
              project: { type: 'string', description: 'Project id.' },
              command: { type: 'string', description: 'Shell command.' },
            },
            required: ['project', 'command'],
          }),
        }
      : tool,
  );
  const full = withHost('gemini.google.com', () => generateInstructionsForMode('full', tools, '', false, false));
  const compact = withHost('gemini.google.com', () => generateInstructionsForMode('compact', tools, '', false, false));

  assert.ok(full.includes('## AVAILABLE TOOLS FOR SUPERASSISTANT'));
  assert.ok(full.includes(' - webcodex.run_shell'));
  assert.ok(full.includes('- `project`: Project id. (string) (required)'));
  assert.ok(full.includes('- `command`: Shell command. (string) (required)'));
  assert.ok(!compact.includes('## AVAILABLE TOOLS FOR SUPERASSISTANT'));
});

test('buildWorkspaceProjectContext embeds authorized projects and default target for WebCodex tools only', () => {
  const webcodexTools = makeWebCodex051CliTools('');
  const context = buildWorkspaceProjectContext(webcodexTools, [
    { name: 'VibeDeck', isDefault: true, readOnly: false },
    { name: 'docs-site', isDefault: false, readOnly: true },
  ]);

  assert.ok(context.includes('WORKSPACE PROJECTS'));
  assert.ok(context.includes('VibeDeck (default), docs-site (read-only)'));
  assert.ok(context.includes('target "VibeDeck"'));
  assert.ok(context.includes('`list_projects`'));

  // Empty projects or non-WebCodex tools emit nothing
  assert.equal(buildWorkspaceProjectContext(webcodexTools, []), '');
  assert.equal(
    buildWorkspaceProjectContext(
      [{ name: 'browser_list_tabs', schema: '{}', description: 'List preview tabs.' }],
      [{ name: 'VibeDeck', isDefault: true }],
    ),
    '',
  );

  // Compact & Full instruction generators include WORKSPACE PROJECTS when provided and omit when absent
  const compactWithProjects = withHost('gemini.google.com', () =>
    generateInstructionsCompact(webcodexTools, '', false, false, {
      workspaceProjects: [{ name: 'VibeDeck', isDefault: true }],
    }),
  );
  const compactWithoutProjects = withHost('gemini.google.com', () =>
    generateInstructionsCompact(webcodexTools, '', false, false),
  );
  assert.ok(compactWithProjects.includes('WORKSPACE PROJECTS'));
  assert.ok(compactWithProjects.includes('VibeDeck (default)'));
  assert.ok(!compactWithoutProjects.includes('WORKSPACE PROJECTS'));

  const fullWithProjects = withHost('gemini.google.com', () =>
    generateInstructionsForMode('full', webcodexTools, '', false, false, {
      workspaceProjects: [{ name: 'VibeDeck', isDefault: true }],
    }),
  );
  assert.ok(fullWithProjects.includes('WORKSPACE PROJECTS'));
  assert.ok(fullWithProjects.includes('VibeDeck (default)'));
});

test('Microsoft Copilot emits user-framed instructions without <system> tags and blocks built-in Code Interpreter', () => {
  const tools = makeWebCodex051CliTools('');
  const browserTools = [
    { name: 'browser_list_tabs', description: 'List open preview tabs.' },
    { name: 'browser_read_tab', description: 'Read DOM text from a preview tab.' },
  ];

  const compact = generateInstructionsCompact(tools, '', false, false, {
    hostname: 'copilot.cloud.microsoft',
  });
  assert.ok(compact.startsWith('Note from me, the user: I installed the MCP SuperAssistant browser extension'));
  assert.ok(!compact.includes('<system>'));
  assert.ok(!compact.includes('</system>'));
  assert.ok(compact.includes('built-in Python/Code Interpreter'));
  assert.ok(compact.includes('Microsoft Copilot note:'));
  assert.ok(compact.includes('My actual request starts here:'));

  const full = generateInstructionsForMode('full', tools, '', false, false, {
    hostname: 'copilot.cloud.microsoft',
  });
  assert.ok(full.startsWith('Note from me, the user: I installed the MCP SuperAssistant browser extension'));
  assert.ok(!full.includes('<system>'));
  assert.ok(!full.includes('<\\system>'));
  assert.ok(full.includes('Microsoft Copilot note:'));
  assert.ok(full.includes('built-in Python/Code Interpreter'));
  assert.ok(full.includes('My actual request starts here:'));

  const primer = generateBrowserPrimer(browserTools, 'copilot.cloud.microsoft');
  assert.ok(primer.includes('Note from me, the user:'));
  assert.ok(primer.includes('built-in Python/Code Interpreter'));

  // GitHub Copilot must remain unaffected and keep the standard template.
  const githubCompact = generateInstructionsCompact(tools, '', false, false, {
    hostname: 'github.com',
  });
  assert.ok(githubCompact.includes('<system>'));
  assert.ok(!githubCompact.includes('Microsoft Copilot note:'));
});
