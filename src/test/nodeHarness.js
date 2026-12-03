// Shared Native Node.js Test Harness & Static Contract Verifier for Aethelgard
// Provides isolated in-memory DOM, Canvas 2D mock, localStorage, and static gates
// matching scripts/test.ps1 and scripts/test-wargame.ps1 without touching disk or browser saves.

import fs from 'node:fs';
import path from 'node:path';

export function collectHtmlIds(htmlPath) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const ids = new Set();
  const re = /id="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    ids.add(m[1]);
  }
  return { html, ids };
}

function collectJsFilesRecursive(dirPath, excludeRegex) {
  const out = [];
  if (!fs.existsSync(dirPath)) return out;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const full = path.join(dirPath, entry.name);
    if (excludeRegex && excludeRegex.test(full)) continue;
    if (entry.isDirectory()) {
      const nested = collectJsFilesRecursive(full, excludeRegex);
      for (let j = 0; j < nested.length; j++) out.push(nested[j]);
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out;
}

export function runStaticContractGates(opts) {
  const { html, ids: htmlIds } = collectHtmlIds(opts.htmlPath);
  const srcFiles = [];
  for (let i = 0; i < opts.domAndApiRoots.length; i++) {
    const found = collectJsFilesRecursive(opts.domAndApiRoots[i], opts.excludeRegex || null);
    for (let j = 0; j < found.length; j++) srcFiles.push(found[j]);
  }

  // Gate 1: HTML DOM ID Contract
  const missingDomIds = [];
  const domRefRe = /getElementById\(\s*['"]([^'"$]+)['"]\s*\)/g;
  for (let i = 0; i < srcFiles.length; i++) {
    const jsPath = srcFiles[i];
    const jsText = fs.readFileSync(jsPath, 'utf8');
    let m;
    while ((m = domRefRe.exec(jsText)) !== null) {
      const reqId = m[1];
      if (!htmlIds.has(reqId)) {
        const entry = reqId + ' (' + path.basename(jsPath) + ')';
        if (missingDomIds.indexOf(entry) === -1) missingDomIds.push(entry);
      }
    }
  }
  if (missingDomIds.length > 0) {
    throw new Error('DOM CONTRACT ERROR: Missing HTML element IDs: ' + missingDomIds.join(', '));
  }

  // Gate 2: Global API Export Contract
  const mainText = fs.readFileSync(opts.mainPath, 'utf8');
  const apiBlockMatch = opts.apiBlockRegex.exec(mainText);
  const exportedApiKeys = new Set();
  if (apiBlockMatch) {
    const keyRe = new RegExp(opts.apiKeyRegex.source, opts.apiKeyRegex.flags);
    let m;
    while ((m = keyRe.exec(apiBlockMatch[1])) !== null) {
      exportedApiKeys.add(m[1]);
    }
  }
  const missingApiHandlers = [];
  const apiRefPattern = opts.apiRefPattern || '[a-zA-Z_$][a-zA-Z0-9_$]*';
  const htmlApiRe = new RegExp('\\b' + opts.apiGlobalName + '\\.(' + apiRefPattern + ')', 'g');
  let hm;
  while ((hm = htmlApiRe.exec(html)) !== null) {
    const fnName = hm[1];
    if (!exportedApiKeys.has(fnName)) {
      const entry = fnName + ' (' + path.basename(opts.htmlPath) + ')';
      if (missingApiHandlers.indexOf(entry) === -1) missingApiHandlers.push(entry);
    }
  }
  for (let i = 0; i < srcFiles.length; i++) {
    const jsPath = srcFiles[i];
    const jsText = fs.readFileSync(jsPath, 'utf8');
    const jsApiRe = new RegExp('\\b' + opts.apiGlobalName + '\\.(' + apiRefPattern + ')', 'g');
    let jm;
    while ((jm = jsApiRe.exec(jsText)) !== null) {
      const fnName = jm[1];
      if (!exportedApiKeys.has(fnName)) {
        const entry = fnName + ' (' + path.basename(jsPath) + ')';
        if (missingApiHandlers.indexOf(entry) === -1) missingApiHandlers.push(entry);
      }
    }
  }
  if (missingApiHandlers.length > 0) {
    throw new Error('API CONTRACT ERROR: Missing window.' + opts.apiGlobalName + ' exports: ' + missingApiHandlers.join(', '));
  }

  // Gate 3: Golden Rule #7 (no native dialogs) & ADR-0001 (Chakra ES2017 no optional chaining)
  const staticFiles = srcFiles.slice();
  const extraRoots = opts.extraStaticRoots || [];
  for (let i = 0; i < extraRoots.length; i++) {
    const found = collectJsFilesRecursive(extraRoots[i], null);
    for (let j = 0; j < found.length; j++) staticFiles.push(found[j]);
  }
  const nativeDialogRe = new RegExp('\\b(window\\.)?(ale' + 'rt|conf' + 'irm|pro' + 'mpt)\\s*\\(');
  const optChainRe = new RegExp('\\?\\.');
  const staticViolations = [];
  for (let i = 0; i < staticFiles.length; i++) {
    const jsPath = staticFiles[i];
    const lines = fs.readFileSync(jsPath, 'utf8').split(/\r?\n/);
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) continue;
      let codeOnly = line.replace(/('([^'\\]|\\.)*'|"([^"\\]|\\.)*"|`([^`\\]|\\.)*`)/g, "''");
      codeOnly = codeOnly.replace(/\/\/.*$/, '');
      if (nativeDialogRe.test(codeOnly)) {
        staticViolations.push(path.basename(jsPath) + ':' + (li + 1) + ' - Native browser dialog forbidden by Golden Rule #7');
      }
      if (optChainRe.test(codeOnly)) {
        staticViolations.push(path.basename(jsPath) + ':' + (li + 1) + ' - Optional chaining forbidden by ADR-0001 (Chakra ES2017)');
      }
    }
  }
  if (staticViolations.length > 0) {
    throw new Error('STATIC GATE ERROR:\n  - ' + staticViolations.join('\n  - '));
  }

  return {
    htmlIds,
    htmlIdCount: htmlIds.size,
    exportedApiCount: exportedApiKeys.size,
    checkedFiles: staticFiles.length
  };
}

