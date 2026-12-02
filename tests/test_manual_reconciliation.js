/**
 * ============================================================================
 * test_manual_reconciliation.js — Sprint 3.3.3.3
 * Manual Reconciliation Service, RBAC, Netlify BFF & Sanitized Review Queue
 *
 * Strictly offline in-memory mock spreadsheet + Netlify BFF test suite.
 * Zero real spreadsheet writes, zero Gmail calls, zero ScriptProperties edits.
 * ============================================================================
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createHandler } = require('../netlify/functions/api-proxy');
const { signSessionJwt } = require('../netlify/functions/lib/jwt-session');

let passed = 0;
let failed = 0;

function assert(condition, testName, detail = '') {
  if (condition) {
    console.log(`  \x1b[32m✔ PASS:\x1b[0m ${testName}`);
    passed++;
  } else {
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${testName}${detail ? ' -> ' + detail : ''}`);
    failed++;
  }
}

function createTrapSpreadsheet() {
  const sheets = {};
  const trap = { failAudit: false };

  class MockRange {
    constructor(sheet, row, col, numRows, numCols) {
      this.sheet = sheet; this.row = row; this.col = col;
      this.numRows = numRows; this.numCols = numCols;
    }
    getValues() {
      const result = [];
      for (let r = 0; r < this.numRows; r++) {
        const rowData = this.sheet.rows[this.row - 1 + r] || [];
        const slice = [];
        for (let c = 0; c < this.numCols; c++) {
          slice.push(rowData[this.col - 1 + c] !== undefined ? rowData[this.col - 1 + c] : '');
        }
        result.push(slice);
      }
      return result;
    }
    getValue() { const v = this.getValues(); return v[0] ? v[0][0] : ''; }
    setValues(values) {
      for (let r = 0; r < values.length; r++) {
        const rowIdx = this.row - 1 + r;
        if (!this.sheet.rows[rowIdx]) this.sheet.rows[rowIdx] = [];
        for (let c = 0; c < values[r].length; c++) {
          this.sheet.rows[rowIdx][this.col - 1 + c] = values[r][c];
        }
      }
      return this;
    }
    setValue(val) { return this.setValues([[val]]); }
    setNumberFormat() { return this; }
    setFontWeight() { return this; }
    setFontColor() { return this; }
    setBackground() { return this; }
    setHorizontalAlignment() { return this; }
  }

  class MockSheet {
    constructor(name) { this.name = name; this.rows = []; }
    getLastRow() { return this.rows.length; }
    getRange(row, col, numRows = 1, numCols = 1) {
      if (typeof row === 'string') {
        const m = row.match(/^([A-Z]+)(\d+):([A-Z]+)(\d*)$/);
        if (m) {
          const sc = m[1].charCodeAt(0) - 64;
          const sr = parseInt(m[2], 10);
          const ec = m[3].charCodeAt(0) - 64;
          const er = m[4] ? parseInt(m[4], 10) : Math.max(this.rows.length, sr);
          return new MockRange(this, sr, sc, er - sr + 1, ec - sc + 1);
        }
        return new MockRange(this, 1, 1, Math.max(1, this.rows.length), 1);
      }
      return new MockRange(this, row, col, numRows, numCols);
    }
    appendRow(rowValues) {
      if (trap.failAudit && this.name === 'AuditLogs') {
        throw new Error('Injected AuditLogs append failure');
      }
      this.rows.push([...rowValues]);
    }
    setFrozenRows() {}
    setColumnWidth() {}
  }

  return {
    trap,
    ss: {
      getSheetByName: (name) => sheets[name] || null,
      insertSheet: (name) => { const s = new MockSheet(name); sheets[name] = s; return s; },
      getSheets: () => Object.values(sheets)
    }
  };
}

const CREATED_ISO = '2026-11-25T08:00:00.000Z';
const EXPIRES_ISO = '2026-11-26T08:00:00.000Z';
const GRACE_ISO = '2026-11-27T08:00:00.000Z';
const TX_ISO = '2026-11-25T10:30:00.000Z';
const OFFICIAL_BRI_ACC = '998801007766502';
const MASKED_BRI_ALIAS = 'BRI-9988***502';
const SESSION_SECRET = 'test-session-secret-sprint-3333-32chars!';
const GATEWAY_SECRET = 'test-gateway-secret-sprint-3333';

function bootWorld() {
  const mockEnv = createTrapSpreadsheet();
  const mockProps = {
    APP_ENV: 'TEST',
    SPREADSHEET_ID_TEST: 'MOCK_MANUAL_RECON_SHEET',
    WEBHOOK_SECRET_KEY: GATEWAY_SECRET,
    BANK_TRANSFER_ACCOUNTS: JSON.stringify({
      BRI: { enabled: true, account_number: OFFICIAL_BRI_ACC, account_holder: 'IKA UPI Test' }
    })
  };
  const state = { lockTimeout: false };

  const sandbox = {
    console, Logger: { log: () => {} },
    Date, Math, String, Number, parseFloat, parseInt, isNaN, isFinite, Boolean, JSON, RegExp, Array, Map, Set,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => mockProps[k] || null,
        setProperty: (k, v) => { mockProps[k] = String(v); },
        deleteProperty: (k) => { delete mockProps[k]; }
      })
    },
    SpreadsheetApp: { openById: () => mockEnv.ss, getActiveSpreadsheet: () => mockEnv.ss },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => !state.lockTimeout,
        waitLock: () => {},
        releaseLock: () => {},
        hasLock: () => !state.lockTimeout
      })
    },
    ContentService: {
      createTextOutput: (txt) => ({
        _text: txt,
        setMimeType: function () { return this; },
        getContent: function () { return this._text; }
      }),
      MimeType: { JSON: 'JSON' }
    }
  };
  vm.createContext(sandbox);

  const files = [
    'Config.gs', 'SpreadsheetService.gs', 'NotificationService.gs',
    'BankParsers.gs', 'TransactionService.gs', 'ProgramService.gs',
    'DonationOrderService.gs', 'MidtransService.gs', 'UserService.gs',
    'WebhookService.gs', 'ReconciliationService.gs', 'Code.gs'
  ];
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', f), 'utf8'), sandbox);
  }

  const CONFIG = sandbox.CONFIG;
  const SpreadsheetService = sandbox.SpreadsheetService;
  SpreadsheetService.setupExtendedDatabase('TEST');

  // Verify BRI in Bank Configuration so persistent proof passes when alias matches
  const bankSheet = mockEnv.ss.getSheetByName(CONFIG.SHEETS.BANK_CONFIG);
  bankSheet.getRange(2, 5).setValue('VERIFIED');
  bankSheet.getRange(2, 6).setValue(2);
  bankSheet.getRange(2, 7).setValue('2026-11-25T00:00:00.000Z');

  // Seed users across all roles
  const users = [
    { user_id: 'USR-ADMIN', email: 'admin@ikaupi.org', display_name: 'Admin Bendahara', role: 'ADMIN' },
    { user_id: 'USR-TREASURER', email: 'bendahara@ikaupi.org', display_name: 'Bendahara Utama', role: 'TREASURER' },
    { user_id: 'USR-EXEC', email: 'exec@ikaupi.org', display_name: 'Ketua IKA', role: 'EXECUTIVE' },
    { user_id: 'USR-DONOR', email: 'donor@example.com', display_name: 'Donatur Biasa', role: 'DONOR' }
  ];
  for (const u of users) {
    SpreadsheetService.appendRecord(CONFIG.SHEETS.USERS, {
      user_id: u.user_id,
      google_sub: 'sub-' + u.user_id,
      email: u.email,
      display_name: u.display_name,
      photo_url: '',
      account_status: 'ACTIVE',
      token_version: 1,
      created_at: CREATED_ISO,
      updated_at: CREATED_ISO,
      last_login_at: CREATED_ISO
    }, 'TEST');
    SpreadsheetService.appendRecord(CONFIG.SHEETS.USER_ROLES, {
      user_role_id: 'ROL-' + u.user_id,
      user_id: u.user_id,
      role: u.role,
      assigned_by: 'SYSTEM',
      assigned_at: CREATED_ISO,
      status: 'ACTIVE'
    }, 'TEST');
  }

  // Create Netlify BFF api-proxy handler backed by VM Apps Script doPost/doGet
  const handler = createHandler({
    appsScriptUrl: 'https://script.google.com/macros/s/MOCK/exec',
    upstreamSecret: GATEWAY_SECRET,
    sessionSecret: SESSION_SECRET,
    appsScriptClient: {
      getUserStatus: async (subUserId) => {
        const res = sandbox.doPost({
          postData: { contents: JSON.stringify({ action: 'auth_get_status', user_id: subUserId, gateway_secret: GATEWAY_SECRET }) }
        });
        return JSON.parse(res.getContent());
      }
    },
    fetchFn: async (url, init) => {
      const parsed = new URL(url);
      const queryParams = {};
      parsed.searchParams.forEach((v, k) => { queryParams[k] = v; });
      const out = init && init.method === 'POST'
        ? sandbox.doPost({ parameter: queryParams, postData: { contents: init.body || '{}' } })
        : sandbox.doGet({ parameter: queryParams });
      const text = out && typeof out.getContent === 'function' ? out.getContent() : JSON.stringify(out);
      const parsedJson = JSON.parse(text);
      return {
        status: parsedJson.statusCode || (parsedJson.success ? 200 : 400),
        text: async () => text
      };
    }
  });

  function cookieFor(user) {
    const token = signSessionJwt({
      sub: user.user_id,
      email: user.email,
      token_version: 1
    }, SESSION_SECRET);
    return `__Host-session=${token}`;
  }

  function seedOrderAndTx(opts = {}) {
    const donId = opts.donId || 'DON-M-01';
    const payId = opts.payId || 'PAY-M-01';
    const txId = opts.txId || 'TX-M-01';
    const baseAmt = opts.baseAmt !== undefined ? opts.baseAmt : 100000;
    const uniqueCode = opts.uniqueCode !== undefined ? opts.uniqueCode : 342;
    const totalAmt = opts.payAmount !== undefined ? opts.payAmount : (baseAmt + uniqueCode);
    const channel = opts.channel || 'BRI';

    if (!opts.skipOrder) {
      SpreadsheetService.appendRecord(CONFIG.SHEETS.DONORS, {
        id: 'DNR-' + donId,
        full_name: 'Budi Rahasia',
        email: 'budi.rahasia@gmail.com',
        phone: '081234567890',
        is_anonymous: false,
        created_at: CREATED_ISO
      }, 'TEST');
      SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
        id: donId,
        donor_id: 'DNR-' + donId,
        program_id: 'PRG-001',
        target_amount: baseAmt,
        unique_code: uniqueCode,
        total_amount: totalAmt,
        actual_received_amount: opts.donReceived || 0,
        refunded_amount: 0,
        is_anonymous: false,
        status: opts.donStatus || 'PENDING',
        created_at: CREATED_ISO
      }, 'TEST');
      SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, {
        id: payId,
        donation_id: donId,
        payment_number: opts.paymentNumber || ('INV/' + payId),
        method_type: opts.method_type || 'MANUAL_BANK_TRANSFER',
        channel_code: channel,
        amount: totalAmt,
        paid_amount: opts.payPaid || 0,
        refunded_amount: 0,
        status: opts.payStatus || 'INITIATED',
        external_reference_id: opts.externalRef || '',
        reconciliation_decision: 'NONE',
        match_confidence_score: 0,
        created_at: opts.payCreated || CREATED_ISO,
        expires_at: opts.payExpires || EXPIRES_ISO,
        grace_period_expires_at: opts.payGrace || GRACE_ISO
      }, 'TEST');
    }

    if (!opts.skipTx) {
      SpreadsheetService.saveTransaction({
        transaction_id: txId,
        bank: opts.txBank || channel,
        transaction_date: opts.txDate || TX_ISO,
        received_at: TX_ISO,
        transaction_type: opts.txType || 'CREDIT',
        amount: opts.txAmount !== undefined ? opts.txAmount : totalAmt,
        description: opts.txDesc || 'Transfer donasi pendidikan',
        account_alias: opts.txAlias !== undefined ? opts.txAlias : MASKED_BRI_ALIAS,
        source: opts.txSource || 'GMAIL_AUTO',
        verification_status: opts.txVer || 'NEEDS_REVIEW',
        processing_status: opts.txProc || 'PROCESSED',
        source_message_id: opts.msgId || ('msg-' + txId),
        transaction_category: opts.txCat || 'TRANSFER_IN',
        matched_payment_id: opts.txMatched || ''
      }, 'TEST');
    }
  }

  return { mockEnv, state, sandbox, CONFIG, SpreadsheetService, handler, users, cookieFor, seedOrderAndTx };
}

(async () => {
  console.log('\n======================================================');
  console.log('🧪 SPRINT 3.3.3.3 — MANUAL RECONCILIATION & RBAC SUITE');
  console.log('======================================================\n');

  // 1. Unauthorized GET/POST, Public user denied, DONOR/EXECUTIVE denied, Role spoofing denied
  {
    const w = bootWorld();
    w.seedOrderAndTx({
      txDesc: `Transfer dari donatur.rahasia@gmail.com ke rekening ${OFFICIAL_BRI_ACC}`,
      txAlias: 'BRI-ACCOUNT'
    });

    const unauthQueue = await w.handler({ httpMethod: 'GET', path: '/api/v2/reconciliation/queue', headers: {} });
    const unauthDetail = await w.handler({ httpMethod: 'GET', path: '/api/v2/reconciliation/detail', queryStringParameters: { transaction_id: 'TX-M-01' }, headers: {} });
    const unauthResolve = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-M-01', decision: 'REJECT', reason: 'Unauth test' })
    });

    assert(unauthQueue.statusCode === 401 && unauthDetail.statusCode === 401 && unauthResolve.statusCode === 401,
      'Case 1a: Unauthenticated GET queue, GET detail, POST resolve return 401');

    // Direct Apps Script GET gate & secretless POST gate
    const directGet = JSON.parse(w.sandbox.doGet({ parameter: { action: 'manual_reconciliation_queue', actor_user_id: 'USR-ADMIN' } }).getContent());
    const directPostNoSecret = JSON.parse(w.sandbox.doPost({ postData: { contents: JSON.stringify({ action: 'manual_reconciliation_resolve', actor_user_id: 'USR-ADMIN', transaction_id: 'TX-M-01', decision: 'REJECT', reason: 'bypass' }) } }).getContent());
    assert(directGet.error === 'METHOD_NOT_ALLOWED' && directPostNoSecret.error === 'UNAUTHORIZED',
      'Case 1b: Direct Apps Script doGet blocked 405 & secretless doPost blocked 401');

    // DONOR & EXECUTIVE denied on GET and POST
    for (const deniedRole of ['DONOR', 'EXECUTIVE']) {
      const u = w.users.find(x => x.role === deniedRole);
      const ck = w.cookieFor(u);
      const gRes = await w.handler({ httpMethod: 'GET', path: '/api/v2/reconciliation/queue', headers: { cookie: ck } });
      const dRes = await w.handler({ httpMethod: 'GET', path: '/api/v2/reconciliation/detail', queryStringParameters: { transaction_id: 'TX-M-01' }, headers: { cookie: ck } });
      const pRes = await w.handler({
        httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
        headers: { cookie: ck, 'x-requested-with': 'XMLHttpRequest' },
        body: JSON.stringify({ transaction_id: 'TX-M-01', decision: 'REJECT', reason: 'Spoof attempt', role: 'ADMIN', roles: ['ADMIN'], actor_user_id: 'USR-ADMIN' })
      });
      assert(gRes.statusCode === 403 && dRes.statusCode === 403 && pRes.statusCode === 403,
        `Case 2/3 (${deniedRole}): GET queue, GET detail, and POST resolve (with role spoofing body) return 403 FORBIDDEN`);
    }

    // Backend direct role spoofing check even if valid gateway_secret were somehow held
    const spoofBackend = w.sandbox.ReconciliationService.resolveManualReconciliation({
      actor_user_id: 'USR-DONOR',
      role: 'ADMIN',
      roles: ['ADMIN', 'TREASURER'],
      transaction_id: 'TX-M-01',
      decision: 'REJECT',
      reason: 'Spoofing payload'
    }, 'TEST');
    assert(spoofBackend.success === false && spoofBackend.statusCode === 403 && spoofBackend.error === 'FORBIDDEN',
      'Case 4: Apps Script ReconciliationService ignores body role/roles and denies DONOR with 403 FORBIDDEN');
  }

  // 2. TREASURER & ADMIN allowed + Data Sanitization (zero PII / zero full account numbers / zero secrets)
  {
    const w = bootWorld();
    w.seedOrderAndTx({
      txDesc: `Donasi via donatur.rahasia@gmail.com ke ${OFFICIAL_BRI_ACC}`,
      txAlias: 'BRI-ACCOUNT'
    });

    const trCookie = w.cookieFor(w.users.find(x => x.role === 'TREASURER'));
    const adCookie = w.cookieFor(w.users.find(x => x.role === 'ADMIN'));

    const qResRaw = await w.handler({ httpMethod: 'GET', path: '/api/v2/reconciliation/queue', headers: { cookie: trCookie } });
    const dResRaw = await w.handler({
      httpMethod: 'GET', path: '/api/v2/reconciliation/detail',
      queryStringParameters: { transaction_id: 'TX-M-01' },
      headers: { cookie: adCookie }
    });

    const qJson = JSON.parse(qResRaw.body);
    const dJson = JSON.parse(dResRaw.body);
    const rawQueueStr = qResRaw.body + dResRaw.body;

    assert(qResRaw.statusCode === 200 && qJson.success === true && qJson.count === 1 &&
      qJson.data[0].transaction_id === 'TX-M-01',
      'Case 5a: TREASURER can fetch NEEDS_REVIEW transaction from /api/v2/reconciliation/queue');
    assert(dResRaw.statusCode === 200 && dJson.success === true && dJson.candidates.length === 1 &&
      dJson.candidates[0].payment_id === 'PAY-M-01',
      'Case 5b: ADMIN can inspect detail & candidate payments via /api/v2/reconciliation/detail');
    assert(!rawQueueStr.includes(OFFICIAL_BRI_ACC) &&
      !rawQueueStr.includes('donatur.rahasia@gmail.com') &&
      !rawQueueStr.includes('budi.rahasia@gmail.com') &&
      !rawQueueStr.includes('081234567890') &&
      !rawQueueStr.includes(GATEWAY_SECRET),
      'Case 6: Sensitive PII (emails, phone, full account number, gateway_secret) strictly absent from API responses');
  }

  // 3. Valid MANUAL MATCH + AuditLogs + Idempotent Replay + Zero New CREDIT Rows
  {
    const w = bootWorld();
    w.seedOrderAndTx({
      txAlias: 'BRI-ACCOUNT' // Needs proof_reference because generic alias
    });
    const txSheet = w.mockEnv.ss.getSheetByName(w.CONFIG.SHEETS.TRANSACTIONS);
    const initialTxRows = txSheet.getLastRow();
    const trCookie = w.cookieFor(w.users.find(x => x.role === 'TREASURER'));

    // Missing proof_reference rejected 422
    const noProofRes = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: trCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({
        transaction_id: 'TX-M-01',
        decision: 'MATCH',
        payment_id: 'PAY-M-01',
        reason: 'Coba match tanpa bukti mutasi'
      })
    });
    assert(noProofRes.statusCode === 422 && JSON.parse(noProofRes.body).error === 'INSUFFICIENT_PAYMENT_PROOF',
      'Case 7a: Generic alias MATCH without proof_reference rejected 422 INSUFFICIENT_PAYMENT_PROOF');

    // Empty reason rejected 400
    const emptyReasonRes = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: trCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({
        transaction_id: 'TX-M-01',
        decision: 'MATCH',
        payment_id: 'PAY-M-01',
        proof_reference: 'MUTASI-BRI-20261125-01',
        reason: '   '
      })
    });
    assert(emptyReasonRes.statusCode === 400,
      'Case 7b: Empty/whitespace reason rejected with HTTP 400');

    // Valid MATCH with proof_reference + reason
    const matchResRaw = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: trCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({
        transaction_id: 'TX-M-01',
        decision: 'MATCH',
        payment_id: 'PAY-M-01',
        proof_reference: 'MUTASI-BRI-20261125-01',
        reason: 'Cocok dengan mutasi koran resmi BRI pagi ini',
        role: 'ADMIN',
        actor_user_id: 'SPOOFED-ID'
      })
    });
    const matchJson = JSON.parse(matchResRaw.body);
    const payAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-M-01', 'TEST');
    const donAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-M-01', 'TEST');
    const txAfter = w.SpreadsheetService.getTransactions({ limit: 10 }, 'TEST').find(t => t.transaction_id === 'TX-M-01');
    const auditRows = w.mockEnv.ss.getSheetByName(w.CONFIG.SHEETS.AUDIT_LOGS).rows;
    const matchAudits = auditRows.filter(r => r[3] === 'MANUAL_RECONCILIATION_MATCH');

    assert(matchResRaw.statusCode === 200 && matchJson.success === true &&
      matchJson.actor_user_id === 'USR-TREASURER' &&
      payAfter.status === 'SUCCESS' && payAfter.reconciliation_decision === 'MANUAL_RESOLVED' &&
      donAfter.status === 'PAID' && txAfter.verification_status === 'VERIFIED' &&
      txAfter.matched_payment_id === 'PAY-M-01',
      'Case 8a: Valid manual MATCH commits Payment=SUCCESS (MANUAL_RESOLVED), Donation=PAID, Tx=VERIFIED under USR-TREASURER');
    assert(matchAudits.length >= 2 && matchAudits[matchAudits.length - 1][1] === 'USR-TREASURER' &&
      matchAudits[matchAudits.length - 1][6].includes('Cocok dengan mutasi koran resmi'),
      'Case 8b: AuditLogs records INTENDED + COMMITTED with actor_user_id, timestamp, decision, reason & snapshots');
    assert(txSheet.getLastRow() === initialTxRows,
      'Case 8c: Zero new CREDIT rows added to Transactions');

    // Idempotent replay of MATCH
    const replayResRaw = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: trCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({
        transaction_id: 'TX-M-01',
        decision: 'MATCH',
        payment_id: 'PAY-M-01',
        reason: 'Klik ulang tombol match'
      })
    });
    const replayJson = JSON.parse(replayResRaw.body);
    assert(replayResRaw.statusCode === 200 && replayJson.duplicate === true && replayJson.mutated === false,
      'Case 9: Repeated manual MATCH returns idempotent 200 (duplicate=true, mutated=false)');

    // Reject already linked transaction/payment -> 409
    w.seedOrderAndTx({ donId: 'DON-M-09B', payId: 'PAY-M-09B', txId: 'TX-M-09B', baseAmt: 120000, uniqueCode: 200 });
    const crossLink = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: trCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({
        transaction_id: 'TX-M-01',
        decision: 'MATCH',
        payment_id: 'PAY-M-09B',
        proof_reference: 'MUTASI-BRI-20261125-02',
        reason: 'Cross link attempt'
      })
    });
    assert(crossLink.statusCode === 409 && JSON.parse(crossLink.body).error === 'TRANSACTION_ALREADY_BOUND_TO_PAYMENT',
      'Case 10: Already-linked transaction cannot be re-matched to another payment (409)');
  }

  // 4. Valid REJECT + Idempotency + AuditLogs
  {
    const w = bootWorld();
    w.seedOrderAndTx({ txId: 'TX-REJ-01', skipOrder: true });
    const trCookie = w.cookieFor(w.users.find(x => x.role === 'TREASURER'));

    const rejRaw = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: trCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({
        transaction_id: 'TX-REJ-01',
        decision: 'REJECT',
        reason: 'Bukan mutasi donasi resmi melainkan salah transfer internal'
      })
    });
    const rejJson = JSON.parse(rejRaw.body);
    const txRej = w.SpreadsheetService.getTransactions({ limit: 10 }, 'TEST').find(t => t.transaction_id === 'TX-REJ-01');
    const rejReplay = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: trCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({
        transaction_id: 'TX-REJ-01',
        decision: 'REJECT',
        reason: 'Ulangi penolakan'
      })
    });
    const rejAudits = w.mockEnv.ss.getSheetByName(w.CONFIG.SHEETS.AUDIT_LOGS).rows.filter(r => r[3] === 'MANUAL_RECONCILIATION_REJECT');

    assert(rejRaw.statusCode === 200 && rejJson.success === true && txRej.verification_status === 'REJECTED' &&
      txRej.transaction_category !== 'DONATION' && rejAudits.length >= 2,
      'Case 11a: Valid REJECT marks Tx=REJECTED, keeps non-DONATION category, and records critical AuditLogs');
    assert(rejReplay.statusCode === 200 && JSON.parse(rejReplay.body).duplicate === true && JSON.parse(rejReplay.body).mutated === false,
      'Case 11b: Repeated REJECT is idempotent (duplicate=true, mutated=false)');
  }

  // 5. Strict validation guards: DEBIT denied, Amount mismatch, Bank mismatch, Wrong Account Alias, Period Expiry, Midtrans untouched
  {
    const w = bootWorld();
    const adCookie = w.cookieFor(w.users.find(x => x.role === 'ADMIN'));

    // DEBIT
    w.seedOrderAndTx({ donId: 'DON-D1', payId: 'PAY-D1', txId: 'TX-D1', txType: 'DEBIT' });
    const debitRes = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: adCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-D1', decision: 'MATCH', payment_id: 'PAY-D1', proof_reference: 'REF-12345', reason: 'Coba match debit' })
    });
    assert(debitRes.statusCode === 400 && JSON.parse(debitRes.body).error === 'NOT_CREDIT_TRANSACTION',
      'Case 12a: DEBIT transaction strictly rejected from manual MATCH (400 NOT_CREDIT_TRANSACTION)');

    // Amount mismatch
    w.seedOrderAndTx({ donId: 'DON-A1', payId: 'PAY-A1', txId: 'TX-A1', payAmount: 100342, txAmount: 100999 });
    const amtRes = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: adCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-A1', decision: 'MATCH', payment_id: 'PAY-A1', reason: 'Nominal beda' })
    });
    assert(amtRes.statusCode === 400 && JSON.parse(amtRes.body).error === 'AMOUNT_MISMATCH',
      'Case 12b: Mismatched amount rejected from manual MATCH (400 AMOUNT_MISMATCH)');

    // Bank mismatch
    w.seedOrderAndTx({ donId: 'DON-B1', payId: 'PAY-B1', txId: 'TX-B1', channel: 'BRI', txBank: 'BCA' });
    const bankRes = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: adCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-B1', decision: 'MATCH', payment_id: 'PAY-B1', reason: 'Bank beda' })
    });
    assert(bankRes.statusCode === 400 && JSON.parse(bankRes.body).error === 'BANK_MISMATCH',
      'Case 12c: Mismatched bank/channel rejected from manual MATCH (400 BANK_MISMATCH)');

    // Midtrans protection
    w.seedOrderAndTx({ donId: 'DON-MID', payId: 'PAY-MID', txId: 'TX-MID', method_type: 'PAYMENT_GATEWAY', channel: 'MIDTRANS', txBank: 'BRI' });
    const midRes = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: adCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-MID', decision: 'MATCH', payment_id: 'PAY-MID', reason: 'Target Midtrans' })
    });
    const midPayAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-MID', 'TEST');
    assert(midRes.statusCode === 409 && JSON.parse(midRes.body).error === 'NON_MANUAL_BANK_METHOD' &&
      midPayAfter.status === 'INITIATED' && midPayAfter.channel_code === 'MIDTRANS',
      'Case 12d: MIDTRANS payment rejected 409 NON_MANUAL_BANK_METHOD and untouched');

    // Out-of-window order: rejected without explicit exception, allowed WITH explicit audited exception
    w.seedOrderAndTx({
      donId: 'DON-EXP', payId: 'PAY-EXP', txId: 'TX-EXP',
      txDate: '2026-11-29T10:00:00.000Z',
      txAlias: MASKED_BRI_ALIAS
    });
    const expNoEx = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: adCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-EXP', decision: 'MATCH', payment_id: 'PAY-EXP', reason: 'Telat transfer' })
    });
    const expWithEx = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: adCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({
        transaction_id: 'TX-EXP', decision: 'MATCH', payment_id: 'PAY-EXP',
        reason: 'Transfer terkonfirmasi masuk meski melewati grace period',
        allow_period_exception: true,
        period_exception_reason: 'Kliring bank akhir pekan tertunda 2 hari'
      })
    });
    assert(expNoEx.statusCode === 400 && JSON.parse(expNoEx.body).error === 'ORDER_WINDOW_EXPIRED' &&
      expWithEx.statusCode === 200 && JSON.parse(expWithEx.body).success === true,
      'Case 12e: Expired window blocked by default and allowed only with explicit audited period exception');
  }

  // 6. Audit write failure (INTENDED & post-mutation rollback) + Partial write rollback + Concurrent Lock Timeout
  {
    const w = bootWorld();
    w.seedOrderAndTx({ donId: 'DON-AUD', payId: 'PAY-AUD', txId: 'TX-AUD', txAlias: MASKED_BRI_ALIAS });
    const trCookie = w.cookieFor(w.users.find(x => x.role === 'TREASURER'));

    // 6a. Fail AuditLogs on INTENDED -> aborts without mutation
    w.mockEnv.trap.failAudit = true;
    const audFail = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: trCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-AUD', decision: 'MATCH', payment_id: 'PAY-AUD', reason: 'Audit fail test' })
    });
    w.mockEnv.trap.failAudit = false;
    assert(audFail.statusCode === 500 && JSON.parse(audFail.body).error === 'CRITICAL_AUDIT_FAILED' &&
      w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-AUD', 'TEST').status === 'INITIATED',
      'Case 13a: AuditLogs write failure aborts mutation (500 CRITICAL_AUDIT_FAILED, zero mutations)');

    // 6b. Partial write failure on Donations -> rolls back Payments to INITIATED
    const origUpdate = w.SpreadsheetService.updateRecordById;
    w.SpreadsheetService.updateRecordById = function(tbl, id, obj, env) {
      if (tbl === w.CONFIG.SHEETS.DONATIONS && obj.status === 'PAID') {
        return { success: false, error: 'Simulated Donations write failure' };
      }
      return origUpdate(tbl, id, obj, env);
    };
    const partFail = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: trCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-AUD', decision: 'MATCH', payment_id: 'PAY-AUD', reason: 'Partial fail test' })
    });
    w.SpreadsheetService.updateRecordById = origUpdate;
    const partJson = JSON.parse(partFail.body);
    assert(partFail.statusCode === 500 && partJson.rolled_back === true && partJson.mutated === false &&
      w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-AUD', 'TEST').status === 'INITIATED',
      'Case 13b: Partial write failure triggers verified rollback of Payments back to INITIATED');

    // 6c. Concurrent ScriptLock timeout returns 429
    w.state.lockTimeout = true;
    const lockRes = await w.handler({
      httpMethod: 'POST', path: '/api/v2/reconciliation/resolve',
      headers: { cookie: trCookie, 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-AUD', decision: 'MATCH', payment_id: 'PAY-AUD', reason: 'Concurrent test' })
    });
    w.state.lockTimeout = false;
    assert(lockRes.statusCode === 429 && JSON.parse(lockRes.body).error === 'LOCK_TIMEOUT',
      'Case 14: Concurrent request failing to acquire ScriptLock returns 429 LOCK_TIMEOUT');
  }

  // 7. Frontend security & UI elements check
  {
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'index.html'), 'utf8');
    const apiJs = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'api.js'), 'utf8');
    const appJs = fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', 'app.js'), 'utf8');
    const netlifyToml = fs.readFileSync(path.join(__dirname, '..', 'netlify.toml'), 'utf8');

    assert(indexHtml.includes('id="section-reconciliation"') &&
      indexHtml.includes('id="reconQueueStatusFilter"') &&
      indexHtml.includes('id="manualReconReason"') &&
      indexHtml.includes('btnManualReconMatch') &&
      indexHtml.includes('btnManualReconReject'),
      'Case 15a: Frontend Review Queue HTML contains filter, reason form, and MATCH/REJECT controls');
    assert(!apiJs.includes('WEBHOOK_SECRET_KEY') && !appJs.includes('WEBHOOK_SECRET_KEY') &&
      apiJs.includes('/api/v2/reconciliation/queue') &&
      apiJs.includes('/api/v2/reconciliation/resolve') &&
      netlifyToml.includes('/api/v2/reconciliation/resolve'),
      'Case 15b: Frontend routes through BFF /api/v2/reconciliation/* without secrets');
  }

  console.log('\n======================================================');
  console.log(`🏁 MANUAL RECONCILIATION SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================\n');

  if (failed > 0) process.exit(1);
})();
