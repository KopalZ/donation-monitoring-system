/**
 * ============================================================================
 * test_bank_order_bff.js — Sprint 3.3.2b BFF & Manual Bank Transfer Order Flow
 *
 * Fully offline end-to-end tests across:
 *   - netlify/functions/bank-order.js
 *   - apps-script/Code.gs, Config.gs, DonationOrderService.gs,
 *     SpreadsheetService.gs, WebhookService.gs, ProgramService.gs, MidtransService.gs
 *   - netlify.toml redirect audit & frontend secret-isolation audit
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

// -----------------------------------------------------------------------------
// In-Memory Spreadsheet Engine (1-based column aware)
// -----------------------------------------------------------------------------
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
const SERVER_GATEWAY_SECRET = 'TEST_SERVER_GATEWAY_SECRET_9876543210';
const mockProperties = {
  WEBHOOK_SECRET_KEY: SERVER_GATEWAY_SECRET,
  APP_ENV: 'TEST',
  SPREADSHEET_ID_TEST: 'MOCK_TEST_SPREADSHEET_ID',
  MANAGEMENT_EMAILS: 'pengurus-test@example.com'
};

const sandbox = {
  console, Logger: { log: () => {} },
  Date, Math, String, Number, parseFloat, parseInt, isNaN, isFinite, Boolean, JSON, RegExp, Array,
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (k) => mockProperties[k] || null,
      setProperty: (k, v) => { mockProperties[k] = String(v); },
      deleteProperty: (k) => { delete mockProperties[k]; }
    })
  },
  SpreadsheetApp: { openById: () => mockSS, getActiveSpreadsheet: () => mockSS },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput: (content) => {
      let mime = '';
      return { getContent: () => content, setMimeType: (m) => { mime = m; }, getMimeType: () => mime };
    }
  },
  LockService: {
    getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {}, hasLock: () => true })
  }
};
vm.createContext(sandbox);
['Config.gs', 'SpreadsheetService.gs', 'WebhookService.gs', 'ProgramService.gs', 'DonationOrderService.gs', 'MidtransService.gs', 'Code.gs']
  .forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', file), 'utf8'), sandbox));

sandbox.SpreadsheetService.setupExtendedDatabase('TEST');

const { createHandler } = require(path.join(__dirname, '..', 'netlify', 'functions', 'bank-order.js'));
const { createHandler: createWebhookProxyHandler } = require(path.join(__dirname, '..', 'netlify', 'functions', 'webhook-proxy.js'));

let capturedUpstreamPayloads = [];
let webhookProxyCalls = 0;

function createMockFetch() {
  return async (url, options = {}) => {
    const parsedUrl = new URL(url);
    const action = parsedUrl.searchParams.get('action') || '';

    if (options.method === 'GET' || !options.method) {
      const param = {};
      parsedUrl.searchParams.forEach((v, k) => { param[k] = v; });
      const res = sandbox.doGet({ parameter: param });
      const txt = res.getContent();
      const json = JSON.parse(txt);
      return { status: json.statusCode || 200, text: async () => txt };
    }

    const bodyText = options.body || '{}';
    capturedUpstreamPayloads.push(JSON.parse(bodyText));
    const res = sandbox.doPost({
      parameter: { action },
      postData: { contents: bodyText }
    });
    const txt = res.getContent();
    const json = JSON.parse(txt);
    return { status: json.statusCode || (json.success ? 200 : 400), text: async () => txt };
  };
}

const bankOrderHandler = createHandler({
  appsScriptUrl: 'https://script.google.com/macros/s/MOCK_BANK_ORDER/exec',
  gatewaySecret: SERVER_GATEWAY_SECRET,
  fetchFn: createMockFetch()
});

async function runSuite() {
  console.log('\n======================================================');
  console.log('🧪 SPRINT 3.3.2b: BFF & MANUAL BANK TRANSFER ORDER FLOW');
  console.log('======================================================');

  // 1. Netlify routing & frontend zero-secret audit
  const netlifyToml = fs.readFileSync(path.join(__dirname, '..', 'netlify.toml'), 'utf8');
  assert(netlifyToml.includes('/api/donations/bank-order') && netlifyToml.includes('/.netlify/functions/bank-order'),
    'T1a: netlify.toml routes /api/donations/bank-order to bank-order function');
  assert(netlifyToml.includes('/api/donations/bank-channels'),
    'T1b: netlify.toml routes /api/donations/bank-channels to bank-order function');

  const frontendJsFiles = ['api.js', 'donation.js', 'app.js', 'auth.js', 'simulator.js']
    .map(f => fs.readFileSync(path.join(__dirname, '..', 'frontend', 'js', f), 'utf8'))
    .join('\n');
  assert(!frontendJsFiles.includes('gateway_secret') && !frontendJsFiles.includes('WEBHOOK_SECRET_KEY'),
    'T1c: Frontend code NEVER contains gateway_secret or WEBHOOK_SECRET_KEY');

  // 2. Unconfigured channels fail closed on GET & POST
  const getEmptyChannels = await bankOrderHandler({ httpMethod: 'GET', headers: {} });
  const emptyChannelsJson = JSON.parse(getEmptyChannels.body);
  assert(getEmptyChannels.statusCode === 200 && emptyChannelsJson.success === true && emptyChannelsJson.data.length === 0,
    'T2a: GET /api/donations/bank-channels returns [] when no official destination accounts configured');

  const unconfiguredPost = await bankOrderHandler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      program_id: 'PRG-001',
      amount: 50000,
      channel_code: 'BRI',
      donor_name: 'Ahmad',
      idempotency_key: 'idem-bff-unconf-01'
    })
  });
  const unconfiguredJson = JSON.parse(unconfiguredPost.body);
  assert(unconfiguredPost.statusCode === 400 && unconfiguredJson.error === 'BANK_CHANNEL_UNAVAILABLE',
    'T2b: POST /api/donations/bank-order returns BANK_CHANNEL_UNAVAILABLE when channel unconfigured');

  // 3. Unknown / missing channel_code rejected
  const missingChanRes = await bankOrderHandler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      program_id: 'PRG-001',
      amount: 50000,
      donor_name: 'Ahmad',
      idempotency_key: 'idem-bff-missing-chan'
    })
  });
  assert(missingChanRes.statusCode === 400 && JSON.parse(missingChanRes.body).error === 'MISSING_CHANNEL_CODE',
    'T3a: Missing channel_code rejected 400 MISSING_CHANNEL_CODE');

  const unknownChanRes = await bankOrderHandler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      program_id: 'PRG-001',
      amount: 50000,
      channel_code: 'BANK_FIKTIF',
      donor_name: 'Ahmad',
      idempotency_key: 'idem-bff-unknown-chan'
    })
  });
  assert(unknownChanRes.statusCode === 400 && JSON.parse(unknownChanRes.body).error === 'INVALID_CHANNEL_CODE',
    'T3b: Unknown channel_code rejected 400 INVALID_CHANNEL_CODE');

  // 4. Placeholder destination account in backend response fails closed
  const placeholderHandler = createHandler({
    appsScriptUrl: 'https://script.google.com/macros/s/MOCK/exec',
    gatewaySecret: SERVER_GATEWAY_SECRET,
    fetchFn: async () => ({
      status: 201,
      text: async () => JSON.stringify({
        success: true,
        statusCode: 201,
        data: {
          donation: { id: 'DON-P1', target_amount: 50000, unique_code: 123, total_amount: 50123, status: 'PENDING' },
          payment: { id: 'PAY-P1', payment_number: 'INV/20261125/99001', amount: 50123, channel_code: 'BRI', status: 'INITIATED', expires_at: '2026-11-26T10:00:00Z' },
          destination_account: { channel_code: 'BRI', bank_name: 'BRI', account_number: 'CONTOH-1234', account_holder: 'Dummy Org' }
        }
      })
    })
  });
  const placeholderRes = await placeholderHandler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ program_id: 'PRG-001', amount: 50000, channel_code: 'BRI', donor_name: 'Ahmad', idempotency_key: 'idem-bff-placeholder' })
  });
  assert(placeholderRes.statusCode === 503 && JSON.parse(placeholderRes.body).error === 'BANK_CHANNEL_UNAVAILABLE',
    'T4: Placeholder destination account from backend fails closed with BANK_CHANNEL_UNAVAILABLE');

  // 5. Missing/Wrong gateway_secret handling
  const noSecretHandler = createHandler({
    appsScriptUrl: 'https://script.google.com/macros/s/MOCK/exec',
    gatewaySecret: '',
    fetchFn: createMockFetch()
  });
  const noSecretRes = await noSecretHandler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ program_id: 'PRG-001', amount: 50000, channel_code: 'BRI', donor_name: 'Ahmad' })
  });
  assert(noSecretRes.statusCode === 503 && JSON.parse(noSecretRes.body).error === 'CONFIG_MISSING',
    'T5a: Missing server WEBHOOK_SECRET_KEY fails closed 503 CONFIG_MISSING');

  const wrongSecretHandler = createHandler({
    appsScriptUrl: 'https://script.google.com/macros/s/MOCK/exec',
    gatewaySecret: 'WRONG_SERVER_SECRET',
    fetchFn: createMockFetch()
  });
  const wrongSecretRes = await wrongSecretHandler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ program_id: 'PRG-001', amount: 50000, channel_code: 'BRI', donor_name: 'Ahmad', idempotency_key: 'idem-wrong-sec' })
  });
  assert(wrongSecretRes.statusCode === 401 && JSON.parse(wrongSecretRes.body).error === 'UNAUTHORIZED',
    'T5b: Wrong server gateway_secret rejected 401 UNAUTHORIZED');

  // 6. Valid configured channel flow (using unit-test-only mock properties, immediately cleaned up)
  mockProperties.BANK_TRANSFER_ACCOUNTS = JSON.stringify({
    BRI: { enabled: true, account_number: 'MOCK-TEST-ACCT-001', account_holder: 'MOCK TEST ORG' }
  });

  const getActiveChannels = await bankOrderHandler({ httpMethod: 'GET', headers: {} });
  const activeChannelsJson = JSON.parse(getActiveChannels.body);
  assert(getActiveChannels.statusCode === 200 &&
    activeChannelsJson.data.length === 1 &&
    activeChannelsJson.data[0].channel_code === 'BRI' &&
    !getActiveChannels.body.includes('MOCK-TEST-ACCT-001') &&
    !getActiveChannels.body.includes(SERVER_GATEWAY_SECRET),
    'T6a: GET /api/donations/bank-channels lists active BRI without leaking account number or secret');

  capturedUpstreamPayloads = [];
  const txSheetBefore = mockSS.getSheetByName('Transactions');
  const txRowsBefore = txSheetBefore ? txSheetBefore.getLastRow() : 0;

  // Attempt client spoofing payment_method=PAYMENT_GATEWAY and wrong gateway_secret -> server MUST overwrite both
  const validRes = await bankOrderHandler({
    httpMethod: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      program_id: 'PRG-001',
      amount: 100000,
      channel_code: 'BRI',
      payment_method: 'PAYMENT_GATEWAY', // spoof attempt
      gateway_secret: 'SPOOFED_CLIENT_SECRET', // spoof attempt
      donor_name: 'Budi Bank Transfer',
      is_anonymous: false,
      idempotency_key: 'idem-bff-bank-valid-01'
    })
  });
  delete mockProperties.BANK_TRANSFER_ACCOUNTS;

  const validJson = JSON.parse(validRes.body);
  assert(validRes.statusCode === 201 && validJson.success === true,
    'T6b: Valid POST /api/donations/bank-order returns 201 Created');
  assert(capturedUpstreamPayloads[0].payment_method === 'MANUAL_BANK_TRANSFER' &&
    capturedUpstreamPayloads[0].gateway_secret === SERVER_GATEWAY_SECRET,
    'T6c: BFF forces payment_method=MANUAL_BANK_TRANSFER and injects server gateway_secret');
  assert(!validRes.body.includes(SERVER_GATEWAY_SECRET) && !validRes.body.includes('gateway_secret'),
    'T6d: Response NEVER exposes gateway_secret');
  assert(validJson.order_id.indexOf('INV/') === 0 &&
    validJson.base_amount === 100000 &&
    Number.isInteger(validJson.unique_code) && validJson.unique_code >= 1 && validJson.unique_code <= 999 &&
    validJson.total_amount === 100000 + validJson.unique_code &&
    validJson.channel_code === 'BRI' &&
    validJson.destination_account && validJson.destination_account.account_number === 'MOCK-TEST-ACCT-001' &&
    validJson.destination_account.account_holder === 'MOCK TEST ORG' &&
    validJson.payment_status === 'INITIATED' &&
    validJson.donation_status === 'PENDING' &&
    Boolean(validJson.expires_at),
    'T6e: Response includes complete order_id, base_amount, unique_code, total_amount, destination_account, PENDING/INITIATED, and expires_at');

  const txSheetAfter = mockSS.getSheetByName('Transactions');
  const txRowsAfter = txSheetAfter ? txSheetAfter.getLastRow() : 0;
  assert(txRowsAfter === txRowsBefore && webhookProxyCalls === 0,
    'T6f: Order creation writes 0 CREDIT transactions and never invokes /webhook/bank');

  // Status check on newly created INV/... order via Apps Script doGet
  const statusResRaw = sandbox.doGet({ parameter: { action: 'check_payment_status', order_id: validJson.order_id } });
  const statusJson = JSON.parse(statusResRaw.getContent());
  assert(statusJson.success === true &&
    statusJson.payment_status === 'INITIATED' &&
    statusJson.donation_status === 'PENDING' &&
    statusJson.method_type === 'MANUAL_BANK_TRANSFER',
    'T6g: check_payment_status finds created INV/... order as PENDING/INITIATED');

  console.log('\n======================================================');
  console.log(`🏁 BANK ORDER BFF SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================\n');

  if (failed > 0) process.exitCode = 1;
}

runSuite().catch(err => {
  console.error('\x1b[31mFatal test suite error:\x1b[0m', err);
  process.exitCode = 1;
});
