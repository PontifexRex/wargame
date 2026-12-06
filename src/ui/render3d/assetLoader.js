// AT-F03 / AG-01.4 Prototype 3D & 2.5D Asset Loader (Vite-Only)
// Loads ONLY logical visual IDs resolved via AssetRegistry -> dev-only /__proto_assets__/*
// Explicitly distinguishes real loaded assets from procedural fallbacks.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { resolvePrototypeVisual } from '../shared/assetRegistry.js';

export function createProtoAssetLoader() {
  const gltfLoader = new GLTFLoader();
  const textureLoader = new THREE.TextureLoader();

  const gltfCache = new Map();       // visualId -> Promise<{ scene, animations, bytes, coldMs, realAssetLoaded }>
  const textureCache = new Map();    // visualId -> Promise<{ texture, bytes, coldMs, realAssetLoaded }>
  const telemetry = {
    registryAvailable: false,
    registryAssetsCount: 0,
    coldLoads: {},
    warmHits: 0,
    totalTransferredBytes: 0,
    realAssetsLoaded: [],
    fallbackAssetsUsed: [],
    errors: []
  };

  let registryPromise = null;
  let disposed = false;
  const devBridgeAllowed = Boolean(typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.DEV);

  function ensureRegistryLoaded() {
    if (registryPromise) return registryPromise;
    if (!devBridgeAllowed) {
      telemetry.registryAvailable = false;
      registryPromise = Promise.resolve(null);
      return registryPromise;
    }
    registryPromise = fetch('/__proto_assets__/ag013/registry.json', { cache: 'no-store' })
      .then((res) => {
        if (!res.ok) {
          telemetry.registryAvailable = false;
          return null;
        }
        return res.json();
      })
      .then((json) => {
        if (json && json.assets && typeof json.assets === 'object') {
          telemetry.registryAvailable = true;
          telemetry.registryAssetsCount = Object.keys(json.assets).length;
          return json;
        }
        return null;
      })
      .catch(() => {
        telemetry.registryAvailable = false;
        return null;
      });
    return registryPromise;
  }

  function recordRealAsset(key) {
    if (telemetry.realAssetsLoaded.indexOf(key) === -1) {
      telemetry.realAssetsLoaded.push(key);
    }
  }

  function recordFallbackAsset(key, reason) {
    if (telemetry.fallbackAssetsUsed.indexOf(key) === -1) {
      telemetry.fallbackAssetsUsed.push(key);
    }
    if (reason && telemetry.errors.length < 30) {
      telemetry.errors.push(key + ': ' + reason);
    }
  }

  function createProceduralBuildingMesh(visualId, meta) {
    const group = new THREE.Group();
    const colorHex = (meta && meta.fallbackColor) || '#94a3b8';
    const h = (meta && meta.fallbackHeight) || 1.0;

    const baseGeo = new THREE.BoxGeometry(0.76, h * 0.65, 0.76);
    const baseMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.75, metalness: 0.1 });
    const baseMesh = new THREE.Mesh(baseGeo, baseMat);
    baseMesh.position.y = (h * 0.65) / 2;
    baseMesh.castShadow = true;
    baseMesh.receiveShadow = true;
    group.add(baseMesh);

    const roofGeo = new THREE.ConeGeometry(0.62, h * 0.45, 4);
    const roofMat = new THREE.MeshStandardMaterial({ color: '#475569', roughness: 0.8 });
    const roofMesh = new THREE.Mesh(roofGeo, roofMat);
    roofMesh.rotation.y = Math.PI / 4;
    roofMesh.position.y = h * 0.65 + (h * 0.45) / 2;
    roofMesh.castShadow = true;
    group.add(roofMesh);

    group.userData.visualId = visualId;
    group.userData.isProceduralFallback = true;
    return group;
  }

  function createProceduralHeroMesh(visualId) {
    const group = new THREE.Group();
    const bodyGeo = new THREE.CapsuleGeometry(0.22, 0.55, 6, 12);
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#fbbf24', roughness: 0.5, metalness: 0.25 });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.y = 0.52;
    body.castShadow = true;
    group.add(body);

    const headGeo = new THREE.SphereGeometry(0.16, 12, 12);
    const headMat = new THREE.MeshStandardMaterial({ color: '#fde68a', roughness: 0.6 });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = 1.04;
    head.castShadow = true;
    group.add(head);

    group.userData.visualId = visualId;
    group.userData.isProceduralFallback = true;
    return group;
  }

  function createProceduralSpriteTexture(visualId, meta) {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, 128, 128);
      ctx.fillStyle = (meta && meta.fallbackColor) || '#94a3b8';
      ctx.beginPath();
      ctx.moveTo(64, 18);
      ctx.lineTo(112, 54);
      ctx.lineTo(100, 108);
      ctx.lineTo(28, 108);
      ctx.lineTo(16, 54);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 14px monospace';
      ctx.textAlign = 'center';
      const shortLabel = String(visualId || '').split('.').slice(1, 2).join('').slice(0, 8).toUpperCase() || 'ASSET';
      ctx.fillText(shortLabel, 64, 78);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  function normalizeModelToTile(root, targetWidth, targetMaxHeight) {
    const wrapper = new THREE.Group();
    wrapper.add(root);
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    if (!box.isEmpty()) {
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      const maxXZ = Math.max(size.x, size.z, 0.001);
      let scale = targetWidth / maxXZ;
      if (targetMaxHeight && size.y * scale > targetMaxHeight) {
        scale = targetMaxHeight / Math.max(size.y, 0.001);
      }
      root.scale.multiplyScalar(scale);
      root.updateMatrixWorld(true);
      const scaledBox = new THREE.Box3().setFromObject(root);
      const scaledCenter = new THREE.Vector3();
      scaledBox.getCenter(scaledCenter);
      // Ground-center: X=0, Z=0, minY=0 (Y-up convention)
      root.position.x -= scaledCenter.x;
      root.position.z -= scaledCenter.z;
      root.position.y -= scaledBox.min.y;
    }
    wrapper.traverse((node) => {
      if (node.isMesh) {
        node.castShadow = true;
        node.receiveShadow = true;
      }
    });
    return wrapper;
  }

  function loadGltfTemplate(visualId) {
    if (gltfCache.has(visualId)) {
      telemetry.warmHits++;
      return gltfCache.get(visualId);
    }
    const meta = resolvePrototypeVisual(visualId);
    const url = meta && meta.modelUrl ? meta.modelUrl : null;
    const t0 = performance.now();

    const p = (async () => {
      if (!url || !devBridgeAllowed) {
        recordFallbackAsset('glb:' + visualId, !devBridgeAllowed ? 'prod_bridge_disabled' : 'no_model_url');
        return { scene: null, animations: [], bytes: 0, coldMs: 0, realAssetLoaded: false };
      }
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) {
          recordFallbackAsset('glb:' + visualId, 'http_' + res.status);
          return { scene: null, animations: [], bytes: 0, coldMs: performance.now() - t0, realAssetLoaded: false };
        }
        const buf = await res.arrayBuffer();
        const bytes = buf.byteLength || 0;
        const gltf = await new Promise((resolve, reject) => {
          gltfLoader.parse(buf, '', resolve, reject);
        });
        const coldMs = performance.now() - t0;
        if (disposed) {
          disposeSceneWithTextures(gltf.scene);
          return { scene: null, animations: [], bytes: 0, coldMs, realAssetLoaded: false };
        }
        // Mark template geometries & materials as shared so per-instance disposeObjectTree()
        // never disposes GPU buffers still referenced by sibling clones or gltfCache.
        gltf.scene.traverse((node) => {
          if (node.geometry) {
            node.geometry.userData = node.geometry.userData || {};
            node.geometry.userData._sharedGltfTemplate = true;
          }
          if (node.material) {
            const mats = Array.isArray(node.material) ? node.material : [node.material];
            for (let mi = 0; mi < mats.length; mi++) {
              if (mats[mi]) {
                mats[mi].userData = mats[mi].userData || {};
                mats[mi].userData._sharedGltfTemplate = true;
              }
            }
          }
        });
        telemetry.totalTransferredBytes += bytes;
        telemetry.coldLoads['glb:' + visualId] = { ms: Math.round(coldMs * 100) / 100, bytes };
        recordRealAsset('glb:' + visualId);
        return {
          scene: gltf.scene,
          animations: Array.isArray(gltf.animations) ? gltf.animations : [],
          bytes,
          coldMs,
          realAssetLoaded: true
        };
      } catch (err) {
        recordFallbackAsset('glb:' + visualId, err && err.message ? err.message : 'parse_error');
        return { scene: null, animations: [], bytes: 0, coldMs: performance.now() - t0, realAssetLoaded: false };
      }
    })();

    gltfCache.set(visualId, p);
    return p;
  }

  function loadSpriteTexture(visualId) {
    if (textureCache.has(visualId)) {
      telemetry.warmHits++;
      return textureCache.get(visualId);
    }
    const meta = resolvePrototypeVisual(visualId);
    const url = meta && meta.spriteUrl ? meta.spriteUrl : null;
    const t0 = performance.now();

    const p = (async () => {
      if (!url || !devBridgeAllowed) {
        recordFallbackAsset('sprite:' + visualId, !devBridgeAllowed ? 'prod_bridge_disabled' : 'no_sprite_url');
        return { texture: createProceduralSpriteTexture(visualId, meta), bytes: 0, coldMs: 0, realAssetLoaded: false };
      }
      try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) {
          recordFallbackAsset('sprite:' + visualId, 'http_' + res.status);
          return { texture: createProceduralSpriteTexture(visualId, meta), bytes: 0, coldMs: performance.now() - t0, realAssetLoaded: false };
        }
        const blob = await res.blob();
        const bytes = blob.size || 0;
        const objUrl = URL.createObjectURL(blob);
        try {
          const texture = await new Promise((resolve, reject) => {
            textureLoader.load(objUrl, resolve, undefined, reject);
          });
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.generateMipmaps = false;
          texture.minFilter = THREE.LinearFilter;
          texture.magFilter = THREE.LinearFilter;
          texture.anisotropy = 4;
          const coldMs = performance.now() - t0;
          if (disposed) {
            texture.dispose();
            return { texture: null, bytes: 0, coldMs, realAssetLoaded: false };
          }
          telemetry.totalTransferredBytes += bytes;
          telemetry.coldLoads['sprite:' + visualId] = { ms: Math.round(coldMs * 100) / 100, bytes };
          recordRealAsset('sprite:' + visualId);
          return { texture, bytes, coldMs, realAssetLoaded: true };
        } finally {
          URL.revokeObjectURL(objUrl);
        }
      } catch (err) {
        recordFallbackAsset('sprite:' + visualId, err && err.message ? err.message : 'sprite_error');
        return { texture: createProceduralSpriteTexture(visualId, meta), bytes: 0, coldMs: performance.now() - t0, realAssetLoaded: false };
      }
    })();

    textureCache.set(visualId, p);
    return p;
  }

  async function instantiate3DModel(visualId, opts) {
    const o = opts || {};
    const meta = resolvePrototypeVisual(visualId);
    const targetWidth = typeof o.targetWidth === 'number' ? o.targetWidth : 0.86;
    const targetMaxHeight = typeof o.targetMaxHeight === 'number' ? o.targetMaxHeight : 1.75;
    const tpl = await loadGltfTemplate(visualId);
    if (disposed) return null;
    if (tpl && tpl.realAssetLoaded && tpl.scene) {
      const cloned = o.rigged ? SkeletonUtils.clone(tpl.scene) : tpl.scene.clone(true);
      const normalized = normalizeModelToTile(cloned, targetWidth, targetMaxHeight);
      normalized.userData.visualId = visualId;
      normalized.userData.realAssetLoaded = true;
      return {
        object: normalized,
        animations: tpl.animations,
        realAssetLoaded: true,
        usedFallback: false,
        visualId
      };
    }
    const fallbackObj = o.rigged
      ? createProceduralHeroMesh(visualId)
      : createProceduralBuildingMesh(visualId, meta);
    fallbackObj.userData.realAssetLoaded = false;
    return {
      object: fallbackObj,
      animations: [],
      realAssetLoaded: false,
      usedFallback: true,
      visualId
    };
  }

  async function instantiate25DSprite(visualId, opts) {
    const o = opts || {};
    const meta = resolvePrototypeVisual(visualId);
    const loaded = await loadSpriteTexture(visualId);
    if (disposed || !loaded || !loaded.texture) return null;

    const scaleBase = typeof o.spriteSize === 'number' ? o.spriteSize : 1.38;
    const mat = new THREE.SpriteMaterial({
      map: loaded.texture,
      transparent: true,
      alphaTest: 0.05,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });
    const sprite = new THREE.Sprite(mat);
    const anchorY = (meta && Array.isArray(meta.anchorUv)) ? meta.anchorUv[1] : 0.72;
    // Three.js Sprite.center uses bottom-left origin (0,0) -> top-right (1,1)
    sprite.center.set(0.5, Math.max(0.05, Math.min(0.95, 1.0 - anchorY)));
    sprite.scale.set(scaleBase, scaleBase, 1);
    sprite.userData.visualId = visualId;
    sprite.userData.realAssetLoaded = loaded.realAssetLoaded;
    return {
      object: sprite,
      realAssetLoaded: loaded.realAssetLoaded,
      usedFallback: !loaded.realAssetLoaded,
      visualId
    };
  }

  function disposeObjectTree(root) {
    if (!root) return;
    root.traverse((node) => {
      if (node.geometry && typeof node.geometry.dispose === 'function') {
        if (!node.geometry.userData || !node.geometry.userData._sharedGltfTemplate) {
          node.geometry.dispose();
        }
      }
      if (node.material) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (!m) continue;
          if (m.userData && m.userData._sharedGltfTemplate) continue;
          // Do not dispose shared cached sprite textures here; cached textures are disposed in disposeAll()
          if (typeof m.dispose === 'function') m.dispose();
        }
      }
    });
  }

  function disposeSceneWithTextures(root) {
    if (!root) return;
    const texKeys = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap'];
    root.traverse((node) => {
      if (node.geometry && typeof node.geometry.dispose === 'function') {
        node.geometry.dispose();
      }
      if (node.material) {
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        mats.forEach((m) => {
          if (!m) return;
          for (let i = 0; i < texKeys.length; i++) {
            const t = m[texKeys[i]];
            if (t && typeof t.dispose === 'function') t.dispose();
          }
          if (typeof m.dispose === 'function') m.dispose();
        });
      }
    });
  }

  function disposeAll() {
    disposed = true;
    for (const [, p] of gltfCache.entries()) {
      p.then((rec) => {
        if (rec && rec.scene) {
          disposeSceneWithTextures(rec.scene);
        }
      }).catch(() => {});
    }
    gltfCache.clear();

    for (const [, p] of textureCache.entries()) {
      p.then((rec) => {
        if (rec && rec.texture) rec.texture.dispose();
      }).catch(() => {});
    }
    textureCache.clear();
  }

  function getTelemetry() {
    return {
      registryAvailable: telemetry.registryAvailable,
      registryAssetsCount: telemetry.registryAssetsCount,
      coldLoads: Object.assign({}, telemetry.coldLoads),
      warmHits: telemetry.warmHits,
      totalTransferredBytes: telemetry.totalTransferredBytes,
      realAssetsLoaded: telemetry.realAssetsLoaded.slice(),
      fallbackAssetsUsed: telemetry.fallbackAssetsUsed.slice(),
      errors: telemetry.errors.slice()
    };
  }

  return {
    ensureRegistryLoaded,
    instantiate3DModel,
    instantiate25DSprite,
    disposeObjectTree,
    disposeAll,
    getTelemetry
  };
}
