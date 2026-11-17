/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * BankParsers.gs - Modular Bank Notification Parsers & Context Classification
 * ============================================================================
 */

var BankParsers = (function() {

  /**
   * Helper: Clean and parse Indonesian currency strings to integer/float
   * Handles: "Rp 500.000,00", "Rp. 1.000.000", "IDR 1,250,000.00", "500000"
   */
  function parseIndonesianAmount(amountStr) {
    if (!amountStr) return 0;
    var clean = String(amountStr).trim();
    clean = clean.replace(/^(Rp\.?|IDR)\s*/i, '').trim();

    if (clean.indexOf('.') !== -1 && clean.indexOf(',') !== -1) {
      if (clean.indexOf('.') < clean.indexOf(',')) {
        clean = clean.replace(/\./g, '').replace(',', '.');
      } else {
        clean = clean.replace(/,/g, '');
      }
    } else if (clean.indexOf('.') !== -1 && clean.indexOf(',') === -1) {
      var parts = clean.split('.');
      if (parts.length > 2) {
        clean = clean.replace(/\./g, '');
      } else if (parts[1] && parts[1].length === 3) {
        clean = clean.replace(/\./g, '');
      }
    } else if (clean.indexOf(',') !== -1 && clean.indexOf('.') === -1) {
      var parts = clean.split(',');
      if (parts[1] && parts[1].length === 3) {
        clean = clean.replace(/,/g, '');
      } else {
        clean = clean.replace(',', '.');
      }
    }

    var num = parseFloat(clean);
    return isNaN(num) ? 0 : num;
  }

  /**
   * Helper: Mask bank account or pocket identifier for security
   */
  function maskAccountNumber(bank, rawAcc) {
    if (!rawAcc) return bank + '-ACCOUNT';
    var digitsOnly = String(rawAcc).replace(/[^0-9]/g, '');
    if (digitsOnly.length <= 4) {
      return bank + '-' + (digitsOnly || 'ACC');
    }
    var prefix = digitsOnly.substring(0, 4);
    var suffix = digitsOnly.substring(digitsOnly.length - 3);
    return bank + '-' + prefix + '***' + suffix;
  }

  /**
   * Helper: Parse Indonesian date strings into ISO format
   */
  function parseIndonesianDate(dateStr) {
    if (!dateStr) return new Date().toISOString();
    try {
      var clean = String(dateStr).replace(/\s*WIB/i, '').replace(/,/g, ' ').replace(/\s+/g, ' ').trim();

      var months = {
        'jan': '01', 'januari': '01',
        'feb': '02', 'februari': '02',
        'mar': '03', 'maret': '03',
        'apr': '04', 'april': '04',
        'mei': '05', 'may': '05',
        'jun': '06', 'juni': '06',
        'jul': '07', 'juli': '07',
        'agu': '08', 'agustus': '08', 'aug': '08',
        'sep': '09', 'september': '09',
        'okt': '10', 'oktober': '10', 'oct': '10',
        'nop': '11', 'nov': '11', 'november': '11',
        'des': '12', 'desember': '12', 'dec': '12'
      };

      var wordMatch = clean.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?/i);
      if (wordMatch) {
        var day = wordMatch[1].padStart(2, '0');
        var mStr = wordMatch[2].toLowerCase();
        var month = months[mStr] || '01';
        var year = wordMatch[3];
        var time = wordMatch[4] || '00:00:00';
        if (time.split(':').length === 2) time += ':00';
        return year + '-' + month + '-' + day + 'T' + time + '+07:00';
      }

      var numMatch = clean.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?))?/);
      if (numMatch) {
        var d = numMatch[1].padStart(2, '0');
        var m = numMatch[2].padStart(2, '0');
        var y = numMatch[3];
        var t = numMatch[4] || '00:00:00';
        if (t.split(':').length === 2) t += ':00';
        return y + '-' + m + '-' + d + 'T' + t + '+07:00';
      }
    } catch (e) {
      Logger.log('Date parse fallback: ' + e.message);
    }
    return new Date().toISOString();
  }

  /**
   * Helper: Check if an email is purely non-transactional (promo, security OTP, newsletter)
   */
  function isNonTransactionMessage(subject, body) {
    var text = (subject + ' ' + body).toLowerCase();
    
    // Check security / OTP / Login alerts without financial mutation table
    if (/(kode otp|kode verifikasi|login baru|perangkat baru terdeteksi|aktivasi akun|keamanan akun)/i.test(text) &&
        !/(nominal|jumlah transfer|rekening tujuan|jenis mutasi)/i.test(text)) {
      return true;
    }

    // Check marketing promo / cashback / newsletter with no mutation details
    if (/(promo|diskon|cashback|penawaran spesial|merchant favorit|voucher belanja)/i.test(subject) &&
        !/(rincian transaksi|rekening tabungan|mutasi|no\.?\s*referensi)/i.test(body)) {
      return true;
    }

    return false;
  }

  /**
   * Helper: extract a field whose label sits on its own line with the value on
   * the immediately following line (common in Jago QRIS receipts that render
   * table rows as label-then-newline-value). Returns the trimmed value, or null
   * when the following line is blank or is itself another known label (prevents
   * mis-grabbing the next field in table-structure texts).
   */
  function extractLabelAboveValueField(body, label, knownLabels) {
    var lines = String(body).split(/\r?\n/);
    var labelRe = new RegExp('^\\s*' + label + '\\s*[:]?\\s*$', 'i');
    for (var i = 0; i < lines.length; i++) {
      if (labelRe.test(lines[i])) {
        var next = String(lines[i + 1] || '').trim();
        if (!next) return null;
        for (var k = 0; k < knownLabels.length; k++) {
          if (new RegExp('^' + knownLabels[k] + '\\b', 'i').test(next)) return null;
        }
        return next;
      }
    }
    return null;
  }

  /**
   * Helper: Detect transaction type (CREDIT/DEBIT) with explicit type-line priority.
   * Returns null when the email is ambiguous; callers MUST NOT default to CREDIT.
   */
  function detectTransactionType(body, subject) {
    var text = String(body || '');
    var subj = String(subject || '');

    // 1. Explicit type line has highest priority.
    var typeLine = text.match(/(?:Tipe\s*Transaksi|Jenis\s*Transaksi|Jenis\s*Mutasi|Tipe|Mutasi|Transaksi)\s*[:]\s*([^\r\n]+)/i);
    if (typeLine) {
      var v = typeLine[1];
      var lineCredit = /(\bmasuk\b|\bkredit\b|\bcredit\b|\bcr\b|\binflow\b)/i.test(v);
      var lineDebit = /(\bkeluar\b|\bdebit\b|\bdebet\b|\bdb\b|\boutflow\b)/i.test(v);
      if (lineCredit && !lineDebit) return CONFIG.TRANSACTION_TYPE.CREDIT;
      if (lineDebit && !lineCredit) return CONFIG.TRANSACTION_TYPE.DEBIT;
      if (lineCredit && lineDebit) return null;
    }

    // 2. Strong contextual phrases.
    // "pembayaran diterima" / "bayar masuk" / "menerima pembayaran" describe money
    // RECEIVED, so they are CREDIT signals and must never trigger the BRI-local
    // QRIS/bayar DEBIT fallback below.
    var creditSignal = /(\buang\s+masuk\b|\bdana\s+masuk\b|\btransfer\s+masuk\b|\bkamu\s+menerima\s+uang\b|\bmenerima\s+uang\b|\binflow\b|\bpembayaran\s+(?:diterima|masuk)\b|\bbayar\s+masuk\b|\bmenerima\s+pembayaran\b)/i.test(text) ||
      /(\buang\s+masuk\b|\bkamu\s+menerima\s+uang\b|\btransfer\s+masuk\b)/i.test(subj);
    var debitSignal = /(\buang\s+keluar\b|\bdana\s+keluar\b|\btransfer\s+keluar\b|\bkamu\s+mengirim\s+uang\b|\bmengirim(?:kan)?\s+uang\b|\boutflow\b)/i.test(text) ||
      /(\buang\s+keluar\b|\btransfer\s+keluar\b|\btransfer\s+berhasil\b)/i.test(subj);

    if (creditSignal && !debitSignal) return CONFIG.TRANSACTION_TYPE.CREDIT;
    if (debitSignal && !creditSignal) return CONFIG.TRANSACTION_TYPE.DEBIT;

    // 3. Last resort: explicit CR/DB tokens with word boundaries.
    var hasCR = /\bcr\b/i.test(text);
    var hasDB = /\bdb\b/i.test(text);
    if (hasCR && !hasDB) return CONFIG.TRANSACTION_TYPE.CREDIT;
    if (hasDB && !hasCR) return CONFIG.TRANSACTION_TYPE.DEBIT;

    return null;
  }

  /**
   * 1. PARSE BANK JAGO EMAIL
   * Handles Bank Jago incoming/outgoing transfer, pocket notifications & failed transactions
   * Does NOT assume sender address is @jago.com (verified by content structure)
   */
  function parseJagoEmail(body, subject, sender) {
    if (!body || typeof body !== 'string') {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'Bank Jago',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Badan email Bank Jago kosong'
      };
    }

    // Check 1: Non-transaction filter
    if (isNonTransactionMessage(subject, body)) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION,
        bank: 'Bank Jago',
        status: CONFIG.PROCESSING_STATUS.IGNORED,
        reason: 'Email non-transaksi Bank Jago (promo/keamanan/info akun)'
      };
    }

    // Check 2: Transaction failed filter (context-aware: status line or failure phrase)
    var isFailed = /(status\s*transaksi\s*[:]\s*(?:gagal|dibatalkan|tidak\s*berhasil)|transaksi\s*(?:gagal|tidak\s*dapat\s*diproses)|saldo\s*(?:kamu\s*)?tidak\s*cukup)/i.test(body) ||
                   /(transaksi\s*gagal|transfer\s*gagal)/i.test(subject);
    if (isFailed) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_FAILED,
        bank: 'Bank Jago',
        status: CONFIG.PROCESSING_STATUS.FAILED,
        reason: 'Transaksi Bank Jago berstatus gagal / tidak dapat diproses'
      };
    }

    // Check 3: Credit vs Debit (explicit type line first; ambiguous => NEEDS_REVIEW)
    var txType = detectTransactionType(body, subject);
    if (!txType) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'Bank Jago',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tipe mutasi Bank Jago tidak dapat ditentukan (ambigu)'
      };
    }

    // Known structural labels in Jago label-above-value receipts
    var JAGO_LABELS = ['Ringkasan transaksi', 'Dari', 'Ke', 'Jumlah', 'Tanggal Transaksi',
      'Status Transaksi', 'Nama Acquirer', 'Lokasi Merchant', 'ID Terminal', 'PAN Nasabah', 'Jumlah Tip'];

    // Nominal (same-line label first, then label-above-value layout)
    var amtMatch = body.match(/(?:Nominal|Jumlah\s*Uang|Jumlah\s*Transfer|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    if (!amtMatch) {
      var amtNext = extractLabelAboveValueField(body, 'Jumlah', JAGO_LABELS);
      amtMatch = amtNext ? [null, amtNext] : body.match(/(?:sebesar|sejumlah)\s*(Rp\.?\s*[\d\.,]+|IDR\s*[\d\.,]+)/i);
    }
    var amount = amtMatch ? parseIndonesianAmount(amtMatch[1]) : 0;

    // Pocket / Account alias
    var pocketMatch = body.match(/(?:Kantong\s*Tujuan|Dari\s*Kantong|Rekening\s*Tujuan|Ke\s*Rekening|No\.?\s*Rekening|Rekening|Kantong)\s*[:]\s*([^\r\n]+)/i);
    var rawPocket = pocketMatch ? pocketMatch[1].trim() : 'Kantong Utama';
    var maskedPocket = maskAccountNumber('JAGO', rawPocket);

    // Date (same-line label first, then label-above-value layout)
    var dateMatch = body.match(/(?:Waktu\s*Transaksi|Tanggal\s*(?:&|dan)?\s*Waktu|Tanggal|Waktu)\s*[:]\s*([^\r\n]+)/i);
    if (!dateMatch) {
      var dateNext = extractLabelAboveValueField(body, 'Tanggal Transaksi', JAGO_LABELS) ||
        extractLabelAboveValueField(body, 'Tanggal', JAGO_LABELS);
      dateMatch = dateNext ? [null, dateNext] : null;
    }
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    // Recipient / merchant name ("Ke") in label-above-value layout
    var keNext = extractLabelAboveValueField(body, 'Ke', JAGO_LABELS);

    // Notes / Description (masked before storage)
    // Milestone 3.5.4-C: real-style Jago emails name the merchant explicitly.
    var descMatch = body.match(/(?:Catatan|Pesan|Keterangan|Berita|Merchant)\s*[:]\s*([^\r\n]+)/i);
    var description = maskSensitiveText(descMatch ? descMatch[1].trim() : (keNext || 'Transaksi Bank Jago'), 200);
    // A DEBIT with QRIS merchant metadata (acquirer/terminal/merchant location)
    // or an explicit merchant label is a purchase, not a transfer out.
    var isMerchantPurchase = txType === CONFIG.TRANSACTION_TYPE.DEBIT &&
      /(merchant\s*:|lokasi\s+merchant|nama\s+acquirer|id\s+terminal|qr\s?is)/i.test(body) &&
      !/donasi|donatur|infaq|infak|zakat|wakaf|sedekah|sumbangan|amal|beasiswa/i.test(description + ' ' + subject);
    var category = isMerchantPurchase
      ? CONFIG.TRANSACTION_CATEGORY.PURCHASE
      : classifyTransactionCategory(txType, description, subject);

    // Reference ID
    var refMatch = body.match(/(?:No\.?\s*Referensi|ID\s*Transaksi|Ref\s*ID)\s*[:]\s*([^\r\n]+)/i);
    var refId = refMatch ? refMatch[1].trim() : null;

    if (amount <= 0) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'Bank Jago',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tidak berhasil mengekstrak nominal positif dari email Bank Jago'
      };
    }

    var txId = refId || buildDeterministicTransactionId('JAGO', txDate, amount, description + '|' + maskedPocket);

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'Bank Jago',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      transaction_category: category,
      amount: amount,
      description: description,
      account_alias: maskedPocket,
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED
    };
  }

  /**
   * 2. PARSE BRI EMAIL
   * Handles BRImo / BRI Internet Banking notifications with context filtering
   */
  function parseBRIEmail(body, subject, sender) {
    if (!body || typeof body !== 'string') {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BRI',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Badan email BRI kosong'
      };
    }

    // Check 1: Non-transaction filter
    if (isNonTransactionMessage(subject, body)) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION,
        bank: 'BRI',
        status: CONFIG.PROCESSING_STATUS.IGNORED,
        reason: 'Email non-transaksi BRI (promo/info keamanan/aktivasi)'
      };
    }

    // Check 2: Transaction failed filter
    var isFailed = /(status\s*transaksi\s*[:]\s*(?:gagal|tidak\s*berhasil|dibatalkan)|transaksi\s*(?:gagal|tidak\s*dapat\s*diproses))/i.test(body) ||
                   /(transaksi\s*gagal)/i.test(subject);
    if (isFailed) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_FAILED,
        bank: 'BRI',
        status: CONFIG.PROCESSING_STATUS.FAILED,
        reason: 'Transaksi BRI berstatus gagal'
      };
    }

    // Check 3: Credit vs Debit (explicit type line first; ambiguous => NEEDS_REVIEW)
    var txType = detectTransactionType(body, subject);
    // Milestone 3.5.4-C (BRI-local): QRIS payment wording ("QRIS Bayar") carries no
    // explicit debit token, but an outgoing QRIS payment is a DEBIT. detectTransactionType
    // returned null above, so no conflicting credit signal was present.
    if (!txType && /(qr\s?is|\bbayar\b|\bpembayaran\b)/i.test(String(body) + ' ' + String(subject)) &&
        !/(diterima|menerima|masuk|\bkredit\b|\bcredit\b|\binflow\b)/i.test(String(body) + ' ' + String(subject))) {
      txType = CONFIG.TRANSACTION_TYPE.DEBIT;
    }
    if (!txType) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BRI',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tipe mutasi BRI tidak dapat ditentukan (ambigu)'
      };
    }

    // Amount
    var amountMatch = body.match(/(?:Nominal|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    // Account
    var accMatch = body.match(/No\.?\s*Rekening\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';

    // Date
    var dateMatch = body.match(/(?:Waktu|Tanggal\s*(?:&|dan)?\s*Waktu|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    // Description (masked before storage)
    var descMatch = body.match(/Keterangan\s*[:]\s*([^\r\n]+)/i);
    var description = maskSensitiveText(descMatch ? descMatch[1].trim() : 'Transaksi BRI', 200);
    // Milestone 3.5.4-C: DEBIT with explicit QRIS / bayar / merchant payment context
    // is a PURCHASE, not TRANSFER_OUT and never DONATION.
    var isPurchasePayment = txType === CONFIG.TRANSACTION_TYPE.DEBIT &&
      /(qr\s?is|merchant\s*:|\bbayar\b|\bpembayaran\b)/i.test(description + ' ' + String(subject)) &&
      !/donasi|donatur|infaq|infak|zakat|wakaf|sedekah|sumbangan|amal|beasiswa/i.test(description + ' ' + String(subject));
    var category = isPurchasePayment
      ? CONFIG.TRANSACTION_CATEGORY.PURCHASE
      : classifyTransactionCategory(txType, description, subject);
    var maskedAcc = maskAccountNumber('BRI', rawAcc);

    // Ref number
    var refMatch = body.match(/No\.?\s*Ref(?:erensi)?\s*[:]\s*([^\r\n]+)/i);
    var refId = refMatch ? refMatch[1].trim() : null;

    if (amount <= 0) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BRI',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tidak berhasil mengekstrak nominal positif dari email BRI'
      };
    }

    var txId = refId || buildDeterministicTransactionId('BRI', txDate, amount, description + '|' + maskedAcc);

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'BRI',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      transaction_category: category,
      amount: amount,
      description: description,
      account_alias: maskedAcc,
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED
    };
  }

  /**
   * 3. PARSE BCA EMAIL
   */
  function parseBCAEmail(body, subject, sender) {
    if (!body || typeof body !== 'string') {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BCA',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Badan email BCA kosong'
      };
    }

    if (isNonTransactionMessage(subject, body)) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION,
        bank: 'BCA',
        status: CONFIG.PROCESSING_STATUS.IGNORED,
        reason: 'Email non-transaksi BCA'
      };
    }

    // Credit vs Debit (explicit type line first; ambiguous => NEEDS_REVIEW)
    var txType = detectTransactionType(body, subject);
    if (!txType) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BCA',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tipe mutasi BCA tidak dapat ditentukan (ambigu)'
      };
    }

    var amountMatch = body.match(/(?:Nominal|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    var accMatch = body.match(/(?:Nomor\s*Rekening|No\.?\s*Rekening)\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';

    var dateMatch = body.match(/(?:Tanggal\s*(?:&|dan)?\s*Waktu|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    var descMatch = body.match(/(?:Keterangan\s*\/\s*Berita|Berita|Keterangan)\s*[:]\s*([^\r\n]+)/i);
    var description = maskSensitiveText(descMatch ? descMatch[1].trim() : 'Transaksi BCA', 200);
    var category = classifyTransactionCategory(txType, description, subject);
    var maskedAcc = maskAccountNumber('BCA', rawAcc);

    if (amount <= 0) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BCA',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tidak berhasil mengekstrak nominal positif dari email BCA'
      };
    }

    var txId = buildDeterministicTransactionId('BCA', txDate, amount, description + '|' + maskedAcc);

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'BCA',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      transaction_category: category,
      amount: amount,
      description: description,
      account_alias: maskedAcc,
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED
    };
  }

  /**
   * 4. PARSE MANDIRI EMAIL
   */
  function parseMandiriEmail(body, subject, sender) {
    if (!body || typeof body !== 'string') {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'Mandiri',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Badan email Mandiri kosong'
      };
    }

    if (isNonTransactionMessage(subject, body)) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION,
        bank: 'Mandiri',
        status: CONFIG.PROCESSING_STATUS.IGNORED,
        reason: 'Email non-transaksi Mandiri'
      };
    }

    // Credit vs Debit (explicit type line first; ambiguous => NEEDS_REVIEW)
    var txType = detectTransactionType(body, subject);
    if (!txType) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'Mandiri',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tipe mutasi Mandiri tidak dapat ditentukan (ambigu)'
      };
    }

    var amountMatch = body.match(/(?:Nominal|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    var accMatch = body.match(/(?:Nomor\s*Rekening|Rekening\s*Tujuan\/Asal)\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';

    var dateMatch = body.match(/(?:Waktu\s*Transaksi|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    var descMatch = body.match(/(?:Uraian\s*\/\s*Catatan|Uraian|Keterangan|Catatan)\s*[:]\s*([^\r\n]+)/i);
    var description = maskSensitiveText(descMatch ? descMatch[1].trim() : 'Transaksi Mandiri', 200);
    var category = classifyTransactionCategory(txType, description, subject);
    var maskedAcc = maskAccountNumber('MDR', rawAcc);

    var refMatch = body.match(/Nomor\s*Referensi\s*[:]\s*([^\r\n]+)/i);
    var refId = refMatch ? refMatch[1].trim() : null;

    if (amount <= 0) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'Mandiri',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tidak berhasil mengekstrak nominal positif dari email Mandiri'
      };
    }

    var txId = refId || buildDeterministicTransactionId('MDR', txDate, amount, description + '|' + maskedAcc);

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'Mandiri',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      transaction_category: category,
      amount: amount,
      description: description,
      account_alias: maskedAcc,
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED
    };
  }

  /**
   * 5. PARSE BNI EMAIL
   */
  function parseBNIEmail(body, subject, sender) {
    if (!body || typeof body !== 'string') {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BNI',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Badan email BNI kosong'
      };
    }

    if (isNonTransactionMessage(subject, body)) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION,
        bank: 'BNI',
        status: CONFIG.PROCESSING_STATUS.IGNORED,
        reason: 'Email non-transaksi BNI'
      };
    }

    // Credit vs Debit (explicit type line first; ambiguous => NEEDS_REVIEW)
    var txType = detectTransactionType(body, subject);
    if (!txType) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BNI',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tipe mutasi BNI tidak dapat ditentukan (ambigu)'
      };
    }

    var amountMatch = body.match(/(?:Jumlah|Nominal)\s*[:]\s*([^\r\n]+)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    var accMatch = body.match(/No\.?\s*Rekening\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';

    var dateMatch = body.match(/(?:Tgl\/Jam|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    var descMatch = body.match(/(?:Berita\s*Transaksi|Berita|Keterangan)\s*[:]\s*([^\r\n]+)/i);
    var description = maskSensitiveText(descMatch ? descMatch[1].trim() : 'Transaksi BNI', 200);
    var category = classifyTransactionCategory(txType, description, subject);
    var maskedAcc = maskAccountNumber('BNI', rawAcc);

    var refMatch = body.match(/No\.?\s*Transaksi\s*[:]\s*([^\r\n]+)/i);
    var refId = refMatch ? refMatch[1].trim() : null;

    if (amount <= 0) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BNI',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tidak berhasil mengekstrak nominal positif dari email BNI'
      };
    }

    var txId = refId || buildDeterministicTransactionId('BNI', txDate, amount, description + '|' + maskedAcc);

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'BNI',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      transaction_category: category,
      amount: amount,
      description: description,
      account_alias: maskedAcc,
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED
    };
  }

  /**
   * 6. PARSE BSI EMAIL
   */
  function parseBSIEmail(body, subject, sender) {
    if (!body || typeof body !== 'string') {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BSI',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Badan email BSI kosong'
      };
    }

    if (isNonTransactionMessage(subject, body)) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION,
        bank: 'BSI',
        status: CONFIG.PROCESSING_STATUS.IGNORED,
        reason: 'Email non-transaksi BSI'
      };
    }

    // Credit vs Debit (explicit type line first; ambiguous => NEEDS_REVIEW)
    var txType = detectTransactionType(body, subject);
    if (!txType) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BSI',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tipe mutasi BSI tidak dapat ditentukan (ambigu)'
      };
    }

    var amountMatch = body.match(/(?:Nominal|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    var accMatch = body.match(/No\.?\s*Rekening\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';

    var dateMatch = body.match(/(?:Waktu|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    var descMatch = body.match(/(?:Berita|Keterangan)\s*[:]\s*([^\r\n]+)/i);
    var description = maskSensitiveText(descMatch ? descMatch[1].trim() : 'Transaksi BSI', 200);
    var category = classifyTransactionCategory(txType, description, subject);
    var maskedAcc = maskAccountNumber('BSI', rawAcc);

    var refMatch = body.match(/No\.?\s*Ref(?:erensi)?\s*[:]\s*([^\r\n]+)/i);
    var refId = refMatch ? refMatch[1].trim() : null;

    if (amount <= 0) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BSI',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tidak berhasil mengekstrak nominal positif dari email BSI'
      };
    }

    var txId = refId || buildDeterministicTransactionId('BSI', txDate, amount, description + '|' + maskedAcc);

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'BSI',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      transaction_category: category,
      amount: amount,
      description: description,
      account_alias: maskedAcc,
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED
    };
  }

  /**
   * Router: Detect Bank and invoke corresponding modular parser
   * Evaluates content markers and sender hints without blind sender trust.
   */
  function parseBankEmail(sender, subject, body) {
    var s = (sender || '').toLowerCase();
    var sub = (subject || '').toLowerCase();
    var b = (body || '').toLowerCase();

    // 1. Bank Jago detection (sender hint OR body/subject indicators; "jago" brand
    //    mention covers real QRIS receipts that only say "bertansaksi dengan Jago")
    if (s.indexOf('jago') !== -1 || sub.indexOf('jago') !== -1 || b.indexOf('bank jago') !== -1 || b.indexOf('kantong') !== -1 || b.indexOf('jago') !== -1) {
      return parseJagoEmail(body, subject, sender);
    }

    // 2. BRI detection (body check adds BRImo branding; standalone "BRI" word is
    //    intentionally NOT matched here because other banks' emails may mention
    //    BRI as a transfer destination and must not be hijacked to the BRI parser)
    if (s.indexOf('bri') !== -1 || sub.indexOf('bri') !== -1 || b.indexOf('bank rakyat indonesia') !== -1 || sub.indexOf('brimo') !== -1 || b.indexOf('brimo') !== -1) {
      return parseBRIEmail(body, subject, sender);
    }

    // 3. BCA detection
    if (s.indexOf('bca') !== -1 || s.indexOf('klikbca') !== -1 || sub.indexOf('bca') !== -1 || b.indexOf('bank central asia') !== -1) {
      return parseBCAEmail(body, subject, sender);
    }

    // 4. Mandiri detection
    if (s.indexOf('mandiri') !== -1 || sub.indexOf('mandiri') !== -1 || b.indexOf('bank mandiri') !== -1) {
      return parseMandiriEmail(body, subject, sender);
    }

    // 5. BNI detection
    if (s.indexOf('bni') !== -1 || sub.indexOf('bni') !== -1 || b.indexOf('bank negara indonesia') !== -1) {
      return parseBNIEmail(body, subject, sender);
    }

    // 6. BSI detection
    if (s.indexOf('bsi') !== -1 || sub.indexOf('bsi') !== -1 || b.indexOf('bank syariah indonesia') !== -1) {
      return parseBSIEmail(body, subject, sender);
    }

    // Unknown bank / unsupported format
    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
      bank: 'UNKNOWN',
      status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
      reason: 'Pengirim atau format struktur pesan bank tidak dikenali'
    };
  }

  return {
    parseJagoEmail: parseJagoEmail,
    parseBRIEmail: parseBRIEmail,
    parseBCAEmail: parseBCAEmail,
    parseMandiriEmail: parseMandiriEmail,
    parseBNIEmail: parseBNIEmail,
    parseBSIEmail: parseBSIEmail,
    parseBankEmail: parseBankEmail,
    parseIndonesianAmount: parseIndonesianAmount,
    parseIndonesianDate: parseIndonesianDate,
    maskAccountNumber: maskAccountNumber,
    isNonTransactionMessage: isNonTransactionMessage
  };
})();
