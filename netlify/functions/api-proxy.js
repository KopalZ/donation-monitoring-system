/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * api-proxy.js - Netlify Financial API Proxy & RBAC Gateway (Milestone 3.3A)
 * 
 * Supports:
 * 1. V2 RBAC Endpoints (Session Cookie + Permissions Matrix):
 *    - /api/v2/summary      (Permission: VIEW_FINANCIAL_SUMMARY)
 *    - /api/v2/transactions (Permission: VIEW_TRANSACTIONS)
 *    - /api/v2/verify       (Permission: RECONCILE_MUTATION, POST + CSRF guard)
 * 
 * 2. Legacy Deprecated Endpoints (DASHBOARD_SECRET, All-or-nothing):
 *    - /api/summary
 *    - /api/transactions
 *    - /api/verify
 *    - Marked with X-API-Deprecation warning header.
 * 
 * 3. Public Anonymous Endpoints:
 *    - /api/ping
 *    - /api/public_stats
 * ============================================================================
 */

const {
  getHeader,
  getCorsHeaders,
  validateCsrf,
  validatePayloadSize
} = require('./lib/security');

const {
  authorizeSession,
  PERMISSIONS
} = require('./lib/rbac');

const {
  AppsScriptClient
} = require('./lib/apps-script-client');

function header(event, name) {
  return getHeader(event, name);
}

function resolveAction(event) {
  const headerAction = (header(event, 'x-action') || '').toLowerCase();
  if (headerAction) return headerAction;

  const path = String(event.path || '').toLowerCase();
  if (path.endsWith('/v2/summary') || path.includes('/v2/summary')) return 'v2_summary';
  if (path.endsWith('/v2/transactions') || path.includes('/v2/transactions')) return 'v2_transactions';
  if (path.endsWith('/v2/verify') || path.includes('/v2/verify')) return 'v2_verify';
  if (path.endsWith('/summary') || path.includes('/api/summary')) return 'summary';
  if (path.endsWith('/transactions') || path.includes('/api/transactions')) return 'transactions';
  if (path.endsWith('/verify') || path.includes('/api/verify')) return 'verify';
  if (path.endsWith('/public_stats') || path.includes('/api/public_stats')) return 'public_stats';
  if (path.endsWith('/ping') || path.includes('/api/ping')) return 'ping';

  return String(event.queryStringParameters?.action || 'summary').toLowerCase();
}

/**
 * Evaluates whether legacy API endpoints (/api/summary, /api/transactions, /api/verify)
 * are permitted to execute.
 * 
 * Strict policy rules (Milestone 3.4.3):
 * 1. Only explicit "true" or "1" enables legacy routes where permitted.
 * 2. Explicit "false" or "0" strictly disables legacy routes.
 * 3. In staging and production (NODE_ENV=staging/production), legacy API defaults to disabled (fail-closed).
 * 4. In production, legacy API is strictly forbidden regardless of configuration.
 * 5. Unknown, malformed, or empty values fail closed in staging and production.
 * 6. Case and whitespace are normalized.
 */
function isLegacyApiAllowed(injectedSetting, nodeEnvOverride) {
  if (injectedSetting !== undefined) {
    if (typeof injectedSetting === 'boolean') return injectedSetting;
    const str = String(injectedSetting).trim().toLowerCase();
    if (str === 'true' || str === '1') return true;
    if (str === 'false' || str === '0') return false;
    return false; // Malformed injected setting fails closed
  }

  const nodeEnv = String(nodeEnvOverride || process.env.NODE_ENV || 'development').trim().toLowerCase();
  const isStagingOrProd = (nodeEnv === 'staging' || nodeEnv === 'production');
  const isProduction = (nodeEnv === 'production');

  // Policy rule: Legacy API is strictly forbidden in production
  if (isProduction) {
    return false;
  }

  const rawVal = process.env.ENABLE_LEGACY_API;

  // When missing, empty, or whitespace-only:
  if (rawVal === undefined || rawVal === null || String(rawVal).trim() === '') {
    // Staging defaults to disabled (fail-closed)
    if (isStagingOrProd) {
      return false;
    }
    // Local development/test defaults to enabled for backward-compatibility with local unit tests
    return true;
  }

  const normalized = String(rawVal).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }

  // Any unrecognized or malformed string strictly fails closed (disabled)
  return false;
}

