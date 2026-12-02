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
const REAL_DIR = path.join(__dirname, 'sample_bank_emails', 'real');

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
assert(donasiGuard === 'TRANSFER_IN', 'Guard: CREDIT ber-keyword donasi tetap TRANSFER_IN (bukan DONATION sebelum rekonsiliasi)');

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

// --- Suite 4: BRI QRIS Real-Style Synthetic Derivative (WARUNG MAKAN SEDAP) ---
console.log('\n--- Suite 4: BRI QRIS Real-Style Synthetic Derivative (WARUNG MAKAN SEDAP) ---');

const briRealBody = fs.readFileSync(path.join(REAL_DIR, 'bri_qris_debit_real_1.txt'), 'utf8');

const briReal = BankParsers.parseBRIEmail(briRealBody, 'Pembelian QRIS Berhasil', 'brimo@bri.co.id');

assert(briReal.bank === 'BRI', 'BRI Derivative: teridentifikasi bank BRI');
assert(briReal.classification === 'TRANSACTION_SUCCESS', 'BRI Derivative: klasifikasi TRANSACTION_SUCCESS');
assert(briReal.transaction_type === 'DEBIT', 'BRI Derivative: tipe DEBIT (QRIS Bayar = pengeluaran), bukan CREDIT');
assert(briReal.amount === 9500, 'BRI Derivative: nominal Rp 9.500 terekstrak dari label Nominal', 'got ' + briReal.amount);
assert(briReal.amount !== 19000, 'BRI Derivative: nominal TIDAK dijumlahkan dengan Total Transaksi (bukan Rp 19.000)');
assert(briReal.transaction_category === 'PURCHASE', 'BRI Derivative: kategori PURCHASE', 'got ' + briReal.transaction_category);
assert(briReal.transaction_category !== 'DONATION', 'BRI Derivative: QRIS Bayar TIDAK PERNAH menjadi DONATION');
assert(briReal.description.indexOf('WARUNG MAKAN SEDAP') !== -1, 'BRI Derivative: merchant WARUNG MAKAN SEDAP terekstrak ke dalam deskripsi');
assert(briReal.description.indexOf('QRIS Bayar') !== -1, 'BRI Derivative: konteks QRIS Bayar ada pada deskripsi');
assert(/^2026-11-24T14:30:15/.test(briReal.transaction_date), 'BRI Derivative: tanggal 24 Nov 2026 14:30:15 WIB terekstrak ISO', 'got ' + briReal.transaction_date);
assert(briReal.transaction_id === '2026112414300012345', 'BRI Derivative: Nomor Referensi 2026112414300012345 terekstrak sebagai transaction_id', 'got ' + briReal.transaction_id);
assert(briReal.status === 'UNVERIFIED', 'BRI Derivative: status awal UNVERIFIED');
assert(/^BRI-/.test(briReal.account_alias), 'BRI Derivative: account alias termasking');

// Account label variations test (Rekening Sumber Dana & Sumber Dana)
const briBodySumberDana = briRealBody.replace('No. Rekening : 0012-01-xxxxxx-50-2', 'Rekening Sumber Dana : 0012-01-098765-50-2');
const briSumberDana = BankParsers.parseBRIEmail(briBodySumberDana, 'Pembelian QRIS Berhasil', 'brimo@bri.co.id');
assert(briSumberDana.account_alias === 'BRI-0012***502', 'BRI: label Rekening Sumber Dana berhasil diekstrak dan dimasking', 'got ' + briSumberDana.account_alias);

const briBodySumberDanaShort = briRealBody.replace('No. Rekening : 0012-01-xxxxxx-50-2', 'Sumber Dana : 0012-01-098765-50-2');
const briSumberDanaShort = BankParsers.parseBRIEmail(briBodySumberDanaShort, 'Pembelian QRIS Berhasil', 'brimo@bri.co.id');
assert(briSumberDanaShort.account_alias === 'BRI-0012***502', 'BRI: label Sumber Dana berhasil diekstrak dan dimasking', 'got ' + briSumberDanaShort.account_alias);

// Optional account field test
const briBodyNoAcc = briRealBody.replace(/No\.\s*Rekening[^\r\n]+\r?\n/i, '');
const briNoAcc = BankParsers.parseBRIEmail(briBodyNoAcc, 'Pembelian QRIS Berhasil', 'brimo@bri.co.id');
assert(briNoAcc.classification === 'TRANSACTION_SUCCESS', 'BRI: rekening opsional jika tidak disediakan di email');
assert(briNoAcc.account_alias === 'BRI-ACCOUNT', 'BRI: fallback alias default aman saat rekening absen');

