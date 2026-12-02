/**
 * ============================================================================
 * test_sprint_3_3_3_12.js — Sprint 3.3.3.12 Pre-Staging Security & Hardening Tests
 * Covers:
 *   1. Refund with transaction_id different from external_reference_id -> 409 REFUND_TRANSACTION_MISMATCH, 0 mutations
 *   2. Refund on non-PAYMENT_GATEWAY payment (MANUAL_BANK_TRANSFER) -> 409 REFUND_INVALID_PAYMENT_METHOD, 0 mutations
 *   3. Duplicate refund when AuditLogs unavailable & refunded_amount > 0 -> 503 fail-closed (no double deduction)
 *   4. Empty AuditLogs with historical refunded_amount > 0 -> 409 REFUND_HISTORY_UNVERIFIABLE fail-closed
 *   5. AuditLogs read throws exception -> 503 REFUND_AUDIT_UNAVAILABLE fail-closed
 *   6. Normal duplicate refund remains idempotent (duplicate: true)
 *   7. Two distinct refund IDs still accumulate accurately
 *   8. Public stats upstream HTML 500 -> 502 BAD_GATEWAY JSON + field allowlist strips unexpected properties
 *   9. Public stats works (200) without WEBHOOK_SECRET_KEY
 *  10. Settlement & refund regression preserves existing payment flow & Dashboard/Program parity
 * ============================================================================
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const apiProxy = require('../netlify/functions/api-proxy');
const midtransWebhook = require('../netlify/functions/midtrans-webhook');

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

function createMockSpreadsheet() {
  const sheets = {};
  const hooks = { throwOnAuditRead: false };

  class MockRange {
    constructor(sheet, row, col, numRows, numCols) {
      this.sheet = sheet; this.row = row; this.col = col;
      this.numRows = numRows; this.numCols = numCols;
    }
    getValues() {
      if (hooks.throwOnAuditRead && this.sheet.name === 'AuditLogs' && this.row >= 2) {
        throw new Error('Injected AuditLogs read failure');
      }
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
    appendRow(rowValues) { this.rows.push([...rowValues]); }
    setFrozenRows() {}
    setColumnWidth() {}
  }

  return {
    hooks,
    dropAuditSheet: () => { delete sheets['AuditLogs']; },
    clearAuditRowsKeepHeader: () => {
      if (sheets['AuditLogs'] && sheets['AuditLogs'].rows.length > 0) {
        sheets['AuditLogs'].rows = [sheets['AuditLogs'].rows[0]];
      }
    },
    getSheetByName: (name) => sheets[name] || null,
    insertSheet: (name) => { const s = new MockSheet(name); sheets[name] = s; return s; },
    getSheets: () => Object.values(sheets)
  };
}

const CREATED_ISO = '2026-11-25T08:00:00.000Z';
const SETTLED_ISO = '2026-11-25T09:00:00.000Z';
const SERVER_KEY = 'SB-Mid-server-TESTKEY-33312';
const GW_SECRET = 'test-gw-secret-33312';

function bootWorld() {
  const mockSs = createMockSpreadsheet();
  const mockProps = {
    APP_ENV: 'TEST',
    SPREADSHEET_ID_TEST: 'MOCK_SPRINT_33312',
    WEBHOOK_SECRET_KEY: GW_SECRET
  };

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
    SpreadsheetApp: { openById: () => mockSs, getActiveSpreadsheet: () => mockSs },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {}, hasLock: () => true })
    },
    ContentService: {
      createTextOutput: (txt) => ({ _text: txt, setMimeType() { return this; }, getContent() { return this._text; } }),
      MimeType: { JSON: 'JSON' }
    }
  };
  vm.createContext(sandbox);

  for (const f of [
    'Config.gs', 'SpreadsheetService.gs', 'NotificationService.gs',
    'BankParsers.gs', 'TransactionService.gs', 'ProgramService.gs',
    'DonationOrderService.gs', 'MidtransService.gs', 'WebhookService.gs', 'Code.gs'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', f), 'utf8'), sandbox);
  }

  const { CONFIG, SpreadsheetService, MidtransService } = sandbox;
  SpreadsheetService.setupExtendedDatabase('TEST');

  SpreadsheetService.appendRecord(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS, {
    id: 'PRG-001', code: 'BEASISWA-01', title: 'Beasiswa Test', slug: 'beasiswa-test',
    description: 'Test', category: 'Beasiswa', target_amount: 10000000,
    start_date: '2026-01-01', end_date: '2027-01-01', is_active: true,
    created_at: CREATED_ISO, updated_at: CREATED_ISO
  }, 'TEST');

  function seedOrder(donId, payId, opts = {}) {
    const amt = opts.amount !== undefined ? opts.amount : 200000;
    SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
      id: donId,
      program_id: 'PRG-001',
      target_amount: amt,
      unique_code: 0,
      total_amount: amt,
      actual_received_amount: opts.actualReceived !== undefined ? opts.actualReceived : amt,
      refunded_amount: opts.refunded !== undefined ? opts.refunded : 0,
      status: opts.donStatus || 'PAID',
      created_at: CREATED_ISO,
      paid_at: opts.paidAt || SETTLED_ISO,
      refunded_at: opts.refundedAt || ''
    }, 'TEST');
    SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, {
      id: payId,
      donation_id: donId,
      payment_number: opts.paymentNumber || ('INV-' + payId),
      method_type: opts.methodType || 'PAYMENT_GATEWAY',
      channel_code: opts.channel || 'MIDTRANS',
      amount: amt,
      paid_amount: opts.paidAmount !== undefined ? opts.paidAmount : amt,
      refunded_amount: opts.payRefunded !== undefined ? opts.payRefunded : 0,
      status: opts.payStatus || 'SUCCESS',
      external_reference_id: opts.externalRef !== undefined ? opts.externalRef : ('mt-' + payId),
      reconciliation_decision: 'NONE',
      match_confidence_score: 0,
      created_at: CREATED_ISO
    }, 'TEST');
  }

  const webhookHandler = midtransWebhook.createHandler({
    serverKey: SERVER_KEY,
    appsScriptUrl: 'https://script.google.com/macros/s/MOCK/exec',
    gatewaySecret: GW_SECRET,
    fetchFn: async (url, init) => {
      const u = new URL(url);
      const qp = {};
      u.searchParams.forEach((v, k) => { qp[k] = v; });
      const res = sandbox.doPost({ parameter: qp, postData: { contents: init.body || '{}' } });
      const txt = res.getContent();
      const parsed = JSON.parse(txt);
      return { status: parsed.statusCode || (parsed.success ? 200 : 400), text: async () => txt };
    }
  });

  async function sendWebhook(bodyObj) {
    const payload = Object.assign({ status_code: '200', payment_type: 'qris', transaction_time: SETTLED_ISO }, bodyObj);
    const raw = String(payload.order_id) + String(payload.status_code) + String(payload.gross_amount) + SERVER_KEY;
    payload.signature_key = crypto.createHash('sha512').update(raw, 'utf8').digest('hex');
    const resp = await webhookHandler({
      httpMethod: 'POST',
      headers: { origin: 'https://api.sandbox.midtrans.com' },
      body: JSON.stringify(payload)
    });
    return { statusCode: resp.statusCode, body: JSON.parse(resp.body) };
  }

  function auditRowCount() {
    const s = mockSs.getSheetByName(CONFIG.SHEETS.AUDIT_LOGS);
    return s ? Math.max(0, s.getLastRow() - 1) : 0;
  }

  function txRowCount() {
    const s = mockSs.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    return s ? Math.max(0, s.getLastRow() - 1) : 0;
  }

  return { mockSs, sandbox, CONFIG, SpreadsheetService, MidtransService, seedOrder, sendWebhook, auditRowCount, txRowCount };
}

(async () => {
  console.log('\n=== RUNNING SPRINT 3.3.3.12 SECURITY & HARDENING TESTS ===\n');

  // --------------------------------------------------------------------------
  // 1. Refund with transaction_id different from external_reference_id -> 409, 0 mutations
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-A1', 'PAY-A1', { paymentNumber: 'INV-A1', externalRef: 'mt-ORIG-A1' });
    const auditBefore = w.auditRowCount();
    const txBefore = w.txRowCount();

    const res = await w.sendWebhook({
      order_id: 'INV-A1',
      transaction_id: 'mt-WRONG-999',
      gross_amount: '200000.00',
      transaction_status: 'partial_refund',
      refund_amount: '50000.00',
      refund_key: 'rk-wrong-tx'
    });

    const pay = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-A1', 'TEST');
    const don = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-A1', 'TEST');
    assert(
      res.statusCode === 409 &&
      res.body.error === 'REFUND_TRANSACTION_MISMATCH' &&
      res.body.mutated === false &&
      Number(pay.refunded_amount) === 0 && pay.status === 'SUCCESS' &&
      Number(don.refunded_amount) === 0 && don.status === 'PAID' &&
      w.auditRowCount() === auditBefore &&
      w.txRowCount() === txBefore,
      '1. Refund with transaction_id !== external_reference_id rejected 409 with zero mutations across all sheets'
    );
  }

  // --------------------------------------------------------------------------
  // 2. Refund on non-PAYMENT_GATEWAY payment (MANUAL_BANK_TRANSFER) -> 409, 0 mutations
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-A2', 'PAY-A2', {
      paymentNumber: 'INV-A2', methodType: 'MANUAL_BANK_TRANSFER', channel: 'BRI', externalRef: 'TX-BRI-1'
    });
    const auditBefore = w.auditRowCount();

    const res = await w.sendWebhook({
      order_id: 'INV-A2',
      transaction_id: 'TX-BRI-1',
      gross_amount: '200000.00',
      transaction_status: 'refund',
      refund_amount: '200000.00',
      refund_key: 'rk-bank-method'
    });
    const pay = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-A2', 'TEST');
    const don = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-A2', 'TEST');
    assert(
      res.statusCode === 409 &&
      res.body.error === 'REFUND_INVALID_PAYMENT_METHOD' &&
      res.body.mutated === false &&
      pay.status === 'SUCCESS' && Number(pay.refunded_amount) === 0 &&
      don.status === 'PAID' && Number(don.refunded_amount) === 0 &&
      w.auditRowCount() === auditBefore,
      '2. Midtrans refund on MANUAL_BANK_TRANSFER rejected 409 REFUND_INVALID_PAYMENT_METHOD with zero mutations'
    );
  }

  // --------------------------------------------------------------------------
  // 3, 6 & 7. Normal duplicate + multi-refund + AuditLogs dropped after partial refund -> 503 fail-closed
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-B1', 'PAY-B1', { paymentNumber: 'INV-B1', externalRef: 'mt-B1', amount: 200000 });

    // Refund #1 (40,000)
    const r1 = await w.sendWebhook({
      order_id: 'INV-B1', transaction_id: 'mt-B1', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '40000.00', refund_key: 'rk-b1-1'
    });
    // Replay #1 -> normal duplicate idempotency
    const r1Dup = await w.sendWebhook({
      order_id: 'INV-B1', transaction_id: 'mt-B1', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '40000.00', refund_key: 'rk-b1-1'
    });
    // Refund #2 (60,000) -> cumulative 100,000
    const r2 = await w.sendWebhook({
      order_id: 'INV-B1', transaction_id: 'mt-B1', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '60000.00', refund_key: 'rk-b1-2'
    });
    assert(
      r1.statusCode === 200 && r1.body.refunded_amount === 40000 &&
      r1Dup.statusCode === 200 && r1Dup.body.duplicate === true &&
      r2.statusCode === 200 && r2.body.refunded_amount === 100000,
      '6 & 7. Normal duplicate refund is idempotent & two distinct refund IDs accumulate cleanly (40rb + 60rb = 100rb)'
    );

    // Drop AuditLogs sheet -> replay rk-b1-1 MUST FAIL-CLOSED (no double deduction!)
    w.mockSs.dropAuditSheet();
    const dropRes = await w.sendWebhook({
      order_id: 'INV-B1', transaction_id: 'mt-B1', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '40000.00', refund_key: 'rk-b1-1'
    });
    const payAfterDrop = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-B1', 'TEST');
    const donAfterDrop = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-B1', 'TEST');

    assert(
      dropRes.statusCode === 503 &&
      dropRes.body.error === 'REFUND_AUDIT_UNAVAILABLE' &&
      dropRes.body.mutated === false &&
      Number(payAfterDrop.refunded_amount) === 100000 &&
      Number(donAfterDrop.refunded_amount) === 100000,
      '3. Duplicate refund when AuditLogs missing fails closed 503 REFUND_AUDIT_UNAVAILABLE (0 double deduction)'
    );
  }

  // --------------------------------------------------------------------------
  // 4. Empty AuditLogs with historical refunded_amount > 0 -> 409 REFUND_HISTORY_UNVERIFIABLE
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-B2', 'PAY-B2', {
      paymentNumber: 'INV-B2', externalRef: 'mt-B2', amount: 200000, refunded: 50000, payRefunded: 50000
    });
    w.mockSs.clearAuditRowsKeepHeader(); // AuditLogs exists with header only (0 COMMITTED rows)

    const res = await w.sendWebhook({
      order_id: 'INV-B2', transaction_id: 'mt-B2', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '50000.00', refund_key: 'rk-hist-replay'
    });
    const pay = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-B2', 'TEST');
    const don = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-B2', 'TEST');
    assert(
      res.statusCode === 409 &&
      res.body.error === 'REFUND_HISTORY_UNVERIFIABLE' &&
      res.body.mutated === false &&
      Number(pay.refunded_amount) === 50000 &&
      Number(don.refunded_amount) === 50000,
      '4. Empty AuditLogs with historical refunded_amount > 0 fails closed 409 REFUND_HISTORY_UNVERIFIABLE'
    );
  }

  // --------------------------------------------------------------------------
  // 5. AuditLogs read throws exception -> 503 REFUND_AUDIT_UNAVAILABLE fail-closed
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-B3', 'PAY-B3', { paymentNumber: 'INV-B3', externalRef: 'mt-B3', amount: 200000 });
    // First apply valid refund so AuditLogs has data rows, then inject throw on subsequent read
    await w.sendWebhook({
      order_id: 'INV-B3', transaction_id: 'mt-B3', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '30000.00', refund_key: 'rk-b3-1'
    });
    w.mockSs.hooks.throwOnAuditRead = true;
    const res = await w.sendWebhook({
      order_id: 'INV-B3', transaction_id: 'mt-B3', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '20000.00', refund_key: 'rk-b3-2'
    });
    w.mockSs.hooks.throwOnAuditRead = false;
    const pay = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-B3', 'TEST');
    assert(
      res.statusCode === 503 &&
      res.body.error === 'REFUND_AUDIT_UNAVAILABLE' &&
      res.body.mutated === false &&
      Number(pay.refunded_amount) === 30000,
      '5. AuditLogs read exception fails closed 503 REFUND_AUDIT_UNAVAILABLE with zero mutation'
    );
  }

  // --------------------------------------------------------------------------
  // 8 & 9. Public stats BFF: HTML 500 -> 502 JSON, allowlist filtering, & works without WEBHOOK_SECRET_KEY
  // --------------------------------------------------------------------------
  {
    const handlerHtml500 = apiProxy.createHandler({
      appsScriptUrl: 'https://script.google.com/macros/s/MOCK/exec',
      upstreamSecret: '',
      fetchFn: async () => ({ status: 500, text: async () => '<html><body>Server Error</body></html>' })
    });
    const r500 = await handlerHtml500({ httpMethod: 'GET', path: '/api/public_stats', headers: {} });
    const b500 = JSON.parse(r500.body);
    assert(
      r500.statusCode === 502 &&
      b500.success === false &&
      b500.error === 'BAD_GATEWAY' &&
      String(r500.body).indexOf('<html>') === -1,
      '8a. GET /api/public_stats normalizes upstream HTML 500 to safe 502 BAD_GATEWAY JSON'
    );

    const handlerAllowlistNoSecret = apiProxy.createHandler({
      appsScriptUrl: 'https://script.google.com/macros/s/MOCK/exec',
      upstreamSecret: '', // NO WEBHOOK_SECRET_KEY!
      fetchFn: async () => ({
        status: 200,
        text: async () => JSON.stringify({
          success: true,
          data: {
            organization: 'IKA UPI',
            environment: 'STAGING',
            updated_at: SETTLED_ISO,
            total_accumulated_donations: 123456,
            donations_today: 50000,
            total_incoming_transactions: 2,
            donations_by_bank: { BRI: 123456 },
            verified_ratio: '2 / 2',
            recent_transactions: [{ amount: 999 }],
            internal_secret_debug: 'SHOULD_BE_STRIPPED'
          }
        })
      })
    });
    const rOk = await handlerAllowlistNoSecret({ httpMethod: 'GET', path: '/api/public_stats', headers: {} });
    const bOk = JSON.parse(rOk.body);
    assert(
      rOk.statusCode === 200 &&
      bOk.success === true &&
      bOk.data.total_accumulated_donations === 123456 &&
      bOk.data.verified_ratio === '2 / 2' &&
      bOk.data.recent_transactions === undefined &&
      bOk.data.internal_secret_debug === undefined,
      '8b & 9. GET /api/public_stats works 200 without WEBHOOK_SECRET_KEY and strictly applies public field allowlist'
    );
  }

  // --------------------------------------------------------------------------
  // 10. End-to-end settlement -> partial refund -> replay -> full refund regression
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-E10', 'PAY-E10', {
      paymentNumber: 'INV-E10', payStatus: 'INITIATED', donStatus: 'PENDING',
      amount: 250000, paidAmount: 0, actualReceived: 0, externalRef: ''
    });

    const sRes = await w.sendWebhook({
      order_id: 'INV-E10', transaction_id: 'mt-tx-e10', gross_amount: '250000.00', transaction_status: 'settlement'
    });
    const pRes = await w.sendWebhook({
      order_id: 'INV-E10', transaction_id: 'mt-tx-e10', gross_amount: '250000.00',
      transaction_status: 'partial_refund', refund_amount: '50000.00', refund_key: 'rk-e10-p'
    });
    const fRes = await w.sendWebhook({
      order_id: 'INV-E10', transaction_id: 'mt-tx-e10', gross_amount: '250000.00',
      transaction_status: 'refund', refund_amount: '200000.00', refund_key: 'rk-e10-f'
    });

    const dash = w.SpreadsheetService.getDashboardSummary('TEST');
    const pub = w.SpreadsheetService.getPublicAggregateStats('TEST');
    const prog = w.SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
    assert(
      sRes.statusCode === 200 && sRes.body.payment_status === 'SUCCESS' &&
      pRes.statusCode === 200 && pRes.body.payment_status === 'SUCCESS' && pRes.body.net_amount === 200000 &&
      fRes.statusCode === 200 && fRes.body.payment_status === 'REFUNDED' && fRes.body.donation_status === 'REFUNDED' &&
      dash.kpi.total_accumulated_donations === 0 &&
      pub.total_accumulated_donations === 0 &&
      prog === 0 &&
      w.txRowCount() === 1,
      '10. Full lifecycle settlement (250rb) -> partial refund (50rb) -> full refund (200rb) preserves integrity & net=0'
    );
  }

  console.log('\n' + '─'.repeat(60));
  console.log(`Sprint 3.3.3.12 Regression Suite: Total=${passed + failed}, Passed=${passed}, Failed=${failed}`);
  console.log('─'.repeat(60));
  if (failed > 0) process.exit(1);
})();
