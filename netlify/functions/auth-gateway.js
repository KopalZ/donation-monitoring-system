/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * auth-gateway.js - Netlify BFF Authentication Gateway (Milestone 3.2)
 * 
 * Exposes /api/auth/google, /api/auth/me, /api/auth/logout.
 * Handles Google ID token verification, session lifecycle management,
 * token_version revocation checking, Origin/CSRF defense, and secure cookie handling.
 * ============================================================================
 */

const {
  getHeader,
  getCorsHeaders,
  validateCsrf,
  validatePayloadSize,
  parseCookies,
  serializeSessionCookie,
  clearSessionCookie,
  sanitizePublicUser
} = require('./lib/security');

const {
  signSessionJwt,
  verifySessionJwt
} = require('./lib/jwt-session');

const {
  verifyGoogleIdToken
} = require('./lib/google-verifier');

const {
  AppsScriptClient
} = require('./lib/apps-script-client');

/**
 * Resolves the logical auth route from header or path
 */
function resolveAuthRoute(event) {
  const headerRoute = getHeader(event, 'x-auth-route');
  if (headerRoute) return headerRoute.toLowerCase();

  const path = String(event.path || '').toLowerCase();
  if (path.endsWith('/config') || path.includes('/auth/config')) return 'config';
  if (path.endsWith('/google') || path.includes('/auth/google')) return 'google';
  if (path.endsWith('/me') || path.includes('/auth/me')) return 'me';
  if (path.endsWith('/logout') || path.includes('/auth/logout')) return 'logout';

  return '';
}

/**
 * Main Netlify Function Handler
 */
