/**
 * ============================================================================
 * test_sprint_3_3_3_8.js — Sprint 3.3.3.8 Regression Suite
 * Expired Order & Late Midtrans Webhook Integrity:
 *   A. expireOverdueOrders() snapshot, read-back verification, rollback verification,
 *      IN_DOUBT escalation on rollback failure/mismatch, idempotency, & protected states.
 *   B. MidtransService.confirmPayment() late settlement after EXPIRED policy:
 *      forbidden EXPIRED->PAID/SUCCESS, no Transactions CREDIT write, IN_DOUBT escalation,
 *      critical AuditLogs with late_settlement_after_expiry, and replay idempotency.
 * ============================================================================
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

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
    appendRow(rowValues) {
      this.rows.push([...rowValues]);
    }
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
const EXPIRES_ISO = '2026-11-26T08:00:00.000Z';
const GRACE_ISO = '2026-11-27T08:00:00.000Z';
const AFTER_GRACE_MS = new Date('2026-11-27T12:00:00.000Z').getTime();

function bootWorld() {
  const mockSs = createMockSpreadsheet();
  const mockProps = {
    APP_ENV: 'TEST',
    SPREADSHEET_ID_TEST: 'MOCK_SPRINT_3338_SHEET',
    WEBHOOK_SECRET_KEY: 'test-gateway-secret-3338'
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
    SpreadsheetApp: { openById: () => mockSs, getActiveSpreadsheet: () => mockSs },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => !state.lockTimeout,
        waitLock: () => {},
        releaseLock: () => {},
        hasLock: () => !state.lockTimeout
      })
    }
  };
  vm.createContext(sandbox);

  const files = [
    'Config.gs', 'SpreadsheetService.gs', 'NotificationService.gs',
    'BankParsers.gs', 'TransactionService.gs', 'ProgramService.gs',
    'DonationOrderService.gs', 'MidtransService.gs'
  ];
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', f), 'utf8'), sandbox);
  }

  const CONFIG = sandbox.CONFIG;
  const SpreadsheetService = sandbox.SpreadsheetService;
  const DonationOrderService = sandbox.DonationOrderService;
  const MidtransService = sandbox.MidtransService;

  SpreadsheetService.setupExtendedDatabase('TEST');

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
      actual_received_amount: opts.actualReceived !== undefined ? opts.actualReceived : 0,
      refunded_amount: opts.refunded !== undefined ? opts.refunded : 0,
      status: opts.donStatus || 'PENDING',
      created_at: opts.createdAt || CREATED_ISO,
      updated_at: opts.donUpdatedAt !== undefined ? opts.donUpdatedAt : CREATED_ISO,
      paid_at: opts.paidAt || ''
    }, 'TEST');
    SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, {
      id: payId,
      donation_id: donId,
      payment_number: opts.paymentNumber || ('INV-' + payId),
      method_type: opts.methodType || 'MANUAL_BANK_TRANSFER',
      channel_code: opts.channel || 'BRI',
      amount: opts.payAmount !== undefined ? opts.payAmount : totalAmt,
      paid_amount: opts.payPaid !== undefined ? opts.payPaid : 0,
      refunded_amount: opts.payRefunded !== undefined ? opts.payRefunded : 0,
      status: opts.payStatus || 'INITIATED',
      external_reference_id: opts.externalRef || '',
      reconciliation_decision: 'NONE',
      match_confidence_score: 0,
      created_at: opts.createdAt || CREATED_ISO,
      updated_at: opts.payUpdatedAt !== undefined ? opts.payUpdatedAt : CREATED_ISO,
      expires_at: opts.expiresAt || EXPIRES_ISO,
      grace_period_expires_at: opts.graceAt || GRACE_ISO
    }, 'TEST');
  }

  function readAuditRows() {
    const sheet = mockSs.getSheetByName(CONFIG.SHEETS.AUDIT_LOGS);
    if (!sheet || sheet.getLastRow() <= 1) return [];
    const cols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.AUDIT_LOGS);
    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, cols.length).getValues();
    return values.map(row => {
      const obj = {};
      cols.forEach((c, i) => { obj[c] = row[i]; });
      return obj;
    });
  }

  function readTxRows() {
    const sheet = mockSs.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    if (!sheet || sheet.getLastRow() <= 1) return [];
    const cols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.TRANSACTIONS);
    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, cols.length).getValues();
    return values.map(row => {
      const obj = {};
      cols.forEach((c, i) => { obj[c] = row[i]; });
      return obj;
    });
  }

  return { mockSs, state, sandbox, CONFIG, SpreadsheetService, DonationOrderService, MidtransService, seedOrder, readAuditRows, readTxRows };
}

console.log('\n=== RUNNING SPRINT 3.3.3.8 EXPIRED ORDER & LATE MIDTRANS TESTS ===\n');

// ----------------------------------------------------------------------------
// 1. Payments EXPIRED succeeds -> Donations update fails -> Payments rollback verified via read-back
// ----------------------------------------------------------------------------
{
  const w = bootWorld();
  w.seedOrder('DON-RB1', 'PAY-RB1', {
    donStatus: 'PENDING', payStatus: 'INITIATED',
    donUpdatedAt: '2026-11-25T08:00:00.000Z',
    payUpdatedAt: '2026-11-25T08:00:00.000Z'
  });

  const origUpdate = w.SpreadsheetService.updateRecordById;
  let injectedDonFailure = false;
  w.SpreadsheetService.updateRecordById = function (tableName, id, updateObj, env) {
    if (tableName === w.CONFIG.SHEETS.DONATIONS && id === 'DON-RB1' && updateObj.status === 'EXPIRED') {
      injectedDonFailure = true;
      return { success: false, error: 'SIMULATED_DONATION_WRITE_FAIL' };
    }
    return origUpdate(tableName, id, updateObj, env);
  };

  const res = w.DonationOrderService.expireOverdueOrders({ nowMs: AFTER_GRACE_MS }, 'TEST');
  const payAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-RB1', 'TEST');
  const donAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-RB1', 'TEST');
  const audits = w.readAuditRows();

  assert(
    injectedDonFailure &&
    res.success === true &&
    res.expired_count === 0 &&
    res.rolled_back_count === 1 &&
    res.in_doubt_count === 0 &&
    payAfter.status === 'INITIATED' &&
    payAfter.updated_at === '2026-11-25T08:00:00.000Z' &&
    donAfter.status === 'PENDING' &&
    audits.some(a => a.entity_id === 'PAY-RB1' && a.status === 'ROLLED_BACK'),
    '1. Payments EXPIRED succeeds + Donations fails -> Payments rolled back cleanly & read-back verified'
  );
}

// ----------------------------------------------------------------------------
// 2a. Donations update fails + Payments rollback FAILS -> IN_DOUBT escalation + critical AuditLogs
// ----------------------------------------------------------------------------
{
  const w = bootWorld();
  w.seedOrder('DON-ID-FAIL1', 'PAY-ID-FAIL1', { donStatus: 'PENDING', payStatus: 'PENDING' });

  const origUpdate = w.SpreadsheetService.updateRecordById;
  w.SpreadsheetService.updateRecordById = function (tableName, id, updateObj, env) {
    if (tableName === w.CONFIG.SHEETS.DONATIONS && id === 'DON-ID-FAIL1' && updateObj.status === 'EXPIRED') {
      return { success: false, error: 'SIMULATED_DONATION_FAIL' };
    }
    if (tableName === w.CONFIG.SHEETS.PAYMENTS && id === 'PAY-ID-FAIL1' && updateObj.status === 'PENDING') {
      return { success: false, error: 'SIMULATED_PAYMENT_ROLLBACK_FAIL' };
    }
    return origUpdate(tableName, id, updateObj, env);
  };

  const res = w.DonationOrderService.expireOverdueOrders({ nowMs: AFTER_GRACE_MS }, 'TEST');
  const donAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-ID-FAIL1', 'TEST');
  const payAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-ID-FAIL1', 'TEST');
  const audits = w.readAuditRows();

  assert(
    res.success === true &&
    res.expired_count === 0 &&
    res.rolled_back_count === 0 &&
    res.in_doubt_count === 1 &&
    donAfter.status === 'IN_DOUBT' &&
    payAfter.status === 'EXPIRED' &&
    w.SpreadsheetService.isConsistentDonationPaymentStatus(donAfter.status, payAfter.status) &&
    audits.some(a => a.entity_id === 'DON-ID-FAIL1' && a.action === 'IN_DOUBT_TRANSACTION' && a.status === 'IN_DOUBT'),
    '2a. Donations fails + rollback fails -> escalates to IN_DOUBT with critical AuditLog'
  );
}

// ----------------------------------------------------------------------------
// 2b. Rollback returns success=true BUT read-back is INCONSISTENT (silent ignored write) -> NOT claimed rolled back, escalates IN_DOUBT
// ----------------------------------------------------------------------------
{
  const w = bootWorld();
  w.seedOrder('DON-ID-MM', 'PAY-ID-MM', { donStatus: 'PENDING', payStatus: 'INITIATED' });

  const origUpdate = w.SpreadsheetService.updateRecordById;
  w.SpreadsheetService.updateRecordById = function (tableName, id, updateObj, env) {
    if (tableName === w.CONFIG.SHEETS.DONATIONS && id === 'DON-ID-MM' && updateObj.status === 'EXPIRED') {
      return { success: false, error: 'SIMULATED_DONATION_FAIL' };
    }
    // Lie on rollback: pretend success without writing back snapshot!
    if (tableName === w.CONFIG.SHEETS.PAYMENTS && id === 'PAY-ID-MM' && updateObj.status === 'INITIATED') {
      return { success: true, rowNumber: 2, id };
    }
    return origUpdate(tableName, id, updateObj, env);
  };

  const res = w.DonationOrderService.expireOverdueOrders({ nowMs: AFTER_GRACE_MS }, 'TEST');
  const donAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-ID-MM', 'TEST');
  const payAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-ID-MM', 'TEST');

  assert(
    res.rolled_back_count === 0 &&
    res.in_doubt_count === 1 &&
    res.expired_count === 0 &&
    donAfter.status === 'IN_DOUBT' &&
    payAfter.status === 'EXPIRED',
    '2b. Silent rollback write mismatch detected by read-back -> escalated IN_DOUBT (never falsely claims rolled_back)'
  );
}

// ----------------------------------------------------------------------------
// 3, 4 & 5. Protected statuses (IN_DOUBT, SUCCESS/PAID, PARTIAL, REFUNDED, CANCELLED) + idempotent 2nd sweep
// ----------------------------------------------------------------------------
{
  const w = bootWorld();
  w.seedOrder('DON-OK-EXP', 'PAY-OK-EXP', { donStatus: 'PENDING', payStatus: 'PENDING' });
  w.seedOrder('DON-PROT-ID', 'PAY-PROT-ID', { donStatus: 'IN_DOUBT', payStatus: 'PENDING', graceAt: '2026-11-20T00:00:00.000Z' });
  w.seedOrder('DON-PROT-PAID', 'PAY-PROT-PAID', { donStatus: 'PAID', payStatus: 'SUCCESS', graceAt: '2026-11-20T00:00:00.000Z' });
  w.seedOrder('DON-PROT-PART', 'PAY-PROT-PART', { donStatus: 'PARTIAL', payStatus: 'PENDING', graceAt: '2026-11-20T00:00:00.000Z' });
  w.seedOrder('DON-PROT-REF', 'PAY-PROT-REF', { donStatus: 'REFUNDED', payStatus: 'REFUNDED', graceAt: '2026-11-20T00:00:00.000Z' });

  const first = w.DonationOrderService.expireOverdueOrders({ nowMs: AFTER_GRACE_MS }, 'TEST');
  const second = w.DonationOrderService.expireOverdueOrders({ nowMs: AFTER_GRACE_MS + 60000 }, 'TEST');

  assert(
    first.success === true &&
    first.expired_count === 1 &&
    first.expired_ids[0].payment_id === 'PAY-OK-EXP' &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-PROT-ID', 'TEST').status === 'PENDING' &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-PROT-ID', 'TEST').status === 'IN_DOUBT' &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-PROT-PAID', 'TEST').status === 'SUCCESS' &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-PROT-PAID', 'TEST').status === 'PAID' &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-PROT-PART', 'TEST').status === 'PARTIAL' &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-PROT-PART', 'TEST').status === 'PENDING' &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-PROT-REF', 'TEST').status === 'REFUNDED' &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-PROT-REF', 'TEST').status === 'REFUNDED',
    '3 & 5. Sweeper expires only overdue PENDING order; IN_DOUBT, SUCCESS/PAID, PARTIAL, REFUNDED remain untouched'
  );

  assert(
    second.success === true &&
    second.expired_count === 0 &&
    second.expired_ids.length === 0 &&
    second.in_doubt_count === 0,
    '4. Second expireOverdueOrders() run is idempotent -> expired_count === 0 & IN_DOUBT not re-processed'
  );
}

// ----------------------------------------------------------------------------
// 6, 7 & 8. Late Midtrans settlement arrives AFTER EXPIRED -> IN_DOUBT, zero Transactions CREDIT, AuditLogs + idempotent replay
// ----------------------------------------------------------------------------
{
  const w = bootWorld();
  w.seedOrder('DON-MT-EXP', 'PAY-MT-EXP', {
    paymentNumber: 'INV-MT-EXP-001',
    methodType: 'MIDTRANS',
    channel: 'QRIS',
    targetAmount: 250000,
    uniqueCode: 342,
    totalAmount: 250342,
    payAmount: 250342,
    donStatus: 'EXPIRED',
    payStatus: 'EXPIRED'
  });

  const latePayload = {
    order_id: 'INV-MT-EXP-001',
    midtrans_transaction_id: 'mt-late-settle-001',
    gross_amount: '250342.00',
    status_code: '200',
    transaction_status: 'settlement',
    fraud_status: 'accept',
    payment_type: 'qris',
    transaction_time: '2026-11-28 01:15:00',
    mapped_payment_status: 'SUCCESS',
    mapped_donation_status: 'PAID',
    mapped_action: 'CONFIRM',
    mapped_reason: 'Midtrans settlement accepted',
    source: 'MIDTRANS_WEBHOOK'
  };

  const firstRes = w.MidtransService.confirmPayment(latePayload, 'TEST');
  const payAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-MT-EXP', 'TEST');
  const donAfter = w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-MT-EXP', 'TEST');
  const txRowsAfter = w.readTxRows();
  const auditRowsAfterFirst = w.readAuditRows();

  assert(
    firstRes.success === true &&
    firstRes.skipped === false &&
    firstRes.in_doubt === true &&
    firstRes.requires_manual_review === true &&
    firstRes.reason_code === 'late_settlement_after_expiry' &&
    payAfter.status === 'EXPIRED' &&
    Number(payAfter.paid_amount) === 0 &&
    donAfter.status === 'IN_DOUBT' &&
    Number(donAfter.actual_received_amount) === 0 &&
    txRowsAfter.length === 0,
    '6. Late Midtrans settlement after EXPIRED -> NOT PAID/SUCCESS, Donations escalated to IN_DOUBT, Payments stays EXPIRED, zero Transactions rows'
  );

  const lateAudit = auditRowsAfterFirst.find(a =>
    a.entity_id === 'PAY-MT-EXP' && String(a.reason || '').indexOf('late_settlement_after_expiry') !== -1
  );
  let beforeJson = {};
  let afterJson = {};
  try { beforeJson = JSON.parse(lateAudit.before_state || '{}'); } catch (e) {}
  try { afterJson = JSON.parse(lateAudit.after_state || '{}'); } catch (e) {}

  assert(
    Boolean(lateAudit) &&
    lateAudit.status === 'IN_DOUBT' &&
    beforeJson.order_id === 'INV-MT-EXP-001' &&
    beforeJson.midtrans_transaction_id === 'mt-late-settle-001' &&
    Number(beforeJson.amount) === 250342 &&
    beforeJson.payment_status === 'EXPIRED' &&
    beforeJson.donation_status === 'EXPIRED' &&
    afterJson.donation_status === 'IN_DOUBT',
    '7. Critical AuditLog records order_id, midtrans_transaction_id, amount, before/after state, and reason late_settlement_after_expiry'
  );

  // Replay exact same Midtrans notification
  const replayRes = w.MidtransService.confirmPayment(latePayload, 'TEST');
  const auditRowsAfterReplay = w.readAuditRows();
  const txRowsAfterReplay = w.readTxRows();

  assert(
    replayRes.success === true &&
    replayRes.duplicate === true &&
    auditRowsAfterReplay.length === auditRowsAfterFirst.length &&
    txRowsAfterReplay.length === 0 &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-MT-EXP', 'TEST').status === 'IN_DOUBT' &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-MT-EXP', 'TEST').status === 'EXPIRED',
    '8. Duplicate replay of late Midtrans settlement is idempotent -> duplicate=true, no duplicate AuditLogs, no extra mutations'
  );

  // Non-settlement (expire/pending) after EXPIRED -> ignored safely without mutating state
  w.seedOrder('DON-MT-EXP2', 'PAY-MT-EXP2', {
    paymentNumber: 'INV-MT-EXP-002',
    methodType: 'MIDTRANS',
    amount: 150342,
    payAmount: 150342,
    totalAmount: 150342,
    donStatus: 'EXPIRED',
    payStatus: 'EXPIRED'
  });
  const pendingAfterExp = w.MidtransService.confirmPayment({
    order_id: 'INV-MT-EXP-002',
    midtrans_transaction_id: 'mt-late-pending-002',
    gross_amount: '150342.00',
    transaction_status: 'pending',
    mapped_payment_status: 'PENDING',
    mapped_donation_status: 'PENDING',
    mapped_action: 'PENDING'
  }, 'TEST');
  assert(
    pendingAfterExp.success === true &&
    pendingAfterExp.skipped === true &&
    pendingAfterExp.already_expired === true &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.PAYMENTS, 'PAY-MT-EXP2', 'TEST').status === 'EXPIRED' &&
    w.SpreadsheetService.findRecordById(w.CONFIG.SHEETS.DONATIONS, 'DON-MT-EXP2', 'TEST').status === 'EXPIRED',
    '9. Non-settlement notification (pending) after EXPIRED is safely skipped without regressing EXPIRED status'
  );
}

// ----------------------------------------------------------------------------
// 10. Transition & Consistency guards: EXPIRED -> PAID still strictly blocked; EXPIRED -> IN_DOUBT allowed
// ----------------------------------------------------------------------------
{
  const w = bootWorld();
  assert(
    w.SpreadsheetService.isValidDonationStatusTransition('EXPIRED', 'PAID') === false &&
    w.SpreadsheetService.isValidPaymentStatusTransition('EXPIRED', 'SUCCESS') === false &&
    w.SpreadsheetService.isValidDonationStatusTransition('EXPIRED', 'IN_DOUBT') === true &&
    w.SpreadsheetService.isConsistentDonationPaymentStatus('IN_DOUBT', 'EXPIRED') === true &&
    w.SpreadsheetService.isConsistentDonationPaymentStatus('IN_DOUBT', 'SUCCESS') === false,
    '10. Transition validators keep EXPIRED->PAID/SUCCESS forbidden while permitting EXPIRED->IN_DOUBT escalation'
  );
}

console.log('\n' + '─'.repeat(60));
console.log(`Sprint 3.3.3.8 Regression Suite: Total=${passed + failed}, Passed=${passed}, Failed=${failed}`);
console.log('─'.repeat(60));
if (failed > 0) process.exit(1);
