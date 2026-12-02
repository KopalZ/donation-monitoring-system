/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * SpreadsheetService.gs - Multi-Tab Database Layer, Processing Logs & Isolation
 * ============================================================================
 */

var SpreadsheetService = (function() {

  var TRANSACTION_COLUMNS = [
    'transaction_id',
    'bank',
    'transaction_date',
    'received_at',
    'transaction_type',
    'amount',
    'description',
    'account_alias',
    'source',
    'verification_status',
    'processing_status',
    'source_message_id',
    // Milestone 3.5.4: appended at index 12 so existing column indexes (messageExists
    // reads column 12) stay stable.
    'transaction_category',
    // Sprint 3.3.3.1: appended at index 13 (14th column) to link a bank mutation 1-to-1
    // with Payments.id without shifting any existing 13 columns.
    'matched_payment_id'
  ];

  var BANK_CONFIG_COLUMNS = [
    'bank_name',
    'sender_email',
    'enabled',
    'parser_version',
    'parser_readiness',
    'real_fixture_count',
    'last_verified_at'
  ];

  var DAILY_SUMMARY_COLUMNS = [
    'date',
    'transaction_count',
    'total_incoming',
    'total_outgoing',
    'net_amount'
  ];

  var PROCESSING_LOGS_COLUMNS = [
    'log_id',
    'timestamp',
    'environment',
    'source_message_id',
    'bank_detected',
    'subject_sanitized',
    'email_classification',
    'decision_action',
    'reason',
    'execution_time_ms'
  ];

  // 5 New Tabs for Phase 2:
  var SCHOLARSHIP_PROGRAM_COLUMNS = [
    'id',
    'code',
    'title',
    'slug',
    'description',
    'category',
    'target_amount',
    'collected_amount',
    'start_date',
    'end_date',
    'is_active',
    'created_at',
    'updated_at'
  ];

  var DONOR_COLUMNS = [
    'id',
    'user_id',
    'full_name',
    'email',
    'phone',
    'is_alumni',
    'alumni_faculty',
    'alumni_graduation_year',
    'student_id_number',
    'is_anonymous',
    'claim_status',
    'created_at',
    'updated_at'
  ];

  var DONATION_COLUMNS = [
    'id',
    'donation_number',
    'idempotency_key',
    'donor_id',
    'program_id',
    'target_amount',
    'unique_code',
    'total_amount',
    'actual_received_amount',
    'refunded_amount',
    'paid_at',
    'refunded_at',
    'message_doa',
    'is_message_public',
    'message_moderation_status',
    'is_anonymous',
    'status',
    'created_at',
    'updated_at'
  ];

  var PAYMENT_COLUMNS = [
    'id',
    'donation_id',
    'payment_number',
    'idempotency_key',
    'method_type',
    'channel_code',
    'amount',
    'paid_amount',
    'refunded_amount',
    'status',
    'external_reference_id',
    'payment_instruction_url',
    'reconciliation_decision',
    'match_confidence_score',
    'expires_at',
    'grace_period_expires_at',
    'paid_at',
    'refunded_at',
    'created_at',
    'updated_at'
  ];

  var AUDIT_LOG_COLUMNS = [
    'log_id',
    'actor_user_id',
    'timestamp',
    'action',
    'entity_type',
    'entity_id',
    'reason',
    'before_state',
    'after_state',
    'status'
  ];

  var USER_COLUMNS = [
    'user_id',
    'google_sub',
    'email',
    'display_name',
    'photo_url',
    'account_status',
    'token_version',
    'created_at',
    'updated_at',
    'last_login_at'
  ];

  var USER_ROLE_COLUMNS = [
    'user_role_id',
    'user_id',
    'role',
    'assigned_by',
    'assigned_at',
    'status',
    'created_at',
    'updated_at'
  ];

  /**
   * Initializes or repairs all four required spreadsheet tabs for the given environment
   */
  function setupDatabase(env) {
    var ss = getTargetSpreadsheet(env);
    
    // 1. Transactions Tab
    var txSheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    if (!txSheet) {
      txSheet = ss.insertSheet(CONFIG.SHEETS.TRANSACTIONS);
    }
    setupSheetHeaders(txSheet, TRANSACTION_COLUMNS, '#00529C');
    txSheet.setFrozenRows(1);
    txSheet.getRange('F2:F').setNumberFormat('"Rp"#,##0');

    // 2. Bank Configuration Tab
    var cfgSheet = ss.getSheetByName(CONFIG.SHEETS.BANK_CONFIG);
    if (!cfgSheet) {
      cfgSheet = ss.insertSheet(CONFIG.SHEETS.BANK_CONFIG);
    }
    setupSheetHeaders(cfgSheet, BANK_CONFIG_COLUMNS, '#1E3A8A');
    cfgSheet.setFrozenRows(1);
    seedBankConfigIfEmpty(cfgSheet);

    // 3. Daily Summary Tab
    var sumSheet = ss.getSheetByName(CONFIG.SHEETS.DAILY_SUMMARY);
    if (!sumSheet) {
      sumSheet = ss.insertSheet(CONFIG.SHEETS.DAILY_SUMMARY);
    }
    setupSheetHeaders(sumSheet, DAILY_SUMMARY_COLUMNS, '#065F46');
    sumSheet.setFrozenRows(1);
    sumSheet.getRange('C2:E').setNumberFormat('"Rp"#,##0');

    // 4. Processing Logs Tab (Audit Trail - Zero PII)
    var logSheet = ss.getSheetByName(CONFIG.SHEETS.PROCESSING_LOGS);
    if (!logSheet) {
      logSheet = ss.insertSheet(CONFIG.SHEETS.PROCESSING_LOGS);
    }
    setupSheetHeaders(logSheet, PROCESSING_LOGS_COLUMNS, '#475569');
    logSheet.setFrozenRows(1);

    Logger.log('Setup Database Google Sheets (' + (env || 'DEFAULT') + ') berhasil diinisialisasi.');
    return { success: true, message: 'Database sheets successfully initialized for ' + (env || 'DEFAULT') };
  }

  /**
   * Initializes or repairs all nine required spreadsheet tabs for Phase 2:
   * 4 Existing Tabs (100% Intact): Transactions, Bank Configuration, Daily Summary, Processing Logs
   * 5 New Tabs: ScholarshipPrograms, Donors, Donations, Payments, AuditLogs
   */
  function setupExtendedDatabase(env) {
    // 1. Pastikan 4 tab eksisting selalu siap dan utuh
    setupDatabase(env);

    var ss = getTargetSpreadsheet(env);

    // 5. ScholarshipPrograms Tab
    var progSheet = ss.getSheetByName(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS);
    if (!progSheet) {
      progSheet = ss.insertSheet(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS);
    }
    setupSheetHeaders(progSheet, SCHOLARSHIP_PROGRAM_COLUMNS, '#1E40AF');
    progSheet.setFrozenRows(1);
    progSheet.getRange('G2:H').setNumberFormat('"Rp"#,##0');
    seedScholarshipProgramsIfEmpty(progSheet);

    // 6. Donors Tab
    var donorSheet = ss.getSheetByName(CONFIG.SHEETS.DONORS);
    if (!donorSheet) {
      donorSheet = ss.insertSheet(CONFIG.SHEETS.DONORS);
    }
    setupSheetHeaders(donorSheet, DONOR_COLUMNS, '#047857');
    donorSheet.setFrozenRows(1);

    // 7. Donations Tab
    var donationSheet = ss.getSheetByName(CONFIG.SHEETS.DONATIONS);
    if (!donationSheet) {
      donationSheet = ss.insertSheet(CONFIG.SHEETS.DONATIONS);
    }
    setupSheetHeaders(donationSheet, DONATION_COLUMNS, '#B45309');
    donationSheet.setFrozenRows(1);
    donationSheet.getRange('F2:J').setNumberFormat('"Rp"#,##0');

    // 8. Payments Tab
    var paySheet = ss.getSheetByName(CONFIG.SHEETS.PAYMENTS);
    if (!paySheet) {
      paySheet = ss.insertSheet(CONFIG.SHEETS.PAYMENTS);
    }
    setupSheetHeaders(paySheet, PAYMENT_COLUMNS, '#6D28D9');
    paySheet.setFrozenRows(1);
    paySheet.getRange('G2:I').setNumberFormat('"Rp"#,##0');

    // 9. AuditLogs Tab (Audit Trail Akuntabilitas Finansial)
    var auditSheet = ss.getSheetByName(CONFIG.SHEETS.AUDIT_LOGS);
    if (!auditSheet) {
      auditSheet = ss.insertSheet(CONFIG.SHEETS.AUDIT_LOGS);
    }
    setupSheetHeaders(auditSheet, AUDIT_LOG_COLUMNS, '#374151');
    auditSheet.setFrozenRows(1);

    // 10. Users Tab (Milestone 3.1)
    var userSheet = ss.getSheetByName(CONFIG.SHEETS.USERS);
    if (!userSheet) {
      userSheet = ss.insertSheet(CONFIG.SHEETS.USERS);
    }
    setupSheetHeaders(userSheet, USER_COLUMNS, '#1E3A8A');
    userSheet.setFrozenRows(1);

    // 11. UserRoles Tab (Milestone 3.1)
    var roleSheet = ss.getSheetByName(CONFIG.SHEETS.USER_ROLES);
    if (!roleSheet) {
      roleSheet = ss.insertSheet(CONFIG.SHEETS.USER_ROLES);
    }
    setupSheetHeaders(roleSheet, USER_ROLE_COLUMNS, '#4338CA');
    roleSheet.setFrozenRows(1);

    Logger.log('Setup Extended Database (11 Tabs) berhasil diinisialisasi untuk ' + (env || 'DEFAULT'));
    return {
      success: true,
      message: 'Extended database (11 tabs) successfully initialized for ' + (env || 'DEFAULT')
    };
  }

  function setupSheetHeaders(sheet, columns, headerColor) {
    var lastCol = columns.length;
    var range = sheet.getRange(1, 1, 1, lastCol);
    var existingValues = sheet.getLastRow() > 0 ? sheet.getRange(1, 1, 1, lastCol).getValues()[0] : [];
    
    var needHeader = false;
    for (var i = 0; i < columns.length; i++) {
      if (existingValues[i] !== columns[i]) {
        needHeader = true;
        break;
      }
    }

    if (needHeader) {
      range.setValues([columns]);
      range.setFontWeight('bold');
      range.setFontColor('#FFFFFF');
      range.setBackground(headerColor);
      range.setHorizontalAlignment('center');
      for (var c = 1; c <= lastCol; c++) {
        sheet.setColumnWidth(c, 160);
      }
      sheet.setColumnWidth(7, 280); // description column wider
    }
  }

  function seedBankConfigIfEmpty(sheet) {
    if (sheet.getLastRow() <= 1) {
      // Status awal BRI & Bank Jago adalah EXPERIMENTAL (real_fixture_count: 0) hingga diuji dengan email asli
      var rows = [
        ['BRI', 'notifikasi@bri.co.id, brimo@bri.co.id', 'TRUE', '1.2.0', CONFIG.PARSER_READINESS.EXPERIMENTAL, 0, ''],
        ['Bank Jago', 'tanya@jago.com, noreply@jago.com', 'TRUE', '1.0.0', CONFIG.PARSER_READINESS.EXPERIMENTAL, 0, ''],
        ['BCA', 'e-rate@bca.co.id, informasi@klikbca.com, halobca@bca.co.id', 'TRUE', '1.0.0', CONFIG.PARSER_READINESS.EXPERIMENTAL, 0, ''],
        ['Mandiri', 'noreply@bankmandiri.co.id, livin@bankmandiri.co.id', 'TRUE', '1.0.0', CONFIG.PARSER_READINESS.EXPERIMENTAL, 0, ''],
        ['BNI', 'bnicall@bni.co.id, notifikasi@bni.co.id', 'TRUE', '1.0.0', CONFIG.PARSER_READINESS.EXPERIMENTAL, 0, ''],
        ['BSI', 'contactus@bankbsi.co.id, notifikasi@bsi.co.id', 'TRUE', '1.0.0', CONFIG.PARSER_READINESS.EXPERIMENTAL, 0, '']
      ];
      sheet.getRange(2, 1, rows.length, BANK_CONFIG_COLUMNS.length).setValues(rows);
    }
  }

  function seedScholarshipProgramsIfEmpty(sheet) {
    if (sheet.getLastRow() <= 1) {
      var nowIso = new Date().toISOString();
      var rows = [
        [
          'PRG-001',
          'BEASISWA-UKT-2026',
          'Bantuan UKT Mahasiswa Dhuafa 2026',
          'bantuan-ukt-mahasiswa-dhuafa-2026',
          'Bantuan pembiayaan Uang Kuliah Tunggal (UKT) untuk mahasiswa aktif UPI yang mengalami kendala ekonomi.',
          'UKT_DHUAFA',
          150000000,
          0,
          '2026-01-01',
          '2026-12-31',
          'TRUE',
          nowIso,
          nowIso
        ],
        [
          'PRG-002',
          'DANA-ABADI-2026',
          'Dana Abadi Pendidikan IKA UPI',
          'dana-abadi-pendidikan-ika-upi',
          'Dana abadi beasiswa berkelanjutan untuk pengembangan prestasi akademik dan kepemimpinan mahasiswa UPI.',
          'DANA_ABADI',
          500000000,
          0,
          '2026-01-01',
          '2030-12-31',
          'TRUE',
          nowIso,
          nowIso
        ],
        [
          'PRG-003',
          'BEASISWA-TA-2026',
          'Beasiswa Riset & Penyelesaian Tugas Akhir',
          'beasiswa-riset-tugas-akhir-2026',
          'Bantuan dana penelitian skripsi dan tugas akhir untuk mahasiswa tingkat akhir berprestasi.',
          'TUGAS_AKHIR',
          75000000,
          0,
          '2026-01-01',
          '2026-12-31',
          'TRUE',
          nowIso,
          nowIso
        ]
      ];
      sheet.getRange(2, 1, rows.length, SCHOLARSHIP_PROGRAM_COLUMNS.length).setValues(rows);
    }
  }

  /**
   * Log email parsing outcome to Processing Logs tab (No PII)
   */
  function logProcessing(entry, env) {
    try {
      var ss = getTargetSpreadsheet(env);
      var sheet = ss.getSheetByName(CONFIG.SHEETS.PROCESSING_LOGS);
      if (!sheet) {
        setupDatabase(env);
        sheet = ss.getSheetByName(CONFIG.SHEETS.PROCESSING_LOGS);
      }

      var logId = 'LOG-' + Date.now() + '-' + Math.floor(100 + Math.random() * 900);
      var row = [
        logId,
        entry.timestamp || new Date().toISOString(),
        entry.environment || env || CONFIG.DEFAULT_ENV,
        entry.source_message_id || '-',
        entry.bank_detected || 'UNKNOWN',
        maskSensitiveText(entry.subject_sanitized || '', 100),
        entry.email_classification || CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        entry.decision_action || CONFIG.LOG_ACTION.FLAGGED_REVIEW,
        maskSensitiveText(entry.reason || '', 200),
        entry.execution_time_ms || 0
      ];

      sheet.appendRow(row);
      return { success: true, log_id: logId };
    } catch (err) {
      Logger.log('Warning: Gagal menulis processing log: ' + err.message);
      return { success: false, error: err.message };
    }
  }

  /**
   * Check if a transaction ID already exists in the Transactions tab
   */
  function transactionExists(transactionId, env) {
    if (!transactionId) return false;
    var sheet = getTargetSpreadsheet(env).getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    if (!sheet || sheet.getLastRow() <= 1) return false;

    var idRange = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
    for (var i = 0; i < idRange.length; i++) {
      if (String(idRange[i][0]).trim() === String(transactionId).trim()) {
        return true;
      }
    }
    return false;
  }

  /**
   * Check if a source_message_id (Gmail message ID) already exists
   */
  function messageExists(sourceMessageId, env) {
    if (!sourceMessageId) return false;
    var sheet = getTargetSpreadsheet(env).getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    if (!sheet || sheet.getLastRow() <= 1) return false;

    var msgRange = sheet.getRange(2, 12, sheet.getLastRow() - 1, 1).getValues();
    for (var i = 0; i < msgRange.length; i++) {
      if (String(msgRange[i][0]).trim() === String(sourceMessageId).trim()) {
        return true;
      }
    }
    return false;
  }

  /**
   * Check if a source_message_id has already been recorded in Processing Logs.
   * Used to prevent re-processing non-transaction/failed/unknown emails without
   * mutating Gmail message state. Retryable errors (ERROR_RETRYABLE) return false
   * so they can be re-attempted on subsequent execution.
   */
  function processingLogExists(sourceMessageId, env) {
    if (!sourceMessageId) return false;
    var sheet = getTargetSpreadsheet(env).getSheetByName(CONFIG.SHEETS.PROCESSING_LOGS);
    if (!sheet || sheet.getLastRow() <= 1) return false;

    var lastRow = sheet.getLastRow();
    // Read columns 4 (source_message_id) through 8 (decision_action)
    var data = sheet.getRange(2, 4, lastRow - 1, 5).getValues();
    for (var i = 0; i < data.length; i++) {
      var rowMsgId = String(data[i][0] || '').trim();
      var action = String(data[i][4] || '').trim();
      if (rowMsgId === String(sourceMessageId).trim()) {
        if (action !== 'ERROR_RETRYABLE' && action !== (CONFIG.LOG_ACTION && CONFIG.LOG_ACTION.ERROR_RETRYABLE)) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Fast in-memory deduplication Set covering all persistent terminal messages
   * across Transactions (RECORDED) and Processing Logs (RECORDED, IGNORED, REJECTED, FLAGGED_REVIEW).
   * Resolves the latest status chronologically without any arbitrary 7-14 day cutoff.
   * If the latest status is ERROR_RETRYABLE or STORAGE_FAILURE, it is excluded so it can be retried.
   */
  function getProcessedMessageIdSet(env) {
    var idSet = new Set();
    try {
      var ss = getTargetSpreadsheet(env);
      if (!ss) return idSet;

      // 1. Transactions: Every committed transaction source_message_id is terminal
      var txSheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
      if (txSheet && txSheet.getLastRow() > 1) {
        var txVals = txSheet.getRange(2, 12, txSheet.getLastRow() - 1, 1).getValues();
        for (var i = 0; i < txVals.length; i++) {
          var id = String(txVals[i][0] || '').trim();
          if (id) idSet.add(id);
        }
      }

      // 2. Processing Logs: Build status map from chronological append-only rows across the whole sheet
      var logSheet = ss.getSheetByName(CONFIG.SHEETS.PROCESSING_LOGS);
      if (logSheet && logSheet.getLastRow() > 1) {
        var logVals = logSheet.getRange(2, 4, logSheet.getLastRow() - 1, 5).getValues();
        var latestActionMap = new Map();
        for (var j = 0; j < logVals.length; j++) {
          var logId = String(logVals[j][0] || '').trim();
          var action = String(logVals[j][4] || '').trim();
          if (logId && logId !== '-') {
            latestActionMap.set(logId, action);
          }
        }
        latestActionMap.forEach(function(latestAction, mId) {
          if (latestAction !== 'ERROR_RETRYABLE' &&
              latestAction !== (CONFIG.LOG_ACTION && CONFIG.LOG_ACTION.ERROR_RETRYABLE) &&
              latestAction !== 'STORAGE_FAILURE' &&
              latestAction !== (CONFIG.LOG_ACTION && CONFIG.LOG_ACTION.STORAGE_FAILURE)) {
            idSet.add(mId);
          }
        });
      }
    } catch (e) {
      Logger.log('Warning getProcessedMessageIdSet: ' + e.message);
    }
    return idSet;
  }

  /**
   * Helper: Retrieve the latest status and attempt count for a message from Processing Logs & Transactions
   */
  function getMessageLatestStatus(messageId, env) {
    var result = {
      exists: false,
      latestAction: null,
      attemptCount: 0,
      isRecordedInTx: false
    };
    try {
      if (!messageId) return result;
      var ss = getTargetSpreadsheet(env);
      if (!ss) return result;

      // Check Transactions first
      if (messageExists(messageId, env)) {
        result.exists = true;
        result.isRecordedInTx = true;
        result.latestAction = CONFIG.LOG_ACTION.RECORDED;
        return result;
      }

      var logSheet = ss.getSheetByName(CONFIG.SHEETS.PROCESSING_LOGS);
      if (logSheet && logSheet.getLastRow() > 1) {
        var logVals = logSheet.getRange(2, 4, logSheet.getLastRow() - 1, 5).getValues();
        for (var j = 0; j < logVals.length; j++) {
          var logId = String(logVals[j][0] || '').trim();
          var action = String(logVals[j][4] || '').trim();
          if (logId === messageId) {
            result.exists = true;
            result.latestAction = action;
            result.attemptCount++;
          }
        }
      }
    } catch (e) {
      Logger.log('Warning getMessageLatestStatus: ' + e.message);
    }
    return result;
  }

  /**
   * Helper: Fetch unresolved items requiring human review from Processing Logs
   */
  function getUnresolvedReviewQueue(options, env) {
    options = options || {};
    var limit = options.limit || 50;
    var queue = [];
    try {
      var ss = getTargetSpreadsheet(env);
      if (!ss) return queue;

      var logSheet = ss.getSheetByName(CONFIG.SHEETS.PROCESSING_LOGS);
      if (!logSheet || logSheet.getLastRow() <= 1) return queue;

      var rows = logSheet.getRange(2, 1, logSheet.getLastRow() - 1, PROCESSING_LOGS_COLUMNS.length).getValues();
      var latestMap = new Map();
      var detailsMap = new Map();

      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        var logId = String(r[0] || '');
        var ts = r[1] instanceof Date ? r[1].toISOString() : String(r[1] || '');
        var msgId = String(r[3] || '');
        var bank = String(r[4] || '');
        var subj = String(r[5] || '');
        var action = String(r[7] || '');
        var reason = String(r[8] || '');

        if (msgId && msgId !== '-') {
          latestMap.set(msgId, action);
          if (action === (CONFIG.LOG_ACTION && CONFIG.LOG_ACTION.FLAGGED_REVIEW) || action === 'FLAGGED_REVIEW') {
            detailsMap.set(msgId, {
              log_id: logId,
              timestamp: ts,
              source_message_id: msgId,
              bank_detected: bank,
              subject_sanitized: subj,
              reason: reason
            });
          }
        }
      }

      var txSheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
      var recordedIds = new Set();
      if (txSheet && txSheet.getLastRow() > 1) {
        var txVals = txSheet.getRange(2, 12, txSheet.getLastRow() - 1, 1).getValues();
        for (var t = 0; t < txVals.length; t++) {
          var id = String(txVals[t][0] || '').trim();
          if (id) recordedIds.add(id);
        }
      }

      detailsMap.forEach(function(item, msgId) {
        if (latestMap.get(msgId) === (CONFIG.LOG_ACTION && CONFIG.LOG_ACTION.FLAGGED_REVIEW || 'FLAGGED_REVIEW') &&
            !recordedIds.has(msgId)) {
          queue.push(item);
        }
      });

      if (queue.length > limit) {
        queue = queue.slice(0, limit);
      }
    } catch (e) {
      Logger.log('Warning getUnresolvedReviewQueue: ' + e.message);
    }
    return queue;
  }

  /**
   * Save a verified or parsed transaction into the Transactions sheet
   */
  function ensureTransactionsCol14Header(sheet) {
    try {
      if (sheet && sheet.getLastRow() >= 1) {
        var existingCol14 = String(sheet.getRange(1, TRANSACTION_COLUMNS.length).getValue() || '').trim();
        if (existingCol14 !== 'matched_payment_id') {
          sheet.getRange(1, TRANSACTION_COLUMNS.length).setValue('matched_payment_id');
        }
      }
    } catch (hdrErr) {
      // Non-fatal in minimal test mocks
    }
  }

  function saveTransaction(tx, env) {
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    if (!sheet) {
      setupDatabase(env);
      sheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    }

    // Backward-compatible schema upgrade for existing 13-column legacy sheets
    ensureTransactionsCol14Header(sheet);

    var rowData = [
      tx.transaction_id || '',
      tx.bank || 'UNKNOWN',
      tx.transaction_date || new Date().toISOString(),
      tx.received_at || new Date().toISOString(),
      tx.transaction_type || CONFIG.TRANSACTION_TYPE.CREDIT,
      Number(tx.amount) || 0,
      tx.description || '',
      tx.account_alias || '',
      tx.source || CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO,
      tx.verification_status || CONFIG.VERIFICATION_STATUS.UNVERIFIED,
      tx.processing_status || CONFIG.PROCESSING_STATUS.PROCESSED,
      tx.source_message_id || '',
      tx.transaction_category || CONFIG.TRANSACTION_CATEGORY.UNCATEGORIZED,
      tx.matched_payment_id ? String(tx.matched_payment_id).trim() : ''
    ];

    sheet.appendRow(rowData);

    // Update Daily Summary Tab
    try {
      updateDailySummary(tx.transaction_date, Number(tx.amount), tx.transaction_type, env);
    } catch (err) {
      Logger.log('Warning updating Daily Summary: ' + err.message);
    }

    return {
      success: true,
      transaction_id: tx.transaction_id,
      row: sheet.getLastRow()
    };
  }

  /**
   * Update Daily Summary record for given date
   */
  function updateDailySummary(dateString, amount, type, env) {
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(CONFIG.SHEETS.DAILY_SUMMARY);
    if (!sheet) return;

    var dateObj = new Date(dateString);
    if (isNaN(dateObj.getTime())) {
      dateObj = new Date();
    }
    var yyyy = dateObj.getFullYear();
    var mm = String(dateObj.getMonth() + 1).padStart(2, '0');
    var dd = String(dateObj.getDate()).padStart(2, '0');
    var normDate = yyyy + '-' + mm + '-' + dd;

    var lastRow = sheet.getLastRow();
    var foundRow = -1;

    if (lastRow > 1) {
      var dateCol = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (var i = 0; i < dateCol.length; i++) {
        var existingDate = dateCol[i][0];
        if (existingDate instanceof Date) {
          var ey = existingDate.getFullYear();
          var em = String(existingDate.getMonth() + 1).padStart(2, '0');
          var ed = String(existingDate.getDate()).padStart(2, '0');
          existingDate = ey + '-' + em + '-' + ed;
        }
        if (String(existingDate).trim() === normDate) {
          foundRow = i + 2;
          break;
        }
      }
    }

    var isCredit = (type === CONFIG.TRANSACTION_TYPE.CREDIT);
    var addIn = isCredit ? amount : 0;
    var addOut = !isCredit ? amount : 0;

    if (foundRow > 0) {
      var currentCount = Number(sheet.getRange(foundRow, 2).getValue()) || 0;
      var currentIn = Number(sheet.getRange(foundRow, 3).getValue()) || 0;
      var currentOut = Number(sheet.getRange(foundRow, 4).getValue()) || 0;

      var newCount = currentCount + 1;
      var newIn = currentIn + addIn;
      var newOut = currentOut + addOut;
      var newNet = newIn - newOut;

      sheet.getRange(foundRow, 2, 1, 4).setValues([[newCount, newIn, newOut, newNet]]);
    } else {
      var newRow = [normDate, 1, addIn, addOut, (addIn - addOut)];
      sheet.appendRow(newRow);
    }
  }

  /**
   * Fetch transactions with optional limit and filter
   */
  function getTransactions(options, env) {
    options = options || {};
    var limit = options.limit || 100;
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    if (!sheet || sheet.getLastRow() <= 1) {
      return [];
    }

    var lastRow = sheet.getLastRow();
    var data = sheet.getRange(2, 1, lastRow - 1, TRANSACTION_COLUMNS.length).getValues();
    var transactions = [];

    for (var i = data.length - 1; i >= 0; i--) {
      var row = data[i];
      if (!row[0]) continue;

      var rawCategory = row[12] ? String(row[12]) : '';
      var txCategory = normalizeTransactionCategory(rawCategory);
      if (!txCategory) {
        // Legacy rows have no category column. Treat non-Gmail rows (manual /
        // webhook donation intents) as donations; classify Gmail rows instead.
        if (String(row[8]) !== CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO &&
            String(row[4]).toUpperCase() === CONFIG.TRANSACTION_TYPE.CREDIT) {
          txCategory = CONFIG.TRANSACTION_CATEGORY.DONATION;
        } else {
          txCategory = classifyTransactionCategory(row[4], row[6], '');
        }
      }

      var tx = {
        transaction_id: String(row[0]),
        bank: String(row[1]),
        transaction_date: row[2] instanceof Date ? row[2].toISOString() : String(row[2]),
        received_at: row[3] instanceof Date ? row[3].toISOString() : String(row[3]),
        transaction_type: String(row[4]),
        amount: Number(row[5]) || 0,
        description: String(row[6]),
        account_alias: String(row[7]),
        source: String(row[8]),
        verification_status: String(row[9]),
        processing_status: String(row[10]),
        source_message_id: String(row[11]),
        transaction_category: txCategory,
        matched_payment_id: row[13] ? String(row[13]).trim() : ''
      };

      if (options.bank && options.bank !== 'ALL') {
        var filterBank = String(options.bank).toUpperCase();
        var txBank = String(tx.bank || '').toUpperCase();
        // Bank Jago disimpan sebagai "Bank Jago" tetapi filter frontend mengirim "JAGO".
        if (filterBank === 'JAGO') {
          if (txBank.indexOf('JAGO') === -1) continue;
        } else if (txBank !== filterBank) {
          continue;
        }
      }
      if (options.status && options.status !== 'ALL' && tx.verification_status !== options.status) {
        continue;
      }

      transactions.push(tx);
      if (transactions.length >= limit) break;
    }

    return transactions;
  }

  /**
   * Read bank configurations and parser readiness metadata from sheet
   */
  function getBankConfigurations(env) {
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(CONFIG.SHEETS.BANK_CONFIG);
    if (!sheet || sheet.getLastRow() <= 1) {
      setupDatabase(env);
      sheet = ss.getSheetByName(CONFIG.SHEETS.BANK_CONFIG);
    }

    var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, BANK_CONFIG_COLUMNS.length).getValues();
    var list = [];
    for (var i = 0; i < rows.length; i++) {
      list.push({
        bank_name: String(rows[i][0]),
        sender_email: String(rows[i][1]),
        enabled: String(rows[i][2]).toUpperCase() === 'TRUE',
        parser_version: String(rows[i][3]),
        parser_readiness: String(rows[i][4]),
        real_fixture_count: Number(rows[i][5]) || 0,
        last_verified_at: rows[i][6] ? String(rows[i][6]) : null
      });
    }
    return list;
  }

  /**
   * Update transaction verification status (reconciliation)
   */
  function updateTransactionStatus(transactionId, newStatus, env, options) {
    var opts = options || {};
    var validStatuses = [
      CONFIG.VERIFICATION_STATUS.UNVERIFIED,
      CONFIG.VERIFICATION_STATUS.VERIFIED,
      CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
      CONFIG.VERIFICATION_STATUS.REJECTED
    ];

    if (validStatuses.indexOf(newStatus) === -1) {
      return { success: false, statusCode: 400, message: 'Status tidak valid: ' + newStatus };
    }

    var lock = LockService.getScriptLock();
    if (!lock.tryLock(15000)) {
      return {
        success: false,
        statusCode: 429,
        error: 'LOCK_TIMEOUT',
        message: 'Sistem sedang sibuk memperbarui status transaksi. Silakan coba lagi.'
      };
    }

    try {
      var ss = getTargetSpreadsheet(env);
      var sheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
      if (!sheet || sheet.getLastRow() <= 1) {
        return { success: false, statusCode: 404, message: 'Data transaksi kosong.' };
      }

      var lastCol = Math.max(TRANSACTION_COLUMNS.length, 14);
      var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, lastCol).getValues();
      for (var i = 0; i < rows.length; i++) {
        if (String(rows[i][0]).trim() === String(transactionId).trim()) {
          var row = i + 2;
          var source = String(rows[i][8] || '').trim().toUpperCase();
          var currentStatus = String(rows[i][9] || '').trim().toUpperCase();
          var matchedPaymentId = rows[i][13] ? String(rows[i][13]).trim() : '';

          if (source === CONFIG.TRANSACTION_SOURCE.MIDTRANS_WEBHOOK) {
            return {
              success: false,
              statusCode: 409,
              error: 'MIDTRANS_MANAGED_BY_GATEWAY',
              message: 'Transaksi Midtrans dikelola eksklusif oleh webhook settlement dan tidak dapat diubah manual lewat jalur ini.'
            };
          }

          if (matchedPaymentId && newStatus !== currentStatus) {
            return {
              success: false,
              statusCode: 409,
              error: 'TRANSACTION_ALREADY_LINKED',
              message: 'Transaksi sudah tertaut ke payment (' + matchedPaymentId + ') dan tidak dapat diubah status verifikasinya secara terpisah.'
            };
          }

          if (source === CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO &&
              newStatus === CONFIG.VERIFICATION_STATUS.VERIFIED &&
              !matchedPaymentId) {
            return {
              success: false,
              statusCode: 400,
              error: 'GMAIL_AUTO_REQUIRES_MANUAL_RECONCILIATION',
              message: 'Transaksi GMAIL_AUTO tidak boleh diubah menjadi VERIFIED tanpa payment_id dan proses rekonsiliasi manual.'
            };
          }

          var actorId = String(opts.actor_user_id || '').trim() || 'SYSTEM';
          var reasonText = String(opts.reason || '').trim() ||
            ('Manual verification status update: ' + (currentStatus || '-') + ' -> ' + newStatus);

          sheet.getRange(row, 10).setValue(newStatus);

          try {
            logAudit({
              action: CONFIG.AUDIT_ACTIONS.VERIFY_TRANSACTION,
              actor_user_id: actorId,
              entity_type: 'transactions',
              entity_id: String(transactionId).trim(),
              reason: reasonText,
              before_state: { verification_status: currentStatus, source: source },
              after_state: { verification_status: newStatus },
              status: 'COMMITTED'
            }, { isCritical: true, throwOnError: true }, env);
          } catch (auditErr) {
            // Rollback verification_status if critical audit log fails
            try {
              sheet.getRange(row, 10).setValue(currentStatus);
            } catch (rbErr) {}
            return {
              success: false,
              statusCode: 500,
              error: 'CRITICAL_AUDIT_FAILED',
              message: 'Gagal mencatat audit verifikasi transaksi; perubahan status dibatalkan: ' + auditErr.message
            };
          }

          return {
            success: true,
            statusCode: 200,
            transaction_id: transactionId,
            previous_status: currentStatus,
            new_status: newStatus,
            actor_user_id: actorId
          };
        }
      }

      return { success: false, statusCode: 404, error: 'TRANSACTION_NOT_FOUND', message: 'Transaksi tidak ditemukan: ' + transactionId };
    } finally {
      try {
        lock.releaseLock();
      } catch (releaseErr) {
        // Ignore release error if lock expired
      }
    }
  }

  function isDashboardCountableDonation(tx) {
    if (!tx || !isDonationTransaction(tx)) return false;
    var verStatus = String(tx.verification_status || '').trim().toUpperCase();
    var src = String(tx.source || '').trim().toUpperCase();

    if (src === CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO) {
      // Gmail bank inflow counts as donation ONLY when explicitly reconciled & verified with payment link
      var matchedPid = String(tx.matched_payment_id || '').trim();
      return verStatus === CONFIG.VERIFICATION_STATUS.VERIFIED && Boolean(matchedPid);
    }

    if (src === CONFIG.TRANSACTION_SOURCE.MIDTRANS_WEBHOOK) {
      return verStatus === CONFIG.VERIFICATION_STATUS.VERIFIED;
    }

    // Explicit non-Gmail simulation/manual donation intents
    return verStatus !== CONFIG.VERIFICATION_STATUS.REJECTED;
  }

  function readSheetAsObjectsMap(ss, tableName, keyField) {
    var result = { byKey: {}, list: [] };
    if (!ss) return result;
    var sheet = ss.getSheetByName(tableName);
    if (!sheet || sheet.getLastRow() <= 1) return result;
    var cols = getTableColumns(tableName);
    if (!cols || cols.length === 0) return result;
    var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, cols.length).getValues();
    for (var i = 0; i < rows.length; i++) {
      if (!rows[i][0]) continue;
      var obj = {};
      for (var c = 0; c < cols.length; c++) {
        obj[cols[c]] = rows[i][c];
      }
      result.list.push(obj);
      var k = String(obj[keyField] || '').trim();
      if (k) result.byKey[k] = obj;
    }
    return result;
  }

  function buildDashboardLinkMaps(env) {
    var ss = getTargetSpreadsheet(env);
    var payData = readSheetAsObjectsMap(ss, CONFIG.SHEETS.PAYMENTS, 'id');
    var donData = readSheetAsObjectsMap(ss, CONFIG.SHEETS.DONATIONS, 'id');
    var byExtRef = {};
    var extRefConflict = {};
    var byPayNumber = {};
    for (var i = 0; i < payData.list.length; i++) {
      var p = payData.list[i];
      var extRef = String(p.external_reference_id || '').trim();
      if (extRef) {
        if (byExtRef[extRef] && byExtRef[extRef].id !== p.id) {
          extRefConflict[extRef] = true;
        } else {
          byExtRef[extRef] = p;
        }
      }
      var pNum = String(p.payment_number || '').trim();
      if (pNum && !byPayNumber[pNum]) {
        byPayNumber[pNum] = p;
      }
    }
    return {
      paymentById: payData.byKey,
      donationById: donData.byKey,
      paymentByExtRef: byExtRef,
      extRefConflict: extRefConflict,
      paymentByNumber: byPayNumber
    };
  }

  function resolveDashboardTransactionNet(tx, linkMaps) {
    var grossAmt = Number(tx.amount) || 0;
    var matchedPid = String(tx.matched_payment_id || '').trim();
    var txKey = String(tx.transaction_id || '').trim();
    var src = String(tx.source || '').trim().toUpperCase();
    var payment = null;

    if (matchedPid && linkMaps.paymentById[matchedPid]) {
      payment = linkMaps.paymentById[matchedPid];
    } else if (src === CONFIG.TRANSACTION_SOURCE.MIDTRANS_WEBHOOK) {
      if (txKey && linkMaps.paymentByExtRef[txKey] && !linkMaps.extRefConflict[txKey]) {
        payment = linkMaps.paymentByExtRef[txKey];
      } else {
        var srcMsg = String(tx.source_message_id || '').trim();
        if (srcMsg && linkMaps.paymentByNumber[srcMsg]) {
          payment = linkMaps.paymentByNumber[srcMsg];
        }
      }
    }

    var resolvedPayKey = payment ? String(payment.id || '').trim() : matchedPid;
    var donation = (payment && payment.donation_id)
      ? (linkMaps.donationById[String(payment.donation_id).trim()] || null)
      : null;

    // Legacy / standalone transactions without Donations/Payments metadata keep gross amount safely.
    if (!donation) {
      return {
        net_amount: grossAmt,
        pay_key: resolvedPayKey
      };
    }

    var donStatus = String(donation.status || '').trim().toUpperCase();
    if (donStatus === CONFIG.DONATION_STATUS.IN_DOUBT ||
        donStatus === CONFIG.DONATION_STATUS.EXPIRED ||
        donStatus === CONFIG.DONATION_STATUS.CANCELLED ||
        donStatus === CONFIG.DONATION_STATUS.PENDING) {
      return {
        net_amount: 0,
        pay_key: resolvedPayKey
      };
    }

    if (donStatus === CONFIG.DONATION_STATUS.REFUNDED) {
      // Matches getProgramCollectedTotal() SSOT rule: full REFUNDED yields 0 net contribution.
      return {
        net_amount: 0,
        pay_key: resolvedPayKey
      };
    }

    // PAID or PARTIAL: apply identical SSOT calculateNetCollectedAmount(received, refunded).
    var rawReceived = (Number(donation.actual_received_amount) > 0)
      ? donation.actual_received_amount
      : grossAmt;
    var rawRefund = (donation.refunded_amount !== '' &&
      donation.refunded_amount !== undefined &&
      donation.refunded_amount !== null)
      ? donation.refunded_amount
      : 0;

    return {
      net_amount: calculateNetCollectedAmount(rawReceived, rawRefund),
      pay_key: resolvedPayKey
    };
  }

  /**
   * Compute comprehensive dashboard metrics
   */
  function getDashboardSummary(env) {
    var transactions = getTransactions({ limit: 100000 }, env);
    var bankConfigs = getBankConfigurations(env);
    var linkMaps = buildDashboardLinkMaps(env);
    
    var totalAccumulated = 0;
    var donationsToday = 0;
    var totalIncomingCount = 0;
    var seenDonationTxIds = {};
    var seenDonationPaymentIds = {};
    var bankBreakdown = {
      BRI: 0,
      JAGO: 0,
      BCA: 0,
      MANDIRI: 0,
      BNI: 0,
      BSI: 0,
      OTHER: 0
    };
    var statusCounts = {
      UNVERIFIED: 0,
      VERIFIED: 0,
      NEEDS_REVIEW: 0,
      REJECTED: 0
    };
    var dailyTotals = {};
    var monthlyTotals = {};

    var todayStr = new Date().toISOString().split('T')[0];

    transactions.forEach(function(tx) {
      var isCredit = tx.transaction_type === CONFIG.TRANSACTION_TYPE.CREDIT;
      var isCountable = isDashboardCountableDonation(tx);
      var txDate = tx.transaction_date ? tx.transaction_date.split('T')[0] : todayStr;
      var txMonth = txDate.substring(0, 7);

      if (statusCounts[tx.verification_status] !== undefined) {
        statusCounts[tx.verification_status]++;
      }

      if (isCredit && tx.verification_status !== CONFIG.VERIFICATION_STATUS.REJECTED) {
        // total_incoming_transactions counts every accepted CREDIT, but donation
        // totals only count verified/reconciled DONATION entries net of refunds without double counting.
        totalIncomingCount++;
      }

      if (isCountable) {
        var resolved = resolveDashboardTransactionNet(tx, linkMaps);
        var txKey = String(tx.transaction_id || '').trim();
        var payKey = String(resolved.pay_key || '').trim();
        if ((txKey && seenDonationTxIds[txKey]) || (payKey && seenDonationPaymentIds[payKey])) {
          return;
        }
        if (txKey) seenDonationTxIds[txKey] = true;
        if (payKey) seenDonationPaymentIds[payKey] = true;

        var netAmt = resolved.net_amount;
        totalAccumulated += netAmt;

        if (txDate === todayStr) {
          donationsToday += netAmt;
        }

        var b = (tx.bank || '').toUpperCase();
        if (b.indexOf('JAGO') !== -1) b = 'JAGO';
        if (bankBreakdown[b] !== undefined) {
          bankBreakdown[b] += netAmt;
        } else {
          bankBreakdown.OTHER += netAmt;
        }

        dailyTotals[txDate] = (dailyTotals[txDate] || 0) + netAmt;
        monthlyTotals[txMonth] = (monthlyTotals[txMonth] || 0) + netAmt;
      }
    });

    return {
      organization: CONFIG.ORGANIZATION,
      environment: env || CONFIG.DEFAULT_ENV,
      timestamp: new Date().toISOString(),
      kpi: {
        total_accumulated_donations: totalAccumulated,
        donations_today: donationsToday,
        total_incoming_transactions: totalIncomingCount,
        status_counts: statusCounts
      },
      donations_by_bank: bankBreakdown,
      daily_totals: dailyTotals,
      monthly_totals: monthlyTotals,
      recent_transactions: transactions.slice(0, 15),
      bank_configurations: bankConfigs
    };
  }

  /**
   * Public-facing aggregate stats (sanitized, zero PII, zero account numbers)
   */
  function getPublicAggregateStats(env) {
    var summary = getDashboardSummary(env);
    return {
      organization: summary.organization,
      environment: summary.environment,
      updated_at: summary.timestamp,
      total_accumulated_donations: summary.kpi.total_accumulated_donations,
      donations_today: summary.kpi.donations_today,
      total_incoming_transactions: summary.kpi.total_incoming_transactions,
      donations_by_bank: summary.donations_by_bank,
      verified_ratio: summary.kpi.status_counts.VERIFIED + ' / ' + summary.kpi.total_incoming_transactions
    };
  }

  /**
   * ============================================================================
   * PHASE 2 (MILESTONE 2.1) EXTENDED DATABASE ACCESS & BUSINESS HELPERS
   * ============================================================================
   */

  /**
   * Returns copy of table columns for any of the 9 tabs
   */
  function getTableColumns(tableName) {
    if (tableName === CONFIG.SHEETS.TRANSACTIONS) return TRANSACTION_COLUMNS.slice();
    if (tableName === CONFIG.SHEETS.BANK_CONFIG) return BANK_CONFIG_COLUMNS.slice();
    if (tableName === CONFIG.SHEETS.DAILY_SUMMARY) return DAILY_SUMMARY_COLUMNS.slice();
    if (tableName === CONFIG.SHEETS.PROCESSING_LOGS) return PROCESSING_LOGS_COLUMNS.slice();
    if (tableName === CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS) return SCHOLARSHIP_PROGRAM_COLUMNS.slice();
    if (tableName === CONFIG.SHEETS.DONORS) return DONOR_COLUMNS.slice();
    if (tableName === CONFIG.SHEETS.DONATIONS) return DONATION_COLUMNS.slice();
    if (tableName === CONFIG.SHEETS.PAYMENTS) return PAYMENT_COLUMNS.slice();
    if (tableName === CONFIG.SHEETS.AUDIT_LOGS) return AUDIT_LOG_COLUMNS.slice();
    if (tableName === CONFIG.SHEETS.USERS) return USER_COLUMNS.slice();
    if (tableName === CONFIG.SHEETS.USER_ROLES) return USER_ROLE_COLUMNS.slice();
    return [];
  }

  /**
   * Find record by ID (Column 1) in specified tab
   */
  function findRecordById(tableName, id, env) {
    if (!id) return null;
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(tableName);
    if (!sheet || sheet.getLastRow() <= 1) return null;

    var cols = getTableColumns(tableName);
    if (!cols || cols.length === 0) return null;

    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, cols.length).getValues();
    for (var i = 0; i < data.length; i++) {
      if (String(data[i][0]).trim() === String(id).trim()) {
        var obj = { _rowNumber: i + 2 };
        for (var c = 0; c < cols.length; c++) {
          obj[cols[c]] = data[i][c];
        }
        return obj;
      }
    }
    return null;
  }

  /**
   * Find record matching value in a specific 1-based column index (e.g. idempotency_key or code)
   */
  function findRecordByIndex(tableName, colIndex1Based, value, env) {
    if (value === undefined || value === null) return null;
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(tableName);
    if (!sheet || sheet.getLastRow() <= 1) return null;

    var cols = getTableColumns(tableName);
    if (!cols || cols.length === 0 || colIndex1Based > cols.length) return null;

    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, cols.length).getValues();
    for (var i = 0; i < data.length; i++) {
      if (String(data[i][colIndex1Based - 1]).trim() === String(value).trim()) {
        var obj = { _rowNumber: i + 2 };
        for (var c = 0; c < cols.length; c++) {
          obj[cols[c]] = data[i][c];
        }
        return obj;
      }
    }
    return null;
  }

  /**
   * Append a structured record object into specified tab
   */
  function appendRecord(tableName, recordObj, env) {
    if (!recordObj) throw new Error('recordObj cannot be null');
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(tableName);
    if (!sheet) {
      setupExtendedDatabase(env);
      sheet = ss.getSheetByName(tableName);
    }
    var cols = getTableColumns(tableName);
    if (!cols || cols.length === 0) throw new Error('Unknown table: ' + tableName);

    var row = [];
    for (var i = 0; i < cols.length; i++) {
      var colName = cols[i];
      var val = recordObj[colName];
      if (val === undefined || val === null) {
        if (tableName === CONFIG.SHEETS.DONATIONS && (colName === 'actual_received_amount' || colName === 'refunded_amount')) {
          val = 0;
        } else if (tableName === CONFIG.SHEETS.PAYMENTS && (colName === 'paid_amount' || colName === 'refunded_amount')) {
          val = 0;
        } else {
          val = '';
        }
      }
      row.push(val);
    }

    sheet.appendRow(row);
    return {
      success: true,
      rowNumber: sheet.getLastRow(),
      id: recordObj.id || recordObj.user_id || recordObj.user_role_id || recordObj.log_id || recordObj.transaction_id || null
    };
  }

  /**
   * Update fields of record by ID in specified tab
   */
  function updateRecordById(tableName, id, updateObj, env) {
    if (!id || !updateObj) return { success: false, error: 'ID and updateObj are required' };
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(tableName);
    if (!sheet || sheet.getLastRow() <= 1) return { success: false, error: 'Table empty or not found' };

    if (tableName === CONFIG.SHEETS.TRANSACTIONS) {
      ensureTransactionsCol14Header(sheet);
    }

    var cols = getTableColumns(tableName);
    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
    var targetRow = -1;
    for (var i = 0; i < data.length; i++) {
      if (String(data[i][0]).trim() === String(id).trim()) {
        targetRow = i + 2;
        break;
      }
    }
    if (targetRow === -1) {
      return { success: false, error: 'Record with id ' + id + ' not found in ' + tableName };
    }

    for (var c = 0; c < cols.length; c++) {
      var colName = cols[c];
      if (updateObj.hasOwnProperty(colName)) {
        sheet.getRange(targetRow, c + 1).setValue(updateObj[colName]);
      }
    }
    return { success: true, rowNumber: targetRow, id: id };
  }

  var AUDIT_FALLBACK_KEY = 'PENDING_AUDIT_BUFFER';
  var MAX_AUDIT_BUFFER_SIZE = 15; // Dibatasi maksimal 15 record
  var MAX_AUDIT_BUFFER_BYTES = 7000; // Dibatasi 7.000 byte (batas aman kuota 9KB per properti PropertiesService)

  var CRITICAL_AUDIT_ACTIONS = [
    CONFIG.AUDIT_ACTIONS.UPDATE_PAYMENT_STATUS,
    CONFIG.AUDIT_ACTIONS.VERIFY_TRANSACTION,
    CONFIG.AUDIT_ACTIONS.MANUAL_RECONCILIATION_MATCH,
    CONFIG.AUDIT_ACTIONS.MANUAL_RECONCILIATION_REJECT,
    CONFIG.AUDIT_ACTIONS.REFUND_PAYMENT
  ];

  function isCriticalAuditAction(action, options) {
    if (options && options.isCritical !== undefined) {
      return Boolean(options.isCritical);
    }
    return CRITICAL_AUDIT_ACTIONS.indexOf(action) !== -1;
  }

  function getPendingAuditBuffer() {
    try {
      var raw = getConfigProperty(AUDIT_FALLBACK_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {
      Logger.log('Warning parsing audit buffer: ' + e.message);
    }
    return [];
  }

  /**
   * Catatan Arsitektur: PropertiesService BUKAN sistem message queue atau durable database.
   * Hanya digunakan sebagai buffer darurat sementara berkapasitas terbatas.
   */
  function savePendingAuditBuffer(buffer) {
    try {
      var props = PropertiesService.getScriptProperties();
      if (!props) return false;
      var jsonStr = JSON.stringify(buffer);
      // Validasi ukuran payload nyata (bytes) dan jumlah record
      if (jsonStr.length > MAX_AUDIT_BUFFER_BYTES || buffer.length > MAX_AUDIT_BUFFER_SIZE) {
        Logger.log('CRITICAL: Audit buffer size limit exceeded (' + jsonStr.length + ' bytes, count: ' + buffer.length + '). Refusing to overwrite buffer to prevent data loss.');
        return false;
      }
      props.setProperty(AUDIT_FALLBACK_KEY, jsonStr);
      return true;
    } catch (e) {
      Logger.log('Critical error saving audit buffer to ScriptProperties: ' + e.message);
      return false;
    }
  }

  /**
   * Log an event into AuditLogs tab (T-3 & Milestone 2.1.2)
   * - Critical financial actions: FAIL SAFELY if audit cannot be recorded.
   * - Non-critical actions: Retry once, then attempt to save into bounded ScriptProperties buffer.
   * - If buffer is full: Refuses to drop existing records, returns detectable buffer_full status.
   * - Never returns success: true when record is only buffered.
   */
  function logAudit(entry, options, env) {
    if (!entry) throw new Error('Audit entry cannot be null');
    options = options || {};
    var isCritical = isCriticalAuditAction(entry.action, options);
    var maxRetries = (typeof options.maxRetries === 'number') ? options.maxRetries : 1;

    var logId = entry.log_id || ('LOG-' + Date.now() + '-' + Math.floor(100 + Math.random() * 900));
    var timestamp = entry.timestamp || new Date().toISOString();
    var auditRecord = {
      log_id: logId,
      actor_user_id: entry.actor_user_id || 'SYSTEM',
      timestamp: timestamp,
      action: entry.action || 'UNKNOWN_ACTION',
      entity_type: entry.entity_type || 'system',
      entity_id: entry.entity_id || '-',
      reason: entry.reason || '',
      before_state: typeof entry.before_state === 'object' ? JSON.stringify(entry.before_state) : (entry.before_state || ''),
      after_state: typeof entry.after_state === 'object' ? JSON.stringify(entry.after_state) : (entry.after_state || ''),
      status: entry.status || 'SUCCESS'
    };

    var attempts = 0;
    var lastError = null;

    while (attempts <= maxRetries) {
      try {
        appendRecord(CONFIG.SHEETS.AUDIT_LOGS, auditRecord, env);
        return {
          success: true,
          log_id: logId,
          attempts: attempts + 1,
          retried: attempts > 0
        };
      } catch (err) {
        lastError = err;
        attempts++;
        if (attempts <= maxRetries) {
          Logger.log('Audit write attempt ' + attempts + ' failed: ' + err.message + '. Retrying...');
        }
      }
    }

    // All retries failed
    if (isCritical) {
      Logger.log('CRITICAL AUDIT FAILURE: Gagal mencatat audit finansial kritis (' + (lastError ? lastError.message : 'Unknown') + ').');
      var critError = new Error('CRITICAL_AUDIT_FAILED: Gagal mencatat audit finansial kritis: ' + (lastError ? lastError.message : 'Unknown'));
      critError.log_id = logId;
      critError.isCritical = true;
      if (options.throwOnError !== false) {
        throw critError;
      }
      return {
        success: false,
        isCritical: true,
        log_id: logId,
        error: critError.message,
        abort: true
      };
    }

    // Operasi non-kritis (e.g. CREATE_DONATION publik): Simpan ke fallback persistent buffer
    var buffer = getPendingAuditBuffer();
    var testBuffer = buffer.concat([auditRecord]);
    var candidatePayload = JSON.stringify(testBuffer);

    // Periksa apakah kapasitas buffer tercapai (jumlah record atau batas byte nyata)
    if (buffer.length >= MAX_AUDIT_BUFFER_SIZE || candidatePayload.length > MAX_AUDIT_BUFFER_BYTES) {
      // Buffer penuh: pertahankan seluruh data yang sudah ada, JANGAN buang data tertua!
      Logger.log('CRITICAL: Audit buffer is FULL (count: ' + buffer.length + ', bytes: ' + JSON.stringify(buffer).length + '). Refusing to drop existing records. Manual recovery needed. Dropped log_id: ' + logId);
      return {
        success: false,
        non_blocking: true,
        buffered: false,
        buffer_full: true,
        log_id: logId,
        warning: 'AUDIT_BUFFER_FULL: Audit record could not be persisted or buffered. Buffer capacity reached.',
        error: 'BUFFER_CAPACITY_EXCEEDED'
      };
    }

    // Masih ada ruang: simpan record baru ke buffer
    auditRecord.status = 'BUFFERED_PENDING';
    buffer.push(auditRecord);
    var savedOk = savePendingAuditBuffer(buffer);

    if (!savedOk) {
      return {
        success: false,
        non_blocking: true,
        buffered: false,
        buffer_full: false,
        log_id: logId,
        warning: 'AUDIT_SAVE_FAILED: Failed to write to ScriptProperties buffer.',
        error: 'SCRIPT_PROPERTIES_SAVE_ERROR'
      };
    }

    Logger.log('Warning: Non-critical audit write failed. Saved to persistent fallback buffer: ' + logId);
    return {
      success: false, // Tidak menyatakan sukses karena belum masuk tab AuditLogs
      non_blocking: true,
      buffered: true,
      buffer_full: false,
      log_id: logId,
      warning: 'Audit saved to persistent fallback buffer awaiting flush',
      error: lastError ? lastError.message : 'Unknown'
    };
  }

  /**
   * Flush pending audits from fallback buffer to AuditLogs tab (T-3 & Milestone 2.1.4)
   * - Uses LockService.getScriptLock(10000) for concurrency safety.
   * - Ensures lock is ALWAYS released via finally block.
   * - Lock acquisition failure strictly preserves buffer (no silent deletion).
   * - Uses log_id as idempotency key to prevent duplication on retried/recovered runs.
   * - Limitation: log_id deduplication relies on findRecordById linear scan over AuditLogs tab.
   */
  function flushPendingAudits(env) {
    var lock = null;
    try {
      if (typeof LockService !== 'undefined' && LockService.getScriptLock) {
        lock = LockService.getScriptLock();
        var hasLock = lock.tryLock(10000);
        if (!hasLock) {
          Logger.log('WARNING: Could not acquire ScriptLock for flushPendingAudits within 10s. Preserving buffer to avoid race condition.');
          var curBuf = getPendingAuditBuffer();
          return {
            success: false,
            flushed: 0,
            pending: curBuf.length,
            skipped_duplicates: 0,
            locked: false,
            error: 'LOCK_ACQUISITION_TIMEOUT'
          };
        }
      }
    } catch (e) {
      Logger.log('Error acquiring ScriptLock in flushPendingAudits: ' + e.message);
      return {
        success: false,
        flushed: 0,
        pending: getPendingAuditBuffer().length,
        skipped_duplicates: 0,
        locked: false,
        error: 'LOCK_SERVICE_ERROR: ' + e.message
      };
    }

    try {
      var buffer = getPendingAuditBuffer();
      if (buffer.length === 0) {
        return { success: true, buffer_saved: true, flushed: 0, pending: 0, skipped_duplicates: 0, locked: true };
      }

      var remaining = [];
      var flushedCount = 0;
      var skippedCount = 0;

      for (var i = 0; i < buffer.length; i++) {
        var item = buffer[i];
        try {
          // Idempotency: skip if log_id already exists in AuditLogs tab
          var existing = findRecordById(CONFIG.SHEETS.AUDIT_LOGS, item.log_id, env);
          if (existing) {
            skippedCount++;
            // Already written previously, safely discard from remaining buffer
            continue;
          }

          item.status = 'RECOVERED';
          appendRecord(CONFIG.SHEETS.AUDIT_LOGS, item, env);
          flushedCount++;
        } catch (err) {
          Logger.log('Error flushing audit log ' + item.log_id + ': ' + err.message);
          // Write failed: retain item in buffer to prevent data loss
          remaining.push(item);
        }
      }

      var saveOk = savePendingAuditBuffer(remaining);
      return {
        success: (remaining.length === 0 && saveOk),
        buffer_saved: saveOk,
        flushed: flushedCount,
        pending: remaining.length,
        skipped_duplicates: skippedCount,
        locked: true
      };
    } finally {
      if (lock) {
        try {
          lock.releaseLock();
        } catch (relErr) {
          Logger.log('Error releasing ScriptLock in flushPendingAudits: ' + relErr.message);
        }
      }
    }
  }

  /**
   * Helper: Parses and validates a financial pair (actual_received, refund) under strict fail-closed rules.
   * Milestone 2.4.2 Fail-Closed Financial Validation:
   * 1. Valid numbers: non-negative finite number or valid non-empty numeric string.
   * 2. Invalid inputs: null, undefined, '', boolean, NaN, Infinity, negative values, non-numeric strings.
   * 3. An invalid actual_received -> valid = false, net_amount = 0.
   * 4. An invalid refund -> valid = false, net_amount = 0.
   * 5. Refund > actual_received -> valid = false, net_amount = 0 (REFUND_EXCEEDS_RECEIVED).
   * 6. Both valid AND 0 <= refund <= actual_received -> valid = true, net_amount = actual_received - refund.
   * 7. Returns detailed audit information for non-valid rows.
   */
  function parseAndValidateFinancialPair(rawReceived, rawRefund) {
    function parseSingleAmount(val) {
      if (val === null || val === undefined || typeof val === 'boolean') {
        return { valid: false, reason: 'NULL_OR_BOOLEAN' };
      }
      if (typeof val === 'string' && val.trim() === '') {
        return { valid: false, reason: 'EMPTY_STRING' };
      }
      var num = Number(val);
      if (isNaN(num)) {
        return { valid: false, reason: 'NAN' };
      }
      if (!isFinite(num)) {
        return { valid: false, reason: 'INFINITY' };
      }
      if (num < 0) {
        return { valid: false, reason: 'NEGATIVE' };
      }
      return { valid: true, value: num };
    }

    var rParsed = parseSingleAmount(rawReceived);
    if (!rParsed.valid) {
      return {
        valid: false,
        net_amount: 0,
        error: 'INVALID_ACTUAL_RECEIVED',
        reason: rParsed.reason,
        raw_received: rawReceived,
        raw_refund: rawRefund
      };
    }

    var fParsed = parseSingleAmount(rawRefund);
    if (!fParsed.valid) {
      return {
        valid: false,
        net_amount: 0,
        error: 'INVALID_REFUNDED_AMOUNT',
        reason: fParsed.reason,
        raw_received: rawReceived,
        raw_refund: rawRefund
      };
    }

    var received = rParsed.value;
    var refund = fParsed.value;

    if (refund > received) {
      return {
        valid: false,
        net_amount: 0,
        error: 'REFUND_EXCEEDS_RECEIVED',
        reason: 'REFUND_EXCEEDS_RECEIVED',
        received: received,
        refund: refund,
        raw_received: rawReceived,
        raw_refund: rawRefund
      };
    }

    return {
      valid: true,
      net_amount: received - refund,
      received: received,
      refund: refund,
      classification: (received === 0 && refund === 0) ? 'ZERO_AMOUNT' :
                      (refund === 0) ? 'NO_REFUND' :
                      (refund === received) ? 'FULL_REFUND' : 'PARTIAL_REFUND'
    };
  }

  /**
   * Helper: Calculates net verified collected amount under strict fail-closed rules (Milestone 2.4.2).
   * - Valid actual received and valid refund: calculates actual_received - refund.
   * - Invalid actual received: contributes Rp 0.
   * - Invalid refund (null, undefined, '', boolean, NaN, Infinity, string): contributes Rp 0.
   * - Negative refund: contributes Rp 0.
   * - Refund > actual received: contributes Rp 0.
   * Never silently treats an invalid refund as 0 or inflates the collected total.
   */
  function calculateNetCollectedAmount(rawReceived, rawRefund) {
    var pair = parseAndValidateFinancialPair(rawReceived, rawRefund);
    return pair.valid ? pair.net_amount : 0;
  }

  /**
   * Gets total collected amount for a program (T-4 Rule)
   * Single Source of Truth (SSOT): ONLY sums Donations tab where status = PAID or PARTIAL.
   * Formula: sum(max(0, actual_received_amount - refunded_amount)).
   * Strictly NO fallback to target_amount if actual_received_amount is missing or zero.
   * Does NOT query Payments or Transactions.
   */
  function getProgramCollectedTotal(programId, env) {
    if (!programId) return 0;
    var ss = getTargetSpreadsheet(env);
    var donationSheet = ss.getSheetByName(CONFIG.SHEETS.DONATIONS);
    if (!donationSheet || donationSheet.getLastRow() <= 1) return 0;

    var cols = getTableColumns(CONFIG.SHEETS.DONATIONS);
    var progIdx = cols.indexOf('program_id');
    var statusIdx = cols.indexOf('status');
    var actualIdx = cols.indexOf('actual_received_amount');
    var refundIdx = cols.indexOf('refunded_amount');

    var rows = donationSheet.getRange(2, 1, donationSheet.getLastRow() - 1, cols.length).getValues();
    var total = 0;

    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var rProg = String(row[progIdx]).trim();
      var rStatus = String(row[statusIdx]).trim().toUpperCase();

      // Aturan T-4: Hanya status PAID dan PARTIAL yang dihitung sebagai dana masuk
      if (rProg === String(programId).trim() &&
          (rStatus === CONFIG.DONATION_STATUS.PAID || rStatus === CONFIG.DONATION_STATUS.PARTIAL)) {

        var netAmount = calculateNetCollectedAmount(row[actualIdx], row[refundIdx]);
        total += netAmount;
      }
    }

    return Math.max(0, total);
  }

  /**
   * Batch calculates collected totals for all scholarship programs in 1 single pass (Milestone 2.4).
   * Eliminates the N+1 spreadsheet reads pattern in ProgramService.getPrograms().
   * Parity Guaranteed: Uses the exact same SSOT calculation as getProgramCollectedTotal().
   * Returns a dictionary: { [program_id]: total_collected_amount }
   */
  function getAllProgramsCollectedTotals(env) {
    var ss = getTargetSpreadsheet(env);
    var donationSheet = ss.getSheetByName(CONFIG.SHEETS.DONATIONS);
    var totals = {};
    if (!donationSheet || donationSheet.getLastRow() <= 1) return totals;

    var cols = getTableColumns(CONFIG.SHEETS.DONATIONS);
    var progIdx = cols.indexOf('program_id');
    var statusIdx = cols.indexOf('status');
    var actualIdx = cols.indexOf('actual_received_amount');
    var refundIdx = cols.indexOf('refunded_amount');

    var rows = donationSheet.getRange(2, 1, donationSheet.getLastRow() - 1, cols.length).getValues();

    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var rProg = String(row[progIdx]).trim();
      if (!rProg) continue;
      var rStatus = String(row[statusIdx]).trim().toUpperCase();

      if (rStatus === CONFIG.DONATION_STATUS.PAID || rStatus === CONFIG.DONATION_STATUS.PARTIAL) {
        var netAmount = calculateNetCollectedAmount(row[actualIdx], row[refundIdx]);
        totals[rProg] = (totals[rProg] || 0) + netAmount;
      }
    }

    return totals;
  }

  /**
   * Validates whether a proposed donation status transition is allowed (Milestone 2.4 Hardening)
   * Based on Section 2 State Transition Validation Matrix in docs/product/data-model.md
   */
  function isValidDonationStatusTransition(currentStatus, newStatus) {
    var from = String(currentStatus || '').trim().toUpperCase();
    var to = String(newStatus || '').trim().toUpperCase();

    if (!from || !to) return false;

    var validStatuses = [
      CONFIG.DONATION_STATUS.PENDING,
      CONFIG.DONATION_STATUS.PAID,
      CONFIG.DONATION_STATUS.PARTIAL,
      CONFIG.DONATION_STATUS.EXPIRED,
      CONFIG.DONATION_STATUS.CANCELLED,
      CONFIG.DONATION_STATUS.REFUNDED,
      CONFIG.DONATION_STATUS.IN_DOUBT
    ];

    if (validStatuses.indexOf(from) === -1 || validStatuses.indexOf(to) === -1) {
      return false;
    }

    if (from === to) return true; // Idempotent same-state

    var ALLOWED_TRANSITIONS = {
      'PENDING': ['PAID', 'PARTIAL', 'CANCELLED', 'EXPIRED', 'IN_DOUBT'],
      'PARTIAL': ['PAID', 'REFUNDED'],
      'PAID': ['REFUNDED'],
      'IN_DOUBT': ['CANCELLED', 'PAID'],
      'EXPIRED': ['IN_DOUBT'],
      'CANCELLED': [],
      'REFUNDED': []
    };

    var allowed = ALLOWED_TRANSITIONS[from];
    if (!allowed) return false;
    return allowed.indexOf(to) !== -1;
  }

  /**
   * Validates whether a proposed payment status transition is allowed (Milestone 2.4 Hardening)
   * Based on Section 2 State Transition Validation Matrix in docs/product/data-model.md
   */
  function isValidPaymentStatusTransition(currentStatus, newStatus) {
    var from = String(currentStatus || '').trim().toUpperCase();
    var to = String(newStatus || '').trim().toUpperCase();

    if (!from || !to) return false;

    var validStatuses = [
      CONFIG.PAYMENT_STATUS.INITIATED,
      CONFIG.PAYMENT_STATUS.PENDING,
      CONFIG.PAYMENT_STATUS.SUCCESS,
      CONFIG.PAYMENT_STATUS.FAILED,
      CONFIG.PAYMENT_STATUS.EXPIRED,
      CONFIG.PAYMENT_STATUS.REFUNDED
    ];

    if (validStatuses.indexOf(from) === -1 || validStatuses.indexOf(to) === -1) {
      return false;
    }

    if (from === to) return true; // Idempotent same-state

    var ALLOWED_TRANSITIONS = {
      'INITIATED': ['PENDING', 'FAILED', 'EXPIRED'],
      'PENDING': ['SUCCESS', 'FAILED', 'EXPIRED'],
      'SUCCESS': ['REFUNDED'],
      'FAILED': [],
      'EXPIRED': [],
      'REFUNDED': []
    };

    var allowed = ALLOWED_TRANSITIONS[from];
    if (!allowed) return false;
    return allowed.indexOf(to) !== -1;
  }

  /**
   * Validates and classifies financial amounts for actual received, refund, and optional target (Milestone 2.4.2)
   * Enforces 100% consistency with calculateNetCollectedAmount via shared parseAndValidateFinancialPair.
   * Pure function: does NOT mutate data.
   */
  function validateFinancialAmounts(actualReceived, refundedAmount, targetAmount) {
    var pair = parseAndValidateFinancialPair(actualReceived, refundedAmount);
    if (!pair.valid) {
      var errType = (pair.error === 'REFUND_EXCEEDS_RECEIVED') ? 'REFUND_EXCEEDS_RECEIVED' : 'INVALID_NUMERIC_OR_NEGATIVE';
      var msg = (pair.error === 'REFUND_EXCEEDS_RECEIVED')
        ? 'Nilai refund (' + pair.raw_refund + ') tidak boleh melebihi jumlah yang diterima (' + pair.raw_received + ').'
        : 'Nominal aktual diterima dan refund harus berupa angka non-negatif yang valid (bukan null, boolean, empty, NaN, Infinity, atau negatif).';
      return {
        valid: false,
        error: errType,
        message: msg,
        details: pair
      };
    }

    var target = null;
    if (targetAmount !== null && targetAmount !== undefined && targetAmount !== '') {
      if (typeof targetAmount === 'boolean') {
        return {
          valid: false,
          error: 'INVALID_NUMERIC_OR_NEGATIVE',
          message: 'Nominal target tidak boleh berupa boolean.'
        };
      }
      var numTarget = Number(targetAmount);
      if (isNaN(numTarget) || !isFinite(numTarget) || numTarget < 0) {
        return {
          valid: false,
          error: 'INVALID_NUMERIC_OR_NEGATIVE',
          message: 'Nominal target harus berupa angka non-negatif yang valid.'
        };
      }
      target = numTarget;
    }

    var result = {
      valid: true,
      classification: pair.classification,
      actual_received: pair.received,
      refunded: pair.refund,
      net_amount: pair.net_amount
    };
    if (target !== null) {
      result.target_amount = target;
      result.is_underpaid = (pair.received < target);
      result.is_overpaid = (pair.received > target);
    }
    return result;
  }

  /**
   * Validates semantic compatibility between donation status and payment status (Milestone 2.4.1)
   * Reconciles the distinct enums:
   * Donations: PENDING, PAID, PARTIAL, EXPIRED, CANCELLED, REFUNDED, IN_DOUBT
   * Payments:  INITIATED, PENDING, SUCCESS, FAILED, EXPIRED, REFUNDED
   */
  function isConsistentDonationPaymentStatus(donationStatus, paymentStatus) {
    var d = String(donationStatus || '').trim().toUpperCase();
    var p = String(paymentStatus || '').trim().toUpperCase();

    if (!d || !p) return false;

    var validDonationStatuses = [
      CONFIG.DONATION_STATUS.PENDING,
      CONFIG.DONATION_STATUS.PAID,
      CONFIG.DONATION_STATUS.PARTIAL,
      CONFIG.DONATION_STATUS.EXPIRED,
      CONFIG.DONATION_STATUS.CANCELLED,
      CONFIG.DONATION_STATUS.REFUNDED,
      CONFIG.DONATION_STATUS.IN_DOUBT
    ];
    var validPaymentStatuses = [
      CONFIG.PAYMENT_STATUS.INITIATED,
      CONFIG.PAYMENT_STATUS.PENDING,
      CONFIG.PAYMENT_STATUS.SUCCESS,
      CONFIG.PAYMENT_STATUS.FAILED,
      CONFIG.PAYMENT_STATUS.EXPIRED,
      CONFIG.PAYMENT_STATUS.REFUNDED
    ];

    if (validDonationStatuses.indexOf(d) === -1 || validPaymentStatuses.indexOf(p) === -1) {
      return false;
    }

    switch (d) {
      case CONFIG.DONATION_STATUS.PENDING:
        // Order waiting for payment transfer: payment is either INITIATED or PENDING
        return (p === CONFIG.PAYMENT_STATUS.INITIATED || p === CONFIG.PAYMENT_STATUS.PENDING);

      case CONFIG.DONATION_STATUS.PAID:
        // Donation marked paid: payment must be SUCCESS
        return (p === CONFIG.PAYMENT_STATUS.SUCCESS);

      case CONFIG.DONATION_STATUS.PARTIAL:
        // Donation partially paid: payment is SUCCESS (funds captured) or PENDING (awaiting remainder)
        return (p === CONFIG.PAYMENT_STATUS.SUCCESS || p === CONFIG.PAYMENT_STATUS.PENDING);

      case CONFIG.DONATION_STATUS.CANCELLED:
        // Donation cancelled: payment is FAILED, EXPIRED, or INITIATED (cancelled before payment attempt)
        // Strictly NEVER SUCCESS or REFUNDED
        return (p === CONFIG.PAYMENT_STATUS.FAILED || p === CONFIG.PAYMENT_STATUS.EXPIRED || p === CONFIG.PAYMENT_STATUS.INITIATED);

      case CONFIG.DONATION_STATUS.EXPIRED:
        // Donation expired: payment is EXPIRED or FAILED
        // Strictly NEVER SUCCESS, INITIATED, PENDING, or REFUNDED
        return (p === CONFIG.PAYMENT_STATUS.EXPIRED || p === CONFIG.PAYMENT_STATUS.FAILED);

      case CONFIG.DONATION_STATUS.REFUNDED:
        // Donation refunded: payment must be REFUNDED
        return (p === CONFIG.PAYMENT_STATUS.REFUNDED);

      case CONFIG.DONATION_STATUS.IN_DOUBT:
        // IN_DOUBT occurs when payment creation failed, compensating rollback failed,
        // or a late gateway settlement arrived after EXPIRED requiring manual review.
        // Payment is FAILED, INITIATED, PENDING, or EXPIRED awaiting manual resolution.
        // It is strictly NEVER SUCCESS or REFUNDED.
        return (
          p === CONFIG.PAYMENT_STATUS.FAILED ||
          p === CONFIG.PAYMENT_STATUS.INITIATED ||
          p === CONFIG.PAYMENT_STATUS.PENDING ||
          p === CONFIG.PAYMENT_STATUS.EXPIRED
        );

      default:
        return false;
    }
  }

  /**
   * Check if unique code is in retention window (T-1 & Milestone 2.1.2)
   * 1. PENDING, EXPIRED, CANCELLED: locked for at least 48 hours since created_at.
   * 2. PAID and PARTIAL: locked for 30 days strictly since paid_at (NOT updated_at).
   * 3. REFUNDED: locked for 30 days based on explicit refunded_at (fallback: paid_at, created_at).
   * 4. CANCELLED is NEVER freed immediately.
   * 5. Invalid or missing timestamp -> fail-safe: return true (locked).
   * 6. nowMs parameter allows deterministic boundary testing.
   */
  function isUniqueCodeInRetentionWindow(baseAmount, code, retentionDays, env, nowMs) {
    if (!code) return false;
    var ss = getTargetSpreadsheet(env);
    var donationSheet = ss.getSheetByName(CONFIG.SHEETS.DONATIONS);
    if (!donationSheet || donationSheet.getLastRow() <= 1) return false;

    var cols = getTableColumns(CONFIG.SHEETS.DONATIONS);
    var targetIdx = cols.indexOf('target_amount');
    var codeIdx = cols.indexOf('unique_code');
    var statusIdx = cols.indexOf('status');
    var createdIdx = cols.indexOf('created_at');
    var paidAtIdx = cols.indexOf('paid_at');
    var refundedAtIdx = cols.indexOf('refunded_at');

    var rows = donationSheet.getRange(2, 1, donationSheet.getLastRow() - 1, cols.length).getValues();
    var currentMs = (typeof nowMs === 'number' && !isNaN(nowMs)) ? nowMs : Date.now();

    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var rCode = Number(row[codeIdx]);
      if (rCode !== Number(code)) {
        continue;
      }

      var rAmount = Number(row[targetIdx]);
      if (baseAmount !== undefined && baseAmount !== null && Number(baseAmount) !== rAmount) {
        continue;
      }

      var rStatus = String(row[statusIdx]).trim().toUpperCase();
      var lockDurationMs = 0;
      var timeFieldVal = '';

      if (rStatus === CONFIG.DONATION_STATUS.PENDING ||
          rStatus === CONFIG.DONATION_STATUS.EXPIRED ||
          rStatus === CONFIG.DONATION_STATUS.CANCELLED ||
          rStatus === CONFIG.DONATION_STATUS.IN_DOUBT) {
        // T-1 Aturan 1: PENDING, EXPIRED, CANCELLED, IN_DOUBT terkunci minimal 48 jam sejak created_at
        lockDurationMs = 48 * 60 * 60 * 1000;
        timeFieldVal = row[createdIdx];
      } else if (rStatus === CONFIG.DONATION_STATUS.PAID ||
                 rStatus === CONFIG.DONATION_STATUS.PARTIAL) {
        // T-1 Aturan 2: PAID dan PARTIAL WAJIB menggunakan paid_at sebagai awal retensi 30 hari.
        // Dilarang memakai updated_at!
        var paidDays = retentionDays || CONFIG.UNIQUE_CODE.RETENTION_DAYS || 30;
        lockDurationMs = paidDays * 24 * 60 * 60 * 1000;
        timeFieldVal = (paidAtIdx !== -1) ? row[paidAtIdx] : '';
      } else if (rStatus === CONFIG.DONATION_STATUS.REFUNDED) {
        // Milestone 2.1.4: Retensi 30 hari REFUNDED wajib menggunakan refunded_at eksplisit.
        // Dilarang menganggap created_at atau paid_at sebagai waktu refund karena berisiko
        // membebaskan kode terlalu cepat (premature release).
        // Jika refunded_at kosong atau invalid, fail-safe: kode tetap terkunci.
        var refDays = retentionDays || CONFIG.UNIQUE_CODE.RETENTION_DAYS || 30;
        lockDurationMs = refDays * 24 * 60 * 60 * 1000;
        timeFieldVal = (refundedAtIdx !== -1) ? row[refundedAtIdx] : '';
      } else {
        // Status tidak dikenal: fail-safe kunci minimal 48 jam
        lockDurationMs = 48 * 60 * 60 * 1000;
        timeFieldVal = row[createdIdx];
      }

      // T-1 Aturan 5: Jika timestamp tidak valid atau tidak tersedia -> fail-safe lock
      if (!timeFieldVal) {
        return true;
      }
      var timeMs = new Date(timeFieldVal).getTime();
      if (isNaN(timeMs)) {
        return true;
      }

      // Periksa apakah masih dalam jendela lockout/retensi
      if (currentMs - timeMs < lockDurationMs) {
        return true;
      }
    }

    return false;
  }

  /**
   * Message Doa Sanitization, Validation & Privacy Control (Ketentuan 4)
   * Validates length, checks for sensitive PII (emails/phone numbers), and controls public visibility.
   */
  function sanitizeAndValidateMessageDoa(messageDoa, isMessagePublic) {
    if (!messageDoa || typeof messageDoa !== 'string') {
      return {
        message_doa: '',
        is_message_public: false,
        message_moderation_status: CONFIG.MESSAGE_MODERATION_STATUS.APPROVED,
        valid: true,
        contains_pii: false
      };
    }

    var clean = messageDoa.trim();
    if (clean.length > 200) {
      return {
        message_doa: clean.substring(0, 200),
        is_message_public: false,
        message_moderation_status: CONFIG.MESSAGE_MODERATION_STATUS.REJECTED,
        valid: false,
        error: 'Pesan doa melebihi batas maksimal 200 karakter.'
      };
    }

    var phoneRegex = /(\+62|62|08)[0-9]{8,12}/g;
    var emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

    var containsPii = phoneRegex.test(clean) || emailRegex.test(clean);
    var moderationStatus = CONFIG.MESSAGE_MODERATION_STATUS.APPROVED;
    var publicFlag = (isMessagePublic === true || isMessagePublic === 'TRUE');

    if (containsPii) {
      // If prayer contains raw contact info, hold for moderation and set private
      moderationStatus = CONFIG.MESSAGE_MODERATION_STATUS.PENDING_REVIEW;
      publicFlag = false;
    }

    return {
      message_doa: clean,
      is_message_public: publicFlag,
      message_moderation_status: moderationStatus,
      valid: true,
      contains_pii: containsPii
    };
  }

  return {
    setupDatabase: setupDatabase,
    setupExtendedDatabase: setupExtendedDatabase,
    saveTransaction: saveTransaction,
    logProcessing: logProcessing,
    transactionExists: transactionExists,
    messageExists: messageExists,
    processingLogExists: processingLogExists,
    getProcessedMessageIdSet: getProcessedMessageIdSet,
    getMessageLatestStatus: getMessageLatestStatus,
    getUnresolvedReviewQueue: getUnresolvedReviewQueue,
    getTransactions: getTransactions,
    getBankConfigurations: getBankConfigurations,
    updateTransactionStatus: updateTransactionStatus,
    getDashboardSummary: getDashboardSummary,
    getPublicAggregateStats: getPublicAggregateStats,
    updateDailySummary: updateDailySummary,
    // Phase 2 Milestone 2.1 additions:
    getTableColumns: getTableColumns,
    findRecordById: findRecordById,
    findRecordByIndex: findRecordByIndex,
    appendRecord: appendRecord,
    updateRecordById: updateRecordById,
    logAudit: logAudit,
    flushPendingAudits: flushPendingAudits,
    calculateNetCollectedAmount: calculateNetCollectedAmount,
    parseAndValidateFinancialPair: parseAndValidateFinancialPair,
    getProgramCollectedTotal: getProgramCollectedTotal,
    getAllProgramsCollectedTotals: getAllProgramsCollectedTotals,
    isUniqueCodeInRetentionWindow: isUniqueCodeInRetentionWindow,
    sanitizeAndValidateMessageDoa: sanitizeAndValidateMessageDoa,
    isValidDonationStatusTransition: isValidDonationStatusTransition,
    isValidPaymentStatusTransition: isValidPaymentStatusTransition,
    validateFinancialAmounts: validateFinancialAmounts,
    isConsistentDonationPaymentStatus: isConsistentDonationPaymentStatus,
    COLUMNS: {
      TRANSACTIONS: TRANSACTION_COLUMNS,
      BANK_CONFIG: BANK_CONFIG_COLUMNS,
      DAILY_SUMMARY: DAILY_SUMMARY_COLUMNS,
      PROCESSING_LOGS: PROCESSING_LOGS_COLUMNS,
      SCHOLARSHIP_PROGRAMS: SCHOLARSHIP_PROGRAM_COLUMNS,
      DONORS: DONOR_COLUMNS,
      DONATIONS: DONATION_COLUMNS,
      PAYMENTS: PAYMENT_COLUMNS,
      AUDIT_LOGS: AUDIT_LOG_COLUMNS,
      USERS: USER_COLUMNS,
      USER_ROLES: USER_ROLE_COLUMNS
    }
  };
})();
