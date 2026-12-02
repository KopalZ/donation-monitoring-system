/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * TransactionService.gs - Validation, Deduplication, Audit Logging & Pipeline
 * ============================================================================
 */

var TransactionService = (function() {

  var ALLOWED_BANKS = ['BRI', 'JAGO', 'BCA', 'MANDIRI', 'BNI', 'BSI'];

  /**
   * Normalize bank name string into standard canonical representation
   */
  function normalizeBankName(bank) {
    if (!bank) return 'UNKNOWN';
    var b = String(bank).trim().toUpperCase();
    if (b.indexOf('JAGO') !== -1) return 'Bank Jago';
    if (b.indexOf('BRI') !== -1) return 'BRI';
    if (b.indexOf('BCA') !== -1) return 'BCA';
    if (b.indexOf('MANDIRI') !== -1 || b.indexOf('MDR') !== -1) return 'Mandiri';
    if (b.indexOf('BNI') !== -1) return 'BNI';
    if (b.indexOf('BSI') !== -1 || b.indexOf('SYARIAH') !== -1) return 'BSI';
    return bank.trim();
  }

  /**
   * Validate incoming transaction payload
   */
  function validateTransactionPayload(payload) {
    var errors = [];

    if (!payload) {
      return { valid: false, errors: ['Payload cannot be empty'] };
    }

    // 1. Bank validation
    if (!payload.bank || typeof payload.bank !== 'string') {
      errors.push('Bank name is required');
    } else {
      var normBank = normalizeBankName(payload.bank);
      var code = normBank.toUpperCase().replace(/\s+/g, '');
      if (code.indexOf('JAGO') !== -1) code = 'JAGO';

      if (ALLOWED_BANKS.indexOf(code) === -1) {
        errors.push('Unsupported bank: ' + payload.bank + '. Allowed banks: ' + ALLOWED_BANKS.join(', '));
      }
    }

    // 2. Amount validation
    var amount = Number(payload.amount);
    if (isNaN(amount) || amount <= 0) {
      errors.push('Amount must be a positive numeric value greater than zero');
    }

    // 3. Transaction Type validation
    var txType = (payload.transaction_type || '').toUpperCase();
    if (txType !== CONFIG.TRANSACTION_TYPE.CREDIT && txType !== CONFIG.TRANSACTION_TYPE.DEBIT) {
      errors.push('Transaction type must be either CREDIT or DEBIT');
    }

    return {
      valid: errors.length === 0,
      errors: errors
    };
  }

  /**
   * Process and save a transaction into the system
   */
  function processTransaction(rawTx, source, env) {
    var startTime = Date.now();
    source = source || rawTx.source || CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO;

    // Check 1: Non-transaction filter (do not record as transaction)
    if (rawTx.classification === CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION) {
      SpreadsheetService.logProcessing({
        environment: env,
        source_message_id: rawTx.source_message_id || '',
        bank_detected: rawTx.bank || 'UNKNOWN',
        subject_sanitized: rawTx.subject || rawTx.description || '',
        email_classification: CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION,
        decision_action: CONFIG.LOG_ACTION.IGNORED,
        reason: rawTx.reason || 'Email non-transaksi (promo/keamanan/info akun)',
        execution_time_ms: Date.now() - startTime
      }, env);

      return {
        success: true,
        ignored: true,
        processing_status: CONFIG.PROCESSING_STATUS.IGNORED,
        message: 'Non-transaction notification ignored.'
      };
    }

    // Check 2: Transaction failed filter (do not record as donation)
    if (rawTx.classification === CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_FAILED) {
      SpreadsheetService.logProcessing({
        environment: env,
        source_message_id: rawTx.source_message_id || '',
        bank_detected: rawTx.bank || 'UNKNOWN',
        subject_sanitized: rawTx.subject || rawTx.description || '',
        email_classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_FAILED,
        decision_action: CONFIG.LOG_ACTION.REJECTED,
        reason: rawTx.reason || 'Transaksi berstatus gagal menurut mutasi bank',
        execution_time_ms: Date.now() - startTime
      }, env);

      return {
        success: false,
        failed: true,
        processing_status: CONFIG.PROCESSING_STATUS.FAILED,
        message: 'Transaction failed at bank level.'
      };
    }

    // Validate payload
    var validation = validateTransactionPayload(rawTx);
    if (!validation.valid) {
      SpreadsheetService.logProcessing({
        environment: env,
        source_message_id: rawTx.source_message_id || '',
        bank_detected: rawTx.bank || 'UNKNOWN',
        subject_sanitized: rawTx.description || '',
        email_classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        decision_action: CONFIG.LOG_ACTION.REJECTED,
        reason: 'Validasi gagal: ' + validation.errors.join('; '),
        execution_time_ms: Date.now() - startTime
      }, env);

      return {
        success: false,
        processing_status: CONFIG.PROCESSING_STATUS.FAILED,
        errors: validation.errors
      };
    }

    var normBank = normalizeBankName(rawTx.bank);
    var normAmount = Math.round(Number(rawTx.amount));
    var normType = (rawTx.transaction_type || CONFIG.TRANSACTION_TYPE.CREDIT).toUpperCase();

    // Description is always masked before persistence/logging.
    var safeDescription = maskSensitiveText(rawTx.description || 'Transaksi Beasiswa IKA UPI', 200);

    // Category resolution: explicit value wins; otherwise classify from type+text.
    // An explicitly SUPPLIED but invalid/unrecognized category is treated as
    // UNCATEGORIZED + NEEDS_REVIEW (never silently re-classified to DONATION).
    var hasExplicitCategory = rawTx.transaction_category !== undefined &&
      rawTx.transaction_category !== null &&
      String(rawTx.transaction_category).trim() !== '';
    var explicitCategory = normalizeTransactionCategory(rawTx.transaction_category);
    var invalidExplicitCategory = hasExplicitCategory && explicitCategory === '';
    var normCategory = explicitCategory || classifyTransactionCategory(normType, safeDescription, rawTx.subject || '');

    if (invalidExplicitCategory) {
      normCategory = CONFIG.TRANSACTION_CATEGORY.UNCATEGORIZED;
    } else if (normType === CONFIG.TRANSACTION_TYPE.DEBIT && normCategory === CONFIG.TRANSACTION_CATEGORY.DONATION) {
      // DEBIT must never be categorized as DONATION
      normCategory = classifyTransactionCategory(normType, safeDescription, rawTx.subject || '');
    } else if (source === CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO) {
      // Sprint 3.3.3.5: Unreconciled GMAIL_AUTO CREDIT must stay TRANSFER_IN (or non-donation category)
      // even if subject/description contains donation keywords or parser hints.
      if (normCategory === CONFIG.TRANSACTION_CATEGORY.DONATION && !String(rawTx.matched_payment_id || '').trim()) {
        normCategory = CONFIG.TRANSACTION_CATEGORY.TRANSFER_IN;
      }
    } else if (!explicitCategory && normType === CONFIG.TRANSACTION_TYPE.CREDIT &&
        (source === CONFIG.TRANSACTION_SOURCE.WEBHOOK_SIMULATION ||
         source === CONFIG.TRANSACTION_SOURCE.MANUAL_INPUT)) {
      // The manual donation form and webhook simulation are explicit donation
      // intents, so a CREDIT from those sources defaults to DONATION.
      normCategory = CONFIG.TRANSACTION_CATEGORY.DONATION;
    }

    // Generate deterministic or safe ID if not present
    var txId = rawTx.transaction_id;
    if (!txId) {
      txId = buildDeterministicTransactionId(normBank, rawTx.transaction_date, normAmount, safeDescription);
    }

    // Deduplication Check 1: By transaction_id
    if (SpreadsheetService.transactionExists(txId, env)) {
      Logger.log('Deduplication: Transaction ID already exists: ' + txId);
      SpreadsheetService.logProcessing({
        environment: env,
        source_message_id: rawTx.source_message_id || '',
        bank_detected: normBank,
        subject_sanitized: safeDescription,
        email_classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
        decision_action: CONFIG.LOG_ACTION.DUPLICATE_SKIPPED,
        reason: 'ID transaksi ganda (' + txId + ')',
        execution_time_ms: Date.now() - startTime
      }, env);

      return {
        success: true,
        duplicate: true,
        processing_status: CONFIG.PROCESSING_STATUS.DUPLICATE,
        transaction_id: txId,
        message: 'Transaction already recorded. Skipped to prevent duplicate.'
      };
    }

    // Deduplication Check 2: By source_message_id (Gmail message ID)
    if (rawTx.source_message_id && SpreadsheetService.messageExists(rawTx.source_message_id, env)) {
      Logger.log('Deduplication: Gmail message ID already exists: ' + rawTx.source_message_id);
      SpreadsheetService.logProcessing({
        environment: env,
        source_message_id: rawTx.source_message_id,
        bank_detected: normBank,
        subject_sanitized: safeDescription,
        email_classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
        decision_action: CONFIG.LOG_ACTION.DUPLICATE_SKIPPED,
        reason: 'ID pesan email ganda (' + rawTx.source_message_id + ')',
        execution_time_ms: Date.now() - startTime
      }, env);

      return {
        success: true,
        duplicate: true,
        processing_status: CONFIG.PROCESSING_STATUS.DUPLICATE,
        transaction_id: txId,
        message: 'Email notification already processed. Skipped.'
      };
    }

    // Prepare normalized entity
    var transaction = {
      transaction_id: txId,
      bank: normBank,
      transaction_date: rawTx.transaction_date || new Date().toISOString(),
      received_at: rawTx.received_at || new Date().toISOString(),
      transaction_type: normType,
      transaction_category: normCategory,
      amount: normAmount,
      description: safeDescription,
      account_alias: maskSensitiveText(rawTx.account_alias || (normBank + '-ACCOUNT'), 60),
      source: source,
      verification_status: invalidExplicitCategory
        ? CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW
        : (rawTx.verification_status || CONFIG.VERIFICATION_STATUS.UNVERIFIED),
      processing_status: CONFIG.PROCESSING_STATUS.PROCESSED,
      source_message_id: rawTx.source_message_id || '',
      matched_payment_id: rawTx.matched_payment_id ? String(rawTx.matched_payment_id).trim() : ''
    };

    // Save to Google Sheets
    var saveResult = SpreadsheetService.saveTransaction(transaction, env);

    // Write audit log to Processing Logs
    SpreadsheetService.logProcessing({
      environment: env,
      source_message_id: rawTx.source_message_id || '',
      bank_detected: normBank,
      subject_sanitized: safeDescription,
      email_classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      decision_action: CONFIG.LOG_ACTION.RECORDED,
      reason: 'Transaksi valid berhasil disimpan',
      execution_time_ms: Date.now() - startTime
    }, env);

    // Operational management alert: only explicit DONATION category, PRODUCTION only
    // (NotificationService enforces the environment guard fail-closed).
    // DEBIT, non-donation CREDIT, duplicates, ignored, and failed transactions
    // never trigger a success notification.
    if (transaction.transaction_category === CONFIG.TRANSACTION_CATEGORY.DONATION) {
      try {
        NotificationService.notifyIncomingDonation(transaction, env);
      } catch (notifyErr) {
        Logger.log('Notification error: ' + notifyErr.message);
      }
    }

    // Experimental opt-in test notification (TEST/STAGING only, default OFF).
    // Runs only after a successful save; duplicates/failures never reach here.
    try {
      if (typeof NotificationService.notifyTestTransactionSummary === 'function') {
        NotificationService.notifyTestTransactionSummary(transaction, env);
      }
    } catch (testNotifyErr) {
      Logger.log('Test notification error: ' + testNotifyErr.message);
    }

    return {
      success: true,
      duplicate: false,
      processing_status: CONFIG.PROCESSING_STATUS.PROCESSED,
      transaction: transaction,
      message: 'Transaction successfully processed and saved.'
    };
  }

  return {
    validateTransactionPayload: validateTransactionPayload,
    processTransaction: processTransaction,
    normalizeBankName: normalizeBankName
  };
})();