// Router verification
const briRealRouter = BankParsers.parseBankEmail('brimo@bri.co.id', 'Pembelian QRIS Berhasil', briRealBody);
assert(briRealRouter.bank === 'BRI' && briRealRouter.transaction_type === 'DEBIT', 'BRI Real Router: parseBankEmail mengenali dan memetakan ke BRI DEBIT');
assert(briRealRouter.amount === 9500, 'BRI Real Router: nominal router tepat Rp 9.500');

// Fallback test: when "Nominal" row is missing and ONLY "Total Transaksi" is present
const briBodyOnlyTotal = briRealBody.replace(/Nominal\s*:\s*Rp\s*9\.500\r?\n/i, '');
const briOnlyTotal = BankParsers.parseBRIEmail(briBodyOnlyTotal, 'Pembelian QRIS Berhasil', 'brimo@bri.co.id');
assert(briOnlyTotal.amount === 9500, 'BRI Fallback: Total Transaksi digunakan jika label Nominal tidak ada', 'got ' + briOnlyTotal.amount);

// Guard test: QRIS Bayar with donation keyword in merchant
const briDonasiBody = briRealBody.replace('WARUNG MAKAN SEDAP', 'DONASI ALUMNI');
const briDonasi = BankParsers.parseBRIEmail(briDonasiBody, 'Pembelian QRIS Berhasil', 'brimo@bri.co.id');
assert(briDonasi.transaction_category !== 'DONATION', 'Guard BRI: QRIS Bayar ber-keyword donasi TIDAK PERNAH menjadi DONATION', 'got ' + briDonasi.transaction_category);
assert(briDonasi.transaction_type === 'DEBIT', 'Guard BRI: QRIS Bayar tetap DEBIT');

// --- Suite 5: Sprint 2.1.3.13 BRI QRIS Nominal Extraction & Normalization ---
console.log('\n--- Suite 5: Sprint 2.1.3.13 BRI QRIS Nominal Extraction & Normalization ---');

// 1. Nominal: Rp9.500
const briNominalColon = BankParsers.parseBRIEmail(
  'Halo Nasabah,\nJenis Transaksi : QRIS Bayar\nNama Merchant : KEDAI MARTEL\nNominal: Rp9.500\nTanggal : 24 Nov 2026',
  'Pembelian QRIS Berhasil',
  'brimo@bri.co.id'
);
assert(briNominalColon.amount === 9500, 'BRI: Nominal: Rp9.500 terbaca tepat 9500', 'got ' + briNominalColon.amount);
assert(briNominalColon.transaction_type === 'DEBIT', 'BRI: Nominal: Rp9.500 tipe DEBIT');
assert(briNominalColon.transaction_category === 'PURCHASE', 'BRI: Nominal: Rp9.500 kategori PURCHASE');

// 2. Nominal on one line and nominal on next line (with and without blank lines)
const briNominalNewline = BankParsers.parseBRIEmail(
  'Halo Nasabah,\nJenis Transaksi : QRIS Bayar\nNama Merchant : KEDAI MARTEL\nNominal\nRp9.500\nTanggal : 24 Nov 2026',
  'Pembelian QRIS Berhasil',
  'brimo@bri.co.id'
);
assert(briNominalNewline.amount === 9500, 'BRI: Nominal baris baru Rp9.500 terbaca tepat 9500', 'got ' + briNominalNewline.amount);

const briNominalBlankNewline = BankParsers.parseBRIEmail(
  'Halo Nasabah,\nJenis Transaksi : QRIS Bayar\nNama Merchant : KEDAI MARTEL\nNominal\n\nRp9.500\nTanggal : 24 Nov 2026',
  'Pembelian QRIS Berhasil',
  'brimo@bri.co.id'
);
assert(briNominalBlankNewline.amount === 9500, 'BRI: Nominal baris baru dengan jeda baris kosong terbaca tepat 9500', 'got ' + briNominalBlankNewline.amount);

// 3. Total Transaksi: 9.500 (fallback)
const briTotalColon = BankParsers.parseBRIEmail(
  'Halo Nasabah,\nJenis Transaksi : QRIS Bayar\nNama Merchant : KEDAI MARTEL\nTotal Transaksi: 9.500\nTanggal : 24 Nov 2026',
  'Pembelian QRIS Berhasil',
  'brimo@bri.co.id'
);
assert(briTotalColon.amount === 9500, 'BRI: Total Transaksi: 9.500 fallback terbaca tepat 9500', 'got ' + briTotalColon.amount);

