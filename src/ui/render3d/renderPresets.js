// AT-F03.1 Centralized Camera & Lighting Presets for Three.js Feasibility Views
// Keeps view-specific camera orientation, framing, exposure, and lighting reusable
// rather than scattered across scene adapters.

export const CAMERA_PRESETS = {
  city: {
    id: 'city_isometric',
    // Exact 45 deg azimuth + 35.264 deg isometric elevation matching AG-01.3 sprite bakes
    offset: [20, 20, 20],
    frustumSize: 10.2,
    minZoom: 0.55,
    maxZoom: 2.5,
    clearColor: 0x13261d
  },
  dungeon: {
    id: 'dungeon_front_elevated',
    // 0 deg azimuth front-elevated 3D view: screen Up/Down/Left/Right = N/S/W/E
    offset: [0, 18, 12],
    frustumSize: 12.2,
    minZoom: 0.6,
    maxZoom: 2.4,
    clearColor: 0x090d16
  },
  overworld: {
    id: 'overworld_isometric',
    offset: [18, 22, 18],
    frustumSize: 13.5,
    minZoom: 0.55,
    maxZoom: 2.5,
    clearColor: 0x0d1828
  }
};

export const LIGHTING_PRESETS = {
  city: {
    three_3d: {
      exposure: 1.18,
      hemiSky: 0xf8fafc,
      hemiGround: 0x334155,
      hemiIntensity: 1.45,
      keyColor: 0xfffbeb,
      keyIntensity: 2.2,
      keyPosition: [14, 24, 12],
      fillColor: 0xbae6fd,
      fillIntensity: 0.7,
      fillPosition: [-12, 14, -10],
      shadows: true
    },
    three_25d_sprite: {
      exposure: 1.06,
      hemiSky: 0xffffff,
      hemiGround: 0x475569,
      hemiIntensity: 1.75,
      keyColor: 0xffffff,
      keyIntensity: 1.1,
      keyPosition: [12, 22, 10],
      fillColor: 0xe2e8f0,
      fillIntensity: 0.45,
      fillPosition: [-10, 12, -8],
      shadows: false
    }
  },
  dungeon: {
    three_3d: {
      exposure: 1.15,
      hemiSky: 0xe2e8f0,
      hemiGround: 0x1e293b,
      hemiIntensity: 1.25,
      keyColor: 0xfef3c7,
      keyIntensity: 1.95,
      keyPosition: [8, 22, 14],
      fillColor: 0x93c5fd,
      fillIntensity: 0.65,
      fillPosition: [-10, 14, -8],
      shadows: true
    },
    three_25d_sprite: {
      exposure: 1.08,
      hemiSky: 0xf8fafc,
      hemiGround: 0x334155,
      hemiIntensity: 1.55,
      keyColor: 0xffffff,
      keyIntensity: 1.05,
      keyPosition: [6, 20, 12],
      fillColor: 0xcbd5e1,
      fillIntensity: 0.45,
      fillPosition: [-8, 12, -8],
      shadows: false
    }
  },
  overworld: {
    three_3d: {
      exposure: 1.16,
      hemiSky: 0xf8fafc,
      hemiGround: 0x334155,
      hemiIntensity: 1.55,
      keyColor: 0xfffbeb,
      keyIntensity: 1.85,
      keyPosition: [14, 24, 12],
      fillColor: 0xbae6fd,
      fillIntensity: 0.55,
      fillPosition: [-12, 14, -10],
      shadows: true
    },
    three_25d_sprite: {
      exposure: 1.15,
      hemiSky: 0xffffff,
      hemiGround: 0x475569,
      hemiIntensity: 1.85,
      keyColor: 0xffffff,
      keyIntensity: 1.35,
      keyPosition: [12, 22, 10],
      fillColor: 0xe2e8f0,
      fillIntensity: 0.5,
      fillPosition: [-10, 12, -8],
      shadows: false
    }
  }
};

export function getViewRenderPreset(viewKind, mode) {
  const vk = CAMERA_PRESETS[viewKind] ? viewKind : 'city';
  const m = mode === 'three_25d_sprite' ? 'three_25d_sprite' : 'three_3d';
  return {
    camera: CAMERA_PRESETS[vk],
    lighting: LIGHTING_PRESETS[vk][m]
  };
}
