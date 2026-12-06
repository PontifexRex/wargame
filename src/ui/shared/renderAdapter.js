// =============================================================================
// DECOUPLED RENDER ADAPTER (Stage E.5 — Golden Slice / ADR-0013)
// Isolates rendering backend selection (PixiJS v8 WebGPU/WebGL2 vs. Canvas 2D fallback)
// from core simulation modules while resolving assets strictly through AssetRegistry.
// =============================================================================

import { resolveAsset, getAssetRegistryStats, getCachedImage } from './assetRegistry.js';

export const RENDER_BACKENDS = {
  PIXI_WEBGPU: 'pixi_webgpu',
  PIXI_WEBGL2: 'pixi_webgl2',
  THREE_25D_SPRITE: 'three_25d_sprite',
  THREE_3D: 'three_3d',
  CANVAS_2D: 'canvas2d'
};

const rendererFactories = {};

export function registerRendererFactory(backendId, loaderFn) {
  if (!backendId || typeof loaderFn !== 'function') return false;
  rendererFactories[backendId] = loaderFn;
  return true;
}

export function hasRendererFactory(backendId) {
  return Boolean(backendId && typeof rendererFactories[backendId] === 'function');
}

export function detectRenderCapabilities() {
  const hasWindow = typeof window !== 'undefined';
  const hasDocument = typeof document !== 'undefined';
  const hasPixi = Boolean(hasWindow && window.PIXI && typeof window.PIXI.Application === 'function');
  let hasWebGL = false;
  let hasWebGL2 = false;
  let hasWebGPU = false;

  if (hasWindow && typeof navigator !== 'undefined' && navigator.gpu) {
    hasWebGPU = true;
  }
  if (hasDocument) {
    try {
      const testCanvas = document.createElement('canvas');
      if (testCanvas && typeof testCanvas.getContext === 'function') {
        const gl2 = testCanvas.getContext('webgl2');
        hasWebGL2 = Boolean(gl2);
        const gl1 = hasWebGL2 ? null : testCanvas.getContext('webgl');
        hasWebGL = hasWebGL2 || Boolean(gl1);
        const activeGl = gl2 || gl1;
        if (activeGl && typeof activeGl.getExtension === 'function') {
          const loseExt = activeGl.getExtension('WEBGL_lose_context');
          if (loseExt && typeof loseExt.loseContext === 'function') {
            loseExt.loseContext();
          }
        }
      }
    } catch (_err) {
      hasWebGL = false;
      hasWebGL2 = false;
    }
  }

  return {
    hasWindow: hasWindow,
    hasDocument: hasDocument,
    hasPixi: hasPixi,
    hasWebGL: hasWebGL,
    hasWebGL2: hasWebGL2,
    hasWebGPU: hasWebGPU
  };
}

export function loadRendererBackend(backendId, options) {
  const opts = options || {};
  const requested = backendId || RENDER_BACKENDS.CANVAS_2D;
  if (requested === RENDER_BACKENDS.CANVAS_2D) {
    return Promise.resolve({ ok: true, backend: RENDER_BACKENDS.CANVAS_2D, module: null, fallbackReason: null });
  }
  if (opts.experimentalEnabled !== true) {
    return Promise.resolve({
      ok: false,
      backend: RENDER_BACKENDS.CANVAS_2D,
      module: null,
      fallbackReason: 'experimental_renderer_seam is disabled; using Canvas 2D default.'
    });
  }
  const caps = detectRenderCapabilities();
  if (!caps.hasWebGL && !caps.hasWebGL2) {
    return Promise.resolve({
      ok: false,
      backend: RENDER_BACKENDS.CANVAS_2D,
      module: null,
      fallbackReason: 'WebGL is unavailable in this environment; falling back to Canvas 2D.'
    });
  }
  const factory = rendererFactories[requested];
  if (typeof factory !== 'function') {
    return Promise.resolve({
      ok: false,
      backend: RENDER_BACKENDS.CANVAS_2D,
      module: null,
      fallbackReason: 'Experimental Three.js backend is unavailable in this bundle (Vite dev/web mode required); using Canvas 2D.'
    });
  }
  return Promise.resolve().then(function() {
    return factory(opts);
  }).then(function(mod) {
    return { ok: true, backend: requested, module: mod, fallbackReason: null };
  }, function(err) {
    return {
      ok: false,
      backend: RENDER_BACKENDS.CANVAS_2D,
      module: null,
      fallbackReason: 'Renderer backend load failed (' + (err && err.message ? err.message : 'unknown error') + '); falling back to Canvas 2D.'
    };
  });
}

export function createRenderAdapter(options) {
  const opts = options || {};
  const preferred = opts.mode || 'auto';
  const caps = detectRenderCapabilities();

  let activeBackend = RENDER_BACKENDS.CANVAS_2D;
  if (preferred !== 'canvas2d' && caps.hasPixi) {
    activeBackend = caps.hasWebGPU ? RENDER_BACKENDS.PIXI_WEBGPU : RENDER_BACKENDS.PIXI_WEBGL2;
  }

  return {
    backend: activeBackend,
    capabilities: caps,
    resolveSprite: function(assetId) {
      return resolveAsset(assetId);
    },
    getCachedImage: function(assetId, onLoad) {
      return getCachedImage(assetId, onLoad);
    },
    getStats: function() {
      return Object.assign({ backend: activeBackend }, getAssetRegistryStats());
    }
  };
}

let sharedAdapter = null;

export function getActiveRenderAdapter() {
  if (!sharedAdapter) {
    sharedAdapter = createRenderAdapter({ mode: 'auto' });
  }
  return sharedAdapter;
}
