// AT-F03.1 Matched Renderer Benchmark & Lifecycle Harness (Vite-Only)
// Separates real requestAnimationFrame cadence (observedFps, medianRafMs, p95RafMs)
// from CPU render-submission duration (medianCpuSubmitMs, p95CpuSubmitMs).
// Measures matched 25 / 100 / 500 static objects at both Small and Expanded viewports
// plus a representative animated Dungeon sample (UAL1_Standard.glb + AnimationMixer).

import * as THREE from 'three';
import { createThreeSceneEngine } from './sceneEngine.js';
import { getViewRenderPreset } from './renderPresets.js';

const STRESS_VISUAL_IDS = [
  'building.meeting_hall.tier1',
  'building.meeting_hall.tier2',
  'building.hut.tier1',
  'building.hut.tier2',
  'building.garden.tier1',
  'building.well.tier1',
  'building.lumber_camp.tier1',
  'building.adventurers_guild.tier1',
  'building.barracks.tier1',
  'building.watchtower.tier1',
  'environment.tree',
  'environment.rock'
];

let benchmarkInFlight = false;

function percentileStats(samples) {
  const sorted = samples.slice().sort((a, b) => a - b);
  const median = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : 0;
  const p95 = sorted.length > 0 ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0;
  return {
    samples: sorted.length,
    medianMs: Math.round(median * 100) / 100,
    p95Ms: Math.round(p95 * 100) / 100
  };
}

function sampleRealRafLoop(warmupFrames, sampleFrames, onFrame) {
  return new Promise((resolve) => {
    const rafIntervals = [];
    const cpuSubmits = [];
    let frameIndex = 0;
    let lastTs = 0;
    let sampleStartTs = 0;
    const totalFrames = warmupFrames + sampleFrames;

    function step(now) {
      const intervalMs = lastTs > 0 ? (now - lastTs) : 0;
      lastTs = now;
      const dtSec = intervalMs > 0 ? Math.min(0.1, Math.max(0.001, intervalMs / 1000)) : 0.016;

      const t0 = performance.now();
      onFrame(dtSec, frameIndex);
      const submitMs = performance.now() - t0;

      if (frameIndex >= warmupFrames) {
        if (sampleStartTs === 0) sampleStartTs = now;
        if (intervalMs > 0) rafIntervals.push(intervalMs);
        cpuSubmits.push(submitMs);
      }

      frameIndex++;
      if (frameIndex < totalFrames) {
        requestAnimationFrame(step);
      } else {
        const durationMs = sampleStartTs > 0 ? Math.round((now - sampleStartTs) * 100) / 100 : 0;
        const rafStats = percentileStats(rafIntervals);
        const cpuStats = percentileStats(cpuSubmits);
        const observedFps = rafStats.medianMs > 0
          ? Math.round((1000 / rafStats.medianMs) * 10) / 10
          : 0;
        resolve({
          sampleCount: cpuStats.samples,
          durationMs,
          medianRafMs: rafStats.medianMs,
          p95RafMs: rafStats.p95Ms,
          observedFps,
          medianCpuSubmitMs: cpuStats.medianMs,
          p95CpuSubmitMs: cpuStats.p95Ms
        });
      }
    }
    requestAnimationFrame(step);
  });
}

function createForegroundStage(cssWidth, cssHeight) {
  const stage = document.createElement('div');
  stage.style.position = 'fixed';
  stage.style.left = '12px';
  stage.style.top = '12px';
  stage.style.width = cssWidth + 'px';
  stage.style.height = cssHeight + 'px';
  stage.style.zIndex = '88';
  stage.style.background = '#080b11';
  stage.style.border = '1px solid #38bdf8';
  stage.style.overflow = 'hidden';
  stage.style.pointerEvents = 'none';
  document.body.appendChild(stage);
  return stage;
}

