import { defineConfig } from 'vite';
import { resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const __dirname = dirname(fileURLToPath(import.meta.url));

const DEFAULT_AG013_BASE = 'G:\\Projects\\Aethlgard_Asset_Studio\\Prototype_Assets\\AG-01.3';
const DEFAULT_UAL1_GLB = 'G:\\Projects\\Aethlgard_Asset_Studio\\Tools\\Blender\\Animation_Library\\Quaternius\\UAL1\\Universal Animation Library[Standard]\\Unreal-Godot\\UAL1_Standard.glb';
const PROTO_ASSET_PREFIX = '/__proto_assets__/';

const BLOCKED_DEV_PREFIXES = [
  '/game design',
  '/.agents',
  '/.git',
  '/scripts',
  '/server',
  '/.aethelgard-runtime',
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

function isLoopbackAddress(addr) {
  if (!addr) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isContainedRealPath(candidatePath, allowedRootReal) {
  try {
    const candidateReal = fs.realpathSync(candidatePath);
    const rootLower = allowedRootReal.toLowerCase();
    const candLower = candidateReal.toLowerCase();
    if (candLower === rootLower) return { ok: true, realPath: candidateReal };
    const prefix = rootLower.endsWith(sep) ? rootLower : (rootLower + sep);
    if (candLower.startsWith(prefix)) return { ok: true, realPath: candidateReal };
    return { ok: false, realPath: null };
  } catch (_) {
    return { ok: false, realPath: null };
  }
}

function buildDevPrototypeAssetTable() {
  const files = new Map();
  let sanitizedRegistryJson = null;

  try {
    let ag013Dir = process.env.AETHELGARD_AG013_DIR || null;
    if (!ag013Dir) {
      const latestTxt = resolve(DEFAULT_AG013_BASE, 'latest.txt');
      if (fs.existsSync(latestTxt)) {
        const rawDir = fs.readFileSync(latestTxt, 'utf8').trim();
        if (rawDir) ag013Dir = rawDir;
      }
    }

    if (ag013Dir && fs.existsSync(ag013Dir)) {
      const ag013RootReal = fs.realpathSync(ag013Dir);
      const regCandidate = resolve(ag013RootReal, 'registry.json');
      const regCheck = isContainedRealPath(regCandidate, ag013RootReal);
      if (regCheck.ok && fs.statSync(regCheck.realPath).isFile()) {
        const rawReg = JSON.parse(fs.readFileSync(regCheck.realPath, 'utf8'));
        const safeAssets = {};
        const assetIds = Object.keys((rawReg && rawReg.assets) || {});
        for (const assetId of assetIds) {
          if (!/^[a-z0-9._-]+$/i.test(assetId) || assetId.includes('..')) continue;
          const entry = rawReg.assets[assetId];
          if (!entry || typeof entry !== 'object') continue;
          const modelRel = typeof entry.model === 'string' ? entry.model : `${assetId}/model.glb`;
          const spriteRel = typeof entry.sprite === 'string' ? entry.sprite : `${assetId}/sprite.png`;
          const modelCheck = isContainedRealPath(resolve(ag013RootReal, modelRel), ag013RootReal);
          const spriteCheck = isContainedRealPath(resolve(ag013RootReal, spriteRel), ag013RootReal);
          if (modelCheck.ok && fs.statSync(modelCheck.realPath).isFile()) {
            files.set(`/ag013/${assetId}/model.glb`, {
              filePath: modelCheck.realPath,
              rootReal: ag013RootReal,
              contentType: 'model/gltf-binary'
            });
          }
          if (spriteCheck.ok && fs.statSync(spriteCheck.realPath).isFile()) {
            files.set(`/ag013/${assetId}/sprite.png`, {
              filePath: spriteCheck.realPath,
              rootReal: ag013RootReal,
              contentType: 'image/png'
            });
          }
          safeAssets[assetId] = {
            id: assetId,
            prototype_only: true,
            model: modelCheck.ok ? `${PROTO_ASSET_PREFIX}ag013/${assetId}/model.glb` : null,
            sprite: spriteCheck.ok ? `${PROTO_ASSET_PREFIX}ag013/${assetId}/sprite.png` : null,
            sprite_quality: entry.sprite_quality || null,
            dimensions: Array.isArray(entry.dimensions) ? entry.dimensions.slice(0, 3) : null,
            pack: typeof entry.pack === 'string' ? entry.pack : null,
            name: typeof entry.name === 'string' ? entry.name : null,
            license_status: typeof entry.license_status === 'string' ? entry.license_status : 'prototype_only'
          };
        }
        sanitizedRegistryJson = JSON.stringify({
          schema_version: rawReg.schema_version || 1,
          status: 'prototype_only',
          units: rawReg.units || 'provisional scene units',
          assets: safeAssets
        });
      }
    }
  } catch (_) {
    // Graceful degradation when local prototype studio folder is absent
  }

  try {
    const ual1Path = process.env.AETHELGARD_UAL1_GLB || DEFAULT_UAL1_GLB;
    if (ual1Path && fs.existsSync(ual1Path)) {
      const ual1Real = fs.realpathSync(ual1Path);
      const ual1RootReal = fs.realpathSync(dirname(ual1Real));
      const ual1Check = isContainedRealPath(ual1Real, ual1RootReal);
      if (ual1Check.ok && fs.statSync(ual1Check.realPath).isFile()) {
        files.set('/ual1/character.glb', {
          filePath: ual1Check.realPath,
          rootReal: ual1RootReal,
          contentType: 'model/gltf-binary'
        });
      }
    }
  } catch (_) {
    // Graceful degradation when local UAL1 GLB is absent
  }

  return { files, sanitizedRegistryJson };
}

function createDevProtoAssetMiddleware() {
  const table = buildDevPrototypeAssetTable();
  return function devProtoAssetMiddleware(req, res, next) {
    const rawUrl = req.url || '';
    const rawPath = rawUrl.split('?')[0];
    if (!rawPath.startsWith('/__proto_assets__')) {
      next();
      return;
    }

    if (!isLoopbackAddress(req.socket && req.socket.remoteAddress)) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Forbidden');
      return;
    }

    const method = (req.method || 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Allow', 'GET, HEAD');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Method Not Allowed');
      return;
    }

    // Strict raw & decoded traversal / encoding rejection before lookup
    const rawLower = rawPath.toLowerCase();
    if (
      rawLower.includes('..') ||
      rawLower.includes('\\') ||
      rawLower.includes('%2e') ||
      rawLower.includes('%2f') ||
      rawLower.includes('%5c') ||
      rawLower.includes('%00') ||
      rawPath.includes('\0') ||
      rawPath.includes('//')
    ) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not Found');
      return;
    }

    let decodedPath = rawPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch (_) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not Found');
      return;
    }
    if (!decodedPath.startsWith(PROTO_ASSET_PREFIX) || decodedPath.includes('..') || decodedPath.includes('\\') || decodedPath.endsWith('/')) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not Found');
      return;
    }

    const logicalKey = decodedPath.slice('/__proto_assets__'.length);

    if (logicalKey === '/ag013/registry.json') {
      if (!table.sanitizedRegistryJson) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('Not Found');
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Aethelgard-Prototype-Only', 'true');
      if (method === 'HEAD') {
        res.end();
      } else {
        res.end(table.sanitizedRegistryJson);
      }
      return;
    }

    const entry = table.files.get(logicalKey);
    if (!entry) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not Found');
      return;
    }

    // Re-verify realpath containment at serve time against symlink swaps
    const liveCheck = isContainedRealPath(entry.filePath, entry.rootReal);
    if (!liveCheck.ok) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not Found');
      return;
    }

    try {
      const stat = fs.statSync(liveCheck.realPath);
      if (!stat.isFile()) {
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.end('Not Found');
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', entry.contentType);
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Aethelgard-Prototype-Only', 'true');
      if (method === 'HEAD') {
        res.end();
        return;
      }
      const stream = fs.createReadStream(liveCheck.realPath);
      stream.on('error', () => {
        if (!res.headersSent) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Not Found');
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
    } catch (_) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not Found');
    }
  };
}

