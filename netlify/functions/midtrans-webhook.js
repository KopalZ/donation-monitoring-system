/**
 * Netlify Serverless Function: midtrans-webhook.js
 * Receives and validates Midtrans payment notification webhooks.
 *
 * Midtrans sends a POST request with JSON body containing:
 *   order_id, status_code, gross_amount, payment_type,
 *   transaction_status, fraud_status, signature_key, transaction_id, ...
 *
 * Authentication: SHA-512 signature (NOT X-Webhook-Secret)
 *   signature = SHA512(order_id + status_code + gross_amount + ServerKey)
 *
 * This handler is ISOLATED from the bank-email webhook pipeline.
 * It uses a separate route (/webhook/midtrans) and separate secrets.
 *
 * Sandbox only — no real Midtrans credentials are used here.
 */

'use strict';

const crypto = require('crypto');
const { getCorsHeaders } = require('./lib/security');

// ─────────────────────────────────────────────────────────────────────────────
// Midtrans → System Status Mapping
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Maps Midtrans transaction_status + fraud_status to system payment/donation
 * status enums.
 *
 * Returns:
 *   {
 *     paymentStatus:  'SUCCESS' | 'PENDING' | 'FAILED' | 'EXPIRED',
 *     donationStatus: 'PAID'    | 'PENDING' | 'CANCELLED' | 'EXPIRED' | 'IN_DOUBT',
 *     action:         'CONFIRM' | 'PENDING' | 'CANCEL' | 'SKIP',
 *     reason:         string
 *   }
 *
 * "SKIP" means the event is informational only and requires no DB mutation
 * (e.g. a pending notification that arrives after payment is already settled).
 */
