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

    // Strict method gate: internal auth and manual reconciliation actions must NEVER be accessible via GET
    if (action.indexOf('auth_') === 0 || action.indexOf('internal_user_') === 0 || action.indexOf('manual_reconciliation_') === 0) {
      return createJsonResponse({
        success: false,
        error: 'METHOD_NOT_ALLOWED',
        message: 'Aksi internal hanya dapat diakses melalui metode POST dengan gateway_secret terenkripsi di body.'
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
        var txAuth = WebhookService.authorizeRequest(e, null, { allowQuerySecret: false });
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
        var summaryAuth = WebhookService.authorizeRequest(e, null, { allowQuerySecret: false });
        if (!summaryAuth.authorized) {
          return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: summaryAuth.message }, 401);
        }
        responseData = {
          success: true,
          data: SpreadsheetService.getDashboardSummary(env)
        };
        break;

      case 'review_queue':
        var reviewAuth = WebhookService.authorizeRequest(e, null, { allowQuerySecret: false });
        if (!reviewAuth.authorized) {
          return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: reviewAuth.message }, 401);
        }
        var reviewLimit = parseInt(e.parameter.limit || '50', 10);
        var reviewList = SpreadsheetService.getUnresolvedReviewQueue({ limit: reviewLimit }, env);
        responseData = {
          success: true,
          count: reviewList.length,
          environment: env,
          data: reviewList
        };
        break;

      case 'check_payment_status':
        var statusOrderId = String(e.parameter.order_id || '').trim();
        var statusRes = MidtransService.checkPaymentStatus(statusOrderId, env);
        return createJsonResponse(statusRes, statusRes.success ? 200 : 404);

      case 'bank_channels':
        var activeBankList = (typeof listConfiguredBankTransferAccounts === 'function')
          ? listConfiguredBankTransferAccounts().map(function(acc) {
              return {
                channel_code: acc.channel_code,
                bank_name: acc.bank_name
              };
            })
          : [];
        responseData = {
          success: true,
          count: activeBankList.length,
          environment: env,
          data: activeBankList
        };
        break;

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

    if (action === 'review_queue') {
      var postReviewAuth = WebhookService.authorizeInternalGatewayRequest(payload);
      if (!postReviewAuth.authorized) {
        return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: postReviewAuth.message }, 401);
      }
      var postReviewLimit = parseInt(payload.limit || '50', 10);
      var postReviewList = SpreadsheetService.getUnresolvedReviewQueue({ limit: postReviewLimit }, env);
      return createJsonResponse({
        success: true,
        count: postReviewList.length,
        environment: env,
        data: postReviewList
      }, 200);
    }

    // 0c. Manual Reconciliation Review Queue, Detail & Resolution (Sprint 3.3.3.3)
    if (action === 'manual_reconciliation_queue') {
      var reconQueueAuth = WebhookService.authorizeInternalGatewayRequest(payload);
      if (!reconQueueAuth.authorized) {
        return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: reconQueueAuth.message }, 401);
      }
      var rqRes = ReconciliationService.getManualReviewQueue({
        actor_user_id: payload.actor_user_id,
        status: payload.status || 'ALL',
        limit: payload.limit || 50
      }, env);
      return createJsonResponse(rqRes, rqRes.statusCode || (rqRes.success ? 200 : 400));
    }

    if (action === 'manual_reconciliation_detail') {
      var reconDetailAuth = WebhookService.authorizeInternalGatewayRequest(payload);
      if (!reconDetailAuth.authorized) {
        return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: reconDetailAuth.message }, 401);
      }
      var rdRes = ReconciliationService.getManualReviewDetail({
        actor_user_id: payload.actor_user_id,
        transaction_id: payload.transaction_id
      }, env);
      return createJsonResponse(rdRes, rdRes.statusCode || (rdRes.success ? 200 : 400));
    }

    if (action === 'manual_reconciliation_resolve') {
      var reconResolveAuth = WebhookService.authorizeInternalGatewayRequest(payload);
      if (!reconResolveAuth.authorized) {
        return createJsonResponse({ success: false, error: 'UNAUTHORIZED', message: reconResolveAuth.message }, 401);
      }
      var rrRes = ReconciliationService.resolveManualReconciliation({
        actor_user_id: payload.actor_user_id,
        transaction_id: payload.transaction_id,
        decision: payload.decision,
        payment_id: payload.payment_id,
        reason: payload.reason,
        proof_reference: payload.proof_reference,
        allow_period_exception: payload.allow_period_exception === true,
        period_exception_reason: payload.period_exception_reason
      }, env);
      return createJsonResponse(rrRes, rrRes.statusCode || (rrRes.success ? 200 : 400));
    }

    // 1. Transaction Reconciliation / Verification Status Update
    if (action === 'verify' || action === 'update_status') {
      var auth = WebhookService.authorizeRequest(e, payload, { allowQuerySecret: false });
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

      var updateResult = SpreadsheetService.updateTransactionStatus(
        payload.transaction_id,
        payload.new_status,
        env,
        {
          actor_user_id: payload.actor_user_id || '',
          reason: payload.reason || ''
        }
      );
      return createJsonResponse(updateResult, updateResult.statusCode || (updateResult.success ? 200 : 400));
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

    // 3. Create Donation Order & Payment Instruction (Milestone 2.3 + Sprint 3.3.2a gateway auth)
    if (action === 'create_donation') {
      var orderAuth = WebhookService.authorizeInternalGatewayRequest(payload);
      if (!orderAuth.authorized) {
        return createJsonResponse({
          success: false,
          error: 'UNAUTHORIZED',
          message: orderAuth.message
        }, 401);
      }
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

/**
 * Admin Helper: Replay tepat satu email yang berstatus FLAGGED_REVIEW (One-Off Out-of-Band Replay)
 *
 * Target default: 1939b7861184163e (Email BRI QRIS Bayar yang terisolasi di FLAGGED_REVIEW)
 *
 * Prinsip Keamanan & Isolasi:
 * 1. Tidak memodifikasi checkpoint, historyId, recoveryStatus, maupun pageToken.
 * 2. Menggunakan ScriptLock (timeout 15 detik) agar tidak bertabrakan dengan scheduledEmailCheck.
 * 3. Menggunakan Set kosong terisolasi agar pesan yang terkuarantina tidak dilewati oleh filter in-memory,
 *    namun deduplikasi persisten (Transactions sheet) tetap aktif mencegah duplikasi jika pesan sudah tercatat.
 * 4. Fungsi ini ditujukan untuk eksekusi manual oleh administrator via Apps Script Editor (tidak dipanggil otomatis).
 *
 * @param {string} [messageId] ID pesan Gmail spesifik (default: '1939b7861184163e')
 * @return {Object} Hasil eksekusi pemrosesan ulang pesan
 */
function adminReplaySingleQuarantinedMessage(messageId) {
  var targetMsgId = (typeof messageId === 'string' && messageId.trim()) ? messageId.trim() : '1939b7861184163e';
  var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV;

  Logger.log('[ADMIN_REPLAY] Memulai pemrosesan ulang pesan: ' + targetMsgId + ' (Env: ' + env + ')');

  var lock = LockService.getScriptLock();
  var hasLock = lock.tryLock(15000);
  if (!hasLock) {
    throw new Error('Gagal memperoleh ScriptLock dalam 15000ms: scheduledEmailCheck atau proses lain sedang berjalan. Coba beberapa saat lagi.');
  }

  try {
    var fullMsg = Gmail.Users.Messages.get('me', targetMsgId, { format: 'full' });
    if (!fullMsg || !fullMsg.payload) {
      throw new Error('Pesan tidak ditemukan di Gmail API: ' + targetMsgId);
    }

    // Isolated empty set allows replaying FLAGGED_REVIEW without in-memory skip,
    // while persistent Transactions deduplication remains strictly enforced.
    var isolatedSet = new Set();
    var result = GmailService.processSingleApiMessage(fullMsg, env, isolatedSet);

    Logger.log('[ADMIN_REPLAY] Hasil replay: ' + JSON.stringify(result));
    return result;
  } finally {
    if (hasLock) {
      try {
        lock.releaseLock();
      } catch (lErr) {
        Logger.log('[ADMIN_REPLAY] Peringatan saat releaseLock: ' + lErr.message);
      }
    }
  }
}

/**
 * Diagnostic Helper (Sprint 2.1.3.15): STRICT READ-ONLY Live MIME & Parser Trace
 *
 * Mengambil 1 pesan langsung via Gmail API (format: 'full'), menelusuri struktur MIME,
 * membandingkan plainText vs htmlText vs normalizeHtmlToText() vs body pilihan produksi,
 * dan menjalankan BankParsers.parseBRIEmail() di memori TANPA menyimpan apa pun ke
 * Spreadsheet, Processing Logs, Checkpoint, atau Trigger.
 *
 * Keamanan & Privasi:
 * - Strict Read-Only: 0 mutasi Gmail, 0 penulisan Spreadsheet/Properties.
 * - Tidak pernah mencetak isi email utuh; hanya menampilkan metadata struktural
 *   dan potongan tersensor di sekitar label 'Nominal' / 'Total Transaksi'.
 *
 * @param {string} [messageId] Target Gmail Message ID (default: '1939b7861184163e')
 * @return {Object} Laporan diagnostik terstruktur dan tersanitasi
 */
function diagnoseLiveMimeMessage(messageId) {
  var targetMsgId = (typeof messageId === 'string' && messageId.trim()) ? messageId.trim() : '1939b7861184163e';

  function redactDiagnosticText(raw) {
    if (!raw) return '';
    var s = String(raw);
    // Censor greeting names and sensitive field values before taking small keyword windows
    s = s.replace(/(Halo|Yth\.?|Kepada)\s+[^,\r\n]{1,60}/gi, '$1 [NAME_REDACTED]');
    s = s.replace(/((?:Rekening\s*Sumber\s*Dana|Sumber\s*Dana|No\.?\s*Rekening|Nomor\s*Rekening|Nomor\s*Referensi|No\.?\s*Ref(?:erensi)?|ID\s*Transaksi|NMID|PAN|Nama\s*Merchant|Merchant|Nama(?:\s*Pemilik)?)\s*[:]?\s*)([^\r\n]{1,80})/gi, '$1[REDACTED]');
    return maskSensitiveText(s, 500);
  }

  function buildKeywordContext(raw, labelRegex) {
    if (!raw) return null;
    var text = String(raw);
    var m = text.match(labelRegex);
    if (!m || m.index === undefined) return null;
    var start = Math.max(0, m.index - 20);
    var end = Math.min(text.length, m.index + m[0].length + 60);
    var windowText = text.slice(start, end);
    // Replace control whitespace visibly so hidden separators/newlines are obvious
    var safeWindow = redactDiagnosticText(windowText)
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/\t/g, '\\t');
    return safeWindow;
  }

  function inspectTextMetrics(raw) {
    var s = raw === null || raw === undefined ? '' : String(raw);
    return {
      isEmpty: s.trim().length === 0,
      length: s.length,
      trimmedLength: s.trim().length,
      hasNominalWord: /\bnominal\b/i.test(s),
      hasTotalTransaksiWord: /total\s*transaksi/i.test(s),
      has9500Literal: /9\.500/.test(s),
      nominalContextSanitized: buildKeywordContext(s, /nominal/i),
      totalTransaksiContextSanitized: buildKeywordContext(s, /total\s*transaksi/i)
    };
  }

  function summarizeMimeTree(part, depth) {
    if (!part) return null;
    var cte = null;
    if (part.headers && Array.isArray(part.headers)) {
      for (var i = 0; i < part.headers.length; i++) {
        if (part.headers[i] && String(part.headers[i].name || '').toLowerCase() === 'content-transfer-encoding') {
          cte = String(part.headers[i].value || '').trim();
          break;
        }
      }
    }
    var node = {
      depth: depth || 0,
      mimeType: part.mimeType || null,
      contentTransferEncoding: cte,
      hasBodyData: !!(part.body && part.body.data),
      bodyDataLength: (part.body && part.body.data) ? String(part.body.data).length : 0,
      hasAttachmentId: !!(part.body && part.body.attachmentId)
    };
    if (part.parts && Array.isArray(part.parts)) {
      node.parts = [];
      for (var p = 0; p < part.parts.length; p++) {
        node.parts.push(summarizeMimeTree(part.parts[p], (depth || 0) + 1));
      }
    }
    return node;
  }

  function runBriParserSafe(bodyText, subject, sender) {
    if (!bodyText || String(bodyText).trim().length === 0) {
      return {
        skippedEmpty: true,
        classification: null,
        status: null,
        reason: 'Body kosong',
        amount: 0,
        transaction_type: null,
        transaction_category: null
      };
    }
    var parsed = BankParsers.parseBRIEmail(bodyText, subject, sender);
    return {
      skippedEmpty: false,
      bank: parsed.bank || null,
      classification: parsed.classification || null,
      status: parsed.status || null,
      reason: parsed.reason ? maskSensitiveText(parsed.reason, 200) : null,
      amount: parsed.amount !== undefined ? parsed.amount : 0,
      transaction_type: parsed.transaction_type || null,
      transaction_category: parsed.transaction_category || null
    };
  }

  // 1. Read-only fetch from Gmail API (format: 'full')
  var fullMsg = Gmail.Users.Messages.get('me', targetMsgId, { format: 'full' });
  if (!fullMsg || !fullMsg.payload) {
    throw new Error('Pesan tidak ditemukan di Gmail API: ' + targetMsgId);
  }

  var payload = fullMsg.payload;
  var headers = GmailService.extractHeaders(payload);

  // 2. Run exact MIME extraction used by processSingleApiMessage()
  var mime = GmailService.extractMimeContent(payload);
  var hasPlainText = !!(mime.plainText && mime.plainText.trim().length > 0);
  var normalizedHtml = (typeof GmailService.normalizeHtmlToText === 'function')
    ? GmailService.normalizeHtmlToText(mime.htmlText)
    : (mime.htmlText || '');
  var productionBody = hasPlainText ? mime.plainText : normalizedHtml;

  // 3. Inspect representations without modifying anything or saving transactions
  var plainMetrics = inspectTextMetrics(mime.plainText);
  var htmlRawMetrics = inspectTextMetrics(mime.htmlText);
  var htmlNormMetrics = inspectTextMetrics(normalizedHtml);
  var prodMetrics = inspectTextMetrics(productionBody);

  // 4. Run parseBRIEmail() separately on all three text representations (in-memory only)
  var parserOnPlain = runBriParserSafe(mime.plainText, headers.subject, headers.from);
  var parserOnNormalizedHtml = runBriParserSafe(normalizedHtml, headers.subject, headers.from);
  var parserOnProductionBody = runBriParserSafe(productionBody, headers.subject, headers.from);
  var routerOnProductionBody = productionBody
    ? (function() {
        var r = BankParsers.parseBankEmail(headers.from, headers.subject, productionBody);
        return {
          bank: r.bank || null,
          classification: r.classification || null,
          status: r.status || null,
          reason: r.reason ? maskSensitiveText(r.reason, 200) : null,
          amount: r.amount !== undefined ? r.amount : 0
        };
      })()
    : null;

  // 5. Determine exact failure cause and smallest fix recommendation
  var selectedRep = hasPlainText ? 'plainText' : 'normalizedHtml';
  var repWithNominal = [];
  if (plainMetrics.has9500Literal || parserOnPlain.amount > 0) repWithNominal.push('plainText');
  if (htmlRawMetrics.has9500Literal) repWithNominal.push('htmlTextRaw');
  if (htmlNormMetrics.has9500Literal || parserOnNormalizedHtml.amount > 0) repWithNominal.push('normalizedHtml');

  var diagnosis = 'UNDETERMINED';
  var smallestFix = 'Periksa detail metrik dan konteks label pada output JSON.';
  if (hasPlainText && parserOnPlain.amount <= 0 && parserOnNormalizedHtml.amount > 0) {
    diagnosis = 'PLAIN_TEXT_STUB_SHADOWS_HTML';
    smallestFix = 'plainText tidak kosong tetapi tidak berisi nominal lengkap, sedangkan normalizedHtml berhasil diparse. Prioritaskan atau fallback ke normalizedHtml bila plainText gagal mengekstrak nominal atau merupakan ringkasan tidak lengkap.';
  } else if (!hasPlainText && parserOnNormalizedHtml.amount <= 0) {
    diagnosis = 'NORMALIZED_HTML_STILL_UNPARSED';
    smallestFix = 'Periksa htmlNormMetrics.nominalContextSanitized dan totalTransaksiContextSanitized untuk menyesuaikan pemisahan tag HTML atau regex parseBRIEmail().';
  } else if (parserOnProductionBody.amount > 0 && routerOnProductionBody && routerOnProductionBody.amount <= 0) {
    diagnosis = 'ROUTER_MISMATCH';
    smallestFix = 'Periksa routing di BankParsers.parseBankEmail() agar mengarah ke parseBRIEmail().';
  } else if (parserOnProductionBody.amount > 0) {
    diagnosis = 'PRODUCTION_BODY_PARSED_SUCCESSFULLY';
    smallestFix = 'Parser lokal/remote saat ini berhasil mengekstrak nominal; pastikan versi terbaru telah di-push ke deployment aktif.';
  }

  var report = {
    diagnosticVersion: 'SPRINT_2_1_3_15_READ_ONLY',
    targetMessageId: targetMsgId,
    subjectSanitized: maskSensitiveText(headers.subject || '', 120),
    mimeStructure: summarizeMimeTree(payload, 0),
    mimeExtraction: {
      decodingError: mime.decodingError || null,
      hasAttachments: !!mime.hasAttachments,
      plainText: plainMetrics,
      htmlTextRaw: htmlRawMetrics,
      htmlNormalized: htmlNormMetrics,
      productionSelectedBody: {
        selectedSource: selectedRep,
        metrics: prodMetrics
      }
    },
    parserComparisonInMemoryOnly: {
      onPlainText: parserOnPlain,
      onNormalizedHtml: parserOnNormalizedHtml,
      onProductionBody: parserOnProductionBody,
      routerOnProductionBody: routerOnProductionBody
    },
    conclusion: {
      representationsContainingNominal: repWithNominal,
      productionSelectedRepresentation: selectedRep,
      diagnosis: diagnosis,
      recommendedSmallestFix: smallestFix
    }
  };

  Logger.log('[LIVE_MIME_DIAGNOSTIC] ' + JSON.stringify(report, null, 2));
  return report;
}

/**
 * Diagnostic Helper (Sprint 2.1.3.16): STRICT READ-ONLY Quoted-Printable & Base64URL Trace
 *
 * Melacak langkah demi langkah decoding payload.body.data untuk pesan MIME root
 * (atau part text/html) yang menggunakan Content-Transfer-Encoding: quoted-printable:
 * 1. Tipe & panjang raw payload.body.data (cek string Base64URL vs array byte vs unpadded mod 4).
 * 2. Hasil GmailService.decodeBase64Url() saat ini vs dekode Base64URL dengan padding / byte array.
 * 3. Indikator quoted-printable (=3D, =20, =C2, =A0, =\r\n) pada teks hasil Base64URL decode.
 * 4. Hasil GmailService.decodeQuotedPrintable() vs dekode QP signed-byte UTF-8 yang aman di Apps Script.
 * 5. Perbandingan panjang dengan mime.htmlText aktual dari GmailService.extractMimeContent().
 * 6. Normalisasi HTML dan eksekusi BankParsers.parseBRIEmail() di memori (0 write ke Spreadsheet/Logs).
 *
 * @param {string} [messageId] Target Gmail Message ID (default: '1939b7861184163e')
 * @return {Object} Trace terstruktur, metrik panjang, dan titik kegagalan pertama
 */
function traceQuotedPrintableDecoding(messageId) {
  var targetMsgId = (typeof messageId === 'string' && messageId.trim()) ? messageId.trim() : '1939b7861184163e';

  function findHeader(headers, name) {
    if (!headers || !Array.isArray(headers)) return null;
    var target = String(name || '').toLowerCase();
    for (var i = 0; i < headers.length; i++) {
      if (headers[i] && String(headers[i].name || '').toLowerCase() === target) {
        return String(headers[i].value || '').trim();
      }
    }
    return null;
  }

  function findHtmlPart(part) {
    if (!part) return null;
    var mt = String(part.mimeType || '').toLowerCase();
    if (mt === 'text/html' && part.body && part.body.data !== undefined && part.body.data !== null) {
      return part;
    }
    if (part.parts && Array.isArray(part.parts)) {
      for (var i = 0; i < part.parts.length; i++) {
        var found = findHtmlPart(part.parts[i]);
        if (found) return found;
      }
    }
    return null;
  }

  function redactSnippet(raw) {
    if (!raw) return '';
    var s = String(raw);
    s = s.replace(/(Halo|Yth\.?|Kepada)\s+[^,\r\n]{1,60}/gi, '$1 [NAME_REDACTED]');
    s = s.replace(/((?:Rekening\s*Sumber\s*Dana|Sumber\s*Dana|No\.?\s*Rekening|Nomor\s*Rekening|Nomor\s*Referensi|No\.?\s*Ref(?:erensi)?|ID\s*Transaksi|NMID|PAN|Nama\s*Merchant|Merchant|Nama(?:\s*Pemilik)?)\s*[:]?\s*)([^\r\n]{1,80})/gi, '$1[REDACTED]');
    return maskSensitiveText(s, 300);
  }

  function keywordWindow(text, re) {
    if (!text) return null;
    var s = String(text);
    var m = s.match(re);
    if (!m || m.index === undefined) return null;
    var start = Math.max(0, m.index - 20);
    var end = Math.min(s.length, m.index + m[0].length + 60);
    return redactSnippet(s.slice(start, end))
      .replace(/\r/g, '\\r')
      .replace(/\n/g, '\\n')
      .replace(/\t/g, '\\t');
  }

  function countMatches(text, re) {
    if (!text) return 0;
    var m = String(text).match(re);
    return m ? m.length : 0;
  }

  // Pure signed-byte UTF-8 Quoted-Printable reference decoder (safe for Apps Script Utilities.newBlob)
  function referenceDecodeQpUtf8(inputStr) {
    if (!inputStr) return '';
    var unsoft = String(inputStr).replace(/=(?:\r\n|\n|\r)/g, '');
    var signedBytes = [];
    function pushUnsigned(b) {
      signedBytes.push(b > 127 ? b - 256 : b);
    }
    var i = 0;
    while (i < unsoft.length) {
      if (unsoft[i] === '=' && i + 2 < unsoft.length && /^[0-9A-Fa-f]{2}$/.test(unsoft.slice(i + 1, i + 3))) {
        pushUnsigned(parseInt(unsoft.slice(i + 1, i + 3), 16));
        i += 3;
      } else {
        var code = unsoft.charCodeAt(i);
        if (code < 0x80) {
          pushUnsigned(code);
        } else if (code < 0x800) {
          pushUnsigned(0xc0 | (code >> 6));
          pushUnsigned(0x80 | (code & 0x3f));
        } else if (code < 0xd800 || code >= 0xe000) {
          pushUnsigned(0xe0 | (code >> 12));
          pushUnsigned(0x80 | ((code >> 6) & 0x3f));
          pushUnsigned(0x80 | (code & 0x3f));
        } else {
          i++;
          var nextCode = unsoft.charCodeAt(i);
          var cp = 0x10000 + (((code & 0x3ff) << 10) | (nextCode & 0x3ff));
          pushUnsigned(0xf0 | (cp >> 18));
          pushUnsigned(0x80 | ((cp >> 12) & 0x3f));
          pushUnsigned(0x80 | ((cp >> 6) & 0x3f));
          pushUnsigned(0x80 | (cp & 0x3f));
        }
        i++;
      }
    }
    if (typeof Utilities !== 'undefined' && typeof Utilities.newBlob === 'function') {
      return Utilities.newBlob(signedBytes).getDataAsString('UTF-8');
    }
    var unsignedBytes = signedBytes.map(function(v) { return v < 0 ? v + 256 : v; });
    return Buffer.from(unsignedBytes).toString('utf8');
  }

  function referenceDecodeBase64Payload(rawVal) {
    if (Array.isArray(rawVal)) {
      if (typeof Utilities !== 'undefined' && typeof Utilities.newBlob === 'function') {
        var signed = rawVal.map(function(v) { return v > 127 ? v - 256 : v; });
        return { method: 'BYTE_ARRAY_NEWBLOB', text: Utilities.newBlob(signed).getDataAsString('UTF-8') };
      }
      return { method: 'BYTE_ARRAY_BUFFER', text: Buffer.from(rawVal).toString('utf8') };
    }
    var clean = String(rawVal).replace(/[\s\u200B-\u200D\uFEFF]+/g, '');
    var webSafe = clean.replace(/\+/g, '-').replace(/\//g, '_');
    while (webSafe.length % 4) {
      webSafe += '=';
    }
    if (typeof Utilities !== 'undefined' && typeof Utilities.base64DecodeWebSafe === 'function') {
      var decodedBytes = Utilities.base64DecodeWebSafe(webSafe);
      return { method: 'PADDED_WEBSAFE', text: Utilities.newBlob(decodedBytes).getDataAsString('UTF-8') };
    }
    return { method: 'PADDED_NODE_BUFFER', text: Buffer.from(webSafe, 'base64url').toString('utf8') };
  }

  // 1. Fetch message strictly read-only
  var fullMsg = Gmail.Users.Messages.get('me', targetMsgId, { format: 'full' });
  if (!fullMsg || !fullMsg.payload) {
    throw new Error('Pesan tidak ditemukan di Gmail API: ' + targetMsgId);
  }

  var payload = fullMsg.payload;
  var headers = GmailService.extractHeaders(payload);
  var targetPart = findHtmlPart(payload) || payload;
  var rawBodyData = targetPart.body ? targetPart.body.data : null;
  var rawAsString = rawBodyData !== null && rawBodyData !== undefined ? String(rawBodyData) : '';
  var cteHeader = findHeader(targetPart.headers, 'Content-Transfer-Encoding');
  var ctHeader = findHeader(targetPart.headers, 'Content-Type');

  // 2. Inspect raw payload.body.data structure
  var cleanedForB64Check = rawAsString.replace(/[\s\u200B-\u200D\uFEFF]+/g, '');
  var nonB64Match = cleanedForB64Check.match(/[^A-Za-z0-9\-_=+/]/);
  var rawInspect = {
    partMimeType: targetPart.mimeType || null,
    contentTransferEncoding: cteHeader,
    contentTypeHeader: ctHeader,
    jsTypeofBodyData: typeof rawBodyData,
    isArrayBodyData: Array.isArray(rawBodyData),
    rawLength: rawAsString.length,
    rawLengthMod4: rawAsString.length % 4,
    trailingEqualsCount: (cleanedForB64Check.match(/=+$/) || [''])[0].length,
    hasWhitespaceInRaw: /\s/.test(rawAsString),
    firstNonBase64CharCode: nonB64Match ? nonB64Match[0].charCodeAt(0) : null,
    firstNonBase64CharIndex: nonB64Match ? nonB64Match.index : -1
  };

  // 3. Stage A: Current GmailService.decodeBase64Url(rawAsString)
  var currentB64Result = { success: false, error: null, decodedLength: 0 };
  var currentB64Text = '';
  try {
    currentB64Text = GmailService.decodeBase64Url(rawAsString);
    currentB64Result.success = true;
    currentB64Result.decodedLength = currentB64Text.length;
  } catch (b64Err) {
    currentB64Result.error = b64Err.message || String(b64Err);
  }

  // Reference Base64URL decode (handling padding '=' or byte array)
  var refB64Result = { success: false, method: null, error: null, decodedLength: 0 };
  var refB64Text = '';
  try {
    var decObj = referenceDecodeBase64Payload(rawBodyData);
    refB64Text = decObj.text;
    refB64Result.success = true;
    refB64Result.method = decObj.method;
    refB64Result.decodedLength = refB64Text.length;
  } catch (refB64Err) {
    refB64Result.error = refB64Err.message || String(refB64Err);
  }

  var base64TextToInspect = currentB64Result.success ? currentB64Text : refB64Text;

  // 4. Quoted-Printable indicators inside Base64URL-decoded text
  var qpIndicatorsAfterB64 = {
    countEq3D: countMatches(base64TextToInspect, /=3D/gi),
    countEq20: countMatches(base64TextToInspect, /=20/g),
    countEqC2: countMatches(base64TextToInspect, /=C2/gi),
    countEqA0: countMatches(base64TextToInspect, /=A0/gi),
    countSoftBreakCRLF: countMatches(base64TextToInspect, /=\r\n/g),
    countSoftBreakLF: countMatches(base64TextToInspect, /=\n/g),
    countTotalHexOctets: countMatches(base64TextToInspect, /=[0-9A-Fa-f]{2}/g),
    hasHtmlTagInB64Decoded: /<[a-zA-Z!/][^>]*>/.test(base64TextToInspect),
    hasNominalInB64Decoded: /\bnominal\b/i.test(base64TextToInspect),
    hasTotalTransaksiInB64Decoded: /total\s*transaksi/i.test(base64TextToInspect),
    has9500InB64Decoded: /9\.500/.test(base64TextToInspect)
  };

  // 5. Stage B: Current GmailService.decodeQuotedPrintable vs reference signed-byte QP
  var currentQpResult = { success: false, error: null, decodedLength: 0, remainingHexOctets: 0, hasReplacementChar: false };
  var currentQpText = '';
  try {
    currentQpText = GmailService.decodeQuotedPrintable(base64TextToInspect);
    currentQpResult.success = true;
    currentQpResult.decodedLength = currentQpText.length;
    currentQpResult.remainingHexOctets = countMatches(currentQpText, /=[0-9A-Fa-f]{2}/g);
    currentQpResult.hasReplacementChar = currentQpText.indexOf('\uFFFD') !== -1;
  } catch (qpErr) {
    currentQpResult.error = qpErr.message || String(qpErr);
  }

  var refQpResult = { success: false, error: null, decodedLength: 0, remainingHexOctets: 0, hasReplacementChar: false };
  var refQpText = '';
  try {
    refQpText = referenceDecodeQpUtf8(base64TextToInspect);
    refQpResult.success = true;
    refQpResult.decodedLength = refQpText.length;
    refQpResult.remainingHexOctets = countMatches(refQpText, /=[0-9A-Fa-f]{2}/g);
    refQpResult.hasReplacementChar = refQpText.indexOf('\uFFFD') !== -1;
  } catch (refQpErr) {
    refQpResult.error = refQpErr.message || String(refQpErr);
  }

  // 6. Stage C: Actual extractMimeContent() output comparison
  var actualMime = GmailService.extractMimeContent(payload);
  var bestDecodedHtml = (currentQpResult.success && currentQpText.length > 0 && currentQpText.length !== rawAsString.length)
    ? currentQpText
    : (refQpResult.success ? refQpText : actualMime.htmlText);

  // 7. Stage D & E: HTML normalization + in-memory BRI parser on properly decoded HTML
  var normalizedDecodedHtml = GmailService.normalizeHtmlToText(bestDecodedHtml);
  var parsedInMemory = normalizedDecodedHtml
    ? BankParsers.parseBRIEmail(normalizedDecodedHtml, headers.subject, headers.from)
    : null;

  // Determine first failing stage programmatically
  var firstFailingStage = 'NONE';
  var rootCauseSummary = '';
  if (!currentB64Result.success && refB64Result.success) {
    firstFailingStage = 'BASE64URL_DECODING';
    rootCauseSummary = 'decodeBase64Url() gagal (' + currentB64Result.error + '), lalu catch(e) di decodePartContent() mengembalikan rawData apa adanya sehingga panjang mime.htmlText tetap ' + actualMime.htmlText.length + '.';
  } else if (actualMime.htmlText.length === rawAsString.length && refB64Result.success && refB64Text.length !== rawAsString.length) {
    firstFailingStage = 'BASE64URL_DECODING';
    rootCauseSummary = 'decodePartContent() melewati Base64URL decode (isStructurallyBase64=false atau catch), meninggalkan rawData sepanjang ' + rawAsString.length + '.';
  } else if (!currentQpResult.success && refQpResult.success) {
    firstFailingStage = 'QUOTED_PRINTABLE_DECODING';
    rootCauseSummary = 'decodeQuotedPrintable() gagal (' + currentQpResult.error + '), kemungkinan karena byte UTF-8 unsigned (>127) dikirim ke Utilities.newBlob().';
  } else if (currentQpResult.hasReplacementChar || (currentQpResult.success && currentQpResult.remainingHexOctets > 0)) {
    firstFailingStage = 'CHARSET_UTF8_OR_QP_DECODING';
    rootCauseSummary = 'Hasil QP masih menyisakan =XX (' + currentQpResult.remainingHexOctets + ') atau karakter U+FFFD.';
  } else if (bestDecodedHtml.indexOf('9.500') !== -1 && normalizedDecodedHtml.indexOf('9.500') === -1) {
    firstFailingStage = 'HTML_NORMALIZATION';
    rootCauseSummary = 'Nominal ada di HTML terdekode tetapi hilang setelah normalizeHtmlToText().';
  } else if (parsedInMemory && parsedInMemory.amount <= 0) {
    firstFailingStage = 'PARSER';
    rootCauseSummary = 'Dekode dan normalisasi HTML berhasil menemukan kata kunci, tetapi parseBRIEmail() belum mengekstrak nominal.';
  } else if (parsedInMemory && parsedInMemory.amount > 0) {
    firstFailingStage = 'NONE_ON_REFERENCE_PATH';
    rootCauseSummary = 'Pipeline referensi berhasil mendekode, menormalisasi, dan mengekstrak nominal ' + parsedInMemory.amount + '.';
  }

  var trace = {
    diagnosticVersion: 'SPRINT_2_1_3_16_READ_ONLY',
    targetMessageId: targetMsgId,
    subjectSanitized: maskSensitiveText(headers.subject || '', 120),
    rawPayloadInspection: rawInspect,
    lengthComparison: {
      rawBodyDataLength: rawAsString.length,
      currentDecodeBase64UrlLength: currentB64Result.success ? currentB64Result.decodedLength : null,
      referenceBase64DecodedLength: refB64Result.success ? refB64Result.decodedLength : null,
      currentDecodeQpLength: currentQpResult.success ? currentQpResult.decodedLength : null,
      referenceQpDecodedLength: refQpResult.success ? refQpResult.decodedLength : null,
      actualExtractMimeHtmlLength: actualMime.htmlText.length,
      normalizedBestHtmlLength: normalizedDecodedHtml.length
    },
    stageChecks: {
      currentDecodeBase64Url: currentB64Result,
      referenceDecodeBase64Url: refB64Result,
      qpIndicatorsInB64Decoded: qpIndicatorsAfterB64,
      currentDecodeQuotedPrintable: currentQpResult,
      referenceDecodeQuotedPrintable: refQpResult,
      actualMimeDecodingError: actualMime.decodingError || null
    },
    keywordCheckAfterProperDecode: {
      inBestDecodedHtml: {
        hasNominal: /\bnominal\b/i.test(bestDecodedHtml),
        hasTotalTransaksi: /total\s*transaksi/i.test(bestDecodedHtml),
        has9500: /9\.500/.test(bestDecodedHtml),
        nominalWindow: keywordWindow(bestDecodedHtml, /nominal/i),
        totalTransaksiWindow: keywordWindow(bestDecodedHtml, /total\s*transaksi/i)
      },
      inNormalizedHtml: {
        hasNominal: /\bnominal\b/i.test(normalizedDecodedHtml),
        hasTotalTransaksi: /total\s*transaksi/i.test(normalizedDecodedHtml),
        has9500: /9\.500/.test(normalizedDecodedHtml),
        nominalWindow: keywordWindow(normalizedDecodedHtml, /nominal/i),
        totalTransaksiWindow: keywordWindow(normalizedDecodedHtml, /total\s*transaksi/i)
      }
    },
    inMemoryParserOnProperDecode: parsedInMemory ? {
      bank: parsedInMemory.bank || null,
      classification: parsedInMemory.classification || null,
      status: parsedInMemory.status || null,
      reason: parsedInMemory.reason ? maskSensitiveText(parsedInMemory.reason, 200) : null,
      amount: parsedInMemory.amount !== undefined ? parsedInMemory.amount : 0,
      transaction_type: parsedInMemory.transaction_type || null,
      transaction_category: parsedInMemory.transaction_category || null
    } : null,
    conclusion: {
      firstFailingStage: firstFailingStage,
      rootCauseSummary: rootCauseSummary
    }
  };

  Logger.log('[QP_DECODING_TRACE] ' + JSON.stringify(trace, null, 2));
  return trace;
}

/**
 * Simulator Read-Only (Sprint 2.1.3.25): Live Review Queue Batch Parser Simulation
 *
 * Menguji ulang antrean unresolved review (maksimal 20 pesan per eksekusi) menggunakan
 * GmailService.extractMimeContent(), normalisasi HTML produksi, dan BankParsers.parseBankEmail()
 * secara in-memory TANPA menulis apa pun ke Transactions, Processing Logs, Script Properties,
 * Gmail, atau memicu notifikasi.
 *
 * @param {number} [offset] Indeks awal batch di antrean (default: 0)
 * @param {number} [batchSize] Ukuran batch, dibatasi maksimal 20 (default: 20)
 * @return {Object} Ringkasan simulasi tersanitasi untuk Logger
 */
function simulateReviewQueueBatchReadOnly(offset, batchSize) {
  var startIdx = (typeof offset === 'number' && !isNaN(offset) && offset >= 0) ? Math.floor(offset) : 0;
  var rawLimit = (typeof batchSize === 'number' && !isNaN(batchSize) && batchSize > 0) ? Math.floor(batchSize) : 20;
  var safeLimit = Math.min(20, rawLimit);

  var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV;
  var fullQueue = SpreadsheetService.getUnresolvedReviewQueue({ limit: 1000 }, env) || [];
  var totalUnresolved = fullQueue.length;
  var slice = fullQueue.slice(startIdx, startIdx + safeLimit);

  var categoryCounts = {
    TRANSACTION_SUCCESS: 0,
    NON_TRANSACTION: 0,
    NEEDS_REVIEW: 0,
    FETCH_ERROR_DECODING_ERROR: 0
  };
  var byBankAndSubject = {};
  var predictedTransactionSuccessIds = [];
  var predictedNonTransactionIds = [];
  var stillNeedsReviewIds = [];
  var errorIds = [];
  var technicalErrors = [];
  var details = {
    TRANSACTION_SUCCESS: [],
    NON_TRANSACTION: [],
    NEEDS_REVIEW: [],
    FETCH_ERROR_DECODING_ERROR: []
  };

  function recordGroupCount(category, bank, subjectSanitized, reasonSanitized) {
    var key = [category, bank || 'UNKNOWN', subjectSanitized || '(Empty)', reasonSanitized || '-'].join(' | ');
    if (!byBankAndSubject[key]) {
      byBankAndSubject[key] = {
        category: category,
        bank: bank || 'UNKNOWN',
        subject_sanitized: subjectSanitized || '(Empty)',
        reason: reasonSanitized || '-',
        count: 0
      };
    }
    byBankAndSubject[key].count++;
  }

  for (var i = 0; i < slice.length; i++) {
    var item = slice[i] || {};
    var msgId = String(item.source_message_id || '').trim();
    var fallbackBank = item.bank_detected || 'UNKNOWN';
    var fallbackSubj = maskSensitiveText(item.subject_sanitized || '', 100);

    if (!msgId) {
      categoryCounts.FETCH_ERROR_DECODING_ERROR++;
      errorIds.push('(EMPTY_ID)');
      recordGroupCount('FETCH_ERROR_DECODING_ERROR', fallbackBank, fallbackSubj, 'MISSING_MESSAGE_ID');
      technicalErrors.push({ source_message_id: '(EMPTY_ID)', error: 'MISSING_MESSAGE_ID' });
      continue;
    }

    try {
      // 1. Read-only fetch from Gmail API (format: 'full')
      var fullMsg = Gmail.Users.Messages.get('me', msgId, { format: 'full' });
      if (!fullMsg || !fullMsg.payload) {
        categoryCounts.FETCH_ERROR_DECODING_ERROR++;
        errorIds.push(msgId);
        recordGroupCount('FETCH_ERROR_DECODING_ERROR', fallbackBank, fallbackSubj, 'EMPTY_GMAIL_PAYLOAD');
        details.FETCH_ERROR_DECODING_ERROR.push({ source_message_id: msgId, bank: fallbackBank, subject_sanitized: fallbackSubj, error: 'EMPTY_GMAIL_PAYLOAD' });
        technicalErrors.push({ source_message_id: msgId, error: 'EMPTY_GMAIL_PAYLOAD' });
        continue;
      }

      var payload = fullMsg.payload;
      var headers = GmailService.extractHeaders(payload);
      var safeSubj = maskSensitiveText(headers.subject || item.subject_sanitized || '', 100);

      // 2. Exact MIME extraction used by processSingleApiMessage()
      var mime = GmailService.extractMimeContent(payload);
      if (mime.decodingError) {
        var safeDecErr = maskSensitiveText(mime.decodingError, 160);
        categoryCounts.FETCH_ERROR_DECODING_ERROR++;
        errorIds.push(msgId);
        recordGroupCount('FETCH_ERROR_DECODING_ERROR', fallbackBank, safeSubj, safeDecErr);
        details.FETCH_ERROR_DECODING_ERROR.push({ source_message_id: msgId, bank: fallbackBank, subject_sanitized: safeSubj, error: safeDecErr });
        technicalErrors.push({ source_message_id: msgId, error: safeDecErr });
        continue;
      }

      // 3. Exact production body selection (plainText priority; normalized HTML fallback)
      var body = (mime.plainText && mime.plainText.trim().length > 0)
        ? mime.plainText
        : GmailService.normalizeHtmlToText(mime.htmlText);

      if (!body || body.trim().length === 0) {
        var emptyReason = mime.hasAttachments ? 'EMPTY_BODY_ATTACHMENT_ONLY' : 'EMPTY_BODY_NO_CONTENT';
        categoryCounts.NEEDS_REVIEW++;
        stillNeedsReviewIds.push(msgId);
        recordGroupCount('NEEDS_REVIEW', fallbackBank, safeSubj, emptyReason);
        details.NEEDS_REVIEW.push({ source_message_id: msgId, bank: fallbackBank, subject_sanitized: safeSubj, reason: emptyReason });
        continue;
      }

      // 4. In-memory parser evaluation (NO TransactionService / SpreadsheetService writes)
      var parsed = BankParsers.parseBankEmail(headers.from || '', headers.subject || '', body);
      var detectedBank = (parsed && parsed.bank) || fallbackBank || 'UNKNOWN';
      var safeReason = maskSensitiveText((parsed && parsed.reason) || '', 160);

      if (parsed && parsed.classification === CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS &&
          parsed.status !== CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW) {
        categoryCounts.TRANSACTION_SUCCESS++;
        predictedTransactionSuccessIds.push(msgId);
        recordGroupCount('TRANSACTION_SUCCESS', detectedBank, safeSubj, parsed.transaction_type + '/' + parsed.transaction_category);
        details.TRANSACTION_SUCCESS.push({
          source_message_id: msgId,
          bank: detectedBank,
          subject_sanitized: safeSubj,
          transaction_type: parsed.transaction_type || null,
          transaction_category: parsed.transaction_category || null,
          amount: parsed.amount !== undefined ? parsed.amount : 0
        });
      } else if (parsed && parsed.classification === CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION) {
        categoryCounts.NON_TRANSACTION++;
        predictedNonTransactionIds.push(msgId);
        recordGroupCount('NON_TRANSACTION', detectedBank, safeSubj, safeReason || 'NON_TRANSACTION');
        details.NON_TRANSACTION.push({
          source_message_id: msgId,
          bank: detectedBank,
          subject_sanitized: safeSubj,
          reason: safeReason || 'NON_TRANSACTION'
        });
      } else {
        var reviewReason = safeReason || ((parsed && parsed.classification) || 'UNRECOGNIZED_FORMAT');
        categoryCounts.NEEDS_REVIEW++;
        stillNeedsReviewIds.push(msgId);
        recordGroupCount('NEEDS_REVIEW', detectedBank, safeSubj, reviewReason);
        details.NEEDS_REVIEW.push({
          source_message_id: msgId,
          bank: detectedBank,
          subject_sanitized: safeSubj,
          classification: (parsed && parsed.classification) || 'UNRECOGNIZED_FORMAT',
          reason: reviewReason
        });
      }
    } catch (msgErr) {
      var safeMsgErr = maskSensitiveText(msgErr.message || String(msgErr), 160);
      categoryCounts.FETCH_ERROR_DECODING_ERROR++;
      errorIds.push(msgId);
      recordGroupCount('FETCH_ERROR_DECODING_ERROR', fallbackBank, fallbackSubj, safeMsgErr);
      details.FETCH_ERROR_DECODING_ERROR.push({ source_message_id: msgId, bank: fallbackBank, subject_sanitized: fallbackSubj, error: safeMsgErr });
      technicalErrors.push({ source_message_id: msgId, error: safeMsgErr });
    }
  }

  var groupedList = [];
  for (var k in byBankAndSubject) {
    if (Object.prototype.hasOwnProperty.call(byBankAndSubject, k)) {
      groupedList.push(byBankAndSubject[k]);
    }
  }

  var nextOffset = (startIdx + slice.length < totalUnresolved) ? (startIdx + slice.length) : null;
  var summary = {
    simulatorVersion: 'SPRINT_2_1_3_25_READ_ONLY',
    environment: env,
    totalUnresolvedInQueue: totalUnresolved,
    batchOffset: startIdx,
    batchLimit: safeLimit,
    totalTestedInBatch: slice.length,
    nextOffset: nextOffset,
    categoryCounts: categoryCounts,
    groupedByBankAndSubject: groupedList,
    predictedTransactionSuccessIds: predictedTransactionSuccessIds,
    predictedNonTransactionIds: predictedNonTransactionIds,
    stillNeedsReviewIds: stillNeedsReviewIds,
    errorIds: errorIds,
    technicalErrors: technicalErrors,
    details: details
  };

  Logger.log('[REVIEW_QUEUE_SIMULATION] ' + JSON.stringify(summary, null, 2));
  return summary;
}

function simulateReviewQueueBatch_000() { return simulateReviewQueueBatchReadOnly(0, 20); }
function simulateReviewQueueBatch_020() { return simulateReviewQueueBatchReadOnly(20, 20); }
function simulateReviewQueueBatch_040() { return simulateReviewQueueBatchReadOnly(40, 20); }
function simulateReviewQueueBatch_060() { return simulateReviewQueueBatchReadOnly(60, 20); }
function simulateReviewQueueBatch_080() { return simulateReviewQueueBatchReadOnly(80, 20); }
function simulateReviewQueueBatch_100() { return simulateReviewQueueBatchReadOnly(100, 20); }
function simulateReviewQueueBatch_120() { return simulateReviewQueueBatchReadOnly(120, 20); }





