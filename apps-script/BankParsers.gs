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
      var clean = String(dateStr).replace(/\s*WIB/i, '').trim();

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

    // Check 3: Credit vs Debit
    var isCredit = /(uang\s*masuk|kamu\s*menerima\s*uang|transfer\s*masuk|dana\s*masuk|\bcredit\b|\bcr\b)/i.test(body) ||
                   /(uang\s*masuk|kamu\s*menerima\s*uang)/i.test(subject);
    var isDebit = /(uang\s*keluar|kamu\s*mengirim\s*uang|transfer\s*keluar|\bdebit\b|\bdb\b)/i.test(body) ||
                  /(uang\s*keluar|transfer\s*berhasil)/i.test(subject);

    var typeMatch = body.match(/(?:Tipe\s*Transaksi|Jenis\s*Mutasi|Tipe)\s*[:]\s*([^\r\n]+)/i);
    if (typeMatch) {
      if (/masuk|credit|cr/i.test(typeMatch[1])) { isCredit = true; isDebit = false; }
      else if (/keluar|debit|db/i.test(typeMatch[1])) { isDebit = true; isCredit = false; }
    }

    var txType = isDebit ? CONFIG.TRANSACTION_TYPE.DEBIT : CONFIG.TRANSACTION_TYPE.CREDIT;

    // Nominal
    var amtMatch = body.match(/(?:Nominal|Jumlah\s*Uang|Jumlah\s*Transfer|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    if (!amtMatch) {
      amtMatch = body.match(/(?:sebesar|sejumlah)\s*(Rp\.?\s*[\d\.,]+|IDR\s*[\d\.,]+)/i);
    }
    var amount = amtMatch ? parseIndonesianAmount(amtMatch[1]) : 0;

    // Pocket / Account alias
    var pocketMatch = body.match(/(?:Kantong\s*Tujuan|Dari\s*Kantong|Rekening\s*Tujuan|Ke\s*Rekening|No\.?\s*Rekening|Rekening|Kantong)\s*[:]\s*([^\r\n]+)/i);
    var rawPocket = pocketMatch ? pocketMatch[1].trim() : 'Kantong Utama';
    var maskedPocket = maskAccountNumber('JAGO', rawPocket);

    // Date
    var dateMatch = body.match(/(?:Waktu\s*Transaksi|Tanggal\s*(?:&|dan)?\s*Waktu|Tanggal|Waktu)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    // Notes / Description
    var descMatch = body.match(/(?:Catatan|Pesan|Keterangan|Berita)\s*[:]\s*([^\r\n]+)/i);
    var description = descMatch ? descMatch[1].trim() : 'Donasi Bank Jago Beasiswa IKA UPI';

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

    var timestampCompact = txDate.replace(/[^0-9]/g, '').substring(0, 14);
    var txId = refId || ('JAGO-' + timestampCompact + '-' + Math.floor(100 + Math.random() * 900));

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'Bank Jago',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      amount: amount,
      description: description,
      account_alias: maskedPocket,
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED,
      raw_account: rawPocket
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

    // Check 3: Credit vs Debit
    var isCredit = /(masuk|credit|cr|transfer\s*masuk)/i.test(body);
    var isDebit = /(keluar|debit|debet|db|transfer\s*keluar)/i.test(body);

    var typeMatch = body.match(/(?:Tipe|Jenis\s*Transaksi|Jenis\s*Mutasi)\s*[:]\s*([^\r\n]+)/i);
    if (typeMatch) {
      if (/masuk|credit|cr/i.test(typeMatch[1])) { isCredit = true; isDebit = false; }
      else if (/keluar|debit|debet|db/i.test(typeMatch[1])) { isDebit = true; isCredit = false; }
    }

    var txType = isDebit ? CONFIG.TRANSACTION_TYPE.DEBIT : CONFIG.TRANSACTION_TYPE.CREDIT;

    // Amount
    var amountMatch = body.match(/(?:Nominal|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    // Account
    var accMatch = body.match(/No\.?\s*Rekening\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';

    // Date
    var dateMatch = body.match(/(?:Waktu|Tanggal\s*(?:&|dan)?\s*Waktu|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    // Description
    var descMatch = body.match(/Keterangan\s*[:]\s*([^\r\n]+)/i);
    var description = descMatch ? descMatch[1].trim() : 'Donasi Rekening BRI';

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

    var timestampCompact = txDate.replace(/[^0-9]/g, '').substring(0, 14);
    var txId = refId || ('BRI-' + timestampCompact + '-' + Math.floor(100 + Math.random() * 900));

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'BRI',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      amount: amount,
      description: description,
      account_alias: maskAccountNumber('BRI', rawAcc),
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED,
      raw_account: rawAcc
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

    var isCredit = /CR|Dana Masuk|Masuk|Kredit/i.test(body);
    var isDebit = /DB|Dana Keluar|Debet|Keluar/i.test(body);

    var typeMatch = body.match(/Jenis\s*Transaksi\s*[:]\s*([^\r\n]+)/i);
    if (typeMatch) {
      if (/CR|Masuk|Kredit/i.test(typeMatch[1])) { isCredit = true; isDebit = false; }
      else if (/DB|Keluar|Debet/i.test(typeMatch[1])) { isDebit = true; isCredit = false; }
    }

    var txType = isDebit ? CONFIG.TRANSACTION_TYPE.DEBIT : CONFIG.TRANSACTION_TYPE.CREDIT;

    var amountMatch = body.match(/(?:Nominal|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    var accMatch = body.match(/(?:Nomor\s*Rekening|No\.?\s*Rekening)\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';

    var dateMatch = body.match(/(?:Tanggal\s*(?:&|dan)?\s*Waktu|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    var descMatch = body.match(/(?:Keterangan\s*\/\s*Berita|Berita|Keterangan)\s*[:]\s*([^\r\n]+)/i);
    var description = descMatch ? descMatch[1].trim() : 'Donasi Rekening BCA';

    if (amount <= 0) {
      return {
        classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        bank: 'BCA',
        status: CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW,
        reason: 'Tidak berhasil mengekstrak nominal positif dari email BCA'
      };
    }

    var timestampCompact = txDate.replace(/[^0-9]/g, '').substring(0, 14);
    var txId = 'BCA-' + timestampCompact + '-' + Math.floor(100 + Math.random() * 900);

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'BCA',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      amount: amount,
      description: description,
      account_alias: maskAccountNumber('BCA', rawAcc),
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED,
      raw_account: rawAcc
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

    var isCredit = /Kredit|CR|Dana Masuk|Transfer Masuk/i.test(body);
    var isDebit = /Debit|Debet|DB|Dana Keluar|Transfer Keluar/i.test(body);

    var typeMatch = body.match(/Tipe\s*Transaksi\s*[:]\s*([^\r\n]+)/i);
    if (typeMatch) {
      if (/Kredit|CR/i.test(typeMatch[1])) { isCredit = true; isDebit = false; }
      else if (/Debit|DB/i.test(typeMatch[1])) { isDebit = true; isCredit = false; }
    }

    var txType = isDebit ? CONFIG.TRANSACTION_TYPE.DEBIT : CONFIG.TRANSACTION_TYPE.CREDIT;

    var amountMatch = body.match(/(?:Nominal|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    var accMatch = body.match(/(?:Nomor\s*Rekening|Rekening\s*Tujuan\/Asal)\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';

    var dateMatch = body.match(/(?:Waktu\s*Transaksi|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    var descMatch = body.match(/(?:Uraian\s*\/\s*Catatan|Uraian|Keterangan|Catatan)\s*[:]\s*([^\r\n]+)/i);
    var description = descMatch ? descMatch[1].trim() : 'Donasi Rekening Mandiri';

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

    var timestampCompact = txDate.replace(/[^0-9]/g, '').substring(0, 14);
    var txId = refId || ('MDR-' + timestampCompact + '-' + Math.floor(100 + Math.random() * 900));

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'Mandiri',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      amount: amount,
      description: description,
      account_alias: maskAccountNumber('MDR', rawAcc),
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED,
      raw_account: rawAcc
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

    var isCredit = /Transfer Masuk|Kredit|CR/i.test(body);
    var isDebit = /Transfer Keluar|Debet|DB/i.test(body);

    var typeMatch = body.match(/(?:Jenis\s*Mutasi|Tipe)\s*[:]\s*([^\r\n]+)/i);
    if (typeMatch) {
      if (/Masuk|CR|Kredit/i.test(typeMatch[1])) { isCredit = true; isDebit = false; }
      else if (/Keluar|DB|Debet/i.test(typeMatch[1])) { isDebit = true; isCredit = false; }
    }

    var txType = isDebit ? CONFIG.TRANSACTION_TYPE.DEBIT : CONFIG.TRANSACTION_TYPE.CREDIT;

    var amountMatch = body.match(/(?:Jumlah|Nominal)\s*[:]\s*([^\r\n]+)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    var accMatch = body.match(/No\.?\s*Rekening\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';

    var dateMatch = body.match(/(?:Tgl\/Jam|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    var descMatch = body.match(/(?:Berita\s*Transaksi|Berita|Keterangan)\s*[:]\s*([^\r\n]+)/i);
    var description = descMatch ? descMatch[1].trim() : 'Donasi Rekening BNI';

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

    var timestampCompact = txDate.replace(/[^0-9]/g, '').substring(0, 14);
    var txId = refId || ('BNI-' + timestampCompact + '-' + Math.floor(100 + Math.random() * 900));

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'BNI',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      amount: amount,
      description: description,
      account_alias: maskAccountNumber('BNI', rawAcc),
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED,
      raw_account: rawAcc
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

    var isCredit = /Dana Masuk|Inflow|CR|Kredit/i.test(body);
    var isDebit = /Dana Keluar|Outflow|DB|Debet/i.test(body);

    var typeMatch = body.match(/(?:Mutasi|Transaksi)\s*[:]\s*([^\r\n]+)/i);
    if (typeMatch) {
      if (/Masuk|Inflow|CR/i.test(typeMatch[1])) { isCredit = true; isDebit = false; }
      else if (/Keluar|Outflow|DB/i.test(typeMatch[1])) { isDebit = true; isCredit = false; }
    }

    var txType = isDebit ? CONFIG.TRANSACTION_TYPE.DEBIT : CONFIG.TRANSACTION_TYPE.CREDIT;

    var amountMatch = body.match(/(?:Nominal|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    var amount = amountMatch ? parseIndonesianAmount(amountMatch[1]) : 0;

    var accMatch = body.match(/No\.?\s*Rekening\s*[:]\s*([^\r\n]+)/i);
    var rawAcc = accMatch ? accMatch[1].trim() : '';

    var dateMatch = body.match(/(?:Waktu|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    var txDate = dateMatch ? parseIndonesianDate(dateMatch[1]) : new Date().toISOString();

    var descMatch = body.match(/(?:Berita|Keterangan)\s*[:]\s*([^\r\n]+)/i);
    var description = descMatch ? descMatch[1].trim() : 'Donasi Rekening BSI';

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

    var timestampCompact = txDate.replace(/[^0-9]/g, '').substring(0, 14);
    var txId = refId || ('BSI-' + timestampCompact + '-' + Math.floor(100 + Math.random() * 900));

    return {
      classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_SUCCESS,
      bank: 'BSI',
      transaction_id: txId,
      transaction_date: txDate,
      transaction_type: txType,
      amount: amount,
      description: description,
      account_alias: maskAccountNumber('BSI', rawAcc),
      status: CONFIG.VERIFICATION_STATUS.UNVERIFIED,
      raw_account: rawAcc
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

    // 1. Bank Jago detection (sender hint OR body/subject indicators)
    if (s.indexOf('jago') !== -1 || sub.indexOf('jago') !== -1 || b.indexOf('bank jago') !== -1 || b.indexOf('kantong') !== -1) {
      return parseJagoEmail(body, subject, sender);
    }

    // 2. BRI detection
    if (s.indexOf('bri') !== -1 || sub.indexOf('bri') !== -1 || b.indexOf('bank rakyat indonesia') !== -1 || sub.indexOf('brimo') !== -1) {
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
