/**
 * Netlify Serverless Function: bank-order.js
 *
 * Public BFF endpoint for MANUAL_BANK_TRANSFER orders (Sprint 3.3.2b),
 * strictly isolated from Midtrans (/api/donations/order) and /webhook/bank:
 * 1. POST /api/donations/bank-order    — Validates request, forces payment_method=MANUAL_BANK_TRANSFER,
 *                                        injects server-side gateway_secret, calls Apps Script create_donation,
 *                                        and returns official destination bank account details (fail-closed).
 * 2. GET  /api/donations/bank-channels — Returns only officially configured, active bank transfer channels.
 */

'use strict';

const crypto = require('crypto');
const { getCorsHeaders } = require('./lib/security');

const ALLOWED_BANK_CHANNELS = ['BRI', 'JAGO', 'BCA', 'MANDIRI', 'BNI', 'BSI'];
const PLACEHOLDER_MARKERS = ['CHANGE_ME', 'CONTOH', 'DUMMY', 'EXAMPLE', 'XXXX'];

function hasPlaceholderValue(val) {
  const upper = String(val || '').trim().toUpperCase();
  if (!upper) return true;
  return PLACEHOLDER_MARKERS.some(marker => upper.indexOf(marker) !== -1);
}

function validateDestinationAccount(account, expectedChannel) {
  if (!account || typeof account !== 'object') return null;
  const code = String(account.channel_code || expectedChannel || '').trim().toUpperCase();
  const bankName = String(account.bank_name || code).trim();
  const accountNumber = String(account.account_number || '').trim();
  const accountHolder = String(account.account_holder || '').trim();

  if (!code || !accountNumber || !accountHolder) return null;
  if (hasPlaceholderValue(accountNumber) || hasPlaceholderValue(accountHolder)) return null;

  return {
    channel_code: code,
    bank_name: bankName,
    account_number: accountNumber,
    account_holder: accountHolder
  };
}

