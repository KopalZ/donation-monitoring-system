/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * test_program_service.js - Automated Unit Tests for Milestone 2.2:
 * - Program & Public Catalog Read-Only Service (ProgramService.gs)
 * - Public API Routing in Code.gs (action=programs, action=program_detail)
 * - Collected Amount & Progress Percentage Aggregation
 * - Strict Privacy Boundary & Recent Donors Serialization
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
const emptySS = createMockSpreadsheet();
const mockProperties = {
  WEBHOOK_SECRET_KEY: 'test_secret_123',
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
    openById: (id) => {
      if (id === 'EMPTY_SHEET_ID') return emptySS;
      return mockSS;
    },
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
      hasLock: () => false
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
loadGs('Code.gs');

const CONFIG = sandbox.CONFIG;
const SpreadsheetService = sandbox.SpreadsheetService;
const ProgramService = sandbox.ProgramService;
const doGet = sandbox.doGet;

// Pre-test setup: Initialize extended 9 tabs on mockSS
SpreadsheetService.setupExtendedDatabase('TEST');

console.log('\n======================================================');
console.log('🧪 MILESTONE 2.2 SUITE 1: PUBLIC PROGRAM CATALOG');
console.log('======================================================');

// 1. Daftar program aktif
const activePrograms = ProgramService.getPrograms('TEST');
assert(Array.isArray(activePrograms) && activePrograms.length >= 3,
  'Test 1: getPrograms returns array of seeded active programs');

// 2. Program tidak aktif tidak tampil di katalog publik
SpreadsheetService.appendRecord(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS, {
  id: 'PRG-INACTIVE',
  code: 'INACT',
  title: 'Program Tidak Aktif',
  slug: 'program-tidak-aktif',
  target_amount: 10000000,
  is_active: false
}, 'TEST');

const programsAfterInactive = ProgramService.getPrograms('TEST');
const hasInactive = programsAfterInactive.some(p => p.id === 'PRG-INACTIVE');
assert(hasInactive === false, 'Test 2: Inactive program (is_active: false) does NOT appear in public catalog');

// 3. Detail berdasarkan ID
const detailById = ProgramService.getProgramById('PRG-001', 'TEST');
assert(detailById !== null && detailById.id === 'PRG-001' && detailById.slug === 'bantuan-ukt-mahasiswa-dhuafa-2026',
  'Test 3: getProgramById fetches correct program details');

// 4. Detail berdasarkan slug
const detailBySlug = ProgramService.getProgramBySlug('bantuan-ukt-mahasiswa-dhuafa-2026', 'TEST');
assert(detailBySlug !== null && detailBySlug.id === 'PRG-001',
  'Test 4: getProgramBySlug matches program by slug');

// 5. ID/slug tidak ditemukan atau non-aktif
const notFoundId = ProgramService.getProgramById('PRG-NONEXISTENT', 'TEST');
assert(notFoundId === null, 'Test 5a: getProgramById returns null for nonexistent ID');

const notFoundSlug = ProgramService.getProgramBySlug('slug-nonexistent', 'TEST');
assert(notFoundSlug === null, 'Test 5b: getProgramBySlug returns null for nonexistent slug');

const inactiveDetail = ProgramService.getProgramById('PRG-INACTIVE', 'TEST');
assert(inactiveDetail === null, 'Test 5c: Inactive program returns null on detail lookup');

// 6. Spreadsheet kosong
mockProperties.SPREADSHEET_ID_TEST = 'EMPTY_SHEET_ID';
const emptyPrograms = ProgramService.getPrograms('TEST');
assert(Array.isArray(emptyPrograms) && emptyPrograms.length === 0,
  'Test 6a: getPrograms on empty spreadsheet returns empty array []');

const emptyDetail = ProgramService.getProgramById('PRG-001', 'TEST');
assert(emptyDetail === null, 'Test 6b: getProgramById on empty spreadsheet returns null');
mockProperties.SPREADSHEET_ID_TEST = 'MOCK_TEST_SPREADSHEET_ID';


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.2 SUITE 2: FUND AGGREGATION & PROGRESS');
console.log('======================================================');

// Setup program PRG-CALC-TEST
SpreadsheetService.appendRecord(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS, {
  id: 'PRG-CALC-TEST',
  code: 'CALC',
  title: 'Program Kalkulasi Dana',
  slug: 'program-kalkulasi-dana',
  target_amount: 10000000, // Rp 10.000.000 target
  is_active: true
}, 'TEST');

// Append PAID donation: Rp 2.500.000
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-CALC-01',
  program_id: 'PRG-CALC-TEST',
  target_amount: 2500000,
  actual_received_amount: 2500000,
  refunded_amount: 0,
  status: 'PAID'
}, 'TEST');

