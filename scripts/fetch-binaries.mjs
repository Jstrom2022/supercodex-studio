#!/usr/bin/env node
// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * Fetches and SHA256-verifies pinned WebCodex & RTK native binaries from binaries.lock.json.
 * By default only downloads the current host platform/arch to keep local builds lightweight.
 *
 * Usage:
 *   node scripts/fetch-binaries.mjs [--target <platform-arch>] [--force] [--check]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const lockPath = path.join(repoRoot, 'binaries.lock.json');

function parseArgs(argv) {
  const args = {
    target: `${process.platform}-${process.arch}`,
    force: false,
    check: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--force') args.force = true;
    else if (token === '--check') args.check = true;
    else if (token === '--target' && argv[i + 1]) {
      args.target = argv[i + 1];
      i += 1;
    } else if (token.startsWith('--target=')) {
      args.target = token.slice('--target='.length);
    }
  }
  return args;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

async function downloadFile(url, destPath) {
  try {
    execFileSync(
      'curl',
      [
        '-fsSL',
        '--retry',
        '3',
        '--retry-delay',
        '2',
        '-A',
        'SuperCodex-Studio-BinaryFetcher/1.0',
        '-o',
        destPath,
        url,
      ],
      { stdio: 'inherit' },
    );
    return;
  } catch (curlErr) {
    console.warn(
      `[fetch:binaries] curl download failed (${curlErr instanceof Error ? curlErr.message : String(curlErr)}), falling back to fetch...`,
    );
  }

  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'SuperCodex-Studio-BinaryFetcher/1.0' },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }
  const arrayBuf = await res.arrayBuffer();
  fs.writeFileSync(destPath, Buffer.from(arrayBuf));
}

function resolveTarBinary() {
  if (process.platform === 'win32') {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const bsdtar = path.join(systemRoot, 'System32', 'tar.exe');
    if (fs.existsSync(bsdtar)) return bsdtar;
  }
  return 'tar';
}

function extractTarGzWithNode(archivePath, extractDir) {
  const tarBuf = zlib.gunzipSync(fs.readFileSync(archivePath));
  let offset = 0;
  let paxPath = null;

  const readStr = (start, len) => {
    const slice = tarBuf.subarray(start, start + len);
    const nul = slice.indexOf(0);
    return (nul === -1 ? slice : slice.subarray(0, nul)).toString('utf8');
  };

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    if (header.every(b => b === 0)) break;

    const rawName = readStr(offset, 100);
    const prefix = readStr(offset + 345, 155);
    const sizeStr = readStr(offset + 124, 12).trim();
    const size = sizeStr ? parseInt(sizeStr, 8) : 0;
    const typeFlag = String.fromCharCode(header[156] || 48);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    const nextOffset = dataStart + Math.ceil(size / 512) * 512;

    if (typeFlag === 'x') {
      const paxText = tarBuf.subarray(dataStart, dataEnd).toString('utf8');
      for (const line of paxText.split('\n')) {
        const idx = line.indexOf(' path=');
        if (idx !== -1) {
          paxPath = line.slice(idx + ' path='.length);
        }
      }
      offset = nextOffset;
      continue;
    }

    const entryName = paxPath || (prefix ? `${prefix}/${rawName}` : rawName);
    paxPath = null;

    if ((typeFlag === '0' || typeFlag === '\0') && entryName) {
      const normalized = path.posix.normalize(entryName.replace(/\\/g, '/')).replace(/^(\.\.\/)+/, '').replace(/^\/+/, '');
      if (normalized && normalized !== '.' && !normalized.startsWith('..')) {
        const dest = path.resolve(extractDir, normalized);
        if (dest.startsWith(path.resolve(extractDir) + path.sep)) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, tarBuf.subarray(dataStart, dataEnd));
        }
      }
    }

    offset = nextOffset;
  }
}

function extractZipWithNode(archivePath, extractDir) {
  const buf = fs.readFileSync(archivePath);
  const minEocdOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minEocdOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP archive: EOCD record not found');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const resolvedRoot = path.resolve(extractDir);
  let ptr = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory entry at offset ${ptr}`);
    }
    const method = buf.readUInt16LE(ptr + 10);
    const compressedSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOffset = buf.readUInt32LE(ptr + 42);
    const entryName = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (!entryName || entryName.endsWith('/')) continue;

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local file header for "${entryName}"`);
    }
    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawData = buf.subarray(dataStart, dataStart + compressedSize);

    let fileData;
    if (method === 0) {
      fileData = rawData;
    } else if (method === 8) {
      fileData = zlib.inflateRawSync(rawData);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${entryName}"`);
    }

    const normalized = path.posix
      .normalize(entryName.replace(/\\/g, '/'))
      .replace(/^(\.\.\/)+/, '')
      .replace(/^\/+/, '');
    if (normalized && normalized !== '.' && !normalized.startsWith('..')) {
      const dest = path.resolve(extractDir, normalized);
      if (dest.startsWith(resolvedRoot + path.sep)) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, fileData);
      }
    }
  }
}

