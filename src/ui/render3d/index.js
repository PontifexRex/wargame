// AT-F03 / AG-01.4 Experimental Three.js Renderer Controller (Vite-Only)
// Manages lifecycle, view switching (City / Dungeon / Overworld compat), disposal,
// and benchmark execution strictly over read-only projection snapshots.

import { createProtoAssetLoader } from './assetLoader.js';
import { createCitySceneAdapter } from './citySceneAdapter.js';
import { createDungeonSceneAdapter } from './dungeonSceneAdapter.js';
import { createOverworldCompatAdapter } from './overworldCompatAdapter.js';
import { runFeasibilityBenchmark } from './benchmarkHarness.js';

export function createThreeRendererController(options) {
  const opts = options || {};
  const onFallback = opts.onFallback || null;
  const assetLoader = createProtoAssetLoader();

  let activeMode = 'three_3d';
  let activeView = null;
  let activeAdapter = null;
  let activeMountEl = null;
  let switchCount = 0;

  function unmountActive() {
    if (activeAdapter) {
      try {
        activeAdapter.dispose();
      } catch (_) {
        // Ignore disposal errors during fallback
      }
      activeAdapter = null;
    }
    if (activeMountEl) {
      activeMountEl.innerHTML = '';
      activeMountEl.classList.add('hidden');
      activeMountEl = null;
    }
    activeView = null;
  }

  function handleContextLost(reason) {
    unmountActive();
    if (typeof onFallback === 'function') {
      onFallback(reason || 'WebGL context lost; falling back to Canvas 2D.');
    }
  }

  function mountView(viewKind, mountEl, mode, callbacks) {
    const nextMode = mode || activeMode || 'three_3d';
    if (activeAdapter && activeView === viewKind && activeMode === nextMode && activeMountEl === mountEl) {
      return activeAdapter;
    }
    unmountActive();
    if (!mountEl) return null;

    activeMode = nextMode;
    activeView = viewKind;
    activeMountEl = mountEl;
    mountEl.innerHTML = '';
    mountEl.classList.remove('hidden');
    switchCount++;

    const cb = callbacks || {};
    if (viewKind === 'city') {
      activeAdapter = createCitySceneAdapter(mountEl, assetLoader, {
        mode: nextMode,
        onSelectPlot: cb.onSelectPlot,
        onMovePlot: cb.onMovePlot,
        onContextLost: handleContextLost
      });
    } else if (viewKind === 'dungeon') {
      activeAdapter = createDungeonSceneAdapter(mountEl, assetLoader, {
        mode: nextMode,
        onTileClick: cb.onTileClick,
        onContextLost: handleContextLost
      });
    } else if (viewKind === 'overworld') {
      activeAdapter = createOverworldCompatAdapter(mountEl, assetLoader, {
        mode: nextMode,
        onTileClick: cb.onTileClick,
        onContextLost: handleContextLost
      });
    }
    return activeAdapter;
  }

  function syncSnapshot(viewKind, projectionResult) {
    if (!activeAdapter || activeView !== viewKind) return;
    activeAdapter.syncSnapshot(projectionResult);
  }

  function getDiagnostics() {
    return {
      activeView,
      activeMode,
      switchCount,
      adapter: activeAdapter ? activeAdapter.getDiagnostics() : null,
      assets: assetLoader.getTelemetry()
    };
  }

  async function runBenchmark(benchOpts) {
    return runFeasibilityBenchmark(assetLoader, benchOpts);
  }

  function resizeActive() {
    if (activeAdapter && typeof activeAdapter.resize === 'function') {
      activeAdapter.resize();
    }
  }

  function dispose() {
    unmountActive();
    assetLoader.disposeAll();
  }

  return {
    mountView,
    unmountActive,
    syncSnapshot,
    resizeActive,
    getDiagnostics,
    runBenchmark,
    dispose
  };
}
