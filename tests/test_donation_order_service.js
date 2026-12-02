/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * test_donation_order_service.js - Automated Unit Tests for Milestone 2.3 & 2.4:
 * - Donation Order & Payment Initialization (DonationOrderService.gs)
 * - Unique Code Collision Avoidance across Different Base Amounts
 * - Idempotency Replay vs Conflict
 * - Multi-Table Writes & Compensating Transactions (Cancel on failure)
 * - In-Doubt State & Financial Audit Trail
 * - Zero-Trust Input Sanitization
 * - Milestone 2.4 Quality Hardening: State Transitions, Financial Integrity,
 *   Batch Performance, Flush Buffer Resilience, and Prayer Privacy.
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
    setNumberFormat(fmt) { return this; }
    setFontWeight(fw) { return this; }
    setFontColor(fc) { return this; }
    setBackground(bg) { return this; }
    setHorizontalAlignment(ha) { return this; }
  }

  class MockSheet {
    constructor(name) {
      this.name = name;
      this.rows = [];
      this.frozenRows = 0;
      this.columnWidths = {};
      this._failNextAppend = false;
      this._failNextUpdate = false;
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
          const endRow = match[4] ? parseInt(match[4], 10) : Math.max(this.rows.length, startRow);
          return new MockRange(this, startRow, startCol, endRow - startRow + 1, endCol - startCol + 1);
        }
        return new MockRange(this, 1, 1, Math.max(1, this.rows.length), 1);
      }
      return new MockRange(this, row, col, numRows, numCols);
    }
    appendRow(rowValues) {
      if (this._failNextAppend) {
        this._failNextAppend = false;
        throw new Error('Simulated appendRow failure on ' + this.name);
      }
      this.rows.push([...rowValues]);
    }
    setFrozenRows(n) {
      this.frozenRows = n;
    }
    setColumnWidth(col, width) {
      this.columnWidths[col] = width;
    }
  }

  return {
    getSheetByName: (name) => sheets[name] || null,
    insertSheet: (name) => {
      const s = new MockSheet(name);
      sheets[name] = s;
      return s;
    },
    getSheets: () => Object.values(sheets)
  };
}

const mockSS = createMockSpreadsheet();
const mockProperties = {
  WEBHOOK_SECRET_KEY: 'test_secret_123',
  APP_ENV: 'TEST',
  SPREADSHEET_ID_TEST: 'MOCK_TEST_SPREADSHEET_ID',
  MANAGEMENT_EMAILS: 'pengurus-test@example.com'
};

let simulateLockFailure = false;

const sandbox = {
  console: console,
  Logger: { log: (...args) => { } },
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
    openById: (id) => mockSS,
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
      tryLock: (timeout) => !simulateLockFailure,
      waitLock: () => { },
      releaseLock: () => { },
      hasLock: () => !simulateLockFailure
    })
  }
};

vm.createContext(sandbox);

function loadGs(filename) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', filename), 'utf8');
  vm.runInContext(code, sandbox);
}

loadGs('Config.gs');
loadGs('SpreadsheetService.gs');
loadGs('WebhookService.gs');
loadGs('ProgramService.gs');
loadGs('DonationOrderService.gs');
loadGs('MidtransService.gs');
loadGs('Code.gs');

const CONFIG = sandbox.CONFIG;
const SpreadsheetService = sandbox.SpreadsheetService;
const ProgramService = sandbox.ProgramService;
const DonationOrderService = sandbox.DonationOrderService;
const doPost = sandbox.doPost;
const doGet = sandbox.doGet;

// Initialize 9 Tabs
SpreadsheetService.setupExtendedDatabase('TEST');

const BASE_TIME = new Date('2026-11-14T10:00:00.000Z').getTime();
const HOUR = 60 * 60 * 1000;

console.log('\n======================================================');
console.log('🧪 MILESTONE 2.3 SUITE 1: INPUT VALIDATION & BUSINESS RULES');
console.log('======================================================');

// 1. Successful order creation with valid data
const orderValid = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 250000,
  donor_name: 'Budi Santoso',
  donor_email: 'budi@example.com',
  donor_phone: '081234567890',
  is_alumni: true,
  alumni_faculty: 'FPMIPA',
  alumni_graduation_year: '2020',
  is_anonymous: false,
  message_doa: 'Semoga beasiswa ini membawa berkah untuk adik-adik mahasiswa.',
  is_message_public: true,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-test-order-001'
}, 'TEST', BASE_TIME);

assert(orderValid.success === true && orderValid.statusCode === 201,
  'Test 1: Successful order creation returns status 201 with donation & payment objects');
assert(orderValid.data.donation.status === 'PENDING' && orderValid.data.payment.status === 'INITIATED',
  'Test 1b: Initial status is strictly PENDING for donation and INITIATED for payment');

// 2. Missing program
const orderNoProg = DonationOrderService.createDonationOrder({
  program_id: 'PRG-NONEXISTENT',
  amount: 100000,
  idempotency_key: 'idem-test-order-002'
}, 'TEST', BASE_TIME);
assert(orderNoProg.success === false && orderNoProg.error === 'PROGRAM_NOT_FOUND',
  'Test 2: Missing/nonexistent program returns error PROGRAM_NOT_FOUND');

// 3. Inactive program
SpreadsheetService.appendRecord(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS, {
  id: 'PRG-INACTIVE',
  code: 'PRG-INACT',
  title: 'Program Tidak Aktif',
  slug: 'program-tidak-aktif',
  category: 'REGULAR',
  target_amount: 10000000,
  start_date: '2026-01-01',
  end_date: '2026-12-31',
  is_active: false
}, 'TEST');

const orderInactiveProg = DonationOrderService.createDonationOrder({
  program_id: 'PRG-INACTIVE',
  amount: 100000,
  idempotency_key: 'idem-test-order-003'
}, 'TEST', BASE_TIME);
assert(orderInactiveProg.success === false && orderInactiveProg.error === 'PROGRAM_INACTIVE',
  'Test 3: Inactive program is rejected as not available');

// 4. Invalid amounts
const invalidAmounts = [-50000, 0, 5000.5, 9999, 200000000000];
let invalidAmountsCaught = 0;
invalidAmounts.forEach((amt, idx) => {
  const res = DonationOrderService.createDonationOrder({
    program_id: 'PRG-001',
    amount: amt,
    idempotency_key: 'idem-amt-test-' + idx
  }, 'TEST', BASE_TIME);
  if (res.success === false) invalidAmountsCaught++;
});
assert(invalidAmountsCaught === invalidAmounts.length,
  'Test 4: Invalid donation amounts (negative, 0, float, below 10k, excessive) are rejected');

// 5. Invalid email & phone formats
const orderBadEmail = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 50000,
  donor_email: 'bukan-email-valid',
  idempotency_key: 'idem-test-order-004'
}, 'TEST', BASE_TIME);
assert(orderBadEmail.success === false && orderBadEmail.error === 'INVALID_EMAIL',
  'Test 5a: Invalid email format is rejected');

const orderBadPhone = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 50000,
  donor_phone: '12345',
  idempotency_key: 'idem-test-order-005'
}, 'TEST', BASE_TIME);
assert(orderBadPhone.success === false && orderBadPhone.error === 'INVALID_PHONE',
  'Test 5b: Invalid phone format is rejected');

// 6. Anonymous donation
const orderAnon = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 50000,
  donor_name: 'Donatur Rahasia',
  is_anonymous: true,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-test-order-006'
}, 'TEST', BASE_TIME);
assert(orderAnon.success === true && orderAnon.data.donation.is_anonymous === true && orderAnon.data.donation.donor_id !== '',
  'Test 6: Anonymous donation sets is_anonymous: true on donation and donor records');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.3 SUITE 2: UNIQUE CODE & COLLISION AVOIDANCE');
console.log('======================================================');

// 7. Unique code range & total calculation
const code = orderValid.data.donation.unique_code;
const totalAmt = orderValid.data.donation.total_amount;
assert(Number.isInteger(code) && code >= 1 && code <= 999 && totalAmt === 250000 + code,
  'Test 7: Unique code generated is an integer 1-999 and total_amount = amount + code');

// 8. Cross-nominal collision prevention:
// Suppose program has existing order: amount=100.000 with unique code=250 -> total_amount=100.250
// New order with base amount 99.500 must NOT get unique code 750 (since 99.500 + 750 = 100.250)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-COLLISION-BASE',
  program_id: 'PRG-001',
  target_amount: 100000,
  unique_code: 250,
  total_amount: 100250,
  status: 'PENDING',
  created_at: new Date(BASE_TIME).toISOString()
}, 'TEST');

const generatedUnique = DonationOrderService.generateUniqueCode(99500, 'TEST', BASE_TIME);
assert(generatedUnique !== 750,
  'Test 8: Cross-nominal collision avoidance prevents A_new + c = A_exist + c_exist (100.250 never picked)');

// 9. Existing code retention window
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-RETENTION-BASE',
  program_id: 'PRG-001',
  target_amount: 500000,
  unique_code: 777,
  total_amount: 500777,
  status: 'PAID',
  paid_at: new Date(BASE_TIME - 10 * 24 * HOUR).toISOString(), // 10 days ago (within 30 days window)
  created_at: new Date(BASE_TIME - 10 * 24 * HOUR).toISOString()
}, 'TEST');

