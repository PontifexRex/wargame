// AT-F03.1 Shared Orthographic Three.js Scene Engine (Vite-Only)
// Configurable camera azimuth/elevation, ACESFilmic tone mapping, supported PCFShadowMap,
// exact 1:1 CSS/DPR backing-buffer sizing, camera-relative panning, raycast picking,
// WebGL context-loss fallback, and deterministic disposal.

import * as THREE from 'three';

export function createThreeSceneEngine(containerEl, options) {
  const opts = options || {};
  const mode = opts.mode || 'three_3d';
  const clearColor = opts.clearColor !== undefined ? opts.clearColor : 0x0b121c;
  const frustumSize = typeof opts.frustumSize === 'number' ? opts.frustumSize : 11.5;
  const minZoom = typeof opts.minZoom === 'number' ? opts.minZoom : 0.55;
  const maxZoom = typeof opts.maxZoom === 'number' ? opts.maxZoom : 2.5;
  const cameraOffsetArr = Array.isArray(opts.cameraOffset) && opts.cameraOffset.length === 3
    ? opts.cameraOffset
    : [20, 20, 20];
  const lighting = opts.lighting || {
    exposure: 1.15,
    hemiSky: 0xf8fafc,
    hemiGround: 0x334155,
    hemiIntensity: 1.4,
    keyColor: 0xfffbeb,
    keyIntensity: 2.0,
    keyPosition: [14, 24, 12],
    fillColor: 0xbae6fd,
    fillIntensity: 0.65,
    fillPosition: [-12, 14, -10],
    shadows: mode === 'three_3d'
  };

  const initialCssW = Math.max(320, Math.round(containerEl.clientWidth || opts.width || 840));
  const initialCssH = Math.max(240, Math.round(containerEl.clientHeight || opts.height || 500));
  const dpr = Math.min(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1, 2);

  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: true
  });
  renderer.setPixelRatio(dpr);
  renderer.setSize(initialCssW, initialCssH, false);
  renderer.setClearColor(clearColor, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = typeof lighting.exposure === 'number' ? lighting.exposure : 1.15;
  // Three.js 0.187.0: use supported PCFShadowMap (PCFSoftShadowMap is deprecated/removed)
  renderer.shadowMap.enabled = Boolean(lighting.shadows && mode === 'three_3d');
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const canvas = renderer.domElement;
  canvas.dataset.rendererBackend = mode;
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  canvas.style.touchAction = 'none';
  containerEl.appendChild(canvas);

  // Detect GPU renderer info & software fallback (SwiftShader/llvmpipe)
  let gpuVendor = 'unknown';
  let gpuRenderer = 'unknown';
  try {
    const gl = renderer.getContext();
    const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
    if (dbg) {
      gpuVendor = String(gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) || 'unknown');
      gpuRenderer = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || 'unknown');
    } else if (gl) {
      gpuRenderer = String(gl.getParameter(gl.RENDERER) || 'unknown');
    }
  } catch (_) {
    // Ignore restricted WebGL debug extension
  }
  const isSoftwareRenderer = /swiftshader|llvmpipe|software|microsoft basic render|mesa/i.test(gpuRenderer);

  const scene = new THREE.Scene();

  const aspect = initialCssW / initialCssH;
  const camera = new THREE.OrthographicCamera(
    (-frustumSize * aspect) / 2,
    (frustumSize * aspect) / 2,
    frustumSize / 2,
    -frustumSize / 2,
    0.1,
    140
  );

  const target = new THREE.Vector3(0, 0, 0);
  const cameraOffset = new THREE.Vector3(cameraOffsetArr[0], cameraOffsetArr[1], cameraOffsetArr[2]);
  let zoom = 1.0;

  function applyCamera() {
    camera.position.copy(target).add(cameraOffset);
    camera.lookAt(target);
    camera.zoom = zoom;
    camera.updateProjectionMatrix();
  }
  applyCamera();

  // Neutral balanced lighting from centralized view preset
  const hemiLight = new THREE.HemisphereLight(
    lighting.hemiSky !== undefined ? lighting.hemiSky : 0xf8fafc,
    lighting.hemiGround !== undefined ? lighting.hemiGround : 0x334155,
    typeof lighting.hemiIntensity === 'number' ? lighting.hemiIntensity : 1.4
  );
  scene.add(hemiLight);

  const keyPos = Array.isArray(lighting.keyPosition) ? lighting.keyPosition : [14, 24, 12];
  const dirLight = new THREE.DirectionalLight(
    lighting.keyColor !== undefined ? lighting.keyColor : 0xfffbeb,
    typeof lighting.keyIntensity === 'number' ? lighting.keyIntensity : 2.0
  );
  dirLight.position.set(keyPos[0], keyPos[1], keyPos[2]);
  if (renderer.shadowMap.enabled) {
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 1024;
    dirLight.shadow.mapSize.height = 1024;
    dirLight.shadow.radius = 2;
    dirLight.shadow.bias = -0.0005;
    dirLight.shadow.camera.near = 2;
    dirLight.shadow.camera.far = 70;
    const d = 14;
    dirLight.shadow.camera.left = -d;
    dirLight.shadow.camera.right = d;
    dirLight.shadow.camera.top = d;
    dirLight.shadow.camera.bottom = -d;
  }
  scene.add(dirLight);

  const fillPos = Array.isArray(lighting.fillPosition) ? lighting.fillPosition : [-12, 14, -10];
  const fillLight = new THREE.DirectionalLight(
    lighting.fillColor !== undefined ? lighting.fillColor : 0xbae6fd,
    typeof lighting.fillIntensity === 'number' ? lighting.fillIntensity : 0.65
  );
  fillLight.position.set(fillPos[0], fillPos[1], fillPos[2]);
  scene.add(fillLight);

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  let isDragging = false;
  let dragMoved = false;
  let lastClientX = 0;
  let lastClientY = 0;
  let disposed = false;
  let contextLost = false;
  let lastCssW = initialCssW;
  let lastCssH = initialCssH;

  // Separate CPU submit durations and observed RAF intervals
  const cpuSubmitTimes = [];
  const rafIntervals = [];
  let lastRenderTs = 0;
  let rafId = null;
  let initResizeRaf = null;
  let frameCallback = null;

  function setTarget(x, z) {
    target.set(x, 0, z);
    applyCamera();
  }

  function setCameraOffset(x, y, z) {
    cameraOffset.set(x, y, z);
    applyCamera();
  }

  function setZoom(nextZoom) {
    zoom = Math.max(minZoom, Math.min(maxZoom, Number(nextZoom) || 1.0));
    applyCamera();
  }

  function resize() {
    if (disposed) return;
    const w = Math.max(320, Math.round(containerEl.clientWidth || lastCssW));
    const h = Math.max(240, Math.round(containerEl.clientHeight || lastCssH));
    const curDpr = Math.min(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1, 2);
    lastCssW = w;
    lastCssH = h;
    const nextAspect = w / h;
    camera.left = (-frustumSize * nextAspect) / 2;
    camera.right = (frustumSize * nextAspect) / 2;
    camera.top = frustumSize / 2;
    camera.bottom = -frustumSize / 2;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(curDpr);
    renderer.setSize(w, h, false);
  }

  // Ensure exact backing-buffer sync once container layout settles after unhiding
  if (typeof requestAnimationFrame === 'function') {
    initResizeRaf = requestAnimationFrame(() => {
      initResizeRaf = null;
      resize();
    });
  }

  function clientToNdc(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const w = rect.width || 1;
    const h = rect.height || 1;
    pointerNdc.x = ((clientX - rect.left) / w) * 2 - 1;
    pointerNdc.y = -((clientY - rect.top) / h) * 2 + 1;
    return pointerNdc;
  }

  function pickGroundPoint(clientX, clientY) {
    clientToNdc(clientX, clientY);
    raycaster.setFromCamera(pointerNdc, camera);
    const hit = new THREE.Vector3();
    return raycaster.ray.intersectPlane(groundPlane, hit) ? hit : null;
  }

  function pickObjects(clientX, clientY, targets) {
    clientToNdc(clientX, clientY);
    raycaster.setFromCamera(pointerNdc, camera);
    return raycaster.intersectObjects(targets, true);
  }

  function onPointerDown(e) {
    if (e.button !== 0 && e.button !== 2) return;
    isDragging = true;
    dragMoved = false;
    lastClientX = e.clientX;
    lastClientY = e.clientY;
  }

  function onPointerMove(e) {
    if (isDragging) {
      const dx = e.clientX - lastClientX;
      const dy = e.clientY - lastClientY;
      if (Math.abs(dx) + Math.abs(dy) > 4) {
        dragMoved = true;
      }
      if (dragMoved) {
        const panScale = (frustumSize / Math.max(1, canvas.clientHeight || lastCssH)) / zoom;
        // Camera-relative XZ ground plane right & forward vectors (works for 0 deg & 45 deg cameras)
        const viewDir = new THREE.Vector3();
        camera.getWorldDirection(viewDir);
        const forward = new THREE.Vector3(viewDir.x, 0, viewDir.z);
        if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
        forward.normalize();
        const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
        target.addScaledVector(right, -dx * panScale);
        target.addScaledVector(forward, dy * panScale * 1.35);
        target.x = Math.max(-48, Math.min(96, target.x));
        target.z = Math.max(-48, Math.min(96, target.z));
        applyCamera();
        lastClientX = e.clientX;
        lastClientY = e.clientY;
      }
    }
    if (typeof opts.onPointerHover === 'function') {
      opts.onPointerHover(e);
    }
  }

  function onPointerUp(e) {
    const wasClick = isDragging && !dragMoved && e.button === 0;
    isDragging = false;
    if (wasClick && typeof opts.onPointerClick === 'function') {
      opts.onPointerClick(e);
    }
  }

  function onWheel(e) {
    e.preventDefault();
    const factor = e.deltaY > 0 ? 0.92 : 1.08;
    setZoom(zoom * factor);
  }

  function onContextMenu(e) {
    e.preventDefault();
  }

  function onWebGLContextLost(e) {
    e.preventDefault();
    contextLost = true;
    if (typeof opts.onContextLost === 'function') {
      opts.onContextLost('WebGL context lost; falling back to Canvas 2D.');
    }
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('webglcontextlost', onWebGLContextLost);
  window.addEventListener('resize', resize);

  let resizeObserver = null;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => resize());
    resizeObserver.observe(containerEl);
  }

  function renderOnce(dtSec) {
    if (disposed || contextLost) return 0;
    const t0 = performance.now();
    if (typeof frameCallback === 'function') {
      frameCallback(dtSec);
    }
    renderer.render(scene, camera);
    const submitMs = performance.now() - t0;
    cpuSubmitTimes.push(submitMs);
    if (cpuSubmitTimes.length > 120) cpuSubmitTimes.shift();
    return submitMs;
  }

  function startLoop(cb) {
    frameCallback = cb || null;
    if (rafId !== null) return;
    lastRenderTs = performance.now();
    const tick = (now) => {
      if (disposed || contextLost) return;
      const intervalMs = now - lastRenderTs;
      lastRenderTs = now;
      if (intervalMs > 0 && intervalMs < 500) {
        rafIntervals.push(intervalMs);
        if (rafIntervals.length > 120) rafIntervals.shift();
      }
      const dtSec = Math.min(0.1, Math.max(0.001, intervalMs / 1000));
      renderOnce(dtSec);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function getMetrics() {
    const sortedCpu = cpuSubmitTimes.slice().sort((a, b) => a - b);
    const medCpu = sortedCpu.length > 0 ? sortedCpu[Math.floor(sortedCpu.length / 2)] : 0;
    const p95Cpu = sortedCpu.length > 0 ? sortedCpu[Math.min(sortedCpu.length - 1, Math.floor(sortedCpu.length * 0.95))] : 0;

    const sortedRaf = rafIntervals.slice().sort((a, b) => a - b);
    const medRaf = sortedRaf.length > 0 ? sortedRaf[Math.floor(sortedRaf.length / 2)] : 0;
    const p95Raf = sortedRaf.length > 0 ? sortedRaf[Math.min(sortedRaf.length - 1, Math.floor(sortedRaf.length * 0.95))] : 0;
    const observedFps = medRaf > 0 ? Math.round((1000 / medRaf) * 10) / 10 : 0;

    return {
      mode,
      gpuVendor,
      gpuRenderer,
      isSoftwareRenderer,
      shadowsEnabled: renderer.shadowMap.enabled,
      shadowMapType: 'PCFShadowMap',
      toneMapping: 'ACESFilmicToneMapping',
      exposure: renderer.toneMappingExposure,
      cameraOffset: [cameraOffset.x, cameraOffset.y, cameraOffset.z],
      cssWidth: canvas.clientWidth || lastCssW,
      cssHeight: canvas.clientHeight || lastCssH,
      backingWidth: canvas.width,
      backingHeight: canvas.height,
      dpr: renderer.getPixelRatio(),
      samples: sortedRaf.length,
      medianRafMs: Math.round(medRaf * 100) / 100,
      p95RafMs: Math.round(p95Raf * 100) / 100,
      observedFps,
      medianCpuSubmitMs: Math.round(medCpu * 100) / 100,
      p95CpuSubmitMs: Math.round(p95Cpu * 100) / 100,
      drawCalls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures
    };
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (initResizeRaf !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(initResizeRaf);
      initResizeRaf = null;
    }
    stopLoop();
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('wheel', onWheel);
    canvas.removeEventListener('contextmenu', onContextMenu);
    canvas.removeEventListener('webglcontextlost', onWebGLContextLost);
    window.removeEventListener('resize', resize);
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
    scene.traverse((obj) => {
      if (obj.geometry && typeof obj.geometry.dispose === 'function') {
        if (!obj.geometry.userData || !obj.geometry.userData._sharedGltfTemplate) {
          obj.geometry.dispose();
        }
      }
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let i = 0; i < mats.length; i++) {
          const m = mats[i];
          if (m && typeof m.dispose === 'function' && (!m.userData || !m.userData._sharedGltfTemplate)) {
            m.dispose();
          }
        }
      }
    });
    renderer.dispose();
    if (canvas.parentNode) {
      canvas.parentNode.removeChild(canvas);
    }
  }

  return {
    mode,
    scene,
    camera,
    renderer,
    canvas,
    setTarget,
    setCameraOffset,
    setZoom,
    resize,
    pickGroundPoint,
    pickObjects,
    renderOnce,
    startLoop,
    stopLoop,
    getMetrics,
    dispose
  };
}
