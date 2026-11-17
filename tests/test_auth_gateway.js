/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * test_auth_gateway.js - Comprehensive Automated Tests for Milestone 3.2:
 * - Google ID Token Cryptographic Verification & Claims
 * - User Provisioning & Default DONOR Role Assignment
 * - Duplicate Email with Different Google Sub (Account Linking Safeguard)
 * - Session Management (HS256 JWT, __Host-session, Expiry)
 * - Online Session Validation & token_version Revocation
 * - Logout & Cookie Clearing
 * - CSRF Mitigation (X-Requested-With & SameSite) & Strict Origin CORS
 * - Anti-Spoofing (Stripping Client X-User-* Headers)
 * - Fail-Closed Backend Resilience & Zero Secret Leakage Invariants
 * - Apps Script Server-to-Server Internal Actions Authentication
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

let passed = 0;
let failed = 0;

function assert(condition, testName, detail = '') {
  if (condition) {
    console.log(`  \x1b[32m✔ PASS:\x1b[0m ${testName}`);
    passed++;
  } else {
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${testName} ${detail ? '-> ' + detail : ''}`);
    failed++;
  }
}

// ----------------------------------------------------------------------------
// LOAD MODULES UNDER TEST
// ----------------------------------------------------------------------------
const {
  verifyGoogleIdToken,
  validateGoogleClaims
} = require('../netlify/functions/lib/google-verifier');

const {
  signSessionJwt,
  verifySessionJwt,
  base64UrlEncode
} = require('../netlify/functions/lib/jwt-session');

const {
  getHeader,
  isAllowedOrigin,
  getCorsHeaders,
  validateCsrf,
  parseCookies,
  serializeSessionCookie,
  clearSessionCookie,
  sanitizePublicUser,
  SESSION_COOKIE_NAME
} = require('../netlify/functions/lib/security');

const {
  AppsScriptClient
} = require('../netlify/functions/lib/apps-script-client');

const {
  ROLES,
  PERMISSIONS,
  hasPermission,
  hasAnyRole,
  authorizeSession
} = require('../netlify/functions/lib/rbac');

const {
  createHandler
} = require('../netlify/functions/auth-gateway');

const {
  createHandler: createProxyHandler
} = require('../netlify/functions/api-proxy');

// ----------------------------------------------------------------------------
// APPS SCRIPT SANDBOX SETUP (FOR INTERNAL GATEWAY ACTIONS TEST)
// ----------------------------------------------------------------------------
function createMockSpreadsheet() {
  const sheets = {};

  class MockRange {
    constructor(sheet, row, col, numRows, numCols) {
      this.sheet = sheet;
      this.row = row;
      this.col = col;
      this.numRows = numRows;
      this.numCols = numCols;
    }
    getValues() {
      const result = [];
      for (let r = 0; r < this.numRows; r++) {
        const rowIdx = this.row - 1 + r;
        const rowData = this.sheet.rows[rowIdx] || [];
        const slice = [];
        for (let c = 0; c < this.numCols; c++) {
          const colIdx = this.col - 1 + c;
          slice.push(rowData[colIdx] !== undefined ? rowData[colIdx] : '');
        }
        result.push(slice);
      }
      return result;
    }
    getValue() {
      const vals = this.getValues();
      return vals[0] ? vals[0][0] : '';
    }
    setValues(values) {
      for (let r = 0; r < values.length; r++) {
        const rowIdx = this.row - 1 + r;
        if (!this.sheet.rows[rowIdx]) this.sheet.rows[rowIdx] = [];
        for (let c = 0; c < values[r].length; c++) {
          const colIdx = this.col - 1 + c;
          this.sheet.rows[rowIdx][colIdx] = values[r][c];
        }
      }
      return this;
    }
    setValue(val) {
      return this.setValues([[val]]);
    }
    setNumberFormat() { return this; }
    setFontWeight() { return this; }
    setFontColor() { return this; }
    setBackground() { return this; }
    setHorizontalAlignment() { return this; }
  }

  class MockSheet {
    constructor(name) {
      this.name = name;
      this.rows = [];
      this.frozenRows = 0;
      this.columnWidths = {};
    }
    getLastRow() { return this.rows.length; }
    getRange(row, col, numRows = 1, numCols = 1) {
      return new MockRange(this, row, col, numRows, numCols);
    }
    appendRow(rowValues) { this.rows.push([...rowValues]); }
    setFrozenRows(n) { this.frozenRows = n; }
    setColumnWidth(col, width) { this.columnWidths[col] = width; }
  }

  return {
    sheets,
    getSheetByName(name) { return sheets[name] || null; },
    insertSheet(name) {
      sheets[name] = new MockSheet(name);
      return sheets[name];
    },
    getAllSheetNames() { return Object.keys(sheets); }
  };
}

const mockSS = createMockSpreadsheet();
const mockProperties = {
  APP_ENV: 'TEST',
  SPREADSHEET_ID_TEST: 'MOCK_TEST_SPREADSHEET_ID',
  WEBHOOK_SECRET_KEY: 'test_upstream_webhook_secret_key_999',
  INITIAL_ADMIN_ALLOWLIST: 'superadmin@ikaupi.org'
};

const gasSandbox = {
  console: console,
  Logger: { log: () => {} },
  Date: Date,
  Math: Math,
  String: String,
  Number: Number,
  parseFloat: parseFloat,
  parseInt: parseInt,
  isNaN: isNaN,
  isFinite: isFinite,
  Boolean: Boolean,
  JSON: JSON,
  RegExp: RegExp,
  Array: Array,
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (key) => mockProperties[key] || null,
      setProperty: (key, val) => { mockProperties[key] = String(val); },
      deleteProperty: (key) => { delete mockProperties[key]; }
    })
  },
  SpreadsheetApp: {
    openById: () => mockSS,
    getActiveSpreadsheet: () => mockSS
  },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput: (content) => {
      let mime = '';
      return {
        _content: content,
        getContent: () => content,
        setMimeType: (m) => { mime = m; },
        getMimeType: () => mime
      };
    }
  },
  LockService: {
    getScriptLock: () => ({
      tryLock: () => true,
      waitLock: () => {},
      releaseLock: () => {},
      hasLock: () => true
    })
  }
};

vm.createContext(gasSandbox);

function loadGs(filename) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', filename), 'utf8');
  vm.runInContext(code, gasSandbox);
}

loadGs('Config.gs');
loadGs('SpreadsheetService.gs');
loadGs('UserService.gs');
loadGs('WebhookService.gs');
loadGs('Code.gs');

// Initialize database with 11 tabs
gasSandbox.SpreadsheetService.setupExtendedDatabase('TEST');

// In-Memory Mock AppsScript Client directly calling gasSandbox.doPost
function createMockAppsScriptClient() {
  const client = new AppsScriptClient({
    appsScriptUrl: 'https://script.google.com/macros/s/test/exec',
    webhookSecretKey: 'test_upstream_webhook_secret_key_999'
  });

  client._postAction = async function(action, data = {}) {
    if (!this.appsScriptUrl || !this.webhookSecretKey) {
      return { success: false, statusCode: 503, error: 'CONFIG_MISSING' };
    }

    const postPayload = {
      action: action,
      gateway_secret: this.webhookSecretKey,
      ...data
    };

    const e = {
      parameter: {},
      postData: {
        contents: JSON.stringify(postPayload)
      }
    };

    const output = gasSandbox.doPost(e);
    return JSON.parse(output.getContent());
  };

  return client;
}

// ----------------------------------------------------------------------------
// TEST SUITES RUNNER
// ----------------------------------------------------------------------------
async function runAllTests() {

  console.log('======================================================');
  console.log('🧪 SUITE 1: GOOGLE ID TOKEN VERIFICATION & CLAIMS');
  console.log('======================================================');

  const CLIENT_ID = 'test-client-id-12345.apps.googleusercontent.com';

  // 1. Valid Google Token with verified email
  const validPayload = {
    sub: 'google-sub-user-001',
    email: 'Ahmad.Fauzi@UPI.EDU',
    email_verified: true,
    aud: CLIENT_ID,
    iss: 'https://accounts.google.com',
    exp: Math.floor(Date.now() / 1000) + 3600,
    name: 'Ahmad Fauzi',
    picture: 'https://lh3.googleusercontent.com/photo1'
  };

  const validRes = validateGoogleClaims(validPayload, CLIENT_ID);
  assert(validRes.valid === true, 'Valid Google token passes verification');
  assert(validRes.payload.sub === 'google-sub-user-001', 'Extracts stable sub identifier');
  assert(validRes.payload.email === 'ahmad.fauzi@upi.edu', 'Email normalized to lowercase');
  assert(validRes.payload.name === 'Ahmad Fauzi', 'Extracts name');

  // 2. Token signature invalid
  const sigFailVerifier = async () => {
    const err = new Error('Invalid signature on Google ID Token');
    err.code = 'INVALID_SIGNATURE';
    throw err;
  };
  const sigFailRes = await verifyGoogleIdToken('invalid.sig.token', CLIENT_ID, { verifyIdTokenFn: sigFailVerifier });
  assert(sigFailRes.valid === false, 'Invalid signature rejected');
  assert(sigFailRes.statusCode === 401, 'Invalid signature returns HTTP 401');
  assert(sigFailRes.error === 'INVALID_SIGNATURE', 'Error code is INVALID_SIGNATURE');

  // 3. Expired Google token
  const expiredPayload = {
    ...validPayload,
    exp: Math.floor(Date.now() / 1000) - 300 // expired 5 minutes ago
  };
  const expRes = validateGoogleClaims(expiredPayload, CLIENT_ID);
  assert(expRes.valid === false, 'Expired Google token rejected');
  assert(expRes.error === 'TOKEN_EXPIRED', 'Error code is TOKEN_EXPIRED');

  // 4. Audience mismatch
  const wrongAudPayload = {
    ...validPayload,
    aud: 'wrong-client-id.apps.googleusercontent.com'
  };
  const audRes = validateGoogleClaims(wrongAudPayload, CLIENT_ID);
  assert(audRes.valid === false, 'Mismatched audience rejected');
  assert(audRes.error === 'AUDIENCE_MISMATCH', 'Error code is AUDIENCE_MISMATCH');

  // 5. Invalid issuer
  const wrongIssPayload = {
    ...validPayload,
    iss: 'https://evil-issuer.com'
  };
  const issRes = validateGoogleClaims(wrongIssPayload, CLIENT_ID);
  assert(issRes.valid === false, 'Untrusted issuer rejected');
  assert(issRes.error === 'INVALID_ISSUER', 'Error code is INVALID_ISSUER');

  // 6. Email not verified
  const unverifiedEmailPayload = {
    ...validPayload,
    email_verified: false
  };
  const unverRes = validateGoogleClaims(unverifiedEmailPayload, CLIENT_ID);
  assert(unverRes.valid === false, 'Unverified email is rejected');
  assert(unverRes.statusCode === 403, 'Unverified email returns 403 Forbidden');
  assert(unverRes.error === 'EMAIL_NOT_VERIFIED', 'Error code is EMAIL_NOT_VERIFIED');


  console.log('\n======================================================');
  console.log('🧪 SUITE 2: USER PROVISIONING & IDENTITY LIFECYCLE');
  console.log('======================================================');

  const mockAppsScript = createMockAppsScriptClient();
  const SESSION_SECRET = 'test-session-secret-key-32-bytes-long-123456';

  const mockTokenVerifier = async (token) => {
    if (token === 'VALID_USER_NEW_TOKEN') {
      return {
        valid: true,
        payload: {
          sub: 'google-sub-new-001',
          email: 'ratna.dewi@upi.edu',
          name: 'Ratna Dewi',
          picture: 'https://lh3.google/photo2'
        }
      };
    }
    if (token === 'VALID_USER_EXISTING_TOKEN') {
      return {
        valid: true,
        payload: {
          sub: 'google-sub-new-001',
          email: 'ratna.dewi@upi.edu',
          name: 'Ratna Dewi',
          picture: 'https://lh3.google/photo2'
        }
      };
    }
    if (token === 'VALID_USER_CONFLICT_EMAIL_TOKEN') {
      return {
        valid: true,
        payload: {
          sub: 'google-sub-different-attacker-999',
          email: 'ratna.dewi@upi.edu', // Same email, different sub!
          name: 'Attacker'
        }
      };
    }
    if (token === 'VALID_USER_SUSPENDED_TOKEN') {
      return {
        valid: true,
        payload: {
          sub: 'google-sub-suspended-001',
          email: 'suspended.user@upi.edu',
          name: 'Suspended User'
        }
      };
    }
    if (token === 'VALID_USER_SPOOF_TOKEN') {
      return {
        valid: true,
        payload: {
          sub: 'google-sub-spoof-tester',
          email: 'spoof.test@upi.edu',
          name: 'Spoof Tester'
        }
      };
    }
    return { valid: false, error: 'UNKNOWN_TEST_TOKEN' };
  };

  const handler = createHandler({
    appsScriptClient: mockAppsScript,
    verifyGoogleIdToken: mockTokenVerifier,
    googleClientId: CLIENT_ID,
    sessionSecret: SESSION_SECRET
  });

  // 7. New user provisioning with default DONOR role
  const newLoginEvent = {
    httpMethod: 'POST',
    path: '/api/auth/google',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest'
    },
    body: JSON.stringify({ credential: 'VALID_USER_NEW_TOKEN' })
  };

  const newLoginRes = await handler(newLoginEvent);
  assert(newLoginRes.statusCode === 200, 'New user login succeeds with HTTP 200');
  const newLoginBody = JSON.parse(newLoginRes.body);
  assert(newLoginBody.success === true, 'Response body success is true');
  assert(newLoginBody.user && newLoginBody.user.email === 'ratna.dewi@upi.edu', 'Returns user email');
  assert(newLoginBody.user.roles.includes('DONOR'), 'New user receives default DONOR role');
  assert(newLoginRes.headers['Set-Cookie'] && newLoginRes.headers['Set-Cookie'].includes(SESSION_COOKIE_NAME), 'Set-Cookie header includes __Host-session');

  // 8. Existing user login returns existing profile & roles
  const existLoginRes = await handler(newLoginEvent);
  assert(existLoginRes.statusCode === 200, 'Existing user login succeeds with HTTP 200');
  const existLoginBody = JSON.parse(existLoginRes.body);
  assert(existLoginBody.user.user_id === newLoginBody.user.user_id, 'Existing user keeps identical user_id');
  assert(existLoginBody.user.roles.includes('DONOR'), 'Existing user keeps DONOR role');

  // 9. Duplicate email with different Google sub (Account linking safeguard)
  const conflictLoginEvent = {
    httpMethod: 'POST',
    path: '/api/auth/google',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest'
    },
    body: JSON.stringify({ credential: 'VALID_USER_CONFLICT_EMAIL_TOKEN' })
  };

  const conflictLoginRes = await handler(conflictLoginEvent);
  assert(conflictLoginRes.statusCode === 409, 'Duplicate email with distinct Google sub returns HTTP 409 Conflict');
  const conflictBody = JSON.parse(conflictLoginRes.body);
  assert(conflictBody.error === 'ACCOUNT_LINKING_REQUIRED', 'Error code is ACCOUNT_LINKING_REQUIRED');

  // 10. Suspended / Inactive account rejected from login
  // First provision user, then suspend via Apps Script
  const suspUserRes = gasSandbox.UserService.createUser({
    google_sub: 'google-sub-suspended-001',
    email: 'suspended.user@upi.edu',
    display_name: 'Suspended User'
  }, 'TEST');
  gasSandbox.UserService.updateUserStatus(suspUserRes.user.user_id, 'SUSPENDED', 'ADMIN_TEST', 'TEST');

  const suspLoginEvent = {
    httpMethod: 'POST',
    path: '/api/auth/google',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest'
    },
    body: JSON.stringify({ credential: 'VALID_USER_SUSPENDED_TOKEN' })
  };

  const suspLoginRes = await handler(suspLoginEvent);
  assert(suspLoginRes.statusCode === 403, 'Suspended account login is rejected with HTTP 403 Forbidden');
  const suspBody = JSON.parse(suspLoginRes.body);
  assert(suspBody.error === 'ACCOUNT_DISABLED', 'Error code is ACCOUNT_DISABLED');

  // 11. Role default DONOR; ADMIN / TREASURER / EXECUTIVE never granted automatically
  assert(!newLoginBody.user.roles.includes('ADMIN'), 'ADMIN role is NOT granted automatically');
  assert(!newLoginBody.user.roles.includes('TREASURER'), 'TREASURER role is NOT granted automatically');
  assert(!newLoginBody.user.roles.includes('EXECUTIVE'), 'EXECUTIVE role is NOT granted automatically');


  console.log('\n======================================================');
  console.log('🧪 SUITE 3: SESSION JWT & COOKIE MANAGEMENT');
  console.log('======================================================');

  // 12. Valid session JWT signing and verification
  const sessionPayload = {
    sub: 'USR-TEST-001',
    token_version: 1
  };
  const token = signSessionJwt(sessionPayload, SESSION_SECRET, 1800);
  assert(typeof token === 'string' && token.split('.').length === 3, 'signSessionJwt generates 3-part JWT');

  const verifyRes = verifySessionJwt(token, SESSION_SECRET);
  assert(verifyRes.valid === true, 'verifySessionJwt verifies signed token');
  assert(verifyRes.payload.sub === 'USR-TEST-001', 'Extracts subject from session token');
  assert(verifyRes.payload.token_version === 1, 'Extracts token_version from session token');
  assert(typeof verifyRes.payload.exp === 'number', 'Payload has numeric exp claim');

  // 13. Expired session JWT rejected
  const expiredSessionToken = signSessionJwt(sessionPayload, SESSION_SECRET, -60); // expired 60s ago
  const expSessionRes = verifySessionJwt(expiredSessionToken, SESSION_SECRET);
  assert(expSessionRes.valid === false, 'Expired session token rejected');
  assert(expSessionRes.error === 'TOKEN_EXPIRED', 'Error code is TOKEN_EXPIRED');

  // 14. Cookie serialization
  const cookieStr = serializeSessionCookie(token, { secure: true, maxAge: 1800 });
  assert(cookieStr.includes('__Host-session='), 'Cookie has __Host- prefix');
  assert(cookieStr.includes('HttpOnly'), 'Cookie has HttpOnly flag');
  assert(cookieStr.includes('Secure'), 'Cookie has Secure flag');
  assert(cookieStr.includes('SameSite=Lax'), 'Cookie has SameSite=Lax flag');
  assert(cookieStr.includes('Path=/'), 'Cookie has Path=/ flag');
  assert(cookieStr.includes('Max-Age=1800'), 'Cookie has Max-Age=1800');

  // 15. Logout clears cookie
  const clearCookieStr = clearSessionCookie({ secure: true });
  assert(clearCookieStr.includes('Max-Age=0'), 'Clear cookie sets Max-Age=0');
  assert(clearCookieStr.includes('Expires=Thu, 01 Jan 1970'), 'Clear cookie sets past expiration');


  console.log('\n======================================================');
  console.log('🧪 SUITE 4: SESSION REVOCATION & STATUS VALIDATION (/api/auth/me)');
  console.log('======================================================');

  // 16. Valid active session returns fresh profile via /api/auth/me
  const activeUserId = newLoginBody.user.user_id;
  const activeSessionToken = signSessionJwt({
    sub: activeUserId,
    token_version: 1
  }, SESSION_SECRET, 1800);

  const meEvent = {
    httpMethod: 'GET',
    path: '/api/auth/me',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      cookie: `${SESSION_COOKIE_NAME}=${activeSessionToken}`
    }
  };

  const meRes = await handler(meEvent);
  assert(meRes.statusCode === 200, '/api/auth/me returns HTTP 200 OK for valid session');
  const meBody = JSON.parse(meRes.body);
  assert(meBody.success === true, 'Response success is true');
  assert(meBody.user.user_id === activeUserId, 'Returns current user identity');
  assert(meBody.user.roles.includes('DONOR'), 'Returns active roles');

  // 17. Token version mismatch (Revocation triggered)
  // Simulate administrator revoking or assigning role in Apps Script, incrementing token_version to 2
  gasSandbox.UserService.assignUserRole(activeUserId, 'TREASURER', 'SYSTEM_ADMIN', 'TEST');
  // At this point, DB token_version = 2, but client session has token_version = 1

  const revokedSessionEvent = {
    httpMethod: 'GET',
    path: '/api/auth/me',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      cookie: `${SESSION_COOKIE_NAME}=${activeSessionToken}` // Has token_version = 1
    }
  };

  const revokedRes = await handler(revokedSessionEvent);
  assert(revokedRes.statusCode === 401, 'Outdated token_version is rejected with HTTP 401 Unauthorized');
  const revokedBody = JSON.parse(revokedRes.body);
  assert(revokedBody.error === 'SESSION_REVOKED', 'Error code is SESSION_REVOKED');
  assert(revokedRes.headers['Set-Cookie'] && revokedRes.headers['Set-Cookie'].includes('Max-Age=0'), 'Revocation clears session cookie in browser');

  // 18. Suspended account during /api/auth/me is blocked
  // Suspend the user in DB
  gasSandbox.UserService.updateUserStatus(activeUserId, 'SUSPENDED', 'SYSTEM_ADMIN', 'TEST');
  // Current DB token_version is now 3
  const newSessionForSusp = signSessionJwt({
    sub: activeUserId,
    token_version: 3
  }, SESSION_SECRET, 1800);

  const suspendedMeEvent = {
    httpMethod: 'GET',
    path: '/api/auth/me',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      cookie: `${SESSION_COOKIE_NAME}=${newSessionForSusp}`
    }
  };

  const suspendedMeRes = await handler(suspendedMeEvent);
  assert(suspendedMeRes.statusCode === 403, 'Suspended account on /api/auth/me returns HTTP 403 Forbidden');
  const suspendedMeBody = JSON.parse(suspendedMeRes.body);
  assert(suspendedMeBody.error === 'ACCOUNT_DISABLED', 'Error code is ACCOUNT_DISABLED');

  // 19. Logout endpoint clears cookie
  const logoutEvent = {
    httpMethod: 'POST',
    path: '/api/auth/logout',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest'
    }
  };

  const logoutRes = await handler(logoutEvent);
  assert(logoutRes.statusCode === 200, '/api/auth/logout returns HTTP 200 OK');
  assert(logoutRes.headers['Set-Cookie'] && logoutRes.headers['Set-Cookie'].includes('Max-Age=0'), 'Logout sends Max-Age=0 clearing cookie');


  console.log('\n======================================================');
  console.log('🧪 SUITE 5: CSRF, CORS & TRANSPORT SECURITY');
  console.log('======================================================');

  // 20. Untrusted origin rejected with 403 INVALID_ORIGIN on mutation
  const evilOriginEvent = {
    httpMethod: 'POST',
    path: '/api/auth/google',
    headers: {
      origin: 'https://attacker-phishing-site.com',
      'x-requested-with': 'XMLHttpRequest'
    },
    body: JSON.stringify({ credential: 'VALID_USER_NEW_TOKEN' })
  };

  const evilOriginRes = await handler(evilOriginEvent);
  assert(evilOriginRes.statusCode === 403, 'Untrusted Origin rejected with HTTP 403');
  const evilBody = JSON.parse(evilOriginRes.body);
  assert(evilBody.error === 'INVALID_ORIGIN', 'Error code is INVALID_ORIGIN');

  // 21. Missing X-Requested-With header on cookie request rejected with 403 CSRF_HEADER_MISSING
  const noCsrfHeaderEvent = {
    httpMethod: 'POST',
    path: '/api/auth/logout',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      cookie: `${SESSION_COOKIE_NAME}=any-token`
      // Notice: x-requested-with is omitted!
    }
  };

  const noCsrfRes = await handler(noCsrfHeaderEvent);
  assert(noCsrfRes.statusCode === 403, 'Missing X-Requested-With header on cookie request returns 403');
  const noCsrfBody = JSON.parse(noCsrfRes.body);
  assert(noCsrfBody.error === 'CSRF_HEADER_MISSING', 'Error code is CSRF_HEADER_MISSING');

  // 22. Valid origin and valid CSRF header accepted
  const allowedOrigins = ['https://donasi.ikaupi.org', 'https://ika-donasi-staging.netlify.app', 'http://localhost:8888'];
  for (const o of allowedOrigins) {
    assert(isAllowedOrigin(o), `Origin ${o} is verified in allowlist`);
  }

  // 23. Browser-injected X-User-Id / X-User-Roles spoofed headers are stripped and ignored
  const spoofAttemptEvent = {
    httpMethod: 'POST',
    path: '/api/auth/google',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest',
      'x-user-id': 'USR-ADMIN-SUPERUSER',
      'x-user-roles': 'ADMIN,TREASURER'
    },
    body: JSON.stringify({ credential: 'VALID_USER_SPOOF_TOKEN' })
  };

  const spoofRes = await handler(spoofAttemptEvent);
  const spoofBody = JSON.parse(spoofRes.body);
  assert(!spoofBody.user.roles.includes('ADMIN'), 'Spoofed X-User-Roles header completely ignored');
  assert(spoofBody.user.user_id !== 'USR-ADMIN-SUPERUSER', 'Spoofed X-User-Id header completely ignored');


  console.log('\n======================================================');
  console.log('🧪 SUITE 6: FAIL-CLOSED BACKEND RESILIENCE & ZERO LEAKS');
  console.log('======================================================');

  // 24. Apps Script unreachable returns 502 BAD_GATEWAY (Fail-Closed)
  const failingAppsScript = new AppsScriptClient({
    appsScriptUrl: 'https://script.google.com/macros/s/unreachable/exec',
    webhookSecretKey: 'key_123',
    fetchFn: async () => {
      throw new Error('ECONNREFUSED: Apps Script network unreachable');
    }
  });

  const failingHandler = createHandler({
    appsScriptClient: failingAppsScript,
    verifyGoogleIdToken: mockTokenVerifier,
    googleClientId: CLIENT_ID,
    sessionSecret: SESSION_SECRET
  });

  const failRes = await failingHandler(newLoginEvent);
  assert(failRes.statusCode === 502, 'Unreachable backend fails closed with HTTP 502');
  const failBody = JSON.parse(failRes.body);
  assert(failBody.error === 'APPS_SCRIPT_UNREACHABLE' || failBody.error === 'PROVISIONING_FAILED', 'Error code indicates gateway failure');

  // 25. Missing server configuration fails safely
  const unconfiguredHandler = createHandler({
    appsScriptClient: mockAppsScript,
    verifyGoogleIdToken: mockTokenVerifier,
    googleClientId: CLIENT_ID,
    sessionSecret: '' // Empty secret
  });

  const unconfRes = await unconfiguredHandler(newLoginEvent);
  assert(unconfRes.statusCode === 503, 'Missing SESSION_SECRET returns HTTP 503');
  const unconfBody = JSON.parse(unconfRes.body);
  assert(unconfBody.error === 'CONFIG_MISSING', 'Error code is CONFIG_MISSING');

  // 26. Responses strictly NEVER leak secrets, ID tokens, or internal token_version
  const responseStrings = [
    newLoginRes.body,
    meRes.body,
    logoutRes.body,
    revokedRes.body,
    failRes.body
  ];

  for (const resp of responseStrings) {
    assert(!resp.includes(SESSION_SECRET), 'Response body does NOT leak SESSION_SECRET');
    assert(!resp.includes('test_upstream_webhook_secret_key_999'), 'Response body does NOT leak WEBHOOK_SECRET_KEY');
    assert(!resp.includes('VALID_USER_NEW_TOKEN'), 'Response body does NOT leak Google ID Token');
  }


  console.log('\n======================================================');
  console.log('🧪 SUITE 7: APPS SCRIPT INTERNAL GATEWAY ACTIONS');
  console.log('======================================================');

  // 27. Apps Script doPost accepts auth_get_user_by_sub with gateway_secret in POST body
  const authSubEvent = {
    parameter: {},
    postData: {
      contents: JSON.stringify({
        action: 'auth_get_user_by_sub',
        gateway_secret: 'test_upstream_webhook_secret_key_999',
        google_sub: 'google-sub-new-001'
      })
    }
  };

  const authSubOutput = gasSandbox.doPost(authSubEvent);
  const authSubData = JSON.parse(authSubOutput.getContent());
  assert(authSubData.success === true, 'Apps Script doPost processes auth_get_user_by_sub');
  assert(authSubData.user && authSubData.user.google_sub === 'google-sub-new-001', 'Returns matching user record');

  // 28. Apps Script doPost rejects internal action without gateway_secret (401 UNAUTHORIZED)
  const noSecretEvent = {
    parameter: {},
    postData: {
      contents: JSON.stringify({
        action: 'auth_get_user_by_sub',
        google_sub: 'google-sub-new-001'
        // gateway_secret omitted!
      })
    }
  };

  const noSecretOutput = gasSandbox.doPost(noSecretEvent);
  const noSecretData = JSON.parse(noSecretOutput.getContent());
  assert(noSecretData.success === false, 'Internal action without gateway_secret is rejected');
  assert(noSecretData.statusCode === 401, 'Returns HTTP 401 Unauthorized');
  assert(noSecretData.error === 'UNAUTHORIZED', 'Error code is UNAUTHORIZED');

  // 29. Apps Script doPost rejects invalid gateway_secret (401 UNAUTHORIZED)
  const badSecretEvent = {
    parameter: {},
    postData: {
      contents: JSON.stringify({
        action: 'auth_get_user_by_sub',
        gateway_secret: 'wrong_hacker_secret',
        google_sub: 'google-sub-new-001'
      })
    }
  };

  const badSecretOutput = gasSandbox.doPost(badSecretEvent);
  const badSecretData = JSON.parse(badSecretOutput.getContent());
  assert(badSecretData.success === false, 'Internal action with invalid gateway_secret is rejected');
  assert(badSecretData.statusCode === 401, 'Returns HTTP 401 Unauthorized');

  // 30. Apps Script auth_get_status returns accurate token_version and account_status
  const authStatusEvent = {
    parameter: {},
    postData: {
      contents: JSON.stringify({
        action: 'auth_get_status',
        gateway_secret: 'test_upstream_webhook_secret_key_999',
        user_id: activeUserId
      })
    }
  };

  const authStatusOutput = gasSandbox.doPost(authStatusEvent);
  const authStatusData = JSON.parse(authStatusOutput.getContent());
  assert(authStatusData.success === true, 'auth_get_status succeeds for valid user');
  assert(authStatusData.user_id === activeUserId, 'Returns correct user_id');
  assert(typeof authStatusData.token_version === 'number', 'Returns numeric token_version');
  assert(typeof authStatusData.account_status === 'string', 'Returns string account_status');


  console.log('\n======================================================');
  console.log('🧪 SUITE 8: SESSION COOKIE ATTRIBUTES & LOGOUT INTEGRITY (M-3.2.1)');
  console.log('======================================================');

  // 31. Cookie __Host- prefix compliance: strictly NO Domain attribute
  const testCookie = serializeSessionCookie('dummy-token-jwt', { secure: true, maxAge: 1800 });
  assert(!testCookie.toLowerCase().includes('domain='), 'Cookie strictly does NOT contain Domain attribute (RFC 6265bis __Host- requirement)');
  assert(testCookie.includes('Path=/'), 'Cookie has Path=/ attribute');
  assert(testCookie.includes('HttpOnly'), 'Cookie has HttpOnly attribute');
  assert(testCookie.includes('Secure'), 'Cookie has Secure attribute');
  assert(testCookie.includes('SameSite=Lax'), 'Cookie has SameSite=Lax attribute');

  // 32. Logout clearing cookie attributes are strictly consistent with session cookie
  const logoutCookie = clearSessionCookie({ secure: true });
  assert(!logoutCookie.toLowerCase().includes('domain='), 'Logout cookie strictly does NOT contain Domain attribute');
  assert(logoutCookie.includes('Path=/'), 'Logout cookie has identical Path=/ attribute');
  assert(logoutCookie.includes('HttpOnly'), 'Logout cookie has HttpOnly attribute');
  assert(logoutCookie.includes('Secure'), 'Logout cookie has Secure attribute');
  assert(logoutCookie.includes('SameSite=Lax'), 'Logout cookie has SameSite=Lax attribute');
  assert(logoutCookie.includes('Max-Age=0'), 'Logout cookie has Max-Age=0 attribute');
  assert(logoutCookie.includes('Expires='), 'Logout cookie has Expires in the past');


  console.log('\n======================================================');
  console.log('🧪 SUITE 9: HTTP METHOD & PAYLOAD SIZE HARDENING (M-3.2.1)');
  console.log('======================================================');

  // 33. Method enforcement on /api/auth/google
  const getGoogleEvent = {
    httpMethod: 'GET',
    path: '/api/auth/google',
    headers: { origin: 'https://donasi.ikaupi.org' }
  };
  const getGoogleRes = await handler(getGoogleEvent);
  assert(getGoogleRes.statusCode === 405, 'GET on /api/auth/google returns HTTP 405 Method Not Allowed');

  // 34. Method enforcement on /api/auth/me
  const postMeEvent = {
    httpMethod: 'POST',
    path: '/api/auth/me',
    headers: { origin: 'https://donasi.ikaupi.org', 'x-requested-with': 'XMLHttpRequest' }
  };
  const postMeRes = await handler(postMeEvent);
  assert(postMeRes.statusCode === 405, 'POST on /api/auth/me returns HTTP 405 Method Not Allowed');

  // 35. Method enforcement on /api/auth/logout
  const getLogoutEvent = {
    httpMethod: 'GET',
    path: '/api/auth/logout',
    headers: { origin: 'https://donasi.ikaupi.org' }
  };
  const getLogoutRes = await handler(getLogoutEvent);
  assert(getLogoutRes.statusCode === 405, 'GET on /api/auth/logout returns HTTP 405 Method Not Allowed');

  // 36. Payload size limit (DoS defense)
  const hugeBody = JSON.stringify({ credential: 'X'.repeat(70000) }); // > 64KB
  const hugePayloadEvent = {
    httpMethod: 'POST',
    path: '/api/auth/google',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest'
    },
    body: hugeBody
  };
  const hugeRes = await handler(hugePayloadEvent);
  assert(hugeRes.statusCode === 413, 'Payload exceeding 64KB rejected with HTTP 413 Payload Too Large');
  const hugeResData = JSON.parse(hugeRes.body);
  assert(hugeResData.error === 'PAYLOAD_TOO_LARGE', 'Error code is PAYLOAD_TOO_LARGE');


  console.log('\n======================================================');
  console.log('🧪 SUITE 10: CSRF & ORIGIN EDGE CASES (M-3.2.1)');
  console.log('======================================================');

  // 37. Origin null rejected
  const nullOriginEvent = {
    httpMethod: 'POST',
    path: '/api/auth/google',
    headers: {
      origin: 'null',
      'x-requested-with': 'XMLHttpRequest'
    },
    body: JSON.stringify({ credential: 'VALID_USER_SPOOF_TOKEN' })
  };
  const nullOriginRes = await handler(nullOriginEvent);
  assert(nullOriginRes.statusCode === 403, 'Origin null is rejected with HTTP 403 Forbidden');

  // 38. Missing Origin without Referer and without CSRF header rejected
  const noOriginNoCsrfEvent = {
    httpMethod: 'POST',
    path: '/api/auth/google',
    headers: {
      // origin and referer and x-requested-with omitted!
    },
    body: JSON.stringify({ credential: 'VALID_USER_SPOOF_TOKEN' })
  };
  const noOriginNoCsrfRes = await handler(noOriginNoCsrfEvent);
  assert(noOriginNoCsrfRes.statusCode === 403, 'Mutation without Origin/Referer/CSRF header rejected with HTTP 403');

  // 39. Valid Referer allows request when Origin header is omitted by proxy
  const validRefererEvent = {
    httpMethod: 'POST',
    path: '/api/auth/google',
    headers: {
      referer: 'https://donasi.ikaupi.org/login',
      'x-requested-with': 'XMLHttpRequest'
    },
    body: JSON.stringify({ credential: 'VALID_USER_SPOOF_TOKEN' })
  };
  const validRefererRes = await handler(validRefererEvent);
  assert(validRefererRes.statusCode === 200, 'Valid Referer allowed when Origin is absent');

  // 40. Foreign Referer rejected with 403
  const foreignRefererEvent = {
    httpMethod: 'POST',
    path: '/api/auth/google',
    headers: {
      referer: 'https://attacker.evil.com/phishing',
      'x-requested-with': 'XMLHttpRequest'
    },
    body: JSON.stringify({ credential: 'VALID_USER_SPOOF_TOKEN' })
  };
  const foreignRefererRes = await handler(foreignRefererEvent);
  assert(foreignRefererRes.statusCode === 403, 'Foreign Referer rejected with HTTP 403');

  // 41. Preflight OPTIONS returns 200 with explicit Origin and Allow-Credentials
  const optionsEvent = {
    httpMethod: 'OPTIONS',
    path: '/api/auth/google',
    headers: {
      origin: 'https://donasi.ikaupi.org'
    }
  };
  const optionsRes = await handler(optionsEvent);
  assert(optionsRes.statusCode === 200, 'Preflight OPTIONS returns HTTP 200');
  assert(optionsRes.headers['Access-Control-Allow-Origin'] === 'https://donasi.ikaupi.org', 'CORS returns explicit matched origin');
  assert(optionsRes.headers['Access-Control-Allow-Credentials'] === 'true', 'CORS returns Allow-Credentials: true');
  assert(!optionsRes.headers['Access-Control-Allow-Origin'].includes('*'), 'CORS strictly avoids wildcard with credentials');


  console.log('\n======================================================');
  console.log('🧪 SUITE 11: ROLE-BASED ACCESS CONTROL (RBAC) (M-3.2.1)');
  console.log('======================================================');

  // 42. Permission Matrix verification
  assert(hasPermission([ROLES.DONOR], 'VIEW_OWN_PROFILE') === true, 'DONOR can view own profile');
  assert(hasPermission([ROLES.DONOR], 'RECONCILE_MUTATION') === false, 'DONOR CANNOT reconcile mutations');
  assert(hasPermission([ROLES.DONOR], 'MANAGE_USERS') === false, 'DONOR CANNOT manage users');

  assert(hasPermission([ROLES.TREASURER], 'RECONCILE_MUTATION') === true, 'TREASURER can reconcile mutations');
  assert(hasPermission([ROLES.TREASURER], 'REFUND_PAYMENT') === true, 'TREASURER can refund payments');
  assert(hasPermission([ROLES.TREASURER], 'VIEW_FINANCIAL_SUMMARY') === true, 'TREASURER can view financial summary');
  assert(hasPermission([ROLES.TREASURER], 'MANAGE_USERS') === false, 'TREASURER CANNOT manage users');

  assert(hasPermission([ROLES.EXECUTIVE], 'VIEW_FINANCIAL_SUMMARY') === true, 'EXECUTIVE can view financial summary');
  assert(hasPermission([ROLES.EXECUTIVE], 'VIEW_AUDIT_LOGS') === true, 'EXECUTIVE can view audit logs');
  assert(hasPermission([ROLES.EXECUTIVE], 'RECONCILE_MUTATION') === false, 'EXECUTIVE CANNOT mutate financial status');
  assert(hasPermission([ROLES.EXECUTIVE], 'MANAGE_USERS') === false, 'EXECUTIVE CANNOT manage users');

  assert(hasPermission([ROLES.ADMIN], 'MANAGE_PROGRAMS') === true, 'ADMIN can manage scholarship programs');
  assert(hasPermission([ROLES.ADMIN], 'MANAGE_USERS') === true, 'ADMIN can manage users and roles');
  assert(hasPermission([ROLES.ADMIN], 'RECONCILE_MUTATION') === true, 'ADMIN can reconcile transactions');

  // 43. authorizeSession middleware verification
  // Create an authorized treasurer session
  const treasurerUserRes = gasSandbox.UserService.createUser({
    google_sub: 'sub-treasurer-user-001',
    email: 'bendahara.test@ikaupi.org',
    display_name: 'Bendahara Test'
  }, 'TEST');
  gasSandbox.UserService.assignUserRole(treasurerUserRes.user.user_id, ROLES.TREASURER, 'ADMIN_TEST', 'TEST');
  const freshTreasUser = gasSandbox.UserService.getUserById(treasurerUserRes.user.user_id, 'TEST');

  const treasToken = signSessionJwt({
    sub: freshTreasUser.user_id,
    token_version: freshTreasUser.token_version
  }, SESSION_SECRET, 1800);

  const authSessionEvent = {
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${treasToken}`
    }
  };

  // Test authorized role check
  const authOk = await authorizeSession(authSessionEvent, {
    requiredRoles: [ROLES.TREASURER, ROLES.ADMIN]
  }, {
    sessionSecret: SESSION_SECRET,
    appsScriptClient: mockAppsScript
  });
  assert(authOk.authorized === true, 'authorizeSession succeeds for user with TREASURER role');
  assert(authOk.user.roles.includes('TREASURER'), 'User profile has TREASURER role');

  // Test unauthorized role check (requires ADMIN only)
  const authForbidden = await authorizeSession(authSessionEvent, {
    requiredRoles: [ROLES.ADMIN]
  }, {
    sessionSecret: SESSION_SECRET,
    appsScriptClient: mockAppsScript
  });
  assert(authForbidden.authorized === false, 'authorizeSession rejects user without required ADMIN role');
  assert(authForbidden.statusCode === 403, 'Returns HTTP 403 Forbidden');
  assert(authForbidden.error === 'FORBIDDEN', 'Error is FORBIDDEN');

  // Test permission-based check
  const permOk = await authorizeSession(authSessionEvent, {
    requiredPermission: 'RECONCILE_MUTATION'
  }, {
    sessionSecret: SESSION_SECRET,
    appsScriptClient: mockAppsScript
  });
  assert(permOk.authorized === true, 'authorizeSession succeeds for RECONCILE_MUTATION permission');

  const permFail = await authorizeSession(authSessionEvent, {
    requiredPermission: 'MANAGE_USERS'
  }, {
    sessionSecret: SESSION_SECRET,
    appsScriptClient: mockAppsScript
  });
  assert(permFail.authorized === false && permFail.statusCode === 403, 'authorizeSession rejects TREASURER for MANAGE_USERS permission');


  console.log('\n======================================================');
  console.log('🧪 SUITE 12: APPS SCRIPT METHOD & SECRET ISOLATION (M-3.2.1)');
  console.log('======================================================');

  // 44. doGet with auth_* returns 405 Method Not Allowed
  const getAuthActionRes = gasSandbox.doGet({ parameter: { action: 'auth_get_user_by_sub' } });
  const getAuthData = JSON.parse(getAuthActionRes.getContent());
  assert(getAuthData.success === false, 'doGet rejects auth_* actions');
  assert(getAuthData.statusCode === 405, 'doGet returns HTTP 405 Method Not Allowed for auth action');
  assert(getAuthData.error === 'METHOD_NOT_ALLOWED', 'Error is METHOD_NOT_ALLOWED');

  // 45. doGet with unknown action returns 404 Not Found (does NOT silently return summary)
  const getUnknownRes = gasSandbox.doGet({ parameter: { action: 'unknown_action_xyz_999' } });
  const getUnknownData = JSON.parse(getUnknownRes.getContent());
  assert(getUnknownData.success === false, 'doGet rejects unknown action');
  assert(getUnknownData.statusCode === 404, 'Returns HTTP 404 Not Found');

  // 46. doPost with auth_* using URL query param ?api_key=... is strictly REJECTED
  const urlParamAuthEvent = {
    parameter: {
      action: 'auth_get_user_by_sub',
      api_key: 'test_upstream_webhook_secret_key_999' // In URL query parameter!
    },
    postData: {
      contents: JSON.stringify({
        google_sub: 'sub-treasurer-user-001'
        // gateway_secret omitted from body!
      })
    }
  };
  const urlParamAuthRes = gasSandbox.doPost(urlParamAuthEvent);
  const urlParamAuthData = JSON.parse(urlParamAuthRes.getContent());
  assert(urlParamAuthData.success === false, 'doPost rejects auth_* when secret is only in URL query parameters');
  assert(urlParamAuthData.statusCode === 401, 'Returns HTTP 401 Unauthorized');

  // 47. doPost with empty string gateway_secret rejected
  const emptySecretEvent = {
    parameter: {},
    postData: {
      contents: JSON.stringify({
        action: 'auth_get_user_by_sub',
        gateway_secret: '',
        google_sub: 'sub-treasurer-user-001'
      })
    }
  };
  const emptySecretRes = gasSandbox.doPost(emptySecretEvent);
  const emptySecretData = JSON.parse(emptySecretRes.getContent());
  assert(emptySecretData.success === false && emptySecretData.statusCode === 401, 'Empty string gateway_secret rejected with 401');

  // 48. doPost with whitespace gateway_secret rejected
  const wsSecretEvent = {
    parameter: {},
    postData: {
      contents: JSON.stringify({
        action: 'auth_get_user_by_sub',
        gateway_secret: '     ',
        google_sub: 'sub-treasurer-user-001'
      })
    }
  };
  const wsSecretRes = gasSandbox.doPost(wsSecretEvent);
  const wsSecretData = JSON.parse(wsSecretRes.getContent());
  assert(wsSecretData.success === false && wsSecretData.statusCode === 401, 'Whitespace gateway_secret rejected with 401');


  console.log('\n======================================================');
  console.log('🧪 SUITE 13: SERVER-SIDE SESSION REVOCATION ON LOGOUT (M-3.3A)');
  console.log('======================================================');

  // Setup dedicated user for session revocation verification
  const logoutUserRes = gasSandbox.UserService.createUser({
    google_sub: 'sub-logout-test-999',
    email: 'logout.tester@upi.edu',
    display_name: 'Logout Tester',
    created_by: 'TEST_SUITE_13'
  }, 'TEST');
  const logoutUserId = logoutUserRes.user.user_id;
  assert(logoutUserRes.user.token_version === 1, 'Initial user token_version is 1');

  // Generate valid session token with token_version: 1
  const logoutSessionToken = signSessionJwt({
    sub: logoutUserId,
    token_version: 1
  }, SESSION_SECRET, 1800);

  // 49. Logout with active session revokes token_version in database (increments to 2)
  const activeLogoutEvent = {
    httpMethod: 'POST',
    path: '/api/auth/logout',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest',
      cookie: `__Host-session=${logoutSessionToken}`
    }
  };

  const activeLogoutRes = await handler(activeLogoutEvent);
  assert(activeLogoutRes.statusCode === 200, 'POST /api/auth/logout with session returns HTTP 200 OK');
  assert(activeLogoutRes.headers['Set-Cookie'] && activeLogoutRes.headers['Set-Cookie'].includes('Max-Age=0'), 'Logout clears session cookie in browser');
  const logoutBody = JSON.parse(activeLogoutRes.body);
  assert(logoutBody.success === true, 'Logout body reports success');

  // 50. Verify database state: token_version is now 2 in Google Sheets
  const updatedUserInDb = gasSandbox.UserService.getUserById(logoutUserId, 'TEST');
  assert(Number(updatedUserInDb.token_version) === 2, 'Server-side revocation incremented token_version to 2 in database');

  // 51. Replay attack prevention: old JWT (token_version 1) is now instantly rejected on /api/auth/me
  const replayMeEvent = {
    httpMethod: 'GET',
    path: '/api/auth/me',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      cookie: `__Host-session=${logoutSessionToken}`
    }
  };
  const replayMeRes = await handler(replayMeEvent);
  assert(replayMeRes.statusCode === 401, 'Replay with revoked token on /api/auth/me returns HTTP 401 Unauthorized');
  const replayMeBody = JSON.parse(replayMeRes.body);
  assert(replayMeBody.error === 'SESSION_REVOKED', 'Error code is SESSION_REVOKED');

  // 52. Fail-closed: Logout fails with HTTP 502 if server-side revocation fails
  const failingAppsScriptClient = createMockAppsScriptClient();
  failingAppsScriptClient.revokeUserSession = async () => ({
    success: false,
    statusCode: 502,
    error: 'REVOCATION_FAILED',
    message: 'Apps Script service connection timed out'
  });

  const failRevokeHandler = createHandler({
    appsScriptClient: failingAppsScriptClient,
    sessionSecret: SESSION_SECRET,
    googleClientId: CLIENT_ID
  });

  const failLogoutEvent = {
    httpMethod: 'POST',
    path: '/api/auth/logout',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest',
      cookie: `__Host-session=${logoutSessionToken}`
    }
  };
  const failLogoutRes = await failRevokeHandler(failLogoutEvent);
  assert(failLogoutRes.statusCode === 502, 'Logout fails-closed with HTTP 502 if server revocation fails');
  const failLogoutBody = JSON.parse(failLogoutRes.body);
  assert(failLogoutBody.error === 'REVOCATION_FAILED', 'Error code indicates REVOCATION_FAILED');

  // 53. Apps Script direct auth_revoke_session succeeds with gateway_secret
  const directRevokeEvent = {
    parameter: {},
    postData: {
      contents: JSON.stringify({
        action: 'auth_revoke_session',
        gateway_secret: 'test_upstream_webhook_secret_key_999',
        user_id: logoutUserId,
        reason: 'MANUAL_SECURITY_REVOCATION'
      })
    }
  };
  const directRevokeRes = gasSandbox.doPost(directRevokeEvent);
  const directRevokeData = JSON.parse(directRevokeRes.getContent());
  assert(directRevokeData.success === true, 'Apps Script doPost processes auth_revoke_session');
  assert(directRevokeData.token_version === 3, 'token_version incremented to 3');

  // 54. Apps Script auth_revoke_session without secret rejected (401)
  const noSecretRevokeRes = gasSandbox.doPost({
    parameter: {},
    postData: { contents: JSON.stringify({ action: 'auth_revoke_session', user_id: logoutUserId }) }
  });
  const noSecretRevokeData = JSON.parse(noSecretRevokeRes.getContent());
  assert(noSecretRevokeData.success === false && noSecretRevokeData.statusCode === 401, 'auth_revoke_session without secret rejected with 401');

  // 55. Apps Script auth_revoke_session via doGet rejected with 405 Method Not Allowed
  const getRevokeRes = gasSandbox.doGet({ parameter: { action: 'auth_revoke_session' } });
  const getRevokeData = JSON.parse(getRevokeRes.getContent());
  assert(getRevokeData.success === false && getRevokeData.statusCode === 405, 'doGet on auth_revoke_session returns HTTP 405');


  console.log('\n======================================================');
  console.log('🧪 SUITE 14: V2 FINANCIAL RBAC API GATEWAY (/api/v2/*) (M-3.3A)');
  console.log('======================================================');

  // Setup mock fetch connecting Netlify Proxy to gasSandbox
  const mockFetch = async (urlStr, options = {}) => {
    const url = new URL(urlStr);
    const method = (options.method || 'GET').toUpperCase();

    if (method === 'POST') {
      const e = {
        parameter: Object.fromEntries(url.searchParams.entries()),
        postData: { contents: options.body || '{}' }
      };
      const res = gasSandbox.doPost(e);
      const content = res.getContent();
      return {
        status: 200,
        text: async () => content,
        json: async () => JSON.parse(content)
      };
    } else {
      const e = {
        parameter: Object.fromEntries(url.searchParams.entries())
      };
      const res = gasSandbox.doGet(e);
      const content = res.getContent();
      return {
        status: 200,
        text: async () => content,
        json: async () => JSON.parse(content)
      };
    }
  };

  const proxyHandler = createProxyHandler({
    fetchFn: mockFetch,
    appsScriptClient: createMockAppsScriptClient(),
    sessionSecret: SESSION_SECRET,
    appsScriptUrl: 'https://script.google.com/macros/s/test/exec',
    clientSecret: 'test_dashboard_secret_legacy_123',
    upstreamSecret: 'test_upstream_webhook_secret_key_999'
  });

  // Seed sample transaction for reconciliation verification
  gasSandbox.SpreadsheetService.appendRecord('Transactions', {
    transaction_id: 'TRX-V2-001',
    transaction_date: '2026-11-14',
    amount: 500000,
    type: 'CREDIT',
    bank: 'BCA',
    account_alias: 'BCA-IKA',
    description: 'Donasi Alumni V2',
    source: 'WEBHOOK_SIMULATION',
    processing_status: 'PROCESSED',
    verification_status: 'UNVERIFIED',
    source_message_id: 'MSG-V2-001',
    raw_payload_snippet: '{}'
  }, 'TEST');

  // Provision role-specific users
  // 1. Donor user
  const donorUserRes = gasSandbox.UserService.createUser({
    google_sub: 'sub-donor-user-v2',
    email: 'donor.v2@upi.edu',
    display_name: 'Donatur V2'
  }, 'TEST');
  const v2DonorToken = signSessionJwt({ sub: donorUserRes.user.user_id, token_version: 1 }, SESSION_SECRET, 1800);

  // 2. Executive user
  const execUserRes = gasSandbox.UserService.createUser({
    google_sub: 'sub-exec-user-v2',
    email: 'executive.v2@upi.edu',
    display_name: 'Pimpinan V2'
  }, 'TEST');
  gasSandbox.UserService.assignUserRole(execUserRes.user.user_id, 'EXECUTIVE', 'SYSTEM', 'TEST');
  const execUserDb = gasSandbox.UserService.getUserById(execUserRes.user.user_id, 'TEST');
  const v2ExecToken = signSessionJwt({ sub: execUserRes.user.user_id, token_version: Number(execUserDb.token_version) }, SESSION_SECRET, 1800);

  // 3. Treasurer user
  const treasUserRes = gasSandbox.UserService.createUser({
    google_sub: 'sub-treas-user-v2',
    email: 'treasurer.v2@upi.edu',
    display_name: 'Bendahara V2'
  }, 'TEST');
  gasSandbox.UserService.assignUserRole(treasUserRes.user.user_id, 'TREASURER', 'SYSTEM', 'TEST');
  const treasUserDb = gasSandbox.UserService.getUserById(treasUserRes.user.user_id, 'TEST');
  const v2TreasToken = signSessionJwt({ sub: treasUserRes.user.user_id, token_version: Number(treasUserDb.token_version) }, SESSION_SECRET, 1800);

  // 4. Admin user
  const adminUserRes = gasSandbox.UserService.createUser({
    google_sub: 'sub-admin-user-v2',
    email: 'admin.v2@upi.edu',
    display_name: 'Admin V2'
  }, 'TEST');
  gasSandbox.UserService.assignUserRole(adminUserRes.user.user_id, 'ADMIN', 'SYSTEM', 'TEST');
  const adminUserDb = gasSandbox.UserService.getUserById(adminUserRes.user.user_id, 'TEST');
  const v2AdminToken = signSessionJwt({ sub: adminUserRes.user.user_id, token_version: Number(adminUserDb.token_version) }, SESSION_SECRET, 1800);

  // --- /api/v2/summary tests ---
  // 56. /api/v2/summary without cookie returns 401 UNAUTHORIZED
  const anonSummaryRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/v2/summary',
    headers: { origin: 'https://donasi.ikaupi.org' }
  });
  assert(anonSummaryRes.statusCode === 401, '/api/v2/summary without cookie returns HTTP 401 Unauthorized');

  // 57. POST on /api/v2/summary returns 405 METHOD_NOT_ALLOWED
  const postSummaryRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/v2/summary',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2TreasToken}` }
  });
  assert(postSummaryRes.statusCode === 405, 'POST on /api/v2/summary returns HTTP 405 Method Not Allowed');

  // 58. /api/v2/summary by DONOR returns 403 FORBIDDEN
  const donorSummaryRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/v2/summary',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2DonorToken}` }
  });
  assert(donorSummaryRes.statusCode === 403, '/api/v2/summary by DONOR returns HTTP 403 Forbidden');
  const donorSummaryBody = JSON.parse(donorSummaryRes.body);
  assert(donorSummaryBody.error === 'FORBIDDEN', 'Error code is FORBIDDEN');

  // 59. /api/v2/summary by EXECUTIVE returns 200 OK
  const execSummaryRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/v2/summary',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2ExecToken}` }
  });
  assert(execSummaryRes.statusCode === 200, '/api/v2/summary by EXECUTIVE returns HTTP 200 OK');

  // 60. /api/v2/summary by TREASURER returns 200 OK
  const treasSummaryRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/v2/summary',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2TreasToken}` }
  });
  assert(treasSummaryRes.statusCode === 200, '/api/v2/summary by TREASURER returns HTTP 200 OK');

  // 61. /api/v2/summary by ADMIN returns 200 OK
  const adminSummaryRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/v2/summary',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2AdminToken}` }
  });
  assert(adminSummaryRes.statusCode === 200, '/api/v2/summary by ADMIN returns HTTP 200 OK');


  // --- /api/v2/transactions tests ---
  // 62. POST on /api/v2/transactions returns 405 METHOD_NOT_ALLOWED
  const postTxRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/v2/transactions',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2TreasToken}` }
  });
  assert(postTxRes.statusCode === 405, 'POST on /api/v2/transactions returns HTTP 405 Method Not Allowed');

  // 63. /api/v2/transactions by DONOR returns 403 FORBIDDEN
  const donorTxRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/v2/transactions',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2DonorToken}` }
  });
  assert(donorTxRes.statusCode === 403, '/api/v2/transactions by DONOR returns HTTP 403 Forbidden');

  // 64. /api/v2/transactions by EXECUTIVE returns 403 FORBIDDEN (No VIEW_TRANSACTIONS permission)
  const execTxRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/v2/transactions',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2ExecToken}` }
  });
  assert(execTxRes.statusCode === 403, '/api/v2/transactions by EXECUTIVE returns HTTP 403 Forbidden');

  // 65. /api/v2/transactions by TREASURER returns 200 OK
  const treasTxRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/v2/transactions',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2TreasToken}` }
  });
  assert(treasTxRes.statusCode === 200, '/api/v2/transactions by TREASURER returns HTTP 200 OK');
  const treasTxBody = JSON.parse(treasTxRes.body);
  assert(Array.isArray(treasTxBody.data), 'Returns transactions array');

  // 66. /api/v2/transactions by ADMIN returns 200 OK
  const adminTxRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/v2/transactions',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2AdminToken}` }
  });
  assert(adminTxRes.statusCode === 200, '/api/v2/transactions by ADMIN returns HTTP 200 OK');


  // --- /api/v2/verify (Mutation) tests ---
  // 67. GET on /api/v2/verify returns 405 METHOD_NOT_ALLOWED
  const getVerifyRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/v2/verify',
    headers: { origin: 'https://donasi.ikaupi.org', cookie: `__Host-session=${v2TreasToken}` }
  });
  assert(getVerifyRes.statusCode === 405, 'GET on /api/v2/verify returns HTTP 405 Method Not Allowed');

  // 68. POST on /api/v2/verify without CSRF protection rejected with 403
  const noCsrfVerifyRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/v2/verify',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      // Missing x-requested-with!
      cookie: `__Host-session=${v2TreasToken}`
    },
    body: JSON.stringify({ transaction_id: 'TRX-V2-001', new_status: 'VERIFIED' })
  });
  assert(noCsrfVerifyRes.statusCode === 403, 'POST /api/v2/verify without CSRF header rejected with HTTP 403');

  // 69. POST on /api/v2/verify with untrusted Origin rejected with 403
  const badOriginVerifyRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/v2/verify',
    headers: {
      origin: 'https://malicious-attacker-site.com',
      'x-requested-with': 'XMLHttpRequest',
      cookie: `__Host-session=${v2TreasToken}`
    },
    body: JSON.stringify({ transaction_id: 'TRX-V2-001', new_status: 'VERIFIED' })
  });
  assert(badOriginVerifyRes.statusCode === 403, 'POST /api/v2/verify with evil origin rejected with HTTP 403');

  // 70. POST on /api/v2/verify by DONOR returns 403 FORBIDDEN
  const donorVerifyRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/v2/verify',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest',
      cookie: `__Host-session=${v2DonorToken}`
    },
    body: JSON.stringify({ transaction_id: 'TRX-V2-001', new_status: 'VERIFIED' })
  });
  assert(donorVerifyRes.statusCode === 403, 'POST /api/v2/verify by DONOR returns HTTP 403 Forbidden');

  // 71. POST on /api/v2/verify by EXECUTIVE returns 403 FORBIDDEN
  const execVerifyRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/v2/verify',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest',
      cookie: `__Host-session=${v2ExecToken}`
    },
    body: JSON.stringify({ transaction_id: 'TRX-V2-001', new_status: 'VERIFIED' })
  });
  assert(execVerifyRes.statusCode === 403, 'POST /api/v2/verify by EXECUTIVE returns HTTP 403 Forbidden');

  // 72. POST on /api/v2/verify with missing transaction_id returns 400 BAD_REQUEST
  const badParamVerifyRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/v2/verify',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest',
      cookie: `__Host-session=${v2TreasToken}`
    },
    body: JSON.stringify({ new_status: 'VERIFIED' }) // Missing transaction_id
  });
  assert(badParamVerifyRes.statusCode === 400, 'POST /api/v2/verify with missing transaction_id returns HTTP 400');

  // 73. POST on /api/v2/verify with invalid new_status returns 400 BAD_REQUEST
  const badStatusVerifyRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/v2/verify',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest',
      cookie: `__Host-session=${v2TreasToken}`
    },
    body: JSON.stringify({ transaction_id: 'TRX-V2-001', new_status: 'HACKED_STATUS' })
  });
  assert(badStatusVerifyRes.statusCode === 400, 'POST /api/v2/verify with invalid status returns HTTP 400');

  // 74. POST on /api/v2/verify by TREASURER succeeds (200 OK)
  const treasVerifyRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/v2/verify',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest',
      cookie: `__Host-session=${v2TreasToken}`
    },
    body: JSON.stringify({ transaction_id: 'TRX-V2-001', new_status: 'VERIFIED' })
  });
  assert(treasVerifyRes.statusCode === 200, 'POST /api/v2/verify by TREASURER returns HTTP 200 OK');
  const treasVerifyBody = JSON.parse(treasVerifyRes.body);
  assert(treasVerifyBody.success === true, 'Verification status updated successfully');

  // 75. POST on /api/v2/verify by ADMIN succeeds (200 OK)
  const adminVerifyRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/v2/verify',
    headers: {
      origin: 'https://donasi.ikaupi.org',
      'x-requested-with': 'XMLHttpRequest',
      cookie: `__Host-session=${v2AdminToken}`
    },
    body: JSON.stringify({ transaction_id: 'TRX-V2-001', new_status: 'NEEDS_REVIEW' })
  });
  assert(adminVerifyRes.statusCode === 200, 'POST /api/v2/verify by ADMIN returns HTTP 200 OK');


  console.log('\n======================================================');
  console.log('🧪 SUITE 15: LEGACY BACKWARD COMPATIBILITY & DEPRECATION (M-3.3A)');
  console.log('======================================================');

  // 76. Legacy GET /api/summary with DASHBOARD_SECRET succeeds with 200 OK
  const legacySummaryRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/summary',
    headers: {
      'x-webhook-secret': 'test_dashboard_secret_legacy_123'
    }
  });
  assert(legacySummaryRes.statusCode === 200, 'Legacy GET /api/summary with DASHBOARD_SECRET returns HTTP 200 OK');

  // 77. Legacy GET /api/summary includes X-API-Deprecation warning header
  assert(legacySummaryRes.headers['X-API-Deprecation'] && legacySummaryRes.headers['X-API-Deprecation'].includes('Warning'), 'Legacy response includes X-API-Deprecation header');

  // 78. Legacy GET /api/summary without DASHBOARD_SECRET rejected with 401
  const badLegacySummaryRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/summary',
    headers: {}
  });
  assert(badLegacySummaryRes.statusCode === 401, 'Legacy GET /api/summary without secret returns HTTP 401 Unauthorized');

  // 79. Legacy POST /api/verify with DASHBOARD_SECRET succeeds with 200 OK
  const legacyVerifyRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/verify',
    headers: {
      'x-webhook-secret': 'test_dashboard_secret_legacy_123'
    },
    body: JSON.stringify({ transaction_id: 'TRX-V2-001', new_status: 'VERIFIED' })
  });
  assert(legacyVerifyRes.statusCode === 200, 'Legacy POST /api/verify with DASHBOARD_SECRET returns HTTP 200 OK');
  assert(legacyVerifyRes.headers['X-API-Deprecation'] && legacyVerifyRes.headers['X-API-Deprecation'].includes('Warning'), 'Legacy POST verify includes X-API-Deprecation header');

  // 80. Legacy POST /api/verify without DASHBOARD_SECRET rejected with 401
  const badLegacyVerifyRes = await proxyHandler({
    httpMethod: 'POST',
    path: '/api/verify',
    headers: {},
    body: JSON.stringify({ transaction_id: 'TRX-V2-001', new_status: 'VERIFIED' })
  });
  assert(badLegacyVerifyRes.statusCode === 401, 'Legacy POST /api/verify without secret returns HTTP 401 Unauthorized');

  // 81. Public endpoint /api/public_stats succeeds without authentication
  const pubStatsRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/public_stats',
    headers: {}
  });
  assert(pubStatsRes.statusCode === 200, 'Public GET /api/public_stats returns HTTP 200 OK without auth');

  // 82. Public endpoint /api/ping succeeds without authentication
  const pingRes = await proxyHandler({
    httpMethod: 'GET',
    path: '/api/ping',
    headers: {}
  });
  assert(pingRes.statusCode === 200, 'Public GET /api/ping returns HTTP 200 OK without auth');

  console.log('\n======================================================');
  console.log(`🏁 AUTH GATEWAY TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runAllTests().catch((err) => {
  console.error('Unhandled test runner error:', err);
  process.exit(1);
});