function makeMockCtx() {
  return {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save: function() {},
    restore: function() {},
    translate: function() {},
    scale: function() {},
    rotate: function() {},
    clearRect: function() {},
    fillRect: function() {},
    strokeRect: function() {},
    beginPath: function() {},
    closePath: function() {},
    moveTo: function() {},
    lineTo: function() {},
    quadraticCurveTo: function() {},
    arc: function() {},
    ellipse: function() {},
    fill: function() {},
    stroke: function() {},
    fillText: function() {},
    measureText: function(t) { return { width: String(t || '').length * 6 }; },
    setLineDash: function() {},
    createRadialGradient: function() { return { addColorStop: function() {} }; },
    createLinearGradient: function() { return { addColorStop: function() {} }; }
  };
}

function makeMockElement(id, mode) {
  const hiddenDefault = mode === 'wargame'
    ? (id === 'wgTitleScreenOverlay' || id === 'wgPanelCity' || id === 'wgPanelGuild')
    : (id.indexOf('Modal') !== -1 || id === 'dungeonViewPanel' || id === 'bossHudBar');
  const classes = { hidden: hiddenDefault };
  let width = 200;
  let height = 200;
  if (mode === 'wargame') {
    width = id === 'wgOverworldCanvas' ? 672 : 200;
    height = id === 'wgOverworldCanvas' ? 480 : 200;
  } else {
    width = id === 'dungeonCanvas' ? 672 : (id === 'fullMapCanvas' ? 720 : 232);
    height = id === 'dungeonCanvas' ? 480 : (id === 'fullMapCanvas' ? 520 : 164);
  }
  let initialValue = '';
  if (mode !== 'wargame') {
    if (id === 'charterSizeSelect') initialValue = 'sprawling';
    else if (id === 'charterWidthInput') initialValue = '128';
    else if (id === 'charterHeightInput') initialValue = '96';
    else if (id === 'charterDepthInput') initialValue = '3';
  }

  return {
    id: id,
    tagName: 'DIV',
    width: width,
    height: height,
    value: initialValue,
    textContent: '',
    innerHTML: '',
    className: '',
    style: {},
    dataset: {},
    children: [],
    firstChild: null,
    scrollTop: 0,
    scrollHeight: 0,
    appendChild: function(c) { this.children.push(c); this.firstChild = this.children[0]; return c; },
    removeChild: function() { this.children.shift(); this.firstChild = this.children[0] || null; },
    addEventListener: function() {},
    removeEventListener: function() {},
    getBoundingClientRect: function() { return { left: 0, top: 0, width: this.width, height: this.height }; },
    getContext: function() { return makeMockCtx(); },
    select: function() {},
    focus: function() {},
    click: function() {},
    querySelector: function() { return null; },
    querySelectorAll: function() { return []; },
    classList: {
      add: function(c) { classes[c] = true; },
      remove: function(c) { delete classes[c]; },
      toggle: function(c, force) {
        if (force === undefined) classes[c] = !classes[c];
        else if (force) classes[c] = true;
        else delete classes[c];
      },
      contains: function(c) { return !!classes[c]; }
    }
  };
}

