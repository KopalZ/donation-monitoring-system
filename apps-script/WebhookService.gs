/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * WebhookService.gs - Bank Webhook & Simulation API Handler
 * ============================================================================
 */

var WebhookService = (function() {

  /**
   * Strictest authorization check for internal auth_* actions.
   * EXCLUSIVELY accepts gateway_secret inside POST JSON body.
   * Query parameters and URL-based secrets are strictly forbidden for internal actions.
   */
  function authorizeInternalGatewayRequest(payload) {
    var configuredSecret = getConfigProperty(CONFIG.PROP_KEYS.WEBHOOK_SECRET_KEY);

    if (!configuredSecret || typeof configuredSecret !== 'string' || configuredSecret.trim() === '') {
      return {
        authorized: false,
        message: 'Unauthorized: WEBHOOK_SECRET_KEY belum dikonfigurasi di backend.'
      };
    }

    if (!payload || typeof payload !== 'object') {
      return {
        authorized: false,
        message: 'Unauthorized: Malformed JSON payload atau payload kosong.'
      };
    }

    var providedSecret = payload.gateway_secret;
    if (!providedSecret || typeof providedSecret !== 'string' || providedSecret.trim() === '') {
      return {
        authorized: false,
        message: 'Unauthorized: gateway_secret wajib disertakan di dalam POST JSON body.'
      };
    }

    if (providedSecret.trim() === configuredSecret.trim()) {
      return { authorized: true };
    }

    return {
      authorized: false,
      message: 'Unauthorized: Gateway secret key tidak valid.'
    };
  }

  /**
   * Validate webhook authorization header, body parameter, or query parameter
   * Milestone 3.2 Update: Prioritizes POST JSON body secret over URL query string
   * to eliminate credential leakage in server/proxy request logs.
   */
  function authorizeRequest(e, payload, options) {
    var opts = options || {};
    var allowQuerySecret = opts.allowQuerySecret !== false;
    var configuredSecret = getConfigProperty(CONFIG.PROP_KEYS.WEBHOOK_SECRET_KEY);

    // Fail closed: tanpa secret terkonfigurasi, semua akses ditolak.
    if (!configuredSecret) {
      return {
        authorized: false,
        message: 'Unauthorized: WEBHOOK_SECRET_KEY belum dikonfigurasi.'
      };
    }

    var providedSecret = null;

    // 1. Check POST body first (Primary safe mechanism: no secrets in URL)
    if (payload && typeof payload === 'object') {
      providedSecret = payload.gateway_secret || payload.secret || payload.api_key;
    }

    // 2. Check headers if available in environment
    if (!providedSecret && e && e.headers) {
      providedSecret = e.headers['x-webhook-secret'] || e.headers['X-Webhook-Secret'] || e.headers['authorization'];
      if (providedSecret && providedSecret.indexOf('Bearer ') === 0) {
        providedSecret = providedSecret.substring(7);
      }
    }

    // 3. Query parameter fallback ONLY when explicitly allowed (forbidden for BFF/internal routes)
    if (!providedSecret && allowQuerySecret && e && e.parameter) {
      providedSecret = e.parameter.key || e.parameter.secret || e.parameter.api_key;
    }

    if (providedSecret === configuredSecret) {
      return { authorized: true };
    }

    return {
      authorized: false,
      message: 'Unauthorized: Invalid or missing webhook secret key'
    };
  }

  /**
   * Handle POST /webhook/bank
   * Milestone 3.5.2: Parses JSON body first so that body-embedded gateway_secret can authorize
   * without exposing secrets in the URL query string.
   */
  function handleBankWebhook(e) {
    // 1. Parse JSON body
    var payload = {};
    try {
      var rawContent = e.postData ? e.postData.contents : null;
      if (!rawContent) {
        return {
          status: 400,
          body: {
            success: false,
            error: 'BAD_REQUEST',
            message: 'Empty request payload'
          }
        };
      }
      payload = JSON.parse(rawContent);
    } catch (parseErr) {
      return {
        status: 400,
        body: {
          success: false,
          error: 'BAD_REQUEST',
          message: 'Malformed JSON payload: ' + parseErr.message
        }
      };
    }

    // 2. Authorize (Checks POST body gateway_secret first, then headers / query fallback)
    var auth = authorizeRequest(e, payload);
    if (!auth.authorized) {
      return {
        status: 401,
        body: {
          success: false,
          error: 'UNAUTHORIZED',
          message: auth.message
        }
      };
    }

    // 3. Process transaction via TransactionService (Environment strictly server-controlled)
    var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV);
    var result = TransactionService.processTransaction(payload, CONFIG.TRANSACTION_SOURCE.WEBHOOK_SIMULATION, env);

    if (!result.success) {
      return {
        status: 400,
        body: {
          success: false,
          error: 'VALIDATION_FAILED',
          errors: result.errors
        }
      };
    }

    if (result.duplicate) {
      return {
        status: 409, // Conflict / Duplicate
        body: {
          success: false,
          duplicate: true,
          message: result.message,
          transaction_id: result.transaction_id
        }
      };
    }

    return {
      status: 201,
      body: {
        success: true,
        message: 'Transaction successfully processed and saved to Google Sheets',
        data: result.transaction
      }
    };
  }

  return {
    handleBankWebhook: handleBankWebhook,
    authorizeRequest: authorizeRequest,
    authorizeInternalGatewayRequest: authorizeInternalGatewayRequest
  };
})();