// Append PARTIAL donation: Rp 500.000 (target 1M, received 500k)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-CALC-02',
  program_id: 'PRG-CALC-TEST',
  target_amount: 1000000,
  actual_received_amount: 500000,
  refunded_amount: 0,
  status: 'PARTIAL'
}, 'TEST');

// 7. Perhitungan collected_amount
const calcProg = ProgramService.getProgramById('PRG-CALC-TEST', 'TEST');
assert(calcProg.collected_amount === 3000000,
  'Test 7: collected_amount correctly sums verified actual amount (2.500.000 + 500.000 = 3.000.000)');

// 8. Target nol/kosong
SpreadsheetService.appendRecord(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS, {
  id: 'PRG-ZERO-TARGET',
  code: 'ZERO',
  title: 'Program Target Nol',
  slug: 'program-target-nol',
  target_amount: 0,
  is_active: true
}, 'TEST');

const zeroTargetProg = ProgramService.getProgramById('PRG-ZERO-TARGET', 'TEST');
assert(zeroTargetProg.target_amount === 0 && zeroTargetProg.progress_percentage === 0,
  'Test 8: Zero/empty target_amount does not produce NaN/Infinity, returns progress 0%');

// 9. Persentase progress
// 3.000.000 / 10.000.000 = 30.00%
assert(calcProg.progress_percentage === 30,
  'Test 9: progress_percentage computed accurately (30%)');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.2 SUITE 3: RECENT DONORS & PRIVACY BOUNDARIES');
console.log('======================================================');

const baseTime = 1700000000000;
const HOUR = 3600000;

// Setup Donors in Donors tab
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONORS, {
  id: 'DNR-ALUMNI-01',
  full_name: 'Dr. Ahmad Hidayat',
  email: 'ahmad.hidayat@secret.com',
  phone: '081234567890',
  is_alumni: true,
  student_id_number: '1901234',
  is_anonymous: false
}, 'TEST');

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONORS, {
  id: 'DNR-PUBLIC-02',
  full_name: 'Siti Rahmawati',
  email: 'siti.rahmawati@private.org',
  phone: '089876543210',
  is_alumni: false,
  is_anonymous: false
}, 'TEST');

SpreadsheetService.appendRecord(CONFIG.SHEETS.DONORS, {
  id: 'DNR-ANON-03',
  full_name: 'Budi Santoso Rahasia',
  email: 'budi.rahasia@hidden.com',
  phone: '081122334455',
  is_alumni: true,
  is_anonymous: true // Profile-level anonymous!
}, 'TEST');

// Setup Donations for PRG-CALC-TEST
// Donasi 1: Anonim eksplisit di donasi
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-REC-01',
  program_id: 'PRG-CALC-TEST',
  donor_id: 'DNR-PUBLIC-02',
  actual_received_amount: 150000,
  status: 'PAID',
  is_anonymous: true, // Anonymous on this donation
  message_doa: 'Semoga berkah untuk adik mahasiswa.',
  is_message_public: true,
  message_moderation_status: 'APPROVED',
  paid_at: new Date(baseTime - 1 * HOUR).toISOString()
}, 'TEST');

// Donasi 2: Publik dengan alumni
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-REC-02',
  program_id: 'PRG-CALC-TEST',
  donor_id: 'DNR-ALUMNI-01',
  actual_received_amount: 500000,
  status: 'PAID',
  is_anonymous: false,
  message_doa: 'Sukses selalu almamater tercinta UPI.',
  is_message_public: true,
  message_moderation_status: 'APPROVED',
  paid_at: new Date(baseTime - 2 * HOUR).toISOString()
}, 'TEST');

// Donasi 3: Donatur dengan profil anonim
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-REC-03',
  program_id: 'PRG-CALC-TEST',
  donor_id: 'DNR-ANON-03',
  actual_received_amount: 250000,
  status: 'PAID',
  is_anonymous: false, // Donation not marked anon, but donor profile is anonymous!
  message_doa: 'Titip doa kelancaran rezeki.',
  is_message_public: true,
  message_moderation_status: 'APPROVED',
  paid_at: new Date(baseTime - 3 * HOUR).toISOString()
}, 'TEST');

