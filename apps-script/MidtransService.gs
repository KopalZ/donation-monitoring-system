/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 *
 * MidtransService.gs - Midtrans Payment Gateway Confirmation Handler
 * Milestone 3.5.5-B
 *
 * Receives validated payment notifications from the Netlify midtrans-webhook.js
 * BFF layer. Performs:
 *   1. Order lookup by order_id (= Payments.payment_number)
 *   2. Amount validation (gross_amount must match Payments.amount)
 *   3. Idempotency guard (Payments.external_reference_id dedup)
 *   4. Payment status downgrade protection (PAID cannot be reverted)
 *   5. Atomic update of Payments + Donations tabs under LockService
 *   6. Audit logging
 *
 * Strictly isolated from the bank-email pipeline (TransactionService,
 * WebhookService). Does NOT write to the Transactions tab.
 * Does NOT send emails (NotificationService handles that only in PRODUCTION).
 * ============================================================================
 */

var MidtransService = (function () {

  // ── Terminal payment statuses that cannot be reverted ─────────────────────
  var TERMINAL_PAYMENT_STATUSES = ['SUCCESS', 'REFUNDED'];
  var TERMINAL_DONATION_STATUSES = ['PAID', 'REFUNDED'];

  /**
   * Checks whether a current payment status is terminal (cannot be overwritten
   * by a later Midtrans notification — e.g. a pending arriving after settlement).
   */
  function isTerminalPaymentStatus(status) {
    return TERMINAL_PAYMENT_STATUSES.indexOf(String(status || '').toUpperCase()) !== -1;
  }

  function isTerminalDonationStatus(status) {
    return TERMINAL_DONATION_STATUSES.indexOf(String(status || '').toUpperCase()) !== -1;
  }

  /**
   * Normalize gross_amount: Midtrans sends it as a string like "500000.00".
   * Returns integer (IDR, no decimal).
   */
  function normalizeGrossAmount(raw) {
    if (raw === undefined || raw === null) return NaN;
    var n = parseFloat(String(raw).replace(/,/g, ''));
    if (isNaN(n)) return NaN;
    return Math.round(n);
  }

  /**
   * Core handler: validates and applies a confirmed Midtrans payment notification.
   *
   * @param {Object} payload - Already-validated Midtrans notification payload from BFF.
   *   Required fields:
   *     order_id, midtrans_transaction_id, gross_amount,
   *     mapped_payment_status, mapped_donation_status, mapped_action
   * @param {string} env - Environment from Script Properties (TEST/STAGING/PRODUCTION)
   * @returns {Object} Result object
   */
  function confirmPayment(payload, env) {
    // ── 1. Input validation ──────────────────────────────────────────────────
    if (!payload || typeof payload !== 'object') {
      return { success: false, error: 'INVALID_PAYLOAD', message: 'Payload tidak valid.' };
    }

    var orderId = String(payload.order_id || '').trim();
    var midtransTxId = String(payload.midtrans_transaction_id || '').trim();
    var mappedAction = String(payload.mapped_action || '').trim().toUpperCase();
    var mappedPaymentStatus = String(payload.mapped_payment_status || '').trim().toUpperCase();
    var mappedDonationStatus = String(payload.mapped_donation_status || '').trim().toUpperCase();
    var grossAmountNorm = normalizeGrossAmount(payload.gross_amount);

    if (!orderId) {
      return { success: false, error: 'MISSING_ORDER_ID', message: 'order_id wajib diisi.' };
    }
    if (!midtransTxId) {
      return { success: false, error: 'MISSING_MIDTRANS_TX_ID', message: 'midtrans_transaction_id wajib diisi.' };
    }
    if (isNaN(grossAmountNorm) || grossAmountNorm <= 0) {
      return { success: false, error: 'INVALID_GROSS_AMOUNT', message: 'gross_amount tidak valid.' };
    }
    if (['CONFIRM', 'PENDING', 'CANCEL'].indexOf(mappedAction) === -1) {
      return { success: false, error: 'INVALID_ACTION', message: 'mapped_action tidak dikenal: ' + mappedAction };
    }

    // ── 2. Lookup Payment record by payment_number (= order_id) ─────────────
    // We search the Payments sheet for the record where payment_number = order_id.
    // payment_number is at column index 2 (0-based) in PAYMENT_COLUMNS.
    var paymentRecord = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 2, orderId, env);
    if (!paymentRecord) {
      paymentRecord = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, orderId, env);
    }
    if (!paymentRecord && orderId.indexOf('-') !== -1) {
      paymentRecord = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 2, orderId.replace(/-/g, '/'), env);
    }
    if (!paymentRecord && orderId.indexOf('/') !== -1) {
      paymentRecord = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 2, orderId.replace(/\//g, '-'), env);
    }

    if (!paymentRecord) {
      return {
        success: false,
        error: 'ORDER_NOT_FOUND',
        message: 'Pesanan dengan order_id "' + orderId + '" tidak ditemukan di sistem.'
      };
    }

    // ── 3. Amount validation ─────────────────────────────────────────────────
    var expectedAmount = Math.round(Number(paymentRecord.amount) || 0);
    if (grossAmountNorm !== expectedAmount) {
      Logger.log('MidtransService: Amount mismatch for ' + orderId +
        '. Expected ' + expectedAmount + ', got ' + grossAmountNorm);
      return {
        success: false,
        error: 'AMOUNT_MISMATCH',
        message: 'Nominal pembayaran tidak sesuai. Expected: ' + expectedAmount +
          ', Received: ' + grossAmountNorm
      };
    }

    // ── 4. Idempotency: check if Midtrans transaction_id already processed ───
    // external_reference_id stores the Midtrans transaction_id after first confirmation.
    var existingRef = String(paymentRecord.external_reference_id || '').trim();
    if (existingRef && existingRef === midtransTxId) {
      Logger.log('MidtransService: Duplicate notification for Midtrans tx ' + midtransTxId);
      return {
        success: true,
        duplicate: true,
        message: 'Notifikasi duplikat — transaksi Midtrans ' + midtransTxId + ' sudah diproses sebelumnya.',
        order_id: orderId
      };
    }

    // ── 5. Payment status downgrade protection ───────────────────────────────
    var currentPaymentStatus = String(paymentRecord.status || '').trim().toUpperCase();
    if (isTerminalPaymentStatus(currentPaymentStatus)) {
      Logger.log('MidtransService: Ignoring notification for terminal payment ' + orderId +
        ' (current: ' + currentPaymentStatus + ', incoming: ' + mappedPaymentStatus + ')');
      return {
        success: true,
        skipped: true,
        message: 'Status pembayaran sudah terminal (' + currentPaymentStatus + '). Notifikasi diabaikan.',
        order_id: orderId
      };
    }

    // ── 6. Lookup associated Donation record ─────────────────────────────────
    var donationId = String(paymentRecord.donation_id || '').trim();
    if (!donationId) {
      return {
        success: false,
        error: 'MISSING_DONATION_ID',
        message: 'Payment record untuk order_id "' + orderId + '" tidak memiliki donation_id.'
      };
    }

    var donationRecord = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, donationId, env);
    if (!donationRecord) {
      return {
        success: false,
        error: 'DONATION_NOT_FOUND',
        message: 'Donasi dengan id "' + donationId + '" tidak ditemukan.'
      };
    }

    var currentDonationStatus = String(donationRecord.status || '').trim().toUpperCase();
    if (isTerminalDonationStatus(currentDonationStatus)) {
      Logger.log('MidtransService: Donation ' + donationId +
        ' already terminal (' + currentDonationStatus + '). Skipping.');
      return {
        success: true,
        skipped: true,
        message: 'Status donasi sudah terminal (' + currentDonationStatus + '). Notifikasi diabaikan.',
        order_id: orderId
      };
    }

    // ── 7. Acquire script lock for atomic update ─────────────────────────────
    var lock = null;
    try {
      if (typeof LockService !== 'undefined' && LockService.getScriptLock) {
        lock = LockService.getScriptLock();
        var hasLock = lock.tryLock(15000);
        if (!hasLock) {
          return {
            success: false,
            error: 'LOCK_TIMEOUT',
            message: 'Sistem sedang memproses transaksi lain. Coba kembali beberapa saat.'
          };
        }
      }
    } catch (lockErr) {
      Logger.log('MidtransService: LockService error: ' + lockErr.message);
      return {
        success: false,
        error: 'LOCK_SERVICE_ERROR',
        message: 'Gagal mengamankan lock: ' + lockErr.message
      };
    }

    try {
      var nowIso = new Date().toISOString();
      var isPaid = (mappedAction === 'CONFIRM');

      // ── 8. Update Payment record ─────────────────────────────────────────
      var paymentUpdate = {
        status: mappedPaymentStatus,
        external_reference_id: midtransTxId,
        updated_at: nowIso
      };
      if (isPaid) {
        paymentUpdate.paid_amount = grossAmountNorm;
        paymentUpdate.paid_at = payload.transaction_time || nowIso;
      }

      var paymentUpdateResult = SpreadsheetService.updateRecordById(
        CONFIG.SHEETS.PAYMENTS, paymentRecord.id, paymentUpdate, env
      );

      if (!paymentUpdateResult || !paymentUpdateResult.success) {
        Logger.log('MidtransService: Failed to update Payment record for ' + orderId);
        return {
          success: false,
          error: 'PAYMENT_UPDATE_FAILED',
          message: 'Gagal memperbarui status pembayaran di database.'
        };
      }

      // ── 9. Update Donation record ─────────────────────────────────────────
      var donationUpdate = {
        status: mappedDonationStatus,
        updated_at: nowIso
      };
      if (isPaid) {
        donationUpdate.actual_received_amount = grossAmountNorm;
        donationUpdate.paid_at = payload.transaction_time || nowIso;
      }

      SpreadsheetService.updateRecordById(
        CONFIG.SHEETS.DONATIONS, donationId, donationUpdate, env
      );

      // ── 9b. Record into Transactions tab for transparency & dashboard ───────
      // When payment is confirmed (SUCCESS), write to Transactions tab so it is
      // included in public transparency reports and dashboard totals.
      // Pending/failed transactions are NEVER recorded as credit donations.
      if (isPaid) {
        try {
          if (!SpreadsheetService.transactionExists(midtransTxId, env)) {
            var normBank = 'OTHER';
            if (payload.bank) {
              normBank = (typeof TransactionService !== 'undefined' && TransactionService.normalizeBankName)
                ? TransactionService.normalizeBankName(payload.bank)
                : String(payload.bank).toUpperCase();
            } else if (payload.payment_type) {
              normBank = String(payload.payment_type).toUpperCase();
            }

            var safeDesc = (typeof maskSensitiveText === 'function')
              ? maskSensitiveText('Donasi Beasiswa IKA UPI - ' + orderId, 200)
              : ('Donasi Beasiswa IKA UPI - ' + orderId);

            var txRecord = {
              transaction_id: midtransTxId,
              bank: normBank,
              transaction_date: payload.transaction_time || nowIso,
              received_at: nowIso,
              transaction_type: CONFIG.TRANSACTION_TYPE.CREDIT,
              transaction_category: CONFIG.TRANSACTION_CATEGORY.DONATION,
              amount: grossAmountNorm,
              description: safeDesc,
              account_alias: 'MIDTRANS-GATEWAY',
              source: CONFIG.TRANSACTION_SOURCE.MIDTRANS_WEBHOOK,
              verification_status: CONFIG.VERIFICATION_STATUS.VERIFIED,
              processing_status: CONFIG.PROCESSING_STATUS.PROCESSED,
              source_message_id: orderId
            };
            SpreadsheetService.saveTransaction(txRecord, env);

            // Operational email (PRODUCTION only) and experimental test notification
            try {
              if (typeof NotificationService !== 'undefined' && NotificationService.notifyIncomingDonation) {
                NotificationService.notifyIncomingDonation(txRecord, env);
              }
            } catch (notifyErr) {
              Logger.log('MidtransService: notifyIncomingDonation error: ' + notifyErr.message);
            }
            try {
              if (typeof NotificationService !== 'undefined' && NotificationService.notifyTestTransactionSummary) {
                NotificationService.notifyTestTransactionSummary(txRecord, env);
              }
            } catch (testNotifyErr) {
              Logger.log('MidtransService: notifyTestTransactionSummary error: ' + testNotifyErr.message);
            }
          }
        } catch (txErr) {
          Logger.log('MidtransService: Error recording to Transactions sheet: ' + txErr.message);
        }
      }

      // ── 10. Audit log (non-blocking) ──────────────────────────────────────
      try {
        SpreadsheetService.logAudit({
          action: CONFIG.AUDIT_ACTIONS.UPDATE_PAYMENT_STATUS,
          actor_user_id: 'MIDTRANS_GATEWAY',
          entity_type: 'payments',
          entity_id: paymentRecord.id,
          reason: 'Midtrans notification: ' + (payload.mapped_reason || payload.transaction_status),
          before_state: {
            payment_status: currentPaymentStatus,
            donation_status: currentDonationStatus
          },
          after_state: {
            payment_status: mappedPaymentStatus,
            donation_status: mappedDonationStatus,
            midtrans_transaction_id: midtransTxId
          },
          status: 'SUCCESS'
        }, { isCritical: false }, env);
      } catch (auditErr) {
        Logger.log('MidtransService: Non-critical audit log error: ' + auditErr.message);
      }

      Logger.log('MidtransService: Payment confirmed for order ' + orderId +
        ' → payment=' + mappedPaymentStatus + ', donation=' + mappedDonationStatus);

      return {
        success: true,
        duplicate: false,
        order_id: orderId,
        payment_id: paymentRecord.id,
        donation_id: donationId,
        payment_status: mappedPaymentStatus,
        donation_status: mappedDonationStatus,
        midtrans_transaction_id: midtransTxId,
        message: 'Status pembayaran berhasil diperbarui.'
      };

    } finally {
      if (lock) {
        try { lock.releaseLock(); } catch (e) {}
      }
    }
  }

  /**
   * Check status of a payment by order_id
   */
  function checkPaymentStatus(orderId, env) {
    if (!orderId) {
      return { success: false, error: 'MISSING_ORDER_ID', message: 'order_id wajib diisi.' };
    }
    var paymentRecord = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 2, orderId, env);
    if (!paymentRecord) {
      paymentRecord = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, orderId, env);
    }
    if (!paymentRecord && orderId.indexOf('-') !== -1) {
      paymentRecord = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 2, orderId.replace(/-/g, '/'), env);
    }
    if (!paymentRecord && orderId.indexOf('/') !== -1) {
      paymentRecord = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 2, orderId.replace(/\//g, '-'), env);
    }
    if (!paymentRecord) {
      return { success: false, error: 'ORDER_NOT_FOUND', message: 'Order tidak ditemukan.' };
    }

    var donationRecord = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, paymentRecord.donation_id, env) || {};

    return {
      success: true,
      order_id: orderId,
      payment_id: paymentRecord.id,
      donation_id: paymentRecord.donation_id,
      payment_status: paymentRecord.status,
      donation_status: donationRecord.status || '',
      amount: Number(paymentRecord.amount) || 0,
      paid_amount: Number(paymentRecord.paid_amount) || 0,
      paid_at: paymentRecord.paid_at || '',
      external_reference_id: paymentRecord.external_reference_id || ''
    };
  }

  return {
    confirmPayment: confirmPayment,
    checkPaymentStatus: checkPaymentStatus,
    // Exposed for testing
    mapMidtransStatus: function (ts, fs) {
      // Delegate to Netlify-side for parity — here we re-implement the same table
      // so Apps Script can apply it without importing Node.js modules.
      var tsL = String(ts || '').toLowerCase().trim();
      var fsL = String(fs || '').toLowerCase().trim();
      switch (tsL) {
        case 'settlement': return { paymentStatus: 'SUCCESS', donationStatus: 'PAID', action: 'CONFIRM' };
        case 'capture':
          if (fsL === 'challenge') return { paymentStatus: 'PENDING', donationStatus: 'IN_DOUBT', action: 'PENDING' };
          return { paymentStatus: 'SUCCESS', donationStatus: 'PAID', action: 'CONFIRM' };
        case 'pending': return { paymentStatus: 'PENDING', donationStatus: 'PENDING', action: 'PENDING' };
        case 'deny': return { paymentStatus: 'FAILED', donationStatus: 'CANCELLED', action: 'CANCEL' };
        case 'expire': return { paymentStatus: 'EXPIRED', donationStatus: 'EXPIRED', action: 'CANCEL' };
        case 'cancel': return { paymentStatus: 'FAILED', donationStatus: 'CANCELLED', action: 'CANCEL' };
        case 'failure': return { paymentStatus: 'FAILED', donationStatus: 'CANCELLED', action: 'CANCEL' };
        case 'refund': return { paymentStatus: 'REFUNDED', donationStatus: 'REFUNDED', action: 'CANCEL' };
        default: return { paymentStatus: 'FAILED', donationStatus: 'CANCELLED', action: 'SKIP' };
      }
    },
    isTerminalPaymentStatus: isTerminalPaymentStatus,
    normalizeGrossAmount: normalizeGrossAmount
  };
})();
