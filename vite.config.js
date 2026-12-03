import { defineConfig } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

const BLOCKED_DEV_PREFIXES = [
  '/game design',
  '/.agents',
  '/.git',
  '/scripts',
  '/tests',
  '/docs',
  '/dist/',
  '/dist-web',
  '/playwright-report',
  '/test-results',
  '/.env',
  '/package.json',
  '/package-lock.json',
  '/readme.md',
  '/agents.md',
  '/gemini.md',
  '/changelog.md',
  '/vite.config.js',
  '/tailwind.config.js',
  '/postcss.config.js',
  '/playwright.config.js',
  '/playwright.prod.config.js'
];

function isBlockedDevPath(rawUrl) {
  let pathname = (rawUrl || '/').split('?')[0];
  try {
    pathname = decodeURIComponent(pathname);
  } catch (_) {
    return true;
  }
  const lower = pathname.toLowerCase();
  if (lower.includes('..')) return true;
  return BLOCKED_DEV_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(prefix + '/') || (prefix.endsWith('/') && lower.startsWith(prefix)));
}

function aethelgardPlugin() {
  return {
    name: 'aethelgard-dual-path-and-guard',

    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (isBlockedDevPath(req.url)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Not Found');
          return;
        }
        const [pathname, query] = (req.url || '/').split('?');
        if (pathname === '/' || pathname === '') {
          req.url = '/wargame.html' + (query ? '?' + query : '');
        }
        next();
      });
    },

    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        if (isBlockedDevPath(req.url)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Not Found');
          return;
        }
        const [pathname, query] = (req.url || '/').split('?');
        if (pathname === '/' || pathname === '') {
          req.url = '/wargame.html' + (query ? '?' + query : '');
        }
        next();
      });
    },

    transformIndexHtml: {
      order: 'pre',
      handler(html, ctx) {
        const isWargame = Boolean(ctx && ctx.filename && ctx.filename.toLowerCase().endsWith('wargame.html'));
        const moduleEntry = isWargame ? '/src/wargame/main.js' : '/src/main.js';

        let next = html;
        // Remove legacy Tailwind Play CDN script and replace with local compiled Tailwind + Fontsource CSS
        next = next.replace(
          /<script\b[^>]*data-legacy-tailwind[^>]*><\/script>\s*/gi,
          '<link rel="stylesheet" href="/styles/tailwind.css" />\n  '
        );
        // Remove external Google Fonts links so Vite dev/prod makes zero external font requests
        next = next.replace(/<link\b[^>]*data-legacy-fonts[^>]*>\s*/gi, '');
        // Replace dynamic file:// fallback script loader with static ES module entry for Vite bundling
        next = next.replace(
          /<script\b[^>]*data-legacy-entry[^>]*>[\s\S]*?<\/script>/gi,
          `<script type="module" src="${moduleEntry}"></script>`
        );
        return next;
      }
    }
  };
}

export default defineConfig({
  root: __dirname,
  publicDir: false,
  plugins: [aethelgardPlugin()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
    strictPort: false
  },
  build: {
    outDir: 'dist-web',
    emptyOutDir: true,
    rollupOptions: {
      input: {
        wargame: resolve(__dirname, 'wargame.html'),
        roguelike: resolve(__dirname, 'index.html')
      }
    }
  }
});
