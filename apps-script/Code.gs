/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * Code.gs - Main Web App Entry Points (doGet, doPost) & Triggers
 * ============================================================================
 */

/**
 * Handle HTTP GET Requests
 * Used by the Netlify Dashboard to fetch metrics, transactions, and public data
 */
function doGet(e) {
  try {
    e = e || { parameter: {} };
    var action = (e.parameter.action || 'summary').toLowerCase();
    // Server-controlled environment strictly resolved from Script Properties
    var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV);
    var responseData;

    // Strict method gate: internal auth actions must NEVER be accessible via GET
    if (action.indexOf('auth_') === 0 || action.indexOf('internal_user_') === 0) {
      return createJsonResponse({
        success: false,
        error: 'METHOD_NOT_ALLOWED',
        message: 'Aksi auth internal hanya dapat diakses melalui metode POST dengan gateway_secret terenkripsi di body.'
      }, 405);
    }

    switch (action) {
      case 'ping':
        responseData = {
          success: true,
          status: 'ONLINE',
          app: CONFIG.APP_NAME,
          version: CONFIG.VERSION,
          environment: env,
          timestamp: new Date().toISOString()
        };
        break;

      case 'public_stats':
        responseData = {
          success: true,
          data: SpreadsheetService.getPublicAggregateStats(env)
        };
        break;

      case 'programs':
        var programsList = ProgramService.getPrograms(env);
        responseData = {
          success: true,
          count: programsList.length,
          environment: env,
          data: programsList
        };
        break;

      case 'program_detail':
        var programQuery = e.parameter.id || e.parameter.slug || e.parameter.program_id;
        if (!programQuery || String(programQuery).trim().length === 0) {
          return createJsonResponse({
            success: false,
            error: 'BAD_REQUEST',
            message: 'Parameter id atau slug program wajib disertakan.'
          }, 400);
        }

        var cleanQuery = String(programQuery).trim();
        var programDetail = ProgramService.getProgramById(cleanQuery, env);
        if (!programDetail) {
          programDetail = ProgramService.getProgramBySlug(cleanQuery, env);
        }

        if (!programDetail) {
          return createJsonResponse({
            success: false,
            error: 'NOT_FOUND',
            message: 'Program beasiswa tidak ditemukan atau sudah tidak aktif.'
          }, 404);
        }

        responseData = {
          success: true,
          environment: env,
          data: programDetail
        };
        break;

      case 'transactions':
        var txAuth = WebhookService.authorizeRequest(e);
        if (!txAuth.authorized) {
          return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: txAuth.message }, 401);
        }
        var bankFilter = e.parameter.bank || 'ALL';
        var statusFilter = e.parameter.status || 'ALL';
        var limit = parseInt(e.parameter.limit || '100', 10);
        var txList = SpreadsheetService.getTransactions({
          bank: bankFilter,
          status: statusFilter,
          limit: limit
        }, env);
        responseData = {
          success: true,
          count: txList.length,
          environment: env,
          data: txList
        };
        break;

      case 'summary':
        var summaryAuth = WebhookService.authorizeRequest(e);
        if (!summaryAuth.authorized) {
          return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: summaryAuth.message }, 401);
        }
        responseData = {
          success: true,
          data: SpreadsheetService.getDashboardSummary(env)
        };
        break;

      case 'check_payment_status':
        var statusOrderId = String(e.parameter.order_id || '').trim();
        var statusRes = MidtransService.checkPaymentStatus(statusOrderId, env);
        return createJsonResponse(statusRes, statusRes.success ? 200 : 404);

      default:
        return createJsonResponse({
          success: false,
          error: 'NOT_FOUND',
          message: 'Aksi GET ' + action + ' tidak dikenali atau tidak didukung.'
        }, 404);
    }

    return createJsonResponse(responseData, 200);

  } catch (err) {
    Logger.log('Error in doGet: ' + err.toString());
    return createJsonResponse({
      success: false,
      error: 'SERVER_ERROR',
      message: err.message
    }, 500);
  }
}

