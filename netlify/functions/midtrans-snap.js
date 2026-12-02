/**
 * Netlify Serverless Function: midtrans-snap.js
 *
 * BFF endpoint for:
 * 1. POST /api/donations/order — Creates a donation order in Apps Script, then
 *    requests a Midtrans Snap transaction token.
 * 2. GET  /api/donations/status — Checks verified backend payment status for an order.
 *
 * Sandbox & Mock Safe:
 * - When MIDTRANS_SERVER_KEY is a real Sandbox key, calls Midtrans Snap API.
 * - When offline, in local test, or when credentials are placeholders, generates
 *   a deterministic mock Snap token with is_mock: true.
 * - Never leaks secrets to the client.
 */

'use strict';

const crypto = require('crypto');
const { getCorsHeaders } = require('./lib/security');

const SANDBOX_SNAP_API_URL = 'https://app.sandbox.midtrans.com/snap/v1/transactions';

/**
 * Checks if a Midtrans Server Key is real vs placeholder/mock
 */
function isRealServerKey(key) {
  if (!key || typeof key !== 'string') return false;
  const k = key.trim();
  if (k.length < 15) return false;
  if (k.includes('CHANGE_ME') || k.startsWith('mock-')) return false;
  return true;
}

/**
 * Creates handler with dependency injection for unit testing
 */
