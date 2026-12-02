/**
 * ============================================================================
 * test_midtrans_webhook.js
 * Unit Tests — Milestone 3.5.5-B: Midtrans Sandbox Webhook Foundation
 *
 * Tests are FULLY OFFLINE:
 *   - No real Midtrans API calls
 *   - No real Google Sheets access
 *   - No email sending
 *   - No network requests
 *
 * Coverage:
 *   A. validateMidtransSignature  — valid, invalid, tampered, timing-safe
 *   B. validateMidtransPayload    — missing fields, bad amount
 *   C. mapMidtransStatus          — all statuses + fraud_status combos
 *   D. Handler integration        — missing config, bad JSON, 405, OPTIONS
 *   E. Full webhook flow          — signature fail, nominal mismatch,
 *                                   order not found, pending, settlement,
 *                                   expire, deny, duplicate, downgrade guard
 *   F. Apps Script MidtransService — confirmPayment logic via vm sandbox
 * ============================================================================
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// ─────────────────────────────────────────────────────────────────────────────
// Test harness
// ─────────────────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;
const SUITE_NAME = 'Midtrans Webhook Foundation (3.5.5-B)';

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

// ─────────────────────────────────────────────────────────────────────────────
// Load the Netlify Function under test (pure JS, no Netlify runtime needed)
// ─────────────────────────────────────────────────────────────────────────────

const midtransWebhookPath = path.join(__dirname, '..', 'netlify', 'functions', 'midtrans-webhook.js');
const {
  validateMidtransSignature,
  validateMidtransPayload,
  mapMidtransStatus,
  createHandler
} = require(midtransWebhookPath);

// ─────────────────────────────────────────────────────────────────────────────
// Signature helpers
// ─────────────────────────────────────────────────────────────────────────────

const TEST_SERVER_KEY = 'SB-Mid-server-TEST_SECRET_KEY_1234567890';

function computeSignature(orderId, statusCode, grossAmount, serverKey) {
  const raw = String(orderId) + String(statusCode) + String(grossAmount) + String(serverKey);
  return crypto.createHash('sha512').update(raw, 'utf8').digest('hex');
}

function makeMidtransBody(overrides = {}) {
  const orderId = overrides.order_id || 'INV-20241117-12345';
  const statusCode = overrides.status_code || '200';
  const grossAmount = overrides.gross_amount || '500000.00';
  const serverKey = overrides._serverKey || TEST_SERVER_KEY;
  const sigKey = overrides.signature_key !== undefined
    ? overrides.signature_key
    : computeSignature(orderId, statusCode, grossAmount, serverKey);

  return {
    order_id: orderId,
    transaction_id: overrides.transaction_id || 'midtrans-tx-abc123',
    status_code: statusCode,
    gross_amount: grossAmount,
    payment_type: overrides.payment_type || 'bank_transfer',
    transaction_status: overrides.transaction_status || 'settlement',
    fraud_status: overrides.fraud_status || 'accept',
    signature_key: sigKey,
    transaction_time: overrides.transaction_time || '2024-11-17 10:30:00',
    ...(overrides._extra || {})
  };
}

function makeEvent(overrides = {}, bodyOverrides = {}) {
  const body = makeMidtransBody(bodyOverrides);
  return {
    httpMethod: overrides.httpMethod || 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    path: '/webhook/midtrans'
  };
}

function makeDeps(overrides = {}) {
  return {
    serverKey: TEST_SERVER_KEY,
    appsScriptUrl: 'https://script.google.com/macros/s/FAKE/exec',
    gatewaySecret: 'test-gateway-secret-32chars-min!!',
    fetchFn: overrides.fetchFn || null,
    ...overrides
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION A — validateMidtransSignature
// ─────────────────────────────────────────────────────────────────────────────

section('A. validateMidtransSignature');

{
  const orderId = 'INV-20241117-99999';
  const statusCode = '200';
  const grossAmount = '500000.00';
  const serverKey = TEST_SERVER_KEY;
  const validSig = computeSignature(orderId, statusCode, grossAmount, serverKey);

  assert(
    validateMidtransSignature(orderId, statusCode, grossAmount, serverKey, validSig) === true,
    'A1: Valid signature returns true'
  );

  assert(
    validateMidtransSignature(orderId, statusCode, grossAmount, serverKey, validSig.toUpperCase()) === true,
    'A2: Signature comparison is case-insensitive (upper vs lower hex)'
  );

  assert(
    validateMidtransSignature(orderId, statusCode, grossAmount, 'WRONG_KEY', validSig) === false,
    'A3: Wrong server key returns false'
  );

  assert(
    validateMidtransSignature(orderId, statusCode, '999999.00', serverKey, validSig) === false,
    'A4: Tampered gross_amount returns false'
  );

  assert(
    validateMidtransSignature(orderId, '400', grossAmount, serverKey, validSig) === false,
    'A5: Tampered status_code returns false'
  );

  assert(
    validateMidtransSignature('OTHER-ORDER', statusCode, grossAmount, serverKey, validSig) === false,
    'A6: Tampered order_id returns false'
  );

  assert(
    validateMidtransSignature(orderId, statusCode, grossAmount, serverKey, '') === false,
    'A7: Empty signature returns false'
  );

  assert(
    validateMidtransSignature(orderId, statusCode, grossAmount, serverKey, null) === false,
    'A8: Null signature returns false'
  );

  assert(
    validateMidtransSignature(null, statusCode, grossAmount, serverKey, validSig) === false,
    'A9: Null orderId returns false'
  );

  // Different length buffer (not hex) — must not throw
  assert(
    validateMidtransSignature(orderId, statusCode, grossAmount, serverKey, 'abc') === false,
    'A10: Short invalid hex returns false (no throw)'
  );

  // A11/A12: pasted server key with newline/CRLF/space (Netlify env hygiene)
  assert(
    validateMidtransSignature(orderId, statusCode, grossAmount, serverKey + '\r\n', validSig) === true,
    'A11: Server key with trailing CRLF still validates (env paste hygiene)'
  );
  assert(
    validateMidtransSignature(orderId, statusCode, grossAmount, serverKey + ' ', validSig) === true,
    'A12: Server key with trailing space still validates'
  );

  // A13: gross_amount re-serialized as a JSON number (10724) must match the
  // 2-decimal signature Midtrans signed ("10724.00")
  const grossTwoDec = computeSignature(orderId, statusCode, '10724.00', serverKey);
  assert(
    validateMidtransSignature(orderId, statusCode, 10724, serverKey, grossTwoDec) === true,
    'A13: JSON-number gross_amount matches canonical 2-decimal signature'
  );

  // A14: received signature with transport whitespace/newline still validates
  assert(
    validateMidtransSignature(orderId, statusCode, grossAmount, serverKey, validSig + '\n') === true,
    'A14: Signature with trailing newline is trimmed before comparison'
  );

  // A15: regression guard — a genuinely wrong key is still rejected
  assert(
    validateMidtransSignature(orderId, statusCode, grossAmount, 'WRONG_KEY\r\n', validSig) === false,
    'A15: Wrong key (even with CRLF) still returns false'
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION B — validateMidtransPayload
// ─────────────────────────────────────────────────────────────────────────────

section('B. validateMidtransPayload');

{
  const good = makeMidtransBody();
  delete good._serverKey; // cleanup helper field

  const r1 = validateMidtransPayload(good);
  assert(r1.valid === true, 'B1: Complete valid payload passes');

  const missingOrderId = { ...good };
  delete missingOrderId.order_id;
  const r2 = validateMidtransPayload(missingOrderId);
  assert(r2.valid === false && r2.errors.some(e => e.includes('order_id')), 'B2: Missing order_id fails');

  const missingTxId = { ...good };
  delete missingTxId.transaction_id;
  const r3 = validateMidtransPayload(missingTxId);
  assert(r3.valid === false && r3.errors.some(e => e.includes('transaction_id')), 'B3: Missing transaction_id fails');

  const missingStatus = { ...good };
  delete missingStatus.transaction_status;
  const r4 = validateMidtransPayload(missingStatus);
  assert(r4.valid === false, 'B4: Missing transaction_status fails');

  const missingSig = { ...good };
  delete missingSig.signature_key;
  const r5 = validateMidtransPayload(missingSig);
  assert(r5.valid === false, 'B5: Missing signature_key fails');

  const badAmount = { ...good, gross_amount: '-100.00' };
  const r6 = validateMidtransPayload(badAmount);
  assert(r6.valid === false && r6.errors.some(e => e.includes('gross_amount')), 'B6: Negative gross_amount fails');

  const zeroAmount = { ...good, gross_amount: '0.00' };
  const r7 = validateMidtransPayload(zeroAmount);
  assert(r7.valid === false, 'B7: Zero gross_amount fails');
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION C — mapMidtransStatus
// ─────────────────────────────────────────────────────────────────────────────

section('C. mapMidtransStatus');

{
  const m = mapMidtransStatus;

  const s1 = m('settlement', 'accept');
  assert(s1.paymentStatus === 'SUCCESS' && s1.donationStatus === 'PAID' && s1.action === 'CONFIRM',
    'C1: settlement → PAID/SUCCESS/CONFIRM');

  const s2 = m('capture', 'accept');
  assert(s2.paymentStatus === 'SUCCESS' && s2.donationStatus === 'PAID' && s2.action === 'CONFIRM',
    'C2: capture+accept → PAID/SUCCESS/CONFIRM');

  const s3 = m('capture', 'challenge');
  assert(s3.paymentStatus === 'PENDING' && s3.donationStatus === 'IN_DOUBT' && s3.action === 'PENDING',
    'C3: capture+challenge → IN_DOUBT/PENDING/PENDING');

  const s4 = m('pending', '');
  assert(s4.paymentStatus === 'PENDING' && s4.donationStatus === 'PENDING' && s4.action === 'PENDING',
    'C4: pending → PENDING/PENDING/PENDING');

  const s5 = m('deny', '');
  assert(s5.paymentStatus === 'FAILED' && s5.donationStatus === 'CANCELLED' && s5.action === 'CANCEL',
    'C5: deny → CANCELLED/FAILED/CANCEL');

  const s6 = m('expire', '');
  assert(s6.paymentStatus === 'EXPIRED' && s6.donationStatus === 'EXPIRED' && s6.action === 'CANCEL',
    'C6: expire → EXPIRED/EXPIRED/CANCEL');

  const s7 = m('cancel', '');
  assert(s7.paymentStatus === 'FAILED' && s7.donationStatus === 'CANCELLED' && s7.action === 'CANCEL',
    'C7: cancel → CANCELLED/FAILED/CANCEL');

  const s8 = m('failure', '');
  assert(s8.paymentStatus === 'FAILED' && s8.donationStatus === 'CANCELLED' && s8.action === 'CANCEL',
    'C8: failure → CANCELLED/FAILED/CANCEL');

  const s9 = m('refund', '');
  assert(s9.paymentStatus === 'REFUNDED' && s9.donationStatus === 'REFUNDED',
    'C9: refund → REFUNDED/REFUNDED');

  const s10 = m('unknown_status_xyz', '');
  assert(s10.action === 'SKIP',
    'C10: Unknown status → SKIP (no DB mutation)');

  // Case insensitivity
  const s11 = m('SETTLEMENT', 'ACCEPT');
  assert(s11.action === 'CONFIRM',
    'C11: Status comparison is case-insensitive');
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION D — Handler: config / method guards
// ─────────────────────────────────────────────────────────────────────────────

section('D. Handler: configuration and method guards');

{
  const handler = createHandler;

  // OPTIONS preflight
  const optResult = (() => {
    let res;
    // Synchronous test via Promise resolution
    createHandler({
      serverKey: TEST_SERVER_KEY,
      appsScriptUrl: 'https://script.google.com/fake/exec',
      gatewaySecret: 'secret'
    })({ httpMethod: 'OPTIONS', headers: {}, body: '', path: '/webhook/midtrans' }, {})
      .then(r => { res = r; });
    return res; // Will be undefined if async — handle below
  })();

  // Async test helper
  async function runHandler(deps, eventOverrides = {}, bodyOverrides = {}) {
    const h = createHandler(deps);
    const event = makeEvent(eventOverrides, bodyOverrides);
    return h(event, {});
  }

  // Run async tests
  (async () => {
    section('D (async). Handler tests');

    // D1: OPTIONS
    const d1 = await createHandler(makeDeps())({ httpMethod: 'OPTIONS', headers: {}, body: '' }, {});
    assert(d1.statusCode === 200, 'D1: OPTIONS preflight returns 200');

    // D2: GET not allowed
    const d2 = await runHandler(makeDeps(), { httpMethod: 'GET' });
    assert(d2.statusCode === 405, 'D2: GET returns 405');

    // D3: Missing MIDTRANS_SERVER_KEY
    const d3 = await createHandler({ serverKey: '', appsScriptUrl: 'https://x', gatewaySecret: 'y' })(
      makeEvent(), {}
    );
    assert(d3.statusCode === 503, 'D3: Missing serverKey returns 503');

    // D4: Missing APPS_SCRIPT_URL
    const d4 = await createHandler({ serverKey: TEST_SERVER_KEY, appsScriptUrl: '', gatewaySecret: 'y' })(
      makeEvent(), {}
    );
    assert(d4.statusCode === 503, 'D4: Missing appsScriptUrl returns 503');

    // D5: Midtrans Dashboard synthetic test ping — empty body → acknowledged
    let pingFetchCallsD5 = 0;
    const d5 = await createHandler(makeDeps({
      fetchFn: async () => { pingFetchCallsD5++; return { status: 200, text: async () => '{}' }; }
    }))({
      httpMethod: 'POST', headers: {}, body: '', path: '/'
    }, {});
    assert(d5.statusCode === 200, 'D5: Empty test-ping body returns 200');
    const d5Body = JSON.parse(d5.body);
    assert(d5Body.success === true, 'D5b: Test ping body success=true');
    assert(d5Body.message === 'Midtrans webhook test ping acknowledged', 'D5c: Exact acknowledgement message');
    assert(pingFetchCallsD5 === 0, 'D5d: Empty test ping is NOT forwarded to Apps Script');

    // D6: Malformed JSON (Dashboard probe) → acknowledged
    let pingFetchCallsD6 = 0;
    const d6 = await createHandler(makeDeps({
      fetchFn: async () => { pingFetchCallsD6++; return { status: 200, text: async () => '{}' }; }
    }))({
      httpMethod: 'POST', headers: {}, body: '{broken json', path: '/'
    }, {});
    assert(d6.statusCode === 200, 'D6: Malformed JSON test ping returns 200');
    const d6Body = JSON.parse(d6.body);
    assert(d6Body.success === true && d6Body.message === 'Midtrans webhook test ping acknowledged',
      'D6b: Malformed JSON acknowledged with exact message');
    assert(pingFetchCallsD6 === 0, 'D6c: Malformed JSON test ping is NOT forwarded');

    // D7: Synthetic test order_id prefix → acknowledged, never forwarded
    let pingFetchCallsD7 = 0;
    const d7 = await createHandler(makeDeps({
      fetchFn: async () => { pingFetchCallsD7++; return { status: 200, text: async () => '{}' }; }
    }))({
      httpMethod: 'POST', headers: {}, path: '/',
      body: JSON.stringify({ order_id: 'payment_notif_test_7e4f', status_code: '200' })
    }, {});
    assert(d7.statusCode === 200, 'D7: order_id payment_notif_test_* returns 200');
    const d7Body = JSON.parse(d7.body);
    assert(d7Body.success === true && d7Body.message === 'Midtrans webhook test ping acknowledged',
      'D7b: Test order_id acknowledged with exact message');
    assert(pingFetchCallsD7 === 0, 'D7c: payment_notif_test_ ping is NOT forwarded to Apps Script');

    // D8: Strictness intact — a REAL order_id without signature_key is still
    // rejected (the test-ping shortcut must not weaken verification)
    const noSigBody = makeMidtransBody();
    delete noSigBody.signature_key;
    const d8 = await createHandler(makeDeps())({
      httpMethod: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(noSigBody), path: '/webhook/midtrans'
    }, {});
    assert(d8.statusCode === 400, 'D8: Real notification missing signature_key still fails validation');
    const d8Body = JSON.parse(d8.body);
    assert(d8Body.error === 'VALIDATION_FAILED', 'D8b: Missing signature_key is VALIDATION_FAILED, not acknowledged');

    // D9: Strictness intact — REAL order_id with bad signature still 401
    const d9 = await runHandler(makeDeps(), {}, { signature_key: 'deadbeef' });
    assert(d9.statusCode === 401, 'D9: Real notification with bad signature → 401 (SHA-512 verification intact)');

    // D10: Server key pasted into the environment with CRLF must still verify
    // (the exact failure that made a valid Midtrans sandbox notification 401)
    const d10 = await runHandler(
      makeDeps({ serverKey: TEST_SERVER_KEY + '\r\n', fetchFn: async () => ({ status: 200, text: async () => '{"success":true}' }) }),
      {},
      { transaction_status: 'settlement' }
    );
    assert(d10.statusCode === 200, 'D10: serverKey env with CRLF paste still verifies (no 401)');

    // ─────────────────────────────────────────────────────────────────────────
    section('E. Full webhook flow (integration)');

    // ── E1: Invalid signature ────────────────────────────────────────────────
    const e1 = await runHandler(makeDeps(), {}, { signature_key: 'badbadbadbad' + '0'.repeat(100) });
    // Will fail payload validation first (bad hex), or signature check
    // Either 400 (field validation) or 401 (sig invalid) is acceptable
    assert(
      e1.statusCode === 401 || e1.statusCode === 400,
      'E1: Invalid signature → 400 or 401'
    );

    // ── E2: Correct signature but wrong key ──────────────────────────────────
    const wrongKeySig = computeSignature('INV-20241117-12345', '200', '500000.00', 'WRONG_KEY');
    const e2 = await runHandler(makeDeps(), {}, { signature_key: wrongKeySig });
    assert(e2.statusCode === 401, 'E2: Signature with wrong key → 401 INVALID_SIGNATURE');
    const e2Body = JSON.parse(e2.body);
    assert(e2Body.error === 'INVALID_SIGNATURE', 'E2b: Error code is INVALID_SIGNATURE');

    // ── E3: Valid signature + missing fetchFn → 500 ──────────────────────────
    const e3 = await runHandler(makeDeps({ fetchFn: null }), {}, { transaction_status: 'settlement' });
    assert(e3.statusCode === 500, 'E3: fetchFn missing → 500 FETCH_UNAVAILABLE');

    // ── E4: Valid signature + unknown status → 200 skipped ──────────────────
    const e4 = await runHandler(
      makeDeps({ fetchFn: async () => ({ status: 200, text: async () => '{"success":true}' }) }),
      {},
      { transaction_status: 'unknown_xyz' }
    );
    assert(e4.statusCode === 200, 'E4: Unknown Midtrans status → 200 (skip)');
    const e4Body = JSON.parse(e4.body);
    assert(e4Body.skipped === true, 'E4b: Response includes skipped=true');

    // ── E5: settlement → forwards to Apps Script ─────────────────────────────
    let forwardedPayload = null;
    const mockFetchSuccess = async (url, opts) => {
      forwardedPayload = JSON.parse(opts.body);
      return {
        status: 200,
        text: async () => JSON.stringify({ success: true, payment_status: 'SUCCESS' })
      };
    };
    const e5 = await runHandler(
      makeDeps({ fetchFn: mockFetchSuccess }),
      {},
      { transaction_status: 'settlement', transaction_id: 'midtrans-settle-tx-001' }
    );
    assert(e5.statusCode === 200, 'E5: settlement → 200 from Apps Script');
    assert(forwardedPayload !== null, 'E5b: fetchFn was called (payload forwarded)');
    assert(forwardedPayload.action === 'confirm_midtrans_payment', 'E5c: action=confirm_midtrans_payment forwarded');
    assert(forwardedPayload.mapped_payment_status === 'SUCCESS', 'E5d: mapped_payment_status=SUCCESS forwarded');
    assert(forwardedPayload.mapped_donation_status === 'PAID', 'E5e: mapped_donation_status=PAID forwarded');
    assert(forwardedPayload.source === 'MIDTRANS_WEBHOOK', 'E5f: source=MIDTRANS_WEBHOOK forwarded');
    assert(forwardedPayload.gateway_secret !== undefined, 'E5g: gateway_secret included in forward payload');
    // Signature must NOT be forwarded to Apps Script (it was already validated at BFF layer)
    assert(forwardedPayload.signature_key === undefined, 'E5h: signature_key NOT forwarded to Apps Script');

    // ── E6: pending → forwarded with PENDING action ──────────────────────────
    let pendingPayload = null;
    const mockFetchPending = async (url, opts) => {
      pendingPayload = JSON.parse(opts.body);
      return { status: 200, text: async () => JSON.stringify({ success: true }) };
    };
    const e6 = await runHandler(
      makeDeps({ fetchFn: mockFetchPending }),
      {},
      { transaction_status: 'pending' }
    );
    assert(e6.statusCode === 200, 'E6: pending → 200');
    assert(pendingPayload && pendingPayload.mapped_action === 'PENDING', 'E6b: mapped_action=PENDING');

    // ── E7: expire → forwarded with CANCEL action ────────────────────────────
    let expirePayload = null;
    const mockFetchExpire = async (url, opts) => {
      expirePayload = JSON.parse(opts.body);
      return { status: 200, text: async () => JSON.stringify({ success: true }) };
    };
    const e7 = await runHandler(
      makeDeps({ fetchFn: mockFetchExpire }),
      {},
      { transaction_status: 'expire' }
    );
    assert(e7.statusCode === 200, 'E7: expire → 200');
    assert(expirePayload && expirePayload.mapped_action === 'CANCEL', 'E7b: mapped_action=CANCEL for expire');
    assert(expirePayload.mapped_payment_status === 'EXPIRED', 'E7c: mapped_payment_status=EXPIRED');

    // ── E8: deny → forwarded with CANCEL action ──────────────────────────────
    let denyPayload = null;
    const mockFetchDeny = async (url, opts) => {
      denyPayload = JSON.parse(opts.body);
      return { status: 200, text: async () => JSON.stringify({ success: true }) };
    };
    const e8 = await runHandler(
      makeDeps({ fetchFn: mockFetchDeny }),
      {},
      { transaction_status: 'deny' }
    );
    assert(e8.statusCode === 200, 'E8: deny → 200');
    assert(denyPayload && denyPayload.mapped_donation_status === 'CANCELLED', 'E8b: mapped_donation_status=CANCELLED for deny');

    // ── E9: Duplicate notification — Apps Script returns duplicate:true ───────
    const mockFetchDuplicate = async () => ({
      status: 200,
      text: async () => JSON.stringify({ success: true, duplicate: true, message: 'Already processed' })
    });
    const e9 = await runHandler(
      makeDeps({ fetchFn: mockFetchDuplicate }),
      {},
      { transaction_status: 'settlement' }
    );
    assert(e9.statusCode === 200, 'E9: Duplicate notification → 200 (idempotent)');
    const e9Body = JSON.parse(e9.body);
    assert(e9Body.duplicate === true, 'E9b: Response includes duplicate=true');

    // ── E10: Nominal mismatch (gross_amount tampered after signing) ───────────
    // This cannot be caught at the Netlify layer (signature is valid for the tampered amount).
    // The Apps Script layer does the amount check. Simulate Apps Script returning AMOUNT_MISMATCH.
    const mockFetchAmountMismatch = async () => ({
      status: 400,
      text: async () => JSON.stringify({ success: false, error: 'AMOUNT_MISMATCH', message: 'Amount mismatch' })
    });
    // Create valid signature with tampered amount
    const tamperedAmount = '100.00';
    const tamperedSig = computeSignature('INV-20241117-12345', '200', tamperedAmount, TEST_SERVER_KEY);
    const e10 = await runHandler(
      makeDeps({ fetchFn: mockFetchAmountMismatch }),
      {},
      { gross_amount: tamperedAmount, signature_key: tamperedSig }
    );
    assert(e10.statusCode === 400, 'E10: Amount mismatch from Apps Script → 400 propagated');

    // ── E11: Apps Script gateway error (502) ─────────────────────────────────
    const mockFetchThrow = async () => { throw new Error('Network error'); };
    const e11 = await runHandler(
      makeDeps({ fetchFn: mockFetchThrow }),
      {},
      { transaction_status: 'settlement' }
    );
    assert(e11.statusCode === 502, 'E11: Apps Script unreachable → 502 BAD_GATEWAY');

    // ── E12: capture + fraud_status=challenge → IN_DOUBT forwarded ───────────
    let challengePayload = null;
    const mockFetchChallenge = async (url, opts) => {
      challengePayload = JSON.parse(opts.body);
      return { status: 200, text: async () => JSON.stringify({ success: true }) };
    };
    const e12 = await runHandler(
      makeDeps({ fetchFn: mockFetchChallenge }),
      {},
      { transaction_status: 'capture', fraud_status: 'challenge' }
    );
    assert(e12.statusCode === 200, 'E12: capture+challenge → 200');
    assert(challengePayload && challengePayload.mapped_donation_status === 'IN_DOUBT',
      'E12b: mapped_donation_status=IN_DOUBT for challenge');

    // ─────────────────────────────────────────────────────────────────────────
    section('F. Apps Script MidtransService (vm sandbox)');

    // Load Apps Script files via vm
    const vmSandbox = {
      console: console,
      Logger: { log: () => {} },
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
            if (key === 'APP_ENV') return 'TEST';
            if (key === 'WEBHOOK_SECRET_KEY') return 'test-gateway-secret-32chars-min!!';
            if (key === 'SPREADSHEET_ID_TEST') return 'fake-sheet-id';
            return null;
          }
        })
      },
      SpreadsheetApp: {
        openById: () => { throw new Error('SpreadsheetApp.openById should not be called in unit tests'); }
      },
      LockService: {
        getScriptLock: () => ({
          tryLock: () => true,
          releaseLock: () => {}
        })
      },
      MailApp: { sendEmail: () => {} },
      ContentService: {
        createTextOutput: (s) => ({ setMimeType: () => ({ getContent: () => s }) }),
        MimeType: { JSON: 'application/json' }
      }
    };

    vm.createContext(vmSandbox);

    function loadGs(filename) {
      const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', filename), 'utf8');
      vm.runInContext(code, vmSandbox);
    }

    loadGs('Config.gs');

    // ── Mock SpreadsheetService for MidtransService tests ────────────────────
    // We simulate an in-memory database of Payment and Donation records.
    const paymentStore = {};   // key: id
    const donationStore = {};  // key: id

    vmSandbox.SpreadsheetService = {
      findRecordByIndex: function (sheetName, colIndex, value, env) {
        // Strict 1-based column check:
        // PAYMENT_COLUMNS: 1=id, 2=donation_id, 3=payment_number
        if (sheetName === 'Payments') {
          if (colIndex === 3) {
            return Object.values(paymentStore).find(r => r.payment_number === value) || null;
          }
          if (colIndex === 2) {
            return Object.values(paymentStore).find(r => r.donation_id === value) || null;
          }
          return null;
        }
        if (sheetName === 'Donations') {
          if (colIndex === 1) {
            return Object.values(donationStore).find(r => r.id === value) || null;
          }
          if (colIndex === 3) {
            return Object.values(donationStore).find(r => r.idempotency_key === value) || null;
          }
          return null;
        }
        return null;
      },
      findRecordById: function (sheetName, id, env) {
        if (sheetName === 'Donations') return donationStore[id] || null;
        if (sheetName === 'Payments') return paymentStore[id] || null;
        return null;
      },
      updateRecordById: function (sheetName, id, updates, env) {
        if (sheetName === 'Payments' && paymentStore[id]) {
          Object.assign(paymentStore[id], updates);
          return { success: true };
        }
        if (sheetName === 'Donations' && donationStore[id]) {
          Object.assign(donationStore[id], updates);
          return { success: true };
        }
        return { success: false };
      },
      logAudit: function () {}
    };

    loadGs('MidtransService.gs');

    // ── Helper: seed a payment+donation pair ──────────────────────────────────
    function seedOrder(overrides = {}) {
      const donationId = overrides.donationId || 'DON-001';
      const paymentId = overrides.paymentId || 'PAY-001';
      const paymentNumber = overrides.paymentNumber || 'INV-20241117-12345';

      donationStore[donationId] = {
        id: donationId,
        status: overrides.donationStatus || 'PENDING',
        actual_received_amount: 0,
        paid_at: '',
        updated_at: ''
      };
      paymentStore[paymentId] = {
        id: paymentId,
        donation_id: donationId,
        payment_number: paymentNumber,
        amount: overrides.amount !== undefined ? overrides.amount : 500001,
        status: overrides.paymentStatus || 'INITIATED',
        external_reference_id: overrides.externalRef || '',
        paid_amount: 0,
        paid_at: '',
        updated_at: ''
      };
      return { donationId, paymentId, paymentNumber };
    }

    function makeConfirmPayload(overrides = {}) {
      const orderId = overrides.order_id || 'INV-20241117-12345';
      return {
        order_id: orderId,
        midtrans_transaction_id: overrides.midtrans_transaction_id || 'midtrans-tx-001',
        gross_amount: overrides.gross_amount !== undefined ? overrides.gross_amount : '500001.00',
        status_code: overrides.status_code || '200',
        transaction_status: overrides.transaction_status || 'settlement',
        fraud_status: overrides.fraud_status || 'accept',
        payment_type: 'bank_transfer',
        transaction_time: '2024-11-17 10:30:00',
        mapped_payment_status: overrides.mapped_payment_status || 'SUCCESS',
        mapped_donation_status: overrides.mapped_donation_status || 'PAID',
        mapped_action: overrides.mapped_action || 'CONFIRM',
        mapped_reason: overrides.mapped_reason || 'Midtrans settlement',
        source: 'MIDTRANS_WEBHOOK'
      };
    }

    // ── F1: Order not found ───────────────────────────────────────────────────
    {
      const f1 = vmSandbox.MidtransService.confirmPayment(
        makeConfirmPayload({ order_id: 'NON-EXISTENT-ORDER' }),
        'TEST'
      );
      assert(f1.success === false && f1.error === 'ORDER_NOT_FOUND', 'F1: Order not found → ORDER_NOT_FOUND');
    }

    // ── F2: Nominal mismatch (gross_amount ≠ Payments.amount) ────────────────
    {
      seedOrder({ paymentNumber: 'INV-F2-01', donationId: 'DON-F2', paymentId: 'PAY-F2', amount: 500001 });
      const f2 = vmSandbox.MidtransService.confirmPayment(
        makeConfirmPayload({ order_id: 'INV-F2-01', gross_amount: '100000.00' }),
        'TEST'
      );
      assert(f2.success === false && f2.error === 'AMOUNT_MISMATCH',
        'F2: Gross amount ≠ stored amount → AMOUNT_MISMATCH');
    }

    // ── F3: Duplicate notification (same midtrans_transaction_id) ────────────
    {
      seedOrder({
        paymentNumber: 'INV-F3-01',
        donationId: 'DON-F3', paymentId: 'PAY-F3',
        externalRef: 'midtrans-tx-already-processed'
      });
      const f3 = vmSandbox.MidtransService.confirmPayment(
        makeConfirmPayload({
          order_id: 'INV-F3-01',
          midtrans_transaction_id: 'midtrans-tx-already-processed'
        }),
        'TEST'
      );
      assert(f3.success === true && f3.duplicate === true, 'F3: Duplicate tx_id → duplicate=true, success=true');
    }

    // ── F4: Payment status downgrade protection (PAID cannot be reverted) ─────
    {
      seedOrder({
        paymentNumber: 'INV-F4-01',
        donationId: 'DON-F4', paymentId: 'PAY-F4',
        paymentStatus: 'SUCCESS',
        donationStatus: 'PAID'
      });
      const f4 = vmSandbox.MidtransService.confirmPayment(
        makeConfirmPayload({
          order_id: 'INV-F4-01',
          transaction_status: 'pending',
          mapped_payment_status: 'PENDING',
          mapped_donation_status: 'PENDING',
          mapped_action: 'PENDING'
        }),
        'TEST'
      );
      assert(f4.success === true && f4.skipped === true,
        'F4: Terminal payment status (SUCCESS) cannot be downgraded by pending notification → skipped');
    }

    // ── F5: Successful settlement confirmation ─────────────────────────────────
    {
      seedOrder({
        paymentNumber: 'INV-F5-01',
        donationId: 'DON-F5', paymentId: 'PAY-F5',
        amount: 500001,
        paymentStatus: 'INITIATED',
        donationStatus: 'PENDING'
      });
      const f5 = vmSandbox.MidtransService.confirmPayment(
        makeConfirmPayload({
          order_id: 'INV-F5-01',
          midtrans_transaction_id: 'midtrans-tx-settle-f5',
          gross_amount: '500001.00'
        }),
        'TEST'
      );
      assert(f5.success === true && !f5.duplicate && !f5.skipped,
        'F5: Successful settlement → success=true');
      assert(f5.payment_status === 'SUCCESS', 'F5b: payment_status=SUCCESS returned');
      assert(f5.donation_status === 'PAID', 'F5c: donation_status=PAID returned');

      // Verify DB was actually updated
      const payRec = Object.values(paymentStore).find(r => r.payment_number === 'INV-F5-01');
      assert(payRec && payRec.status === 'SUCCESS', 'F5d: Payment record updated to SUCCESS in store');
      assert(payRec && payRec.external_reference_id === 'midtrans-tx-settle-f5',
        'F5e: external_reference_id set to Midtrans transaction_id');
      assert(payRec && payRec.paid_amount === 500001, 'F5f: paid_amount set correctly');

      const donRec = donationStore['DON-F5'];
      assert(donRec && donRec.status === 'PAID', 'F5g: Donation record updated to PAID in store');
      assert(donRec && donRec.actual_received_amount === 500001, 'F5h: actual_received_amount updated');
    }

    // ── F6: Expire notification ───────────────────────────────────────────────
    {
      seedOrder({
        paymentNumber: 'INV-F6-01',
        donationId: 'DON-F6', paymentId: 'PAY-F6',
        amount: 200000,
        paymentStatus: 'PENDING',
        donationStatus: 'PENDING'
      });
      const f6 = vmSandbox.MidtransService.confirmPayment(
        makeConfirmPayload({
          order_id: 'INV-F6-01',
          midtrans_transaction_id: 'midtrans-tx-expire-f6',
          gross_amount: '200000.00',
          transaction_status: 'expire',
          mapped_payment_status: 'EXPIRED',
          mapped_donation_status: 'EXPIRED',
          mapped_action: 'CANCEL'
        }),
        'TEST'
      );
      assert(f6.success === true && f6.payment_status === 'EXPIRED',
        'F6: Expire notification → EXPIRED');
      const donRec = donationStore['DON-F6'];
      assert(donRec && donRec.status === 'EXPIRED', 'F6b: Donation status set to EXPIRED');
    }

    // ── F7: Deny notification ─────────────────────────────────────────────────
    {
      seedOrder({
        paymentNumber: 'INV-F7-01',
        donationId: 'DON-F7', paymentId: 'PAY-F7',
        amount: 150000,
        paymentStatus: 'INITIATED',
        donationStatus: 'PENDING'
      });
      const f7 = vmSandbox.MidtransService.confirmPayment(
        makeConfirmPayload({
          order_id: 'INV-F7-01',
          midtrans_transaction_id: 'midtrans-tx-deny-f7',
          gross_amount: '150000.00',
          transaction_status: 'deny',
          mapped_payment_status: 'FAILED',
          mapped_donation_status: 'CANCELLED',
          mapped_action: 'CANCEL'
        }),
        'TEST'
      );
      assert(f7.success === true && f7.payment_status === 'FAILED',
        'F7: Deny notification → FAILED');
      const donRec = donationStore['DON-F7'];
      assert(donRec && donRec.status === 'CANCELLED', 'F7b: Donation status set to CANCELLED');
    }

    // ── F8: Missing order_id in payload ──────────────────────────────────────
    {
      const f8 = vmSandbox.MidtransService.confirmPayment(
        { ...makeConfirmPayload(), order_id: '' },
        'TEST'
      );
      assert(f8.success === false && f8.error === 'MISSING_ORDER_ID', 'F8: Empty order_id → MISSING_ORDER_ID');
    }

    // ── F9: Invalid gross_amount ──────────────────────────────────────────────
    {
      seedOrder({ paymentNumber: 'INV-F9-01', donationId: 'DON-F9', paymentId: 'PAY-F9', amount: 100000 });
      const f9 = vmSandbox.MidtransService.confirmPayment(
        { ...makeConfirmPayload({ order_id: 'INV-F9-01' }), gross_amount: 'not-a-number' },
        'TEST'
      );
      assert(f9.success === false && f9.error === 'INVALID_GROSS_AMOUNT', 'F9: Non-numeric gross_amount → INVALID_GROSS_AMOUNT');
    }

    // ── F10: MIDTRANS_WEBHOOK source is defined in Config ────────────────────
    assert(
      typeof vmSandbox.CONFIG !== 'undefined' &&
      vmSandbox.CONFIG.TRANSACTION_SOURCE.MIDTRANS_WEBHOOK === 'MIDTRANS_WEBHOOK',
      'F10: CONFIG.TRANSACTION_SOURCE.MIDTRANS_WEBHOOK exists in Config.gs'
    );

    // ── F11: Terminal donation status (REFUNDED) cannot be downgraded ─────────
    {
      seedOrder({
        paymentNumber: 'INV-F11-01',
        donationId: 'DON-F11', paymentId: 'PAY-F11',
        amount: 300000,
        paymentStatus: 'REFUNDED',
        donationStatus: 'REFUNDED'
      });
      const f11 = vmSandbox.MidtransService.confirmPayment(
        makeConfirmPayload({
          order_id: 'INV-F11-01',
          gross_amount: '300000.00',
          transaction_status: 'settlement',
          mapped_payment_status: 'SUCCESS',
          mapped_donation_status: 'PAID',
          mapped_action: 'CONFIRM'
        }),
        'TEST'
      );
      assert(f11.success === true && f11.skipped === true,
        'F11: REFUNDED payment cannot be overwritten by settlement → skipped');
    }

    // ── F12: checkPaymentStatus lookup for INV/... via 1-based column 3 ───────
    {
      seedOrder({
        paymentNumber: 'INV/20261125/F1201',
        donationId: 'DON-F12', paymentId: 'PAY-F12',
        amount: 100345,
        paymentStatus: 'INITIATED',
        donationStatus: 'PENDING'
      });
      const f12 = vmSandbox.MidtransService.checkPaymentStatus('INV/20261125/F1201', 'TEST');
      assert(f12.success === true &&
        f12.payment_id === 'PAY-F12' &&
        f12.donation_id === 'DON-F12' &&
        f12.payment_status === 'INITIATED' &&
        f12.donation_status === 'PENDING',
        'F12: checkPaymentStatus resolves INV/... strictly via 1-based colIndex=3 (payment_number)');
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Final results
    // ─────────────────────────────────────────────────────────────────────────
    console.log('\n' + '─'.repeat(60));
    console.log(`\x1b[1m${SUITE_NAME}\x1b[0m`);
    console.log(`  Total:  ${passed + failed}`);
    console.log(`  \x1b[32mPassed: ${passed}\x1b[0m`);
    if (failed > 0) {
      console.log(`  \x1b[31mFailed: ${failed}\x1b[0m`);
    } else {
      console.log(`  Failed: ${failed}`);
    }
    console.log('─'.repeat(60));

    if (failed > 0) {
      process.exitCode = 1;
    }

  })().catch(err => {
    console.error('\x1b[31mUnhandled test error:\x1b[0m', err);
    process.exitCode = 1;
  });
}