/**
 * Handle HTTP POST Requests
 * Used for Webhook / Bank simulation payloads, verification updates, and test parser
 */
function doPost(e) {
  try {
    e = e || { parameter: {}, postData: {} };
    var payload = {};
    if (e.postData && e.postData.contents) {
      try {
        payload = JSON.parse(e.postData.contents);
      } catch (parseErr) {
        payload = {};
      }
    }

    // Priority: payload.action (POST JSON body) > e.parameter.action > default 'webhook'
    var action = String(payload.action || e.parameter.action || 'webhook').toLowerCase();
    // Server-controlled environment strictly resolved from Script Properties (ignoring arbitrary client override)
    var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV);

    // 0. Internal BFF Authentication Gateway Endpoints (Milestone 3.2)
    // Server-to-server operations strictly authenticated via gateway_secret in POST body
    if (action.indexOf('auth_') === 0 || action.indexOf('internal_user_') === 0) {
      var auth = WebhookService.authorizeInternalGatewayRequest(payload);
      if (!auth.authorized) {
        return createJsonResponse({
          success: false,
          error: 'UNAUTHORIZED',
          message: auth.message
        }, 401);
      }

      switch (action) {
        case 'auth_get_user_by_sub':
          var googleSub = String(payload.google_sub || '').trim();
          if (!googleSub) {
            return createJsonResponse({ success: false, error: 'MISSING_GOOGLE_SUB', message: 'Parameter google_sub wajib diisi.' }, 400);
          }
          var userBySub = UserService.getUserByGoogleSub(googleSub, env);
          if (!userBySub) {
            return createJsonResponse({ success: false, error: 'USER_NOT_FOUND', message: 'Pengguna tidak ditemukan.' }, 404);
          }
          return createJsonResponse({ success: true, user: userBySub }, 200);

        case 'auth_get_user_by_id':
          var userId = String(payload.user_id || '').trim();
          if (!userId) {
            return createJsonResponse({ success: false, error: 'MISSING_USER_ID', message: 'Parameter user_id wajib diisi.' }, 400);
          }
          var userById = UserService.getUserById(userId, env);
          if (!userById) {
            return createJsonResponse({ success: false, error: 'USER_NOT_FOUND', message: 'Pengguna tidak ditemukan.' }, 404);
          }
          return createJsonResponse({ success: true, user: userById }, 200);

        case 'auth_get_user_by_email':
          var email = String(payload.email || '').trim();
          if (!email) {
            return createJsonResponse({ success: false, error: 'MISSING_EMAIL', message: 'Parameter email wajib diisi.' }, 400);
          }
          var userByEmail = UserService.getUserByEmail(email, env);
          if (!userByEmail) {
            return createJsonResponse({ success: false, error: 'USER_NOT_FOUND', message: 'Pengguna tidak ditemukan.' }, 404);
          }
          return createJsonResponse({ success: true, user: userByEmail }, 200);

        case 'auth_create_user':
          var userData = payload.userData || payload;
          var createRes = UserService.createUser(userData, env);
          var createStatus = createRes.statusCode || (createRes.success ? 201 : 400);
          return createJsonResponse(createRes, createStatus);

        case 'auth_update_last_login':
          var targetUserId = String(payload.user_id || '').trim();
          if (!targetUserId) {
            return createJsonResponse({ success: false, error: 'MISSING_USER_ID', message: 'Parameter user_id wajib diisi.' }, 400);
          }
          var loginRes = UserService.updateUserLastLogin(targetUserId, env);
          var loginStatus = loginRes.statusCode || (loginRes.success ? 200 : 400);
          return createJsonResponse(loginRes, loginStatus);

        case 'auth_get_status':
          var statusUserId = String(payload.user_id || '').trim();
          if (!statusUserId) {
            return createJsonResponse({ success: false, error: 'MISSING_USER_ID', message: 'Parameter user_id wajib diisi.' }, 400);
          }
          var statusUser = UserService.getUserById(statusUserId, env);
          if (!statusUser) {
            return createJsonResponse({ success: false, error: 'USER_NOT_FOUND', message: 'Pengguna tidak ditemukan.' }, 404);
          }
          return createJsonResponse({
            success: true,
            user_id: statusUser.user_id,
            email: statusUser.email,
            display_name: statusUser.display_name,
            photo_url: statusUser.photo_url,
            account_status: statusUser.account_status,
            token_version: Number(statusUser.token_version) || 1,
            roles: statusUser.roles || []
          }, 200);

        case 'auth_get_roles':
          var rolesUserId = String(payload.user_id || '').trim();
          if (!rolesUserId) {
            return createJsonResponse({ success: false, error: 'MISSING_USER_ID', message: 'Parameter user_id wajib diisi.' }, 400);
          }
          var activeRoles = UserService.getActiveUserRoles(rolesUserId, env);
          return createJsonResponse({
            success: true,
            user_id: rolesUserId,
            roles: activeRoles
          }, 200);

        case 'auth_revoke_session':
          var revokeUserId = String(payload.user_id || '').trim();
          if (!revokeUserId) {
            return createJsonResponse({ success: false, error: 'MISSING_USER_ID', message: 'Parameter user_id wajib diisi.' }, 400);
          }
          var revokeReason = String(payload.reason || 'USER_LOGOUT').trim();
          var revokeRes = UserService.revokeUserSession(revokeUserId, revokeReason, env);
          var revokeStatus = revokeRes.statusCode || (revokeRes.success ? 200 : 400);
          return createJsonResponse(revokeRes, revokeStatus);

        default:
          return createJsonResponse({ success: false, error: 'INVALID_AUTH_ACTION', message: 'Aksi autentikasi internal tidak valid.' }, 400);
      }
    }

    // 0b. Internal BFF Gateway Financial Data Access (Milestone 3.5.2)
    // Supports secure POST-body gateway_secret dispatch, eliminating secrets from URL query strings
    if (action === 'summary') {
      var summaryAuth = WebhookService.authorizeInternalGatewayRequest(payload);
      if (!summaryAuth.authorized) {
        return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: summaryAuth.message }, 401);
      }
      return createJsonResponse({
        success: true,
        data: SpreadsheetService.getDashboardSummary(env)
      }, 200);
    }

    if (action === 'transactions') {
      var txAuth = WebhookService.authorizeInternalGatewayRequest(payload);
      if (!txAuth.authorized) {
        return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: txAuth.message }, 401);
      }
      var bankFilter = payload.bank || 'ALL';
      var statusFilter = payload.status || 'ALL';
      var limit = parseInt(payload.limit || '100', 10);
      var txList = SpreadsheetService.getTransactions({
        bank: bankFilter,
        status: statusFilter,
        limit: limit
      }, env);
      return createJsonResponse({
        success: true,
        count: txList.length,
        environment: env,
        data: txList
      }, 200);
    }

    // 1. Transaction Reconciliation / Verification Status Update
    if (action === 'verify' || action === 'update_status') {
      var auth = WebhookService.authorizeRequest(e, payload);
      if (!auth.authorized) {
        return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: auth.message }, 401);
      }

      if (!payload.transaction_id || !payload.new_status) {
        return createJsonResponse({
          success: false,
          error: 'BAD_REQUEST',
          message: 'transaction_id and new_status are required'
        }, 400);
      }

      var updateResult = SpreadsheetService.updateTransactionStatus(payload.transaction_id, payload.new_status);
      return createJsonResponse(updateResult, updateResult.success ? 200 : 400);
    }

    // 2. Direct Email Parser Test endpoint (for testing parsing logic without Gmail)
    if (action === 'test_parser') {
      var testPayload = payload.sender ? payload : JSON.parse(e.postData.contents || '{}');
      var parsed = BankParsers.parseBankEmail(
        testPayload.sender || '',
        testPayload.subject || '',
        testPayload.body || ''
      );
      return createJsonResponse({ success: true, parsed: parsed }, 200);
    }

    // 3. Create Donation Order & Payment Instruction (Milestone 2.3)
    if (action === 'create_donation') {
      var orderPayload = Object.keys(payload).length > 0 ? payload : JSON.parse(e.postData.contents || '{}');
      var orderResult = DonationOrderService.createDonationOrder(orderPayload, env);
      var orderStatus = orderResult.success ? (orderResult.idempotent_replay ? 200 : 201) : (orderResult.statusCode || 400);
      return createJsonResponse(orderResult, orderStatus);
    }

    // 4a. Midtrans Payment Gateway Confirmation (Milestone 3.5.5-B)
    // Receives validated+mapped notification from midtrans-webhook.js BFF layer.
    // Requires gateway_secret for internal BFF authentication.
    if (action === 'confirm_midtrans_payment') {
      var midtransAuth = WebhookService.authorizeInternalGatewayRequest(payload);
      if (!midtransAuth.authorized) {
        return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: midtransAuth.message }, 401);
      }
      var midtransResult = MidtransService.confirmPayment(payload, env);
      var midtransStatus = midtransResult.success ? 200 : (midtransResult.error === 'ORDER_NOT_FOUND' ? 404 : 400);
      return createJsonResponse(midtransResult, midtransStatus);
    }

    // 4b. Check Midtrans/Donation Payment Status
    if (action === 'check_payment_status') {
      var checkOrderId = String(payload.order_id || e.parameter.order_id || '').trim();
      var checkStatusResult = MidtransService.checkPaymentStatus(checkOrderId, env);
      return createJsonResponse(checkStatusResult, checkStatusResult.success ? 200 : 404);
    }

    // 4c. Bank Webhook (Default POST action)
    var webhookResult = WebhookService.handleBankWebhook(e);
    return createJsonResponse(webhookResult.body, webhookResult.status);

  } catch (err) {
    Logger.log('Error in doPost: ' + err.toString());
    return createJsonResponse({
      success: false,
      error: 'SERVER_ERROR',
      message: err.message
    }, 500);
  }
}

