/**
 * Netlify Serverless Function: api-proxy.js
 * Proxies GET requests to Google Apps Script Web App without exposing credentials
 * and eliminating browser CORS complications.
 */

exports.handler = async function(event, context) {
  // Set CORS headers
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Content-Type': 'application/json'
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }

  const appsScriptUrl = process.env.APPS_SCRIPT_URL;
  const apiKey = process.env.WEBHOOK_SECRET_KEY || '';

  if (!appsScriptUrl) {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({
        success: true,
        mode: 'fallback_mock',
        message: 'APPS_SCRIPT_URL environment variable is not configured. Running in demo mode.'
      })
    };
  }

  try {
    const action = event.queryStringParameters?.action || 'summary';
    const targetUrl = new URL(appsScriptUrl);
    targetUrl.searchParams.set('action', action);
    if (apiKey) targetUrl.searchParams.set('api_key', apiKey);

    // Forward additional parameters
    if (event.queryStringParameters?.bank) targetUrl.searchParams.set('bank', event.queryStringParameters.bank);
    if (event.queryStringParameters?.status) targetUrl.searchParams.set('status', event.queryStringParameters.status);

    const response = await fetch(targetUrl.toString(), {
      method: 'GET'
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
        message: 'Failed to proxy request to Google Apps Script: ' + error.message
      })
    };
  }
};

