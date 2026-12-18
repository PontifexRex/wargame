// Administration Console HTTP Adapter & Cache Store (ADM-01B)
// Strictly isolated from player client & localStorage. Clears all caches on logout/401/403.
// Zero fallback to player or local authority.

export function resolveAdminApiBaseUrl(searchString) {
  try {
    const raw = typeof searchString === 'string'
      ? searchString
      : (typeof window !== 'undefined' && window.location ? window.location.search : '');
    const params = new URLSearchParams(raw || '');
    const apiParam = (params.get('api') || '').trim();
    if (apiParam) {
      const parsed = new URL(apiParam);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
        return parsed.origin;
      }
    }
  } catch (_e) {}
  return 'http://127.0.0.1:3001';
}

export function generateAdminIdempotencyKey(prefix = 'adm') {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function createAdminClientAdapter(options = {}) {
  const baseUrl = String(options.baseUrl || resolveAdminApiBaseUrl()).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
  const listeners = new Set();

  let cacheEpoch = 1;
  let state = _emptyState();

  function _emptyState() {
    return {
      authenticated: false,
      admin: null,
      credentialPolicies: null,
      environment: 'dev',
      overview: null,
      campaignsPage: { page: 1, pageSize: 20, total: 0, campaigns: [] },
      selectedCampaign: null,
      campaignJobsPage: { page: 1, pageSize: 25, total: 0, jobs: [], summary: null },
      diagnostics: null,
      accountsPage: { page: 1, pageSize: 20, total: 0, accounts: [] },
      selectedAccount: null,
      membershipsPage: { page: 1, pageSize: 50, total: 0, memberships: [], provisioningNote: '' },
      auditPage: { page: 1, pageSize: 30, total: 0, entries: [] },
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
    return Object.assign({}, state);
  }

  function clearCache(keepError = false) {
    cacheEpoch += 1;
    const prevErr = keepError ? state.lastError : null;
    const prevUnreach = keepError ? state.serverUnreachable : false;
    state = _emptyState();
    state.lastError = prevErr;
    state.serverUnreachable = prevUnreach;
    _emit();
  }

  async function _req(method, urlPath, body = undefined, extraHeaders = {}) {
    if (!fetchImpl) throw new Error('Fetch API unavailable.');
    const headers = Object.assign({ Accept: 'application/json' }, extraHeaders);
    const init = { method, credentials: 'include', headers };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
      headers['X-Aethelgard-CSRF'] = '1';
      init.body = JSON.stringify(body !== undefined ? body : {});
    }

    let res;
    try {
      res = await fetchImpl(baseUrl + urlPath, init);
    } catch (_netErr) {
      state.serverUnreachable = true;
      state.lastError = {
        code: 'SERVER_UNREACHABLE',
        httpStatus: 0,
        reason: `Authoritative backend is unreachable at ${baseUrl}.`
      };
      _emit();
      return { ok: false, httpStatus: 0, data: state.lastError };
    }

    state.serverUnreachable = false;
    let parsed = null;
    try {
      const txt = await res.text();
      parsed = txt ? JSON.parse(txt) : null;
    } catch (_e) {
      parsed = { ok: false, code: 'INVALID_RESPONSE', reason: 'Server returned non-JSON response.' };
    }

    if (!res.ok) {
      const errObj = {
        code: (parsed && parsed.code) || ('HTTP_' + res.status),
        httpStatus: res.status,
        reason: (parsed && (parsed.reason || parsed.message)) || (`Request failed with HTTP ${res.status}`)
      };
      state.lastError = errObj;
      if (res.status === 401 || (res.status === 403 && errObj.code === 'ADMIN_FORBIDDEN')) {
        clearCache(true);
      } else {
        _emit();
      }
      return { ok: false, httpStatus: res.status, data: parsed || errObj, error: errObj };
    }

    state.lastError = null;
    return { ok: true, httpStatus: res.status, data: parsed };
  }

  async function checkAdminSession() {
    const res = await _req('GET', '/api/admin/me');
    if (!res.ok) return { ok: false, httpStatus: res.httpStatus, error: state.lastError };
    const prevId = state.admin && state.admin.accountId;
    const nextId = res.data && res.data.admin && res.data.admin.accountId;
    if (prevId && nextId && prevId !== nextId) clearCache(false);
    state.authenticated = true;
    state.admin = res.data.admin;
    state.credentialPolicies = res.data.credentialPolicies || null;
    state.environment = res.data.environment || 'dev';
    _emit();
    return { ok: true, admin: state.admin };
  }

  async function signIn(username, password) {
    clearCache(false);
    const loginRes = await _req('POST', '/api/admin/auth/login', {
      username: String(username || '').trim(),
      password: String(password === undefined || password === null ? '' : password)
    });
    if (!loginRes.ok) return { ok: false, error: state.lastError };
    const adminRes = await checkAdminSession();
    if (!adminRes.ok) {
      const deniedError = state.lastError;
      if (adminRes.httpStatus === 403) {
        await _req('POST', '/api/admin/auth/logout', {});
        clearCache(false);
        state.lastError = deniedError;
        _emit();
      }
      return { ok: false, error: state.lastError };
    }
    return adminRes;
  }

  async function signOut() {
    await _req('POST', '/api/admin/auth/logout', {});
    clearCache(false);
    return { ok: true };
  }

  async function loadOverview() {
    const epoch = cacheEpoch;
    const res = await _req('GET', '/api/admin/overview');
    if (!res.ok || epoch !== cacheEpoch) return res;
    state.overview = res.data;
    _emit();
    return res;
  }

  async function loadAccounts({ search = '', status = '', page = 1, pageSize = 20 } = {}) {
    const epoch = cacheEpoch;
    const qs = new URLSearchParams({ search, status, page: String(page), pageSize: String(pageSize) });
    const res = await _req('GET', `/api/admin/accounts?${qs.toString()}`);
    if (!res.ok || epoch !== cacheEpoch) return res;
    state.accountsPage = res.data;
    _emit();
    return res;
  }

  async function loadAccountDetail(accountId) {
    const epoch = cacheEpoch;
    const res = await _req('GET', `/api/admin/accounts/${encodeURIComponent(accountId)}`);
    if (!res.ok) {
      if (res.httpStatus === 404 && epoch === cacheEpoch) {
        state.selectedAccount = null;
        _emit();
      }
      return res;
    }
    if (epoch !== cacheEpoch) return res;
    state.selectedAccount = res.data.account;
    _emit();
    return res;
  }

  async function createAccount({ email, name, password }) {
    const key = generateAdminIdempotencyKey('create');
    return await _req('POST', '/api/admin/accounts', { email, name, password }, { 'X-Idempotency-Key': key });
  }

  async function updateAccount(accountId, { name, email, expectedVersion }) {
    return await _req('PATCH', `/api/admin/accounts/${encodeURIComponent(accountId)}`, { name, email, expectedVersion });
  }

  async function resetPassword(accountId, { newPassword, reauthPassword }) {
    const key = generateAdminIdempotencyKey('pw');
    const body = { newPassword };
    if (reauthPassword) body.reauthPassword = reauthPassword;
    return await _req('POST', `/api/admin/accounts/${encodeURIComponent(accountId)}/reset-password`, body, { 'X-Idempotency-Key': key });
  }

  async function disableAccount(accountId, reason = '') {
    const key = generateAdminIdempotencyKey('dis');
    return await _req('POST', `/api/admin/accounts/${encodeURIComponent(accountId)}/disable`, { reason }, { 'X-Idempotency-Key': key });
  }

  async function reactivateAccount(accountId) {
    const key = generateAdminIdempotencyKey('reac');
    return await _req('POST', `/api/admin/accounts/${encodeURIComponent(accountId)}/reactivate`, {}, { 'X-Idempotency-Key': key });
  }

  async function revokeSession(accountId, sessionId) {
    return await _req('POST', `/api/admin/accounts/${encodeURIComponent(accountId)}/sessions/${encodeURIComponent(sessionId)}/revoke`, {});
  }

  async function revokeAllSessions(accountId) {
    const key = generateAdminIdempotencyKey('revall');
    return await _req('POST', `/api/admin/accounts/${encodeURIComponent(accountId)}/sessions/revoke-all`, {}, { 'X-Idempotency-Key': key });
  }

  async function deleteAccount(accountId, { confirmEmail, reauthPassword }) {
    const key = generateAdminIdempotencyKey('del');
    const body = { confirmEmail };
    if (reauthPassword) body.reauthPassword = reauthPassword;
    const res = await _req('POST', `/api/admin/accounts/${encodeURIComponent(accountId)}/delete`, body, { 'X-Idempotency-Key': key });
    if (res.ok && state.selectedAccount && state.selectedAccount.id === accountId) {
      state.selectedAccount = null;
      _emit();
    }
    return res;
  }

  async function loadMemberships({ campaignId = '', page = 1, pageSize = 50 } = {}) {
    const epoch = cacheEpoch;
    const qs = new URLSearchParams({ campaignId, page: String(page), pageSize: String(pageSize) });
    const res = await _req('GET', `/api/admin/memberships?${qs.toString()}`);
    if (!res.ok || epoch !== cacheEpoch) return res;
    state.membershipsPage = res.data;
    _emit();
    return res;
  }

  async function setMembershipStatus(campaignId, playerId, action) {
    const key = generateAdminIdempotencyKey('mem');
    const verb = action === 'revoke' ? 'revoke' : 'reactivate';
    return await _req(
      'POST',
      `/api/admin/memberships/${encodeURIComponent(campaignId)}/${encodeURIComponent(playerId)}/${verb}`,
      {},
      { 'X-Idempotency-Key': key }
    );
  }

  async function loadAudit({ operation = '', targetType = '', outcome = '', page = 1, pageSize = 30 } = {}) {
    const epoch = cacheEpoch;
    const qs = new URLSearchParams({ operation, targetType, outcome, page: String(page), pageSize: String(pageSize) });
    const res = await _req('GET', `/api/admin/audit?${qs.toString()}`);
    if (!res.ok || epoch !== cacheEpoch) return res;
    state.auditPage = res.data;
    _emit();
    return res;
  }

  async function loadCampaigns({ search = '', status = '', page = 1, pageSize = 20 } = {}) {
    const epoch = cacheEpoch;
    const qs = new URLSearchParams({ search, status, page: String(page), pageSize: String(pageSize) });
    const res = await _req('GET', `/api/admin/campaigns?${qs.toString()}`);
    if (!res.ok || epoch !== cacheEpoch) return res;
    state.campaignsPage = res.data;
    _emit();
    return res;
  }

  let campaignDetailSeq = 0;
  let campaignJobsSeq = 0;

  async function loadCampaignDetail(campaignId) {
    const epoch = cacheEpoch;
    const seq = ++campaignDetailSeq;
    const res = await _req('GET', `/api/admin/campaigns/${encodeURIComponent(campaignId)}`);
    if (!res.ok || epoch !== cacheEpoch || seq !== campaignDetailSeq) return res;
    state.selectedCampaign = res.data.campaign;
    _emit();
    return res;
  }

  async function pauseCampaign(campaignId, { expectedVersion, reason = '', reauthPassword = '' } = {}) {
    const key = generateAdminIdempotencyKey('pause');
    const body = { expectedVersion, reason };
    if (reauthPassword) body.reauthPassword = reauthPassword;
    return await _req('POST', `/api/admin/campaigns/${encodeURIComponent(campaignId)}/pause`, body, { 'X-Idempotency-Key': key });
  }

  async function resumeCampaign(campaignId, { expectedVersion, reason = '', reauthPassword = '' } = {}) {
    const key = generateAdminIdempotencyKey('resume');
    const body = { expectedVersion, reason };
    if (reauthPassword) body.reauthPassword = reauthPassword;
    return await _req('POST', `/api/admin/campaigns/${encodeURIComponent(campaignId)}/resume`, body, { 'X-Idempotency-Key': key });
  }

  async function loadCampaignJobs(campaignId, { status = '', page = 1, pageSize = 25 } = {}) {
    const epoch = cacheEpoch;
    const seq = ++campaignJobsSeq;
    const qs = new URLSearchParams({ status, page: String(page), pageSize: String(pageSize) });
    const res = await _req('GET', `/api/admin/campaigns/${encodeURIComponent(campaignId)}/jobs?${qs.toString()}`);
    if (!res.ok || epoch !== cacheEpoch || seq !== campaignJobsSeq) return res;
    state.campaignJobsPage = res.data;
    _emit();
    return res;
  }

  async function loadDiagnostics() {
    const epoch = cacheEpoch;
    const res = await _req('GET', '/api/admin/diagnostics');
    if (!res.ok || epoch !== cacheEpoch) return res;
    state.diagnostics = res.data;
    _emit();
    return res;
  }

  async function grantPlayerAccelerators(campaignId, playerId, { mode = 'starting_package', category = '', durationSec = 0, quantity = 0, reason = '', reauthPassword = '' } = {}) {
    const key = generateAdminIdempotencyKey('accgrant');
    const body = { mode, reason };
    if (mode === 'item') {
      body.category = category;
      body.durationSec = Number(durationSec);
      body.quantity = Number(quantity);
    }
    if (reauthPassword) body.reauthPassword = reauthPassword;
    return await _req(
      'POST',
      `/api/admin/campaigns/${encodeURIComponent(campaignId)}/players/${encodeURIComponent(playerId)}/accelerators/grant`,
      body,
      { 'X-Idempotency-Key': key }
    );
  }

  return {
    baseUrl,
    subscribe,
    getSnapshot,
    clearCache,
    checkAdminSession,
    signIn,
    signOut,
    loadOverview,
    loadCampaigns,
    loadCampaignDetail,
    pauseCampaign,
    resumeCampaign,
    loadCampaignJobs,
    loadDiagnostics,
    loadAccounts,
    loadAccountDetail,
    createAccount,
    updateAccount,
    resetPassword,
    disableAccount,
    reactivateAccount,
    revokeSession,
    revokeAllSessions,
    deleteAccount,
    loadMemberships,
    setMembershipStatus,
    grantPlayerAccelerators,
    loadAudit
  };
}