const isRetained = SpreadsheetService.isUniqueCodeInRetentionWindow(500000, 777, 30, 'TEST', BASE_TIME);
assert(isRetained === true,
  'Test 9: Existing code retention behavior respects 30-day window for PAID transactions');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.3 SUITE 3: IDEMPOTENCY & CONCURRENCY');
console.log('======================================================');

// 10. Concurrent / repeated requests with same idempotency key and same complete payload
const orderReplay = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 250000,
  donor_name: 'Budi Santoso',
  donor_email: 'budi@example.com',
  donor_phone: '081234567890',
  is_alumni: true,
  alumni_faculty: 'FPMIPA',
  alumni_graduation_year: '2020',
  is_anonymous: false,
  message_doa: 'Semoga beasiswa ini membawa berkah untuk adik-adik mahasiswa.',
  is_message_public: true,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-test-order-001' // Same key & same complete payload as Test 1!
}, 'TEST', BASE_TIME);

assert(orderReplay.success === true && orderReplay.idempotent_replay === true,
  'Test 11: Same idempotency key and same payload returns original order (idempotent replay)');
assert(orderReplay.data && orderReplay.data.donation.id === orderValid.data.donation.id,
  'Test 11b: Replayed donation ID matches original donation ID');

// 12. Same idempotency key with different payload -> REJECTED
const orderConflict = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 500000, // Different amount!
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-test-order-001'
}, 'TEST', BASE_TIME);

assert(orderConflict.success === false && orderConflict.statusCode === 409 && orderConflict.error === 'IDEMPOTENCY_CONFLICT',
  'Test 12: Same idempotency key with different payload (amount) is rejected with 409 IDEMPOTENCY_CONFLICT');

// SEC-01 Regression Tests: Different donor fields with same key must be REJECTED with 409 IDEMPOTENCY_CONFLICT
const orderConflictEmail = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 250000,
  donor_name: 'Budi Santoso',
  donor_email: 'budi_different@example.com', // Different email!
  donor_phone: '081234567890',
  message_doa: 'Semoga beasiswa ini membawa berkah untuk adik-adik mahasiswa.',
  is_message_public: true,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-test-order-001'
}, 'TEST', BASE_TIME);
assert(orderConflictEmail.success === false && orderConflictEmail.statusCode === 409 && orderConflictEmail.error === 'IDEMPOTENCY_CONFLICT',
  'Test 11c (SEC-01): Same key with different email is rejected with 409 IDEMPOTENCY_CONFLICT');

const orderConflictPhone = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 250000,
  donor_name: 'Budi Santoso',
  donor_email: 'budi@example.com',
  donor_phone: '089999999999', // Different phone!
  message_doa: 'Semoga beasiswa ini membawa berkah untuk adik-adik mahasiswa.',
  is_message_public: true,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-test-order-001'
}, 'TEST', BASE_TIME);
assert(orderConflictPhone.success === false && orderConflictPhone.statusCode === 409 && orderConflictPhone.error === 'IDEMPOTENCY_CONFLICT',
  'Test 11d (SEC-01): Same key with different phone is rejected with 409 IDEMPOTENCY_CONFLICT');

const orderConflictName = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 250000,
  donor_name: 'Ahmad Subagja', // Different name!
  donor_email: 'budi@example.com',
  donor_phone: '081234567890',
  message_doa: 'Semoga beasiswa ini membawa berkah untuk adik-adik mahasiswa.',
  is_message_public: true,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-test-order-001'
}, 'TEST', BASE_TIME);
assert(orderConflictName.success === false && orderConflictName.statusCode === 409 && orderConflictName.error === 'IDEMPOTENCY_CONFLICT',
  'Test 11e (SEC-01): Same key with different donor name is rejected with 409 IDEMPOTENCY_CONFLICT');

const orderConflictAnon = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 250000,
  donor_name: 'Budi Santoso',
  donor_email: 'budi@example.com',
  donor_phone: '081234567890',
  is_anonymous: true, // Different anonymity setting!
  message_doa: 'Semoga beasiswa ini membawa berkah untuk adik-adik mahasiswa.',
  is_message_public: true,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-test-order-001'
}, 'TEST', BASE_TIME);
assert(orderConflictAnon.success === false && orderConflictAnon.statusCode === 409 && orderConflictAnon.error === 'IDEMPOTENCY_CONFLICT',
  'Test 11f (SEC-01): Same key with different anonymity flag is rejected with 409 IDEMPOTENCY_CONFLICT');

const orderConflictMsg = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 250000,
  donor_name: 'Budi Santoso',
  donor_email: 'budi@example.com',
  donor_phone: '081234567890',
  is_anonymous: false,
  message_doa: 'Pesan doa yang berbeda sekali.', // Different doa!
  is_message_public: true,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-test-order-001'
}, 'TEST', BASE_TIME);
assert(orderConflictMsg.success === false && orderConflictMsg.statusCode === 409 && orderConflictMsg.error === 'IDEMPOTENCY_CONFLICT',
  'Test 11g (SEC-01): Same key with different message_doa is rejected with 409 IDEMPOTENCY_CONFLICT');

const orderConflictMsgPub = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 250000,
  donor_name: 'Budi Santoso',
  donor_email: 'budi@example.com',
  donor_phone: '081234567890',
  is_anonymous: false,
  message_doa: 'Semoga beasiswa ini membawa berkah untuk adik-adik mahasiswa.',
  is_message_public: false, // Different visibility!
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-test-order-001'
}, 'TEST', BASE_TIME);
assert(orderConflictMsgPub.success === false && orderConflictMsgPub.statusCode === 409 && orderConflictMsgPub.error === 'IDEMPOTENCY_CONFLICT',
  'Test 11h (SEC-01): Same key with different message visibility is rejected with 409 IDEMPOTENCY_CONFLICT');

// SEC-02 Regression Tests: Replay behavior across terminal/special states
// Setup a CANCELLED donation
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-CANCELLED-STATE',
  program_id: 'PRG-001',
  target_amount: 150000,
  idempotency_key: 'idem-cancelled-state',
  status: 'CANCELLED',
  created_at: new Date(BASE_TIME).toISOString()
}, 'TEST');
const replayCancelled = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 150000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-cancelled-state'
}, 'TEST', BASE_TIME);
assert(replayCancelled.success === false && replayCancelled.statusCode === 409 && replayCancelled.error === 'IDEMPOTENCY_ORDER_CANCELLED',
  'Test 11i (SEC-02): Replay on CANCELLED order returns 409 IDEMPOTENCY_ORDER_CANCELLED');

// Setup an IN_DOUBT donation
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-IN-DOUBT-STATE',
  program_id: 'PRG-001',
  target_amount: 175000,
  idempotency_key: 'idem-indoubt-state',
  status: 'IN_DOUBT',
  created_at: new Date(BASE_TIME).toISOString()
}, 'TEST');
const replayInDoubt = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 175000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-indoubt-state'
}, 'TEST', BASE_TIME);
assert(replayInDoubt.success === false && replayInDoubt.statusCode === 409 && replayInDoubt.in_doubt === true && replayInDoubt.error === 'IDEMPOTENCY_ORDER_IN_DOUBT',
  'Test 11j (SEC-02): Replay on IN_DOUBT order returns 409 IDEMPOTENCY_ORDER_IN_DOUBT');

// Setup an EXPIRED donation
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-EXPIRED-STATE',
  program_id: 'PRG-001',
  target_amount: 190000,
  idempotency_key: 'idem-expired-state',
  status: 'EXPIRED',
  created_at: new Date(BASE_TIME).toISOString()
}, 'TEST');
const replayExpired = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 190000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-expired-state'
}, 'TEST', BASE_TIME);
assert(replayExpired.success === false && replayExpired.statusCode === 409 && replayExpired.error === 'IDEMPOTENCY_ORDER_EXPIRED',
  'Test 11k (SEC-02): Replay on EXPIRED order returns 409 IDEMPOTENCY_ORDER_EXPIRED');

// Setup a PAID donation
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-PAID-STATE',
  program_id: 'PRG-001',
  target_amount: 225000,
  idempotency_key: 'idem-paid-state',
  status: 'PAID',
  paid_at: new Date(BASE_TIME).toISOString(),
  created_at: new Date(BASE_TIME).toISOString()
}, 'TEST');
SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, {
  id: 'PAY-PAID-STATE',
  donation_id: 'DON-PAID-STATE',
  amount: 225123,
  status: 'SUCCESS'
}, 'TEST');
const replayPaid = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 225000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-paid-state'
}, 'TEST', BASE_TIME);
assert(replayPaid.success === true && replayPaid.statusCode === 200 && replayPaid.message.includes('PAID'),
  'Test 11l (SEC-02): Replay on PAID order returns 200 with completed payment notice');

// Setup a PARTIAL donation (Milestone 2.4 Gap 1)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-PARTIAL-STATE',
  program_id: 'PRG-001',
  target_amount: 350000,
  actual_received_amount: 200000,
  idempotency_key: 'idem-partial-state',
  status: 'PARTIAL',
  paid_at: new Date(BASE_TIME).toISOString(),
  created_at: new Date(BASE_TIME).toISOString()
}, 'TEST');
SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, {
  id: 'PAY-PARTIAL-STATE',
  donation_id: 'DON-PARTIAL-STATE',
  amount: 350123,
  status: 'SUCCESS'
}, 'TEST');
const replayPartial = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 350000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-partial-state'
}, 'TEST', BASE_TIME);
assert(replayPartial.success === true && replayPartial.statusCode === 200 && replayPartial.message.includes('PARTIAL'),
  'Test 11l-2 (Milestone 2.4): Replay on PARTIAL order returns 200 with completed payment notice (PARTIAL)');

