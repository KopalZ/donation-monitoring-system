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

  // Isolated Environments (TEST vs STAGING vs PRODUCTION)
  // Server-controlled: PRODUCTION cannot be selected arbitrarily by client request.
  // Default is TEST mode with its separate test spreadsheet.
  ENVIRONMENTS: {
    PRODUCTION: 'PRODUCTION',
    STAGING: 'STAGING',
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
    AUDIT_LOGS: 'AuditLogs',
    USERS: 'Users',
    USER_ROLES: 'UserRoles'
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
    DUPLICATE_SKIPPED: 'DUPLICATE_SKIPPED', // Ditolak karena duplikasi
    ERROR_RETRYABLE: 'ERROR_RETRYABLE', // Kesalahan sementara pemrosesan pesan (dapat dicoba ulang)
    STORAGE_FAILURE: 'STORAGE_FAILURE'  // Kegagalan penulisan persisten (database/log storage error)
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

  // Experimental bank email categories (Milestone 3.5.4).
  // CREDIT is NOT automatically a donation: DONATION requires explicit evidence
  // (description/subject contains donation-related keywords).
  TRANSACTION_CATEGORY: {
    PURCHASE: 'PURCHASE',
    TRANSFER_OUT: 'TRANSFER_OUT',
    TRANSFER_IN: 'TRANSFER_IN',
    DONATION: 'DONATION',
    UNCATEGORIZED: 'UNCATEGORIZED'
  },

  TRANSACTION_SOURCE: {
    GMAIL_AUTO: 'GMAIL_AUTO',
    WEBHOOK_SIMULATION: 'WEBHOOK_SIMULATION',
    BANK_API: 'BANK_API',
    MANUAL_INPUT: 'MANUAL_INPUT',
    MIDTRANS_WEBHOOK: 'MIDTRANS_WEBHOOK'  // Payment gateway notification (Milestone 3.5.5-B)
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

  // Supported Payment Gateway Channels
  PAYMENT_GATEWAY_CHANNELS: {
    MIDTRANS: 'MIDTRANS'
  },

  // Reconciliation Decision Tiers
  RECONCILIATION_DECISION: {
    NONE: 'NONE',
    AUTO_MATCHED: 'AUTO_MATCHED',
    AMBIGUOUS: 'AMBIGUOUS',
    MANUAL_RESOLVED: 'MANUAL_RESOLVED'
  },

  // Reconciliation Evaluation Classifications (Sprint 3.3.3.1 - Non-mutating)
  RECONCILIATION_EVALUATION: {
    NO_MATCH: 'NO_MATCH',
    AMBIGUOUS: 'AMBIGUOUS',
    NEEDS_REVIEW: 'NEEDS_REVIEW',
    MATCH_CANDIDATE: 'MATCH_CANDIDATE'
  },

  // Message Doa Moderation & Privacy Control (Ketentuan 4)
  MESSAGE_MODERATION_STATUS: {
    APPROVED: 'APPROVED',
    PENDING_REVIEW: 'PENDING_REVIEW',
    REJECTED: 'REJECTED'
  },

  // Audit Log Action Enums (Phase 2 & Phase 3)
  AUDIT_ACTIONS: {
    CREATE_DONATION: 'CREATE_DONATION',
    UPDATE_PAYMENT_STATUS: 'UPDATE_PAYMENT_STATUS',
    VERIFY_TRANSACTION: 'VERIFY_TRANSACTION',
    MANUAL_RECONCILIATION_MATCH: 'MANUAL_RECONCILIATION_MATCH',
    MANUAL_RECONCILIATION_REJECT: 'MANUAL_RECONCILIATION_REJECT',
    CANCEL_DONATION: 'CANCEL_DONATION',
    CREATE_PROGRAM: 'CREATE_PROGRAM',
    UPDATE_PROGRAM: 'UPDATE_PROGRAM',
    REFUND_PAYMENT: 'REFUND_PAYMENT',
    CREATE_USER: 'CREATE_USER',
    ASSIGN_ROLE: 'ASSIGN_ROLE',
    REVOKE_ROLE: 'REVOKE_ROLE',
    SUSPEND_USER: 'SUSPEND_USER',
    ACTIVATE_USER: 'ACTIVATE_USER',
    UPDATE_USER_STATUS: 'UPDATE_USER_STATUS',
    USER_LOGIN: 'USER_LOGIN',
    REVOKE_SESSION: 'REVOKE_SESSION'
  },

  // User Account Status Enums (Milestone 3.1)
  ACCOUNT_STATUS: {
    ACTIVE: 'ACTIVE',
    SUSPENDED: 'SUSPENDED',
    INACTIVE: 'INACTIVE'
  },

  // RBAC Role Definitions (Milestone 3.1)
  ROLES: {
    DONOR: 'DONOR',
    ADMIN: 'ADMIN',
    TREASURER: 'TREASURER',
    EXECUTIVE: 'EXECUTIVE'
  },

  // Role Assignment Status (Milestone 3.1)
  ROLE_STATUS: {
    ACTIVE: 'ACTIVE',
    REVOKED: 'REVOKED'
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

  // Search Query for Bank Emails (sender-domain allowlist only).
  // Broad subject keywords are intentionally NOT used: they can match unrelated
  // personal email. The query is also bounded by lookback and max threads.
  GMAIL_QUERY: 'newer_than:30d -in:trash -in:spam (from:jago.com OR from:bri.co.id OR from:bca.co.id OR from:klikbca.com OR from:bankmandiri.co.id OR from:bni.co.id OR from:bankbsi.co.id OR from:bsi.co.id)',
  GMAIL_MAX_THREADS: 20,

  // Property keys stored in PropertiesService.getScriptProperties()
  PROP_KEYS: {
    APP_ENV: 'APP_ENV',                       // 'PRODUCTION', 'STAGING', or 'TEST'
    SPREADSHEET_ID_PROD: 'SPREADSHEET_ID_PROD', // ID Spreadsheet Donasi Resmi Organisasi
    SPREADSHEET_ID_STAGING: 'SPREADSHEET_ID_STAGING', // ID Spreadsheet Sandbox Staging Uji Coba
    SPREADSHEET_ID_TEST: 'SPREADSHEET_ID_TEST', // ID Spreadsheet Sandbox Uji Rekening Pribadi
    SPREADSHEET_ID: 'SPREADSHEET_ID',           // Fallback ID (Hanya untuk backward compatibility PRODUCTION)
    MANAGEMENT_EMAILS: 'MANAGEMENT_EMAILS',
    WEBHOOK_SECRET_KEY: 'WEBHOOK_SECRET_KEY',
    TIMEZONE: 'TIMEZONE',
    INITIAL_ADMIN_ALLOWLIST: 'INITIAL_ADMIN_ALLOWLIST',
    // Experimental test notification path (Milestone 3.5.4). Default OFF.
    ENABLE_TEST_EMAIL_NOTIFICATIONS: 'ENABLE_TEST_EMAIL_NOTIFICATIONS',
    TEST_NOTIFICATION_EMAIL: 'TEST_NOTIFICATION_EMAIL',
    // Midtrans payment gateway credentials (Milestone 3.5.5-B). Stored in Script Properties.
    MIDTRANS_SERVER_KEY: 'MIDTRANS_SERVER_KEY',
    MIDTRANS_CLIENT_KEY: 'MIDTRANS_CLIENT_KEY',
    MIDTRANS_ENV: 'MIDTRANS_ENV',  // 'sandbox' or 'production'
    // Official bank transfer destination accounts JSON (fail-closed when unset)
    BANK_TRANSFER_ACCOUNTS: 'BANK_TRANSFER_ACCOUNTS',
    GMAIL_CHECKPOINT_MS: 'GMAIL_LAST_CHECKPOINT_MS',
    // Sprint 2.1.3 Gmail API Migration Persistent State Keys
    GMAIL_COMMITTED_HISTORY_ID: 'GMAIL_COMMITTED_HISTORY_ID',
    GMAIL_LAST_SUCCESSFUL_SYNC_TIMESTAMP: 'GMAIL_LAST_SUCCESSFUL_SYNC_TIMESTAMP',
    GMAIL_SYNC_PHASE: 'GMAIL_SYNC_PHASE',
    GMAIL_RECOVERY_STATUS: 'GMAIL_RECOVERY_STATUS',
    GMAIL_PAGE_TOKEN: 'GMAIL_PAGE_TOKEN',
    GMAIL_PAGE_TOKEN_PHASE: 'GMAIL_PAGE_TOKEN_PHASE',
    GMAIL_PAGE_TOKEN_ANCHOR: 'GMAIL_PAGE_TOKEN_ANCHOR',
    GMAIL_INITIAL_ANCHOR_HISTORY_ID: 'GMAIL_INITIAL_ANCHOR_HISTORY_ID',
    GMAIL_RECOVERY_ANCHOR_HISTORY_ID: 'GMAIL_RECOVERY_ANCHOR_HISTORY_ID',
    GMAIL_RECOVERY_START_MS: 'GMAIL_RECOVERY_START_MS',
    GMAIL_RECOVERY_ANCHOR_MS: 'GMAIL_RECOVERY_ANCHOR_MS'
  },

  // Gmail Ingestion Reliability Configurations (Sprint 2.1 & 2.1.3 API v1)
  GMAIL_INGESTION: {
    LOCK_TIMEOUT_MS: 15000,              // 15 detik batas tunggu acquire ScriptLock
    MAX_EXECUTION_MS: 240000,            // 4 menit batas aman eksekusi time-budget (Apps Script max 6 min)
    PAGE_SIZE: 20,                       // Ukuran batch pagination per search page (legacy / fallback)
    BATCH_CAP: 100,                      // Batas kapasitas maksimum thread per sub-window sebelum partisi
    MAX_TOTAL_THREADS: 100,              // Maksimum total thread yang diperiksa dalam 1 kali run
    RECOVERY_OVERLAP_MS: 2 * 60 * 60 * 1000, // 2 jam recovery overlap window
    INITIAL_LOOKBACK_MS: 30 * 24 * 60 * 60 * 1000, // 30 hari default initial lookback jika belum ada checkpoint
    MAX_RECOVERY_LOOKBACK_DAYS: 180,     // 180 hari batas maksimum operasional lookback recovery
    MAX_HISTORY_RESULTS: 500,            // Batas per halaman history.list
    MAX_MESSAGE_RESULTS: 100,            // Batas per halaman messages.list
    MAX_RETRY_ATTEMPTS: 3,               // Batas retry sebelum karantina FLAGGED_REVIEW
    BASE_QUERY: '-in:trash -in:spam (from:jago.com OR from:bankjago.id OR from:bri.co.id OR from:bca.co.id OR from:klikbca.com OR from:bankmandiri.co.id OR from:bni.co.id OR from:bankbsi.co.id OR from:bsi.co.id)',
    SYNC_PHASE: {
      INITIAL_SCAN: 'INITIAL_SCAN',
      INITIAL_CATCHUP: 'INITIAL_CATCHUP',
      INCREMENTAL_SYNC: 'INCREMENTAL_SYNC',
      RECOVERY_SCAN: 'RECOVERY_SCAN',
      RECOVERY_CATCHUP: 'RECOVERY_CATCHUP'
    },
    RECOVERY_STATUS: {
      NORMAL: 'NORMAL',
      IN_RECOVERY: 'IN_RECOVERY',
      GAP_DETECTED: 'GAP_DETECTED'
    },
    RESULT_STATUS: {
      RECORDED: 'RECORDED',
      IGNORED: 'IGNORED',
      REJECTED: 'REJECTED',
      FLAGGED_REVIEW: 'FLAGGED_REVIEW',
      ERROR_RETRYABLE: 'ERROR_RETRYABLE',
      STORAGE_FAILURE: 'STORAGE_FAILURE'
    },
    ALLOWED_SENDER_DOMAINS: [
      'jago.com', 'bankjago.id', 'bri.co.id', 'bca.co.id', 'klikbca.com',
      'bankmandiri.co.id', 'bni.co.id', 'bankbsi.co.id', 'bsi.co.id'
    ]
  },

  // Default values if ScriptProperties are not yet set
  DEFAULTS: {
    TIMEZONE: 'Asia/Jakarta',
    // Tidak ada default email. MANAGEMENT_EMAILS wajib diatur di Script Properties (fail-safe).
    MANAGEMENT_EMAILS: '',
    // Tidak ada default secret. WEBHOOK_SECRET_KEY wajib diisi di Script Properties.
    WEBHOOK_SECRET_KEY: '',
    // Test notification path is opt-in and OFF by default.
    ENABLE_TEST_EMAIL_NOTIFICATIONS: 'false',
    TEST_NOTIFICATION_EMAIL: '',
    // Midtrans: no defaults — all values must be explicitly configured in Script Properties.
    MIDTRANS_SERVER_KEY: '',
    MIDTRANS_CLIENT_KEY: '',
    MIDTRANS_ENV: 'sandbox',
    BANK_TRANSFER_ACCOUNTS: '',
    GMAIL_CHECKPOINT_MS: ''
  }
};

/**
 * Resolve an officially configured, active destination account for MANUAL_BANK_TRANSFER.
 * Fail-closed: metadata flags such as CONFIG.BANKS[code].hasRealAccount never grant
 * transfer availability; a real non-placeholder account_number and account_holder
 * with enabled === true must exist in BANK_TRANSFER_ACCOUNTS Script Property.
 */
function getConfiguredBankTransferAccount(channelCode) {
  var code = String(channelCode || '').trim().toUpperCase();
  if (!code || !CONFIG.BANKS || !CONFIG.BANKS[code]) {
    return null;
  }

  var rawConfig = getConfigProperty(CONFIG.PROP_KEYS.BANK_TRANSFER_ACCOUNTS);
  if (!rawConfig) {
    return null;
  }

  var parsed = null;
  try {
    parsed = JSON.parse(rawConfig);
  } catch (err) {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }

  var entry = null;
  if (Array.isArray(parsed)) {
    for (var i = 0; i < parsed.length; i++) {
      var item = parsed[i];
      if (item && String(item.channel_code || item.bank_code || item.code || '').trim().toUpperCase() === code) {
        entry = item;
        break;
      }
    }
  } else {
    entry = parsed[code] || null;
  }

  if (!entry || typeof entry !== 'object') {
    return null;
  }

  var isEnabled = (entry.enabled === true || String(entry.enabled).trim().toUpperCase() === 'TRUE');
  if (!isEnabled) {
    return null;
  }

  var accountNumber = String(entry.account_number || '').trim();
  var accountHolder = String(entry.account_holder || '').trim();
  if (!accountNumber || !accountHolder) {
    return null;
  }

  var upperAcct = accountNumber.toUpperCase();
  if (upperAcct.indexOf('CHANGE_ME') !== -1 ||
      upperAcct.indexOf('CONTOH') !== -1 ||
      upperAcct.indexOf('DUMMY') !== -1 ||
      upperAcct.indexOf('EXAMPLE') !== -1 ||
      upperAcct.indexOf('XXXX') !== -1) {
    return null;
  }

  return {
    channel_code: code,
    bank_name: CONFIG.BANKS[code].name || code,
    account_number: accountNumber,
    account_holder: accountHolder,
    enabled: true
  };
}

/**
 * List all officially configured, active destination accounts for MANUAL_BANK_TRANSFER.
 * Fail-closed: returns [] when BANK_TRANSFER_ACCOUNTS is empty or invalid.
 */
function listConfiguredBankTransferAccounts() {
  var list = [];
  if (!CONFIG.BANKS) return list;
  for (var code in CONFIG.BANKS) {
    if (!Object.prototype.hasOwnProperty.call(CONFIG.BANKS, code)) continue;
    var acc = getConfiguredBankTransferAccount(code);
    if (acc) {
      list.push(acc);
    }
  }
  return list;
}

/**
 * Helper to fetch config value from ScriptProperties or fallback
 */
function getConfigProperty(key) {
  try {
    var props = PropertiesService.getScriptProperties();
    var val = props ? props.getProperty(key) : null;
    if (val !== null && val !== undefined && val.trim() !== '') {
      return val.trim();
    }
  } catch (err) {
    Logger.log('Warning: Could not read ScriptProperties: ' + err.message);
  }
  return CONFIG.DEFAULTS[key] || '';
}

/**
 * Helper to write config value to ScriptProperties
 */
function setConfigProperty(key, value) {
  try {
    var props = PropertiesService.getScriptProperties();
    if (props && typeof props.setProperty === 'function') {
      props.setProperty(key, String(value));
      return true;
    }
  } catch (err) {
    Logger.log('Warning: Could not set ScriptProperties: ' + err.message);
  }
  return false;
}

/**
 * Helper to get the target Spreadsheet object based on Environment (TEST, STAGING, PRODUCTION)
 * Server-controlled & Fail-Closed: Enforces strict environment isolation.
 * Rejects missing/empty/unknown APP_ENV and eliminates silent fallback.
 */
function getTargetSpreadsheet(requestedEnv) {
  var rawServerEnv = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV);

  // 1. Strict validation: APP_ENV must be explicitly configured (no implicit fallback)
  if (!rawServerEnv || String(rawServerEnv).trim() === '') {
    throw new Error('Konfigurasi APP_ENV wajib diatur di Script Properties (Pilihan: TEST, STAGING, PRODUCTION). Tidak ada fallback otomatis.');
  }

  var serverConfiguredEnv = String(rawServerEnv).trim().toUpperCase();

  // 2. Strict validation: Server-configured APP_ENV must be one of the permitted environments
  if (!CONFIG.ENVIRONMENTS[serverConfiguredEnv]) {
    throw new Error('Nilai konfigurasi APP_ENV tidak valid: "' + rawServerEnv + '". Lingkungan yang didukung: ' + Object.keys(CONFIG.ENVIRONMENTS).join(', ') + '.');
  }

  // 3. Strict isolation: requestedEnv must either be omitted/empty or strictly match serverConfiguredEnv
  if (requestedEnv !== undefined && requestedEnv !== null && String(requestedEnv).trim() !== '') {
    var req = String(requestedEnv).trim().toUpperCase();
    if (req !== serverConfiguredEnv) {
      throw new Error('Permintaan lingkungan lintas batas ditolak. Server terkonfigurasi untuk lingkungan "' + serverConfiguredEnv + '", tetapi menerima permintaan untuk "' + requestedEnv + '".');
    }
  }

  var activeEnv = serverConfiguredEnv;

  // 4. Resolve explicit spreadsheet ID per isolated environment (no cross-environment fallback)
  var explicitId = '';
  if (activeEnv === CONFIG.ENVIRONMENTS.TEST) {
    explicitId = getConfigProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID_TEST);
    if (!explicitId) {
      throw new Error('SPREADSHEET_ID_TEST belum dikonfigurasi di Script Properties. Lingkungan TEST tidak diizinkan memakai spreadsheet lain.');
    }
  } else if (activeEnv === CONFIG.ENVIRONMENTS.STAGING) {
    explicitId = getConfigProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID_STAGING);
    if (!explicitId) {
      throw new Error('SPREADSHEET_ID_STAGING belum dikonfigurasi di Script Properties. Lingkungan STAGING tidak diizinkan memakai spreadsheet lain.');
    }
  } else if (activeEnv === CONFIG.ENVIRONMENTS.PRODUCTION) {
    explicitId = getConfigProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID_PROD) || getConfigProperty(CONFIG.PROP_KEYS.SPREADSHEET_ID);
    if (!explicitId) {
      throw new Error('SPREADSHEET_ID_PROD belum dikonfigurasi di Script Properties. Lingkungan PRODUCTION wajib memiliki ID spreadsheet eksplisit.');
    }
  }

  // 5. Fail-closed spreadsheet opening (Never fall back to SpreadsheetApp.getActiveSpreadsheet)
  try {
    return SpreadsheetApp.openById(explicitId);
  } catch (e) {
    Logger.log('Error opening spreadsheet by ID (' + explicitId + '): ' + e.message);
    throw new Error('Gagal membuka spreadsheet ' + activeEnv + ' (ID: ' + explicitId + '). Periksa ID dan izin akses.');
  }
}

