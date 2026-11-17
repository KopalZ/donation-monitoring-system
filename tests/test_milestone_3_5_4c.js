/**
 * ============================================================================
 * TEST SUITE: MILESTONE 3.5.4-C — REAL EMAIL FIXTURE VALIDATION (OFFLINE ONLY)
 *
 * Two SANITIZED fixtures built ONLY from the limited field values the user
 * provided for real bank emails (Jago outgoing Rp 11.000 / Warkop Satunggal
 * Rasa / 17 Nov 2026; BRI QRIS Bayar Rp 10.000 / KEDAI MARTEL AGN FOOD /
 * 13 Nov 2026). Sender address, subject, account number, reference number and
 * time were NOT provided, so they are deliberately absent — no values are
 * fabricated.
 *
 * All parsing is offline. No Gmail, Sheets, MailApp, or network access here.
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_DIR = path.join(__dirname, '..', 'apps-script');
const SYNTH_DIR = path.join(__dirname, 'sample_bank_emails', 'synthetic');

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

function loadGs(name) {
  const code = fs.readFileSync(path.join(APP_DIR, name), 'utf8');
  vm.runInContext(code, sandbox);
}

loadGs('Config.gs');
loadGs('BankParsers.gs');

const BankParsers = sandbox.BankParsers;
const CONFIG = sandbox.CONFIG;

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

console.log('\n======================================================');
console.log('🧪 MILESTONE 3.5.4-C: SANITIZED REAL-STYLE FIXTURES (JAGO + BRI)');
console.log('======================================================');

const jagoBody = fs.readFileSync(path.join(SYNTH_DIR, 'jago_debit_merchant_real_style_synthetic.txt'), 'utf8');
const briBody = fs.readFileSync(path.join(SYNTH_DIR, 'bri_qris_bayar_real_style_synthetic.txt'), 'utf8');

// --- Fixture hygiene: only user-provided facts, nothing fabricated ----------
console.log('\n--- Fixture hygiene (no fabricated sender/subject/account/ref) ---');

assert(jagoBody.indexOf('@') === -1, 'Jago fixture tidak mengandung alamat email hasil karangan');
assert(briBody.indexOf('@') === -1, 'BRI fixture tidak mengandung alamat email hasil karangan');
assert(!/pengirim\s*:|subjek\s*:|subject\s*:/i.test(jagoBody), 'Jago fixture tidak memuat label Pengirim/Subject');
assert(!/pengirim\s*:|subjek\s*:|subject\s*:|no\.?\s*rekening\s*:|no\.?\s*ref/i.test(briBody), 'BRI fixture tidak memuat label Pengirim/Subject/Rekening/Ref');
assert(!/\d{6,}/.test(jagoBody.replace(/\./g, '').replace(/Rp\s*/gi, '')), 'Jago fixture tidak menyimpan nomor rekening/PN panjang');
assert(!/\d{6,}/.test(briBody.replace(/\./g, '').replace(/Rp\s*/gi, '')), 'BRI fixture tidak menyimpan nomor rekening/PN panjang');

// --- Suite 1: Bank Jago — transaksi keluar di merchant ----------------------
console.log('\n--- Suite 1: Jago transaksi keluar (Warkop Satunggal Rasa) ---');

const jago1 = BankParsers.parseJagoEmail(jagoBody, '', '');
const jago2 = BankParsers.parseJagoEmail(jagoBody, '', '');

assert(jago1.bank === 'Bank Jago', 'Jago: teridentifikasi Bank Jago');
assert(jago1.classification === 'TRANSACTION_SUCCESS', 'Jago: klasifikasi TRANSACTION_SUCCESS');
assert(jago1.transaction_type === 'DEBIT', 'Jago: tipe DEBIT (transaksi keluar), bukan CREDIT');
assert(jago1.amount === 11000, 'Jago: nominal Rp 11.000 terekstrak', 'got ' + jago1.amount);
assert(/^2026-11-17T/.test(jago1.transaction_date), 'Jago: tanggal 17 November 2026', 'got ' + jago1.transaction_date);
assert(jago1.description.indexOf('Warkop Satunggal Rasa') !== -1, 'Jago: merchant Warkop Satunggal Rasa terekstrak di deskripsi termasking');
assert(jago1.transaction_category === 'PURCHASE', 'Jago: kategori PURCHASE (bukan DONATION/TRANSFER_OUT)', 'got ' + jago1.transaction_category);
assert(jago1.transaction_category !== 'DONATION', 'Jago: DEBIT merchant TIDAK pernah DONATION');
assert(jago1.status === 'UNVERIFIED', 'Jago: status awal UNVERIFIED');
assert(/^JAGO-/.test(jago1.account_alias), 'Jago: account alias termasking prefix JAGO-');
assert(jago1.transaction_id && jago1.transaction_id.length > 0, 'Jago: transaction_id terisi');
assert(jago1.transaction_id === jago2.transaction_id, 'Jago: deterministic ID konsisten untuk email yang sama');
assert(!/\d{6,}/.test(jago1.description), 'Jago: deskripsi tidak menyimpan digit panjang tak termasking');

