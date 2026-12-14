// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ChatProjectFileDropResult,
  ProjectFsEntryDto,
  ProjectFsImportResult,
  ProjectFsImportedItemDto,
  ProjectFsListResult,
  ProjectFsMoveResult,
  ProjectFsMutationResult,
  ProjectFsReadResult,
  ProjectFsSearchMatchDto,
  ProjectFsSearchResult,
  ProjectFsWriteResult,
  WorkspaceProject,
} from '@shared';

export const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_ATTACHMENT_FILE_BYTES = 20 * 1024 * 1024; // 20 MiB
const BINARY_SAMPLE_BYTES = 8192;
const MAX_SEARCH_VISITED = 12_000;
const MAX_IMPORT_ITEMS_PER_DROP = 200;
const MAX_IMPORT_COPY_ENTRIES = 10_000;
const MAX_AUTO_RENAME_ATTEMPTS = 10_000;

const IGNORED_NAMES = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  '.DS_Store',
  'coverage',
  '.gradle',
  'Pods',
  'DerivedData',
]);

const SEARCH_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'coverage',
  '.idea',
  '.gradle',
  'Pods',
  'DerivedData',
]);

const RASTER_IMAGE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
};

const ATTACHMENT_MIME_BY_EXT: Record<string, string> = {
  ...RASTER_IMAGE_MIME,
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.jsonl': 'application/json',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.toml': 'text/plain',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.jsx': 'text/javascript',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.py': 'text/x-python',
  '.go': 'text/plain',
  '.rs': 'text/plain',
  '.java': 'text/plain',
  '.c': 'text/plain',
  '.cpp': 'text/plain',
  '.h': 'text/plain',
  '.hpp': 'text/plain',
  '.sh': 'text/x-shellscript',
  '.sql': 'text/plain',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

function pathExistsSync(targetPath: string): boolean {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Splits an entry name into base stem + extension for auto-numbered conflict resolution.
 * Folders and leading-dot hidden files (e.g. `.env`) append the counter to the full name.
 * If the stem already ends with ` (N)`, increments from `N + 1` to avoid `file (1) (1).txt`.
 */
export function resolveUniqueDestinationName(
  destDirFullPath: string,
  originalName: string,
  isDirectory: boolean,
): { name: string; fullPath: string; renamed: boolean } {
  const initialFull = path.join(destDirFullPath, originalName);
  if (!pathExistsSync(initialFull)) {
    return { name: originalName, fullPath: initialFull, renamed: false };
  }

  let stem = originalName;
  let ext = '';
  if (!isDirectory) {
    const dotIdx = originalName.lastIndexOf('.');
    if (dotIdx > 0) {
      stem = originalName.slice(0, dotIdx);
      ext = originalName.slice(dotIdx);
    }
  }

  let baseStem = stem;
  let startIndex = 1;
  const numbered = /^(.*) \((\d+)\)$/.exec(stem);
  if (numbered && numbered[1] && numbered[2]) {
    const parsed = Number.parseInt(numbered[2], 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      baseStem = numbered[1];
      startIndex = parsed + 1;
    }
  }

  for (let i = startIndex; i < startIndex + MAX_AUTO_RENAME_ATTEMPTS; i += 1) {
    const candidateName = `${baseStem} (${i})${ext}`;
    const candidateFull = path.join(destDirFullPath, candidateName);
    if (!pathExistsSync(candidateFull)) {
      return { name: candidateName, fullPath: candidateFull, renamed: true };
    }
  }

  const fallbackName = `${baseStem} (${Date.now()})${ext}`;
  return {
    name: fallbackName,
    fullPath: path.join(destDirFullPath, fallbackName),
    renamed: true,
  };
}

function normalizePathForBoundary(p: string): string {
  const resolved = path.resolve(p);
  if (process.platform === 'win32') {
    return resolved.replace(/[\\/]+$/, '').toLowerCase();
  }
  return resolved === '/' ? '/' : resolved.replace(/\/+$/, '');
}

function isWithinRoot(realRoot: string, candidate: string): boolean {
  const normRoot = normalizePathForBoundary(realRoot);
  const normCand = normalizePathForBoundary(candidate);
  if (normCand === normRoot) return true;
  const sep = process.platform === 'win32' ? '\\' : '/';
  const prefix = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`;
  return normCand.startsWith(prefix);
}

function toPosixRelative(realRoot: string, fullPath: string): string {
  const rel = path.relative(realRoot, fullPath);
  if (!rel || rel === '.') return '';
  return rel.split(path.sep).join('/');
}

export interface SafeProjectPathResolution {
  ok: boolean;
  realRoot?: string;
  fullPath?: string;
  relativePath?: string;
  error?: string;
}

/**
 * Resolves a project-relative path and enforces strict realpath containment within `projectRoot`.
 * Rejects path traversal (`..`), absolute paths, NUL bytes, and symlink escapes outside the root.
 */
export function resolveSafeProjectPath(
  projectRoot: string,
  rawRelativePath: string,
  opts: { allowMissingLeaf?: boolean } = {},
): SafeProjectPathResolution {
  if (typeof rawRelativePath !== 'string') {
    return { ok: false, error: 'Invalid relative path.' };
  }
  if (rawRelativePath.includes('\0')) {
    return { ok: false, error: 'Path contains illegal NUL character.' };
  }

  let realRoot: string;
  try {
    realRoot = fs.realpathSync(projectRoot);
  } catch {
    return { ok: false, error: `Project directory does not exist: ${projectRoot}` };
  }

  const rawTrimmed = rawRelativePath.trim();
  // Reject explicit absolute or root-anchored paths like "/etc/passwd", "\Windows", or "C:\Windows"
  if (path.isAbsolute(rawTrimmed) || /^[/\\]/.test(rawTrimmed) || /^[a-zA-Z]:/.test(rawTrimmed)) {
    return { ok: false, error: 'Absolute paths are not allowed.' };
  }

  const normalizedInput = rawTrimmed === '.' ? '' : rawTrimmed;
  const candidate = normalizedInput ? path.resolve(realRoot, normalizedInput) : realRoot;

  if (!isWithinRoot(realRoot, candidate)) {
    return { ok: false, error: 'Access denied: path escapes authorized project directory.' };
  }

  // Check realpath when target exists; otherwise validate nearest existing ancestor
  if (fs.existsSync(candidate)) {
    let realTarget: string;
    try {
      realTarget = fs.realpathSync(candidate);
    } catch {
      return { ok: false, error: 'Unable to resolve target path.' };
    }
    if (!isWithinRoot(realRoot, realTarget)) {
      return { ok: false, error: 'Access denied: symlink target escapes authorized project directory.' };
    }
    return {
      ok: true,
      realRoot,
      fullPath: realTarget,
      relativePath: toPosixRelative(realRoot, realTarget),
    };
  }

  if (!opts.allowMissingLeaf) {
    return { ok: false, error: `Path does not exist: ${normalizedInput || '.'}` };
  }

  // Walk upward to verify nearest existing ancestor does not symlink outside root
  let ancestor = path.dirname(candidate);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }

  let realAncestor: string;
  try {
    realAncestor = fs.realpathSync(ancestor);
  } catch {
    return { ok: false, error: 'Unable to resolve parent directory.' };
  }

  if (!isWithinRoot(realRoot, realAncestor)) {
    return { ok: false, error: 'Access denied: parent directory escapes authorized project directory.' };
  }

  const suffix = path.relative(ancestor, candidate);
  const fullPath = path.resolve(realAncestor, suffix);
  if (!isWithinRoot(realRoot, fullPath)) {
    return { ok: false, error: 'Access denied: resolved target escapes authorized project directory.' };
  }

  return {
    ok: true,
    realRoot,
    fullPath,
    relativePath: toPosixRelative(realRoot, fullPath),
  };
}

export function isProjectWriteBlocked(
  project: WorkspaceProject,
  globalReadOnlySafeMode: boolean,
): { blocked: boolean; reason?: string } {
  if (globalReadOnlySafeMode) {
    return {
      blocked: true,
      reason: 'Read-Only Safe Mode is enabled. Disable it in Workspace settings to edit files.',
    };
  }
  if (project.readOnly) {
    return {
      blocked: true,
      reason: `Project "${project.name}" is locked as Read-Only. Unlock it in the project list to edit files.`,
    };
  }
  return { blocked: false };
}

function isProbablyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, BINARY_SAMPLE_BYTES);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function validateRelativeEntryPath(relativePath: string): string | null {
  const trimmed = relativePath.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    return 'Entry path cannot be empty.';
  }
  const segments = trimmed.split(/[/\\]+/).filter(Boolean);
  if (segments.length === 0) return 'Entry path cannot be empty.';
  for (const seg of segments) {
    if (seg === '.' || seg === '..') {
      return 'Entry name cannot contain "." or ".." path segments.';
    }
    if (/[\0\r\n]/.test(seg)) {
      return 'Entry name contains invalid control characters.';
    }
  }
  return null;
}

export function listProjectDirectory(
  project: WorkspaceProject,
  relativePath = '',
  globalReadOnlySafeMode = false,
): ProjectFsListResult {
  const readOnly = globalReadOnlySafeMode || project.readOnly;
  const resolved = resolveSafeProjectPath(project.path, relativePath);
  if (!resolved.ok || !resolved.fullPath || !resolved.realRoot) {
    return {
      ok: false,
      entries: [],
      relativePath,
      readOnly,
      error: resolved.error || 'Failed to resolve directory.',
    };
  }

  let dirStat: fs.Stats;
  try {
    dirStat = fs.statSync(resolved.fullPath);
  } catch (err) {
    return {
      ok: false,
      entries: [],
      relativePath: resolved.relativePath ?? '',
      readOnly,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (!dirStat.isDirectory()) {
    return {
      ok: false,
      entries: [],
      relativePath: resolved.relativePath ?? '',
      readOnly,
      error: 'Target path is not a directory.',
    };
  }

  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(resolved.fullPath, { withFileTypes: true });
  } catch (err) {
    return {
      ok: false,
      entries: [],
      relativePath: resolved.relativePath ?? '',
      readOnly,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const entries: ProjectFsEntryDto[] = [];
  for (const dirent of dirents) {
    const childPath = path.join(resolved.fullPath, dirent.name);
    let stat: fs.Stats;
    try {
      if (dirent.isSymbolicLink()) {
        const realChild = fs.realpathSync(childPath);
        if (!isWithinRoot(resolved.realRoot, realChild)) {
          // Silently hide symlinks pointing outside the authorized project root
          continue;
        }
        stat = fs.statSync(realChild);
      } else {
        stat = fs.lstatSync(childPath);
      }
    } catch {
      // Skip broken symlinks or unreadable entries
      continue;
    }

    const kind: 'file' | 'directory' | null = stat.isDirectory()
      ? 'directory'
      : stat.isFile()
        ? 'file'
        : null;
    if (!kind) continue;

    entries.push({
      name: dirent.name,
      relativePath: toPosixRelative(resolved.realRoot, childPath),
      kind,
      size: kind === 'file' ? stat.size : 0,
      mtimeMs: stat.mtimeMs,
      isIgnored: IGNORED_NAMES.has(dirent.name),
    });
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === 'directory' ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  return {
    ok: true,
    entries,
    relativePath: resolved.relativePath ?? '',
    readOnly,
  };
}

export async function searchProjectFiles(
  project: WorkspaceProject,
  query: string,
  limit = 80,
): Promise<ProjectFsSearchResult> {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return { ok: true, matches: [], truncated: false };
  }

  const resolved = resolveSafeProjectPath(project.path, '');
  if (!resolved.ok || !resolved.realRoot) {
    return { ok: false, matches: [], truncated: false, error: resolved.error };
  }

  const realRoot = resolved.realRoot;
  const maxResults = Math.max(1, Math.min(200, Math.round(limit)));
  const queue: string[] = [realRoot];
  const scored: Array<{ match: ProjectFsSearchMatchDto; rank: number }> = [];
  let visited = 0;
  let truncated = false;

  while (queue.length > 0) {
    const dir = queue.shift()!;
    let dirents: fs.Dirent[];
    try {
      dirents = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of dirents) {
      visited += 1;
      if (visited > MAX_SEARCH_VISITED) {
        truncated = true;
        break;
      }

      if (dirent.isSymbolicLink()) continue;

      const full = path.join(dir, dirent.name);
      const rel = toPosixRelative(realRoot, full);
      const nameLower = dirent.name.toLowerCase();
      const relLower = rel.toLowerCase();

      if (dirent.isDirectory()) {
        if (!SEARCH_SKIP_DIRS.has(dirent.name)) {
          queue.push(full);
        }
        if (nameLower.includes(needle) || relLower.includes(needle)) {
          const rank = nameLower === needle ? 1 : nameLower.startsWith(needle) ? 2 : 4;
          scored.push({ match: { name: dirent.name, relativePath: rel, kind: 'directory' }, rank });
        }
      } else if (dirent.isFile()) {
        if (nameLower.includes(needle) || relLower.includes(needle)) {
          const rank =
            nameLower === needle
              ? 0
              : nameLower.startsWith(needle)
                ? 1
                : nameLower.includes(needle)
                  ? 2
                  : 3;
          scored.push({ match: { name: dirent.name, relativePath: rel, kind: 'file' }, rank });
        }
      }

      if (scored.length >= maxResults * 3) {
        truncated = true;
        break;
      }
    }

    if (truncated) break;
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.match.relativePath.length !== b.match.relativePath.length) {
      return a.match.relativePath.length - b.match.relativePath.length;
    }
    return a.match.relativePath.localeCompare(b.match.relativePath, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
  });

  const finalMatches = scored.slice(0, maxResults).map(item => item.match);
  return {
    ok: true,
    matches: finalMatches,
    truncated: truncated || scored.length > maxResults,
  };
}

export function readProjectFile(
  project: WorkspaceProject,
  relativePath: string,
  globalReadOnlySafeMode = false,
): ProjectFsReadResult {
  const readOnly = globalReadOnlySafeMode || project.readOnly;
  const resolved = resolveSafeProjectPath(project.path, relativePath);
  if (!resolved.ok || !resolved.fullPath) {
    return {
      ok: false,
      relativePath,
      readOnly,
      error: resolved.error || 'Failed to resolve file path.',
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved.fullPath);
  } catch (err) {
    return {
      ok: false,
      relativePath: resolved.relativePath ?? relativePath,
      readOnly,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (!stat.isFile()) {
    return {
      ok: false,
      relativePath: resolved.relativePath ?? relativePath,
      readOnly,
      error: 'Target path is not a regular file.',
    };
  }

  const ext = path.extname(resolved.fullPath).toLowerCase();
  const imageMime = RASTER_IMAGE_MIME[ext];
  if (imageMime) {
    if (stat.size > MAX_IMAGE_FILE_BYTES) {
      return {
        ok: true,
        relativePath: resolved.relativePath ?? relativePath,
        kind: 'too-large',
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        readOnly: true,
      };
    }
    try {
      const buf = fs.readFileSync(resolved.fullPath);
      return {
        ok: true,
        relativePath: resolved.relativePath ?? relativePath,
        kind: 'image',
        mimeType: imageMime,
        content: `data:${imageMime};base64,${buf.toString('base64')}`,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        readOnly: true,
      };
    } catch (err) {
      return {
        ok: false,
        relativePath: resolved.relativePath ?? relativePath,
        readOnly: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  if (stat.size > MAX_TEXT_FILE_BYTES) {
    return {
      ok: true,
      relativePath: resolved.relativePath ?? relativePath,
      kind: 'too-large',
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      readOnly: true,
    };
  }

  let buf: Buffer;
  try {
    buf = fs.readFileSync(resolved.fullPath);
  } catch (err) {
    return {
      ok: false,
      relativePath: resolved.relativePath ?? relativePath,
      readOnly,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (isProbablyBinary(buf)) {
    return {
      ok: true,
      relativePath: resolved.relativePath ?? relativePath,
      kind: 'binary',
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      readOnly: true,
    };
  }

  return {
    ok: true,
    relativePath: resolved.relativePath ?? relativePath,
    kind: 'text',
    content: buf.toString('utf8'),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    readOnly,
  };
}

function atomicWritePreservingMode(filePath: string, content: string, mode: number): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.supercodex-edit-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, 'w', mode);
  try {
    fs.writeSync(fd, content, 0, 'utf8');
    fs.fsyncSync(fd);
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    throw err;
  }
  fs.closeSync(fd);
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    // ignore on platforms without POSIX chmod support
  }
}

export function writeProjectFile(
  project: WorkspaceProject,
  relativePath: string,
  content: string,
  opts: { expectedMtimeMs?: number; force?: boolean; globalReadOnlySafeMode?: boolean } = {},
): ProjectFsWriteResult {
  const writeCheck = isProjectWriteBlocked(project, Boolean(opts.globalReadOnlySafeMode));
  if (writeCheck.blocked) {
    return { ok: false, relativePath, error: writeCheck.reason };
  }

  if (typeof content !== 'string') {
    return { ok: false, relativePath, error: 'File content must be a string.' };
  }

  if (Buffer.byteLength(content, 'utf8') > MAX_TEXT_FILE_BYTES) {
    return { ok: false, relativePath, error: 'File content exceeds the 2 MiB editor limit.' };
  }

  const resolved = resolveSafeProjectPath(project.path, relativePath, { allowMissingLeaf: true });
  if (!resolved.ok || !resolved.fullPath) {
    return { ok: false, relativePath, error: resolved.error || 'Failed to resolve target file.' };
  }

  let existingMode = 0o644;
  if (fs.existsSync(resolved.fullPath)) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(resolved.fullPath);
    } catch (err) {
      return {
        ok: false,
        relativePath: resolved.relativePath ?? relativePath,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (!stat.isFile()) {
      return {
        ok: false,
        relativePath: resolved.relativePath ?? relativePath,
        error: 'Cannot write to a directory.',
      };
    }

    existingMode = stat.mode & 0o777;

    if (
      !opts.force &&
      typeof opts.expectedMtimeMs === 'number' &&
      Number.isFinite(opts.expectedMtimeMs) &&
      Math.abs(stat.mtimeMs - opts.expectedMtimeMs) > 1
    ) {
      return {
        ok: false,
        relativePath: resolved.relativePath ?? relativePath,
        conflict: true,
        diskMtimeMs: stat.mtimeMs,
        error: 'File has changed on disk since you opened it.',
      };
    }
  }

  try {
    atomicWritePreservingMode(resolved.fullPath, content, existingMode || 0o644);
    const nextStat = fs.statSync(resolved.fullPath);
    return {
      ok: true,
      relativePath: resolved.relativePath ?? relativePath,
      mtimeMs: nextStat.mtimeMs,
      size: nextStat.size,
    };
  } catch (err) {
    return {
      ok: false,
      relativePath: resolved.relativePath ?? relativePath,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function createProjectEntry(
  project: WorkspaceProject,
  relativePath: string,
  kind: 'file' | 'directory',
  globalReadOnlySafeMode = false,
): ProjectFsMutationResult {
  const writeCheck = isProjectWriteBlocked(project, globalReadOnlySafeMode);
  if (writeCheck.blocked) {
    return { ok: false, error: writeCheck.reason };
  }

  const nameError = validateRelativeEntryPath(relativePath);
  if (nameError) {
    return { ok: false, error: nameError };
  }

  const resolved = resolveSafeProjectPath(project.path, relativePath, { allowMissingLeaf: true });
  if (!resolved.ok || !resolved.fullPath) {
    return { ok: false, error: resolved.error };
  }

  if (fs.existsSync(resolved.fullPath)) {
    return { ok: false, error: `Path already exists: ${resolved.relativePath}` };
  }

  try {
    if (kind === 'directory') {
      fs.mkdirSync(resolved.fullPath, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(resolved.fullPath), { recursive: true });
      const fd = fs.openSync(resolved.fullPath, 'wx', 0o644);
      fs.closeSync(fd);
    }
    return { ok: true, relativePath: resolved.relativePath };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function renameProjectEntry(
  project: WorkspaceProject,
  oldRelativePath: string,
  newRelativePath: string,
  globalReadOnlySafeMode = false,
): ProjectFsMutationResult {
  const writeCheck = isProjectWriteBlocked(project, globalReadOnlySafeMode);
  if (writeCheck.blocked) {
    return { ok: false, error: writeCheck.reason };
  }

  const oldNameErr = validateRelativeEntryPath(oldRelativePath);
  if (oldNameErr) return { ok: false, error: oldNameErr };
  const newNameErr = validateRelativeEntryPath(newRelativePath);
  if (newNameErr) return { ok: false, error: newNameErr };

  const oldResolved = resolveSafeProjectPath(project.path, oldRelativePath);
  if (!oldResolved.ok || !oldResolved.fullPath || !oldResolved.relativePath) {
    return { ok: false, error: oldResolved.error || 'Source path does not exist.' };
  }

  const newResolved = resolveSafeProjectPath(project.path, newRelativePath, { allowMissingLeaf: true });
  if (!newResolved.ok || !newResolved.fullPath || !newResolved.relativePath) {
    return { ok: false, error: newResolved.error || 'Invalid destination path.' };
  }

  if (oldResolved.fullPath === newResolved.fullPath) {
    return { ok: true, relativePath: newResolved.relativePath };
  }

  // Prevent moving a directory inside itself or one of its descendants
  try {
    if (
      fs.statSync(oldResolved.fullPath).isDirectory() &&
      isWithinRoot(oldResolved.fullPath, newResolved.fullPath)
    ) {
      return { ok: false, error: 'Cannot move a folder into itself or one of its subfolders.' };
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const caseOnlyChange =
    oldResolved.fullPath.toLowerCase() === newResolved.fullPath.toLowerCase();
  if (!caseOnlyChange && fs.existsSync(newResolved.fullPath)) {
    return { ok: false, error: `Destination already exists: ${newResolved.relativePath}` };
  }

  try {
    fs.mkdirSync(path.dirname(newResolved.fullPath), { recursive: true });
    fs.renameSync(oldResolved.fullPath, newResolved.fullPath);
    return { ok: true, relativePath: newResolved.relativePath };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function moveProjectEntry(
  project: WorkspaceProject,
  sourceRelativePath: string,
  targetDirRelativePath: string,
  globalReadOnlySafeMode = false,
): ProjectFsMoveResult {
  const writeCheck = isProjectWriteBlocked(project, globalReadOnlySafeMode);
  if (writeCheck.blocked) {
    return { ok: false, error: writeCheck.reason };
  }

  const sourceNameErr = validateRelativeEntryPath(sourceRelativePath);
  if (sourceNameErr) return { ok: false, error: sourceNameErr };

  const normalizedTargetDir = typeof targetDirRelativePath === 'string' ? targetDirRelativePath.trim() : '';
  if (normalizedTargetDir) {
    const targetNameErr = validateRelativeEntryPath(normalizedTargetDir);
    if (targetNameErr) return { ok: false, error: targetNameErr };
  }

  const sourceResolved = resolveSafeProjectPath(project.path, sourceRelativePath);
  if (!sourceResolved.ok || !sourceResolved.fullPath || !sourceResolved.realRoot || !sourceResolved.relativePath) {
    return { ok: false, error: sourceResolved.error || 'Source path does not exist.' };
  }

  const targetDirResolved = resolveSafeProjectPath(project.path, normalizedTargetDir);
  if (!targetDirResolved.ok || !targetDirResolved.fullPath || !targetDirResolved.realRoot) {
    return { ok: false, error: targetDirResolved.error || 'Destination folder does not exist.' };
  }

  let sourceStat: fs.Stats;
  let targetDirStat: fs.Stats;
  try {
    sourceStat = fs.lstatSync(sourceResolved.fullPath);
    targetDirStat = fs.statSync(targetDirResolved.fullPath);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  if (!targetDirStat.isDirectory()) {
    return { ok: false, error: 'Destination path is not a folder.' };
  }

  // Dropping onto the same parent directory is a harmless no-op (never create a "(1)" duplicate)
  if (
    normalizePathForBoundary(path.dirname(sourceResolved.fullPath)) ===
    normalizePathForBoundary(targetDirResolved.fullPath)
  ) {
    return {
      ok: true,
      oldRelativePath: sourceResolved.relativePath,
      relativePath: sourceResolved.relativePath,
      renamed: false,
      noop: true,
    };
  }

  if (sourceStat.isDirectory() && isWithinRoot(sourceResolved.fullPath, targetDirResolved.fullPath)) {
    return { ok: false, error: 'Cannot move a folder into itself or one of its subfolders.' };
  }

  const baseName = path.basename(sourceResolved.fullPath);
  const uniqueDest = resolveUniqueDestinationName(
    targetDirResolved.fullPath,
    baseName,
    sourceStat.isDirectory(),
  );

  if (!isWithinRoot(sourceResolved.realRoot, uniqueDest.fullPath)) {
    return { ok: false, error: 'Access denied: destination escapes authorized project directory.' };
  }

  try {
    fs.renameSync(sourceResolved.fullPath, uniqueDest.fullPath);
    return {
      ok: true,
      oldRelativePath: sourceResolved.relativePath,
      relativePath: toPosixRelative(sourceResolved.realRoot, uniqueDest.fullPath),
      renamed: uniqueDest.renamed,
      noop: false,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function copyDirectorySafely(srcDir: string, destDir: string, budget: { copied: number }): void {
  budget.copied += 1;
  if (budget.copied > MAX_IMPORT_COPY_ENTRIES) {
    throw new Error(`Import exceeded the safety limit of ${MAX_IMPORT_COPY_ENTRIES} files/folders.`);
  }
  fs.mkdirSync(destDir, { recursive: true });
  const dirents = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const dirent of dirents) {
    // Skip symbolic links & special device nodes inside imported directories to avoid loops or escapes
    if (dirent.isSymbolicLink()) continue;
    const childSrc = path.join(srcDir, dirent.name);
    const childDest = path.join(destDir, dirent.name);
    if (dirent.isDirectory()) {
      copyDirectorySafely(childSrc, childDest, budget);
    } else if (dirent.isFile()) {
      budget.copied += 1;
      if (budget.copied > MAX_IMPORT_COPY_ENTRIES) {
        throw new Error(`Import exceeded the safety limit of ${MAX_IMPORT_COPY_ENTRIES} files/folders.`);
      }
      fs.copyFileSync(childSrc, childDest);
    }
  }
}

export function importExternalEntries(
  project: WorkspaceProject,
  sourcePaths: string[],
  targetDirRelativePath: string,
  globalReadOnlySafeMode = false,
): ProjectFsImportResult {
  const writeCheck = isProjectWriteBlocked(project, globalReadOnlySafeMode);
  if (writeCheck.blocked) {
    return { ok: false, imported: [], errors: [writeCheck.reason || 'Write blocked.'] };
  }

  if (!Array.isArray(sourcePaths) || sourcePaths.length === 0) {
    return { ok: false, imported: [], errors: ['No source files provided for import.'] };
  }

  const normalizedTargetDir = typeof targetDirRelativePath === 'string' ? targetDirRelativePath.trim() : '';
  if (normalizedTargetDir) {
    const targetNameErr = validateRelativeEntryPath(normalizedTargetDir);
    if (targetNameErr) return { ok: false, imported: [], errors: [targetNameErr] };
  }

  const targetDirResolved = resolveSafeProjectPath(project.path, normalizedTargetDir);
  if (!targetDirResolved.ok || !targetDirResolved.fullPath || !targetDirResolved.realRoot) {
    return {
      ok: false,
      imported: [],
      errors: [targetDirResolved.error || 'Destination folder does not exist.'],
    };
  }

  let targetDirStat: fs.Stats;
  try {
    targetDirStat = fs.statSync(targetDirResolved.fullPath);
  } catch (err) {
    return {
      ok: false,
      imported: [],
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }

  if (!targetDirStat.isDirectory()) {
    return { ok: false, imported: [], errors: ['Destination path is not a folder.'] };
  }

  const uniqueSources = Array.from(
    new Set(
      sourcePaths
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0 && !p.includes('\0'))
        .map(p => p.trim()),
    ),
  );

  if (uniqueSources.length === 0) {
    return { ok: false, imported: [], errors: ['No valid file paths were provided.'] };
  }

  const errors: string[] = [];
  if (uniqueSources.length > MAX_IMPORT_ITEMS_PER_DROP) {
    errors.push(`Too many items dropped at once (limit: ${MAX_IMPORT_ITEMS_PER_DROP}).`);
  }

  const imported: ProjectFsImportedItemDto[] = [];
  const budget = { copied: 0 };

  for (const rawSource of uniqueSources.slice(0, MAX_IMPORT_ITEMS_PER_DROP)) {
    if (!path.isAbsolute(rawSource)) {
      errors.push(`Ignored non-absolute source path: ${rawSource}`);
      continue;
    }

    let realSource: string;
    let stat: fs.Stats;
    try {
      realSource = fs.realpathSync(rawSource);
      stat = fs.statSync(realSource);
    } catch {
      errors.push(`Source does not exist or is unreadable: ${path.basename(rawSource) || rawSource}`);
      continue;
    }

    const baseName = path.basename(rawSource) || path.basename(realSource);
    if (!baseName || baseName === '.' || baseName === '..') {
      errors.push(`Cannot import root or invalid entry: ${rawSource}`);
      continue;
    }

    const isDir = stat.isDirectory();
    if (!isDir && !stat.isFile()) {
      errors.push(`Unsupported file type: ${baseName}`);
      continue;
    }

    // Prevent infinite recursion when importing a directory into itself or any of its descendants
    if (isDir && isWithinRoot(realSource, targetDirResolved.fullPath)) {
      errors.push(`Cannot import folder "${baseName}" into itself or one of its subfolders.`);
      continue;
    }

    const uniqueDest = resolveUniqueDestinationName(targetDirResolved.fullPath, baseName, isDir);
    if (!isWithinRoot(targetDirResolved.realRoot, uniqueDest.fullPath)) {
      errors.push(`Access denied: destination escapes authorized project directory (${baseName}).`);
      continue;
    }

    try {
      if (isDir) {
        copyDirectorySafely(realSource, uniqueDest.fullPath, budget);
      } else {
        budget.copied += 1;
        if (budget.copied > MAX_IMPORT_COPY_ENTRIES) {
          throw new Error(`Import exceeded the safety limit of ${MAX_IMPORT_COPY_ENTRIES} files/folders.`);
        }
        fs.copyFileSync(realSource, uniqueDest.fullPath);
      }
      imported.push({
        sourceName: baseName,
        relativePath: toPosixRelative(targetDirResolved.realRoot, uniqueDest.fullPath),
        kind: isDir ? 'directory' : 'file',
        renamed: uniqueDest.renamed,
      });
    } catch (err) {
      // Clean up partial directory copy if budget overflowed or I/O failed mid-way
      if (isDir && pathExistsSync(uniqueDest.fullPath)) {
        try {
          fs.rmSync(uniqueDest.fullPath, { recursive: true, force: true });
        } catch {
          // ignore cleanup failure
        }
      }
      errors.push(`${baseName}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    ok: imported.length > 0,
    imported,
    errors,
  };
}

export function readProjectFileForAttachment(
  project: WorkspaceProject,
  relativePath: string,
): ChatProjectFileDropResult {
  const nameErr = validateRelativeEntryPath(relativePath);
  if (nameErr) return { ok: false, error: nameErr };

  const resolved = resolveSafeProjectPath(project.path, relativePath);
  if (!resolved.ok || !resolved.fullPath || !resolved.relativePath) {
    return { ok: false, error: resolved.error || 'Target path does not exist.' };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved.fullPath);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const name = path.basename(resolved.fullPath);
  if (stat.isDirectory()) {
    return {
      ok: true,
      projectName: project.name,
      relativePath: resolved.relativePath,
      name,
      kind: 'directory',
    };
  }

  if (!stat.isFile()) {
    return { ok: false, error: 'Target path is not a regular file or folder.' };
  }

  if (stat.size > MAX_ATTACHMENT_FILE_BYTES) {
    return {
      ok: true,
      projectName: project.name,
      relativePath: resolved.relativePath,
      name,
      kind: 'file',
      tooLarge: true,
      size: stat.size,
    };
  }

  let buf: Buffer;
  try {
    buf = fs.readFileSync(resolved.fullPath);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const ext = path.extname(resolved.fullPath).toLowerCase();
  const mimeType =
    ATTACHMENT_MIME_BY_EXT[ext] ?? (isProbablyBinary(buf) ? 'application/octet-stream' : 'text/plain');

  return {
    ok: true,
    projectName: project.name,
    relativePath: resolved.relativePath,
    name,
    kind: 'file',
    mimeType,
    bytesBase64: buf.toString('base64'),
    size: stat.size,
  };
}

export async function deleteProjectEntry(
  project: WorkspaceProject,
  relativePath: string,
  trashItem: (fullPath: string) => Promise<void>,
  globalReadOnlySafeMode = false,
): Promise<ProjectFsMutationResult> {
  const writeCheck = isProjectWriteBlocked(project, globalReadOnlySafeMode);
  if (writeCheck.blocked) {
    return { ok: false, error: writeCheck.reason };
  }

  const nameErr = validateRelativeEntryPath(relativePath);
  if (nameErr) return { ok: false, error: nameErr };

  const resolved = resolveSafeProjectPath(project.path, relativePath);
  if (!resolved.ok || !resolved.fullPath || !resolved.relativePath) {
    return { ok: false, error: resolved.error || 'Target path does not exist.' };
  }

  try {
    await trashItem(resolved.fullPath);
    return { ok: true, relativePath: resolved.relativePath };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
