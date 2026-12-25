// Copyright (c) 2026 SuperCodex Studio Contributors
// SPDX-License-Identifier: GPL-3.0-or-later

import React, { useEffect, useRef } from 'react';
import { basicSetup } from 'codemirror';
import { indentWithTab } from '@codemirror/commands';
import { cpp } from '@codemirror/lang-cpp';
import { css } from '@codemirror/lang-css';
import { go } from '@codemirror/lang-go';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { EditorView, keymap } from '@codemirror/view';

export interface EditorSelectionInfo {
  line: number;
  col: number;
  startLine: number;
  endLine: number;
  selectedText: string;
  selectedLength: number;
}

interface CodeEditorViewProps {
  /** Changes whenever switching files or reloading from disk so undo history resets cleanly */
  docKey: string;
  filePath: string;
  value: string;
  readOnly: boolean;
  isDark: boolean;
  onChange: (nextValue: string) => void;
  onSave: () => void;
  onSelectionChange?: (info: EditorSelectionInfo) => void;
}

export function detectLanguageMeta(filePath: string): { label: string; ext: Extension[] } {
  const lower = filePath.toLowerCase();
  const base = lower.split('/').pop() ?? lower;
  const dotIdx = base.lastIndexOf('.');
  const suffix = dotIdx >= 0 ? base.slice(dotIdx) : '';

  if (suffix === '.ts') return { label: 'TypeScript', ext: [javascript({ typescript: true })] };
  if (suffix === '.tsx') return { label: 'TSX', ext: [javascript({ typescript: true, jsx: true })] };
  if (suffix === '.js' || suffix === '.mjs' || suffix === '.cjs') return { label: 'JavaScript', ext: [javascript()] };
  if (suffix === '.jsx') return { label: 'JSX', ext: [javascript({ jsx: true })] };
  if (suffix === '.json' || suffix === '.jsonc' || base === '.eslintrc' || base === '.prettierrc') {
    return { label: 'JSON', ext: [json()] };
  }
  if (suffix === '.html' || suffix === '.htm' || suffix === '.vue' || suffix === '.svelte') {
    return { label: 'HTML', ext: [html()] };
  }
  if (suffix === '.css' || suffix === '.scss' || suffix === '.less') return { label: 'CSS', ext: [css()] };
  if (suffix === '.md' || suffix === '.mdx' || suffix === '.markdown') return { label: 'Markdown', ext: [markdown()] };
  if (suffix === '.py' || suffix === '.pyi') return { label: 'Python', ext: [python()] };
  if (suffix === '.rs') return { label: 'Rust', ext: [rust()] };
  if (suffix === '.go') return { label: 'Go', ext: [go()] };
  if (suffix === '.yml' || suffix === '.yaml') return { label: 'YAML', ext: [yaml()] };
  if (suffix === '.sql') return { label: 'SQL', ext: [sql()] };
  if (suffix === '.xml' || suffix === '.svg' || suffix === '.plist' || suffix === '.xhtml') {
    return { label: suffix === '.svg' ? 'SVG / XML' : 'XML', ext: [xml()] };
  }
  if (
    suffix === '.c' ||
    suffix === '.h' ||
    suffix === '.cc' ||
    suffix === '.cpp' ||
    suffix === '.hpp' ||
    suffix === '.m' ||
    suffix === '.mm'
  ) {
    return { label: 'C / C++', ext: [cpp()] };
  }
  if (suffix === '.toml') return { label: 'TOML', ext: [] };
  if (suffix === '.sh' || suffix === '.bash' || suffix === '.zsh') return { label: 'Shell', ext: [] };
  if (suffix === '.swift') return { label: 'Swift', ext: [] };
  if (base === 'dockerfile') return { label: 'Dockerfile', ext: [] };
  return { label: 'Plain Text', ext: [] };
}

const baseWorkbenchTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '12.5px',
    fontFamily:
      'JetBrains Mono, SF Mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  },
  '.cm-scroller': {
    overflow: 'auto',
    lineHeight: '1.6',
  },
  '.cm-content': {
    padding: '10px 0',
  },
  '.cm-gutters': {
    borderRight: '1px solid var(--border-subtle)',
    minWidth: '40px',
  },
  '&.cm-focused': {
    outline: 'none',
  },
});