// Setup a REFUNDED donation
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-REFUNDED-STATE',
  program_id: 'PRG-001',
  target_amount: 240000,
  idempotency_key: 'idem-refunded-state',
  status: 'REFUNDED',
  refunded_at: new Date(BASE_TIME).toISOString(),
  created_at: new Date(BASE_TIME).toISOString()
}, 'TEST');
const replayRefunded = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 240000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-refunded-state'
}, 'TEST', BASE_TIME);
assert(replayRefunded.success === false && replayRefunded.statusCode === 409 && replayRefunded.error === 'IDEMPOTENCY_ORDER_REFUNDED',
  'Test 11m (SEC-02): Replay on REFUNDED order returns 409 IDEMPOTENCY_ORDER_REFUNDED');

// 10b. Lock timeout simulation
simulateLockFailure = true;
const orderLocked = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 100000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-locked-test'
}, 'TEST');
simulateLockFailure = false;
assert(orderLocked.success === false && orderLocked.statusCode === 429 && orderLocked.error === 'LOCK_TIMEOUT',
  'Test 10: Concurrency lock timeout handled safely returning 429 LOCK_TIMEOUT');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.3 SUITE 4: MULTI-TABLE WRITES & COMPENSATION');
console.log('======================================================');

// 13. Donation write failure -> fails safely, no payment created
// Pre-existing donor to verify non-deletion under failure
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONORS, {
  id: 'DNR-PREEXISTING-001',
  full_name: 'Existing Donor Preserved',
  email: 'preserved@example.com',
  claim_status: 'UNCLAIMED',
  created_at: new Date(BASE_TIME).toISOString()
}, 'TEST');

const donSheet = mockSS.getSheetByName(CONFIG.SHEETS.DONATIONS);
donSheet._failNextAppend = true;

const orderDonFail = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 150000,
  donor_name: 'Orphan Candidate',
  donor_email: 'orphan@example.com',
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-don-fail'
}, 'TEST');
assert(orderDonFail.success === false && orderDonFail.error === 'DONATION_WRITE_FAILED',
  'Test 13: Donation write failure is caught and fails safely without creating payment');

// Test 13b (SEC-03): Verify newly created donor was compensated by marking claim_status: 'ORPHAN_CANCELLED'
const donorSheet = mockSS.getSheetByName(CONFIG.SHEETS.DONORS);
const donorCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.DONORS);
const donorRows = donorSheet.getRange(2, 1, donorSheet.getLastRow() - 1, donorCols.length).getValues();
const orphanRow = donorRows.find(r => r[donorCols.indexOf('email')] === 'orphan@example.com');
assert(orphanRow !== undefined && orphanRow[donorCols.indexOf('claim_status')] === 'ORPHAN_CANCELLED',
  'Test 13b (SEC-03): Donor write succeeds but Donation write fails -> donor marked ORPHAN_CANCELLED');

// Test 13c (SEC-03): Verify pre-existing donor was NOT deleted or altered
const preservedDonor = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONORS, 'DNR-PREEXISTING-001', 'TEST');
assert(preservedDonor && preservedDonor.full_name === 'Existing Donor Preserved' && preservedDonor.claim_status === 'UNCLAIMED',
  'Test 13c (SEC-03): No pre-existing donor record is deleted or modified when a donation fails');

// Test 13d (SEC-07): Verify technical error is sanitized and does not leak raw sheet exception
assert(orderDonFail.message === 'Gagal mencatat data pesanan donasi ke basis data. Silakan coba kembali beberapa saat lagi.' &&
  !orderDonFail.message.toLowerCase().includes('sheet') &&
  !orderDonFail.message.toLowerCase().includes('exception'),
  'Test 13d (SEC-07): Raw spreadsheet exception not exposed to client on donation write error');

// Test 13e (Milestone 2.4 Gap 5): When orphan donor compensation update throws, error is handled safely
const originalUpdateRecordById = SpreadsheetService.updateRecordById;
SpreadsheetService.updateRecordById = function (tableName, id, updateObj, env) {
  if (tableName === CONFIG.SHEETS.DONORS && updateObj.claim_status === 'ORPHAN_CANCELLED') {
    throw new Error('Simulated donor compensation update failure');
  }
  return originalUpdateRecordById(tableName, id, updateObj, env);
};
donSheet._failNextAppend = true;

const orderDonDoubleFail = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 160000,
  donor_name: 'Double Fail Candidate',
  donor_email: 'doublefail@example.com',
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-don-double-fail'
}, 'TEST');
SpreadsheetService.updateRecordById = originalUpdateRecordById; // Restore

assert(orderDonDoubleFail.success === false && orderDonDoubleFail.error === 'DONATION_WRITE_FAILED' &&
  !orderDonDoubleFail.message.toLowerCase().includes('simulated'),
  'Test 13e (Milestone 2.4): Donor compensation failure is caught safely without leaking exception');

// 14 & 15. Payment write failure -> Compensating transaction cancels donation
const paySheet = mockSS.getSheetByName(CONFIG.SHEETS.PAYMENTS);
paySheet._failNextAppend = true; // Payment write will fail!

const orderPayFail = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 180000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-pay-fail'
}, 'TEST');

assert(orderPayFail.success === false && orderPayFail.error === 'PAYMENT_INITIALIZATION_FAILED',
  'Test 14: Payment write failure is detected');

// Verify that the dangling donation was compensated (marked CANCELLED)
const cancelledDonation = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.DONATIONS, 3, 'idem-pay-fail', 'TEST');
assert(cancelledDonation && cancelledDonation.status === 'CANCELLED',
  'Test 15: Compensation success: donation status rolled back to CANCELLED');

// Test 15b (SEC-07): Raw spreadsheet exception not exposed on payment write failure
assert(orderPayFail.message === 'Gagal membuat instruksi pembayaran. Pesanan donasi dibatalkan secara otomatis demi konsistensi data.' &&
  !orderPayFail.message.toLowerCase().includes('sheet') &&
  !orderPayFail.message.toLowerCase().includes('exception'),
  'Test 15b (SEC-07): Raw spreadsheet exception not exposed to client on payment write error');

// 16. Compensation failure / In-doubt state
// If updating donation also fails when compensating, mark IN_DOUBT and critical audit
// We simulate this by monkey-patching updateRecordById temporarily
SpreadsheetService.updateRecordById = function (tableName, id, updateObj, env) {
  if (tableName === CONFIG.SHEETS.DONATIONS && updateObj.status === CONFIG.DONATION_STATUS.CANCELLED) {
    throw new Error('Simulated compensation database error');
  }
  return originalUpdateRecordById(tableName, id, updateObj, env);
};
paySheet._failNextAppend = true;

const orderInDoubt = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 220000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-in-doubt-test'
}, 'TEST');

// Restore original updateRecordById
SpreadsheetService.updateRecordById = originalUpdateRecordById;

assert(orderInDoubt.success === false && orderInDoubt.in_doubt === true && orderInDoubt.error === 'TRANSACTION_IN_DOUBT',
  'Test 16: Compensation failure marks transaction as IN_DOUBT for manual reconciliation');

// Test 16b (SEC-06): Verify IN_DOUBT status excluded from getProgramCollectedTotal
const progCollected = SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-IN-DOUBT-VERIFY',
  program_id: 'PRG-001',
  target_amount: 999999,
  actual_received_amount: 999999,
  status: 'IN_DOUBT',
  created_at: new Date(BASE_TIME).toISOString()
}, 'TEST');
const progCollectedAfter = SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
assert(progCollectedAfter === progCollected,
  'Test 16b (SEC-06): IN_DOUBT status is strictly excluded from program collected total');

// 17. Audit logging failure behavior
// Verify audit log has recorded events
const auditSheet = mockSS.getSheetByName(CONFIG.SHEETS.AUDIT_LOGS);
assert(auditSheet && auditSheet.getLastRow() > 1,
  'Test 17: Meaningful audit records created across transactions');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.3 SUITE 5: LIFECYCLE & SECURITY GUARANTEES');
console.log('======================================================');

// 18. Expiration & grace period calculation
const orderTiming = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 300000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-timing-test'
}, 'TEST', BASE_TIME);

const payObj = orderTiming.data.payment;
const expTime = new Date(payObj.expires_at).getTime();
const graceTime = new Date(payObj.grace_period_expires_at).getTime();

assert(expTime === BASE_TIME + 24 * HOUR,
  'Test 18a: expires_at is exactly 24 hours from creation');
assert(graceTime === BASE_TIME + 48 * HOUR,
  'Test 18b: grace_period_expires_at is exactly 48 hours from creation');

// 19. No false transition to PAID
assert(orderTiming.data.donation.status === 'PENDING' && orderTiming.data.payment.status === 'INITIATED',
  'Test 19: New order creation does NOT imply PAID or SUCCESS status');

// 20. Zero-trust: Injected received_amount or status by user is strictly ignored
const maliciousOrder = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 100000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  status: 'PAID', // Injected!
  actual_received_amount: 100000, // Injected!
  refunded_amount: 50000, // Injected!
  paid_at: new Date().toISOString(), // Injected!
  idempotency_key: 'idem-malicious-inject'
}, 'TEST');