exports.createHandler = function(injectedDeps = {}) {
  const appsScript = injectedDeps.appsScriptClient || new AppsScriptClient();
  const tokenVerifier = injectedDeps.verifyGoogleIdToken || verifyGoogleIdToken;

  return async function(event, context) {
    const corsHeaders = getCorsHeaders(event);

    // 1. Handle HTTP OPTIONS preflight
    if (event.httpMethod === 'OPTIONS') {
      return {
        statusCode: 200,
        headers: corsHeaders,
        body: ''
      };
    }

    const route = resolveAuthRoute(event);
    if (!route) {
      return {
        statusCode: 404,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'NOT_FOUND',
          message: 'Endpoint autentikasi tidak ditemukan.'
        })
      };
    }

    // ------------------------------------------------------------------------
    // ROUTE 0: GET /api/auth/config (Milestone 3.5.2)
    // Public read-only config endpoint exposing only public client settings
    // ------------------------------------------------------------------------
    if (route === 'config') {
      if (event.httpMethod !== 'GET' && event.httpMethod !== 'HEAD') {
        return {
          statusCode: 405,
          headers: corsHeaders,
          body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED', message: 'Hanya metode GET yang diizinkan.' })
        };
      }

      const googleClientId = injectedDeps.googleClientId || process.env.GOOGLE_CLIENT_ID;
      const rawClientId = googleClientId || '';
      const isConfigured = Boolean(rawClientId && String(rawClientId).trim() && !String(rawClientId).includes('YOUR_GOOGLE_CLIENT_ID'));

      return {
        statusCode: 200,
        headers: {
          ...corsHeaders,
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          success: true,
          configured: isConfigured,
          google_client_id: isConfigured ? String(rawClientId).trim() : ''
        })
      };
    }

    // 2. Validate Origin and CSRF defenses
    const csrfCheck = validateCsrf(event);
    if (!csrfCheck.valid) {
      return {
        statusCode: csrfCheck.statusCode || 403,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: csrfCheck.error,
          message: csrfCheck.message
        })
      };
    }

    // 3. Validate Request Payload Size (DoS defense)
    const payloadCheck = validatePayloadSize(event);
    if (!payloadCheck.valid) {
      return {
        statusCode: payloadCheck.statusCode || 413,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: payloadCheck.error,
          message: payloadCheck.message
        })
      };
    }

    // Environment configuration
    const googleClientId = injectedDeps.googleClientId || process.env.GOOGLE_CLIENT_ID;
    const sessionSecret = injectedDeps.sessionSecret || process.env.SESSION_SECRET;

    // ------------------------------------------------------------------------
    // ROUTE 1: POST /api/auth/google
    // ------------------------------------------------------------------------
    if (route === 'google') {
      if (event.httpMethod !== 'POST') {
        return {
          statusCode: 405,
          headers: corsHeaders,
          body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED', message: 'Hanya metode POST yang diizinkan.' })
        };
      }

      if (!sessionSecret) {
        return {
          statusCode: 503,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'CONFIG_MISSING',
            message: 'SESSION_SECRET belum dikonfigurasi di gateway server.'
          })
        };
      }

      let bodyJson = {};
      try {
        bodyJson = JSON.parse(event.body || '{}');
      } catch (e) {
        return {
          statusCode: 400,
          headers: corsHeaders,
          body: JSON.stringify({ success: false, error: 'INVALID_JSON', message: 'Payload body harus berupa JSON valid.' })
        };
      }

      const idToken = bodyJson.credential || bodyJson.id_token;
      if (!idToken) {
        return {
          statusCode: 400,
          headers: corsHeaders,
          body: JSON.stringify({ success: false, error: 'MISSING_CREDENTIAL', message: 'Parameter credential (Google ID Token) wajib disertakan.' })
        };
      }

      // Cryptographically verify Google ID Token
      const verifyResult = await tokenVerifier(idToken, googleClientId, injectedDeps.verifierOptions || {});
      if (!verifyResult.valid) {
        return {
          statusCode: verifyResult.statusCode || 401,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: verifyResult.error,
            message: verifyResult.message
          })
        };
      }

      const googleClaims = verifyResult.payload;

      // User Provisioning Flow via Apps Script
      // Step A: Search user by google_sub
      let userRes = await appsScript.getUserByGoogleSub(googleClaims.sub);
      let targetUser = userRes && userRes.success ? userRes.user : null;

      if (targetUser) {
        // User exists -> Check account status
        const status = String(targetUser.account_status || '').toUpperCase();
        if (status === 'SUSPENDED' || status === 'INACTIVE') {
          return {
            statusCode: 403,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'ACCOUNT_DISABLED',
              message: 'Akun Anda sedang dinonaktifkan atau ditangguhkan oleh pengelola.'
            })
          };
        }
      } else {
        // Step B: User not found by google_sub -> Check duplicate email to prevent account hijacking
        const emailCheckRes = await appsScript.getUserByEmail(googleClaims.email);
        if (emailCheckRes && emailCheckRes.success && emailCheckRes.user) {
          // Email already registered with different identity -> Reject automatic login
          return {
            statusCode: 409,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'ACCOUNT_LINKING_REQUIRED',
              message: 'Alamat email ini sudah terdaftar dengan metode autentikasi lain. Hubungi pengelola untuk penautan akun yang aman.'
            })
          };
        }

        // Step C: Provision brand new user with default DONOR role
        const createRes = await appsScript.createUser({
          google_sub: googleClaims.sub,
          email: googleClaims.email,
          display_name: googleClaims.name,
          photo_url: googleClaims.picture,
          created_by: 'BFF_GOOGLE_LOGIN'
        });

        if (!createRes || !createRes.success || !createRes.user) {
          return {
            statusCode: createRes ? (createRes.statusCode || 500) : 500,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: createRes ? createRes.error : 'PROVISIONING_FAILED',
              message: createRes ? createRes.message : 'Gagal membuat profil pengguna baru.'
            })
          };
        }

        targetUser = createRes.user;
      }

      // Step D: Update last login timestamp asynchronously / synchronously
      try {
        await appsScript.updateUserLastLogin(targetUser.user_id);
      } catch (loginErr) {
        // Non-blocking for user login
      }

      // Step E: Generate Stateless Signed Session JWT
      const sessionToken = signSessionJwt({
        sub: targetUser.user_id,
        token_version: Number(targetUser.token_version) || 1
      }, sessionSecret, 1800); // 30 minutes lifetime

      // Step F: Build secure cookie
      const cookieStr = serializeSessionCookie(sessionToken, {
        secure: process.env.NODE_ENV !== 'test',
        maxAge: 1800
      });

      const responseHeaders = {
        ...corsHeaders,
        'Set-Cookie': cookieStr
      };

      const publicUser = sanitizePublicUser(targetUser);

      return {
        statusCode: 200,
        headers: responseHeaders,
        body: JSON.stringify({
          success: true,
          user: publicUser
        })
      };
    }

    // ------------------------------------------------------------------------
    // ROUTE 2: GET /api/auth/me
    // ------------------------------------------------------------------------
    if (route === 'me') {
      if (event.httpMethod !== 'GET') {
        return {
          statusCode: 405,
          headers: corsHeaders,
          body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED', message: 'Hanya metode GET yang diizinkan.' })
        };
      }

      if (!sessionSecret) {
        return {
          statusCode: 503,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'CONFIG_MISSING',
            message: 'SESSION_SECRET belum dikonfigurasi di gateway server.'
          })
        };
      }

      const cookies = parseCookies(event);
      const sessionToken = cookies['__Host-session'] || cookies['session'];

      if (!sessionToken) {
        return {
          statusCode: 401,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'UNAUTHORIZED',
            message: 'Sesi login tidak ditemukan. Silakan masuk terlebih dahulu.'
          })
        };
      }

      // Verify JWT signature and expiry
      const verifyResult = verifySessionJwt(sessionToken, sessionSecret);
      if (!verifyResult.valid) {
        const clearHeaders = {
          ...corsHeaders,
          'Set-Cookie': clearSessionCookie({ secure: process.env.NODE_ENV !== 'test' })
        };
        return {
          statusCode: 401,
          headers: clearHeaders,
          body: JSON.stringify({
            success: false,
            error: verifyResult.error,
            message: verifyResult.message
          })
        };
      }

      const sessionPayload = verifyResult.payload;

      // Online Status and token_version Revocation Check (Fail-closed)
      const userStatusRes = await appsScript.getUserStatus(sessionPayload.sub);
      if (!userStatusRes || !userStatusRes.success || !userStatusRes.user_id) {
        const clearHeaders = {
          ...corsHeaders,
          'Set-Cookie': clearSessionCookie({ secure: process.env.NODE_ENV !== 'test' })
        };
        return {
          statusCode: 401,
          headers: clearHeaders,
          body: JSON.stringify({
            success: false,
            error: 'SESSION_INVALID',
            message: 'Akun pengguna tidak ditemukan atau telah dihapus.'
          })
        };
      }

      // Check account status
      const accountStatus = String(userStatusRes.account_status || '').toUpperCase();
      if (accountStatus === 'SUSPENDED' || accountStatus === 'INACTIVE') {
        const clearHeaders = {
          ...corsHeaders,
          'Set-Cookie': clearSessionCookie({ secure: process.env.NODE_ENV !== 'test' })
        };
        return {
          statusCode: 403,
          headers: clearHeaders,
          body: JSON.stringify({
            success: false,
            error: 'ACCOUNT_DISABLED',
            message: 'Akun Anda telah dinonaktifkan atau ditangguhkan oleh pengelola.'
          })
        };
      }

      // Check token_version revocation
      const dbVersion = Number(userStatusRes.token_version) || 1;
      const sessionVersion = Number(sessionPayload.token_version) || 1;

      if (dbVersion !== sessionVersion) {
        const clearHeaders = {
          ...corsHeaders,
          'Set-Cookie': clearSessionCookie({ secure: process.env.NODE_ENV !== 'test' })
        };
        return {
          statusCode: 401,
          headers: clearHeaders,
          body: JSON.stringify({
            success: false,
            error: 'SESSION_REVOKED',
            message: 'Sesi login telah kedaluwarsa atau dicabut oleh administrator.'
          })
        };
      }

      // Return sanitized active user profile
      const publicUser = sanitizePublicUser(userStatusRes);

      return {
        statusCode: 200,
        headers: corsHeaders,
        body: JSON.stringify({
          success: true,
          user: publicUser
        })
      };
    }

    // ------------------------------------------------------------------------
    // ROUTE 3: POST /api/auth/logout
    // ------------------------------------------------------------------------
    if (route === 'logout') {
      if (event.httpMethod !== 'POST') {
        return {
          statusCode: 405,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'METHOD_NOT_ALLOWED',
            message: 'Hanya metode POST yang diizinkan untuk logout.'
          })
        };
      }

      const cookies = parseCookies(event);
      const sessionToken = cookies['__Host-session'] || cookies['session'];

      // Milestone 3.3A: Server-side Session Revocation
      // When an active session cookie is present, cryptographically verify and invalidate in database
      if (sessionToken && sessionSecret) {
        const verifyResult = verifySessionJwt(sessionToken, sessionSecret);
        if (verifyResult.valid && verifyResult.payload && verifyResult.payload.sub) {
          const targetUserId = verifyResult.payload.sub;
          const revokeRes = await appsScript.revokeUserSession(targetUserId, 'USER_LOGOUT');
          if (!revokeRes || !revokeRes.success) {
            // Fail-closed: If server revocation fails, do NOT claim successful logout
            return {
              statusCode: revokeRes ? (revokeRes.statusCode || 502) : 502,
              headers: corsHeaders,
              body: JSON.stringify({
                success: false,
                error: revokeRes ? (revokeRes.error || 'REVOCATION_FAILED') : 'REVOCATION_FAILED',
                message: revokeRes ? (revokeRes.message || 'Gagal mencabut sesi di server.') : 'Gagal menghubungi server untuk pencabutan sesi.'
              })
            };
          }
        }
      }

      const clearHeaders = {
        ...corsHeaders,
        'Set-Cookie': clearSessionCookie({ secure: process.env.NODE_ENV !== 'test' })
      };

      return {
        statusCode: 200,
        headers: clearHeaders,
        body: JSON.stringify({
          success: true,
          message: 'Berhasil keluar (logout) dari sistem dan sesi telah dicabut di server.'
        })
      };
    }

    return {
      statusCode: 404,
      headers: corsHeaders,
      body: JSON.stringify({
        success: false,
        error: 'ROUTE_NOT_FOUND',
        message: 'Endpoint autentikasi tidak valid.'
      })
    };
  };
};

exports.handler = exports.createHandler();
