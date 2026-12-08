// AT-F03 / AG-01.4 Playable City Three.js Adapter (Vite-Only)
// STRICT PROJECTION BOUNDARY: Consumes ONLY projectCityView() snapshots.
// Dispatches actions ONLY via caller-supplied command callbacks (appCommandRouter).

import * as THREE from 'three';
import { createThreeSceneEngine } from './sceneEngine.js';
import { getViewRenderPreset } from './renderPresets.js';

const GRID_SIZE = 8;
const HALF = (GRID_SIZE - 1) / 2;

function plotToWorld(x, y) {
  return { wx: x - HALF, wz: y - HALF };
}

function isoPainterOrder(wx, wz) {
  return 100 + Math.round((wx + wz + 20) * 10);
}

function worldToPlot(wx, wz) {
  const gx = Math.round(wx + HALF);
  const gy = Math.round(wz + HALF);
  if (gx < 0 || gx >= GRID_SIZE || gy < 0 || gy >= GRID_SIZE) return null;
  return { x: gx, y: gy, plotIndex: gy * GRID_SIZE + gx };
}

export function createCitySceneAdapter(containerEl, assetLoader, options) {
  const opts = options || {};
  const mode = opts.mode || 'three_3d';
  const onSelectPlot = opts.onSelectPlot || null;
  const onMovePlot = opts.onMovePlot || null;
  const onContextLost = opts.onContextLost || null;

  let disposed = false;
  let hoverPlotIndex = null;
  let lastSnapshot = null;
  let lastCityId = null;
  let loadSeq = 0;

  // Per-plot rendered state cache: plotIndex -> { key, token, group, progressBar }
  const plotNodes = new Map();
  const decorNodes = [];

  const preset = getViewRenderPreset('city', mode);
  const engine = createThreeSceneEngine(containerEl, {
    mode,
    clearColor: preset.camera.clearColor,
    frustumSize: preset.camera.frustumSize,
    minZoom: preset.camera.minZoom,
    maxZoom: preset.camera.maxZoom,
    cameraOffset: preset.camera.offset,
    lighting: preset.lighting,
    onContextLost,
    onPointerHover: (e) => {
      const pt = engine.pickGroundPoint(e.clientX, e.clientY);
      const cell = pt ? worldToPlot(pt.x, pt.z) : null;
      hoverPlotIndex = cell ? cell.plotIndex : null;
      updateHighlights();
    },
    onPointerClick: (e) => {
      if (!lastSnapshot || !lastSnapshot.city) return;
      const pt = engine.pickGroundPoint(e.clientX, e.clientY);
      const cell = pt ? worldToPlot(pt.x, pt.z) : null;
      if (!cell) return;
      const moveSrc = lastSnapshot.city.moveSourcePlotIndex;
      if (typeof moveSrc === 'number' && moveSrc !== cell.plotIndex) {
        const targetPlot = (lastSnapshot.city.plots || []).find((p) => p.plotIndex === cell.plotIndex);
        if (targetPlot && targetPlot.state === 'empty' && typeof onMovePlot === 'function') {
          onMovePlot(moveSrc, cell.plotIndex);
          return;
        }
      }
      if (typeof onSelectPlot === 'function') {
        onSelectPlot(cell.plotIndex);
      }
    }
  });

  // Base terrain meadow (neutral readable greens, avoiding dark/muddy contrast)
  const meadowGeo = new THREE.PlaneGeometry(24, 24);
  const meadowMat = new THREE.MeshStandardMaterial({ color: 0x224030, roughness: 0.92 });
  const meadow = new THREE.Mesh(meadowGeo, meadowMat);
  meadow.rotation.x = -Math.PI / 2;
  meadow.position.y = -0.04;
  meadow.receiveShadow = true;
  meadow.renderOrder = 0;
  engine.scene.add(meadow);

  // 8x8 bastion ground tiles
  const tileGeo = new THREE.BoxGeometry(0.94, 0.06, 0.94);
  const tileMatLight = new THREE.MeshStandardMaterial({ color: 0x366148, roughness: 0.85 });
  const tileMatDark = new THREE.MeshStandardMaterial({ color: 0x2e533e, roughness: 0.85 });
  const tileGroup = new THREE.Group();
  for (let y = 0; y < GRID_SIZE; y++) {
    for (let x = 0; x < GRID_SIZE; x++) {
      const pos = plotToWorld(x, y);
      const tile = new THREE.Mesh(tileGeo, ((x + y) % 2 === 0) ? tileMatLight : tileMatDark);
      tile.position.set(pos.wx, -0.03, pos.wz);
      tile.receiveShadow = true;
      tile.renderOrder = 1;
      tileGroup.add(tile);
    }
  }
  engine.scene.add(tileGroup);

  // Selection, hover, and move-ghost markers
  const ringGeo = new THREE.RingGeometry(0.38, 0.48, 4);
  ringGeo.rotateX(-Math.PI / 2);
  ringGeo.rotateY(Math.PI / 4);

  const selectMarker = new THREE.Mesh(
    ringGeo,
    new THREE.MeshBasicMaterial({ color: 0xfbbf24, side: THREE.DoubleSide, transparent: true, opacity: 0.95 })
  );
  selectMarker.position.y = 0.025;
  selectMarker.renderOrder = 5;
  selectMarker.visible = false;
  engine.scene.add(selectMarker);

  const hoverMarker = new THREE.Mesh(
    ringGeo.clone(),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.8 })
  );
  hoverMarker.position.y = 0.02;
  hoverMarker.renderOrder = 5;
  hoverMarker.visible = false;
  engine.scene.add(hoverMarker);

  const ghostMatValid = new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.48 });
  const ghostMatInvalid = new THREE.MeshBasicMaterial({ color: 0xf87171, transparent: true, opacity: 0.48 });
  const ghostMesh = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.72, 0.84), ghostMatValid);
  ghostMesh.position.y = 0.36;
  ghostMesh.renderOrder = 500;
  ghostMesh.visible = false;
  engine.scene.add(ghostMesh);

  // Outer perimeter decorative trees & rocks (prototype assets)
  const decorGroup = new THREE.Group();
  engine.scene.add(decorGroup);

  const decorSpots = [
    { id: 'environment.tree', wx: -5.2, wz: -4.8 },
    { id: 'environment.tree', wx: -5.4, wz: -2.0 },
    { id: 'environment.tree', wx: -5.1, wz: 3.5 },
    { id: 'environment.tree', wx: 5.2, wz: -4.4 },
    { id: 'environment.tree', wx: 5.4, wz: 1.8 },
    { id: 'environment.tree', wx: 4.9, wz: 4.8 },
    { id: 'environment.rock', wx: -4.9, wz: 0.6 },
    { id: 'environment.rock', wx: 5.0, wz: -1.4 }
  ];

  async function populatePerimeterDecor() {
    await assetLoader.ensureRegistryLoaded();
    if (disposed) return;
    for (let i = 0; i < decorSpots.length; i++) {
      const sp = decorSpots[i];
      const loaded = mode === 'three_3d'
        ? await assetLoader.instantiate3DModel(sp.id, { targetWidth: 0.95, targetMaxHeight: 1.65 })
        : await assetLoader.instantiate25DSprite(sp.id, { spriteSize: 1.35 });
      if (!loaded || !loaded.object) return;
      if (disposed) {
        assetLoader.disposeObjectTree(loaded.object);
        return;
      }
      loaded.object.position.set(sp.wx, 0, sp.wz);
      if (mode === 'three_25d_sprite') {
        loaded.object.renderOrder = isoPainterOrder(sp.wx, sp.wz);
      }
      decorGroup.add(loaded.object);
      decorNodes.push(loaded.object);
    }
  }
  populatePerimeterDecor();

  function updateHighlights() {
    if (!lastSnapshot || !lastSnapshot.city) {
      selectMarker.visible = false;
      hoverMarker.visible = false;
      ghostMesh.visible = false;
      return;
    }
    const selIdx = lastSnapshot.city.selectedPlotIndex;
    if (typeof selIdx === 'number' && selIdx >= 0 && selIdx < 64) {
      const p = plotToWorld(selIdx % GRID_SIZE, Math.floor(selIdx / GRID_SIZE));
      selectMarker.position.set(p.wx, 0.025, p.wz);
      selectMarker.visible = true;
    } else {
      selectMarker.visible = false;
    }

    if (typeof hoverPlotIndex === 'number' && hoverPlotIndex >= 0 && hoverPlotIndex < 64) {
      const p = plotToWorld(hoverPlotIndex % GRID_SIZE, Math.floor(hoverPlotIndex / GRID_SIZE));
      hoverMarker.position.set(p.wx, 0.02, p.wz);
      hoverMarker.visible = true;

      const moveSrc = lastSnapshot.city.moveSourcePlotIndex;
      if (typeof moveSrc === 'number') {
        const targetPlot = (lastSnapshot.city.plots || []).find((pl) => pl.plotIndex === hoverPlotIndex);
        const valid = Boolean(targetPlot && targetPlot.state === 'empty' && hoverPlotIndex !== moveSrc);
        ghostMesh.material = valid ? ghostMatValid : ghostMatInvalid;
        ghostMesh.position.set(p.wx, 0.36, p.wz);
        ghostMesh.visible = true;
      } else {
        ghostMesh.visible = false;
      }
    } else {
      hoverMarker.visible = false;
      ghostMesh.visible = false;
    }
  }

  function clearPlotNode(plotIndex) {
    const rec = plotNodes.get(plotIndex);
    if (!rec) return;
    if (rec.constructionIndicator && rec.group) {
      rec.group.remove(rec.constructionIndicator);
      assetLoader.disposeObjectTree(rec.constructionIndicator);
      rec.constructionIndicator = null;
    }
    if (rec.group) {
      assetLoader.disposeObjectTree(rec.group);
      while (rec.group.children.length > 0) {
        rec.group.remove(rec.group.children[0]);
      }
      engine.scene.remove(rec.group);
    }
    plotNodes.delete(plotIndex);
  }

  function attachConstructionIndicator(group, progressRatio) {
    const indGroup = new THREE.Group();
    indGroup.name = 'construction_indicator';
    const bgGeo = new THREE.BoxGeometry(0.76, 0.08, 0.1);
    const bgMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
    const bg = new THREE.Mesh(bgGeo, bgMat);
    bg.position.set(0, 1.35, 0);
    indGroup.add(bg);

    const fillW = Math.max(0.06, 0.72 * Math.max(0, Math.min(1, progressRatio)));
    const fgGeo = new THREE.BoxGeometry(fillW, 0.06, 0.12);
    const fgMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    const fg = new THREE.Mesh(fgGeo, fgMat);
    fg.position.set(-0.36 + fillW / 2, 1.35, 0);
    indGroup.add(fg);
    group.add(indGroup);
    return indGroup;
  }

  function syncSnapshot(projectionResult) {
    if (disposed || !projectionResult || !projectionResult.ok || !projectionResult.data || !projectionResult.data.city) {
      return;
    }
    lastSnapshot = projectionResult.data;
    const cityId = lastSnapshot.city.id || 'city_default';
    if (lastCityId !== null && lastCityId !== cityId) {
      for (const idx of Array.from(plotNodes.keys())) {
        clearPlotNode(idx);
      }
    }
    lastCityId = cityId;

    const plots = Array.isArray(lastSnapshot.city.plots) ? lastSnapshot.city.plots : [];
    const activeIndices = new Set();

    for (let i = 0; i < plots.length; i++) {
      const pl = plots[i];
      if (!pl || !pl.buildingId || pl.state === 'empty') {
        clearPlotNode(pl ? pl.plotIndex : i);
        continue;
      }
      activeIndices.add(pl.plotIndex);
      const visualId = pl.visualId || ('building.' + pl.buildingId + '.tier1');
      const isUnderConstruction = pl.state === 'under_construction';
      const renderKey = cityId + '|' + mode + '|' + visualId + '|' + pl.state + '|' + (pl.queueStatus || '') + '|' + Math.round((pl.progressRatio || 0) * 10);
      const existing = plotNodes.get(pl.plotIndex);
      if (existing && existing.key === renderKey) {
        if (!isUnderConstruction && existing.constructionIndicator) {
          existing.group.remove(existing.constructionIndicator);
          assetLoader.disposeObjectTree(existing.constructionIndicator);
          existing.constructionIndicator = null;
        }
        continue;
      }
      clearPlotNode(pl.plotIndex);

      const token = ++loadSeq;
      const group = new THREE.Group();
      const pos = plotToWorld(pl.x, pl.y);
      group.position.set(pos.wx, 0, pos.wz);
      group.userData.plotIndex = pl.plotIndex;
      group.userData.visualId = visualId;
      engine.scene.add(group);

      const indicator = isUnderConstruction
        ? attachConstructionIndicator(group, pl.progressRatio || 0)
        : null;
      const rec = { key: renderKey, token, group, state: pl.state, constructionIndicator: indicator, realAssetLoaded: false };
      plotNodes.set(pl.plotIndex, rec);

      const loadPromise = mode === 'three_3d'
        ? assetLoader.instantiate3DModel(visualId, { targetWidth: 0.88, targetMaxHeight: 1.7 })
        : assetLoader.instantiate25DSprite(visualId, { spriteSize: 1.45 });

      loadPromise.then((loaded) => {
        if (!loaded || !loaded.object) return;
        const current = plotNodes.get(pl.plotIndex);
        if (disposed || !current || current.token !== token) {
          assetLoader.disposeObjectTree(loaded.object);
          return;
        }
        if (current.state === 'under_construction') {
          loaded.object.scale.multiplyScalar(0.72);
        }
        if (mode === 'three_25d_sprite') {
          loaded.object.renderOrder = isoPainterOrder(pos.wx, pos.wz);
        }
        group.add(loaded.object);
        current.realAssetLoaded = Boolean(loaded.realAssetLoaded);
      }).catch(() => {});
    }

    for (const keyIdx of Array.from(plotNodes.keys())) {
      if (!activeIndices.has(keyIdx)) {
        clearPlotNode(keyIdx);
      }
    }
    updateHighlights();
  }

  engine.startLoop();

  function getDiagnostics() {
    let realCount = 0;
    let totalCount = 0;
    let activeConstructionIndicators = 0;
    for (const rec of plotNodes.values()) {
      totalCount++;
      if (rec.realAssetLoaded) realCount++;
      if (rec.constructionIndicator) activeConstructionIndicators++;
    }
    return {
      view: 'city',
      activeConstructionIndicators,
      mode,
      activePlotNodes: totalCount,
      realAssetNodes: realCount,
      metrics: engine.getMetrics(),
      assets: assetLoader.getTelemetry()
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const idx of Array.from(plotNodes.keys())) {
      clearPlotNode(idx);
    }
    decorNodes.length = 0;
    ghostMatValid.dispose();
    ghostMatInvalid.dispose();
    engine.dispose();
  }

  return {
    mode,
    syncSnapshot,
    getDiagnostics,
    resize: engine.resize,
    dispose
  };
}