assert(maliciousOrder.data.donation.status === 'PENDING' &&
  maliciousOrder.data.donation.actual_received_amount === 0 &&
  maliciousOrder.data.donation.refunded_amount === 0 &&
  maliciousOrder.data.donation.paid_at === '',
  'Test 20: Zero-trust enforced: Injected status, actual_received_amount, and paid_at are strictly ignored');

// 21. API POST action=create_donation via Code.gs doPost (Sprint 3.3.2a requires gateway_secret)
const apiEvent = {
  parameter: { action: 'create_donation', env: 'TEST' },
  postData: {
    contents: JSON.stringify({
      gateway_secret: mockProperties.WEBHOOK_SECRET_KEY,
      program_id: 'PRG-001',
      amount: 125000,
      donor_name: 'Siti Rahmawati',
      donor_email: 'siti@example.com',
      is_alumni: false,
      is_anonymous: false,
      payment_method: 'PAYMENT_GATEWAY',
      channel_code: 'MIDTRANS',
      idempotency_key: 'idem-api-post-001'
    })
  }
};
const apiRes = doPost(apiEvent);
const apiJson = JSON.parse(apiRes.getContent());
assert(apiJson.success === true && apiJson.data && apiJson.data.donation.unique_code > 0 && apiJson.statusCode === 201,
  'Test 21: doPost action=create_donation returns JSON 201 with created order');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.4 SUITE 6: QUALITY HARDENING & FINANCIAL INTEGRITY');
console.log('======================================================');

// 22. Status Transitions Validation
assert(SpreadsheetService.isValidDonationStatusTransition('PENDING', 'PAID') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PENDING', 'PARTIAL') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PENDING', 'CANCELLED') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PENDING', 'EXPIRED') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PENDING', 'IN_DOUBT') === true &&
  SpreadsheetService.isValidDonationStatusTransition('IN_DOUBT', 'PAID') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PAID', 'REFUNDED') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PARTIAL', 'PAID') === true,
  'Test 22a (Milestone 2.4): isValidDonationStatusTransition allows all authorized transitions');

assert(SpreadsheetService.isValidDonationStatusTransition('CANCELLED', 'PAID') === false &&
  SpreadsheetService.isValidDonationStatusTransition('EXPIRED', 'PAID') === false &&
  SpreadsheetService.isValidDonationStatusTransition('REFUNDED', 'PAID') === false &&
  SpreadsheetService.isValidDonationStatusTransition('PAID', 'PENDING') === false,
  'Test 22b (Milestone 2.4): isValidDonationStatusTransition strictly rejects terminal status changes');

assert(SpreadsheetService.isValidPaymentStatusTransition('INITIATED', 'PENDING') === true &&
  SpreadsheetService.isValidPaymentStatusTransition('PENDING', 'SUCCESS') === true &&
  SpreadsheetService.isValidPaymentStatusTransition('SUCCESS', 'REFUNDED') === true &&
  SpreadsheetService.isValidPaymentStatusTransition('FAILED', 'SUCCESS') === false &&
  SpreadsheetService.isValidPaymentStatusTransition('REFUNDED', 'PENDING') === false,
  'Test 22c (Milestone 2.4): isValidPaymentStatusTransition validates payment transitions accurately');

// 23. Financial Amounts & Refund Classification
const finNormal = SpreadsheetService.validateFinancialAmounts(500000, 0);
assert(finNormal.valid === true && finNormal.classification === 'NO_REFUND' && finNormal.net_amount === 500000,
  'Test 23a (Milestone 2.4): validateFinancialAmounts correctly classifies NO_REFUND');

const finPartial = SpreadsheetService.validateFinancialAmounts(500000, 150000);
assert(finPartial.valid === true && finPartial.classification === 'PARTIAL_REFUND' && finPartial.net_amount === 350000,
  'Test 23b (Milestone 2.4): validateFinancialAmounts correctly classifies PARTIAL_REFUND');

const finFull = SpreadsheetService.validateFinancialAmounts(500000, 500000);
assert(finFull.valid === true && finFull.classification === 'FULL_REFUND' && finFull.net_amount === 0,
  'Test 23c (Milestone 2.4): validateFinancialAmounts correctly classifies FULL_REFUND');

const finExcessive = SpreadsheetService.validateFinancialAmounts(500000, 600000);
assert(finExcessive.valid === false && finExcessive.error === 'REFUND_EXCEEDS_RECEIVED',
  'Test 23d (Milestone 2.4): validateFinancialAmounts strictly rejects refund exceeding received amount');

const finNegative = SpreadsheetService.validateFinancialAmounts(-100000, 0);
assert(finNegative.valid === false && finNegative.error === 'INVALID_NUMERIC_OR_NEGATIVE',
  'Test 23e (Milestone 2.4): validateFinancialAmounts strictly rejects negative amounts');

// 24. Semantic Consistency between Donation & Payment Statuses
assert(SpreadsheetService.isConsistentDonationPaymentStatus('PENDING', 'INITIATED') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PENDING', 'PENDING') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PAID', 'SUCCESS') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('REFUNDED', 'REFUNDED') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('IN_DOUBT', 'FAILED') === true,
  'Test 24a (Milestone 2.4): isConsistentDonationPaymentStatus approves semantically consistent pairs');

assert(SpreadsheetService.isConsistentDonationPaymentStatus('PENDING', 'SUCCESS') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PAID', 'FAILED') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PAID', 'INITIATED') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('CANCELLED', 'SUCCESS') === false,
  'Test 24b (Milestone 2.4): isConsistentDonationPaymentStatus detects and flags incompatible status pairs');

// 25. Batch Collected Total Performance (getAllProgramsCollectedTotals vs getProgramCollectedTotal)
const allTotals = SpreadsheetService.getAllProgramsCollectedTotals('TEST');
const singleTotal = SpreadsheetService.getProgramCollectedTotal('PRG-001', 'TEST');
assert(typeof allTotals === 'object' && allTotals['PRG-001'] === singleTotal,
  'Test 25 (Milestone 2.4): getAllProgramsCollectedTotals batch calculation exactly matches single calculation');

// 26. Audit Flush Buffer Resilience
const flushRes = SpreadsheetService.flushPendingAudits('TEST');
assert(flushRes.success === true && flushRes.buffer_saved === true && flushRes.locked === true,
  'Test 26a (Milestone 2.4): flushPendingAudits verifies buffer persistence check and lock status');

simulateLockFailure = true;
const flushLockFail = SpreadsheetService.flushPendingAudits('TEST');
simulateLockFailure = false;
assert(flushLockFail.success === false && flushLockFail.error === 'LOCK_ACQUISITION_TIMEOUT',
  'Test 26b (Milestone 2.4): flushPendingAudits safely aborts on lock timeout without dropping buffer');

// 27. Idempotency Normalization with null, undefined, and empty string inputs
const safeOrder1 = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 100000,
  donor_name: null,
  donor_email: undefined,
  donor_phone: '',
  message_doa: null,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-safe-nulls-001'
}, 'TEST', BASE_TIME);
assert(safeOrder1.success === true && safeOrder1.statusCode === 201,
  'Test 27a (Milestone 2.4): createDonationOrder handles null/undefined inputs without runtime exception');

const safeReplay1 = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 100000,
  donor_name: '',
  donor_email: null,
  donor_phone: undefined,
  message_doa: undefined,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-safe-nulls-001'
}, 'TEST', BASE_TIME);
assert(safeReplay1.success === true && safeReplay1.idempotent_replay === true,
  'Test 27b (Milestone 2.4): Idempotent replay handles null/undefined/empty normalization symmetrically');

// 28. Prayer message PII sanitization
const piiOrder = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 100000,
  message_doa: 'Doa terbaik, hubungi saya di 08123456789 atau donatur@example.com',
  is_message_public: true, // Requested public!
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-pii-prayer-001'
}, 'TEST', BASE_TIME);
assert(piiOrder.success === true &&
  piiOrder.data.donation.is_message_public === false &&
  piiOrder.data.donation.message_moderation_status === 'PENDING_REVIEW',
  'Test 28 (Milestone 2.4): Prayer message containing phone or email is forced to private and PENDING_REVIEW');

// 29. API JSON Contract (Application-level statusCode guarantee)
const getProgRes = doGet({ parameter: { action: 'programs' } });
const getProgJson = JSON.parse(getProgRes.getContent());
assert(getProgJson.success === true && getProgJson.statusCode === 200,
  'Test 29a (Milestone 2.4): doGet action=programs guarantees application-level statusCode: 200 in JSON');

const getBadProgRes = doGet({ parameter: { action: 'program_detail' } });
const getBadProgJson = JSON.parse(getBadProgRes.getContent());
assert(getBadProgJson.success === false && getBadProgJson.statusCode === 400 && getBadProgJson.error === 'BAD_REQUEST',
  'Test 29b (Milestone 2.4): doGet action=program_detail without query guarantees statusCode: 400 in JSON');

const getNotFoundProgRes = doGet({ parameter: { action: 'program_detail', id: 'PRG-NONEXISTENT' } });
const getNotFoundProgJson = JSON.parse(getNotFoundProgRes.getContent());
assert(getNotFoundProgJson.success === false && getNotFoundProgJson.statusCode === 404 && getNotFoundProgJson.error === 'NOT_FOUND',
  'Test 29c (Milestone 2.4): doGet action=program_detail unknown ID guarantees statusCode: 404 in JSON');