function extractArchive(archivePath, archiveType, extractDir) {
  fs.mkdirSync(extractDir, { recursive: true });
  const workDir = path.dirname(archivePath);
  const relArchive = path.basename(archivePath);
  const relExtractDir = path.relative(workDir, extractDir).replace(/\\/g, '/') || '.';

  if (archiveType === 'tar.gz') {
    try {
      execFileSync(resolveTarBinary(), ['-xzf', relArchive, '-C', relExtractDir], {
        cwd: workDir,
        stdio: 'inherit',
      });
      if (walkFiles(extractDir).length > 0) return;
      console.warn('[fetch:binaries] system tar produced no files, falling back to Node.js tar.gz extractor...');
    } catch (tarErr) {
      console.warn(
        `[fetch:binaries] system tar extraction failed (${tarErr instanceof Error ? tarErr.message : String(tarErr)}), falling back to Node.js tar.gz extractor...`,
      );
    }
    extractTarGzWithNode(archivePath, extractDir);
    return;
  }
  if (archiveType === 'zip') {
    if (process.platform === 'win32') {
      try {
        execFileSync(resolveTarBinary(), ['-xf', relArchive, '-C', relExtractDir], {
          cwd: workDir,
          stdio: 'inherit',
        });
        if (walkFiles(extractDir).length > 0) return;
        console.warn('[fetch:binaries] tar.exe produced no files for zip, falling back to Node.js zip extractor...');
      } catch (tarErr) {
        console.warn(
          `[fetch:binaries] tar.exe zip extraction failed (${tarErr instanceof Error ? tarErr.message : String(tarErr)}), falling back to Node.js zip extractor...`,
        );
      }
      extractZipWithNode(archivePath, extractDir);
      return;
    }

    try {
      execFileSync('unzip', ['-qo', archivePath, '-d', extractDir], { stdio: 'inherit' });
      if (walkFiles(extractDir).length > 0) return;
      console.warn('[fetch:binaries] unzip produced no files, falling back to Node.js zip extractor...');
    } catch (unzipErr) {
      console.warn(
        `[fetch:binaries] unzip failed (${unzipErr instanceof Error ? unzipErr.message : String(unzipErr)}), falling back to Node.js zip extractor...`,
      );
    }
    extractZipWithNode(archivePath, extractDir);
    return;
  }
  throw new Error(`Unsupported archiveType: ${archiveType}`);
}

function walkFiles(dir) {
  const out = [];
  const visit = current => {
    for (const ent of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) visit(full);
      else if (ent.isFile()) out.push(full);
    }
  };
  visit(dir);
  return out;
}

async function ensureComponent(componentName, spec, target, outDir, { force, check }) {
  const platformSpec = spec.platforms[target];
  if (!platformSpec) {
    throw new Error(`No binary lock entry for ${componentName} on target ${target}`);
  }

  const stampFile = path.join(outDir, `.${componentName}.stamp.json`);
  const allPresent = platformSpec.binaries.every(bin => fs.existsSync(path.join(outDir, bin)));
  if (!force && allPresent && fs.existsSync(stampFile)) {
    try {
      const stamp = JSON.parse(fs.readFileSync(stampFile, 'utf8'));
      if (stamp.version === spec.version && stamp.sha256 === platformSpec.sha256) {
        console.log(`[fetch:binaries] ${componentName} v${spec.version} (${target}) already verified.`);
        return;
      }
    } catch {}
  }

  if (check) {
    throw new Error(`Missing or outdated ${componentName} binaries for ${target} in ${outDir}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `supercodex-bin-${componentName}-`));
  try {
    const ext = platformSpec.archiveType === 'zip' ? '.zip' : '.tar.gz';
    const archivePath = path.join(tmpDir, `${componentName}-${target}${ext}`);
    console.log(`[fetch:binaries] Downloading ${componentName} v${spec.version} for ${target}...`);
    await downloadFile(platformSpec.url, archivePath);

    const actualSha = sha256File(archivePath);
    if (actualSha.toLowerCase() !== platformSpec.sha256.toLowerCase()) {
      throw new Error(
        `SHA256 mismatch for ${componentName} (${target})!\n` +
          `  expected: ${platformSpec.sha256}\n` +
          `  actual:   ${actualSha}\n` +
          `Aborting to prevent supply-chain tampering.`,
      );
    }
    console.log(`[fetch:binaries] Verified SHA256 for ${componentName}: ${actualSha}`);

    const extractDir = path.join(tmpDir, 'extracted');
    extractArchive(archivePath, platformSpec.archiveType, extractDir);

    const extractedFiles = walkFiles(extractDir);
    fs.mkdirSync(outDir, { recursive: true });

    for (const binName of platformSpec.binaries) {
      const found = extractedFiles.find(file => path.basename(file) === binName);
      if (!found) {
        throw new Error(
          `Expected binary "${binName}" not found inside ${componentName} archive. Found: ${extractedFiles.map(f => path.basename(f)).join(', ')}`,
        );
      }
      const dest = path.join(outDir, binName);
      fs.copyFileSync(found, dest);
      if (!target.startsWith('win32-')) {
        fs.chmodSync(dest, 0o755);
      }
      console.log(`[fetch:binaries] Installed ${path.relative(repoRoot, dest)}`);
    }

    // Preserve LICENSE/NOTICE from archive if shipped upstream
    for (const legalFile of extractedFiles) {
      const base = path.basename(legalFile);
      if (/^(?:LICENSE|NOTICE)(?:\..+)?$/i.test(base)) {
        const dest = path.join(outDir, `${componentName}-${base}`);
        fs.copyFileSync(legalFile, dest);
      }
    }

    fs.writeFileSync(
      stampFile,
      JSON.stringify(
        {
          component: componentName,
          version: spec.version,
          target,
          sha256: platformSpec.sha256,
          installedAt: new Date().toISOString(),
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch (cleanupErr) {
      console.warn(
        `[fetch:binaries] Failed to clean temp dir ${tmpDir}: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`,
      );
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const outDir = path.join(repoRoot, 'resources', 'bin', args.target);

  await ensureComponent('webcodex', lock.webcodex, args.target, outDir, args);
  await ensureComponent('rtk', lock.rtk, args.target, outDir, args);
}

main().catch(err => {
  console.error(`[fetch:binaries] ERROR: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
