/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 *
 * ReconciliationService.gs - Reconciliation Core Foundation (Sprint 3.3.3.1)
 *
 * Safe, non-mutating reconciliation evaluation engine:
 *   1. Validates transaction & payment eligibility (CREDIT + GMAIL_AUTO + PROCESSED)
 *   2. Enforces 1-to-1 link integrity (rejects already linked tx/payment)
 *   3. Classifies evaluations strictly into:
 *      - NO_MATCH
 *      - AMBIGUOUS
 *      - NEEDS_REVIEW
 *      - MATCH_CANDIDATE
 *   4. Never auto-promotes Payments to SUCCESS or Donations to PAID.
 *   5. Never alters Transactions verification_status/category or adds CREDIT rows.
 *   6. Protects spreadsheet reads with ScriptLock + fresh state re-read.
 * ============================================================================
 */

var ReconciliationService = (function () {

  var EVAL = (typeof CONFIG !== 'undefined' && CONFIG.RECONCILIATION_EVALUATION)
    ? CONFIG.RECONCILIATION_EVALUATION
    : {
        NO_MATCH: 'NO_MATCH',
        AMBIGUOUS: 'AMBIGUOUS',
        NEEDS_REVIEW: 'NEEDS_REVIEW',
        MATCH_CANDIDATE: 'MATCH_CANDIDATE'
      };

  var OPEN_PAYMENT_STATUSES = ['INITIATED', 'PENDING'];

  function normalizeBankCode(rawBank) {
    if (!rawBank) return '';
    var b = String(rawBank).trim().toUpperCase();
    if (b.indexOf('JAGO') !== -1) return 'JAGO';
    if (b.indexOf('BRI') !== -1) return 'BRI';
    if (b.indexOf('BCA') !== -1) return 'BCA';
    if (b.indexOf('MANDIRI') !== -1 || b.indexOf('MDR') !== -1) return 'MANDIRI';
    if (b.indexOf('BNI') !== -1) return 'BNI';
    if (b.indexOf('BSI') !== -1 || b.indexOf('SYARIAH') !== -1) return 'BSI';
    return b.replace(/\s+/g, '');
  }

  function parseTimestampMs(raw) {
    if (raw === null || raw === undefined || raw === '') return NaN;
    var ms = (raw instanceof Date) ? raw.getTime() : new Date(raw).getTime();
    return isNaN(ms) ? NaN : ms;
  }

  function isGenericAccountAlias(accountAlias) {
    var alias = String(accountAlias || '').trim().toUpperCase();
    if (!alias) return true;
    if (/-ACCOUNT$/.test(alias) || /-ACC$/.test(alias) || alias === 'ACCOUNT') return true;
    return false;
  }

  /**
   * Checks whether tx.account_alias can safely prove the destination account.
   * Fail-closed: parser semantics for account_alias are NOT yet proven across
   * bank email fixtures, so destination proof defaults to false unless explicitly
   * proven by caller/parser verification metadata AND alias is non-generic.
   */
  function hasProvenDestinationAccount(tx, payment, options) {
    var opts = options || {};
    var alias = String((tx && tx.account_alias) || '').trim();
    if (isGenericAccountAlias(alias)) {
      return false;
    }
    var explicitProof = Boolean(
      opts.destinationEvidenceProven === true ||
      (tx && tx.destination_account_verified === true)
    );
    return explicitProof;
  }

  /**
   * Validates whether a bank transaction is eligible for reconciliation evaluation.
   */
  function validateTransactionEligibility(tx) {
    if (!tx || typeof tx !== 'object') {
      return { eligible: false, reason_code: 'INVALID_TRANSACTION', message: 'Objek transaksi tidak valid.' };
    }

    var txId = String(tx.transaction_id || '').trim();
    if (!txId) {
      return { eligible: false, reason_code: 'MISSING_TRANSACTION_ID', message: 'transaction_id wajib ada.' };
    }

    var existingLink = String(tx.matched_payment_id || '').trim();
    if (existingLink) {
      return {
        eligible: false,
        already_linked: true,
        reason_code: 'TRANSACTION_ALREADY_LINKED',
        message: 'Transaksi sudah tertaut dengan payment ' + existingLink + '.'
      };
    }

    var txType = String(tx.transaction_type || '').trim().toUpperCase();
    if (txType !== CONFIG.TRANSACTION_TYPE.CREDIT) {
      return {
        eligible: false,
        reason_code: 'NOT_CREDIT_TRANSACTION',
        message: 'Hanya mutasi CREDIT yang layak direkonsiliasi (diterima: ' + txType + ').'
      };
    }

    var source = String(tx.source || '').trim().toUpperCase();
    if (source !== CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO) {
      return {
        eligible: false,
        reason_code: 'UNSUPPORTED_SOURCE',
        message: 'Sumber transaksi bukan GMAIL_AUTO (diterima: ' + source + ').'
      };
    }

    var procStatus = String(tx.processing_status || '').trim().toUpperCase();
    if (procStatus !== CONFIG.PROCESSING_STATUS.PROCESSED) {
      return {
        eligible: false,
        reason_code: 'UNPROCESSED_TRANSACTION',
        message: 'Status pemrosesan transaksi bukan PROCESSED (' + procStatus + ').'
      };
    }

    var verStatus = String(tx.verification_status || '').trim().toUpperCase();
    if (verStatus === CONFIG.VERIFICATION_STATUS.REJECTED) {
      return {
        eligible: false,
        reason_code: 'REJECTED_TRANSACTION',
        message: 'Transaksi berstatus REJECTED.'
      };
    }
    if (verStatus === CONFIG.VERIFICATION_STATUS.VERIFIED) {
      return {
        eligible: false,
        already_linked: true,
        reason_code: 'TRANSACTION_ALREADY_VERIFIED',
        message: 'Transaksi sudah berstatus VERIFIED.'
      };
    }

    var amount = Number(tx.amount);
    if (isNaN(amount) || !isFinite(amount) || amount <= 0 || Math.floor(amount) !== amount) {
      return {
        eligible: false,
        reason_code: 'INVALID_AMOUNT',
        message: 'Nominal transaksi harus integer positif yang valid.'
      };
    }

    var bankCode = normalizeBankCode(tx.bank);
    if (!bankCode) {
      return {
        eligible: false,
        reason_code: 'MISSING_BANK',
        message: 'Bank transaksi tidak diketahui.'
      };
    }

    return {
      eligible: true,
      transaction_id: txId,
      bank_code: bankCode,
      amount: amount
    };
  }

  /**
   * Validates whether a payment (+ donation + reverse link check) is eligible.
   */
  function validatePaymentEligibility(payment, donation, linkedPaymentIdsMap) {
    if (!payment || typeof payment !== 'object') {
      return { eligible: false, reason_code: 'INVALID_PAYMENT', message: 'Objek payment tidak valid.' };
    }

    var paymentId = String(payment.id || '').trim();
    if (!paymentId) {
      return { eligible: false, reason_code: 'MISSING_PAYMENT_ID', message: 'payment.id wajib ada.' };
    }

    var method = String(payment.method_type || '').trim().toUpperCase();
    if (method !== CONFIG.PAYMENT_METHOD.MANUAL_BANK_TRANSFER) {
      return {
        eligible: false,
        reason_code: 'NON_MANUAL_BANK_METHOD',
        message: 'Metode pembayaran bukan MANUAL_BANK_TRANSFER (' + method + ').'
      };
    }

    var existingExtRef = String(payment.external_reference_id || '').trim();
    if (existingExtRef) {
      return {
        eligible: false,
        already_linked: true,
        reason_code: 'PAYMENT_ALREADY_LINKED',
        message: 'Payment sudah memiliki external_reference_id: ' + existingExtRef
      };
    }

    if (linkedPaymentIdsMap && linkedPaymentIdsMap[paymentId]) {
      return {
        eligible: false,
        already_linked: true,
        reason_code: 'PAYMENT_REVERSE_LINKED',
        message: 'Payment sudah tertaut dari transaksi ' + linkedPaymentIdsMap[paymentId]
      };
    }

    var payStatus = String(payment.status || '').trim().toUpperCase();
    if (OPEN_PAYMENT_STATUSES.indexOf(payStatus) === -1) {
      return {
        eligible: false,
        reason_code: payStatus === 'EXPIRED' ? 'PAYMENT_EXPIRED' : 'PAYMENT_NOT_OPEN',
        message: 'Status payment tidak terbuka untuk rekonsiliasi (' + payStatus + ').'
      };
    }

    if (!donation || typeof donation !== 'object') {
      return {
        eligible: false,
        reason_code: 'MISSING_DONATION',
        message: 'Record donasi terkait tidak ditemukan.'
      };
    }

    var donStatus = String(donation.status || '').trim().toUpperCase();
    if (donStatus !== CONFIG.DONATION_STATUS.PENDING) {
      return {
        eligible: false,
        reason_code: donStatus === 'EXPIRED' ? 'DONATION_EXPIRED' : 'DONATION_NOT_PENDING',
        message: 'Status donasi bukan PENDING (' + donStatus + ').'
      };
    }

    var payAmount = Number(payment.amount);
    if (isNaN(payAmount) || !isFinite(payAmount) || payAmount <= 0 || Math.floor(payAmount) !== payAmount) {
      return {
        eligible: false,
        reason_code: 'INVALID_PAYMENT_AMOUNT',
        message: 'Nominal payment tidak valid.'
      };
    }

    var channelCode = normalizeBankCode(payment.channel_code);
    if (!channelCode) {
      return {
        eligible: false,
        reason_code: 'MISSING_CHANNEL_CODE',
        message: 'channel_code payment tidak valid.'
      };
    }

    return {
      eligible: true,
      payment_id: paymentId,
      donation_id: String(payment.donation_id || donation.id || '').trim(),
      channel_code: channelCode,
      amount: payAmount
    };
  }

  /**
   * Verifies transaction timestamp lies inside [created_at, grace_period_expires_at || expires_at].
   */
  function checkOrderTimeWindow(tx, payment) {
    var txMs = parseTimestampMs(tx.transaction_date);
    if (isNaN(txMs)) {
      return { valid: false, reason_code: 'INVALID_TRANSACTION_DATE' };
    }

    var createdMs = parseTimestampMs(payment.created_at);
    var endMs = parseTimestampMs(payment.grace_period_expires_at || payment.expires_at);
    if (isNaN(createdMs) || isNaN(endMs) || endMs < createdMs) {
      return { valid: false, reason_code: 'INVALID_ORDER_WINDOW' };
    }

    if (txMs < createdMs) {
      return { valid: false, reason_code: 'BEFORE_ORDER_CREATED' };
    }
    if (txMs > endMs) {
      return { valid: false, reason_code: 'ORDER_WINDOW_EXPIRED' };
    }

    return { valid: true, txMs: txMs, createdMs: createdMs, endMs: endMs };
  }

  function buildLinkedPaymentIdsMap(allTransactions) {
    var map = {};
    if (!Array.isArray(allTransactions)) return map;
    for (var i = 0; i < allTransactions.length; i++) {
      var t = allTransactions[i];
      if (!t) continue;
      var pid = String(t.matched_payment_id || '').trim();
      if (pid && !map[pid]) {
        map[pid] = String(t.transaction_id || 'LINKED');
      }
    }
    return map;
  }

  function buildDonationMap(donations) {
    var map = {};
    if (!Array.isArray(donations)) return map;
    for (var i = 0; i < donations.length; i++) {
      var d = donations[i];
      if (d && d.id) {
        map[String(d.id).trim()] = d;
      }
    }
    return map;
  }

  /**
   * Evaluates one transaction against payments/donations and optional peer transactions
   * for bidirectional 1-to-1 ambiguity detection. Pure / non-mutating.
   */
  function evaluateTransaction(tx, payments, donations, options) {
    var opts = options || {};
    var allPayments = Array.isArray(payments) ? payments : [];
    var donationMap = Array.isArray(donations) ? buildDonationMap(donations) : (donations || {});
    var peerTransactions = Array.isArray(opts.allTransactions) ? opts.allTransactions : [tx];
    var linkedPaymentMap = buildLinkedPaymentIdsMap(peerTransactions);

    var txCheck = validateTransactionEligibility(tx);
    if (!txCheck.eligible) {
      return {
        transaction_id: tx && tx.transaction_id ? String(tx.transaction_id) : '',
        classification: EVAL.NO_MATCH,
        reason_code: txCheck.reason_code,
        message: txCheck.message,
        already_linked: Boolean(txCheck.already_linked),
        candidate_payment_ids: [],
        candidate_transaction_ids: [],
        mutated: false
      };
    }

    var matchingPayments = [];
    var expiredMatches = [];
    var linkedConflicts = [];

    for (var i = 0; i < allPayments.length; i++) {
      var p = allPayments[i];
      if (!p) continue;
      var don = donationMap[String(p.donation_id || '').trim()] || null;
      var payCheck = validatePaymentEligibility(p, don, linkedPaymentMap);

      if (!payCheck.eligible) {
        // Track exact bank + amount matches that were rejected due to expiration or existing link
        if (normalizeBankCode(p.channel_code) === txCheck.bank_code &&
            Math.round(Number(p.amount)) === txCheck.amount) {
          if (payCheck.already_linked) {
            linkedConflicts.push(String(p.id));
          } else if (payCheck.reason_code === 'PAYMENT_EXPIRED' || payCheck.reason_code === 'DONATION_EXPIRED') {
            expiredMatches.push(String(p.id));
          }
        }
        continue;
      }

      // Strict matching safety: bank/channel AND exact amount AND valid order window
      if (payCheck.channel_code !== txCheck.bank_code) {
        continue;
      }
      if (payCheck.amount !== txCheck.amount) {
        continue;
      }

      var win = checkOrderTimeWindow(tx, p);
      if (!win.valid) {
        if (win.reason_code === 'ORDER_WINDOW_EXPIRED') {
          expiredMatches.push(payCheck.payment_id);
        }
        continue;
      }

      matchingPayments.push(p);
    }

    if (matchingPayments.length === 0) {
      var noMatchReason = 'NO_ELIGIBLE_PAYMENT_MATCH';
      var noMatchMsg = 'Tidak ada order transfer bank terbuka yang cocok.';
      if (expiredMatches.length > 0) {
        noMatchReason = 'ORDER_WINDOW_EXPIRED';
        noMatchMsg = 'Order cocok secara nominal/bank tetapi sudah melewati masa kedaluwarsa.';
      } else if (linkedConflicts.length > 0) {
        noMatchReason = 'PAYMENT_ALREADY_LINKED';
        noMatchMsg = 'Order yang cocok sudah tertaut atau terbayar.';
      }
      return {
        transaction_id: txCheck.transaction_id,
        classification: EVAL.NO_MATCH,
        reason_code: noMatchReason,
        message: noMatchMsg,
        already_linked: linkedConflicts.length > 0 && expiredMatches.length === 0,
        candidate_payment_ids: [],
        candidate_transaction_ids: [],
        mutated: false
      };
    }

    if (matchingPayments.length > 1) {
      return {
        transaction_id: txCheck.transaction_id,
        classification: EVAL.AMBIGUOUS,
        reason_code: 'MULTIPLE_MATCHING_PAYMENTS',
        message: 'Satu mutasi cocok dengan lebih dari satu payment terbuka.',
        already_linked: false,
        candidate_payment_ids: matchingPayments.map(function (m) { return String(m.id); }),
        candidate_transaction_ids: [txCheck.transaction_id],
        mutated: false
      };
    }

    // Exactly 1 matching payment: now verify reverse cardinality (N tx -> 1 payment)
    var candidatePayment = matchingPayments[0];
    var competingTxIds = [];
    for (var j = 0; j < peerTransactions.length; j++) {
      var peer = peerTransactions[j];
      if (!peer) continue;
      var peerCheck = validateTransactionEligibility(peer);
      if (!peerCheck.eligible) continue;
      if (peerCheck.bank_code !== normalizeBankCode(candidatePayment.channel_code)) continue;
      if (peerCheck.amount !== Math.round(Number(candidatePayment.amount))) continue;
      if (!checkOrderTimeWindow(peer, candidatePayment).valid) continue;
      if (competingTxIds.indexOf(peerCheck.transaction_id) === -1) {
        competingTxIds.push(peerCheck.transaction_id);
      }
    }

    if (competingTxIds.length > 1) {
      return {
        transaction_id: txCheck.transaction_id,
        classification: EVAL.AMBIGUOUS,
        reason_code: 'MULTIPLE_MATCHING_TRANSACTIONS',
        message: 'Beberapa mutasi eligible cocok dengan satu payment yang sama.',
        already_linked: false,
        candidate_payment_ids: [String(candidatePayment.id)],
        candidate_transaction_ids: competingTxIds,
        mutated: false
      };
    }

    // 1-to-1 candidate found; verify destination account evidence before MATCH_CANDIDATE
    if (!hasProvenDestinationAccount(tx, candidatePayment, opts)) {
      var aliasReason = isGenericAccountAlias(tx.account_alias)
        ? 'GENERIC_ACCOUNT_ALIAS'
        : 'UNPROVEN_DESTINATION_ACCOUNT';
      return {
        transaction_id: txCheck.transaction_id,
        classification: EVAL.NEEDS_REVIEW,
        reason_code: aliasReason,
        message: 'Kandidat 1-to-1 ditemukan, namun bukti rekening tujuan belum terverifikasi. Memerlukan tinjauan manual.',
        already_linked: false,
        candidate_payment_ids: [String(candidatePayment.id)],
        candidate_transaction_ids: [txCheck.transaction_id],
        mutated: false
      };
    }

    return {
      transaction_id: txCheck.transaction_id,
      classification: EVAL.MATCH_CANDIDATE,
      reason_code: 'STRICT_1_TO_1_CANDIDATE',
      message: 'Memenuhi seluruh syarat kandidat 1-to-1 (hanya evaluasi, tidak mengubah status/ledger).',
      already_linked: false,
      candidate_payment_ids: [String(candidatePayment.id)],
      candidate_transaction_ids: [txCheck.transaction_id],
      mutated: false
    };
  }

  /**
   * Reads fresh sheet records via SpreadsheetService inside ScriptLock and evaluates
   * eligible bank transactions without modifying any tab or ledger.
   */
  function readAllRecordsFromSheet(tableName, env) {
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(tableName);
    if (!sheet || sheet.getLastRow() <= 1) return [];
    var cols = SpreadsheetService.getTableColumns(tableName);
    if (!cols || cols.length === 0) return [];

    var rows = sheet.getRange(2, 1, sheet.getLastRow() - 1, cols.length).getValues();
    var records = [];
    for (var i = 0; i < rows.length; i++) {
      if (!rows[i][0]) continue;
      var rec = { _rowNumber: i + 2 };
      for (var c = 0; c < cols.length; c++) {
        rec[cols[c]] = rows[i][c];
      }
      records.push(rec);
    }
    return records;
  }

  /**
   * Reads ALL rows from Transactions without any row cap while preserving
   * identical legacy transaction_category normalization and Date ISO formatting
   * as SpreadsheetService.getTransactions().
   */
  function readAllTransactionsNormalized(env) {
    var records = readAllRecordsFromSheet(CONFIG.SHEETS.TRANSACTIONS, env);
    for (var i = 0; i < records.length; i++) {
      var tx = records[i];
      if (tx.transaction_date instanceof Date) {
        tx.transaction_date = tx.transaction_date.toISOString();
      }
      if (tx.created_at instanceof Date) {
        tx.created_at = tx.created_at.toISOString();
      }
      tx.amount = Number(tx.amount) || 0;
      var normalizedCat = normalizeTransactionCategory(tx.transaction_category);
      if (!normalizedCat) {
        if (String(tx.source || '').trim() !== 'GMAIL_AUTO' &&
            String(tx.transaction_type || '').toUpperCase() === 'CREDIT') {
          normalizedCat = CONFIG.TRANSACTION_CATEGORY.DONATION;
        } else {
          normalizedCat = classifyTransactionCategory(tx.transaction_type, tx.description, '');
        }
      }
      tx.transaction_category = normalizedCat;
    }
    return records;
  }

  /**
   * Concurrency-safe batch evaluation with ScriptLock and fresh state re-read.
   * Guarantees zero mutations to Transactions, Payments, Donations, or Daily Summary.
   */
  function evaluatePendingTransactions(env, options) {
    var opts = options || {};
    var lock = null;
    try {
      if (typeof LockService !== 'undefined' && LockService.getScriptLock) {
        lock = LockService.getScriptLock();
        var hasLock = lock.tryLock(15000);
        if (!hasLock) {
          return {
            success: false,
            statusCode: 429,
            error: 'LOCK_TIMEOUT',
            message: 'Gagal memperoleh ScriptLock untuk evaluasi rekonsiliasi.',
            results: [],
            mutated: false
          };
        }
      }

      // Fresh re-read inside lock so evaluation always reflects latest committed state
      var transactions = readAllTransactionsNormalized(env);
      var payments = readAllRecordsFromSheet(CONFIG.SHEETS.PAYMENTS, env);
      var donations = readAllRecordsFromSheet(CONFIG.SHEETS.DONATIONS, env);

      var evalOpts = {
        allTransactions: transactions,
        destinationEvidenceProven: opts.destinationEvidenceProven === true
      };

      var summary = {
        NO_MATCH: 0,
        AMBIGUOUS: 0,
        NEEDS_REVIEW: 0,
        MATCH_CANDIDATE: 0
      };
      var results = [];

      for (var i = 0; i < transactions.length; i++) {
        var res = evaluateTransaction(transactions[i], payments, donations, evalOpts);
        if (summary[res.classification] !== undefined) {
          summary[res.classification]++;
        }
        results.push(res);
      }

      return {
        success: true,
        statusCode: 200,
        re_read_verified: true,
        lock_protected: true,
        mutated: false,
        summary: summary,
        results: results
      };
    } finally {
      if (lock) {
        try {
          lock.releaseLock();
        } catch (relErr) {
          Logger.log('ReconciliationService lock release warning: ' + relErr.message);
        }
      }
    }
  }

  /**
   * Computes deterministic masked alias matching BankParsers.maskAccountNumber(bank, rawAcc).
   */
  function normalizeMaskedAccountAlias(alias) {
    var upper = String(alias || '').trim().toUpperCase();
    if (!upper) return '';
    if (upper.indexOf('MDR-') === 0) {
      return 'MANDIRI-' + upper.substring(4);
    }
    return upper;
  }

  function buildExpectedMaskedAccount(bankCode, rawAccountNumber) {
    var code = normalizeBankCode(bankCode);
    var digitsOnly = String(rawAccountNumber || '').replace(/[^0-9]/g, '');
    if (!code || !digitsOnly) return '';
    if (digitsOnly.length <= 4) {
      return code + '-' + digitsOnly;
    }
    var prefix = digitsOnly.substring(0, 4);
    var suffix = digitsOnly.substring(digitsOnly.length - 3);
    return code + '-' + prefix + '***' + suffix;
  }

  /**
   * Server-side persistent verification of destination account evidence for commit.
   * NEVER trusts caller booleans (such as destinationEvidenceProven or
   * tx.destination_account_verified). Verifies strictly from persistent config:
   *   1. tx.account_alias is non-generic
   *   2. Official destination account exists & enabled in BANK_TRANSFER_ACCOUNTS
   *   3. Bank Configuration tab confirms bank enabled + VERIFIED + real_fixture_count > 0
   *   4. tx.account_alias matches masked official destination account_number
   */
  function verifyPersistentDestinationEvidence(tx, payment, env) {
    if (!tx || !payment) {
      return { verified: false, reason_code: 'UNPROVEN_DESTINATION_ACCOUNT', message: 'Data transaksi atau payment tidak lengkap.' };
    }
    var txAlias = String(tx.account_alias || '').trim();
    if (isGenericAccountAlias(txAlias)) {
      return {
        verified: false,
        reason_code: 'GENERIC_ACCOUNT_ALIAS',
        message: 'account_alias transaksi bersifat generik/kosong sehingga butuh peninjauan manual.'
      };
    }

    var channelCode = normalizeBankCode(payment.channel_code);
    var officialAccount = (typeof getConfiguredBankTransferAccount === 'function')
      ? getConfiguredBankTransferAccount(channelCode)
      : null;
    if (!officialAccount) {
      return {
        verified: false,
        reason_code: 'UNPROVEN_DESTINATION_ACCOUNT',
        message: 'Rekening tujuan resmi untuk bank "' + channelCode + '" belum terkonfigurasi aktif di backend.'
      };
    }

    var bankConfigs = [];
    try {
      bankConfigs = SpreadsheetService.getBankConfigurations(env) || [];
    } catch (cfgErr) {
      bankConfigs = [];
    }

    var matchingBankCfg = null;
    for (var i = 0; i < bankConfigs.length; i++) {
      var bc = bankConfigs[i];
      if (bc && normalizeBankCode(bc.bank_name) === channelCode) {
        matchingBankCfg = bc;
        break;
      }
    }

    if (!matchingBankCfg ||
        matchingBankCfg.enabled !== true ||
        String(matchingBankCfg.parser_readiness || '').toUpperCase() !== CONFIG.PARSER_READINESS.VERIFIED ||
        Number(matchingBankCfg.real_fixture_count) <= 0) {
      return {
        verified: false,
        reason_code: 'PARSER_READINESS_UNVERIFIED',
        message: 'Kesiapan parser & fixture nyata bank "' + channelCode + '" belum berstatus VERIFIED.'
      };
    }

    var expectedMask = buildExpectedMaskedAccount(channelCode, officialAccount.account_number);
    var normalizedTxAlias = normalizeMaskedAccountAlias(txAlias);
    var normalizedExpectedMask = normalizeMaskedAccountAlias(expectedMask);
    if (!normalizedExpectedMask || normalizedTxAlias !== normalizedExpectedMask) {
      return {
        verified: false,
        reason_code: 'DESTINATION_ACCOUNT_MISMATCH',
        message: 'account_alias transaksi tidak cocok dengan masker rekening tujuan resmi organisasi.'
      };
    }

    return {
      verified: true,
      channel_code: channelCode,
      expected_masked_account: expectedMask
    };
  }

  function verifyFieldsMatch(tableName, id, expectedObj, env) {
    var fresh = SpreadsheetService.findRecordById(tableName, id, env);
    if (!fresh) return false;
    for (var key in expectedObj) {
      if (!Object.prototype.hasOwnProperty.call(expectedObj, key)) continue;
      var expected = expectedObj[key];
      var actual = fresh[key];
      if (typeof expected === 'number') {
        if (Number(actual) !== expected) return false;
      } else if (actual instanceof Date || expected instanceof Date) {
        var actualTime = (actual instanceof Date) ? actual.getTime() : Date.parse(String(actual || ''));
        var expectedTime = (expected instanceof Date) ? expected.getTime() : Date.parse(String(expected || ''));
        if (isNaN(actualTime) || isNaN(expectedTime) || actualTime !== expectedTime) {
          return false;
        }
      } else {
        if (String(actual === undefined || actual === null ? '' : actual).trim() !== String(expected === undefined || expected === null ? '' : expected).trim()) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Commits a verified 1-to-1 bank transfer reconciliation atomically with:
   *   - ScriptLock + fresh sheet re-read inside lock
   *   - Strict server-side destination evidence validation (ignores caller booleans)
   *   - Valid lifecycle transitions (INITIATED -> PENDING -> SUCCESS, PENDING -> PAID)
   *   - Verified multi-tab rollback and IN_DOUBT fail-safe on partial compensation failure
   */
  function commitReconciliation(commitInput, env) {
    var input = commitInput || {};
    var txId = String(input.transaction_id || '').trim();
    var requestedPaymentId = String(input.payment_id || '').trim();
    var actorId = String(input.actor_user_id || 'SYSTEM_RECONCILIATION').trim();

    if (!txId) {
      return {
        success: false,
        statusCode: 400,
        error: 'MISSING_TRANSACTION_ID',
        message: 'Parameter transaction_id wajib diisi.',
        mutated: false
      };
    }

    var lock = null;
    try {
      if (typeof LockService !== 'undefined' && LockService.getScriptLock) {
        lock = LockService.getScriptLock();
        var hasLock = lock.tryLock(15000);
        if (!hasLock) {
          return {
            success: false,
            statusCode: 429,
            error: 'LOCK_TIMEOUT',
            message: 'Sistem sedang menjalankan commit rekonsiliasi lain. Silakan coba kembali.',
            mutated: false
          };
        }
      }

      // 1. Fresh read inside ScriptLock (unlimited Transactions rows + legacy normalization)
      var transactions = readAllTransactionsNormalized(env);
      var payments = readAllRecordsFromSheet(CONFIG.SHEETS.PAYMENTS, env);
      var donations = readAllRecordsFromSheet(CONFIG.SHEETS.DONATIONS, env);
      var donationMap = buildDonationMap(donations);

      var tx = null;
      for (var ti = 0; ti < transactions.length; ti++) {
        if (String(transactions[ti].transaction_id || '').trim() === txId) {
          tx = transactions[ti];
          break;
        }
      }
      if (!tx) {
        return {
          success: false,
          statusCode: 404,
          error: 'TRANSACTION_NOT_FOUND',
          message: 'Transaksi "' + txId + '" tidak ditemukan.',
          mutated: false
        };
      }

      var paymentById = {};
      var extRefPayments = [];
      for (var pi = 0; pi < payments.length; pi++) {
        if (payments[pi] && payments[pi].id) {
          paymentById[String(payments[pi].id).trim()] = payments[pi];
          if (String(payments[pi].external_reference_id || '').trim() === txId) {
            extRefPayments.push(payments[pi]);
          }
        }
      }

      var existingTxLink = String(tx.matched_payment_id || '').trim();

      // 2a. Global external_reference_id uniqueness check BEFORE candidate matching
      if (extRefPayments.length > 0) {
        if (extRefPayments.length === 1) {
          var boundPay = extRefPayments[0];
          var boundPayId = String(boundPay.id).trim();
          var boundDon = donationMap[String(boundPay.donation_id || '').trim()] || null;
          var sameRequestedExt = !requestedPaymentId || requestedPaymentId === boundPayId;
          if (sameRequestedExt &&
              existingTxLink === boundPayId &&
              String(boundPay.status || '').toUpperCase() === CONFIG.PAYMENT_STATUS.SUCCESS &&
              boundDon &&
              String(boundDon.status || '').toUpperCase() === CONFIG.DONATION_STATUS.PAID) {
            return {
              success: true,
              statusCode: 200,
              duplicate: true,
              idempotent_replay: true,
              classification: 'ALREADY_COMMITTED',
              transaction_id: txId,
              payment_id: boundPay.id,
              donation_id: boundDon.id,
              payment_status: boundPay.status,
              donation_status: boundDon.status,
              mutated: false,
              message: 'Rekonsiliasi untuk transaksi dan payment ini sudah diselesaikan sebelumnya.'
            };
          }
        }
        return {
          success: false,
          statusCode: 409,
          error: 'TRANSACTION_ALREADY_BOUND_TO_PAYMENT',
          classification: EVAL.NO_MATCH,
          message: 'Transaksi "' + txId + '" sudah terikat ke external_reference_id payment lain atau dalam status tidak konsisten.',
          mutated: false
        };
      }

      // 2b. Remaining link check when tx.matched_payment_id is already populated
      if (existingTxLink) {
        return {
          success: false,
          statusCode: 409,
          error: 'TRANSACTION_ALREADY_LINKED',
          classification: EVAL.NO_MATCH,
          message: 'Transaksi sudah tertaut dengan payment ' + existingTxLink + '.',
          mutated: false
        };
      }

      if (requestedPaymentId) {
        var reqPay = paymentById[requestedPaymentId];
        if (!reqPay) {
          return {
            success: false,
            statusCode: 404,
            error: 'PAYMENT_NOT_FOUND',
            message: 'Payment "' + requestedPaymentId + '" tidak ditemukan.',
            mutated: false
          };
        }
        var reqDon = donationMap[String(reqPay.donation_id || '').trim()] || null;
        if (String(reqPay.external_reference_id || '').trim() &&
            String(reqPay.external_reference_id || '').trim() !== txId) {
          return {
            success: false,
            statusCode: 409,
            error: 'PAYMENT_ALREADY_LINKED',
            message: 'Payment sudah tertaut dengan transaksi lain (' + reqPay.external_reference_id + ').',
            mutated: false
          };
        }
        if (OPEN_PAYMENT_STATUSES.indexOf(String(reqPay.status || '').toUpperCase()) === -1 ||
            !reqDon || String(reqDon.status || '').toUpperCase() !== CONFIG.DONATION_STATUS.PENDING) {
          return {
            success: false,
            statusCode: 409,
            error: 'PAYMENT_OR_DONATION_TERMINAL',
            message: 'Status payment/donation tidak terbuka untuk rekonsiliasi.',
            mutated: false
          };
        }
      }

      // 3. Evaluate strict 1-to-1 eligibility (never trusting caller boolean flags)
      var evalRes = evaluateTransaction(tx, payments, donations, {
        allTransactions: transactions,
        destinationEvidenceProven: false
      });

      // evaluateTransaction with destinationEvidenceProven=false returns NEEDS_REVIEW when
      // a 1-to-1 candidate exists without explicit proven flag; reject NO_MATCH / AMBIGUOUS first.
      if (evalRes.classification === EVAL.NO_MATCH || evalRes.classification === EVAL.AMBIGUOUS) {
        var rejectStatus = evalRes.classification === EVAL.AMBIGUOUS ? 409 : 400;
        return {
          success: false,
          statusCode: rejectStatus,
          error: evalRes.reason_code,
          reason_code: evalRes.reason_code,
          classification: evalRes.classification,
          message: evalRes.message,
          candidate_payment_ids: evalRes.candidate_payment_ids,
          candidate_transaction_ids: evalRes.candidate_transaction_ids,
          mutated: false
        };
      }

      var candidatePaymentId = evalRes.candidate_payment_ids[0];
      if (requestedPaymentId && candidatePaymentId !== requestedPaymentId) {
        return {
          success: false,
          statusCode: 409,
          error: 'PAYMENT_MATCH_MISMATCH',
          classification: EVAL.NO_MATCH,
          message: 'Payment yang diminta (' + requestedPaymentId + ') tidak cocok dengan kandidat 1-to-1 yang valid.',
          mutated: false
        };
      }

      var targetPayment = paymentById[candidatePaymentId];
      var targetDonation = targetPayment ? donationMap[String(targetPayment.donation_id || '').trim()] : null;
      if (!targetPayment || !targetDonation) {
        return {
          success: false,
          statusCode: 404,
          error: 'CANDIDATE_RECORD_MISSING',
          message: 'Record payment atau donation kandidat tidak ditemukan.',
          mutated: false
        };
      }

      // 3b. Enforce unique code & minimum donation amount policy before commit
      var uniquePolicyCheck = validateUniqueCodePolicy(Math.round(Number(tx.amount)), targetDonation);
      if (!uniquePolicyCheck.valid) {
        return {
          success: false,
          statusCode: 400,
          error: uniquePolicyCheck.reason_code,
          classification: EVAL.NO_MATCH,
          reason_code: uniquePolicyCheck.reason_code,
          message: uniquePolicyCheck.message,
          mutated: false
        };
      }

      // 4. Mandatory persistent server-side destination account evidence check
      var evidence = verifyPersistentDestinationEvidence(tx, targetPayment, env);
      if (!evidence.verified) {
        return {
          success: false,
          statusCode: 422,
          error: evidence.reason_code,
          classification: EVAL.NEEDS_REVIEW,
          reason_code: evidence.reason_code,
          message: evidence.message,
          candidate_payment_ids: [targetPayment.id],
          candidate_transaction_ids: [txId],
          mutated: false
        };
      }

      // 5. Lifecycle transition validation (INITIATED -> PENDING -> SUCCESS; PENDING -> PAID)
      var curPayStatus = String(targetPayment.status || '').trim().toUpperCase();
      var curDonStatus = String(targetDonation.status || '').trim().toUpperCase();
      if (curPayStatus === CONFIG.PAYMENT_STATUS.INITIATED) {
        if (!SpreadsheetService.isValidPaymentStatusTransition('INITIATED', 'PENDING') ||
            !SpreadsheetService.isValidPaymentStatusTransition('PENDING', 'SUCCESS')) {
          return {
            success: false,
            statusCode: 409,
            error: 'INVALID_PAYMENT_TRANSITION',
            message: 'Transisi status payment INITIATED -> PENDING -> SUCCESS ditolak validator.',
            mutated: false
          };
        }
      } else if (!SpreadsheetService.isValidPaymentStatusTransition(curPayStatus, CONFIG.PAYMENT_STATUS.SUCCESS)) {
        return {
          success: false,
          statusCode: 409,
          error: 'INVALID_PAYMENT_TRANSITION',
          message: 'Transisi status payment dari ' + curPayStatus + ' ke SUCCESS tidak diizinkan.',
          mutated: false
        };
      }

      if (!SpreadsheetService.isValidDonationStatusTransition(curDonStatus, CONFIG.DONATION_STATUS.PAID) ||
          !SpreadsheetService.isConsistentDonationPaymentStatus(CONFIG.DONATION_STATUS.PAID, CONFIG.PAYMENT_STATUS.SUCCESS)) {
        return {
          success: false,
          statusCode: 409,
          error: 'INVALID_DONATION_TRANSITION',
          message: 'Transisi status donasi dari ' + curDonStatus + ' ke PAID tidak valid.',
          mutated: false
        };
      }

      // 6. Snapshot pre-commit states & log INTENDED audit entry
      var snapPayment = {
        status: targetPayment.status,
        paid_amount: Number(targetPayment.paid_amount) || 0,
        external_reference_id: targetPayment.external_reference_id || '',
        reconciliation_decision: targetPayment.reconciliation_decision || CONFIG.RECONCILIATION_DECISION.NONE,
        match_confidence_score: Number(targetPayment.match_confidence_score) || 0,
        paid_at: targetPayment.paid_at || '',
        updated_at: targetPayment.updated_at || ''
      };
      var snapDonation = {
        status: targetDonation.status,
        actual_received_amount: Number(targetDonation.actual_received_amount) || 0,
        paid_at: targetDonation.paid_at || '',
        updated_at: targetDonation.updated_at || ''
      };
      var snapTx = {
        matched_payment_id: tx.matched_payment_id || '',
        verification_status: tx.verification_status || CONFIG.VERIFICATION_STATUS.UNVERIFIED,
        transaction_category: tx.transaction_category || CONFIG.TRANSACTION_CATEGORY.TRANSFER_IN
      };

      var nowIso = new Date().toISOString();
      var paidAtIso = tx.transaction_date || nowIso;
      var txAmount = Math.round(Number(tx.amount));

      try {
        SpreadsheetService.logAudit({
          action: CONFIG.AUDIT_ACTIONS.UPDATE_PAYMENT_STATUS,
          actor_user_id: actorId,
          entity_type: 'payments',
          entity_id: targetPayment.id,
          reason: 'RECONCILIATION_COMMIT_INTENDED: tx=' + txId + ', don=' + targetDonation.id,
          before_state: { payment: snapPayment, donation: snapDonation, transaction: snapTx },
          after_state: {
            payment_status: CONFIG.PAYMENT_STATUS.SUCCESS,
            donation_status: CONFIG.DONATION_STATUS.PAID,
            matched_payment_id: targetPayment.id,
            external_reference_id: txId
          },
          status: 'INTENDED'
        }, { isCritical: true, throwOnError: true }, env);
      } catch (intendedAuditErr) {
        return {
          success: false,
          statusCode: 500,
          error: 'CRITICAL_AUDIT_FAILED',
          rolled_back: false,
          in_doubt: false,
          mutated: false,
          message: 'Gagal mencatat audit intent sebelum mutasi finansial: ' + intendedAuditErr.message
        };
      }

      // 7. Ordered multi-sheet commit with read-back checks & verified compensation
      var modified = { payment: false, donation: false, tx: false };
      try {
        if (curPayStatus === CONFIG.PAYMENT_STATUS.INITIATED) {
          modified.payment = true;
          var pendingRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, targetPayment.id, {
            status: CONFIG.PAYMENT_STATUS.PENDING,
            updated_at: nowIso
          }, env);
          if (!pendingRes || !pendingRes.success) {
            throw new Error('Gagal transisi payment INITIATED -> PENDING');
          }
          if (!verifyFieldsMatch(CONFIG.SHEETS.PAYMENTS, targetPayment.id, { status: CONFIG.PAYMENT_STATUS.PENDING }, env)) {
            throw new Error('Verifikasi read-back payment PENDING gagal');
          }
        }

        modified.payment = true;
        var paymentSuccessUpdates = {
          status: CONFIG.PAYMENT_STATUS.SUCCESS,
          paid_amount: txAmount,
          external_reference_id: txId,
          reconciliation_decision: CONFIG.RECONCILIATION_DECISION.AUTO_MATCHED,
          match_confidence_score: 100,
          paid_at: paidAtIso,
          updated_at: nowIso
        };
        var payRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, targetPayment.id, paymentSuccessUpdates, env);
        if (!payRes || !payRes.success) {
          throw new Error('Gagal memperbarui payment ke SUCCESS');
        }
        if (!verifyFieldsMatch(CONFIG.SHEETS.PAYMENTS, targetPayment.id, {
          status: CONFIG.PAYMENT_STATUS.SUCCESS,
          paid_amount: txAmount,
          external_reference_id: txId
        }, env)) {
          throw new Error('Verifikasi read-back payment SUCCESS gagal');
        }

        modified.donation = true;
        var donationPaidUpdates = {
          status: CONFIG.DONATION_STATUS.PAID,
          actual_received_amount: txAmount,
          paid_at: paidAtIso,
          updated_at: nowIso
        };
        var donRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, targetDonation.id, donationPaidUpdates, env);
        if (!donRes || !donRes.success) {
          throw new Error('Gagal memperbarui donation ke PAID');
        }
        if (!verifyFieldsMatch(CONFIG.SHEETS.DONATIONS, targetDonation.id, {
          status: CONFIG.DONATION_STATUS.PAID,
          actual_received_amount: txAmount
        }, env)) {
          throw new Error('Verifikasi read-back donation PAID gagal');
        }

        modified.tx = true;
        var txLinkUpdates = {
          matched_payment_id: targetPayment.id,
          verification_status: CONFIG.VERIFICATION_STATUS.VERIFIED,
          transaction_category: CONFIG.TRANSACTION_CATEGORY.DONATION
        };
        var txRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.TRANSACTIONS, txId, txLinkUpdates, env);
        if (!txRes || !txRes.success) {
          throw new Error('Gagal memperbarui link transaksi di tab Transactions');
        }
        if (!verifyFieldsMatch(CONFIG.SHEETS.TRANSACTIONS, txId, txLinkUpdates, env)) {
          throw new Error('Verifikasi read-back transaksi link gagal');
        }

        SpreadsheetService.logAudit({
          action: CONFIG.AUDIT_ACTIONS.UPDATE_PAYMENT_STATUS,
          actor_user_id: actorId,
          entity_type: 'payments',
          entity_id: targetPayment.id,
          reason: 'RECONCILIATION_COMMIT_COMPLETED: tx=' + txId + ', don=' + targetDonation.id,
          before_state: { payment_status: snapPayment.status, donation_status: snapDonation.status },
          after_state: {
            payment_status: CONFIG.PAYMENT_STATUS.SUCCESS,
            donation_status: CONFIG.DONATION_STATUS.PAID,
            matched_payment_id: targetPayment.id,
            external_reference_id: txId
          },
          status: 'SUCCESS'
        }, { isCritical: true, throwOnError: true }, env);

        return {
          success: true,
          statusCode: 200,
          duplicate: false,
          classification: 'COMMITTED',
          transaction_id: txId,
          payment_id: targetPayment.id,
          donation_id: targetDonation.id,
          payment_status: CONFIG.PAYMENT_STATUS.SUCCESS,
          donation_status: CONFIG.DONATION_STATUS.PAID,
          reconciliation_decision: CONFIG.RECONCILIATION_DECISION.AUTO_MATCHED,
          paid_amount: txAmount,
          mutated: true,
          message: 'Rekonsiliasi berhasil dikomit secara konsisten.'
        };
      } catch (writeErr) {
        // Compensate ONLY records touched by this commit, in reverse order, with read-back check
        var rollbackVerified = true;
        var rollbackErrors = [];

        if (modified.tx) {
          try {
            var rbTx = SpreadsheetService.updateRecordById(CONFIG.SHEETS.TRANSACTIONS, txId, snapTx, env);
            if (!rbTx || !rbTx.success || !verifyFieldsMatch(CONFIG.SHEETS.TRANSACTIONS, txId, snapTx, env)) {
              rollbackVerified = false;
              rollbackErrors.push('tx_rollback_unverified');
            }
          } catch (rbTxErr) {
            rollbackVerified = false;
            rollbackErrors.push(rbTxErr.message);
          }
        }

        if (modified.donation) {
          try {
            var rbDon = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, targetDonation.id, snapDonation, env);
            if (!rbDon || !rbDon.success || !verifyFieldsMatch(CONFIG.SHEETS.DONATIONS, targetDonation.id, snapDonation, env)) {
              rollbackVerified = false;
              rollbackErrors.push('donation_rollback_unverified');
            }
          } catch (rbDonErr) {
            rollbackVerified = false;
            rollbackErrors.push(rbDonErr.message);
          }
        }

        if (modified.payment) {
          try {
            var rbPay = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, targetPayment.id, snapPayment, env);
            if (!rbPay || !rbPay.success || !verifyFieldsMatch(CONFIG.SHEETS.PAYMENTS, targetPayment.id, snapPayment, env)) {
              rollbackVerified = false;
              rollbackErrors.push('payment_rollback_unverified');
            }
          } catch (rbPayErr) {
            rollbackVerified = false;
            rollbackErrors.push(rbPayErr.message);
          }
        }

        if (rollbackVerified) {
          try {
            SpreadsheetService.logAudit({
              action: CONFIG.AUDIT_ACTIONS.UPDATE_PAYMENT_STATUS,
              actor_user_id: actorId,
              entity_type: 'payments',
              entity_id: targetPayment.id,
              reason: 'RECONCILIATION_ROLLBACK_VERIFIED: ' + writeErr.message,
              before_state: { payment_status: snapPayment.status, donation_status: snapDonation.status },
              after_state: { rolled_back: true },
              status: 'COMPENSATED'
            }, { isCritical: false }, env);
          } catch (rbAuditErr) {}

          return {
            success: false,
            statusCode: 500,
            error: 'RECONCILIATION_COMMIT_ROLLED_BACK',
            rolled_back: true,
            in_doubt: false,
            mutated: false,
            message: 'Commit rekonsiliasi gagal dan seluruh perubahan telah dikembalikan secara terverifikasi.'
          };
        }

        // Rollback unverified or failed -> enforce non-DONATION transaction state,
        // non-SUCCESS payment state, and persist IN_DOUBT with read-back verification.
        var inDoubtUpdatedAt = new Date().toISOString();
        var inDoubtPersisted = false;
        try {
          var donInDoubtRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, targetDonation.id, {
            status: CONFIG.DONATION_STATUS.IN_DOUBT,
            updated_at: inDoubtUpdatedAt
          }, env);
          if (donInDoubtRes && donInDoubtRes.success &&
              verifyFieldsMatch(CONFIG.SHEETS.DONATIONS, targetDonation.id, { status: CONFIG.DONATION_STATUS.IN_DOUBT }, env)) {
            inDoubtPersisted = true;
          }
        } catch (idErr) {
          inDoubtPersisted = false;
        }

        // Restore transaction_category to pre-commit non-DONATION snapshot + NEEDS_REVIEW
        // so dashboard KPIs NEVER treat unverified commit as DONATION.
        var txRecovered = false;
        var safeTxRecovery = {
          matched_payment_id: snapTx.matched_payment_id,
          verification_status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
          transaction_category: snapTx.transaction_category
        };
        try {
          var txRecRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.TRANSACTIONS, txId, safeTxRecovery, env);
          if (txRecRes && txRecRes.success &&
              verifyFieldsMatch(CONFIG.SHEETS.TRANSACTIONS, txId, safeTxRecovery, env)) {
            txRecovered = true;
          }
        } catch (txIdErr) {
          txRecovered = false;
        }

        // Never leave Payments = SUCCESS when Donations != PAID
        var freshPayAfterRb = null;
        try {
          freshPayAfterRb = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, targetPayment.id, env);
        } catch (fpErr) {}
        var paymentConsistent = !freshPayAfterRb ||
          String(freshPayAfterRb.status || '').toUpperCase() !== CONFIG.PAYMENT_STATUS.SUCCESS;
        if (!paymentConsistent) {
          var safePaymentFallback = {
            status: CONFIG.PAYMENT_STATUS.FAILED,
            paid_amount: 0,
            external_reference_id: '',
            reconciliation_decision: CONFIG.RECONCILIATION_DECISION.AMBIGUOUS,
            match_confidence_score: 0,
            paid_at: '',
            updated_at: inDoubtUpdatedAt
          };
          try {
            var payFbRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, targetPayment.id, safePaymentFallback, env);
            if (payFbRes && payFbRes.success &&
                verifyFieldsMatch(CONFIG.SHEETS.PAYMENTS, targetPayment.id, {
                  status: CONFIG.PAYMENT_STATUS.FAILED,
                  paid_amount: 0,
                  external_reference_id: ''
                }, env)) {
              paymentConsistent = true;
            }
          } catch (payFbErr) {
            paymentConsistent = false;
          }
        }

        try {
          SpreadsheetService.logAudit({
            action: 'IN_DOUBT_RECONCILIATION',
            actor_user_id: actorId,
            entity_type: 'donations',
            entity_id: targetDonation.id,
            reason: 'ROLLBACK_FAILED (' + rollbackErrors.join('; ') + '): ' + writeErr.message +
              ' | in_doubt_persisted=' + inDoubtPersisted +
              ', payment_consistent=' + paymentConsistent +
              ', tx_recovered=' + txRecovered,
            before_state: { payment_status: snapPayment.status, donation_status: snapDonation.status },
            after_state: {
              donation_status: inDoubtPersisted ? CONFIG.DONATION_STATUS.IN_DOUBT : 'UNPERSISTED',
              payment_consistent: paymentConsistent,
              tx_recovered: txRecovered
            },
            status: inDoubtPersisted ? 'IN_DOUBT' : 'IN_DOUBT_UNPERSISTED'
          }, { isCritical: false }, env);
        } catch (idAuditErr) {}

        if (!inDoubtPersisted) {
          return {
            success: false,
            statusCode: 500,
            error: 'RECONCILIATION_IN_DOUBT_UNPERSISTED',
            rolled_back: false,
            in_doubt: false,
            in_doubt_persisted: false,
            payment_consistent: paymentConsistent,
            tx_recovered: txRecovered,
            mutated: true,
            donation_id: targetDonation.id,
            payment_id: targetPayment.id,
            transaction_id: txId,
            message: 'Kompensasi gagal terverifikasi dan penandaan IN_DOUBT pada Donations gagal terpersisten. Diperlukan intervensi manual segera.'
          };
        }

        return {
          success: false,
          statusCode: 500,
          error: 'RECONCILIATION_IN_DOUBT',
          rolled_back: false,
          in_doubt: true,
          in_doubt_persisted: true,
          payment_consistent: paymentConsistent,
          tx_recovered: txRecovered,
          mutated: true,
          donation_id: targetDonation.id,
          payment_id: targetPayment.id,
          transaction_id: txId,
          message: paymentConsistent
            ? 'Kompensasi gagal terverifikasi. Pesanan ditandai IN_DOUBT untuk rekonsiliasi manual.'
            : 'Kompensasi gagal terverifikasi; pesanan ditandai IN_DOUBT namun status payment SUCCESS belum berhasil dipulihkan.'
        };
      }
    } finally {
      if (lock) {
        try {
          lock.releaseLock();
        } catch (relErr) {
          Logger.log('ReconciliationService lock release warning: ' + relErr.message);
        }
      }
    }
  }

  /**
   * ==========================================================================
   * SPRINT 3.3.3.3 — MANUAL RECONCILIATION SERVICE & RBAC
   *
   * Strict role-checked manual review queue, candidate detail inspection, and
   * MATCH/REJECT resolution by TREASURER / ADMIN under ScriptLock + AuditLogs.
   * ==========================================================================
   */

  function authorizeManualActor(params, env) {
    // Never trust client-supplied role/roles in params; resolve from server-side UserService.
    var actorUserId = String((params && params.actor_user_id) || '').trim();
    if (!actorUserId) {
      return {
        authorized: false,
        statusCode: 401,
        error: 'UNAUTHORIZED',
        message: 'Identitas aktor terverifikasi (actor_user_id) wajib disertakan.'
      };
    }

    if (typeof UserService === 'undefined' || typeof UserService.getUserById !== 'function') {
      return {
        authorized: false,
        statusCode: 403,
        error: 'FORBIDDEN',
        message: 'Layanan otorisasi RBAC tidak tersedia (fail-closed).'
      };
    }

    var actor = UserService.getUserById(actorUserId, env);
    if (!actor) {
      return {
        authorized: false,
        statusCode: 401,
        error: 'SESSION_INVALID',
        message: 'Akun pengelola tidak ditemukan di sistem.'
      };
    }

    if (String(actor.account_status || '').toUpperCase() !== CONFIG.ACCOUNT_STATUS.ACTIVE) {
      return {
        authorized: false,
        statusCode: 403,
        error: 'ACCOUNT_DISABLED',
        message: 'Akun Anda tidak aktif atau sedang ditangguhkan.'
      };
    }

    var roles = Array.isArray(actor.roles) ? actor.roles : [];
    var hasAuthorizedRole = false;
    for (var i = 0; i < roles.length; i++) {
      var rUpper = String(roles[i] || '').trim().toUpperCase();
      if (rUpper === CONFIG.ROLES.TREASURER || rUpper === CONFIG.ROLES.ADMIN) {
        hasAuthorizedRole = true;
        break;
      }
    }

    if (!hasAuthorizedRole) {
      return {
        authorized: false,
        statusCode: 403,
        error: 'FORBIDDEN',
        message: 'Akses ditolak: hanya role TREASURER (Bendahara) atau ADMIN yang diizinkan melakukan rekonsiliasi manual.'
      };
    }

    return {
      authorized: true,
      actor: {
        user_id: actor.user_id,
        roles: roles
      }
    };
  }

  function sanitizeSensitiveText(raw) {
    if (raw === null || raw === undefined) return '';
    var text = String(raw);
    // Redact email addresses
    text = text.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]');
    // Mask long digit sequences (>= 9 consecutive digits, e.g. full account numbers)
    text = text.replace(/\b(\d{3})\d{3,}(\d{3})\b/g, '$1***$2');
    // Scrub configured official account numbers if present verbatim
    if (typeof listConfiguredBankTransferAccounts === 'function') {
      try {
        var accs = listConfiguredBankTransferAccounts() || [];
        for (var i = 0; i < accs.length; i++) {
          var digits = String((accs[i] && accs[i].account_number) || '').replace(/[^0-9]/g, '');
          if (digits.length >= 6 && text.indexOf(digits) !== -1) {
            text = text.split(digits).join(digits.substring(0, 4) + '***' + digits.substring(digits.length - 3));
          }
        }
      } catch (e) {}
    }
    return text.trim();
  }

  function sanitizeTransactionForReview(tx, evalInfo) {
    var info = evalInfo || {};
    return {
      transaction_id: String(tx.transaction_id || '').trim(),
      bank: String(tx.bank || '').trim(),
      transaction_date: tx.transaction_date instanceof Date ? tx.transaction_date.toISOString() : (tx.transaction_date || ''),
      received_at: tx.received_at instanceof Date ? tx.received_at.toISOString() : (tx.received_at || ''),
      transaction_type: String(tx.transaction_type || '').trim(),
      amount: Number(tx.amount) || 0,
      description: sanitizeSensitiveText(tx.description || ''),
      account_alias: String(tx.account_alias || '').trim(),
      source: String(tx.source || '').trim(),
      verification_status: String(tx.verification_status || '').trim(),
      processing_status: String(tx.processing_status || '').trim(),
      transaction_category: String(tx.transaction_category || '').trim(),
      matched_payment_id: String(tx.matched_payment_id || '').trim(),
      review_status: info.review_status || info.classification || '',
      reason_code: info.reason_code || '',
      reason_message: info.message || '',
      candidate_payment_ids: Array.isArray(info.candidate_payment_ids) ? info.candidate_payment_ids.slice() : []
    };
  }

  function validateUniqueCodePolicy(txAmount, donation) {
    if (!donation || typeof donation !== 'object') {
      return { valid: false, reason_code: 'MISSING_DONATION', message: 'Record donasi tidak ditemukan.' };
    }
    var minDonation = (typeof CONFIG !== 'undefined' && Number(CONFIG.MIN_DONATION_AMOUNT)) || 10000;
    var minUnique = (typeof CONFIG !== 'undefined' && CONFIG.UNIQUE_CODE && Number(CONFIG.UNIQUE_CODE.MIN)) || 1;
    var maxUnique = (typeof CONFIG !== 'undefined' && CONFIG.UNIQUE_CODE && Number(CONFIG.UNIQUE_CODE.MAX)) || 999;

    var targetAmt = Number(donation.target_amount);
    var uniqueCode = Number(donation.unique_code);
    var totalAmt = Number(donation.total_amount);

    if (isNaN(targetAmt) || Math.floor(targetAmt) !== targetAmt || targetAmt < minDonation) {
      return {
        valid: false,
        reason_code: 'MIN_DONATION_POLICY_VIOLATION',
        message: 'Nominal donasi dasar di bawah batas minimum kebijakan (' + minDonation + ').'
      };
    }
    if (isNaN(uniqueCode) || Math.floor(uniqueCode) !== uniqueCode || uniqueCode < minUnique || uniqueCode > maxUnique) {
      return {
        valid: false,
        reason_code: 'UNIQUE_CODE_POLICY_VIOLATION',
        message: 'Kode unik tidak memenuhi rentang kebijakan (' + minUnique + '..' + maxUnique + ').'
      };
    }
    if (Math.round(targetAmt + uniqueCode) !== txAmount || (totalAmt > 0 && Math.round(totalAmt) !== txAmount)) {
      return {
        valid: false,
        reason_code: 'AMOUNT_MISMATCH',
        message: 'Nominal transaksi tidak cocok dengan target_amount + unique_code / total_amount.'
      };
    }
    return { valid: true };
  }

  function evaluateManualCandidateCheck(tx, payment, donation, allTransactions, env) {
    var linkedMap = buildLinkedPaymentIdsMap(allTransactions);
    var txCheck = validateTransactionEligibility(tx);
    if (!txCheck.eligible) {
      return {
        eligible: false,
        reason_code: txCheck.reason_code,
        message: txCheck.message
      };
    }

    var payCheck = validatePaymentEligibility(payment, donation, linkedMap);
    if (!payCheck.eligible) {
      return {
        eligible: false,
        already_linked: Boolean(payCheck.already_linked),
        reason_code: payCheck.reason_code,
        message: payCheck.message
      };
    }

    if (payCheck.channel_code !== txCheck.bank_code) {
      return {
        eligible: false,
        reason_code: 'BANK_MISMATCH',
        message: 'Bank transaksi (' + txCheck.bank_code + ') tidak sesuai channel payment (' + payCheck.channel_code + ').'
      };
    }

    if (payCheck.amount !== txCheck.amount) {
      return {
        eligible: false,
        reason_code: 'AMOUNT_MISMATCH',
        message: 'Nominal transaksi (' + txCheck.amount + ') tidak sama dengan nominal payment (' + payCheck.amount + ').'
      };
    }

    var uniqueCheck = validateUniqueCodePolicy(txCheck.amount, donation);
    if (!uniqueCheck.valid) {
      return {
        eligible: false,
        reason_code: uniqueCheck.reason_code,
        message: uniqueCheck.message
      };
    }

    var timeCheck = checkOrderTimeWindow(tx, payment);
    var requiresPeriodException = false;
    if (!timeCheck.valid) {
      if (timeCheck.reason_code === 'ORDER_WINDOW_EXPIRED') {
        requiresPeriodException = true;
      } else {
        return {
          eligible: false,
          reason_code: timeCheck.reason_code,
          message: 'Periode transaksi tidak valid untuk order ini (' + timeCheck.reason_code + ').'
        };
      }
    }

    var evidence = verifyPersistentDestinationEvidence(tx, payment, env);
    if (!evidence.verified && evidence.reason_code === 'DESTINATION_ACCOUNT_MISMATCH') {
      return {
        eligible: false,
        reason_code: evidence.reason_code,
        message: evidence.message
      };
    }

    return {
      eligible: true,
      requires_period_exception: requiresPeriodException,
      requires_proof_reference: !evidence.verified,
      persistent_evidence_verified: evidence.verified,
      reason_code: requiresPeriodException ? 'ORDER_WINDOW_EXPIRED' : (evidence.verified ? 'ELIGIBLE' : evidence.reason_code),
      message: requiresPeriodException
        ? 'Di luar jendela waktu order; memerlukan pengecualian periode eksplisit dan alasan audit.'
        : (evidence.verified ? 'Memenuhi seluruh validasi.' : 'Menunggu bukti referensi mutasi bank (proof_reference).')
    };
  }

  function sanitizePaymentCandidate(payment, donation, candidateCheck) {
    var chk = candidateCheck || {};
    var isAnon = donation
      ? (donation.is_anonymous === true || String(donation.is_anonymous || '').toLowerCase() === 'true')
      : true;
    return {
      payment_id: String(payment.id || '').trim(),
      donation_id: String(payment.donation_id || '').trim(),
      payment_number: String(payment.payment_number || '').trim(),
      method_type: String(payment.method_type || '').trim(),
      channel_code: String(payment.channel_code || '').trim(),
      amount: Number(payment.amount) || 0,
      status: String(payment.status || '').trim(),
      reconciliation_decision: String(payment.reconciliation_decision || '').trim(),
      created_at: payment.created_at instanceof Date ? payment.created_at.toISOString() : (payment.created_at || ''),
      expires_at: payment.expires_at instanceof Date ? payment.expires_at.toISOString() : (payment.expires_at || ''),
      grace_period_expires_at: payment.grace_period_expires_at instanceof Date
        ? payment.grace_period_expires_at.toISOString()
        : (payment.grace_period_expires_at || ''),
      donation_status: donation ? String(donation.status || '').trim() : '',
      program_id: donation ? String(donation.program_id || '').trim() : '',
      target_amount: donation ? (Number(donation.target_amount) || 0) : 0,
      unique_code: donation ? (Number(donation.unique_code) || 0) : 0,
      total_amount: donation ? (Number(donation.total_amount) || 0) : 0,
      is_anonymous: isAnon,
      eligible_for_manual_match: Boolean(chk.eligible),
      requires_period_exception: Boolean(chk.requires_period_exception),
      requires_proof_reference: Boolean(chk.requires_proof_reference),
      eligibility_reason_code: chk.reason_code || '',
      eligibility_message: chk.message || ''
    };
  }

  /**
   * Retrieve sanitized NEEDS_REVIEW and AMBIGUOUS transactions for Treasurer/Admin review queue.
   */
  function getManualReviewQueue(params, env) {
    var reqParams = params || {};
    var auth = authorizeManualActor(reqParams, env);
    if (!auth.authorized) {
      return {
        success: false,
        statusCode: auth.statusCode,
        error: auth.error,
        message: auth.message,
        data: [],
        mutated: false
      };
    }

    var statusFilter = String(reqParams.status || 'ALL').trim().toUpperCase();
    var rawLimit = parseInt(reqParams.limit || '50', 10);
    var limit = (!isNaN(rawLimit) && rawLimit > 0) ? Math.min(rawLimit, 200) : 50;

    var lock = null;
    try {
      if (typeof LockService !== 'undefined' && LockService.getScriptLock) {
        lock = LockService.getScriptLock();
        if (!lock.tryLock(15000)) {
          return {
            success: false,
            statusCode: 429,
            error: 'LOCK_TIMEOUT',
            message: 'Gagal memperoleh ScriptLock untuk membaca antrean rekonsiliasi.',
            data: [],
            mutated: false
          };
        }
      }

      var transactions = readAllTransactionsNormalized(env);
      var payments = readAllRecordsFromSheet(CONFIG.SHEETS.PAYMENTS, env);
      var donations = readAllRecordsFromSheet(CONFIG.SHEETS.DONATIONS, env);

      var queue = [];
      for (var i = 0; i < transactions.length; i++) {
        var tx = transactions[i];
        if (!tx || !tx.transaction_id) continue;

        var verStatus = String(tx.verification_status || '').trim().toUpperCase();
        var txLink = String(tx.matched_payment_id || '').trim();
        if (verStatus === CONFIG.VERIFICATION_STATUS.VERIFIED || verStatus === CONFIG.VERIFICATION_STATUS.REJECTED) {
          continue;
        }
        if (txLink && verStatus !== CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW) {
          continue;
        }

        var evalRes = evaluateTransaction(tx, payments, donations, {
          allTransactions: transactions,
          destinationEvidenceProven: false
        });

        var isAmbiguous = evalRes.classification === EVAL.AMBIGUOUS;
        var isNeedsReview = verStatus === CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW ||
          evalRes.classification === EVAL.NEEDS_REVIEW;

        if (!isAmbiguous && !isNeedsReview) {
          continue;
        }

        var reviewStatus = isAmbiguous ? EVAL.AMBIGUOUS : EVAL.NEEDS_REVIEW;
        if (statusFilter !== 'ALL' && statusFilter !== reviewStatus) {
          continue;
        }

        var reasonMsg = evalRes.message || '';
        if (verStatus === CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW && evalRes.classification === EVAL.NO_MATCH && !reasonMsg) {
          reasonMsg = 'Transaksi berstatus NEEDS_REVIEW dan memerlukan verifikasi manual Bendahara.';
        }

        var item = sanitizeTransactionForReview(tx, {
          review_status: reviewStatus,
          reason_code: verStatus === CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW && evalRes.classification === EVAL.NO_MATCH
            ? 'NEEDS_REVIEW_FLAGGED'
            : evalRes.reason_code,
          message: reasonMsg,
          candidate_payment_ids: evalRes.candidate_payment_ids
        });
        item.candidate_count = item.candidate_payment_ids.length;
        queue.push(item);
      }

      queue.sort(function (a, b) {
        return parseTimestampMs(b.transaction_date || b.received_at) - parseTimestampMs(a.transaction_date || a.received_at);
      });

      if (queue.length > limit) {
        queue = queue.slice(0, limit);
      }

      return {
        success: true,
        statusCode: 200,
        environment: env || CONFIG.DEFAULT_ENV,
        count: queue.length,
        data: queue,
        mutated: false
      };
    } finally {
      if (lock) {
        try { lock.releaseLock(); } catch (relErr) {}
      }
    }
  }

  /**
   * Retrieve sanitized transaction detail and related candidate payments for manual review.
   */
  function getManualReviewDetail(params, env) {
    var reqParams = params || {};
    var auth = authorizeManualActor(reqParams, env);
    if (!auth.authorized) {
      return {
        success: false,
        statusCode: auth.statusCode,
        error: auth.error,
        message: auth.message,
        mutated: false
      };
    }

    var txId = String(reqParams.transaction_id || '').trim();
    if (!txId) {
      return {
        success: false,
        statusCode: 400,
        error: 'MISSING_TRANSACTION_ID',
        message: 'Parameter transaction_id wajib diisi.',
        mutated: false
      };
    }

    var lock = null;
    try {
      if (typeof LockService !== 'undefined' && LockService.getScriptLock) {
        lock = LockService.getScriptLock();
        if (!lock.tryLock(15000)) {
          return {
            success: false,
            statusCode: 429,
            error: 'LOCK_TIMEOUT',
            message: 'Gagal memperoleh ScriptLock untuk detail rekonsiliasi.',
            mutated: false
          };
        }
      }

      var transactions = readAllTransactionsNormalized(env);
      var payments = readAllRecordsFromSheet(CONFIG.SHEETS.PAYMENTS, env);
      var donations = readAllRecordsFromSheet(CONFIG.SHEETS.DONATIONS, env);
      var donationMap = buildDonationMap(donations);

      var tx = null;
      for (var i = 0; i < transactions.length; i++) {
        if (String(transactions[i].transaction_id || '').trim() === txId) {
          tx = transactions[i];
          break;
        }
      }
      if (!tx) {
        return {
          success: false,
          statusCode: 404,
          error: 'TRANSACTION_NOT_FOUND',
          message: 'Transaksi "' + txId + '" tidak ditemukan.',
          mutated: false
        };
      }

      var evalRes = evaluateTransaction(tx, payments, donations, {
        allTransactions: transactions,
        destinationEvidenceProven: false
      });

      var verStatus = String(tx.verification_status || '').trim().toUpperCase();
      var reviewStatus = evalRes.classification === EVAL.AMBIGUOUS
        ? EVAL.AMBIGUOUS
        : (verStatus === CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW || evalRes.classification === EVAL.NEEDS_REVIEW
          ? EVAL.NEEDS_REVIEW
          : evalRes.classification);

      var txBank = normalizeBankCode(tx.bank);
      var txAmount = Math.round(Number(tx.amount));
      var candidateIds = Array.isArray(evalRes.candidate_payment_ids) ? evalRes.candidate_payment_ids : [];
      var candidates = [];
      var seenPayIds = {};

      for (var pIdx = 0; pIdx < payments.length; pIdx++) {
        var p = payments[pIdx];
        if (!p || !p.id) continue;
        var pid = String(p.id).trim();
        var method = String(p.method_type || '').trim().toUpperCase();
        if (method !== CONFIG.PAYMENT_METHOD.MANUAL_BANK_TRANSFER) continue;

        var inStrictList = candidateIds.indexOf(pid) !== -1;
        var sameBankOpen = normalizeBankCode(p.channel_code) === txBank &&
          OPEN_PAYMENT_STATUSES.indexOf(String(p.status || '').trim().toUpperCase()) !== -1 &&
          Math.round(Number(p.amount)) === txAmount;

        if (!inStrictList && !sameBankOpen) continue;
        if (seenPayIds[pid]) continue;
        seenPayIds[pid] = true;

        var don = donationMap[String(p.donation_id || '').trim()] || null;
        var chk = evaluateManualCandidateCheck(tx, p, don, transactions, env);
        candidates.push(sanitizePaymentCandidate(p, don, chk));
      }

      return {
        success: true,
        statusCode: 200,
        environment: env || CONFIG.DEFAULT_ENV,
        transaction: sanitizeTransactionForReview(tx, {
          review_status: reviewStatus,
          reason_code: evalRes.reason_code,
          message: evalRes.message,
          candidate_payment_ids: candidateIds
        }),
        candidates: candidates,
        mutated: false
      };
    } finally {
      if (lock) {
        try { lock.releaseLock(); } catch (relErr) {}
      }
    }
  }

  /**
   * Executes manual reconciliation decision (MATCH or REJECT) by authorized TREASURER/ADMIN.
   * Re-validates all constraints inside ScriptLock, enforces mandatory reason & critical AuditLogs,
   * and compensates on cross-sheet failures with read-back verification / IN_DOUBT fallback.
   */
  function resolveManualReconciliation(params, env) {
    var reqParams = params || {};
    var auth = authorizeManualActor(reqParams, env);
    if (!auth.authorized) {
      return {
        success: false,
        statusCode: auth.statusCode,
        error: auth.error,
        message: auth.message,
        mutated: false
      };
    }

    var actorId = auth.actor.user_id;
    var txId = String(reqParams.transaction_id || '').trim();
    var decision = String(reqParams.decision || '').trim().toUpperCase();
    var reason = String(reqParams.reason || '').trim();
    var requestedPaymentId = String(reqParams.payment_id || '').trim();
    var proofReference = String(reqParams.proof_reference || '').trim();
    var allowPeriodException = reqParams.allow_period_exception === true;
    var periodExceptionReason = String(reqParams.period_exception_reason || '').trim();

    if (!txId) {
      return {
        success: false,
        statusCode: 400,
        error: 'MISSING_TRANSACTION_ID',
        message: 'Parameter transaction_id wajib diisi.',
        mutated: false
      };
    }
    if (decision !== 'MATCH' && decision !== 'REJECT') {
      return {
        success: false,
        statusCode: 400,
        error: 'INVALID_DECISION',
        message: 'Keputusan harus MATCH atau REJECT.',
        mutated: false
      };
    }
    if (!reason) {
      return {
        success: false,
        statusCode: 400,
        error: 'REASON_REQUIRED',
        message: 'Alasan keputusan rekonsiliasi manual wajib diisi.',
        mutated: false
      };
    }
    if (decision === 'MATCH' && !requestedPaymentId) {
      return {
        success: false,
        statusCode: 400,
        error: 'MISSING_PAYMENT_ID',
        message: 'Parameter payment_id wajib dipilih untuk keputusan MATCH.',
        mutated: false
      };
    }

    var lock = null;
    try {
      if (typeof LockService !== 'undefined' && LockService.getScriptLock) {
        lock = LockService.getScriptLock();
        if (!lock.tryLock(15000)) {
          return {
            success: false,
            statusCode: 429,
            error: 'LOCK_TIMEOUT',
            message: 'Gagal memperoleh ScriptLock untuk resolusi manual.',
            mutated: false
          };
        }
      }

      // 1. Fresh read inside ScriptLock
      var transactions = readAllTransactionsNormalized(env);
      var payments = readAllRecordsFromSheet(CONFIG.SHEETS.PAYMENTS, env);
      var donations = readAllRecordsFromSheet(CONFIG.SHEETS.DONATIONS, env);
      var donationMap = buildDonationMap(donations);

      var tx = null;
      for (var ti = 0; ti < transactions.length; ti++) {
        if (String(transactions[ti].transaction_id || '').trim() === txId) {
          tx = transactions[ti];
          break;
        }
      }
      if (!tx) {
        return {
          success: false,
          statusCode: 404,
          error: 'TRANSACTION_NOT_FOUND',
          message: 'Transaksi "' + txId + '" tidak ditemukan.',
          mutated: false
        };
      }

      var paymentById = {};
      var extRefPayments = [];
      for (var pi = 0; pi < payments.length; pi++) {
        if (payments[pi] && payments[pi].id) {
          paymentById[String(payments[pi].id).trim()] = payments[pi];
          if (String(payments[pi].external_reference_id || '').trim() === txId) {
            extRefPayments.push(payments[pi]);
          }
        }
      }

      var existingTxLink = String(tx.matched_payment_id || '').trim();
      var curTxVerStatus = String(tx.verification_status || '').trim().toUpperCase();

      // ----------------------------------------------------------------------
      // DECISION BRANCH A: REJECT
      // ----------------------------------------------------------------------
      if (decision === 'REJECT') {
        if (extRefPayments.length > 0) {
          return {
            success: false,
            statusCode: 409,
            error: 'TRANSACTION_ALREADY_BOUND_TO_PAYMENT',
            message: 'Transaksi sudah terikat pada payment dan tidak dapat ditolak melalui jalur ini.',
            mutated: false
          };
        }
        if (existingTxLink) {
          return {
            success: false,
            statusCode: 409,
            error: 'TRANSACTION_ALREADY_LINKED',
            message: 'Transaksi sudah tertaut ke payment ' + existingTxLink + '.',
            mutated: false
          };
        }
        if (curTxVerStatus === CONFIG.VERIFICATION_STATUS.VERIFIED) {
          return {
            success: false,
            statusCode: 409,
            error: 'TRANSACTION_ALREADY_VERIFIED',
            message: 'Transaksi sudah berstatus VERIFIED dan tidak dapat ditolak sebagai REJECT.',
            mutated: false
          };
        }
        if (curTxVerStatus === CONFIG.VERIFICATION_STATUS.REJECTED) {
          return {
            success: true,
            statusCode: 200,
            duplicate: true,
            idempotent_replay: true,
            decision: 'REJECT',
            transaction_id: txId,
            verification_status: CONFIG.VERIFICATION_STATUS.REJECTED,
            mutated: false,
            message: 'Transaksi sudah berstatus REJECTED sebelumnya.'
          };
        }

        var rejectSnapTx = {
          verification_status: tx.verification_status || CONFIG.VERIFICATION_STATUS.UNVERIFIED,
          transaction_category: tx.transaction_category || CONFIG.TRANSACTION_CATEGORY.TRANSFER_IN,
          matched_payment_id: tx.matched_payment_id || ''
        };
        var rejectNowIso = new Date().toISOString();

        try {
          SpreadsheetService.logAudit({
            action: CONFIG.AUDIT_ACTIONS.MANUAL_RECONCILIATION_REJECT,
            actor_user_id: actorId,
            timestamp: rejectNowIso,
            entity_type: 'transactions',
            entity_id: txId,
            reason: 'MANUAL_REJECT_INTENDED: ' + sanitizeSensitiveText(reason),
            before_state: { transaction: rejectSnapTx },
            after_state: {
              decision: 'REJECT',
              verification_status: CONFIG.VERIFICATION_STATUS.REJECTED,
              reason: sanitizeSensitiveText(reason)
            },
            status: 'INTENDED'
          }, { isCritical: true, throwOnError: true }, env);
        } catch (rejIntentErr) {
          return {
            success: false,
            statusCode: 500,
            error: 'CRITICAL_AUDIT_FAILED',
            rolled_back: false,
            mutated: false,
            message: 'Gagal mencatat audit intent sebelum menolak transaksi: ' + rejIntentErr.message
          };
        }

        var rejectModified = false;
        try {
          rejectModified = true;
          var rejUpd = { verification_status: CONFIG.VERIFICATION_STATUS.REJECTED };
          var rejRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.TRANSACTIONS, txId, rejUpd, env);
          if (!rejRes || !rejRes.success || !verifyFieldsMatch(CONFIG.SHEETS.TRANSACTIONS, txId, rejUpd, env)) {
            throw new Error('Gagal memperbarui status transaksi menjadi REJECTED');
          }

          SpreadsheetService.logAudit({
            action: CONFIG.AUDIT_ACTIONS.MANUAL_RECONCILIATION_REJECT,
            actor_user_id: actorId,
            timestamp: rejectNowIso,
            entity_type: 'transactions',
            entity_id: txId,
            reason: 'MANUAL_REJECT: ' + sanitizeSensitiveText(reason),
            before_state: { transaction: rejectSnapTx },
            after_state: {
              decision: 'REJECT',
              verification_status: CONFIG.VERIFICATION_STATUS.REJECTED,
              reason: sanitizeSensitiveText(reason)
            },
            status: 'COMMITTED'
          }, { isCritical: true, throwOnError: true }, env);

          return {
            success: true,
            statusCode: 200,
            duplicate: false,
            decision: 'REJECT',
            transaction_id: txId,
            verification_status: CONFIG.VERIFICATION_STATUS.REJECTED,
            actor_user_id: actorId,
            mutated: true,
            message: 'Transaksi ditandai REJECTED dan keputusan tercatat di AuditLogs.'
          };
        } catch (rejErr) {
          var rbOk = true;
          if (rejectModified) {
            try {
              var rbRej = SpreadsheetService.updateRecordById(CONFIG.SHEETS.TRANSACTIONS, txId, rejectSnapTx, env);
              if (!rbRej || !rbRej.success || !verifyFieldsMatch(CONFIG.SHEETS.TRANSACTIONS, txId, rejectSnapTx, env)) {
                rbOk = false;
              }
            } catch (e) {
              rbOk = false;
            }
          }
          if (rbOk) {
            try {
              SpreadsheetService.logAudit({
                action: CONFIG.AUDIT_ACTIONS.MANUAL_RECONCILIATION_REJECT,
                actor_user_id: actorId,
                entity_type: 'transactions',
                entity_id: txId,
                reason: 'MANUAL_REJECT_ROLLED_BACK: ' + rejErr.message,
                before_state: rejectSnapTx,
                after_state: { rolled_back: true },
                status: 'COMPENSATED'
              }, { isCritical: false }, env);
            } catch (e2) {}
            return {
              success: false,
              statusCode: 500,
              error: 'CRITICAL_AUDIT_FAILED',
              rolled_back: true,
              in_doubt: false,
              mutated: false,
              message: 'Penolakan transaksi gagal atau gagal diaudit dan status telah dikembalikan: ' + rejErr.message
            };
          }
          return {
            success: false,
            statusCode: 500,
            error: 'RECONCILIATION_IN_DOUBT',
            rolled_back: false,
            in_doubt: true,
            mutated: true,
            message: 'Penolakan transaksi gagal dan kompensasi tidak terverifikasi: ' + rejErr.message
          };
        }
      }

      // ----------------------------------------------------------------------
      // DECISION BRANCH B: MATCH (Strict server-side validation, NO free bypass)
      // ----------------------------------------------------------------------
      if (extRefPayments.length > 0) {
        if (extRefPayments.length === 1) {
          var bPay = extRefPayments[0];
          var bPayId = String(bPay.id).trim();
          var bDon = donationMap[String(bPay.donation_id || '').trim()] || null;
          if (bPayId === requestedPaymentId &&
              existingTxLink === bPayId &&
              String(bPay.status || '').toUpperCase() === CONFIG.PAYMENT_STATUS.SUCCESS &&
              bDon &&
              String(bDon.status || '').toUpperCase() === CONFIG.DONATION_STATUS.PAID &&
              curTxVerStatus === CONFIG.VERIFICATION_STATUS.VERIFIED) {
            return {
              success: true,
              statusCode: 200,
              duplicate: true,
              idempotent_replay: true,
              decision: 'MATCH',
              transaction_id: txId,
              payment_id: bPay.id,
              donation_id: bDon.id,
              payment_status: bPay.status,
              donation_status: bDon.status,
              verification_status: tx.verification_status,
              mutated: false,
              message: 'Resolusi MATCH untuk transaksi dan payment ini sudah diselesaikan sebelumnya.'
            };
          }
        }
        return {
          success: false,
          statusCode: 409,
          error: 'TRANSACTION_ALREADY_BOUND_TO_PAYMENT',
          message: 'Transaksi "' + txId + '" sudah terikat ke external_reference_id payment lain atau dalam status tidak konsisten.',
          mutated: false
        };
      }

      if (existingTxLink) {
        return {
          success: false,
          statusCode: 409,
          error: 'TRANSACTION_ALREADY_LINKED',
          message: 'Transaksi sudah tertaut dengan payment ' + existingTxLink + '.',
          mutated: false
        };
      }

      var targetPayment = paymentById[requestedPaymentId] || null;
      if (!targetPayment) {
        return {
          success: false,
          statusCode: 404,
          error: 'PAYMENT_NOT_FOUND',
          message: 'Payment "' + requestedPaymentId + '" tidak ditemukan.',
          mutated: false
        };
      }

      var targetDonation = donationMap[String(targetPayment.donation_id || '').trim()] || null;
      if (!targetDonation) {
        return {
          success: false,
          statusCode: 404,
          error: 'CANDIDATE_RECORD_MISSING',
          message: 'Record donation untuk payment "' + requestedPaymentId + '" tidak ditemukan.',
          mutated: false
        };
      }

      // 2. Re-validate tx & payment eligibility inside ScriptLock
      var txCheck = validateTransactionEligibility(tx);
      if (!txCheck.eligible) {
        return {
          success: false,
          statusCode: txCheck.already_linked ? 409 : 400,
          error: txCheck.reason_code,
          message: txCheck.message,
          mutated: false
        };
      }

      var linkedMap = buildLinkedPaymentIdsMap(transactions);
      var payCheck = validatePaymentEligibility(targetPayment, targetDonation, linkedMap);
      if (!payCheck.eligible) {
        return {
          success: false,
          statusCode: 409,
          error: payCheck.reason_code,
          message: payCheck.message,
          mutated: false
        };
      }

      // 3. Bank / channel match
      if (payCheck.channel_code !== txCheck.bank_code) {
        return {
          success: false,
          statusCode: 400,
          error: 'BANK_MISMATCH',
          message: 'Bank transaksi (' + txCheck.bank_code + ') tidak sesuai channel payment (' + payCheck.channel_code + ').',
          mutated: false
        };
      }

      // 4. Amount & unique code policy validation
      if (payCheck.amount !== txCheck.amount) {
        return {
          success: false,
          statusCode: 400,
          error: 'AMOUNT_MISMATCH',
          message: 'Nominal transaksi (' + txCheck.amount + ') tidak cocok dengan nominal payment (' + payCheck.amount + ').',
          mutated: false
        };
      }

      var uniquePolicy = validateUniqueCodePolicy(txCheck.amount, targetDonation);
      if (!uniquePolicy.valid) {
        return {
          success: false,
          statusCode: 400,
          error: uniquePolicy.reason_code,
          message: uniquePolicy.message,
          mutated: false
        };
      }

      // 5. Time window check or explicit audited period exception
      var timeCheck = checkOrderTimeWindow(tx, targetPayment);
      var periodExceptionUsed = false;
      if (!timeCheck.valid) {
        if (timeCheck.reason_code === 'ORDER_WINDOW_EXPIRED' && allowPeriodException && periodExceptionReason.length >= 5) {
          periodExceptionUsed = true;
        } else {
          return {
            success: false,
            statusCode: 400,
            error: timeCheck.reason_code,
            message: timeCheck.reason_code === 'ORDER_WINDOW_EXPIRED'
              ? 'Transaksi berada di luar periode masa berlaku order; diperlukan allow_period_exception=true dan period_exception_reason minimal 5 karakter.'
              : 'Periode transaksi tidak valid untuk order ini (' + timeCheck.reason_code + ').',
            mutated: false
          };
        }
      }

      // 6. Disambiguate competing open peers & enforce payment proof (no arbitrary bypass)
      var evalCtx = evaluateTransaction(tx, payments, donations, {
        allTransactions: transactions,
        destinationEvidenceProven: false
      });

      var evidence = verifyPersistentDestinationEvidence(tx, targetPayment, env);
      if (!evidence.verified) {
        if (evidence.reason_code === 'DESTINATION_ACCOUNT_MISMATCH') {
          return {
            success: false,
            statusCode: 422,
            error: 'DESTINATION_ACCOUNT_MISMATCH',
            message: evidence.message,
            mutated: false
          };
        }
        var officialAcc = (typeof getConfiguredBankTransferAccount === 'function')
          ? getConfiguredBankTransferAccount(payCheck.channel_code)
          : null;
        if (!officialAcc || proofReference.length < 5) {
          return {
            success: false,
            statusCode: 422,
            error: 'INSUFFICIENT_PAYMENT_PROOF',
            message: 'Bukti pembayaran belum memadai. Diperlukan rekening tujuan resmi aktif dan proof_reference minimal 5 karakter.',
            mutated: false
          };
        }
      }

      // If multiple unlinked transactions match the same payment/amount/bank, require explicit proof_reference
      if (evalCtx.classification === EVAL.AMBIGUOUS && proofReference.length < 5) {
        return {
          success: false,
          statusCode: 409,
          error: 'AMBIGUOUS_REQUIRES_PROOF',
          message: 'Kasus AMBIGUOUS memerlukan nomor referensi bukti transfer (proof_reference minimal 5 karakter) untuk resolusi manual.',
          mutated: false
        };
      }

      // 7. Lifecycle transition validation
      var curPayStatus = String(targetPayment.status || '').trim().toUpperCase();
      var curDonStatus = String(targetDonation.status || '').trim().toUpperCase();
      if (curPayStatus === CONFIG.PAYMENT_STATUS.INITIATED) {
        if (!SpreadsheetService.isValidPaymentStatusTransition('INITIATED', 'PENDING') ||
            !SpreadsheetService.isValidPaymentStatusTransition('PENDING', 'SUCCESS')) {
          return { success: false, statusCode: 409, error: 'INVALID_PAYMENT_TRANSITION', message: 'Transisi payment ditolak.', mutated: false };
        }
      } else if (!SpreadsheetService.isValidPaymentStatusTransition(curPayStatus, CONFIG.PAYMENT_STATUS.SUCCESS)) {
        return { success: false, statusCode: 409, error: 'INVALID_PAYMENT_TRANSITION', message: 'Transisi payment ditolak.', mutated: false };
      }

      if (!SpreadsheetService.isValidDonationStatusTransition(curDonStatus, CONFIG.DONATION_STATUS.PAID) ||
          !SpreadsheetService.isConsistentDonationPaymentStatus(CONFIG.DONATION_STATUS.PAID, CONFIG.PAYMENT_STATUS.SUCCESS)) {
        return { success: false, statusCode: 409, error: 'INVALID_DONATION_TRANSITION', message: 'Transisi donation ditolak.', mutated: false };
      }

      // 8. Snapshots & INTENDED critical AuditLogs entry
      var snapPayment = {
        status: targetPayment.status,
        paid_amount: Number(targetPayment.paid_amount) || 0,
        external_reference_id: targetPayment.external_reference_id || '',
        reconciliation_decision: targetPayment.reconciliation_decision || CONFIG.RECONCILIATION_DECISION.NONE,
        match_confidence_score: Number(targetPayment.match_confidence_score) || 0,
        paid_at: targetPayment.paid_at || '',
        updated_at: targetPayment.updated_at || ''
      };
      var snapDonation = {
        status: targetDonation.status,
        actual_received_amount: Number(targetDonation.actual_received_amount) || 0,
        paid_at: targetDonation.paid_at || '',
        updated_at: targetDonation.updated_at || ''
      };
      var snapTx = {
        matched_payment_id: tx.matched_payment_id || '',
        verification_status: tx.verification_status || CONFIG.VERIFICATION_STATUS.UNVERIFIED,
        transaction_category: tx.transaction_category || CONFIG.TRANSACTION_CATEGORY.TRANSFER_IN
      };

      var nowIso = new Date().toISOString();
      var paidAtIso = tx.transaction_date || nowIso;
      var txAmount = txCheck.amount;
      var auditReasonText = 'MANUAL_MATCH: ' + sanitizeSensitiveText(reason) +
        (proofReference ? (' | proof_ref=' + sanitizeSensitiveText(proofReference)) : '') +
        (periodExceptionUsed ? (' | period_exception=' + sanitizeSensitiveText(periodExceptionReason)) : '');

      try {
        SpreadsheetService.logAudit({
          action: CONFIG.AUDIT_ACTIONS.MANUAL_RECONCILIATION_MATCH,
          actor_user_id: actorId,
          timestamp: nowIso,
          entity_type: 'payments',
          entity_id: targetPayment.id,
          reason: auditReasonText + ' [INTENDED]',
          before_state: { payment: snapPayment, donation: snapDonation, transaction: snapTx },
          after_state: {
            decision: 'MATCH',
            payment_status: CONFIG.PAYMENT_STATUS.SUCCESS,
            donation_status: CONFIG.DONATION_STATUS.PAID,
            matched_payment_id: targetPayment.id,
            external_reference_id: txId,
            period_exception_used: periodExceptionUsed
          },
          status: 'INTENDED'
        }, { isCritical: true, throwOnError: true }, env);
      } catch (intendedErr) {
        return {
          success: false,
          statusCode: 500,
          error: 'CRITICAL_AUDIT_FAILED',
          rolled_back: false,
          in_doubt: false,
          mutated: false,
          message: 'Gagal mencatat audit intent sebelum mutasi manual MATCH: ' + intendedErr.message
        };
      }

      // 9. Ordered multi-sheet commit + read-back verification + compensation / IN_DOUBT
      var modified = { payment: false, donation: false, tx: false };
      try {
        if (curPayStatus === CONFIG.PAYMENT_STATUS.INITIATED) {
          modified.payment = true;
          var pInitRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, targetPayment.id, {
            status: CONFIG.PAYMENT_STATUS.PENDING,
            updated_at: nowIso
          }, env);
          if (!pInitRes || !pInitRes.success ||
              !verifyFieldsMatch(CONFIG.SHEETS.PAYMENTS, targetPayment.id, { status: CONFIG.PAYMENT_STATUS.PENDING }, env)) {
            throw new Error('Gagal transisi payment INITIATED -> PENDING');
          }
        }

        modified.payment = true;
        var payRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, targetPayment.id, {
          status: CONFIG.PAYMENT_STATUS.SUCCESS,
          paid_amount: txAmount,
          external_reference_id: txId,
          reconciliation_decision: CONFIG.RECONCILIATION_DECISION.MANUAL_RESOLVED,
          match_confidence_score: evidence.verified ? 100 : 90,
          paid_at: paidAtIso,
          updated_at: nowIso
        }, env);
        if (!payRes || !payRes.success || !verifyFieldsMatch(CONFIG.SHEETS.PAYMENTS, targetPayment.id, {
          status: CONFIG.PAYMENT_STATUS.SUCCESS,
          paid_amount: txAmount,
          external_reference_id: txId,
          reconciliation_decision: CONFIG.RECONCILIATION_DECISION.MANUAL_RESOLVED
        }, env)) {
          throw new Error('Gagal memperbarui atau memverifikasi payment SUCCESS');
        }

        modified.donation = true;
        var donRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, targetDonation.id, {
          status: CONFIG.DONATION_STATUS.PAID,
          actual_received_amount: txAmount,
          paid_at: paidAtIso,
          updated_at: nowIso
        }, env);
        if (!donRes || !donRes.success || !verifyFieldsMatch(CONFIG.SHEETS.DONATIONS, targetDonation.id, {
          status: CONFIG.DONATION_STATUS.PAID,
          actual_received_amount: txAmount
        }, env)) {
          throw new Error('Gagal memperbarui atau memverifikasi donation PAID');
        }

        modified.tx = true;
        var txUpd = {
          matched_payment_id: targetPayment.id,
          verification_status: CONFIG.VERIFICATION_STATUS.VERIFIED,
          transaction_category: CONFIG.TRANSACTION_CATEGORY.DONATION
        };
        var txRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.TRANSACTIONS, txId, txUpd, env);
        if (!txRes || !txRes.success || !verifyFieldsMatch(CONFIG.SHEETS.TRANSACTIONS, txId, txUpd, env)) {
          throw new Error('Gagal memperbarui atau memverifikasi link transaksi');
        }

        SpreadsheetService.logAudit({
          action: CONFIG.AUDIT_ACTIONS.MANUAL_RECONCILIATION_MATCH,
          actor_user_id: actorId,
          timestamp: nowIso,
          entity_type: 'payments',
          entity_id: targetPayment.id,
          reason: auditReasonText,
          before_state: { payment: snapPayment, donation: snapDonation, transaction: snapTx },
          after_state: {
            decision: 'MATCH',
            payment_status: CONFIG.PAYMENT_STATUS.SUCCESS,
            donation_status: CONFIG.DONATION_STATUS.PAID,
            matched_payment_id: targetPayment.id,
            external_reference_id: txId,
            reconciliation_decision: CONFIG.RECONCILIATION_DECISION.MANUAL_RESOLVED,
            period_exception_used: periodExceptionUsed
          },
          status: 'COMMITTED'
        }, { isCritical: true, throwOnError: true }, env);

        return {
          success: true,
          statusCode: 200,
          duplicate: false,
          decision: 'MATCH',
          transaction_id: txId,
          payment_id: targetPayment.id,
          donation_id: targetDonation.id,
          payment_status: CONFIG.PAYMENT_STATUS.SUCCESS,
          donation_status: CONFIG.DONATION_STATUS.PAID,
          verification_status: CONFIG.VERIFICATION_STATUS.VERIFIED,
          reconciliation_decision: CONFIG.RECONCILIATION_DECISION.MANUAL_RESOLVED,
          paid_amount: txAmount,
          actor_user_id: actorId,
          mutated: true,
          message: 'Resolusi manual MATCH berhasil dikomit dan diaudit.'
        };
      } catch (writeErr) {
        var rollbackVerified = true;
        var rollbackErrors = [];

        if (modified.tx) {
          try {
            var rbTx = SpreadsheetService.updateRecordById(CONFIG.SHEETS.TRANSACTIONS, txId, snapTx, env);
            if (!rbTx || !rbTx.success || !verifyFieldsMatch(CONFIG.SHEETS.TRANSACTIONS, txId, snapTx, env)) {
              rollbackVerified = false;
              rollbackErrors.push('tx_rollback_unverified');
            }
          } catch (e) {
            rollbackVerified = false;
            rollbackErrors.push(e.message);
          }
        }
        if (modified.donation) {
          try {
            var rbDon = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, targetDonation.id, snapDonation, env);
            if (!rbDon || !rbDon.success || !verifyFieldsMatch(CONFIG.SHEETS.DONATIONS, targetDonation.id, snapDonation, env)) {
              rollbackVerified = false;
              rollbackErrors.push('donation_rollback_unverified');
            }
          } catch (e) {
            rollbackVerified = false;
            rollbackErrors.push(e.message);
          }
        }
        if (modified.payment) {
          try {
            var rbPay = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, targetPayment.id, snapPayment, env);
            if (!rbPay || !rbPay.success || !verifyFieldsMatch(CONFIG.SHEETS.PAYMENTS, targetPayment.id, snapPayment, env)) {
              rollbackVerified = false;
              rollbackErrors.push('payment_rollback_unverified');
            }
          } catch (e) {
            rollbackVerified = false;
            rollbackErrors.push(e.message);
          }
        }

        if (rollbackVerified) {
          try {
            SpreadsheetService.logAudit({
              action: CONFIG.AUDIT_ACTIONS.MANUAL_RECONCILIATION_MATCH,
              actor_user_id: actorId,
              entity_type: 'payments',
              entity_id: targetPayment.id,
              reason: 'MANUAL_MATCH_ROLLED_BACK (' + writeErr.message + ')',
              before_state: { payment_status: snapPayment.status, donation_status: snapDonation.status },
              after_state: { rolled_back: true },
              status: 'COMPENSATED'
            }, { isCritical: false }, env);
          } catch (rbAuditErr) {}

          return {
            success: false,
            statusCode: 500,
            error: 'RECONCILIATION_COMMIT_ROLLED_BACK',
            rolled_back: true,
            in_doubt: false,
            mutated: false,
            message: 'Resolusi manual MATCH gagal dan seluruh perubahan telah dikembalikan secara terverifikasi.'
          };
        }

        // Rollback unverified -> apply IN_DOUBT safety recovery
        var idTs = new Date().toISOString();
        var inDoubtPersisted = false;
        try {
          var dIdRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, targetDonation.id, {
            status: CONFIG.DONATION_STATUS.IN_DOUBT,
            updated_at: idTs
          }, env);
          if (dIdRes && dIdRes.success &&
              verifyFieldsMatch(CONFIG.SHEETS.DONATIONS, targetDonation.id, { status: CONFIG.DONATION_STATUS.IN_DOUBT }, env)) {
            inDoubtPersisted = true;
          }
        } catch (e) { inDoubtPersisted = false; }

        var txRecovered = false;
        var safeTx = {
          matched_payment_id: snapTx.matched_payment_id,
          verification_status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
          transaction_category: snapTx.transaction_category
        };
        try {
          var tRecRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.TRANSACTIONS, txId, safeTx, env);
          if (tRecRes && tRecRes.success && verifyFieldsMatch(CONFIG.SHEETS.TRANSACTIONS, txId, safeTx, env)) {
            txRecovered = true;
          }
        } catch (e) { txRecovered = false; }

        var freshPay = null;
        try { freshPay = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, targetPayment.id, env); } catch (e) {}
        var paymentConsistent = !freshPay || String(freshPay.status || '').toUpperCase() !== CONFIG.PAYMENT_STATUS.SUCCESS;
        if (!paymentConsistent) {
          try {
            var pFbRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, targetPayment.id, {
              status: CONFIG.PAYMENT_STATUS.FAILED,
              paid_amount: 0,
              external_reference_id: '',
              reconciliation_decision: CONFIG.RECONCILIATION_DECISION.AMBIGUOUS,
              match_confidence_score: 0,
              paid_at: '',
              updated_at: idTs
            }, env);
            if (pFbRes && pFbRes.success && verifyFieldsMatch(CONFIG.SHEETS.PAYMENTS, targetPayment.id, {
              status: CONFIG.PAYMENT_STATUS.FAILED, paid_amount: 0, external_reference_id: ''
            }, env)) {
              paymentConsistent = true;
            }
          } catch (e) { paymentConsistent = false; }
        }

        try {
          SpreadsheetService.logAudit({
            action: 'IN_DOUBT_RECONCILIATION',
            actor_user_id: actorId,
            entity_type: 'donations',
            entity_id: targetDonation.id,
            reason: 'MANUAL_MATCH_ROLLBACK_FAILED (' + rollbackErrors.join('; ') + '): ' + writeErr.message,
            before_state: { payment_status: snapPayment.status, donation_status: snapDonation.status },
            after_state: {
              donation_status: inDoubtPersisted ? CONFIG.DONATION_STATUS.IN_DOUBT : 'UNPERSISTED',
              payment_consistent: paymentConsistent,
              tx_recovered: txRecovered
            },
            status: inDoubtPersisted ? 'IN_DOUBT' : 'IN_DOUBT_UNPERSISTED'
          }, { isCritical: false }, env);
        } catch (e) {}

        if (!inDoubtPersisted) {
          return {
            success: false,
            statusCode: 500,
            error: 'RECONCILIATION_IN_DOUBT_UNPERSISTED',
            rolled_back: false,
            in_doubt: false,
            in_doubt_persisted: false,
            payment_consistent: paymentConsistent,
            tx_recovered: txRecovered,
            mutated: true,
            donation_id: targetDonation.id,
            payment_id: targetPayment.id,
            transaction_id: txId,
            message: 'Kompensasi gagal dan IN_DOUBT gagal terpersisten.'
          };
        }

        return {
          success: false,
          statusCode: 500,
          error: 'RECONCILIATION_IN_DOUBT',
          rolled_back: false,
          in_doubt: true,
          in_doubt_persisted: true,
          payment_consistent: paymentConsistent,
          tx_recovered: txRecovered,
          mutated: true,
          donation_id: targetDonation.id,
          payment_id: targetPayment.id,
          transaction_id: txId,
          message: 'Kompensasi gagal terverifikasi. Pesanan ditandai IN_DOUBT untuk rekonsiliasi manual.'
        };
      }
    } finally {
      if (lock) {
        try { lock.releaseLock(); } catch (relErr) {}
      }
    }
  }

  return {
    EVALUATION_STATUS: EVAL,
    normalizeBankCode: normalizeBankCode,
    buildExpectedMaskedAccount: buildExpectedMaskedAccount,
    isGenericAccountAlias: isGenericAccountAlias,
    hasProvenDestinationAccount: hasProvenDestinationAccount,
    verifyPersistentDestinationEvidence: verifyPersistentDestinationEvidence,
    validateTransactionEligibility: validateTransactionEligibility,
    validatePaymentEligibility: validatePaymentEligibility,
    checkOrderTimeWindow: checkOrderTimeWindow,
    evaluateTransaction: evaluateTransaction,
    evaluatePendingTransactions: evaluatePendingTransactions,
    commitReconciliation: commitReconciliation,
    getManualReviewQueue: getManualReviewQueue,
    getManualReviewDetail: getManualReviewDetail,
    resolveManualReconciliation: resolveManualReconciliation
  };
})();