/**
 * Helper: Create JSON output with proper ContentService format
 * Milestone 2.4.1 Note: Google Apps Script ContentService does NOT support custom HTTP transport
 * status codes (the HTTP network layer response is always HTTP 200 OK).
 * This helper guarantees that the application-level statusCode is always embedded inside the JSON response body
 * so that clients (frontend / proxy) can inspect response.data.statusCode or payload.statusCode.
 */
function createJsonResponse(data, statusCode) {
  if (data && typeof data === 'object') {
    var code = statusCode || data.statusCode || (data.success ? 200 : 400);
    if (data.statusCode === undefined) {
      data.statusCode = code;
    }
  }
  var output = ContentService.createTextOutput(JSON.stringify(data));
  output.setMimeType(ContentService.MimeType.JSON);
  return output;
}

/**
 * Scheduled trigger function for periodic Gmail checking
 * Run every 5-10 minutes via Time-Driven Trigger
 */
function scheduledEmailCheck() {
  Logger.log('Menjalankan pengecekan terjadwal email donasi...');
  try {
    var result = GmailService.processBankEmails();
    Logger.log('Hasil eksekusi terjadwal: ' + JSON.stringify(result));
  } catch (err) {
    Logger.log('Error pada scheduledEmailCheck: ' + err.message);
  }
}

