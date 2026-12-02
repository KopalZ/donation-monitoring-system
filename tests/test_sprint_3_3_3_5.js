/**
 * ============================================================================
 * test_sprint_3_3_3_5.js — Sprint 3.3.3.5 Regression Suite
 * Covers Tasks 1..7 from Final Audit Sprint 3.3.3.4 remediation:
 *   1. Gmail Transaction Classification (no keyword->DONATION heuristic)
 *   2. Legacy Verification Endpoint (/api/v2/verify & updateTransactionStatus)
 *   3. Dashboard & Program Totals Consistency (no unverified/double count)
 *   4. Expired Orders Sweeper (grace period expiry, ScriptLock, no triggers)
 *   5. Unique Code Policy Validation in commitReconciliation()
 *   6. GET Secret Fallback elimination for BFF routes
 *   7. claspignore & clasp safety audit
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

function assert(condition, name, detail = '') {
  if (condition) {
    console.log(`  \x1b[32m✔ PASS:\x1b[0m ${name}`);
    passed++;
  } else {
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${name}${detail ? ' -> ' + detail : ''}`);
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
      const res = [];
      for (let r = 0; r < this.numRows; r++) {
        const rowData = this.sheet.rows[this.row - 1 + r] || [];
        const slice = [];
        for (let c = 0; c < this.numCols; c++) {
          slice.push(rowData[this.col - 1 + c] !== undefined ? rowData[this.col - 1 + c] : '');
        }
        res.push(slice);
      }
      return res;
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
        throw new Error('Injected AuditLogs write failure');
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
const MASKED_BRI_ALIAS = 'BRI-9988***502';
const GATEWAY_SECRET = 'test-gateway-secret-3335';
const SESSION_SECRET = 'test-session-secret-sprint-3335-32ch!';

function bootWorld() {
  const mockEnv = createTrapSpreadsheet();
  const mockProps = {
    APP_ENV: 'TEST',
    SPREADSHEET_ID_TEST: 'MOCK_SPRINT_3335_SHEET',
    WEBHOOK_SECRET_KEY: GATEWAY_SECRET,
    BANK_TRANSFER_ACCOUNTS: JSON.stringify({
      BRI: { enabled: true, account_number: '998801007766502', account_holder: 'IKA UPI Test' }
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

  const bankSheet = mockEnv.ss.getSheetByName(CONFIG.SHEETS.BANK_CONFIG);
  bankSheet.getRange(2, 5).setValue('VERIFIED');
  bankSheet.getRange(2, 6).setValue(2);
  bankSheet.getRange(2, 7).setValue('2026-11-25T00:00:00.000Z');

  const users = [
    { user_id: 'USR-TR', email: 'tr@ikaupi.org', role: 'TREASURER' },
    { user_id: 'USR-AD', email: 'ad@ikaupi.org', role: 'ADMIN' },
    { user_id: 'USR-DN', email: 'dn@example.com', role: 'DONOR' },
    { user_id: 'USR-EX', email: 'ex@ikaupi.org', role: 'EXECUTIVE' }
  ];
  for (const u of users) {
    SpreadsheetService.appendRecord(CONFIG.SHEETS.USERS, {
      user_id: u.user_id, google_sub: 'sub-' + u.user_id, email: u.email,
      display_name: u.user_id, account_status: 'ACTIVE', token_version: 1,
      created_at: CREATED_ISO, updated_at: CREATED_ISO, last_login_at: CREATED_ISO
    }, 'TEST');
    SpreadsheetService.appendRecord(CONFIG.SHEETS.USER_ROLES, {
      user_role_id: 'ROL-' + u.user_id, user_id: u.user_id, role: u.role,
      assigned_by: 'SYSTEM', assigned_at: CREATED_ISO, status: 'ACTIVE'
    }, 'TEST');
  }

  const handler = createHandler({
    appsScriptUrl: 'https://script.google.com/macros/s/MOCK/exec',
    upstreamSecret: GATEWAY_SECRET,
    sessionSecret: SESSION_SECRET,
    appsScriptClient: {
      getUserStatus: async (sub) => JSON.parse(sandbox.doPost({
        postData: { contents: JSON.stringify({ action: 'auth_get_status', user_id: sub, gateway_secret: GATEWAY_SECRET }) }
      }).getContent())
    },
    fetchFn: async (url, init) => {
      const u = new URL(url);
      const qp = {};
      u.searchParams.forEach((v, k) => { qp[k] = v; });
      const res = init && init.method === 'POST'
        ? sandbox.doPost({ parameter: qp, postData: { contents: init.body || '{}' } })
        : sandbox.doGet({ parameter: qp });
      const txt = res && typeof res.getContent === 'function' ? res.getContent() : JSON.stringify(res);
      const parsed = JSON.parse(txt);
      return { status: parsed.statusCode || (parsed.success ? 200 : 400), text: async () => txt };
    }
  });

  function cookieFor(role) {
    const u = users.find(x => x.role === role);
    const jwt = signSessionJwt({ sub: u.user_id, email: u.email, token_version: 1 }, SESSION_SECRET);
    return `__Host-session=${jwt}`;
  }

  function seedOrder(donId, payId, opts = {}) {
    const baseAmt = opts.targetAmount !== undefined ? opts.targetAmount : 100000;
    const uniqueCode = opts.uniqueCode !== undefined ? opts.uniqueCode : 342;
    const totalAmt = opts.totalAmount !== undefined ? opts.totalAmount : (baseAmt + uniqueCode);
    SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
      id: donId,
      program_id: opts.programId || 'PRG-001',
      target_amount: baseAmt,
      unique_code: uniqueCode,
      total_amount: totalAmt,
      actual_received_amount: opts.actualReceived || 0,
      refunded_amount: opts.refunded || 0,
      status: opts.donStatus || 'PENDING',
      created_at: CREATED_ISO,
      paid_at: opts.paidAt || ''
    }, 'TEST');
    SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, {
      id: payId,
      donation_id: donId,
      payment_number: opts.paymentNumber || ('INV/' + payId),
      method_type: opts.methodType || 'MANUAL_BANK_TRANSFER',
      channel_code: opts.channel || 'BRI',
      amount: opts.payAmount !== undefined ? opts.payAmount : totalAmt,
      paid_amount: opts.payPaid || 0,
      refunded_amount: 0,
      status: opts.payStatus || 'INITIATED',
      external_reference_id: opts.externalRef || '',
      reconciliation_decision: 'NONE',
      match_confidence_score: 0,
      created_at: CREATED_ISO,
      expires_at: opts.expiresAt || EXPIRES_ISO,
      grace_period_expires_at: opts.graceAt || GRACE_ISO
    }, 'TEST');
  }

  return { mockEnv, state, sandbox, CONFIG, SpreadsheetService, handler, cookieFor, seedOrder };
}

(async () => {
  console.log('\n======================================================');
  console.log('🧪 SPRINT 3.3.3.5 — INTEGRITY & DEPLOYMENT SAFETY SUITE');
  console.log('======================================================\n');

  // --------------------------------------------------------------------------
  // TASK 1: Gmail Transaction Classification (no heuristic DONATION)
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    const { BankParsers, TransactionService, ReconciliationService, MidtransService } = w.sandbox;

    // 1.1 CREDIT with "Donasi Beasiswa" without order -> TRANSFER_IN (not DONATION)
    const parsedDonasi = BankParsers.parseBankEmail(
      'brimo@bri.co.id', 'Notifikasi Transaksi BRImo',
      'Jenis Transaksi : Dana Masuk / Kredit\nNominal : Rp 100.342\nNomor Rekening : 998801007766502\nTanggal : 25 November 2026, 18:30 WIB\nKeterangan : Donasi Beasiswa Alumni\nNo. Ref : BRI-T1-001'
    );
    const saved1 = TransactionService.processTransaction(parsedDonasi, 'GMAIL_AUTO', 'TEST');
    assert(saved1.success && saved1.transaction.transaction_category === 'TRANSFER_IN',
      'Task 1.1: CREDIT "Donasi Beasiswa" without reconciled order stays TRANSFER_IN (not DONATION)');

    // 1.2 CREDIT personal transfer with "amal" -> TRANSFER_IN (not DONATION)
    const saved2 = TransactionService.processTransaction({
      transaction_id: 'TX-T1-AMAL',
      bank: 'BRI',
      transaction_type: 'CREDIT',
      transaction_category: 'DONATION', // Even if hint says DONATION, unlinked GMAIL_AUTO stays non-DONATION
      amount: 50000,
      description: 'Transfer pribadi uang amal teman kantor',
      transaction_date: TX_ISO,
      account_alias: MASKED_BRI_ALIAS,
      source_message_id: 'msg-t1-amal'
    }, 'GMAIL_AUTO', 'TEST');
    assert(saved2.success && saved2.transaction.transaction_category === 'TRANSFER_IN',
      'Task 1.2: CREDIT with keyword "amal" stays TRANSFER_IN (not DONATION)');

    // 1.3 Gmail CREDIT that passes manual MATCH becomes DONATION
    w.seedOrder('DON-T1', 'PAY-T1', { targetAmount: 100000, uniqueCode: 342 });
    const matchRes = ReconciliationService.resolveManualReconciliation({
      actor_user_id: 'USR-TR',
      transaction_id: 'BRI-T1-001',
      decision: 'MATCH',
      payment_id: 'PAY-T1',
      proof_reference: 'MUTASI-BRI-T1-001',
      reason: 'Cocok dengan order resmi DON-T1'
    }, 'TEST');
    const matchedTx = w.SpreadsheetService.findRecordById('Transactions', 'BRI-T1-001', 'TEST');
    assert(matchRes.success === true && matchedTx.transaction_category === 'DONATION' && matchedTx.verification_status === 'VERIFIED',
      'Task 1.3: Gmail CREDIT matched via reconciliation transitions cleanly to DONATION + VERIFIED');

    // 1.4 Gmail CREDIT in NEEDS_REVIEW stays non-DONATION
    const saved4 = TransactionService.processTransaction({
      transaction_id: 'TX-T1-NR',
      bank: 'BRI',
      transaction_type: 'CREDIT',
      amount: 75000,
      description: 'Infaq Pendidikan',
      transaction_date: TX_ISO,
      account_alias: 'BRI-ACCOUNT',
      verification_status: 'NEEDS_REVIEW',
      source_message_id: 'msg-t1-nr'
    }, 'GMAIL_AUTO', 'TEST');
    assert(saved4.success && saved4.transaction.verification_status === 'NEEDS_REVIEW' &&
      saved4.transaction.transaction_category !== 'DONATION',
      'Task 1.4: Gmail CREDIT in NEEDS_REVIEW is NOT categorized as DONATION');

    // 1.5 DEBIT with "donasi" -> TRANSFER_OUT (never DONATION)
    const debitParsed = BankParsers.parseBankEmail(
      'tanya@jago.com', 'Transfer berhasil',
      'Jenis Transaksi : Transaksi Keluar\nNominal : Rp 50.000\nCatatan : Donasi Penyaluran Beasiswa\nTanggal : 25 November 2026'
    );
    const saved5 = TransactionService.processTransaction(debitParsed, 'GMAIL_AUTO', 'TEST');
    assert(saved5.success && saved5.transaction.transaction_type === 'DEBIT' &&
      saved5.transaction.transaction_category !== 'DONATION',
      'Task 1.5: DEBIT with donation description is NEVER categorized as DONATION');

    // 1.6 Midtrans settlement still records DONATION + VERIFIED
    w.seedOrder('DON-MID-T1', 'PAY-MID-T1', {
      targetAmount: 250000, uniqueCode: 0, totalAmount: 250000,
      payAmount: 250000, methodType: 'PAYMENT_GATEWAY', channel: 'MIDTRANS',
      paymentNumber: 'INV-MID-T1'
    });
    const midSettle = MidtransService.confirmPayment({
      order_id: 'INV-MID-T1',
      midtrans_transaction_id: 'MT-T1-999',
      gross_amount: '250000.00',
      mapped_payment_status: 'SUCCESS',
      mapped_donation_status: 'PAID',
      mapped_action: 'CONFIRM',
      payment_type: 'qris'
    }, 'TEST');
    const midTx = w.SpreadsheetService.findRecordById('Transactions', 'MT-T1-999', 'TEST');
    assert(midSettle.success === true && midTx && midTx.transaction_category === 'DONATION' &&
      midTx.verification_status === 'VERIFIED' && midTx.source === 'MIDTRANS_WEBHOOK',
      'Task 1.6: Midtrans settlement still records DONATION + VERIFIED cleanly');
  }

  // --------------------------------------------------------------------------
  // TASK 2: Legacy /api/v2/verify & updateTransactionStatus Hardening
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    const { SpreadsheetService, CONFIG } = w;
    // Seed GMAIL_AUTO tx & non-Gmail MANUAL_INPUT tx & Midtrans tx
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-GM-V', bank: 'BRI', transaction_date: TX_ISO, received_at: TX_ISO,
      transaction_type: 'CREDIT', amount: 100342, description: 'Test Gmail', account_alias: MASKED_BRI_ALIAS,
      source: 'GMAIL_AUTO', verification_status: 'UNVERIFIED', processing_status: 'PROCESSED',
      source_message_id: 'm-v1', transaction_category: 'TRANSFER_IN'
    }, 'TEST');
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-MAN-V', bank: 'BCA', transaction_date: TX_ISO, received_at: TX_ISO,
      transaction_type: 'CREDIT', amount: 100000, description: 'Manual entry', account_alias: 'BCA-MANUAL',
      source: 'MANUAL_INPUT', verification_status: 'UNVERIFIED', processing_status: 'PROCESSED',
      source_message_id: 'm-v2', transaction_category: 'DONATION'
    }, 'TEST');
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-MT-V', bank: 'QRIS', transaction_date: TX_ISO, received_at: TX_ISO,
      transaction_type: 'CREDIT', amount: 50000, description: 'Midtrans', account_alias: 'MIDTRANS-GATEWAY',
      source: 'MIDTRANS_WEBHOOK', verification_status: 'VERIFIED', processing_status: 'PROCESSED',
      source_message_id: 'm-v3', transaction_category: 'DONATION'
    }, 'TEST');

    // Role checks
    const unauthV = await w.handler({
      httpMethod: 'POST', path: '/api/v2/verify',
      headers: { 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-MAN-V', new_status: 'VERIFIED' })
    });
    const donorV = await w.handler({
      httpMethod: 'POST', path: '/api/v2/verify',
      headers: { cookie: w.cookieFor('DONOR'), 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-MAN-V', new_status: 'VERIFIED' })
    });
    assert(unauthV.statusCode === 401 && donorV.statusCode === 403,
      'Task 2.1: /api/v2/verify rejects unauthenticated (401) and DONOR (403)');

    // GMAIL_AUTO -> VERIFIED without payment_id MUST be rejected 400
    const gmailVerifyReject = await w.handler({
      httpMethod: 'POST', path: '/api/v2/verify',
      headers: { cookie: w.cookieFor('TREASURER'), 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-GM-V', new_status: 'VERIFIED', reason: 'Coba bypass' })
    });
    assert(gmailVerifyReject.statusCode === 400 &&
      JSON.parse(gmailVerifyReject.body).error === 'GMAIL_AUTO_REQUIRES_MANUAL_RECONCILIATION' &&
      SpreadsheetService.findRecordById(CONFIG.SHEETS.TRANSACTIONS, 'TX-GM-V', 'TEST').verification_status === 'UNVERIFIED',
      'Task 2.2: /api/v2/verify strictly rejects GMAIL_AUTO -> VERIFIED without payment_id');

    // GMAIL_AUTO -> NEEDS_REVIEW triage allowed and writes AuditLogs with session actor
    const gmailTriageOk = await w.handler({
      httpMethod: 'POST', path: '/api/v2/verify',
      headers: { cookie: w.cookieFor('TREASURER'), 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-GM-V', new_status: 'NEEDS_REVIEW', actor_user_id: 'SPOOF', reason: 'Butuh cek' })
    });
    const auditLogs = w.mockEnv.ss.getSheetByName(CONFIG.SHEETS.AUDIT_LOGS).rows;
    const triageAudit = auditLogs.find(r => r[5] === 'TX-GM-V' && r[3] === 'VERIFY_TRANSACTION');
    assert(gmailTriageOk.statusCode === 200 && triageAudit && triageAudit[1] === 'USR-TR',
      'Task 2.3: Non-VERIFIED triage on GMAIL_AUTO succeeds and logs verified session actor_user_id');

    // MIDTRANS_WEBHOOK protected
    const mtReject = await w.handler({
      httpMethod: 'POST', path: '/api/v2/verify',
      headers: { cookie: w.cookieFor('ADMIN'), 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-MT-V', new_status: 'REJECTED' })
    });
    assert(mtReject.statusCode === 409 && JSON.parse(mtReject.body).error === 'MIDTRANS_MANAGED_BY_GATEWAY',
      'Task 2.4: /api/v2/verify refuses modifying MIDTRANS_WEBHOOK transactions (409)');

    // Audit failure rolls back manual status update
    w.mockEnv.trap.failAudit = true;
    const audFailV = await w.handler({
      httpMethod: 'POST', path: '/api/v2/verify',
      headers: { cookie: w.cookieFor('ADMIN'), 'x-requested-with': 'XMLHttpRequest' },
      body: JSON.stringify({ transaction_id: 'TX-MAN-V', new_status: 'VERIFIED' })
    });
    w.mockEnv.trap.failAudit = false;
    assert(audFailV.statusCode === 500 && JSON.parse(audFailV.body).error === 'CRITICAL_AUDIT_FAILED' &&
      SpreadsheetService.findRecordById(CONFIG.SHEETS.TRANSACTIONS, 'TX-MAN-V', 'TEST').verification_status === 'UNVERIFIED',
      'Task 2.5: Critical audit failure in updateTransactionStatus rolls back status change');
  }

  // --------------------------------------------------------------------------
  // TASK 3: Dashboard Consistency & No Double Counting
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    const { SpreadsheetService, MidtransService, ReconciliationService, ProgramService } = w.sandbox;

    SpreadsheetService.appendRecord('ScholarshipPrograms', {
      id: 'PRG-001', code: 'BEASISWA-01', title: 'Beasiswa Test', slug: 'beasiswa-test',
      target_amount: 5000000, is_active: true, created_at: CREATED_ISO, updated_at: CREATED_ISO
    }, 'TEST');

    // Unverified & Needs Review Gmail tx (even with legacy DONATION tag!) must NEVER count in dashboard
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-D-UNV', bank: 'BRI', transaction_date: TX_ISO, received_at: TX_ISO,
      transaction_type: 'CREDIT', amount: 900000, description: 'Legacy keyword unverified',
      account_alias: MASKED_BRI_ALIAS, source: 'GMAIL_AUTO',
      verification_status: 'UNVERIFIED', processing_status: 'PROCESSED',
      source_message_id: 'm-d1', transaction_category: 'DONATION', matched_payment_id: ''
    }, 'TEST');
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-D-NR', bank: 'BRI', transaction_date: TX_ISO, received_at: TX_ISO,
      transaction_type: 'CREDIT', amount: 800000, description: 'Needs review',
      account_alias: MASKED_BRI_ALIAS, source: 'GMAIL_AUTO',
      verification_status: 'NEEDS_REVIEW', processing_status: 'PROCESSED',
      source_message_id: 'm-d2', transaction_category: 'DONATION', matched_payment_id: ''
    }, 'TEST');

    const dashBefore = SpreadsheetService.getDashboardSummary('TEST');
    const pubBefore = SpreadsheetService.getPublicAggregateStats('TEST');
    assert(dashBefore.kpi.total_accumulated_donations === 0 && pubBefore.total_accumulated_donations === 0,
      'Task 3.1: UNVERIFIED and NEEDS_REVIEW Gmail transactions excluded from dashboard & public stats');

    // Add valid matched Gmail donation (100,342) + Midtrans settlement (200,000) + PARTIAL Donation (50,000 received, 10,000 refunded => net 40,000)
    w.seedOrder('DON-D3', 'PAY-D3', { targetAmount: 100000, uniqueCode: 342 });
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-D-MAT', bank: 'BRI', transaction_date: TX_ISO, received_at: TX_ISO,
      transaction_type: 'CREDIT', amount: 100342, description: 'Match payment',
      account_alias: MASKED_BRI_ALIAS, source: 'GMAIL_AUTO',
      verification_status: 'NEEDS_REVIEW', processing_status: 'PROCESSED',
      source_message_id: 'm-d3', transaction_category: 'TRANSFER_IN', matched_payment_id: ''
    }, 'TEST');
    ReconciliationService.resolveManualReconciliation({
      actor_user_id: 'USR-TR', transaction_id: 'TX-D-MAT', decision: 'MATCH',
      payment_id: 'PAY-D3', proof_reference: 'REF-D3', reason: 'Match valid'
    }, 'TEST');

    w.seedOrder('DON-D4', 'PAY-D4', {
      targetAmount: 200000, uniqueCode: 0, totalAmount: 200000, payAmount: 200000,
      methodType: 'PAYMENT_GATEWAY', channel: 'MIDTRANS', paymentNumber: 'INV-D4'
    });
    MidtransService.confirmPayment({
      order_id: 'INV-D4', midtrans_transaction_id: 'MT-D4', gross_amount: '200000.00',
      mapped_payment_status: 'SUCCESS', mapped_donation_status: 'PAID', mapped_action: 'CONFIRM', payment_type: 'qris'
    }, 'TEST');

    // Duplicate corrupt row referencing PAY-D3 in Transactions must be deduplicated in dashboard
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-D-DUP', bank: 'BRI', transaction_date: TX_ISO, received_at: TX_ISO,
      transaction_type: 'CREDIT', amount: 100342, description: 'Corrupt duplicate link',
      account_alias: MASKED_BRI_ALIAS, source: 'GMAIL_AUTO',
      verification_status: 'VERIFIED', processing_status: 'PROCESSED',
      source_message_id: 'm-d-dup', transaction_category: 'DONATION', matched_payment_id: 'PAY-D3'
    }, 'TEST');

    // Partial donation net calculation (50,000 - 10,000 = 40,000) in Donations
    w.seedOrder('DON-D5', 'PAY-D5', {
      targetAmount: 100000, uniqueCode: 111, donStatus: 'PARTIAL', actualReceived: 50000, refunded: 10000,
      payStatus: 'PENDING'
    });

    const dashAfter = SpreadsheetService.getDashboardSummary('TEST');
    const progTotal = SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
    const progObj = ProgramService.getProgramById('PRG-001', 'TEST');

    // Dashboard expects ONLY 100342 (TX-D-MAT) + 200000 (MT-D4) = 300342 (no unverified, no duplicate PAY-D3, no Donations+Transactions double count)
    assert(dashAfter.kpi.total_accumulated_donations === 300342,
      'Task 3.2: Dashboard counts verified MATCH + Midtrans settlement once without double-counting',
      `got ${dashAfter.kpi.total_accumulated_donations}`);
    // Program total expects 100342 (PAID) + 200000 (PAID) + 40000 (PARTIAL net) = 340342
    assert(progTotal === 340342 && progObj.collected_amount === 340342,
      'Task 3.3: Program collected total counts PAID + net PARTIAL from Donations without double-counting Transactions',
      `got ${progTotal}`);
  }

  // --------------------------------------------------------------------------
  // TASK 4: Expired Orders Sweeper
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    const { DonationOrderService } = w.sandbox;
    const { SpreadsheetService, CONFIG } = w;

    // 4a. Past grace_period INITIATED/PENDING -> should expire
    w.seedOrder('DON-EXP-1', 'PAY-EXP-1', {
      donStatus: 'PENDING', payStatus: 'INITIATED',
      expiresAt: '2026-11-26T08:00:00.000Z', graceAt: '2026-11-27T08:00:00.000Z'
    });
    // 4b. Still inside grace period -> must NOT expire
    w.seedOrder('DON-ACT-1', 'PAY-ACT-1', {
      donStatus: 'PENDING', payStatus: 'PENDING',
      expiresAt: '2026-11-27T08:00:00.000Z', graceAt: '2026-11-28T08:00:00.000Z'
    });
    // 4c. Terminal / protected states (PAID/SUCCESS, PARTIAL, REFUNDED, IN_DOUBT) with old dates -> NEVER expire
    w.seedOrder('DON-PAID-1', 'PAY-PAID-1', {
      donStatus: 'PAID', payStatus: 'SUCCESS', graceAt: '2026-11-20T08:00:00.000Z'
    });
    w.seedOrder('DON-ID-1', 'PAY-ID-1', {
      donStatus: 'IN_DOUBT', payStatus: 'PENDING', graceAt: '2026-11-20T08:00:00.000Z'
    });

    // 4d. Linked in Transactions -> must NEVER expire
    w.seedOrder('DON-LNK-1', 'PAY-LNK-1', {
      donStatus: 'PENDING', payStatus: 'INITIATED', graceAt: '2026-11-20T08:00:00.000Z'
    });
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-LNK-1', bank: 'BRI', transaction_date: TX_ISO, received_at: TX_ISO,
      transaction_type: 'CREDIT', amount: 100342, description: 'Linked', account_alias: MASKED_BRI_ALIAS,
      source: 'GMAIL_AUTO', verification_status: 'UNVERIFIED', processing_status: 'PROCESSED',
      source_message_id: 'm-lnk1', transaction_category: 'TRANSFER_IN', matched_payment_id: 'PAY-LNK-1'
    }, 'TEST');

    const nowAfterGraceMs = new Date('2026-11-27T12:00:00.000Z').getTime();

    // ScriptLock timeout check
    w.state.lockTimeout = true;
    const lockedSweep = DonationOrderService.expireOverdueOrders({ nowMs: nowAfterGraceMs }, 'TEST');
    w.state.lockTimeout = false;
    assert(lockedSweep.success === false && lockedSweep.statusCode === 429 &&
      SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-EXP-1', 'TEST').status === 'INITIATED',
      'Task 4a: expireOverdueOrders aborts cleanly with 429 LOCK_TIMEOUT when ScriptLock unavailable');

    // Real sweep at 2026-11-27T12:00Z
    const sweepRes = DonationOrderService.expireOverdueOrders({ nowMs: nowAfterGraceMs }, 'TEST');
    assert(sweepRes.success === true && sweepRes.expired_count === 1 && sweepRes.expired_ids[0].payment_id === 'PAY-EXP-1',
      'Task 4b: expireOverdueOrders expires ONLY past-grace unlinked PENDING/INITIATED order');
    assert(SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-EXP-1', 'TEST').status === 'EXPIRED' &&
      SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-EXP-1', 'TEST').status === 'EXPIRED',
      'Task 4c: Expired Payment & Donation both set to EXPIRED');
    assert(SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-ACT-1', 'TEST').status === 'PENDING' &&
      SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-PAID-1', 'TEST').status === 'SUCCESS' &&
      SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-PAID-1', 'TEST').status === 'PAID' &&
      SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-ID-1', 'TEST').status === 'IN_DOUBT' &&
      SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-LNK-1', 'TEST').status === 'INITIATED',
      'Task 4d: In-grace, PAID/SUCCESS, IN_DOUBT, and reverse-linked orders remain untouched');
  }

  // --------------------------------------------------------------------------
  // TASK 5: Unique Code Validation in commitReconciliation()
  // --------------------------------------------------------------------------
  {
    const badCases = [
      { label: 'empty unique_code', target: 100000, unique: '', total: 100000, err: 'UNIQUE_CODE_POLICY_VIOLATION' },
      { label: 'zero unique_code', target: 100000, unique: 0, total: 100000, err: 'UNIQUE_CODE_POLICY_VIOLATION' },
      { label: 'negative unique_code', target: 100000, unique: -5, total: 99995, err: 'UNIQUE_CODE_POLICY_VIOLATION' },
      { label: 'unique_code > 999', target: 100000, unique: 1000, total: 101000, err: 'UNIQUE_CODE_POLICY_VIOLATION' },
      { label: 'target_amount < 10000', target: 5000, unique: 342, total: 5342, err: 'MIN_DONATION_POLICY_VIOLATION' }
    ];
    for (const bc of badCases) {
      const w = bootWorld();
      w.seedOrder('DON-U1', 'PAY-U1', { targetAmount: bc.target, uniqueCode: bc.unique, totalAmount: bc.total, payAmount: bc.total });
      w.SpreadsheetService.saveTransaction({
        transaction_id: 'TX-U1', bank: 'BRI', transaction_date: TX_ISO, received_at: TX_ISO,
        transaction_type: 'CREDIT', amount: bc.total, description: 'Unique test', account_alias: MASKED_BRI_ALIAS,
        source: 'GMAIL_AUTO', verification_status: 'UNVERIFIED', processing_status: 'PROCESSED',
        source_message_id: 'm-u1', transaction_category: 'TRANSFER_IN'
      }, 'TEST');
      const res = w.sandbox.ReconciliationService.commitReconciliation({ transaction_id: 'TX-U1' }, 'TEST');
      assert(res.success === false && res.statusCode === 400 && res.error === bc.err && res.mutated === false,
        `Task 5 (${bc.label}): commitReconciliation rejects with 400 ${bc.err}`);
    }
  }

  // --------------------------------------------------------------------------
  // TASK 6: GET Secret Fallback Removal & Header/Body Contract
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    // Query param secret on doGet summary / transactions / review_queue -> REJECTED 401
    for (const act of ['summary', 'transactions', 'review_queue']) {
      const qGet = JSON.parse(w.sandbox.doGet({
        parameter: { action: act, key: GATEWAY_SECRET, secret: GATEWAY_SECRET, api_key: GATEWAY_SECRET }
      }).getContent());
      assert(qGet.success === false && qGet.statusCode === 401,
        `Task 6a: doGet?action=${act} rejects URL query secrets with 401`);
    }

    // Header secret on doGet summary -> allowed
    const hGet = JSON.parse(w.sandbox.doGet({
      parameter: { action: 'summary' },
      headers: { 'X-Webhook-Secret': GATEWAY_SECRET }
    }).getContent());
    assert(hGet.success === true && hGet.statusCode === 200,
      'Task 6b: doGet?action=summary accepts X-Webhook-Secret header');

    // Public endpoints work with zero secrets
    for (const pubAct of ['ping', 'public_stats', 'programs', 'bank_channels']) {
      const pGet = JSON.parse(w.sandbox.doGet({ parameter: { action: pubAct } }).getContent());
      assert(pGet.success === true && pGet.statusCode === 200,
        `Task 6c: Public endpoint doGet?action=${pubAct} remains accessible without secret`);
    }

    // doPost verify rejects query-only secret; accepts body gateway_secret
    w.SpreadsheetService.saveTransaction({
      transaction_id: 'TX-T6', bank: 'BCA', transaction_date: TX_ISO, received_at: TX_ISO,
      transaction_type: 'CREDIT', amount: 50000, description: 'Manual', account_alias: 'BCA-1',
      source: 'MANUAL_INPUT', verification_status: 'UNVERIFIED', processing_status: 'PROCESSED',
      source_message_id: 'm-t6', transaction_category: 'DONATION'
    }, 'TEST');
    const qVerify = JSON.parse(w.sandbox.doPost({
      parameter: { action: 'verify', key: GATEWAY_SECRET },
      postData: { contents: JSON.stringify({ action: 'verify', transaction_id: 'TX-T6', new_status: 'NEEDS_REVIEW' }) }
    }).getContent());
    const bVerify = JSON.parse(w.sandbox.doPost({
      parameter: {},
      postData: { contents: JSON.stringify({ action: 'verify', gateway_secret: GATEWAY_SECRET, actor_user_id: 'USR-AD', transaction_id: 'TX-T6', new_status: 'NEEDS_REVIEW' }) }
    }).getContent());
    assert(qVerify.success === false && qVerify.statusCode === 401 && bVerify.success === true && bVerify.statusCode === 200,
      'Task 6d: doPost action=verify rejects query secret (401) and accepts POST body gateway_secret');
  }

  // --------------------------------------------------------------------------
  // TASK 7: .claspignore & apps-script clasp safety verification
  // --------------------------------------------------------------------------
  {
    const claspIgnore = fs.readFileSync(path.join(__dirname, '..', '.claspignore'), 'utf8');
    const appsClaspIgnore = fs.readFileSync(path.join(__dirname, '..', 'apps-script', '.claspignore'), 'utf8');
    const rootClaspJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '.clasp.json'), 'utf8'));
    assert(claspIgnore.includes('frontend/**') &&
      claspIgnore.includes('netlify/**') &&
      claspIgnore.includes('tests/**') &&
      claspIgnore.includes('node_modules/**'),
      'Task 7a: Root .claspignore blocks frontend, netlify, tests, and node_modules from clasp upload');
    assert(appsClaspIgnore.includes('**/**') &&
      appsClaspIgnore.includes('!appsscript.json') &&
      appsClaspIgnore.includes('!*.gs') &&
      appsClaspIgnore.includes('.netlify/**') &&
      appsClaspIgnore.includes('.clasp.json') &&
      appsClaspIgnore.includes('.gitignore') &&
      rootClaspJson.rootDir === 'apps-script',
      'Task 7b: apps-script/.claspignore excludes .netlify/.clasp.json/.gitignore while allowing only appsscript.json & *.gs');
  }

  console.log('\n======================================================');
  console.log(`🏁 SPRINT 3.3.3.5 SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================\n');

  if (failed > 0) process.exit(1);
})();
