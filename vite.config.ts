import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

export default defineConfig(() => {
  return {
    base: './',
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        filename: 'sw.js',
        manifestFilename: 'manifest.json',
        manifest: {
          id: './',
          name: 'EA BIG Editor',
          short_name: 'BIG Editor',
          description:
            'Aplikasi mandiri offline untuk membuka, mengedit, dan mengemas ulang file arsip EA (.big).',
          theme_color: '#0B1120',
          background_color: '#0B1120',
          display: 'standalone',
          start_url: './',
          scope: './',
          icons: [
            {
              src: './pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: './pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: './pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          skipWaiting: false,
          clientsClaim: false,
          cleanupOutdatedCaches: true,
          navigateFallback: 'index.html',
          globPatterns: ['assets/**/*.{js,css}', 'index.html', 'icon.svg', 'apple-touch-icon.png'],
          globIgnores: ['**/assets/aistudio/**', '**/ea-big-editor-offline.zip'],
          navigateFallbackDenylist: [/ea-big-editor-offline\.zip$/],
          runtimeCaching: [
            {
              urlPattern: ({ url, sameOrigin }) =>
                sameOrigin && !url.pathname.endsWith('ea-big-editor-offline.zip'),
              handler: 'CacheFirst',
              options: {
                cacheName: 'ea-big-editor-local-cache',
                expiration: {
                  maxEntries: 64,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
      {
        name: 'serve-offline-bundle-zip',
        configureServer(server) {
          server.middlewares.use('/ea-big-editor-offline.zip', (req, res, next) => {
            const zipPath = path.resolve(__dirname, 'ea-big-editor-offline.zip');
            if (!fs.existsSync(zipPath)) return next();
            const stat = fs.statSync(zipPath);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/zip');
            res.setHeader('Content-Length', String(stat.size));
            res.setHeader(
              'Content-Disposition',
              'attachment; filename="EA-BIG-Editor-Offline-dist-Kode.zip"'
            );
            if (req.method === 'HEAD') {
              res.end();
              return;
            }
            fs.createReadStream(zipPath).pipe(res);
          });
        },
        configurePreviewServer(server) {
          server.middlewares.use('/ea-big-editor-offline.zip', (req, res, next) => {
            const zipPath = path.resolve(__dirname, 'ea-big-editor-offline.zip');
            if (!fs.existsSync(zipPath)) return next();
            const stat = fs.statSync(zipPath);
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/zip');
            res.setHeader('Content-Length', String(stat.size));
            res.setHeader(
              'Content-Disposition',
              'attachment; filename="EA-BIG-Editor-Offline-dist-Kode.zip"'
            );
            if (req.method === 'HEAD') {
              res.end();
              return;
            }
            fs.createReadStream(zipPath).pipe(res);
          });
        },
      },
      // Copies src/assets into dist/, strips dev chat screenshots, and exposes offline bundle zip on static preview hosts.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const chatScreenshotsDir = path.resolve(distDir, 'assets/aistudio');
          if (fs.existsSync(chatScreenshotsDir)) {
            fs.rmSync(chatScreenshotsDir, {recursive: true, force: true});
          }
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          const rootZip = path.resolve(__dirname, 'ea-big-editor-offline.zip');
          const distZip = path.resolve(distDir, 'ea-big-editor-offline.zip');
          if (fs.existsSync(distDir) && fs.existsSync(rootZip)) {
            fs.copyFileSync(rootZip, distZip);
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
