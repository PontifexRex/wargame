// Injectable Host Runtime Seam (AT-F02.2 — Clock, RNG, IDs, Storage)
// Decouples authoritative simulation & persistence from browser globals (Date.now, Math.random, localStorage)
// while preserving exact default browser behavior for local single-player play.

import { createSeededRng, hashSeedString } from '../engine/rng.js';

export function createMemoryStorage(initialEntries) {
  const store = {};
  if (initialEntries && typeof initialEntries === 'object') {
    const ks = Object.keys(initialEntries);
    for (let i = 0; i < ks.length; i++) {
      store[ks[i]] = String(initialEntries[ks[i]]);
    }
  }
  return {
    getItem: function(key) {
      const k = String(key);
      return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null;
    },
    setItem: function(key, value) {
      store[String(key)] = String(value);
    },
    removeItem: function(key) {
      delete store[String(key)];
    },
    clear: function() {
      const ks = Object.keys(store);
      for (let i = 0; i < ks.length; i++) delete store[ks[i]];
    },
    keys: function() {
      return Object.keys(store);
    }
  };
}

export function createBrowserStorageAdapter() {
  if (typeof localStorage === 'undefined') return null;
  return {
    getItem: function(key) {
      return localStorage.getItem(key);
    },
    setItem: function(key, value) {
      localStorage.setItem(key, value);
    },
    removeItem: function(key) {
      localStorage.removeItem(key);
    }
  };
}

function _hrHasId(existingIds, candidate) {
  if (!existingIds) return false;
  if (typeof existingIds.has === 'function') return existingIds.has(candidate);
  if (Array.isArray(existingIds)) return existingIds.indexOf(candidate) !== -1;
  if (typeof existingIds === 'object') return Object.prototype.hasOwnProperty.call(existingIds, candidate);
  return false;
}

export function createHostRuntime(options) {
  const opts = options || {};
  const remoteHost = Boolean(opts.remoteHost);

  const clockNow = (opts.clock && typeof opts.clock.now === 'function')
    ? opts.clock.now
    : function defaultClockNow() { return Date.now(); };

  let rngNext = null;
  if (opts.rng && typeof opts.rng.next === 'function') {
    rngNext = opts.rng.next;
  } else if (opts.seed !== undefined && opts.seed !== null) {
    const numSeed = typeof opts.seed === 'number'
      ? opts.seed
      : hashSeedString(String(opts.seed), 777);
    rngNext = createSeededRng(numSeed);
  } else {
    rngNext = function defaultRngNext() { return Math.random(); };
  }

  const idCounters = {};
  const idNext = (opts.idGen && typeof opts.idGen.nextId === 'function')
    ? opts.idGen.nextId
    : function defaultNextId(prefix, existingIds) {
        const cleanPrefix = (typeof prefix === 'string' && prefix.trim()) ? prefix.trim() : 'id';
        if (typeof idCounters[cleanPrefix] !== 'number') {
          idCounters[cleanPrefix] = 1;
        }
        let candidate = cleanPrefix + '_' + idCounters[cleanPrefix];
        idCounters[cleanPrefix] += 1;
        let guard = 0;
        while (_hrHasId(existingIds, candidate) && guard < 100000) {
          candidate = cleanPrefix + '_' + idCounters[cleanPrefix];
          idCounters[cleanPrefix] += 1;
          guard += 1;
        }
        return candidate;
      };

  let storageAdapter = null;
  if (opts.storage && typeof opts.storage.getItem === 'function' && typeof opts.storage.setItem === 'function') {
    storageAdapter = opts.storage;
  } else if (!remoteHost) {
    storageAdapter = createBrowserStorageAdapter();
  }

  return {
    remoteHost: remoteHost,
    clock: {
      now: clockNow
    },
    rng: {
      next: rngNext
    },
    idGen: {
      nextId: idNext
    },
    storage: storageAdapter
  };
}
