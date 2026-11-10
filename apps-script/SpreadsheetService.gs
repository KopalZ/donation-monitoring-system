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
    'source_message_id'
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
        (entry.subject_sanitized || '').substring(0, 100),
        entry.email_classification || CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        entry.decision_action || CONFIG.LOG_ACTION.FLAGGED_REVIEW,
        (entry.reason || '').substring(0, 200),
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
   * Save a verified or parsed transaction into the Transactions sheet
   */
  function saveTransaction(tx, env) {
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    if (!sheet) {
      setupDatabase(env);
      sheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    }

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
      tx.source_message_id || ''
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
        source_message_id: String(row[11])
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
  function updateTransactionStatus(transactionId, newStatus, env) {
    var validStatuses = [
      CONFIG.VERIFICATION_STATUS.UNVERIFIED,
      CONFIG.VERIFICATION_STATUS.VERIFIED,
      CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
      CONFIG.VERIFICATION_STATUS.REJECTED
    ];

    if (validStatuses.indexOf(newStatus) === -1) {
      return { success: false, message: 'Status tidak valid: ' + newStatus };
    }

    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
    if (!sheet || sheet.getLastRow() <= 1) {
      return { success: false, message: 'Data transaksi kosong.' };
    }

    var ids = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (String(ids[i][0]).trim() === String(transactionId).trim()) {
        var row = i + 2;
        sheet.getRange(row, 10).setValue(newStatus);
        return {
          success: true,
          transaction_id: transactionId,
          new_status: newStatus
        };
      }
    }

    return { success: false, message: 'Transaksi tidak ditemukan: ' + transactionId };
  }

  /**
   * Compute comprehensive dashboard metrics
   */
  function getDashboardSummary(env) {
    var transactions = getTransactions({ limit: 1000 }, env);
    var bankConfigs = getBankConfigurations(env);
    
    var totalAccumulated = 0;
    var donationsToday = 0;
    var totalIncomingCount = 0;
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
      var amt = Number(tx.amount) || 0;
      var txDate = tx.transaction_date ? tx.transaction_date.split('T')[0] : todayStr;
      var txMonth = txDate.substring(0, 7);

      if (statusCounts[tx.verification_status] !== undefined) {
        statusCounts[tx.verification_status]++;
      }

      if (isCredit && tx.verification_status !== CONFIG.VERIFICATION_STATUS.REJECTED) {
        totalAccumulated += amt;
        totalIncomingCount++;

        if (txDate === todayStr) {
          donationsToday += amt;
        }

        var b = (tx.bank || '').toUpperCase();
        if (b.indexOf('JAGO') !== -1) b = 'JAGO';
        if (bankBreakdown[b] !== undefined) {
          bankBreakdown[b] += amt;
        } else {
          bankBreakdown.OTHER += amt;
        }

        dailyTotals[txDate] = (dailyTotals[txDate] || 0) + amt;
        monthlyTotals[txMonth] = (monthlyTotals[txMonth] || 0) + amt;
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

  return {
    setupDatabase: setupDatabase,
    saveTransaction: saveTransaction,
    logProcessing: logProcessing,
    transactionExists: transactionExists,
    messageExists: messageExists,
    getTransactions: getTransactions,
    getBankConfigurations: getBankConfigurations,
    updateTransactionStatus: updateTransactionStatus,
    getDashboardSummary: getDashboardSummary,
    getPublicAggregateStats: getPublicAggregateStats,
    updateDailySummary: updateDailySummary
  };
})();
