/**
 * ============================================================================
 * test_reconciliation_commit.js — Sprint 3.3.3.2
 * Reconciliation Commit, Persistent Proof, Lifecycle Integrity & Compensation
 *
 * Uses strictly in-memory mock spreadsheet and mutation traps.
 * Zero real spreadsheet writes, zero Gmail calls, zero ScriptProperties edits.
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

function createTrapSpreadsheet() {
  const sheets = {};
  const mutationTrap = {
    failTable: null,
    failField: null,
    failAfterWrites: 0,
    writeLog: [],
    reset() {
      this.failTable = null;
      this.failField = null;
      this.failAfterWrites = 0;
      this.writeLog = [];
    }
  };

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
          const colIdx = this.col - 1 + c;
          const colHeader = (this.sheet.rows[0] && this.sheet.rows[0][colIdx]) || '';
          mutationTrap.writeLog.push({ sheet: this.sheet.name, row: rowIdx + 1, col: colHeader, val: values[r][c] });
          if (mutationTrap.failTable === this.sheet.name &&
              (!mutationTrap.failField || mutationTrap.failField === colHeader)) {
            if (mutationTrap.failAfterWrites <= 0) {
              mutationTrap.failTable = null;
              mutationTrap.failField = null;
              throw new Error('Injected mutation trap failure on ' + this.sheet.name + '.' + colHeader);
            }
            mutationTrap.failAfterWrites--;
          }
          this.sheet.rows[rowIdx][colIdx] = values[r][c];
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
      if (mutationTrap.failTable === this.name && mutationTrap.failField === '__APPEND__') {
        if (mutationTrap.failAfterWrites <= 0) {
          throw new Error('Injected append failure on ' + this.name);
        }
        mutationTrap.failAfterWrites--;
      }
      this.rows.push([...rowValues]);
    }
    setFrozenRows() {}
    setColumnWidth() {}
  }

  return {
    trap: mutationTrap,
    ss: {
      getSheetByName: (name) => sheets[name] || null,
      insertSheet: (name) => { const s = new MockSheet(name); sheets[name] = s; return s; },
      getSheets: () => Object.values(sheets)
    }
  };
}

let mockEnv, sandbox, CONFIG, SpreadsheetService, ReconciliationService;

function resetWorld(withPersistentProof = true) {
  mockEnv = createTrapSpreadsheet();
  const mockProps = {
    APP_ENV: 'TEST',
    SPREADSHEET_ID_TEST: 'MOCK_COMMIT_SHEET',
    WEBHOOK_SECRET_KEY: 'test_secret_key'
  };
  if (withPersistentProof) {
    mockProps.BANK_TRANSFER_ACCOUNTS = JSON.stringify({
      BRI: { enabled: true, account_number: '998801007766502', account_holder: 'Unit Test Org' }
    });
  }

  const state = { lockTimeout: false };
  sandbox = {
    console, Logger: { log: () => {} },
    Date, Math, String, Number, parseFloat, parseInt, isNaN, isFinite, Boolean, JSON, RegExp, Array,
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
    }
  };
  vm.createContext(sandbox);
  ['Config.gs', 'SpreadsheetService.gs', 'NotificationService.gs', 'TransactionService.gs', 'ReconciliationService.gs']
    .forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', file), 'utf8'), sandbox));

  CONFIG = sandbox.CONFIG;
  SpreadsheetService = sandbox.SpreadsheetService;
  ReconciliationService = sandbox.ReconciliationService;
  SpreadsheetService.setupExtendedDatabase('TEST');

  // If persistent proof active, update Bank Configuration tab row for BRI to VERIFIED + real_fixture_count=1
  if (withPersistentProof) {
    const bankSheet = mockEnv.ss.getSheetByName(CONFIG.SHEETS.BANK_CONFIG);
    bankSheet.getRange(2, 5).setValue('VERIFIED');
    bankSheet.getRange(2, 6).setValue(2);
    bankSheet.getRange(2, 7).setValue('2026-11-25T00:00:00.000Z');
  }

  mockEnv.trap.reset();
  return { mockProps, state };
}

const CREATED_ISO = '2026-11-25T08:00:00.000Z';
const EXPIRES_ISO = '2026-11-26T08:00:00.000Z';
const GRACE_ISO = '2026-11-27T08:00:00.000Z';
const TX_ISO = '2026-11-25T10:30:00.000Z';
// Masked form of 998801007766502 via BankParsers rule: BRI-9988***502
const EXPECTED_BRI_ALIAS = 'BRI-9988***502';

function seedPair(overrides = {}) {
  const donId = overrides.donId || 'DON-C-01';
  const payId = overrides.payId || 'PAY-C-01';
  const txId = overrides.txId || 'TX-C-01';
  const amount = overrides.amount || 100342;
  const channel = overrides.channel || 'BRI';

  SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
    id: donId,
    program_id: 'PRG-001',
    target_amount: amount - 342,
    unique_code: 342,
    total_amount: amount,
    actual_received_amount: overrides.donReceived || 0,
    refunded_amount: 0,
    status: overrides.donStatus || 'PENDING',
    created_at: CREATED_ISO
  }, 'TEST');

  SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, {
    id: payId,
    donation_id: donId,
    payment_number: overrides.paymentNumber || 'INV/20261125/10001',
    method_type: overrides.method_type || 'MANUAL_BANK_TRANSFER',
    channel_code: channel,
    amount: amount,
    paid_amount: overrides.payPaid || 0,
    refunded_amount: 0,
    status: overrides.payStatus || 'INITIATED',
    external_reference_id: overrides.externalRef || '',
    reconciliation_decision: 'NONE',
    match_confidence_score: 0,
    created_at: CREATED_ISO,
    expires_at: EXPIRES_ISO,
    grace_period_expires_at: GRACE_ISO
  }, 'TEST');

  if (!overrides.skipTx) {
    SpreadsheetService.saveTransaction({
      transaction_id: txId,
      bank: overrides.txBank || channel,
      transaction_date: overrides.txDate || TX_ISO,
      received_at: TX_ISO,
      transaction_type: overrides.txType || 'CREDIT',
      amount: overrides.txAmount !== undefined ? overrides.txAmount : amount,
      description: 'Transfer bantuan pendidikan',
      account_alias: overrides.txAlias !== undefined ? overrides.txAlias : EXPECTED_BRI_ALIAS,
      source: overrides.txSource || 'GMAIL_AUTO',
      verification_status: overrides.txVer || 'UNVERIFIED',
      processing_status: overrides.txProc || 'PROCESSED',
      source_message_id: overrides.msgId || 'msg-' + txId,
      transaction_category: overrides.txCat || 'TRANSFER_IN',
      matched_payment_id: overrides.txMatched || ''
    }, 'TEST');
  }
}

console.log('\n======================================================');
console.log('🧪 SPRINT 3.3.3.2: RECONCILIATION COMMIT & INTEGRITY');
console.log('======================================================');

// 1 & 16 & 18. Valid commit with persistent proof + dashboard/program totals update only after commit
{
  resetWorld(true);
  seedPair();
  const txRowsBefore = mockEnv.ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS).getLastRow();
  const progBefore = SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
  const dashBefore = SpreadsheetService.getDashboardSummary('TEST').kpi.total_accumulated_donations;

  const commitRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01', actor_user_id: 'USR-TRES-1' }, 'TEST');
  const donAfter = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-01', 'TEST');
  const payAfter = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-01', 'TEST');
  const txAfter = SpreadsheetService.getTransactions({ limit: 10 }, 'TEST').find(t => t.transaction_id === 'TX-C-01');
  const txRowsAfter = mockEnv.ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS).getLastRow();
  const progAfter = SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
  const dashAfter = SpreadsheetService.getDashboardSummary('TEST').kpi.total_accumulated_donations;

  const payTransitions = mockEnv.trap.writeLog
    .filter(w => w.sheet === 'Payments' && w.col === 'status')
    .map(w => w.val);

  assert(commitRes.success === true && commitRes.statusCode === 200 && commitRes.classification === 'COMMITTED',
    'Case 1: Valid commit with persistent proof succeeds (statusCode 200, COMMITTED)');
  assert(payTransitions.includes('PENDING') && payTransitions[payTransitions.length - 1] === 'SUCCESS',
    'Case 1b: Payment lifecycle follows INITIATED -> PENDING -> SUCCESS without skipping PENDING');
  assert(payAfter.status === 'SUCCESS' && Number(payAfter.paid_amount) === 100342 &&
    payAfter.reconciliation_decision === 'AUTO_MATCHED' && payAfter.external_reference_id === 'TX-C-01',
    'Case 1c: Payments updated to SUCCESS with paid_amount, external_reference_id, and AUTO_MATCHED');
  assert(donAfter.status === 'PAID' && Number(donAfter.actual_received_amount) === 100342,
    'Case 1d: Donations updated to PAID with actual_received_amount=100342');
  assert(txAfter.matched_payment_id === 'PAY-C-01' && txAfter.verification_status === 'VERIFIED' && txAfter.transaction_category === 'DONATION',
    'Case 1e: Existing Transactions row linked (matched_payment_id, VERIFIED, DONATION)');
  assert(txRowsAfter === txRowsBefore,
    'Case 16: Zero new CREDIT rows created in Transactions');
  assert(progBefore === 0 && progAfter === 100342 && dashBefore === 0 && dashAfter === 100342,
    'Case 18: Program total and dashboard accumulated donations update strictly after commit succeeds');
}

// 2 & 3. Evidence unavailable -> NEEDS_REVIEW; caller boolean IGNORED/rejected
{
  resetWorld(false); // No BANK_TRANSFER_ACCOUNTS, Bank Configuration is EXPERIMENTAL (real_fixture_count=0)
  seedPair({ txAlias: EXPECTED_BRI_ALIAS });
  const callerBoolRes = ReconciliationService.commitReconciliation({
    transaction_id: 'TX-C-01',
    destinationEvidenceProven: true // caller tries to spoof proof!
  }, 'TEST');
  const payAfter = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-01', 'TEST');
  const donAfter = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-01', 'TEST');

  assert(callerBoolRes.success === false && callerBoolRes.classification === 'NEEDS_REVIEW' && callerBoolRes.mutated === false,
    'Case 2 & 3: Missing persistent proof returns NEEDS_REVIEW and strictly ignores caller destinationEvidenceProven=true');
  assert(payAfter.status === 'INITIATED' && donAfter.status === 'PENDING' &&
    SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST') === 0,
    'Case 2b & 18b: Totals and status remain unchanged when evidence missing');

  // Even when BANK_TRANSFER_ACCOUNTS exists, if Bank Configuration is EXPERIMENTAL or alias mismatches -> NEEDS_REVIEW
  resetWorld(true);
  const bankSheet = mockEnv.ss.getSheetByName(CONFIG.SHEETS.BANK_CONFIG);
  bankSheet.getRange(2, 5).setValue('EXPERIMENTAL');
  seedPair({ txAlias: EXPECTED_BRI_ALIAS });
  const unverifiedParserRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01', destinationEvidenceProven: true }, 'TEST');
  assert(unverifiedParserRes.success === false && unverifiedParserRes.classification === 'NEEDS_REVIEW' &&
    unverifiedParserRes.reason_code === 'PARSER_READINESS_UNVERIFIED',
    'Case 2c: EXPERIMENTAL parser readiness rejects commit into NEEDS_REVIEW');

  resetWorld(true);
  seedPair({ txAlias: 'BRI-0000***999' }); // Wrong masked account!
  const wrongAliasRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01', destinationEvidenceProven: true }, 'TEST');
  assert(wrongAliasRes.success === false && wrongAliasRes.classification === 'NEEDS_REVIEW' &&
    wrongAliasRes.reason_code === 'DESTINATION_ACCOUNT_MISMATCH',
    'Case 2d: Mismatched account_alias fails persistent evidence check -> NEEDS_REVIEW');
}

// 4, 5, 6. Amount mismatch, bank mismatch, outside grace period
{
  resetWorld(true);
  seedPair({ txAmount: 100000 });
  const amtDiffRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  assert(amtDiffRes.success === false && amtDiffRes.classification === 'NO_MATCH' && amtDiffRes.mutated === false,
    'Case 4: Different amount rejected as NO_MATCH');

  resetWorld(true);
  seedPair({ txBank: 'Bank Jago' });
  const bankDiffRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  assert(bankDiffRes.success === false && bankDiffRes.classification === 'NO_MATCH' && bankDiffRes.mutated === false,
    'Case 5: Different bank/channel rejected as NO_MATCH');

  resetWorld(true);
  seedPair({ txDate: '2026-11-28T00:00:00.000Z' });
  const lateRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  assert(lateRes.success === false && lateRes.reason_code === 'ORDER_WINDOW_EXPIRED' && lateRes.mutated === false,
    'Case 6: Transaction outside grace period rejected (ORDER_WINDOW_EXPIRED)');
}

// 7 & 8. Terminal payment/donation, already linked tx/payment
{
  resetWorld(true);
  seedPair({ payStatus: 'EXPIRED', donStatus: 'EXPIRED' });
  const termRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01', payment_id: 'PAY-C-01' }, 'TEST');
  assert(termRes.success === false && termRes.statusCode === 409 && termRes.mutated === false,
    'Case 7: Terminal EXPIRED payment/donation rejected 409 without mutations');

  resetWorld(true);
  seedPair({ txMatched: 'PAY-OTHER-99' });
  const linkedTxRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  assert(linkedTxRes.success === false && linkedTxRes.statusCode === 409 && linkedTxRes.error === 'TRANSACTION_ALREADY_LINKED',
    'Case 8a: Already linked transaction rejected 409 TRANSACTION_ALREADY_LINKED');

  resetWorld(true);
  seedPair({ externalRef: 'TX-OTHER-88' });
  const linkedPayRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01', payment_id: 'PAY-C-01' }, 'TEST');
  assert(linkedPayRes.success === false && linkedPayRes.statusCode === 409 && linkedPayRes.error === 'PAYMENT_ALREADY_LINKED',
    'Case 8b: Payment with conflicting external_reference_id rejected 409 PAYMENT_ALREADY_LINKED');
}

// 9 & 10. Two tx for one payment; one tx for two payments
{
  resetWorld(true);
  seedPair({ txId: 'TX-A1', msgId: 'm-a1' });
  SpreadsheetService.saveTransaction({
    transaction_id: 'TX-A2', bank: 'BRI', transaction_date: TX_ISO, received_at: TX_ISO,
    transaction_type: 'CREDIT', amount: 100342, description: 'Transfer', account_alias: EXPECTED_BRI_ALIAS,
    source: 'GMAIL_AUTO', verification_status: 'UNVERIFIED', processing_status: 'PROCESSED',
    source_message_id: 'm-a2', transaction_category: 'TRANSFER_IN'
  }, 'TEST');
  const twoTxRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-A1' }, 'TEST');
  assert(twoTxRes.success === false && twoTxRes.statusCode === 409 && twoTxRes.classification === 'AMBIGUOUS',
    'Case 9: Two competing transactions for one payment rejected as 409 AMBIGUOUS');

  resetWorld(true);
  seedPair({ donId: 'DON-1', payId: 'PAY-1', txId: 'TX-ONE', paymentNumber: 'INV/20261125/0001' });
  seedPair({ donId: 'DON-2', payId: 'PAY-2', skipTx: true, paymentNumber: 'INV/20261125/0002' });
  const twoPayRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-ONE' }, 'TEST');
  assert(twoPayRes.success === false && twoPayRes.statusCode === 409 && twoPayRes.classification === 'AMBIGUOUS',
    'Case 10: One transaction matching two open payments rejected as 409 AMBIGUOUS');
}

// 11. Idempotent repeat commit
{
  resetWorld(true);
  seedPair();
  const firstCommit = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  const secondCommit = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  const progTotal = SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
  const txCount = mockEnv.ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS).getLastRow();

  assert(firstCommit.success === true && secondCommit.success === true &&
    secondCommit.statusCode === 200 && secondCommit.duplicate === true &&
    secondCommit.idempotent_replay === true && secondCommit.mutated === false,
    'Case 11: Repeated commit is idempotent (duplicate=true, mutated=false)');
  assert(progTotal === 100342 && txCount === 2, // 1 header + 1 tx
    'Case 11b: Program total not double-counted on repeat commit');
}

// 12. Lock timeout
{
  const { state } = resetWorld(true);
  seedPair();
  state.lockTimeout = true;
  const lockRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  state.lockTimeout = false;
  assert(lockRes.success === false && lockRes.statusCode === 429 && lockRes.error === 'LOCK_TIMEOUT' && lockRes.mutated === false,
    'Case 12: ScriptLock timeout returns 429 LOCK_TIMEOUT with mutated=false');
}

// 13 & 14. Write failures at each stage trigger verified rollback (and zero side effects)
{
  // Stage A: INTENDED AuditLogs append failure -> abort before any data write
  resetWorld(true);
  seedPair();
  mockEnv.trap.failTable = CONFIG.SHEETS.AUDIT_LOGS;
  mockEnv.trap.failField = '__APPEND__';
  const failAuditStart = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  mockEnv.trap.reset();
  assert(failAuditStart.success === false &&
    SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-01', 'TEST').status === 'INITIATED',
    'Case 13a: Failure on INTENDED audit aborts before any financial mutation');

  // Stage B: Failure while updating Payments -> rollback succeeds cleanly
  resetWorld(true);
  seedPair();
  mockEnv.trap.failTable = CONFIG.SHEETS.PAYMENTS;
  mockEnv.trap.failField = 'paid_amount';
  const failPaySuccess = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  mockEnv.trap.reset();
  const payAfterRb = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-01', 'TEST');
  assert(failPaySuccess.success === false && failPaySuccess.rolled_back === true && failPaySuccess.in_doubt === false &&
    payAfterRb.status === 'INITIATED' && payAfterRb.external_reference_id === '',
    'Case 13b & 14a: Failure during Payments update rolls back cleanly to INITIATED');

  // Stage C: Failure while updating Donations -> Payments rolled back cleanly
  resetWorld(true);
  seedPair();
  mockEnv.trap.failTable = CONFIG.SHEETS.DONATIONS;
  mockEnv.trap.failField = 'status';
  const failDonStage = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  mockEnv.trap.reset();
  const payAfterDonFail = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-01', 'TEST');
  const donAfterDonFail = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-01', 'TEST');
  assert(failDonStage.success === false && failDonStage.rolled_back === true &&
    payAfterDonFail.status === 'INITIATED' && Number(payAfterDonFail.paid_amount) === 0 &&
    donAfterDonFail.status === 'PENDING' && Number(donAfterDonFail.actual_received_amount) === 0,
    'Case 13c & 14b: Failure on Donations rolls back Payments cleanly to INITIATED');

  // Stage D: Failure while updating Transactions -> Donations & Payments both rolled back cleanly
  resetWorld(true);
  seedPair();
  mockEnv.trap.failTable = CONFIG.SHEETS.TRANSACTIONS;
  mockEnv.trap.failField = 'verification_status';
  const failTxStage = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  mockEnv.trap.reset();
  const payAfterTxFail = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-01', 'TEST');
  const donAfterTxFail = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-01', 'TEST');
  const txAfterTxFail = SpreadsheetService.getTransactions({ limit: 10 }, 'TEST').find(t => t.transaction_id === 'TX-C-01');
  assert(failTxStage.success === false && failTxStage.rolled_back === true &&
    payAfterTxFail.status === 'INITIATED' &&
    donAfterTxFail.status === 'PENDING' &&
    txAfterTxFail.matched_payment_id === '' && txAfterTxFail.verification_status === 'UNVERIFIED' &&
    SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST') === 0 &&
    SpreadsheetService.getDashboardSummary('TEST').kpi.total_accumulated_donations === 0,
    'Case 13d & 14c & 18c: Failure on Transactions rolls back Donations & Payments and keeps totals 0');

  // Stage E: Failure on final COMMITTED AuditLogs -> rolls back Transactions, Donations & Payments cleanly
  resetWorld(true);
  seedPair();
  mockEnv.trap.failTable = CONFIG.SHEETS.AUDIT_LOGS;
  mockEnv.trap.failField = '__APPEND__';
  mockEnv.trap.failAfterWrites = 1; // Let INTENDED succeed, fail COMMITTED
  const failFinalAudit = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  mockEnv.trap.reset();
  const payAfterAudFail = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-01', 'TEST');
  const donAfterAudFail = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-01', 'TEST');
  const txAfterAudFail = SpreadsheetService.getTransactions({ limit: 10 }, 'TEST').find(t => t.transaction_id === 'TX-C-01');
  assert(failFinalAudit.success === false && failFinalAudit.rolled_back === true &&
    payAfterAudFail.status === 'INITIATED' && donAfterAudFail.status === 'PENDING' &&
    txAfterAudFail.matched_payment_id === '' && txAfterAudFail.verification_status === 'UNVERIFIED',
    'Case 13e & 14d: Failure on final AuditLogs rolls back Transactions, Donations, and Payments cleanly');
}

// 15. Rollback failure -> IN_DOUBT and blocks automatic re-processing
{
  resetWorld(true);
  seedPair();
  // Fail on Donations.actual_received_amount OR fail Transactions write AND then fail Payments rollback!
  const origUpdate = SpreadsheetService.updateRecordById;
  SpreadsheetService.updateRecordById = function (tableName, id, updateObj, env) {
    // Allow forward Payments & Donations writes, fail Transactions forward write,
    // and fail Payments rollback when restoring INITIATED
    if (tableName === CONFIG.SHEETS.TRANSACTIONS && updateObj.matched_payment_id === 'PAY-C-01') {
      return { success: false, error: 'Simulated Transactions write failure' };
    }
    if (tableName === CONFIG.SHEETS.PAYMENTS && updateObj.status === 'INITIATED') {
      return { success: false, error: 'Simulated Payments rollback failure' };
    }
    return origUpdate(tableName, id, updateObj, env);
  };

  const inDoubtRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01' }, 'TEST');
  SpreadsheetService.updateRecordById = origUpdate;

  const donInDoubt = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-01', 'TEST');
  const txInDoubt = SpreadsheetService.getTransactions({ limit: 10 }, 'TEST').find(t => t.transaction_id === 'TX-C-01');
  const reattemptRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-01', payment_id: 'PAY-C-01' }, 'TEST');

  assert(inDoubtRes.success === false && inDoubtRes.in_doubt === true && inDoubtRes.rolled_back === false &&
    inDoubtRes.error === 'RECONCILIATION_IN_DOUBT',
    'Case 15a: Rollback failure triggers RECONCILIATION_IN_DOUBT');
  assert(donInDoubt.status === 'IN_DOUBT' && txInDoubt.verification_status === 'NEEDS_REVIEW',
    'Case 15b: Donation marked IN_DOUBT and Transaction marked NEEDS_REVIEW');
  assert(reattemptRes.success === false && reattemptRes.statusCode === 409 &&
    SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST') === 0,
    'Case 15c: IN_DOUBT order is blocked from future automatic commit and excluded from program total');
}

// ---------------------------------------------------------------------------
// SPRINT 3.3.3.2.2 REGRESSION CASES (16-29): A..F
// ---------------------------------------------------------------------------

// 16. Global external_reference_id uniqueness: tx already referenced by Payment A must NOT select open Payment B
{
  resetWorld(true);
  // Seed Payment A (bound via external_reference_id = TX-C-16, but tx.matched_payment_id = '')
  seedPair({
    donId: 'DON-C-16A', payId: 'PAY-C-16A', txId: 'TX-C-16',
    amount: 100342, donStatus: 'FAILED', payStatus: 'FAILED',
    externalRef: 'TX-C-16', txMatched: '', txVer: 'UNVERIFIED'
  });
  // Seed Payment B (open PENDING/INITIATED with exact same amount & time window)
  seedPair({
    donId: 'DON-C-16B', payId: 'PAY-C-16B', txId: 'TX-C-16',
    amount: 100342, donStatus: 'PENDING', payStatus: 'INITIATED',
    paymentNumber: 'INV/20261125/10016', skipTx: true
  });

  const res = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-16' }, 'TEST');
  const payB = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-16B', 'TEST');
  const donB = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-16B', 'TEST');
  assert(res.success === false && res.statusCode === 409 &&
    res.error === 'TRANSACTION_ALREADY_BOUND_TO_PAYMENT' && res.mutated === false,
    'Case 16a: Global external_reference_id check blocks commit with 409 TRANSACTION_ALREADY_BOUND_TO_PAYMENT');
  assert(payB.status === 'INITIATED' && donB.status === 'PENDING',
    'Case 16b: Does not skip bound payment to commit open Payment B');
}

// 17 & 18. Strict external_reference_id replay rules (200 only for consistent pair; 409 on inconsistent state)
{
  resetWorld(true);
  seedPair({
    donId: 'DON-C-17', payId: 'PAY-C-17', txId: 'TX-C-17',
    amount: 100342, donStatus: 'PAID', donReceived: 100342,
    payStatus: 'SUCCESS', payPaid: 100342,
    externalRef: 'TX-C-17', txMatched: 'PAY-C-17', txVer: 'VERIFIED', txCat: 'DONATION'
  });
  const okReplay = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-17' }, 'TEST');
  const crossReq = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-17', payment_id: 'PAY-OTHER' }, 'TEST');
  assert(okReplay.success === true && okReplay.statusCode === 200 && okReplay.duplicate === true && okReplay.mutated === false,
    'Case 17: Consistent SUCCESS/PAID external_reference_id + matched_payment_id allows idempotent replay (200)');
  assert(crossReq.success === false && crossReq.statusCode === 409 && crossReq.error === 'TRANSACTION_ALREADY_BOUND_TO_PAYMENT',
    'Case 18a: Replay requesting different payment_id rejected with 409 TRANSACTION_ALREADY_BOUND_TO_PAYMENT');

  // Inconsistent case: payment has external_reference_id = TX-C-18 and SUCCESS, but Donation is IN_DOUBT
  seedPair({
    donId: 'DON-C-18', payId: 'PAY-C-18', txId: 'TX-C-18',
    amount: 105342, donStatus: 'IN_DOUBT',
    payStatus: 'SUCCESS', payPaid: 105342,
    externalRef: 'TX-C-18', txMatched: 'PAY-C-18', txVer: 'NEEDS_REVIEW', txCat: 'TRANSFER_IN'
  });
  const badReplay = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-18' }, 'TEST');
  assert(badReplay.success === false && badReplay.statusCode === 409 && badReplay.error === 'TRANSACTION_ALREADY_BOUND_TO_PAYMENT',
    'Case 18b: Inconsistent IN_DOUBT pair with external_reference_id is rejected 409 (no replay)');
}

// 19 & 20. IN_DOUBT restores non-DONATION transaction_category (dashboard exclusion) and prevents Payment=SUCCESS
{
  resetWorld(true);
  seedPair({ donId: 'DON-C-19', payId: 'PAY-C-19', txId: 'TX-C-19', amount: 100342, payStatus: 'INITIATED' });

  const origUpdate = SpreadsheetService.updateRecordById;
  SpreadsheetService.updateRecordById = function(tableName, id, updateObj, env) {
    if (tableName === CONFIG.SHEETS.TRANSACTIONS && updateObj.matched_payment_id === 'PAY-C-19') {
      return { success: false, error: 'Simulated Transactions write failure' };
    }
    if (tableName === CONFIG.SHEETS.PAYMENTS && updateObj.status === 'INITIATED') {
      return { success: false, error: 'Simulated Payments rollback failure' };
    }
    return origUpdate(tableName, id, updateObj, env);
  };

  const inDoubtRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-19' }, 'TEST');
  SpreadsheetService.updateRecordById = origUpdate;

  const donAfter = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-19', 'TEST');
  const payAfter = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-19', 'TEST');
  const txAfter = SpreadsheetService.getTransactions({ limit: 10 }, 'TEST').find(t => t.transaction_id === 'TX-C-19');
  const dash = SpreadsheetService.getDashboardSummary('TEST');

  assert(inDoubtRes.success === false && inDoubtRes.error === 'RECONCILIATION_IN_DOUBT' &&
    inDoubtRes.in_doubt_persisted === true && inDoubtRes.payment_consistent === true && inDoubtRes.tx_recovered === true,
    'Case 19a: IN_DOUBT response explicitly confirms persistence, tx recovery, and payment consistency');
  assert(txAfter.transaction_category === 'TRANSFER_IN' && txAfter.verification_status === 'NEEDS_REVIEW' &&
    dash.kpi.total_accumulated_donations === 0,
    'Case 19b: IN_DOUBT keeps Transactions in TRANSFER_IN + NEEDS_REVIEW and excludes amount from dashboard total');
  assert(donAfter.status === 'IN_DOUBT' && payAfter.status !== 'SUCCESS' && payAfter.status === 'FAILED' &&
    payAfter.paid_amount === 0 && !payAfter.external_reference_id &&
    SpreadsheetService.isConsistentDonationPaymentStatus(donAfter.status, payAfter.status),
    'Case 20: When rollback to INITIATED fails, Payments is moved out of SUCCESS to consistent FAILED state');
}

// 21. If persisting IN_DOUBT to Donations itself fails, report explicit RECONCILIATION_IN_DOUBT_UNPERSISTED error
{
  resetWorld(true);
  seedPair({ donId: 'DON-C-21', payId: 'PAY-C-21', txId: 'TX-C-21', amount: 100342, payStatus: 'INITIATED' });

  const origUpdate = SpreadsheetService.updateRecordById;
  SpreadsheetService.updateRecordById = function(tableName, id, updateObj, env) {
    if (tableName === CONFIG.SHEETS.DONATIONS && updateObj.status === 'PAID') {
      return { success: false, error: 'Simulated Donations PAID write failure' };
    }
    if (tableName === CONFIG.SHEETS.PAYMENTS && updateObj.status === 'INITIATED') {
      return { success: false, error: 'Simulated Payments rollback failure' };
    }
    if (tableName === CONFIG.SHEETS.DONATIONS && updateObj.status === 'IN_DOUBT') {
      return { success: false, error: 'Simulated Donations IN_DOUBT persistence failure' };
    }
    return origUpdate(tableName, id, updateObj, env);
  };

  const res = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-21' }, 'TEST');
  SpreadsheetService.updateRecordById = origUpdate;

  assert(res.success === false && res.statusCode === 500 &&
    res.error === 'RECONCILIATION_IN_DOUBT_UNPERSISTED' &&
    res.in_doubt_persisted === false && res.in_doubt === false,
    'Case 21: Explicitly returns RECONCILIATION_IN_DOUBT_UNPERSISTED when IN_DOUBT write fails');
}

// 22. Failure during INITIATED -> PENDING transition rolls back cleanly
{
  resetWorld(true);
  seedPair({ donId: 'DON-C-22', payId: 'PAY-C-22', txId: 'TX-C-22', amount: 100342, payStatus: 'INITIATED' });
  mockEnv.trap.failTable = CONFIG.SHEETS.PAYMENTS;
  mockEnv.trap.failField = 'status';
  mockEnv.trap.failAfterWrites = 0; // Throw immediately on INITIATED -> PENDING

  const res = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-22' }, 'TEST');
  const pay = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-22', 'TEST');
  const don = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-22', 'TEST');
  assert(res.success === false && res.rolled_back === true && res.in_doubt === false &&
    res.error === 'RECONCILIATION_COMMIT_ROLLED_BACK',
    'Case 22a: Failure on INITIATED -> PENDING transition performs verified rollback');
  assert(pay.status === 'INITIATED' && don.status === 'PENDING',
    'Case 22b: Payment remains INITIATED and Donation remains PENDING after step-1 failure');
}

// 23. Read-back verification catches silent partial update (updateRecordById returns success=true without writing field)
{
  resetWorld(true);
  seedPair({ donId: 'DON-C-23', payId: 'PAY-C-23', txId: 'TX-C-23', amount: 100342, payStatus: 'PENDING' });

  const origUpdate = SpreadsheetService.updateRecordById;
  SpreadsheetService.updateRecordById = function(tableName, id, updateObj, env) {
    if (tableName === CONFIG.SHEETS.DONATIONS && updateObj.status === 'PAID') {
      // Write wrong status while claiming success=true
      return origUpdate(tableName, id, { status: 'PAID', actual_received_amount: 1 }, env);
    }
    return origUpdate(tableName, id, updateObj, env);
  };

  const res = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-23' }, 'TEST');
  SpreadsheetService.updateRecordById = origUpdate;

  const pay = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-23', 'TEST');
  const don = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-23', 'TEST');
  assert(res.success === false && res.rolled_back === true && res.error === 'RECONCILIATION_COMMIT_ROLLED_BACK',
    'Case 23: Read-back verification detects silent partial write despite updateRecordById returning true and rolls back');
  assert(pay.status === 'PENDING' && don.status === 'PENDING' && Number(don.actual_received_amount) === 0,
    'Case 23b: Silent write mismatch rolled back cleanly across Payments & Donations');
}

// 24. Date object vs ISO string normalization during verifyFieldsMatch (rollback after Date coercion)
{
  resetWorld(true);
  const preUpdatedIso = '2026-11-25T08:05:00.000Z';
  const prePaidIso = '2026-11-25T08:04:00.000Z';
  seedPair({ donId: 'DON-C-24', payId: 'PAY-C-24', txId: 'TX-C-24', amount: 100342, payStatus: 'PENDING' });
  SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-24', { updated_at: preUpdatedIso, paid_at: prePaidIso }, 'TEST');
  SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, 'DON-C-24', { updated_at: preUpdatedIso, paid_at: prePaidIso }, 'TEST');

  const origUpdate = SpreadsheetService.updateRecordById;
  SpreadsheetService.updateRecordById = function(tableName, id, updateObj, env) {
    if (tableName === CONFIG.SHEETS.TRANSACTIONS && updateObj.matched_payment_id === 'PAY-C-24') {
      return { success: false, error: 'Simulated tx fail' };
    }
    const patched = { ...updateObj };
    // Simulate Google Sheets converting ISO timestamps back into Date objects on rollback write
    if (patched.updated_at && typeof patched.updated_at === 'string') {
      patched.updated_at = new Date(patched.updated_at);
    }
    if (patched.paid_at && typeof patched.paid_at === 'string') {
      patched.paid_at = new Date(patched.paid_at);
    }
    return origUpdate(tableName, id, patched, env);
  };

  const res = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-24' }, 'TEST');
  SpreadsheetService.updateRecordById = origUpdate;

  assert(res.success === false && res.rolled_back === true && res.in_doubt === false &&
    res.error === 'RECONCILIATION_COMMIT_ROLLED_BACK',
    'Case 24: verifyFieldsMatch normalizes Date instances vs ISO strings during rollback verification (no false IN_DOUBT)');
}

// 25. Full Transactions read handles > 1000 rows cleanly without hitting getTransactions limit
{
  resetWorld(true);
  // Seed oldest target transaction FIRST, before 1049 newer dummy rows (getTransactions returns newest 1000)
  seedPair({ donId: 'DON-C-25', payId: 'PAY-C-25', txId: 'TX-C-OLD-1', amount: 100342 });
  const txSheet = mockEnv.ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
  const dummyRows = [];
  for (let i = 1; i <= 1049; i++) {
    dummyRows.push([
      `TX-BULK-${i}`, 'BRI', CREATED_ISO, CREATED_ISO, 'DEBIT', 5000, 'Biaya admin',
      EXPECTED_BRI_ALIAS, 'GMAIL_AUTO', 'UNVERIFIED', 'PROCESSED', `msg-b-${i}`, 'OPERATIONAL', ''
    ]);
  }
  txSheet.rows.push(...dummyRows);

  // Verify default paginated getTransactions returns newest 1000 and misses oldest TX-C-OLD-1
  const limited = SpreadsheetService.getTransactions({ limit: 1000 }, 'TEST');
  const evalRes = ReconciliationService.evaluatePendingTransactions('TEST', { destinationEvidenceProven: true });
  const targetEval = evalRes.results.find(r => r.transaction_id === 'TX-C-OLD-1');
  const commitRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-OLD-1' }, 'TEST');

  assert(limited.length === 1000 && !limited.some(t => t.transaction_id === 'TX-C-OLD-1'),
    'Case 25a: SpreadsheetService.getTransactions({ limit: 1000 }) caps at newest 1000 and misses oldest TX-C-OLD-1');
  assert(targetEval && targetEval.classification === 'MATCH_CANDIDATE',
    'Case 25b: evaluatePendingTransactions reads beyond 1000 rows and detects TX-C-OLD-1');
  assert(commitRes.success === true && commitRes.donation_status === 'PAID',
    'Case 25c: commitReconciliation commits TX-C-OLD-1 cleanly beyond 1000-row cap');
}

// 26. Mandiri mask alignment: MDR-1310***745 matches official MANDIRI account 1310012345745; mismatched digits rejected
{
  const { mockProps } = resetWorld(true);
  mockProps.BANK_TRANSFER_ACCOUNTS = JSON.stringify({
    BRI: { enabled: true, account_number: '998801007766502', account_holder: 'Unit Test Org' },
    MANDIRI: { enabled: true, account_number: '1310012345745', account_holder: 'Unit Test Org' }
  });
  const bankSheet = mockEnv.ss.getSheetByName(CONFIG.SHEETS.BANK_CONFIG);
  const bRows = bankSheet.getRange(2, 1, bankSheet.getLastRow() - 1, 7).getValues();
  for (let r = 0; r < bRows.length; r++) {
    if (String(bRows[r][0]).toUpperCase() === 'MANDIRI') {
      bankSheet.getRange(r + 2, 2).setValue(true);
      bankSheet.getRange(r + 2, 5).setValue('VERIFIED');
      bankSheet.getRange(r + 2, 6).setValue(2);
      bankSheet.getRange(r + 2, 7).setValue('2026-11-25T00:00:00.000Z');
    }
  }

  seedPair({
    donId: 'DON-C-26A', payId: 'PAY-C-26A', txId: 'TX-C-26A',
    amount: 112345, channel: 'MANDIRI', txBank: 'MANDIRI', txAlias: 'MDR-1310***745'
  });
  seedPair({
    donId: 'DON-C-26B', payId: 'PAY-C-26B', txId: 'TX-C-26B',
    amount: 113456, channel: 'MANDIRI', txBank: 'MANDIRI', txAlias: 'MDR-9999***000'
  });

  const okRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-26A' }, 'TEST');
  const badRes = ReconciliationService.commitReconciliation({ transaction_id: 'TX-C-26B' }, 'TEST');

  assert(okRes.success === true && okRes.payment_status === 'SUCCESS' && okRes.donation_status === 'PAID',
    'Case 26a: Mandiri parser alias MDR-1310***745 matches official MANDIRI-1310***745 and commits');
  assert(badRes.success === false && badRes.statusCode === 422 && badRes.error === 'DESTINATION_ACCOUNT_MISMATCH',
    'Case 26b: Wrong digits MDR-9999***000 still fail with 422 DESTINATION_ACCOUNT_MISMATCH');
}

// 27 & 28. updateTransactionStatus ScriptLock protection + non-deadlock verification
{
  const { state } = resetWorld(true);
  seedPair({ donId: 'DON-C-27', payId: 'PAY-C-27', txId: 'TX-C-27', amount: 100342 });

  state.lockTimeout = true;
  const lockedRes = SpreadsheetService.updateTransactionStatus('TX-C-27', 'NEEDS_REVIEW', 'TEST');
  const txAfterTimeout = SpreadsheetService.getTransactions({ limit: 10 }, 'TEST').find(t => t.transaction_id === 'TX-C-27');

  state.lockTimeout = false;
  const okStatusRes = SpreadsheetService.updateTransactionStatus('TX-C-27', 'NEEDS_REVIEW', 'TEST');
  const txAfterUpdate = SpreadsheetService.getTransactions({ limit: 10 }, 'TEST').find(t => t.transaction_id === 'TX-C-27');

  const codeGsSrc = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  const reconSrc = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'ReconciliationService.gs'), 'utf8');
  assert(lockedRes.success === false && lockedRes.statusCode === 429 && lockedRes.error === 'LOCK_TIMEOUT' &&
    txAfterTimeout.verification_status === 'UNVERIFIED',
    'Case 27: updateTransactionStatus respects ScriptLock and aborts cleanly with 429 LOCK_TIMEOUT without writing');
  assert(okStatusRes.success === true && txAfterUpdate.verification_status === 'NEEDS_REVIEW',
    'Case 27b: updateTransactionStatus updates row once ScriptLock is acquired');
  assert(!reconSrc.includes('updateTransactionStatus') && codeGsSrc.includes('SpreadsheetService.updateTransactionStatus'),
    'Case 28: Non-deadlock verified — ReconciliationService never calls updateTransactionStatus and only Code.gs invokes it outside locks');
}

// 29. Zero CREDIT rows + Midtrans orders completely unaffected
{
  resetWorld(true);
  const evalEmpty = ReconciliationService.evaluatePendingTransactions('TEST');
  seedPair({
    donId: 'DON-C-29', payId: 'PAY-C-29', txId: 'TX-C-29',
    amount: 100342, method_type: 'MIDTRANS', channel: 'MIDTRANS', txBank: 'BRI'
  });
  const evalWithMidtrans = ReconciliationService.evaluatePendingTransactions('TEST');
  const midRes = evalWithMidtrans.results.find(r => r.transaction_id === 'TX-C-29');

  assert(evalEmpty.success === true && evalEmpty.mutated === false && evalEmpty.results.length === 0,
    'Case 29a: Zero CREDIT transactions returns clean 200 with zero mutations');
  assert(midRes && midRes.classification === 'NO_MATCH' &&
    SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, 'PAY-C-29', 'TEST').method_type === 'MIDTRANS',
    'Case 29b: MIDTRANS payment records are untouched and ignored by manual bank reconciliation');
}

console.log('\n======================================================');
console.log(`🏁 RECONCILIATION COMMIT SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

if (failed > 0) process.exit(1);
