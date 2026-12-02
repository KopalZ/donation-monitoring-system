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
   * Lookup Payment record by order_id (= Payments.payment_number) or record id.
   * PAYMENT_COLUMNS 1-based indexes: 1=id, 2=donation_id, 3=payment_number.
   */
  function findPaymentByOrderId(orderId, env) {
    var cleanOrderId = String(orderId || '').trim();
    if (!cleanOrderId) return null;

    var PAYMENT_NUMBER_COL_INDEX = 3;
    var paymentRecord = SpreadsheetService.findRecordByIndex(
      CONFIG.SHEETS.PAYMENTS, PAYMENT_NUMBER_COL_INDEX, cleanOrderId, env
    );
    if (!paymentRecord) {
      paymentRecord = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, cleanOrderId, env);
    }
    if (!paymentRecord && cleanOrderId.indexOf('-') !== -1) {
      paymentRecord = SpreadsheetService.findRecordByIndex(
        CONFIG.SHEETS.PAYMENTS, PAYMENT_NUMBER_COL_INDEX, cleanOrderId.replace(/-/g, '/'), env
      );
    }
    if (!paymentRecord && cleanOrderId.indexOf('/') !== -1) {
      paymentRecord = SpreadsheetService.findRecordByIndex(
        CONFIG.SHEETS.PAYMENTS, PAYMENT_NUMBER_COL_INDEX, cleanOrderId.replace(/\//g, '-'), env
      );
    }
    return paymentRecord;
  }

  function verifyRecordFields(tableName, id, expectedObj, env) {
    try {
      var fresh = SpreadsheetService.findRecordById(tableName, id, env);
      if (!fresh) return false;
      for (var key in expectedObj) {
        if (!Object.prototype.hasOwnProperty.call(expectedObj, key)) continue;
        var expected = expectedObj[key];
        var actual = fresh[key];
        if (typeof expected === 'number') {
          if (Number(actual) !== expected) return false;
        } else if (actual instanceof Date || expected instanceof Date) {
          var aMs = (actual instanceof Date) ? actual.getTime() : Date.parse(String(actual || ''));
          var eMs = (expected instanceof Date) ? expected.getTime() : Date.parse(String(expected || ''));
          if (isNaN(aMs) || isNaN(eMs) || aMs !== eMs) return false;
        } else {
          if (String(actual === undefined || actual === null ? '' : actual).trim() !==
              String(expected === undefined || expected === null ? '' : expected).trim()) {
            return false;
          }
        }
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function getProcessedRefundsMapFromAudit(paymentId, env) {
    var processed = {};
    try {
      var ss = (typeof getTargetSpreadsheet === 'function')
        ? getTargetSpreadsheet(env)
        : (typeof SpreadsheetService.getTargetSpreadsheet === 'function' ? SpreadsheetService.getTargetSpreadsheet(env) : null);
      if (!ss || typeof SpreadsheetService.getTableColumns !== 'function') {
        return {
          ok: false,
          error: 'AUDIT_STORAGE_UNAVAILABLE',
          processed: {}
        };
      }
      var sheet = ss.getSheetByName(CONFIG.SHEETS.AUDIT_LOGS);
      if (!sheet || sheet.getLastRow() < 1) {
        return {
          ok: false,
          error: 'AUDIT_SHEET_MISSING',
          processed: {}
        };
      }
      var cols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.AUDIT_LOGS);
      var actIdx = cols.indexOf('action');
      var entIdIdx = cols.indexOf('entity_id');
      var afterIdx = cols.indexOf('after_state');
      var statusIdx = cols.indexOf('status');
      if (actIdx === -1 || entIdIdx === -1 || afterIdx === -1 || statusIdx === -1) {
        return {
          ok: false,
          error: 'AUDIT_COLUMNS_INVALID',
          processed: {}
        };
      }

      if (sheet.getLastRow() === 1) {
        return { ok: true, processed: {} };
      }

      var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, cols.length).getValues();
      var refundAction = (CONFIG.AUDIT_ACTIONS && CONFIG.AUDIT_ACTIONS.REFUND_PAYMENT) || 'REFUND_PAYMENT';
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i];
        if (String(r[actIdx] || '').trim() !== refundAction) continue;
        if (String(r[entIdIdx] || '').trim() !== String(paymentId).trim()) continue;
        if (String(r[statusIdx] || '').trim().toUpperCase() !== 'COMMITTED') continue;
        var rawAfter = r[afterIdx];
        if (!rawAfter) {
          return {
            ok: false,
            error: 'CORRUPT_REFUND_AUDIT_ROW',
            processed: {}
          };
        }
        var afterObj = null;
        try {
          afterObj = (typeof rawAfter === 'string') ? JSON.parse(rawAfter) : rawAfter;
        } catch (parseErr) {
          return {
            ok: false,
            error: 'CORRUPT_REFUND_AUDIT_JSON',
            processed: {}
          };
        }
        if (afterObj && afterObj.processed_refunds && typeof afterObj.processed_refunds === 'object') {
          for (var rk in afterObj.processed_refunds) {
            if (Object.prototype.hasOwnProperty.call(afterObj.processed_refunds, rk)) {
              processed[rk] = Number(afterObj.processed_refunds[rk]) || 0;
            }
          }
        } else if (afterObj && afterObj.refund_id) {
          processed[String(afterObj.refund_id).trim()] = Number(afterObj.delta_refund_amount) || 0;
        } else {
          return {
            ok: false,
            error: 'CORRUPT_REFUND_AUDIT_FIELDS',
            processed: {}
          };
        }
      }
      return { ok: true, processed: processed };
    } catch (e) {
      return {
        ok: false,
        error: 'AUDIT_READ_FAILED: ' + (e && e.message ? e.message : String(e)),
        processed: {}
      };
    }
  }

  function handleMidtransRefund(payload, paymentRecord, donationRecord, midtransTxId, orderId, grossAmountNorm, nowIso, env) {
    var payId = String(paymentRecord.id || '').trim();
    var donId = String(donationRecord.id || '').trim();
    var curPayStatus = String(paymentRecord.status || '').trim().toUpperCase();
    var curDonStatus = String(donationRecord.status || '').trim().toUpperCase();
    var refundActionName = (CONFIG.AUDIT_ACTIONS && CONFIG.AUDIT_ACTIONS.REFUND_PAYMENT) || 'REFUND_PAYMENT';

    // A.1 Verify Payment belongs to PAYMENT_GATEWAY (never refund MANUAL_BANK_TRANSFER via Midtrans webhook)
    var payMethod = String(paymentRecord.method_type || '').trim().toUpperCase();
    if (payMethod !== CONFIG.PAYMENT_METHOD.PAYMENT_GATEWAY) {
      return {
        success: false,
        statusCode: 409,
        error: 'REFUND_INVALID_PAYMENT_METHOD',
        mutated: false,
        order_id: orderId,
        payment_id: payId,
        message: 'Refund webhook Midtrans ditolak karena metode pembayaran bukan PAYMENT_GATEWAY (' + payMethod + ').'
      };
    }

    // A.2 Verify midtrans_transaction_id matches freshPayment.external_reference_id strictly
    var boundExternalRef = String(paymentRecord.external_reference_id || '').trim();
    if (!boundExternalRef || boundExternalRef !== midtransTxId) {
      return {
        success: false,
        statusCode: 409,
        error: 'REFUND_TRANSACTION_MISMATCH',
        mutated: false,
        order_id: orderId,
        payment_id: payId,
        message: 'midtrans_transaction_id refund tidak cocok dengan external_reference_id payment yang tersimpan.'
      };
    }

    var curPayRefunded = Number(paymentRecord.refunded_amount);
    var curDonRefunded = Number(donationRecord.refunded_amount);
    if (paymentRecord.refunded_amount === '' || paymentRecord.refunded_amount === undefined || paymentRecord.refunded_amount === null) {
      curPayRefunded = 0;
    }
    if (donationRecord.refunded_amount === '' || donationRecord.refunded_amount === undefined || donationRecord.refunded_amount === null) {
      curDonRefunded = 0;
    }
    if (isNaN(curPayRefunded) || isNaN(curDonRefunded) || curPayRefunded < 0 || curDonRefunded < 0 || curPayRefunded !== curDonRefunded) {
      return {
        success: false,
        statusCode: 409,
        error: 'INCONSISTENT_REFUND_STATE',
        mutated: false,
        order_id: orderId,
        payment_id: payId,
        message: 'Nominal refunded_amount Payments dan Donations tidak sinkron atau tidak valid; diperlukan review manual.'
      };
    }

    // B. Fail-closed AuditLogs lookup for refund idempotency
    var auditLookup = getProcessedRefundsMapFromAudit(payId, env);
    if (!auditLookup || !auditLookup.ok) {
      return {
        success: false,
        statusCode: 503,
        error: 'REFUND_AUDIT_UNAVAILABLE',
        mutated: false,
        order_id: orderId,
        payment_id: payId,
        message: 'AuditLogs tidak dapat dibaca untuk memverifikasi riwayat refund (' +
          ((auditLookup && auditLookup.error) || 'UNKNOWN') + '). Proses refund dihentikan fail-closed.'
      };
    }

    var processedMap = auditLookup.processed || {};
    var hasPriorRefundState = (curPayRefunded > 0 || curDonRefunded > 0 ||
      curPayStatus === CONFIG.PAYMENT_STATUS.REFUNDED || curDonStatus === CONFIG.DONATION_STATUS.REFUNDED);
    if (hasPriorRefundState && Object.keys(processedMap).length === 0) {
      return {
        success: false,
        statusCode: 409,
        error: 'REFUND_HISTORY_UNVERIFIABLE',
        mutated: false,
        order_id: orderId,
        payment_id: payId,
        message: 'Pembayaran sudah memiliki riwayat/nominal refund namun tidak ada bukti COMMITTED di AuditLogs. Diperlukan rekonsiliasi manual.'
      };
    }

    // Build incoming refund items / id cleanly before status/terminal short-circuits
    var newRefundEntries = [];
    var seenIncomingIds = {};
    var allIncomingIds = [];

    if (Array.isArray(payload.refunds) && payload.refunds.length > 0) {
      for (var ri = 0; ri < payload.refunds.length; ri++) {
        var item = payload.refunds[ri] || {};
        var itemId = String(item.refund_chargeback_id || item.refund_key || item.refund_id || '').trim();
        var itemAmt = normalizeGrossAmount(item.refund_amount);
        if (!itemId || isNaN(itemAmt) || itemAmt <= 0) {
          return {
            success: false,
            statusCode: 400,
            error: 'INVALID_REFUND_PAYLOAD',
            mutated: false,
            message: 'Item refunds pada notifikasi Midtrans wajib menyertakan refund_id/refund_key dan refund_amount positif.'
          };
        }
        if (seenIncomingIds[itemId]) continue;
        seenIncomingIds[itemId] = true;
        allIncomingIds.push(itemId);
        if (!Object.prototype.hasOwnProperty.call(processedMap, itemId)) {
          newRefundEntries.push({ id: itemId, amount: itemAmt });
        }
      }
      if (newRefundEntries.length === 0) {
        return {
          success: true,
          statusCode: 200,
          duplicate: true,
          mutated: false,
          order_id: orderId,
          payment_id: payId,
          donation_id: donId,
          payment_status: curPayStatus,
          donation_status: curDonStatus,
          refunded_amount: Number(donationRecord.refunded_amount) || 0,
          message: 'Notifikasi refund duplikat — semua refund ID sudah tercatat sebelumnya.'
        };
      }
    } else {
      var rawTopRefund = payload.refund_amount;
      var topAmt = (rawTopRefund === '' || rawTopRefund === undefined || rawTopRefund === null)
        ? NaN
        : normalizeGrossAmount(rawTopRefund);
      if (isNaN(topAmt) || topAmt <= 0) {
        return {
          success: false,
          statusCode: 400,
          error: 'INVALID_REFUND_AMOUNT',
          mutated: false,
          message: 'Nominal refund_amount tidak ditemukan atau tidak valid. Refund tidak otomatis diasumsikan penuh.'
        };
      }
      var singleRefundId = String(payload.refund_id || payload.refund_chargeback_id || payload.refund_key || '').trim();
      if (!singleRefundId) {
        singleRefundId = 'MIDTRANS_REFUND:' + midtransTxId + ':' + topAmt;
      }
      allIncomingIds.push(singleRefundId);
      if (Object.prototype.hasOwnProperty.call(processedMap, singleRefundId)) {
        return {
          success: true,
          statusCode: 200,
          duplicate: true,
          mutated: false,
          order_id: orderId,
          payment_id: payId,
          donation_id: donId,
          payment_status: curPayStatus,
          donation_status: curDonStatus,
          refunded_amount: Number(donationRecord.refunded_amount) || 0,
          refund_id: singleRefundId,
          message: 'Notifikasi refund duplikat — refund_id "' + singleRefundId + '" sudah diproses sebelumnya.'
        };
      }
      var curDonRefExisting = Number(donationRecord.refunded_amount) || 0;
      var deltaTop = (payload.refund_amount_is_cumulative === true) ? (topAmt - curDonRefExisting) : topAmt;
      if (isNaN(deltaTop) || deltaTop <= 0) {
        return {
          success: false,
          statusCode: 400,
          error: 'INVALID_REFUND_AMOUNT',
          mutated: false,
          message: 'Selisih nominal refund harus lebih besar dari nol.'
        };
      }
      newRefundEntries.push({ id: singleRefundId, amount: deltaTop });
    }

    if (curPayStatus === CONFIG.PAYMENT_STATUS.REFUNDED || curDonStatus === CONFIG.DONATION_STATUS.REFUNDED) {
      return {
        success: false,
        statusCode: 409,
        error: 'ALREADY_FULLY_REFUNDED',
        mutated: false,
        order_id: orderId,
        message: 'Pembayaran sudah berstatus REFUNDED penuh.'
      };
    }

    if (curPayStatus !== CONFIG.PAYMENT_STATUS.SUCCESS ||
        (curDonStatus !== CONFIG.DONATION_STATUS.PAID && curDonStatus !== CONFIG.DONATION_STATUS.PARTIAL)) {
      return {
        success: false,
        statusCode: 409,
        error: 'REFUND_NOT_ELIGIBLE_STATUS',
        mutated: false,
        order_id: orderId,
        payment_status: curPayStatus,
        donation_status: curDonStatus,
        message: 'Refund hanya dapat diproses untuk pembayaran yang sudah SUCCESS/PAID.'
      };
    }

    var paidAmount = Number(paymentRecord.paid_amount) || Number(paymentRecord.amount) || 0;
    var actualReceived = Number(donationRecord.actual_received_amount) || 0;
    if (paidAmount <= 0 || actualReceived <= 0) {
      return {
        success: false,
        statusCode: 409,
        error: 'REFUND_MISSING_SETTLEMENT_AMOUNT',
        mutated: false,
        message: 'Nominal settlement asli belum tercatat; refund ditolak.'
      };
    }

    var deltaAmount = 0;
    for (var ni = 0; ni < newRefundEntries.length; ni++) {
      deltaAmount += newRefundEntries[ni].amount;
    }
    var newTotalRefunded = curDonRefunded + deltaAmount;

    // Cross-check cumulative top-level refund_amount when refunds[] array is used
    if (Array.isArray(payload.refunds) && payload.refunds.length > 0 &&
        payload.refund_amount !== undefined && payload.refund_amount !== null && payload.refund_amount !== '') {
      var topCumulative = normalizeGrossAmount(payload.refund_amount);
      if (isNaN(topCumulative) || topCumulative !== newTotalRefunded) {
        return {
          success: false,
          statusCode: 400,
          error: 'REFUND_AMOUNT_MISMATCH',
          mutated: false,
          message: 'Total refund_amount (' + topCumulative + ') tidak cocok dengan akumulasi refund valid (' + newTotalRefunded + ').'
        };
      }
    }

    if (newTotalRefunded > paidAmount || newTotalRefunded > actualReceived) {
      return {
        success: false,
        statusCode: 400,
        error: 'REFUND_EXCEEDS_RECEIVED',
        mutated: false,
        message: 'Akumulasi refund (' + newTotalRefunded + ') melebihi nominal yang diterima (' + actualReceived + ').'
      };
    }

    if (typeof SpreadsheetService.validateFinancialAmounts === 'function') {
      var finCheck = SpreadsheetService.validateFinancialAmounts(actualReceived, newTotalRefunded);
      if (!finCheck || !finCheck.valid) {
        return {
          success: false,
          statusCode: 400,
          error: (finCheck && finCheck.error) || 'INVALID_REFUND_AMOUNT',
          mutated: false,
          message: (finCheck && finCheck.message) || 'Validasi jumlah refund gagal.'
        };
      }
    }

    var isFullRefund = (newTotalRefunded === paidAmount && newTotalRefunded === actualReceived);
    var targetPayStatus = isFullRefund ? CONFIG.PAYMENT_STATUS.REFUNDED : CONFIG.PAYMENT_STATUS.SUCCESS;
    var targetDonStatus = isFullRefund ? CONFIG.DONATION_STATUS.REFUNDED : curDonStatus;

    if (typeof SpreadsheetService.isValidPaymentStatusTransition === 'function' &&
        !SpreadsheetService.isValidPaymentStatusTransition(curPayStatus, targetPayStatus)) {
      return { success: false, statusCode: 409, error: 'INVALID_PAYMENT_TRANSITION', mutated: false, message: 'Transisi payment refund ditolak.' };
    }
    if (typeof SpreadsheetService.isValidDonationStatusTransition === 'function' &&
        !SpreadsheetService.isValidDonationStatusTransition(curDonStatus, targetDonStatus)) {
      return { success: false, statusCode: 409, error: 'INVALID_DONATION_TRANSITION', mutated: false, message: 'Transisi donation refund ditolak.' };
    }
    if (typeof SpreadsheetService.isConsistentDonationPaymentStatus === 'function' &&
        !SpreadsheetService.isConsistentDonationPaymentStatus(targetDonStatus, targetPayStatus)) {
      return { success: false, statusCode: 409, error: 'INCONSISTENT_STATUS_PAIR', mutated: false, message: 'Pasangan status refund tidak konsisten.' };
    }

    var nextProcessedMap = {};
    for (var pk in processedMap) {
      if (Object.prototype.hasOwnProperty.call(processedMap, pk)) nextProcessedMap[pk] = processedMap[pk];
    }
    for (var nj = 0; nj < newRefundEntries.length; nj++) {
      nextProcessedMap[newRefundEntries[nj].id] = newRefundEntries[nj].amount;
    }
    var primaryRefundId = newRefundEntries[newRefundEntries.length - 1].id;
    var refundAt = payload.transaction_time || nowIso;
    var netRemaining = actualReceived - newTotalRefunded;

    var snapPayment = {
      status: curPayStatus,
      refunded_amount: curPayRefunded,
      refunded_at: paymentRecord.refunded_at !== undefined && paymentRecord.refunded_at !== null ? paymentRecord.refunded_at : '',
      updated_at: paymentRecord.updated_at !== undefined && paymentRecord.updated_at !== null ? paymentRecord.updated_at : ''
    };
    var snapDonation = {
      status: curDonStatus,
      refunded_amount: curDonRefunded,
      refunded_at: donationRecord.refunded_at !== undefined && donationRecord.refunded_at !== null ? donationRecord.refunded_at : '',
      updated_at: donationRecord.updated_at !== undefined && donationRecord.updated_at !== null ? donationRecord.updated_at : ''
    };

    // 1. Audit INTENDED before any financial mutation
    try {
      SpreadsheetService.logAudit({
        action: refundActionName,
        actor_user_id: 'MIDTRANS_GATEWAY',
        timestamp: nowIso,
        entity_type: 'payments',
        entity_id: payId,
        reason: 'MIDTRANS_REFUND_INTENDED (' + (isFullRefund ? 'FULL' : 'PARTIAL') + '): refund_id=' + primaryRefundId,
        before_state: {
          order_id: orderId,
          payment_status: curPayStatus,
          donation_status: curDonStatus,
          refunded_amount: curDonRefunded,
          paid_amount: paidAmount
        },
        after_state: {
          order_id: orderId,
          payment_status: targetPayStatus,
          donation_status: targetDonStatus,
          refund_id: primaryRefundId,
          delta_refund_amount: deltaAmount,
          refunded_amount: newTotalRefunded,
          net_amount: netRemaining
        },
        status: 'INTENDED'
      }, { isCritical: true, throwOnError: true }, env);
    } catch (intentAuditErr) {
      return {
        success: false,
        statusCode: 500,
        error: 'CRITICAL_AUDIT_FAILED',
        mutated: false,
        message: 'Gagal mencatat audit intent sebelum refund: ' + intentAuditErr.message
      };
    }

    function compensateRefundWrites(reasonTag) {
      var donRestored = false;
      var payRestored = false;
      try {
        if (verifyRecordFields(CONFIG.SHEETS.DONATIONS, donId, {
          status: snapDonation.status,
          refunded_amount: snapDonation.refunded_amount
        }, env)) {
          donRestored = true;
        } else {
          var dRb = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, donId, snapDonation, env);
          if (dRb && dRb.success && verifyRecordFields(CONFIG.SHEETS.DONATIONS, donId, {
            status: snapDonation.status,
            refunded_amount: snapDonation.refunded_amount
          }, env)) {
            donRestored = true;
          }
        }
      } catch (dRbErr) {
        donRestored = false;
      }
      try {
        if (verifyRecordFields(CONFIG.SHEETS.PAYMENTS, payId, {
          status: snapPayment.status,
          refunded_amount: snapPayment.refunded_amount
        }, env)) {
          payRestored = true;
        } else {
          var pRb = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, payId, snapPayment, env);
          if (pRb && pRb.success && verifyRecordFields(CONFIG.SHEETS.PAYMENTS, payId, {
            status: snapPayment.status,
            refunded_amount: snapPayment.refunded_amount
          }, env)) {
            payRestored = true;
          }
        }
      } catch (pRbErr) {
        payRestored = false;
      }

      if (donRestored && payRestored) {
        try {
          SpreadsheetService.logAudit({
            action: refundActionName,
            actor_user_id: 'MIDTRANS_GATEWAY',
            timestamp: nowIso,
            entity_type: 'payments',
            entity_id: payId,
            reason: 'MIDTRANS_REFUND_ROLLED_BACK: ' + reasonTag,
            before_state: { payment_status: curPayStatus, donation_status: curDonStatus, refunded_amount: curDonRefunded },
            after_state: { rolled_back: true, refund_id: primaryRefundId },
            status: 'COMPENSATED'
          }, { isCritical: false }, env);
        } catch (cbErr) {}
        return {
          success: false,
          statusCode: 500,
          error: 'REFUND_ROLLED_BACK',
          rolled_back: true,
          in_doubt: false,
          mutated: false,
          message: 'Pencatatan refund gagal dan seluruh perubahan dikembalikan secara terverifikasi (' + reasonTag + ').'
        };
      }

      var inDoubtOk = false;
      try {
        var idRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, donId, {
          status: CONFIG.DONATION_STATUS.IN_DOUBT,
          updated_at: new Date().toISOString()
        }, env);
        inDoubtOk = Boolean(idRes && idRes.success &&
          verifyRecordFields(CONFIG.SHEETS.DONATIONS, donId, { status: CONFIG.DONATION_STATUS.IN_DOUBT }, env));
      } catch (idErr) {
        inDoubtOk = false;
      }
      try {
        SpreadsheetService.logAudit({
          action: refundActionName,
          actor_user_id: 'MIDTRANS_GATEWAY',
          timestamp: nowIso,
          entity_type: 'donations',
          entity_id: donId,
          reason: 'CRITICAL IN-DOUBT REFUND: kompensasi gagal (' + reasonTag + ')',
          before_state: { payment_status: curPayStatus, donation_status: curDonStatus, refunded_amount: curDonRefunded },
          after_state: { donation_status: inDoubtOk ? CONFIG.DONATION_STATUS.IN_DOUBT : 'UNPERSISTED', refund_id: primaryRefundId },
          status: inDoubtOk ? 'IN_DOUBT' : 'IN_DOUBT_UNPERSISTED'
        }, { isCritical: true, throwOnError: false }, env);
      } catch (idAuditErr) {}

      return {
        success: false,
        statusCode: 500,
        error: 'REFUND_IN_DOUBT',
        rolled_back: false,
        in_doubt: true,
        in_doubt_persisted: inDoubtOk,
        mutated: true,
        message: 'Pencatatan refund gagal dan kompensasi tidak terverifikasi; donasi ditandai IN_DOUBT.'
      };
    }

    // 2. Update Payments with read-back check
    try {
      var payUpd = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, payId, {
        status: targetPayStatus,
        refunded_amount: newTotalRefunded,
        refunded_at: refundAt,
        updated_at: nowIso
      }, env);
      if (!payUpd || !payUpd.success || !verifyRecordFields(CONFIG.SHEETS.PAYMENTS, payId, {
        status: targetPayStatus,
        refunded_amount: newTotalRefunded
      }, env)) {
        return compensateRefundWrites('PAYMENTS_REFUND_WRITE_FAILED');
      }
    } catch (pUpdErr) {
      return compensateRefundWrites('PAYMENTS_REFUND_WRITE_EXCEPTION: ' + pUpdErr.message);
    }

    // 3. Update Donations with read-back check
    try {
      var donUpd = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, donId, {
        status: targetDonStatus,
        refunded_amount: newTotalRefunded,
        refunded_at: refundAt,
        updated_at: nowIso
      }, env);
      if (!donUpd || !donUpd.success || !verifyRecordFields(CONFIG.SHEETS.DONATIONS, donId, {
        status: targetDonStatus,
        refunded_amount: newTotalRefunded
      }, env)) {
        return compensateRefundWrites('DONATIONS_REFUND_WRITE_FAILED');
      }
    } catch (dUpdErr) {
      return compensateRefundWrites('DONATIONS_REFUND_WRITE_EXCEPTION: ' + dUpdErr.message);
    }

    // 4. Commit critical audit log (preserves original settlement audit & Transactions history)
    try {
      SpreadsheetService.logAudit({
        action: refundActionName,
        actor_user_id: 'MIDTRANS_GATEWAY',
        timestamp: nowIso,
        entity_type: 'payments',
        entity_id: payId,
        reason: 'Midtrans ' + (isFullRefund ? 'FULL' : 'PARTIAL') + ' refund confirmed: refund_id=' + primaryRefundId,
        before_state: {
          order_id: orderId,
          midtrans_transaction_id: midtransTxId,
          payment_status: curPayStatus,
          donation_status: curDonStatus,
          refunded_amount: curDonRefunded,
          paid_amount: paidAmount
        },
        after_state: {
          order_id: orderId,
          midtrans_transaction_id: midtransTxId,
          payment_status: targetPayStatus,
          donation_status: targetDonStatus,
          paid_amount: paidAmount,
          refunded_amount: newTotalRefunded,
          net_amount: netRemaining,
          refund_id: primaryRefundId,
          delta_refund_amount: deltaAmount,
          processed_refunds: nextProcessedMap
        },
        status: 'COMMITTED'
      }, { isCritical: true, throwOnError: true }, env);
    } catch (commitAuditErr) {
      return compensateRefundWrites('COMMITTED_AUDIT_FAILED: ' + commitAuditErr.message);
    }

    return {
      success: true,
      statusCode: 200,
      duplicate: false,
      mutated: true,
      refund_type: isFullRefund ? 'FULL' : 'PARTIAL',
      order_id: orderId,
      payment_id: payId,
      donation_id: donId,
      payment_status: targetPayStatus,
      donation_status: targetDonStatus,
      paid_amount: paidAmount,
      refunded_amount: newTotalRefunded,
      delta_refund_amount: deltaAmount,
      net_amount: netRemaining,
      refund_id: primaryRefundId,
      midtrans_transaction_id: midtransTxId,
      message: isFullRefund
        ? 'Refund penuh Midtrans berhasil dicatat dan diaudit.'
        : 'Refund parsial Midtrans berhasil dicatat tanpa mengubah status menjadi REFUNDED penuh.'
    };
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

    var tsLower = String(payload.transaction_status || '').trim().toLowerCase();
    var isRefundEvent = (mappedAction === 'REFUND' || tsLower === 'refund' || tsLower === 'partial_refund');

    if (!orderId) {
      return { success: false, error: 'MISSING_ORDER_ID', message: 'order_id wajib diisi.' };
    }
    if (!midtransTxId) {
      return { success: false, error: 'MISSING_MIDTRANS_TX_ID', message: 'midtrans_transaction_id wajib diisi.' };
    }
    if (isNaN(grossAmountNorm) || grossAmountNorm <= 0) {
      return { success: false, error: 'INVALID_GROSS_AMOUNT', message: 'gross_amount tidak valid.' };
    }
    if (['CONFIRM', 'PENDING', 'CANCEL', 'REFUND'].indexOf(mappedAction) === -1) {
      return { success: false, error: 'INVALID_ACTION', message: 'mapped_action tidak dikenal: ' + mappedAction };
    }

    // ── 2. Lookup Payment record by payment_number (= order_id) ─────────────
    // We search the Payments sheet for payment_number (1-based column index 3).
    var paymentRecord = findPaymentByOrderId(orderId, env);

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
    // Note: refund / partial_refund notifications share the original settlement transaction_id,
    // so refund idempotency is checked inside handleMidtransRefund by refund_id/refunds[].
    var existingRef = String(paymentRecord.external_reference_id || '').trim();
    if (!isRefundEvent && existingRef && existingRef === midtransTxId) {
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
    if (!isRefundEvent && isTerminalPaymentStatus(currentPaymentStatus)) {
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
    if (!isRefundEvent && isTerminalDonationStatus(currentDonationStatus)) {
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

      // Re-read fresh Payment & Donation inside ScriptLock to eliminate TOCTOU races
      // (e.g. if expireOverdueOrders expired the order right before lock acquisition).
      var freshPayment = findPaymentByOrderId(orderId, env);
      if (!freshPayment) {
        return {
          success: false,
          error: 'ORDER_NOT_FOUND',
          message: 'Pesanan dengan order_id "' + orderId + '" tidak ditemukan di sistem.'
        };
      }
      var freshDonationId = String(freshPayment.donation_id || '').trim();
      var freshDonation = freshDonationId
        ? SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, freshDonationId, env)
        : null;
      if (!freshDonation) {
        return {
          success: false,
          error: 'DONATION_NOT_FOUND',
          message: 'Donasi dengan id "' + freshDonationId + '" tidak ditemukan.'
        };
      }

      var freshExistingRef = String(freshPayment.external_reference_id || '').trim();
      if (!isRefundEvent && freshExistingRef && freshExistingRef === midtransTxId) {
        Logger.log('MidtransService: Duplicate notification for Midtrans tx ' + midtransTxId);
        return {
          success: true,
          duplicate: true,
          message: 'Notifikasi duplikat — transaksi Midtrans ' + midtransTxId + ' sudah diproses sebelumnya.',
          order_id: orderId
        };
      }

      paymentRecord = freshPayment;
      donationRecord = freshDonation;
      donationId = freshDonationId;
      currentPaymentStatus = String(freshPayment.status || '').trim().toUpperCase();
      currentDonationStatus = String(freshDonation.status || '').trim().toUpperCase();

      if (isRefundEvent) {
        return handleMidtransRefund(
          payload, freshPayment, freshDonation, midtransTxId, orderId, grossAmountNorm, nowIso, env
        );
      }

      if (isTerminalPaymentStatus(currentPaymentStatus)) {
        return {
          success: true,
          skipped: true,
          message: 'Status pembayaran sudah terminal (' + currentPaymentStatus + '). Notifikasi diabaikan.',
          order_id: orderId
        };
      }
      if (isTerminalDonationStatus(currentDonationStatus)) {
        return {
          success: true,
          skipped: true,
          message: 'Status donasi sudah terminal (' + currentDonationStatus + '). Notifikasi diabaikan.',
          order_id: orderId
        };
      }

      var isPaid = (mappedAction === 'CONFIRM');
      var isSettlementAttempt = isPaid ||
        mappedPaymentStatus === CONFIG.PAYMENT_STATUS.SUCCESS ||
        mappedDonationStatus === CONFIG.DONATION_STATUS.PAID;

      // ── 7b. Explicit policy for EXPIRED orders ─────────────────────────────
      // DILARANG mengubah EXPIRED menjadi PAID/SUCCESS atau menulis Transactions CREDIT.
      // Jika notifikasi settlement terlambat tiba setelah order EXPIRED, arahkan ke
      // IN_DOUBT untuk manual review, catat AuditLogs kritis (late_settlement_after_expiry),
      // dan simpan external_reference_id agar replay tetap idempotent tanpa audit/mutasi ganda.
      if (currentPaymentStatus === CONFIG.PAYMENT_STATUS.EXPIRED ||
          currentDonationStatus === CONFIG.DONATION_STATUS.EXPIRED) {
        if (!isSettlementAttempt) {
          Logger.log('MidtransService: Ignoring non-settlement notification for EXPIRED order ' + orderId +
            ' (payment=' + currentPaymentStatus + ', donation=' + currentDonationStatus + ', incoming=' + mappedPaymentStatus + ')');
          return {
            success: true,
            skipped: true,
            already_expired: true,
            order_id: orderId,
            payment_status: currentPaymentStatus,
            donation_status: currentDonationStatus,
            message: 'Order sudah EXPIRED. Notifikasi non-settlement diabaikan tanpa mengubah status.'
          };
        }

        var canEscalateToInDoubt = (currentDonationStatus === CONFIG.DONATION_STATUS.IN_DOUBT) ||
          (SpreadsheetService.isValidDonationStatusTransition(currentDonationStatus, CONFIG.DONATION_STATUS.IN_DOUBT) &&
           SpreadsheetService.isConsistentDonationPaymentStatus(CONFIG.DONATION_STATUS.IN_DOUBT, currentPaymentStatus));

        var donEscPersisted = (currentDonationStatus === CONFIG.DONATION_STATUS.IN_DOUBT);
        if (canEscalateToInDoubt && !donEscPersisted) {
          try {
            var donEscRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, donationId, {
              status: CONFIG.DONATION_STATUS.IN_DOUBT,
              updated_at: nowIso
            }, env);
            if (donEscRes && donEscRes.success) {
              var donCheck = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, donationId, env);
              donEscPersisted = Boolean(donCheck &&
                String(donCheck.status || '').trim().toUpperCase() === CONFIG.DONATION_STATUS.IN_DOUBT);
            }
          } catch (escErr) {
            donEscPersisted = false;
          }
        }

        var recordedRef = freshExistingRef;
        if (!freshExistingRef && donEscPersisted) {
          try {
            var payRefRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, paymentRecord.id, {
              external_reference_id: midtransTxId,
              updated_at: nowIso
            }, env);
            if (payRefRes && payRefRes.success) {
              var payRefCheck = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, paymentRecord.id, env);
              if (payRefCheck && String(payRefCheck.external_reference_id || '').trim() === midtransTxId) {
                recordedRef = midtransTxId;
              }
            }
          } catch (payRefErr) {}
        }

        try {
          SpreadsheetService.logAudit({
            action: CONFIG.AUDIT_ACTIONS.UPDATE_PAYMENT_STATUS,
            actor_user_id: 'MIDTRANS_GATEWAY',
            timestamp: nowIso,
            entity_type: 'payments',
            entity_id: paymentRecord.id,
            reason: 'late_settlement_after_expiry: Midtrans ' +
              String(payload.transaction_status || 'settlement') +
              ' diterima setelah order EXPIRED; dialihkan ke IN_DOUBT untuk review manual.',
            before_state: {
              order_id: orderId,
              payment_id: paymentRecord.id,
              donation_id: donationId,
              payment_status: currentPaymentStatus,
              donation_status: currentDonationStatus,
              amount: grossAmountNorm,
              midtrans_transaction_id: midtransTxId
            },
            after_state: {
              order_id: orderId,
              payment_id: paymentRecord.id,
              donation_id: donationId,
              payment_status: currentPaymentStatus,
              donation_status: donEscPersisted ? CONFIG.DONATION_STATUS.IN_DOUBT : currentDonationStatus,
              external_reference_id: recordedRef,
              amount: grossAmountNorm,
              midtrans_transaction_id: midtransTxId
            },
            status: donEscPersisted ? 'IN_DOUBT' : 'IN_DOUBT_UNPERSISTED'
          }, { isCritical: true, throwOnError: false }, env);
        } catch (lateAuditErr) {
          Logger.log('MidtransService: Critical audit log error on late settlement: ' + lateAuditErr.message);
        }

        if (!donEscPersisted) {
          return {
            success: false,
            statusCode: 500,
            error: 'LATE_SETTLEMENT_ESCALATION_FAILED',
            in_doubt: false,
            requires_manual_review: true,
            reason_code: 'late_settlement_after_expiry',
            order_id: orderId,
            payment_id: paymentRecord.id,
            donation_id: donationId,
            payment_status: currentPaymentStatus,
            donation_status: currentDonationStatus,
            midtrans_transaction_id: midtransTxId,
            amount: grossAmountNorm,
            message: 'Late settlement setelah EXPIRED gagal mempersistensikan IN_DOUBT. Intervensi manual segera diperlukan.'
          };
        }

        return {
          success: true,
          statusCode: 200,
          duplicate: false,
          skipped: false,
          in_doubt: true,
          requires_manual_review: true,
          reason_code: 'late_settlement_after_expiry',
          order_id: orderId,
          payment_id: paymentRecord.id,
          donation_id: donationId,
          payment_status: currentPaymentStatus,
          donation_status: CONFIG.DONATION_STATUS.IN_DOUBT,
          midtrans_transaction_id: midtransTxId,
          amount: grossAmountNorm,
          message: 'Late settlement setelah order EXPIRED tidak dibukukan otomatis menjadi PAID/SUCCESS; pesanan ditandai IN_DOUBT untuk review manual.'
        };
      }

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
              source_message_id: orderId,
              matched_payment_id: paymentRecord.id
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
    var paymentRecord = findPaymentByOrderId(orderId, env);
    if (!paymentRecord) {
      return { success: false, error: 'ORDER_NOT_FOUND', message: 'Order tidak ditemukan.' };
    }

    var donationRecord = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, paymentRecord.donation_id, env) || {};

    return {
      success: true,
      order_id: orderId,
      payment_id: paymentRecord.id,
      donation_id: paymentRecord.donation_id,
      method_type: paymentRecord.method_type || '',
      channel_code: paymentRecord.channel_code || '',
      payment_status: paymentRecord.status,
      donation_status: donationRecord.status || '',
      amount: Number(paymentRecord.amount) || 0,
      paid_amount: Number(paymentRecord.paid_amount) || 0,
      paid_at: paymentRecord.paid_at || '',
      expires_at: paymentRecord.expires_at || '',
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
        case 'refund': return { paymentStatus: 'REFUNDED', donationStatus: 'REFUNDED', action: 'REFUND' };
        case 'partial_refund': return { paymentStatus: 'SUCCESS', donationStatus: 'PAID', action: 'REFUND' };
        default: return { paymentStatus: 'FAILED', donationStatus: 'CANCELLED', action: 'SKIP' };
      }
    },
    isTerminalPaymentStatus: isTerminalPaymentStatus,
    normalizeGrossAmount: normalizeGrossAmount
  };
})();
