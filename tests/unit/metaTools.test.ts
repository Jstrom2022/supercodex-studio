// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  buildUnknownToolError,
  compactInputSchema,
  executeMetaTool,
  GET_TOOL_SCHEMA,
  resolveMetaToolName,
  TOOL_LOOKUP,
} from '@chat-engine/core/metaTools';

const sampleTools = [
  {
    name: 'webcodex.run_shell',
    description: 'Run shell grammar or a short related command chain. ' + 'x'.repeat(240),
    input_schema: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Configured project id.' },
        command: { type: 'string', description: 'Shell command. ' + 'y'.repeat(200) },
        _wc: {
          type: 'object',
          properties: { ack: { type: 'array' }, reply: { type: 'object' } },
        },
      },
      required: ['project', 'command', '_wc'],
    },
  },
  {
    name: 'webcodex.find_definition',
    description: 'Locate symbol definitions in a project.',
    input_schema: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'] },
  },
];

test('compactInputSchema strips internal _wc keys and clamps long descriptions', () => {
  const compacted = compactInputSchema(sampleTools[0].input_schema) as any;
  assert.equal('_wc' in compacted.properties, false);
  assert.deepEqual(compacted.required, ['project', 'command']);
  assert.ok(compacted.properties.command.description.length <= 140);
});

test('executeMetaTool get_tool_schema returns single-line JSON without _wc', () => {
  const res = executeMetaTool(GET_TOOL_SCHEMA, { names: ['webcodex.run_shell'] }, sampleTools);
  const text = res.content[0].text;
  assert.ok(!text.includes('\n  '));
  assert.ok(!text.includes('"_wc"'));
  const parsed = JSON.parse(text);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, 'webcodex.run_shell');
  assert.ok(parsed[0].description.length <= 180);
});

test('executeMetaTool tool_lookup supports empty query and multi-token search', () => {
  const all = executeMetaTool(TOOL_LOOKUP, { query: '' }, sampleTools).content[0].text;
  assert.ok(all.includes('webcodex.run_shell'));
  assert.ok(all.includes('webcodex.find_definition'));

  const hit = executeMetaTool(TOOL_LOOKUP, { query: 'symbol definitions' }, sampleTools).content[0].text;
  assert.ok(hit.includes('webcodex.find_definition'));
  assert.ok(!hit.includes('webcodex.run_shell'));
});

test('buildUnknownToolError intercepts hallucinated WebCodex edit tools with self-healing guidance', () => {
  const wcTools = [
    { name: 'webcodex.list_projects', description: 'List projects.' },
    { name: 'webcodex.search_project_texts', description: 'Search text.' },
    { name: 'webcodex.read_files', description: 'Read files.' },
    { name: 'webcodex.run_shell', description: 'Run shell.' },
    { name: 'webcodex.edit_project_files', description: 'Edit files.' },
    { name: 'other.ping', description: 'Ping another server.' },
  ];
  const enabled = new Set(wcTools.filter(t => t.name !== 'webcodex.edit_project_files').map(t => t.name));

  const err = buildUnknownToolError('webcodex.edit_file', wcTools, enabled, false);
  assert.ok(err);
  assert.ok(err.includes('Unknown tool "webcodex.edit_file"'));
  assert.ok(err.includes('Do NOT stop or ask the user to refresh tools/list'));
  assert.ok(err.includes('For file edits, use "webcodex.run_shell"'));
  assert.ok(!err.includes('webcodex.edit_project_files'));
  assert.ok(!err.includes('other.ping'));
  assert.ok(err.includes('webcodex.list_projects'));
});

test('resolveMetaToolName normalizes mistakenly prefixed meta-tools without hijacking advertised tools', () => {
  assert.equal(resolveMetaToolName(GET_TOOL_SCHEMA, sampleTools), GET_TOOL_SCHEMA);
  assert.equal(resolveMetaToolName(TOOL_LOOKUP, sampleTools), TOOL_LOOKUP);
  assert.equal(resolveMetaToolName('webcodex.get_tool_schema', sampleTools), GET_TOOL_SCHEMA);
  assert.equal(resolveMetaToolName('mcp__webcodex__get_tool_schema', sampleTools), GET_TOOL_SCHEMA);
  assert.equal(resolveMetaToolName('webcodex.tool_lookup', sampleTools), TOOL_LOOKUP);
  assert.equal(resolveMetaToolName('mcp__webcodex__tool_lookup', sampleTools), TOOL_LOOKUP);
  assert.equal(resolveMetaToolName('.get_tool_schema', sampleTools), null);
  assert.equal(resolveMetaToolName('webcodex.run_shell', sampleTools), null);

  const withRealPrefixed = [...sampleTools, { name: 'srv.get_tool_schema', description: 'Server tool.' }];
  assert.equal(resolveMetaToolName('srv.get_tool_schema', withRealPrefixed), null);
});