// 30. Retry after failure scenarios (Milestone 2.4 Gap 7)
// If previous attempt resulted in LOCK_TIMEOUT (no record written), retry with same key succeeds
simulateLockFailure = true;
const failLockAttempt = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 210000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-retry-after-lock'
}, 'TEST', BASE_TIME);
simulateLockFailure = false;
assert(failLockAttempt.success === false && failLockAttempt.statusCode === 429,
  'Test 30a (Milestone 2.4): Initial attempt fails with 429 LOCK_TIMEOUT');

const retryAfterLockSuccess = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 210000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-retry-after-lock'
}, 'TEST', BASE_TIME);
assert(retryAfterLockSuccess.success === true && retryAfterLockSuccess.statusCode === 201,
  'Test 30b (Milestone 2.4): Retrying with same key after LOCK_TIMEOUT creates order cleanly without conflict');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.4.1 SUITE 7: FINANCIAL LOGIC CORRECTION & CONSISTENCY');
console.log('======================================================');

// 31. Multi-Program Batch Aggregation Parity against SSOT
const ALPHA_PROG = 'PRG-SSOT-ALPHA';
const BETA_PROG = 'PRG-SSOT-BETA';

// Alpha 1: PAID without refund (Order: 100k, Received: 100k, Refund: 0) -> Net: 100k
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-1',
  program_id: ALPHA_PROG,
  target_amount: 100000,
  actual_received_amount: 100000,
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');

// Alpha 2: PAID with partial refund (Order: 200k, Received: 200k, Refund: 50k) -> Net: 150k
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-2',
  program_id: ALPHA_PROG,
  target_amount: 200000,
  actual_received_amount: 200000,
  refunded_amount: 50000,
  status: 'PAID'
}, 'TEST');

// Alpha 3: PAID with full refund (Order: 300k, Received: 300k, Refund: 300k) -> Net: 0
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-3',
  program_id: ALPHA_PROG,
  target_amount: 300000,
  actual_received_amount: 300000,
  refunded_amount: 300000,
  status: 'PAID'
}, 'TEST');

// Alpha 4: PARTIAL donation (Order: 500k, Received: 250k != Order, Refund: 0) -> Net: 250k
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-4',
  program_id: ALPHA_PROG,
  target_amount: 500000,
  actual_received_amount: 250000,
  refunded_amount: 0,
  status: 'PARTIAL'
}, 'TEST');

// Alpha 5: PENDING status (MUST NOT be counted)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-5',
  program_id: ALPHA_PROG,
  target_amount: 100000,
  actual_received_amount: 100000,
  status: 'PENDING'
}, 'TEST');

// Alpha 6: CANCELLED status (MUST NOT be counted)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-6',
  program_id: ALPHA_PROG,
  target_amount: 100000,
  actual_received_amount: 100000,
  status: 'CANCELLED'
}, 'TEST');

// Alpha 7: EXPIRED status (MUST NOT be counted)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-7',
  program_id: ALPHA_PROG,
  target_amount: 100000,
  actual_received_amount: 100000,
  status: 'EXPIRED'
}, 'TEST');

// Alpha 8: Empty actual received amount -> 0
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-8',
  program_id: ALPHA_PROG,
  target_amount: 100000,
  actual_received_amount: '',
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');

// Alpha 9: Invalid non-numeric actual received amount -> 0
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-9',
  program_id: ALPHA_PROG,
  target_amount: 100000,
  actual_received_amount: 'INVALID_NUM',
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');

// Alpha 10: Negative refund amount MUST NOT increase collected total (sanitized to 0) -> Net: 50k
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-10',
  program_id: ALPHA_PROG,
  target_amount: 50000,
  actual_received_amount: 50000,
  refunded_amount: -25000,
  status: 'PAID'
}, 'TEST');

// Alpha 11: Negative received amount MUST NOT be counted as income -> Net: 0
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-ALPHA-11',
  program_id: ALPHA_PROG,
  target_amount: 50000,
  actual_received_amount: -50000,
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');

// Beta 1: PAID with partial refund (Order: 1M, Received: 1M, Refund: 200k) -> Net: 800k
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-BETA-1',
  program_id: BETA_PROG,
  target_amount: 1000000,
  actual_received_amount: 1000000,
  refunded_amount: 200000,
  status: 'PAID'
}, 'TEST');

// Beta 2: PARTIAL donation (Order: 400k, Received: 150k, Refund: 0) -> Net: 150k
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-BETA-2',
  program_id: BETA_PROG,
  target_amount: 400000,
  actual_received_amount: 150000,
  refunded_amount: 0,
  status: 'PARTIAL'
}, 'TEST');

// Beta 3: IN_DOUBT status (MUST NOT be counted)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-BETA-3',
  program_id: BETA_PROG,
  target_amount: 750000,
  actual_received_amount: 750000,
  status: 'IN_DOUBT'
}, 'TEST');

const alphaSingle = SpreadsheetService.getProgramCollectedTotal(ALPHA_PROG, 'TEST');
const betaSingle = SpreadsheetService.getProgramCollectedTotal(BETA_PROG, 'TEST');
const allTotalsM241 = SpreadsheetService.getAllProgramsCollectedTotals('TEST');

assert(alphaSingle === 500000,
  'Test 31a (Milestone 2.4.1/2.4.2): getProgramCollectedTotal correctly enforces SSOT formula and fail-closed policy (500.000)');

assert(betaSingle === 950000,
  'Test 31b (Milestone 2.4.1): getProgramCollectedTotal correctly aggregates second program excluding IN_DOUBT (950.000)');

assert(allTotalsM241[ALPHA_PROG] === 500000 && allTotalsM241[BETA_PROG] === 950000,
  'Test 31c (Milestone 2.4.1/2.4.2): getAllProgramsCollectedTotals computes exact batch totals for multiple programs under fail-closed');

assert(allTotalsM241[ALPHA_PROG] === alphaSingle && allTotalsM241[BETA_PROG] === betaSingle,
  'Test 31d (Milestone 2.4.1): Invariant Parity: batch total matches single total for all tested programs');

const zeroProgTotal = SpreadsheetService.getProgramCollectedTotal('PRG-ZERO-DONATIONS', 'TEST');
assert(zeroProgTotal === 0 && allTotalsM241['PRG-ZERO-DONATIONS'] === undefined,
  'Test 31e (Milestone 2.4.1): Program with no donations yields 0 without error');

// 32. Semantic Status Consistency and State Transition Audit
assert(
  SpreadsheetService.isConsistentDonationPaymentStatus('PENDING', 'INITIATED') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PENDING', 'PENDING') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PAID', 'SUCCESS') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PARTIAL', 'SUCCESS') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PARTIAL', 'PENDING') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('CANCELLED', 'FAILED') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('CANCELLED', 'EXPIRED') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('CANCELLED', 'INITIATED') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('EXPIRED', 'EXPIRED') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('EXPIRED', 'FAILED') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('REFUNDED', 'REFUNDED') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('IN_DOUBT', 'FAILED') === true &&
  SpreadsheetService.isConsistentDonationPaymentStatus('IN_DOUBT', 'INITIATED') === true,
  'Test 32a (Milestone 2.4.1): isConsistentDonationPaymentStatus approves all authorized status pairs');

assert(
  SpreadsheetService.isConsistentDonationPaymentStatus('PENDING', 'SUCCESS') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PENDING', 'FAILED') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PAID', 'PENDING') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PAID', 'FAILED') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PAID', 'REFUNDED') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('CANCELLED', 'SUCCESS') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('CANCELLED', 'REFUNDED') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('EXPIRED', 'SUCCESS') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('REFUNDED', 'SUCCESS') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('IN_DOUBT', 'SUCCESS') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('UNKNOWN_STATUS', 'SUCCESS') === false &&
  SpreadsheetService.isConsistentDonationPaymentStatus('PAID', 'UNKNOWN_STATUS') === false,
  'Test 32b (Milestone 2.4.1): isConsistentDonationPaymentStatus strictly rejects invalid or mismatched status pairs');

assert(
  SpreadsheetService.isValidDonationStatusTransition('PENDING', 'PAID') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PENDING', 'PARTIAL') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PARTIAL', 'PAID') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PARTIAL', 'REFUNDED') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PAID', 'REFUNDED') === true &&
  SpreadsheetService.isValidDonationStatusTransition('IN_DOUBT', 'PAID') === true &&
  SpreadsheetService.isValidDonationStatusTransition('PAID', 'PAID') === true &&
  SpreadsheetService.isValidDonationStatusTransition('EXPIRED', 'PAID') === false &&
  SpreadsheetService.isValidDonationStatusTransition('CANCELLED', 'PAID') === false &&
  SpreadsheetService.isValidDonationStatusTransition('REFUNDED', 'PAID') === false &&
  SpreadsheetService.isValidDonationStatusTransition('INVALID_STATUS', 'INVALID_STATUS') === false,
  'Test 32c (Milestone 2.4.1): isValidDonationStatusTransition strictly validates transitions and locks terminal states');

