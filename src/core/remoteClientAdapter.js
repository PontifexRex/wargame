// Authoritative Remote Backend Client Adapter & Projection Store (MCF-03 / AT-F04.1)
// Reusable HTTP adapter with cookie credentials, CSRF header, client idempotency keys,
// monotonic projection versioning, cache reset on logout/account switch, and ZERO silent local fallback.

export function generateClientIdempotencyKey(prefix = 'cmd') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function detectRemoteAuthorityMode(searchString) {
  try {
    const hasExplicitSearch = typeof searchString === 'string';
    const raw = hasExplicitSearch
      ? searchString
      : (typeof window !== 'undefined' && window.location ? window.location.search : '');
    const params = new URLSearchParams(raw || '');
    const mode = (params.get('authority') || '').trim().toLowerCase();
    const apiParam = (params.get('api') || '').trim();
    const isHttpBrowser = hasExplicitSearch || Boolean(
      typeof window !== 'undefined' &&
      window.location &&
      (window.location.protocol === 'http:' || window.location.protocol === 'https:') &&
      window.location.hostname
    );
    // AT-F04.2D.2: Over HTTP(S) in a browser, authoritative server mode is the default entry
    // unless ?authority=local is explicitly passed. In headless CLI/Chakra/file:// harnesses,
    // stay local unless ?authority=remote is explicitly passed.
    const explicitLocal = mode === 'local';
    const enabled = mode === 'remote' ? true : (explicitLocal ? false : isHttpBrowser);
    let apiBaseUrl = 'http://127.0.0.1:3001';
    if (apiParam) {
      const parsed = new URL(apiParam);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
        apiBaseUrl = parsed.origin;
      }
    }
    return { enabled, explicitLocal, mode: enabled ? 'remote' : 'local', apiBaseUrl };
  } catch (_err) {
    return { enabled: false, explicitLocal: false, mode: 'local', apiBaseUrl: 'http://127.0.0.1:3001' };
  }
}

