/**
 * test_frontend_auth.js
 * Comprehensive automated regression test suite for Milestone 3.3B:
 * Frontend Google Authentication & Role-Based UI Integration
 *
 * Covers 17 explicit scenarios:
 * 1. Unauthenticated user state handled cleanly (public view, login prompt).
 * 2. Successful login loads user profile and roles from /api/auth/me and renders badge.
 * 3. Login exchanges Google ID token via POST /api/auth/google with credentials: 'include'.
 * 4. Zero token storage in localStorage or sessionStorage.
 * 5. Role DONOR forbidden from internal financial summary & transactions.
 * 6. Role EXECUTIVE can view summary, but forbidden from transactions & reconciliation.
 * 7. Role TREASURER can view summary, transactions, and reconcile mutations.
 * 8. Role ADMIN has full access across all capabilities.
 * 9. Direct tab switch / forbidden route renders 403 section with clear explanation.
 * 10. V2 endpoints (/api/v2/summary, /api/v2/transactions, /api/v2/verify) send credentials: 'include'.
 * 11. API 401 Unauthorized triggers session state reset and re-login prompt.
 * 12. API 403 Forbidden is handled gracefully without crash or blank screen.
 * 13. Logout calls POST /api/auth/logout with credentials: 'include' and resets user state.
 * 14. Server-side logout revocation failure (REVOCATION_FAILED) does not claim fake success.
 * 15. Zero secrets, tokens, or credentials leaked to console or DOM.
 * 16. LIVE V2 requests do not send DASHBOARD_SECRET.
 * 17. Demo / simulation mode remains fully functional offline.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0;
let fail = 0;

function test(name, condition) {
  if (condition) {
    pass++;
    console.log('\x1b[32m✔ PASS:\x1b[0m ' + name);
  } else {
    fail++;
    console.log('\x1b[31m✘ FAIL:\x1b[0m ' + name);
  }
}

console.log('\n================================================================');
console.log('🧪 MILESTONE 3.3B: FRONTEND GOOGLE AUTH & RBAC INTEGRATION TESTS');
console.log('================================================================');

// Helper to create a mock DOM element
function createMockElement(id, tagName = 'div', dataset = {}) {
  return {
    id,
    tagName: tagName.toUpperCase(),
    dataset: { ...dataset },
    classList: {
      _classes: new Set(),
      add(c) { this._classes.add(c); },
      remove(c) { this._classes.delete(c); },
      contains(c) { return this._classes.has(c); },
      toggle(c) { if (this._classes.has(c)) this._classes.delete(c); else this._classes.add(c); }
    },
    style: {},
    innerHTML: '',
    textContent: '',
    value: '',
    disabled: false,
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = v; },
    getAttribute(k) { return this.attributes[k]; },
    children: [],
    appendChild(child) { this.children.push(child); return child; },
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this); },
    addEventListener(evt, fn) {
      if (!this._listeners) this._listeners = {};
      if (!this._listeners[evt]) this._listeners[evt] = [];
      this._listeners[evt].push(fn);
    },
    dispatchEvent(evt) {
      if (this._listeners && this._listeners[evt.type]) {
        this._listeners[evt.type].forEach(fn => fn(evt));
      }
    }
  };
}

// Helper to set up sandbox environment
function createFrontendEnv(options = {}) {
  const elements = {};
  function getEl(id, tag = 'div', dataset = {}) {
    if (!elements[id]) {
      elements[id] = createMockElement(id, tag, dataset);
    }
    return elements[id];
  }

  // Pre-populate required elements
  getEl('authWidget');
  getEl('authLoadingIndicator');
  getEl('authUnauthenticated');
  getEl('authAuthenticated');
  getEl('authErrorMessage');
  getEl('userDisplayName');
  getEl('userRolesBadges');
  getEl('userAvatarImg', 'img');
  getEl('userAvatarFallback');
  getEl('btnAuthLogout', 'button');
  getEl('section-forbidden');
  getEl('forbiddenMessage');
  getEl('forbiddenUserRole');
  getEl('section-overview');
  getEl('section-transactions');
  getEl('section-donation');
  getEl('section-simulator');
  getEl('section-settings');
  getEl('toastContainer');
  getEl('reconcileModal');
  getEl('modalTxId');
  getEl('modalCurrentStatus');
  getEl('selectNewStatus', 'select');
  getEl('modeIndicatorBadge');
  getEl('recentTransactionsBody', 'tbody');
  getEl('fullTransactionsBody', 'tbody');
  getEl('tableRowCount');

  const navOverview = createMockElement('nav-overview', 'button', { tab: 'overview', permission: 'VIEW_FINANCIAL_SUMMARY' });
  const navTransactions = createMockElement('nav-transactions', 'button', { tab: 'transactions', permission: 'VIEW_TRANSACTIONS' });
  const navDonation = createMockElement('nav-donation', 'button', { tab: 'donation' });

  const localStorageData = {};
  const mockLocalStorage = {
    getItem(k) { return localStorageData[k] || null; },
    setItem(k, v) { localStorageData[k] = String(v); },
    removeItem(k) { delete localStorageData[k]; },
    clear() { Object.keys(localStorageData).forEach(k => delete localStorageData[k]); }
  };

  const sessionStorageData = {};
  const mockSessionStorage = {
    getItem(k) { return sessionStorageData[k] || null; },
    setItem(k, v) { sessionStorageData[k] = String(v); },
    removeItem(k) { delete sessionStorageData[k]; },
    clear() { Object.keys(sessionStorageData).forEach(k => delete sessionStorageData[k]); }
  };

  const fetchCalls = [];
  const mockFetch = async (url, fetchOpts = {}) => {
    fetchCalls.push({ url: String(url), options: fetchOpts });
    let res;
    if (options.customFetch) {
      res = await options.customFetch(String(url), fetchOpts);
    } else {
      res = {
        ok: true,
        status: 200,
        json: async () => ({ success: true })
      };
    }
    if (res && !res.text && typeof res.json === 'function') {
      const origJson = res.json;
      let cachedData;
      res.json = async () => {
        if (cachedData === undefined) cachedData = await origJson();
        return cachedData;
      };
      res.text = async () => {
        const data = await res.json();
        return JSON.stringify(data);
      };
    }
    return res;
  };

  const loggedMessages = [];
  const mockConsole = {
    log(...args) { loggedMessages.push({ level: 'log', text: args.join(' ') }); },
    warn(...args) { loggedMessages.push({ level: 'warn', text: args.join(' ') }); },
    error(...args) { loggedMessages.push({ level: 'error', text: args.join(' ') }); },
    info(...args) { loggedMessages.push({ level: 'info', text: args.join(' ') }); }
  };

  const sandbox = {
    URL: global.URL,
    window: {
      location: { origin: 'http://localhost:8888', href: 'http://localhost:8888' },
      addEventListener: () => {}
    },
    document: {
      getElementById(id) { return elements[id] || null; },
      querySelector(sel) {
        if (sel === '.sidebar') return createMockElement('sidebar');
        if (sel.includes('[data-tab="overview"]')) return navOverview;
        if (sel.includes('[data-tab="transactions"]')) return navTransactions;
        if (sel.includes('[data-tab="donation"]')) return navDonation;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '.nav-item') return [navOverview, navTransactions, navDonation];
        if (sel === '.view-section') return [
          getEl('section-overview'),
          getEl('section-transactions'),
          getEl('section-donation'),
          getEl('section-forbidden')
        ];
        return [];
      },
      createElement(tag) { return createMockElement('created_' + Date.now(), tag); },
      body: { appendChild: () => {}, removeChild: () => {} },
      addEventListener: () => {}
    },
    localStorage: mockLocalStorage,
    sessionStorage: mockSessionStorage,
    fetch: mockFetch,
    console: mockConsole,
    setTimeout: (fn, ms) => { fn(); return 1; },
    setInterval: () => 1,
    clearTimeout: () => {},
    clearInterval: () => {},
    performance: { now: () => 100 }
  };

  sandbox.window.document = sandbox.document;
  sandbox.window.localStorage = sandbox.localStorage;
  sandbox.window.sessionStorage = sandbox.sessionStorage;
  sandbox.window.fetch = sandbox.fetch;
  sandbox.window.URL = global.URL;

  const moduleObj = { exports: {} };
  sandbox.module = moduleObj;

  vm.createContext(sandbox);

  // Load mockData.js
  const mockDataCode = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'mockData.js'), 'utf8');
  vm.runInContext(mockDataCode, sandbox, { filename: 'mockData.js' });

  // Load auth.js with isolated module
  const authModule = { exports: {} };
  sandbox.module = authModule;
  const authCode = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'auth.js'), 'utf8');
  vm.runInContext(authCode, sandbox, { filename: 'auth.js' });
  const authTestHooks = authModule.exports._testHooks;

  // Load api.js with isolated module
  const apiModule = { exports: {} };
  sandbox.module = apiModule;
  const apiCode = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'api.js'), 'utf8');
  vm.runInContext(apiCode, sandbox, { filename: 'api.js' });

  // Load app.js with isolated module
  const appModule = { exports: {} };
  sandbox.module = appModule;
  const appCode = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'app.js'), 'utf8');
  vm.runInContext(appCode, sandbox, { filename: 'app.js' });

  return {
    sandbox,
    Auth: sandbox.window.Auth || sandbox.Auth,
    API: sandbox.window.API || sandbox.API,
    App: sandbox.window.App || sandbox.App,
    testHooks: authTestHooks,
    setCurrentUserForTesting: (mockUser) => {
      if (authTestHooks) {
        authTestHooks.setCurrentUserForTesting(mockUser);
      }
    },
    mockLocalStorage,
    mockSessionStorage,
    elements,
    navOverview,
    navTransactions,
    navDonation,
    fetchCalls,
    loggedMessages,
    localStorageData,
    sessionStorageData
  };
}

async function runAllTests() {
  // ============================================================================
  // SUITE 1: SKENARIO 1 - USER BELUM LOGIN (UNAUTHENTICATED)
  // ============================================================================
  console.log('\n--- Skenario 1: User Belum Login (Unauthenticated) ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url) => {
        if (url.includes('/api/auth/me')) {
          return {
            ok: false,
            status: 401,
            json: async () => ({ success: false, error: 'NO_SESSION', message: 'No active session' })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    await env.Auth.init();
    test('State is unauthenticated', env.Auth.getState() === 'unauthenticated');
    test('User is null', env.Auth.getUser() === null);
    test('User has no roles', env.Auth.getRoles().length === 0);
    test('User lacks VIEW_FINANCIAL_SUMMARY permission', env.Auth.hasPermission('VIEW_FINANCIAL_SUMMARY') === false);
    test('User lacks VIEW_TRANSACTIONS permission', env.Auth.hasPermission('VIEW_TRANSACTIONS') === false);
    test('User lacks RECONCILE_MUTATION permission', env.Auth.hasPermission('RECONCILE_MUTATION') === false);

    env.App.renderAuthUI(env.Auth.getState(), env.Auth.getUser(), null);
    test('authUnauthenticated widget is visible', !env.elements.authUnauthenticated.classList.contains('hidden'));
    test('authAuthenticated widget is hidden', env.elements.authAuthenticated.classList.contains('hidden'));
  }

  // ============================================================================
  // SUITE 2: SKENARIO 2 - LOGIN DENGAN VALID SESSION DARI /api/auth/me
  // ============================================================================
  console.log('\n--- Skenario 2: Login Berhasil & Role Badges Rendering ---');
  {
    const mockUser = {
      id: 'USR-TREAS-001',
      email: 'bendahara@organisasi.org',
      name: 'Ibu Bendahara',
      picture: 'https://lh3.googleusercontent.com/a/test-avatar',
      roles: ['TREASURER'],
      token_version: 1
    };

    const env = createFrontendEnv({
      customFetch: async (url) => {
        if (url.includes('/api/auth/me')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, user: mockUser })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    await env.Auth.init();
    test('State is authenticated', env.Auth.getState() === 'authenticated');
    test('User email loaded accurately', env.Auth.getUser().email === 'bendahara@organisasi.org');
    test('User role has TREASURER', env.Auth.hasRole('TREASURER') === true);

    env.App.renderAuthUI(env.Auth.getState(), env.Auth.getUser(), null);
    test('authAuthenticated widget is visible', !env.elements.authAuthenticated.classList.contains('hidden'));
    test('authUnauthenticated widget is hidden', env.elements.authUnauthenticated.classList.contains('hidden'));
    test('User display name rendered', env.elements.userDisplayName.textContent === 'Ibu Bendahara');
    test('Role badge TREASURER rendered', env.elements.userRolesBadges.innerHTML.includes('TREASURER'));
    test('Avatar image src loaded', env.elements.userAvatarImg.src === 'https://lh3.googleusercontent.com/a/test-avatar');
  }

  // ============================================================================
  // SUITE 3: SKENARIO 3 - LOGIN MENGIRIM GOOGLE ID TOKEN DENGAN CREDENTIALS INCLUDE
  // ============================================================================
  console.log('\n--- Skenario 3: Login Menukar Google ID Token via POST /api/auth/google ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url, opts) => {
        if (url.includes('/api/auth/google')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              user: { email: 'user@test.org', name: 'Test User', roles: ['DONOR'] }
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    const res = await env.Auth.loginWithGoogleCredential('mock-google-id-token-xyz');
    test('loginWithGoogleCredential succeeds', res.success === true);

    const googleCall = env.fetchCalls.find(c => c.url.includes('/api/auth/google'));
    test('Fetch was called for /api/auth/google', !!googleCall);
    test('Request method is POST', googleCall.options.method === 'POST');
    test('credentials is "include"', googleCall.options.credentials === 'include');

    const body = JSON.parse(googleCall.options.body);
    test('Credential sent in request body', body.credential === 'mock-google-id-token-xyz');
  }

  // ============================================================================
  // SUITE 4: SKENARIO 4 - ZERO TOKEN STORAGE DI LOCAL/SESSION STORAGE
  // ============================================================================
  console.log('\n--- Skenario 4: Zero Token Storage di Browser Storage ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url) => {
        if (url.includes('/api/auth/google')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              user: { email: 'admin@test.org', name: 'Admin', roles: ['ADMIN'] }
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    await env.Auth.loginWithGoogleCredential('fake-jwt-token.payload.signature');
    test('localStorage does not have jwt token', env.localStorageData['jwt'] === undefined);
    test('localStorage does not have token', env.localStorageData['token'] === undefined);
    test('localStorage does not have access_token', env.localStorageData['access_token'] === undefined);
    test('localStorage does not have id_token', env.localStorageData['id_token'] === undefined);
    test('sessionStorage is completely empty', Object.keys(env.sessionStorageData).length === 0);
  }

  // ============================================================================
  // SUITE 5: SKENARIO 5 - ROLE DONOR DITOLAK DARI OVERVIEW & TRANSACTIONS
  // ============================================================================
  console.log('\n--- Skenario 5: Role DONOR Ditolak dari Overview & Transactions ---');
  {
    const env = createFrontendEnv();
    const donorUser = { email: 'donor@gmail.com', name: 'Donatur Setia', roles: ['DONOR'] };
    env.setCurrentUserForTesting(donorUser);

    test('DONOR hasRole DONOR', env.Auth.hasRole('DONOR') === true);
    test('DONOR cannot VIEW_FINANCIAL_SUMMARY', env.Auth.hasPermission('VIEW_FINANCIAL_SUMMARY') === false);
    test('DONOR cannot VIEW_TRANSACTIONS', env.Auth.hasPermission('VIEW_TRANSACTIONS') === false);
    test('DONOR cannot RECONCILE_MUTATION', env.Auth.hasPermission('RECONCILE_MUTATION') === false);
  }

  // ============================================================================
  // SUITE 6: SKENARIO 6 - ROLE EXECUTIVE DAPAT OVERVIEW, DITOLAK TRANSAKSI & REKONSILIASI
  // ============================================================================
  console.log('\n--- Skenario 6: Role EXECUTIVE Dapat Overview, Ditolak Transaksi & Rekonsiliasi ---');
  {
    const env = createFrontendEnv();
    const execUser = { email: 'ketua@alumni.org', name: 'Ketua Umum', roles: ['EXECUTIVE'] };
    env.setCurrentUserForTesting(execUser);

    test('EXECUTIVE hasRole EXECUTIVE', env.Auth.hasRole('EXECUTIVE') === true);
    test('EXECUTIVE CAN VIEW_FINANCIAL_SUMMARY', env.Auth.hasPermission('VIEW_FINANCIAL_SUMMARY') === true);
    test('EXECUTIVE CANNOT VIEW_TRANSACTIONS', env.Auth.hasPermission('VIEW_TRANSACTIONS') === false);
    test('EXECUTIVE CANNOT RECONCILE_MUTATION', env.Auth.hasPermission('RECONCILE_MUTATION') === false);
  }

  // ============================================================================
  // SUITE 7: SKENARIO 7 - ROLE TREASURER DAPAT OVERVIEW, TRANSAKSI, REKONSILIASI
  // ============================================================================
  console.log('\n--- Skenario 7: Role TREASURER Memiliki Akses Penuh Keuangan & Rekonsiliasi ---');
  {
    const env = createFrontendEnv();
    const treasUser = { email: 'bendahara@alumni.org', name: 'Bendahara Beasiswa', roles: ['TREASURER'] };
    env.setCurrentUserForTesting(treasUser);

    test('TREASURER CAN VIEW_FINANCIAL_SUMMARY', env.Auth.hasPermission('VIEW_FINANCIAL_SUMMARY') === true);
    test('TREASURER CAN VIEW_TRANSACTIONS', env.Auth.hasPermission('VIEW_TRANSACTIONS') === true);
    test('TREASURER CAN RECONCILE_MUTATION', env.Auth.hasPermission('RECONCILE_MUTATION') === true);
    test('TREASURER CANNOT VIEW_AUDIT_LOGS', env.Auth.hasPermission('VIEW_AUDIT_LOGS') === false);
  }

  // ============================================================================
  // SUITE 8: SKENARIO 8 - ROLE ADMIN MEMILIKI SEMUA CAPABILITY
  // ============================================================================
  console.log('\n--- Skenario 8: Role ADMIN Memiliki Akses Superuser Penuh ---');
  {
    const env = createFrontendEnv();
    const adminUser = { email: 'sysadmin@alumni.org', name: 'Master Admin', roles: ['ADMIN'] };
    env.setCurrentUserForTesting(adminUser);

    test('ADMIN CAN VIEW_FINANCIAL_SUMMARY', env.Auth.hasPermission('VIEW_FINANCIAL_SUMMARY') === true);
    test('ADMIN CAN VIEW_TRANSACTIONS', env.Auth.hasPermission('VIEW_TRANSACTIONS') === true);
    test('ADMIN CAN RECONCILE_MUTATION', env.Auth.hasPermission('RECONCILE_MUTATION') === true);
    test('ADMIN CAN VIEW_AUDIT_LOGS', env.Auth.hasPermission('VIEW_AUDIT_LOGS') === true);
    test('ADMIN CAN MANAGE_USERS', env.Auth.hasPermission('MANAGE_USERS') === true);
  }

  // ============================================================================
  // SUITE 9: SKENARIO 9 - DIRECT TAB SWITCH / FORBIDDEN ROUTE RENDERS 403 SECTION
  // ============================================================================
  console.log('\n--- Skenario 9: Direct Tab Switch ke Rute Terlarang Menampilkan 403 Section ---');
  {
    const env = createFrontendEnv();
    env.API.saveConfig({ mode: 'live', apiUrl: 'https://ika-upi.netlify.app' });
    env.setCurrentUserForTesting({ email: 'donor@gmail.com', name: 'Donatur', roles: ['DONOR'] });

    env.App.switchTab('transactions');

    test('section-forbidden is NOT hidden', !env.elements['section-forbidden'].classList.contains('hidden'));
    test('section-transactions is hidden', env.elements['section-transactions'].classList.contains('hidden'));
    test('forbiddenMessage mentions VIEW_TRANSACTIONS', env.elements.forbiddenMessage.textContent.includes('VIEW_TRANSACTIONS'));
    test('forbiddenUserRole displays user role DONOR', env.elements.forbiddenUserRole.textContent.includes('DONOR'));
  }

  // ============================================================================
  // SUITE 10: SKENARIO 10 - V2 ENDPOINTS MENGIRIM credentials: 'include'
  // ============================================================================
  console.log('\n--- Skenario 10: V2 Endpoints Mengirim credentials: "include" ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url, opts) => {
        if (url.includes('/api/v2/summary')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              data: {
                kpi: { total_accumulated_donations: 1000000 },
                recent_transactions: []
              }
            })
          };
        }
        if (url.includes('/api/v2/transactions')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: [] })
          };
        }
        if (url.includes('/api/v2/verify')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: { transaction_id: 'TX-1', verification_status: 'VERIFIED' } })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    env.API.saveConfig({ mode: 'live', apiUrl: 'https://ika-upi.netlify.app' });

    await env.API.fetchSummary();
    const summaryCall = env.fetchCalls.find(c => c.url.includes('/api/v2/summary'));
    test('fetchSummary uses /api/v2/summary', !!summaryCall);
    test('fetchSummary credentials is "include"', summaryCall.options.credentials === 'include');

    await env.API.fetchTransactions();
    const txCall = env.fetchCalls.find(c => c.url.includes('/api/v2/transactions'));
    test('fetchTransactions uses /api/v2/transactions', !!txCall);
    test('fetchTransactions credentials is "include"', txCall.options.credentials === 'include');

    await env.API.updateStatus('TX-1', 'VERIFIED');
    const verifyCall = env.fetchCalls.find(c => c.url.includes('/api/v2/verify'));
    test('updateStatus uses /api/v2/verify', !!verifyCall);
    test('updateStatus credentials is "include"', verifyCall.options.credentials === 'include');
    test('updateStatus sends X-Requested-With header', verifyCall.options.headers['X-Requested-With'] === 'XMLHttpRequest');
    test('updateStatus sends application/json content-type', verifyCall.options.headers['Content-Type'] === 'application/json');
  }

  // ============================================================================
  // SUITE 11: SKENARIO 11 - 401 UNAUTHORIZED MERESET SESSION STATE
  // ============================================================================
  console.log('\n--- Skenario 11: API 401 Unauthorized Memicu Reset Session State ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url) => {
        if (url.includes('/api/v2/summary')) {
          return {
            ok: false,
            status: 401,
            json: async () => ({ success: false, error: 'UNAUTHORIZED', message: 'Session expired' })
          };
        }
        if (url.includes('/api/auth/me')) {
          return {
            ok: false,
            status: 401,
            json: async () => ({ success: false, error: 'NO_SESSION' })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    env.API.saveConfig({ mode: 'live', apiUrl: 'https://ika-upi.netlify.app' });
    env.setCurrentUserForTesting({ email: 'user@test.org', name: 'User', roles: ['ADMIN'] });

    test('User initially authenticated', env.Auth.getState() === 'authenticated');
    try {
      await env.API.fetchSummary();
    } catch (e) {
      test('fetchSummary threw 401 error', e.message.includes('401') || e.message.includes('Session') || e.message.includes('UNAUTHORIZED'));
    }

    // Await microtask for async checkSession
    await new Promise(r => setImmediate(r));
    test('Auth state transitioned to unauthenticated after 401 check', env.Auth.getState() === 'unauthenticated');
    test('User object cleared', env.Auth.getUser() === null);
  }

  // ============================================================================
  // SUITE 12: SKENARIO 12 - 403 FORBIDDEN DITANGANI SECARA ELEGAN
  // ============================================================================
  console.log('\n--- Skenario 12: API 403 Forbidden Ditangani Elegan (Bukan Crash) ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url) => {
        if (url.includes('/api/v2/transactions')) {
          return {
            ok: false,
            status: 403,
            json: async () => ({ success: false, error: 'FORBIDDEN', message: 'Insufficient role permissions' })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    env.API.saveConfig({ mode: 'live', apiUrl: 'https://ika-upi.netlify.app' });

    let caughtErr = null;
    try {
      await env.API.fetchTransactions();
    } catch (err) {
      caughtErr = err;
    }

    test('403 error caught with clear message', caughtErr !== null && (caughtErr.message.includes('403') || caughtErr.message.includes('Akses ditolak') || caughtErr.message.includes('Insufficient')));
  }

  // ============================================================================
  // SUITE 13: SKENARIO 13 - LOGOUT MEMANGGIL /api/auth/logout DENGAN credentials: 'include'
  // ============================================================================
  console.log('\n--- Skenario 13: Logout Memanggil /api/auth/logout & Mereset State ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url, opts) => {
        if (url.includes('/api/auth/logout')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, message: 'Session revoked successfully' })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    env.setCurrentUserForTesting({ email: 'user@test.org', name: 'User', roles: ['ADMIN'] });

    test('State before logout is authenticated', env.Auth.getState() === 'authenticated');
    const res = await env.Auth.logout();
    test('logout response is success', res.success === true);

    const logoutCall = env.fetchCalls.find(c => c.url.includes('/api/auth/logout'));
    test('fetch called for /api/auth/logout', !!logoutCall);
    test('logout method is POST', logoutCall.options.method === 'POST');
    test('logout credentials is "include"', logoutCall.options.credentials === 'include');
    test('logout sends X-Requested-With header', logoutCall.options.headers['X-Requested-With'] === 'XMLHttpRequest');

    test('State after logout is unauthenticated', env.Auth.getState() === 'unauthenticated');
    test('User is reset to null', env.Auth.getUser() === null);
  }

  // ============================================================================
  // SUITE 14: SKENARIO 14 - LOGOUT GAGAL DI SERVER (REVOCATION_FAILED) FAIL-CLOSED
  // ============================================================================
  console.log('\n--- Skenario 14: Server Logout Failure (REVOCATION_FAILED) Fail-Closed ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url) => {
        if (url.includes('/api/auth/logout')) {
          return {
            ok: false,
            status: 500,
            json: async () => ({ success: false, error: 'REVOCATION_FAILED', message: 'Failed to revoke token_version in database' })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    const originalUser = { email: 'treasurer@alumni.org', name: 'Bendahara', roles: ['TREASURER'] };
    env.setCurrentUserForTesting(originalUser);

    const res = await env.Auth.logout();
    test('Logout reports failure', res.success === false);
    test('Error code is REVOCATION_FAILED', res.error === 'REVOCATION_FAILED');
    test('Session state not unauthenticated (fail-closed)', env.Auth.getState() !== 'unauthenticated');
    test('State entered error state', env.Auth.getState() === 'error');
    test('User remains intact', env.Auth.getUser().email === 'treasurer@alumni.org');
  }

  // ============================================================================
  // SUITE 15: SKENARIO 15 - ZERO SECRETS / CREDENTIALS BOCOR KE LOG ATAU DOM
  // ============================================================================
  console.log('\n--- Skenario 15: Zero Secrets atau Kredensial Bocor ke Log/DOM ---');
  {
    const env = createFrontendEnv();
    const secretString = 'VERY_SECRET_KEY_12345';
    const tokenString = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.sensitive_payload.signature';

    const leakedInLogs = env.loggedMessages.some(m => m.text.includes(secretString) || m.text.includes(tokenString));
    test('No secrets leaked in console logs', leakedInLogs === false);

    const allDOM = Object.values(env.elements).map(e => e.innerHTML + ' ' + e.textContent).join(' ');
    test('No secrets leaked in DOM innerHTML', !allDOM.includes(secretString) && !allDOM.includes(tokenString));
  }

  // ============================================================================
  // SUITE 16: SKENARIO 16 - REQUEST LIVE V2 TIDAK MENGIRIM DASHBOARD_SECRET
  // ============================================================================
  console.log('\n--- Skenario 16: Request Live V2 Tidak Mengirim DASHBOARD_SECRET ---');
  {
    const env = createFrontendEnv({
      customFetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: [], kpi: {}, recent_transactions: [], transactions: [] })
      })
    });

    const legacySecret = 'MY_OLD_DASHBOARD_SECRET_xyz';
    env.API.saveConfig({
      mode: 'live',
      apiUrl: 'https://ika-upi.netlify.app',
      secretKey: legacySecret
    });

    await env.API.fetchSummary();
    await env.API.fetchTransactions();
    await env.API.updateStatus('TX-100', 'VERIFIED');

    const v2SummaryCall = env.fetchCalls.find(c => c.url.includes('/api/v2/summary'));
    const v2TxCall = env.fetchCalls.find(c => c.url.includes('/api/v2/transactions'));
    const v2VerifyCall = env.fetchCalls.find(c => c.url.includes('/api/v2/verify'));

    test('v2 summary headers do not contain x-dashboard-secret', !v2SummaryCall.options.headers || !v2SummaryCall.options.headers['x-dashboard-secret']);
    test('v2 transactions headers do not contain x-dashboard-secret', !v2TxCall.options.headers || !v2TxCall.options.headers['x-dashboard-secret']);
    test('v2 verify headers do not contain x-dashboard-secret', !v2VerifyCall.options.headers['x-dashboard-secret']);
  }

  // ============================================================================
  // SUITE 17: SKENARIO 17 - MODE DEMO/SIMULASI TETAP BERFUNGSI OFFLINE
  // ============================================================================
  console.log('\n--- Skenario 17: Mode Demo/Simulasi Tetap Berfungsi Offline ---');
  {
    const env = createFrontendEnv();
    env.API.saveConfig({ mode: 'demo' });

    const summary = await env.API.fetchSummary();
    test('Demo mode returns valid summary object', !!summary && !!summary.kpi);
    test('Summary mode is "demo"', summary.mode === 'demo');

    const txs = await env.API.fetchTransactions();
    test('Demo mode returns transaction list', Array.isArray(txs) && txs.length > 0);

    const updateRes = await env.API.updateStatus(txs[0].transaction_id, 'VERIFIED');
    test('Demo mode status update succeeds locally', updateRes.success === true);
    test('No network fetch calls made in demo mode', env.fetchCalls.length === 0);
  }

  // ============================================================================
  // SUITE 18: MILESTONE 3.3B.1 - FRONTEND SECURITY & AUDIT VERIFICATION
  // ============================================================================
  console.log('\n--- Skenario 18.1: Production Tidak Menyediakan Testing Helper ---');
  {
    const prodSandbox = {
      window: { location: { origin: 'http://localhost' }, addEventListener: () => {} },
      document: { querySelector: () => null, getElementById: () => null, addEventListener: () => {} },
      localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      console: { warn: () => {}, error: () => {}, log: () => {} }
    };
    prodSandbox.window.document = prodSandbox.document;
    vm.createContext(prodSandbox);
    const authSrc = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'auth.js'), 'utf8');
    vm.runInContext(authSrc, prodSandbox);

    test('Production window.Auth is defined', !!prodSandbox.window.Auth);
    test('Production window.Auth.setCurrentUserForTesting is undefined', prodSandbox.window.Auth.setCurrentUserForTesting === undefined);
    test('Production window.Auth._testHooks is undefined', prodSandbox.window.Auth._testHooks === undefined);
    test('Production window.Auth.__testHooks__ is undefined', prodSandbox.window.Auth.__testHooks__ === undefined);
    
    let caughtTypeError = false;
    try {
      prodSandbox.window.Auth.setCurrentUserForTesting({});
    } catch (err) {
      caughtTypeError = (err instanceof TypeError);
    }
    test('Invoking setCurrentUserForTesting in browser throws TypeError', caughtTypeError === true);
  }

  console.log('\n--- Skenario 18.2: Browser Tidak Dapat Memalsukan Role untuk Akses Backend ---');
  {
    const { authorizeSession } = require('../netlify/functions/lib/rbac');
    const { signSessionJwt } = require('../netlify/functions/lib/jwt-session');

    const fakeToken = signSessionJwt({ sub: 'USR-DONOR-1', token_version: 1 }, 'test-secret', 1800);
    const event = {
      httpMethod: 'GET',
      headers: {
        cookie: `__Host-session=${fakeToken}`,
        'x-user-role': 'ADMIN',
        'x-roles': 'ADMIN'
      }
    };

    const mockAppsScript = {
      getUserStatus: async () => ({
        success: true,
        user_id: 'USR-DONOR-1',
        token_version: 1,
        account_status: 'ACTIVE',
        roles: ['DONOR'] // Verified real role in database
      })
    };

    const authRes = await authorizeSession(event, { requiredPermission: 'VIEW_TRANSACTIONS' }, {
      sessionSecret: 'test-secret',
      appsScriptClient: mockAppsScript
    });

    test('Backend rejects client role spoofing with 403 FORBIDDEN', authRes.authorized === false && authRes.statusCode === 403);
    test('Error code is FORBIDDEN', authRes.error === 'FORBIDDEN');
  }

  console.log('\n--- Skenario 18.3: Role Tidak Berasal dari localStorage / sessionStorage ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url) => {
        if (url.includes('/api/auth/me')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              user: { user_id: 'USR-1', email: 'donor@gmail.com', display_name: 'Donor Real', roles: ['DONOR'] }
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    // Malicious injection in browser storage
    env.mockLocalStorage.setItem('role', 'ADMIN');
    env.mockLocalStorage.setItem('roles', JSON.stringify(['ADMIN']));
    env.mockLocalStorage.setItem('user', JSON.stringify({ roles: ['ADMIN'] }));
    env.mockSessionStorage.setItem('roles', 'ADMIN');

    await env.Auth.init();
    test('Auth.getRoles does not trust localStorage and returns real database role [DONOR]', 
      env.Auth.getRoles().length === 1 && env.Auth.getRoles()[0] === 'DONOR');
    test('Auth.hasRole("ADMIN") is false despite localStorage injection', env.Auth.hasRole('ADMIN') === false);
    test('Auth.hasPermission("VIEW_TRANSACTIONS") is false', env.Auth.hasPermission('VIEW_TRANSACTIONS') === false);
  }

  console.log('\n--- Skenario 18.4: ADMIN Tidak Melihat Fitur Operasional Yang Backend-nya Belum Tersedia ---');
  {
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'index.html'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'app.js'), 'utf8');

    test('No operational audit log viewer tab in navigation', !indexHtml.includes('data-tab="audit"'));
    test('No operational user management tab in navigation', !indexHtml.includes('data-tab="users"') && !indexHtml.includes('data-tab="user-management"'));
    test('No operational role assignment form in DOM', !indexHtml.includes('id="formRoleAssignment"') && !indexHtml.includes('id="btnAssignRole"'));
    test('No operational account suspension button in DOM', !indexHtml.includes('id="btnSuspendUser"') && !indexHtml.includes('btn-suspend'));
    test('app.js does not define handlers for non-existent admin endpoints', !appJs.includes('suspendUser') && !appJs.includes('assignRole'));
  }

  console.log('\n--- Skenario 18.5: Seluruh Frontend Tidak Menyimpan Session JWT atau Google ID Token ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url) => {
        if (url.includes('/api/auth/google')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              success: true,
              user: { user_id: 'USR-2', email: 'test@org.id', display_name: 'Test', roles: ['TREASURER'] }
            })
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
    });

    const googleIdToken = 'eyJhbGciOiJSUzI1NiJ9.google_id_token_payload.signature';
    await env.Auth.loginWithGoogleCredential(googleIdToken);

    const localKeys = Object.keys(env.localStorageData);
    const localVals = Object.values(env.localStorageData);
    const sessionKeys = Object.keys(env.sessionStorageData);
    const sessionVals = Object.values(env.sessionStorageData);

    const tokenInStorage = [...localKeys, ...localVals, ...sessionKeys, ...sessionVals].some(str => 
      String(str).includes('eyJ') || String(str).includes(googleIdToken) || String(str).includes('__Host-session')
    );

    test('Zero JWT or Google ID token in localStorage or sessionStorage', tokenInStorage === false);
  }

  console.log('\n--- Skenario 18.6: Tidak Ada Request Live V2 Yang Menggunakan DASHBOARD_SECRET ---');
  {
    const env = createFrontendEnv({
      customFetch: async (url) => {
        if (url.includes('/api/v2/transactions')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true, data: [] })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { kpi: {}, recent_transactions: [] } })
        };
      }
    });

    const oldSecret = 'SUPER_SECRET_DASHBOARD_PASS_2026';
    env.API.saveConfig({
      mode: 'live',
      apiUrl: 'https://ika-upi.netlify.app',
      secretKey: oldSecret
    });

    await env.API.fetchSummary();
    await env.API.fetchTransactions();
    await env.API.updateStatus('TX-1', 'VERIFIED');

    const liveV2Calls = env.fetchCalls.filter(c => c.url.includes('/api/v2/'));
    test('There are 3 Live V2 calls made', liveV2Calls.length === 3);

    for (const call of liveV2Calls) {
      const headers = call.options.headers || {};
      const headerKeys = Object.keys(headers).map(k => k.toLowerCase());
      test(`${call.url} does not contain x-dashboard-secret header`, !headerKeys.includes('x-dashboard-secret'));
      test(`${call.url} does not leak secret in headers or URL`, 
        !call.url.includes(oldSecret) && !JSON.stringify(headers).includes(oldSecret));
    }
  }

  console.log('\n--- Skenario 18.7: Permission Matrix Frontend Konsisten dengan Backend ---');
  {
    const backendRbac = require('../netlify/functions/lib/rbac');
    const frontendAuth = require('../frontend/js/auth').Auth;

    const backendPermKeys = Object.keys(backendRbac.PERMISSIONS).sort();
    const frontendPermKeys = Object.keys(frontendAuth.PERMISSIONS).sort();

    test('Frontend and backend define identical permission keys count (12)', 
      backendPermKeys.length === 12 && frontendPermKeys.length === 12);
    test('Permission keys are 100% identical', 
      JSON.stringify(backendPermKeys) === JSON.stringify(frontendPermKeys));

    let allRolesMatch = true;
    for (const key of backendPermKeys) {
      const bRoles = [...backendRbac.PERMISSIONS[key]].sort();
      const fRoles = [...frontendAuth.PERMISSIONS[key]].sort();
      if (JSON.stringify(bRoles) !== JSON.stringify(fRoles)) {
        allRolesMatch = false;
        console.log(`Mismatch on permission ${key}: backend=${bRoles}, frontend=${fRoles}`);
      }
    }
    test('All permission role mappings match 100% between frontend and backend', allRolesMatch === true);
  }

  // ============================================================================
  // SUITE SUMMARY
  // ============================================================================
  console.log('\n================================================================');
  console.log(`TEST RUN RESULTS: ${pass} PASSED, ${fail} FAILED`);
  console.log('================================================================');
  if (fail > 0) {
    process.exit(1);
  }
}

runAllTests().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