// 4. Total Transaksi on one line and nominal on next line (fallback)
const briTotalNewline = BankParsers.parseBRIEmail(
  'Halo Nasabah,\nJenis Transaksi : QRIS Bayar\nNama Merchant : KEDAI MARTEL\nTotal Transaksi\n9.500\nTanggal : 24 Nov 2026',
  'Pembelian QRIS Berhasil',
  'brimo@bri.co.id'
);
assert(briTotalNewline.amount === 9500, 'BRI: Total Transaksi baris baru 9.500 fallback terbaca tepat 9500', 'got ' + briTotalNewline.amount);

const briTotalBlankNewline = BankParsers.parseBRIEmail(
  'Halo Nasabah,\nJenis Transaksi : QRIS Bayar\nNama Merchant : KEDAI MARTEL\nTotal Transaksi\n\n9.500\nTanggal : 24 Nov 2026',
  'Pembelian QRIS Berhasil',
  'brimo@bri.co.id'
);
assert(briTotalBlankNewline.amount === 9500, 'BRI: Total Transaksi baris baru dengan baris kosong terbaca tepat 9500', 'got ' + briTotalBlankNewline.amount);

// 5. Normalisasi Indonesia: 9.500 menjadi integer 9500, bukan 9.5
assert(BankParsers.parseIndonesianAmount('9.500') === 9500, 'Normalisasi: 9.500 menjadi 9500 (bukan 9.5)');
assert(BankParsers.parseIndonesianAmount('Rp9.500') === 9500, 'Normalisasi: Rp9.500 menjadi 9500');
assert(BankParsers.parseIndonesianAmount('Rp 9.500,-') === 9500, 'Normalisasi: Rp 9.500,- menjadi 9500');
assert(BankParsers.parseIndonesianAmount('9.500 (Total)') === 9500, 'Normalisasi: 9.500 (Total) menjadi 9500');

// 6. Invariant: Priority Nominal over Total Transaksi, NEVER summed
const briBothPresent = BankParsers.parseBRIEmail(
  'Total Transaksi\n9.500\n\nDetail Transaksi\nJenis Transaksi : QRIS Bayar\nNama Merchant : KEDAI MARTEL\nNominal\nRp9.500\nTotal Transaksi\nRp9.500',
  'Pembelian QRIS Berhasil',
  'brimo@bri.co.id'
);
assert(briBothPresent.amount === 9500, 'Invariant: Nominal diprioritaskan dan TIDAK dijumlahkan dengan Total Transaksi (9.500, bukan 19.000)', 'got ' + briBothPresent.amount);
assert(briBothPresent.transaction_category === 'PURCHASE', 'Invariant: QRIS Bayar tetap PURCHASE');
assert(briBothPresent.transaction_category !== 'DONATION', 'Invariant: QRIS Bayar TIDAK PERNAH DONATION');

// --- Suite 6: Sprint 2.1.3.20 BRI QRIS DEBIT Classification & Negative Guard ---
console.log('\n--- Suite 6: Sprint 2.1.3.20 BRI QRIS DEBIT Classification & Negative Guard ---');

// 1. QRIS Bayar dengan footer "Anda menerima email ini" & kata "termasuk"
const briQrisFooter = BankParsers.parseBRIEmail(
  'Rekening Sumber Dana 0012-01-098765-50-2\nJenis Transaksi QRIS Bayar\nNominal Rp14.000\nAnda menerima email ini sebagai pemberitahuan otomatis (sudah termasuk pajak).',
  'Notifikasi BRImo',
  'brimo@bri.co.id'
);
assert(briQrisFooter.classification === 'TRANSACTION_SUCCESS', 'QRIS Bayar + footer "Anda menerima email ini" berhasil diparse', briQrisFooter.reason);
assert(briQrisFooter.transaction_type === 'DEBIT', 'QRIS Bayar + footer tetap DEBIT', 'got ' + briQrisFooter.transaction_type);
assert(briQrisFooter.transaction_category === 'PURCHASE', 'QRIS Bayar + footer tetap PURCHASE', 'got ' + briQrisFooter.transaction_category);
assert(briQrisFooter.amount === 14000, 'Nominal Rp14.000 + footer terbaca 14000', 'got ' + briQrisFooter.amount);
assert(briQrisFooter.account_alias === 'BRI-0012***502', 'Rekening Sumber Dana tanpa titik dua tetap terekstrak & termasking', 'got ' + briQrisFooter.account_alias);