export function createRemoteClientAdapter(options = {}) {
  const baseUrl = String(options.baseUrl || options.apiBaseUrl || 'http://127.0.0.1:3001').replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const listeners = new Set();

  let store = _createEmptyProjectionStore();
  let cacheEpoch = 1;
  let cityViewSeq = 0;
  let activeAbortController = typeof AbortController === 'function' ? new AbortController() : null;

  function _abortPendingRequests() {
    if (activeAbortController) {
      try { activeAbortController.abort(); } catch (_e) {}
    }
    activeAbortController = typeof AbortController === 'function' ? new AbortController() : null;
  }

  function _nowPerfMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  function _createEmptyProjectionStore() {
    return {
      authenticated: false,
      user: null,
      campaigns: [],
      activeCampaignId: null,
      activePlayerId: null,
      activeCityId: null,
      citiesSummary: [],
      cityViewById: {},
      playerBuildQueue: [],
      accelerators: [],
      progression: null,
      academyRpPerHour: 0,
      researchCatalog: [],
      practiceSessions: [],
      overworld: null,
      realmStockpile: null,
      tasks: {},
      playerStats: {},
      heroes: [],
      parties: [],
      roster: { maxHeroes: 3, overallLeaderHeroId: null },
      playerVersion: 0,
      lastEventSeq: 0,
      simTimeMs: 0,
      simTimeAnchoredPerfMs: 0,
      clockSpeedMultiplier: 1,
      targetSimTimeMs: 0,
      catchUpPending: false,
      clockPaused: false,
      events: [],
      lastError: null,
      serverUnreachable: false
    };
  }

  function _emit() {
    const snap = getSnapshot();
    for (const fn of listeners) {
      try { fn(snap); } catch (_e) {}
    }
  }

  function subscribe(fn) {
    if (typeof fn === 'function') listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function getSnapshot() {
    return {
      authenticated: store.authenticated,
      user: store.user ? Object.assign({}, store.user) : null,
      campaigns: store.campaigns.slice(),
      activeCampaignId: store.activeCampaignId,
      activePlayerId: store.activePlayerId,
      activeCityId: store.activeCityId,
      citiesSummary: store.citiesSummary.slice(),
      cityViewById: Object.assign({}, store.cityViewById),
      playerBuildQueue: store.playerBuildQueue.slice(),
      accelerators: store.accelerators.slice(),
      progression: store.progression ? JSON.parse(JSON.stringify(store.progression)) : null,
      academyRpPerHour: store.academyRpPerHour,
      researchCatalog: store.researchCatalog.slice(),
      practiceSessions: Array.isArray(store.practiceSessions) ? JSON.parse(JSON.stringify(store.practiceSessions)) : [],
      overworld: store.overworld ? JSON.parse(JSON.stringify(store.overworld)) : null,
      realmStockpile: store.realmStockpile ? Object.assign({}, store.realmStockpile) : null,
      tasks: store.tasks ? JSON.parse(JSON.stringify(store.tasks)) : {},
      playerStats: store.playerStats ? Object.assign({}, store.playerStats) : {},
      heroes: Array.isArray(store.heroes) ? JSON.parse(JSON.stringify(store.heroes)) : [],
      parties: Array.isArray(store.parties) ? JSON.parse(JSON.stringify(store.parties)) : [],
      roster: store.roster ? Object.assign({}, store.roster) : { maxHeroes: 3, overallLeaderHeroId: null },
      playerVersion: store.playerVersion,
      lastEventSeq: store.lastEventSeq,
      simTimeMs: store.simTimeMs,
      simTimeAnchoredPerfMs: store.simTimeAnchoredPerfMs,
      clockSpeedMultiplier: store.clockSpeedMultiplier,
      targetSimTimeMs: store.targetSimTimeMs,
      catchUpPending: store.catchUpPending,
      clockPaused: store.clockPaused,
      events: store.events.slice(),
      lastError: store.lastError ? Object.assign({}, store.lastError) : null,
      serverUnreachable: store.serverUnreachable
    };
  }

  function resetCache(keepError = false) {
    cacheEpoch += 1;
    _abortPendingRequests();
    const prevErr = keepError ? store.lastError : null;
    const prevUnreach = keepError ? store.serverUnreachable : false;
    store = _createEmptyProjectionStore();
    store.lastError = prevErr;
    store.serverUnreachable = prevUnreach;
    _emit();
  }

  async function _request(method, path, body, opts) {
    if (!fetchImpl) {
      throw new Error('Fetch API is unavailable in this environment.');
    }
    const url = baseUrl + path;
    const headers = {
      'Accept': 'application/json'
    };
    // Stale-tab optimistic guard: attach expected account/player headers on campaign-scoped routes
    if (path && path.indexOf('/api/campaigns/') === 0) {
      if (store.user && store.user.id) {
        headers['X-Aethelgard-Expected-Account'] = String(store.user.id);
      }
      if (store.activePlayerId) {
        headers['X-Aethelgard-Expected-Player'] = String(store.activePlayerId);
      }
    }
    const init = {
      method,
      credentials: 'include',
      headers
    };
    if (activeAbortController && (!opts || opts.abortable !== false) && path && path.indexOf('/api/campaigns/') === 0) {
      init.signal = activeAbortController.signal;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
      headers['X-Aethelgard-CSRF'] = '1';
      init.body = JSON.stringify(body !== undefined ? body : {});
    }

    let res;
    try {
      res = await fetchImpl(url, init);
    } catch (networkErr) {
      if (networkErr && networkErr.name === 'AbortError') {
        return { ok: false, httpStatus: 0, aborted: true, data: { ok: false, code: 'REQUEST_ABORTED', reason: 'Stale request aborted on session/campaign switch.' } };
      }
      const errObj = {
        code: 'SERVER_UNREACHABLE',
        httpStatus: 0,
        reason: 'Authoritative backend is unreachable at ' + baseUrl + '. Local fallback is disabled in remote mode.'
      };
      store.serverUnreachable = true;
      store.lastError = errObj;
      _emit();
      return { ok: false, httpStatus: 0, data: errObj, networkError: networkErr };
    }

    store.serverUnreachable = false;
    let parsed = null;
    try {
      const text = await res.text();
      parsed = text ? JSON.parse(text) : null;
    } catch (_parseErr) {
      parsed = { ok: false, code: 'INVALID_RESPONSE', reason: 'Server returned non-JSON response.' };
    }

    if (!res.ok) {
      const errObj = {
        code: (parsed && parsed.code) || ('HTTP_' + res.status),
        httpStatus: res.status,
        reason: (parsed && (parsed.reason || parsed.message)) || ('Request failed with HTTP ' + res.status)
      };
      if (res.status === 401 || (res.status === 409 && errObj.code === 'ACCOUNT_SESSION_MISMATCH')) {
        store.lastError = errObj;
        resetCache(true);
        return { ok: false, httpStatus: res.status, data: parsed || errObj };
      }
      store.lastError = errObj;
      _emit();
      return { ok: false, httpStatus: res.status, data: parsed || errObj };
    }

    store.lastError = null;
    return { ok: true, httpStatus: res.status, data: parsed };
  }

  async function signIn(email, password) {
    resetCache(false);
    const res = await _request('POST', '/api/auth/sign-in/email', {
      email: String(email || '').trim(),
      password: String(password || '')
    });
    if (!res.ok) {
      return { ok: false, error: store.lastError };
    }
    return await refreshSessionAndCampaigns();
  }

  async function signOut() {
    await _request('POST', '/api/auth/sign-out', {});
    resetCache(false);
    return { ok: true };
  }

  async function refreshSessionAndCampaigns() {
    const res = await _request('GET', '/api/me/campaigns');
    if (!res.ok) {
      if (res.httpStatus === 401) {
        resetCache(false);
      }
      return { ok: false, httpStatus: res.httpStatus, error: store.lastError };
    }
    const d = res.data || {};
    const prevUserId = store.user && store.user.id;
    const nextUserId = d.user && d.user.id;
    if (prevUserId && nextUserId && prevUserId !== nextUserId) {
      resetCache(false);
    }
    store.authenticated = true;
    store.user = d.user || null;
    store.campaigns = Array.isArray(d.campaigns) ? d.campaigns : [];
    if (!store.activeCampaignId && store.campaigns.length > 0) {
      store.activeCampaignId = store.campaigns[0].campaignId;
      store.activePlayerId = store.campaigns[0].playerId;
    }
    _emit();
    return { ok: true, user: store.user, campaigns: store.campaigns };
  }

  function selectCampaign(campaignId) {
    if (store.activeCampaignId !== campaignId) {
      cacheEpoch += 1;
      _abortPendingRequests();
      const match = store.campaigns.find((c) => c.campaignId === campaignId) || null;
      store.activeCampaignId = campaignId;
      store.activePlayerId = match ? match.playerId : null;
      store.activeCityId = null;
      store.citiesSummary = [];
      store.cityViewById = {};
      store.playerBuildQueue = [];
      store.accelerators = [];
      store.progression = null;
      store.academyRpPerHour = 0;
      store.researchCatalog = [];
      store.overworld = null;
      store.realmStockpile = null;
      store.heroes = [];
      store.parties = [];
      store.roster = { maxHeroes: 3, overallLeaderHeroId: null };
      store.tasks = {};
      store.playerStats = {};
      store.playerVersion = 0;
      store.lastEventSeq = 0;
      store.simTimeMs = 0;
      store.simTimeAnchoredPerfMs = 0;
      store.clockSpeedMultiplier = 1;
      store.clockPaused = false;
      store.targetSimTimeMs = 0;
      store.catchUpPending = false;
      store.events = [];
      _emit();
    }
  }

  function _applyVersionedProjection(payload, { force = false } = {}) {
    if (!payload || typeof payload !== 'object') return false;
    const incomingVersion = Number(payload.playerVersion || 0);
    if (!force && incomingVersion > 0 && store.playerVersion > 0 && incomingVersion < store.playerVersion) {
      // Stale out-of-order response ignored to preserve monotonic UI state
      return false;
    }
    if (incomingVersion > 0) {
      store.playerVersion = incomingVersion;
    }
    const prevPaused = store.clockPaused;
    const prevSpeed = store.clockSpeedMultiplier;
    if (typeof payload.clockPaused === 'boolean') store.clockPaused = payload.clockPaused;
    if (typeof payload.clockSpeedMultiplier === 'number' && isFinite(payload.clockSpeedMultiplier) && payload.clockSpeedMultiplier > 0) {
      store.clockSpeedMultiplier = payload.clockSpeedMultiplier;
    }
    const clockModeChanged = (store.clockPaused !== prevPaused) || (store.clockSpeedMultiplier !== prevSpeed);
    if (typeof payload.simTimeMs === 'number') {
      if (force || payload.simTimeMs > store.simTimeMs || store.simTimeAnchoredPerfMs === 0 || clockModeChanged) {
        if (force || payload.simTimeMs >= store.simTimeMs) {
          store.simTimeMs = payload.simTimeMs;
        }
        store.simTimeAnchoredPerfMs = _nowPerfMs();
      }
    }
    if (typeof payload.targetSimTimeMs === 'number') store.targetSimTimeMs = payload.targetSimTimeMs;
    if (typeof payload.catchUpPending === 'boolean') store.catchUpPending = payload.catchUpPending;
    if (typeof payload.lastEventSeq === 'number' && payload.lastEventSeq > store.lastEventSeq) {
      store.lastEventSeq = payload.lastEventSeq;
    }
    if (Array.isArray(payload.playerBuildQueue)) {
      store.playerBuildQueue = payload.playerBuildQueue;
    }
    if (Array.isArray(payload.accelerators)) {
      store.accelerators = payload.accelerators;
    }
    if (payload.progression !== undefined) {
      store.progression = payload.progression;
    }
    if (payload.progressionProjection !== undefined) {
      store.progression = payload.progressionProjection;
    }
    if (typeof payload.academyRpPerHour === 'number') {
      store.academyRpPerHour = payload.academyRpPerHour;
    }
    if (Array.isArray(payload.researchCatalog)) {
      store.researchCatalog = payload.researchCatalog;
    }
    if (Array.isArray(payload.cities)) {
      store.citiesSummary = payload.cities;
      if (!store.activeCityId && payload.cities.length > 0) {
        store.activeCityId = payload.cities[0].id;
      }
    }
    if (payload.city && payload.city.id) {
      store.cityViewById[payload.city.id] = payload.city;
    }
    if (payload.overworld) {
      store.overworld = payload.overworld;
    }
    if (payload.realmStockpile) {
      store.realmStockpile = payload.realmStockpile;
    }
    if (payload.tasks && typeof payload.tasks === 'object') {
      store.tasks = payload.tasks;
    }
    if (payload.playerStats && typeof payload.playerStats === 'object') {
      store.playerStats = payload.playerStats;
    }
    if (Array.isArray(payload.heroes)) {
      store.heroes = payload.heroes;
    }
    if (Array.isArray(payload.parties)) {
      store.parties = payload.parties;
    }
    if (payload.roster && typeof payload.roster === 'object') {
      store.roster = payload.roster;
    }
    if (payload.heroesProjection && typeof payload.heroesProjection === 'object') {
      if (Array.isArray(payload.heroesProjection.heroes)) store.heroes = payload.heroesProjection.heroes;
      if (Array.isArray(payload.heroesProjection.parties)) store.parties = payload.heroesProjection.parties;
      if (payload.heroesProjection.roster && typeof payload.heroesProjection.roster === 'object') {
        store.roster = payload.heroesProjection.roster;
      }
    }
    return true;
  }

  async function _requestWithCatchupRetry(method, path) {
    for (let i = 0; i < 10; i++) {
      const res = await _request(method, path);
      if (!res.ok && res.httpStatus === 409 && res.data && res.data.code === 'CATCHUP_IN_PROGRESS') {
        store.catchUpPending = true;
        _emit();
        continue;
      }
      store.catchUpPending = false;
      return res;
    }
    return await _request(method, path);
  }

  async function loadCities(campaignId) {
    const cid = campaignId || store.activeCampaignId;
    if (!cid) return { ok: false, error: { code: 'NO_CAMPAIGN', reason: 'No campaign selected.' } };
    const reqEpoch = cacheEpoch;
    const res = await _requestWithCatchupRetry('GET', `/api/campaigns/${encodeURIComponent(cid)}/cities`);
    if (!res.ok) return { ok: false, httpStatus: res.httpStatus, error: store.lastError };
    if (reqEpoch !== cacheEpoch || !store.authenticated || store.activeCampaignId !== cid) {
      return { ok: true, staleIgnored: true, data: res.data };
    }
    _applyVersionedProjection(res.data);
    _emit();
    return { ok: true, data: res.data };
  }

  async function loadCityView(campaignId, cityId) {
    const cid = campaignId || store.activeCampaignId;
    const cty = cityId || store.activeCityId;
    if (!cid || !cty) return { ok: false, error: { code: 'NO_CITY', reason: 'Campaign and city required.' } };
    const reqEpoch = cacheEpoch;
    const reqSeq = ++cityViewSeq;
    const res = await _requestWithCatchupRetry('GET', `/api/campaigns/${encodeURIComponent(cid)}/cities/${encodeURIComponent(cty)}`);
    if (!res.ok) return { ok: false, httpStatus: res.httpStatus, error: store.lastError };
    if (reqEpoch !== cacheEpoch || reqSeq !== cityViewSeq || !store.authenticated || store.activeCampaignId !== cid) {
      return { ok: true, staleIgnored: true, data: res.data };
    }
    store.activeCityId = cty;
    _applyVersionedProjection(res.data);
    _emit();
    return { ok: true, data: res.data };
  }

  async function dispatchCommand(campaignId, { type, scope, payload, idempotencyKey }) {
    const cid = campaignId || store.activeCampaignId;
    if (!cid) return { ok: false, error: { code: 'NO_CAMPAIGN', reason: 'No campaign selected.' } };
    const reqEpoch = cacheEpoch;
    const key = idempotencyKey || generateClientIdempotencyKey('ui');
    const body = {
      idempotencyKey: key,
      type,
      scope: scope || {},
      payload: payload || {}
    };
    const res = await _request('POST', `/api/campaigns/${encodeURIComponent(cid)}/commands`, body);
    if (!res.ok) {
      const staleSess = (res.data && res.data.data && res.data.data.session) || null;
      if (staleSess && staleSess.sessionId) {
        const idx = store.practiceSessions.findIndex(function(s) { return s && s.sessionId === staleSess.sessionId; });
        if (staleSess.status === 'active') {
          if (idx >= 0) store.practiceSessions[idx] = JSON.parse(JSON.stringify(staleSess));
          else store.practiceSessions.push(JSON.parse(JSON.stringify(staleSess)));
        } else if (idx >= 0) {
          store.practiceSessions.splice(idx, 1);
        }
        _emit();
      }
      const errObj = store.lastError || { code: 'REQUEST_FAILED', reason: 'Request failed.' };
      return {
        ok: false,
        httpStatus: res.httpStatus,
        code: errObj.code || 'REQUEST_FAILED',
        reason: errObj.reason || 'Request failed.',
        error: errObj,
        data: (res.data && res.data.data !== undefined) ? res.data.data : res.data
      };
    }
    if (reqEpoch !== cacheEpoch || !store.authenticated || store.activeCampaignId !== cid) {
      return { ok: true, staleIgnored: true, data: res.data };
    }
    const d = res.data || {};
    if (d.projection) {
      _applyVersionedProjection({
        playerVersion: d.playerVersion,
        simTimeMs: d.simTimeMs,
        cities: d.projection.cities,
        city: d.projection.city,
        playerBuildQueue: d.projection.playerBuildQueue,
        accelerators: d.projection.accelerators,
        heroesProjection: d.heroesProjection || undefined,
        tasks: d.tasks || undefined,
        playerStats: d.playerStats || undefined,
        realmStockpile: d.realmStockpile || undefined,
        overworld: d.overworldProjection || undefined
      });
    } else if (d.overworldProjection || d.heroesProjection || d.cityProjection || d.ownedCitiesProjection || d.tasks || typeof d.simTimeMs === 'number' || typeof d.lastEventSeq === 'number') {
      _applyVersionedProjection({
        playerVersion: d.playerVersion,
        simTimeMs: d.simTimeMs,
        clockPaused: d.clockPaused,
        clockSpeedMultiplier: d.clockSpeedMultiplier,
        lastEventSeq: d.lastEventSeq,
        cities: (d.ownedCitiesProjection && Array.isArray(d.ownedCitiesProjection.ownedCities)) ? d.ownedCitiesProjection.ownedCities : undefined,
        city: (d.cityProjection && d.cityProjection.city) ? d.cityProjection.city : undefined,
        heroesProjection: d.heroesProjection || undefined,
        tasks: d.tasks || undefined,
        playerStats: d.playerStats || undefined,
        realmStockpile: d.realmStockpile || undefined,
        overworld: d.overworldProjection || undefined
      });
    }
    _emit();
    return { ok: true, data: d };
  }

  async function loadOverworld(campaignId) {
    const cid = campaignId || store.activeCampaignId;
    if (!cid) return { ok: false, error: { code: 'NO_CAMPAIGN', reason: 'No campaign selected.' } };
    const reqEpoch = cacheEpoch;
    const res = await _requestWithCatchupRetry('GET', `/api/campaigns/${encodeURIComponent(cid)}/overworld`);
    if (!res.ok) return { ok: false, httpStatus: res.httpStatus, error: store.lastError };
    if (reqEpoch !== cacheEpoch || !store.authenticated || store.activeCampaignId !== cid) {
      return { ok: true, staleIgnored: true, data: res.data };
    }
    _applyVersionedProjection(res.data || {});
    _emit();
    return { ok: true, data: res.data };
  }

  async function pollEvents(campaignId, optionsPoll = {}) {
    const cid = campaignId || store.activeCampaignId;
    if (!cid) return { ok: false, events: [] };
    const reqEpoch = cacheEpoch;
    const since = typeof optionsPoll.since === 'number' ? optionsPoll.since : store.lastEventSeq;
    const limit = typeof optionsPoll.limit === 'number' ? optionsPoll.limit : 50;
    const res = await _request(
      'GET',
      `/api/campaigns/${encodeURIComponent(cid)}/events?since=${encodeURIComponent(since)}&limit=${encodeURIComponent(limit)}`
    );
    if (!res.ok) return { ok: false, httpStatus: res.httpStatus, error: store.lastError, events: [] };
    if (reqEpoch !== cacheEpoch || !store.authenticated || store.activeCampaignId !== cid) {
      return { ok: true, staleIgnored: true, events: [], nextCursor: store.lastEventSeq, hasMore: false };
    }
    const d = res.data || {};
    const newEvents = Array.isArray(d.events) ? d.events : [];
    if (newEvents.length > 0) {
      store.events = store.events.concat(newEvents).slice(-100);
      if (typeof d.nextCursor === 'number' && d.nextCursor > store.lastEventSeq) {
        store.lastEventSeq = d.nextCursor;
      }
      _emit();
    }
    return { ok: true, events: newEvents, nextCursor: d.nextCursor, hasMore: Boolean(d.hasMore) };
  }

  async function loadInventory(campaignId) {
    const cid = campaignId || store.activeCampaignId;
    if (!cid) return { ok: false, error: { code: 'NO_CAMPAIGN', reason: 'No campaign selected.' } };
    const reqEpoch = cacheEpoch;
    const res = await _requestWithCatchupRetry('GET', `/api/campaigns/${encodeURIComponent(cid)}/inventory`);
    if (!res.ok) return { ok: false, httpStatus: res.httpStatus, error: store.lastError };
    if (reqEpoch !== cacheEpoch || !store.authenticated || store.activeCampaignId !== cid) {
      return { ok: true, staleIgnored: true, data: res.data };
    }
    _applyVersionedProjection(res.data);
    _emit();
    return { ok: true, data: res.data };
  }

  async function loadProgression(campaignId) {
    const cid = campaignId || store.activeCampaignId;
    if (!cid) return { ok: false, error: { code: 'NO_CAMPAIGN', reason: 'No campaign selected.' } };
    const reqEpoch = cacheEpoch;
    const res = await _requestWithCatchupRetry('GET', `/api/campaigns/${encodeURIComponent(cid)}/progression`);
    if (!res.ok) return { ok: false, httpStatus: res.httpStatus, error: store.lastError };
    if (reqEpoch !== cacheEpoch || !store.authenticated || store.activeCampaignId !== cid) {
      return { ok: true, staleIgnored: true, data: res.data };
    }
    _applyVersionedProjection(res.data);
    _emit();
    return { ok: true, data: res.data };
  }

  async function loadPracticeSessions(campaignId) {
    const cid = campaignId || store.activeCampaignId;
    if (!cid) return { ok: false, error: { code: 'NO_CAMPAIGN', reason: 'No campaign selected.' } };
    const reqEpoch = cacheEpoch;
    const res = await _request('GET', `/api/campaigns/${encodeURIComponent(cid)}/practice/sessions`);
    if (!res.ok) return { ok: false, httpStatus: res.httpStatus, error: store.lastError };
    if (reqEpoch !== cacheEpoch || !store.authenticated || store.activeCampaignId !== cid) {
      return { ok: true, staleIgnored: true, data: res.data };
    }
    store.practiceSessions = Array.isArray(res.data && res.data.sessions) ? JSON.parse(JSON.stringify(res.data.sessions)) : [];
    _emit();
    return { ok: true, data: res.data };
  }

  async function dispatchPracticeAction(campaignId, sessionId, actionReq) {
    const cid = campaignId || store.activeCampaignId;
    if (!cid) return { ok: false, error: { code: 'NO_CAMPAIGN', reason: 'No campaign selected.' } };
    if (!sessionId) return { ok: false, error: { code: 'INVALID_SCOPE', reason: 'sessionId is required.' } };
    const req = actionReq || {};
    const idemKey = req.idempotencyKey || ('pact_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10));
    const body = {
      type: req.type,
      idempotencyKey: idemKey,
      expectedVersion: req.expectedVersion !== undefined ? req.expectedVersion : null,
      payload: req.payload || {}
    };
    const res = await _request('POST', `/api/campaigns/${encodeURIComponent(cid)}/practice/sessions/${encodeURIComponent(sessionId)}/actions`, body);
    const updatedSess = (res.data && res.data.session) || (res.data && res.data.data && res.data.data.session) || null;
    if (updatedSess && updatedSess.sessionId) {
      const idx = store.practiceSessions.findIndex(function(s) { return s && s.sessionId === updatedSess.sessionId; });
      if (updatedSess.status === 'active') {
        if (idx >= 0) store.practiceSessions[idx] = JSON.parse(JSON.stringify(updatedSess));
        else store.practiceSessions.push(JSON.parse(JSON.stringify(updatedSess)));
      } else if (idx >= 0) {
        store.practiceSessions.splice(idx, 1);
      }
      _emit();
    }
    if (!res.ok) {
      return {
        ok: false,
        httpStatus: res.httpStatus,
        code: (res.data && res.data.code) || (store.lastError && store.lastError.code) || 'PRACTICE_ACTION_FAILED',
        reason: (res.data && res.data.reason) || (store.lastError && store.lastError.reason) || 'Practice action failed.',
        data: (res.data && res.data.data) || null
      };
    }
    return { ok: true, httpStatus: res.httpStatus, data: res.data };
  }

  function clearActiveCampaign() {
    cacheEpoch += 1;
    _abortPendingRequests();
    store.activeCampaignId = null;
    store.activePlayerId = null;
    store.activeCityId = null;
    store.citiesSummary = [];
    store.cityViewById = {};
    store.playerBuildQueue = [];
    store.accelerators = [];
    store.progression = null;
    store.academyRpPerHour = 0;
    store.researchCatalog = [];
    store.practiceSessions = [];
    store.overworld = null;
    store.realmStockpile = null;
    store.heroes = [];
    store.parties = [];
    store.roster = { maxHeroes: 3, overallLeaderHeroId: null };
    store.tasks = {};
    store.playerStats = {};
    store.playerVersion = 0;
    store.lastEventSeq = 0;
    store.simTimeMs = 0;
    store.simTimeAnchoredPerfMs = 0;
    store.clockSpeedMultiplier = 1;
    store.clockPaused = false;
    store.targetSimTimeMs = 0;
    store.catchUpPending = false;
    store.events = [];
    _emit();
  }

  return {
    baseUrl,
    getApiBaseUrl: function() { return baseUrl; },
    subscribe,
    getSnapshot,
    resetCache,
    clearActiveCampaign,
    signIn,
    signOut,
    refreshSessionAndCampaigns,
    selectCampaign,
    setActiveCampaign: selectCampaign,
    loadCities,
    loadCityView,
    loadInventory,
    loadProgression,
    loadPracticeSessions,
    dispatchPracticeAction,
    loadOverworld,
    dispatchCommand,
    pollEvents
  };
}