exports.createHandler = function (injectedDeps = {}) {
  const fetchFn = injectedDeps.fetchFn !== undefined
    ? injectedDeps.fetchFn
    : (typeof fetch !== 'undefined' ? fetch : null);

  return async function (event, context) {
    const corsHeaders = getCorsHeaders(event);

    // ── OPTIONS Preflight ───────────────────────────────────────────────────
    if (event.httpMethod === 'OPTIONS') {
      return { statusCode: 200, headers: corsHeaders, body: '' };
    }

    const appsScriptUrl = injectedDeps.appsScriptUrl || process.env.APPS_SCRIPT_URL || '';
    const gatewaySecret = injectedDeps.gatewaySecret || process.env.WEBHOOK_SECRET_KEY || '';
    const serverKey = injectedDeps.serverKey !== undefined
      ? injectedDeps.serverKey
      : (process.env.MIDTRANS_SERVER_KEY || '');
    const clientKey = injectedDeps.clientKey || process.env.MIDTRANS_CLIENT_KEY || 'SB-Mid-client-MOCK';

    // ── GET: Check Payment Status ───────────────────────────────────────────
    if (event.httpMethod === 'GET') {
      const orderId = String(
        event.queryStringParameters?.order_id ||
        event.queryStringParameters?.id || ''
      ).trim();

      if (!orderId) {
        return {
          statusCode: 400,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'MISSING_ORDER_ID',
            message: 'Parameter order_id wajib disertakan.'
          })
        };
      }

      if (!appsScriptUrl) {
        return {
          statusCode: 503,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'CONFIG_MISSING',
            message: 'APPS_SCRIPT_URL belum dikonfigurasi.'
          })
        };
      }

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

      try {
        const targetUrl = new URL(appsScriptUrl);
        targetUrl.searchParams.set('action', 'check_payment_status');
        targetUrl.searchParams.set('order_id', orderId);

        const response = await fetchFn(targetUrl.toString(), {
          method: 'GET',
          headers: { 'Accept': 'application/json' }
        });

        const text = await response.text();
        let data;
        try {
          data = JSON.parse(text);
        } catch (e) {
          data = { raw: text };
        }

        const statusCode = response.status >= 200 && response.status < 300 ? 200 : (response.status || 400);
        return {
          statusCode: statusCode,
          headers: corsHeaders,
          body: JSON.stringify(data)
        };
      } catch (err) {
        return {
          statusCode: 502,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'BAD_GATEWAY',
            message: 'Gagal memeriksa status pembayaran ke backend: ' + err.message
          })
        };
      }
    }

    // ── Method Guard for Order Creation ─────────────────────────────────────
    if (event.httpMethod !== 'POST') {
      return {
        statusCode: 405,
        headers: corsHeaders,
        body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED' })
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

    // ── Parse Request Body ──────────────────────────────────────────────────
    let body = {};
    try {
      body = JSON.parse(event.body || '{}');
    } catch (e) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'INVALID_JSON',
          message: 'Body request bukan JSON valid: ' + e.message
        })
      };
    }

    // ── Validate Input ──────────────────────────────────────────────────────
    const donorName = String(body.donor_name || body.name || '').trim();
    if (!donorName && !body.is_anonymous) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'MISSING_DONOR_NAME',
          message: 'Nama donatur wajib diisi.'
        })
      };
    }

    const rawAmount = body.amount !== undefined ? body.amount : body.target_amount;
    const numAmount = parseInt(String(rawAmount || '').replace(/[^\d]/g, ''), 10);
    if (isNaN(numAmount) || numAmount < 10000) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'INVALID_AMOUNT',
          message: 'Nominal donasi minimal Rp 10.000.'
        })
      };
    }

    const programId = String(body.program_id || '').trim();
    if (!programId || !/^[a-zA-Z0-9_-]{1,64}$/.test(programId)) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'MISSING_PROGRAM_ID',
          message: 'Parameter program_id wajib dipilih dan harus valid.'
        })
      };
    }

    const donorEmail = String(body.donor_email || body.email || '').trim();
    const donorPhone = String(body.donor_phone || body.phone || '').trim();
    const isAnonymous = Boolean(body.is_anonymous === true || body.is_anonymous === 'true');
    const messageDoa = String(body.message_doa || body.message || '').trim();

    // Idempotency key: use provided or generate stable unique key
    const idempotencyKey = String(
      body.idempotency_key ||
      ('idem-midtrans-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'))
    ).trim();

    // ── Step 1: Create Order in Apps Script ─────────────────────────────────
    let orderResult;
    try {
      const targetUrl = new URL(appsScriptUrl);
      targetUrl.searchParams.set('action', 'create_donation');

      const appsScriptPayload = {
        action: 'create_donation',
        gateway_secret: gatewaySecret,
        program_id: programId,
        amount: numAmount,
        donor_name: isAnonymous ? 'Anonim' : donorName,
        donor_email: donorEmail,
        donor_phone: donorPhone,
        is_anonymous: isAnonymous,
        message_doa: messageDoa,
        is_message_public: true,
        is_alumni: Boolean(body.is_alumni === true || body.is_alumni === 'true'),
        alumni_faculty: String(body.alumni_faculty || '').trim(),
        alumni_graduation_year: String(body.alumni_graduation_year || '').trim(),
        payment_method: 'PAYMENT_GATEWAY',
        channel_code: 'MIDTRANS',
        idempotency_key: idempotencyKey
      };

      const response = await fetchFn(targetUrl.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(appsScriptPayload)
      });

      const text = await response.text();
      try {
        orderResult = JSON.parse(text);
      } catch (e) {
        orderResult = { success: false, message: 'Invalid response from Apps Script: ' + text };
      }
    } catch (err) {
      return {
        statusCode: 502,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'BAD_GATEWAY',
          message: 'Gagal membuat pesanan donasi ke backend Apps Script: ' + err.message
        })
      };
    }

    if (!orderResult || !orderResult.success || !orderResult.data) {
      return {
        statusCode: orderResult?.statusCode || 400,
        headers: corsHeaders,
        body: JSON.stringify(orderResult || {
          success: false,
          error: 'ORDER_CREATION_FAILED',
          message: 'Gagal membuat pesanan donasi.'
        })
      };
    }

    const donationData = orderResult.data.donation;
    const paymentData = orderResult.data.payment;
    if (!donationData || !paymentData) {
      return {
        statusCode: 502,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'INVALID_ORDER_RESPONSE',
          message: 'Respons pesanan donasi dari backend tidak lengkap.'
        })
      };
    }
    // Order ID for Midtrans is the unique payment_number (e.g. INV-20261117-XXXXX)
    const orderId = String(paymentData.payment_number || paymentData.id);
    const grossAmount = Math.round(Number(paymentData.amount) || numAmount);

    // ── Step 2: Request Snap Token from Midtrans ────────────────────────────
    let snapToken = '';
    let redirectUrl = '';
    let isMock = false;

    if (isRealServerKey(serverKey)) {
      try {
        const snapPayload = {
          transaction_details: {
            order_id: orderId,
            gross_amount: grossAmount
          },
          customer_details: {
            first_name: isAnonymous ? 'Donatur Pendidikan' : donorName,
            email: isAnonymous ? 'anonim@donasi-pendidikan.example' : (donorEmail || 'donatur@donasi-pendidikan.example'),
            phone: isAnonymous ? '' : (donorPhone || '081234567890')
          },
          item_details: [
            {
              id: donationData.program_id || 'DONATION',
              price: grossAmount,
              quantity: 1,
              name: 'Donasi Bantuan Pendidikan'
            }
          ]
        };

        const authHeader = 'Basic ' + Buffer.from(serverKey.trim() + ':').toString('base64');
        const snapResponse = await fetchFn(SANDBOX_SNAP_API_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'Authorization': authHeader
          },
          body: JSON.stringify(snapPayload)
        });

        const snapText = await snapResponse.text();
        let snapJson;
        try {
          snapJson = JSON.parse(snapText);
        } catch (e) {
          snapJson = {};
        }

        if (snapResponse.status === 201 || (snapJson && snapJson.token)) {
          snapToken = snapJson.token;
          redirectUrl = snapJson.redirect_url || `https://app.sandbox.midtrans.com/snap/v2/vtweb/${snapToken}`;
        } else {
          // If Midtrans sandbox API returns error, fall back to mock token with note
          isMock = true;
          snapToken = 'mock-snap-token-' + orderId;
          redirectUrl = 'https://app.sandbox.midtrans.com/snap/v2/vtweb/' + snapToken;
        }
      } catch (snapErr) {
        // Fall back to mock token in case of network restriction / sandbox offline
        isMock = true;
        snapToken = 'mock-snap-token-' + orderId;
        redirectUrl = 'https://app.sandbox.midtrans.com/snap/v2/vtweb/' + snapToken;
      }
    } else {
      // Mock Sandbox Mode (safe for testing without active Midtrans account)
      isMock = true;
      snapToken = 'mock-snap-token-' + orderId;
      redirectUrl = 'https://app.sandbox.midtrans.com/snap/v2/vtweb/' + snapToken;
    }

    return {
      statusCode: 201,
      headers: corsHeaders,
      body: JSON.stringify({
        success: true,
        order_id: orderId,
        donation_id: donationData.id,
        payment_id: paymentData.id,
        gross_amount: grossAmount,
        snap_token: snapToken,
        redirect_url: redirectUrl,
        is_mock: isMock,
        client_key: clientKey,
        data: {
          donation: donationData,
          payment: paymentData
        },
        message: 'Pesanan donasi berhasil dibuat dan token Snap diterbitkan.'
      })
    };
  };
};

exports.handler = exports.createHandler();
