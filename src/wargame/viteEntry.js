// Vite-Only Entrypoint for Wargame (AT-F03 / AG-01.4)
// Imports standard wargame/main.js and registers lazy Three.js renderer factories
// onto renderAdapter.js so legacy Chakra/file:// bundles (dist/wargame-bundle.js)
// remain 100% free of Three.js and unsupported ES2020+ syntax.

import './main.js';
import { RENDER_BACKENDS, registerRendererFactory } from '../ui/shared/renderAdapter.js';

let cachedThreeModulePromise = null;

function loadThreeRendererModule() {
  if (!cachedThreeModulePromise) {
    cachedThreeModulePromise = import('../ui/render3d/index.js');
  }
  return cachedThreeModulePromise;
}

registerRendererFactory(RENDER_BACKENDS.THREE_25D_SPRITE, loadThreeRendererModule);
registerRendererFactory(RENDER_BACKENDS.THREE_3D, loadThreeRendererModule);
