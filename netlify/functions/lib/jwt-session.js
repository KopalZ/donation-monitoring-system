/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * jwt-session.js - Cryptographic Stateless JWT Session Manager (Milestone 3.2)
 * 
 * Implements standard HS256 JWT signing & verification using Node.js crypto.
 * Enforces timing-safe signature comparison and token expiration checks.
 * ============================================================================
 */

const crypto = require('crypto');

function base64UrlEncode(str) {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  return Buffer.from(base64, 'base64').toString('utf8');
}

/**
 * Sign session payload with HS256
 */
function signSessionJwt(payload, secret, expiresInSeconds = 1800) {
  if (!secret || typeof secret !== 'string') {
    throw new Error('SESSION_SECRET is required to sign JWT session');
  }
  if (!payload || typeof payload !== 'object') {
    throw new Error('Payload object is required');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const fullPayload = {
    sub: payload.sub,
    token_version: Number(payload.token_version) || 1,
    iat: nowSec,
    exp: nowSec + (typeof expiresInSeconds === 'number' ? expiresInSeconds : 1800)
  };

  const header = {
    alg: 'HS256',
    typ: 'JWT'
  };

  const encHeader = base64UrlEncode(JSON.stringify(header));
  const encPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const signingInput = `${encHeader}.${encPayload}`;

  const signature = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${signingInput}.${signature}`;
}

/**
 * Verify and decode session JWT with timing-safe signature check
 */
function verifySessionJwt(token, secret) {
  if (!secret || typeof secret !== 'string') {
    return { valid: false, error: 'SECRET_CONFIG_MISSING', message: 'SESSION_SECRET belum dikonfigurasi.' };
  }
  if (!token || typeof token !== 'string') {
    return { valid: false, error: 'EMPTY_TOKEN', message: 'Token sesi kosong.' };
  }

  const parts = token.split('.');
  if (parts.length !== 3) {
    return { valid: false, error: 'MALFORMED_TOKEN', message: 'Format token tidak valid.' };
  }

  const [encHeader, encPayload, encSig] = parts;

  // 1. Verify header
  let header;
  try {
    header = JSON.parse(base64UrlDecode(encHeader));
  } catch (err) {
    return { valid: false, error: 'INVALID_HEADER', message: 'Header token rusak.' };
  }

  if (header.alg !== 'HS256' || header.typ !== 'JWT') {
    return { valid: false, error: 'UNSUPPORTED_ALGORITHM', message: 'Algoritma JWT tidak didukung.' };
  }

  // 2. Compute expected signature
  const signingInput = `${encHeader}.${encPayload}`;
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(signingInput)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  // 3. Timing-safe comparison to prevent side-channel timing attacks
  const providedBuf = Buffer.from(encSig);
  const expectedBuf = Buffer.from(expectedSig);

  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, error: 'INVALID_SIGNATURE', message: 'Tanda tangan kriptografis token tidak valid.' };
  }

  // 4. Decode payload
  let payload;
  try {
    payload = JSON.parse(base64UrlDecode(encPayload));
  } catch (err) {
    return { valid: false, error: 'INVALID_PAYLOAD', message: 'Payload token rusak.' };
  }

  // 5. Expiration check
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp < nowSec) {
    return {
      valid: false,
      error: 'TOKEN_EXPIRED',
      message: 'Sesi token telah kedaluwarsa.',
      payload
    };
  }

  // 6. Mandatory claims check
  if (!payload.sub || typeof payload.sub !== 'string') {
    return { valid: false, error: 'MISSING_SUBJECT', message: 'Subject pengguna tidak ditemukan dalam token.' };
  }

  return {
    valid: true,
    payload
  };
}

module.exports = {
  signSessionJwt,
  verifySessionJwt,
  base64UrlEncode,
  base64UrlDecode
};
