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
    clean = clean.replace(/,\s*-+$/, '').trim();

    if (clean.indexOf('.') !== -1 && clean.indexOf(',') !== -1) {
      if (clean.indexOf('.') < clean.indexOf(',')) {
        clean = clean.replace(/\./g, '').replace(',', '.');
      } else {
        clean = clean.replace(/,/g, '');
      }
    } else if (clean.indexOf('.') !== -1 && clean.indexOf(',') === -1) {
      var matchDot = clean.match(/^(\d+(?:\.\d+)+)(.*)$/);
      if (matchDot) {
        var numPart = matchDot[1];
        var parts = numPart.split('.');
        if (parts.length > 2 || (parts[1] && parts[1].length === 3)) {
          clean = numPart.replace(/\./g, '');
        }
      } else {
        var parts = clean.split('.');
        if (parts.length > 2) {
          clean = clean.replace(/\./g, '');
        } else if (parts[1] && parts[1].replace(/\D/g, '').length === 3) {
          clean = parts[0] + parts[1].replace(/\D/g, '');
        }
      }
    } else if (clean.indexOf(',') !== -1 && clean.indexOf('.') === -1) {
      var parts = clean.split(',');
      if (parts[1] && parts[1].replace(/\D/g, '').length === 3) {
        clean = parts[0] + parts[1].replace(/\D/g, '');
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
        var next = '';
        for (var j = i + 1; j < lines.length; j++) {
          var trimmed = String(lines[j] || '').trim();
          if (trimmed) {
            next = trimmed;
            break;
          }
        }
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

    // Check 3: Credit vs Debit (body evidence required; never classify from subject alone)
    var txType = detectTransactionType(body, '');
    if (!txType) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'Bank Jago',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tipe mutasi Bank Jago tidak dapat ditentukan (ambigu)'
      };
    }

    // Known structural labels in Jago label-above-value receipts
    var JAGO_LABELS = [
      'Ringkasan transaksi', 'Detail transaksi',
      'Tipe Transaksi', 'Jenis Transaksi',
      'Dari Kantong', 'Rekening Sumber', 'Dari',
      'Kantong Tujuan', 'Rekening Tujuan', 'Ke Rekening', 'Ke',
      'Jumlah Uang', 'Jumlah Transfer', 'Jumlah Tip', 'Jumlah', 'Nominal',
      'Tanggal Transaksi', 'Waktu Transaksi', 'Tanggal', 'Waktu',
      'Status Transaksi', 'Nama Acquirer', 'Lokasi Merchant', 'ID Terminal', 'PAN Nasabah',
      'Merchant', 'Catatan', 'Pesan', 'Keterangan', 'Berita',
      'No\\.?\\s*Referensi', 'Nomor\\s*Referensi', 'ID\\s*Transaksi', 'Ref\\s*ID',
      'Rekening', 'Kantong'
    ];
    var jagoExactLabelRe = new RegExp('^\\s*(?:' + JAGO_LABELS.join('|') + ')\\s*[:]?\\s*$', 'i');

    function extractJagoAboveValue(labels) {
      var lines = String(body).split(/\r?\n/);
      for (var li = 0; li < labels.length; li++) {
        var labelRe = new RegExp('^\\s*' + labels[li] + '\\s*[:]?\\s*$', 'i');
        for (var i = 0; i < lines.length; i++) {
          if (labelRe.test(lines[i])) {
            var next = '';
            for (var j = i + 1; j < lines.length; j++) {
              var trimmed = String(lines[j] || '').trim();
              if (trimmed) {
                next = trimmed;
                break;
              }
            }
            if (!next || jagoExactLabelRe.test(next)) break;
            return next;
          }
        }
      }
      return null;
    }

    function extractJagoField(sameLineRe, aboveLabels) {
      var m = body.match(sameLineRe);
      if (m && m[1] && m[1].trim() && !jagoExactLabelRe.test(m[1].trim())) {
        return m[1].trim();
      }
      return aboveLabels ? extractJagoAboveValue(aboveLabels) : null;
    }

    // Nominal (same-line label first, then label-above-value layout, then sentence phrasing)
    var rawAmount = extractJagoField(
      /(?:Nominal|Jumlah\s*Uang|Jumlah\s*Transfer|Jumlah)[ \t]*[:][ \t]*([^\r\n]+)/i,
      ['Nominal', 'Jumlah Uang', 'Jumlah Transfer', 'Jumlah']
    );
    if (!rawAmount) {
      var amtSentence = body.match(/(?:sebesar|sejumlah)\s*(Rp\.?\s*[\d\.,]+|IDR\s*[\d\.,]+)/i);
      rawAmount = amtSentence ? amtSentence[1] : null;
    }
    var amount = rawAmount ? parseIndonesianAmount(rawAmount) : 0;

    // Counterparty / Kantong extraction (differentiate Dari vs Ke by direction)
    var dariVal = extractJagoField(
      /(?:Dari\s*Kantong|Rekening\s*Sumber|Dari)[ \t]*[:][ \t]*([^\r\n]+)/i,
      ['Dari Kantong', 'Rekening Sumber', 'Dari']
    );
    var keVal = extractJagoField(
      /(?:Kantong\s*Tujuan|Rekening\s*Tujuan|Ke\s*Rekening|Ke)[ \t]*[:][ \t]*([^\r\n]+)/i,
      ['Kantong Tujuan', 'Rekening Tujuan', 'Ke Rekening', 'Ke']
    );
    var genericPocket = extractJagoField(
      /(?:No\.?\s*Rekening|Rekening|Kantong)[ \t]*[:][ \t]*([^\r\n]+)/i,
      ['No\\.?\\s*Rekening', 'Rekening', 'Kantong']
    );

    // Account alias belongs to our own Jago pocket: destination on CREDIT, source on DEBIT
    var explicitCreditPocket = extractJagoField(
      /(?:Kantong\s*Tujuan|Rekening\s*Tujuan|Ke\s*Rekening)[ \t]*[:][ \t]*([^\r\n]+)/i,
      ['Kantong Tujuan', 'Rekening Tujuan', 'Ke Rekening']
    );
    var rawPocket = (txType === CONFIG.TRANSACTION_TYPE.CREDIT)
      ? (explicitCreditPocket || genericPocket || keVal || 'Kantong Utama')
      : (dariVal || genericPocket || explicitCreditPocket || 'Kantong Utama');
    var maskedPocket = maskAccountNumber('JAGO', rawPocket);

    // Date (same-line label first, then label-above-value layout)
    var rawDate = extractJagoField(
      /(?:Waktu\s*Transaksi|Tanggal\s*(?:&|dan)?\s*Waktu|Tanggal|Waktu)[ \t]*[:][ \t]*([^\r\n]+)/i,
      ['Tanggal Transaksi', 'Waktu Transaksi', 'Tanggal', 'Waktu']
    );
    var txDate = rawDate ? parseIndonesianDate(rawDate) : new Date().toISOString();

    // Notes / Description (same-line or label-above-value notes/merchant, then direction-aware counterparty)
    var noteOrMerchant = extractJagoField(
      /(?:Catatan|Pesan|Keterangan|Berita|Merchant)[ \t]*[:][ \t]*([^\r\n]+)/i,
      ['Catatan', 'Pesan', 'Keterangan', 'Berita', 'Merchant']
    );
    var counterpartyFallback = (txType === CONFIG.TRANSACTION_TYPE.CREDIT) ? dariVal : keVal;
    var description = maskSensitiveText(noteOrMerchant || counterpartyFallback || 'Transaksi Bank Jago', 200);

    // A DEBIT with QRIS merchant metadata (acquirer/terminal/merchant location)
    // or an explicit merchant label is a purchase, not a transfer out.
    var hasMerchantLabelAbove = !!extractJagoAboveValue(['Merchant', 'Lokasi Merchant', 'Nama Acquirer', 'ID Terminal']);
    var isMerchantPurchase = txType === CONFIG.TRANSACTION_TYPE.DEBIT &&
      (/(merchant\s*:|lokasi\s+merchant|nama\s+acquirer|id\s+terminal|qr\s?is)/i.test(body) || hasMerchantLabelAbove) &&
      !/donasi|donatur|infaq|infak|zakat|wakaf|sedekah|sumbangan|amal|beasiswa/i.test(description + ' ' + subject);
    var category = isMerchantPurchase
      ? CONFIG.TRANSACTION_CATEGORY.PURCHASE
      : classifyTransactionCategory(txType, description, subject);

    // Reference ID (same-line or label-above-value)
    var refId = extractJagoField(
      /(?:No\.?\s*Referensi|Nomor\s*Referensi|ID\s*Transaksi|Ref\s*ID)[ \t]*[:][ \t]*([^\r\n]+)/i,
      ['No\\.?\\s*Referensi', 'Nomor\\s*Referensi', 'ID\\s*Transaksi', 'Ref\\s*ID']
    );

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
    var bodyStr = String(body || '');
    var subjStr = String(subject || '');
    var fullText = bodyStr + ' ' + subjStr;

    // Context-bound BRI credit signals (never match bare substrings like 'termasuk' or footer 'menerima email ini')
    var briExplicitCreditRe = /(\buang\s+masuk\b|\bdana\s+masuk\b|\btransfer\s+masuk\b|\bpembayaran\s+(?:diterima|masuk)\b|\bbayar\s+masuk\b|\bdana\s+diterima\b|\buang\s+diterima\b|\bmenerima\s+(?:uang|dana|transfer|pembayaran)\b|\b(?:transaksi|mutasi)\s+masuk\b|\bkredit\b|\bcredit\b|\binflow\b)/i;
    var briTypeLine = bodyStr.match(/(?:^|[\r\n])\s*(?:Tipe\s*Transaksi|Jenis\s*Transaksi|Jenis\s*Mutasi|Tipe|Mutasi)\s*[:]?\s*([^\r\n]+)/i);
    var briTypeLineCredit = briTypeLine ? /(\bmasuk\b|\bkredit\b|\bcredit\b|\bcr\b|\binflow\b|\bditerima\b)/i.test(briTypeLine[1]) : false;
    var briTypeLineDebit = briTypeLine ? /(\bkeluar\b|\bdebit\b|\bdebet\b|\bdb\b|\boutflow\b)/i.test(briTypeLine[1]) : false;

    var txType = detectTransactionType(body, subject);
    var hasExplicitCreditSignal = (txType === CONFIG.TRANSACTION_TYPE.CREDIT) ||
      briExplicitCreditRe.test(fullText) ||
      (briTypeLineCredit && !briTypeLineDebit);

    // BRI-local outgoing QRIS purchase detection (strictly purchase-worded QRIS, not generic 'QRIS' alone)
    var isQrisPurchase = /(\bqris\s+bayar\b|\bpembelian\s+qris\b|\bpembayaran\s+qris\b|\bbayar\s+qris\b)/i.test(fullText) ||
      /\bpembelian\s+qris\s+berhasil\b/i.test(subjStr);

    if (hasExplicitCreditSignal) {
      // Explicit credit signals take precedence over purchase wording (e.g. QRIS Masuk / Pembayaran QRIS diterima)
      if (!txType && !briTypeLineDebit) {
        txType = CONFIG.TRANSACTION_TYPE.CREDIT;
      }
      isQrisPurchase = false;
    } else if (isQrisPurchase) {
      // Confirmed outgoing QRIS purchase is strictly DEBIT even when no explicit DEBIT token exists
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

    // Amount extraction:
    // Priority 1: "Nominal : Rp X" (standard BRI mutation & QRIS table row) or Nominal on its own line
    var amountMatch = body.match(/(?:^|[\r\n])\s*Nominal\s*[:]?\s*(?:Rp\.?|IDR)?\s*([0-9][^\r\n]*)/i) ||
                      body.match(/\bNominal\s*[:]?\s*(?:Rp\.?|IDR)?\s*([0-9][^\r\n]*)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    // Fallback if Nominal label is above value
    if (amount <= 0) {
      var nominalAbove = extractLabelAboveValueField(body, 'Nominal', ['Tip', 'Total Transaksi', 'Keterangan', 'Jenis Transaksi']);
      if (nominalAbove) {
        amount = parseIndonesianAmount(nominalAbove);
      }
    }

    // Priority 2: "Jumlah : Rp X" (legacy/general transfer notifications)
    if (amount <= 0) {
      var jumlahMatch = body.match(/(?:^|[\r\n])\s*Jumlah\s*[:]?\s*(?:Rp\.?|IDR)?\s*([0-9][^\r\n]*)/i) ||
                        body.match(/\bJumlah\s*[:]?\s*(?:Rp\.?|IDR)?\s*([0-9][^\r\n]*)/i);
      amount = jumlahMatch ? parseIndonesianAmount(jumlahMatch[1]) : 0;
      if (amount <= 0) {
        var jumlahAbove = extractLabelAboveValueField(body, 'Jumlah', ['Terima kasih', 'Keterangan', 'Detail Transaksi']);
        if (jumlahAbove) {
          amount = parseIndonesianAmount(jumlahAbove);
        }
      }
    }

    // Priority 3: "Total Transaksi : Rp X" ONLY if Nominal is missing/zero (QRIS receipt fallback).
    // Invariant: NEVER sum Nominal and Total Transaksi (produces single amount e.g. Rp 9.500, not Rp 19.000).
    if (amount <= 0 && isQrisPurchase) {
      var totalMatch = body.match(/(?:^|[\r\n])\s*Total\s*Transaksi\s*[:]?\s*(?:Rp\.?|IDR)?\s*([0-9][^\r\n]*)/i) ||
                       body.match(/\bTotal\s*Transaksi\s*[:]?\s*(?:Rp\.?|IDR)?\s*([0-9][^\r\n]*)/i);
      if (totalMatch) {
        amount = parseIndonesianAmount(totalMatch[1]);
      }
      if (amount <= 0) {
        var totalAbove = extractLabelAboveValueField(body, 'Total Transaksi', ['Terima kasih', 'Keterangan', 'Detail Transaksi', 'Jenis Transaksi']);
        if (totalAbove) {
          amount = parseIndonesianAmount(totalAbove);
        }
      }
    }

    // Account (supports Rekening Sumber Dana, Sumber Dana, No. Rekening, Nomor Rekening; optional ':' for HTML tables)
    var accMatch = body.match(/(?:Rekening\s*Sumber\s*Dana|Sumber\s*Dana|No\.?\s*Rekening|Nomor\s*Rekening)[ \t]*[:]?[ \t]*([0-9][^\r\n]*)/i) ||
                   body.match(/(?:Rekening\s*Sumber\s*Dana|Sumber\s*Dana|No\.?\s*Rekening|Nomor\s*Rekening)\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';
    if (!rawAcc) {
      var accAbove = extractLabelAboveValueField(body, 'Rekening Sumber Dana', ['Jenis Transaksi', 'Nama', 'Nominal', 'Tanggal']) ||
                     extractLabelAboveValueField(body, 'Sumber Dana', ['Jenis Transaksi', 'Nama', 'Nominal', 'Tanggal']) ||
                     extractLabelAboveValueField(body, 'No\\.?\\s*Rekening', ['Jenis Transaksi', 'Nama', 'Nominal', 'Tanggal']) ||
                     extractLabelAboveValueField(body, 'Nomor\\s*Rekening', ['Jenis Transaksi', 'Nama', 'Nominal', 'Tanggal']);
      if (accAbove) rawAcc = accAbove.trim();
    }

    // Date
    var dateMatch = body.match(/(?:Waktu\s*Transaksi|Tanggal\s*(?:&|dan)?\s*Waktu|Tanggal|Waktu)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    // Merchant and Description extraction
    var merchantMatch = body.match(/(?:Nama\s*Merchant|Merchant)\s*[:]\s*([^\r\n]+)/i);
    var rawMerchant = merchantMatch ? merchantMatch[1].trim() : '';
    if (!rawMerchant) {
      var merchantAbove = extractLabelAboveValueField(body, 'Nama Merchant', ['NMID', 'PAN', 'Nomor Referensi', 'Nominal']);
      if (merchantAbove) rawMerchant = merchantAbove.trim();
    }

    var descMatch = body.match(/(?:Keterangan\s*\/\s*Berita|Keterangan|Berita)\s*[:]\s*([^\r\n]+)/i);
    var rawDesc = descMatch ? descMatch[1].trim() : '';

    var description;
    if (rawDesc) {
      description = maskSensitiveText(rawDesc, 200);
    } else if (rawMerchant) {
      description = maskSensitiveText(isQrisPurchase ? ('QRIS Bayar ' + rawMerchant) : rawMerchant, 200);
    } else if (isQrisPurchase) {
      description = 'QRIS Bayar';
    } else {
      description = 'Transaksi BRI';
    }

    // Milestone 3.5.4-C & Sprint 2.1.3.11 / 2.1.3.20: DEBIT with explicit QRIS / purchase context
    // is a PURCHASE, not TRANSFER_OUT and never DONATION.
    var isPurchasePayment = txType === CONFIG.TRANSACTION_TYPE.DEBIT &&
      (isQrisPurchase || /(qr\s?is|merchant\s*:|\bbayar\b|\bpembayaran\b|\bpembelian\b)/i.test(description + ' ' + subjStr)) &&
      !/donasi|donatur|infaq|infak|zakat|wakaf|sedekah|sumbangan|amal|beasiswa/i.test(description + ' ' + subjStr);
    var category = isPurchasePayment
      ? CONFIG.TRANSACTION_CATEGORY.PURCHASE
      : classifyTransactionCategory(txType, description, subjStr);

    // Guard: QRIS purchase must NEVER be categorized as DONATION
    if (isQrisPurchase && category === CONFIG.TRANSACTION_CATEGORY.DONATION) {
      category = CONFIG.TRANSACTION_CATEGORY.PURCHASE;
    }

    var maskedAcc = maskAccountNumber('BRI', rawAcc);

    // Ref number
    var refMatch = body.match(/(?:No\.?\s*Ref(?:erensi)?|Nomor\s*Referensi|ID\s*Transaksi)\s*[:]\s*([^\r\n]+)/i);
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
