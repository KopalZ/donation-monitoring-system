/**
 * ============================================================================
 * TEST SUITE: MILESTONE 3.4.1 & 3.4.3 — STRICT ENVIRONMENT ISOLATION & FAIL-CLOSED REMEDIATION
 * ============================================================================
 * 
 * Verifies:
 * 1. Apps Script Strict Environment Isolation (Config.gs / getTargetSpreadsheet):
 *    - Missing, empty, or whitespace-only APP_ENV rejected fail-closed.
 *    - Unknown APP_ENV rejected fail-closed.
 *    - Missing SPREADSHEET_ID_TEST in TEST rejected fail-closed.
 *    - Missing SPREADSHEET_ID_PROD in PRODUCTION rejected fail-closed.
 *    - Missing SPREADSHEET_ID_STAGING in STAGING rejected fail-closed (no fallback to TEST).
 *    - No silent fallback to getActiveSpreadsheet in any environment.
 *    - TEST cannot request STAGING or PRODUCTION.
 *    - STAGING cannot request TEST or PRODUCTION.
 *    - PRODUCTION cannot request TEST or STAGING.
 * 
 * 2. Fail-Closed Legacy API Gate (api-proxy.js):
 *    - In staging or production, missing ENABLE_LEGACY_API defaults to disabled (410 Gone).
 *    - In production, legacy API is strictly forbidden regardless of setting.
 *    - Explicit "false" or "0" disables legacy API.
 *    - Explicit "true" or "1" enables legacy API only where policy allows (dev/test).
 *    - Invalid or malformed configuration fails closed (410 Gone).
 *    - Case and whitespace normalization is enforced.
 *    - DASHBOARD_SECRET cannot bypass V2 RBAC.
 * 
 * 3. Webhook Proxy Isolation & Secret Separation (webhook-proxy.js):
 *    - In staging and production, WEBHOOK_INGESTION_SECRET is mandatory.
 *    - Fallback to DASHBOARD_SECRET is eliminated in staging/production.
 *    - Missing required secret fails closed (503 CONFIG_MISSING).
 *    - DASHBOARD_SECRET alone rejected in staging/production (401 UNAUTHORIZED).
 *    - Valid WEBHOOK_INGESTION_SECRET succeeds.
 *    - Zero secrets exposed in responses or logs.
 *    - WEBHOOK_SECRET_KEY remains strictly separate internal credential.
 * 
 * 4. Financial Operation & Server-Side Security Boundary:
 *    - Financial mutations (/api/v2/verify) require CSRF header and RECONCILE_MUTATION permission.
 *    - Client-side confirmation dialogs are UI UX only; server firmly authorizes.
 * ============================================================================
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { createHandler: createProxyHandler, isLegacyApiAllowed } = require('../netlify/functions/api-proxy');
const { createHandler: createWebhookHandler } = require('../netlify/functions/webhook-proxy');
const { createHandler: createAuthGatewayHandler } = require('../netlify/functions/auth-gateway');
const { signSessionJwt } = require('../netlify/functions/lib/jwt-session');

let totalPassed = 0;
let totalFailed = 0;

function test(description, fn) {
  try {
    fn();
    console.log(`  ✔ PASS: ${description}`);
    totalPassed++;
  } catch (err) {
    console.error(`  ✖ FAIL: ${description}`);
    console.error(`    ${err.message}`);
    totalFailed++;
  }
}

async function testAsync(description, fn) {
  try {
    await fn();
    console.log(`  ✔ PASS: ${description}`);
    totalPassed++;
  } catch (err) {
    console.error(`  ✖ FAIL: ${description}`);
    console.error(`    ${err.message}`);
    totalFailed++;
  }
}

// ----------------------------------------------------------------------------
// SETUP VM SANDBOX FOR APPS SCRIPT CONFIG.GS
// ----------------------------------------------------------------------------
function createConfigSandbox(initialProperties = {}) {
  const props = Object.assign({}, initialProperties);
  const openedSpreadsheets = [];

  const sandbox = {
    console: console,
    Logger: { log: (...args) => {} },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => (props[key] !== undefined ? props[key] : null),
        setProperty: (key, val) => { props[key] = String(val); },
        deleteProperty: (key) => { delete props[key]; }
      })
    },
    SpreadsheetApp: {
      openById: (id) => {
        openedSpreadsheets.push(id);
        return {
          id: id,
          getSheetByName: (name) => ({ name: name })
        };
      },
      getActiveSpreadsheet: () => {
        throw new Error('getActiveSpreadsheet should NOT be called in headless execution');
      }
    }
  };

  const context = vm.createContext(sandbox);
  const configCode = fs.readFileSync(path.join(__dirname, '../apps-script/Config.gs'), 'utf8');
  vm.runInContext(configCode, context);

  return { context, props, openedSpreadsheets };
}

// ----------------------------------------------------------------------------
// TEST EXECUTION
// ----------------------------------------------------------------------------
(async function runAllTests() {
  console.log('\n======================================================');
  console.log('🧪 SUITE 1: APPS SCRIPT STRICT ENVIRONMENT ISOLATION');
  console.log('======================================================');

  test('Config defines TEST, STAGING, and PRODUCTION environments', () => {
    const { context } = createConfigSandbox({ APP_ENV: 'TEST', SPREADSHEET_ID_TEST: 'SS_TEST' });
    assert.strictEqual(context.CONFIG.ENVIRONMENTS.TEST, 'TEST');
    assert.strictEqual(context.CONFIG.ENVIRONMENTS.STAGING, 'STAGING');
    assert.strictEqual(context.CONFIG.ENVIRONMENTS.PRODUCTION, 'PRODUCTION');
  });

  test('Config includes SPREADSHEET_ID_STAGING in PROP_KEYS', () => {
    const { context } = createConfigSandbox({ APP_ENV: 'TEST', SPREADSHEET_ID_TEST: 'SS_TEST' });
    assert.strictEqual(context.CONFIG.PROP_KEYS.SPREADSHEET_ID_STAGING, 'SPREADSHEET_ID_STAGING');
    assert.strictEqual(context.CONFIG.PROP_KEYS.SPREADSHEET_ID_PROD, 'SPREADSHEET_ID_PROD');
    assert.strictEqual(context.CONFIG.PROP_KEYS.SPREADSHEET_ID_TEST, 'SPREADSHEET_ID_TEST');
  });

  test('Missing APP_ENV is rejected fail-closed (no default to TEST)', () => {
    const { context } = createConfigSandbox({});
    assert.throws(
      () => context.getTargetSpreadsheet(),
      /Konfigurasi APP_ENV wajib diatur di Script Properties/
    );
  });

  test('Empty string APP_ENV is rejected fail-closed', () => {
    const { context } = createConfigSandbox({ APP_ENV: '' });
    assert.throws(
      () => context.getTargetSpreadsheet(),
      /Konfigurasi APP_ENV wajib diatur di Script Properties/
    );
  });

  test('Whitespace-only APP_ENV is rejected fail-closed', () => {
    const { context } = createConfigSandbox({ APP_ENV: '   ' });
    assert.throws(
      () => context.getTargetSpreadsheet(),
      /Konfigurasi APP_ENV wajib diatur di Script Properties/
    );
  });

  test('Unrecognized APP_ENV is rejected with an explicit error', () => {
    const { context } = createConfigSandbox({ APP_ENV: 'INVALID_ENV_NAME' });
    assert.throws(
      () => context.getTargetSpreadsheet(),
      /Nilai konfigurasi APP_ENV tidak valid: "INVALID_ENV_NAME"/
    );
  });

  test('Missing SPREADSHEET_ID_TEST in TEST mode throws explicit error', () => {
    const { context } = createConfigSandbox({ APP_ENV: 'TEST' });
    assert.throws(
      () => context.getTargetSpreadsheet(),
      /SPREADSHEET_ID_TEST belum dikonfigurasi/
    );
  });

  test('Valid TEST mode with SPREADSHEET_ID_TEST opens test spreadsheet', () => {
    const { context, openedSpreadsheets } = createConfigSandbox({
      APP_ENV: 'TEST',
      SPREADSHEET_ID_TEST: 'SS_TEST_123'
    });
    const ss = context.getTargetSpreadsheet();
    assert.strictEqual(ss.id, 'SS_TEST_123');
    assert.deepStrictEqual(openedSpreadsheets, ['SS_TEST_123']);
  });

  test('TEST cannot request STAGING (cross-environment request rejected)', () => {
    const { context } = createConfigSandbox({
      APP_ENV: 'TEST',
      SPREADSHEET_ID_TEST: 'SS_TEST_123',
      SPREADSHEET_ID_STAGING: 'SS_STAGING_999'
    });
    assert.throws(
      () => context.getTargetSpreadsheet('STAGING'),
      /Permintaan lingkungan lintas batas ditolak/
    );
  });

  test('TEST cannot request PRODUCTION (cross-environment request rejected)', () => {
    const { context } = createConfigSandbox({
      APP_ENV: 'TEST',
      SPREADSHEET_ID_TEST: 'SS_TEST_123',
      SPREADSHEET_ID_PROD: 'SS_PROD_999'
    });
    assert.throws(
      () => context.getTargetSpreadsheet('PRODUCTION'),
      /Permintaan lingkungan lintas batas ditolak/
    );
  });

  test('STAGING cannot request TEST (cross-environment request rejected)', () => {
    const { context } = createConfigSandbox({
      APP_ENV: 'STAGING',
      SPREADSHEET_ID_STAGING: 'SS_STAGING_123',
      SPREADSHEET_ID_TEST: 'SS_TEST_123'
    });
    assert.throws(
      () => context.getTargetSpreadsheet('TEST'),
      /Permintaan lingkungan lintas batas ditolak/
    );
  });

  test('STAGING cannot request PRODUCTION (cross-environment request rejected)', () => {
    const { context } = createConfigSandbox({
      APP_ENV: 'STAGING',
      SPREADSHEET_ID_STAGING: 'SS_STAGING_123',
      SPREADSHEET_ID_PROD: 'SS_PROD_999'
    });
    assert.throws(
      () => context.getTargetSpreadsheet('PRODUCTION'),
      /Permintaan lingkungan lintas batas ditolak/
    );
  });

  test('PRODUCTION cannot request TEST (cross-environment request rejected)', () => {
    const { context } = createConfigSandbox({
      APP_ENV: 'PRODUCTION',
      SPREADSHEET_ID_PROD: 'SS_PROD_123',
      SPREADSHEET_ID_TEST: 'SS_TEST_123'
    });
    assert.throws(
      () => context.getTargetSpreadsheet('TEST'),
      /Permintaan lingkungan lintas batas ditolak/
    );
  });

  test('PRODUCTION cannot request STAGING (cross-environment request rejected)', () => {
    const { context } = createConfigSandbox({
      APP_ENV: 'PRODUCTION',
      SPREADSHEET_ID_PROD: 'SS_PROD_123',
      SPREADSHEET_ID_STAGING: 'SS_STAGING_123'
    });
    assert.throws(
      () => context.getTargetSpreadsheet('STAGING'),
      /Permintaan lingkungan lintas batas ditolak/
    );
  });

  test('Missing SPREADSHEET_ID_PROD in PRODUCTION mode throws explicit error', () => {
    const { context } = createConfigSandbox({ APP_ENV: 'PRODUCTION' });
    assert.throws(
      () => context.getTargetSpreadsheet(),
      /SPREADSHEET_ID_PROD belum dikonfigurasi/
    );
  });

  test('Valid PRODUCTION mode with SPREADSHEET_ID_PROD opens production spreadsheet', () => {
    const { context, openedSpreadsheets } = createConfigSandbox({
      APP_ENV: 'PRODUCTION',
      SPREADSHEET_ID_PROD: 'SS_PROD_OFFICIAL_123'
    });
    const ss = context.getTargetSpreadsheet();
    assert.strictEqual(ss.id, 'SS_PROD_OFFICIAL_123');
    assert.deepStrictEqual(openedSpreadsheets, ['SS_PROD_OFFICIAL_123']);
  });

  test('STAGING mode strictly requires SPREADSHEET_ID_STAGING (no fallback to TEST)', () => {
    const { context } = createConfigSandbox({
      APP_ENV: 'STAGING',
      SPREADSHEET_ID_TEST: 'SS_TEST_SANDBOX_ID' // Even if TEST is present, STAGING must reject!
    });
    assert.throws(
      () => context.getTargetSpreadsheet(),
      /SPREADSHEET_ID_STAGING belum dikonfigurasi/
    );
  });

  test('STAGING mode with SPREADSHEET_ID_STAGING opens staging spreadsheet', () => {
    const { context, openedSpreadsheets } = createConfigSandbox({
      APP_ENV: 'STAGING',
      SPREADSHEET_ID_STAGING: 'SS_STAGING_ISOLATED',
      SPREADSHEET_ID_PROD: 'SS_PROD_DONT_TOUCH'
    });
    const ss = context.getTargetSpreadsheet();
    assert.strictEqual(ss.id, 'SS_STAGING_ISOLATED');
    assert.strictEqual(openedSpreadsheets.includes('SS_PROD_DONT_TOUCH'), false);
  });

  console.log('\n======================================================');
  console.log('🧪 SUITE 2: STRICT FAIL-CLOSED LEGACY API GATE');
  console.log('======================================================');

  test('Helper isLegacyApiAllowed: missing ENABLE_LEGACY_API in production defaults to false', () => {
    const oldEnv = process.env.ENABLE_LEGACY_API;
    delete process.env.ENABLE_LEGACY_API;
    const allowed = isLegacyApiAllowed(undefined, 'production');
    if (oldEnv !== undefined) process.env.ENABLE_LEGACY_API = oldEnv;
    assert.strictEqual(allowed, false);
  });

  test('Helper isLegacyApiAllowed: missing ENABLE_LEGACY_API in staging defaults to false', () => {
    const oldEnv = process.env.ENABLE_LEGACY_API;
    delete process.env.ENABLE_LEGACY_API;
    const allowed = isLegacyApiAllowed(undefined, 'staging');
    if (oldEnv !== undefined) process.env.ENABLE_LEGACY_API = oldEnv;
    assert.strictEqual(allowed, false);
  });

  test('Helper isLegacyApiAllowed: missing ENABLE_LEGACY_API in development defaults to true', () => {
    const oldEnv = process.env.ENABLE_LEGACY_API;
    delete process.env.ENABLE_LEGACY_API;
    const allowed = isLegacyApiAllowed(undefined, 'development');
    if (oldEnv !== undefined) process.env.ENABLE_LEGACY_API = oldEnv;
    assert.strictEqual(allowed, true);
  });

  test('Helper isLegacyApiAllowed: production strictly forbids legacy even if ENABLE_LEGACY_API=true', () => {
    const oldEnv = process.env.ENABLE_LEGACY_API;
    process.env.ENABLE_LEGACY_API = 'true';
    const allowed = isLegacyApiAllowed(undefined, 'production');
    if (oldEnv !== undefined) process.env.ENABLE_LEGACY_API = oldEnv; else delete process.env.ENABLE_LEGACY_API;
    assert.strictEqual(allowed, false);
  });

  test('Helper isLegacyApiAllowed: explicit false/0 disables legacy API in development', () => {
    const oldEnv = process.env.ENABLE_LEGACY_API;
    process.env.ENABLE_LEGACY_API = 'false';
    assert.strictEqual(isLegacyApiAllowed(undefined, 'development'), false);
    process.env.ENABLE_LEGACY_API = '0';
    assert.strictEqual(isLegacyApiAllowed(undefined, 'development'), false);
    if (oldEnv !== undefined) process.env.ENABLE_LEGACY_API = oldEnv; else delete process.env.ENABLE_LEGACY_API;
  });

  test('Helper isLegacyApiAllowed: explicit true/1 enables legacy API in development', () => {
    const oldEnv = process.env.ENABLE_LEGACY_API;
    process.env.ENABLE_LEGACY_API = 'true';
    assert.strictEqual(isLegacyApiAllowed(undefined, 'development'), true);
    process.env.ENABLE_LEGACY_API = '1';
    assert.strictEqual(isLegacyApiAllowed(undefined, 'development'), true);
    if (oldEnv !== undefined) process.env.ENABLE_LEGACY_API = oldEnv; else delete process.env.ENABLE_LEGACY_API;
  });

  test('Helper isLegacyApiAllowed: malformed/unknown values fail closed', () => {
    const oldEnv = process.env.ENABLE_LEGACY_API;
    process.env.ENABLE_LEGACY_API = 'banana';
    assert.strictEqual(isLegacyApiAllowed(undefined, 'development'), false);
    process.env.ENABLE_LEGACY_API = 'flase';
    assert.strictEqual(isLegacyApiAllowed(undefined, 'development'), false);
    process.env.ENABLE_LEGACY_API = 'yes';
    assert.strictEqual(isLegacyApiAllowed(undefined, 'development'), false);
    if (oldEnv !== undefined) process.env.ENABLE_LEGACY_API = oldEnv; else delete process.env.ENABLE_LEGACY_API;
  });

  test('Helper isLegacyApiAllowed: whitespace and case normalization works', () => {
    const oldEnv = process.env.ENABLE_LEGACY_API;
    process.env.ENABLE_LEGACY_API = '  TRUE  ';
    assert.strictEqual(isLegacyApiAllowed(undefined, 'development'), true);
    process.env.ENABLE_LEGACY_API = '  FALSE  ';
    assert.strictEqual(isLegacyApiAllowed(undefined, 'development'), false);
    if (oldEnv !== undefined) process.env.ENABLE_LEGACY_API = oldEnv; else delete process.env.ENABLE_LEGACY_API;
  });

  const testAppsScriptUrl = 'https://script.google.com/macros/s/TEST_DEPLOYMENT/exec';
  const testClientSecret = 'test_dashboard_secret_32_bytes_long';
  const testUpstreamSecret = 'test_webhook_secret_key_32_bytes_long';
  const testSessionSecret = 'test_session_secret_for_jwt_signing_32_bytes';

  const mockFetch = async (url, options) => {
    const urlObj = new URL(url);
    const action = urlObj.searchParams.get('action');

    if (action === 'summary') {
      return {
        status: 200,
        text: async () => JSON.stringify({ success: true, total_donations: 5000000 })
      };
    }
    if (action === 'transactions') {
      return {
        status: 200,
        text: async () => JSON.stringify({ success: true, transactions: [] })
      };
    }
    if (action === 'verify') {
      return {
        status: 200,
        text: async () => JSON.stringify({ success: true, transaction_id: 'TX-1', status: 'VERIFIED' })
      };
    }
    if (action === 'webhook') {
      return {
        status: 201,
        text: async () => JSON.stringify({ success: true, duplicate: false, message: 'Recorded' })
      };
    }
    if (action === 'ping') {
      return {
        status: 200,
        text: async () => JSON.stringify({ success: true, message: 'pong' })
      };
    }
    if (action === 'public_stats') {
      return {
        status: 200,
        text: async () => JSON.stringify({ success: true, stats: { total: 1000 } })
      };
    }
    return {
      status: 404,
      text: async () => JSON.stringify({ success: false, error: 'NOT_FOUND' })
    };
  };

  const mockAppsScriptClient = {
    getUserStatus: async (sub) => {
      if (sub === 'USR-TREAS-1') {
        return {
          success: true,
          user_id: 'USR-TREAS-1',
          account_status: 'ACTIVE',
          token_version: 1,
          roles: ['TREASURER']
        };
      }
      if (sub === 'USR-DONOR-1') {
        return {
          success: true,
          user_id: 'USR-DONOR-1',
          account_status: 'ACTIVE',
          token_version: 1,
          roles: ['DONOR']
        };
      }
      return { success: false, error: 'USER_NOT_FOUND' };
    }
  };

  // Local development proxy with legacy enabled
  const devProxy = createProxyHandler({
    fetchFn: mockFetch,
    appsScriptUrl: testAppsScriptUrl,
    clientSecret: testClientSecret,
    upstreamSecret: testUpstreamSecret,
    sessionSecret: testSessionSecret,
    appsScriptClient: mockAppsScriptClient,
    nodeEnv: 'development',
    allowLegacy: true
  });

  await testAsync('Dev mode: Legacy GET /api/summary without DASHBOARD_SECRET returns 401', async () => {
    const res = await devProxy({
      httpMethod: 'GET',
      path: '/api/summary',
      headers: {}
    });
    assert.strictEqual(res.statusCode, 401);
  });

  await testAsync('Dev mode: Legacy GET /api/transactions without DASHBOARD_SECRET returns 401', async () => {
    const res = await devProxy({
      httpMethod: 'GET',
      path: '/api/transactions',
      headers: {}
    });
    assert.strictEqual(res.statusCode, 401);
  });

  await testAsync('Dev mode: Legacy POST /api/verify without DASHBOARD_SECRET returns 401', async () => {
    const res = await devProxy({
      httpMethod: 'POST',
      path: '/api/verify',
      headers: {},
      body: JSON.stringify({ transaction_id: 'TX-1', new_status: 'VERIFIED' })
    });
    assert.strictEqual(res.statusCode, 401);
  });

  await testAsync('V2 GET /api/v2/summary with DASHBOARD_SECRET but NO session returns 401 (cannot bypass RBAC)', async () => {
    const res = await devProxy({
      httpMethod: 'GET',
      path: '/api/v2/summary',
      headers: {
        'x-webhook-secret': testClientSecret,
        'authorization': `Bearer ${testClientSecret}`
      }
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'UNAUTHORIZED');
  });

  await testAsync('V2 GET /api/v2/transactions with DASHBOARD_SECRET but NO session returns 401 (cannot bypass RBAC)', async () => {
    const res = await devProxy({
      httpMethod: 'GET',
      path: '/api/v2/transactions',
      headers: {
        'x-webhook-secret': testClientSecret,
        'authorization': `Bearer ${testClientSecret}`
      }
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'UNAUTHORIZED');
  });

  await testAsync('V2 POST /api/v2/verify with DASHBOARD_SECRET but NO session returns 401 (cannot bypass RBAC)', async () => {
    const res = await devProxy({
      httpMethod: 'POST',
      path: '/api/v2/verify',
      headers: {
        'x-webhook-secret': testClientSecret,
        'x-requested-with': 'XMLHttpRequest',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ transaction_id: 'TX-1', new_status: 'VERIFIED' })
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'UNAUTHORIZED');
  });

  // Staging runtime proxy (defaults to disabled)
  const stagingProxy = createProxyHandler({
    fetchFn: mockFetch,
    appsScriptUrl: testAppsScriptUrl,
    clientSecret: testClientSecret,
    upstreamSecret: testUpstreamSecret,
    sessionSecret: testSessionSecret,
    appsScriptClient: mockAppsScriptClient,
    nodeEnv: 'staging'
  });

  await testAsync('Staging runtime: Missing ENABLE_LEGACY_API disables legacy /api/summary (410 Gone)', async () => {
    const res = await stagingProxy({
      httpMethod: 'GET',
      path: '/api/summary',
      headers: { 'x-webhook-secret': testClientSecret }
    });
    assert.strictEqual(res.statusCode, 410);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'LEGACY_API_DISABLED');
  });

  await testAsync('Staging runtime: Missing ENABLE_LEGACY_API disables legacy /api/transactions (410 Gone)', async () => {
    const res = await stagingProxy({
      httpMethod: 'GET',
      path: '/api/transactions',
      headers: { 'x-webhook-secret': testClientSecret }
    });
    assert.strictEqual(res.statusCode, 410);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'LEGACY_API_DISABLED');
  });

  await testAsync('Staging runtime: Missing ENABLE_LEGACY_API disables legacy /api/verify (410 Gone)', async () => {
    const res = await stagingProxy({
      httpMethod: 'POST',
      path: '/api/verify',
      headers: { 'x-webhook-secret': testClientSecret },
      body: JSON.stringify({ transaction_id: 'TX-1', new_status: 'VERIFIED' })
    });
    assert.strictEqual(res.statusCode, 410);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'LEGACY_API_DISABLED');
  });

  // Production runtime proxy
  const prodProxy = createProxyHandler({
    fetchFn: mockFetch,
    appsScriptUrl: testAppsScriptUrl,
    clientSecret: testClientSecret,
    upstreamSecret: testUpstreamSecret,
    sessionSecret: testSessionSecret,
    appsScriptClient: mockAppsScriptClient,
    nodeEnv: 'production'
  });

  await testAsync('Production runtime: Missing ENABLE_LEGACY_API strictly disables legacy (410 Gone)', async () => {
    const res = await prodProxy({
      httpMethod: 'GET',
      path: '/api/summary',
      headers: { 'x-webhook-secret': testClientSecret }
    });
    assert.strictEqual(res.statusCode, 410);
  });

  await testAsync('When legacy disabled: public /api/ping and /api/public_stats remain accessible', async () => {
    const pingRes = await stagingProxy({
      httpMethod: 'GET',
      path: '/api/ping'
    });
    assert.strictEqual(pingRes.statusCode, 200);

    let capturedPublicStatsMethod = null;
    let capturedPublicStatsBody = 'UNSET';
    const methodCaptureProxy = createProxyHandler({
      fetchFn: async (url, opts) => {
        if (String(url).includes('action=public_stats')) {
          capturedPublicStatsMethod = opts && opts.method;
          capturedPublicStatsBody = opts && opts.body;
          return {
            status: 200,
            text: async () => JSON.stringify({ success: true, data: { total_accumulated_donations: 1000 } })
          };
        }
        return mockFetch(url, opts);
      },
      appsScriptUrl: testAppsScriptUrl,
      clientSecret: testClientSecret,
      upstreamSecret: testUpstreamSecret,
      sessionSecret: testSessionSecret,
      appsScriptClient: mockAppsScriptClient,
      nodeEnv: 'staging'
    });

    const statsRes = await methodCaptureProxy({
      httpMethod: 'GET',
      path: '/api/public_stats'
    });
    assert.strictEqual(statsRes.statusCode, 200);
    assert.strictEqual(capturedPublicStatsMethod, 'GET', 'GET /api/public_stats must forward upstream as GET to hit doGet');
    assert.strictEqual(capturedPublicStatsBody, undefined, 'GET /api/public_stats upstream request must not attach POST body');
  });

  await testAsync('Public catalog /api/programs & /api/program_detail validate, proxy GET, and strip PII', async () => {
    let upstreamUrls = [];
    const catalogProxy = createProxyHandler({
      fetchFn: async (url, opts) => {
        upstreamUrls.push({ url: String(url), method: opts && opts.method });
        const u = String(url);
        if (u.includes('action=programs')) {
          return {
            status: 200,
            text: async () => JSON.stringify({
              success: true,
              data: [
                {
                  id: 'PRG-001',
                  code: 'SCH-01',
                  title: 'Beasiswa Semester',
                  slug: 'beasiswa-semester',
                  description: 'Dukungan biaya kuliah',
                  category: 'BEASISWA',
                  target_amount: 10000000,
                  collected_amount: 2500000,
                  progress_percentage: 25,
                  start_date: '2026-01-01',
                  end_date: '2026-12-31',
                  is_active: true,
                  internal_secret_note: 'RAHASIA_INTERNAL'
                },
                {
                  id: 'PRG-OFF',
                  title: 'Program Nonaktif',
                  is_active: false
                }
              ]
            })
          };
        }
        if (u.includes('action=program_detail') && u.includes('id=PRG-001')) {
          return {
            status: 200,
            text: async () => JSON.stringify({
              success: true,
              data: {
                id: 'PRG-001',
                code: 'SCH-01',
                title: 'Beasiswa Semester',
                slug: 'beasiswa-semester',
                description: 'Dukungan biaya kuliah',
                category: 'BEASISWA',
                target_amount: 10000000,
                collected_amount: 2500000,
                progress_percentage: 25,
                is_active: true,
                recent_donors: [
                  {
                    display_name: 'Donatur A',
                    amount: 500000,
                    is_alumni: true,
                    time_ago: '1 jam yang lalu',
                    message_doa: 'Semoga bermanfaat',
                    donor_email: 'rahasia@gmail.com',
                    donor_phone: '08123456789',
                    account_alias: 'BCA-123***456'
                  }
                ]
              }
            })
          };
        }
        return {
          status: 200,
          text: async () => JSON.stringify({ success: false, statusCode: 404, error: 'NOT_FOUND', message: 'Not found' })
        };
      },
      appsScriptUrl: testAppsScriptUrl,
      upstreamSecret: '',
      nodeEnv: 'production'
    });

    const progRes = await catalogProxy({ httpMethod: 'GET', path: '/api/programs' });
    assert.strictEqual(progRes.statusCode, 200);
    const progJson = JSON.parse(progRes.body);
    assert.strictEqual(progJson.data.length, 1, 'Inactive programs excluded');
    assert.strictEqual(progJson.data[0].internal_secret_note, undefined, 'Internal fields stripped by proxy');
    assert.strictEqual(upstreamUrls[0].method, 'GET');

    const postProgRes = await catalogProxy({ httpMethod: 'POST', path: '/api/programs' });
    assert.strictEqual(postProgRes.statusCode, 405);

    const badDetailRes = await catalogProxy({
      httpMethod: 'GET',
      path: '/api/program_detail',
      queryStringParameters: { id: '../bad<script>' }
    });
    assert.strictEqual(badDetailRes.statusCode, 400);

    const missingDetailRes = await catalogProxy({
      httpMethod: 'GET',
      path: '/api/program_detail',
      queryStringParameters: {}
    });
    assert.strictEqual(missingDetailRes.statusCode, 400);

    const okDetailRes = await catalogProxy({
      httpMethod: 'GET',
      path: '/api/program_detail',
      queryStringParameters: { id: 'PRG-001' }
    });
    assert.strictEqual(okDetailRes.statusCode, 200);
    const detailJson = JSON.parse(okDetailRes.body);
    const donor = detailJson.data.recent_donors[0];
    assert.strictEqual(donor.display_name, 'Donatur A');
    assert.strictEqual(donor.donor_email, undefined, 'PII email stripped');
    assert.strictEqual(donor.donor_phone, undefined, 'PII phone stripped');
    assert.strictEqual(donor.account_alias, undefined, 'Bank account alias stripped');

    const notFoundRes = await catalogProxy({
      httpMethod: 'GET',
      path: '/api/program_detail',
      queryStringParameters: { id: 'PRG-999' }
    });
    assert.strictEqual(notFoundRes.statusCode, 404);
  });

  console.log('\n======================================================');
  console.log('🧪 SUITE 3: STRICT WEBHOOK SECRET SEPARATION');
  console.log('======================================================');

  // Staging webhook handler without WEBHOOK_INGESTION_SECRET
  const stagingWebhookNoSecret = createWebhookHandler({
    fetchFn: mockFetch,
    appsScriptUrl: testAppsScriptUrl,
    upstreamSecret: testUpstreamSecret,
    nodeEnv: 'staging'
  });

  await testAsync('Staging: Missing WEBHOOK_INGESTION_SECRET returns 503 CONFIG_MISSING', async () => {
    const res = await stagingWebhookNoSecret({
      httpMethod: 'POST',
      headers: { 'x-webhook-secret': 'ANY_SECRET' },
      body: JSON.stringify({ amount: 500000 })
    });
    assert.strictEqual(res.statusCode, 503);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'CONFIG_MISSING');
  });

  // Staging webhook with WEBHOOK_INGESTION_SECRET configured
  const stagingWebhookConfigured = createWebhookHandler({
    fetchFn: mockFetch,
    appsScriptUrl: testAppsScriptUrl,
    clientSecret: 'dedicated_staging_ingestion_secret_123',
    upstreamSecret: testUpstreamSecret,
    nodeEnv: 'staging'
  });

  await testAsync('Staging: DASHBOARD_SECRET alone CANNOT authenticate webhook ingestion (401)', async () => {
    const res = await stagingWebhookConfigured({
      httpMethod: 'POST',
      headers: { 'x-webhook-secret': testClientSecret }, // sending DASHBOARD_SECRET
      body: JSON.stringify({ amount: 500000 })
    });
    assert.strictEqual(res.statusCode, 401);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'UNAUTHORIZED');
  });

  await testAsync('Staging: Valid WEBHOOK_INGESTION_SECRET succeeds with 201 Created', async () => {
    const res = await stagingWebhookConfigured({
      httpMethod: 'POST',
      headers: {
        'x-webhook-secret': 'dedicated_staging_ingestion_secret_123',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ amount: 500000, bank: 'BCA' })
    });
    assert.strictEqual(res.statusCode, 201);
  });

  await testAsync('Webhook response body and headers never leak internal WEBHOOK_SECRET_KEY', async () => {
    const res = await stagingWebhookConfigured({
      httpMethod: 'POST',
      headers: {
        'x-webhook-secret': 'dedicated_staging_ingestion_secret_123',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ amount: 500000, bank: 'BCA' })
    });
    const resStr = JSON.stringify(res);
    assert.strictEqual(resStr.includes(testUpstreamSecret), false);
  });

  // Development webhook handler (with fallback support for local unit tests)
  const devWebhook = createWebhookHandler({
    fetchFn: mockFetch,
    appsScriptUrl: testAppsScriptUrl,
    clientSecret: testClientSecret,
    upstreamSecret: testUpstreamSecret,
    nodeEnv: 'development'
  });

  await testAsync('Webhook OPTIONS preflight returns 200 OK', async () => {
    const res = await devWebhook({
      httpMethod: 'OPTIONS',
      headers: {}
    });
    assert.strictEqual(res.statusCode, 200);
  });

  await testAsync('Webhook GET request rejected with 405 Method Not Allowed', async () => {
    const res = await devWebhook({
      httpMethod: 'GET',
      headers: {}
    });
    assert.strictEqual(res.statusCode, 405);
  });

  await testAsync('Webhook missing secret returns 401 Unauthorized', async () => {
    const res = await devWebhook({
      httpMethod: 'POST',
      headers: {},
      body: JSON.stringify({ amount: 500000 })
    });
    assert.strictEqual(res.statusCode, 401);
  });

  await testAsync('Webhook duplicate detection returns 409 Conflict', async () => {
    const dupFetch = async () => ({
      status: 200,
      text: async () => JSON.stringify({ success: true, duplicate: true, message: 'DUPLICATE' })
    });
    const dupWebhook = createWebhookHandler({
      fetchFn: dupFetch,
      appsScriptUrl: testAppsScriptUrl,
      clientSecret: testClientSecret,
      upstreamSecret: testUpstreamSecret,
      nodeEnv: 'development'
    });

    const res = await dupWebhook({
      httpMethod: 'POST',
      headers: {
        'x-webhook-secret': testClientSecret,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ amount: 500000 })
    });
    assert.strictEqual(res.statusCode, 409);
  });

  console.log('\n======================================================');
  console.log('🧪 SUITE 4: FINANCIAL OPERATIONS & SERVER SECURITY BOUNDARY');
  console.log('======================================================');

  const donorToken = signSessionJwt({
    sub: 'USR-DONOR-1',
    token_version: 1
  }, testSessionSecret, 1800);

  const treasurerToken = signSessionJwt({
    sub: 'USR-TREAS-1',
    token_version: 1
  }, testSessionSecret, 1800);

  await testAsync('Financial mutation /api/v2/verify requires CSRF header X-Requested-With', async () => {
    const res = await devProxy({
      httpMethod: 'POST',
      path: '/api/v2/verify',
      headers: {
        cookie: `__Host-session=${treasurerToken}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ transaction_id: 'TX-1', new_status: 'VERIFIED' })
    });
    assert.strictEqual(res.statusCode, 403);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'CSRF_HEADER_MISSING');
  });

  await testAsync('Financial mutation /api/v2/verify rejects DONOR with 403 FORBIDDEN', async () => {
    const res = await devProxy({
      httpMethod: 'POST',
      path: '/api/v2/verify',
      headers: {
        cookie: `__Host-session=${donorToken}`,
        'x-requested-with': 'XMLHttpRequest',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ transaction_id: 'TX-1', new_status: 'VERIFIED' })
    });
    assert.strictEqual(res.statusCode, 403);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'FORBIDDEN');
  });

  await testAsync('Financial mutation /api/v2/verify succeeds with TREASURER role', async () => {
    const res = await devProxy({
      httpMethod: 'POST',
      path: '/api/v2/verify',
      headers: {
        cookie: `__Host-session=${treasurerToken}`,
        'x-requested-with': 'XMLHttpRequest',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ transaction_id: 'TX-1', new_status: 'VERIFIED' })
    });
    assert.strictEqual(res.statusCode, 200);
  });

  await testAsync('Server authorization cannot be bypassed by client-side confirm/prompt flags', async () => {
    const res = await devProxy({
      httpMethod: 'POST',
      path: '/api/v2/verify',
      headers: {
        cookie: `__Host-session=${donorToken}`,
        'x-requested-with': 'XMLHttpRequest',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        transaction_id: 'TX-1',
        new_status: 'VERIFIED',
        client_confirmed: true,
        user_confirmed: true,
        skip_backend_auth: true
      })
    });
    assert.strictEqual(res.statusCode, 403);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'FORBIDDEN');
  });

  console.log('\n======================================================');
  console.log('🧪 SUITE 5: MILESTONE 3.5.2 STAGING READINESS & SECURITY REMEDIATIONS');
  console.log('======================================================');

  // 1. NotificationService Server-Side Environment Guard
  function createNotificationSandbox(initialProps = {}) {
    const props = Object.assign({}, initialProps);
    const sentEmails = [];

    const sandbox = {
      console: console,
      Logger: { log: (...args) => {} },
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: (key) => (props[key] !== undefined ? props[key] : null),
          setProperty: (key, val) => { props[key] = String(val); }
        })
      },
      MailApp: {
        sendEmail: (opts) => { sentEmails.push(opts); }
      }
    };

    const context = vm.createContext(sandbox);
    const configCode = fs.readFileSync(path.join(__dirname, '../apps-script/Config.gs'), 'utf8');
    const notifCode = fs.readFileSync(path.join(__dirname, '../apps-script/NotificationService.gs'), 'utf8');
    vm.runInContext(configCode, context);
    vm.runInContext(notifCode, context);

    return { context, props, sentEmails };
  }

  test('NotificationService: TEST mode blocks operational email even if MANAGEMENT_EMAILS is set', () => {
    const { context, sentEmails } = createNotificationSandbox({
      APP_ENV: 'TEST',
      MANAGEMENT_EMAILS: 'admin-staging@example.org'
    });
    const res = context.NotificationService.notifyIncomingDonation({
      transaction_id: 'TX-TEST-1',
      bank: 'BCA',
      amount: 500000,
      description: 'Uji Donasi'
    });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.reason, 'ENVIRONMENT_PROHIBITED');
    assert.strictEqual(res.environment, 'TEST');
    assert.strictEqual(sentEmails.length, 0);
  });

  test('NotificationService: STAGING mode strictly blocks operational email (zero real emails)', () => {
    const { context, sentEmails } = createNotificationSandbox({
      APP_ENV: 'STAGING',
      MANAGEMENT_EMAILS: 'admin-staging@example.org'
    });
    const res = context.NotificationService.notifyIncomingDonation({
      transaction_id: 'TX-STG-1',
      bank: 'JAGO',
      amount: 100000,
      description: 'Uji Staging'
    });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.reason, 'ENVIRONMENT_PROHIBITED');
    assert.strictEqual(res.environment, 'STAGING');
    assert.strictEqual(sentEmails.length, 0);
  });

  test('NotificationService: missing or empty APP_ENV fails closed without sending email', () => {
    const { context, sentEmails } = createNotificationSandbox({
      APP_ENV: '',
      MANAGEMENT_EMAILS: 'admin-staging@example.org'
    });
    const res = context.NotificationService.notifyIncomingDonation({
      transaction_id: 'TX-EMPTY-1',
      bank: 'BRI',
      amount: 250000
    });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.reason, 'FAIL_CLOSED_MISSING_ENV');
    assert.strictEqual(sentEmails.length, 0);
  });

  test('NotificationService: unknown APP_ENV fails closed without sending email', () => {
    const { context, sentEmails } = createNotificationSandbox({
      APP_ENV: 'HACKED_ENV',
      MANAGEMENT_EMAILS: 'admin-staging@example.org'
    });
    const res = context.NotificationService.notifyIncomingDonation({
      transaction_id: 'TX-INV-1',
      bank: 'BRI',
      amount: 250000
    });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.reason, 'FAIL_CLOSED_INVALID_ENV');
    assert.strictEqual(sentEmails.length, 0);
  });

  test('NotificationService: PRODUCTION mode with empty MANAGEMENT_EMAILS safely skips email', () => {
    const { context, sentEmails } = createNotificationSandbox({
      APP_ENV: 'PRODUCTION',
      MANAGEMENT_EMAILS: ''
    });
    const res = context.NotificationService.notifyIncomingDonation({
      transaction_id: 'TX-PROD-1',
      bank: 'BCA',
      amount: 1000000
    });
    assert.strictEqual(res.success, false);
    assert.strictEqual(res.reason, 'MANAGEMENT_EMAILS not configured');
    assert.strictEqual(sentEmails.length, 0);
  });

  test('NotificationService: PRODUCTION mode with valid MANAGEMENT_EMAILS dispatches operational email', () => {
    const { context, sentEmails } = createNotificationSandbox({
      APP_ENV: 'PRODUCTION',
      MANAGEMENT_EMAILS: 'pengurus-prod@ikaupi.org'
    });
    const res = context.NotificationService.notifyIncomingDonation({
      transaction_id: 'TX-PROD-REAL-1',
      bank: 'BCA',
      amount: 1000000,
      description: 'Donasi Riil Beasiswa'
    });
    assert.strictEqual(res.success, true);
    assert.strictEqual(sentEmails.length, 1);
    assert.strictEqual(sentEmails[0].to, 'pengurus-prod@ikaupi.org');
    assert(sentEmails[0].subject.includes('[DONASI BARU]'));
  });

  // 2. Removal of Secrets from URLs in Netlify Proxy Handlers
  const capturedOutgoingRequests = [];
  const spyFetch = async (urlStr, options = {}) => {
    const urlObj = new URL(urlStr);
    capturedOutgoingRequests.push({
      urlStr,
      urlObj,
      method: (options.method || 'GET').toUpperCase(),
      headers: options.headers || {},
      body: options.body || ''
    });

    const action = urlObj.searchParams.get('action');
    if (action === 'summary') {
      return { status: 200, text: async () => JSON.stringify({ success: true, total_donations: 5000000 }) };
    }
    if (action === 'transactions') {
      return { status: 200, text: async () => JSON.stringify({ success: true, transactions: [] }) };
    }
    if (action === 'verify') {
      return { status: 200, text: async () => JSON.stringify({ success: true, transaction_id: 'TX-1', status: 'VERIFIED' }) };
    }
    if (action === 'webhook') {
      return { status: 201, text: async () => JSON.stringify({ success: true, duplicate: false, message: 'Recorded' }) };
    }
    return { status: 200, text: async () => JSON.stringify({ success: true }) };
  };

  const secretTestUpstream = 'super_secret_upstream_key_xyz_888';
  const spyProxyHandler = createProxyHandler({
    fetchFn: spyFetch,
    appsScriptUrl: 'https://script.google.com/macros/s/staging-test/exec',
    clientSecret: 'dash_sec_123',
    upstreamSecret: secretTestUpstream,
    sessionSecret: testSessionSecret,
    appsScriptClient: mockAppsScriptClient,
    nodeEnv: 'staging',
    allowLegacy: false
  });

  const spyWebhookHandler = createWebhookHandler({
    fetchFn: spyFetch,
    appsScriptUrl: 'https://script.google.com/macros/s/staging-test/exec',
    clientSecret: 'ingestion_secret_999',
    upstreamSecret: secretTestUpstream,
    nodeEnv: 'staging'
  });

  await testAsync('Outgoing v2_summary call transmits NO secrets in URL searchParams', async () => {
    capturedOutgoingRequests.length = 0;
    await spyProxyHandler({
      httpMethod: 'GET',
      path: '/api/v2/summary',
      headers: { cookie: `__Host-session=${treasurerToken}` }
    });
    assert.strictEqual(capturedOutgoingRequests.length, 1);
    const req = capturedOutgoingRequests[0];
    assert.strictEqual(req.urlObj.searchParams.has('api_key'), false);
    assert.strictEqual(req.urlStr.includes(secretTestUpstream), false);
    assert.strictEqual(req.method, 'POST');
    const parsedBody = JSON.parse(req.body);
    assert.strictEqual(parsedBody.action, 'summary');
    assert.strictEqual(parsedBody.gateway_secret, secretTestUpstream);
  });

  await testAsync('Outgoing v2_transactions call transmits NO secrets in URL searchParams', async () => {
    capturedOutgoingRequests.length = 0;
    await spyProxyHandler({
      httpMethod: 'GET',
      path: '/api/v2/transactions',
      headers: { cookie: `__Host-session=${treasurerToken}` }
    });
    assert.strictEqual(capturedOutgoingRequests.length, 1);
    const req = capturedOutgoingRequests[0];
    assert.strictEqual(req.urlObj.searchParams.has('api_key'), false);
    assert.strictEqual(req.urlStr.includes(secretTestUpstream), false);
    assert.strictEqual(req.method, 'POST');
    const parsedBody = JSON.parse(req.body);
    assert.strictEqual(parsedBody.action, 'transactions');
    assert.strictEqual(parsedBody.gateway_secret, secretTestUpstream);
  });

  await testAsync('Outgoing v2_verify call transmits NO secrets in URL searchParams', async () => {
    capturedOutgoingRequests.length = 0;
    await spyProxyHandler({
      httpMethod: 'POST',
      path: '/api/v2/verify',
      headers: {
        cookie: `__Host-session=${treasurerToken}`,
        'x-requested-with': 'XMLHttpRequest',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ transaction_id: 'TX-1', new_status: 'VERIFIED' })
    });
    assert.strictEqual(capturedOutgoingRequests.length, 1);
    const req = capturedOutgoingRequests[0];
    assert.strictEqual(req.urlObj.searchParams.has('api_key'), false);
    assert.strictEqual(req.urlStr.includes(secretTestUpstream), false);
    assert.strictEqual(req.method, 'POST');
    const parsedBody = JSON.parse(req.body);
    assert.strictEqual(parsedBody.action, 'verify');
    assert.strictEqual(parsedBody.gateway_secret, secretTestUpstream);
  });

  await testAsync('Outgoing webhook call transmits NO secrets in URL searchParams', async () => {
    capturedOutgoingRequests.length = 0;
    await spyWebhookHandler({
      httpMethod: 'POST',
      headers: { 'x-webhook-secret': 'ingestion_secret_999', 'content-type': 'application/json' },
      body: JSON.stringify({ bank: 'BCA', amount: 500000, transaction_type: 'CREDIT' })
    });
    assert.strictEqual(capturedOutgoingRequests.length, 1);
    const req = capturedOutgoingRequests[0];
    assert.strictEqual(req.urlObj.searchParams.has('api_key'), false);
    assert.strictEqual(req.urlStr.includes(secretTestUpstream), false);
    assert.strictEqual(req.method, 'POST');
    const parsedBody = JSON.parse(req.body);
    assert.strictEqual(parsedBody.action, 'webhook');
    assert.strictEqual(parsedBody.gateway_secret, secretTestUpstream);
  });

  // 3. Public Auth Config Gateway Endpoint (/api/auth/config)
  const authConfigHandler = createAuthGatewayHandler({
    googleClientId: 'staging-live-id-12345.apps.googleusercontent.com',
    sessionSecret: 'secret_session_jwt_32_bytes_hex_abc'
  });

  await testAsync('Public GET /api/auth/config returns configured Client ID without auth', async () => {
    const res = await authConfigHandler({
      httpMethod: 'GET',
      path: '/api/auth/config',
      headers: { origin: 'https://ika-donasi-staging.netlify.app' }
    });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.configured, true);
    assert.strictEqual(body.google_client_id, 'staging-live-id-12345.apps.googleusercontent.com');
  });

  await testAsync('Public GET /api/auth/config never leaks SESSION_SECRET or backend secrets', async () => {
    const res = await authConfigHandler({
      httpMethod: 'GET',
      path: '/api/auth/config',
      headers: {}
    });
    assert.strictEqual(res.body.includes('secret_session_jwt'), false);
    assert.strictEqual(res.body.includes('sessionSecret'), false);
    assert.strictEqual(res.body.includes('super_secret'), false);
  });

  await testAsync('Public GET /api/auth/config with placeholder or missing Client ID returns configured: false', async () => {
    const unconfiguredHandler = createAuthGatewayHandler({
      googleClientId: 'YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com',
      sessionSecret: 'secret_session_jwt_32_bytes_hex_abc'
    });
    const res = await unconfiguredHandler({
      httpMethod: 'GET',
      path: '/api/auth/config',
      headers: {}
    });
    assert.strictEqual(res.statusCode, 200);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.success, true);
    assert.strictEqual(body.configured, false);
    assert.strictEqual(body.google_client_id, '');
  });

  await testAsync('POST on /api/auth/config is rejected with HTTP 405 Method Not Allowed', async () => {
    const res = await authConfigHandler({
      httpMethod: 'POST',
      path: '/api/auth/config',
      headers: {}
    });
    assert.strictEqual(res.statusCode, 405);
    const body = JSON.parse(res.body);
    assert.strictEqual(body.error, 'METHOD_NOT_ALLOWED');
  });

  console.log('\n======================================================');
  console.log(`🏁 MILESTONE 3.4.1 & 3.4.3 SUMMARY: ${totalPassed} PASSED, ${totalFailed} FAILED`);
  console.log('======================================================');

  if (totalFailed > 0) {
    process.exit(1);
  }
})();
