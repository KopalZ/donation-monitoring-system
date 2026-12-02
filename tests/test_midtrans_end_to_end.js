/**
 * ============================================================================
 * test_midtrans_end_to_end.js
 * End-to-End Integration and Frontend Flow Tests for Midtrans Sandbox
 *
 * Fully offline test suite:
 *   - No live Midtrans account or network calls required
 *   - In-memory Google Sheets database mock
 *   - In-memory Netlify BFF handlers (midtrans-snap.js & midtrans-webhook.js)
 *   - Frontend mock validation
 *
 * Verifies the complete lifecycle:
 *   Donatur mengisi formulir
 *   → Backend membuat order
 *   → Snap token diterbitkan
 *   → Webhook diverifikasi
 *   → Status pembayaran diperbarui (Payments + Donations tabs)
 *   → Transaksi masuk ke dataset & dashboard
 *   → Notifikasi diproses sesuai konfigurasi lingkungan (fail-closed/safe)
 * ============================================================================
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passed = 0;
let failed = 0;
const SUITE_NAME = 'Midtrans Sandbox End-to-End & Integration Suite';

function assert(condition, testName, detail = '') {
  if (condition) {
    console.log(`  \x1b[32m✔ PASS:\x1b[0m ${testName}`);
    passed++;
  } else {
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${testName}${detail ? ' → ' + detail : ''}`);
    failed++;
  }
}

function section(name) {
  console.log(`\n\x1b[36m── ${name} ──\x1b[0m`);
}

const TEST_SERVER_KEY = 'SB-Mid-server-TEST_SANDBOX_SECRET_123';
const TEST_CLIENT_KEY = 'SB-Mid-client-TEST_SANDBOX_PUBLIC_123';
const UPSTREAM_SECRET = 'upstream-gateway-secret-32-chars-ok!';

function computeMidtransSignature(orderId, statusCode, grossAmount, serverKey) {
  const raw = String(orderId) + String(statusCode) + String(grossAmount) + String(serverKey);
  return crypto.createHash('sha512').update(raw, 'utf8').digest('hex');
}

// ─────────────────────────────────────────────────────────────────────────────
// Setup Apps Script VM Environment
// ─────────────────────────────────────────────────────────────────────────────

const mockDatabase = {
  transactions: [],
  donations: {},
  payments: {},
  donors: {},
  programs: {},
  dailySummary: {},
  logs: [],
  sentEmails: []
};

// Seed default scholarship programs
mockDatabase.programs['PRG-001'] = {
  id: 'PRG-001',
  code: 'BEASISWA-UKT-2026',
  title: 'Bantuan UKT Mahasiswa Dhuafa 2026',
  is_active: 'TRUE'
};
mockDatabase.programs['PRG-INACTIVE'] = {
  id: 'PRG-INACTIVE',
  code: 'NONAKTIF-2026',
  title: 'Program Sudah Ditutup',
  is_active: 'FALSE'
};

const appsScriptSandbox = {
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
  Object: Object,
  Boolean: Boolean,
  Array: Array,
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (key) => {
        if (key === 'APP_ENV') return appsScriptSandbox.currentEnv || 'TEST';
        if (key === 'WEBHOOK_SECRET_KEY') return UPSTREAM_SECRET;
        if (key === 'MANAGEMENT_EMAILS') return 'pengurus-test@beasiswa-ikaupi.org';
        if (key === 'SPREADSHEET_ID_TEST') return 'test-sheet-id';
        if (key === 'MIDTRANS_SERVER_KEY') return TEST_SERVER_KEY;
        return null;
      }
    })
  },
  SpreadsheetApp: {
    openById: () => ({
      getSheetByName: () => ({
        getLastRow: () => 0,
        getRange: () => ({
          getValues: () => []
        })
      })
    })
  },
  LockService: {
    getScriptLock: () => ({
      tryLock: () => true,
      releaseLock: () => {}
    })
  },
  MailApp: {
    sendEmail: (opt) => {
      mockDatabase.sentEmails.push(opt);
    }
  },
  ContentService: {
    createTextOutput: (s) => {
      const obj = {
        getContent: () => s,
        setMimeType: () => obj
      };
      return obj;
    },
    MimeType: { JSON: 'application/json' }
  }
};

vm.createContext(appsScriptSandbox);

function loadGs(filename) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', filename), 'utf8');
  vm.runInContext(code, appsScriptSandbox);
}

loadGs('Config.gs');

// Implement full SpreadsheetService mock for VM
appsScriptSandbox.SpreadsheetService = {
  findRecordById: function(sheetName, id, env) {
    if (sheetName === 'ScholarshipPrograms') return mockDatabase.programs[id] || null;
    if (sheetName === 'Donations') return mockDatabase.donations[id] || null;
    if (sheetName === 'Payments') return mockDatabase.payments[id] || null;
    if (sheetName === 'Donors') return mockDatabase.donors[id] || null;
    return null;
  },
  findRecordByIndex: function(sheetName, colIndex, value, env) {
    if (sheetName === 'Donations') {
      if (colIndex === 3) return Object.values(mockDatabase.donations).find(r => r.idempotency_key === value) || null;
      if (colIndex === 1) return Object.values(mockDatabase.donations).find(r => r.id === value) || null;
      return null;
    }
    if (sheetName === 'Payments') {
      if (colIndex === 2) return Object.values(mockDatabase.payments).find(r => r.donation_id === value) || null;
      if (colIndex === 3) return Object.values(mockDatabase.payments).find(r => r.payment_number === value) || null;
      if (colIndex === 4) return Object.values(mockDatabase.payments).find(r => r.idempotency_key === value) || null;
      if (colIndex === 1) return Object.values(mockDatabase.payments).find(r => r.id === value) || null;
      return null;
    }
    return null;
  },
  appendRecord: function(sheetName, record, env) {
    if (sheetName === 'Donors') mockDatabase.donors[record.id] = { ...record };
    if (sheetName === 'Donations') mockDatabase.donations[record.id] = { ...record };
    if (sheetName === 'Payments') mockDatabase.payments[record.id] = { ...record };
    return { success: true };
  },
  updateRecordById: function(sheetName, id, updates, env) {
    if (sheetName === 'Donations' && mockDatabase.donations[id]) {
      Object.assign(mockDatabase.donations[id], updates);
      return { success: true };
    }
    if (sheetName === 'Payments' && mockDatabase.payments[id]) {
      Object.assign(mockDatabase.payments[id], updates);
      return { success: true };
    }
    return { success: false };
  },
  transactionExists: function(txId, env) {
    return mockDatabase.transactions.some(t => t.transaction_id === txId);
  },
  saveTransaction: function(tx, env) {
    mockDatabase.transactions.push({ ...tx });
    const d = (tx.transaction_date || new Date().toISOString()).split('T')[0];
    if (!mockDatabase.dailySummary[d]) {
      mockDatabase.dailySummary[d] = { count: 0, incoming: 0 };
    }
    mockDatabase.dailySummary[d].count++;
    if (tx.transaction_type === 'CREDIT') {
      mockDatabase.dailySummary[d].incoming += Number(tx.amount) || 0;
    }
    return { success: true };
  },
  getTransactions: function(filter, env) {
    return [...mockDatabase.transactions];
  },
  getDashboardSummary: function(env) {
    let totalAccumulated = 0;
    let donationsToday = 0;
    let totalIncomingCount = 0;
    const bankBreakdown = { BRI: 0, JAGO: 0, BCA: 0, MANDIRI: 0, BNI: 0, BSI: 0, MIDTRANS: 0, OTHER: 0 };
    const todayStr = new Date().toISOString().split('T')[0];

    mockDatabase.transactions.forEach(tx => {
      const isCredit = tx.transaction_type === 'CREDIT';
      const isDonation = appsScriptSandbox.isDonationTransaction(tx);
      const amt = Number(tx.amount) || 0;
      const txDate = tx.transaction_date ? tx.transaction_date.split('T')[0] : todayStr;

      if (isCredit && tx.verification_status !== 'REJECTED') {
        totalIncomingCount++;
        if (isDonation) {
          totalAccumulated += amt;
          if (txDate === todayStr) {
            donationsToday += amt;
          }
        }
        const bankKey = (tx.bank || 'OTHER').toUpperCase().replace(/\s+/g, '');
        if (bankBreakdown[bankKey] !== undefined) {
          bankBreakdown[bankKey] += amt;
        } else {
          bankBreakdown.OTHER += amt;
        }
      }
    });

    return {
      total_accumulated_donations: totalAccumulated,
      donations_today: donationsToday,
      total_incoming_transactions: totalIncomingCount,
      donations_by_bank: bankBreakdown
    };
  },
  isUniqueCodeInRetentionWindow: () => false,
  sanitizeAndValidateMessageDoa: (msg, isPub) => ({
    valid: true,
    message_doa: String(msg || '').trim(),
    is_message_public: Boolean(isPub),
    message_moderation_status: 'APPROVED'
  }),
  getTableColumns: () => ['total_amount', 'status', 'created_at', 'paid_at', 'refunded_at'],
  logAudit: () => {},
  logProcessing: () => {}
};

loadGs('NotificationService.gs');
loadGs('TransactionService.gs');
loadGs('ProgramService.gs');
loadGs('DonationOrderService.gs');
loadGs('MidtransService.gs');
loadGs('WebhookService.gs');
loadGs('Code.gs');

// ─────────────────────────────────────────────────────────────────────────────
// Netlify BFF Handlers
// ─────────────────────────────────────────────────────────────────────────────

const midtransSnapModule = require('../netlify/functions/midtrans-snap');
const midtransWebhookModule = require('../netlify/functions/midtrans-webhook');

// Mock fetch that routes internal gateway calls to Apps Script doPost/doGet
const mockFetchFn = async (urlStr, options = {}) => {
  const url = new URL(urlStr);
  const method = (options.method || 'GET').toUpperCase();

  // If calling Midtrans Snap Sandbox API directly:
  if (url.hostname.includes('midtrans.com')) {
    const auth = options.headers?.Authorization || '';
    if (auth.includes(Buffer.from(TEST_SERVER_KEY + ':').toString('base64'))) {
      return {
        status: 201,
        text: async () => JSON.stringify({
          token: 'sandbox-live-token-' + Date.now(),
          redirect_url: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/sandbox-live-token-' + Date.now()
        })
      };
    } else {
      return {
        status: 401,
        text: async () => JSON.stringify({ error_messages: ['Access denied'] })
      };
    }
  }

  // Calling Apps Script mock backend:
  let result;
  if (method === 'POST') {
    const postEvent = {
      parameter: Object.fromEntries(url.searchParams.entries()),
      postData: { contents: options.body || '{}' }
    };
    result = appsScriptSandbox.doPost(postEvent);
  } else {
    const getEvent = {
      parameter: Object.fromEntries(url.searchParams.entries())
    };
    result = appsScriptSandbox.doGet(getEvent);
  }

  const content = result ? result.getContent() : '{}';
  return {
    status: 200,
    text: async () => content
  };
};

const snapHandler = midtransSnapModule.createHandler({
  appsScriptUrl: 'https://script.google.com/macros/s/TEST/exec',
  gatewaySecret: UPSTREAM_SECRET,
  serverKey: TEST_SERVER_KEY,
  clientKey: TEST_CLIENT_KEY,
  fetchFn: mockFetchFn
});

const webhookHandler = midtransWebhookModule.createHandler({
  appsScriptUrl: 'https://script.google.com/macros/s/TEST/exec',
  gatewaySecret: UPSTREAM_SECRET,
  serverKey: TEST_SERVER_KEY,
  fetchFn: mockFetchFn
});

// ─────────────────────────────────────────────────────────────────────────────
// Tests Start
// ─────────────────────────────────────────────────────────────────────────────

(async () => {
  try {
    section('1. Order Creation via midtrans-snap BFF');

    // Test 1.1: Missing donor name
    const res1 = await snapHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 100000 })
    }, {});
    assert(res1.statusCode === 400, 'Test 1.1: Missing donor name returns 400');

    // Test 1.2: Amount below minimum (10.000) & boundary 10.000
    const res2 = await snapHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ donor_name: 'Ahmad', amount: 9999, program_id: 'PRG-001' })
    }, {});
    assert(res2.statusCode === 400, 'Test 1.2: Amount Rp 9.999 (< Rp 10.000) returns 400');

    // Test 1.2b: Missing, inactive, and unknown program_id rejected with 400 (no silent PRG-001 fallback)
    const snapSource = fs.readFileSync(path.join(__dirname, '..', 'netlify', 'functions', 'midtrans-snap.js'), 'utf8');
    assert(!snapSource.includes("'PRG-001'") && !snapSource.includes('"PRG-001"'),
      'Test 1.2b: midtrans-snap.js has no silent PRG-001 fallback');

    const resMissingProg = await snapHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ donor_name: 'Ahmad', amount: 10000 })
    }, {});
    assert(resMissingProg.statusCode === 400, 'Test 1.2c: Missing program_id returns 400');

    const resUnknownProg = await snapHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ donor_name: 'Ahmad', amount: 10000, program_id: 'PRG-UNKNOWN' })
    }, {});
    assert(resUnknownProg.statusCode === 400, 'Test 1.2d: Unknown program_id returns 400');

    const resInactiveProg = await snapHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ donor_name: 'Ahmad', amount: 10000, program_id: 'PRG-INACTIVE' })
    }, {});
    assert(resInactiveProg.statusCode === 400, 'Test 1.2e: Inactive program_id returns 400');

    // Test 1.2f: Anonymous donation + Rp 10.000 minimum accepted + PII hidden on public serialization
    const resAnon = await snapHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        donor_name: 'Nama Rahasia Pribadi',
        donor_email: 'rahasia@pribadi.id',
        donor_phone: '081234567890',
        is_anonymous: true,
        amount: 10000,
        program_id: 'PRG-001',
        idempotency_key: 'idem-anon-10k-test-001'
      })
    }, {});
    assert(resAnon.statusCode === 201, 'Test 1.2f: Minimum Rp 10.000 + is_anonymous=true returns 201');
    const anonOrderData = JSON.parse(resAnon.body);
    assert(anonOrderData.data.donation.is_anonymous === true, 'Test 1.2g: Donation stores is_anonymous=true');
    const serializedAnon = appsScriptSandbox.ProgramService.serializeRecentDonors(
      [{ ...anonOrderData.data.donation, status: 'PAID', actual_received_amount: anonOrderData.gross_amount }],
      { [anonOrderData.data.donation.donor_id]: mockDatabase.donors[anonOrderData.data.donation.donor_id] }
    );
    assert(serializedAnon.length === 1 && serializedAnon[0].display_name === 'Anonim',
      'Test 1.2h: Public serialization exposes display_name "Anonim"');
    assert(!JSON.stringify(serializedAnon).includes('Nama Rahasia') &&
      !JSON.stringify(serializedAnon).includes('rahasia@pribadi.id') &&
      !JSON.stringify(serializedAnon).includes('081234567890'),
      'Test 1.2i: Public recent_donors leaks zero PII for anonymous donation');

    // Retry with same idempotency_key replays existing order without creating duplicate
    const resAnonReplay = await snapHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        donor_name: 'Nama Rahasia Pribadi',
        donor_email: 'rahasia@pribadi.id',
        donor_phone: '081234567890',
        is_anonymous: true,
        amount: 10000,
        program_id: 'PRG-001',
        idempotency_key: 'idem-anon-10k-test-001'
      })
    }, {});
    const anonReplayData = JSON.parse(resAnonReplay.body);
    assert(anonReplayData.success === true && anonReplayData.order_id === anonOrderData.order_id,
      'Test 1.2j: Retry with identical idempotency_key returns same order_id without duplicate');

    // Test 1.3: Successful Order Creation
    const orderPayload = {
      donor_name: 'Muhammad Farhan',
      amount: 150000,
      donor_email: 'farhan@upi.edu',
      donor_phone: '081234567890',
      is_alumni: true,
      alumni_faculty: 'FPMIPA',
      program_id: 'PRG-001',
      message_doa: 'Semoga berkah untuk adik-adik mahasiswa UPI'
    };

    const res3 = await snapHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(orderPayload)
    }, {});

    assert(res3.statusCode === 201, 'Test 1.3: Valid order returns 201 Created');
    const orderData = JSON.parse(res3.body);
    assert(orderData.success === true, 'Test 1.3b: Response success is true');
    assert(Boolean(orderData.order_id), 'Test 1.3c: order_id is returned: ' + orderData.order_id);
    assert(orderData.order_id.includes('-') && !orderData.order_id.includes('/'),
      'Test 1.3d: order_id uses hyphens (safe for Midtrans regex): ' + orderData.order_id);
    assert(Boolean(orderData.snap_token), 'Test 1.3e: snap_token is issued');
    assert(orderData.client_key === TEST_CLIENT_KEY, 'Test 1.3f: client_key matches configuration');

    const createdOrderId = orderData.order_id;
    const grossAmount = orderData.gross_amount;

    // Verify order in Apps Script database before payment
    const initialPayment = Object.values(mockDatabase.payments).find(p => p.payment_number === createdOrderId);
    assert(initialPayment !== undefined, 'Test 1.3g: Payment record exists in database');
    assert(initialPayment.status === 'INITIATED', 'Test 1.3h: Initial payment status is INITIATED');

    const initialDonation = mockDatabase.donations[initialPayment.donation_id];
    assert(initialDonation.status === 'PENDING', 'Test 1.3i: Initial donation status is PENDING');

    section('2. Check Payment Status via midtrans-snap BFF (GET)');

    // Test 2.1: Missing order_id
    const statusRes1 = await snapHandler({
      httpMethod: 'GET',
      queryStringParameters: {}
    }, {});
    assert(statusRes1.statusCode === 400, 'Test 2.1: Missing order_id in GET returns 400');

    // Test 2.2: Existing order status (currently PENDING)
    const statusRes2 = await snapHandler({
      httpMethod: 'GET',
      queryStringParameters: { order_id: createdOrderId }
    }, {});
    assert(statusRes2.statusCode === 200, 'Test 2.2: GET status for existing order returns 200');
    const statusData = JSON.parse(statusRes2.body);
    assert(statusData.payment_status === 'INITIATED', 'Test 2.2b: Payment status reported is INITIATED');
    assert(statusData.donation_status === 'PENDING', 'Test 2.2c: Donation status reported is PENDING');

    section('3. Midtrans Webhook Notification Handling');

    // Test 3.1: Invalid signature rejected
    const badSigWebhook = {
      order_id: createdOrderId,
      status_code: '200',
      gross_amount: String(grossAmount) + '.00',
      transaction_status: 'settlement',
      transaction_id: 'midtrans-tx-001',
      signature_key: 'invalid-signature-hex'
    };
    const whRes1 = await webhookHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(badSigWebhook)
    }, {});
    assert(whRes1.statusCode === 401, 'Test 3.1: Invalid signature returns 401');

    // Test 3.2: Amount mismatch rejected
    const mismatchedAmount = grossAmount + 10000;
    const mismatchSig = computeMidtransSignature(createdOrderId, '200', String(mismatchedAmount) + '.00', TEST_SERVER_KEY);
    const mismatchWebhook = {
      order_id: createdOrderId,
      status_code: '200',
      gross_amount: String(mismatchedAmount) + '.00',
      transaction_status: 'settlement',
      transaction_id: 'midtrans-tx-002',
      signature_key: mismatchSig
    };
    const whRes2 = await webhookHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(mismatchWebhook)
    }, {});
    assert(whRes2.statusCode === 400, 'Test 3.2: Nominal mismatch returns 400');

    // Test 3.3: Pending notification (does not complete payment)
    const pendingSig = computeMidtransSignature(createdOrderId, '201', String(grossAmount) + '.00', TEST_SERVER_KEY);
    const pendingWebhook = {
      order_id: createdOrderId,
      status_code: '201',
      gross_amount: String(grossAmount) + '.00',
      transaction_status: 'pending',
      transaction_id: 'midtrans-tx-003',
      signature_key: pendingSig
    };
    const whRes3 = await webhookHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(pendingWebhook)
    }, {});
    assert(whRes3.statusCode === 200, 'Test 3.3: Pending webhook returns 200');

    const paymentAfterPending = Object.values(mockDatabase.payments).find(p => p.payment_number === createdOrderId);
    assert(paymentAfterPending.status === 'PENDING', 'Test 3.3b: Payment status updated to PENDING');
    const donationAfterPending = mockDatabase.donations[paymentAfterPending.donation_id];
    assert(donationAfterPending.status === 'PENDING', 'Test 3.3c: Donation status remains PENDING');
    assert(mockDatabase.transactions.length === 0, 'Test 3.3d: Pending payment is NOT recorded in Transactions tab');

    // Test 3.4: Settlement notification (Payment confirmed!)
    const settlementSig = computeMidtransSignature(createdOrderId, '200', String(grossAmount) + '.00', TEST_SERVER_KEY);
    const settlementWebhook = {
      order_id: createdOrderId,
      status_code: '200',
      gross_amount: String(grossAmount) + '.00',
      transaction_status: 'settlement',
      transaction_id: 'midtrans-tx-settle-001',
      signature_key: settlementSig,
      payment_type: 'qris',
      transaction_time: '2026-11-17 10:30:00'
    };
    const whRes4 = await webhookHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(settlementWebhook)
    }, {});
    assert(whRes4.statusCode === 200, 'Test 3.4: Settlement webhook returns 200');

    // Verify DB state after settlement
    const paymentAfterSettle = Object.values(mockDatabase.payments).find(p => p.payment_number === createdOrderId);
    assert(paymentAfterSettle.status === 'SUCCESS', 'Test 3.4b: Payment status updated to SUCCESS');
    assert(paymentAfterSettle.external_reference_id === 'midtrans-tx-settle-001',
      'Test 3.4c: external_reference_id stores Midtrans transaction_id');

    const donationAfterSettle = mockDatabase.donations[paymentAfterSettle.donation_id];
    assert(donationAfterSettle.status === 'PAID', 'Test 3.4d: Donation status updated to PAID');
    assert(donationAfterSettle.actual_received_amount === grossAmount,
      'Test 3.4e: actual_received_amount equals gross amount: ' + grossAmount);

    section('4. Duplicate Webhook & Idempotency');

    // Test 4.1: Re-sending identical settlement webhook
    const whRes5 = await webhookHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(settlementWebhook)
    }, {});
    assert(whRes5.statusCode === 200, 'Test 4.1: Duplicate webhook returns 200');
    const whBody5 = JSON.parse(whRes5.body);
    assert(whBody5.duplicate === true, 'Test 4.1b: Response marks duplicate: true');

    // Test 4.2: Downgrade protection (late pending notification arriving after settlement)
    const whRes6 = await webhookHandler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(pendingWebhook)
    }, {});
    assert(whRes6.statusCode === 200, 'Test 4.2: Late pending notification after settlement returns 200');
    const paymentAfterLatePending = Object.values(mockDatabase.payments).find(p => p.payment_number === createdOrderId);
    assert(paymentAfterLatePending.status === 'SUCCESS', 'Test 4.2b: Payment status was NOT downgraded (remains SUCCESS)');
    const donationAfterLatePending = mockDatabase.donations[paymentAfterLatePending.donation_id];
    assert(donationAfterLatePending.status === 'PAID', 'Test 4.2c: Donation status was NOT downgraded (remains PAID)');

    section('5. Dataset & Dashboard Integration');

    // Test 5.1: Transaction was recorded to Transactions sheet
    assert(mockDatabase.transactions.length === 1, 'Test 5.1: Transactions sheet contains exactly 1 recorded transaction');
    const recordedTx = mockDatabase.transactions[0];
    assert(recordedTx.transaction_id === 'midtrans-tx-settle-001', 'Test 5.1b: transaction_id matches Midtrans tx id');
    assert(recordedTx.source === 'MIDTRANS_WEBHOOK', 'Test 5.1c: source is MIDTRANS_WEBHOOK (isolated from bank email)');
    assert(recordedTx.transaction_type === 'CREDIT', 'Test 5.1d: transaction_type is CREDIT');
    assert(recordedTx.transaction_category === 'DONATION', 'Test 5.1e: transaction_category is DONATION');
    assert(recordedTx.amount === grossAmount, 'Test 5.1f: amount matches grossAmount: ' + grossAmount);

    // Test 5.2: Dashboard summary reflects the donation
    const summary = appsScriptSandbox.SpreadsheetService.getDashboardSummary('TEST');
    assert(summary.total_accumulated_donations === grossAmount,
      'Test 5.2: Dashboard total accumulated reflects donation: ' + summary.total_accumulated_donations);
    assert(summary.total_incoming_transactions === 1,
      'Test 5.2b: Dashboard total incoming transactions count is 1');

    section('6. Notification Safety Guard (TEST vs PRODUCTION)');

    // In TEST environment, notifyIncomingDonation must NOT send real emails
    assert(mockDatabase.sentEmails.length === 0,
      'Test 6.1: Zero emails sent in TEST environment (strictly fail-closed)');

    section('7. Frontend Midtrans Flow Helpers');

    // Test frontend donation helpers
    const frontendDonation = require('../frontend/js/donation.js');
    assert(frontendDonation.PAYMENT_METHODS.includes('MIDTRANS'),
      'Test 7.1: PAYMENT_METHODS includes MIDTRANS');

    const validFrontInput = {
      name: 'Dewi Lestari',
      amount: '200.000',
      method: 'MIDTRANS',
      message: 'Semoga sukses'
    };
    const valRes = frontendDonation.validateInput(validFrontInput);
    assert(valRes.valid === true, 'Test 7.2: Frontend accepts MIDTRANS payment method');
    assert(valRes.normalized.amount === 200000, 'Test 7.2b: Parsed amount is 200.000');

    // Frontend callback verification does NOT trust callback blindly
    assert(typeof frontendDonation.verifyBackendPaymentStatus === 'function',
      'Test 7.3: verifyBackendPaymentStatus function exists for backend polling');
    assert(typeof frontendDonation.openSnapModal === 'function',
      'Test 7.4: openSnapModal function exists for Mock Snap simulation');
    assert(typeof frontendDonation.simulateSnapAction === 'function',
      'Test 7.5: simulateSnapAction function exists for offline sandbox action triggers');

    // ─────────────────────────────────────────────────────────────────────────
    // Summary
    // ─────────────────────────────────────────────────────────────────────────
    console.log('\n' + '─'.repeat(60));
    console.log(`\x1b[1m${SUITE_NAME}\x1b[0m`);
    console.log(`  Total:  ${passed + failed}`);
    console.log(`  \x1b[32mPassed: ${passed}\x1b[0m`);
    if (failed > 0) {
      console.log(`  \x1b[31mFailed: ${failed}\x1b[0m`);
      process.exitCode = 1;
    } else {
      console.log(`  Failed: 0`);
    }
    console.log('─'.repeat(60));

  } catch (err) {
    console.error('\x1b[31mFatal test suite error:\x1b[0m', err);
    process.exitCode = 1;
  }
})();
