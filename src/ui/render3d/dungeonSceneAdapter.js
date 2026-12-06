// AT-F03.1 Playable Dungeon Three.js Adapter (Vite-Only)
// STRICT PROJECTION BOUNDARY: Consumes ONLY projectDungeonView() snapshots.
// Uses 0-degree azimuth front-elevated 3D camera (screen Up/Down/Left/Right = N/S/W/E),
// smooth visual movement interpolation (presentation-only; zero gameplay authority),
// and UAL1_Standard.glb AnimationMixer cues.

import * as THREE from 'three';
import { createThreeSceneEngine } from './sceneEngine.js';
import { getViewRenderPreset } from './renderPresets.js';
import {
  TILE_WALL,
  TILE_STAIRS_UP,
  TILE_STAIRS_DOWN,
  TILE_CHEST,
  TILE_SHRINE,
  TILE_TRAP_VISIBLE
} from '../../constants.js';

const HERO_VISUAL_ID = 'character.hero.ual1';
const STEP_INTERP_DURATION_SEC = 0.14;

function pickClipByNames(animations, candidates) {
  if (!Array.isArray(animations) || animations.length === 0) return null;
  for (let i = 0; i < candidates.length; i++) {
    const exact = animations.find((c) => c && c.name === candidates[i]);
    if (exact) return exact;
  }
  return animations[0] || null;
}

