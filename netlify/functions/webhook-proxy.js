/**
 * Netlify Serverless Function: webhook-proxy.js
 * Proxies POST /webhook/bank requests to Google Apps Script Web App
 */

const {
  getHeader,
  getCorsHeaders
} = require('./lib/security');

function statusFromBody(httpStatus, body) {
  if (httpStatus && httpStatus >= 400) return httpStatus;
  try {
    const data = JSON.parse(body);
    if (data.success && !data.duplicate) return 201;
    if (data.duplicate) return 409;
    if (data.error === 'UNAUTHORIZED') return 401;
    if (data.success === false) return 400;
  } catch (e) {}
  return httpStatus || 200;
}

/**
 * Factory function supporting injected dependencies for unit testing
 */
exports.createHandler = function(injectedDeps = {}) {
  const fetchFn = injectedDeps.fetchFn || (typeof fetch !== 'undefined' ? fetch : null);

  return async function(event, context) {
    const corsHeaders = getCorsHeaders(event);

    if (event.httpMethod === 'OPTIONS') {
      return { statusCode: 200, headers: corsHeaders, body: '' };
    }

    if (event.httpMethod !== 'POST') {
      return {
        statusCode: 405,
        headers: corsHeaders,
        body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED' })
      };
    }

    const nodeEnv = String(injectedDeps.nodeEnv || process.env.NODE_ENV || 'development').trim().toLowerCase();
    const isStagingOrProd = (nodeEnv === 'staging' || nodeEnv === 'production');

    let clientSecret = '';
    if (injectedDeps.clientSecret !== undefined) {
      clientSecret = injectedDeps.clientSecret;
    } else if (isStagingOrProd) {
      // In staging and production, strictly require WEBHOOK_INGESTION_SECRET (no fallback to DASHBOARD_SECRET)
      clientSecret = process.env.WEBHOOK_INGESTION_SECRET || '';
    } else {
      // In development / local test, allow fallback to DASHBOARD_SECRET for backward compatibility
      clientSecret = process.env.WEBHOOK_INGESTION_SECRET || process.env.DASHBOARD_SECRET || '';
    }

    const appsScriptUrl = injectedDeps.appsScriptUrl || process.env.APPS_SCRIPT_URL;
    const upstreamSecret = injectedDeps.upstreamSecret || process.env.WEBHOOK_SECRET_KEY || '';

    if (!appsScriptUrl || !clientSecret || !upstreamSecret) {
      return {
        statusCode: 503,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'CONFIG_MISSING',
          message: 'APPS_SCRIPT_URL, webhook secret, dan WEBHOOK_SECRET_KEY wajib dikonfigurasi di Netlify.'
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

    const authHeader = getHeader(event, 'authorization');
    const provided = getHeader(event, 'x-webhook-secret') ||
      (authHeader.indexOf('Bearer ') === 0 ? authHeader.substring(7) : '');
    if (!provided || provided !== clientSecret) {
      return {
        statusCode: 401,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'UNAUTHORIZED',
          message: 'Missing or invalid webhook secret.'
        })
      };
    }

    try {
      const targetUrl = new URL(appsScriptUrl);
      targetUrl.searchParams.set('action', 'webhook');
      // Milestone 3.5.2: Secret strictly transmitted in POST JSON body, NEVER in URL searchParams

      let forwardBody = event.body;
      try {
        const parsed = JSON.parse(event.body || '{}');
        parsed.gateway_secret = upstreamSecret;
        parsed.action = 'webhook';
        forwardBody = JSON.stringify(parsed);
      } catch (e) {
        forwardBody = event.body;
      }

      const response = await fetchFn(targetUrl.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Secret': upstreamSecret
        },
        body: forwardBody
      });

      const data = await response.text();

      return {
        statusCode: statusFromBody(response.status, data),
        headers: corsHeaders,
        body: data
      };
    } catch (error) {
      return {
        statusCode: 502,
        headers: corsHeaders,
        body: JSON.stringify({
          success: false,
          error: 'BAD_GATEWAY',
          message: 'Failed to deliver webhook to Google Apps Script: ' + error.message
        })
      };
    }
  };
};

exports.createWebhookHandler = exports.createHandler;
exports.handler = exports.createHandler();