function isBlockedDevPath(rawUrl) {
  let pathname = (rawUrl || '/').split('?')[0];
  try {
    pathname = decodeURIComponent(pathname);
  } catch (_) {
    return true;
  }
  const normalized = pathname.replace(/\/+/g, '/');
  const lower = normalized.toLowerCase();
  if (lower.includes('..')) return true;
  if (lower === '/.env' || lower.startsWith('/.env.') || lower.startsWith('/.env/') || lower.startsWith('/@fs/')) return true;
  return BLOCKED_DEV_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(prefix + '/') || (prefix.endsWith('/') && lower.startsWith(prefix)));
}

function aethelgardPlugin() {
  return {
    name: 'aethelgard-dual-path-and-guard',

    configureServer(server) {
      server.middlewares.use(createDevProtoAssetMiddleware());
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
        const rawPath = (req.url || '/').split('?')[0].toLowerCase();
        if (rawPath.startsWith('/__proto_assets__') || isBlockedDevPath(req.url)) {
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
        const moduleEntry = isWargame ? '/src/wargame/viteEntry.js' : '/src/main.js';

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
    },

    closeBundle() {
      const srcRuntimeAssets = resolve(__dirname, 'assets', 'runtime');
      const dstRuntimeAssets = resolve(__dirname, 'dist-web', 'assets', 'runtime');
      if (fs.existsSync(srcRuntimeAssets)) {
        fs.cpSync(srcRuntimeAssets, dstRuntimeAssets, { recursive: true });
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
    strictPort: false,
    fs: {
      deny: ['.env', '.env.*', 'server/**', 'scripts/**', '.aethelgard-runtime/**']
    }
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
        roguelike: resolve(__dirname, 'index.html'),
        admin: resolve(__dirname, 'admin.html')
      }
    }
  }
});
