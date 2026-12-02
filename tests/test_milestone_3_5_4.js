/**
 * ============================================================================
 * TEST SUITE: MILESTONE 3.5.4 — EXPERIMENTAL BANK EMAIL PIPELINE
 *             & SAFE OPT-IN TEST NOTIFICATION + SEC-06 DOMAIN REMEDIATION
 *
 * All Gmail / Sheets / MailApp access is mocked. No real email is sent and no
 * real Google resource is read or written by this suite.
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_DIR = path.join(__dirname, '..', 'apps-script');
const SYNTH_DIR = path.join(__dirname, 'sample_bank_emails', 'synthetic');

let passed = 0;
let failed = 0;

function assert(cond, name, extra = '') {
  if (cond) {
    console.log(`  \x1b[32m✔ PASS:\x1b[0m ${name}`);
    passed++;
  } else {
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${name}${extra ? ' -> ' + extra : ''}`);
    failed++;
  }
}

function readGs(name) {
  return fs.readFileSync(path.join(APP_DIR, name), 'utf8');
}

function readFixture(name) {
  return fs.readFileSync(path.join(SYNTH_DIR, name), 'utf8');
}

function createBaseSandbox(extra = {}) {
  const sandbox = Object.assign({
    console: console,
    Logger: { log: () => {} },
    Date: Date,
    Math: Math,
    String: String,
    Number: Number,
    parseFloat: parseFloat,
    parseInt: parseInt,
    isNaN: isNaN,
    JSON: JSON,
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: () => null })
    },
    SpreadsheetApp: {},
    MailApp: { sendEmail: () => {} }
  }, extra);
  vm.createContext(sandbox);
  return sandbox;
}

// ============================================================================
// SUITE 1: DEBIT / CREDIT PARSING + CATEGORY SEPARATION
// ============================================================================
console.log('\n======================================================');
console.log('🧪 SUITE 1: DEBIT/CREDIT PARSING & CATEGORY SEPARATION');
console.log('======================================================');

const parserSandbox = createBaseSandbox();
vm.runInContext(readGs('Config.gs'), parserSandbox);
vm.runInContext(readGs('BankParsers.gs'), parserSandbox);

const BankParsers = parserSandbox.BankParsers;
const CONFIG = parserSandbox.CONFIG;

function parseFixture(file, sender, subject) {
  return BankParsers.parseBankEmail(sender, subject, readFixture(file));
}

const jagoCredit = parseFixture('jago_credit_synthetic.txt', 'notifikasi@bankjago.id', 'Kamu menerima uang');
assert(jagoCredit.transaction_type === 'CREDIT', 'Jago CREDIT: type is CREDIT');
assert(jagoCredit.transaction_category === 'TRANSFER_IN', 'Jago CREDIT with donation keyword stays TRANSFER_IN until reconciled');

const jagoDebit = parseFixture('jago_debit_synthetic.txt', 'notifikasi@bankjago.id', 'Transfer berhasil');
assert(jagoDebit.transaction_type === 'DEBIT', 'Jago DEBIT: type is DEBIT');
assert(jagoDebit.transaction_category === 'TRANSFER_OUT', 'Jago DEBIT without purchase keyword -> TRANSFER_OUT');

const briCredit = parseFixture('bri_credit_synthetic.txt', 'brimo@bri.co.id', 'Notifikasi Transaksi BRImo');
assert(briCredit.transaction_type === 'CREDIT', 'BRI CREDIT: type is CREDIT');
assert(briCredit.transaction_category === 'TRANSFER_IN', 'BRI CREDIT donation keyword stays TRANSFER_IN until reconciled');

const briDebit = parseFixture('bri_debit_synthetic.txt', 'brimo@bri.co.id', 'Notifikasi Transaksi BRImo');
assert(briDebit.transaction_type === 'DEBIT', 'BRI DEBIT: type is DEBIT');
assert(briDebit.transaction_category === 'TRANSFER_OUT', 'BRI DEBIT -> TRANSFER_OUT');

const bcaCredit = parseFixture('bca_credit_synthetic.txt', 'e-rate@bca.co.id', 'Transaksi Rekening Tabungan BCA');
assert(bcaCredit.transaction_type === 'CREDIT', 'BCA CREDIT: type is CREDIT');
assert(bcaCredit.transaction_category === 'TRANSFER_IN', 'BCA CREDIT donation keyword stays TRANSFER_IN until reconciled');

const bcaDebit = parseFixture('bca_debit_synthetic.txt', 'e-rate@bca.co.id', 'Transaksi Rekening Tabungan BCA');
assert(bcaDebit.transaction_type === 'DEBIT', 'BCA DEBIT: type is DEBIT');
assert(bcaDebit.transaction_category === 'TRANSFER_OUT', 'BCA DEBIT -> TRANSFER_OUT');

const mandiriCredit = parseFixture('mandiri_credit_synthetic.txt', 'noreply@bankmandiri.co.id', 'Pemberitahuan Transaksi');
assert(mandiriCredit.transaction_type === 'CREDIT', 'Mandiri CREDIT: type is CREDIT');
assert(mandiriCredit.transaction_category === 'TRANSFER_IN', 'Mandiri CREDIT infaq keyword stays TRANSFER_IN until reconciled');

const mandiriDebit = parseFixture('mandiri_debit_synthetic.txt', 'noreply@bankmandiri.co.id', 'Pemberitahuan Transaksi');
assert(mandiriDebit.transaction_type === 'DEBIT', 'Mandiri DEBIT: type is DEBIT');
assert(mandiriDebit.transaction_category === 'PURCHASE', 'Mandiri DEBIT belanja keyword -> PURCHASE');

const bniCredit = parseFixture('bni_credit_synthetic.txt', 'notifikasi@bni.co.id', 'Notifikasi Transaksi');
assert(bniCredit.transaction_type === 'CREDIT', 'BNI CREDIT: type is CREDIT');
assert(bniCredit.transaction_category === 'TRANSFER_IN', 'BNI CREDIT without explicit donation keyword -> TRANSFER_IN');

const bniDebit = parseFixture('bni_debit_synthetic.txt', 'notifikasi@bni.co.id', 'Notifikasi Transaksi');
assert(bniDebit.transaction_type === 'DEBIT', 'BNI DEBIT: type is DEBIT');
assert(bniDebit.transaction_category === 'PURCHASE', 'BNI DEBIT pembayaran keyword -> PURCHASE');

const bsiCredit = parseFixture('bsi_credit_synthetic.txt', 'notifikasi@bsi.co.id', 'Notifikasi Transaksi');
assert(bsiCredit.transaction_type === 'CREDIT', 'BSI CREDIT: type is CREDIT');
assert(bsiCredit.transaction_category === 'TRANSFER_IN', 'BSI CREDIT wakaf keyword stays TRANSFER_IN until reconciled');

const bsiDebit = parseFixture('bsi_debit_synthetic.txt', 'notifikasi@bsi.co.id', 'Notifikasi Transaksi');
assert(bsiDebit.transaction_type === 'DEBIT', 'BSI DEBIT: type is DEBIT');
assert(bsiDebit.transaction_category === 'TRANSFER_OUT', 'BSI DEBIT -> TRANSFER_OUT');

// CREDIT must never be assumed to be DONATION.
const transferInBody =
  'Transaksi Rekening Tabungan BCA\n' +
  'Nomor Rekening      : 1480-992-881\n' +
  'Tanggal & Waktu     : 12/11/2026 08:00:00 WIB\n' +
  'Jenis Transaksi     : CR (Dana Masuk)\n' +
  'Nominal             : Rp 250.000,00\n' +
  'Keterangan / Berita : TRANSFER DARI REKAN KANTOR\n';
const transferInParsed = BankParsers.parseBankEmail('e-rate@bca.co.id', 'Transaksi Rekening Tabungan BCA', transferInBody);
assert(transferInParsed.transaction_type === 'CREDIT', 'CREDIT without donation keyword stays CREDIT');
assert(transferInParsed.transaction_category === 'TRANSFER_IN', 'CREDIT without donation keyword -> TRANSFER_IN (not DONATION)');

assert(parserSandbox.classifyTransactionCategory('CREDIT', 'DONASI BEASISWA', '') === 'TRANSFER_IN', 'Classifier: donation keyword does NOT auto-classify CREDIT as DONATION');
assert(parserSandbox.classifyTransactionCategory('CREDIT', 'TRANSFER MASUK', '') === 'TRANSFER_IN', 'Classifier: plain credit -> TRANSFER_IN');
assert(parserSandbox.classifyTransactionCategory('DEBIT', 'BELANJA ATK', '') === 'PURCHASE', 'Classifier: debit purchase -> PURCHASE');
assert(parserSandbox.classifyTransactionCategory('DEBIT', 'TRANSFER KELUAR', '') === 'TRANSFER_OUT', 'Classifier: debit transfer -> TRANSFER_OUT');
assert(parserSandbox.normalizeTransactionCategory('donation') === 'DONATION', 'normalizeTransactionCategory accepts case-insensitive DONATION');
assert(parserSandbox.normalizeTransactionCategory('NOT_A_CATEGORY') === '', 'normalizeTransactionCategory rejects unknown category');

// ============================================================================
// SUITE 2: AMBIGUOUS / UNKNOWN / FAILED FORMATS
// ============================================================================
console.log('\n======================================================');
console.log('🧪 SUITE 2: AMBIGUOUS, UNKNOWN & FAILED FORMATS');
console.log('======================================================');

const ambiguous = parseFixture('mandiri_ambiguous_synthetic.txt', 'noreply@bankmandiri.co.id', 'Informasi Rekening Mandiri');
assert(ambiguous.classification === 'UNRECOGNIZED_FORMAT', 'Ambiguous mutation type -> UNRECOGNIZED_FORMAT');
assert(ambiguous.status === 'NEEDS_REVIEW', 'Ambiguous mutation type -> NEEDS_REVIEW (no CREDIT default)');
assert(!ambiguous.transaction_type, 'Ambiguous mutation type does not guess CREDIT/DEBIT');

const unknown = parseFixture('unknown_format_synthetic.txt', 'promo@merchant.com', 'Penawaran Spesial Akhir Tahun');
assert(unknown.classification === 'UNRECOGNIZED_FORMAT', 'Unknown sender/format -> UNRECOGNIZED_FORMAT');
assert(unknown.status === 'NEEDS_REVIEW', 'Unknown sender/format -> NEEDS_REVIEW');

const jagoFailed = parseFixture('jago_failed_synthetic.txt', 'notifikasi@bankjago.id', 'Transaksi gagal diproses');
assert(jagoFailed.classification === 'TRANSACTION_FAILED', 'Failed transaction -> TRANSACTION_FAILED');
assert(jagoFailed.status === 'FAILED', 'Failed transaction -> FAILED');

// ============================================================================
// SUITE 3: MASKING & NO RAW ACCOUNT / DETERMINISTIC ID
// ============================================================================
console.log('\n======================================================');
console.log('🧪 SUITE 3: SENSITIVE DATA MASKING & DETERMINISTIC IDS');
console.log('======================================================');

const masked = parserSandbox.maskSensitiveText(
  'Nomor 081234567890 email a@b.com OTP: 123456 rek 0012-01-098765-50-2', 200
);
assert(!masked.includes('081234567890'), 'maskSensitiveText hides full phone number');
assert(!masked.includes('a@b.com'), 'maskSensitiveText hides full email address');
assert(!masked.includes('123456'), 'maskSensitiveText redacts OTP value');
assert(!masked.includes('0012-01-098765-50-2'), 'maskSensitiveText redacts full account number');
assert(masked.includes('0812***890'), 'maskSensitiveText keeps a safe phone prefix/suffix');

const sensitiveBody =
  'Transaksi Rekening Tabungan BCA\n' +
  'Nomor Rekening      : 1480-992-881\n' +
  'Tanggal & Waktu     : 12/11/2026 09:00:00 WIB\n' +
  'Jenis Transaksi     : CR (Dana Masuk)\n' +
  'Nominal             : Rp 100.000,00\n' +
  'Keterangan / Berita : DONASI DARI 081234567890 / a@b.com\n';
const sensitiveParsed = BankParsers.parseBankEmail('e-rate@bca.co.id', 'Transaksi Rekening Tabungan BCA', sensitiveBody);
assert(!sensitiveParsed.description.includes('081234567890'), 'Parser masks phone number in stored description');
assert(!sensitiveParsed.description.includes('a@b.com'), 'Parser masks email address in stored description');

const allSuccessful = [
  jagoCredit, jagoDebit, briCredit, briDebit, bcaCredit, bcaDebit,
  mandiriCredit, mandiriDebit, bniCredit, bniDebit, bsiCredit, bsiDebit
];
assert(allSuccessful.every(p => !Object.prototype.hasOwnProperty.call(p, 'raw_account')), 'Parsers never expose raw_account');

const noRefBody =
  'Transaksi Rekening Tabungan BCA\n' +
  'Nomor Rekening      : 1480-992-881\n' +
  'Tanggal & Waktu     : 12/11/2026 10:00:00 WIB\n' +
  'Jenis Transaksi     : CR (Dana Masuk)\n' +
  'Nominal             : Rp 75.000,00\n' +
  'Keterangan / Berita : DONASI TANPA NOMOR REFERENSI\n';
const idA = BankParsers.parseBankEmail('e-rate@bca.co.id', 'Transaksi Rekening Tabungan BCA', noRefBody).transaction_id;
const idB = BankParsers.parseBankEmail('e-rate@bca.co.id', 'Transaksi Rekening Tabungan BCA', noRefBody).transaction_id;
assert(!!idA && idA === idB, 'Fallback transaction ID is deterministic for the same email');

// ============================================================================
// SUITE 4: GMAIL QUERY FILTER & READ-ONLY MAILBOX BEHAVIOUR
// ============================================================================
console.log('\n======================================================');
console.log('🧪 SUITE 4: GMAIL FILTER & READ-ONLY CONTRACT');
console.log('======================================================');

assert(CONFIG.GMAIL_QUERY.includes('from:bca.co.id'), 'Gmail query filters by bank sender domain (BCA)');
assert(CONFIG.GMAIL_QUERY.includes('from:bankmandiri.co.id'), 'Gmail query filters by bank sender domain (Mandiri)');
assert(CONFIG.GMAIL_QUERY.includes('from:bni.co.id'), 'Gmail query filters by bank sender domain (BNI)');
assert(CONFIG.GMAIL_QUERY.includes('from:bankbsi.co.id'), 'Gmail query filters by bank sender domain (BSI)');
assert(CONFIG.GMAIL_QUERY.includes('from:bri.co.id'), 'Gmail query filters by bank sender domain (BRI)');
assert(CONFIG.GMAIL_QUERY.includes('from:jago.com'), 'Gmail query filters by bank sender domain (Jago)');
assert(CONFIG.GMAIL_QUERY.includes('newer_than:30d'), 'Gmail query is bounded by lookback window');
assert(!CONFIG.GMAIL_QUERY.includes('is:unread'), 'Gmail query does not depend on unread state');
assert(!/subject:/.test(CONFIG.GMAIL_QUERY), 'Gmail query does not use broad subject keywords');
assert(CONFIG.GMAIL_MAX_THREADS > 0, 'GMAIL_MAX_THREADS is configured');

function createGmailSandbox(overrides = {}) {
  const state = {
    searchArgs: null,
    markReadCalls: 0,
    addLabelCalls: 0,
    saveCalls: 0,
    logCalls: 0,
    processedCalls: 0
  };

  const message = {
    getId: () => 'MSG-1',
    getFrom: () => 'e-rate@bca.co.id',
    getSubject: () => 'Transaksi Rekening Tabungan BCA',
    getPlainBody: () => 'mock body',
    markRead: () => { state.markReadCalls++; },
    isUnread: () => true
  };
  const thread = {
    getMessages: () => [message],
    addLabel: () => { state.addLabelCalls++; }
  };

  const sandbox = createBaseSandbox({
    GmailApp: {
      search: (q, start, max) => {
        state.searchArgs = { q, start, max };
        return [thread];
      },
      getUserLabelByName: () => null,
      createLabel: () => ({})
    }
  });

  vm.runInContext(readGs('Config.gs'), sandbox);

  sandbox.SpreadsheetService = {
    messageExists: () => overrides.messageExists === true,
    processingLogExists: () => overrides.processingLogExists === true,
    saveTransaction: () => { state.saveCalls++; return { success: true }; },
    logProcessing: () => { state.logCalls++; return { success: true }; }
  };
  sandbox.BankParsers = {
    parseBankEmail: () => overrides.parsed || {
      classification: 'TRANSACTION_SUCCESS',
      bank: 'BCA',
      transaction_id: 'BCA-DET-1',
      transaction_date: '2026-11-12T08:00:00+07:00',
      transaction_type: 'CREDIT',
      transaction_category: 'DONATION',
      amount: 100000,
      description: 'DONASI MOCK',
      account_alias: 'BCA-1480***881',
      status: 'UNVERIFIED'
    }
  };
  sandbox.TransactionService = {
    processTransaction: () => { state.processedCalls++; return { success: true, duplicate: false }; }
  };

  vm.runInContext(readGs('GmailService.gs'), sandbox);
  return { sandbox, state };
}

const gmailRun = createGmailSandbox();
const gmailResult = gmailRun.sandbox.GmailService.processBankEmails();
assert(gmailRun.state.searchArgs.q === CONFIG.GMAIL_QUERY, 'processBankEmails uses the configured bank-only query');
assert(gmailRun.state.searchArgs.max === CONFIG.GMAIL_MAX_THREADS, 'processBankEmails uses the configured max thread bound');
assert(gmailRun.state.processedCalls === 1, 'Valid email is routed to TransactionService');
assert(gmailRun.state.markReadCalls === 0, 'processBankEmails NEVER calls markRead()');
assert(gmailRun.state.addLabelCalls === 0, 'processBankEmails NEVER adds labels to the thread');
assert(gmailResult.processed === 1, 'Valid email increments processed counter');

const gmailDedupByMessage = createGmailSandbox({ messageExists: true });
const dedupMsgResult = gmailDedupByMessage.sandbox.GmailService.processBankEmails();
assert(gmailDedupByMessage.state.processedCalls === 0, 'Existing source_message_id skips TransactionService');
assert(dedupMsgResult.duplicates === 1, 'Existing source_message_id counted as duplicate');

const gmailDedupByLog = createGmailSandbox({ processingLogExists: true });
const dedupLogResult = gmailDedupByLog.sandbox.GmailService.processBankEmails();
assert(gmailDedupByLog.state.processedCalls === 0, 'Existing processing log skips re-processing');
assert(dedupLogResult.duplicates === 1, 'Existing processing log counted as duplicate');

const gmailUnknown = createGmailSandbox({
  parsed: {
    classification: 'UNRECOGNIZED_FORMAT',
    bank: 'UNKNOWN',
    status: 'NEEDS_REVIEW',
    reason: 'Format tidak dikenali'
  }
});
const unknownResult = gmailUnknown.sandbox.GmailService.processBankEmails();
assert(gmailUnknown.state.saveCalls === 0, 'Unknown format is NOT saved as a CREDIT transaction');
assert(gmailUnknown.state.logCalls === 1, 'Unknown format is recorded in Processing Logs');
assert(unknownResult.needs_review === 1, 'Unknown format increments needs_review counter');

// ============================================================================
// SUITE 5: TRANSACTION PIPELINE, DEDUPLICATION & CATEGORY NOTIFICATION GATE
// ============================================================================
console.log('\n======================================================');
console.log('🧪 SUITE 5: PIPELINE DEDUP & DONATION-ONLY OPERATIONAL ALERT');
console.log('======================================================');

function createTransactionSandbox() {
  const store = { transactions: [], logs: [] };
  const notif = { operational: 0, test: 0, lastTest: null };

  const sandbox = createBaseSandbox();
  vm.runInContext(readGs('Config.gs'), sandbox);

  sandbox.SpreadsheetService = {
    transactionExists: (id) => store.transactions.some(t => t.transaction_id === id),
    messageExists: (mid) => store.transactions.some(t => t.source_message_id === mid),
    processingLogExists: () => false,
    saveTransaction: (tx) => { store.transactions.push(tx); return { success: true }; },
    logProcessing: (entry) => { store.logs.push(entry); return { success: true }; }
  };
  sandbox.NotificationService = {
    notifyIncomingDonation: () => { notif.operational++; return { success: true }; },
    notifyTestTransactionSummary: (tx) => {
      notif.test++;
      notif.lastTest = tx;
      return { success: true };
    }
  };

  vm.runInContext(readGs('TransactionService.gs'), sandbox);
  return { sandbox, store, notif };
}

const txSandbox = createTransactionSandbox();
const txService = txSandbox.sandbox.TransactionService;

const donationPayload = {
  bank: 'BCA',
  transaction_type: 'CREDIT',
  transaction_category: 'DONATION',
  amount: 500000,
  description: 'DONASI ALUMNI 081234567890',
  transaction_date: '2026-11-12T08:00:00+07:00',
  source_message_id: 'MID-MSG-1'
};
const firstSave = txService.processTransaction(donationPayload, 'MIDTRANS_WEBHOOK', 'TEST');
assert(firstSave.success === true && !firstSave.duplicate, 'First donation transaction is saved');
assert(txSandbox.store.transactions.length === 1, 'Donation transaction persisted once');
assert(txSandbox.store.transactions[0].transaction_category === 'DONATION', 'Confirmed gateway DONATION keeps DONATION category');
assert(!txSandbox.store.transactions[0].description.includes('081234567890'), 'Persisted description is masked');
assert(txSandbox.notif.operational === 1, 'DONATION triggers operational notification call');
assert(txSandbox.notif.test === 1, 'Successful save triggers opt-in test notification call');

const duplicateSave = txService.processTransaction(donationPayload, 'MIDTRANS_WEBHOOK', 'TEST');
assert(duplicateSave.duplicate === true, 'Same source_message_id is detected as duplicate');
assert(txSandbox.store.transactions.length === 1, 'Duplicate is not persisted twice');
assert(txSandbox.notif.operational === 1, 'Duplicate does NOT trigger operational notification');
assert(txSandbox.notif.test === 1, 'Duplicate does NOT trigger test notification');

const transferInSave = txService.processTransaction({
  bank: 'BCA',
  transaction_type: 'CREDIT',
  amount: 250000,
  description: 'TRANSFER DARI REKAN KANTOR',
  transaction_date: '2026-11-12T09:00:00+07:00',
  source_message_id: 'GMSG-2'
}, 'GMAIL_AUTO', 'TEST');
assert(transferInSave.transaction.transaction_category === 'TRANSFER_IN', 'Gmail CREDIT without order -> TRANSFER_IN');
assert(txSandbox.notif.operational === 1, 'Non-donation CREDIT does NOT trigger operational donation alert');
assert(txSandbox.notif.test === 2, 'Non-donation CREDIT still sends a masked test summary after save');

const manualCredit = txService.processTransaction({
  bank: 'BCA',
  transaction_type: 'CREDIT',
  amount: 100000,
  description: 'TRANSFER MASUK',
  transaction_date: '2026-11-12T10:00:00+07:00',
  source_message_id: 'MANUAL-1'
}, 'WEBHOOK_SIMULATION', 'TEST');
assert(manualCredit.transaction.transaction_category === 'DONATION', 'Webhook/manual CREDIT defaults to DONATION (explicit donation intent)');

const invalidCategory = txService.processTransaction({
  bank: 'BCA',
  transaction_type: 'CREDIT',
  transaction_category: 'HACKED',
  amount: 10000,
  description: 'DONASI',
  transaction_date: '2026-11-12T11:00:00+07:00',
  source_message_id: 'GMSG-3'
}, 'GMAIL_AUTO', 'TEST');
assert(invalidCategory.transaction.transaction_category === 'UNCATEGORIZED', 'Invalid explicit category is stored as UNCATEGORIZED (not reclassified)');
assert(invalidCategory.transaction.verification_status === 'NEEDS_REVIEW', 'Invalid explicit category forces NEEDS_REVIEW status');

const invalidCategoryWebhook = txService.processTransaction({
  bank: 'BCA',
  transaction_type: 'CREDIT',
  transaction_category: 'NOT_A_REAL_CATEGORY',
  amount: 20000,
  description: 'DONASI',
  transaction_date: '2026-11-12T11:30:00+07:00',
  source_message_id: 'GMSG-3B'
}, 'WEBHOOK_SIMULATION', 'TEST');
assert(invalidCategoryWebhook.transaction.transaction_category === 'UNCATEGORIZED', 'Webhook/manual invalid category never defaults to DONATION');
assert(invalidCategoryWebhook.transaction.verification_status === 'NEEDS_REVIEW', 'Webhook/manual invalid category forces NEEDS_REVIEW status');

const failedBefore = txSandbox.notif.test;
const failedResult = txService.processTransaction({
  classification: 'TRANSACTION_FAILED',
  bank: 'BCA',
  source_message_id: 'GMSG-FAIL'
}, 'GMAIL_AUTO', 'TEST');
assert(failedResult.success === false, 'Failed bank transaction is rejected');
assert(txSandbox.notif.test === failedBefore, 'Failed transaction does NOT trigger test notification');

// ============================================================================
// SUITE 6: OPT-IN TEST NOTIFICATION (TEST/STAGING) & PRODUCTION GUARD
// ============================================================================
console.log('\n======================================================');
console.log('🧪 SUITE 6: OPT-IN TEST NOTIFICATION & PRODUCTION GUARD');
console.log('======================================================');

function createNotificationSandbox(props) {
  const sent = [];
  const sandbox = createBaseSandbox({
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => (props[key] !== undefined ? props[key] : null)
      })
    },
    MailApp: { sendEmail: (opts) => { sent.push(opts); } }
  });
  vm.runInContext(readGs('Config.gs'), sandbox);
  vm.runInContext(readGs('NotificationService.gs'), sandbox);
  return { sandbox, sent };
}

const sampleTx = {
  transaction_id: 'TX-TEST-1',
  bank: 'BCA',
  transaction_date: '2026-11-12T08:00:00+07:00',
  transaction_type: 'CREDIT',
  transaction_category: 'DONATION',
  amount: 500000,
  description: 'Donasi dari 081234567890 / a@b.com',
  account_alias: '0012-01-098765-50-2',
  source: 'GMAIL_AUTO'
};

const testDefaultOff = createNotificationSandbox({ APP_ENV: 'TEST' });
const testDefaultResult = testDefaultOff.sandbox.NotificationService.notifyTestTransactionSummary(sampleTx, 'TEST');
assert(testDefaultResult.success === false, 'TEST test-notification is OFF by default');
assert(testDefaultResult.reason === 'TEST_NOTIFICATIONS_DISABLED', 'Default OFF reason is TEST_NOTIFICATIONS_DISABLED');
assert(testDefaultOff.sent.length === 0, 'Default OFF sends no email');

const stagingDefaultOff = createNotificationSandbox({ APP_ENV: 'STAGING' });
const stagingDefaultResult = stagingDefaultOff.sandbox.NotificationService.notifyTestTransactionSummary(sampleTx, 'STAGING');
assert(stagingDefaultResult.success === false, 'STAGING test-notification is OFF by default');
assert(stagingDefaultOff.sent.length === 0, 'STAGING default OFF sends no email');

const enabledNotTrue = createNotificationSandbox({
  APP_ENV: 'TEST',
  ENABLE_TEST_EMAIL_NOTIFICATIONS: 'yes',
  TEST_NOTIFICATION_EMAIL: 'user@test.example'
});
const enabledNotTrueResult = enabledNotTrue.sandbox.NotificationService.notifyTestTransactionSummary(sampleTx, 'TEST');
assert(enabledNotTrueResult.success === false, 'ENABLE_TEST_EMAIL_NOTIFICATIONS="yes" is not explicit true');
assert(enabledNotTrue.sent.length === 0, 'Non-explicit opt-in sends no email');

const missingRecipient = createNotificationSandbox({
  APP_ENV: 'TEST',
  ENABLE_TEST_EMAIL_NOTIFICATIONS: 'true'
});
const missingRecipientResult = missingRecipient.sandbox.NotificationService.notifyTestTransactionSummary(sampleTx, 'TEST');
assert(missingRecipientResult.success === false, 'Missing TEST_NOTIFICATION_EMAIL is rejected');
assert(missingRecipientResult.reason === 'TEST_NOTIFICATION_EMAIL not configured', 'Missing recipient reason is explicit');
assert(missingRecipient.sent.length === 0, 'Missing recipient sends no email');

const optInTest = createNotificationSandbox({
  APP_ENV: 'TEST',
  ENABLE_TEST_EMAIL_NOTIFICATIONS: 'true',
  TEST_NOTIFICATION_EMAIL: 'user@test.example'
});
const optInTestResult = optInTest.sandbox.NotificationService.notifyTestTransactionSummary(
  sampleTx, 'TEST', 'attacker@evil.example'
);
assert(optInTestResult.success === true, 'TEST opt-in sends a test summary');
assert(optInTest.sent.length === 1, 'TEST opt-in sends exactly one email');
assert(optInTest.sent[0].to === 'user@test.example', 'Test notification goes ONLY to TEST_NOTIFICATION_EMAIL');
assert(optInTest.sent[0].to !== 'attacker@evil.example', 'Third-argument recipient override is ignored');
assert(optInTest.sent[0].subject.includes('[TEST TEST]'), 'Test subject marks TEST environment');
assert(!optInTest.sent[0].body.includes('081234567890'), 'Test body masks phone number');
assert(!optInTest.sent[0].body.includes('a@b.com'), 'Test body masks email address');
assert(!optInTest.sent[0].body.includes('0012-01-098765-50-2'), 'Test body masks full account number');
assert(optInTest.sent[0].body.includes('DONATION'), 'Test body includes transaction category');

const optInStaging = createNotificationSandbox({
  APP_ENV: 'STAGING',
  ENABLE_TEST_EMAIL_NOTIFICATIONS: 'true',
  TEST_NOTIFICATION_EMAIL: 'staging@test.example'
});
const optInStagingResult = optInStaging.sandbox.NotificationService.notifyTestTransactionSummary(sampleTx, 'STAGING');
assert(optInStagingResult.success === true, 'STAGING opt-in sends a test summary');
assert(optInStaging.sent[0].to === 'staging@test.example', 'STAGING recipient is TEST_NOTIFICATION_EMAIL');
assert(optInStaging.sent[0].subject.includes('[TEST STAGING]'), 'Test subject marks STAGING environment');

const multiRecipient = createNotificationSandbox({
  APP_ENV: 'TEST',
  ENABLE_TEST_EMAIL_NOTIFICATIONS: 'true',
  TEST_NOTIFICATION_EMAIL: 'a@test.example,b@test.example'
});
const multiRecipientResult = multiRecipient.sandbox.NotificationService.notifyTestTransactionSummary(sampleTx, 'TEST');
assert(multiRecipientResult.success === false, 'Multi-address TEST_NOTIFICATION_EMAIL is rejected');
assert(multiRecipient.sent.length === 0, 'Multi-address recipient sends no email');

const productionTestPath = createNotificationSandbox({
  APP_ENV: 'PRODUCTION',
  ENABLE_TEST_EMAIL_NOTIFICATIONS: 'true',
  TEST_NOTIFICATION_EMAIL: 'user@test.example'
});
const productionTestPathResult = productionTestPath.sandbox.NotificationService.notifyTestTransactionSummary(sampleTx, 'PRODUCTION');
assert(productionTestPathResult.success === false, 'Test notification path is prohibited in PRODUCTION');
assert(productionTestPathResult.reason === 'ENVIRONMENT_PROHIBITED', 'PRODUCTION test path reason is ENVIRONMENT_PROHIBITED');
assert(productionTestPath.sent.length === 0, 'PRODUCTION test path sends no email');

const missingEnv = createNotificationSandbox({
  ENABLE_TEST_EMAIL_NOTIFICATIONS: 'true',
  TEST_NOTIFICATION_EMAIL: 'user@test.example'
});
const missingEnvResult = missingEnv.sandbox.NotificationService.notifyTestTransactionSummary(sampleTx, '');
assert(missingEnvResult.success === false, 'Missing APP_ENV fails closed for test notification');
assert(missingEnvResult.reason === 'FAIL_CLOSED_MISSING_ENV', 'Missing APP_ENV reason is FAIL_CLOSED_MISSING_ENV');
assert(missingEnv.sent.length === 0, 'Missing APP_ENV sends no email');

const testOperational = createNotificationSandbox({
  APP_ENV: 'TEST',
  MANAGEMENT_EMAILS: 'mgmt@example.com'
});
const testOperationalResult = testOperational.sandbox.NotificationService.notifyIncomingDonation(sampleTx, 'TEST');
assert(testOperationalResult.success === false, 'Operational notification is prohibited in TEST');
assert(testOperationalResult.reason === 'ENVIRONMENT_PROHIBITED', 'TEST operational notification reason is ENVIRONMENT_PROHIBITED');
assert(testOperational.sent.length === 0, 'TEST operational notification sends no email');

const productionOperational = createNotificationSandbox({
  APP_ENV: 'PRODUCTION',
  MANAGEMENT_EMAILS: 'mgmt@example.com'
});
const productionOperationalResult = productionOperational.sandbox.NotificationService.notifyIncomingDonation(sampleTx, 'PRODUCTION');
assert(productionOperationalResult.success === true, 'Operational notification still works in PRODUCTION');
assert(productionOperational.sent.length === 1, 'PRODUCTION operational notification sends one email');
assert(productionOperational.sent[0].to === 'mgmt@example.com', 'Operational email goes to MANAGEMENT_EMAILS');
assert(productionOperational.sent[0].subject.includes('[DONASI BARU]'), 'Operational subject keeps [DONASI BARU] marker');
assert(!productionOperational.sent[0].body.includes('081234567890'), 'Operational body masks phone number');

// ============================================================================
// SUITE 7: DASHBOARD DONATION GATE
// ============================================================================
console.log('\n======================================================');
console.log('🧪 SUITE 7: DASHBOARD DONATION CATEGORY GATE');
console.log('======================================================');

assert(parserSandbox.isDonationTransaction({ transaction_category: 'DONATION' }) === true, 'isDonationTransaction true only for DONATION');
assert(parserSandbox.isDonationTransaction({ transaction_category: 'TRANSFER_IN' }) === false, 'TRANSFER_IN CREDIT is not counted as donation');
assert(parserSandbox.isDonationTransaction({ transaction_category: 'PURCHASE' }) === false, 'PURCHASE is not counted as donation');
assert(parserSandbox.isDonationTransaction({}) === false, 'Missing category is not counted as donation');

// ============================================================================
// SUITE 8: PARSER READINESS (EXPERIMENTAL)
// ============================================================================
console.log('\n======================================================');
console.log('🧪 SUITE 8: PARSER READINESS STATUS');
console.log('======================================================');

const bankKeys = Object.keys(CONFIG.BANKS);
assert(bankKeys.length === 6, 'Exactly 6 bank parsers are registered');
assert(bankKeys.every(k => CONFIG.BANKS[k].parserReadiness === 'EXPERIMENTAL'), 'All parsers remain EXPERIMENTAL without verified real fixtures');
assert(bankKeys.every(k => CONFIG.BANKS[k].realFixtureCount === 0), 'All parsers report realFixtureCount 0 (no fake real fixtures)');

// ============================================================================
// SUITE 9: SEC-06 ORIGIN CONFIGURATION
// ============================================================================
console.log('\n======================================================');
console.log('🧪 SUITE 9: SEC-06 STAGING ORIGIN REMEDIATION');
console.log('======================================================');

const STAGING_ORIGIN = 'https://ika-donasi-staging.netlify.app';
const OLD_STAGING_ORIGIN = 'https://donation-monitoring-system.netlify.app';
const PRODUCTION_ORIGIN = 'https://donasi.ikaupi.org';

process.env.URL = STAGING_ORIGIN;
delete process.env.ALLOWED_ORIGINS;

const security = require('../netlify/functions/lib/security');

assert(security.DEFAULT_ALLOWED_ORIGINS.includes(STAGING_ORIGIN), 'security.js default allowlist includes canonical staging origin');
assert(!security.DEFAULT_ALLOWED_ORIGINS.includes(OLD_STAGING_ORIGIN), 'security.js no longer trusts the old staging origin');
assert(security.DEFAULT_ALLOWED_ORIGINS.includes(PRODUCTION_ORIGIN), 'security.js keeps the production origin');

assert(security.isAllowedOrigin(STAGING_ORIGIN) === true, 'isAllowedOrigin accepts canonical staging origin');
assert(security.isAllowedOrigin(OLD_STAGING_ORIGIN) === false, 'isAllowedOrigin rejects old staging origin');
assert(security.isAllowedOrigin('https://evil.example') === false, 'isAllowedOrigin rejects untrusted origin');

const corsAllowed = security.getCorsHeaders({ headers: { origin: STAGING_ORIGIN } });
assert(corsAllowed['Access-Control-Allow-Origin'] === STAGING_ORIGIN, 'CORS returns explicit matched staging origin');
assert(corsAllowed['Access-Control-Allow-Credentials'] === 'true', 'CORS enables credentials for allowed origin');
assert(!String(corsAllowed['Access-Control-Allow-Origin']).includes('*'), 'CORS never uses wildcard');

const corsDisallowed = security.getCorsHeaders({ headers: { origin: 'https://evil.example' } });
assert(!corsDisallowed['Access-Control-Allow-Origin'], 'CORS omits ACAO for untrusted origin');

const corsNoOrigin = security.getCorsHeaders({ headers: {} });
assert(corsNoOrigin['Access-Control-Allow-Origin'] === STAGING_ORIGIN, 'CORS fallback uses trusted URL origin');
assert(!String(corsNoOrigin['Access-Control-Allow-Origin']).includes('*'), 'CORS fallback never uses wildcard');

const envExample = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');
assert(envExample.includes(STAGING_ORIGIN), '.env.example references canonical staging origin');
assert(!envExample.includes(OLD_STAGING_ORIGIN), '.env.example no longer references old staging origin');
assert(envExample.includes('ALLOWED_ORIGINS='), '.env.example documents ALLOWED_ORIGINS');

const adrDoc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'product', 'adr-003-auth-and-rbac.md'), 'utf8');
assert(adrDoc.includes(STAGING_ORIGIN), 'ADR-003 references canonical staging origin');
assert(!adrDoc.includes(OLD_STAGING_ORIGIN), 'ADR-003 no longer references old staging origin');
assert(adrDoc.includes('ALLOWED_ORIGINS'), 'ADR-003 documents ALLOWED_ORIGINS');

const securityReview = fs.readFileSync(path.join(__dirname, '..', 'docs', 'product', 'security-review.md'), 'utf8');
assert(securityReview.includes(STAGING_ORIGIN), 'Security review references canonical staging origin');
assert(!securityReview.includes(OLD_STAGING_ORIGIN), 'Security review no longer references old staging origin');

const stagingGuide = fs.readFileSync(path.join(__dirname, '..', 'docs', 'product', 'staging-setup-guide.md'), 'utf8');
assert(stagingGuide.includes(STAGING_ORIGIN), 'Staging guide references canonical staging origin');
assert(stagingGuide.includes('ALLOWED_ORIGINS'), 'Staging guide documents ALLOWED_ORIGINS');

const apiProxySource = fs.readFileSync(path.join(__dirname, '..', 'netlify', 'functions', 'api-proxy.js'), 'utf8');
assert(!apiProxySource.includes("process.env.URL || '*'"), 'api-proxy.js has no wildcard CORS fallback');

// ============================================================================
// SUMMARY
// ============================================================================
console.log('\n======================================================');
console.log(`🏁 MILESTONE 3.5.4 SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

if (failed > 0) {
  process.exit(1);
}
