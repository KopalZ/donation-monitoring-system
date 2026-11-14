/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * Config.gs - Master Configuration, Environments & Bank Metadata
 * ============================================================================
 */

var CONFIG = {
  APP_NAME: 'Donation Monitoring System - IKA UPI',
  VERSION: '1.2.0',
  ORGANIZATION: 'Pengelola Beasiswa Ikatan Alumni UPI',

  // Isolated Environments (TEST vs PRODUCTION)
  // Server-controlled: PRODUCTION cannot be selected arbitrarily by frontend request.
  // Default is TEST mode with its separate test spreadsheet.
  ENVIRONMENTS: {
    PRODUCTION: 'PRODUCTION',
    TEST: 'TEST'
  },
  DEFAULT_ENV: 'TEST',
  
  // Sheet Tab Names (9 Tabs: 4 Existing + 5 Phase 2)
  SHEETS: {
    TRANSACTIONS: 'Transactions',
    BANK_CONFIG: 'Bank Configuration',
    DAILY_SUMMARY: 'Daily Summary',
    PROCESSING_LOGS: 'Processing Logs',
    SCHOLARSHIP_PROGRAMS: 'ScholarshipPrograms',
    DONORS: 'Donors',
    DONATIONS: 'Donations',
    PAYMENTS: 'Payments',
    AUDIT_LOGS: 'AuditLogs'
  },

  // Parser Readiness Metadata (Level Kapabilitas Bank):
  // - VERIFIED: Telah diuji dengan contoh email transaksi asli yang telah disamarkan dan dicocokkan dengan mutasi bank.
  // - EXPERIMENTAL: Parser sudah dibuat tetapi belum diuji dengan email transaksi asli (real_fixture_count == 0).
  // - NEEDS_REVIEW: Format email belum stabil atau hasil parsing belum meyakinkan.
  PARSER_READINESS: {
    VERIFIED: 'VERIFIED',
    EXPERIMENTAL: 'EXPERIMENTAL',
    NEEDS_REVIEW: 'NEEDS_REVIEW'
  },

  // Message Classification (Hasil Analisis Struktural dan Konteks Email)
  EMAIL_CLASSIFICATION: {
    TRANSACTION_SUCCESS: 'TRANSACTION_SUCCESS', // Mutasi finansial berhasil (CREDIT / DEBIT)
    TRANSACTION_FAILED: 'TRANSACTION_FAILED',   // Mutasi finansial gagal / dibatalkan / saldo tidak cukup
    NON_TRANSACTION: 'NON_TRANSACTION',         // Notifikasi non-transaksi (OTP, login alert, promo, newsletter)
    UNRECOGNIZED_FORMAT: 'UNRECOGNIZED_FORMAT'  // Format email tidak cocok struktur resmi -> NEEDS_REVIEW
  },

  // Action Decisions recorded in Processing Logs
  LOG_ACTION: {
    RECORDED: 'RECORDED',           // Transaksi sah disimpan ke database
    FLAGGED_REVIEW: 'FLAGGED_REVIEW', // Masuk antrean peninjauan manual
    IGNORED: 'IGNORED',             // Diabaikan (non-transaksi / promo / login alert)
    REJECTED: 'REJECTED',           // Ditolak (transaksi gagal / tidak valid)
    DUPLICATE_SKIPPED: 'DUPLICATE_SKIPPED' // Ditolak karena duplikasi
  },

  // Supported Banks (6 Banks: BRI, Bank Jago, BCA, Mandiri, BNI, BSI)
  // Catatan: Alamat pengirim tidak boleh dijadikan satu-satunya acuan keaslian (rentan spoofing).
  BANKS: {
    BRI: {
      name: 'BRI',
      code: 'BRI',
      color: '#0A3977',
      senderEmailHints: ['notifikasi@bri.co.id', 'brimo@bri.co.id'],
      parserVersion: '1.2.0',
      parserReadiness: 'EXPERIMENTAL', // Menunggu pengujian email transaksi asli
      realFixtureCount: 0,
      lastVerifiedAt: null,
      hasRealAccount: true             // Tersedia untuk pengujian email asli oleh pengelola
    },
    JAGO: {
      name: 'Bank Jago',
      code: 'JAGO',
      color: '#8A3FFC',
      senderEmailHints: ['tanya@jago.com', 'noreply@jago.com'],
      parserVersion: '1.0.0',
      parserReadiness: 'EXPERIMENTAL', // Parser baru, menunggu pengujian email transaksi asli
      realFixtureCount: 0,
      lastVerifiedAt: null,
      hasRealAccount: true             // Tersedia untuk pengujian email asli oleh pengelola
    },
    BCA: {
      name: 'BCA',
      code: 'BCA',
      color: '#00529C',
      senderEmailHints: ['e-rate@bca.co.id', 'informasi@klikbca.com', 'halobca@bca.co.id'],
      parserVersion: '1.0.0',
      parserReadiness: 'EXPERIMENTAL',
      realFixtureCount: 0,
      lastVerifiedAt: null,
      hasRealAccount: false
    },
    MANDIRI: {
      name: 'Mandiri',
      code: 'MANDIRI',
      color: '#002D62',
      senderEmailHints: ['noreply@bankmandiri.co.id', 'livin@bankmandiri.co.id'],
      parserVersion: '1.0.0',
      parserReadiness: 'EXPERIMENTAL',
      realFixtureCount: 0,
      lastVerifiedAt: null,
      hasRealAccount: false
    },
    BNI: {
      name: 'BNI',
      code: 'BNI',
      color: '#E05A10',
      senderEmailHints: ['bnicall@bni.co.id', 'notifikasi@bni.co.id'],
      parserVersion: '1.0.0',
      parserReadiness: 'EXPERIMENTAL',
      realFixtureCount: 0,
      lastVerifiedAt: null,
      hasRealAccount: false
    },
    BSI: {
      name: 'BSI',
      code: 'BSI',
      color: '#00A39D',
      senderEmailHints: ['contactus@bankbsi.co.id', 'notifikasi@bsi.co.id'],
      parserVersion: '1.0.0',
      parserReadiness: 'EXPERIMENTAL',
      realFixtureCount: 0,
      lastVerifiedAt: null,
      hasRealAccount: false
    }
  },

  // Transaction Statuses (Reconciliation Lifecycle)
  VERIFICATION_STATUS: {
    UNVERIFIED: 'UNVERIFIED',     // Status awal notifikasi otomatis
    VERIFIED: 'VERIFIED',         // Rekonsiliasi sah oleh Bendahara dengan rekening koran
    NEEDS_REVIEW: 'NEEDS_REVIEW', // Perlu investigasi manual
    REJECTED: 'REJECTED'          // Ditolak / Dibatalkan
  },

  PROCESSING_STATUS: {
    PROCESSED: 'PROCESSED',
    DUPLICATE: 'DUPLICATE',
    FAILED: 'FAILED',
    NEEDS_REVIEW: 'NEEDS_REVIEW',
    IGNORED: 'IGNORED'
  },

  TRANSACTION_TYPE: {
    CREDIT: 'CREDIT', // Inflow / Dana Masuk
    DEBIT: 'DEBIT'    // Outflow / Dana Keluar (Disbursement)
  },

  TRANSACTION_SOURCE: {
    GMAIL_AUTO: 'GMAIL_AUTO',
    WEBHOOK_SIMULATION: 'WEBHOOK_SIMULATION',
    BANK_API: 'BANK_API',
    MANUAL_INPUT: 'MANUAL_INPUT'
  },

  // Donation Status Lifecycle (Phase 2)
  DONATION_STATUS: {
    PENDING: 'PENDING',
    PAID: 'PAID',
    PARTIAL: 'PARTIAL',
    EXPIRED: 'EXPIRED',
    CANCELLED: 'CANCELLED',
    REFUNDED: 'REFUNDED',
    IN_DOUBT: 'IN_DOUBT'
  },

  // Payment Status Lifecycle (Phase 2)
  PAYMENT_STATUS: {
    INITIATED: 'INITIATED',
    PENDING: 'PENDING',
    SUCCESS: 'SUCCESS',
    FAILED: 'FAILED',
    EXPIRED: 'EXPIRED',
    REFUNDED: 'REFUNDED'
  },

  // Payment Method Types
  PAYMENT_METHOD: {
    MANUAL_BANK_TRANSFER: 'MANUAL_BANK_TRANSFER',
    PAYMENT_GATEWAY: 'PAYMENT_GATEWAY'
  },

  // Reconciliation Decision Tiers
  RECONCILIATION_DECISION: {
    NONE: 'NONE',
    AUTO_MATCHED: 'AUTO_MATCHED',
    AMBIGUOUS: 'AMBIGUOUS',
    MANUAL_RESOLVED: 'MANUAL_RESOLVED'
  },

  // Message Doa Moderation & Privacy Control (Ketentuan 4)
  MESSAGE_MODERATION_STATUS: {
    APPROVED: 'APPROVED',
    PENDING_REVIEW: 'PENDING_REVIEW',
    REJECTED: 'REJECTED'
  },

  // Audit Log Action Enums (Phase 2)
  AUDIT_ACTIONS: {
    CREATE_DONATION: 'CREATE_DONATION',
    UPDATE_PAYMENT_STATUS: 'UPDATE_PAYMENT_STATUS',
    VERIFY_TRANSACTION: 'VERIFY_TRANSACTION',
    CANCEL_DONATION: 'CANCEL_DONATION',
    CREATE_PROGRAM: 'CREATE_PROGRAM',
    UPDATE_PROGRAM: 'UPDATE_PROGRAM',
    REFUND_PAYMENT: 'REFUND_PAYMENT'
  },

  // Unique Code Rules & Retention Safety (Ketentuan 1)
  UNIQUE_CODE: {
    MIN: 1,
    MAX: 999,
    RETENTION_DAYS: 30, // Dilarang dipakai ulang minimal 30 hari walaupun PAID
    EXPIRY_HOURS: 24,   // Batas waktu pembayaran aktif
    GRACE_HOURS: 24     // Masa tenggang kliring bank & mutasi terlambat (Total 48 jam)
  },

  // Gmail Label Names for Persistent Tracking
  GMAIL_LABELS: {
    PROCESSED: 'Donasi-IKA-UPI/Processed',
    REVIEW: 'Donasi-IKA-UPI/Needs-Review',
    DUPLICATE: 'Donasi-IKA-UPI/Duplicate',
    NON_TRANSACTION: 'Donasi-IKA-UPI/Non-Transaction',
    FAILED: 'Donasi-IKA-UPI/Failed-Transactions'
  },

  // Search Query for Bank Emails (includes Jago & BRI)
  GMAIL_QUERY: 'is:unread (from:jago.com OR from:bri.co.id OR from:bca.co.id OR from:klikbca.com OR from:bankmandiri.co.id OR from:bni.co.id OR from:bankbsi.co.id OR from:bsi.co.id OR subject:"Transaksi" OR subject:"Notifikasi Transaksi" OR subject:"Pemberitahuan Transaksi" OR subject:"uang masuk" OR subject:"transfer")',

  // Property keys stored in PropertiesService.getScriptProperties()
  PROP_KEYS: {
    APP_ENV: 'APP_ENV',                       // 'PRODUCTION' or 'TEST'
    SPREADSHEET_ID_PROD: 'SPREADSHEET_ID_PROD', // ID Spreadsheet Donasi Resmi Organisasi
    SPREADSHEET_ID_TEST: 'SPREADSHEET_ID_TEST', // ID Spreadsheet Sandbox Uji Rekening Pribadi
    SPREADSHEET_ID: 'SPREADSHEET_ID',           // Fallback ID
    MANAGEMENT_EMAILS: 'MANAGEMENT_EMAILS',
    WEBHOOK_SECRET_KEY: 'WEBHOOK_SECRET_KEY',
    TIMEZONE: 'TIMEZONE'
  },

  // Default values if ScriptProperties are not yet set
  DEFAULTS: {
    TIMEZONE: 'Asia/Jakarta',
    // Tidak ada default email. MANAGEMENT_EMAILS wajib diatur di Script Properties (fail-safe).
    MANAGEMENT_EMAILS: '',
    // Tidak ada default secret. WEBHOOK_SECRET_KEY wajib diisi di Script Properties.
    WEBHOOK_SECRET_KEY: ''
  }
};