// 2. Pembelian QRIS Berhasil (subject + body variasi tanpa merchant & dengan footer)
const briPembelianQris = BankParsers.parseBRIEmail(
  'Rekening Sumber Dana : 0012-01-098765-50-2\nNominal : Rp14.000\nAnda menerima email ini secara otomatis.',
  'Pembelian QRIS Berhasil',
  'brimo@bri.co.id'
);
assert(briPembelianQris.classification === 'TRANSACTION_SUCCESS' && briPembelianQris.transaction_type === 'DEBIT', 'Pembelian QRIS Berhasil tanpa merchant -> DEBIT', briPembelianQris.reason);
assert(briPembelianQris.transaction_category === 'PURCHASE' && briPembelianQris.amount === 14000, 'Pembelian QRIS Berhasil -> PURCHASE & 14000');

// 3. Pembayaran QRIS
const briPembayaranQris = BankParsers.parseBRIEmail(
  'Jenis Transaksi : Pembayaran QRIS\nNominal : Rp14.000\nAnda menerima email notifikasi ini.',
  'Notifikasi BRImo',
  'brimo@bri.co.id'
);
assert(briPembayaranQris.classification === 'TRANSACTION_SUCCESS' && briPembayaranQris.transaction_type === 'DEBIT', 'Pembayaran QRIS -> DEBIT', briPembayaranQris.reason);
assert(briPembayaranQris.transaction_category === 'PURCHASE' && briPembayaranQris.amount === 14000, 'Pembayaran QRIS -> PURCHASE & 14000');

// 4. Bayar QRIS
const briBayarQris = BankParsers.parseBRIEmail(
  'Transaksi Bayar QRIS berhasil.\nNominal : Rp14.000',
  'Notifikasi BRImo',
  'brimo@bri.co.id'
);
assert(briBayarQris.classification === 'TRANSACTION_SUCCESS' && briBayarQris.transaction_type === 'DEBIT', 'Bayar QRIS -> DEBIT', briBayarQris.reason);
assert(briBayarQris.transaction_category === 'PURCHASE' && briBayarQris.amount === 14000, 'Bayar QRIS -> PURCHASE & 14000');

// 5. QRIS dengan sinyal kredit eksplisit (TIDAK boleh dipaksa menjadi DEBIT)
const briQrisCredit = BankParsers.parseBRIEmail(
  'Jenis Transaksi : QRIS Masuk\nKeterangan : Pembayaran diterima dari Donatur\nNominal : Rp14.000',
  'Notifikasi Transaksi QRIS',
  'brimo@bri.co.id'
);
assert(briQrisCredit.classification === 'TRANSACTION_SUCCESS' && briQrisCredit.transaction_type === 'CREDIT', 'QRIS dengan sinyal kredit eksplisit tetap CREDIT', 'got ' + briQrisCredit.transaction_type);

// 6. Transfer masuk -> CREDIT
const briTransferMasuk = BankParsers.parseBRIEmail(
  'Notifikasi Transfer masuk ke rekening Anda.\nNominal : Rp 250.000\nKeterangan : Donasi Beasiswa',
  'Informasi Mutasi BRI',
  'brimo@bri.co.id'
);
assert(briTransferMasuk.classification === 'TRANSACTION_SUCCESS' && briTransferMasuk.transaction_type === 'CREDIT', 'BRI Transfer masuk -> CREDIT', 'got ' + briTransferMasuk.transaction_type);

// 7. Dana diterima -> CREDIT
const briDanaDiterima = BankParsers.parseBRIEmail(
  'Dana diterima di rekening BRI Anda.\nNominal : Rp 175.000\nKeterangan : Donasi Pendidikan',
  'Notifikasi BRI',
  'brimo@bri.co.id'
);
assert(briDanaDiterima.classification === 'TRANSACTION_SUCCESS' && briDanaDiterima.transaction_type === 'CREDIT', 'BRI Dana diterima -> CREDIT', briDanaDiterima.reason || briDanaDiterima.transaction_type);

// 8. QRIS ambigu tanpa bukti arah transaksi -> NEEDS_REVIEW (TIDAK boleh menebak DEBIT/CREDIT)
const briQrisAmbigu = BankParsers.parseBRIEmail(
  'Informasi layanan QRIS BRI.\nNominal : Rp14.000',
  'Notifikasi QRIS BRI',
  'brimo@bri.co.id'
);
assert(briQrisAmbigu.classification === 'UNRECOGNIZED_FORMAT' && briQrisAmbigu.status === 'NEEDS_REVIEW', 'QRIS ambigu tanpa arah transaksi -> NEEDS_REVIEW', 'got ' + briQrisAmbigu.classification + ' / ' + briQrisAmbigu.transaction_type);