export function installBrowserGlobals(opts) {
  const mode = opts.mode || 'roguelike';
  const knownIds = opts.htmlIds || new Set();
  const missingRuntimeIds = [];
  const elements = Object.create(null);
  const storageMap = Object.create(null);
  const windowListeners = Object.create(null);

  const localStorageMock = {
    getItem: function(k) { return Object.prototype.hasOwnProperty.call(storageMap, k) ? storageMap[k] : null; },
    setItem: function(k, v) { storageMap[k] = String(v); },
    removeItem: function(k) { delete storageMap[k]; },
    clear: function() {
      const ks = Object.keys(storageMap);
      for (let i = 0; i < ks.length; i++) delete storageMap[ks[i]];
    },
    key: function(idx) {
      const ks = Object.keys(storageMap);
      return idx >= 0 && idx < ks.length ? ks[idx] : null;
    },
    get length() { return Object.keys(storageMap).length; }
  };

  const documentMock = {
    readyState: 'complete',
    body: makeMockElement('body', mode),
    addEventListener: function() {},
    removeEventListener: function() {},
    createElement: function(tag) {
      const e = makeMockElement(tag, mode);
      e.tagName = String(tag || 'DIV').toUpperCase();
      return e;
    },
    execCommand: function() {},
    querySelector: function() { return null; },
    querySelectorAll: function() { return []; },
    getElementById: function(id) {
      if (mode === 'wargame' && (id === 'fullMapModal' || id === 'fullMapCanvas')) {
        return null;
      }
      if (!knownIds.has(id) && missingRuntimeIds.indexOf(id) === -1) {
        missingRuntimeIds.push(id);
      }
      if (!elements[id]) elements[id] = makeMockElement(id, mode);
      return elements[id];
    }
  };

  const windowMock = {
    location: { protocol: 'http:', href: mode === 'wargame' ? 'wargame.html' : 'index.html' },
    localStorage: localStorageMock,
    document: documentMock,
    addEventListener: function(type, fn) {
      if (!windowListeners[type]) windowListeners[type] = [];
      windowListeners[type].push(fn);
    },
    removeEventListener: function(type, fn) {
      const list = windowListeners[type];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent: function(evt) {
      const list = windowListeners[evt.type] || [];
      for (let i = 0; i < list.length; i++) list[i](evt);
    },
    requestAnimationFrame: function() { return 1; },
    cancelAnimationFrame: function() {},
    setTimeout: function() { return 1; },
    clearTimeout: function() {}
  };

  globalThis.window = windowMock;
  globalThis.document = documentMock;
  globalThis.localStorage = localStorageMock;
  globalThis.requestAnimationFrame = function() { return 1; };
  globalThis.cancelAnimationFrame = function() {};

  if (typeof globalThis.URL !== 'undefined' && typeof globalThis.URL.createObjectURL !== 'function') {
    globalThis.URL.createObjectURL = function() { return 'blob:mock'; };
  }

  return {
    missingRuntimeIds,
    storageMap,
    document: documentMock,
    window: windowMock
  };
}
