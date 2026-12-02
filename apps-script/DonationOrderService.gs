/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * DonationOrderService.gs - Donation Order & Payment Initialization (Milestone 2.3)
 * 
 * Handles atomic creation of donation orders, payment instructions, unique
 * payment code generation with collision avoidance across base amounts,
 * idempotency enforcement, and compensating actions for failure recovery.
 * ============================================================================
 */

var DonationOrderService = (function() {

  /**
   * Validates donation order request input
   */
  function validateDonationInput(input, env) {
    if (!input || typeof input !== 'object') {
      return { valid: false, error: 'INVALID_INPUT', message: 'Payload permintaan donasi tidak valid atau kosong.' };
    }

    // 1. Program ID Validation
    var programId = String(input.program_id || '').trim();
    if (!programId) {
      return { valid: false, error: 'MISSING_PROGRAM_ID', message: 'Parameter program_id wajib diisi.' };
    }

    var program = SpreadsheetService.findRecordById(CONFIG.SHEETS.SCHOLARSHIP_PROGRAMS, programId, env);
    if (!program) {
      return { valid: false, error: 'PROGRAM_NOT_FOUND', message: 'Program beasiswa tidak ditemukan.' };
    }
    var isActive = (program.is_active === true || program.is_active === 'TRUE');
    if (!isActive) {
      return { valid: false, error: 'PROGRAM_INACTIVE', message: 'Program beasiswa sedang tidak menerima donasi (non-aktif).' };
    }

    // 2. Donation Amount Validation (IDR positive integer)
    var rawAmount = (input.amount !== undefined) ? input.amount : input.target_amount;
    if (rawAmount === undefined || rawAmount === null || rawAmount === '') {
      return { valid: false, error: 'MISSING_AMOUNT', message: 'Nominal donasi wajib diisi.' };
    }

    var numAmount = Number(rawAmount);
    if (isNaN(numAmount) || !isFinite(numAmount) || numAmount <= 0) {
      return { valid: false, error: 'INVALID_AMOUNT', message: 'Nominal donasi harus berupa angka positif.' };
    }
    if (Math.floor(numAmount) !== numAmount) {
      return { valid: false, error: 'INVALID_AMOUNT', message: 'Nominal donasi harus berupa bilangan bulat (tanpa desimal).' };
    }
    if (numAmount < 10000) {
      return { valid: false, error: 'MINIMUM_AMOUNT_NOT_MET', message: 'Nominal donasi minimal adalah Rp 10.000.' };
    }
    if (numAmount > 100000000000) { // Rp 100 Miliar limit
      return { valid: false, error: 'MAXIMUM_AMOUNT_EXCEEDED', message: 'Nominal donasi melebihi batas maksimum yang diizinkan.' };
    }

    // 3. Idempotency Key Validation
    var idempotencyKey = String(input.idempotency_key || '').trim();
    if (!idempotencyKey) {
      return { valid: false, error: 'MISSING_IDEMPOTENCY_KEY', message: 'Parameter idempotency_key wajib disertakan untuk mencegah duplikasi.' };
    }
    if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      return { valid: false, error: 'INVALID_IDEMPOTENCY_KEY', message: 'Panjang idempotency_key harus antara 8 hingga 128 karakter.' };
    }
    var keyFormatRegex = /^[a-zA-Z0-9_\-:.]{8,128}$/;
    if (!keyFormatRegex.test(idempotencyKey)) {
      return { valid: false, error: 'INVALID_IDEMPOTENCY_KEY', message: 'Format idempotency_key hanya boleh berisi karakter alfanumerik, dash (-), underscore (_), titik (.), dan kolon (:).' };
    }

    // 4. Donor Information Validation
    var donorName = String(input.donor_name || input.full_name || '').trim();
    var isAnonymous = (input.is_anonymous === true || input.is_anonymous === 'TRUE');
    if (!isAnonymous && donorName.length > 100) {
      return { valid: false, error: 'INVALID_DONOR_NAME', message: 'Nama donatur maksimal 100 karakter.' };
    }

    var donorEmail = String(input.donor_email || input.email || '').trim();
    if (donorEmail.length > 0) {
      var emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
      if (!emailRegex.test(donorEmail)) {
        return { valid: false, error: 'INVALID_EMAIL', message: 'Format alamat email donatur tidak valid.' };
      }
    }

    var donorPhone = String(input.donor_phone || input.phone || '').trim();
    if (donorPhone.length > 0) {
      var phoneRegex = /^(\+62|62|08)[0-9]{8,13}$/;
      if (!phoneRegex.test(donorPhone)) {
        return { valid: false, error: 'INVALID_PHONE', message: 'Format nomor telepon/WhatsApp tidak valid (contoh: 08123456789 atau +628123456789).' };
      }
    }

    // 5. Message Doa Sanitization & Privacy Control
    var doaSanitized = SpreadsheetService.sanitizeAndValidateMessageDoa(input.message_doa, input.is_message_public);
    if (!doaSanitized.valid) {
      return { valid: false, error: 'INVALID_MESSAGE_DOA', message: doaSanitized.error || 'Pesan doa tidak valid.' };
    }

    // 6. Payment Method & Channel (Sprint 3.3.2a strict enum & fail-closed validation)
    var paymentMethod = String(input.payment_method || CONFIG.PAYMENT_METHOD.MANUAL_BANK_TRANSFER).trim().toUpperCase();
    var allowedMethods = CONFIG.PAYMENT_METHOD || {
      MANUAL_BANK_TRANSFER: 'MANUAL_BANK_TRANSFER',
      PAYMENT_GATEWAY: 'PAYMENT_GATEWAY'
    };
    var isValidMethod = false;
    for (var mKey in allowedMethods) {
      if (Object.prototype.hasOwnProperty.call(allowedMethods, mKey) && allowedMethods[mKey] === paymentMethod) {
        isValidMethod = true;
        break;
      }
    }
    if (!isValidMethod) {
      return {
        valid: false,
        error: 'INVALID_PAYMENT_METHOD',
        message: 'Metode pembayaran "' + paymentMethod + '" tidak dikenali atau tidak didukung.'
      };
    }

    var channelCode = '';
    var configuredBankAccount = null;
    if (paymentMethod === allowedMethods.PAYMENT_GATEWAY) {
      channelCode = String(input.channel_code || 'MIDTRANS').trim().toUpperCase();
      var allowedGatewayChannels = CONFIG.PAYMENT_GATEWAY_CHANNELS || { MIDTRANS: 'MIDTRANS' };
      var isValidGatewayChannel = false;
      for (var gKey in allowedGatewayChannels) {
        if (Object.prototype.hasOwnProperty.call(allowedGatewayChannels, gKey) && allowedGatewayChannels[gKey] === channelCode) {
          isValidGatewayChannel = true;
          break;
        }
      }
      if (!isValidGatewayChannel) {
        return {
          valid: false,
          error: 'INVALID_CHANNEL_CODE',
          message: 'Kanal payment gateway "' + channelCode + '" tidak didukung.'
        };
      }
    } else {
      channelCode = String(input.channel_code || '').trim().toUpperCase();
      if (!channelCode) {
        return {
          valid: false,
          error: 'MISSING_CHANNEL_CODE',
          message: 'Kode bank tujuan (channel_code) wajib dipilih untuk transfer bank manual.'
        };
      }
      if (!CONFIG.BANKS || !CONFIG.BANKS[channelCode]) {
        return {
          valid: false,
          error: 'INVALID_CHANNEL_CODE',
          message: 'Kanal bank "' + channelCode + '" tidak dikenali.'
        };
      }
      configuredBankAccount = (typeof getConfiguredBankTransferAccount === 'function')
        ? getConfiguredBankTransferAccount(channelCode)
        : null;
      if (!configuredBankAccount) {
        return {
          valid: false,
          error: 'BANK_CHANNEL_UNAVAILABLE',
          message: 'Rekening tujuan resmi untuk bank "' + channelCode + '" belum terkonfigurasi atau sedang nonaktif.'
        };
      }
    }

    return {
      valid: true,
      program_id: programId,
      amount: numAmount,
      idempotency_key: idempotencyKey,
      donor_name: donorName,
      donor_email: donorEmail,
      donor_phone: donorPhone,
      is_alumni: Boolean(input.is_alumni === true || input.is_alumni === 'TRUE'),
      alumni_faculty: String(input.alumni_faculty || '').trim(),
      alumni_graduation_year: String(input.alumni_graduation_year || '').trim(),
      is_anonymous: isAnonymous,
      doa: doaSanitized,
      payment_method: paymentMethod,
      channel_code: channelCode,
      destination_account: configuredBankAccount
    };
  }

  /**
   * Generates a 3-digit collision-free unique code (1-999) considering:
   * 1. Retention rules for the same nominal (SpreadsheetService.isUniqueCodeInRetentionWindow)
   * 2. Cross-nominal total amount collisions: total_amount (A_new + c) must not equal
   *    any active or retained total_amount (A_exist + c_exist).
   */
  function generateUniqueCode(baseAmount, env, nowMs) {
    var ss = getTargetSpreadsheet(env);
    var donationSheet = ss.getSheetByName(CONFIG.SHEETS.DONATIONS);
    var currentMs = (typeof nowMs === 'number' && !isNaN(nowMs)) ? nowMs : Date.now();

    var existingActiveTotals = {};

    if (donationSheet && donationSheet.getLastRow() > 1) {
      var cols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.DONATIONS);
      var totalIdx = cols.indexOf('total_amount');
      var statusIdx = cols.indexOf('status');
      var createdIdx = cols.indexOf('created_at');
      var paidAtIdx = cols.indexOf('paid_at');
      var refundedAtIdx = cols.indexOf('refunded_at');

      var rows = donationSheet.getRange(2, 1, donationSheet.getLastRow() - 1, cols.length).getValues();

      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        var rTotal = Number(row[totalIdx]);
        if (isNaN(rTotal) || rTotal <= 0) continue;

        var rStatus = String(row[statusIdx]).trim().toUpperCase();
        var lockDurationMs = 0;
        var timeVal = '';

        if (rStatus === CONFIG.DONATION_STATUS.PENDING ||
            rStatus === CONFIG.DONATION_STATUS.EXPIRED ||
            rStatus === CONFIG.DONATION_STATUS.CANCELLED ||
            rStatus === CONFIG.DONATION_STATUS.IN_DOUBT) {
          lockDurationMs = 48 * 60 * 60 * 1000; // 48 jam
          timeVal = row[createdIdx];
        } else if (rStatus === CONFIG.DONATION_STATUS.PAID ||
                   rStatus === CONFIG.DONATION_STATUS.PARTIAL) {
          lockDurationMs = 30 * 24 * 60 * 60 * 1000; // 30 hari sejak paid_at
          timeVal = (paidAtIdx !== -1) ? row[paidAtIdx] : '';
        } else if (rStatus === CONFIG.DONATION_STATUS.REFUNDED) {
          lockDurationMs = 30 * 24 * 60 * 60 * 1000; // 30 hari sejak refunded_at
          timeVal = (refundedAtIdx !== -1) ? row[refundedAtIdx] : '';
        } else {
          lockDurationMs = 48 * 60 * 60 * 1000;
          timeVal = row[createdIdx];
        }

        // Fail-safe: jika timestamp tidak valid/kosong, anggap masih terkunci
        var isLocked = true;
        if (timeVal) {
          var tMs = new Date(timeVal).getTime();
          if (!isNaN(tMs)) {
            isLocked = (currentMs - tMs < lockDurationMs);
          }
        }

        if (isLocked) {
          existingActiveTotals[rTotal] = true;
        }
      }
    }

    // Scan candidate codes from 1 to 999 with pseudo-random start
    var startCode = Math.floor(Math.random() * 999) + 1;
    for (var step = 0; step < 999; step++) {
      var candidate = ((startCode + step - 1) % 999) + 1;

      // Check 1: Retention for same base amount
      if (SpreadsheetService.isUniqueCodeInRetentionWindow(baseAmount, candidate, 30, env, currentMs)) {
        continue;
      }

      // Check 2: Cross-nominal collision on total transfer amount
      var candidateTotal = baseAmount + candidate;
      if (existingActiveTotals[candidateTotal]) {
        continue;
      }

      // Candidate is completely free of collisions
      return candidate;
    }

    return null; // All 999 codes exhausted in current retention window
  }

  /**
   * Helper to format date into YYYYMMDD
   */
  function formatDateCompact(d) {
    var yyyy = d.getFullYear();
    var mm = String(d.getMonth() + 1);
    if (mm.length < 2) mm = '0' + mm;
    var dd = String(d.getDate());
    if (dd.length < 2) dd = '0' + dd;
    return '' + yyyy + mm + dd;
  }

  /**
   * Core workflow: Creates a donation order and initializes payment record.
   * Atomic sequence protected by LockService with compensating transactions.
   */
  function createDonationOrder(input, env, nowMs) {
    // 1. Input Validation
    var val = validateDonationInput(input, env);
    if (!val.valid) {
      return {
        success: false,
        statusCode: 400,
        error: val.error,
        message: val.message
      };
    }

    var currentMs = (typeof nowMs === 'number' && !isNaN(nowMs)) ? nowMs : Date.now();
    var now = new Date(currentMs);
    var nowIso = now.toISOString();

    // 2. Quick Idempotency Pre-Check (Read-Only)
    var existingDonation = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.DONATIONS, 3, val.idempotency_key, env);
    if (existingDonation) {
      return handleIdempotentReplay(existingDonation, val, env);
    }

    // 3. Acquire Script Lock for Atomic Creation Sequence
    var lock = null;
    try {
      if (typeof LockService !== 'undefined' && LockService.getScriptLock) {
        lock = LockService.getScriptLock();
        var hasLock = lock.tryLock(15000); // 15 detik timeout
        if (!hasLock) {
          return {
            success: false,
            statusCode: 429,
            error: 'LOCK_TIMEOUT',
            message: 'Sistem sedang memproses antrean transaksi lain. Silakan coba kembali dalam beberapa detik.'
          };
        }
      }
    } catch (e) {
      Logger.log('Error acquiring lock in createDonationOrder: ' + e.message);
      return {
        success: false,
        statusCode: 500,
        error: 'LOCK_SERVICE_ERROR',
        message: 'Gagal mengamankan sesi penulisan transaksi: ' + e.message
      };
    }

    try {
      // 4. Double-Checked Idempotency Verification under Lock
      existingDonation = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.DONATIONS, 3, val.idempotency_key, env);
      if (existingDonation) {
        return handleIdempotentReplay(existingDonation, val, env);
      }

      // 5. Generate Collision-Free Unique Code
      var uniqueCode = generateUniqueCode(val.amount, env, currentMs);
      if (uniqueCode === null) {
        return {
          success: false,
          statusCode: 503,
          error: 'UNIQUE_CODE_EXHAUSTED',
          message: 'Seluruh kombinasi kode unik donasi sedang aktif digunakan. Silakan tunggu beberapa saat atau pilih nominal lain.'
        };
      }

      var totalAmount = val.amount + uniqueCode;
      var expiresAt = new Date(currentMs + CONFIG.UNIQUE_CODE.EXPIRY_HOURS * 60 * 60 * 1000).toISOString();
      var graceExpiresAt = new Date(currentMs + (CONFIG.UNIQUE_CODE.EXPIRY_HOURS + CONFIG.UNIQUE_CODE.GRACE_HOURS) * 60 * 60 * 1000).toISOString();

      var compactDate = formatDateCompact(now);
      var randSuffix = Math.floor(1000 + Math.random() * 9000);
      var donationId = 'DON-' + currentMs + '-' + randSuffix;
      var isGateway = (val.payment_method === CONFIG.PAYMENT_METHOD.PAYMENT_GATEWAY);
      var donationNumber = isGateway
        ? ('ORD-' + compactDate + '-' + Math.floor(10000 + Math.random() * 90000))
        : ('ORD/' + compactDate + '/' + Math.floor(10000 + Math.random() * 90000));
      var paymentId = 'PAY-' + currentMs + '-' + randSuffix;
      var paymentNumber = isGateway
        ? ('INV-' + compactDate + '-' + Math.floor(10000 + Math.random() * 90000))
        : ('INV/' + compactDate + '/' + Math.floor(10000 + Math.random() * 90000));
      var donorId = 'DNR-' + currentMs + '-' + randSuffix;

      // 6. Construct Records (Strict Zero-Trust on User Status / Amounts)
      var donorRecord = {
        id: donorId,
        user_id: '',
        full_name: val.donor_name || 'Anonim',
        email: val.donor_email || '',
        phone: val.donor_phone || '',
        is_alumni: val.is_alumni,
        alumni_faculty: val.alumni_faculty,
        alumni_graduation_year: val.alumni_graduation_year,
        student_id_number: '',
        is_anonymous: val.is_anonymous,
        claim_status: 'UNCLAIMED',
        created_at: nowIso,
        updated_at: nowIso
      };

      var donationRecord = {
        id: donationId,
        donation_number: donationNumber,
        idempotency_key: val.idempotency_key,
        donor_id: donorId,
        program_id: val.program_id,
        target_amount: val.amount,
        unique_code: uniqueCode,
        total_amount: totalAmount,
        actual_received_amount: 0, // Strict zero trust
        refunded_amount: 0,        // Strict zero trust
        paid_at: '',
        refunded_at: '',
        message_doa: val.doa.message_doa,
        is_message_public: val.doa.is_message_public,
        message_moderation_status: val.doa.message_moderation_status,
        is_anonymous: val.is_anonymous,
        status: CONFIG.DONATION_STATUS.PENDING, // Strict initial status
        created_at: nowIso,
        updated_at: nowIso
      };

      var paymentRecord = {
        id: paymentId,
        donation_id: donationId,
        payment_number: paymentNumber,
        idempotency_key: val.idempotency_key,
        method_type: val.payment_method,
        channel_code: val.channel_code,
        amount: totalAmount,
        paid_amount: 0,            // Strict zero trust
        refunded_amount: 0,        // Strict zero trust
        status: CONFIG.PAYMENT_STATUS.INITIATED, // Strict initial status
        external_reference_id: '',
        payment_instruction_url: '',
        reconciliation_decision: CONFIG.RECONCILIATION_DECISION.NONE,
        match_confidence_score: 0,
        expires_at: expiresAt,
        grace_period_expires_at: graceExpiresAt,
        paid_at: '',
        refunded_at: '',
        created_at: nowIso,
        updated_at: nowIso
      };

      // 7. Step A: Write Donor Record
      var donorWritten = false;
      try {
        SpreadsheetService.appendRecord(CONFIG.SHEETS.DONORS, donorRecord, env);
        donorWritten = true;
      } catch (donorErr) {
        Logger.log('Error writing Donor record: ' + donorErr.message);
        // Non-fatal if guest profile fails, but log error
      }

      // 8. Step B: Write Donation Record
      var donationWritten = false;
      try {
        SpreadsheetService.appendRecord(CONFIG.SHEETS.DONATIONS, donationRecord, env);
        donationWritten = true;
      } catch (donErr) {
        Logger.log('Error writing Donation record: ' + donErr.message);

        // SEC-03: Compensate newly written Donor record to prevent orphaned records
        if (donorWritten) {
          try {
            SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONORS, donorId, {
              claim_status: 'ORPHAN_CANCELLED',
              updated_at: new Date().toISOString()
            }, env);
          } catch (donorCompErr) {
            Logger.log('Error compensating orphan donor record ' + donorId + ': ' + donorCompErr.message);
          }
        }

        return {
          success: false,
          statusCode: 500,
          error: 'DONATION_WRITE_FAILED',
          message: 'Gagal mencatat data pesanan donasi ke basis data. Silakan coba kembali beberapa saat lagi.'
        };
      }

      // 9. Step C: Write Payment Record with Compensating Transaction
      try {
        SpreadsheetService.appendRecord(CONFIG.SHEETS.PAYMENTS, paymentRecord, env);
      } catch (payErr) {
        Logger.log('CRITICAL: Payment write failed after Donation written (' + donationId + '): ' + payErr.message);
        
        // Execute Compensating Action: Cancel the dangling donation
        var compSuccess = false;
        try {
          var updateRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, donationId, {
            status: CONFIG.DONATION_STATUS.CANCELLED,
            updated_at: new Date().toISOString()
          }, env);
          compSuccess = updateRes && updateRes.success;
        } catch (compErr) {
          Logger.log('CRITICAL: Compensation update threw error: ' + compErr.message);
        }

        if (compSuccess) {
          // Record audit for successful compensation
          SpreadsheetService.logAudit({
            action: CONFIG.AUDIT_ACTIONS.CANCEL_DONATION,
            actor_user_id: 'SYSTEM_COMPENSATION',
            entity_type: 'donations',
            entity_id: donationId,
            reason: 'Compensating transaction: Payment record creation failed',
            before_state: { status: CONFIG.DONATION_STATUS.PENDING },
            after_state: { status: CONFIG.DONATION_STATUS.CANCELLED },
            status: 'COMPENSATED'
          }, { isCritical: false }, env);

          return {
            success: false,
            statusCode: 500,
            error: 'PAYMENT_INITIALIZATION_FAILED',
            message: 'Gagal membuat instruksi pembayaran. Pesanan donasi dibatalkan secara otomatis demi konsistensi data.'
          };
        } else {
          // Compensation ALSO FAILED: In-Doubt state
          Logger.log('EMERGENCY: Transaction ' + donationId + ' is in IN-DOUBT state! Manual intervention required.');
          
          try {
            SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, donationId, {
              status: CONFIG.DONATION_STATUS.IN_DOUBT,
              updated_at: new Date().toISOString()
            }, env);
          } catch (e) {}

          SpreadsheetService.logAudit({
            action: 'IN_DOUBT_TRANSACTION',
            actor_user_id: 'SYSTEM_COMPENSATION',
            entity_type: 'donations',
            entity_id: donationId,
            reason: 'CRITICAL IN-DOUBT: Payment write failed and rollback compensation failed.',
            before_state: { status: CONFIG.DONATION_STATUS.PENDING },
            after_state: { status: CONFIG.DONATION_STATUS.IN_DOUBT },
            status: 'IN_DOUBT'
          }, { isCritical: true, throwOnError: false }, env);

          return {
            success: false,
            statusCode: 500,
            in_doubt: true,
            donation_id: donationId,
            error: 'TRANSACTION_IN_DOUBT',
            message: 'Terjadi kegagalan penulisan ganda. Pesanan ditandai IN_DOUBT untuk rekonsiliasi manual pengurus.'
          };
        }
      }

      // 10. Step D: Audit Log Recording (Non-blocking fallback protected)
      try {
        SpreadsheetService.logAudit({
          action: CONFIG.AUDIT_ACTIONS.CREATE_DONATION,
          actor_user_id: 'GUEST_DONOR',
          entity_type: 'donations',
          entity_id: donationId,
          reason: 'Donation order created and payment initialized',
          before_state: null,
          after_state: {
            donation_id: donationId,
            total_amount: totalAmount,
            unique_code: uniqueCode,
            status: CONFIG.DONATION_STATUS.PENDING
          },
          status: 'SUCCESS'
        }, { isCritical: false }, env);
      } catch (auditErr) {
        Logger.log('Warning: Non-critical audit logging encountered error: ' + auditErr.message);
      }

      // 11. Return Successful Order Response
      var responsePayloadData = {
        donation: donationRecord,
        payment: paymentRecord
      };
      if (val.destination_account) {
        responsePayloadData.destination_account = val.destination_account;
      }

      return {
        success: true,
        statusCode: 201,
        message: 'Pesanan donasi berhasil dibuat. Silakan lakukan pembayaran sesuai instruksi.',
        data: responsePayloadData
      };

    } finally {
      if (lock) {
        try {
          lock.releaseLock();
        } catch (relErr) {
          Logger.log('Error releasing ScriptLock: ' + relErr.message);
        }
      }
    }
  }

  /**
   * Helper to normalize phone numbers (stripping whitespace, dashes, dots, parentheses)
   */
  function normalizePhone(p) {
    if (!p) return '';
    return String(p).replace(/[\s\-\(\)\.]/g, '').trim();
  }

  /**
   * Evaluates idempotent replay vs conflict (SEC-01 & SEC-02 Remediation)
   * 1. Compares ALL logical client-controlled request fields:
   *    - program_id
   *    - amount (target_amount)
   *    - donor_name
   *    - donor_email
   *    - donor_phone
   *    - is_anonymous
   *    - message_doa
   *    - is_message_public
   * 2. Checks order lifecycle status:
   *    - CANCELLED -> Error 409 IDEMPOTENCY_ORDER_CANCELLED
   *    - IN_DOUBT -> Error 409 IDEMPOTENCY_ORDER_IN_DOUBT
   *    - EXPIRED -> Error 409 IDEMPOTENCY_ORDER_EXPIRED
   *    - REFUNDED -> Error 409 IDEMPOTENCY_ORDER_REFUNDED
   *    - PAID / PARTIAL -> 200 Replay with notice that payment is completed
   *    - PENDING -> 200 Replay with existing payment instruction
   */
  function handleIdempotentReplay(existingDonation, val, env) {
    // 1. Fetch associated donor record to inspect donor identity fields
    var existingDonor = {};
    if (existingDonation.donor_id) {
      existingDonor = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONORS, existingDonation.donor_id, env) || {};
    }

    // 2. Normalized comparisons for every logical client-controlled field (SEC-01)
    var matchProgram = (String(existingDonation.program_id || '').trim().toLowerCase() === String(val.program_id || '').trim().toLowerCase());
    var matchAmount = (Number(existingDonation.target_amount) === Number(val.amount));
    
    var existingAnon = Boolean(existingDonation.is_anonymous === true || existingDonation.is_anonymous === 'TRUE');
    var valAnon = Boolean(val.is_anonymous === true || val.is_anonymous === 'TRUE');
    var matchAnon = (existingAnon === valAnon);

    // Normalize donor names: if anonymous or empty, treat as 'anonim'
    var existingDonorName = String(existingDonor.full_name || '').trim().toLowerCase();
    var valDonorName = String(val.donor_name || '').trim().toLowerCase();
    if (!existingDonorName || existingAnon) existingDonorName = 'anonim';
    if (!valDonorName || valAnon) valDonorName = 'anonim';
    var matchName = (existingDonorName === valDonorName || (existingAnon && valAnon));

    var existingEmail = String(existingDonor.email || '').trim().toLowerCase();
    var valEmail = String(val.donor_email || '').trim().toLowerCase();
    var matchEmail = (existingEmail === valEmail);

    var existingPhone = normalizePhone(existingDonor.phone);
    var valPhone = normalizePhone(val.donor_phone);
    var matchPhone = (existingPhone === valPhone);

    var existingMsg = String(existingDonation.message_doa || '').trim();
    var valMsg = String(val.doa.message_doa || '').trim();
    var matchMsg = (existingMsg === valMsg);

    var existingMsgPub = Boolean(existingDonation.is_message_public === true || existingDonation.is_message_public === 'TRUE');
    var valMsgPub = Boolean(val.doa.is_message_public === true || val.doa.is_message_public === 'TRUE');
    var matchMsgPub = (existingMsgPub === valMsgPub);

    var isPayloadIdentical = (
      matchProgram &&
      matchAmount &&
      matchAnon &&
      matchName &&
      matchEmail &&
      matchPhone &&
      matchMsg &&
      matchMsgPub
    );

    if (!isPayloadIdentical) {
      // Conflict: same key, different payload! (Do not expose original donor PII)
      return {
        success: false,
        statusCode: 409,
        error: 'IDEMPOTENCY_CONFLICT',
        message: 'Idempotency key sudah digunakan untuk transaksi donasi lain dengan parameter yang berbeda.'
      };
    }

    // 3. Lifecycle Status Evaluation (SEC-02)
    var currentStatus = String(existingDonation.status || '').trim().toUpperCase();

    if (currentStatus === CONFIG.DONATION_STATUS.CANCELLED) {
      return {
        success: false,
        statusCode: 409,
        error: 'IDEMPOTENCY_ORDER_CANCELLED',
        message: 'Pesanan sebelumnya dengan idempotency key ini telah dibatalkan. Silakan gunakan idempotency_key baru untuk membuat pesanan baru.'
      };
    }

    if (currentStatus === CONFIG.DONATION_STATUS.IN_DOUBT) {
      return {
        success: false,
        statusCode: 409,
        in_doubt: true,
        error: 'IDEMPOTENCY_ORDER_IN_DOUBT',
        message: 'Pesanan sebelumnya dengan idempotency key ini sedang dalam peninjauan sistem (in-doubt). Silakan hubungi pengurus atau gunakan idempotency_key baru.'
      };
    }

    if (currentStatus === CONFIG.DONATION_STATUS.EXPIRED) {
      return {
        success: false,
        statusCode: 409,
        error: 'IDEMPOTENCY_ORDER_EXPIRED',
        message: 'Pesanan donasi sebelumnya dengan idempotency key ini telah kedaluwarsa. Silakan gunakan idempotency_key baru untuk membuat pesanan baru.'
      };
    }

    if (currentStatus === CONFIG.DONATION_STATUS.REFUNDED) {
      return {
        success: false,
        statusCode: 409,
        error: 'IDEMPOTENCY_ORDER_REFUNDED',
        message: 'Pesanan donasi sebelumnya dengan idempotency key ini telah berstatus dikembalikan (refunded). Silakan gunakan idempotency_key baru.'
      };
    }

    // Status is active (PENDING, PAID, or PARTIAL) -> Replay existing order
    var existingPayment = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.PAYMENTS, 2, existingDonation.id, env);
    var replayMsg = (currentStatus === CONFIG.DONATION_STATUS.PAID || currentStatus === CONFIG.DONATION_STATUS.PARTIAL)
      ? 'Pesanan donasi sebelumnya telah tercatat dan pembayaran sudah diselesaikan (' + currentStatus + ').'
      : 'Pesanan donasi sebelumnya berhasil ditemukan kembali (idempotent replay).';

    var replayData = {
      donation: existingDonation,
      payment: existingPayment
    };
    if (existingPayment && String(existingPayment.method_type || '').toUpperCase() === CONFIG.PAYMENT_METHOD.MANUAL_BANK_TRANSFER) {
      var replayAccount = (typeof getConfiguredBankTransferAccount === 'function')
        ? getConfiguredBankTransferAccount(existingPayment.channel_code)
        : null;
      if (replayAccount) {
        replayData.destination_account = replayAccount;
      }
    }

    return {
      success: true,
      statusCode: 200,
      idempotent_replay: true,
      message: replayMsg,
      data: replayData
    };
  }

  function verifyRecordFields(tableName, id, expectedObj, env) {
    try {
      var fresh = SpreadsheetService.findRecordById(tableName, id, env);
      if (!fresh) return { ok: false, record: null };
      for (var key in expectedObj) {
        if (!Object.prototype.hasOwnProperty.call(expectedObj, key)) continue;
        var expected = expectedObj[key];
        var actual = fresh[key];
        if (typeof expected === 'number') {
          if (Number(actual) !== expected) return { ok: false, record: fresh };
        } else if (actual instanceof Date || expected instanceof Date) {
          var actualMs = (actual instanceof Date) ? actual.getTime() : Date.parse(String(actual || ''));
          var expMs = (expected instanceof Date) ? expected.getTime() : Date.parse(String(expected || ''));
          if (isNaN(actualMs) || isNaN(expMs) || actualMs !== expMs) {
            return { ok: false, record: fresh };
          }
        } else {
          if (String(actual === undefined || actual === null ? '' : actual).trim() !==
              String(expected === undefined || expected === null ? '' : expected).trim()) {
            return { ok: false, record: fresh };
          }
        }
      }
      return { ok: true, record: fresh };
    } catch (e) {
      return { ok: false, record: null, error: e && e.message ? e.message : String(e) };
    }
  }

  function escalateExpiredSweepInDoubt(payId, donId, snapPayment, snapDonation, nowIso, reason, env) {
    var inDoubtPersisted = false;
    try {
      var donRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, donId, {
        status: CONFIG.DONATION_STATUS.IN_DOUBT,
        updated_at: nowIso
      }, env);
      if (donRes && donRes.success) {
        var donCheck = verifyRecordFields(CONFIG.SHEETS.DONATIONS, donId, {
          status: CONFIG.DONATION_STATUS.IN_DOUBT
        }, env);
        inDoubtPersisted = Boolean(donCheck && donCheck.ok);
      }
    } catch (idErr) {
      inDoubtPersisted = false;
    }

    var livePayStatus = 'UNKNOWN';
    try {
      var livePay = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, payId, env);
      if (livePay && livePay.status) {
        livePayStatus = String(livePay.status).trim().toUpperCase();
      }
    } catch (pReadErr) {}

    try {
      SpreadsheetService.logAudit({
        action: 'IN_DOUBT_TRANSACTION',
        actor_user_id: 'SYSTEM_EXPIRY_SWEEPER',
        timestamp: nowIso,
        entity_type: 'donations',
        entity_id: donId,
        reason: 'CRITICAL IN-DOUBT expiry sweep: ' + reason,
        before_state: {
          payment_id: payId,
          payment_status: snapPayment.status,
          donation_status: snapDonation.status
        },
        after_state: {
          payment_id: payId,
          payment_status: livePayStatus,
          donation_status: inDoubtPersisted ? CONFIG.DONATION_STATUS.IN_DOUBT : 'UNPERSISTED'
        },
        status: inDoubtPersisted ? 'IN_DOUBT' : 'IN_DOUBT_UNPERSISTED'
      }, { isCritical: true, throwOnError: false }, env);
    } catch (auditErr) {}

    return {
      payment_id: payId,
      donation_id: donId,
      in_doubt: true,
      in_doubt_persisted: inDoubtPersisted,
      payment_status: livePayStatus
    };
  }

  /**
   * Sweep overdue INITIATED/PENDING payments & PENDING donations past grace_period_expires_at
   * (or expires_at) to EXPIRED under ScriptLock.
   * Never touches SUCCESS, PAID, PARTIAL, REFUNDED, CANCELLED, or IN_DOUBT records.
   * Read-back verifies mutations and compensation, escalating unverified failures to IN_DOUBT.
   * Never installs triggers automatically.
   */
  function expireOverdueOrders(options, env) {
    var opts = options || {};
    var nowMs = (typeof opts.nowMs === 'number' && !isNaN(opts.nowMs)) ? opts.nowMs : Date.now();
    var nowIso = new Date(nowMs).toISOString();

    var lock = null;
    try {
      if (typeof LockService !== 'undefined' && LockService.getScriptLock) {
        lock = LockService.getScriptLock();
        if (!lock.tryLock(15000)) {
          return {
            success: false,
            statusCode: 429,
            error: 'LOCK_TIMEOUT',
            expired_count: 0,
            expired_ids: [],
            skipped_count: 0,
            message: 'Gagal memperoleh ScriptLock untuk sweep order kedaluwarsa.'
          };
        }
      }

      var ss = getTargetSpreadsheet(env);
      var paySheet = ss.getSheetByName(CONFIG.SHEETS.PAYMENTS);
      var donSheet = ss.getSheetByName(CONFIG.SHEETS.DONATIONS);
      if (!paySheet || paySheet.getLastRow() <= 1 || !donSheet || donSheet.getLastRow() <= 1) {
        return { success: true, statusCode: 200, expired_count: 0, expired_ids: [], skipped_count: 0 };
      }

      // Build reverse matched_payment_id map so linked transactions are never expired
      var linkedPayIds = {};
      var txSheet = ss.getSheetByName(CONFIG.SHEETS.TRANSACTIONS);
      var txCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.TRANSACTIONS);
      if (txSheet && txSheet.getLastRow() > 1 && txCols.length >= 14) {
        var txRows = txSheet.getRange(2, 14, txSheet.getLastRow() - 1, 1).getValues();
        for (var t = 0; t < txRows.length; t++) {
          var pid = String(txRows[t][0] || '').trim();
          if (pid) linkedPayIds[pid] = true;
        }
      }

      var payCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.PAYMENTS);
      var donCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.DONATIONS);
      var payRows = paySheet.getRange(2, 1, paySheet.getLastRow() - 1, payCols.length).getValues();
      var donRows = donSheet.getRange(2, 1, donSheet.getLastRow() - 1, donCols.length).getValues();

      var donMap = {};
      for (var d = 0; d < donRows.length; d++) {
        if (!donRows[d][0]) continue;
        var dObj = {};
        for (var dc = 0; dc < donCols.length; dc++) {
          dObj[donCols[dc]] = donRows[d][dc];
        }
        donMap[String(dObj.id).trim()] = dObj;
      }

      var expiredIds = [];
      var rolledBackIds = [];
      var inDoubtIds = [];
      var skippedCount = 0;

      for (var p = 0; p < payRows.length; p++) {
        if (!payRows[p][0]) continue;
        var pObj = {};
        for (var pc = 0; pc < payCols.length; pc++) {
          pObj[payCols[pc]] = payRows[p][pc];
        }
        var payId = String(pObj.id || '').trim();
        var payStatus = String(pObj.status || '').trim().toUpperCase();
        var donId = String(pObj.donation_id || '').trim();
        var donObj = donMap[donId] || null;
        var donStatus = donObj ? String(donObj.status || '').trim().toUpperCase() : '';

        if ((payStatus !== CONFIG.PAYMENT_STATUS.INITIATED && payStatus !== CONFIG.PAYMENT_STATUS.PENDING) ||
            donStatus !== CONFIG.DONATION_STATUS.PENDING) {
          skippedCount++;
          continue;
        }

        if (String(pObj.external_reference_id || '').trim() || linkedPayIds[payId]) {
          skippedCount++;
          continue;
        }

        var expiryRaw = pObj.grace_period_expires_at || pObj.expires_at;
        var expiryMs = expiryRaw ? new Date(expiryRaw).getTime() : NaN;
        if (isNaN(expiryMs) || nowMs <= expiryMs) {
          skippedCount++;
          continue;
        }

        if (!SpreadsheetService.isValidPaymentStatusTransition(payStatus, CONFIG.PAYMENT_STATUS.EXPIRED) ||
            !SpreadsheetService.isValidDonationStatusTransition(donStatus, CONFIG.DONATION_STATUS.EXPIRED) ||
            !SpreadsheetService.isConsistentDonationPaymentStatus(CONFIG.DONATION_STATUS.EXPIRED, CONFIG.PAYMENT_STATUS.EXPIRED)) {
          skippedCount++;
          continue;
        }

        // Re-read fresh Payment & Donation inside lock and snapshot before mutating
        var livePay = SpreadsheetService.findRecordById(CONFIG.SHEETS.PAYMENTS, payId, env);
        var liveDon = SpreadsheetService.findRecordById(CONFIG.SHEETS.DONATIONS, donId, env);
        if (!livePay || !liveDon) {
          skippedCount++;
          continue;
        }
        var livePayStatus = String(livePay.status || '').trim().toUpperCase();
        var liveDonStatus = String(liveDon.status || '').trim().toUpperCase();
        if ((livePayStatus !== CONFIG.PAYMENT_STATUS.INITIATED && livePayStatus !== CONFIG.PAYMENT_STATUS.PENDING) ||
            liveDonStatus !== CONFIG.DONATION_STATUS.PENDING ||
            String(livePay.external_reference_id || '').trim()) {
          skippedCount++;
          continue;
        }

        var snapPayment = {
          id: payId,
          status: livePayStatus,
          updated_at: livePay.updated_at !== undefined && livePay.updated_at !== null ? livePay.updated_at : ''
        };
        var snapDonation = {
          id: donId,
          status: liveDonStatus,
          updated_at: liveDon.updated_at !== undefined && liveDon.updated_at !== null ? liveDon.updated_at : ''
        };

        var payWriteOk = false;
        try {
          var payUpd = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, payId, {
            status: CONFIG.PAYMENT_STATUS.EXPIRED,
            updated_at: nowIso
          }, env);
          if (payUpd && payUpd.success) {
            var payReadBack = verifyRecordFields(CONFIG.SHEETS.PAYMENTS, payId, {
              status: CONFIG.PAYMENT_STATUS.EXPIRED,
              updated_at: nowIso
            }, env);
            payWriteOk = Boolean(payReadBack && payReadBack.ok);
          }
        } catch (payErr) {
          payWriteOk = false;
        }

        if (!payWriteOk) {
          // Verify whether Payments remained unchanged OR restore with read-back verification
          var payUnchanged = verifyRecordFields(CONFIG.SHEETS.PAYMENTS, payId, {
            status: snapPayment.status,
            updated_at: snapPayment.updated_at
          }, env);
          var payRestored = Boolean(payUnchanged && payUnchanged.ok);
          if (!payRestored) {
            try {
              var payRbRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, payId, {
                status: snapPayment.status,
                updated_at: snapPayment.updated_at
              }, env);
              if (payRbRes && payRbRes.success) {
                var payRbCheck = verifyRecordFields(CONFIG.SHEETS.PAYMENTS, payId, {
                  status: snapPayment.status,
                  updated_at: snapPayment.updated_at
                }, env);
                payRestored = Boolean(payRbCheck && payRbCheck.ok);
              }
            } catch (rbPayOnlyErr) {
              payRestored = false;
            }
          }
          if (payRestored) {
            rolledBackIds.push({ payment_id: payId, donation_id: donId, rolled_back: true });
          } else {
            inDoubtIds.push(escalateExpiredSweepInDoubt(
              payId, donId, snapPayment, snapDonation, nowIso,
              'Payments update/read-back failed and rollback read-back could not confirm snapshot.', env
            ));
          }
          skippedCount++;
          continue;
        }

        var donWriteOk = false;
        try {
          var donUpd = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, donId, {
            status: CONFIG.DONATION_STATUS.EXPIRED,
            updated_at: nowIso
          }, env);
          if (donUpd && donUpd.success) {
            var donReadBack = verifyRecordFields(CONFIG.SHEETS.DONATIONS, donId, {
              status: CONFIG.DONATION_STATUS.EXPIRED,
              updated_at: nowIso
            }, env);
            donWriteOk = Boolean(donReadBack && donReadBack.ok);
          }
        } catch (donErr) {
          donWriteOk = false;
        }

        if (!donWriteOk) {
          // Compensate Payments (and Donations if partially mutated) with mandatory read-back verification
          var donRestored = false;
          var payRestoredAfterDonFail = false;

          var donSnapCheck = verifyRecordFields(CONFIG.SHEETS.DONATIONS, donId, {
            status: snapDonation.status,
            updated_at: snapDonation.updated_at
          }, env);
          if (donSnapCheck && donSnapCheck.ok) {
            donRestored = true;
          } else {
            try {
              var donRb = SpreadsheetService.updateRecordById(CONFIG.SHEETS.DONATIONS, donId, {
                status: snapDonation.status,
                updated_at: snapDonation.updated_at
              }, env);
              if (donRb && donRb.success) {
                var donRbCheck = verifyRecordFields(CONFIG.SHEETS.DONATIONS, donId, {
                  status: snapDonation.status,
                  updated_at: snapDonation.updated_at
                }, env);
                donRestored = Boolean(donRbCheck && donRbCheck.ok);
              }
            } catch (donRbErr) {
              donRestored = false;
            }
          }

          try {
            var rbPayRes = SpreadsheetService.updateRecordById(CONFIG.SHEETS.PAYMENTS, payId, {
              status: snapPayment.status,
              updated_at: snapPayment.updated_at
            }, env);
            if (rbPayRes && rbPayRes.success) {
              var payRbVerify = verifyRecordFields(CONFIG.SHEETS.PAYMENTS, payId, {
                status: snapPayment.status,
                updated_at: snapPayment.updated_at
              }, env);
              payRestoredAfterDonFail = Boolean(payRbVerify && payRbVerify.ok);
            }
          } catch (rbErr) {
            payRestoredAfterDonFail = false;
          }

          if (payRestoredAfterDonFail && donRestored) {
            rolledBackIds.push({ payment_id: payId, donation_id: donId, rolled_back: true });
            try {
              SpreadsheetService.logAudit({
                action: CONFIG.AUDIT_ACTIONS.UPDATE_PAYMENT_STATUS,
                actor_user_id: 'SYSTEM_EXPIRY_SWEEPER',
                timestamp: nowIso,
                entity_type: 'payments',
                entity_id: payId,
                reason: 'ORDER_EXPIRY_ROLLED_BACK: Donations update/read-back failed; Payments verified restored.',
                before_state: { payment_status: snapPayment.status, donation_status: snapDonation.status },
                after_state: { payment_status: snapPayment.status, donation_status: snapDonation.status },
                status: 'ROLLED_BACK'
              }, { isCritical: false }, env);
            } catch (rbAuditErr) {}
          } else {
            inDoubtIds.push(escalateExpiredSweepInDoubt(
              payId, donId, snapPayment, snapDonation, nowIso,
              'Donations update/read-back failed and rollback read-back failed (payRestored=' +
                payRestoredAfterDonFail + ', donRestored=' + donRestored + ').',
              env
            ));
          }
          skippedCount++;
          continue;
        }

        try {
          SpreadsheetService.logAudit({
            action: CONFIG.AUDIT_ACTIONS.UPDATE_PAYMENT_STATUS,
            actor_user_id: 'SYSTEM_EXPIRY_SWEEPER',
            timestamp: nowIso,
            entity_type: 'payments',
            entity_id: payId,
            reason: 'ORDER_GRACE_PERIOD_EXPIRED (grace_end=' + (expiryRaw instanceof Date ? expiryRaw.toISOString() : expiryRaw) + ')',
            before_state: { payment_status: snapPayment.status, donation_status: snapDonation.status },
            after_state: { payment_status: CONFIG.PAYMENT_STATUS.EXPIRED, donation_status: CONFIG.DONATION_STATUS.EXPIRED },
            status: 'SUCCESS'
          }, { isCritical: false }, env);
        } catch (auditErr) {}

        expiredIds.push({ payment_id: payId, donation_id: donId });
      }

      return {
        success: true,
        statusCode: 200,
        expired_count: expiredIds.length,
        expired_ids: expiredIds,
        rolled_back_count: rolledBackIds.length,
        rolled_back_ids: rolledBackIds,
        in_doubt_count: inDoubtIds.length,
        in_doubt_ids: inDoubtIds,
        skipped_count: skippedCount
      };
    } finally {
      if (lock) {
        try { lock.releaseLock(); } catch (relErr) {}
      }
    }
  }

  return {
    validateDonationInput: validateDonationInput,
    generateUniqueCode: generateUniqueCode,
    createDonationOrder: createDonationOrder,
    expireOverdueOrders: expireOverdueOrders
  };
})();