exports.isLegacyApiAllowed = isLegacyApiAllowed;

/**
 * Factory function supporting injected dependencies for unit testing
 */
exports.createHandler = function(injectedDeps = {}) {
  const fetchFn = injectedDeps.fetchFn || (typeof fetch !== 'undefined' ? fetch : null);
  const authorizeFn = injectedDeps.authorizeSession || authorizeSession;

  return async function(event, context) {
    const action = resolveAction(event);
    const isV2 = action.indexOf('v2_') === 0;

    // ------------------------------------------------------------------------
    // 1. CORS Preflight (OPTIONS)
    // ------------------------------------------------------------------------
    if (event.httpMethod === 'OPTIONS') {
      // SEC-06: never fall back to wildcard; reuse the strict allowlist headers.
      return {
        statusCode: 200,
        headers: getCorsHeaders(event),
        body: ''
      };
    }

    const appsScriptUrl = injectedDeps.appsScriptUrl || process.env.APPS_SCRIPT_URL;
    const clientSecret = injectedDeps.clientSecret || process.env.DASHBOARD_SECRET || '';
    const upstreamSecret = injectedDeps.upstreamSecret || process.env.WEBHOOK_SECRET_KEY || '';
    const sessionSecret = injectedDeps.sessionSecret || process.env.SESSION_SECRET;

    // ------------------------------------------------------------------------
    // 2. V2 SECURE RBAC API ROUTING (/api/v2/*)
    // ------------------------------------------------------------------------
    if (isV2) {
      const corsHeaders = getCorsHeaders(event);

      if (!appsScriptUrl || !upstreamSecret) {
        return {
          statusCode: 503,
          headers: corsHeaders,
          body: JSON.stringify({
            success: false,
            error: 'CONFIG_MISSING',
            message: 'APPS_SCRIPT_URL atau WEBHOOK_SECRET_KEY belum dikonfigurasi di gateway server.'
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

      // ----------------------------------------------------------------------
      // V2 ROUTE A: GET /api/v2/summary (VIEW_FINANCIAL_SUMMARY)
      // ----------------------------------------------------------------------
      if (action === 'v2_summary') {
        if (event.httpMethod !== 'GET') {
          return {
            statusCode: 405,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'METHOD_NOT_ALLOWED',
              message: 'Endpoint /api/v2/summary hanya menerima metode HTTP GET.'
            })
          };
        }

        // Authorize via session cookie & permission
        const authRes = await authorizeFn(event, {
          requiredPermission: 'VIEW_FINANCIAL_SUMMARY'
        }, injectedDeps);

        if (!authRes.authorized) {
          return {
            statusCode: authRes.statusCode || 401,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: authRes.error,
              message: authRes.message
            })
          };
        }

        // Forward to upstream Apps Script doPost with action=summary and gateway_secret in POST body (Milestone 3.5.2)
        // Eliminates secrets from URL searchParams
        try {
          const targetUrl = new URL(appsScriptUrl);
          targetUrl.searchParams.set('action', 'summary');

          const upstreamPayload = {
            action: 'summary',
            gateway_secret: upstreamSecret
          };

          const response = await fetchFn(targetUrl.toString(), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Webhook-Secret': upstreamSecret
            },
            body: JSON.stringify(upstreamPayload)
          });

          const dataText = await response.text();
          return {
            statusCode: response.status || 200,
            headers: corsHeaders,
            body: dataText
          };
        } catch (fetchErr) {
          return {
            statusCode: 502,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'BAD_GATEWAY',
              message: 'Gagal menghubungi backend Google Apps Script: ' + fetchErr.message
            })
          };
        }
      }

      // ----------------------------------------------------------------------
      // V2 ROUTE B: GET /api/v2/transactions (VIEW_TRANSACTIONS)
      // ----------------------------------------------------------------------
      if (action === 'v2_transactions') {
        if (event.httpMethod !== 'GET') {
          return {
            statusCode: 405,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'METHOD_NOT_ALLOWED',
              message: 'Endpoint /api/v2/transactions hanya menerima metode HTTP GET.'
            })
          };
        }

        // Authorize via session cookie & permission
        const authRes = await authorizeFn(event, {
          requiredPermission: 'VIEW_TRANSACTIONS'
        }, injectedDeps);

        if (!authRes.authorized) {
          return {
            statusCode: authRes.statusCode || 401,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: authRes.error,
              message: authRes.message
            })
          };
        }

        // Forward to upstream Apps Script doPost with action=transactions and gateway_secret in POST body (Milestone 3.5.2)
        // Eliminates secrets from URL searchParams
        try {
          const targetUrl = new URL(appsScriptUrl);
          targetUrl.searchParams.set('action', 'transactions');

          if (event.queryStringParameters?.bank) {
            targetUrl.searchParams.set('bank', event.queryStringParameters.bank);
          }
          if (event.queryStringParameters?.status) {
            targetUrl.searchParams.set('status', event.queryStringParameters.status);
          }
          if (event.queryStringParameters?.limit) {
            targetUrl.searchParams.set('limit', event.queryStringParameters.limit);
          }

          const upstreamPayload = {
            action: 'transactions',
            bank: event.queryStringParameters?.bank || 'ALL',
            status: event.queryStringParameters?.status || 'ALL',
            limit: event.queryStringParameters?.limit || '100',
            gateway_secret: upstreamSecret
          };

          const response = await fetchFn(targetUrl.toString(), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Webhook-Secret': upstreamSecret
            },
            body: JSON.stringify(upstreamPayload)
          });

          const dataText = await response.text();
          return {
            statusCode: response.status || 200,
            headers: corsHeaders,
            body: dataText
          };
        } catch (fetchErr) {
          return {
            statusCode: 502,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'BAD_GATEWAY',
              message: 'Gagal menghubungi backend Google Apps Script: ' + fetchErr.message
            })
          };
        }
      }

      // ----------------------------------------------------------------------
      // V2 ROUTE C: POST /api/v2/verify (RECONCILE_MUTATION)
      // ----------------------------------------------------------------------
      if (action === 'v2_verify') {
        if (event.httpMethod !== 'POST') {
          return {
            statusCode: 405,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'METHOD_NOT_ALLOWED',
              message: 'Endpoint /api/v2/verify hanya menerima metode HTTP POST.'
            })
          };
        }

        // CSRF defense check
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

        // Payload size DoS check (64KB limit)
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

        // Authorize via session cookie & permission
        const authRes = await authorizeFn(event, {
          requiredPermission: 'RECONCILE_MUTATION'
        }, injectedDeps);

        if (!authRes.authorized) {
          return {
            statusCode: authRes.statusCode || 401,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: authRes.error,
              message: authRes.message
            })
          };
        }

        // Validate payload parameters
        let bodyJson = {};
        try {
          bodyJson = JSON.parse(event.body || '{}');
        } catch (parseErr) {
          return {
            statusCode: 400,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'INVALID_JSON',
              message: 'Body request harus berupa JSON valid.'
            })
          };
        }

        const transactionId = String(bodyJson.transaction_id || '').trim();
        const newStatus = String(bodyJson.new_status || '').trim().toUpperCase();

        const validStatuses = ['UNVERIFIED', 'VERIFIED', 'NEEDS_REVIEW', 'REJECTED'];
        if (!transactionId || !validStatuses.includes(newStatus)) {
          return {
            statusCode: 400,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'BAD_REQUEST',
              message: 'Parameter transaction_id wajib diisi dan new_status harus valid (UNVERIFIED, VERIFIED, NEEDS_REVIEW, REJECTED).'
            })
          };
        }

        // Forward to upstream Apps Script doPost with action=verify and gateway_secret in POST body (Milestone 3.5.2)
        try {
          const targetUrl = new URL(appsScriptUrl);
          targetUrl.searchParams.set('action', 'verify');

          const upstreamPayload = {
            action: 'verify',
            transaction_id: transactionId,
            new_status: newStatus,
            actor_user_id: authRes.user.user_id,
            gateway_secret: upstreamSecret
          };

          const response = await fetchFn(targetUrl.toString(), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Webhook-Secret': upstreamSecret
            },
            body: JSON.stringify(upstreamPayload)
          });

          const dataText = await response.text();
          return {
            statusCode: response.status || 200,
            headers: corsHeaders,
            body: dataText
          };
        } catch (fetchErr) {
          return {
            statusCode: 502,
            headers: corsHeaders,
            body: JSON.stringify({
              success: false,
              error: 'BAD_GATEWAY',
              message: 'Gagal menghubungi backend Google Apps Script: ' + fetchErr.message
            })
          };
        }
      }

      return {
        statusCode: 404,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'NOT_FOUND',
          message: 'Endpoint API v2 tidak ditemukan.'
        })
      };
    }

    // ------------------------------------------------------------------------
    // 3. LEGACY & PUBLIC ENDPOINTS (/api/summary, /api/transactions, etc.)
    // ------------------------------------------------------------------------
    // SEC-06: strict allowlist headers (no wildcard fallback).
    const legacyHeaders = Object.assign(getCorsHeaders(event), {
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
    });

    const isPost = event.httpMethod === 'POST';
    if (event.httpMethod !== 'GET' && !isPost) {
      return {
        statusCode: 405,
        headers: legacyHeaders,
        body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED' })
      };
    }

    const isPublic = action === 'public_stats' || action === 'ping';

    if (!appsScriptUrl || !upstreamSecret) {
      return {
        statusCode: 503,
        headers: legacyHeaders,
        body: JSON.stringify({
          success: false,
          error: 'CONFIG_MISSING',
          message: 'APPS_SCRIPT_URL dan WEBHOOK_SECRET_KEY wajib dikonfigurasi di Netlify.'
        })
      };
    }

    if (isPost && action !== 'verify') {
      return {
        statusCode: 405,
        headers: legacyHeaders,
        body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED' })
      };
    }

    // Legacy Authentication check via DASHBOARD_SECRET
    if (!isPublic) {
      // Explicitly mark response with Deprecation warning
      legacyHeaders['X-API-Deprecation'] = 'Warning: This endpoint uses legacy DASHBOARD_SECRET without RBAC. Please migrate to /api/v2/* with RBAC session cookies.';

      const allowLegacy = isLegacyApiAllowed(injectedDeps.allowLegacy, injectedDeps.nodeEnv);

      if (!allowLegacy) {
        return {
          statusCode: 410,
          headers: legacyHeaders,
          body: JSON.stringify({
            success: false,
            error: 'LEGACY_API_DISABLED',
            message: 'Endpoint API legacy (/api/summary, /api/transactions, /api/verify) telah dinonaktifkan. Silakan gunakan /api/v2/* dengan otorisasi berbasis sesi RBAC.'
          })
        };
      }

      if (!clientSecret) {
        return {
          statusCode: 503,
          headers: legacyHeaders,
          body: JSON.stringify({
            success: false,
            error: 'CONFIG_MISSING',
            message: 'DASHBOARD_SECRET environment variable is not configured.'
          })
        };
      }
      const authHeader = header(event, 'authorization');
      const provided = header(event, 'x-webhook-secret') ||
        (authHeader.indexOf('Bearer ') === 0 ? authHeader.substring(7) : '');
      if (!provided || provided !== clientSecret) {
        return {
          statusCode: 401,
          headers: legacyHeaders,
          body: JSON.stringify({
            success: false,
            error: 'UNAUTHORIZED',
            message: 'Missing or invalid dashboard secret.'
          })
        };
      }
    }

    try {
      const targetUrl = new URL(appsScriptUrl);
      targetUrl.searchParams.set('action', action);

      let forwardBody = isPost ? (event.body || '{}') : JSON.stringify({
        action: action,
        bank: event.queryStringParameters?.bank || 'ALL',
        status: event.queryStringParameters?.status || 'ALL',
        limit: event.queryStringParameters?.limit || '100'
      });

      try {
        const parsed = JSON.parse(forwardBody);
        parsed.gateway_secret = upstreamSecret;
        parsed.action = action;
        forwardBody = JSON.stringify(parsed);
      } catch (e) {}

      const fetchOptions = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Secret': upstreamSecret
        },
        body: forwardBody
      };

      const response = await fetchFn(targetUrl.toString(), fetchOptions);
      const data = await response.text();

      return {
        statusCode: response.status || 200,
        headers: legacyHeaders,
        body: data
      };
    } catch (error) {
      return {
        statusCode: 502,
        headers: legacyHeaders,
        body: JSON.stringify({
          success: false,
          error: 'BAD_GATEWAY',
          message: 'Failed to proxy request to Google Apps Script: ' + error.message
        })
      };
    }
  };
};

exports.createProxyHandler = exports.createHandler;
exports.handler = exports.createHandler();