/**
 * ============================================================================
 * Shared sanitization & transaction-classification utilities (Milestone 3.5.4)
 * Kept in Config.gs so every Apps Script service and test sandbox can use them
 * without cross-file load-order dependencies.
 * ============================================================================
 */

/**
 * Mask sensitive identifiers in free text before it is written to a sheet/log/email.
 * Masks: OTP/PIN/password values, email addresses, Indonesian phone numbers,
 * account-like numbers, and long digit sequences. Amounts with dot/grouping
 * separators are intentionally preserved.
 */
function maskSensitiveText(text, maxLen) {
  if (text === null || text === undefined) return '';
  var s = String(text);

  // 1. Explicit secret keywords: redact the following value.
  s = s.replace(/(otp|pin|password|kata\s*sandi|kode\s*verifikasi|kode\s*otp)\s*[:=]?\s*[^\s,;]+/gi, '$1: [REDACTED]');

  // 2. Email addresses: keep first character + domain.
  s = s.replace(/([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, '$1***@$2');

  // 3. Indonesian phone numbers (08xx...).
  s = s.replace(/\b(08\d{2})\d{3,}(\d{3})\b/g, '$1***$2');

  // 4a. Long account-like sequences (>= 3 groups, e.g. 0012-01-098765-50-2).
  // Full redaction is intentional: no partial account number should be stored.
  s = s.replace(/\b\d{3,}[\s-]\d{2,}[\s-]\d{4,}(?:[\s-]\d{1,4})*\b/g, '[REKENING_REDACTED]');

  // 4b. Account-like numbers with separators (e.g. 0012-01-098765-50-2).
  s = s.replace(/\b(\d{4})[\s-]?\d{2,}[\s-]?(\d{3})\b/g, '$1***$2');

  // 5. Long plain digit sequences (>= 6 digits).
  s = s.replace(/\b(\d{4})\d{2,}(\d{3})\b/g, '$1***$2');

  s = s.replace(/\s+/g, ' ').trim();
  if (maxLen && s.length > maxLen) {
    s = s.substring(0, maxLen) + '…';
  }
  return s;
}

/**
 * Deterministic non-cryptographic hash (djb2) used for stable fallback IDs.
 */
function hashText(text) {
  var s = String(text === null || text === undefined ? '' : text);
  var h = 5381;
  for (var i = 0; i < s.length; i++) {
    h = ((h << 5) + h) + s.charCodeAt(i);
    h = h & 0xffffffff;
  }
  return (h >>> 0).toString(36);
}

/**
 * Build a deterministic fallback transaction ID when the bank email has no
 * reference number. Re-parsing the same email therefore produces the same ID.
 */
function buildDeterministicTransactionId(bank, date, amount, description) {
  var b = String(bank || '').toUpperCase();
  var prefix = 'UNKN';
  if (b.indexOf('JAGO') !== -1) prefix = 'JAGO';
  else if (b.indexOf('BRI') !== -1) prefix = 'BRI';
  else if (b.indexOf('BCA') !== -1) prefix = 'BCA';
  else if (b.indexOf('MANDIRI') !== -1 || b.indexOf('MDR') !== -1) prefix = 'MDR';
  else if (b.indexOf('BNI') !== -1) prefix = 'BNI';
  else if (b.indexOf('BSI') !== -1 || b.indexOf('SYARIAH') !== -1) prefix = 'BSI';

  var compact = String(date || new Date().toISOString()).replace(/[^0-9]/g, '').substring(0, 14);
  var fingerprint = hashText([
    prefix,
    compact,
    Math.round(Number(amount) || 0),
    String(description || '')
  ].join('|')).substring(0, 8);

  return prefix + '-' + compact + '-' + fingerprint;
}

/**
 * Normalize an explicitly supplied transaction category. Returns '' if invalid.
 */
function normalizeTransactionCategory(value) {
  var v = String(value === null || value === undefined ? '' : value).trim().toUpperCase();
  var allowed = CONFIG.TRANSACTION_CATEGORY;
  for (var key in allowed) {
    if (Object.prototype.hasOwnProperty.call(allowed, key) && allowed[key] === v) {
      return v;
    }
  }
  return '';
}

/**
 * Classify a transaction category from type + masked description/subject.
 * Sprint 3.3.3.5: GMAIL_AUTO / plain CREDIT must NEVER become DONATION from keyword heuristics.
 * CREDIT stays TRANSFER_IN until validated payment reconciliation confirms a donation.
 * DEBIT never becomes DONATION.
 */
function classifyTransactionCategory(transactionType, description, subject) {
  var type = String(transactionType || '').toUpperCase();
  var text = String(description || '') + ' ' + String(subject || '');

  var purchaseRe = /\b(belanja|pembayaran|payment|merchant|tagihan|purchase|checkout)\b/i;

  if (type === CONFIG.TRANSACTION_TYPE.CREDIT) {
    return CONFIG.TRANSACTION_CATEGORY.TRANSFER_IN;
  }
  if (type === CONFIG.TRANSACTION_TYPE.DEBIT) {
    var hasDonationWord = /\b(donasi|donatur|infaq|infak|zakat|wakaf|sedekah|sumbangan|amal|beasiswa)\b/i.test(text);
    return (!hasDonationWord && purchaseRe.test(text))
      ? CONFIG.TRANSACTION_CATEGORY.PURCHASE
      : CONFIG.TRANSACTION_CATEGORY.TRANSFER_OUT;
  }
  return CONFIG.TRANSACTION_CATEGORY.UNCATEGORIZED;
}

/**
 * True only when a transaction carries the explicit DONATION category.
 * Dashboard donation totals use this instead of assuming every CREDIT is a donation.
 */
function isDonationTransaction(tx) {
  if (!tx) return false;
  return String(tx.transaction_category || '').toUpperCase() === CONFIG.TRANSACTION_CATEGORY.DONATION;
}