// 9. QRIS tanpa nama merchant -> tetap DEBIT / PURCHASE & Rp14.000
const briQrisNoMerchant = BankParsers.parseBRIEmail(
  'Rekening Sumber Dana : 0012-01-098765-50-2\nJenis Transaksi : Pembelian QRIS\nNominal : Rp14.000',
  'Pembelian QRIS Berhasil',
  'brimo@bri.co.id'
);
assert(briQrisNoMerchant.transaction_type === 'DEBIT' && briQrisNoMerchant.transaction_category === 'PURCHASE' && briQrisNoMerchant.amount === 14000, 'QRIS tanpa nama merchant tetap DEBIT / PURCHASE / 14000');
assert(briQrisNoMerchant.transaction_category !== 'DONATION', 'QRIS tanpa nama merchant tidak pernah menjadi DONATION');

// 10. Email non-transaksi tidak berubah klasifikasinya
const briNonTx = BankParsers.parseBRIEmail(
  'Promo spesial cashback QRIS BRImo hingga 50% untuk Anda!',
  'Promo Spesial QRIS BRImo',
  'brimo@bri.co.id'
);
assert(briNonTx.classification === 'NON_TRANSACTION' && briNonTx.status === 'IGNORED', 'Email promo non-transaksi tetap NON_TRANSACTION / IGNORED');

// --- Suite 7: Sprint 2.1.3.28 Non-QRIS Payment Fallback Removal (Synthetic Fixtures) ---
console.log('\n--- Suite 7: Sprint 2.1.3.28 Non-QRIS Payment Fallback Removal (Synthetic Only) ---');

// 1. [SYNTHETIC] Pembayaran BRIVA tanpa bukti arah -> UNKNOWN/NEEDS_REVIEW
const synBrivaNoDir = BankParsers.parseBRIEmail(
  '[SYNTHETIC - BUKAN EMAIL LIVE]\nNomor BRIVA : 12800000001\nNominal : Rp 50.000\nTanggal : 25 Nov 2026',
  'Pembayaran BRIVA Berhasil',
  'brimo@bri.co.id'
);
assert(synBrivaNoDir.classification === 'UNRECOGNIZED_FORMAT' && synBrivaNoDir.status === 'NEEDS_REVIEW', '[SYNTHETIC] Pembayaran BRIVA tanpa bukti arah -> UNRECOGNIZED_FORMAT / NEEDS_REVIEW', synBrivaNoDir.classification + ' / ' + synBrivaNoDir.status);
assert(!synBrivaNoDir.transaction_type, '[SYNTHETIC] Pembayaran BRIVA tanpa bukti arah tidak menebak DEBIT/CREDIT', 'got ' + synBrivaNoDir.transaction_type);

// 2. [SYNTHETIC] Pembayaran BRIVA dengan sinyal CREDIT eksplisit -> CREDIT
const synBrivaCredit = BankParsers.parseBRIEmail(
  '[SYNTHETIC - BUKAN EMAIL LIVE]\nDana masuk dari pembayaran diterima via BRIVA.\nNominal : Rp 150.000\nTanggal : 25 Nov 2026',
  'Pembayaran BRIVA Berhasil',
  'brimo@bri.co.id'
);
assert(synBrivaCredit.classification === 'TRANSACTION_SUCCESS' && synBrivaCredit.transaction_type === 'CREDIT', '[SYNTHETIC] Pembayaran BRIVA dengan sinyal CREDIT eksplisit -> CREDIT', synBrivaCredit.reason || synBrivaCredit.transaction_type);
assert(synBrivaCredit.amount === 150000 && synBrivaCredit.transaction_category === 'TRANSFER_IN', '[SYNTHETIC] BRIVA CREDIT nominal 150000 & TRANSFER_IN (bukan DONATION)');

// 3. [SYNTHETIC] Pembayaran BRIVA dengan sinyal DEBIT eksplisit -> DEBIT
const synBrivaDebit = BankParsers.parseBRIEmail(
  '[SYNTHETIC - BUKAN EMAIL LIVE]\nTipe Transaksi : Transaksi Keluar (Debit)\nNomor BRIVA : 12800000001\nNominal : Rp 75.000\nTanggal : 25 Nov 2026',
  'Pembayaran BRIVA Berhasil',
  'brimo@bri.co.id'
);
assert(synBrivaDebit.classification === 'TRANSACTION_SUCCESS' && synBrivaDebit.transaction_type === 'DEBIT', '[SYNTHETIC] Pembayaran BRIVA dengan sinyal DEBIT eksplisit -> DEBIT', synBrivaDebit.reason || synBrivaDebit.transaction_type);
assert(synBrivaDebit.amount === 75000 && synBrivaDebit.transaction_category === 'PURCHASE', '[SYNTHETIC] BRIVA DEBIT nominal 75000 & PURCHASE');