/**
 * Helper to fetch config value from ScriptProperties or fallback
 */
function getConfigProperty(key) {
  try {
    var props = PropertiesService.getScriptProperties();
    var val = props.getProperty(key);
    if (val !== null && val !== undefined && val.trim() !== '') {
      return val.trim();
    }
  } catch (err) {
    Logger.log('Warning: Could not read ScriptProperties: ' + err.message);
  }
  return CONFIG.DEFAULTS[key] || '';
}

/**
 * Helper to get the target Spreadsheet object based on Environment (TEST vs PRODUCTION)
 * Server-controlled: Enforces server-side configuration (defaults to TEST).
 * Prevents arbitrary override to PRODUCTION from client request parameters.
 */
function getTargetSpreadsheet(requestedEnv) {
  var serverConfiguredEnv = (getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV).toUpperCase();
  // Only allow PRODUCTION if server explicitly set APP_ENV = PRODUCTION
  var activeEnv = (serverConfiguredEnv === CONFIG.ENVIRONMENTS.PRODUCTION && requestedEnv === CONFIG.ENVIRONMENTS.PRODUCTION) 
    ? CONFIG.ENVIRONMENTS.PRODUCTION 
    : CONFIG.ENVIRONMENTS.TEST;
  
  var explicitId = '';
  if (activeEnv === CONFIG.ENVIRONMENTS.TEST) {
    explicitId = getConfigProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID_TEST);
    // TEST tidak boleh fallback ke spreadsheet produksi/generik.
    if (!explicitId) {
      throw new Error('SPREADSHEET_ID_TEST belum dikonfigurasi. TEST tidak diizinkan memakai spreadsheet PRODUCTION.');
    }
  } else {
    explicitId = getConfigProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID_PROD) || getConfigProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID);
  }

  if (explicitId) {
    try {
      return SpreadsheetApp.openById(explicitId);
    } catch (e) {
      Logger.log('Error opening spreadsheet by ID (' + explicitId + '): ' + e.message);
      // Jangan fallback ke spreadsheet aktif/Produksi, terutama pada TEST.
      throw new Error('Gagal membuka spreadsheet ' + activeEnv + '. Periksa ID dan izin akses.');
    }
  }

  // Hanya PRODUCTION yang boleh memakai spreadsheet aktif sebagai upaya terakhir.
  if (activeEnv === CONFIG.ENVIRONMENTS.PRODUCTION) {
    try {
      return SpreadsheetApp.getActiveSpreadsheet();
    } catch (e) {
      throw new Error('Spreadsheet ID untuk lingkungan PRODUCTION belum dikonfigurasi di Script Properties.');
    }
  }

  throw new Error('SPREADSHEET_ID_TEST belum dikonfigurasi. TEST tidak diizinkan memakai spreadsheet PRODUCTION.');
}