const darkSurfaceOverride = EditorView.theme(
  {
    '&.cm-editor': {
      backgroundColor: '#0b0c0e !important',
    },
    '.cm-scroller': {
      backgroundColor: '#0b0c0e',
    },
    '.cm-gutters': {
      backgroundColor: '#0e1014 !important',
      color: '#525766',
      borderRight: '1px solid rgba(255, 255, 255, 0.068) !important',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(255, 255, 255, 0.045) !important',
      color: '#d4d8e2',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(255, 255, 255, 0.026) !important',
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
      backgroundColor: 'rgba(110, 142, 251, 0.22) !important',
    },
    '.cm-cursor': {
      borderLeftColor: '#f0f1f4 !important',
    },
  },
  { dark: true },
);

const lightSurfaceOverride = EditorView.theme(
  {
    '&': {
      backgroundColor: '#ffffff',
      color: '#111318',
    },
    '.cm-gutters': {
      backgroundColor: '#f8f9fb',
      color: '#8f96a8',
      borderRight: '1px solid rgba(15, 23, 42, 0.075)',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(15, 23, 42, 0.045)',
      color: '#111318',
    },
    '.cm-activeLine': {
      backgroundColor: 'rgba(15, 23, 42, 0.028)',
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
      backgroundColor: 'rgba(59, 102, 245, 0.16) !important',
    },
  },
  { dark: false },
);

function buildSelectionInfo(state: EditorState): EditorSelectionInfo {
  const sel = state.selection.main;
  const headLine = state.doc.lineAt(sel.head);
  const startLine = state.doc.lineAt(sel.from).number;
  const endLine = state.doc.lineAt(sel.to).number;
  const selectedLength = Math.max(0, sel.to - sel.from);
  const selectedText = selectedLength > 0 ? state.doc.sliceString(sel.from, Math.min(sel.to, sel.from + 12_000)) : '';
  return {
    line: headLine.number,
    col: sel.head - headLine.from + 1,
    startLine,
    endLine,
    selectedText,
    selectedLength,
  };
}

export const CodeEditorView: React.FC<CodeEditorViewProps> = ({
  docKey,
  filePath,
  value,
  readOnly,
  isDark,
  onChange,
  onSave,
  onSelectionChange,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompRef = useRef(new Compartment());
  const readOnlyCompRef = useRef(new Compartment());
  const themeCompRef = useRef(new Compartment());
  const callbacksRef = useRef({ onChange, onSave, onSelectionChange });
  callbacksRef.current = { onChange, onSave, onSelectionChange };

  // Recreate EditorView when docKey changes (switching files or reloading from disk)
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const langMeta = detectLanguageMeta(filePath);
    const state = EditorState.create({
      doc: value,
      extensions: [
        basicSetup,
        keymap.of([
          indentWithTab,
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              callbacksRef.current.onSave();
              return true;
            },
          },
        ]),
        baseWorkbenchTheme,
        themeCompRef.current.of(isDark ? [oneDark, darkSurfaceOverride] : [lightSurfaceOverride]),
        langCompRef.current.of(langMeta.ext),
        readOnlyCompRef.current.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            callbacksRef.current.onChange(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            callbacksRef.current.onSelectionChange?.(buildSelectionInfo(update.state));
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    callbacksRef.current.onSelectionChange?.(buildSelectionInfo(view.state));

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Intentionally keyed by docKey so typing does not recreate the view;
    // dynamic updates to readOnly / theme / language are reconfigured below via Compartments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docKey]);

  // Dynamically update readOnly without resetting cursor/undo stack
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompRef.current.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
      ]),
    });
  }, [readOnly]);

  // Dynamically update theme
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompRef.current.reconfigure(isDark ? [oneDark, darkSurfaceOverride] : [lightSurfaceOverride]),
    });
  }, [isDark]);

  // Dynamically update syntax highlighting if file was renamed
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const langMeta = detectLanguageMeta(filePath);
    view.dispatch({
      effects: langCompRef.current.reconfigure(langMeta.ext),
    });
  }, [filePath]);

  return (
    <div
      ref={hostRef}
      data-testid="code-editor-host"
      className="w-full h-full overflow-hidden"
    />
  );
};
