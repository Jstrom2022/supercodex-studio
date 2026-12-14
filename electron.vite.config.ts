import fs from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import * as esbuild from 'esbuild';

const sharedAliases = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@chat-engine': resolve(__dirname, 'src/chat-engine'),
  '@main': resolve(__dirname, 'src/main'),
  '@renderer': resolve(__dirname, 'src/renderer'),
};

/**
 * Sandboxed Electron preloads (`sandbox: true`) cannot `require("./chunks/...")`.
 * Rollup enforces chunk splitting for multi-entry builds, so after Rollup emits
 * we re-bundle each preload entry with esbuild into a strictly self-contained CJS file.
 */
function singleFileSandboxedPreloadsPlugin() {
  const entries = [
    { name: 'shell-preload', file: resolve(__dirname, 'src/preload/shell-preload.ts') },
    { name: 'chat-preload', file: resolve(__dirname, 'src/preload/chat-preload.ts') },
    { name: 'preview-preload', file: resolve(__dirname, 'src/preload/preview-preload.ts') },
  ];
  const outDir = resolve(__dirname, 'out/preload');

  return {
    name: 'supercodex-single-file-sandboxed-preloads',
    async closeBundle() {
      fs.mkdirSync(outDir, { recursive: true });
      for (const entry of entries) {
        await esbuild.build({
          entryPoints: [entry.file],
          bundle: true,
          platform: 'browser',
          target: 'chrome134',
          format: 'cjs',
          outfile: resolve(outDir, `${entry.name}.cjs`),
          external: ['electron'],
          alias: sharedAliases,
          define: {
            'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'production'),
          },
          logLevel: 'silent',
        });
      }
      const chunksDir = resolve(outDir, 'chunks');
      if (fs.existsSync(chunksDir)) {
        fs.rmSync(chunksDir, { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: sharedAliases,
    },
    build: {
      outDir: 'out/main',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
        },
        external: ['node:sqlite'],
      },
    },
  },
  preload: {
    plugins: [singleFileSandboxedPreloadsPlugin()],
    resolve: {
      alias: sharedAliases,
    },
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        external: ['electron'],
        input: {
          'shell-preload': resolve(__dirname, 'src/preload/shell-preload.ts'),
          'chat-preload': resolve(__dirname, 'src/preload/chat-preload.ts'),
          'preview-preload': resolve(__dirname, 'src/preload/preview-preload.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [react()],
    resolve: {
      alias: sharedAliases,
    },
    build: {
      outDir: resolve(__dirname, 'out/renderer'),
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
        },
      },
    },
  },
});
