/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * run_tests.js - Automated Unit Tests for Bank Parsers & Context Classification
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const synthDir = path.join(__dirname, 'sample_bank_emails', 'synthetic');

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
loadGs('BankParsers.gs');
loadGs('TransactionService.gs');

const BankParsers = sandbox.BankParsers;
const TransactionService = sandbox.TransactionService;
const CONFIG = sandbox.CONFIG;

let passed = 0;
let failed = 0;

function assert(cond, name, extra = '') {
  if (cond) {
    console.log(`  \x1b[32m✔ PASS:\x1b[0m ${name}`);
    passed++;
  } else {
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${name} ${extra ? '-> ' + extra : ''}`);
    failed++;
  }
}

console.log('\n======================================================');
console.log('🧪 SUITE 1: BANK JAGO NOTIFICATION PARSING (SYNTHETIC)');
console.log('======================================================');

// 1. Bank Jago Credit
const jagoCreditEmail = fs.readFileSync(path.join(synthDir, 'jago_credit_synthetic.txt'), 'utf8');
const jagoCreditParsed = BankParsers.parseBankEmail('notifikasi@bankjago.id', 'Kamu menerima uang Rp 500.000', jagoCreditEmail);
assert(jagoCreditParsed.bank === 'Bank Jago', 'Jago Credit: Identifikasi Bank Jago');
assert(jagoCreditParsed.classification === 'TRANSACTION_SUCCESS', 'Jago Credit: Klasifikasi TRANSACTION_SUCCESS');
assert(jagoCreditParsed.transaction_type === 'CREDIT', 'Jago Credit: Tipe mutasi CREDIT');
assert(jagoCreditParsed.amount === 500000, 'Jago Credit: Ekstraksi nominal Rp 500.000', `got ${jagoCreditParsed.amount}`);
assert(jagoCreditParsed.account_alias.includes('JAGO-1021***881'), 'Jago Credit: Nomor kantong/rekening disamarkan');

// 2. Bank Jago Debit
const jagoDebitEmail = fs.readFileSync(path.join(synthDir, 'jago_debit_synthetic.txt'), 'utf8');
const jagoDebitParsed = BankParsers.parseBankEmail('notifikasi@bankjago.id', 'Transfer berhasil', jagoDebitEmail);
assert(jagoDebitParsed.bank === 'Bank Jago', 'Jago Debit: Identifikasi Bank Jago');
assert(jagoDebitParsed.classification === 'TRANSACTION_SUCCESS', 'Jago Debit: Klasifikasi TRANSACTION_SUCCESS');
assert(jagoDebitParsed.transaction_type === 'DEBIT', 'Jago Debit: Tipe mutasi DEBIT');
assert(jagoDebitParsed.amount === 1500000, 'Jago Debit: Ekstraksi nominal Rp 1.500.000');

// 3. Bank Jago Failed Transaction
const jagoFailedEmail = fs.readFileSync(path.join(synthDir, 'jago_failed_synthetic.txt'), 'utf8');
const jagoFailedParsed = BankParsers.parseBankEmail('notifikasi@bankjago.id', 'Transaksi gagal diproses', jagoFailedEmail);
assert(jagoFailedParsed.classification === 'TRANSACTION_FAILED', 'Jago Failed: Klasifikasi TRANSACTION_FAILED (Bukan transaksi sukses)');
assert(jagoFailedParsed.status === 'FAILED', 'Jago Failed: Status pemrosesan FAILED');

// 4. Bank Jago Non-Transaction Promo
const jagoPromoEmail = fs.readFileSync(path.join(synthDir, 'jago_promo_nontransaction_synthetic.txt'), 'utf8');
const jagoPromoParsed = BankParsers.parseBankEmail('promo@bankjago.id', 'Promo cashback 50%', jagoPromoEmail);
assert(jagoPromoParsed.classification === 'NON_TRANSACTION', 'Jago Promo: Klasifikasi NON_TRANSACTION');
assert(jagoPromoParsed.status === 'IGNORED', 'Jago Promo: Status IGNORED (Tidak dicatat sebagai donasi)');

console.log('\n======================================================');
console.log('🧪 SUITE 2: BRI NOTIFICATION PARSING (SYNTHETIC)');
console.log('======================================================');

// 1. BRI Credit
const briCreditEmail = fs.readFileSync(path.join(synthDir, 'bri_credit_synthetic.txt'), 'utf8');
const briCreditParsed = BankParsers.parseBankEmail('brimo@bri.co.id', 'Notifikasi Transaksi BRImo', briCreditEmail);
assert(briCreditParsed.bank === 'BRI', 'BRI Credit: Identifikasi Bank BRI');
assert(briCreditParsed.classification === 'TRANSACTION_SUCCESS', 'BRI Credit: Klasifikasi TRANSACTION_SUCCESS');
assert(briCreditParsed.transaction_type === 'CREDIT', 'BRI Credit: Tipe mutasi CREDIT');
assert(briCreditParsed.amount === 300000, 'BRI Credit: Ekstraksi nominal Rp 300.000', `got ${briCreditParsed.amount}`);
assert(briCreditParsed.account_alias.includes('BRI-0012***502'), 'BRI Credit: Nomor rekening disamarkan');

// 2. BRI Debit
const briDebitEmail = fs.readFileSync(path.join(synthDir, 'bri_debit_synthetic.txt'), 'utf8');
const briDebitParsed = BankParsers.parseBankEmail('brimo@bri.co.id', 'Notifikasi Transaksi BRImo', briDebitEmail);
assert(briDebitParsed.bank === 'BRI', 'BRI Debit: Identifikasi Bank BRI');
assert(briDebitParsed.classification === 'TRANSACTION_SUCCESS', 'BRI Debit: Klasifikasi TRANSACTION_SUCCESS');
assert(briDebitParsed.transaction_type === 'DEBIT', 'BRI Debit: Tipe mutasi DEBIT');
assert(briDebitParsed.amount === 1000000, 'BRI Debit: Ekstraksi nominal Rp 1.000.000');

// 3. BRI Failed Transaction
const briFailedEmail = fs.readFileSync(path.join(synthDir, 'bri_failed_synthetic.txt'), 'utf8');
const briFailedParsed = BankParsers.parseBankEmail('brimo@bri.co.id', 'Transaksi gagal diproses', briFailedEmail);
assert(briFailedParsed.classification === 'TRANSACTION_FAILED', 'BRI Failed: Klasifikasi TRANSACTION_FAILED');
assert(briFailedParsed.status === 'FAILED', 'BRI Failed: Status pemrosesan FAILED');

// 4. BRI Non-Transaction Promo
const briPromoEmail = fs.readFileSync(path.join(synthDir, 'bri_promo_nontransaction_synthetic.txt'), 'utf8');
const briPromoParsed = BankParsers.parseBankEmail('info@bri.co.id', 'Promo Hari Pahlawan - Buka Deposito BRImo Bunga Spesial', briPromoEmail);
assert(briPromoParsed.classification === 'NON_TRANSACTION', 'BRI Promo: Klasifikasi NON_TRANSACTION');
assert(briPromoParsed.status === 'IGNORED', 'BRI Promo: Status pemrosesan IGNORED');

console.log('\n======================================================');
console.log('🧪 SUITE 3: OTHER BANKS EXPERIMENTAL PARSERS');
console.log('======================================================');

// BCA Credit
const bcaEmail = fs.readFileSync(path.join(synthDir, 'bca_credit_synthetic.txt'), 'utf8');
const bcaParsed = BankParsers.parseBankEmail('e-rate@bca.co.id', 'Transaksi BCA', bcaEmail);
assert(bcaParsed.bank === 'BCA' && bcaParsed.amount === 500000, 'BCA Credit: Berhasil diparsing');

// Mandiri Credit
const mdrEmail = fs.readFileSync(path.join(synthDir, 'mandiri_credit_synthetic.txt'), 'utf8');
const mdrParsed = BankParsers.parseBankEmail('noreply@bankmandiri.co.id', 'Pemberitahuan Mandiri', mdrEmail);
assert(mdrParsed.bank === 'Mandiri' && mdrParsed.amount === 1250000, 'Mandiri Credit: Berhasil diparsing');

// BNI Credit
const bniEmail = fs.readFileSync(path.join(synthDir, 'bni_credit_synthetic.txt'), 'utf8');
const bniParsed = BankParsers.parseBankEmail('notifikasi@bni.co.id', 'Notifikasi BNI', bniEmail);
assert(bniParsed.bank === 'BNI' && bniParsed.amount === 750000, 'BNI Credit: Berhasil diparsing');

// BSI Credit
const bsiEmail = fs.readFileSync(path.join(synthDir, 'bsi_credit_synthetic.txt'), 'utf8');
const bsiParsed = BankParsers.parseBankEmail('notifikasi@bsi.co.id', 'Notifikasi BSI', bsiEmail);
assert(bsiParsed.bank === 'BSI' && bsiParsed.amount === 2000000, 'BSI Credit: Berhasil diparsing');

// Unknown format
const unkEmail = fs.readFileSync(path.join(synthDir, 'unknown_format_synthetic.txt'), 'utf8');
const unkParsed = BankParsers.parseBankEmail('merchant@promo.com', 'Penawaran Spesial', unkEmail);
assert(unkParsed.classification === 'NON_TRANSACTION' || unkParsed.classification === 'UNRECOGNIZED_FORMAT', 'Unknown Format: Ditandai aman tanpa menebak transaksi');

console.log('\n======================================================');
console.log('🧪 SUITE 4: WEBHOOK & TRANSACTION VALIDATION');
console.log('======================================================');

const validPayload = {
  bank: 'Bank Jago',
  transaction_id: 'JAGO-TEST-001',
  transaction_type: 'CREDIT',
  amount: 250000,
  description: 'DONASI ALUMNI VIA JAGO',
  transaction_date: '2026-11-10T19:30:00'
};
assert(TransactionService.validateTransactionPayload(validPayload).valid === true, 'Validation: Bank Jago payload valid');

const negPayload = { ...validPayload, amount: -1000 };
assert(TransactionService.validateTransactionPayload(negPayload).valid === false, 'Validation: Nominal negatif ditolak');

const zeroPayload = { ...validPayload, amount: 0 };
assert(TransactionService.validateTransactionPayload(zeroPayload).valid === false, 'Validation: Nominal nol ditolak');

const invalidBank = { ...validPayload, bank: 'BANK_TIDAK_TERDAFTAR' };
assert(TransactionService.validateTransactionPayload(invalidBank).valid === false, 'Validation: Bank tidak terdaftar ditolak');

console.log('\n======================================================');
console.log(`🏁 TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

if (failed > 0) process.exit(1);
