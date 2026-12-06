// AT-F03 / AG-01.4 Thin Overworld Compatibility Adapter (Vite-Only)
// STRICT PROJECTION BOUNDARY: Consumes ONLY projectOverworldView() snapshots.
// Proves projection/camera/selection compatibility without full overworld asset migration.

import * as THREE from 'three';
import { createThreeSceneEngine } from './sceneEngine.js';
import { getViewRenderPreset } from './renderPresets.js';

export function createOverworldCompatAdapter(containerEl, assetLoader, options) {
  const opts = options || {};
  const mode = opts.mode || 'three_3d';
  const onTileClick = opts.onTileClick || null;
  const onContextLost = opts.onContextLost || null;

  let disposed = false;
  let lastSnapshot = null;
  let lastSnapKey = '';

  const preset = getViewRenderPreset('overworld', mode);
  const engine = createThreeSceneEngine(containerEl, {
    mode,
    clearColor: preset.camera.clearColor,
    frustumSize: preset.camera.frustumSize,
    minZoom: preset.camera.minZoom,
    maxZoom: preset.camera.maxZoom,
    cameraOffset: preset.camera.offset,
    lighting: preset.lighting,
    onContextLost,
    onPointerClick: (e) => {
      if (!lastSnapshot || typeof onTileClick !== 'function') return;
      const pt = engine.pickGroundPoint(e.clientX, e.clientY);
      if (!pt) return;
      const gx = Math.round(pt.x);
      const gy = Math.round(pt.z);
      if (gx >= 0 && gx < lastSnapshot.width && gy >= 0 && gy < lastSnapshot.height) {
        onTileClick(gx, gy);
      }
    }
  });

  const tileGroup = new THREE.Group();
  const entityGroup = new THREE.Group();
  engine.scene.add(tileGroup);
  engine.scene.add(entityGroup);

  const hexGeo = new THREE.CylinderGeometry(0.48, 0.48, 0.08, 6);
  const unitGeo = new THREE.ConeGeometry(0.26, 0.72, 6);
  const cityGeo = new THREE.BoxGeometry(0.65, 0.6, 0.65);
  const poiGeo = new THREE.OctahedronGeometry(0.28, 0);

  const matVis = new THREE.MeshStandardMaterial({ color: 0x3e7556, roughness: 0.85 });
  const matExp = new THREE.MeshStandardMaterial({ color: 0x223b32, roughness: 0.92 });
  const matCity = new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.5 });
  const matUnit = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.45 });
  const matHostile = new THREE.MeshStandardMaterial({ color: 0xf87171, roughness: 0.55 });
  const matPoi = new THREE.MeshStandardMaterial({ color: 0xc084fc, roughness: 0.45 });

  function clearGroup(grp) {
    while (grp.children.length > 0) grp.remove(grp.children[0]);
  }

  function syncSnapshot(projectionResult) {
    if (disposed || !projectionResult || !projectionResult.ok || !projectionResult.data) return;
    const snap = projectionResult.data;
    const units = Array.isArray(snap.units) ? snap.units : [];
    const selected = units.find((u) => u.id === snap.selectedUnitId) || units[0] || null;
    const cities = Array.isArray(snap.cities) ? snap.cities : [];
    const anchor = selected || cities[0] || { x: Math.floor((snap.width || 20) / 2), y: Math.floor((snap.height || 20) / 2) };
    const snapKey = [
      anchor.x,
      anchor.y,
      snap.selectedUnitId || '',
      units.length,
      cities.length,
      (snap.hostiles || []).length,
      (snap.pois || []).length
    ].join('|');
    if (snapKey === lastSnapKey) return;
    lastSnapKey = snapKey;
    lastSnapshot = snap;

    engine.setTarget(anchor.x, anchor.y);

    clearGroup(tileGroup);
    clearGroup(entityGroup);

    const minX = Math.max(0, anchor.x - 10);
    const maxX = Math.min((snap.width || 0) - 1, anchor.x + 10);
    const minY = Math.max(0, anchor.y - 8);
    const maxY = Math.min((snap.height || 0) - 1, anchor.y + 8);

    for (let y = minY; y <= maxY; y++) {
      const row = snap.tiles[y];
      if (!row) continue;
      for (let x = minX; x <= maxX; x++) {
        const cell = row[x];
        if (!cell || cell.visibility === 'unexplored') continue;
        const m = new THREE.Mesh(hexGeo, cell.visibility === 'visible' ? matVis : matExp);
        m.position.set(x, -0.04, y);
        tileGroup.add(m);
      }
    }

    for (let i = 0; i < cities.length; i++) {
      const c = cities[i];
      if (c.x < minX || c.x > maxX || c.y < minY || c.y > maxY) continue;
      const m = new THREE.Mesh(cityGeo, matCity);
      m.position.set(c.x, 0.3, c.y);
      entityGroup.add(m);
    }

    for (let i = 0; i < units.length; i++) {
      const u = units[i];
      if (u.x < minX || u.x > maxX || u.y < minY || u.y > maxY) continue;
      const m = new THREE.Mesh(unitGeo, matUnit);
      m.position.set(u.x, 0.38, u.y);
      entityGroup.add(m);
    }

    const hostiles = Array.isArray(snap.hostiles) ? snap.hostiles : [];
    for (let i = 0; i < hostiles.length; i++) {
      const h = hostiles[i];
      if (h.x < minX || h.x > maxX || h.y < minY || h.y > maxY) continue;
      const m = new THREE.Mesh(unitGeo, matHostile);
      m.position.set(h.x, 0.38, h.y);
      entityGroup.add(m);
    }

    const pois = Array.isArray(snap.pois) ? snap.pois : [];
    for (let i = 0; i < pois.length; i++) {
      const p = pois[i];
      if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue;
      const m = new THREE.Mesh(poiGeo, matPoi);
      m.position.set(p.x, 0.28, p.y);
      entityGroup.add(m);
    }
  }

  engine.startLoop();

  function getDiagnostics() {
    return {
      view: 'overworld_compat',
      mode,
      metrics: engine.getMetrics(),
      assets: assetLoader.getTelemetry()
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearGroup(tileGroup);
    clearGroup(entityGroup);
    hexGeo.dispose();
    unitGeo.dispose();
    cityGeo.dispose();
    poiGeo.dispose();
    matVis.dispose();
    matExp.dispose();
    matCity.dispose();
    matUnit.dispose();
    matHostile.dispose();
    matPoi.dispose();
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
