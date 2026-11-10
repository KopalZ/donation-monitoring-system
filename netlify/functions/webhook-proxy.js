/**
 * Netlify Serverless Function: webhook-proxy.js
 * Proxies POST /webhook/bank requests to Google Apps Script Web App
 */

function header(event, name) {
  const headers = event.headers || {};
  return headers[name] || headers[name.toLowerCase()] || headers[name.toUpperCase()] || '';
}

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

exports.handler = async function(event, context) {
  const headers = {
    'Access-Control-Allow-Origin': process.env.URL || '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json'
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  if (event.httpMethod !== 'POST') {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ success: false, error: 'METHOD_NOT_ALLOWED' })
    };
  }

  const appsScriptUrl = process.env.APPS_SCRIPT_URL;
  const clientSecret = process.env.DASHBOARD_SECRET || '';
  const upstreamSecret = process.env.WEBHOOK_SECRET_KEY || '';

  if (!appsScriptUrl || !clientSecret || !upstreamSecret) {
    return {
      statusCode: 503,
      headers,
      body: JSON.stringify({
        success: false,
        error: 'CONFIG_MISSING',
        message: 'APPS_SCRIPT_URL, DASHBOARD_SECRET, dan WEBHOOK_SECRET_KEY wajib dikonfigurasi di Netlify.'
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
        message: 'Missing or invalid webhook secret.'
      })
    };
  }

  try {
    const targetUrl = new URL(appsScriptUrl);
    targetUrl.searchParams.set('action', 'webhook');
    targetUrl.searchParams.set('api_key', upstreamSecret);

    const response = await fetch(targetUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Secret': upstreamSecret
      },
      body: event.body
    });

    const data = await response.text();

    return {
      statusCode: statusFromBody(response.status, data),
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
        message: 'Failed to deliver webhook to Google Apps Script: ' + error.message
      })
    };
  }
};