// Donasi 4: Pesan doa privat (is_message_public: false)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-REC-04',
  program_id: 'PRG-CALC-TEST',
  donor_id: 'DNR-PUBLIC-02',
  actual_received_amount: 100000,
  status: 'PAID',
  is_anonymous: false,
  message_doa: 'Pesan khusus pengurus jangan diumumkan.',
  is_message_public: false,
  message_moderation_status: 'APPROVED',
  paid_at: new Date(baseTime - 4 * HOUR).toISOString()
}, 'TEST');

// Donasi 5: Pesan doa belum disetujui (PENDING_REVIEW)
SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, {
  id: 'DON-REC-05',
  program_id: 'PRG-CALC-TEST',
  donor_id: 'DNR-ALUMNI-01',
  actual_received_amount: 200000,
  status: 'PAID',
  is_anonymous: false,
  message_doa: 'Doa dengan nomor kontak 081234567890.',
  is_message_public: true,
  message_moderation_status: 'PENDING_REVIEW',
  paid_at: new Date(baseTime - 5 * HOUR).toISOString()
}, 'TEST');

const recentDonors = ProgramService.getRecentDonorsForProgram('PRG-CALC-TEST', { limit: 10, nowMs: baseTime }, 'TEST');

// 10. Donatur anonim
const anonDonation = recentDonors.find(d => d.amount === 150000);
assert(anonDonation && anonDonation.display_name === 'Anonim',
  'Test 10: Donation marked is_anonymous: true displays "Anonim"');

// 10b. Fallback donatur dengan nama kosong/null pada non-anonim
const fallbackTest = ProgramService.serializeRecentDonors([
  {
    id: 'DON-FALLBACK',
    status: 'PAID',
    actual_received_amount: 100000,
    refunded_amount: 0,
    donor_id: '',
    donor_name: '',
    is_anonymous: false
  }
], {});
assert(fallbackTest.length === 1 && fallbackTest[0].display_name === 'Anonim',
  'Test 10b: Empty/null donor name safely falls back to "Anonim" without leaking data');

// 11. Donatur dengan nama publik
const namedDonation = recentDonors.find(d => d.amount === 500000);
assert(namedDonation && namedDonation.display_name === 'Dr. Ahmad Hidayat' && namedDonation.is_alumni === true,
  'Test 11: Non-anonymous donor displays full name and is_alumni status');

// 12. Donatur dengan nama tidak boleh dipublikasikan (profil anonim)
const profileAnonDonation = recentDonors.find(d => d.amount === 250000);
assert(profileAnonDonation && profileAnonDonation.display_name === 'Anonim',
  'Test 12: Donor with anonymous profile displays "Anonim" even if donation flag was false');

// 13. Pesan doa public dan approved
assert(namedDonation && namedDonation.message_doa === 'Sukses selalu almamater tercinta UPI.',
  'Test 13: Public & APPROVED message_doa is displayed');

// 14. Pesan doa private
const privateMsgDonation = recentDonors.find(d => d.amount === 100000);
assert(privateMsgDonation && privateMsgDonation.message_doa === '',
  'Test 14: Private message_doa (is_message_public: false) is hidden (empty string)');

// 15. Pesan doa belum dimoderasi
const pendingMsgDonation = recentDonors.find(d => d.amount === 200000);
assert(pendingMsgDonation && pendingMsgDonation.message_doa === '',
  'Test 15: Unapproved/Pending message_doa (PENDING_REVIEW) is hidden (empty string)');

// 16. Tidak ada PII pada response
let hasPii = false;
for (const donor of recentDonors) {
  if (donor.email || donor.phone || donor.student_id_number || donor.user_id || donor.idempotency_key) {
    hasPii = true;
    break;
  }
}
assert(hasPii === false,
  'Test 16: Zero PII leaked: email, phone, student_id_number, user_id are strictly excluded');

// 17. Batas jumlah recent donors
const limitedDonors = ProgramService.getRecentDonorsForProgram('PRG-CALC-TEST', { limit: 2, nowMs: baseTime }, 'TEST');
assert(limitedDonors.length === 2,
  'Test 17: Limit parameter strictly respected (limit 2 returns 2 items)');

