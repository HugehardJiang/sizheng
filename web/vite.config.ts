import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const pkg = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as {
  version: string;
};
const appVersion = (process.env.APP_VERSION || pkg.version).trim().replace(/^v/i, '');

function injectSwVersionPlugin(version: string, outDirName: string): Plugin {
  return {
    name: 'inject-sw-version',
    closeBundle() {
      const swPath = resolve(__dirname, outDirName, 'sw.js');
      if (!existsSync(swPath)) return;
      let content = readFileSync(swPath, 'utf8');
      content = content.replace(/__SW_CACHE_VERSION__/g, version);
      const assetsDir = resolve(__dirname, outDirName, 'assets');
      if (existsSync(assetsDir)) {
        const assetUrls = readdirSync(assetsDir)
          .filter((name) => {
            const lower = name.toLowerCase();
            return !lower.includes('admin') && !lower.includes('setup') && !lower.includes('seasonal');
          })
          .sort()
          .map((name) => `./assets/${name}`);
        content = content.replace(
          /const BUILD_ASSET_URLS = \[\];/,
          `const BUILD_ASSET_URLS = [${assetUrls.map((u) => JSON.stringify(u)).join(', ')}];`,
        );
      }
      writeFileSync(swPath, content, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), injectSwVersionPlugin(appVersion, 'dist')],
  base: '/',
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8080',
      '/data': 'http://127.0.0.1:8080',
      '/healthz': 'http://127.0.0.1:8080',
    },
  },
  build: {
    outDir: 'dist',
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('node_modules')) {
            return 'vendor';
          }
          return undefined;
        },
      },
    },
  },
});
