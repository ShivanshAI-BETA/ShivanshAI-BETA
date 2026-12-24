import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { execSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';

function packageExtension(): Plugin {
  return {
    name: 'package-extension',
    closeBundle() {
      const root = process.cwd();
      const dist = resolve(root, 'dist');
      const zip = resolve(root, '..', 'ShivanshAI-extension.zip');
      if (!existsSync(dist)) return;
      rmSync(zip, { force: true });
      execSync(`zip -r "${zip}" . -x "*.DS_Store"`, { cwd: dist, stdio: 'inherit' });
      console.log(`Packaged extension: ${zip}`);
    }
  };
}

// Main build: sidepanel (React) + background service worker + website bridge.
export default defineConfig({
  plugins: [react(), packageExtension()],
  base: './',
  worker: { format: 'es' },
  resolve: {
    alias: {
      '@shared': resolve(process.cwd(), 'src/shared')
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        sidepanel: resolve(process.cwd(), 'src/sidepanel/index.html'),
        background: resolve(process.cwd(), 'src/background/index.ts'),
        contentBridge: resolve(process.cwd(), 'src/content/bridge.ts')
      },
      output: {
        entryFileNames: (chunk) => {
          if (chunk.name === 'background') return 'background.js';
          if (chunk.name === 'contentBridge') return 'content-bridge.js';
          return 'assets/[name]-[hash].js';
        },
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]'
      }
    }
  }
});