// 4. [SYNTHETIC] Pembelian QRIS yang sebelumnya valid tetap DEBIT/PURCHASE
const synQrisValid = BankParsers.parseBRIEmail(
  '[SYNTHETIC - BUKAN EMAIL LIVE]\nJenis Transaksi : QRIS Bayar\nNama Merchant : WARUNG CONTOH\nNominal : Rp14.000',
  'Pembelian QRIS Berhasil',
  'brimo@bri.co.id'
);
assert(synQrisValid.classification === 'TRANSACTION_SUCCESS' && synQrisValid.transaction_type === 'DEBIT' && synQrisValid.transaction_category === 'PURCHASE', '[SYNTHETIC] Pembelian QRIS valid tetap DEBIT/PURCHASE');

// 5. [SYNTHETIC] Pembayaran non-QRIS yang hanya mengandung kata "pembayaran" / "bayar" tidak otomatis menjadi DEBIT
const synOnlyPembayaranWord = BankParsers.parseBRIEmail(
  '[SYNTHETIC - BUKAN EMAIL LIVE]\nNotifikasi pembayaran tagihan berhasil.\nNominal : Rp 120.000\nTanggal : 25 Nov 2026',
  'Pembayaran Berhasil',
  'brimo@bri.co.id'
);
assert(synOnlyPembayaranWord.classification === 'UNRECOGNIZED_FORMAT' && synOnlyPembayaranWord.status === 'NEEDS_REVIEW' && !synOnlyPembayaranWord.transaction_type, '[SYNTHETIC] Kata "pembayaran" non-QRIS tanpa bukti arah tidak otomatis menjadi DEBIT', synOnlyPembayaranWord.classification + ' / ' + synOnlyPembayaranWord.transaction_type);

// 6. [SYNTHETIC] Parser bank lain tidak berubah (Bank Jago, BCA, Mandiri, BNI, BSI)
const synJagoOut = BankParsers.parseBankEmail('notifikasi@bankjago.id', 'Transaksi berhasil', '[SYNTHETIC]\nTipe : Uang Keluar (Debit)\nNominal : Rp 50.000');
const synBcaIn = BankParsers.parseBankEmail('bca@bca.co.id', 'Mutasi Kredit', '[SYNTHETIC]\nJenis Mutasi : Kredit\nNominal : Rp 100.000\nKeterangan : Donasi');
assert(synJagoOut.bank === 'Bank Jago' && synJagoOut.transaction_type === 'DEBIT' && synJagoOut.amount === 50000, '[SYNTHETIC] Parser Bank Jago tidak berubah');
assert(synBcaIn.bank === 'BCA' && synBcaIn.transaction_type === 'CREDIT' && synBcaIn.transaction_category === 'TRANSFER_IN', '[SYNTHETIC] Parser BCA tidak mengklasifikasi CREDIT ke DONATION via kata kunci');

// --- Suite 8: Sprint 2.1.5 Bank Jago Label-Above-Value & Body-Evidence Regression ---
console.log('\n--- Suite 8: Sprint 2.1.5 Bank Jago Targeted Fixes ---');

// 1. CREDIT label-above-value dengan Catatan donasi -> CREDIT / TRANSFER_IN (bukan DONATION sebelum match) & Kantong Tujuan sebagai account_alias
const jagoCreditAboveDonasi = BankParsers.parseBankEmail(
  'tanya@jago.com',
  'Ada uang masuk ke Kantong kamu!',
  'Halo Nama,\nKamu baru saja menerima uang ke Kantong Jago!\nRingkasan transaksi\nDari\nBUDI SANTOSO\nKe\nKantong Utama (1021-9920-881)\nNominal\nRp 150.000\nTanggal Transaksi\n25 November 2026, 09:15 WIB\nCatatan\nDonasi Beasiswa Alumni\nNo. Referensi\nJAGO-LAV-001'
);
assert(jagoCreditAboveDonasi.classification === 'TRANSACTION_SUCCESS' && jagoCreditAboveDonasi.transaction_type === 'CREDIT', 'Jago CREDIT label-above-value: type CREDIT');
assert(jagoCreditAboveDonasi.transaction_category === 'TRANSFER_IN', 'Jago CREDIT label-above-value dengan Catatan donasi -> TRANSFER_IN (bukan DONATION)', 'got ' + jagoCreditAboveDonasi.transaction_category);
assert(jagoCreditAboveDonasi.amount === 150000, 'Jago CREDIT label-above-value Nominal -> 150000', 'got ' + jagoCreditAboveDonasi.amount);
assert(jagoCreditAboveDonasi.description === 'Donasi Beasiswa Alumni', 'Jago CREDIT label-above-value membaca Catatan, bukan Ke', 'got ' + jagoCreditAboveDonasi.description);
assert(jagoCreditAboveDonasi.account_alias === 'JAGO-1021***881', 'Jago CREDIT label-above-value mengekstrak Ke (Kantong penerima) ke account_alias', 'got ' + jagoCreditAboveDonasi.account_alias);
assert(jagoCreditAboveDonasi.transaction_id === 'JAGO-LAV-001', 'Jago CREDIT label-above-value No. Referensi baris terpisah terbaca', 'got ' + jagoCreditAboveDonasi.transaction_id);

