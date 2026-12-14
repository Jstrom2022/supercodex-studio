#!/usr/bin/env node
// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Merges multi-platform artifact directories downloaded in GitHub Actions into
 * a single flat output directory, combining multiple latest-mac.yml manifests
 * (e.g. from mac-arm64 and mac-x64 jobs) so electron-updater works for all arches.
 *
 * Usage:
 *   node scripts/merge-release-artifacts.mjs <inputDir> <outputDir>
 */

import fs from 'node:fs';
import path from 'node:path';

function parseUpdaterYaml(content) {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const meta = {};
  const files = [];
  let inFiles = false;
  let currentEntry = null;

  for (const line of lines) {
    if (!line.trim()) continue;
    if (!line.startsWith(' ') && !line.startsWith('\t')) {
      inFiles = false;
      currentEntry = null;
      if (line.trim() === 'files:') {
        inFiles = true;
        continue;
      }
      const sep = line.indexOf(':');
      if (sep !== -1) {
        meta[line.slice(0, sep).trim()] = line.slice(sep + 1).trim();
      }
      continue;
    }

    if (inFiles) {
      const trimmed = line.trim();
      if (trimmed.startsWith('- ')) {
        currentEntry = {};
        files.push(currentEntry);
        const rest = trimmed.slice(2);
        const sep = rest.indexOf(':');
        if (sep !== -1) {
          currentEntry[rest.slice(0, sep).trim()] = rest.slice(sep + 1).trim();
        }
      } else if (currentEntry) {
        const sep = trimmed.indexOf(':');
        if (sep !== -1) {
          currentEntry[trimmed.slice(0, sep).trim()] = trimmed.slice(sep + 1).trim();
        }
      }
    }
  }

  return { meta, files };
}

function serializeUpdaterYaml(meta, files) {
  const out = [];
  if (meta.version) out.push(`version: ${meta.version}`);
  out.push('files:');
  for (const entry of files) {
    const keys = Object.keys(entry);
    const ordered = ['url', 'sha512', 'size', ...keys.filter(k => k !== 'url' && k !== 'sha512' && k !== 'size')].filter(
      k => entry[k] !== undefined,
    );
    ordered.forEach((key, idx) => {
      const prefix = idx === 0 ? '  - ' : '    ';
      out.push(`${prefix}${key}: ${entry[key]}`);
    });
  }
  if (meta.path) out.push(`path: ${meta.path}`);
  if (meta.sha512) out.push(`sha512: ${meta.sha512}`);
  if (meta.releaseDate) out.push(`releaseDate: ${meta.releaseDate}`);
  return out.join('\n') + '\n';
}

function mergeMacYamlContents(contents) {
  const parsedList = contents.map(parseUpdaterYaml);
  const mergedMeta = { ...parsedList[0].meta };
  const seenUrls = new Set();
  const mergedFiles = [];

  for (const parsed of parsedList) {
    for (const file of parsed.files) {
      if (!file.url || seenUrls.has(file.url)) continue;
      seenUrls.add(file.url);
      mergedFiles.push(file);
    }
    if (parsed.meta.releaseDate && (!mergedMeta.releaseDate || parsed.meta.releaseDate > mergedMeta.releaseDate)) {
      mergedMeta.releaseDate = parsed.meta.releaseDate;
    }
  }

  // Keep .zip entries before .dmg (matching electron-builder's updateInfoBuilder convention)
  mergedFiles.sort((a, b) => {
    const aIsZip = a.url.endsWith('.zip') ? 0 : 1;
    const bIsZip = b.url.endsWith('.zip') ? 0 : 1;
    if (aIsZip !== bIsZip) return aIsZip - bIsZip;
    return a.url.localeCompare(b.url);
  });

  if (mergedFiles.length > 0) {
    mergedMeta.path = mergedFiles[0].url;
    if (mergedFiles[0].sha512) {
      mergedMeta.sha512 = mergedFiles[0].sha512;
    }
  }

  return serializeUpdaterYaml(mergedMeta, mergedFiles);
}

function walkFiles(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full));
    else if (ent.isFile()) out.push(full);
  }
  return out;
}

function main() {
  const [inputDir, outputDir] = process.argv.slice(2);
  if (!inputDir || !outputDir) {
    console.error('Usage: node scripts/merge-release-artifacts.mjs <inputDir> <outputDir>');
    process.exit(1);
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const allFiles = walkFiles(inputDir);
  const macYamlContents = [];

  for (const filePath of allFiles) {
    const base = path.basename(filePath);
    if (base === 'latest-mac.yml') {
      macYamlContents.push(fs.readFileSync(filePath, 'utf8'));
      continue;
    }
    const dest = path.join(outputDir, base);
    fs.copyFileSync(filePath, dest);
  }

  if (macYamlContents.length === 1) {
    fs.writeFileSync(path.join(outputDir, 'latest-mac.yml'), macYamlContents[0], 'utf8');
  } else if (macYamlContents.length > 1) {
    const merged = mergeMacYamlContents(macYamlContents);
    fs.writeFileSync(path.join(outputDir, 'latest-mac.yml'), merged, 'utf8');
    console.log(`[merge-release-artifacts] Merged ${macYamlContents.length} latest-mac.yml manifests.`);
  }

  const finalFiles = fs.readdirSync(outputDir).sort();
  console.log(`[merge-release-artifacts] Prepared ${finalFiles.length} release files in ${outputDir}:`);
  for (const f of finalFiles) {
    console.log(`  - ${f}`);
  }
}

main();