assert(
  SpreadsheetService.isValidPaymentStatusTransition('INITIATED', 'PENDING') === true &&
  SpreadsheetService.isValidPaymentStatusTransition('PENDING', 'SUCCESS') === true &&
  SpreadsheetService.isValidPaymentStatusTransition('SUCCESS', 'REFUNDED') === true &&
  SpreadsheetService.isValidPaymentStatusTransition('SUCCESS', 'SUCCESS') === true &&
  SpreadsheetService.isValidPaymentStatusTransition('FAILED', 'SUCCESS') === false &&
  SpreadsheetService.isValidPaymentStatusTransition('EXPIRED', 'SUCCESS') === false &&
  SpreadsheetService.isValidPaymentStatusTransition('REFUNDED', 'SUCCESS') === false &&
  SpreadsheetService.isValidPaymentStatusTransition('UNKNOWN_STATUS', 'UNKNOWN_STATUS') === false,
  'Test 32d (Milestone 2.4.1): isValidPaymentStatusTransition strictly validates transitions and locks terminal states');

// 33. Financial Amount Validation Boundary & Error Invariants
const vZeroZero = SpreadsheetService.validateFinancialAmounts(0, 0);
assert(vZeroZero.valid === true && vZeroZero.classification === 'ZERO_AMOUNT' && vZeroZero.net_amount === 0,
  'Test 33a (Milestone 2.4.1): validateFinancialAmounts classifies 0 received and 0 refund as ZERO_AMOUNT');

const vNegRefund = SpreadsheetService.validateFinancialAmounts(500000, -1000);
assert(vNegRefund.valid === false && vNegRefund.error === 'INVALID_NUMERIC_OR_NEGATIVE',
  'Test 33b (Milestone 2.4.1): validateFinancialAmounts rejects negative refund amount');

const vEmptyReceived = SpreadsheetService.validateFinancialAmounts('', 0);
assert(vEmptyReceived.valid === false && vEmptyReceived.error === 'INVALID_NUMERIC_OR_NEGATIVE',
  'Test 33c (Milestone 2.4.1): validateFinancialAmounts rejects empty string actual received amount');

const vBoolReceived = SpreadsheetService.validateFinancialAmounts(true, 0);
assert(vBoolReceived.valid === false && vBoolReceived.error === 'INVALID_NUMERIC_OR_NEGATIVE',
  'Test 33d (Milestone 2.4.1): validateFinancialAmounts rejects boolean inputs');

const vInfReceived = SpreadsheetService.validateFinancialAmounts(Infinity, 0);
assert(vInfReceived.valid === false && vInfReceived.error === 'INVALID_NUMERIC_OR_NEGATIVE',
  'Test 33e (Milestone 2.4.1): validateFinancialAmounts rejects non-finite Infinity inputs');

const vTargetCheck = SpreadsheetService.validateFinancialAmounts(300000, 50000, 500000);
assert(vTargetCheck.valid === true && vTargetCheck.is_underpaid === true && vTargetCheck.net_amount === 250000,
  'Test 33f (Milestone 2.4.1): validateFinancialAmounts accurately evaluates target amount underpayment');

// 34. API JSON statusCode Contract Verification
const createJsonResponse = sandbox.createJsonResponse;
const jsonOutDefaultSuccess = JSON.parse(createJsonResponse({ success: true, test: 1 }).getContent());
assert(jsonOutDefaultSuccess.success === true && jsonOutDefaultSuccess.statusCode === 200,
  'Test 34a (Milestone 2.4.1): createJsonResponse embeds default statusCode: 200 when success is true');

const jsonOutDefaultError = JSON.parse(createJsonResponse({ success: false, error: 'GENERIC_ERR' }).getContent());
assert(jsonOutDefaultError.success === false && jsonOutDefaultError.statusCode === 400,
  'Test 34b (Milestone 2.4.1): createJsonResponse embeds default statusCode: 400 when success is false');

const pingRes = doGet({ parameter: { action: 'ping' } });
const pingJson = JSON.parse(pingRes.getContent());
assert(pingJson.success === true && pingJson.statusCode === 200,
  'Test 34c (Milestone 2.4.1): doGet action=ping embeds statusCode: 200 in JSON');

const statsRes = doGet({ parameter: { action: 'public_stats' } });
const statsJson = JSON.parse(statsRes.getContent());
assert(statsJson.success === true && statsJson.statusCode === 200,
  'Test 34d (Milestone 2.4.1): doGet action=public_stats embeds statusCode: 200 in JSON');

console.log('\n======================================================');
console.log('🧪 MILESTONE 2.4.2 SUITE 8: FAIL-CLOSED FINANCIAL DATA VALIDATION');
console.log('======================================================');

// 35. Specific Fail-Closed Boundary Unit Tests (calculateNetCollectedAmount)
// 1. Actual received valid, refund valid
assert(SpreadsheetService.calculateNetCollectedAmount(500000, 100000) === 400000,
  'Test 35a (Milestone 2.4.2): Actual received valid and refund valid yields exact net difference (400.000)');

// 2. Refund negatif -> fail-closed Rp0
assert(SpreadsheetService.calculateNetCollectedAmount(500000, -50000) === 0,
  'Test 35b (Milestone 2.4.2): Negative refund yields Rp 0 (fail-closed, does not assume 500k)');

// 3. Refund string invalid -> fail-closed Rp0
assert(SpreadsheetService.calculateNetCollectedAmount(500000, 'CORRUPTED') === 0,
  'Test 35c (Milestone 2.4.2): Invalid string refund yields Rp 0 (fail-closed)');

// 4. Refund boolean -> fail-closed Rp0
assert(SpreadsheetService.calculateNetCollectedAmount(500000, true) === 0 &&
       SpreadsheetService.calculateNetCollectedAmount(500000, false) === 0,
  'Test 35d (Milestone 2.4.2): Boolean refund yields Rp 0 (fail-closed, not coerced to 1 or 0)');

// 5. Refund Infinity -> fail-closed Rp0
assert(SpreadsheetService.calculateNetCollectedAmount(500000, Infinity) === 0,
  'Test 35e (Milestone 2.4.2): Infinity refund yields Rp 0 (fail-closed)');

// 6. Refund NaN -> fail-closed Rp0
assert(SpreadsheetService.calculateNetCollectedAmount(500000, NaN) === 0,
  'Test 35f (Milestone 2.4.2): NaN refund yields Rp 0 (fail-closed)');

// 7. Refund melebihi actual received -> fail-closed Rp0
assert(SpreadsheetService.calculateNetCollectedAmount(500000, 600000) === 0,
  'Test 35g (Milestone 2.4.2): Refund exceeding actual received yields Rp 0 (fail-closed)');

// 8. Actual received invalid (string, empty, null, undefined, boolean, negative, Infinity, NaN) -> fail-closed Rp0
assert(SpreadsheetService.calculateNetCollectedAmount('INVALID_AMT', 0) === 0 &&
       SpreadsheetService.calculateNetCollectedAmount('', 0) === 0 &&
       SpreadsheetService.calculateNetCollectedAmount(null, 0) === 0 &&
       SpreadsheetService.calculateNetCollectedAmount(undefined, 0) === 0 &&
       SpreadsheetService.calculateNetCollectedAmount(true, 0) === 0 &&
       SpreadsheetService.calculateNetCollectedAmount(-100000, 0) === 0 &&
       SpreadsheetService.calculateNetCollectedAmount(Infinity, 0) === 0 &&
       SpreadsheetService.calculateNetCollectedAmount(NaN, 0) === 0,
  'Test 35h (Milestone 2.4.2): All invalid actual received forms yield Rp 0 (fail-closed)');

// 9. Numeric strings support (valid schema format)
assert(SpreadsheetService.calculateNetCollectedAmount('500000', '100000') === 400000,
  'Test 35i (Milestone 2.4.2): Valid numeric strings are supported and calculate net difference');

// 10. Audit identification: parseAndValidateFinancialPair returns explicit rejection reason
const auditNegRefund = SpreadsheetService.parseAndValidateFinancialPair(500000, -25000);
assert(auditNegRefund.valid === false && auditNegRefund.error === 'INVALID_REFUNDED_AMOUNT' && auditNegRefund.reason === 'NEGATIVE',
  'Test 35j (Milestone 2.4.2): parseAndValidateFinancialPair identifies negative refund for audit');

const auditExcessRefund = SpreadsheetService.parseAndValidateFinancialPair(500000, 700000);
assert(auditExcessRefund.valid === false && auditExcessRefund.error === 'REFUND_EXCEEDS_RECEIVED',
  'Test 35k (Milestone 2.4.2): parseAndValidateFinancialPair identifies excess refund for audit');

const auditEmptyRec = SpreadsheetService.parseAndValidateFinancialPair('', 0);
assert(auditEmptyRec.valid === false && auditEmptyRec.error === 'INVALID_ACTUAL_RECEIVED' && auditEmptyRec.reason === 'EMPTY_STRING',
  'Test 35l (Milestone 2.4.2): parseAndValidateFinancialPair identifies empty actual received for audit');

// 11. Multi-Program Isolation under Corrupted Records
const GAMMA_PROG = 'PRG-SSOT-GAMMA';
// Valid record in Gamma
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-GAMMA-VALID',
  program_id: GAMMA_PROG,
  target_amount: 300000,
  actual_received_amount: 300000,
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');

// Corrupted record in Gamma (negative refund) -> 0
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-GAMMA-CORRUPT-1',
  program_id: GAMMA_PROG,
  target_amount: 500000,
  actual_received_amount: 500000,
  refunded_amount: -99999,
  status: 'PAID'
}, 'TEST');

