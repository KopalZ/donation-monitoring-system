/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * GmailService.gs - Gmail Polling & Experimental Bank Email Pipeline
 *
 * READ-ONLY CONTRACT (Milestone 3.5.4):
 *   This service NEVER marks messages as read, archives, deletes, or labels
 *   bank emails. The original mailbox state must remain untouched. Duplicate
 *   prevention relies on persistent identifiers in the spreadsheet
 *   (source_message_id in Transactions and Processing Logs).
 * ============================================================================
 */

var GmailService = (function() {

  /**
   * Main routine to scan and process bank notification emails.
   * Triggered by Time-Driven Trigger. Read-only against Gmail.
   */
  function processBankEmails() {
    Logger.log('Memulai pengecekan email perbankan di Gmail...');
    var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV;

    // Bounded, sender-domain scoped query (never the whole inbox).
    var query = CONFIG.GMAIL_QUERY;
    var maxThreads = CONFIG.GMAIL_MAX_THREADS || 20;
    var threads = GmailApp.search(query, 0, maxThreads);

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
        var msgId = msg.getId();
        var sender = msg.getFrom();
        var subject = msg.getSubject();
        var body = msg.getPlainBody() || msg.getBody();

        Logger.log('Menganalisis pesan: ' + maskSensitiveText(subject, 80) + ' dari ' + maskSensitiveText(sender, 80));

        // Deduplication: already-saved transaction OR already-logged message.
        if (SpreadsheetService.messageExists(msgId, env) ||
            (typeof SpreadsheetService.processingLogExists === 'function' &&
             SpreadsheetService.processingLogExists(msgId, env))) {
          Logger.log('Pesan sudah pernah diproses sebelumnya (ID: ' + msgId + ')');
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
            subject: maskSensitiveText(subject, 120),
            reason: parsed.reason
          }, CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO, env);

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
            subject: maskSensitiveText(subject, 120),
            reason: parsed.reason
          }, CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO, env);

          results.failed_tx++;
          continue;
        }

        // Case C: Unknown / ambiguous format -> log only, never persist as CREDIT
        if (parsed.classification === CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT ||
            parsed.status === CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW) {
          Logger.log('Format email tidak dikenali atau ambigu. Dicatat sebagai NEEDS_REVIEW.');

          SpreadsheetService.logProcessing({
            environment: env,
            source_message_id: msgId,
            bank_detected: parsed.bank || 'UNKNOWN',
            subject_sanitized: maskSensitiveText(subject, 100),
            email_classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
            decision_action: CONFIG.LOG_ACTION.FLAGGED_REVIEW,
            reason: maskSensitiveText(parsed.reason || 'Format struktur pesan belum terdaftar', 200),
            execution_time_ms: 0
          }, env);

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
          transaction_category: parsed.transaction_category,
          amount: parsed.amount,
          description: parsed.description,
          account_alias: parsed.account_alias,
          source: CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO,
          verification_status: CONFIG.VERIFICATION_STATUS.UNVERIFIED,
          source_message_id: msgId
        };

        var processResult = TransactionService.processTransaction(txPayload, CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO, env);

        if (processResult.success) {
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
    processBankEmails: processBankEmails
  };
})();
