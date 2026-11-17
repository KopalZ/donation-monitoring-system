/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * google-verifier.js - Server-Side Google Identity ID Token Verifier (Milestone 3.2)
 * 
 * Cryptographically verifies Google Identity Services ID Tokens via google-auth-library.
 * Validates RSA signature, issuer, audience, expiry, and email_verified status.
 * ============================================================================
 */

let OAuth2Client;
try {
  OAuth2Client = require('google-auth-library').OAuth2Client;
} catch (e) {
  // Graceful fallback if library not yet installed in mock environment
  OAuth2Client = null;
}

const ALLOWED_ISSUERS = [
  'accounts.google.com',
  'https://accounts.google.com'
];

/**
 * Verify Google ID Token against Google Public JWKS and Client ID
 */
async function verifyGoogleIdToken(idToken, googleClientId, options = {}) {
  if (!idToken || typeof idToken !== 'string') {
    return {
      valid: false,
      statusCode: 400,
      error: 'MISSING_ID_TOKEN',
      message: 'Google ID Token wajib disertakan.'
    };
  }

  if (!googleClientId || typeof googleClientId !== 'string') {
    return {
      valid: false,
      statusCode: 500,
      error: 'CONFIG_MISSING',
      message: 'GOOGLE_CLIENT_ID belum dikonfigurasi di environment server.'
    };
  }

  // 1. Dependency injection for unit tests
  if (options.verifyIdTokenFn) {
    try {
      const mockResult = await options.verifyIdTokenFn(idToken, googleClientId);
      return validateGoogleClaims(mockResult, googleClientId);
    } catch (err) {
      return {
        valid: false,
        statusCode: 401,
        error: err.code || 'INVALID_GOOGLE_TOKEN',
        message: err.message || 'Verifikasi ID Token Google gagal.'
      };
    }
  }

  // 2. Production verification via google-auth-library
  if (!OAuth2Client) {
    return {
      valid: false,
      statusCode: 500,
      error: 'LIBRARY_NOT_AVAILABLE',
      message: 'google-auth-library tidak tersedia di lingkungan runtime.'
    };
  }

  try {
    const client = options.client || new OAuth2Client(googleClientId);
    const ticket = await client.verifyIdToken({
      idToken: idToken,
      audience: googleClientId
    });

    const payload = ticket.getPayload();
    return validateGoogleClaims(payload, googleClientId);
  } catch (err) {
    let errorCode = 'INVALID_GOOGLE_TOKEN';
    let statusCode = 401;

    const errMsg = String(err.message || '').toLowerCase();
    if (errMsg.includes('expired')) {
      errorCode = 'TOKEN_EXPIRED';
    } else if (errMsg.includes('audience') || errMsg.includes('wrong recipient')) {
      errorCode = 'AUDIENCE_MISMATCH';
    } else if (errMsg.includes('signature')) {
      errorCode = 'INVALID_SIGNATURE';
    } else if (errMsg.includes('issuer')) {
      errorCode = 'INVALID_ISSUER';
    }

    return {
      valid: false,
      statusCode: statusCode,
      error: errorCode,
      message: 'Verifikasi Google ID Token gagal: ' + err.message
    };
  }
}

/**
 * Validates claims inside the verified Google token payload
 */
function validateGoogleClaims(payload, expectedAudience) {
  if (!payload || typeof payload !== 'object') {
    return {
      valid: false,
      statusCode: 401,
      error: 'INVALID_PAYLOAD',
      message: 'Payload Google token kosong atau tidak valid.'
    };
  }

  // 1. Stable Google Subject ID
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.trim() === '') {
    return {
      valid: false,
      statusCode: 401,
      error: 'MISSING_SUB',
      message: 'Token Google tidak memiliki identifier sub yang stabil.'
    };
  }

  // 2. Audience Check
  const aud = payload.aud;
  const audMatch = Array.isArray(aud) ? aud.includes(expectedAudience) : aud === expectedAudience;
  if (!audMatch) {
    return {
      valid: false,
      statusCode: 401,
      error: 'AUDIENCE_MISMATCH',
      message: 'Audience token tidak cocok dengan GOOGLE_CLIENT_ID.'
    };
  }

  // 3. Issuer Check
  if (!ALLOWED_ISSUERS.includes(payload.iss)) {
    return {
      valid: false,
      statusCode: 401,
      error: 'INVALID_ISSUER',
      message: 'Issuer token Google tidak dikenal.'
    };
  }

  // 4. Expiration Check
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp === 'number' && payload.exp < nowSec) {
    return {
      valid: false,
      statusCode: 401,
      error: 'TOKEN_EXPIRED',
      message: 'Google ID Token telah kedaluwarsa.'
    };
  }

  // 5. Email Verification Check (Crucial Security Invariant)
  const isEmailVerified = payload.email_verified === true || payload.email_verified === 'true';
  if (!isEmailVerified) {
    return {
      valid: false,
      statusCode: 403,
      error: 'EMAIL_NOT_VERIFIED',
      message: 'Alamat email akun Google belum terverifikasi.'
    };
  }

  if (!payload.email || typeof payload.email !== 'string') {
    return {
      valid: false,
      statusCode: 400,
      error: 'MISSING_EMAIL',
      message: 'Token Google tidak memiliki alamat email.'
    };
  }

  return {
    valid: true,
    payload: {
      sub: String(payload.sub).trim(),
      email: String(payload.email).trim().toLowerCase(),
      name: String(payload.name || payload.email.split('@')[0]).trim(),
      picture: String(payload.picture || '').trim()
    }
  };
}

module.exports = {
  verifyGoogleIdToken,
  validateGoogleClaims,
  ALLOWED_ISSUERS
};
