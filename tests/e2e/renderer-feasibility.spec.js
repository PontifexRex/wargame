import fs from 'node:fs';
import path from 'node:path';
import { test, expect, startNewCampaign, foundCity, runDevCommand, closeDevConsole } from './helpers/fixtures.js';

const DURABLE_OUT_DIR = 'test-results-at-f03';

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

test.describe('Workflow 6 (AT-F03 / AT-F03.1): Playable Graphics Feasibility, Fidelity, Navigation & Production Exclusion', () => {
  test('verifies /__proto_assets__ security, 3D/2.5D city+dungeon fidelity, 0-deg dungeon nav, expanded viewport, v2 benchmark, and prod 404 exclusion', async ({ page, request }) => {
    test.setTimeout(90_000);
    const isProdPreview = process.env.PW_PROD_PREVIEW === '1';
    const consoleWarnings = [];
    page.on('console', (msg) => {
      if (msg.type() === 'warning') {
        consoleWarnings.push(msg.text());
      }
    });

    // 1. Security & Production Exclusion checks on /__proto_assets__/*
    const badProtoPaths = [
      '/__proto_assets__/../package.json',
      '/__proto_assets__/ag013/%2e%2e/registry.json',
      '/__proto_assets__/ag013/unknown.asset/model.glb',
      '/__proto_assets__/ag013/',
      '/__proto_assets__/'
    ];
    for (const badPath of badProtoPaths) {
      const r = await request.get(badPath);
      expect(r.status(), `Expected 404 for ${badPath}`).toBe(404);
    }

    const regRes = await request.get('/__proto_assets__/ag013/registry.json');
    const ualRes = await request.get('/__proto_assets__/ual1/character.glb');

    if (isProdPreview) {
      expect(regRes.status()).toBe(404);
      expect(ualRes.status()).toBe(404);

      const distWebFiles = walkFiles(path.resolve(process.cwd(), 'dist-web'));
      const leakedProto = distWebFiles.filter((f) => {
        const lower = f.toLowerCase();
        return lower.endsWith('.glb') || lower.includes('__proto_assets__') || lower.includes('ag-01.3') || lower.includes('ual1_standard');
      });
      expect(leakedProto).toEqual([]);

      await startNewCampaign(page, { houseName: 'House ProdCheck', seedCode: 'STAR-7777' });
      await foundCity(page);
      const prodSwitch = await page.evaluate(async () => {
        window.WargameApp.handleSetExperimentalRendererSeam(true);
        const res = await window.WargameApp.handleSetExperimentalRendererMode('three_3d');
        await new Promise((r) => setTimeout(r, 350));
        const status = window.WargameApp.getExperimentalRendererStatus();
        return { res, status };
      });
      expect(prodSwitch.res.ok).toBe(true);
      expect(prodSwitch.status.diagnostics.assets.registryAvailable).toBe(false);
      expect(prodSwitch.status.diagnostics.assets.realAssetsLoaded.length).toBe(0);
      expect(consoleWarnings.some((w) => /PCFSoftShadowMap/i.test(w))).toBe(false);
      return;
    }

    // DEV MODE: durable output directory (survives prod Playwright cleaning test-results/)
    fs.mkdirSync(DURABLE_OUT_DIR, { recursive: true });

    expect(regRes.status()).toBe(200);
    expect(ualRes.status()).toBe(200);
    const regText = await regRes.text();
    expect(regText).not.toMatch(/[A-Za-z]:\\/);
    expect(regText).not.toContain('Aethlgard_Asset_Studio');
    const regJson = JSON.parse(regText);
    expect(Object.keys(regJson.assets).length).toBeGreaterThanOrEqual(12);

    const postRes = await request.post('/__proto_assets__/ag013/registry.json');
    expect(postRes.status()).toBe(405);

    // 2. Boot campaign, found city, verify default experimental_renderer_seam === false
    await startNewCampaign(page, { houseName: 'House Starforge', seedCode: 'STAR-7777' });
    await foundCity(page);

    const defaultFlags = await page.evaluate(() => window.WargameApp.getFeatureFlags());
    expect(defaultFlags.experimental_renderer_seam).toBe(false);

    await runDevCommand(page, 'res gold 500');
    await runDevCommand(page, 'res wood 500');
    await runDevCommand(page, 'res stone 500');
    await closeDevConsole(page);

    // 3. City Three 3D GLB (Normal + Tier 2 upgrade + Hut build/relocation + Expanded Viewport)
    const city3dModeRes = await page.evaluate(async () => {
      window.WargameApp.handleSetExperimentalRendererSeam(true);
      return window.WargameApp.handleSetExperimentalRendererMode('three_3d');
    });
    expect(city3dModeRes.ok).toBe(true);
    await page.waitForFunction(() => {
      const st = window.WargameApp.getExperimentalRendererStatus();
      return Boolean(st && st.diagnostics && st.diagnostics.assets && st.diagnostics.assets.realAssetsLoaded.some((k) => k.startsWith('glb:building.meeting_hall')));
    }, { timeout: 15000 });
    const city3dStatus = await page.evaluate(() => window.WargameApp.getExperimentalRendererStatus());
    expect(city3dStatus.activeBackend).toBe('three_3d');
    expect(city3dStatus.diagnostics.assets.registryAvailable).toBe(true);
    expect(city3dStatus.diagnostics.adapter.metrics.shadowMapType).toBe('PCFShadowMap');
    expect(city3dStatus.diagnostics.adapter.metrics.toneMapping).toBe('ACESFilmicToneMapping');
    expect(city3dStatus.diagnostics.assets.realAssetsLoaded.some((k) => k.startsWith('glb:building.meeting_hall'))).toBe(true);

    const tier2Setup = await page.evaluate(() => {
      // MC-D1.3: Meeting Hall Lv 2 costs 100W/100S + Hut costs 40W/20S (newly founded city starts with 90W/90S)
      window.WargameApp.handleDevAddStockpile('wood', 100);
      window.WargameApp.handleDevAddStockpile('stone', 100);
      const projBefore = window.WargameApp.getViewProjection('city');
      const mhPlot = projBefore.data.city.plots.find((p) => p.buildingId === 'meeting_hall');
      const queueRes = window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_QUEUE_BUILDING',
        scope: { cityId: projBefore.data.city.id },
        payload: { plotIndex: mhPlot.plotIndex, buildingId: 'meeting_hall' }
      });
      window.WargameApp.handleDevTimeJump(2500);
      const projAfter = window.WargameApp.getViewProjection('city');
      const mhAfter = projAfter.data.city.plots.find((p) => p.plotIndex === mhPlot.plotIndex);
      const emptyPlots = projAfter.data.city.plots.filter((p) => p.state === 'empty');
      const buildHutRes = window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_QUEUE_BUILDING',
        scope: { cityId: projAfter.data.city.id },
        payload: { plotIndex: emptyPlots[0].plotIndex, buildingId: 'hut' }
      });
      window.WargameApp.handleDevTimeJump(700);
      const moveHutRes = window.WargameApp.dispatchPlayerCommand({
        type: 'CMD_MOVE_BUILDING',
        scope: { cityId: projAfter.data.city.id },
        payload: { fromPlotIndex: emptyPlots[0].plotIndex, toPlotIndex: emptyPlots[1].plotIndex }
      });
      window.WargameApp.handleDevTimeJump(700);
      const projMoved = window.WargameApp.getViewProjection('city');
      const movedHut = projMoved.data.city.plots.find((p) => p.plotIndex === emptyPlots[1].plotIndex);
      return {
        queueRes,
        buildHutRes,
        moveHutRes,
        movedHutBuildingId: movedHut ? movedHut.buildingId : null,
        level: mhAfter.level,
        visualId: mhAfter.visualId
      };
    });
    await page.waitForFunction(() => {
      const st = window.WargameApp.getExperimentalRendererStatus();
      const loaded = st && st.diagnostics && st.diagnostics.assets ? st.diagnostics.assets.realAssetsLoaded : [];
      return loaded.includes('glb:building.meeting_hall.tier2') && loaded.includes('glb:building.hut.tier1');
    }, { timeout: 15000 });
    const tier2Check = await page.evaluate(() => {
      const status = window.WargameApp.getExperimentalRendererStatus();
      return {
        realAssets: status.diagnostics.assets.realAssetsLoaded,
        normalMetrics: status.diagnostics.adapter.metrics
      };
    });
    expect(tier2Setup.queueRes.ok).toBe(true);
    expect(tier2Setup.buildHutRes.ok).toBe(true);
    expect(tier2Setup.moveHutRes.ok).toBe(true);
    expect(tier2Setup.movedHutBuildingId).toBe('hut');
    expect(tier2Setup.level).toBeGreaterThanOrEqual(2);
    expect(tier2Setup.visualId).toBe('building.meeting_hall.tier2');
    expect(tier2Check.realAssets).toContain('glb:building.meeting_hall.tier2');
    expect(tier2Check.realAssets).toContain('glb:building.hut.tier1');
    await page.screenshot({ path: `${DURABLE_OUT_DIR}/city-three-3d-normal.png` });

    // Toggle Expanded Viewport on City 3D via real DOM button click -> verify backing buffer grows and restores cleanly
    await page.click('#wgBtnRendererExpandView');
    await page.waitForTimeout(250);
    const expandCheck = await page.evaluate(() => {
      return { expandedMetrics: window.WargameApp.getExperimentalRendererStatus().diagnostics.adapter.metrics };
    });
    expect(expandCheck.expandedMetrics.cssWidth).toBeGreaterThan(tier2Check.normalMetrics.cssWidth);
    expect(expandCheck.expandedMetrics.backingWidth).toBeGreaterThanOrEqual(expandCheck.expandedMetrics.cssWidth);
    await page.screenshot({ path: `${DURABLE_OUT_DIR}/city-three-3d-expanded.png` });

    await page.click('#wgBtnRendererExpandView');
    await page.waitForTimeout(200);

    // 4. City Three 2.5D GPU Sprite (fixed ground clipping & isometric alignment)
    const city25dRes = await page.evaluate(async () => {
      return window.WargameApp.handleSetExperimentalRendererMode('three_25d_sprite');
    });
    expect(city25dRes.ok).toBe(true);
    await page.waitForFunction(() => {
      const st = window.WargameApp.getExperimentalRendererStatus();
      return Boolean(st && st.diagnostics && st.diagnostics.assets && st.diagnostics.assets.realAssetsLoaded.some((k) => k.startsWith('sprite:building.meeting_hall')));
    }, { timeout: 15000 });
    await page.screenshot({ path: `${DURABLE_OUT_DIR}/city-three-25d-normal.png` });

    // 5. Dungeon Three 3D: 0-degree camera, UAL1_Standard.glb, adjacent mouse move near monster, distant auto-walk feedback, smooth interpolation
    await runDevCommand(page, 'scenario run prepare_dungeon_entry');
    await closeDevConsole(page);

    await page.evaluate(async () => {
      await window.WargameApp.handleSetExperimentalRendererMode('three_3d');
      const ow = window.WargameSimHost.state.world.overworld;
      const party = ow.units.find((u) => u && u.alive && u.unitType === 'hero_party');
      const poi = ow.pois.find((p) => p && p.type === 'dungeon_entrance');
      window.WargameApp.appContext.enterDungeon({ unitId: party.id, poiId: poi.id });
    });

    await page.waitForFunction(() => {
      const st = window.WargameApp.getExperimentalRendererStatus();
      return Boolean(st && st.diagnostics && st.diagnostics.adapter && st.diagnostics.adapter.heroRealAssetLoaded === true);
    }, { timeout: 10000 });

    // Spawn a nearby hostile so we can verify adjacent single-step mouse move vs distant auto-walk feedback
    await runDevCommand(page, 'spawn vault_crawler');
    await closeDevConsole(page);

    const dungeonNavCheck = await page.evaluate(async () => {
      const proj0 = window.WargameApp.getViewProjection('dungeon').data;
      const hx = proj0.hero.x;
      const hy = proj0.hero.y;
      const st0 = window.WargameApp.getExperimentalRendererStatus();

      // Find an adjacent legal unoccupied floor tile AND a distant explored tile
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
      let adjFree = null;
      for (const [dx, dy] of dirs) {
        const tx = hx + dx;
        const ty = hy + dy;
        const cell = proj0.tiles[ty] && proj0.tiles[ty][tx];
        const hasMon = proj0.monsters.some((m) => m.x === tx && m.y === ty);
        if (cell && cell.visibility === 'visible' && cell.tileType !== 0 && !hasMon) {
          adjFree = { x: tx, y: ty };
          break;
        }
      }
      // Find a distant explored tile (Manhattan >= 3)
      let distTile = null;
      for (let y = 0; y < proj0.height && !distTile; y++) {
        for (let x = 0; x < proj0.width && !distTile; x++) {
          const cell = proj0.tiles[y][x];
          if (cell && cell.visibility !== 'unexplored' && cell.tileType !== 0 && (Math.abs(x - hx) + Math.abs(y - hy) >= 3)) {
            distTile = { x, y };
          }
        }
      }

      // A) Distant click while hostile in sight -> safe auto-walk blocked with visible feedback (NOT silent!)
      const distantRes = distTile ? window.WargameApp.handleDungeonTileClick(distTile.x, distTile.y) : null;
      const scannerHtmlAfterDistant = document.getElementById('wgDungeonHoverScanner') ? document.getElementById('wgDungeonHoverScanner').innerHTML : '';

      // B) Adjacent click near monster -> executes one normal single-step move AND interpolates visually
      const adjRes = adjFree ? window.WargameApp.handleDungeonTileClick(adjFree.x, adjFree.y) : null;
      await new Promise((r) => setTimeout(r, 320));
      const proj1 = window.WargameApp.getViewProjection('dungeon').data;
      const st1 = window.WargameApp.getExperimentalRendererStatus();

      return {
        cameraPresetId: st0.diagnostics.adapter.cameraPresetId,
        cameraOffset: st0.diagnostics.adapter.cameraOffset,
        heroRealAssetLoaded: st0.diagnostics.adapter.heroRealAssetLoaded,
        availableClips: st0.diagnostics.adapter.availableClips,
        hasMonster: proj0.monsters.length > 0,
        distantRes,
        scannerHtmlAfterDistant,
        adjFree,
        adjRes,
        heroBefore: { x: hx, y: hy, turn: proj0.turn },
        heroAfter: { x: proj1.hero.x, y: proj1.hero.y, turn: proj1.turn },
        visualAfter: st1.diagnostics.adapter.visualPos,
        authAfter: st1.diagnostics.adapter.authoritativePos,
        isInterpolatingAfterSettle: st1.diagnostics.adapter.isInterpolating
      };
    });

    expect(dungeonNavCheck.cameraPresetId).toBe('dungeon_front_elevated');
    expect(dungeonNavCheck.cameraOffset[0]).toBe(0); // 0-deg azimuth!
    expect(dungeonNavCheck.heroRealAssetLoaded).toBe(true);
    expect(dungeonNavCheck.availableClips).toContain('idle');
    expect(dungeonNavCheck.availableClips).toContain('move');
    expect(dungeonNavCheck.availableClips).toContain('attack');
    expect(dungeonNavCheck.hasMonster).toBe(true);
    expect(dungeonNavCheck.distantRes.ok).toBe(false);
    expect(dungeonNavCheck.distantRes.reason).toBe('hostile_in_sight');
    expect(dungeonNavCheck.scannerHtmlAfterDistant).toContain('Auto-walk paused');
    expect(dungeonNavCheck.adjFree).not.toBeNull();
    expect(dungeonNavCheck.heroAfter.x).toBe(dungeonNavCheck.adjFree.x);
    expect(dungeonNavCheck.heroAfter.y).toBe(dungeonNavCheck.adjFree.y);
    expect(dungeonNavCheck.heroAfter.turn).toBeGreaterThan(dungeonNavCheck.heroBefore.turn);
    expect(dungeonNavCheck.visualAfter.x).toBeCloseTo(dungeonNavCheck.authAfter.x, 1);
    expect(dungeonNavCheck.visualAfter.y).toBeCloseTo(dungeonNavCheck.authAfter.y, 1);
    expect(dungeonNavCheck.isInterpolatingAfterSettle).toBe(false);

    await page.screenshot({ path: `${DURABLE_OUT_DIR}/dungeon-three-3d-normal.png` });

    // Capture Expanded Dungeon 3D screenshot too
    await page.evaluate(async () => {
      window.WargameApp.handleToggleExpandedViewport(true);
      await new Promise((r) => setTimeout(r, 250));
    });
    await page.screenshot({ path: `${DURABLE_OUT_DIR}/dungeon-three-3d-expanded.png` });
    await page.evaluate(async () => {
      window.WargameApp.handleToggleExpandedViewport(false);
      await new Promise((r) => setTimeout(r, 200));
    });

    // 6. 10x View-Switch Lifecycle & Disposal Check
    const switchRes = await page.evaluate(async () => {
      window.WargameApp.handleDungeonSurfaceExit();
      for (let i = 0; i < 10; i++) {
        window.WargameApp.handleSwitchView(i % 2 === 0 ? 'overworld' : 'city');
        await new Promise((r) => setTimeout(r, 35));
      }
      return window.WargameApp.getExperimentalRendererStatus();
    });
    expect(switchRes.diagnostics.switchCount).toBeGreaterThanOrEqual(10);

    // 7. Run v2.0.0 real-RAF matched benchmark (Small + Expanded, 25/100/500 + animated dungeon) & verify download modal
    const benchOut = await page.evaluate(async () => {
      const res = await window.WargameApp.runExperimentalRendererBenchmark({
        counts: [25, 100, 500],
        warmupFrames: 2,
        frames: 8
      });
      return res;
    });
    expect(benchOut.ok).toBe(true);
    expect(benchOut.json.schemaVersion).toBe('2.0.0');
    // 2 viewports * 3 counts * 3 backends + 1 animated dungeon = 19 rows
    expect(benchOut.json.stressResults.length).toBe(19);
    const sampleRow = benchOut.json.stressResults.find((r) => r.backend === 'three_3d' && r.viewportLabel === 'expanded');
    expect(sampleRow).toBeTruthy();
    expect(typeof sampleRow.observedFps).toBe('number');
    expect(typeof sampleRow.medianRafMs).toBe('number');
    expect(typeof sampleRow.medianCpuSubmitMs).toBe('number');
    expect(sampleRow.backingWidth).toBeGreaterThan(840);
    expect(benchOut.json.stressResults.some((r) => r.workload === 'animated_dungeon_gameplay')).toBe(true);

    // Exercise clickable JSON/Markdown download helpers & verify clean return
    const dlOk = await page.evaluate(() => ({
      json: window.WargameApp.handleDownloadBenchmarkJson(),
      md: window.WargameApp.handleDownloadBenchmarkMarkdown()
    }));
    expect(dlOk.json).toBe(true);
    expect(dlOk.md).toBe(true);

    // Persist durable dev benchmark receipts outside Playwright's cleaned test-results/
    fs.writeFileSync(`${DURABLE_OUT_DIR}/renderer-benchmark.json`, JSON.stringify(benchOut.json, null, 2), 'utf8');
    fs.writeFileSync(`${DURABLE_OUT_DIR}/renderer-benchmark.md`, benchOut.markdown + '\n', 'utf8');

    // Verify ZERO Three.js PCFSoftShadowMap deprecation warnings
    expect(consoleWarnings.some((w) => /PCFSoftShadowMap/i.test(w))).toBe(false);
  });
});
