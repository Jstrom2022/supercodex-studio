// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  File,
  FileCode2,
  FileJson,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Image as ImageIcon,
  Lock,
  Maximize2,
  MessageSquarePlus,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  PROJECT_FILE_DRAG_TOKEN_PREFIX,
  useI18n,
  type ProjectFsEntryDto,
  type ProjectFsSearchMatchDto,
  type ShellStateSnapshot,
  type WorkspaceProject,
} from '@shared';
import { getShellApi } from '../shell-api';
import { CodeEditorView, detectLanguageMeta, type EditorSelectionInfo } from './CodeEditorView';
import { Select } from './ui';

interface ProjectFilesPaneProps {
  state: ShellStateSnapshot;
  selectedProjectId: string | null;
  onSelectProjectId: (projectId: string) => void;
  onClosePane: () => void;
  onToggleMaximize: () => void;
  onChangeSplitRatio: (ratio: number) => void;
}

interface OpenFileTab {
  key: string;
  projectId: string;
  projectName: string;
  relativePath: string;
  name: string;
  kind: 'text' | 'image' | 'binary' | 'too-large';
  content: string;
  savedContent: string;
  mimeType?: string;
  size: number;
  mtimeMs: number;
  loadVersion: number;
  conflict: boolean;
  loading: boolean;
  saving: boolean;
  error: string | null;
}

type InlineTreePrompt =
  | { mode: 'create-file'; baseDir: string; value: string }
  | { mode: 'create-dir'; baseDir: string; value: string }
  | { mode: 'rename'; oldRelativePath: string; value: string };

type PendingConfirmation =
  | { kind: 'trash'; projectId: string; relativePath: string; name: string }
  | { kind: 'close-tab'; tabKey: string; name: string };

interface TreeDragSource {
  projectId: string;
  relativePath: string;
  name: string;
  kind: 'file' | 'directory';
  chatDragToken: string;
}

const INTERNAL_TREE_DRAG_MIME = 'application/x-supercodex-tree-entry';
const AUTO_EXPAND_HOVER_MS = 550;

function generateDragToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `drag-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isSameOrDescendantPath(ancestorRel: string, candidateRel: string): boolean {
  if (!ancestorRel) return true;
  return candidateRel === ancestorRel || candidateRel.startsWith(`${ancestorRel}/`);
}

function remapPathPrefix(currentPath: string, oldPrefix: string, newPrefix: string): string | null {
  if (currentPath === oldPrefix) return newPrefix;
  if (currentPath.startsWith(`${oldPrefix}/`)) {
    return `${newPrefix}${currentPath.slice(oldPrefix.length)}`;
  }
  return null;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getParentDir(relativePath: string): string {
  const idx = relativePath.lastIndexOf('/');
  return idx > 0 ? relativePath.slice(0, idx) : '';
}

function getBaseName(relativePath: string): string {
  const idx = relativePath.lastIndexOf('/');
  return idx >= 0 ? relativePath.slice(idx + 1) : relativePath;
}

function makeTabKey(projectId: string, relativePath: string): string {
  return `${projectId}::${relativePath}`;
}

function renderFileTypeIcon(fileName: string, className = 'w-3.5 h-3.5 shrink-0'): React.ReactNode {
  const lower = fileName.toLowerCase();
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot) : '';

  if (ext === '.ts' || ext === '.tsx') {
    return <FileCode2 className={`${className} text-sky-400/90`} />;
  }
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') {
    return <FileCode2 className={`${className} text-amber-400/90`} />;
  }
  if (ext === '.json' || ext === '.jsonc' || ext === '.yaml' || ext === '.yml' || ext === '.toml') {
    return <FileJson className={`${className} text-amber-300/80`} />;
  }
  if (ext === '.css' || ext === '.scss' || ext === '.less' || ext === '.html' || ext === '.vue' || ext === '.svelte') {
    return <FileCode2 className={`${className} text-violet-400/85`} />;
  }
  if (ext === '.py' || ext === '.rs' || ext === '.go' || ext === '.sh' || ext === '.zsh') {
    return <FileCode2 className={`${className} text-emerald-400/85`} />;
  }
  if (ext === '.md' || ext === '.mdx' || ext === '.txt') {
    return <FileText className={`${className} text-indigo-300/85`} />;
  }
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.svg' || ext === '.gif' || ext === '.ico') {
    return <ImageIcon className={`${className} text-rose-400/80`} />;
  }
  return <File className={`${className} text-sc-muted`} />;
}

export const ProjectFilesPane: React.FC<ProjectFilesPaneProps> = ({
  state,
  selectedProjectId,
  onSelectProjectId,
  onClosePane,
  onToggleMaximize,
  onChangeSplitRatio,
}) => {
  const { t, locale } = useI18n();
  const api = getShellApi();
  const projects = state.config.projects;
  const globalReadOnly = state.config.runnerPolicy.readOnlySafeMode;
  const { editorMaximized, editorRatio, theme } = state.config.preferences;
  const isDark =
    theme === 'dark' ||
    (theme === 'system' && typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);

  const activeProject: WorkspaceProject | null = useMemo(() => {
    if (projects.length === 0) return null;
    if (selectedProjectId) {
      const matched = projects.find(p => p.id === selectedProjectId);
      if (matched) return matched;
    }
    return projects.find(p => p.isDefault) ?? projects[0] ?? null;
  }, [projects, selectedProjectId]);

  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [dirCache, setDirCache] = useState<Record<string, ProjectFsEntryDto[]>>({});
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [loadingDirs, setLoadingDirs] = useState<Record<string, boolean>>({});
  const [treeError, setTreeError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ProjectFsSearchMatchDto[]>([]);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searching, setSearching] = useState(false);

  const [inlinePrompt, setInlinePrompt] = useState<InlineTreePrompt | null>(null);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);

  const [tabs, setTabs] = useState<OpenFileTab[]>([]);
  const [activeTabKey, setActiveTabKey] = useState<string | null>(null);
  const [selectionInfo, setSelectionInfo] = useState<EditorSelectionInfo | null>(null);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [draggingRelPath, setDraggingRelPath] = useState<string | null>(null);
  const [dropTargetDir, setDropTargetDir] = useState<string | null>(null);
  const [dropMode, setDropMode] = useState<'move' | 'copy' | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const promptInputRef = useRef<HTMLInputElement | null>(null);
  const dragStartRef = useRef<{ startX: number; startRatio: number; containerWidth: number } | null>(null);
  const paneRootRef = useRef<HTMLDivElement | null>(null);
  const dragSourceRef = useRef<TreeDragSource | null>(null);
  const autoExpandTimerRef = useRef<{ dir: string; timerId: number } | null>(null);

  const showToast = useCallback((ok: boolean, text: string) => {
    setToast({ ok, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3000);
  }, []);

  const clearAutoExpandTimer = useCallback(() => {
    if (autoExpandTimerRef.current !== null) {
      window.clearTimeout(autoExpandTimerRef.current.timerId);
      autoExpandTimerRef.current = null;
    }
  }, []);

  const clearTreeDragUi = useCallback(() => {
    clearAutoExpandTimer();
    setDropTargetDir(null);
    setDropMode(null);
  }, [clearAutoExpandTimer]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (autoExpandTimerRef.current !== null) {
        window.clearTimeout(autoExpandTimerRef.current.timerId);
      }
      if (dragSourceRef.current) {
        api.fsEndChatDrag(dragSourceRef.current.chatDragToken, true);
        dragSourceRef.current = null;
      }
    };
  }, [api]);

  // Remove open tabs whose project was removed from authorized projects
  useEffect(() => {
    const validIds = new Set(projects.map(p => p.id));
    setTabs(prev => {
      const next = prev.filter(tab => validIds.has(tab.projectId));
      if (next.length !== prev.length) {
        setActiveTabKey(curr => (curr && next.some(t => t.key === curr) ? curr : next[0]?.key ?? null));
      }
      return next;
    });
  }, [projects]);

  const loadDirectory = useCallback(
    async (projectId: string, relDir: string) => {
      setLoadingDirs(prev => ({ ...prev, [relDir]: true }));
      const res = await api.fsListDir(projectId, relDir);
      setLoadingDirs(prev => {
        const next = { ...prev };
        delete next[relDir];
        return next;
      });
      if (!res.ok) {
        setTreeError(res.error || 'Failed to read directory.');
        return;
      }
      setTreeError(null);
      setDirCache(prev => ({ ...prev, [relDir]: res.entries }));
    },
    [api],
  );

  const activeProjectId = activeProject?.id ?? null;

  // Reset and load root directory whenever active project changes
  useEffect(() => {
    if (dragSourceRef.current) {
      api.fsEndChatDrag(dragSourceRef.current.chatDragToken, true);
      dragSourceRef.current = null;
    }
    clearTreeDragUi();
    setDraggingRelPath(null);
    setDirCache({});
    setExpandedDirs({});
    setLoadingDirs({});
    setTreeError(null);
    setSearchQuery('');
    setSearchResults([]);
    setInlinePrompt(null);
    setPromptError(null);

    if (activeProjectId) {
      void loadDirectory(activeProjectId, '');
    }
  }, [activeProjectId, api, clearTreeDragUi, loadDirectory]);

  // Debounced filename search
  useEffect(() => {
    if (!activeProject) return;
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      setSearchTruncated(false);
      setSearching(false);
      return;
    }

    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void api.fsSearchFiles(activeProject.id, trimmed, 80).then(res => {
        if (cancelled) return;
        setSearching(false);
        if (res.ok) {
          setSearchResults(res.matches);
          setSearchTruncated(res.truncated);
        } else {
          setSearchResults([]);
          setSearchTruncated(false);
        }
      });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [activeProject, api, searchQuery]);

  // Focus inline prompt input when opened
  useEffect(() => {
    if (inlinePrompt) {
      window.setTimeout(() => promptInputRef.current?.focus(), 0);
    }
  }, [inlinePrompt]);

  const refreshTree = useCallback(
    async (extraDirs: string[] = []) => {
      if (!activeProject) return;
      const dirsToRefresh = Array.from(
        new Set(['', ...Object.keys(expandedDirs).filter(k => expandedDirs[k]), ...extraDirs]),
      );
      await Promise.all(dirsToRefresh.map(dir => loadDirectory(activeProject.id, dir)));
    },
    [activeProject, expandedDirs, loadDirectory],
  );

  const syncPathsAfterMoveOrRename = useCallback(
    (projectId: string, oldRel: string, newRel: string) => {
      setTabs(prev =>
        prev.map(tab => {
          if (tab.projectId !== projectId) return tab;
          const remapped = remapPathPrefix(tab.relativePath, oldRel, newRel);
          if (!remapped) return tab;
          const nextKey = makeTabKey(projectId, remapped);
          return { ...tab, key: nextKey, relativePath: remapped, name: getBaseName(remapped) };
        }),
      );

      setActiveTabKey(curr => {
        if (!curr) return curr;
        const prefix = `${projectId}::`;
        if (!curr.startsWith(prefix)) return curr;
        const remapped = remapPathPrefix(curr.slice(prefix.length), oldRel, newRel);
        return remapped ? makeTabKey(projectId, remapped) : curr;
      });

      setExpandedDirs(prev => {
        const next: Record<string, boolean> = {};
        for (const [dirPath, isOpen] of Object.entries(prev)) {
          if (!isOpen) continue;
          const remapped = remapPathPrefix(dirPath, oldRel, newRel);
          next[remapped ?? dirPath] = true;
        }
        return next;
      });
    },
    [],
  );

  const toggleDirectory = useCallback(
    async (relDir: string) => {
      if (!activeProject) return;
      const willExpand = !expandedDirs[relDir];
      setExpandedDirs(prev => ({ ...prev, [relDir]: willExpand }));
      if (willExpand && !dirCache[relDir]) {
        await loadDirectory(activeProject.id, relDir);
      }
    },
    [activeProject, dirCache, expandedDirs, loadDirectory],
  );

  const openFile = useCallback(
    async (project: WorkspaceProject, relativePath: string, forceReload = false) => {
      const key = makeTabKey(project.id, relativePath);
      const existing = tabs.find(tab => tab.key === key);
      if (existing && !forceReload) {
        setActiveTabKey(key);
        return;
      }

      const name = getBaseName(relativePath);
      setActiveTabKey(key);
      setTabs(prev => {
        const idx = prev.findIndex(tab => tab.key === key);
        const placeholder: OpenFileTab = idx >= 0
          ? { ...prev[idx]!, loading: true, error: null, conflict: false }
          : {
              key,
              projectId: project.id,
              projectName: project.name,
              relativePath,
              name,
              kind: 'text',
              content: '',
              savedContent: '',
              size: 0,
              mtimeMs: 0,
              loadVersion: 1,
              conflict: false,
              loading: true,
              saving: false,
              error: null,
            };
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = placeholder;
          return copy;
        }
        return [...prev, placeholder];
      });

      const res = await api.fsReadFile(project.id, relativePath);
      setTabs(prev =>
        prev.map(tab => {
          if (tab.key !== key) return tab;
          if (!res.ok) {
            return { ...tab, loading: false, error: res.error || 'Failed to read file.' };
          }
          const nextKind = res.kind ?? 'text';
          const nextContent = res.content ?? '';
          return {
            ...tab,
            kind: nextKind,
            content: nextContent,
            savedContent: nextContent,
            mimeType: res.mimeType,
            size: res.size ?? 0,
            mtimeMs: res.mtimeMs ?? 0,
            loadVersion: tab.loadVersion + 1,
            conflict: false,
            loading: false,
            error: null,
          };
        }),
      );
    },
    [api, tabs],
  );

  const activeTab = useMemo(() => tabs.find(tab => tab.key === activeTabKey) ?? null, [tabs, activeTabKey]);

  const activeTabProject = useMemo(() => {
    if (!activeTab) return activeProject;
    return projects.find(p => p.id === activeTab.projectId) ?? activeProject;
  }, [activeTab, activeProject, projects]);

  const activeProjectReadOnly = Boolean(globalReadOnly || activeProject?.readOnly);
  const activeTabReadOnly = Boolean(
    globalReadOnly || activeTabProject?.readOnly || (activeTab && activeTab.kind !== 'text'),
  );
  const activeTabDirty = Boolean(
    activeTab && activeTab.kind === 'text' && activeTab.content !== activeTab.savedContent,
  );

  const handleSaveTab = useCallback(
    async (tabKey: string, force = false) => {
      const target = tabs.find(t => t.key === tabKey);
      if (!target || target.kind !== 'text' || target.saving) return;
      const proj = projects.find(p => p.id === target.projectId);
      if (!proj) return;
      if (globalReadOnly || proj.readOnly) {
        showToast(false, t('studio.files.readOnlyBadge'));
        return;
      }

      setTabs(prev => prev.map(tab => (tab.key === tabKey ? { ...tab, saving: true, error: null } : tab)));
      const res = await api.fsWriteFile(target.projectId, target.relativePath, target.content, {
        expectedMtimeMs: target.mtimeMs || undefined,
        force,
      });

      if (res.ok) {
        setTabs(prev =>
          prev.map(tab =>
            tab.key === tabKey
              ? {
                  ...tab,
                  saving: false,
                  conflict: false,
                  savedContent: target.content,
                  mtimeMs: res.mtimeMs ?? tab.mtimeMs,
                  size: res.size ?? tab.size,
                  error: null,
                }
              : tab,
          ),
        );
        showToast(true, t('studio.files.saved'));
        return;
      }

      if (res.conflict) {
        setTabs(prev =>
          prev.map(tab =>
            tab.key === tabKey
              ? {
                  ...tab,
                  saving: false,
                  conflict: true,
                  error: null,
                }
              : tab,
          ),
        );
        return;
      }

      setTabs(prev =>
        prev.map(tab =>
          tab.key === tabKey
            ? {
                ...tab,
                saving: false,
                error: res.error || 'Failed to save file.',
              }
            : tab,
        ),
      );
      showToast(false, res.error || t('common.failed'));
    },
    [api, globalReadOnly, projects, showToast, t, tabs],
  );

  const performCloseTab = useCallback((tabKey: string) => {
    setTabs(prev => {
      const idx = prev.findIndex(tab => tab.key === tabKey);
      if (idx < 0) return prev;
      const next = prev.filter(tab => tab.key !== tabKey);
      setActiveTabKey(curr => {
        if (curr !== tabKey) return curr;
        return next[Math.min(idx, next.length - 1)]?.key ?? null;
      });
      return next;
    });
  }, []);

  const requestCloseTab = useCallback(
    (tab: OpenFileTab) => {
      const isDirty = tab.kind === 'text' && tab.content !== tab.savedContent;
      if (isDirty) {
        setPendingConfirm({ kind: 'close-tab', tabKey: tab.key, name: tab.name });
      } else {
        performCloseTab(tab.key);
      }
    },
    [performCloseTab],
  );

  const handleSubmitInlinePrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProject || !inlinePrompt) return;
    const raw = inlinePrompt.value.trim().replace(/^\/+/, '');
    if (!raw) {
      setPromptError('Path cannot be empty.');
      return;
    }

    setPromptError(null);
    if (inlinePrompt.mode === 'create-file' || inlinePrompt.mode === 'create-dir') {
      const kind = inlinePrompt.mode === 'create-dir' ? 'directory' : 'file';
      const res = await api.fsCreateEntry(activeProject.id, raw, kind);
      if (!res.ok) {
        setPromptError(res.error || 'Operation failed.');
        return;
      }
      const createdRel = res.relativePath || raw;
      const parentDir = getParentDir(createdRel);
      setInlinePrompt(null);
      if (parentDir) {
        setExpandedDirs(prev => ({ ...prev, [parentDir]: true }));
        await loadDirectory(activeProject.id, parentDir);
      }
      await loadDirectory(activeProject.id, '');
      if (kind === 'file') {
        await openFile(activeProject, createdRel, true);
      }
      return;
    }

    // Rename
    const res = await api.fsRenameEntry(activeProject.id, inlinePrompt.oldRelativePath, raw);
    if (!res.ok) {
      setPromptError(res.error || 'Rename failed.');
      return;
    }
    const oldRel = inlinePrompt.oldRelativePath;
    const newRel = res.relativePath || raw;
    setInlinePrompt(null);

    syncPathsAfterMoveOrRename(activeProject.id, oldRel, newRel);
    await refreshTree([getParentDir(oldRel), getParentDir(newRel)]);
  };

  const handleConfirmPending = async () => {
    if (!pendingConfirm) return;
    if (pendingConfirm.kind === 'close-tab') {
      performCloseTab(pendingConfirm.tabKey);
      setPendingConfirm(null);
      return;
    }

    const { projectId, relativePath } = pendingConfirm;
    setPendingConfirm(null);
    const res = await api.fsDeleteEntry(projectId, relativePath);
    if (!res.ok) {
      showToast(false, res.error || t('common.failed'));
      return;
    }

    // Close open tabs for deleted file or subtree
    setTabs(prev => {
      const next = prev.filter(
        tab =>
          !(
            tab.projectId === projectId &&
            (tab.relativePath === relativePath || tab.relativePath.startsWith(`${relativePath}/`))
          ),
      );
      if (activeTabKey && !next.some(t => t.key === activeTabKey)) {
        setActiveTabKey(next[0]?.key ?? null);
      }
      return next;
    });

    await refreshTree();
  };

  const handleSendToChat = async () => {
    if (!activeTab) return;
    const langMeta = detectLanguageMeta(activeTab.relativePath);
    const fenceLang = langMeta.label.toLowerCase().replace(/[^a-z0-9]+/g, '');
    let text: string;
    if (selectionInfo && selectionInfo.selectedLength > 0 && selectionInfo.selectedText.trim()) {
      const range =
        selectionInfo.startLine === selectionInfo.endLine
          ? `L${selectionInfo.startLine}`
          : `L${selectionInfo.startLine}-L${selectionInfo.endLine}`;
      text = `\`${activeTab.projectName}/${activeTab.relativePath}:${range}\`\n\`\`\`${fenceLang}\n${selectionInfo.selectedText}\n\`\`\``;
    } else {
      text =
        locale === 'zh-CN'
          ? `请参考本地项目 \`${activeTab.projectName}\` 中的文件 \`${activeTab.relativePath}\`：`
          : `Please refer to file \`${activeTab.relativePath}\` in project \`${activeTab.projectName}\`:`;
    }

    const res = await api.injectInstruction({ kind: 'custom-text', text });
    if (res.ok) {
      showToast(true, t('studio.files.sentToChat'));
    } else {
      showToast(false, res.error || t('common.failed'));
    }
  };

  const classifyDragPayload = useCallback(
    (dataTransfer: DataTransfer | null): 'internal' | 'external' | 'none' => {
      if (dragSourceRef.current) return 'internal';
      if (!dataTransfer) return 'none';
      const types = Array.from(dataTransfer.types ?? []);
      if (types.includes(INTERNAL_TREE_DRAG_MIME)) return 'internal';
      if (types.includes('Files')) return 'external';
      return 'none';
    },
    [],
  );

  const canDropInternalIntoDir = useCallback(
    (source: Pick<TreeDragSource, 'projectId' | 'relativePath' | 'kind'>, targetDir: string): boolean => {
      if (!activeProject || activeProjectReadOnly) return false;
      if (source.projectId !== activeProject.id) return false;
      if (getParentDir(source.relativePath) === targetDir) return false;
      if (source.kind === 'directory' && isSameOrDescendantPath(source.relativePath, targetDir)) return false;
      return true;
    },
    [activeProject, activeProjectReadOnly],
  );

  const scheduleAutoExpandDir = useCallback(
    (dirRelPath: string) => {
      if (!activeProject || !dirRelPath || expandedDirs[dirRelPath]) {
        clearAutoExpandTimer();
        return;
      }
      if (autoExpandTimerRef.current?.dir === dirRelPath) return;
      clearAutoExpandTimer();
      const projectId = activeProject.id;
      const timerId = window.setTimeout(() => {
        autoExpandTimerRef.current = null;
        setExpandedDirs(prev => ({ ...prev, [dirRelPath]: true }));
        void loadDirectory(projectId, dirRelPath);
      }, AUTO_EXPAND_HOVER_MS);
      autoExpandTimerRef.current = { dir: dirRelPath, timerId };
    },
    [activeProject, clearAutoExpandTimer, expandedDirs, loadDirectory],
  );

  const handleEntryDragStart = useCallback(
    (
      e: React.DragEvent<HTMLElement>,
      entry: { relativePath: string; name: string; kind: 'file' | 'directory' },
    ) => {
      if (!activeProject) return;

      // Holding Option/Alt initiates an OS-level native drag directly to Finder / external apps
      if (e.altKey) {
        e.preventDefault();
        api.fsStartNativeDrag(activeProject.id, entry.relativePath);
        return;
      }

      const chatDragToken = generateDragToken();
      const source: TreeDragSource = {
        projectId: activeProject.id,
        relativePath: entry.relativePath,
        name: entry.name,
        kind: entry.kind,
        chatDragToken,
      };
      dragSourceRef.current = source;
      setDraggingRelPath(entry.relativePath);

      e.dataTransfer.effectAllowed = activeProjectReadOnly ? 'copy' : 'copyMove';
      e.dataTransfer.setData('text/plain', `${PROJECT_FILE_DRAG_TOKEN_PREFIX}${chatDragToken}`);
      e.dataTransfer.setData(
        INTERNAL_TREE_DRAG_MIME,
        JSON.stringify({
          projectId: activeProject.id,
          relativePath: entry.relativePath,
          name: entry.name,
          kind: entry.kind,
        }),
      );

      api.fsBeginChatDrag(chatDragToken, activeProject.id, entry.relativePath);
    },
    [activeProject, activeProjectReadOnly, api],
  );

  const handleEntryDragEnd = useCallback(() => {
    const activeSource = dragSourceRef.current;
    dragSourceRef.current = null;
    setDraggingRelPath(null);
    clearTreeDragUi();
    if (activeSource) {
      api.fsEndChatDrag(activeSource.chatDragToken, false);
    }
  }, [api, clearTreeDragUi]);

  const handleNativeExternalDragStart = useCallback(
    (e: React.DragEvent<HTMLElement>, relativePath: string) => {
      e.stopPropagation();
      e.preventDefault();
      if (!activeProject) return;
      api.fsStartNativeDrag(activeProject.id, relativePath);
    },
    [activeProject, api],
  );

  const handleDirDragOver = useCallback(
    (e: React.DragEvent<HTMLElement>, targetDir: string, hoveredFolderRel?: string) => {
      const payloadKind = classifyDragPayload(e.dataTransfer);
      if (payloadKind === 'none') return;

      e.stopPropagation();

      if (payloadKind === 'internal') {
        const source = dragSourceRef.current;
        if (activeProjectReadOnly) {
          e.dataTransfer.dropEffect = 'none';
          clearTreeDragUi();
          return;
        }
        if (source && !canDropInternalIntoDir(source, targetDir)) {
          e.dataTransfer.dropEffect = 'none';
          clearTreeDragUi();
          return;
        }
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setDropTargetDir(targetDir);
        setDropMode('move');
        if (hoveredFolderRel) {
          scheduleAutoExpandDir(hoveredFolderRel);
        } else {
          clearAutoExpandTimer();
        }
        return;
      }

      // External OS file drop
      e.preventDefault();
      if (activeProjectReadOnly) {
        e.dataTransfer.dropEffect = 'none';
        clearTreeDragUi();
        return;
      }
      e.dataTransfer.dropEffect = 'copy';
      setDropTargetDir(targetDir);
      setDropMode('copy');
      if (hoveredFolderRel) {
        scheduleAutoExpandDir(hoveredFolderRel);
      } else {
        clearAutoExpandTimer();
      }
    },
    [
      activeProjectReadOnly,
      canDropInternalIntoDir,
      classifyDragPayload,
      clearAutoExpandTimer,
      clearTreeDragUi,
      scheduleAutoExpandDir,
    ],
  );

  const handleDropIntoDir = useCallback(
    async (e: React.DragEvent<HTMLElement>, targetDir: string) => {
      const payloadKind = classifyDragPayload(e.dataTransfer);
      if (payloadKind === 'none' || !activeProject) return;

      e.preventDefault();
      e.stopPropagation();
      clearTreeDragUi();

      if (payloadKind === 'internal') {
        let source: Pick<TreeDragSource, 'projectId' | 'relativePath' | 'kind'> | null = dragSourceRef.current;
        const activeToken = dragSourceRef.current?.chatDragToken ?? null;
        dragSourceRef.current = null;
        setDraggingRelPath(null);
        if (activeToken) {
          api.fsEndChatDrag(activeToken, true);
        }

        if (!source) {
          try {
            const raw = e.dataTransfer.getData(INTERNAL_TREE_DRAG_MIME);
            if (raw) {
              const parsed = JSON.parse(raw) as Partial<TreeDragSource>;
              if (
                typeof parsed.projectId === 'string' &&
                typeof parsed.relativePath === 'string' &&
                (parsed.kind === 'file' || parsed.kind === 'directory')
              ) {
                source = {
                  projectId: parsed.projectId,
                  relativePath: parsed.relativePath,
                  kind: parsed.kind,
                };
              }
            }
          } catch {
            // ignore malformed drag payload
          }
        }
        if (!source || source.projectId !== activeProject.id) return;

        if (activeProjectReadOnly) {
          showToast(false, t('studio.files.readOnlyDragBlocked'));
          return;
        }
        if (getParentDir(source.relativePath) === targetDir) {
          return;
        }
        if (source.kind === 'directory' && isSameOrDescendantPath(source.relativePath, targetDir)) {
          showToast(false, t('studio.files.cannotMoveIntoSelf'));
          return;
        }

        const res = await api.fsMoveEntry(activeProject.id, source.relativePath, targetDir);
        if (!res.ok) {
          showToast(false, res.error || t('common.failed'));
          return;
        }
        if (res.noop || !res.relativePath) return;

        const oldRel = res.oldRelativePath || source.relativePath;
        const newRel = res.relativePath;
        syncPathsAfterMoveOrRename(activeProject.id, oldRel, newRel);
        if (targetDir) {
          setExpandedDirs(prev => ({ ...prev, [targetDir]: true }));
        }
        await refreshTree([getParentDir(oldRel), targetDir]);
        showToast(
          true,
          res.renamed
            ? t('studio.files.movedRenamed', { path: newRel })
            : t('studio.files.moved', { path: newRel }),
        );
        return;
      }

      // External OS file/folder import
      if (activeProjectReadOnly) {
        showToast(false, t('studio.files.readOnlyDragBlocked'));
        return;
      }
      const droppedFiles = Array.from(e.dataTransfer.files ?? []);
      if (droppedFiles.length === 0) return;

      const sourcePaths = api.getPathsForFiles(droppedFiles);
      if (sourcePaths.length === 0) return;

      const res = await api.fsImportExternal(activeProject.id, sourcePaths, targetDir);
      if (!res.ok) {
        showToast(false, res.errors[0] || t('common.failed'));
        return;
      }

      if (targetDir) {
        setExpandedDirs(prev => ({ ...prev, [targetDir]: true }));
      }
      await refreshTree([targetDir]);

      if (res.errors.length > 0) {
        showToast(
          false,
          t('studio.files.importPartial', {
            count: res.imported.length,
            failed: res.errors.length,
          }),
        );
      } else if (res.imported.length === 1) {
        const single = res.imported[0]!;
        const finalName = getBaseName(single.relativePath);
        showToast(
          true,
          single.renamed
            ? t('studio.files.importedRenamed', { name: finalName })
            : t('studio.files.importedSingle', { name: finalName }),
        );
      } else {
        showToast(true, t('studio.files.importedMultiple', { count: res.imported.length }));
      }
    },
    [
      activeProject,
      activeProjectReadOnly,
      api,
      classifyDragPayload,
      clearTreeDragUi,
      refreshTree,
      showToast,
      syncPathsAfterMoveOrRename,
      t,
    ],
  );

  // Drag handle on left edge of split pane to adjust ratio
  const handleDividerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (editorMaximized) return;
    const parent = paneRootRef.current?.parentElement;
    if (!parent) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartRef.current = {
      startX: e.clientX,
      startRatio: editorRatio,
      containerWidth: Math.max(320, parent.clientWidth),
    };
  };

  const handleDividerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragStartRef.current;
    if (!drag) return;
    const deltaX = drag.startX - e.clientX;
    const nextRatio = Math.min(0.78, Math.max(0.25, Number((drag.startRatio + deltaX / drag.containerWidth).toFixed(3))));
    if (Math.abs(nextRatio - editorRatio) >= 0.015) {
      onChangeSplitRatio(nextRatio);
    }
  };

  const handleDividerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    dragStartRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const renderTreeNodes = (dirRelPath: string, depth: number): React.ReactNode => {
    if (!activeProject) return null;
    const entries = dirCache[dirRelPath];
    if (!entries) {
      if (loadingDirs[dirRelPath]) {
        return (
          <div style={{ paddingLeft: `${depth * 14 + 14}px` }} className="py-1 text-[11px] text-sc-muted">
            Loading…
          </div>
        );
      }
      return null;
    }

    if (entries.length === 0) {
      return (
        <div
          onDragOver={e => handleDirDragOver(e, dirRelPath)}
          onDrop={e => void handleDropIntoDir(e, dirRelPath)}
          style={{ paddingLeft: `${depth * 14 + 14}px` }}
          className="py-1 text-[11px] text-sc-faint italic"
        >
          {t('studio.files.emptyDir')}
        </div>
      );
    }

    return entries.map(entry => {
      const isDir = entry.kind === 'directory';
      const isExpanded = Boolean(expandedDirs[entry.relativePath]);
      const isSelected = activeTab?.projectId === activeProject.id && activeTab.relativePath === entry.relativePath;
      const isDraggingSelf = draggingRelPath === entry.relativePath;
      const isDropTarget = isDir && dropTargetDir === entry.relativePath;
      const rowDropDir = isDir ? entry.relativePath : getParentDir(entry.relativePath);

      return (
        <div key={entry.relativePath}>
          <div
            draggable
            onDragStart={e => handleEntryDragStart(e, entry)}
            onDragEnd={handleEntryDragEnd}
            onDragOver={e => handleDirDragOver(e, rowDropDir, isDir ? entry.relativePath : undefined)}
            onDrop={e => void handleDropIntoDir(e, rowDropDir)}
            onClick={() => {
              if (isDir) {
                void toggleDirectory(entry.relativePath);
              } else {
                void openFile(activeProject, entry.relativePath);
              }
            }}
            style={{ paddingLeft: `${depth * 14 + 8}px` }}
            data-testid={`fs-tree-entry-${entry.relativePath}`}
            data-drop-target={isDropTarget ? 'true' : undefined}
            className={`group mx-1.5 flex items-center justify-between gap-1 pr-1.5 py-[4.5px] rounded-[6px] text-[12px] cursor-pointer select-none transition-colors ${
              isDraggingSelf ? 'opacity-45 ' : ''
            }${
              isDropTarget
                ? 'bg-sc-accent-soft text-sc-accent-text ring-1 ring-inset ring-[var(--accent)] font-medium'
                : isSelected
                  ? 'bg-sc-active text-sc-text font-medium'
                  : entry.isIgnored
                    ? 'text-sc-muted/75 hover:bg-sc-card-hover hover:text-sc-secondary'
                    : 'text-sc-secondary hover:bg-sc-card-hover hover:text-sc-text'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {isDir ? (
                <>
                  {isExpanded ? (
                    <ChevronDown className="w-3 h-3 text-sc-muted shrink-0" />
                  ) : (
                    <ChevronRight className="w-3 h-3 text-sc-muted shrink-0" />
                  )}
                  {isExpanded ? (
                    <FolderOpen className="w-3.5 h-3.5 text-sc-amber/90 shrink-0" />
                  ) : (
                    <Folder className="w-3.5 h-3.5 text-sc-amber/75 shrink-0" />
                  )}
                </>
              ) : (
                <>
                  <span className="w-3 shrink-0" />
                  {renderFileTypeIcon(entry.name)}
                </>
              )}
              <span className="truncate" title={entry.relativePath}>
                {entry.name}
              </span>
            </div>

            {/* Hover action buttons */}
            <div
              className="hidden group-hover:flex items-center gap-0.5 shrink-0 bg-sc-elevated border border-sc-border rounded-md px-0.5 shadow-sm"
              onClick={e => e.stopPropagation()}
            >
              <span
                draggable
                onDragStart={e => handleNativeExternalDragStart(e, entry.relativePath)}
                data-testid={`fs-drag-external-${entry.relativePath}`}
                title={t('studio.files.dragOutExternal')}
                className="p-0.5 rounded hover:bg-sc-active text-sc-muted hover:text-sc-text cursor-grab active:cursor-grabbing"
              >
                <GripVertical className="w-3 h-3" />
              </span>
              {isDir && !activeProjectReadOnly && (
                <button
                  type="button"
                  title={t('studio.files.newFile')}
                  onClick={() =>
                    setInlinePrompt({
                      mode: 'create-file',
                      baseDir: entry.relativePath,
                      value: `${entry.relativePath}/`,
                    })
                  }
                  className="p-0.5 rounded hover:bg-sc-active text-sc-muted hover:text-sc-text"
                >
                  <FilePlus2 className="w-3 h-3" />
                </button>
              )}
              {!activeProjectReadOnly && (
                <>
                  <button
                    type="button"
                    title={t('studio.files.rename')}
                    onClick={() =>
                      setInlinePrompt({
                        mode: 'rename',
                        oldRelativePath: entry.relativePath,
                        value: entry.relativePath,
                      })
                    }
                    className="p-0.5 rounded hover:bg-sc-active text-sc-muted hover:text-sc-text"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    title={t('studio.files.moveToTrash')}
                    onClick={() =>
                      setPendingConfirm({
                        kind: 'trash',
                        projectId: activeProject.id,
                        relativePath: entry.relativePath,
                        name: entry.name,
                      })
                    }
                    className="p-0.5 rounded hover:bg-sc-rose-soft text-sc-muted hover:text-sc-rose"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </>
              )}
              <button
                type="button"
                title={t('studio.files.revealInFolder')}
                onClick={() => void api.fsRevealInFolder(activeProject.id, entry.relativePath)}
                className="p-0.5 rounded hover:bg-sc-active text-sc-muted hover:text-sc-text"
              >
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          </div>

          {isDir && isExpanded && renderTreeNodes(entry.relativePath, depth + 1)}
        </div>
      );
    });
  };

  const activeLangLabel = activeTab ? detectLanguageMeta(activeTab.relativePath).label : '';

  return (
    <div
      ref={paneRootRef}
      data-testid="project-files-pane"
      className="relative h-full flex flex-col bg-sc-app text-sc-text border-l border-sc-border min-w-0 overflow-hidden"
    >
      {/* Left edge drag resize handle (when in split mode) */}
      {!editorMaximized && (
        <div
          onPointerDown={handleDividerPointerDown}
          onPointerMove={handleDividerPointerMove}
          onPointerUp={handleDividerPointerUp}
          title="Drag to resize"
          className="absolute left-0 top-0 bottom-0 w-1.5 cursor-col-resize z-20 hover:bg-sc-accent-border transition-colors"
        />
      )}

      {/* Top pane header */}
      <div className="h-[36px] flex items-center justify-between gap-2 px-2.5 bg-sc-surface border-b border-sc-border shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <button
            type="button"
            onClick={() => setTreeCollapsed(c => !c)}
            title={t('studio.files.toggleTree')}
            className="p-1 rounded-md sc-btn-ghost shrink-0"
          >
            {treeCollapsed ? <PanelLeftOpen className="w-3.5 h-3.5" /> : <PanelLeftClose className="w-3.5 h-3.5" />}
          </button>

          <FileCode2 className="w-3.5 h-3.5 text-sc-muted shrink-0" />

          {projects.length > 0 ? (
            <Select
              size="xs"
              testId="files-project-selector"
              value={activeProject?.id ?? ''}
              onChange={onSelectProjectId}
              className="w-[186px] min-w-0"
              options={projects.map(p => ({
                value: p.id,
                label: p.name,
                hint: state.gitBranches[p.id] ?? undefined,
              }))}
            />
          ) : (
            <span className="text-[12px] font-medium text-sc-secondary">{t('studio.files.title')}</span>
          )}

          {activeProjectReadOnly && (
            <span className="flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-sc-amber-soft border border-sc-amber-border text-sc-amber text-[10px] shrink-0">
              <Lock className="w-2.5 h-2.5" />
              <span>{t('studio.files.readOnlyBadge')}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {toast && (
            <span
              className={`px-2 py-0.5 rounded-md text-[11px] border ${
                toast.ok
                  ? 'bg-sc-emerald-soft border-sc-emerald-border text-sc-emerald'
                  : 'bg-sc-rose-soft border-sc-rose-border text-sc-rose'
              }`}
            >
              {toast.text}
            </span>
          )}

          {!editorMaximized && (
            <div className="hidden md:flex items-center rounded-[8px] bg-sc-inset border border-sc-border p-[2px] text-[10px]">
              {[
                { label: '50%', value: 0.5 },
                { label: '65%', value: 0.65 },
              ].map(preset => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => onChangeSplitRatio(preset.value)}
                  className={`px-1.5 py-0.5 rounded-[6px] font-medium transition-all ${
                    Math.abs(editorRatio - preset.value) < 0.04
                      ? 'bg-sc-elevated text-sc-accent-text shadow-sc-pill border border-sc-border'
                      : 'text-sc-muted hover:text-sc-text border border-transparent'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={onToggleMaximize}
            data-testid="toggle-editor-maximize-btn"
            title={editorMaximized ? t('studio.files.restoreSplit') : t('studio.files.maximize')}
            className="p-1 rounded-md sc-btn-ghost"
          >
            {editorMaximized ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={onClosePane}
            data-testid="close-files-pane-btn"
            title={t('common.close')}
            className="p-1 rounded-md sc-btn-ghost"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Inline confirmation banner (trash or close unsaved tab) */}
      {pendingConfirm && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-sc-amber-soft border-b border-sc-amber-border text-xs text-sc-amber shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {pendingConfirm.kind === 'trash'
                ? t('studio.files.confirmTrash', { name: pendingConfirm.name })
                : t('studio.files.confirmCloseUnsaved', { name: pendingConfirm.name })}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setPendingConfirm(null)}
              className="px-2 py-0.5 rounded-md sc-btn-secondary text-[11px]"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmPending()}
              data-testid="files-confirm-action-btn"
              className="px-2 py-0.5 rounded-md bg-[var(--rose-solid)] hover:brightness-110 text-white text-[11px] font-medium"
            >
              {pendingConfirm.kind === 'trash' ? t('studio.files.moveToTrash') : t('common.close')}
            </button>
          </div>
        </div>
      )}

      {/* Main split body: Left tree + Right editor */}
      {!activeProject ? (
        <div className="flex-1 flex items-center justify-center p-6 text-center text-sc-muted text-xs">
          {t('studio.files.noProjects')}
        </div>
      ) : (
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left File Tree */}
          {!treeCollapsed && (
            <div className="w-[216px] shrink-0 flex flex-col border-r border-sc-border bg-sc-surface min-h-0">
              {/* Search & toolbar */}
              <div className="p-2 space-y-2 border-b border-sc-border shrink-0">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-sc-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    data-testid="files-search-input"
                    placeholder={t('studio.files.searchPlaceholder')}
                    className="w-full pl-7 pr-6 py-1 text-[11px] sc-input"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 text-sc-muted hover:text-sc-text"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-1 text-sc-muted">
                  <div className="flex items-center gap-0.5">
                    {!activeProjectReadOnly && (
                      <>
                        <button
                          type="button"
                          onClick={() => setInlinePrompt({ mode: 'create-file', baseDir: '', value: '' })}
                          data-testid="fs-new-file-btn"
                          title={t('studio.files.newFile')}
                          className="p-1 rounded-md sc-btn-ghost"
                        >
                          <FilePlus2 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setInlinePrompt({ mode: 'create-dir', baseDir: '', value: '' })}
                          data-testid="fs-new-folder-btn"
                          title={t('studio.files.newFolder')}
                          className="p-1 rounded-md sc-btn-ghost"
                        >
                          <FolderPlus className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => void refreshTree()}
                      data-testid="fs-refresh-tree-btn"
                      title={t('common.refresh')}
                      className="p-1 rounded-md sc-btn-ghost"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void api.fsRevealInFolder(activeProject.id, '')}
                      title={t('studio.files.revealInFolder')}
                      className="p-1 rounded-md sc-btn-ghost"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <span
                    onDragOver={e => handleDirDragOver(e, '')}
                    onDrop={e => void handleDropIntoDir(e, '')}
                    onDragLeave={e => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        clearTreeDragUi();
                      }
                    }}
                    data-testid="fs-tree-root-target"
                    className={`text-[10px] font-mono truncate px-1.5 py-0.5 rounded transition-colors ${
                      dropTargetDir === ''
                        ? 'bg-sc-accent-soft text-sc-accent-text ring-1 ring-[var(--accent)]'
                        : 'text-sc-muted'
                    }`}
                    title={activeProject.path}
                  >
                    {activeProject.name}
                  </span>
                </div>

                {/* Inline create / rename input form */}
                {inlinePrompt && (
                  <form
                    onSubmit={e => void handleSubmitInlinePrompt(e)}
                    className="p-2 sc-card border-sc-accent-border space-y-1.5"
                  >
                    <div className="text-[10.5px] text-sc-accent-text font-medium">
                      {inlinePrompt.mode === 'create-file'
                        ? t('studio.files.newFile')
                        : inlinePrompt.mode === 'create-dir'
                          ? t('studio.files.newFolder')
                          : t('studio.files.rename')}
                    </div>
                    <input
                      ref={promptInputRef}
                      value={inlinePrompt.value}
                      onChange={e => setInlinePrompt({ ...inlinePrompt, value: e.target.value })}
                      onKeyDown={e => {
                        if (e.key === 'Escape') {
                          setInlinePrompt(null);
                          setPromptError(null);
                        }
                      }}
                      data-testid="fs-inline-prompt-input"
                      placeholder={
                        inlinePrompt.mode === 'create-file'
                          ? t('studio.files.createFilePlaceholder')
                          : inlinePrompt.mode === 'create-dir'
                            ? t('studio.files.createFolderPlaceholder')
                            : t('studio.files.renamePlaceholder')
                      }
                      className="w-full px-2 py-1 text-[11px] font-mono sc-input"
                    />
                    {promptError && <div className="text-[10px] text-sc-rose">{promptError}</div>}
                    <div className="flex items-center justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setInlinePrompt(null);
                          setPromptError(null);
                        }}
                        className="px-2 py-0.5 rounded-md sc-btn-ghost text-[10.5px]"
                      >
                        {t('common.cancel')}
                      </button>
                      <button
                        type="submit"
                        data-testid="fs-inline-prompt-submit"
                        className="px-2 py-0.5 rounded-md sc-btn-primary text-[10.5px] font-medium"
                      >
                        <Check className="w-3 h-3 inline mr-0.5" />
                        {t('common.save')}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Tree or search results */}
              <div
                data-testid="fs-tree-drop-zone"
                data-drop-root={dropTargetDir === '' ? 'true' : undefined}
                onDragOver={e => handleDirDragOver(e, '')}
                onDrop={e => void handleDropIntoDir(e, '')}
                onDragLeave={e => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    clearTreeDragUi();
                  }
                }}
                className={`flex-1 overflow-y-auto py-1.5 transition-colors ${
                  dropTargetDir === ''
                    ? 'bg-sc-accent-soft/50 ring-1 ring-inset ring-[var(--accent)]'
                    : ''
                }`}
              >
                {dropTargetDir === '' && dropMode && (
                  <div className="mx-2 mb-1.5 px-2 py-1 rounded-md border border-dashed border-[var(--accent)] bg-sc-accent-soft text-sc-accent-text text-[10.5px] text-center">
                    {t('studio.files.dropToRootHint')}
                  </div>
                )}
                {treeError && (
                  <div className="m-2 p-2 rounded-lg bg-sc-rose-soft border border-sc-rose-border text-sc-rose text-[11px]">
                    {treeError}
                  </div>
                )}

                {searchQuery.trim() ? (
                  <div className="space-y-0.5 px-1.5">
                    {searching && <div className="px-2 py-2 text-[11px] text-sc-muted">Searching…</div>}
                    {!searching && searchResults.length === 0 && (
                      <div className="px-2 py-2 text-[11px] text-sc-muted">{t('studio.files.noMatches')}</div>
                    )}
                    {searchResults.map(match => (
                      <button
                        key={match.relativePath}
                        type="button"
                        draggable
                        onDragStart={e => handleEntryDragStart(e, match)}
                        onDragEnd={handleEntryDragEnd}
                        onClick={() => {
                          if (match.kind === 'file') {
                            void openFile(activeProject, match.relativePath);
                          } else {
                            setSearchQuery('');
                            setExpandedDirs(prev => ({ ...prev, [match.relativePath]: true }));
                            void loadDirectory(activeProject.id, match.relativePath);
                          }
                        }}
                        className="w-full text-left px-2 py-1.5 rounded-[7px] hover:bg-sc-active flex flex-col gap-0.5 transition-colors"
                      >
                        <div className="flex items-center gap-1.5 text-[11.5px] text-sc-text">
                          {match.kind === 'directory' ? (
                            <Folder className="w-3.5 h-3.5 text-sc-amber/80 shrink-0" />
                          ) : (
                            renderFileTypeIcon(match.name)
                          )}
                          <span className="truncate font-medium">{match.name}</span>
                        </div>
                        <span className="text-[10px] font-mono text-sc-muted truncate pl-5">
                          {match.relativePath}
                        </span>
                      </button>
                    ))}
                    {searchTruncated && (
                      <div className="px-2 py-1 text-[10px] text-sc-muted">
                        Showing top {searchResults.length} results…
                      </div>
                    )}
                  </div>
                ) : (
                  renderTreeNodes('', 0)
                )}
              </div>
            </div>
          )}

          {/* Right Multi-Tab Editor Area */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-sc-app">
            {/* Open file tabs strip */}
            {tabs.length > 0 && (
              <div className="flex items-center gap-1 px-2 py-1.5 bg-sc-surface border-b border-sc-border overflow-x-auto shrink-0">
                {tabs.map(tab => {
                  const isActive = tab.key === activeTabKey;
                  const isDirty = tab.kind === 'text' && tab.content !== tab.savedContent;
                  return (
                    <div
                      key={tab.key}
                      onClick={() => setActiveTabKey(tab.key)}
                      title={`${tab.projectName}/${tab.relativePath}`}
                      data-testid={`editor-tab-${tab.relativePath}`}
                      className={`group flex items-center gap-1.5 px-2.5 py-1 rounded-[7px] text-[11.5px] cursor-pointer max-w-[190px] shrink-0 transition-all ${
                        isActive
                          ? 'bg-sc-elevated text-sc-text border border-sc-border-default shadow-sc-pill font-medium'
                          : 'text-sc-secondary border border-transparent hover:bg-sc-active hover:text-sc-text'
                      }`}
                    >
                      <span className="truncate">{tab.name}</span>
                      {isDirty && <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0" />}
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          requestCloseTab(tab);
                        }}
                        className={`p-0.5 rounded hover:bg-sc-active text-sc-muted hover:text-sc-text shrink-0 transition-opacity ${
                          isActive ? 'opacity-65 hover:opacity-100' : 'opacity-0 group-hover:opacity-100'
                        }`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Editor toolbar for active file */}
            {activeTab ? (
              <>
                <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-sc-surface border-b border-sc-border text-[11px] shrink-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className="font-mono text-sc-secondary truncate"
                      title={`${activeTab.projectName}/${activeTab.relativePath}`}
                    >
                      <span className="text-sc-muted">{activeTab.projectName}/</span>
                      {activeTab.relativePath}
                    </span>
                    {activeTabDirty && (
                      <span className="px-1.5 py-[1px] rounded-md bg-sc-accent-soft text-sc-accent-text text-[10px] shrink-0">
                        {t('studio.files.modifiedBadge')}
                      </span>
                    )}
                    {activeTabReadOnly && activeTab.kind === 'text' && (
                      <span className="px-1.5 py-[1px] rounded-md bg-sc-amber-soft text-sc-amber text-[10px] shrink-0">
                        {t('studio.files.readOnlyBadge')}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleSendToChat()}
                      data-testid="fs-send-to-chat-btn"
                      title={t('studio.files.sendToChat')}
                      className="flex items-center gap-1 h-[24px] px-2 rounded-[6px] sc-btn-secondary text-sc-text text-[11px] font-medium transition-all"
                    >
                      <MessageSquarePlus className="w-3 h-3 text-sc-accent-text" />
                      <span className="hidden sm:inline">{t('studio.files.sendToChat')}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const proj = projects.find(p => p.id === activeTab.projectId);
                        if (proj) void openFile(proj, activeTab.relativePath, true);
                      }}
                      title={t('studio.files.reload')}
                      className="p-1 rounded-md sc-btn-ghost"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${activeTab.loading ? 'animate-spin text-sc-accent-text' : ''}`}
                      />
                    </button>

                    {activeTab.kind === 'text' && !activeTabReadOnly && (
                      <button
                        type="button"
                        disabled={!activeTabDirty || activeTab.saving}
                        onClick={() => void handleSaveTab(activeTab.key, false)}
                        data-testid="fs-save-file-btn"
                        title={`${t('studio.files.save')} (Cmd/Ctrl+S)`}
                        className={`flex items-center gap-1 px-2.5 py-0.5 rounded-[7px] font-medium transition-all ${
                          activeTabDirty
                            ? 'sc-btn-primary'
                            : 'bg-sc-active text-sc-muted cursor-not-allowed'
                        }`}
                      >
                        <Save className="w-3 h-3" />
                        <span>{activeTab.saving ? t('studio.files.saving') : t('studio.files.save')}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void api.fsRevealInFolder(activeTab.projectId, activeTab.relativePath)}
                      title={t('studio.files.revealInFolder')}
                      className="p-1 rounded-md sc-btn-ghost"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Disk conflict banner */}
                {activeTab.conflict && (
                  <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-sc-amber-soft border-b border-sc-amber-border text-[11px] text-sc-amber shrink-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{t('studio.files.conflictBanner')}</span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          const proj = projects.find(p => p.id === activeTab.projectId);
                          if (proj) void openFile(proj, activeTab.relativePath, true);
                        }}
                        className="px-2 py-0.5 rounded-md sc-btn-secondary"
                      >
                        {t('studio.files.reloadLatest')}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveTab(activeTab.key, true)}
                        className="px-2 py-0.5 rounded-md bg-[var(--amber-solid)] hover:brightness-110 text-white font-medium"
                      >
                        {t('studio.files.forceOverwrite')}
                      </button>
                    </div>
                  </div>
                )}

                {/* Error banner */}
                {activeTab.error && (
                  <div className="px-3 py-1.5 bg-sc-rose-soft border-b border-sc-rose-border text-[11px] text-sc-rose shrink-0">
                    {activeTab.error}
                  </div>
                )}

                {/* Main viewer / editor body */}
                <div className="flex-1 min-h-0 overflow-hidden relative">
                  {activeTab.loading ? (
                    <div className="w-full h-full flex items-center justify-center text-xs text-sc-muted">
                      Loading {activeTab.name}…
                    </div>
                  ) : activeTab.kind === 'text' ? (
                    <CodeEditorView
                      docKey={`${activeTab.key}#${activeTab.loadVersion}`}
                      filePath={activeTab.relativePath}
                      value={activeTab.content}
                      readOnly={activeTabReadOnly}
                      isDark={Boolean(isDark)}
                      onChange={nextValue => {
                        setTabs(prev =>
                          prev.map(tab => (tab.key === activeTab.key ? { ...tab, content: nextValue } : tab)),
                        );
                      }}
                      onSave={() => void handleSaveTab(activeTab.key, false)}
                      onSelectionChange={setSelectionInfo}
                    />
                  ) : activeTab.kind === 'image' ? (
                    <div className="w-full h-full overflow-auto flex flex-col items-center justify-center p-6 gap-3 bg-sc-app">
                      <img
                        src={activeTab.content}
                        alt={activeTab.name}
                        className="max-w-full max-h-[80%] object-contain rounded-xl border border-sc-border shadow-lg bg-sc-surface"
                      />
                      <div className="text-[11px] text-sc-muted font-mono">
                        {activeTab.name} · {formatFileSize(activeTab.size)}
                      </div>
                    </div>
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center p-6 gap-3 text-center">
                      <AlertTriangle className="w-7 h-7 text-sc-amber opacity-80" />
                      <div className="text-xs text-sc-secondary">
                        {activeTab.kind === 'too-large'
                          ? t('studio.files.tooLargeNotice', { size: formatFileSize(activeTab.size) })
                          : t('studio.files.binaryNotice')}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void api.fsOpenExternal(activeTab.projectId, activeTab.relativePath)}
                          className="px-3 py-1.5 rounded-lg sc-btn-primary text-xs font-medium"
                        >
                          {t('studio.files.openExternal')}
                        </button>
                        <button
                          type="button"
                          onClick={() => void api.fsRevealInFolder(activeTab.projectId, activeTab.relativePath)}
                          className="px-3 py-1.5 rounded-lg sc-btn-secondary text-xs"
                        >
                          {t('studio.files.revealInFolder')}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Editor micro status bar */}
                <div className="h-[22px] flex items-center justify-between px-3 bg-sc-surface border-t border-sc-border text-[10px] font-mono text-sc-muted tabular-nums shrink-0">
                  <div className="flex items-center gap-3">
                    {activeTab.kind === 'text' && selectionInfo && (
                      <span>
                        Ln {selectionInfo.line}, Col {selectionInfo.col}
                        {selectionInfo.selectedLength > 0 ? ` (${selectionInfo.selectedLength} sel)` : ''}
                      </span>
                    )}
                    <span>{formatFileSize(activeTab.size)}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span>{activeLangLabel}</span>
                    <span>UTF-8</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center gap-2.5 text-sc-muted text-xs p-6 text-center">
                <FileCode2 className="w-8 h-8 text-sc-faint" />
                <p>{t('studio.files.selectFileHint')}</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
