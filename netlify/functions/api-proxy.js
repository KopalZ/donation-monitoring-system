/**
 * Netlify Serverless Function: api-proxy.js
 * Proxies GET requests to Google Apps Script Web App without exposing credentials
 * and eliminating browser CORS complications.
 */

function header(event, name) {
  const headers = event.headers || {};
  return headers[name] || headers[name.toLowerCase()] || headers[name.toUpperCase()] || '';
}

exports.handler = async function(event, context) {
  // CORS: same-origin by default; set URL env for the deployed dashboard origin.
  const headers = {
    'Access-Control-Allow-Origin': process.env.URL || '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Content-Type': 'application/json'
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  const isPost = event.httpMethod === 'POST';
  if (event.httpMethod !== 'GET' && !isPost) {
    return { statusCode: 405, headers, body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED' }) };
  }

  const appsScriptUrl = process.env.APPS_SCRIPT_URL;
  const clientSecret = process.env.DASHBOARD_SECRET || '';
  const upstreamSecret = process.env.WEBHOOK_SECRET_KEY || '';
  // Priority: header X-Action (from Netlify redirect) > query param > default
  const action = header(event, 'x-action') || event.queryStringParameters?.action || 'summary';
  const isPublic = action === 'public_stats' || action === 'ping';

  if (!appsScriptUrl || !upstreamSecret) {
    return {
      statusCode: 503,
      headers,
      body: JSON.stringify({
        success: false,
        error: 'CONFIG_MISSING',
        message: 'APPS_SCRIPT_URL dan WEBHOOK_SECRET_KEY wajib dikonfigurasi di Netlify.'
      })
    };
  }

  if (isPost && action !== 'verify') {
    return { statusCode: 405, headers, body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED' }) };
  }

  // Public actions may only use sanitized aggregates. Everything else requires auth.
  if (!isPublic) {
    if (!clientSecret) {
      return {
        statusCode: 503,
        headers,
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
        headers,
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
    targetUrl.searchParams.set('api_key', upstreamSecret);

    // Forward additional parameters
    if (event.queryStringParameters?.bank) targetUrl.searchParams.set('bank', event.queryStringParameters.bank);
    if (event.queryStringParameters?.status) targetUrl.searchParams.set('status', event.queryStringParameters.status);

    const fetchOptions = {
      method: isPost ? 'POST' : 'GET',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Secret': upstreamSecret
      }
    };
    if (isPost) fetchOptions.body = event.body;

    const response = await fetch(targetUrl.toString(), fetchOptions);

    const data = await response.text();

    return {
      statusCode: response.status,
      headers,
      body: data
    };
  } catch (error) {
    return {
      statusCode: 502,
      headers,
      body: JSON.stringify({
        success: false,
        error: 'BAD_GATEWAY',
        message: 'Failed to proxy request to Google Apps Script: ' + error.message
      })
    };
  }
};