function mapMidtransStatus(transactionStatus, fraudStatus) {
  const ts = String(transactionStatus || '').toLowerCase().trim();
  const fs = String(fraudStatus || '').toLowerCase().trim();

  switch (ts) {
    case 'settlement':
      return {
        paymentStatus: 'SUCCESS',
        donationStatus: 'PAID',
        action: 'CONFIRM',
        reason: 'Midtrans settlement — payment confirmed'
      };

    case 'capture':
      if (fs === 'challenge') {
        return {
          paymentStatus: 'PENDING',
          donationStatus: 'IN_DOUBT',
          action: 'PENDING',
          reason: 'Midtrans capture with fraud_status=challenge — manual review required'
        };
      }
      // accept or empty → confirmed
      return {
        paymentStatus: 'SUCCESS',
        donationStatus: 'PAID',
        action: 'CONFIRM',
        reason: 'Midtrans capture accepted'
      };

    case 'pending':
      return {
        paymentStatus: 'PENDING',
        donationStatus: 'PENDING',
        action: 'PENDING',
        reason: 'Midtrans pending — awaiting payment from customer'
      };

    case 'deny':
      return {
        paymentStatus: 'FAILED',
        donationStatus: 'CANCELLED',
        action: 'CANCEL',
        reason: 'Midtrans deny — payment denied by bank/issuer'
      };

    case 'expire':
      return {
        paymentStatus: 'EXPIRED',
        donationStatus: 'EXPIRED',
        action: 'CANCEL',
        reason: 'Midtrans expire — payment window expired'
      };

    case 'cancel':
      return {
        paymentStatus: 'FAILED',
        donationStatus: 'CANCELLED',
        action: 'CANCEL',
        reason: 'Midtrans cancel — payment cancelled'
      };

    case 'failure':
      return {
        paymentStatus: 'FAILED',
        donationStatus: 'CANCELLED',
        action: 'CANCEL',
        reason: 'Midtrans failure — general payment failure'
      };

    case 'refund':
      return {
        paymentStatus: 'REFUNDED',
        donationStatus: 'REFUNDED',
        action: 'REFUND',
        reason: 'Midtrans refund — payment refunded'
      };

    case 'partial_refund':
      return {
        paymentStatus: 'SUCCESS',
        donationStatus: 'PAID',
        action: 'REFUND',
        reason: 'Midtrans partial refund — partial amount refunded'
      };

    default:
      return {
        paymentStatus: 'FAILED',
        donationStatus: 'CANCELLED',
        action: 'SKIP',
        reason: `Midtrans unknown status: "${transactionStatus}" — skipped`
      };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Signature Validation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Validates Midtrans notification signature.
 *
 * Formula: SHA512(order_id + status_code + gross_amount + serverKey)
 *
 * Uses crypto.timingSafeEqual to prevent timing-based oracle attacks.
 * Both buffers are padded to the same length before comparison.
 */
function validateMidtransSignature(orderId, statusCode, grossAmount, serverKey, receivedSignature) {
  if (!orderId || !statusCode || !serverKey) {
    return false;
  }
  if (grossAmount === undefined || grossAmount === null || grossAmount === '') {
    return false;
  }
  if (!receivedSignature || typeof receivedSignature !== 'string') {
    return false;
  }

  // Midtrans always signs gross_amount exactly as the 2-decimal string it sent
  // (e.g. "10724.00"). If an intermediary re-serialized it as a JSON number
  // (10724), restore the canonical 2-decimal form so the hash input matches
  // what Midtrans signed. Do NOT reformat when the payload is already a
  // string — the exact bytes Midtrans sent must be hashed.
  const grossStr = typeof grossAmount === 'number'
    ? grossAmount.toFixed(2)
    : String(grossAmount);

  // The server key arrives via environment configuration; pasted values often
  // carry a trailing newline/CRLF or stray space. Midtrans never signs with
  // whitespace, so trim it before hashing (env hygiene, not payload mutation).
  const cleanKey = String(serverKey).trim();

  const raw = String(orderId) + String(statusCode) + grossStr + cleanKey;
  const computed = crypto.createHash('sha512').update(raw, 'utf8').digest('hex');

  // Hex comparison is case-insensitive; trim transport whitespace from the
  // received signature too.
  const received = String(receivedSignature).trim().toLowerCase();

  try {
    // timingSafeEqual requires equal-length buffers
    const a = Buffer.from(computed, 'hex');
    const b = Buffer.from(received, 'hex');
    if (a.length !== b.length) {
      return false;
    }
    return crypto.timingSafeEqual(a, b);
  } catch (e) {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Payload Validation
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Validates required Midtrans notification fields.
 * Returns { valid: bool, errors: string[] }
 */
function validateMidtransPayload(body) {
  const errors = [];

  const requiredFields = [
    'order_id',
    'status_code',
    'gross_amount',
    'transaction_status',
    'transaction_id',
    'signature_key'
  ];

  for (const field of requiredFields) {
    if (!body[field] && body[field] !== 0) {
      errors.push(`Missing required field: ${field}`);
    }
  }

  if (body.gross_amount !== undefined) {
    const amount = parseFloat(String(body.gross_amount).replace(/,/g, ''));
    if (isNaN(amount) || amount <= 0) {
      errors.push('gross_amount must be a positive numeric value');
    }
  }

  if (body.order_id && typeof body.order_id !== 'string') {
    errors.push('order_id must be a string');
  }

  return { valid: errors.length === 0, errors };
}

// ─────────────────────────────────────────────────────────────────────────────
// Forward to Apps Script Backend
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Forwards the validated, mapped Midtrans notification to Apps Script
 * via the internal gateway (gateway_secret in POST body, never in URL).
 */
async function forwardToAppsScript(appsScriptUrl, gatewaySecret, fetchFn, payload) {
  const targetUrl = new URL(appsScriptUrl);
  targetUrl.searchParams.set('action', 'confirm_midtrans_payment');

  const body = {
    action: 'confirm_midtrans_payment',
    gateway_secret: gatewaySecret,
    ...payload
  };

  const response = await fetchFn(targetUrl.toString(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    parsed = { raw: text };
  }

  const appStatus = parsed.statusCode || (parsed.success === false ? 400 : (response.status || 200));
  return { httpStatus: appStatus, body: parsed };
}

// ─────────────────────────────────────────────────────────────────────────────
// Handler Factory (dependency-injected for testing)
// ─────────────────────────────────────────────────────────────────────────────

exports.createHandler = function (injectedDeps = {}) {
  const fetchFn = injectedDeps.fetchFn !== undefined ? injectedDeps.fetchFn : (typeof fetch !== 'undefined' ? fetch : null);

  return async function (event, context) {
    const corsHeaders = getCorsHeaders(event);

    // ── OPTIONS preflight ────────────────────────────────────────────────────
    if (event.httpMethod === 'OPTIONS') {
      return { statusCode: 200, headers: corsHeaders, body: '' };
    }

    // ── Method guard ─────────────────────────────────────────────────────────
    if (event.httpMethod !== 'POST') {
      return {
        statusCode: 405,
        headers: corsHeaders,
        body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED' })
      };
    }

    // ── Midtrans Dashboard "test ping" acknowledgement ─────────────────────
    // When the Payment Notification URL is saved in Midtrans Dashboard, it sends
    // a synthetic POST (often an empty body, missing signature_key, or an
    // order_id like "payment_notif_test_..."). Acknowledge immediately with
    // 200 so the Dashboard accepts the URL. These pings carry no data and are
    // NEVER forwarded to Apps Script. Real notifications are unaffected:
    // SHA-512 signature_key verification below remains enforced for everything
    // else.
    const rawBody = String(event.body || '');
    const isTestPingBody = !rawBody.trim();

    if (isTestPingBody) {
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          success: true,
          message: 'Midtrans webhook test ping acknowledged'
        })
      };
    }

    let parsedBody = null;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch (e) {
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          success: true,
          message: 'Midtrans webhook test ping acknowledged'
        })
      };
    }

    if (parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody) &&
        typeof parsedBody.order_id === 'string' &&
        parsedBody.order_id.startsWith('payment_notif_test_')) {
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          success: true,
          message: 'Midtrans webhook test ping acknowledged'
        })
      };
    }

    // ── Config resolution ────────────────────────────────────────────────────
    // Trim pasted environment values (newlines/CRLF/stray spaces from the
    // Netlify UI or .env files are a common cause of valid signatures being
    // rejected with 401).
    const serverKey = String(
  injectedDeps.serverKey !== undefined
    ? injectedDeps.serverKey
    : (process.env.MIDTRANS_WEBHOOK_KEY || process.env.MIDTRANS_SERVER_KEY || '')
  ).trim();

    const appsScriptUrl = String(injectedDeps.appsScriptUrl || process.env.APPS_SCRIPT_URL || '').trim();
    const gatewaySecret = String(injectedDeps.gatewaySecret || process.env.WEBHOOK_SECRET_KEY || '').trim();

    if (!serverKey) {
      return {
        statusCode: 503,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'CONFIG_MISSING',
          message: 'MIDTRANS_SERVER_KEY belum dikonfigurasi di environment.'
        })
      };
    }

    if (!appsScriptUrl || !gatewaySecret) {
      return {
        statusCode: 503,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'CONFIG_MISSING',
          message: 'APPS_SCRIPT_URL dan WEBHOOK_SECRET_KEY wajib dikonfigurasi.'
        })
      };
    }

    // ── Body (already parsed & test-ping filtered above) ─────────────────────
    const body = parsedBody || {};

    // ── Field validation ─────────────────────────────────────────────────────
    const fieldCheck = validateMidtransPayload(body);
    if (!fieldCheck.valid) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'VALIDATION_FAILED',
          errors: fieldCheck.errors
        })
      };
    }

    // ── Signature validation ─────────────────────────────────────────────────
    const sigValid = validateMidtransSignature(
      body.order_id,
      body.status_code,
      body.gross_amount,
      serverKey,
      body.signature_key
    );

    if (!sigValid) {
      return {
        statusCode: 401,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'INVALID_SIGNATURE',
          message: 'Signature Midtrans tidak valid. Notifikasi ditolak.'
        })
      };
    }

    // ── Status mapping ───────────────────────────────────────────────────────
    const statusMap = mapMidtransStatus(body.transaction_status, body.fraud_status);

    // ── Skip unknown/unhandled statuses without error ────────────────────────
    if (statusMap.action === 'SKIP') {
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          success: true,
          skipped: true,
          reason: statusMap.reason
        })
      };
    }

    // ── Forward to Apps Script ────────────────────────────────────────────────
    if (!fetchFn) {
      return {
        statusCode: 500,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'FETCH_UNAVAILABLE',
          message: 'Fetch API tidak tersedia di runtime.'
        })
      };
    }

    const forwardPayload = {
      // Midtrans identifiers
      order_id: body.order_id,
      midtrans_transaction_id: body.transaction_id,
      // Raw Midtrans fields (for audit)
      transaction_status: body.transaction_status,
      fraud_status: body.fraud_status || '',
      payment_type: body.payment_type || '',
      gross_amount: body.gross_amount,
      status_code: body.status_code,
      transaction_time: body.transaction_time || '',
      // Refund fields (optional — present on refund / partial_refund notifications)
      refund_amount: body.refund_amount !== undefined ? body.refund_amount : '',
      refund_id: body.refund_id || '',
      refund_key: body.refund_key || '',
      refund_chargeback_id: body.refund_chargeback_id || '',
      refunds: Array.isArray(body.refunds) ? body.refunds : undefined,
      // System-mapped values
      mapped_payment_status: statusMap.paymentStatus,
      mapped_donation_status: statusMap.donationStatus,
      mapped_action: statusMap.action,
      mapped_reason: statusMap.reason,
      // Source tag (separates Midtrans from bank-email pipeline)
      source: 'MIDTRANS_WEBHOOK'
    };

    try {
      const result = await forwardToAppsScript(appsScriptUrl, gatewaySecret, fetchFn, forwardPayload);

      // If Apps Script returns duplicate signal, treat as 200 (idempotent OK)
      if (result.body && result.body.duplicate) {
        return {
          statusCode: 200,
          headers: corsHeaders,
          body: JSON.stringify({
            success: true,
            duplicate: true,
            message: result.body.message || 'Duplicate notification — already processed'
          })
        };
      }

      return {
        statusCode: result.httpStatus >= 200 && result.httpStatus < 300 ? 200 : result.httpStatus,
        headers: corsHeaders,
        body: JSON.stringify(result.body)
      };
    } catch (err) {
      return {
        statusCode: 502,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'BAD_GATEWAY',
          message: 'Gagal meneruskan notifikasi Midtrans ke backend: ' + err.message
        })
      };
    }
  };
};

// Export individual helpers for unit testing
exports.validateMidtransSignature = validateMidtransSignature;
exports.validateMidtransPayload = validateMidtransPayload;
exports.mapMidtransStatus = mapMidtransStatus;

exports.handler = exports.createHandler();
