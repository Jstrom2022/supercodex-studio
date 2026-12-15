#!/usr/bin/env node
// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Generates THIRD_PARTY_NOTICES.txt summarizing:
 * 1. Upstream MCP SuperAssistant (MIT) & MCP SuperAssistant G (GPL-3.0-or-later) attribution
 * 2. Bundled native binaries from binaries.lock.json (WebCodex Apache-2.0, RTK MIT/Apache-2.0)
 * 3. Direct runtime npm dependencies from package.json & node_modules
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptsDir, '..');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readPackageMeta(pkgName) {
  const pkgJsonPath = path.join(repoRoot, 'node_modules', pkgName, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) {
    return { name: pkgName, version: 'unknown', license: 'UNKNOWN', homepage: '' };
  }
  const meta = readJson(pkgJsonPath);
  const license =
    typeof meta.license === 'string'
      ? meta.license
      : meta.license?.type || (Array.isArray(meta.licenses) ? meta.licenses.map(l => l.type).join(' OR ') : 'UNKNOWN');
  const homepage =
    meta.homepage ||
    (typeof meta.repository === 'string' ? meta.repository : meta.repository?.url || '');
  return {
    name: meta.name || pkgName,
    version: meta.version || 'unknown',
    license,
    homepage,
  };
}

function main() {
  const pkg = readJson(path.join(repoRoot, 'package.json'));
  const lock = readJson(path.join(repoRoot, 'binaries.lock.json'));

  const lines = [
    '==============================================================================',
    `THIRD-PARTY SOFTWARE NOTICES AND INFORMATION`,
    `SuperCodex Studio v${pkg.version}`,
    '==============================================================================',
    '',
    'SuperCodex Studio is licensed under the GNU General Public License v3.0 or later',
    '(GPL-3.0-or-later). See LICENSE for the full license text.',
    '',
    '------------------------------------------------------------------------------',
    '1. UPSTREAM PROJECT ATTRIBUTIONS',
    '------------------------------------------------------------------------------',
    '',
    '- MCP SuperAssistant G (GPL-3.0-or-later)',
    '  Copyright (c) 2026 andrewngcanton-gif & contributors',
    '  Chat protocol engine, provenance turn gates, Gemini recovery & site adapters.',
    '',
    '- MCP SuperAssistant (MIT License)',
    '  Copyright (c) 2025 srbhptl39 & contributors',
    '  See LICENSE-UPSTREAM-MIT for the preserved MIT copyright and permission notice.',
    '',
    '- MUSE2API (MIT License)',
    '  Copyright (c) 2026 MUSE2API Authors (https://github.com/czg86389-hub/muse2api)',
    '  Protocol reference for Muse.ai session keepalive, One-Tap renewal, and OpenAI/Anthropic API gateway.',
    '',
    '------------------------------------------------------------------------------',
    '2. BUNDLED NATIVE RUNTIME BINARIES (binaries.lock.json)',
    '------------------------------------------------------------------------------',
    '',
  ];

  const bundleEntries = Object.entries(lock).filter(
    ([key, val]) => key !== 'schemaVersion' && val && typeof val === 'object' && val.platforms,
  );
  for (const [key, info] of bundleEntries) {
    lines.push(`- ${key} v${info.version}`);
    lines.push(`  License: ${info.license || 'Apache-2.0'}`);
    if (info.repository) lines.push(`  Repository: ${info.repository}`);
    const platforms = Object.entries(info.platforms || {});
    for (const [target, tMeta] of platforms) {
      const bins = Array.isArray(tMeta.binaries) ? ` (${tMeta.binaries.join(', ')})` : '';
      lines.push(`  [${target}]${bins} sha256=${tMeta.sha256}`);
    }
    lines.push('');
  }

  lines.push('------------------------------------------------------------------------------');
  lines.push('3. RUNTIME JAVASCRIPT / ELECTRON DEPENDENCIES');
  lines.push('------------------------------------------------------------------------------');
  lines.push('');

  const depNames = Object.keys(pkg.dependencies || {}).sort();
  // Also include Electron runtime explicitly
  const allRuntimeNames = ['electron', ...depNames];

  for (const dep of allRuntimeNames) {
    const meta = readPackageMeta(dep);
    lines.push(`- ${meta.name}@${meta.version} (${meta.license})`);
    if (meta.homepage) {
      lines.push(`  ${meta.homepage}`);
    }
  }

  lines.push('');
  lines.push('==============================================================================');
  lines.push(`Generated deterministically by scripts/generate-notices.mjs`);
  lines.push('==============================================================================');
  lines.push('');

  const outputPath = path.join(repoRoot, 'THIRD_PARTY_NOTICES.txt');
  fs.writeFileSync(outputPath, lines.join('\n'), 'utf8');
  console.log(`Generated ${outputPath} (${allRuntimeNames.length} runtime packages + ${bundleEntries.length} native bundles).`);
}

main();