const jagoRouter = BankParsers.parseBankEmail('', '', jagoBody);
assert(jagoRouter.bank === 'Bank Jago' && jagoRouter.transaction_type === 'DEBIT', 'Jago: router mengenali Jago dari isi body (tanpa sender/subject)');

// --- Suite 2: BRI/BRImo — QRIS Bayar di merchant ----------------------------
console.log('\n--- Suite 2: BRI QRIS Bayar (KEDAI MARTEL AGN FOOD) ---');

const bri1 = BankParsers.parseBRIEmail(briBody, '', '');
const bri2 = BankParsers.parseBRIEmail(briBody, '', '');

assert(bri1.bank === 'BRI', 'BRI: teridentifikasi BRI');
assert(bri1.classification === 'TRANSACTION_SUCCESS', 'BRI: klasifikasi TRANSACTION_SUCCESS');
assert(bri1.transaction_type === 'DEBIT', 'BRI: tipe DEBIT (QRIS Bayar = dana keluar), bukan CREDIT');
assert(bri1.amount === 10000, 'BRI: nominal Rp 10.000 terekstrak', 'got ' + bri1.amount);
assert(/^2026-11-13T/.test(bri1.transaction_date), 'BRI: tanggal 13 November 2026', 'got ' + bri1.transaction_date);
assert(bri1.description.indexOf('KEDAI MARTEL AGN FOOD') !== -1, 'BRI: merchant KEDAI MARTEL AGN FOOD terekstrak di deskripsi termasking');
assert(bri1.description.indexOf('QRIS Bayar') !== -1, 'BRI: keterangan QRIS Bayar terekstrak');
assert(bri1.transaction_category === 'PURCHASE', 'BRI: kategori PURCHASE (bukan DONATION/TRANSFER_OUT)', 'got ' + bri1.transaction_category);
assert(bri1.transaction_category !== 'DONATION', 'BRI: pembayaran DEBIT TIDAK pernah DONATION');
assert(bri1.status === 'UNVERIFIED', 'BRI: status awal UNVERIFIED');
assert(/^BRI-/.test(bri1.account_alias), 'BRI: account alias termasking prefix BRI-');
assert(bri1.transaction_id && bri1.transaction_id.length > 0, 'BRI: transaction_id terisi (fallback deterministik, tanpa ref asli)');
assert(bri1.transaction_id === bri2.transaction_id, 'BRI: deterministic ID konsisten untuk email yang sama');
assert(!/\d{6,}/.test(bri1.description), 'BRI: deskripsi tidak menyimpan digit panjang tak termasking');

const briRouter = BankParsers.parseBankEmail('', '', briBody);
assert(briRouter.bank === 'BRI' && briRouter.transaction_type === 'DEBIT', 'BRI: router mengenali BRImo dari isi body (tanpa sender/subject)');

// --- Suite 3: Guard — donasi tetap DONATION, DEBIT tanpa konteks bayar tetap TRANSFER_OUT ---
console.log('\n--- Suite 3: Guard kategori (tidak ada donasi dari DEBIT pembelian) ---');

const donasiGuard = sandbox.classifyTransactionCategory('CREDIT', 'DONASI ALUMNI VIA QRIS', '');
assert(donasiGuard === 'DONATION', 'Guard: CREDIT ber-keyword donasi tetap DONATION');

const jagoDonasi = BankParsers.parseJagoEmail(
  'Jenis Transaksi : Transaksi Keluar\nNominal : Rp 50.000\nMerchant : DONASI ALUMNI\nTanggal : 17 November 2026\n',
  '',
  ''
);
assert(jagoDonasi.transaction_category !== 'PURCHASE' && jagoDonasi.transaction_category !== 'DONATION',
  'Guard: DEBIT ber-keyword donasi TIDAK dipaksakan PURCHASE oleh override merchant',
  'got ' + jagoDonasi.transaction_category);
assert(jagoDonasi.transaction_category === 'TRANSFER_OUT',
  'Guard: DEBIT donasi-out tetap TRANSFER_OUT (classifier: DONATION hanya untuk CREDIT)');

const jagoTransfer = BankParsers.parseJagoEmail(
  'Jenis Transaksi : Transaksi Keluar\nNominal : Rp 75.000\nCatatan : Transfer ke kontak\nTanggal : 17 November 2026\n',
  '',
  ''
);
assert(jagoTransfer.transaction_category === 'TRANSFER_OUT', 'Guard: DEBIT tanpa konteks merchant/QRIS/bayar tetap TRANSFER_OUT', 'got ' + jagoTransfer.transaction_category);

console.log('\n======================================================');
console.log(`🏁 MILESTONE 3.5.4-C SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

if (failed > 0) process.exit(1);