async function runCanvas2DWorkload(viewportSpec, objectCount, warmupFrames, sampleFrames) {
  const stage = createForegroundStage(viewportSpec.width, viewportSpec.height);
  try {
    const dpr = Math.min(typeof window !== 'undefined' ? (window.devicePixelRatio || 1) : 1, 2);
    const canvas = document.createElement('canvas');
    canvas.style.width = viewportSpec.width + 'px';
    canvas.style.height = viewportSpec.height + 'px';
    canvas.width = Math.round(viewportSpec.width * dpr);
    canvas.height = Math.round(viewportSpec.height * dpr);
    stage.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const side = Math.ceil(Math.sqrt(objectCount));

    const timing = await sampleRealRafLoop(warmupFrames, sampleFrames, () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#13261d';
      ctx.fillRect(0, 0, viewportSpec.width, viewportSpec.height);
      const cx = viewportSpec.width / 2;
      for (let i = 0; i < objectCount; i++) {
        const gx = i % side;
        const gy = Math.floor(i / side);
        const sx = cx + (gx - gy) * 16;
        const sy = 40 + (gx + gy) * 8;
        ctx.fillStyle = (i % 2 === 0) ? '#3b82f6' : '#fbbf24';
        ctx.fillRect(sx - 9, sy - 13, 18, 16);
        ctx.strokeStyle = '#0f172a';
        ctx.strokeRect(sx - 9, sy - 13, 18, 16);
      }
    });

    return Object.assign({
      workload: 'static_city_grid',
      viewportLabel: viewportSpec.label,
      backend: 'canvas2d',
      objectCount,
      cssWidth: viewportSpec.width,
      cssHeight: viewportSpec.height,
      backingWidth: canvas.width,
      backingHeight: canvas.height,
      dpr,
      drawCalls: objectCount * 2,
      triangles: 0,
      geometries: 0,
      textures: 0,
      shadowsEnabled: false,
      note: 'Canvas 2D procedural rectangle baseline (no 3D lighting/shadows/mesh decoding)'
    }, timing);
  } finally {
    if (stage.parentNode) stage.parentNode.removeChild(stage);
  }
}

async function runThreeWorkload(assetLoader, viewportSpec, mode, objectCount, warmupFrames, sampleFrames) {
  const stage = createForegroundStage(viewportSpec.width, viewportSpec.height);
  let engine = null;
  const spawned = [];
  try {
    const preset = getViewRenderPreset('city', mode);
    const side = Math.ceil(Math.sqrt(objectCount));
    const half = (side - 1) / 2;
    engine = createThreeSceneEngine(stage, {
      mode,
      width: viewportSpec.width,
      height: viewportSpec.height,
      clearColor: preset.camera.clearColor,
      cameraOffset: preset.camera.offset,
      lighting: preset.lighting,
      frustumSize: Math.max(12, side * 1.15)
    });

    const tPopulate0 = performance.now();
    let realCount = 0;

    for (let i = 0; i < objectCount; i++) {
      const vid = STRESS_VISUAL_IDS[i % STRESS_VISUAL_IDS.length];
      const loaded = mode === 'three_3d'
        ? await assetLoader.instantiate3DModel(vid, { targetWidth: 0.85, targetMaxHeight: 1.5 })
        : await assetLoader.instantiate25DSprite(vid, { spriteSize: 1.25 });
      if (!loaded || !loaded.object) continue;
      const gx = (i % side) - half;
      const gz = Math.floor(i / side) - half;
      loaded.object.position.set(gx * 1.1, 0, gz * 1.1);
      if (mode === 'three_25d_sprite') {
        loaded.object.renderOrder = 100 + Math.round((gx + gz + 40) * 10);
      }
      engine.scene.add(loaded.object);
      spawned.push(loaded.object);
      if (loaded.realAssetLoaded) realCount++;
    }
    const populateMs = Math.round((performance.now() - tPopulate0) * 100) / 100;

    const timing = await sampleRealRafLoop(warmupFrames, sampleFrames, (dtSec) => {
      engine.renderOnce(dtSec);
    });

    const m = engine.getMetrics();
    return Object.assign({
      workload: 'static_city_grid',
      viewportLabel: viewportSpec.label,
      backend: mode,
      objectCount,
      realAssetObjects: realCount,
      populateMs,
      cssWidth: m.cssWidth,
      cssHeight: m.cssHeight,
      backingWidth: m.backingWidth,
      backingHeight: m.backingHeight,
      dpr: m.dpr,
      cameraOffset: m.cameraOffset,
      drawCalls: m.drawCalls,
      triangles: m.triangles,
      geometries: m.geometries,
      textures: m.textures,
      shadowsEnabled: m.shadowsEnabled,
      shadowMapType: m.shadowMapType,
      gpuVendor: m.gpuVendor,
      gpuRenderer: m.gpuRenderer,
      isSoftwareRenderer: m.isSoftwareRenderer
    }, timing);
  } finally {
    for (let i = 0; i < spawned.length; i++) {
      assetLoader.disposeObjectTree(spawned[i]);
    }
    if (engine) engine.dispose();
    if (stage.parentNode) stage.parentNode.removeChild(stage);
  }
}