exports.createHandler = function (injectedDeps = {}) {
  const fetchFn = injectedDeps.fetchFn !== undefined
    ? injectedDeps.fetchFn
    : (typeof fetch !== 'undefined' ? fetch : null);

  return async function (event) {
    const corsHeaders = getCorsHeaders(event);

    if (event.httpMethod === 'OPTIONS') {
      return { statusCode: 200, headers: corsHeaders, body: '' };
    }

    const appsScriptUrl = injectedDeps.appsScriptUrl || process.env.APPS_SCRIPT_URL || '';
    const gatewaySecret = injectedDeps.gatewaySecret !== undefined
      ? injectedDeps.gatewaySecret
      : (process.env.WEBHOOK_SECRET_KEY || '');

    // ── GET: Active Bank Channels Catalog (Public Read-Only) ─────────────────
    if (event.httpMethod === 'GET') {
      if (!appsScriptUrl) {
        return {
          statusCode: 503,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'CONFIG_MISSING',
            message: 'APPS_SCRIPT_URL belum dikonfigurasi.',
            data: []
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
            message: 'Fetch API tidak tersedia di runtime.',
            data: []
          })
        };
      }

      try {
        const targetUrl = new URL(appsScriptUrl);
        targetUrl.searchParams.set('action', 'bank_channels');

        const resp = await fetchFn(targetUrl.toString(), {
          method: 'GET',
          headers: { 'Accept': 'application/json' }
        });
        const text = await resp.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch (parseErr) {
          parsed = null;
        }

        if (!parsed || parsed.success !== true || !Array.isArray(parsed.data)) {
          return {
            statusCode: 502,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'BAD_GATEWAY',
              message: 'Gagal memuat daftar kanal transfer bank dari backend.',
              data: []
            })
          };
        }

        const safeChannels = parsed.data
          .filter(item => item && ALLOWED_BANK_CHANNELS.includes(String(item.channel_code || '').trim().toUpperCase()))
          .map(item => ({
            channel_code: String(item.channel_code).trim().toUpperCase(),
            bank_name: String(item.bank_name || item.channel_code).trim()
          }));

        return {
          statusCode: 200,
          headers: corsHeaders,
          body: JSON.stringify({
            success: true,
            count: safeChannels.length,
            data: safeChannels
          })
        };
      } catch (err) {
        return {
          statusCode: 502,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'BAD_GATEWAY',
            message: 'Gagal menghubungi backend untuk memeriksa kanal transfer bank: ' + err.message,
            data: []
          })
        };
      }
    }

    // ── POST: Create MANUAL_BANK_TRANSFER Order ──────────────────────────────
    if (event.httpMethod !== 'POST') {
      return {
        statusCode: 405,
        headers: corsHeaders,
        body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED' })
      };
    }

    if (!appsScriptUrl || !String(gatewaySecret || '').trim()) {
      return {
        statusCode: 503,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'CONFIG_MISSING',
          message: 'APPS_SCRIPT_URL dan WEBHOOK_SECRET_KEY wajib dikonfigurasi di server.'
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

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'INVALID_INPUT',
          message: 'Payload permintaan donasi tidak valid.'
        })
      };
    }

    const isAnonymous = Boolean(body.is_anonymous === true || body.is_anonymous === 'true' || body.is_anonymous === 'TRUE');
    const donorName = String(body.donor_name || body.name || '').trim();
    if (!donorName && !isAnonymous) {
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
    const cleanedAmountStr = typeof rawAmount === 'number'
      ? String(rawAmount)
      : String(rawAmount || '').replace(/^rp\s*/i, '').replace(/\./g, '').trim();
    const numAmount = Number(cleanedAmountStr);
    if (!cleanedAmountStr || isNaN(numAmount) || !isFinite(numAmount) || Math.floor(numAmount) !== numAmount || numAmount < 10000) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'INVALID_AMOUNT',
          message: 'Nominal donasi harus bilangan bulat minimal Rp 10.000.'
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

    const channelCode = String(body.channel_code || body.bank_code || '').trim().toUpperCase();
    if (!channelCode) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'MISSING_CHANNEL_CODE',
          message: 'Kode bank tujuan (channel_code) wajib dipilih.'
        })
      };
    }
    if (!ALLOWED_BANK_CHANNELS.includes(channelCode)) {
      return {
        statusCode: 400,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'INVALID_CHANNEL_CODE',
          message: 'Kanal bank "' + channelCode + '" tidak dikenali atau tidak didukung.'
        })
      };
    }

    const donorEmail = String(body.donor_email || body.email || '').trim();
    const donorPhone = String(body.donor_phone || body.phone || '').trim();
    const messageDoa = String(body.message_doa || body.message || '').trim();
    const idempotencyKey = String(
      body.idempotency_key ||
      ('idem-bank-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'))
    ).trim();

    let orderResult;
    let upstreamHttpStatus = 200;
    try {
      const targetUrl = new URL(appsScriptUrl);
      targetUrl.searchParams.set('action', 'create_donation');

      // Server-enforced contract: always force MANUAL_BANK_TRANSFER & inject server gateway_secret.
      const appsScriptPayload = {
        action: 'create_donation',
        gateway_secret: String(gatewaySecret).trim(),
        program_id: programId,
        amount: numAmount,
        donor_name: isAnonymous ? 'Anonim' : donorName,
        donor_email: donorEmail,
        donor_phone: donorPhone,
        is_anonymous: isAnonymous,
        message_doa: messageDoa,
        is_message_public: Boolean(body.is_message_public !== false),
        is_alumni: Boolean(body.is_alumni === true || body.is_alumni === 'true'),
        alumni_faculty: String(body.alumni_faculty || '').trim(),
        alumni_graduation_year: String(body.alumni_graduation_year || '').trim(),
        payment_method: 'MANUAL_BANK_TRANSFER',
        channel_code: channelCode,
        idempotency_key: idempotencyKey
      };

      const response = await fetchFn(targetUrl.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(appsScriptPayload)
      });

      upstreamHttpStatus = Number(response.status) || 200;
      const text = await response.text();
      try {
        orderResult = JSON.parse(text);
      } catch (parseErr) {
        return {
          statusCode: 502,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'BAD_GATEWAY',
            message: 'Respons backend Apps Script bukan JSON valid.'
          })
        };
      }
    } catch (err) {
      return {
        statusCode: 502,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'BAD_GATEWAY',
          message: 'Gagal membuat pesanan transfer bank ke backend Apps Script: ' + err.message
        })
      };
    }

    if (upstreamHttpStatus === 401 || (orderResult && orderResult.error === 'UNAUTHORIZED')) {
      return {
        statusCode: 401,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'UNAUTHORIZED',
          message: 'Otorisasi internal gateway ditolak oleh backend.'
        })
      };
    }

    if (!orderResult || !orderResult.success || !orderResult.data) {
      const errStatus = Number(orderResult && orderResult.statusCode) || (upstreamHttpStatus >= 400 ? upstreamHttpStatus : 400);
      return {
        statusCode: errStatus,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: (orderResult && orderResult.error) || 'ORDER_CREATION_FAILED',
          message: (orderResult && orderResult.message) || 'Gagal membuat pesanan transfer bank.'
        })
      };
    }

    const donationData = orderResult.data.donation;
    const paymentData = orderResult.data.payment;
    const destAccount = validateDestinationAccount(orderResult.data.destination_account, channelCode);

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

    if (!destAccount) {
      return {
        statusCode: 503,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'BANK_CHANNEL_UNAVAILABLE',
          message: 'Rekening tujuan resmi untuk bank "' + channelCode + '" belum tersedia atau tidak valid.'
        })
      };
    }

    const orderId = String(paymentData.payment_number || paymentData.id);
    const totalAmount = Math.round(Number(paymentData.amount || donationData.total_amount) || numAmount);
    const baseAmount = Math.round(Number(donationData.target_amount) || numAmount);
    const uniqueCode = Number(donationData.unique_code) || 0;
    const httpCode = orderResult.idempotent_replay ? 200 : 201;

    return {
      statusCode: httpCode,
      headers: corsHeaders,
      body: JSON.stringify({
        success: true,
        idempotent_replay: Boolean(orderResult.idempotent_replay),
        order_id: orderId,
        donation_id: String(donationData.id),
        payment_id: String(paymentData.id),
        payment_method: 'MANUAL_BANK_TRANSFER',
        channel_code: String(paymentData.channel_code || destAccount.channel_code),
        base_amount: baseAmount,
        unique_code: uniqueCode,
        total_amount: totalAmount,
        destination_account: destAccount,
        donation_status: String(donationData.status || 'PENDING'),
        payment_status: String(paymentData.status || 'INITIATED'),
        expires_at: String(paymentData.expires_at || ''),
        grace_period_expires_at: String(paymentData.grace_period_expires_at || ''),
        data: {
          donation: donationData,
          payment: paymentData,
          destination_account: destAccount
        },
        message: orderResult.message || 'Pesanan transfer bank berhasil dibuat. Silakan transfer tepat sesuai nominal unik sebelum batas waktu berakhir.'
      })
    };
  };
};

exports.handler = exports.createHandler();
