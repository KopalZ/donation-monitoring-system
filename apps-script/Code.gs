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
    // Server-controlled environment: defaults to TEST, ignoring arbitrary client override
    var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV;
    var responseData;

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
      default:
        var summaryAuth = WebhookService.authorizeRequest(e);
        if (!summaryAuth.authorized) {
          return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: summaryAuth.message }, 401);
        }
        responseData = {
          success: true,
          data: SpreadsheetService.getDashboardSummary(env)
        };
        break;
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
    var action = (e.parameter.action || 'webhook').toLowerCase();

    // 1. Transaction Reconciliation / Verification Status Update
    if (action === 'verify' || action === 'update_status') {
      var auth = WebhookService.authorizeRequest(e);
      if (!auth.authorized) {
        return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: auth.message }, 401);
      }

      var payload = JSON.parse(e.postData.contents || '{}');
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
      var testPayload = JSON.parse(e.postData.contents || '{}');
      var parsed = BankParsers.parseBankEmail(
        testPayload.sender || '',
        testPayload.subject || '',
        testPayload.body || ''
      );
      return createJsonResponse({ success: true, parsed: parsed }, 200);
    }

    // 3. Create Donation Order & Payment Instruction (Milestone 2.3)
    if (action === 'create_donation') {
      var env = (e.parameter && e.parameter.env) ? e.parameter.env : (getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV);
      var orderPayload = JSON.parse(e.postData.contents || '{}');
      var orderResult = DonationOrderService.createDonationOrder(orderPayload, env);
      var orderStatus = orderResult.success ? (orderResult.idempotent_replay ? 200 : 201) : (orderResult.statusCode || 400);
      return createJsonResponse(orderResult, orderStatus);
    }

    // 4. Bank Webhook (Default POST action)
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
  var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV;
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
  var result = NotificationService.notifyIncomingDonation(testTx);
  Logger.log('Test notification result: ' + JSON.stringify(result));
  return result;
}