async function runAnimatedDungeonWorkload(assetLoader, viewportSpec, warmupFrames, sampleFrames) {
  const stage = createForegroundStage(viewportSpec.width, viewportSpec.height);
  let engine = null;
  let mixer = null;
  let heroObj = null;
  try {
    const preset = getViewRenderPreset('dungeon', 'three_3d');
    engine = createThreeSceneEngine(stage, {
      mode: 'three_3d',
      width: viewportSpec.width,
      height: viewportSpec.height,
      clearColor: preset.camera.clearColor,
      cameraOffset: preset.camera.offset,
      lighting: preset.lighting,
      frustumSize: preset.camera.frustumSize
    });

    // Representative 11x11 dungeon chamber
    const floorGeo = new THREE.BoxGeometry(0.96, 0.08, 0.96);
    const wallGeo = new THREE.BoxGeometry(0.96, 0.95, 0.96);
    const floorMat = new THREE.MeshStandardMaterial({ color: 0x3b485e, roughness: 0.85 });
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.78 });
    for (let z = -5; z <= 5; z++) {
      for (let x = -5; x <= 5; x++) {
        const isWall = Math.abs(x) === 5 || Math.abs(z) === 5;
        const m = new THREE.Mesh(isWall ? wallGeo : floorGeo, isWall ? wallMat : floorMat);
        m.position.set(x, isWall ? 0.45 : -0.04, z);
        m.castShadow = isWall;
        m.receiveShadow = true;
        engine.scene.add(m);
      }
    }

    const loaded = await assetLoader.instantiate3DModel('character.hero.ual1', {
      rigged: true,
      targetWidth: 0.72,
      targetMaxHeight: 1.35
    });
    let realHero = false;
    if (loaded && loaded.object) {
      heroObj = loaded.object;
      realHero = Boolean(loaded.realAssetLoaded);
      engine.scene.add(heroObj);
      if (realHero && loaded.animations && loaded.animations.length > 0) {
        mixer = new THREE.AnimationMixer(heroObj);
        const walkClip = loaded.animations.find((c) => c && c.name === 'Walk_Loop') || loaded.animations[0];
        if (walkClip) mixer.clipAction(walkClip).play();
      }
    }

    const timing = await sampleRealRafLoop(warmupFrames, sampleFrames, (dtSec, idx) => {
      if (mixer) mixer.update(dtSec);
      if (heroObj) {
        heroObj.position.x = Math.sin(idx * 0.15) * 1.5;
      }
      engine.renderOnce(dtSec);
    });

    const m = engine.getMetrics();
    return Object.assign({
      workload: 'animated_dungeon_gameplay',
      viewportLabel: viewportSpec.label,
      backend: 'three_3d',
      objectCount: 122,
      realAssetObjects: realHero ? 1 : 0,
      cssWidth: m.cssWidth,
      cssHeight: m.cssHeight,
      backingWidth: m.backingWidth,
      backingHeight: m.backingHeight,
      dpr: m.dpr,
      cameraOffset: m.cameraOffset,
      drawCalls: m.drawCalls,
      triangles: m.triangles,
      geometries: m.geometries,
      textures: m.textures,
      shadowsEnabled: m.shadowsEnabled,
      shadowMapType: m.shadowMapType,
      gpuVendor: m.gpuVendor,
      gpuRenderer: m.gpuRenderer,
      isSoftwareRenderer: m.isSoftwareRenderer
    }, timing);
  } finally {
    if (mixer) {
      mixer.stopAllAction();
      mixer.uncacheRoot(mixer.getRoot());
    }
    if (heroObj) assetLoader.disposeObjectTree(heroObj);
    if (engine) engine.dispose();
    if (stage.parentNode) stage.parentNode.removeChild(stage);
  }
}

