/**
 * Netlify Serverless Function: webhook-proxy.js
 * Proxies POST /webhook/bank requests to Google Apps Script Web App
 */

exports.handler = async function(event, context) {
  const headers = {
    'Access-Control-Allow-Origin': '*',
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
  const apiKey = process.env.WEBHOOK_SECRET_KEY || '';

  if (!appsScriptUrl) {
    return {
      statusCode: 503,
      headers,
      body: JSON.stringify({
        success: false,
        error: 'CONFIG_MISSING',
        message: 'APPS_SCRIPT_URL environment variable is not configured in Netlify.'
      })
    };
  }

  try {
    const targetUrl = new URL(appsScriptUrl);
    targetUrl.searchParams.set('action', 'webhook');
    if (apiKey) targetUrl.searchParams.set('api_key', apiKey);

    const response = await fetch(targetUrl.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Secret': apiKey
      },
      body: event.body
    });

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
        message: 'Failed to deliver webhook to Google Apps Script: ' + error.message
      })
    };
  }
};