function prefersReducedMotion() {
  try {
    return Boolean(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (_) {
    return false;
  }
}

export function createDungeonSceneAdapter(containerEl, assetLoader, options) {
  const opts = options || {};
  const mode = opts.mode || 'three_3d';
  const onTileClick = opts.onTileClick || null;
  const onContextLost = opts.onContextLost || null;
  const preset = getViewRenderPreset('dungeon', mode);

  let disposed = false;
  let lastSnapshot = null;
  let lastSnapKey = '';
  let lastCueSeq = -1;
  let lastFloorNumber = null;
  let activeClipName = 'none';
  let activeClipKind = 'idle';
  let heroRealAssetLoaded = false;

  // Smooth visual interpolation state (strictly presentation-only!)
  let hasInitialPos = false;
  const visualPos = new THREE.Vector3(0, 0, 0);
  const authoritativePos = new THREE.Vector3(0, 0, 0);
  const moveFrom = new THREE.Vector3(0, 0, 0);
  const moveTo = new THREE.Vector3(0, 0, 0);
  let moveElapsedSec = 0;
  let moveDurationSec = 0;
  let isInterpolating = false;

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

  const worldGroup = new THREE.Group();
  const tileGroup = new THREE.Group();
  const entityGroup = new THREE.Group();
  worldGroup.add(tileGroup);
  worldGroup.add(entityGroup);
  engine.scene.add(worldGroup);

  // Shared geometries & crisp high-contrast dungeon materials
  const floorGeo = new THREE.BoxGeometry(0.96, 0.08, 0.96);
  const wallGeo = new THREE.BoxGeometry(0.96, 0.95, 0.96);
  const monsterGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.85, 8);
  const chestGeo = new THREE.BoxGeometry(0.55, 0.42, 0.42);
  const itemGeo = new THREE.OctahedronGeometry(0.22, 0);

  const matFloorVis = new THREE.MeshStandardMaterial({ color: 0x3b485e, roughness: 0.85 });
  const matFloorExp = new THREE.MeshStandardMaterial({ color: 0x1a2232, roughness: 0.94 });
  const matWallVis = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.78 });
  const matWallExp = new THREE.MeshStandardMaterial({ color: 0x2a3447, roughness: 0.94 });
  const matStairsUp = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.38, emissive: 0x0c4a6e });
  const matStairsDown = new THREE.MeshStandardMaterial({ color: 0xc084fc, roughness: 0.38, emissive: 0x4c1d95 });
  const matShrine = new THREE.MeshStandardMaterial({ color: 0x34d399, roughness: 0.38, emissive: 0x064e3b });
  const matTrap = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.48 });
  const matMonster = new THREE.MeshStandardMaterial({ color: 0xf87171, roughness: 0.55 });
  const matBoss = new THREE.MeshStandardMaterial({ color: 0xc084fc, roughness: 0.42, emissive: 0x3b0764 });
  const matChest = new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.48, metalness: 0.25 });
  const matItem = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.3, emissive: 0x075985 });

  const heroGroup = new THREE.Group();
  engine.scene.add(heroGroup);

  let mixer = null;
  let clipsMap = {};
  let currentAction = null;
  let oneShotReturnTimer = null;
  let heroSpriteTex = null;

  function playHeroClip(cueKind, isOneShot) {
    activeClipKind = cueKind || 'idle';
    if (!mixer) {
      activeClipName = heroRealAssetLoaded ? 'pending' : (mode === 'three_25d_sprite' ? 'sprite_25d' : ('procedural_' + activeClipKind));
      return;
    }
    const clip = clipsMap[cueKind] || clipsMap.idle || null;
    if (!clip) return;
    const nextAction = mixer.clipAction(clip);
    if (!nextAction) return;

    if (oneShotReturnTimer) {
      clearTimeout(oneShotReturnTimer);
      oneShotReturnTimer = null;
    }

    if (currentAction && currentAction !== nextAction) {
      currentAction.fadeOut(0.08);
    }
    if (currentAction !== nextAction || isOneShot) {
      nextAction.reset();
      if (isOneShot) {
        nextAction.setLoop(THREE.LoopOnce, 1);
        nextAction.clampWhenFinished = cueKind === 'death';
      } else {
        nextAction.setLoop(THREE.LoopRepeat, Infinity);
      }
      nextAction.fadeIn(0.08).play();
      currentAction = nextAction;
    }
    activeClipName = clip.name;

    if (isOneShot && cueKind !== 'death') {
      const durMs = Math.max(240, Math.min(950, Math.round((clip.duration || 0.5) * 1000)));
      oneShotReturnTimer = setTimeout(() => {
        if (!disposed) {
          playHeroClip(isInterpolating ? 'move' : 'idle', false);
        }
      }, durMs);
    }
  }

  async function mountHeroVisual() {
    if (mode === 'three_3d') {
      const loaded = await assetLoader.instantiate3DModel(HERO_VISUAL_ID, {
        rigged: true,
        targetWidth: 0.72,
        targetMaxHeight: 1.35
      });
      if (!loaded || !loaded.object) return;
      if (disposed) {
        assetLoader.disposeObjectTree(loaded.object);
        return;
      }
      heroGroup.add(loaded.object);
      heroRealAssetLoaded = Boolean(loaded.realAssetLoaded);

      if (loaded.realAssetLoaded && loaded.animations && loaded.animations.length > 0) {
        mixer = new THREE.AnimationMixer(loaded.object);
        clipsMap = {
          idle: pickClipByNames(loaded.animations, ['Sword_Idle', 'Idle_Loop', 'Idle_Talking_Loop']),
          move: pickClipByNames(loaded.animations, ['Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop']),
          attack: pickClipByNames(loaded.animations, ['Sword_Attack', 'Punch_Cross', 'Punch_Jab']),
          ability: pickClipByNames(loaded.animations, ['Spell_Simple_Shoot', 'Spell_Simple_Enter', 'Sword_Attack']),
          hit: pickClipByNames(loaded.animations, ['Hit_Chest', 'Hit_Head']),
          death: pickClipByNames(loaded.animations, ['Death01'])
        };
        playHeroClip(isInterpolating ? 'move' : 'idle', false);
      } else {
        activeClipName = 'procedural_idle';
      }
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 128;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, 128, 128);
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.arc(64, 42, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(42, 66, 44, 48);
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 4;
        ctx.strokeRect(42, 66, 44, 48);
      }
      heroSpriteTex = new THREE.CanvasTexture(canvas);
      heroSpriteTex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.SpriteMaterial({ map: heroSpriteTex, transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
      const sp = new THREE.Sprite(mat);
      sp.center.set(0.5, 0.15);
      sp.scale.set(1.1, 1.1, 1);
      sp.renderOrder = 200;
      heroGroup.add(sp);
      activeClipName = 'sprite_25d';
    }
  }
  mountHeroVisual();

  function clearGroupChildren(grp) {
    while (grp.children.length > 0) {
      grp.remove(grp.children[0]);
    }
  }

  function snapVisualTo(hx, hy) {
    visualPos.set(hx, 0, hy);
    moveFrom.set(hx, 0, hy);
    moveTo.set(hx, 0, hy);
    moveElapsedSec = 0;
    moveDurationSec = 0;
    isInterpolating = false;
    heroGroup.position.copy(visualPos);
    engine.setTarget(visualPos.x, visualPos.z);
    if (activeClipKind === 'move') {
      playHeroClip('idle', false);
    }
  }

  function syncSnapshot(projectionResult) {
    if (disposed || !projectionResult || !projectionResult.ok || !projectionResult.data) return;
    const snap = projectionResult.data;
    const hx = snap.hero.x;
    const hy = snap.hero.y;
    const cue = snap.lastActionCue;
    const cueSeq = (cue && typeof cue.seq === 'number') ? cue.seq : -1;
    const fdx = (snap.hero.facing && typeof snap.hero.facing.dx === 'number') ? snap.hero.facing.dx : 0;
    const fdy = (snap.hero.facing && typeof snap.hero.facing.dy === 'number') ? snap.hero.facing.dy : 1;

    const snapKey = [
      snap.floorNumber,
      snap.turn,
      hx,
      hy,
      fdx,
      fdy,
      snap.hero.hp,
      cueSeq,
      (snap.monsters || []).length,
      (snap.objects || []).length,
      (snap.groundItems || []).length
    ].join('|');
    if (snapKey === lastSnapKey) return;
    lastSnapKey = snapKey;
    lastSnapshot = snap;

    const prevAuthX = authoritativePos.x;
    const prevAuthZ = authoritativePos.z;
    authoritativePos.set(hx, 0, hy);

    // Orient hero to projected facing vector (0 deg camera: +X right, +Z down/south, -Z up/north)
    if (fdx !== 0 || fdy !== 0) {
      heroGroup.rotation.y = Math.atan2(fdx, fdy);
    }

    // Decide snap vs smooth visual travel interpolation (presentation-only!)
    const floorChanged = lastFloorNumber !== null && lastFloorNumber !== snap.floorNumber;
    lastFloorNumber = snap.floorNumber;
    const manhattanDelta = Math.abs(hx - prevAuthX) + Math.abs(hy - prevAuthZ);

    if (!hasInitialPos || floorChanged || manhattanDelta > 2 || prefersReducedMotion()) {
      hasInitialPos = true;
      snapVisualTo(hx, hy);
    } else if (manhattanDelta > 0) {
      // Smoothly interpolate from current visual position to accepted new spatial tile
      moveFrom.copy(visualPos);
      moveTo.set(hx, 0, hy);
      moveElapsedSec = 0;
      moveDurationSec = STEP_INTERP_DURATION_SEC;
      isInterpolating = true;
      // Face travel vector if facing wasn't explicitly set
      const travelDx = hx - prevAuthX;
      const travelDy = hy - prevAuthZ;
      if (travelDx !== 0 || travelDy !== 0) {
        heroGroup.rotation.y = Math.atan2(travelDx, travelDy);
      }
      playHeroClip('move', false);
    }

    // Trigger read-only combat/action cue if sequence advanced (interrupts walk cleanly on attack/hit/death)
    if (cue && typeof cue.seq === 'number' && cue.seq !== lastCueSeq) {
      lastCueSeq = cue.seq;
      const k = cue.kind || 'idle';
      if (k === 'attack' || k === 'ability' || k === 'hit' || k === 'death') {
        playHeroClip(k, true);
      } else if (k === 'move' && !isInterpolating) {
        // Rejected move (position unchanged) -> stay idle, never phantom-walk
        playHeroClip('idle', false);
      } else if (k === 'idle' && !isInterpolating) {
        playHeroClip('idle', false);
      }
    }

    // Rebuild visible window of tiles around authoritative hero strictly from projected tiles
    clearGroupChildren(tileGroup);
    clearGroupChildren(entityGroup);

    const minX = Math.max(0, hx - 13);
    const maxX = Math.min((snap.width || 0) - 1, hx + 13);
    const minY = Math.max(0, hy - 11);
    const maxY = Math.min((snap.height || 0) - 1, hy + 11);

    for (let y = minY; y <= maxY; y++) {
      const row = snap.tiles[y];
      if (!row) continue;
      for (let x = minX; x <= maxX; x++) {
        const cell = row[x];
        if (!cell || cell.visibility === 'unexplored') continue;
        const isVis = cell.visibility === 'visible';
        const t = cell.tileType;

        if (t === TILE_WALL || (typeof t === 'number' && t >= 10)) {
          const wall = new THREE.Mesh(wallGeo, isVis ? matWallVis : matWallExp);
          wall.position.set(x, 0.45, y);
          wall.castShadow = isVis && mode === 'three_3d';
          wall.receiveShadow = true;
          tileGroup.add(wall);
        } else {
          let fMat = isVis ? matFloorVis : matFloorExp;
          if (t === TILE_STAIRS_UP) fMat = matStairsUp;
          else if (t === TILE_STAIRS_DOWN) fMat = matStairsDown;
          else if (t === TILE_SHRINE) fMat = matShrine;
          else if (t === TILE_TRAP_VISIBLE) fMat = matTrap;
          const floor = new THREE.Mesh(floorGeo, fMat);
          floor.position.set(x, -0.04, y);
          floor.receiveShadow = true;
          tileGroup.add(floor);

          if (t === TILE_CHEST) {
            const chest = new THREE.Mesh(chestGeo, matChest);
            chest.position.set(x, 0.21, y);
            chest.castShadow = mode === 'three_3d';
            entityGroup.add(chest);
          }
        }
      }
    }

    const monsters = Array.isArray(snap.monsters) ? snap.monsters : [];
    for (let i = 0; i < monsters.length; i++) {
      const m = monsters[i];
      const mesh = new THREE.Mesh(monsterGeo, (m.isBoss || m.isElite) ? matBoss : matMonster);
      mesh.position.set(m.x, 0.42, m.y);
      mesh.castShadow = mode === 'three_3d';
      entityGroup.add(mesh);
    }

    const objects = Array.isArray(snap.objects) ? snap.objects : [];
    for (let i = 0; i < objects.length; i++) {
      const o = objects[i];
      if (o.x < minX || o.x > maxX || o.y < minY || o.y > maxY) continue;
      const mesh = new THREE.Mesh(chestGeo, matChest);
      mesh.position.set(o.x, 0.21, o.y);
      entityGroup.add(mesh);
    }

    const items = Array.isArray(snap.groundItems) ? snap.groundItems : [];
    for (let i = 0; i < items.length; i++) {
      const gi = items[i];
      if (gi.x < minX || gi.x > maxX || gi.y < minY || gi.y > maxY) continue;
      const mesh = new THREE.Mesh(itemGeo, matItem);
      mesh.position.set(gi.x, 0.26, gi.y);
      entityGroup.add(mesh);
    }
  }

  engine.startLoop((dtSec) => {
    if (isInterpolating && moveDurationSec > 0) {
      moveElapsedSec += dtSec;
      const t = Math.min(1, moveElapsedSec / moveDurationSec);
      visualPos.lerpVectors(moveFrom, moveTo, t);
      heroGroup.position.copy(visualPos);
      engine.setTarget(visualPos.x, visualPos.z);
      if (t >= 1) {
        isInterpolating = false;
        visualPos.copy(moveTo);
        heroGroup.position.copy(visualPos);
        if (activeClipKind === 'move') {
          playHeroClip('idle', false);
        }
      }
    }
    if (mixer) {
      mixer.update(dtSec);
    }
  });

  function getDiagnostics() {
    return {
      view: 'dungeon',
      mode,
      cameraPresetId: preset.camera.id,
      cameraOffset: preset.camera.offset.slice(),
      heroRealAssetLoaded,
      activeClipName,
      activeClipKind,
      isInterpolating,
      visualPos: { x: Math.round(visualPos.x * 1000) / 1000, y: Math.round(visualPos.z * 1000) / 1000 },
      authoritativePos: { x: authoritativePos.x, y: authoritativePos.z },
      availableClips: Object.keys(clipsMap).filter((k) => Boolean(clipsMap[k])),
      metrics: engine.getMetrics(),
      assets: assetLoader.getTelemetry()
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (oneShotReturnTimer) {
      clearTimeout(oneShotReturnTimer);
      oneShotReturnTimer = null;
    }
    if (mixer) {
      mixer.stopAllAction();
      mixer.uncacheRoot(mixer.getRoot());
      mixer = null;
    }
    if (heroSpriteTex) {
      heroSpriteTex.dispose();
      heroSpriteTex = null;
    }
    clearGroupChildren(tileGroup);
    clearGroupChildren(entityGroup);
    floorGeo.dispose();
    wallGeo.dispose();
    monsterGeo.dispose();
    chestGeo.dispose();
    itemGeo.dispose();
    matFloorVis.dispose();
    matFloorExp.dispose();
    matWallVis.dispose();
    matWallExp.dispose();
    matStairsUp.dispose();
    matStairsDown.dispose();
    matShrine.dispose();
    matTrap.dispose();
    matMonster.dispose();
    matBoss.dispose();
    matChest.dispose();
    matItem.dispose();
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
