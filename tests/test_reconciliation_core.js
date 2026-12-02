/**
 * ============================================================================
 * test_reconciliation_core.js — Sprint 3.3.3.1 Reconciliation Core Foundation
 *
 * Fully offline tests verifying:
 *   - 14th column matched_payment_id + 13-col legacy sheet compatibility
 *   - Eligibility checks (CREDIT, GMAIL_AUTO, PROCESSED, non-linked)
 *   - Strict matching safety (bank, exact amount, valid window, 1-to-1)
 *   - NEEDS_REVIEW for generic or unproven account_alias (never AUTO_MATCHED)
 *   - AMBIGUOUS for 1-to-N and N-to-1 cardinality collisions
 *   - Repeated evaluations & ScriptLock timeout fail-closed
 *   - ZERO mutations to Payments, Donations, Transactions, or totals
 * ============================================================================
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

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

function createMockSpreadsheet() {
  const sheets = {};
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

const mockSS = createMockSpreadsheet();
const mockProps = {
  APP_ENV: 'TEST',
  SPREADSHEET_ID_TEST: 'MOCK_RECON_SHEET',
  WEBHOOK_SECRET_KEY: 'test_secret_key'
};
let simulateLockTimeout = false;

const sandbox = {
  console, Logger: { log: () => {} },
  Date, Math, String, Number, parseFloat, parseInt, isNaN, isFinite, Boolean, JSON, RegExp, Array,
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (k) => mockProps[k] || null,
      setProperty: (k, v) => { mockProps[k] = String(v); },
      deleteProperty: (k) => { delete mockProps[k]; }
    })
  },
  SpreadsheetApp: { openById: () => mockSS, getActiveSpreadsheet: () => mockSS },
  LockService: {
    getScriptLock: () => ({
      tryLock: () => !simulateLockTimeout,
      waitLock: () => {},
      releaseLock: () => {},
      hasLock: () => !simulateLockTimeout
    })
  }
};
vm.createContext(sandbox);

['Config.gs', 'SpreadsheetService.gs', 'NotificationService.gs', 'TransactionService.gs', 'ReconciliationService.gs']
  .forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', file), 'utf8'), sandbox));

const CONFIG = sandbox.CONFIG;
const SpreadsheetService = sandbox.SpreadsheetService;
const TransactionService = sandbox.TransactionService;
const ReconciliationService = sandbox.ReconciliationService;

console.log('\n======================================================');
console.log('🧪 SPRINT 3.3.3.1: RECONCILIATION CORE FOUNDATION');
console.log('======================================================');

// -----------------------------------------------------------------------------
// 1. Legacy 13-column compatibility & 14th column matched_payment_id
// -----------------------------------------------------------------------------
const legacySheet = mockSS.insertSheet(CONFIG.SHEETS.TRANSACTIONS);
legacySheet.appendRow([
  'transaction_id', 'bank', 'transaction_date', 'received_at', 'transaction_type',
  'amount', 'description', 'account_alias', 'source', 'verification_status',
  'processing_status', 'source_message_id', 'transaction_category'
]);
legacySheet.appendRow([
  'TX-LEGACY-13', 'BRI', '2026-11-20T10:00:00.000Z', '2026-11-20T10:01:00.000Z', 'CREDIT',
  100123, 'Transfer masuk lama', 'BRI-ACCOUNT', 'GMAIL_AUTO', 'UNVERIFIED',
  'PROCESSED', 'msg-legacy-13', 'TRANSFER_IN'
]);

const legacyRows = SpreadsheetService.getTransactions({ limit: 10 }, 'TEST');
assert(legacyRows.length === 1 && legacyRows[0].transaction_id === 'TX-LEGACY-13' && legacyRows[0].matched_payment_id === '',
  'T1a: Legacy 13-column Transactions row is read safely with matched_payment_id=""');

SpreadsheetService.saveTransaction({
  transaction_id: 'TX-NEW-14',
  bank: 'BRI',
  transaction_date: '2026-11-25T10:00:00.000Z',
  received_at: '2026-11-25T10:01:00.000Z',
  transaction_type: 'CREDIT',
  amount: 200345,
  description: 'Transfer baru',
  account_alias: 'BRI-0012***502',
  source: 'GMAIL_AUTO',
  verification_status: 'UNVERIFIED',
  processing_status: 'PROCESSED',
  source_message_id: 'msg-new-14',
  transaction_category: 'TRANSFER_IN',
  matched_payment_id: 'PAY-LINKED-14'
}, 'TEST');

assert(legacySheet.rows[0][13] === 'matched_payment_id',
  'T1b: saveTransaction upgrades 13-col legacy header row non-destructively to include matched_payment_id');

const afterUpgradeRows = SpreadsheetService.getTransactions({ limit: 10 }, 'TEST');
const newTxRead = afterUpgradeRows.find(r => r.transaction_id === 'TX-NEW-14');
const legacyTxStillIntact = afterUpgradeRows.find(r => r.transaction_id === 'TX-LEGACY-13');
assert(newTxRead && newTxRead.matched_payment_id === 'PAY-LINKED-14' &&
  legacyTxStillIntact && legacyTxStillIntact.transaction_category === 'TRANSFER_IN',
  'T1c: New matched_payment_id is saved/read cleanly while legacy row data stays intact');

const txServiceSave = TransactionService.processTransaction({
  transaction_id: 'TX-SVC-14',
  bank: 'Bank Jago',
  transaction_type: 'CREDIT',
  amount: 50000,
  description: 'Infaq pendidikan',
  transaction_date: '2026-11-25T11:00:00.000Z',
  source_message_id: 'msg-svc-14'
}, CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO, 'TEST');
assert(txServiceSave.success === true && txServiceSave.transaction.matched_payment_id === '',
  'T1d: TransactionService.processTransaction initializes matched_payment_id="" backward-compatibly');

// -----------------------------------------------------------------------------
// 2. Pure ReconciliationService evaluation safety rules
// -----------------------------------------------------------------------------
const BASE_CREATED = '2026-11-25T08:00:00.000Z';
const EXPIRES_AT = '2026-11-26T08:00:00.000Z';
const GRACE_END = '2026-11-27T08:00:00.000Z';
const TX_VALID_TIME = '2026-11-25T10:30:00.000Z';

function makeTx(overrides = {}) {
  return {
    transaction_id: 'TX-EVAL-01',
    bank: 'BRI',
    transaction_date: TX_VALID_TIME,
    received_at: TX_VALID_TIME,
    transaction_type: 'CREDIT',
    transaction_category: 'TRANSFER_IN',
    amount: 100342,
    description: 'Transfer masuk',
    account_alias: 'BRI-0012***502',
    source: 'GMAIL_AUTO',
    verification_status: 'UNVERIFIED',
    processing_status: 'PROCESSED',
    source_message_id: 'msg-eval-01',
    matched_payment_id: '',
    ...overrides
  };
}

function makePayment(overrides = {}) {
  return {
    id: 'PAY-EVAL-01',
    donation_id: 'DON-EVAL-01',
    payment_number: 'INV/20261125/00001',
    method_type: 'MANUAL_BANK_TRANSFER',
    channel_code: 'BRI',
    amount: 100342,
    status: 'INITIATED',
    external_reference_id: '',
    reconciliation_decision: 'NONE',
    created_at: BASE_CREATED,
    expires_at: EXPIRES_AT,
    grace_period_expires_at: GRACE_END,
    ...overrides
  };
}

function makeDonation(overrides = {}) {
  return {
    id: 'DON-EVAL-01',
    program_id: 'PRG-001',
    target_amount: 100000,
    unique_code: 342,
    total_amount: 100342,
    actual_received_amount: 0,
    status: 'PENDING',
    ...overrides
  };
}

// CREDIT vs DEBIT
const evalDebit = ReconciliationService.evaluateTransaction(
  makeTx({ transaction_type: 'DEBIT' }),
  [makePayment()],
  [makeDonation()]
);
assert(evalDebit.classification === 'NO_MATCH' && evalDebit.reason_code === 'NOT_CREDIT_TRANSACTION',
  'T2: DEBIT transaction is rejected as NO_MATCH (NOT_CREDIT_TRANSACTION)');

// source GMAIL_AUTO vs non-GMAIL_AUTO
const evalWebhookSrc = ReconciliationService.evaluateTransaction(
  makeTx({ source: 'WEBHOOK_SIMULATION' }),
  [makePayment()],
  [makeDonation()]
);
assert(evalWebhookSrc.classification === 'NO_MATCH' && evalWebhookSrc.reason_code === 'UNSUPPORTED_SOURCE',
  'T3: Non-GMAIL_AUTO source is rejected as NO_MATCH (UNSUPPORTED_SOURCE)');

// Nominal mismatch
const evalAmtMismatch = ReconciliationService.evaluateTransaction(
  makeTx({ amount: 100000 }), // missing unique_code 342
  [makePayment()],
  [makeDonation()]
);
assert(evalAmtMismatch.classification === 'NO_MATCH',
  'T4: Nominal mismatch (100000 vs 100342) returns NO_MATCH');

// Bank mismatch (same nominal must NEVER match different bank!)
const evalBankMismatch = ReconciliationService.evaluateTransaction(
  makeTx({ bank: 'Bank Jago', amount: 100342 }),
  [makePayment({ channel_code: 'BRI', amount: 100342 })],
  [makeDonation()]
);
assert(evalBankMismatch.classification === 'NO_MATCH',
  'T5a: Nominal match with different bank (Jago vs BRI) returns NO_MATCH (never matches by amount alone)');

// Bank Jago alias matching JAGO
const evalJagoMatch = ReconciliationService.evaluateTransaction(
  makeTx({ bank: 'Bank Jago', account_alias: 'JAGO-1001***999' }),
  [makePayment({ channel_code: 'JAGO' })],
  [makeDonation()],
  { destinationEvidenceProven: true }
);
assert(evalJagoMatch.classification === 'MATCH_CANDIDATE' && evalJagoMatch.candidate_payment_ids[0] === 'PAY-EVAL-01',
  'T5b: Canonical Bank Jago matches channel JAGO when destination proof exists');

// Expired order (status EXPIRED & timestamp > grace_period_expires_at)
const evalExpiredStatus = ReconciliationService.evaluateTransaction(
  makeTx(),
  [makePayment({ status: 'EXPIRED' })],
  [makeDonation({ status: 'EXPIRED' })]
);
assert(evalExpiredStatus.classification === 'NO_MATCH' && evalExpiredStatus.reason_code === 'ORDER_WINDOW_EXPIRED',
  'T6a: EXPIRED payment/donation returns NO_MATCH (ORDER_WINDOW_EXPIRED)');

const evalLateTx = ReconciliationService.evaluateTransaction(
  makeTx({ transaction_date: '2026-11-28T00:00:00.000Z' }),
  [makePayment()],
  [makeDonation()]
);
assert(evalLateTx.classification === 'NO_MATCH' && evalLateTx.reason_code === 'ORDER_WINDOW_EXPIRED',
  'T6b: Transaction after grace_period_expires_at returns NO_MATCH (ORDER_WINDOW_EXPIRED)');

const evalBeforeOrder = ReconciliationService.evaluateTransaction(
  makeTx({ transaction_date: '2026-11-25T07:59:00.000Z' }),
  [makePayment()],
  [makeDonation()]
);
assert(evalBeforeOrder.classification === 'NO_MATCH',
  'T6c: Transaction before order created_at is excluded from matching');

// Already linked tx or payment
const evalTxLinked = ReconciliationService.evaluateTransaction(
  makeTx({ matched_payment_id: 'PAY-OTHER' }),
  [makePayment()],
  [makeDonation()]
);
assert(evalTxLinked.classification === 'NO_MATCH' && evalTxLinked.already_linked === true &&
  evalTxLinked.reason_code === 'TRANSACTION_ALREADY_LINKED',
  'T7a: Already linked transaction is rejected (TRANSACTION_ALREADY_LINKED)');

const evalPayLinked = ReconciliationService.evaluateTransaction(
  makeTx(),
  [makePayment({ external_reference_id: 'TX-OTHER' })],
  [makeDonation()]
);
assert(evalPayLinked.classification === 'NO_MATCH' && evalPayLinked.already_linked === true &&
  evalPayLinked.reason_code === 'PAYMENT_ALREADY_LINKED',
  'T7b: Payment with external_reference_id is rejected (PAYMENT_ALREADY_LINKED)');

const evalReverseLinked = ReconciliationService.evaluateTransaction(
  makeTx({ transaction_id: 'TX-SECOND' }),
  [makePayment({ id: 'PAY-EVAL-01' })],
  [makeDonation()],
  { allTransactions: [makeTx({ transaction_id: 'TX-FIRST', matched_payment_id: 'PAY-EVAL-01' }), makeTx({ transaction_id: 'TX-SECOND' })] }
);
assert(evalReverseLinked.classification === 'NO_MATCH' && evalReverseLinked.already_linked === true,
  'T7c: Reverse 1-to-1 check rejects second tx if another tx already holds matched_payment_id');

// 1 transaction matches multiple payments -> AMBIGUOUS
const evalOneToMany = ReconciliationService.evaluateTransaction(
  makeTx(),
  [
    makePayment({ id: 'PAY-A', donation_id: 'DON-A' }),
    makePayment({ id: 'PAY-B', donation_id: 'DON-B' })
  ],
  [
    makeDonation({ id: 'DON-A' }),
    makeDonation({ id: 'DON-B' })
  ]
);
assert(evalOneToMany.classification === 'AMBIGUOUS' &&
  evalOneToMany.reason_code === 'MULTIPLE_MATCHING_PAYMENTS' &&
  evalOneToMany.candidate_payment_ids.length === 2,
  'T8: 1 transaction matching multiple open payments is classified AMBIGUOUS');

// Multiple transactions match 1 payment -> AMBIGUOUS
const evalManyToOne = ReconciliationService.evaluateTransaction(
  makeTx({ transaction_id: 'TX-1' }),
  [makePayment()],
  [makeDonation()],
  {
    allTransactions: [
      makeTx({ transaction_id: 'TX-1', source_message_id: 'm1' }),
      makeTx({ transaction_id: 'TX-2', source_message_id: 'm2' })
    ]
  }
);
assert(evalManyToOne.classification === 'AMBIGUOUS' &&
  evalManyToOne.reason_code === 'MULTIPLE_MATCHING_TRANSACTIONS' &&
  evalManyToOne.candidate_transaction_ids.length === 2,
  'T9: Multiple eligible transactions matching 1 payment is classified AMBIGUOUS');

// Generic or unproven account_alias -> NEEDS_REVIEW (NOT AUTO_MATCHED, NOT MATCH_CANDIDATE)
const evalGenericAlias = ReconciliationService.evaluateTransaction(
  makeTx({ account_alias: 'BRI-ACCOUNT' }),
  [makePayment()],
  [makeDonation()]
);
assert(evalGenericAlias.classification === 'NEEDS_REVIEW' && evalGenericAlias.reason_code === 'GENERIC_ACCOUNT_ALIAS',
  'T10a: Generic account_alias (BRI-ACCOUNT) returns NEEDS_REVIEW');

const evalUnprovenAlias = ReconciliationService.evaluateTransaction(
  makeTx({ account_alias: 'BRI-0012***502' }),
  [makePayment()],
  [makeDonation()]
);
assert(evalUnprovenAlias.classification === 'NEEDS_REVIEW' && evalUnprovenAlias.reason_code === 'UNPROVEN_DESTINATION_ACCOUNT',
  'T10b: Unproven non-generic account_alias (BRI-0012***502) returns NEEDS_REVIEW (never trusts account_alias without fixture proof)');

// Even with destinationEvidenceProven=true, generic account_alias MUST STILL return NEEDS_REVIEW
const evalGenericEvenIfProven = ReconciliationService.evaluateTransaction(
  makeTx({ account_alias: 'BRI-ACCOUNT' }),
  [makePayment()],
  [makeDonation()],
  { destinationEvidenceProven: true }
);
assert(evalGenericEvenIfProven.classification === 'NEEDS_REVIEW',
  'T10c: Generic account_alias remains NEEDS_REVIEW even if destinationEvidenceProven=true');

// -----------------------------------------------------------------------------
// 3. Sheet-backed evaluatePendingTransactions: repeated calls, ScriptLock, zero mutations
// -----------------------------------------------------------------------------
SpreadsheetService.setupExtendedDatabase('TEST');
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, makeDonation({ id: 'DON-SHEET-1', program_id: 'PRG-001' }), 'TEST');
SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, makePayment({ id: 'PAY-SHEET-1', donation_id: 'DON-SHEET-1', channel_code: 'BRI', amount: 150222 }), 'TEST');
SpreadsheetService.saveTransaction(makeTx({
  transaction_id: 'TX-SHEET-1',
  bank: 'BRI',
  amount: 150222,
  account_alias: 'BRI-0012***502',
  source_message_id: 'msg-sheet-1'
}), 'TEST');

const txCountBefore = mockSS.getSheetByName(CONFIG.SHEETS.TRANSACTIONS).getLastRow();
const progTotalBefore = SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
const dashBefore = SpreadsheetService.getDashboardSummary('TEST').kpi.total_accumulated_donations;

const run1 = ReconciliationService.evaluatePendingTransactions('TEST', { destinationEvidenceProven: true });
const run2 = ReconciliationService.evaluatePendingTransactions('TEST', { destinationEvidenceProven: true });

const matchRes1 = run1.results.find(r => r.transaction_id === 'TX-SHEET-1');
const matchRes2 = run2.results.find(r => r.transaction_id === 'TX-SHEET-1');
assert(run1.success === true && run1.re_read_verified === true && run1.lock_protected === true && run1.mutated === false,
  'T11a: evaluatePendingTransactions runs under ScriptLock with fresh re-read and mutated=false');
assert(matchRes1 && matchRes1.classification === 'MATCH_CANDIDATE' &&
  matchRes2 && matchRes2.classification === 'MATCH_CANDIDATE',
  'T11b: Repeated evaluation calls yield deterministic identical MATCH_CANDIDATE result');

const donAfter = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-SHEET-1', 'TEST');
const payAfter = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-SHEET-1', 'TEST');
const txAfter = SpreadsheetService.getTransactions({ limit: 20 }, 'TEST').find(t => t.transaction_id === 'TX-SHEET-1');
const txCountAfter = mockSS.getSheetByName(CONFIG.SHEETS.TRANSACTIONS).getLastRow();
const progTotalAfter = SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
const dashAfter = SpreadsheetService.getDashboardSummary('TEST').kpi.total_accumulated_donations;

assert(donAfter.status === 'PENDING' && donAfter.actual_received_amount === 0 &&
  payAfter.status === 'INITIATED' && payAfter.external_reference_id === '' &&
  txAfter.verification_status === 'UNVERIFIED' && txAfter.transaction_category === 'TRANSFER_IN' &&
  txAfter.matched_payment_id === '',
  'T12a: Zero mutations to Donations (stays PENDING), Payments (stays INITIATED), and Transactions (stays UNVERIFIED/TRANSFER_IN/unlinked)');
assert(txCountAfter === txCountBefore && progTotalAfter === progTotalBefore && dashAfter === dashBefore,
  'T12b: Zero new CREDIT rows added and zero changes to program total or dashboard accumulated donations');

// Concurrent lock timeout test
simulateLockTimeout = true;
const lockFailRes = ReconciliationService.evaluatePendingTransactions('TEST');
simulateLockTimeout = false;
assert(lockFailRes.success === false && lockFailRes.statusCode === 429 && lockFailRes.error === 'LOCK_TIMEOUT' && lockFailRes.mutated === false,
  'T13: ScriptLock timeout aborts safely returning 429 LOCK_TIMEOUT without mutations');

console.log('\n======================================================');
console.log(`🏁 RECONCILIATION CORE SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

if (failed > 0) process.exit(1);
