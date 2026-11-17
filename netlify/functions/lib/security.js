/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * security.js - Security & Transport Safeguards for Netlify BFF (Milestone 3.2)
 * 
 * Enforces Origin allowlists, CSRF mitigation (X-Requested-With & SameSite),
 * secure cookie serialization (__Host- prefix), and client header sanitization.
 * ============================================================================
 */

// SEC-06: canonical staging origin is https://ika-donasi-staging.netlify.app.
// Production origin must not be changed without an explicit deployment decision.
// Additional origins can be supplied via ALLOWED_ORIGINS (comma-separated).
const DEFAULT_ALLOWED_ORIGINS = [
  'https://donasi.ikaupi.org',
  'https://ika-donasi-staging.netlify.app',
  'http://localhost:8888',
  'http://localhost:3000',
  'http://127.0.0.1:8888'
];

/**
 * Case-insensitive header reader
 */
function getHeader(event, name) {
  if (!event || !event.headers) return '';
  const headers = event.headers;
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === target) {
      return String(headers[key] || '').trim();
    }
  }
  return '';
}

/**
 * Returns list of allowed origins based on environment and defaults
 */
function getAllowedOrigins() {
  const list = [...DEFAULT_ALLOWED_ORIGINS];
  if (process.env.URL && !list.includes(process.env.URL)) {
    list.push(process.env.URL.replace(/\/$/, ''));
  }
  if (process.env.DEPLOY_PRIME_URL && !list.includes(process.env.DEPLOY_PRIME_URL)) {
    list.push(process.env.DEPLOY_PRIME_URL.replace(/\/$/, ''));
  }
  if (process.env.ALLOWED_ORIGINS) {
    const custom = process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);
    for (const c of custom) {
      if (!list.includes(c)) list.push(c);
    }
  }
  return list;
}

/**
 * Check whether an origin is in the allowed list
 */
function isAllowedOrigin(origin) {
  if (!origin) return false;
  const cleanOrigin = String(origin).trim().replace(/\/$/, '');
  const allowed = getAllowedOrigins();
  return allowed.includes(cleanOrigin);
}

/**
 * Builds CORS headers. Never uses wildcard when credentials/cookies are active.
 */
function getCorsHeaders(event) {
  const origin = getHeader(event, 'origin');
  const allowed = isAllowedOrigin(origin);

  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Requested-With, Authorization',
    'Vary': 'Origin',
    'Content-Type': 'application/json'
  };

  if (allowed && origin) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
  } else if (!origin) {
    // Same-origin default
    headers['Access-Control-Allow-Origin'] = process.env.URL || DEFAULT_ALLOWED_ORIGINS[0];
  }

  return headers;
}

const MAX_BODY_BYTES = 65536; // 64 KB payload size limit

/**
 * Validates CSRF defense headers on state-changing requests
 */
function validateCsrf(event) {
  const method = (event.httpMethod || 'GET').toUpperCase();
  const origin = getHeader(event, 'origin');

  if (method === 'POST' || method === 'PUT' || method === 'DELETE') {
    const xRequestedWith = getHeader(event, 'x-requested-with');
    const cookieHeader = getHeader(event, 'cookie');
    const referer = getHeader(event, 'referer');

    // 1. Origin verification on mutation
    if (origin) {
      if (!isAllowedOrigin(origin)) {
        return {
          valid: false,
          statusCode: 403,
          error: 'INVALID_ORIGIN',
          message: 'Origin tidak diizinkan oleh kebijakan CORS gateway.'
        };
      }
    } else {
      // If Origin is absent, check Referer
      if (referer) {
        try {
          const refererOrigin = new URL(referer).origin;
          if (!isAllowedOrigin(refererOrigin)) {
            return {
              valid: false,
              statusCode: 403,
              error: 'INVALID_ORIGIN',
              message: 'Referer Origin tidak diizinkan oleh kebijakan CORS gateway.'
            };
          }
        } catch (e) {
          return {
            valid: false,
            statusCode: 403,
            error: 'INVALID_ORIGIN',
            message: 'Format Referer header tidak valid.'
          };
        }
      } else {
        // Both Origin and Referer are absent on a browser mutation request.
        // Fail-closed: require explicit X-Requested-With to prevent blind forged requests.
        if (!xRequestedWith || xRequestedWith.toLowerCase() !== 'xmlhttprequest') {
          return {
            valid: false,
            statusCode: 403,
            error: 'CSRF_HEADER_MISSING',
            message: 'Permintaan mutasi tanpa Origin/Referer wajib menyertakan header X-Requested-With: XMLHttpRequest.'
          };
        }
      }
    }

    // 2. Custom header verification on cookie-authenticated requests
    if (cookieHeader && (!xRequestedWith || xRequestedWith.toLowerCase() !== 'xmlhttprequest')) {
      return {
        valid: false,
        statusCode: 403,
        error: 'CSRF_HEADER_MISSING',
        message: 'Permintaan ditolak: Header X-Requested-With: XMLHttpRequest wajib disertakan untuk mencegah serangan CSRF.'
      };
    }
  }

  return { valid: true };
}

