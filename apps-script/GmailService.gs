/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * GmailService.gs - Gmail Polling, Context Detection & Label Management
 * ============================================================================
 */

var GmailService = (function() {

  /**
   * Helper: Ensure required Gmail labels exist for persistent tracking
   */
  function getOrCreateLabel(labelName) {
    var label = GmailApp.getUserLabelByName(labelName);
    if (!label) {
      try {
        label = GmailApp.createLabel(labelName);
      } catch (e) {
        Logger.log('Could not create label ' + labelName + ': ' + e.message);
      }
    }
    return label;
  }

  /**
   * Main routine to scan and process bank notification emails
   * Triggered by Time-Driven Trigger
   */
  function processBankEmails() {
    Logger.log('Memulai pengecekan email perbankan di Gmail...');
    var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV;

    var processedLabel = getOrCreateLabel(CONFIG.GMAIL_LABELS.PROCESSED);
    var reviewLabel = getOrCreateLabel(CONFIG.GMAIL_LABELS.REVIEW);
    var nonTxLabel = getOrCreateLabel(CONFIG.GMAIL_LABELS.NON_TRANSACTION);
    var failedLabel = getOrCreateLabel(CONFIG.GMAIL_LABELS.FAILED);

    var query = CONFIG.GMAIL_QUERY;
    var threads = GmailApp.search(query, 0, 20); // Process up to 20 recent threads per run

    var results = {
      threads_checked: threads.length,
      processed: 0,
      duplicates: 0,
      ignored_non_tx: 0,
      failed_tx: 0,
      needs_review: 0,
      errors: 0
    };

    for (var i = 0; i < threads.length; i++) {
      var thread = threads[i];
      var messages = thread.getMessages();

      for (var j = 0; j < messages.length; j++) {
        var msg = messages[j];

        if (!msg.isUnread()) {
          continue;
        }

        var msgId = msg.getId();
        var sender = msg.getFrom();
        var subject = msg.getSubject();
        var body = msg.getPlainBody() || msg.getBody();

        Logger.log('Menganalisis pesan: ' + subject + ' dari ' + sender);

        // Check if message ID is already registered in Spreadsheet (Deduplication)
        if (SpreadsheetService.messageExists(msgId, env)) {
          Logger.log('Pesan sudah pernah diproses sebelumnya (ID: ' + msgId + ')');
          msg.markRead();
          if (processedLabel) thread.addLabel(processedLabel);
          results.duplicates++;
          continue;
        }

        // Parse email using BankParsers router with context-aware structural matching
        var parsed = BankParsers.parseBankEmail(sender, subject, body);

        // Case A: Non-transaction email (Promo / Security Alert / Newsletter)
        if (parsed.classification === CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION) {
          Logger.log('Email diklasifikasikan sebagai NON_TRANSACTION. Diabaikan.');
          TransactionService.processTransaction({
            classification: CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION,
            bank: parsed.bank,
            source_message_id: msgId,
            subject: subject,
            reason: parsed.reason
          }, CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO, env);

          msg.markRead();
          if (nonTxLabel) thread.addLabel(nonTxLabel);
          results.ignored_non_tx++;
          continue;
        }

        // Case B: Failed transaction at bank level
        if (parsed.classification === CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_FAILED) {
          Logger.log('Transaksi berstatus GAGAL menurut mutasi bank.');
          TransactionService.processTransaction({
            classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_FAILED,
            bank: parsed.bank,
            source_message_id: msgId,
            subject: subject,
            reason: parsed.reason
          }, CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO, env);

          msg.markRead();
          if (failedLabel) thread.addLabel(failedLabel);
          results.failed_tx++;
          continue;
        }

        // Case C: Format unknown or flagged as NEEDS_REVIEW
        if (parsed.classification === CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT ||
            parsed.status === CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW) {
          Logger.log('Format email tidak dikenali atau ambigu. Ditandai NEEDS_REVIEW.');
          
          var reviewTx = {
            transaction_id: 'REV-' + Date.now().toString().slice(-6),
            bank: parsed.bank || 'UNKNOWN',
            transaction_date: new Date().toISOString(),
            received_at: new Date().toISOString(),
            transaction_type: CONFIG.TRANSACTION_TYPE.CREDIT,
            amount: parsed.amount || 0,
            description: 'PERLU REVIEW: ' + subject,
            account_alias: 'UNKNOWN',
            source: CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO,
            verification_status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
            processing_status: CONFIG.PROCESSING_STATUS.NEEDS_REVIEW,
            source_message_id: msgId
          };

          SpreadsheetService.saveTransaction(reviewTx, env);
          SpreadsheetService.logProcessing({
            environment: env,
            source_message_id: msgId,
            bank_detected: parsed.bank || 'UNKNOWN',
            subject_sanitized: subject,
            email_classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
            decision_action: CONFIG.LOG_ACTION.FLAGGED_REVIEW,
            reason: parsed.reason || 'Format struktur pesan belum terdaftar',
            execution_time_ms: 0
          }, env);

          msg.markRead();
          if (reviewLabel) thread.addLabel(reviewLabel);
          results.needs_review++;
          continue;
        }

        // Case D: Valid Transaction (CREDIT or DEBIT)
        var txPayload = {
          transaction_id: parsed.transaction_id,
          bank: parsed.bank,
          transaction_date: parsed.transaction_date,
          received_at: new Date().toISOString(),
          transaction_type: parsed.transaction_type,
          amount: parsed.amount,
          description: parsed.description,
          account_alias: parsed.account_alias,
          source: CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO,
          verification_status: CONFIG.VERIFICATION_STATUS.UNVERIFIED,
          source_message_id: msgId
        };

        var processResult = TransactionService.processTransaction(txPayload, CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO, env);

        if (processResult.success) {
          msg.markRead();
          if (processedLabel) thread.addLabel(processedLabel);
          if (processResult.duplicate) {
            results.duplicates++;
          } else {
            results.processed++;
          }
        } else {
          results.errors++;
          Logger.log('Gagal memproses transaksi: ' + JSON.stringify(processResult.errors));
        }
      }
    }

    Logger.log('Selesai pengecekan email: ' + JSON.stringify(results));
    return results;
  }

  return {
    processBankEmails: processBankEmails,
    getOrCreateLabel: getOrCreateLabel
  };
})();