// Corrupted record in Gamma (excess refund) -> 0
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-GAMMA-CORRUPT-2',
  program_id: GAMMA_PROG,
  target_amount: 400000,
  actual_received_amount: 400000,
  refunded_amount: 999999,
  status: 'PAID'
}, 'TEST');

// Corrupted record in Gamma (garbage string refund) -> 0
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-GAMMA-CORRUPT-3',
  program_id: GAMMA_PROG,
  target_amount: 200000,
  actual_received_amount: 200000,
  refunded_amount: 'GARBAGE_REFUND',
  status: 'PAID'
}, 'TEST');

const gammaSingle = SpreadsheetService.getProgramCollectedTotal(GAMMA_PROG, 'TEST');
const betaRecheck = SpreadsheetService.getProgramCollectedTotal(BETA_PROG, 'TEST');
const allTotalsM242 = SpreadsheetService.getAllProgramsCollectedTotals('TEST');

assert(gammaSingle === 300000,
  'Test 35m (Milestone 2.4.2): Program with multiple corrupted records isolates invalid data and yields exact valid sum (300.000)');

assert(betaRecheck === 950000 && allTotalsM242[BETA_PROG] === 950000,
  'Test 35n (Milestone 2.4.2): Data corruption in Program Gamma does NOT affect Program Beta totals');

assert(allTotalsM242[GAMMA_PROG] === gammaSingle,
  'Test 35o (Milestone 2.4.2): Batch and individual parity strictly maintained under corrupted records');

console.log('\n======================================================');
console.log('🧪 PRE-RELEASE SUITE 9: FINANCIAL INITIALIZATION & AGGREGATION PARITY');
console.log('======================================================');

// 1. Direct validation tests for null, undefined, empty string
const pairNull = SpreadsheetService.parseAndValidateFinancialPair(500000, null);
assert(pairNull.valid === false && pairNull.net_amount === 0 && pairNull.reason === 'NULL_OR_BOOLEAN',
  'Test 36a (Pre-release): parseAndValidateFinancialPair rejects null refunded_amount fail-closed with reason NULL_OR_BOOLEAN');

const pairUndefined = SpreadsheetService.parseAndValidateFinancialPair(500000, undefined);
assert(pairUndefined.valid === false && pairUndefined.net_amount === 0 && pairUndefined.reason === 'NULL_OR_BOOLEAN',
  'Test 36b (Pre-release): parseAndValidateFinancialPair rejects undefined refunded_amount fail-closed with reason NULL_OR_BOOLEAN');

const pairEmptyStr = SpreadsheetService.parseAndValidateFinancialPair(500000, '');
assert(pairEmptyStr.valid === false && pairEmptyStr.net_amount === 0 && pairEmptyStr.reason === 'EMPTY_STRING',
  'Test 36c (Pre-release): parseAndValidateFinancialPair rejects empty string refunded_amount fail-closed with reason EMPTY_STRING');

const pairEmptyStrTrim = SpreadsheetService.parseAndValidateFinancialPair(500000, '   ');
assert(pairEmptyStrTrim.valid === false && pairEmptyStrTrim.net_amount === 0 && pairEmptyStrTrim.reason === 'EMPTY_STRING',
  'Test 36d (Pre-release): parseAndValidateFinancialPair rejects whitespace-only refunded_amount fail-closed');

// 2. DonationOrderService lifecycle initialization verification
const newOrderPayload = {
  program_id: 'PROG-BEASISWA-PRE-REL',
  amount: 250000,
  donor_name: 'Donatur Pra-Rilis',
  donor_email: 'donatur.praris@example.com',
  is_anonymous: false,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'MIDTRANS',
  idempotency_key: 'IDEM-PRE-REL-001'
};

// Seed program for the order
SpreadsheetService.appendRecord(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS, {
  id: 'PROG-BEASISWA-PRE-REL',
  name: 'Program Beasiswa Pra-Rilis 2026',
  slug: 'beasiswa-pra-rilis-2026',
  category: 'PRE_RELEASE',
  target_amount: 10000000,
  is_active: true,
  status: 'ACTIVE'
}, 'TEST');

const newOrderRes = DonationOrderService.createDonationOrder(newOrderPayload, 'TEST');
assert(newOrderRes.success === true, 'Pre-release order creation succeeds');

const createdDonation = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.DONATIONS, 3, 'IDEM-PRE-REL-001', 'TEST');
assert(createdDonation !== null, 'Created donation found in sheet');
assert(createdDonation.actual_received_amount === 0,
  'Test 36e (Pre-release): New donation initializes actual_received_amount explicitly as number 0');
assert(createdDonation.refunded_amount === 0,
  'Test 36f (Pre-release): New donation initializes refunded_amount explicitly as number 0 (not null/undefined/empty)');
assert(createdDonation.status === CONFIG.DONATION_STATUS.PENDING,
  'Test 36g (Pre-release): New donation starts strictly with PENDING status');

const createdPayment = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 4, 'IDEM-PRE-REL-001', 'TEST');
assert(createdPayment !== null, 'Created payment found in sheet');
assert(createdPayment.paid_amount === 0,
  'Test 36h (Pre-release): New payment initializes paid_amount explicitly as number 0');
assert(createdPayment.refunded_amount === 0,
  'Test 36i (Pre-release): New payment initializes refunded_amount explicitly as number 0');

// 3. Defensive appendRecord default verification
const appendedDefensive = SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-DEFENSIVE-DEFAULT',
  program_id: 'PROG-BEASISWA-PRE-REL',
  target_amount: 100000,
  status: 'PENDING'
  // intentionally omitting actual_received_amount and refunded_amount
}, 'TEST');
const defensiveRow = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, 'DON-DEFENSIVE-DEFAULT', 'TEST');
assert(defensiveRow !== null && defensiveRow.actual_received_amount === 0 && defensiveRow.refunded_amount === 0,
  'Test 36j (Pre-release): SpreadsheetService.appendRecord defensively defaults omitted amounts to number 0 for Donations');

// 4. In-Sheet Aggregation with Historical Incomplete & Valid Refund Records
const DELTA_PROG = 'PROG-DELTA-HISTORICAL-AUDIT';
SpreadsheetService.appendRecord(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS, {
  id: DELTA_PROG,
  name: 'Program Audit Riwayat Historis',
  slug: 'audit-riwayat-historis',
  target_amount: 5000000,
  is_active: true,
  status: 'ACTIVE'
}, 'TEST');

// Row A: Valid donation with initial refund 0 (full 500k net)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-DELTA-VALID-01',
  program_id: DELTA_PROG,
  target_amount: 500000,
  actual_received_amount: 500000,
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');

// Row B: Valid donation with legitimate post-payment partial refund (300k - 100k = 200k net)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-DELTA-VALID-02',
  program_id: DELTA_PROG,
  target_amount: 300000,
  actual_received_amount: 300000,
  refunded_amount: 100000,
  status: 'PAID'
}, 'TEST');

// Row C: Historical legacy record with refunded_amount as empty string (fail-closed -> Rp 0)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-DELTA-LEGACY-BLANK',
  program_id: DELTA_PROG,
  target_amount: 400000,
  actual_received_amount: 400000,
  refunded_amount: '', // empty cell simulated
  status: 'PAID'
}, 'TEST');

// Row D: Corrupted legacy record with refunded_amount as null (fail-closed -> Rp 0)
// Using raw row append to bypass any object defense
const testSheet = mockSS.getSheetByName(CONFIG.SHEETS.DONATIONS);
const colsDon = SpreadsheetService.getTableColumns(CONFIG.SHEETS.DONATIONS);
const rawNullRow = new Array(colsDon.length).fill('');
rawNullRow[colsDon.indexOf('id')] = 'DON-DELTA-LEGACY-NULL';
rawNullRow[colsDon.indexOf('program_id')] = DELTA_PROG;
rawNullRow[colsDon.indexOf('target_amount')] = 250000;
rawNullRow[colsDon.indexOf('actual_received_amount')] = 250000;
rawNullRow[colsDon.indexOf('refunded_amount')] = null;
rawNullRow[colsDon.indexOf('status')] = 'PAID';
testSheet.appendRow(rawNullRow);

// Row E: Corrupted legacy record with refunded_amount as undefined (fail-closed -> Rp 0)
const rawUndefinedRow = new Array(colsDon.length).fill('');
rawUndefinedRow[colsDon.indexOf('id')] = 'DON-DELTA-LEGACY-UNDEF';
rawUndefinedRow[colsDon.indexOf('program_id')] = DELTA_PROG;
rawUndefinedRow[colsDon.indexOf('target_amount')] = 350000;
rawUndefinedRow[colsDon.indexOf('actual_received_amount')] = 350000;
rawUndefinedRow[colsDon.indexOf('refunded_amount')] = undefined;
rawUndefinedRow[colsDon.indexOf('status')] = 'PAID';
testSheet.appendRow(rawUndefinedRow);

// Expected net sum for DELTA_PROG:
// DON-DELTA-VALID-01: 500.000 - 0 = 500.000
// DON-DELTA-VALID-02: 300.000 - 100.000 = 200.000
// DON-DELTA-LEGACY-BLANK: 0 (fail-closed)
// DON-DELTA-LEGACY-NULL: 0 (fail-closed)
// DON-DELTA-LEGACY-UNDEF: 0 (fail-closed)
// Total = 700.000
const deltaSingleTotal = SpreadsheetService.getProgramCollectedTotal(DELTA_PROG, 'TEST');
assert(deltaSingleTotal === 700000,
  'Test 36k (Pre-release): Historical null, undefined, and blank refund records strictly yield Rp 0, preserving valid donations (700.000)');