/**
 * Validates request payload size to prevent DoS attacks
 */
function validatePayloadSize(event, maxBytes = MAX_BODY_BYTES) {
  if (event && event.body && typeof event.body === 'string') {
    if (Buffer.byteLength(event.body, 'utf8') > maxBytes) {
      return {
        valid: false,
        statusCode: 413,
        error: 'PAYLOAD_TOO_LARGE',
        message: `Ukuran payload melebihi batas maksimum (${maxBytes} bytes).`
      };
    }
  }
  return { valid: true };
}

/**
 * Parse cookies from request headers
 */
function parseCookies(event) {
  const cookieHeader = getHeader(event, 'cookie');
  if (!cookieHeader) return {};

  const cookies = {};
  const pairs = cookieHeader.split(';');
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i].trim();
    if (!pair) continue;
    const idx = pair.indexOf('=');
    if (idx !== -1) {
      const key = pair.substring(0, idx).trim();
      const val = pair.substring(idx + 1).trim();
      cookies[key] = decodeURIComponent(val);
    }
  }
  return cookies;
}

const SESSION_COOKIE_NAME = '__Host-session';
const FALLBACK_COOKIE_NAME = 'session';

/**
 * Determine suitable cookie name based on environment
 */
function getCookieName(event) {
  // In pure non-HTTPS local development without proxy, __Host- prefix requires secure flag
  return SESSION_COOKIE_NAME;
}

/**
 * Serialize session cookie with strict flags
 */
function serializeSessionCookie(token, options = {}) {
  const cookieName = options.cookieName || SESSION_COOKIE_NAME;
  const maxAge = typeof options.maxAge === 'number' ? options.maxAge : 1800; // 30 mins
  const isSecure = options.secure !== undefined ? options.secure : true;
  const sameSite = options.sameSite || 'Lax';

  let cookieStr = `${cookieName}=${encodeURIComponent(token)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=${sameSite}`;
  if (isSecure) {
    cookieStr += '; Secure';
  }
  return cookieStr;
}

/**
 * Generate clearing cookie
 */
function clearSessionCookie(options = {}) {
  const cookieName = options.cookieName || SESSION_COOKIE_NAME;
  const isSecure = options.secure !== undefined ? options.secure : true;
  const sameSite = options.sameSite || 'Lax';

  let cookieStr = `${cookieName}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0; HttpOnly; SameSite=${sameSite}`;
  if (isSecure) {
    cookieStr += '; Secure';
  }
  return cookieStr;
}

/**
 * Sanitizes response objects so that internal secrets or client-spoofed headers are never leaked
 */
function sanitizePublicUser(user) {
  if (!user || typeof user !== 'object') return null;
  return {
    user_id: user.user_id,
    email: user.email,
    display_name: user.display_name,
    photo_url: user.photo_url || '',
    roles: Array.isArray(user.roles) ? user.roles : []
  };
}

module.exports = {
  DEFAULT_ALLOWED_ORIGINS,
  MAX_BODY_BYTES,
  getHeader,
  getAllowedOrigins,
  isAllowedOrigin,
  getCorsHeaders,
  validateCsrf,
  validatePayloadSize,
  parseCookies,
  SESSION_COOKIE_NAME,
  FALLBACK_COOKIE_NAME,
  getCookieName,
  serializeSessionCookie,
  clearSessionCookie,
  sanitizePublicUser
};