export async function runFeasibilityBenchmark(assetLoader, options) {
  if (benchmarkInFlight) {
    return { ok: false, reason: 'A benchmark run is already in progress.' };
  }
  benchmarkInFlight = true;

  const opts = options || {};
  const counts = Array.isArray(opts.counts) ? opts.counts : [25, 100, 500];
  const warmupFrames = typeof opts.warmupFrames === 'number' ? opts.warmupFrames : 4;
  const sampleFrames = typeof opts.frames === 'number' ? opts.frames : 18;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

  const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 720;
  const expandedW = Math.max(960, Math.min(1600, Math.round(winW - 40)));
  const expandedH = Math.max(540, Math.min(920, Math.round(winH - 140)));

  const viewports = Array.isArray(opts.viewports) ? opts.viewports : [
    { label: 'small', width: 840, height: 500 },
    { label: 'expanded', width: expandedW, height: expandedH }
  ];

  const rows = [];
  const errors = [];
  let completedSteps = 0;
  const totalSteps = viewports.length * counts.length * 3 + 1;

  function reportProgress(stageLabel) {
    completedSteps++;
    if (onProgress) {
      onProgress(stageLabel, Math.min(100, Math.round((completedSteps / totalSteps) * 100)));
    }
  }

  try {
    await assetLoader.ensureRegistryLoaded();

    for (let vi = 0; vi < viewports.length; vi++) {
      const vp = viewports[vi];
      for (let ci = 0; ci < counts.length; ci++) {
        const n = counts[ci];
        try {
          rows.push(await runCanvas2DWorkload(vp, n, warmupFrames, sampleFrames));
        } catch (err) {
          errors.push(`canvas2d/${vp.label}/${n}: ${err && err.message ? err.message : 'error'}`);
        }
        reportProgress(`canvas2d (${vp.label}, ${n})`);

        try {
          rows.push(await runThreeWorkload(assetLoader, vp, 'three_25d_sprite', n, warmupFrames, sampleFrames));
        } catch (err) {
          errors.push(`three_25d_sprite/${vp.label}/${n}: ${err && err.message ? err.message : 'error'}`);
        }
        reportProgress(`three_25d_sprite (${vp.label}, ${n})`);

        try {
          rows.push(await runThreeWorkload(assetLoader, vp, 'three_3d', n, warmupFrames, sampleFrames));
        } catch (err) {
          errors.push(`three_3d/${vp.label}/${n}: ${err && err.message ? err.message : 'error'}`);
        }
        reportProgress(`three_3d (${vp.label}, ${n})`);
      }
    }

    // Representative animated dungeon gameplay sample at expanded size
    try {
      const dungeonVp = viewports[viewports.length - 1];
      rows.push(await runAnimatedDungeonWorkload(assetLoader, dungeonVp, warmupFrames, sampleFrames));
    } catch (err) {
      errors.push(`animated_dungeon: ${err && err.message ? err.message : 'error'}`);
    }
    reportProgress('animated_dungeon');

    const firstThree = rows.find((r) => r.backend === 'three_3d' || r.backend === 'three_25d_sprite') || {};
    const gpuRendererName = firstThree.gpuRenderer || 'unknown';
    const isUnknownWebGL = gpuRendererName === 'unknown';
    const telemetry = assetLoader.getTelemetry();

    const report = {
      schemaVersion: '2.0.0',
      generatedAt: new Date().toISOString(),
      methodology: {
        warmupFrames,
        sampleFrames,
        timingSeparation: 'observedFps is computed strictly from elapsed requestAnimationFrame intervals (subject to display vsync/refresh rate); medianCpuSubmitMs/p95CpuSubmitMs measure JS+WebGL submission separately and are NEVER inverted as achieved FPS.',
        gpuTimingDisclaimer: 'Direct GPU execution timing (EXT_disjoint_timer_query) is not claimed from RAF alone.'
      },
      environment: {
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
        gpuVendor: firstThree.gpuVendor || 'unknown',
        gpuRenderer: gpuRendererName,
        isSoftwareRenderer: Boolean(firstThree.isSoftwareRenderer),
        hardwareDisclaimer: isUnknownWebGL
          ? 'Unknown / failed WebGL renderer probe — check errors array.'
          : (firstThree.isSoftwareRenderer
            ? 'HEADLESS/SOFTWARE WEBGL DETECTED (SwiftShader/llvmpipe) — functional evidence only, NOT discrete GPU performance proof.'
            : 'Hardware-accelerated WebGL context detected (observed FPS may be capped by display refresh/vsync).')
      },
      assets: telemetry,
      errors,
      stressResults: rows
    };

    const mdLines = [
      '# AT-F03.1 Renderer Feasibility Benchmark Report',
      '',
      `- **Generated:** ${report.generatedAt}`,
      `- **GPU Renderer:** ${report.environment.gpuRenderer} (${report.environment.isSoftwareRenderer ? 'Software/Headless' : 'Hardware GPU'})`,
      `- **Disclaimer:** ${report.environment.hardwareDisclaimer}`,
      `- **Sampling:** ${warmupFrames} warmup + ${sampleFrames} real \`requestAnimationFrame\` frames per scenario (observed FPS = RAF cadence; CPU submit reported separately)`,
      `- **Assets Loaded (Real / Fallback):** ${telemetry.realAssetsLoaded.length} real / ${telemetry.fallbackAssetsUsed.length} fallback (${Math.round((telemetry.totalTransferredBytes / 1024) * 10) / 10} KB transferred)`,
      '',
      '| Workload | Viewport (CSS / Backing) | Objects | Backend | RAF Med / p95 ms | Obs. FPS | CPU Submit Med / p95 ms | Draw Calls | Triangles | Shadows |',
      '|---|---|---:|---|---:|---:|---:|---:|---:|---|'
    ];

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const vpStr = `${r.viewportLabel} (${r.cssWidth}x${r.cssHeight} / ${r.backingWidth}x${r.backingHeight}@${r.dpr}x)`;
      mdLines.push(
        `| ${r.workload} | ${vpStr} | ${r.objectCount} | \`${r.backend}\` | ${r.medianRafMs} / ${r.p95RafMs} | ${r.observedFps} | ${r.medianCpuSubmitMs} / ${r.p95CpuSubmitMs} | ${r.drawCalls} | ${r.triangles} | ${r.shadowsEnabled ? 'yes' : 'no'} |`
      );
    }

    if (errors.length > 0) {
      mdLines.push('', '## Partial Errors', ...errors.map((e) => `- ${e}`));
    }

    return {
      ok: true,
      json: report,
      markdown: mdLines.join('\n')
    };
  } finally {
    benchmarkInFlight = false;
  }
}
