/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * test_milestone_2_1.js - Automated Test Suite for Milestone 2.1 & 2.1.1:
 * - Database Schema Expansion (5 New Tabs, 9 Tabs Total)
 * - T-1: Unique Code Retention Boundaries (48h PENDING/EXPIRED/CANCELLED, 30d PAID/PARTIAL/REFUNDED, fail-safe timestamps)
 * - T-3: AuditLogs Reliability (Retry, Critical Financial Fail-Safe, Bounded Fallback Buffer, Recovery Flush, Deduplication)
 * - T-4: Program Collected Total (Strict actual amount, PAID+PARTIAL, net refund, no target fallback, zero non-eligible statuses)
 * - Ketentuan 4: Doa Privacy & PII Moderation
 * - Multi-Tab CRUD Data Access Layer
 * ============================================================================
 */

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
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${testName} ${detail ? '-> ' + detail : ''}`);
    failed++;
  }
}

// In-Memory Spreadsheet Engine Mock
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
        if (!this.sheet.rows[rowIdx]) {
          this.sheet.rows[rowIdx] = [];
        }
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
    setNumberFormat(fmt) { this.sheet.formats.push(fmt); return this; }
    setFontWeight(fw) { return this; }
    setFontColor(fc) { return this; }
    setBackground(bg) { return this; }
    setHorizontalAlignment(ha) { return this; }
  }

  class MockSheet {
    constructor(name) {
      this.name = name;
      this.rows = [];
      this.formats = [];
      this.frozenRows = 0;
      this.columnWidths = {};
    }
    getLastRow() {
      return this.rows.length;
    }
    getRange(row, col, numRows = 1, numCols = 1) {
      if (typeof row === 'string') {
        const match = row.match(/^([A-Z]+)(\d+):([A-Z]+)(\d*)$/);
        if (match) {
          const startCol = match[1].charCodeAt(0) - 64;
          const startRow = parseInt(match[2], 10);
          const endCol = match[3].charCodeAt(0) - 64;
          const endRow = match[4] ? parseInt(match[4], 10) : Math.max(this.getLastRow(), startRow);
          return new MockRange(this, startRow, startCol, endRow - startRow + 1, endCol - startCol + 1);
        }
        return new MockRange(this, 1, 1, Math.max(this.getLastRow(), 1), 1);
      }
      return new MockRange(this, row, col, numRows, numCols);
    }
    appendRow(rowValues) {
      this.rows.push([...rowValues]);
      return this;
    }
    setFrozenRows(n) { this.frozenRows = n; }
    setColumnWidth(col, width) { this.columnWidths[col] = width; }
  }

  return {
    sheets,
    getSheetByName(name) {
      return sheets[name] || null;
    },
    insertSheet(name) {
      if (sheets[name]) throw new Error(`Sheet ${name} already exists`);
      sheets[name] = new MockSheet(name);
      return sheets[name];
    },
    getAllSheetNames() {
      return Object.keys(sheets);
    }
  };
}

// Setup VM Sandbox with In-Memory Persistent Properties Mock
const mockSS = createMockSpreadsheet();
const mockProperties = {
  APP_ENV: 'TEST',
  SPREADSHEET_ID_TEST: 'MOCK_TEST_SPREADSHEET_ID',
  MANAGEMENT_EMAILS: 'pengurus-test@example.com'
};

const sandbox = {
  console: console,
  Logger: { log: (...args) => {} },
  Date: Date,
  Math: Math,
  String: String,
  Number: Number,
  parseFloat: parseFloat,
  parseInt: parseInt,
  isNaN: isNaN,
  JSON: JSON,
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (key) => mockProperties[key] || null,
      setProperty: (key, val) => { mockProperties[key] = String(val); },
      deleteProperty: (key) => { delete mockProperties[key]; }
    })
  },
  SpreadsheetApp: {
    openById: (id) => mockSS,
    getActiveSpreadsheet: () => mockSS
  },
  LockService: {
    getScriptLock: () => mockLock,
    getDocumentLock: () => mockLock,
    getUserLock: () => mockLock
  }
};

let mockLockAcquired = false;
let mockLockCanAcquire = true;
let mockLockAcquireAttempts = 0;

const mockLock = {
  tryLock: (timeoutMs) => {
    mockLockAcquireAttempts++;
    if (!mockLockCanAcquire) return false;
    mockLockAcquired = true;
    return true;
  },
  waitLock: (timeoutMs) => {
    mockLockAcquireAttempts++;
    if (!mockLockCanAcquire) throw new Error('Lock acquisition timeout');
    mockLockAcquired = true;
  },
  releaseLock: () => {
    mockLockAcquired = false;
  },
  hasLock: () => mockLockAcquired
};

vm.createContext(sandbox);

function loadGs(filename) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', filename), 'utf8');
  vm.runInContext(code, sandbox);
}

loadGs('Config.gs');
loadGs('SpreadsheetService.gs');

const CONFIG = sandbox.CONFIG;
const SpreadsheetService = sandbox.SpreadsheetService;

console.log('\n======================================================');
console.log('🧪 MILESTONE 2.1 SUITE 1: SCHEMA & ENUM DEFINITIONS');
console.log('======================================================');

// 1. Check all 9 tab names in CONFIG.SHEETS
assert(CONFIG.SHEETS.TRANSACTIONS === 'Transactions', 'Tab 1: Transactions defined');
assert(CONFIG.SHEETS.BANK_CONFIG === 'Bank Configuration', 'Tab 2: Bank Configuration defined');
assert(CONFIG.SHEETS.DAILY_SUMMARY === 'Daily Summary', 'Tab 3: Daily Summary defined');
assert(CONFIG.SHEETS.PROCESSING_LOGS === 'Processing Logs', 'Tab 4: Processing Logs defined');
assert(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS === 'ScholarshipPrograms', 'Tab 5: ScholarshipPrograms defined');
assert(CONFIG.SHEETS.DONORS === 'Donors', 'Tab 6: Donors defined');
assert(CONFIG.SHEETS.DONATIONS === 'Donations', 'Tab 7: Donations defined');
assert(CONFIG.SHEETS.PAYMENTS === 'Payments', 'Tab 8: Payments defined');
assert(CONFIG.SHEETS.AUDIT_LOGS === 'AuditLogs', 'Tab 9: AuditLogs defined');

// 2. Check Enums
assert(CONFIG.DONATION_STATUS.PENDING === 'PENDING', 'DONATION_STATUS.PENDING exists');
assert(CONFIG.DONATION_STATUS.PAID === 'PAID', 'DONATION_STATUS.PAID exists');
assert(CONFIG.DONATION_STATUS.PARTIAL === 'PARTIAL', 'DONATION_STATUS.PARTIAL exists');
assert(CONFIG.DONATION_STATUS.REFUNDED === 'REFUNDED', 'DONATION_STATUS.REFUNDED exists');
assert(CONFIG.PAYMENT_STATUS.INITIATED === 'INITIATED', 'PAYMENT_STATUS.INITIATED exists');
assert(CONFIG.PAYMENT_STATUS.SUCCESS === 'SUCCESS', 'PAYMENT_STATUS.SUCCESS exists');
assert(CONFIG.UNIQUE_CODE.RETENTION_DAYS === 30, 'UNIQUE_CODE.RETENTION_DAYS configured to 30 days');
assert(CONFIG.MESSAGE_MODERATION_STATUS.APPROVED === 'APPROVED', 'MESSAGE_MODERATION_STATUS.APPROVED exists');

// 3. Check 4 Existing Columns are 100% Intact (+ matched_payment_id appended at col 14)
const txCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.TRANSACTIONS);
assert(txCols.length === 14, 'Transactions columns count is 14 (12 legacy + transaction_category + matched_payment_id)');
assert(txCols[0] === 'transaction_id' && txCols[11] === 'source_message_id', 'Transactions columns structure preserved');
assert(txCols[12] === 'transaction_category', 'Transactions has appended transaction_category column');
assert(txCols[13] === 'matched_payment_id', 'Transactions has appended matched_payment_id column');

const bankCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.BANK_CONFIG);
assert(bankCols.length === 7, 'Bank Configuration columns count is exactly 7');

const sumCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.DAILY_SUMMARY);
assert(sumCols.length === 5, 'Daily Summary columns count is exactly 5');

const logCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.PROCESSING_LOGS);
assert(logCols.length === 10, 'Processing Logs columns count is exactly 10');

// 4. Check 5 New Columns
const progCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS);
assert(progCols.length === 13, 'ScholarshipPrograms columns count is 13');
assert(progCols.includes('collected_amount') && progCols.includes('target_amount'), 'ScholarshipPrograms has target and collected amount');

const donorCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.DONORS);
assert(donorCols.length === 13, 'Donors columns count is 13');
assert(donorCols.includes('is_alumni') && donorCols.includes('claim_status'), 'Donors has alumni and claim status');

const donCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.DONATIONS);
assert(donCols.length === 19, 'Donations columns count is 19');
assert(donCols.includes('actual_received_amount') && donCols.includes('refunded_amount'), 'Donations has actual_received_amount & refunded_amount (Ketentuan 2)');
assert(donCols.includes('idempotency_key'), 'Donations has idempotency_key (Ketentuan 3)');
assert(donCols.includes('is_message_public') && donCols.includes('message_moderation_status'), 'Donations has message_doa privacy controls (Ketentuan 4)');
assert(donCols.includes('paid_at') && donCols.includes('refunded_at'), 'Donations has explicit paid_at and refunded_at columns (Milestone 2.1.2)');

const payCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.PAYMENTS);
assert(payCols.length === 20, 'Payments columns count is 20 (including refunded_at)');
assert(payCols.includes('paid_amount') && payCols.includes('refunded_amount'), 'Payments has paid_amount & refunded_amount');
assert(payCols.includes('paid_at') && payCols.includes('refunded_at'), 'Payments has explicit paid_at and refunded_at columns (Milestone 2.1.4)');

const auditCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.AUDIT_LOGS);
assert(auditCols.length === 10, 'AuditLogs columns count is 10');
assert(auditCols.includes('log_id') && auditCols.includes('actor_user_id') && auditCols.includes('status'), 'AuditLogs has actor, status, and log_id');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.1 SUITE 2: EXTENDED DATABASE INITIALIZATION');
console.log('======================================================');

// Initialize database with setupExtendedDatabase()
const initRes = SpreadsheetService.setupExtendedDatabase('TEST');
assert(initRes.success === true, 'setupExtendedDatabase returns success');

const sheetNames = mockSS.getAllSheetNames();
assert(sheetNames.length === 11, 'All 11 tabs created in Google Sheets (including Users and UserRoles)', `Got: ${sheetNames.length}`);
assert(sheetNames.includes('Transactions'), 'Tab Transactions exists');
assert(sheetNames.includes('Bank Configuration'), 'Tab Bank Configuration exists');
assert(sheetNames.includes('Daily Summary'), 'Tab Daily Summary exists');
assert(sheetNames.includes('Processing Logs'), 'Tab Processing Logs exists');
assert(sheetNames.includes('ScholarshipPrograms'), 'Tab ScholarshipPrograms exists');
assert(sheetNames.includes('Donors'), 'Tab Donors exists');
assert(sheetNames.includes('Donations'), 'Tab Donations exists');
assert(sheetNames.includes('Payments'), 'Tab Payments exists');
assert(sheetNames.includes('AuditLogs'), 'Tab AuditLogs exists');
assert(sheetNames.includes('Users'), 'Tab Users exists');
assert(sheetNames.includes('UserRoles'), 'Tab UserRoles exists');

// Verify Initial Seeding of ScholarshipPrograms
const progSheet = mockSS.getSheetByName(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS);
assert(progSheet.getLastRow() === 4, 'ScholarshipPrograms seeded with 3 initial programs (4 rows incl header)');
const seededP1 = SpreadsheetService.findRecordById(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS, 'PRG-001', 'TEST');
assert(seededP1 && seededP1.code === 'BEASISWA-UKT-2026', 'Program PRG-001 seeded correctly');

// Test Idempotency: Running setupExtendedDatabase again should not alter or duplicate
const reInitRes = SpreadsheetService.setupExtendedDatabase('TEST');
assert(reInitRes.success === true, 'Re-running setupExtendedDatabase is idempotent and succeeds');
assert(mockSS.getAllSheetNames().length === 11, 'Tab count remains exactly 11 after idempotent re-run');
assert(progSheet.getLastRow() === 4, 'ScholarshipPrograms rows count not duplicated on re-run');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.1.1 SUITE 3: T-1 UNIQUE CODE RETENTION & BOUNDARIES');
console.log('======================================================');

const baseTestTime = 1770000000000; // Fixed timestamp for deterministic boundary testing
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

// 1. PENDING: 47h ago (Right before 48h) -> LOCKED
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-PEND-47',
  target_amount: 100000,
  unique_code: 101,
  status: 'PENDING',
  created_at: new Date(baseTestTime - 47 * HOUR_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 101, 30, 'TEST', baseTestTime) === true,
  'T-1.1: PENDING at 47h (< 48h) is locked');

// 2. PENDING: Exactly 48h ago -> ELIGIBLE
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-PEND-48',
  target_amount: 100000,
  unique_code: 102,
  status: 'PENDING',
  created_at: new Date(baseTestTime - 48 * HOUR_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 102, 30, 'TEST', baseTestTime) === false,
  'T-1.2: PENDING at exactly 48h is eligible for reuse');

// 3. PENDING: 49h ago (Right after 48h) -> ELIGIBLE
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-PEND-49',
  target_amount: 100000,
  unique_code: 103,
  status: 'PENDING',
  created_at: new Date(baseTestTime - 49 * HOUR_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 103, 30, 'TEST', baseTestTime) === false,
  'T-1.3: PENDING at 49h (> 48h) is eligible for reuse');

// 4. CANCELLED: 2h ago -> LOCKED (T-1 requirement: DO NOT free CANCELLED immediately!)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-CANC-2',
  target_amount: 100000,
  unique_code: 104,
  status: 'CANCELLED',
  created_at: new Date(baseTestTime - 2 * HOUR_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 104, 30, 'TEST', baseTestTime) === true,
  'T-1.4: CANCELLED at 2h (< 48h) is strictly locked against late transfers');

// 5. CANCELLED: 49h ago -> ELIGIBLE
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-CANC-49',
  target_amount: 100000,
  unique_code: 105,
  status: 'CANCELLED',
  created_at: new Date(baseTestTime - 49 * HOUR_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 105, 30, 'TEST', baseTestTime) === false,
  'T-1.5: CANCELLED after 49h (> 48h) is safely eligible for reuse');

// 6. EXPIRED: 47h ago -> LOCKED
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-EXP-47',
  target_amount: 100000,
  unique_code: 106,
  status: 'EXPIRED',
  created_at: new Date(baseTestTime - 47 * HOUR_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 106, 30, 'TEST', baseTestTime) === true,
  'T-1.6: EXPIRED at 47h (< 48h) is locked');

// 7. EXPIRED: 49h ago -> ELIGIBLE
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-EXP-49',
  target_amount: 100000,
  unique_code: 107,
  status: 'EXPIRED',
  created_at: new Date(baseTestTime - 49 * HOUR_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 107, 30, 'TEST', baseTestTime) === false,
  'T-1.7: EXPIRED at 49h (> 48h) is eligible');

// 8. PAID: 29 days ago based strictly on paid_at -> LOCKED (30 days retention window)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-PAID-29D',
  target_amount: 100000,
  unique_code: 108,
  status: 'PAID',
  created_at: new Date(baseTestTime - 30 * DAY_MS).toISOString(),
  paid_at: new Date(baseTestTime - 29 * DAY_MS).toISOString(),
  updated_at: new Date(baseTestTime - 29 * DAY_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 108, 30, 'TEST', baseTestTime) === true,
  'T-1.8: PAID at 29 days based on paid_at (< 30 days) is locked in historical retention');

// 9. PAID: 31 days ago based strictly on paid_at -> ELIGIBLE
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-PAID-31D',
  target_amount: 100000,
  unique_code: 109,
  status: 'PAID',
  created_at: new Date(baseTestTime - 32 * DAY_MS).toISOString(),
  paid_at: new Date(baseTestTime - 31 * DAY_MS).toISOString(),
  updated_at: new Date(baseTestTime - 31 * DAY_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 109, 30, 'TEST', baseTestTime) === false,
  'T-1.9: PAID at 31 days based on paid_at (> 30 days) is eligible for safe reuse');

// 9b. PROOF: Modifying updated_at does NOT affect PAID retention period (Milestone 2.1.2)
// Case A: paid_at is 31 days ago (> 30 days), but updated_at was modified 1 hour ago -> MUST BE ELIGIBLE (false)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-PAID-UPD-RECENT',
  target_amount: 100000,
  unique_code: 119,
  status: 'PAID',
  created_at: new Date(baseTestTime - 35 * DAY_MS).toISOString(),
  paid_at: new Date(baseTestTime - 31 * DAY_MS).toISOString(), // 31 days ago: expired retention
  updated_at: new Date(baseTestTime - 1 * HOUR_MS).toISOString() // Edited 1 hour ago!
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 119, 30, 'TEST', baseTestTime) === false,
  'T-1.9b: Recent updated_at does NOT extend or reset PAID retention when paid_at > 30 days');

// Case B: paid_at is 10 days ago (< 30 days), even if updated_at is 40 days ago -> MUST BE LOCKED (true)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-PAID-UPD-OLD',
  target_amount: 100000,
  unique_code: 120,
  status: 'PAID',
  created_at: new Date(baseTestTime - 45 * DAY_MS).toISOString(),
  paid_at: new Date(baseTestTime - 10 * DAY_MS).toISOString(), // 10 days ago: locked!
  updated_at: new Date(baseTestTime - 40 * DAY_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 120, 30, 'TEST', baseTestTime) === true,
  'T-1.9c: Older updated_at does NOT prematurely free PAID retention when paid_at < 30 days');

// 10. PARTIAL: 15 days ago based on paid_at -> LOCKED (30 days retention window)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-PART-15D',
  target_amount: 100000,
  unique_code: 110,
  status: 'PARTIAL',
  created_at: new Date(baseTestTime - 16 * DAY_MS).toISOString(),
  paid_at: new Date(baseTestTime - 15 * DAY_MS).toISOString(),
  updated_at: new Date(baseTestTime - 15 * DAY_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 110, 30, 'TEST', baseTestTime) === true,
  'T-1.10: PARTIAL at 15 days based on paid_at is locked in historical retention');

// 11. PARTIAL: 31 days ago based on paid_at -> ELIGIBLE
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-PART-31D',
  target_amount: 100000,
  unique_code: 111,
  status: 'PARTIAL',
  created_at: new Date(baseTestTime - 32 * DAY_MS).toISOString(),
  paid_at: new Date(baseTestTime - 31 * DAY_MS).toISOString(),
  updated_at: new Date(baseTestTime - 31 * DAY_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 111, 30, 'TEST', baseTestTime) === false,
  'T-1.11: PARTIAL at 31 days based on paid_at (> 30 days) is eligible');

// 12. REFUNDED with explicit refunded_at: 10 days ago -> LOCKED (30 days retention window)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-REF-10D',
  target_amount: 100000,
  unique_code: 112,
  status: 'REFUNDED',
  created_at: new Date(baseTestTime - 15 * DAY_MS).toISOString(),
  paid_at: new Date(baseTestTime - 14 * DAY_MS).toISOString(),
  refunded_at: new Date(baseTestTime - 10 * DAY_MS).toISOString(),
  updated_at: new Date(baseTestTime - 10 * DAY_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 112, 30, 'TEST', baseTestTime) === true,
  'T-1.12: REFUNDED at 10 days based on explicit refunded_at is locked in historical retention');

// 13. REFUNDED with explicit refunded_at: 31 days ago -> ELIGIBLE
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-REF-31D',
  target_amount: 100000,
  unique_code: 113,
  status: 'REFUNDED',
  created_at: new Date(baseTestTime - 35 * DAY_MS).toISOString(),
  paid_at: new Date(baseTestTime - 34 * DAY_MS).toISOString(),
  refunded_at: new Date(baseTestTime - 31 * DAY_MS).toISOString(),
  updated_at: new Date(baseTestTime - 31 * DAY_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 113, 30, 'TEST', baseTestTime) === false,
  'T-1.13: REFUNDED at 31 days based on explicit refunded_at is eligible');

// 13b. REFUNDED without refunded_at -> MUST FAIL-SAFE TO LOCKED (Milestone 2.1.4 A.5 & A.6)
// Dilarang menganggap paid_at atau created_at sebagai waktu refund aktual.
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-REF-NO-REFDATE-1',
  target_amount: 100000,
  unique_code: 121,
  status: 'REFUNDED',
  created_at: new Date(baseTestTime - 35 * DAY_MS).toISOString(),
  paid_at: new Date(baseTestTime - 31 * DAY_MS).toISOString(), // > 30 days ago, but NOT refund date!
  refunded_at: '', // Not available
  updated_at: new Date(baseTestTime - 5 * DAY_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 121, 30, 'TEST', baseTestTime) === true,
  'T-1.13b: REFUNDED without refunded_at does NOT treat paid_at as refund date; fail-safes to locked');

// 13c. REFUNDED with invalid refunded_at -> MUST FAIL-SAFE TO LOCKED
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-REF-INVALID-REFDATE',
  target_amount: 100000,
  unique_code: 122,
  status: 'REFUNDED',
  created_at: new Date(baseTestTime - 35 * DAY_MS).toISOString(),
  paid_at: new Date(baseTestTime - 34 * DAY_MS).toISOString(),
  refunded_at: 'NOT_A_VALID_DATE',
  updated_at: new Date(baseTestTime - 5 * DAY_MS).toISOString()
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 122, 30, 'TEST', baseTestTime) === true,
  'T-1.13c: REFUNDED with invalid refunded_at fail-safes to locked (true)');

// 14. Invalid timestamp -> FAIL-SAFE LOCKED
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-INVALID-TS',
  target_amount: 100000,
  unique_code: 114,
  status: 'PENDING',
  created_at: 'NOT_A_VALID_DATE_STRING'
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 114, 30, 'TEST', baseTestTime) === true,
  'T-1.14: Invalid timestamp triggers fail-safe lock');

// 15. Missing timestamp -> FAIL-SAFE LOCKED
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RET-MISSING-TS',
  target_amount: 100000,
  unique_code: 115,
  status: 'CANCELLED',
  created_at: ''
}, 'TEST');
assert(SpreadsheetService.isUniqueCodeInRetentionWindow(100000, 115, 30, 'TEST', baseTestTime) === true,
  'T-1.15: Missing timestamp triggers fail-safe lock');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.1.1 SUITE 4: T-4 STRICT PROGRAM COLLECTED TOTAL');
console.log('======================================================');

// T-4 Case 1: Isolated PAID with actual amount
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-T4-PAID-ALONE',
  program_id: 'PRG-T4-PAID',
  target_amount: 500000,
  actual_received_amount: 500000,
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');
assert(SpreadsheetService.getProgramCollectedTotal('PRG-T4-PAID', 'TEST') === 500000,
  'T-4.Case1: Isolated PAID donation with actual amount returns exact 500.000');

// T-4 Case 2: Isolated PARTIAL with actual amount
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-T4-PART-ALONE',
  program_id: 'PRG-T4-PARTIAL',
  target_amount: 1000000,
  actual_received_amount: 350000,
  refunded_amount: 0,
  status: 'PARTIAL'
}, 'TEST');
assert(SpreadsheetService.getProgramCollectedTotal('PRG-T4-PARTIAL', 'TEST') === 350000,
  'T-4.Case2: Isolated PARTIAL donation returns actual received amount (350.000)');

// T-4 Case 3: Isolated PAID with partial refund
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-T4-PART-REF-ALONE',
  program_id: 'PRG-T4-PART-REF',
  target_amount: 400000,
  actual_received_amount: 400000,
  refunded_amount: 150000,
  status: 'PAID'
}, 'TEST');
assert(SpreadsheetService.getProgramCollectedTotal('PRG-T4-PART-REF', 'TEST') === 250000,
  'T-4.Case3: Isolated partial refund deducts refunded amount (400k - 150k = 250.000)');

// T-4 Case 4: Isolated PAID with full refund
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-T4-FULL-REF-ALONE',
  program_id: 'PRG-T4-FULL-REF',
  target_amount: 200000,
  actual_received_amount: 200000,
  refunded_amount: 200000,
  status: 'PAID'
}, 'TEST');
assert(SpreadsheetService.getProgramCollectedTotal('PRG-T4-FULL-REF', 'TEST') === 0,
  'T-4.Case4: Isolated full refund yields net 0');

// T-4 Case 5a: Actual amount empty -> MUST NOT fallback to target_amount
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-T4-EMPTY-ACT-ALONE',
  program_id: 'PRG-T4-EMPTY-ACT',
  target_amount: 800000,
  actual_received_amount: '',
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');
assert(SpreadsheetService.getProgramCollectedTotal('PRG-T4-EMPTY-ACT', 'TEST') === 0,
  'T-4.Case5a: Empty actual_received_amount yields 0 (strictly NO fallback to 800k target)');

// T-4 Case 5b: Actual amount zero -> MUST NOT fallback to target_amount
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-T4-ZERO-ACT-ALONE',
  program_id: 'PRG-T4-ZERO-ACT',
  target_amount: 800000,
  actual_received_amount: 0,
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');
assert(SpreadsheetService.getProgramCollectedTotal('PRG-T4-ZERO-ACT', 'TEST') === 0,
  'T-4.Case5b: Zero actual_received_amount yields 0 (strictly NO fallback to 800k target)');

// T-4 Case 6: Non-eligible statuses each produce 0
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-T4-PEND-ALONE',
  program_id: 'PRG-T4-PEND',
  target_amount: 500000,
  actual_received_amount: 500000,
  status: 'PENDING'
}, 'TEST');
assert(SpreadsheetService.getProgramCollectedTotal('PRG-T4-PEND', 'TEST') === 0,
  'T-4.Case6a: PENDING status yields 0');

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-T4-EXP-ALONE',
  program_id: 'PRG-T4-EXP',
  target_amount: 500000,
  actual_received_amount: 500000,
  status: 'EXPIRED'
}, 'TEST');
assert(SpreadsheetService.getProgramCollectedTotal('PRG-T4-EXP', 'TEST') === 0,
  'T-4.Case6b: EXPIRED status yields 0');

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-T4-CANC-ALONE',
  program_id: 'PRG-T4-CANC',
  target_amount: 500000,
  actual_received_amount: 500000,
  status: 'CANCELLED'
}, 'TEST');
assert(SpreadsheetService.getProgramCollectedTotal('PRG-T4-CANC', 'TEST') === 0,
  'T-4.Case6c: CANCELLED status yields 0');

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-T4-REF-ALONE',
  program_id: 'PRG-T4-REF',
  target_amount: 500000,
  actual_received_amount: 500000,
  refunded_amount: 500000,
  status: 'REFUNDED'
}, 'TEST');
assert(SpreadsheetService.getProgramCollectedTotal('PRG-T4-REF', 'TEST') === 0,
  'T-4.Case6d: REFUNDED status yields 0');

// T-4 Case 7: Combined multi-record program calculation
const TEST_PROG_ID = 'PRG-COLLECT-AUDIT-TEST';
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-COL-001',
  program_id: TEST_PROG_ID,
  target_amount: 500000,
  actual_received_amount: 500000,
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-COL-002',
  program_id: TEST_PROG_ID,
  target_amount: 1000000,
  actual_received_amount: 300000,
  refunded_amount: 0,
  status: 'PARTIAL'
}, 'TEST');

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-COL-003',
  program_id: TEST_PROG_ID,
  target_amount: 400000,
  actual_received_amount: 400000,
  refunded_amount: 100000,
  status: 'PAID'
}, 'TEST');

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-COL-004',
  program_id: TEST_PROG_ID,
  target_amount: 200000,
  actual_received_amount: 200000,
  refunded_amount: 200000,
  status: 'PAID'
}, 'TEST');

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-COL-005',
  program_id: TEST_PROG_ID,
  target_amount: 800000,
  actual_received_amount: '',
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-COL-PEND',
  program_id: TEST_PROG_ID,
  target_amount: 999000,
  actual_received_amount: 999000,
  status: 'PENDING'
}, 'TEST');

const calcTotal = SpreadsheetService.getProgramCollectedTotal(TEST_PROG_ID, 'TEST');
assert(calcTotal === 1100000, 'T-4.Case7: Combined multi-record equals exact sum of PAID + PARTIAL net of refunds (1.100.000)', `Got: ${calcTotal}`);

// T-4 Case 8: Double-Counting Prevention Test
// Transaction appears in Donations, Payments, and Bank Transactions.
// Total MUST only be counted ONCE from Donations!
const DC_PROG_ID = 'PRG-T4-DOUBLE-COUNT';

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-DC-101',
  program_id: DC_PROG_ID,
  target_amount: 750000,
  actual_received_amount: 750000,
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');

SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, {
  id: 'PAY-DC-101',
  donation_id: 'DON-DC-101',
  amount: 750000,
  paid_amount: 750000,
  status: 'SUCCESS'
}, 'TEST');

SpreadsheetService.appendRecord(CONFIG.SHEETS.TRANSACTIONS, {
  transaction_id: 'TX-DC-101',
  bank: 'BCA',
  amount: 750000,
  verification_status: 'VERIFIED',
  matched_payment_id: 'PAY-DC-101'
}, 'TEST');

const dcTotal = SpreadsheetService.getProgramCollectedTotal(DC_PROG_ID, 'TEST');
assert(dcTotal === 750000, 'T-4.Case8: SSOT isolation verified: getProgramCollectedTotal exclusively aggregates Donations tab and ignores external records in Payments and Transactions (Rp 750.000, NOT Rp 1.500.000 or Rp 2.250.000)', `Got: ${dcTotal}`);


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.1.1 SUITE 5: T-3 AUDITLOGS RELIABILITY');
console.log('======================================================');

const auditSheet = mockSS.getSheetByName(CONFIG.SHEETS.AUDIT_LOGS);
const realAppend = auditSheet.appendRow.bind(auditSheet);

// 1. Audit succeeds on first attempt
const audit1 = SpreadsheetService.logAudit({
  action: 'CREATE_PROGRAM',
  actor_user_id: 'ADMIN-01',
  entity_type: 'scholarship_programs',
  entity_id: 'PRG-NEW'
}, {}, 'TEST');
assert(audit1.success === true && audit1.attempts === 1 && audit1.retried === false,
  'T-3.1: Audit succeeds on first attempt');

// 2. Audit succeeds after 1 retry
let appendCalls = 0;
auditSheet.appendRow = function(row) {
  appendCalls++;
  if (appendCalls === 1) {
    throw new Error('Simulated transient lock failure on attempt 1');
  }
  return realAppend(row);
};

const audit2 = SpreadsheetService.logAudit({
  action: 'CREATE_PROGRAM',
  actor_user_id: 'ADMIN-01',
  entity_type: 'scholarship_programs',
  entity_id: 'PRG-NEW-2'
}, { maxRetries: 1 }, 'TEST');
assert(audit2.success === true && audit2.attempts === 2 && audit2.retried === true,
  'T-3.2: Audit succeeds after retry on transient failure');

// Restore appendRow
auditSheet.appendRow = realAppend;

// 3. Critical financial audit fails after all retries -> MUST FAIL SAFELY / THROW
auditSheet.appendRow = function() {
  throw new Error('Simulated fatal spreadsheet storage failure');
};

let threwCriticalError = false;
try {
  SpreadsheetService.logAudit({
    action: CONFIG.AUDIT_ACTIONS.UPDATE_PAYMENT_STATUS, // Critical financial action
    actor_user_id: 'TREASURER-01',
    entity_type: 'payments',
    entity_id: 'PAY-CRIT-FAIL'
  }, { maxRetries: 1, throwOnError: true }, 'TEST');
} catch (e) {
  threwCriticalError = e.message.includes('CRITICAL_AUDIT_FAILED');
}
assert(threwCriticalError === true, 'T-3.3a: Critical financial audit failure throws CRITICAL_AUDIT_FAILED (fail-safe)');

// With throwOnError: false
const critNoThrow = SpreadsheetService.logAudit({
  action: CONFIG.AUDIT_ACTIONS.VERIFY_TRANSACTION,
  actor_user_id: 'TREASURER-01',
  entity_type: 'payments',
  entity_id: 'PAY-CRIT-FAIL-2'
}, { maxRetries: 1, throwOnError: false }, 'TEST');
assert(critNoThrow.success === false && critNoThrow.isCritical === true && critNoThrow.abort === true,
  'T-3.3b: Critical financial audit failure returns abort: true when throwOnError is false');

// 4. Non-critical audit failure (CREATE_DONATION) -> Persistent Fallback Buffer in ScriptProperties
const nonCritRes = SpreadsheetService.logAudit({
  log_id: 'LOG-BUFFER-TEST-001',
  action: CONFIG.AUDIT_ACTIONS.CREATE_DONATION,
  actor_user_id: 'GUEST-DONOR',
  entity_type: 'donations',
  entity_id: 'DON-BUFFER-001'
}, { maxRetries: 1 }, 'TEST');

assert(nonCritRes.success === false, 'T-3.4a: Non-critical audit failure returns success: false');
assert(nonCritRes.non_blocking === true && nonCritRes.buffered === true,
  'T-3.4b: Non-critical audit marked non_blocking and saved to persistent buffer');

// Verify buffer content in mock PropertiesService
const rawBuffer = mockProperties.PENDING_AUDIT_BUFFER;
assert(rawBuffer && rawBuffer.includes('LOG-BUFFER-TEST-001'),
  'T-3.5: Failed non-critical audit is stored in ScriptProperties PENDING_AUDIT_BUFFER');

// Restore appendRow to working state for recovery test
auditSheet.appendRow = realAppend;

// 5. Recovery / Flush mechanism
const flushRes1 = SpreadsheetService.flushPendingAudits('TEST');
assert(flushRes1.success === true && flushRes1.flushed >= 1,
  'T-3.6: flushPendingAudits recovers buffered audits and writes them to AuditLogs');

// Verify written record in AuditLogs
const recoveredRecord = SpreadsheetService.findRecordById(CONFIG.SHEETS.AUDIT_LOGS, 'LOG-BUFFER-TEST-001', 'TEST');
assert(recoveredRecord && recoveredRecord.status === 'RECOVERED',
  'T-3.7: Recovered audit record has status RECOVERED');

// 6. Anti-duplication on subsequent flush runs
// Put the same record into buffer again to test duplicate prevention
mockProperties.PENDING_AUDIT_BUFFER = JSON.stringify([{
  log_id: 'LOG-BUFFER-TEST-001',
  action: CONFIG.AUDIT_ACTIONS.CREATE_DONATION,
  status: 'BUFFERED_PENDING'
}]);

const flushRes2 = SpreadsheetService.flushPendingAudits('TEST');
assert(flushRes2.flushed === 0 && flushRes2.skipped_duplicates === 1,
  'T-3.8: Re-flushing skips existing log_id without duplicating records in AuditLogs');

// 7. Bounded Buffer Full Handling (Milestone 2.1.2)
// Refuses to drop oldest record and returns buffer_full: true when capacity (15 entries) is reached.
const fullBuffer = [];
for (let b = 0; b < 15; b++) {
  fullBuffer.push({
    log_id: `LOG-BUF-PRE-${b < 10 ? '0' + b : b}`,
    action: CONFIG.AUDIT_ACTIONS.CREATE_DONATION,
    entity_type: 'donations',
    entity_id: `DON-PRE-${b}`,
    status: 'BUFFERED_PENDING'
  });
}
mockProperties.PENDING_AUDIT_BUFFER = JSON.stringify(fullBuffer);

// Make appendRow fail
auditSheet.appendRow = function() {
  throw new Error('Simulated persistent outage');
};

const overflowRes = SpreadsheetService.logAudit({
  log_id: 'LOG-OVERFLOW-CANDIDATE',
  action: CONFIG.AUDIT_ACTIONS.CREATE_DONATION,
  actor_user_id: 'GUEST-DONOR',
  entity_type: 'donations',
  entity_id: 'DON-OVERFLOW-999'
}, { maxRetries: 1 }, 'TEST');

assert(overflowRes.success === false, 'T-3.9a: Overflow logAudit returns success: false');
assert(overflowRes.buffer_full === true && overflowRes.buffered === false,
  'T-3.9b: Overflow logAudit sets buffer_full: true and does NOT claim buffered: true');
assert(overflowRes.error === 'BUFFER_CAPACITY_EXCEEDED',
  'T-3.9c: Overflow error code is BUFFER_CAPACITY_EXCEEDED');

// Verify existing buffer records were preserved and NOT dropped
const preservedBuffer = JSON.parse(mockProperties.PENDING_AUDIT_BUFFER);
assert(preservedBuffer.length === 15, 'T-3.9d: Buffer count remains exactly 15 (no unbounded growth)');
assert(preservedBuffer[0].log_id === 'LOG-BUF-PRE-00',
  'T-3.9e: Oldest record (LOG-BUF-PRE-00) is preserved and NOT dropped silently');

// Restore appendRow and clear mock buffer
auditSheet.appendRow = realAppend;
mockProperties.PENDING_AUDIT_BUFFER = '';

// 8. Concurrency Protection & Non-destructive Flush (Milestone 2.1.4 B)
// A. flushPendingAudits releases lock in finally block
mockLockAcquireAttempts = 0;
mockLockCanAcquire = true;
mockProperties.PENDING_AUDIT_BUFFER = JSON.stringify([{
  log_id: 'LOG-LOCK-TEST-001',
  action: CONFIG.AUDIT_ACTIONS.CREATE_PROGRAM,
  entity_type: 'scholarship_programs',
  entity_id: 'PRG-LOCK-01',
  status: 'BUFFERED_PENDING'
}]);

const flushLockRes1 = SpreadsheetService.flushPendingAudits('TEST');
assert(flushLockRes1.success === true && flushLockRes1.flushed === 1,
  'T-3.10a: flushPendingAudits flushes record under LockService protection');
assert(mockLockAcquireAttempts >= 1,
  'T-3.10b: flushPendingAudits invoked LockService.tryLock');
assert(mockLock.hasLock() === false,
  'T-3.10c: Lock is guaranteed released via finally block after successful flush');

// B. Lock acquisition failure strictly preserves buffer (no silent deletion)
mockLockCanAcquire = false; // Simulate lock held by another process
mockProperties.PENDING_AUDIT_BUFFER = JSON.stringify([
  { log_id: 'LOG-HELD-001', action: CONFIG.AUDIT_ACTIONS.CREATE_DONATION, status: 'BUFFERED_PENDING' },
  { log_id: 'LOG-HELD-002', action: CONFIG.AUDIT_ACTIONS.CREATE_DONATION, status: 'BUFFERED_PENDING' }
]);

const flushLockTimeoutRes = SpreadsheetService.flushPendingAudits('TEST');
assert(flushLockTimeoutRes.success === false && flushLockTimeoutRes.locked === false,
  'T-3.11a: flushPendingAudits returns failure when LockService acquisition times out');
assert(flushLockTimeoutRes.error === 'LOCK_ACQUISITION_TIMEOUT',
  'T-3.11b: Returns LOCK_ACQUISITION_TIMEOUT error code');

const preservedOnLockTimeout = JSON.parse(mockProperties.PENDING_AUDIT_BUFFER);
assert(preservedOnLockTimeout.length === 2 && preservedOnLockTimeout[0].log_id === 'LOG-HELD-001',
  'T-3.11c: Buffer is strictly PRESERVED without deletion when lock cannot be acquired');

// Reset mockLock
mockLockCanAcquire = true;

// C. Partial write failure in flush retains failing items in buffer (no silent deletion)
mockProperties.PENDING_AUDIT_BUFFER = JSON.stringify([
  { log_id: 'LOG-PART-OK', action: CONFIG.AUDIT_ACTIONS.CREATE_DONATION, status: 'BUFFERED_PENDING' },
  { log_id: 'LOG-PART-FAIL', action: CONFIG.AUDIT_ACTIONS.CREATE_DONATION, status: 'BUFFERED_PENDING' }
]);

auditSheet.appendRow = function(row) {
  // If row contains LOG-PART-FAIL, simulate failure
  if (row[0] === 'LOG-PART-FAIL') {
    throw new Error('Simulated write failure on second item');
  }
  return realAppend(row);
};

const partialFlushRes = SpreadsheetService.flushPendingAudits('TEST');
assert(partialFlushRes.flushed === 1 && partialFlushRes.pending === 1,
  'T-3.12a: Partial flush writes successful items and tracks failing items');

const postPartialBuffer = JSON.parse(mockProperties.PENDING_AUDIT_BUFFER);
assert(postPartialBuffer.length === 1 && postPartialBuffer[0].log_id === 'LOG-PART-FAIL',
  'T-3.12b: Failing item (LOG-PART-FAIL) is retained in buffer, NOT silently dropped');

// Restore appendRow and clean up
auditSheet.appendRow = realAppend;
mockProperties.PENDING_AUDIT_BUFFER = '';


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.1 SUITE 6: KETENTUAN 4 - DOA PRIVACY & MODERATION');
console.log('======================================================');

// 1. Clean message with public consent
const cleanDoa = SpreadsheetService.sanitizeAndValidateMessageDoa('Semoga barokah dan lancar studinya.', true);
assert(cleanDoa.valid === true, 'Clean doa is valid');
assert(cleanDoa.is_message_public === true, 'Clean doa with consent is marked public');
assert(cleanDoa.message_moderation_status === 'APPROVED', 'Clean doa is APPROVED');

// 2. Donor requests private message
const privateDoa = SpreadsheetService.sanitizeAndValidateMessageDoa('Doa khusus pengurus saja.', false);
assert(privateDoa.is_message_public === false, 'Private doa respects donor privacy choice (is_message_public = false)');

// 3. Message containing PII (Phone number)
const piiDoa = SpreadsheetService.sanitizeAndValidateMessageDoa('Hubungi saya di 081234567890 untuk konfirmasi.', true);
assert(piiDoa.contains_pii === true, 'Detected PII (phone number) in prayer message');
assert(piiDoa.is_message_public === false, 'Doa with PII is forced private (not public) (Ketentuan 4)');
assert(piiDoa.message_moderation_status === 'PENDING_REVIEW', 'Doa with PII is held for PENDING_REVIEW');

// 4. Overlong message (> 200 chars)
const overlong = 'A'.repeat(250);
const overlongDoa = SpreadsheetService.sanitizeAndValidateMessageDoa(overlong, true);
assert(overlongDoa.valid === false, 'Doa exceeding 200 chars is rejected');
assert(overlongDoa.message_moderation_status === 'REJECTED', 'Overlong doa is REJECTED');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.1 SUITE 7: CRUD HELPERS ACROSS NEW TABS');
console.log('======================================================');

// 1. Update Record By ID
const updateRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, 'DON-RET-PEND-47', {
  status: 'PAID',
  actual_received_amount: 100342
}, 'TEST');
assert(updateRes.success === true, 'updateRecordById succeeds');
const updatedDon = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-RET-PEND-47', 'TEST');
assert(updatedDon.status === 'PAID', 'Record status updated in sheet');

// 2. Non-existent record returns null
const notFound = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-NONEXISTENT', 'TEST');
assert(notFound === null, 'findRecordById returns null for non-existent record');

console.log('\n======================================================');
console.log(`🏁 MILESTONE 2.1 & 2.1.1 SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

if (failed > 0) {
  process.exit(1);
}
