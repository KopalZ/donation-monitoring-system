/**
 * ============================================================================
 * test_deduplication.js - Test persistent deduplication logic
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const store = {
  transactions: []
};

const sandbox = {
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
};

vm.createContext(sandbox);

function loadGs(filename) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', filename), 'utf8');
  vm.runInContext(code, sandbox);
}

loadGs('Config.gs');

// Implement in-memory mock of SpreadsheetService
sandbox.SpreadsheetService = {
  transactionExists: function(txId) {
    return store.transactions.some(t => t.transaction_id === txId);
  },
  messageExists: function(msgId) {
    return store.transactions.some(t => t.source_message_id === msgId);
  },
  saveTransaction: function(tx) {
    store.transactions.push({ ...tx });
    return { success: true, transaction_id: tx.transaction_id };
  },
  logProcessing: function(entry) {
    return { success: true };
  }
};

loadGs('TransactionService.gs');

const TransactionService = sandbox.TransactionService;

let pass = 0;
let fail = 0;
function test(name, cond) {
  if (cond) {
    console.log(`  \x1b[32m✔ PASS:\x1b[0m ${name}`);
    pass++;
  } else {
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${name}`);
    fail++;
  }
}

console.log('\n======================================================');
console.log('🧪 SUITE: DEDUPLICATION & IDEMPOTENCY VERIFICATION');
console.log('======================================================');

// 1. First time insert
const tx1 = {
  bank: 'BCA',
  transaction_id: 'BCA-DUP-001',
  transaction_type: 'CREDIT',
  amount: 500000,
  description: 'First attempt',
  source_message_id: 'msg_001'
};
const res1 = TransactionService.processTransaction(tx1, 'WEBHOOK');
test('First insert succeeds (duplicate = false)', res1.success === true && res1.duplicate === false);
test('Processing status is PROCESSED', res1.processing_status === 'PROCESSED');

// 2. Duplicate transaction_id
const tx2 = {
  bank: 'BCA',
  transaction_id: 'BCA-DUP-001',
  transaction_type: 'CREDIT',
  amount: 500000,
  description: 'Second attempt with same ID',
  source_message_id: 'msg_002'
};
const res2 = TransactionService.processTransaction(tx2, 'WEBHOOK');
test('Duplicate transaction_id is detected (duplicate = true)', res2.duplicate === true);
test('Duplicate status is DUPLICATE', res2.processing_status === 'DUPLICATE');

// 3. Duplicate source_message_id
const tx3 = {
  bank: 'Mandiri',
  transaction_id: 'MDR-DIFF-003',
  transaction_type: 'CREDIT',
  amount: 750000,
  description: 'Different ID but already processed Gmail message ID',
  source_message_id: 'msg_001'
};
const res3 = TransactionService.processTransaction(tx3, 'GMAIL_AUTO');
test('Duplicate source_message_id is detected (duplicate = true)', res3.duplicate === true);
test('Store contains exactly 1 recorded transaction', store.transactions.length === 1);

console.log('\n======================================================');
console.log(`🏁 DEDUPLICATION SUMMARY: ${pass} PASSED, ${fail} FAILED`);
console.log('======================================================\n');

if (fail > 0) process.exit(1);