// 2. CREDIT label-above-value tanpa catatan donasi -> CREDIT / TRANSFER_IN (counterparty Dari)
const jagoCreditAbovePlain = BankParsers.parseBankEmail(
  'tanya@jago.com',
  'Kamu menerima uang',
  'Kamu baru saja menerima uang.\nDari\nREKAN KANTOR\nKe\nKantong Utama (1021-9920-881)\nJumlah\nRp 200.000\nTanggal Transaksi\n25 November 2026, 10:00 WIB\nKeterangan\nReimbursement operasional\nID Transaksi\nJAGO-LAV-002'
);
assert(jagoCreditAbovePlain.classification === 'TRANSACTION_SUCCESS' && jagoCreditAbovePlain.transaction_type === 'CREDIT', 'Jago CREDIT tanpa donasi -> CREDIT');
assert(jagoCreditAbovePlain.transaction_category === 'TRANSFER_IN', 'Jago CREDIT tanpa kata donasi -> TRANSFER_IN (bukan DONATION)', 'got ' + jagoCreditAbovePlain.transaction_category);
assert(jagoCreditAbovePlain.description === 'Reimbursement operasional', 'Jago CREDIT label-above-value Keterangan terbaca', 'got ' + jagoCreditAbovePlain.description);
assert(jagoCreditAbovePlain.transaction_id === 'JAGO-LAV-002', 'Jago CREDIT label-above-value ID Transaksi baris terpisah terbaca', 'got ' + jagoCreditAbovePlain.transaction_id);

// 3. CREDIT tanpa catatan sama sekali -> memakai counterparty Dari (bukan Ke/Kantong Utama)
const jagoCreditNoNote = BankParsers.parseBankEmail(
  'tanya@jago.com',
  'Ada uang masuk',
  'Ada uang masuk ke Kantong kamu.\nDari\nBUDI SANTOSO\nKe\nKantong Utama\nJumlah\nRp 75.000'
);
assert(jagoCreditNoNote.transaction_type === 'CREDIT' && jagoCreditNoNote.transaction_category === 'TRANSFER_IN', 'Jago CREDIT tanpa catatan & tanpa kata donasi -> TRANSFER_IN');
assert(jagoCreditNoNote.description === 'BUDI SANTOSO', 'Jago CREDIT tanpa catatan memakai pengirim (Dari), bukan Kantong Utama', 'got ' + jagoCreditNoNote.description);

// 4. Subject "Transfer berhasil" tanpa bukti arah dalam body -> wajib NEEDS_REVIEW
const jagoSubjectOnlyTransfer = BankParsers.parseBankEmail(
  'tanya@jago.com',
  'Transfer berhasil',
  'Halo Nama,\nBerikut ringkasan aktivitas Bank Jago:\nNominal\nRp 250.000\nTanggal Transaksi\n25 November 2026, 11:00 WIB'
);
assert(jagoSubjectOnlyTransfer.classification === 'UNRECOGNIZED_FORMAT' && jagoSubjectOnlyTransfer.status === 'NEEDS_REVIEW', 'Jago subject "Transfer berhasil" tanpa bukti arah di body -> NEEDS_REVIEW', jagoSubjectOnlyTransfer.classification + '/' + jagoSubjectOnlyTransfer.status);
assert(!jagoSubjectOnlyTransfer.transaction_type, 'Jago subject-only tidak boleh menebak DEBIT/CREDIT');

