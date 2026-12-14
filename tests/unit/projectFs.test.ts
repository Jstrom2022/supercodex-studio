// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WorkspaceProject } from '@shared';
import {
  createProjectEntry,
  deleteProjectEntry,
  importExternalEntries,
  listProjectDirectory,
  MAX_ATTACHMENT_FILE_BYTES,
  MAX_TEXT_FILE_BYTES,
  moveProjectEntry,
  readProjectFile,
  readProjectFileForAttachment,
  renameProjectEntry,
  resolveSafeProjectPath,
  resolveUniqueDestinationName,
  searchProjectFiles,
  writeProjectFile,
} from '@main/workspace/project-fs';

describe('Main Process Project Filesystem Sandbox (project-fs)', () => {
  let tmpRoot: string;
  let projectDir: string;
  let outsideDir: string;
  let project: WorkspaceProject;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-proj-fs-'));
    projectDir = path.join(tmpRoot, 'my-repo');
    outsideDir = path.join(tmpRoot, 'outside-secret');
    fs.mkdirSync(path.join(projectDir, 'src', 'utils'), { recursive: true });
    fs.mkdirSync(path.join(projectDir, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    fs.writeFileSync(path.join(projectDir, 'README.md'), '# Hello Repo\n', 'utf8');
    fs.writeFileSync(path.join(projectDir, 'src', 'index.ts'), 'export const x = 1;\n', 'utf8');
    fs.writeFileSync(path.join(projectDir, 'src', 'utils', 'math.ts'), 'export const add = (a: number, b: number) => a + b;\n', 'utf8');
    fs.writeFileSync(path.join(projectDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET', 'utf8');

    project = {
      id: 'proj-test',
      name: 'my-repo',
      path: fs.realpathSync(projectDir),
      isDefault: true,
      readOnly: false,
      addedAt: new Date().toISOString(),
    };
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });

  it('blocks path traversal, absolute paths, NUL bytes, and symlink escapes', () => {
    expect(resolveSafeProjectPath(project.path, '../outside-secret/secret.txt').ok).toBe(false);
    expect(resolveSafeProjectPath(project.path, '/etc/passwd').ok).toBe(false);
    expect(resolveSafeProjectPath(project.path, '\\Windows\\System32').ok).toBe(false);
    expect(resolveSafeProjectPath(project.path, 'src/index.ts\0.png').ok).toBe(false);

    // Symlink inside project pointing to outside file MUST be rejected
    const escapeLink = path.join(projectDir, 'escape.txt');
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), escapeLink);
    expect(resolveSafeProjectPath(project.path, 'escape.txt').ok).toBe(false);
    expect(readProjectFile(project, 'escape.txt').ok).toBe(false);

    // Symlink directory pointing outside MUST be rejected even for new file creation
    const escapeDirLink = path.join(projectDir, 'escape-dir');
    fs.symlinkSync(outsideDir, escapeDirLink, process.platform === 'win32' ? 'junction' : 'dir');
    expect(
      resolveSafeProjectPath(project.path, 'escape-dir/pwn.txt', { allowMissingLeaf: true }).ok,
    ).toBe(false);
    expect(createProjectEntry(project, 'escape-dir/pwn.txt', 'file').ok).toBe(false);

    // Escaping symlinks are also omitted from directory listing
    const list = listProjectDirectory(project, '');
    expect(list.ok).toBe(true);
    expect(list.entries.some(e => e.name === 'escape.txt' || e.name === 'escape-dir')).toBe(false);
  });

  it('lists directories sorted folders-first with ignored entries flagged', () => {
    const rootList = listProjectDirectory(project, '');
    expect(rootList.ok).toBe(true);
    expect(rootList.entries.map(e => `${e.kind}:${e.name}`)).toEqual([
      'directory:node_modules',
      'directory:src',
      'file:README.md',
    ]);
    expect(rootList.entries.find(e => e.name === 'node_modules')?.isIgnored).toBe(true);
    expect(rootList.entries.find(e => e.name === 'src')?.isIgnored).toBe(false);
  });

  it('searches project files while skipping node_modules and ranking filename matches', async () => {
    const res = await searchProjectFiles(project, 'index');
    expect(res.ok).toBe(true);
    expect(res.matches.some(m => m.relativePath === 'src/index.ts')).toBe(true);
    expect(res.matches.some(m => m.relativePath.includes('node_modules'))).toBe(false);
  });

  it('reads text, raster images, binary files, and rejects oversized text files safely', () => {
    const textRes = readProjectFile(project, 'src/index.ts');
    expect(textRes.ok).toBe(true);
    expect(textRes.kind).toBe('text');
    expect(textRes.content).toBe('export const x = 1;\n');
    expect(typeof textRes.mtimeMs).toBe('number');

    // Raster PNG image -> base64 data URL preview
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(path.join(projectDir, 'logo.png'), pngBytes);
    const imgRes = readProjectFile(project, 'logo.png');
    expect(imgRes.ok).toBe(true);
    expect(imgRes.kind).toBe('image');
    expect(imgRes.content?.startsWith('data:image/png;base64,')).toBe(true);
    expect(imgRes.readOnly).toBe(true);

    // Binary file with NUL bytes
    fs.writeFileSync(path.join(projectDir, 'data.bin'), Buffer.from([0x01, 0x02, 0x00, 0x03]));
    const binRes = readProjectFile(project, 'data.bin');
    expect(binRes.ok).toBe(true);
    expect(binRes.kind).toBe('binary');
    expect(binRes.readOnly).toBe(true);

    // Oversized text file (> 2 MiB)
    const bigPath = path.join(projectDir, 'huge.log');
    fs.writeFileSync(bigPath, Buffer.alloc(MAX_TEXT_FILE_BYTES + 128, 0x61));
    const bigRes = readProjectFile(project, 'huge.log');
    expect(bigRes.ok).toBe(true);
    expect(bigRes.kind).toBe('too-large');
    expect(bigRes.readOnly).toBe(true);
  });

  it('detects disk mtime conflicts and preserves POSIX file permissions on write', () => {
    const scriptPath = path.join(projectDir, 'run.sh');
    fs.writeFileSync(scriptPath, '#!/bin/sh\necho hi\n', { mode: 0o755 });
    const initial = readProjectFile(project, 'run.sh');
    expect(initial.ok).toBe(true);

    // Simulate external AI edit modifying the file with a distinct mtime
    fs.writeFileSync(scriptPath, '#!/bin/sh\necho ai-edited\n', 'utf8');
    const bumpedTime = new Date(Date.now() + 5000);
    fs.utimesSync(scriptPath, bumpedTime, bumpedTime);

    const conflictRes = writeProjectFile(project, 'run.sh', '#!/bin/sh\necho user-edit\n', {
      expectedMtimeMs: initial.mtimeMs,
    });
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.conflict).toBe(true);
    expect(fs.readFileSync(scriptPath, 'utf8')).toContain('ai-edited');

    // Force overwrite succeeds and preserves executable bit on Unix
    const forced = writeProjectFile(project, 'run.sh', '#!/bin/sh\necho user-forced\n', {
      expectedMtimeMs: initial.mtimeMs,
      force: true,
    });
    expect(forced.ok).toBe(true);
    expect(fs.readFileSync(scriptPath, 'utf8')).toContain('user-forced');
    if (process.platform !== 'win32') {
      expect(fs.statSync(scriptPath).mode & 0o111).toBeGreaterThan(0);
    }
  });

  it('enforces both per-project readOnly and global readOnlySafeMode on all mutating operations', async () => {
    const readOnlyProject: WorkspaceProject = { ...project, readOnly: true };

    expect(writeProjectFile(readOnlyProject, 'README.md', 'nope').ok).toBe(false);
    expect(createProjectEntry(readOnlyProject, 'new.txt', 'file').ok).toBe(false);
    expect(renameProjectEntry(readOnlyProject, 'README.md', 'README2.md').ok).toBe(false);
    expect(
      (await deleteProjectEntry(readOnlyProject, 'README.md', async () => undefined)).ok,
    ).toBe(false);

    // Global safe mode blocks even when project.readOnly is false
    expect(writeProjectFile(project, 'README.md', 'nope', { globalReadOnlySafeMode: true }).ok).toBe(false);
    expect(createProjectEntry(project, 'new.txt', 'file', true).ok).toBe(false);
    expect(renameProjectEntry(project, 'README.md', 'README2.md', true).ok).toBe(false);
    expect(
      (await deleteProjectEntry(project, 'README.md', async () => undefined, true)).ok,
    ).toBe(false);
  });

  it('supports create, rename, and trash deletion cleanly within project boundaries', async () => {
    const createdDir = createProjectEntry(project, 'src/components', 'directory');
    expect(createdDir.ok).toBe(true);

    const createdFile = createProjectEntry(project, 'src/components/Button.tsx', 'file');
    expect(createdFile.ok).toBe(true);
    expect(createdFile.relativePath).toBe('src/components/Button.tsx');

    // Creating duplicate fails without overwriting
    expect(createProjectEntry(project, 'src/components/Button.tsx', 'file').ok).toBe(false);

    const renamed = renameProjectEntry(
      project,
      'src/components/Button.tsx',
      'src/components/PrimaryButton.tsx',
    );
    expect(renamed.ok).toBe(true);
    expect(fs.existsSync(path.join(projectDir, 'src/components/PrimaryButton.tsx'))).toBe(true);

    const trashedPaths: string[] = [];
    const deleted = await deleteProjectEntry(
      project,
      'src/components/PrimaryButton.tsx',
      async fullPath => {
        trashedPaths.push(fullPath);
        fs.unlinkSync(fullPath);
      },
    );
    expect(deleted.ok).toBe(true);
    expect(trashedPaths.length).toBe(1);
    expect(trashedPaths[0]?.endsWith(path.join('src', 'components', 'PrimaryButton.tsx'))).toBe(true);
  });

  it('auto-numbers conflicting destination names cleanly for files, folders, and dotfiles', () => {
    const dest = path.join(projectDir, 'dest');
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'note.txt'), 'v0', 'utf8');
    fs.writeFileSync(path.join(dest, 'note (1).txt'), 'v1', 'utf8');
    fs.writeFileSync(path.join(dest, '.env'), 'A=1', 'utf8');
    fs.mkdirSync(path.join(dest, 'docs.v1'), { recursive: true });

    const nextTxt = resolveUniqueDestinationName(dest, 'note.txt', false);
    expect(nextTxt.renamed).toBe(true);
    expect(nextTxt.name).toBe('note (2).txt');

    // Already numbered name increments instead of producing "note (1) (1).txt"
    const fromNumbered = resolveUniqueDestinationName(dest, 'note (1).txt', false);
    expect(fromNumbered.renamed).toBe(true);
    expect(fromNumbered.name).toBe('note (2).txt');

    // Leading-dot hidden files append suffix to full name
    const nextDot = resolveUniqueDestinationName(dest, '.env', false);
    expect(nextDot.renamed).toBe(true);
    expect(nextDot.name).toBe('.env (1)');

    // Directories containing dots do not split extension
    const nextDir = resolveUniqueDestinationName(dest, 'docs.v1', true);
    expect(nextDir.renamed).toBe(true);
    expect(nextDir.name).toBe('docs.v1 (1)');
  });

  it('moves files and folders within project tree, auto-renaming on conflict and blocking invalid drops', () => {
    // 1. Move file into subfolder
    const moveToSub = moveProjectEntry(project, 'README.md', 'src');
    expect(moveToSub.ok).toBe(true);
    expect(moveToSub.relativePath).toBe('src/README.md');
    expect(moveToSub.renamed).toBe(false);
    expect(moveToSub.noop).toBe(false);
    expect(fs.existsSync(path.join(projectDir, 'README.md'))).toBe(false);
    expect(fs.existsSync(path.join(projectDir, 'src/README.md'))).toBe(true);

    // 2. Dropping into the same parent directory is a no-op (never creates "(1)" duplicate)
    const noopMove = moveProjectEntry(project, 'src/README.md', 'src');
    expect(noopMove.ok).toBe(true);
    expect(noopMove.noop).toBe(true);
    expect(noopMove.renamed).toBe(false);
    expect(noopMove.relativePath).toBe('src/README.md');

    // 3. Move with duplicate name auto-appends (1)
    fs.writeFileSync(path.join(projectDir, 'README.md'), '# Root Copy\n', 'utf8');
    const conflictMove = moveProjectEntry(project, 'README.md', 'src');
    expect(conflictMove.ok).toBe(true);
    expect(conflictMove.renamed).toBe(true);
    expect(conflictMove.relativePath).toBe('src/README (1).md');
    expect(fs.readFileSync(path.join(projectDir, 'src/README (1).md'), 'utf8')).toBe('# Root Copy\n');
    expect(fs.readFileSync(path.join(projectDir, 'src/README.md'), 'utf8')).toBe('# Hello Repo\n');

    // 4. Move file back to project root ('')
    const moveBackRoot = moveProjectEntry(project, 'src/README (1).md', '');
    expect(moveBackRoot.ok).toBe(true);
    expect(moveBackRoot.relativePath).toBe('README (1).md');

    // 5. Block moving a folder into itself or its descendant (both move and rename)
    expect(moveProjectEntry(project, 'src', 'src').ok).toBe(false);
    expect(moveProjectEntry(project, 'src', 'src/utils').ok).toBe(false);
    expect(renameProjectEntry(project, 'src', 'src/utils/src').ok).toBe(false);

    // 6. Block moves in readOnly project and global readOnlySafeMode
    expect(moveProjectEntry({ ...project, readOnly: true }, 'src/index.ts', '').ok).toBe(false);
    expect(moveProjectEntry(project, 'src/index.ts', '', true).ok).toBe(false);

    // 7. Block traversal outside project
    expect(moveProjectEntry(project, 'src/index.ts', '../outside-secret').ok).toBe(false);
  });

  it('imports external files and directories with auto-renaming, loop protection, and symlink filtering', () => {
    const externalBundle = path.join(outsideDir, 'ext-folder');
    fs.mkdirSync(path.join(externalBundle, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(externalBundle, 'nested', 'hello.txt'), 'EXTERNAL_NESTED', 'utf8');
    // Symlink inside external folder should be skipped safely during copy
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(externalBundle, 'link.txt'));

    // First import of file + folder into src
    const firstImport = importExternalEntries(
      project,
      [path.join(outsideDir, 'secret.txt'), externalBundle],
      'src',
    );
    expect(firstImport.ok).toBe(true);
    expect(firstImport.errors).toEqual([]);
    expect(firstImport.imported).toHaveLength(2);
    expect(firstImport.imported.map(i => `${i.relativePath}:${i.renamed}`)).toEqual([
      'src/secret.txt:false',
      'src/ext-folder:false',
    ]);
    expect(fs.readFileSync(path.join(projectDir, 'src/ext-folder/nested/hello.txt'), 'utf8')).toBe('EXTERNAL_NESTED');
    expect(fs.existsSync(path.join(projectDir, 'src/ext-folder/link.txt'))).toBe(false);
    // Original external file stays untouched (copy semantics)
    expect(fs.existsSync(path.join(outsideDir, 'secret.txt'))).toBe(true);

    // Second import of same items triggers auto-numbering
    const secondImport = importExternalEntries(
      project,
      [path.join(outsideDir, 'secret.txt'), externalBundle],
      'src',
    );
    expect(secondImport.ok).toBe(true);
    expect(secondImport.imported.map(i => `${i.relativePath}:${i.renamed}`)).toEqual([
      'src/secret (1).txt:true',
      'src/ext-folder (1):true',
    ]);

    // Importing a directory into itself or its descendant is blocked to prevent infinite recursion
    const loopBlocked = importExternalEntries(project, [path.join(projectDir, 'src')], 'src/utils');
    expect(loopBlocked.ok).toBe(false);
    expect(loopBlocked.errors[0]).toMatch(/into itself|subfolder/i);

    // Read-only protections apply to imports
    expect(
      importExternalEntries({ ...project, readOnly: true }, [path.join(outsideDir, 'secret.txt')], '').ok,
    ).toBe(false);
    expect(importExternalEntries(project, [path.join(outsideDir, 'secret.txt')], '', true).ok).toBe(false);
  });

  it('reads authorized project files for chat drag-drop attachment with size and sandbox checks', () => {
    const fileRes = readProjectFileForAttachment(project, 'src/index.ts');
    expect(fileRes.ok).toBe(true);
    expect(fileRes.kind).toBe('file');
    expect(fileRes.name).toBe('index.ts');
    expect(fileRes.mimeType).toBe('text/typescript');
    expect(Buffer.from(fileRes.bytesBase64 || '', 'base64').toString('utf8')).toBe('export const x = 1;\n');

    const dirRes = readProjectFileForAttachment(project, 'src/utils');
    expect(dirRes.ok).toBe(true);
    expect(dirRes.kind).toBe('directory');
    expect(dirRes.bytesBase64).toBeUndefined();

    // Oversized file (> 20 MiB) flags tooLarge without loading payload
    const hugePath = path.join(projectDir, 'huge-attach.bin');
    fs.writeFileSync(hugePath, Buffer.alloc(MAX_ATTACHMENT_FILE_BYTES + 16, 0x41));
    const tooLargeRes = readProjectFileForAttachment(project, 'huge-attach.bin');
    expect(tooLargeRes.ok).toBe(true);
    expect(tooLargeRes.tooLarge).toBe(true);
    expect(tooLargeRes.bytesBase64).toBeUndefined();

    // Escaping path is rejected
    expect(readProjectFileForAttachment(project, '../outside-secret/secret.txt').ok).toBe(false);
  });
});