/**
 * Setup Function: Run once from Apps Script Editor to set up triggers automatically
 */
function setupInitialTriggers() {
  // Clear existing triggers for scheduledEmailCheck to avoid duplicates
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'scheduledEmailCheck') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }

  // Create a new time-driven trigger every 10 minutes
  ScriptApp.newTrigger('scheduledEmailCheck')
    .timeBased()
    .everyMinutes(10)
    .create();

  Logger.log('Trigger scheduledEmailCheck berhasil dipasang (setiap 10 menit).');
}

/**
 * Setup Function: Run once to initialize spreadsheet tabs & formatting
 */
function setupSpreadsheet() {
  var res = SpreadsheetService.setupDatabase();
  Logger.log('Setup Database: ' + JSON.stringify(res));
  return res;
}

/**
 * Test function to verify webhook transaction pipeline from inside Apps Script
 */
function testWebhookSimulation() {
  var mockEvent = {
    parameter: { action: 'webhook', key: getConfigProperty(CONFIG.PROP_KEYS.WEBHOOK_SECRET_KEY) },
    postData: {
      contents: JSON.stringify({
        bank: 'BCA',
        transaction_id: 'BCA-TEST-' + Math.floor(1000 + Math.random() * 9000),
        transaction_type: 'CREDIT',
        amount: 500000,
        description: 'DONASI ALUMNI ILKOM SIMULASI SCRIPT',
        transaction_date: new Date().toISOString()
      })
    }
  };

  var res = doPost(mockEvent);
  Logger.log('Test result: ' + res.getContent());
}

