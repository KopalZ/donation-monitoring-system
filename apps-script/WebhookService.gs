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
   * Validate webhook authorization header or parameter
   */
  function authorizeRequest(e) {
    var configuredSecret = getConfigProperty(CONFIG.PROP_KEYS.WEBHOOK_SECRET_KEY);

    // Fail closed: tanpa secret terkonfigurasi, semua akses ditolak.
    if (!configuredSecret) {
      return {
        authorized: false,
        message: 'Unauthorized: WEBHOOK_SECRET_KEY belum dikonfigurasi.'
      };
    }

    var providedSecret = null;
    if (e.parameter && (e.parameter.key || e.parameter.secret || e.parameter.api_key)) {
      providedSecret = e.parameter.key || e.parameter.secret || e.parameter.api_key;
    }

    // Try reading from headers if available
    if (!providedSecret && e.headers) {
      providedSecret = e.headers['x-webhook-secret'] || e.headers['X-Webhook-Secret'] || e.headers['authorization'];
      if (providedSecret && providedSecret.indexOf('Bearer ') === 0) {
        providedSecret = providedSecret.substring(7);
      }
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
   */
  function handleBankWebhook(e) {
    // 1. Authorize
    var auth = authorizeRequest(e);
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

    // 2. Parse JSON body
    var payload;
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

    // 3. Process transaction via TransactionService (Environment server-controlled)
    var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV;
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
    authorizeRequest: authorizeRequest
  };
})();

