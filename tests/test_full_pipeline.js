/**
 * ============================================================================
 * test_full_pipeline.js - End-to-End Simulation Pipeline Test
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const synthDir = path.join(__dirname, 'sample_bank_emails', 'synthetic');

// In-memory Database Store
const mockDatabase = {
  transactions: [],
  dailySummary: {},
  logs: []
};

const sandbox = {
  console: console,
  Logger: { log: (...args) => {} },
  Date: Date,
  Math: Math,
  String: String,
  Number: Number,
  parseFloat: parseFloat,
  parseInt: parseInt,
  isNaN: isNaN,
  JSON: JSON,
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (key) => {
        if (key === 'MANAGEMENT_EMAILS') return 'pengurus-test@example.com';
        if (key === 'WEBHOOK_SECRET_KEY') return 'test_secret_123';
        if (key === 'APP_ENV') return sandbox.currentEnv || 'TEST';
        return null;
      }
    })
  },
  SpreadsheetApp: {},
  MailApp: {
    sendEmail: function(opt) {
      mockDatabase.sentEmails = mockDatabase.sentEmails || [];
      mockDatabase.sentEmails.push(opt);
    }
  }
};

vm.createContext(sandbox);

function loadGs(filename) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', filename), 'utf8');
  vm.runInContext(code, sandbox);
}

loadGs('Config.gs');

// Implement full SpreadsheetService mock reflecting business logic
sandbox.SpreadsheetService = {
  transactionExists: function(txId) {
    return mockDatabase.transactions.some(t => t.transaction_id === txId);
  },
  messageExists: function(msgId) {
    return mockDatabase.transactions.some(t => t.source_message_id === msgId);
  },
  saveTransaction: function(tx) {
    mockDatabase.transactions.push({ ...tx });
    
    // Update daily summary
    const dateStr = (tx.transaction_date || new Date().toISOString()).split('T')[0];
    if (!mockDatabase.dailySummary[dateStr]) {
      mockDatabase.dailySummary[dateStr] = { count: 0, incoming: 0, outgoing: 0, net: 0 };
    }
    const isCredit = tx.transaction_type === 'CREDIT';
    mockDatabase.dailySummary[dateStr].count++;
    if (isCredit) {
      mockDatabase.dailySummary[dateStr].incoming += Number(tx.amount);
    } else {
      mockDatabase.dailySummary[dateStr].outgoing += Number(tx.amount);
    }
    mockDatabase.dailySummary[dateStr].net = mockDatabase.dailySummary[dateStr].incoming - mockDatabase.dailySummary[dateStr].outgoing;

    return { success: true, transaction_id: tx.transaction_id };
  },
  logProcessing: function(entry) {
    mockDatabase.logs.push({ ...entry });
    return { success: true, log_id: 'LOG-' + Date.now() };
  },
  getTransactions: function(opt) {
    let list = [...mockDatabase.transactions];
    if (opt && opt.bank && opt.bank !== 'ALL') {
      list = list.filter(t => t.bank.toUpperCase() === opt.bank.toUpperCase());
    }
    return list;
  },
  updateTransactionStatus: function(txId, newStatus) {
    const item = mockDatabase.transactions.find(t => t.transaction_id === txId);
    if (item) {
      item.verification_status = newStatus;
      return { success: true, transaction_id: txId, new_status: newStatus };
    }
    return { success: false, message: 'Not found' };
  },
  getDashboardSummary: function() {
    let totalAcc = 0;
    let bankBreakdown = { BRI: 0, JAGO: 0, BCA: 0, Mandiri: 0, BNI: 0, BSI: 0, OTHER: 0 };
    let statusCounts = { UNVERIFIED: 0, VERIFIED: 0, NEEDS_REVIEW: 0, REJECTED: 0 };

    mockDatabase.transactions.forEach(tx => {
      const isCredit = tx.transaction_type === 'CREDIT';
      if (statusCounts[tx.verification_status] !== undefined) statusCounts[tx.verification_status]++;
      if (isCredit && tx.verification_status !== 'REJECTED') {
        totalAcc += Number(tx.amount);
        const b = (tx.bank || '').toUpperCase();
        if (b.indexOf('JAGO') !== -1) bankBreakdown.JAGO += Number(tx.amount);
        else if (bankBreakdown[b] !== undefined) bankBreakdown[b] += Number(tx.amount);
        else bankBreakdown.OTHER += Number(tx.amount);
      }
    });

    return {
      organization: 'Pengelola Beasiswa Ikatan Alumni UPI',
      environment: 'TEST',
      timestamp: new Date().toISOString(),
      kpi: {
        total_accumulated_donations: totalAcc,
        donations_today: totalAcc,
        total_incoming_transactions: mockDatabase.transactions.filter(t => t.transaction_type === 'CREDIT').length,
        status_counts: statusCounts
      },
      donations_by_bank: bankBreakdown,
      recent_transactions: mockDatabase.transactions.slice(0, 10)
    };
  },
  getPublicAggregateStats: function() {
    const summary = this.getDashboardSummary();
    return {
      organization: summary.organization,
      environment: summary.environment,
      updated_at: summary.timestamp,
      total_accumulated_donations: summary.kpi.total_accumulated_donations,
      donations_by_bank: summary.donations_by_bank
    };
  }
};

loadGs('BankParsers.gs');
loadGs('NotificationService.gs');
loadGs('TransactionService.gs');
loadGs('WebhookService.gs');
loadGs('Code.gs');

const TransactionService = sandbox.TransactionService;
const WebhookService = sandbox.WebhookService;
const BankParsers = sandbox.BankParsers;
const SpreadsheetService = sandbox.SpreadsheetService;

let pass = 0;
let fail = 0;
function test(name, condition, extra = '') {
  if (condition) {
    console.log(`  \x1b[32m✔ PASS:\x1b[0m ${name}`);
    pass++;
  } else {
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${name} ${extra ? '-> ' + extra : ''}`);
    fail++;
  }
}

console.log('\n======================================================');
console.log('🚀 PIPELINE TEST 1: EMAIL EXTRACTION & PROCESSING (TEST ENV)');
console.log('======================================================');

const sampleFiles = [
  { bank: 'Bank Jago', file: 'jago_credit_synthetic.txt', sender: 'notifikasi@bankjago.id', subject: 'Uang Masuk Jago' },
  { bank: 'BRI', file: 'bri_credit_synthetic.txt', sender: 'brimo@bri.co.id', subject: 'Notifikasi BRImo' },
  { bank: 'BCA', file: 'bca_credit_synthetic.txt', sender: 'e-rate@bca.co.id', subject: 'Transaksi BCA' },
  { bank: 'Mandiri', file: 'mandiri_credit_synthetic.txt', sender: 'noreply@bankmandiri.co.id', subject: 'Pemberitahuan Mandiri' },
  { bank: 'BNI', file: 'bni_credit_synthetic.txt', sender: 'notifikasi@bni.co.id', subject: 'Notifikasi BNI' },
  { bank: 'BSI', file: 'bsi_credit_synthetic.txt', sender: 'notifikasi@bsi.co.id', subject: 'Notifikasi BSI' },
  { bank: 'BCA', file: 'bca_debit_synthetic.txt', sender: 'e-rate@bca.co.id', subject: 'Transaksi Keluar BCA' }
];

sampleFiles.forEach((item, idx) => {
  const content = fs.readFileSync(path.join(synthDir, item.file), 'utf8');
  const parsed = BankParsers.parseBankEmail(item.sender, item.subject, content);
  
  const processRes = TransactionService.processTransaction({
    transaction_id: parsed.transaction_id,
    bank: parsed.bank,
    transaction_date: parsed.transaction_date,
    transaction_type: parsed.transaction_type,
    amount: parsed.amount,
    description: parsed.description,
    account_alias: parsed.account_alias,
    source: 'GMAIL_AUTO',
    source_message_id: 'gmail_msg_pipe_' + idx
  }, 'GMAIL_AUTO', 'TEST');

  test(`Processed ${item.bank} (${item.file}) successfully`, processRes.success === true && processRes.duplicate === false);
});

test('Total transactions in database is 7 (6 credit, 1 debit)', mockDatabase.transactions.length === 7);
test('Processing Logs recorded entries for all processed transactions', mockDatabase.logs.length === 7);

console.log('\n======================================================');
console.log('🚀 PIPELINE TEST 2: RE-RUN DEDUPLICATION IDEMPOTENCY');
console.log('======================================================');

// Try re-processing the exact same batch
sampleFiles.forEach((item, idx) => {
  const content = fs.readFileSync(path.join(synthDir, item.file), 'utf8');
  const parsed = BankParsers.parseBankEmail(item.sender, item.subject, content);
  
  const reProcessRes = TransactionService.processTransaction({
    transaction_id: parsed.transaction_id,
    bank: parsed.bank,
    transaction_date: parsed.transaction_date,
    transaction_type: parsed.transaction_type,
    amount: parsed.amount,
    description: parsed.description,
    account_alias: parsed.account_alias,
    source: 'GMAIL_AUTO',
    source_message_id: 'gmail_msg_pipe_' + idx
  }, 'GMAIL_AUTO', 'TEST');

  test(`Deduplication prevented duplicate for ${item.file}`, reProcessRes.duplicate === true);
});

test('Database count remains strictly 7 after re-run', mockDatabase.transactions.length === 7);

console.log('\n======================================================');
console.log('🚀 PIPELINE TEST 3: WEBHOOK ENDPOINT (POST /webhook/bank)');
console.log('======================================================');

// 1. Authorized Valid Webhook for Bank Jago
const webhookEvent = {
  parameter: { action: 'webhook', key: 'test_secret_123' },
  postData: {
    contents: JSON.stringify({
      bank: 'Bank Jago',
      transaction_id: 'WH-JAGO-991',
      transaction_type: 'CREDIT',
      amount: 1000000,
      description: 'DONASI ALUMNI VIA JAGO WEBHOOK',
      transaction_date: '2026-11-10T19:30:00'
    })
  }
};
const whRes = WebhookService.handleBankWebhook(webhookEvent);
test('Webhook returns HTTP 201 Created', whRes.status === 201);
test('Transaction count increased to 8', mockDatabase.transactions.length === 8);

// 2. Duplicate Webhook
const whDupRes = WebhookService.handleBankWebhook(webhookEvent);
test('Duplicate Webhook returns HTTP 409 Conflict', whDupRes.status === 409);
test('Duplicate message received', whDupRes.body.duplicate === true);

// 3. Unauthorized Webhook
const unauthEvent = {
  parameter: { action: 'webhook', key: 'WRONG_SECRET' },
  postData: { contents: JSON.stringify({ bank: 'Bank Jago', amount: 500000 }) }
};
const unauthRes = WebhookService.handleBankWebhook(unauthEvent);
test('Unauthorized Webhook returns HTTP 401', unauthRes.status === 401);

// 4. Invalid Amount Webhook
const badAmountEvent = {
  parameter: { action: 'webhook', key: 'test_secret_123' },
  postData: { contents: JSON.stringify({ bank: 'Bank Jago', amount: -500, transaction_type: 'CREDIT' }) }
};
const badAmountRes = WebhookService.handleBankWebhook(badAmountEvent);
test('Invalid amount returns HTTP 400 Bad Request', badAmountRes.status === 400);

console.log('\n======================================================');
console.log('🚀 PIPELINE TEST 4: AUDIT RECONCILIATION & AGGREGATIONS');
console.log('======================================================');

// Reconcile status of first transaction
const reconRes = SpreadsheetService.updateTransactionStatus(mockDatabase.transactions[0].transaction_id, 'VERIFIED');
test('Reconciliation update succeeds', reconRes.success === true);
test('First transaction status is now VERIFIED', mockDatabase.transactions[0].verification_status === 'VERIFIED');

// Compute summary
const summary = SpreadsheetService.getDashboardSummary();
// Incoming: Jago(500k) + BRI(300k) + BCA(500k) + MDR(1250k) + BNI(750k) + BSI(2000k) + WH_Jago(1000k) = 6,300,000 IDR
test('Accumulated credit total is Rp 6.300.000', summary.kpi.total_accumulated_donations === 6300000, `got ${summary.kpi.total_accumulated_donations}`);
test('JAGO breakdown is Rp 1.500.000 (500k + 1000k webhook)', summary.donations_by_bank.JAGO === 1500000, `got ${summary.donations_by_bank.JAGO}`);
test('BRI breakdown is Rp 300.000', summary.donations_by_bank.BRI === 300000);

// Public aggregate stats
const publicStats = SpreadsheetService.getPublicAggregateStats();
test('Public stats does not contain raw transactions list', publicStats.recent_transactions === undefined);
test('Public stats contains total donation figure', publicStats.total_accumulated_donations === 6300000);

console.log('\n======================================================');
console.log('🚀 PIPELINE TEST 5: NOTIFICATION EMAIL CONDITIONS');
console.log('======================================================');

// 5a. CREDIT transaction sends exactly one notification email in PRODUCTION.
sandbox.currentEnv = 'PRODUCTION';
const sentBeforeCredit = (mockDatabase.sentEmails || []).length;
const notifCreditRes = TransactionService.processTransaction({
  transaction_id: 'NOTIF-CREDIT-001',
  bank: 'BCA',
  transaction_type: 'CREDIT',
  amount: 1000,
  description: 'Uji notifikasi CREDIT',
  transaction_date: '2026-11-11T09:00:00+07:00'
}, 'WEBHOOK_SIMULATION', 'PRODUCTION');
const sentAfterCredit = (mockDatabase.sentEmails || []).length;
test('CREDIT transaction sends exactly one notification email', notifCreditRes.success === true && (sentAfterCredit - sentBeforeCredit) === 1);
const creditEmail = mockDatabase.sentEmails[sentAfterCredit - 1];
test('Notification recipient matches configured MANAGEMENT_EMAILS', creditEmail && creditEmail.to === 'pengurus-test@example.com');
test('Notification subject marks a new donation', creditEmail && creditEmail.subject.indexOf('[DONASI BARU]') !== -1);

// 5b. DEBIT transaction does not send an email.
const sentBeforeDebit = (mockDatabase.sentEmails || []).length;
const notifDebitRes = TransactionService.processTransaction({
  transaction_id: 'NOTIF-DEBIT-001',
  bank: 'BCA',
  transaction_type: 'DEBIT',
  amount: 1000,
  description: 'Uji notifikasi DEBIT',
  transaction_date: '2026-11-11T09:05:00+07:00'
}, 'WEBHOOK_SIMULATION', 'TEST');
const sentAfterDebit = (mockDatabase.sentEmails || []).length;
test('DEBIT transaction does not send notification email', notifDebitRes.success === true && sentAfterDebit === sentBeforeDebit);

// 5c. Duplicate CREDIT transaction does not resend an email.
const sentBeforeDup = (mockDatabase.sentEmails || []).length;
const notifDupRes = TransactionService.processTransaction({
  transaction_id: 'NOTIF-CREDIT-001',
  bank: 'BCA',
  transaction_type: 'CREDIT',
  amount: 1000,
  description: 'Uji notifikasi CREDIT duplikat',
  transaction_date: '2026-11-11T09:10:00+07:00'
}, 'WEBHOOK_SIMULATION', 'TEST');
const sentAfterDup = (mockDatabase.sentEmails || []).length;
test('Duplicate CREDIT transaction does not resend notification', notifDupRes.duplicate === true && sentAfterDup === sentBeforeDup);

// 5d. Non-transaction email does not send an email.
const sentBeforeNonTx = (mockDatabase.sentEmails || []).length;
TransactionService.processTransaction({
  classification: 'NON_TRANSACTION',
  bank: 'BCA',
  source_message_id: 'notif_non_tx_001',
  subject: 'Promo'
}, 'GMAIL_AUTO', 'TEST');
const sentAfterNonTx = (mockDatabase.sentEmails || []).length;
test('NON_TRANSACTION email does not send notification', sentAfterNonTx === sentBeforeNonTx);

// 5e. Failed transaction email does not send an email.
const sentBeforeFailed = (mockDatabase.sentEmails || []).length;
TransactionService.processTransaction({
  classification: 'TRANSACTION_FAILED',
  bank: 'BCA',
  source_message_id: 'notif_failed_001',
  subject: 'Transaksi Gagal'
}, 'GMAIL_AUTO', 'TEST');
const sentAfterFailed = (mockDatabase.sentEmails || []).length;
test('TRANSACTION_FAILED email does not send notification', sentAfterFailed === sentBeforeFailed);

// 5f. Default recipient is empty (fail-safe until configured in Script Properties).
test('Default MANAGEMENT_EMAILS is empty (fail-safe mandatory configuration)', sandbox.CONFIG.DEFAULTS.MANAGEMENT_EMAILS === '');

console.log('\n======================================================');
console.log(`🏁 END-TO-END PIPELINE SUMMARY: ${pass} PASSED, ${fail} FAILED`);
console.log('======================================================\n');

if (fail > 0) process.exit(1);