/**
 * Test Function: send one notification email to MANAGEMENT_EMAILS.
 * Does NOT write any transaction to the spreadsheet and is NOT exposed
 * through doGet/doPost. Run manually from the Apps Script editor to verify
 * that email delivery works with the currently configured recipient.
 */
function sendTestNotificationEmail() {
  var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV);
  var testTx = {
    transaction_id: 'TEST-NOTIF-' + new Date().getTime(),
    bank: 'TEST',
    transaction_date: new Date().toISOString(),
    received_at: new Date().toISOString(),
    transaction_type: CONFIG.TRANSACTION_TYPE.CREDIT,
    amount: 1000,
    description: 'UJI NOTIFIKASI - bukan donasi nyata',
    account_alias: 'TEST-ACCOUNT',
    source: CONFIG.TRANSACTION_SOURCE.MANUAL_INPUT,
    verification_status: CONFIG.VERIFICATION_STATUS.UNVERIFIED
  };

  Logger.log('Environment: ' + env);
  var result = NotificationService.notifyIncomingDonation(testTx, env);
  Logger.log('Test notification result: ' + JSON.stringify(result));
  return result;
}

/**
 * Experimental Test Function (Milestone 3.5.4): send one MASKED transaction
 * summary to TEST_NOTIFICATION_EMAIL.
 *
 * Safety:
 * - Not exposed through doGet/doPost; must be run manually from the editor.
 * - Only sends when APP_ENV is TEST/STAGING AND ENABLE_TEST_EMAIL_NOTIFICATIONS
 *   is explicitly "true" AND TEST_NOTIFICATION_EMAIL is a single address.
 * - Does NOT write any transaction to the spreadsheet.
 */
function sendExperimentalTestNotification() {
  var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV);
  var sampleTx = {
    transaction_id: 'TEST-SUMMARY-' + new Date().getTime(),
    bank: 'TEST',
    transaction_date: new Date().toISOString(),
    received_at: new Date().toISOString(),
    transaction_type: CONFIG.TRANSACTION_TYPE.CREDIT,
    transaction_category: CONFIG.TRANSACTION_CATEGORY.DONATION,
    amount: 1000,
    description: 'UJI RINGKASAN - bukan donasi nyata - 081234567890 - a@b.com',
    account_alias: 'TEST-ACCOUNT',
    source: CONFIG.TRANSACTION_SOURCE.MANUAL_INPUT,
    verification_status: CONFIG.VERIFICATION_STATUS.UNVERIFIED
  };

  Logger.log('Environment: ' + env);
  var result = NotificationService.notifyTestTransactionSummary(sampleTx, env);
  Logger.log('Experimental test notification result: ' + JSON.stringify(result));
  return result;
}

