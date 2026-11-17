/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 *
 * MidtransService.gs - Midtrans Payment Gateway Confirmation Handler
 * Milestone 3.5.5-B (Fixed 1-based column lookup & currency normalization)
 * ============================================================================
 */

var MidtransService = (function () {

  var TERMINAL_PAYMENT_STATUSES = ['SUCCESS', 'REFUNDED'];
  var TERMINAL_DONATION_STATUSES = ['PAID', 'REFUNDED'];

  function isTerminalPaymentStatus(status) {
    return TERMINAL_PAYMENT_STATUSES.indexOf(String(status || '').toUpperCase()) !== -1;
  }

  function isTerminalDonationStatus(status) {
    return TERMINAL_DONATION_STATUSES.indexOf(String(status || '').toUpperCase()) !== -1;
  }

  function normalizeGrossAmount(raw) {
    if (raw === undefined || raw === null) return NaN;
    if (typeof raw === 'number') return Math.round(raw);
    var str = String(raw).replace(/^(Rp\.?|IDR)\s*/i, '').trim();
    if (/^\d{1,3}(\.\d{3})+$/.test(str)) {
      str = str.replace(/\./g, '');
    } else {
      str = str.replace(/,/g, '');
    }
    var n = parseFloat(str);
    return isNaN(n) ? NaN : Math.round(n);
  }

  function lookupPaymentByOrderId(orderId, env) {
    if (!orderId) return null;
    // Column 3 (1-based) in PAYMENT_COLUMNS is payment_number ("INV-...")
    var record = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 3, orderId, env);
    if (!record) {
      record = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, orderId, env);
    }
    if (!record && orderId.indexOf('-') !== -1) {
      record = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 3, orderId.replace(/-/g, '/'), env);
    }
    if (!record && orderId.indexOf('/') !== -1) {
      record = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 3, orderId.replace(/\//g, '-'), env);
    }
    return record;
  }

  function confirmPayment(payload, env) {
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

    // Lookup Payment record by payment_number (1-based column 3)
    var paymentRecord = lookupPaymentByOrderId(orderId, env);
    if (!paymentRecord) {
      return {
        success: false,
        error: 'ORDER_NOT_FOUND',
        message: 'Pesanan dengan order_id "' + orderId + '" tidak ditemukan di sistem.'
      };
    }

    // Amount validation (handles both numeric cells and formatted currency strings)
    var expectedAmount = normalizeGrossAmount(paymentRecord.amount);
    if (isNaN(expectedAmount) || grossAmountNorm !== expectedAmount) {
      Logger.log('MidtransService: Amount mismatch for ' + orderId +
        '. Expected ' + expectedAmount + ', got ' + grossAmountNorm);
      return {
        success: false,
        error: 'AMOUNT_MISMATCH',
        message: 'Nominal pembayaran tidak sesuai. Expected: ' + expectedAmount +
          ', Received: ' + grossAmountNorm
      };
    }

    // Idempotency check: only treat as duplicate if both transaction_id AND status match (or already terminal)
    var existingRef = String(paymentRecord.external_reference_id || '').trim();
    var currentStatusUpper = String(paymentRecord.status || '').trim().toUpperCase();
    if (existingRef && existingRef === midtransTxId && (currentStatusUpper === mappedPaymentStatus || isTerminalPaymentStatus(currentStatusUpper))) {
      Logger.log('MidtransService: Duplicate notification for Midtrans tx ' + midtransTxId + ' with same status ' + currentStatusUpper);
      return {
        success: true,
        duplicate: true,
        message: 'Notifikasi duplikat — transaksi Midtrans ' + midtransTxId + ' dengan status ' + currentStatusUpper + ' sudah diproses sebelumnya.',
        order_id: orderId
      };
    }

    // Terminal status downgrade protection
    var currentPaymentStatus = String(paymentRecord.status || '').trim().toUpperCase();
    if (isTerminalPaymentStatus(currentPaymentStatus)) {
      Logger.log('MidtransService: Ignoring notification for terminal payment ' + orderId);
      return {
        success: true,
        skipped: true,
        message: 'Status pembayaran sudah terminal (' + currentPaymentStatus + '). Notifikasi diabaikan.',
        order_id: orderId
      };
    }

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
      Logger.log('MidtransService: Donation ' + donationId + ' already terminal.');
      return {
        success: true,
        skipped: true,
        message: 'Status donasi sudah terminal (' + currentDonationStatus + '). Notifikasi diabaikan.',
        order_id: orderId
      };
    }

    // Acquire script lock for atomic update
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

      // Update Payment record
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

      // Update Donation record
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

      // Record into Transactions tab when payment is confirmed (SUCCESS)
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

      // Audit log (non-blocking)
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
        ' -> payment=' + mappedPaymentStatus + ', donation=' + mappedDonationStatus);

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

  function checkPaymentStatus(orderId, env) {
    if (!orderId) {
      return { success: false, error: 'MISSING_ORDER_ID', message: 'order_id wajib diisi.' };
    }
    var paymentRecord = lookupPaymentByOrderId(orderId, env);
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
      amount: normalizeGrossAmount(paymentRecord.amount) || 0,
      paid_amount: normalizeGrossAmount(paymentRecord.paid_amount) || 0,
      paid_at: paymentRecord.paid_at || '',
      external_reference_id: paymentRecord.external_reference_id || ''
    };
  }

  return {
    confirmPayment: confirmPayment,
    checkPaymentStatus: checkPaymentStatus,
    mapMidtransStatus: function (ts, fs) {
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