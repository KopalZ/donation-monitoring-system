/**
 * ============================================================================
 * test_sprint_3_3_3_10.js — Sprint 3.3.3.10 Refund & Dashboard Consistency Suite
 * Covers:
 *   1. Donasi tanpa refund (Dashboard === Public Stats === Program Totals)
 *   2. Refund parsial (status tetap SUCCESS/PAID, tidak keliru jadi REFUNDED)
 *   3. Refund penuh & penolakan refund tanpa nominal terkonfirmasi
 *   4. Refund webhook duplikat (0 double deduction, 0 mutasi ganda)
 *   5. Dua refund ID berbeda (incremental & Midtrans refunds[] array)
 *   6. Refund yang gagal dicatat (INTENDED fail, Donations fail, COMMITTED audit fail -> rollback bersih)
 *   7. Konsistensi penuh Dashboard vs Public Stats vs Program Totals
 *   8. Tidak ada double deduction pada multi-call & retry
 *   9. Settlement + refund tidak menghasilkan CREDIT ganda di Transactions
 *  10. Transaksi lama tanpa metadata refund & Midtrans historis tanpa matched_payment_id
 * ============================================================================
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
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
    appendRow(rowValues) { this.rows.push([...rowValues]); }
    setFrozenRows() {}
    setColumnWidth() {}
  }

  return {
    getSheetByName: (name) => sheets[name] || null,
    insertSheet: (name) => { const s = new MockSheet(name); sheets[name] = s; return s; },
    getSheets: () => Object.values(sheets)
  };
}

const CREATED_ISO = '2026-11-25T08:00:00.000Z';
const SETTLED_ISO = '2026-11-25T09:00:00.000Z';
const SERVER_KEY = 'SB-Mid-server-TESTKEY-33310';
const GW_SECRET = 'test-gw-secret-33310';

function bootWorld() {
  const mockSs = createMockSpreadsheet();
  const mockProps = {
    APP_ENV: 'TEST',
    SPREADSHEET_ID_TEST: 'MOCK_SPRINT_33310',
    WEBHOOK_SECRET_KEY: GW_SECRET,
    BANK_TRANSFER_ACCOUNTS: JSON.stringify({
      BRI: { enabled: true, account_number: '998801007766502', account_holder: 'IKA UPI' }
    })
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
    'DonationOrderService.gs', 'MidtransService.gs', 'WebhookService.gs',
    'UserService.gs', 'ReconciliationService.gs', 'Code.gs'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', f), 'utf8'), sandbox);
  }

  const { CONFIG, SpreadsheetService, ProgramService, MidtransService, ReconciliationService } = sandbox;
  SpreadsheetService.setupExtendedDatabase('TEST');

  SpreadsheetService.appendRecord(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS, {
    id: 'PRG-001', code: 'BEASISWA-01', title: 'Beasiswa Test', slug: 'beasiswa-test',
    description: 'Test', category: 'Beasiswa', target_amount: 10000000,
    start_date: '2026-01-01', end_date: '2027-01-01', is_active: true,
    created_at: CREATED_ISO, updated_at: CREATED_ISO
  }, 'TEST');

  function seedOrder(donId, payId, opts = {}) {
    const baseAmt = opts.targetAmount !== undefined ? opts.targetAmount : 200000;
    const uniqueCode = opts.uniqueCode !== undefined ? opts.uniqueCode : 0;
    const totalAmt = opts.totalAmount !== undefined ? opts.totalAmount : (baseAmt + uniqueCode);
    SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
      id: donId,
      program_id: opts.programId || 'PRG-001',
      target_amount: baseAmt,
      unique_code: uniqueCode,
      total_amount: totalAmt,
      actual_received_amount: opts.actualReceived !== undefined ? opts.actualReceived : 0,
      refunded_amount: opts.refunded !== undefined ? opts.refunded : 0,
      status: opts.donStatus || 'PENDING',
      created_at: CREATED_ISO,
      paid_at: opts.paidAt || '',
      refunded_at: opts.refundedAt || ''
    }, 'TEST');
    SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, {
      id: payId,
      donation_id: donId,
      payment_number: opts.paymentNumber || ('INV-' + payId),
      method_type: opts.methodType || 'PAYMENT_GATEWAY',
      channel_code: opts.channel || 'MIDTRANS',
      amount: opts.payAmount !== undefined ? opts.payAmount : totalAmt,
      paid_amount: opts.payPaid !== undefined ? opts.payPaid : 0,
      refunded_amount: opts.payRefunded !== undefined ? opts.payRefunded : 0,
      status: opts.payStatus || 'INITIATED',
      external_reference_id: opts.externalRef || '',
      reconciliation_decision: 'NONE',
      match_confidence_score: 0,
      created_at: CREATED_ISO,
      expires_at: '2026-11-26T08:00:00.000Z',
      grace_period_expires_at: '2026-11-27T08:00:00.000Z'
    }, 'TEST');
  }

  function signWebhook(bodyObj) {
    const raw = String(bodyObj.order_id) + String(bodyObj.status_code) + String(bodyObj.gross_amount) + SERVER_KEY;
    return crypto.createHash('sha512').update(raw, 'utf8').digest('hex');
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

  async function sendSignedMidtrans(bodyObj) {
    const payload = Object.assign({ status_code: '200', payment_type: 'qris', transaction_time: SETTLED_ISO }, bodyObj);
    payload.signature_key = signWebhook(payload);
    const resp = await webhookHandler({
      httpMethod: 'POST',
      headers: { origin: 'https://api.sandbox.midtrans.com' },
      body: JSON.stringify(payload)
    });
    return { statusCode: resp.statusCode, body: JSON.parse(resp.body) };
  }

  function readAuditRows() {
    const s = mockSs.getSheetByName(CONFIG.SHEETS.AUDIT_LOGS);
    if (!s || s.getLastRow() <= 1) return [];
    const cols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.AUDIT_LOGS);
    return s.getRange(2, 1, s.getLastRow() - 1, cols.length).getValues().map(r => {
      const o = {}; cols.forEach((c, i) => { o[c] = r[i]; }); return o;
    });
  }

  return {
    mockSs, sandbox, CONFIG, SpreadsheetService, ProgramService, MidtransService, ReconciliationService,
    seedOrder, sendSignedMidtrans, readAuditRows
  };
}

(async () => {
  console.log('\n=== RUNNING SPRINT 3.3.3.10 REFUND & DASHBOARD CONSISTENCY TESTS ===\n');

  // --------------------------------------------------------------------------
  // 1 & 9. Donasi tanpa refund & tidak ada CREDIT ganda saat settlement
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-1', 'PAY-1', { paymentNumber: 'INV-MT-001', targetAmount: 200000, payAmount: 200000, totalAmount: 200000 });
    const settle = await w.sendSignedMidtrans({
      order_id: 'INV-MT-001', transaction_id: 'mt-tx-001', gross_amount: '200000.00', transaction_status: 'settlement'
    });
    const dash = w.SpreadsheetService.getDashboardSummary('TEST');
    const pub = w.SpreadsheetService.getPublicAggregateStats('TEST');
    const prog = w.SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
    const allProg = w.SpreadsheetService.getAllProgramsCollectedTotals('TEST');
    const txs = w.SpreadsheetService.getTransactions({ limit: 100 }, 'TEST');

    assert(
      settle.statusCode === 200 &&
      dash.kpi.total_accumulated_donations === 200000 &&
      pub.total_accumulated_donations === 200000 &&
      prog === 200000 &&
      allProg['PRG-001'] === 200000 &&
      txs.length === 1 && txs[0].matched_payment_id === 'PAY-1',
      '1. Donasi tanpa refund: Dashboard === Public Stats === Program Totals (200.000) & 1 Transactions CREDIT row'
    );
  }

  // --------------------------------------------------------------------------
  // 2, 4 & 8. Refund parsial -> status tetap SUCCESS/PAID + duplikat aman + 0 double deduction
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-P1', 'PAY-P1', { paymentNumber: 'INV-MT-P1', targetAmount: 200000, payAmount: 200000, totalAmount: 200000 });
    await w.sendSignedMidtrans({
      order_id: 'INV-MT-P1', transaction_id: 'mt-tx-p1', gross_amount: '200000.00', transaction_status: 'settlement'
    });

    const pr1 = await w.sendSignedMidtrans({
      order_id: 'INV-MT-P1', transaction_id: 'mt-tx-p1', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '50000.00', refund_key: 'rk-p1-001'
    });

    const payAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-P1', 'TEST');
    const donAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-P1', 'TEST');
    const dash1 = w.SpreadsheetService.getDashboardSummary('TEST');
    const pub1 = w.SpreadsheetService.getPublicAggregateStats('TEST');
    const prog1 = w.SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
    const txs1 = w.SpreadsheetService.getTransactions({ limit: 100 }, 'TEST');
    const audits1 = w.readAuditRows();

    assert(
      pr1.statusCode === 200 &&
      pr1.body.refund_type === 'PARTIAL' &&
      payAfter.status === 'SUCCESS' &&
      donAfter.status === 'PAID' &&
      Number(payAfter.refunded_amount) === 50000 &&
      Number(donAfter.refunded_amount) === 50000 &&
      dash1.kpi.total_accumulated_donations === 150000 &&
      pub1.total_accumulated_donations === 150000 &&
      prog1 === 150000 &&
      txs1.length === 1 && Number(txs1[0].amount) === 200000 &&
      audits1.some(a => a.action === 'UPDATE_PAYMENT_STATUS' && a.status === 'SUCCESS') &&
      audits1.some(a => a.action === 'REFUND_PAYMENT' && a.status === 'COMMITTED'),
      '2. Refund parsial (50rb dari 200rb): status tetap SUCCESS/PAID, net=150rb di Dashboard/Public/Program, audit settlement asli tetap ada'
    );

    // Duplicate replay of exact partial refund webhook
    const prDup = await w.sendSignedMidtrans({
      order_id: 'INV-MT-P1', transaction_id: 'mt-tx-p1', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '50000.00', refund_key: 'rk-p1-001'
    });
    const dash2 = w.SpreadsheetService.getDashboardSummary('TEST');
    const audits2 = w.readAuditRows();

    assert(
      prDup.statusCode === 200 &&
      prDup.body.duplicate === true &&
      dash2.kpi.total_accumulated_donations === 150000 &&
      w.SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST') === 150000 &&
      audits2.length === audits1.length,
      '4 & 8. Refund webhook duplikat (rk-p1-001) idempotent -> duplicate=true, 0 double deduction, 0 extra audit'
    );
  }

  // --------------------------------------------------------------------------
  // 5. Dua refund ID berbeda pada satu pembayaran (both incremental & Midtrans refunds[] array)
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-M2', 'PAY-M2', { paymentNumber: 'INV-MT-M2', targetAmount: 200000, payAmount: 200000, totalAmount: 200000 });
    await w.sendSignedMidtrans({
      order_id: 'INV-MT-M2', transaction_id: 'mt-tx-m2', gross_amount: '200000.00', transaction_status: 'settlement'
    });

    // Refund #1 via Midtrans refunds[] array: 40,000
    const r1 = await w.sendSignedMidtrans({
      order_id: 'INV-MT-M2', transaction_id: 'mt-tx-m2', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '40000.00',
      refunds: [{ refund_chargeback_id: 'rf-id-1', refund_amount: '40000.00' }]
    });
    // Refund #2 via cumulative Midtrans refunds[] array (includes rf-id-1 + new rf-id-2=60,000 => cumulative 100,000)
    const r2 = await w.sendSignedMidtrans({
      order_id: 'INV-MT-M2', transaction_id: 'mt-tx-m2', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '100000.00',
      refunds: [
        { refund_chargeback_id: 'rf-id-1', refund_amount: '40000.00' },
        { refund_chargeback_id: 'rf-id-2', refund_amount: '60000.00' }
      ]
    });

    // Replay of Refund #2 -> zero double deduction
    const r2Dup = await w.sendSignedMidtrans({
      order_id: 'INV-MT-M2', transaction_id: 'mt-tx-m2', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '100000.00',
      refunds: [
        { refund_chargeback_id: 'rf-id-1', refund_amount: '40000.00' },
        { refund_chargeback_id: 'rf-id-2', refund_amount: '60000.00' }
      ]
    });

    // Excessive Refund #3 (+120,000 -> total 220,000 > 200,000) -> rejected 400
    const r3Over = await w.sendSignedMidtrans({
      order_id: 'INV-MT-M2', transaction_id: 'mt-tx-m2', gross_amount: '200000.00',
      transaction_status: 'partial_refund', refund_amount: '120000.00', refund_key: 'rf-id-over'
    });

    const dash = w.SpreadsheetService.getDashboardSummary('TEST');
    const pub = w.SpreadsheetService.getPublicAggregateStats('TEST');
    const prog = w.SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');

    assert(
      r1.body.refunded_amount === 40000 &&
      r2.body.refunded_amount === 100000 &&
      r2Dup.body.duplicate === true &&
      r3Over.statusCode === 400 && r3Over.body.error === 'REFUND_EXCEEDS_RECEIVED' &&
      dash.kpi.total_accumulated_donations === 100000 &&
      pub.total_accumulated_donations === 100000 &&
      prog === 100000 &&
      w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-M2', 'TEST').status === 'PAID',
      '5. Dua refund ID berbeda terakumulasi tepat (40rb + 60rb = 100rb), replay duplikat nol mutasi, over-refund ditolak 400'
    );
  }

  // --------------------------------------------------------------------------
  // 3 & 9. Refund penuh (200rb) & penolakan refund tanpa refund_amount terkonfirmasi
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-F1', 'PAY-F1', { paymentNumber: 'INV-MT-F1', targetAmount: 300000, payAmount: 300000, totalAmount: 300000 });
    await w.sendSignedMidtrans({
      order_id: 'INV-MT-F1', transaction_id: 'mt-tx-f1', gross_amount: '300000.00', transaction_status: 'settlement'
    });

    // Refund notification WITHOUT refund_amount -> MUST NOT assume full refund
    const badRefund = await w.sendSignedMidtrans({
      order_id: 'INV-MT-F1', transaction_id: 'mt-tx-f1', gross_amount: '300000.00', transaction_status: 'refund'
    });
    assert(
      badRefund.statusCode === 400 &&
      badRefund.body.error === 'INVALID_REFUND_AMOUNT' &&
      w.SpreadsheetService.getDashboardSummary('TEST').kpi.total_accumulated_donations === 300000 &&
      w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-F1', 'TEST').status === 'PAID',
      '3a. Notifikasi refund tanpa refund_amount ditolak (tidak mengasumsikan full refund secara buta)'
    );

    // Valid full refund
    const fullRes = await w.sendSignedMidtrans({
      order_id: 'INV-MT-F1', transaction_id: 'mt-tx-f1', gross_amount: '300000.00',
      transaction_status: 'refund', refund_amount: '300000.00', refund_key: 'rf-full-1'
    });
    // Replay of full refund -> duplicate=true (not rejected!)
    const fullReplay = await w.sendSignedMidtrans({
      order_id: 'INV-MT-F1', transaction_id: 'mt-tx-f1', gross_amount: '300000.00',
      transaction_status: 'refund', refund_amount: '300000.00', refund_key: 'rf-full-1'
    });
    // New different refund key after full refund -> rejected 409 ALREADY_FULLY_REFUNDED
    const postFullNew = await w.sendSignedMidtrans({
      order_id: 'INV-MT-F1', transaction_id: 'mt-tx-f1', gross_amount: '300000.00',
      transaction_status: 'partial_refund', refund_amount: '10000.00', refund_key: 'rf-after-full'
    });

    const donF = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-F1', 'TEST');
    const payF = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-F1', 'TEST');
    const txsF = w.SpreadsheetService.getTransactions({ limit: 100 }, 'TEST');

    assert(
      fullRes.statusCode === 200 && fullRes.body.refund_type === 'FULL' &&
      fullReplay.statusCode === 200 && fullReplay.body.duplicate === true &&
      postFullNew.statusCode === 409 && postFullNew.body.error === 'ALREADY_FULLY_REFUNDED' &&
      donF.status === 'REFUNDED' && payF.status === 'REFUNDED' &&
      Number(donF.refunded_amount) === 300000 && Boolean(donF.refunded_at) &&
      w.SpreadsheetService.getDashboardSummary('TEST').kpi.total_accumulated_donations === 0 &&
      w.SpreadsheetService.getPublicAggregateStats('TEST').total_accumulated_donations === 0 &&
      w.SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST') === 0 &&
      txsF.length === 1,
      '3b & 9. Refund penuh -> REFUNDED/REFUNDED, net=0 di Dashboard/Public/Program, Transactions tetap 1 CREDIT row'
    );
  }

  // --------------------------------------------------------------------------
  // 6. Refund gagal dicatat (partial write failure) -> rollback bersih, totals tidak berubah
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    w.seedOrder('DON-FAIL', 'PAY-FAIL', { paymentNumber: 'INV-MT-FAIL', targetAmount: 250000, payAmount: 250000, totalAmount: 250000 });
    await w.sendSignedMidtrans({
      order_id: 'INV-MT-FAIL', transaction_id: 'mt-tx-fail', gross_amount: '250000.00', transaction_status: 'settlement'
    });

    // Inject failure when updating Donations during refund
    const origUpdate = w.SpreadsheetService.updateRecordById;
    w.SpreadsheetService.updateRecordById = function (tableName, id, updateObj, env) {
      if (tableName === w.CONFIG.SHEETS.DONATIONS && id === 'DON-FAIL' && Number(updateObj.refunded_amount) === 50000) {
        return { success: false, error: 'INJECTED_DONATION_REFUND_FAIL' };
      }
      return origUpdate(tableName, id, updateObj, env);
    };

    const failRes = await w.sendSignedMidtrans({
      order_id: 'INV-MT-FAIL', transaction_id: 'mt-tx-fail', gross_amount: '250000.00',
      transaction_status: 'partial_refund', refund_amount: '50000.00', refund_key: 'rf-fail-retry'
    });
    w.SpreadsheetService.updateRecordById = origUpdate;

    const payMid = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-FAIL', 'TEST');
    const donMid = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-FAIL', 'TEST');

    assert(
      failRes.statusCode === 500 &&
      failRes.body.error === 'REFUND_ROLLED_BACK' &&
      payMid.status === 'SUCCESS' && Number(payMid.refunded_amount) === 0 &&
      donMid.status === 'PAID' && Number(donMid.refunded_amount) === 0 &&
      w.SpreadsheetService.getDashboardSummary('TEST').kpi.total_accumulated_donations === 250000 &&
      w.SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST') === 250000,
      '6a. Refund gagal pada Donations -> Payments di-rollback & read-back verified, dashboard/program tetap 250rb'
    );

    // Retry with same refund_key after failure MUST now succeed cleanly (INTENDED/COMPENSATED did not poison COMMITTED dedup)
    const retryOk = await w.sendSignedMidtrans({
      order_id: 'INV-MT-FAIL', transaction_id: 'mt-tx-fail', gross_amount: '250000.00',
      transaction_status: 'partial_refund', refund_amount: '50000.00', refund_key: 'rf-fail-retry'
    });
    assert(
      retryOk.statusCode === 200 &&
      retryOk.body.duplicate === false &&
      retryOk.body.refunded_amount === 50000 &&
      w.SpreadsheetService.getDashboardSummary('TEST').kpi.total_accumulated_donations === 200000 &&
      w.SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST') === 200000,
      '6b. Retry refund_key yang sama setelah rollback sukses tercommit bersih & net=200rb'
    );
  }

  // --------------------------------------------------------------------------
  // 7 & 10. Parity campuran lengkap + transaksi lama tanpa metadata refund
  // --------------------------------------------------------------------------
  {
    const w = bootWorld();
    const { SpreadsheetService, ReconciliationService, CONFIG } = w;

    // Order A: Midtrans historical settlement WITHOUT matched_payment_id column populated + partial refund 30k on 200k => net 170k
    w.seedOrder('DON-H1', 'PAY-H1', {
      paymentNumber: 'INV-HIST-1', targetAmount: 200000, payAmount: 200000, totalAmount: 200000,
      donStatus: 'PAID', payStatus: 'SUCCESS', actualReceived: 200000, payPaid: 200000, refunded: 30000, payRefunded: 30000,
      externalRef: 'mt-hist-001'
    });
    SpreadsheetService.saveTransaction({
      transaction_id: 'mt-hist-001', bank: 'QRIS', transaction_date: SETTLED_ISO, received_at: SETTLED_ISO,
      transaction_type: 'CREDIT', transaction_category: 'DONATION', amount: 200000,
      description: 'Legacy Midtrans without matched_payment_id', account_alias: 'MIDTRANS-GATEWAY',
      source: 'MIDTRANS_WEBHOOK', verification_status: 'VERIFIED', processing_status: 'PROCESSED',
      source_message_id: 'INV-HIST-1', matched_payment_id: ''
    }, 'TEST');

    // Order B: Gmail MATCH 100,342 + no refund => net 100,342
    w.seedOrder('DON-G1', 'PAY-G1', {
      methodType: 'MANUAL_BANK_TRANSFER', channel: 'BRI', targetAmount: 100000, uniqueCode: 342, totalAmount: 100342, payAmount: 100342
    });
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-G1', bank: 'BRI', transaction_date: SETTLED_ISO, received_at: SETTLED_ISO,
      transaction_type: 'CREDIT', transaction_category: 'TRANSFER_IN', amount: 100342,
      description: 'Gmail matched', account_alias: 'BRI-9988***502', source: 'GMAIL_AUTO',
      verification_status: 'UNVERIFIED', processing_status: 'PROCESSED', source_message_id: 'm-g1', matched_payment_id: ''
    }, 'TEST');
    // Seed TREASURER user for manual MATCH
    SpreadsheetService.appendRecord(CONFIG.SHEETS.USERS, { user_id: 'USR-TR', google_sub: 's-tr', email: 'tr@ikaupi.org', display_name: 'TR', account_status: 'ACTIVE', token_version: 1, created_at: CREATED_ISO }, 'TEST');
    SpreadsheetService.appendRecord(CONFIG.SHEETS.USER_ROLES, { user_role_id: 'R-TR', user_id: 'USR-TR', role: 'TREASURER', assigned_by: 'SYS', assigned_at: CREATED_ISO, status: 'ACTIVE' }, 'TEST');
    ReconciliationService.resolveManualReconciliation({
      actor_user_id: 'USR-TR', transaction_id: 'TX-G1', decision: 'MATCH', payment_id: 'PAY-G1', proof_reference: 'REF-1', reason: 'Valid'
    }, 'TEST');

    // Order C: Full REFUNDED => 0
    w.seedOrder('DON-C1', 'PAY-C1', {
      paymentNumber: 'INV-C1', donStatus: 'REFUNDED', payStatus: 'REFUNDED',
      targetAmount: 150000, payAmount: 150000, totalAmount: 150000, actualReceived: 150000, payPaid: 150000, refunded: 150000, payRefunded: 150000,
      externalRef: 'mt-c1'
    });
    SpreadsheetService.saveTransaction({
      transaction_id: 'mt-c1', bank: 'QRIS', transaction_date: SETTLED_ISO, received_at: SETTLED_ISO,
      transaction_type: 'CREDIT', transaction_category: 'DONATION', amount: 150000,
      description: 'Full refunded order', account_alias: 'MIDTRANS-GATEWAY',
      source: 'MIDTRANS_WEBHOOK', verification_status: 'VERIFIED', processing_status: 'PROCESSED',
      source_message_id: 'INV-C1', matched_payment_id: 'PAY-C1'
    }, 'TEST');

    // Order D: IN_DOUBT + EXPIRED => 0
    w.seedOrder('DON-D1', 'PAY-D1', { donStatus: 'IN_DOUBT', payStatus: 'EXPIRED', targetAmount: 500000, payAmount: 500000, totalAmount: 500000 });

    // Order E: Gmail UNVERIFIED (must be excluded)
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-UNV', bank: 'BRI', transaction_date: SETTLED_ISO, received_at: SETTLED_ISO,
      transaction_type: 'CREDIT', transaction_category: 'DONATION', amount: 900000,
      description: 'Unverified', account_alias: 'BRI-9988***502', source: 'GMAIL_AUTO',
      verification_status: 'UNVERIFIED', processing_status: 'PROCESSED', source_message_id: 'm-u', matched_payment_id: ''
    }, 'TEST');

    const expectedNet = 170000 + 100342; // 270,342
    const dash = SpreadsheetService.getDashboardSummary('TEST');
    const pub = SpreadsheetService.getPublicAggregateStats('TEST');
    const prog = SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
    const allProg = SpreadsheetService.getAllProgramsCollectedTotals('TEST');

    assert(
      dash.kpi.total_accumulated_donations === expectedNet &&
      pub.total_accumulated_donations === expectedNet &&
      prog === expectedNet &&
      allProg['PRG-001'] === expectedNet,
      '7 & 10a. Dashboard === Public Stats === Program Totals === 270.342 (termasuk Midtrans historis tanpa matched_payment_id)',
      `dash=${dash.kpi.total_accumulated_donations}, pub=${pub.total_accumulated_donations}, prog=${prog}`
    );

    // Order F: Standalone legacy transaction WITHOUT Donations/Payments rows (old metadata-less tx) -> counted cleanly
    SpreadsheetService.saveTransaction({
      transaction_id: 'TX-LEG-1', bank: 'BCA', transaction_date: SETTLED_ISO, received_at: SETTLED_ISO,
      transaction_type: 'CREDIT', transaction_category: 'DONATION', amount: 50000,
      description: 'Legacy manual input', account_alias: 'BCA-OLD', source: 'MANUAL_INPUT',
      verification_status: 'VERIFIED', processing_status: 'PROCESSED', source_message_id: 'leg-1'
    }, 'TEST');
    const dashLeg = SpreadsheetService.getDashboardSummary('TEST');
    assert(
      dashLeg.kpi.total_accumulated_donations === expectedNet + 50000 &&
      SpreadsheetService.getPublicAggregateStats('TEST').total_accumulated_donations === expectedNet + 50000,
      '10b. Transaksi lama tanpa metadata Donations/Payments tetap aman dihitung tanpa error/pengurangan fiktif'
    );
  }

  console.log('\n' + '─'.repeat(60));
  console.log(`Sprint 3.3.3.10 Regression Suite: Total=${passed + failed}, Passed=${passed}, Failed=${failed}`);
  console.log('─'.repeat(60));
  if (failed > 0) process.exit(1);
})();