// 5. Subject "Transfer berhasil" DENGAN bukti DEBIT eksplisit di body -> DEBIT / TRANSFER_OUT
const jagoBodyDebitTransfer = BankParsers.parseBankEmail(
  'tanya@jago.com',
  'Transfer berhasil',
  'Kamu baru saja mengirimkan uang ke rekening tujuan.\nDari\nKantong Beasiswa (1021-9920-881)\nKe\nPenerima Beasiswa\nJumlah\nRp 300.000\nTanggal Transaksi\n25 November 2026, 12:00 WIB\nPesan\nPenyaluran bantuan mahasiswa\nID Transaksi\nJAGO-OUT-LAV-003'
);
assert(jagoBodyDebitTransfer.classification === 'TRANSACTION_SUCCESS' && jagoBodyDebitTransfer.transaction_type === 'DEBIT', 'Jago Transfer keluar dengan bukti body -> DEBIT');
assert(jagoBodyDebitTransfer.transaction_category === 'TRANSFER_OUT', 'Jago Transfer keluar -> TRANSFER_OUT', 'got ' + jagoBodyDebitTransfer.transaction_category);
assert(jagoBodyDebitTransfer.account_alias === 'JAGO-1021***881', 'Jago DEBIT mengekstrak Dari sebagai account_alias', 'got ' + jagoBodyDebitTransfer.account_alias);
assert(jagoBodyDebitTransfer.description === 'Penyaluran bantuan mahasiswa', 'Jago DEBIT membaca Pesan baris terpisah', 'got ' + jagoBodyDebitTransfer.description);
assert(jagoBodyDebitTransfer.transaction_id === 'JAGO-OUT-LAV-003', 'Jago DEBIT membaca ID Transaksi baris terpisah', 'got ' + jagoBodyDebitTransfer.transaction_id);

// 6. Real fixture QRIS Jago + variasi Ke/Dari terisi -> DEBIT / PURCHASE
const realJagoQrisPath = path.join(__dirname, 'sample_bank_emails', 'real', 'jago_debit_qris_real_1.txt');
const realJagoQrisBody = fs.readFileSync(realJagoQrisPath, 'utf8');
const realJagoQrisParsed = BankParsers.parseBankEmail('tanya@jago.com', 'Pembayaran QRIS berhasil', realJagoQrisBody);
assert(realJagoQrisParsed.bank === 'Bank Jago' && realJagoQrisParsed.classification === 'TRANSACTION_SUCCESS', 'Real Jago QRIS -> TRANSACTION_SUCCESS');
assert(realJagoQrisParsed.transaction_type === 'DEBIT' && realJagoQrisParsed.transaction_category === 'PURCHASE' && realJagoQrisParsed.amount === 8500, 'Real Jago QRIS -> DEBIT / PURCHASE / 8500');

const realJagoQrisFilled = realJagoQrisBody
  .replace('Dari\n\nKe', 'Dari\nKantong Utama (1021-9920-881)\nKe')
  .replace('Ke\n\nJumlah', 'Ke\nWARUNG KOPI GARUT\nJumlah');
const realJagoQrisFilledParsed = BankParsers.parseBankEmail('tanya@jago.com', 'Pembayaran QRIS berhasil', realJagoQrisFilled);
assert(realJagoQrisFilledParsed.account_alias === 'JAGO-1021***881', 'Real Jago QRIS: Dari terisi -> JAGO-1021***881', 'got ' + realJagoQrisFilledParsed.account_alias);
assert(realJagoQrisFilledParsed.description === 'WARUNG KOPI GARUT', 'Real Jago QRIS: Ke terisi merchant -> WARUNG KOPI GARUT', 'got ' + realJagoQrisFilledParsed.description);
assert(realJagoQrisFilledParsed.transaction_category === 'PURCHASE', 'Real Jago QRIS terisi tetap PURCHASE');

// 7. Non-transaksi Bank Jago tidak boleh menjadi transaksi sukses
const jagoOtpNonTx = BankParsers.parseBankEmail(
  'noreply@jago.com',
  'Kode OTP Bank Jago kamu',
  'Jangan bagikan kode verifikasi akun Jago 123456 kepada siapa pun.'
);
const jagoPromoNonTx = BankParsers.parseBankEmail(
  'promo@jago.com',
  'Promo cashback 50% Kantong Jago',
  'Nikmati promo spesial minggu ini bersama Bank Jago!'
);
assert(jagoOtpNonTx.classification === 'NON_TRANSACTION' && jagoOtpNonTx.status === 'IGNORED', 'Jago OTP -> NON_TRANSACTION / IGNORED');
assert(jagoPromoNonTx.classification === 'NON_TRANSACTION' && jagoPromoNonTx.status === 'IGNORED', 'Jago Promo -> NON_TRANSACTION / IGNORED');
assert(jagoOtpNonTx.classification !== 'TRANSACTION_SUCCESS' && jagoPromoNonTx.classification !== 'TRANSACTION_SUCCESS', 'Non-transaksi Jago tidak pernah menjadi TRANSACTION_SUCCESS');

console.log('\n======================================================');
console.log(`🏁 MILESTONE 3.5.4-C SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

if (failed > 0) process.exit(1);