const allTotalsFinal = SpreadsheetService.getAllProgramsCollectedTotals('TEST');
assert(allTotalsFinal[DELTA_PROG] === 700000,
  'Test 36l (Pre-release): getAllProgramsCollectedTotals computes exact match (700.000) for historical mixed program');

assert(allTotalsFinal[DELTA_PROG] === deltaSingleTotal,
  'Test 36m (Pre-release): Strict parity invariant between individual and batch aggregation holds with historical null/blank/valid refunds');

console.log('\n======================================================');
console.log('🧪 SPRINT 3.3.2a SUITE 10: GATEWAY AUTH, FAIL-CLOSED CHANNELS & COL-INDEX LOOKUP');
console.log('======================================================');

// E.1: create_donation without gateway_secret, wrong secret, or query secret MUST be rejected (401 UNAUTHORIZED)
const txSheetBeforeOrders = mockSS.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
const txCountBefore = txSheetBeforeOrders ? txSheetBeforeOrders.getLastRow() : 0;

const unauthCreateRes = doPost({
  parameter: { action: 'create_donation', key: mockProperties.WEBHOOK_SECRET_KEY },
  postData: {
    contents: JSON.stringify({
      program_id: 'PRG-001',
      amount: 50000,
      payment_method: 'PAYMENT_GATEWAY',
      channel_code: 'MIDTRANS',
      idempotency_key: 'idem-unauth-create-001'
    })
  }
});
const unauthCreateJson = JSON.parse(unauthCreateRes.getContent());
assert(unauthCreateJson.success === false && unauthCreateJson.statusCode === 401 && unauthCreateJson.error === 'UNAUTHORIZED',
  'Test 37a (Sprint 3.3.2a): create_donation without gateway_secret in POST body (even with URL key) is rejected 401 UNAUTHORIZED');

const wrongSecretCreateRes = doPost({
  parameter: { action: 'create_donation' },
  postData: {
    contents: JSON.stringify({
      gateway_secret: 'WRONG_SECRET_VALUE',
      program_id: 'PRG-001',
      amount: 50000,
      payment_method: 'PAYMENT_GATEWAY',
      channel_code: 'MIDTRANS',
      idempotency_key: 'idem-unauth-create-002'
    })
  }
});
const wrongSecretCreateJson = JSON.parse(wrongSecretCreateRes.getContent());
assert(wrongSecretCreateJson.success === false && wrongSecretCreateJson.statusCode === 401 && wrongSecretCreateJson.error === 'UNAUTHORIZED',
  'Test 37b (Sprint 3.3.2a): create_donation with invalid gateway_secret is rejected 401 UNAUTHORIZED');

// E.2: create_donation with valid gateway_secret succeeds
const authCreateRes = doPost({
  parameter: { action: 'create_donation' },
  postData: {
    contents: JSON.stringify({
      gateway_secret: mockProperties.WEBHOOK_SECRET_KEY,
      program_id: 'PRG-001',
      amount: 50000,
      donor_name: 'Donatur Terotentikasi',
      payment_method: 'PAYMENT_GATEWAY',
      channel_code: 'MIDTRANS',
      idempotency_key: 'idem-auth-create-003'
    })
  }
});
const authCreateJson = JSON.parse(authCreateRes.getContent());
assert(authCreateJson.success === true && authCreateJson.statusCode === 201 &&
  authCreateJson.data.donation.status === 'PENDING' && authCreateJson.data.payment.status === 'INITIATED',
  'Test 37c (Sprint 3.3.2a): create_donation with valid gateway_secret succeeds 201 as PENDING/INITIATED');

// E.3: Unknown payment_method rejected
const badMethodRes = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 50000,
  payment_method: 'CRYPTO_TRANSFER',
  channel_code: 'MIDTRANS',
  idempotency_key: 'idem-bad-method-001'
}, 'TEST', BASE_TIME);
assert(badMethodRes.success === false && badMethodRes.statusCode === 400 && badMethodRes.error === 'INVALID_PAYMENT_METHOD',
  'Test 37d (Sprint 3.3.2a): Unknown payment_method is rejected 400 INVALID_PAYMENT_METHOD');

// E.4: Unknown or unconfigured channel_code rejected fail-closed (even when hasRealAccount=true on BRI)
const badGatewayChannelRes = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 50000,
  payment_method: 'PAYMENT_GATEWAY',
  channel_code: 'UNKNOWN_GW',
  idempotency_key: 'idem-bad-gw-chan-001'
}, 'TEST', BASE_TIME);
assert(badGatewayChannelRes.success === false && badGatewayChannelRes.error === 'INVALID_CHANNEL_CODE',
  'Test 37e (Sprint 3.3.2a): Unknown channel_code on PAYMENT_GATEWAY is rejected INVALID_CHANNEL_CODE');

const badBankChannelRes = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 50000,
  payment_method: 'MANUAL_BANK_TRANSFER',
  channel_code: 'UNKNOWN_BANK',
  idempotency_key: 'idem-bad-bank-chan-001'
}, 'TEST', BASE_TIME);
assert(badBankChannelRes.success === false && badBankChannelRes.error === 'INVALID_CHANNEL_CODE',
  'Test 37f (Sprint 3.3.2a): Unknown bank channel_code is rejected INVALID_CHANNEL_CODE');

// BRI has hasRealAccount: true in Config.gs, yet BANK_TRANSFER_ACCOUNTS is empty -> MUST fail closed!
const briUnconfiguredRes = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 50000,
  payment_method: 'MANUAL_BANK_TRANSFER',
  channel_code: 'BRI',
  idempotency_key: 'idem-bri-unconfigured-001'
}, 'TEST', BASE_TIME);
assert(briUnconfiguredRes.success === false && briUnconfiguredRes.error === 'BANK_CHANNEL_UNAVAILABLE',
  'Test 37g (Sprint 3.3.2a): BRI fails closed BANK_CHANNEL_UNAVAILABLE without official account config despite hasRealAccount=true');

// Disabled bank channel also fails closed
mockProperties.BANK_TRANSFER_ACCOUNTS = JSON.stringify({
  BRI: { enabled: false, account_number: 'UNIT-TEST-REF-ONLY', account_holder: 'Unit Test Org' }
});
const briDisabledRes = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 50000,
  payment_method: 'MANUAL_BANK_TRANSFER',
  channel_code: 'BRI',
  idempotency_key: 'idem-bri-disabled-001'
}, 'TEST', BASE_TIME);
assert(briDisabledRes.success === false && briDisabledRes.error === 'BANK_CHANNEL_UNAVAILABLE',
  'Test 37h (Sprint 3.3.2a): Disabled bank channel fails closed BANK_CHANNEL_UNAVAILABLE');

// E.5 & E.6: Configured MANUAL_BANK_TRANSFER creates PENDING/INITIATED INV/... order with 0 Transactions rows
mockProperties.BANK_TRANSFER_ACCOUNTS = JSON.stringify({
  BRI: { enabled: true, account_number: 'UNIT-TEST-REF-ONLY', account_holder: 'Unit Test Org' }
});
const bankOrderRes = DonationOrderService.createDonationOrder({
  program_id: 'PRG-001',
  amount: 75000,
  donor_name: 'Donatur Bank Manual',
  payment_method: 'MANUAL_BANK_TRANSFER',
  channel_code: 'BRI',
  idempotency_key: 'idem-bank-valid-001'
}, 'TEST', BASE_TIME);
delete mockProperties.BANK_TRANSFER_ACCOUNTS;

assert(bankOrderRes.success === true && bankOrderRes.statusCode === 201 &&
  bankOrderRes.data.payment.payment_number.indexOf('INV/') === 0 &&
  bankOrderRes.data.donation.status === 'PENDING' &&
  bankOrderRes.data.payment.status === 'INITIATED',
  'Test 37i (Sprint 3.3.2a): MANUAL_BANK_TRANSFER order starts strictly as PENDING/INITIATED with INV/... number');

const txSheetAfterOrders = mockSS.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
const txCountAfter = txSheetAfterOrders ? txSheetAfterOrders.getLastRow() : 0;
assert(txCountAfter === txCountBefore,
  'Test 37j (Sprint 3.3.2a): Zero CREDIT transactions added to Transactions sheet when orders are created');

// E.7: check_payment_status finds INV/... via real SpreadsheetService 1-based column 3 (payment_number)
const bankOrderNumber = bankOrderRes.data.payment.payment_number;
const statusGetRes = doGet({ parameter: { action: 'check_payment_status', order_id: bankOrderNumber } });
const statusGetJson = JSON.parse(statusGetRes.getContent());
assert(statusGetJson.success === true && statusGetJson.statusCode === 200 &&
  statusGetJson.order_id === bankOrderNumber &&
  statusGetJson.payment_id === bankOrderRes.data.payment.id &&
  statusGetJson.payment_status === 'INITIATED' &&
  statusGetJson.donation_status === 'PENDING' &&
  statusGetJson.method_type === 'MANUAL_BANK_TRANSFER',
  'Test 37k (Sprint 3.3.2a): doGet check_payment_status finds INV/... using real 1-based column 3 (payment_number)');

console.log('\n======================================================');
console.log(`🏁 COMPLETE TEST RUNNER SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

if (failed > 0) {
  process.exit(1);
}