// 18. Urutan donatur terbaru
// Should be sorted: DON-REC-01 (1h ago), DON-REC-02 (2h ago), DON-REC-03 (3h ago)...
assert(recentDonors[0].amount === 150000 && recentDonors[1].amount === 500000,
  'Test 18: Recent donors are chronologically sorted descending by latest time');


console.log('\n======================================================');
console.log('🧪 MILESTONE 2.2 SUITE 4: DATA IMMUTABILITY & ROUTING');
console.log('======================================================');

// 19. Tidak ada mutasi data selama GET
const donSheet = mockSS.getSheetByName(CONFIG.SHEETS.DONATIONS);
const rowsBefore = donSheet.getLastRow();
ProgramService.getPrograms('TEST');
ProgramService.getProgramById('PRG-CALC-TEST', 'TEST');
ProgramService.getProgramBySlug('program-kalkulasi-dana', 'TEST');
const rowsAfter = donSheet.getLastRow();
assert(rowsBefore === rowsAfter,
  'Test 19: Zero data mutation during read-only service execution (row count preserved)');

// 20. Error handling & Code.gs Routing
// A. GET ?action=programs
const resPrograms = doGet({ parameter: { action: 'programs' } });
const jsonPrograms = JSON.parse(resPrograms.getContent());
assert(jsonPrograms.success === true && Array.isArray(jsonPrograms.data) && jsonPrograms.count > 0,
  'Test 20a: doGet action=programs returns HTTP 200 with catalog array');

// B. GET ?action=program_detail (valid by ID)
const resDetailId = doGet({ parameter: { action: 'program_detail', id: 'PRG-CALC-TEST' } });
const jsonDetailId = JSON.parse(resDetailId.getContent());
assert(jsonDetailId.success === true && jsonDetailId.data.id === 'PRG-CALC-TEST',
  'Test 20b: doGet action=program_detail by ID returns HTTP 200 with details');

// C. GET ?action=program_detail (valid by slug)
const resDetailSlug = doGet({ parameter: { action: 'program_detail', slug: 'program-kalkulasi-dana' } });
const jsonDetailSlug = JSON.parse(resDetailSlug.getContent());
assert(jsonDetailSlug.success === true && jsonDetailSlug.data.id === 'PRG-CALC-TEST',
  'Test 20c: doGet action=program_detail by slug returns HTTP 200 with details');

// D. GET ?action=program_detail without ID or slug -> 400 Bad Request
const resDetailMissing = doGet({ parameter: { action: 'program_detail' } });
const jsonDetailMissing = JSON.parse(resDetailMissing.getContent());
assert(jsonDetailMissing.success === false && jsonDetailMissing.error === 'BAD_REQUEST',
  'Test 20d: doGet action=program_detail without parameter returns 400 BAD_REQUEST');

// E. GET ?action=program_detail with unknown ID -> 404 Not Found
const resDetailNotFound = doGet({ parameter: { action: 'program_detail', id: 'PRG-UNKNOWN-999' } });
const jsonDetailNotFound = JSON.parse(resDetailNotFound.getContent());
assert(jsonDetailNotFound.success === false && jsonDetailNotFound.error === 'NOT_FOUND',
  'Test 20e: doGet action=program_detail with unknown ID returns 404 NOT_FOUND');

// F. formatTimeAgo coverage
assert(ProgramService.formatTimeAgo(new Date(baseTime - 30000), baseTime) === 'Baru saja',
  'Test 20f: formatTimeAgo < 60s returns "Baru saja"');
assert(ProgramService.formatTimeAgo(new Date(baseTime - 120000), baseTime) === '2 menit yang lalu',
  'Test 20g: formatTimeAgo < 60m returns "X menit yang lalu"');
assert(ProgramService.formatTimeAgo(new Date(baseTime - 7200000), baseTime) === '2 jam yang lalu',
  'Test 20h: formatTimeAgo < 24h returns "X jam yang lalu"');
assert(ProgramService.formatTimeAgo(new Date(baseTime - 172800000), baseTime) === '2 hari yang lalu',
  'Test 20i: formatTimeAgo < 30d returns "X hari yang lalu"');

console.log('\n======================================================');
console.log(`🏁 MILESTONE 2.2 SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

if (failed > 0) {
  process.exit(1);
}
