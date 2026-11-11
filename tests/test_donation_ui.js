/**
 * test_donation_ui.js
 * Regression tests for the donation simulation UI logic (frontend/js/donation.js).
 *
 * These tests cover validation, payload construction, status mapping, and the
 * explicit LIVE confirmation rule without requiring a browser DOM.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sandbox = { console };
vm.createContext(sandbox);

const code = fs.readFileSync(
  path.join(__dirname, '..', 'frontend', 'js', 'donation.js'),
  'utf8'
);
vm.runInContext(code, sandbox, { filename: 'donation.js' });

const Donation = vm.runInContext('Donation', sandbox);

let pass = 0;
let fail = 0;

function test(name, condition) {
  if (condition) {
    pass++;
    console.log('\x1b[32m✔ PASS:\x1b[0m ' + name);
  } else {
    fail++;
    console.log('\x1b[31m✘ FAIL:\x1b[0m ' + name);
  }
}

console.log('\n======================================================');
console.log('🧪 SUITE: DONATION SIMULATION UI');
console.log('======================================================');

const validInput = {
  name: 'Ahmad Fauzi',
  amount: '500.000',
  method: 'BCA',
  message: 'Semoga bermanfaat untuk mahasiswa.'
};

// ---------------------------------------------------------------------------
// 1. Validation
// ---------------------------------------------------------------------------
console.log('\n— Validasi Nama —');
test('Input lengkap dan valid diterima', Donation.validateInput(validInput).valid === true);
test('Nama kosong ditolak', Donation.validateInput({ ...validInput, name: '' }).errors.name !== undefined);
test('Nama hanya spasi ditolak', Donation.validateInput({ ...validInput, name: '   ' }).errors.name !== undefined);
test('Nama 1 karakter ditolak', Donation.validateInput({ ...validInput, name: 'A' }).errors.name !== undefined);
test('Nama lebih dari 80 karakter ditolak', Donation.validateInput({ ...validInput, name: 'A'.repeat(81) }).errors.name !== undefined);

console.log('\n— Validasi Nominal —');
test('Nominal kosong ditolak', Donation.validateInput({ ...validInput, amount: '' }).errors.amount !== undefined);
test('Nominal nol ditolak', Donation.validateInput({ ...validInput, amount: '0' }).errors.amount !== undefined);
test('Nominal negatif ditolak', Donation.validateInput({ ...validInput, amount: '-500000' }).errors.amount !== undefined);
test('Nominal bukan angka ditolak', Donation.validateInput({ ...validInput, amount: 'abc' }).errors.amount !== undefined);
test('Nominal di bawah minimum ditolak', Donation.validateInput({ ...validInput, amount: '999' }).errors.amount !== undefined);
test('Nominal di atas maksimum ditolak', Donation.validateInput({ ...validInput, amount: '1000000001' }).errors.amount !== undefined);
test('Nominal berformat Rupiah dinormalisasi', Donation.validateInput({ ...validInput, amount: 'Rp 500.000' }).normalized.amount === 500000);
test('Nominal numerik diterima', Donation.validateInput({ ...validInput, amount: 250000 }).normalized.amount === 250000);

console.log('\n— Validasi Metode & Pesan —');
test('Metode kosong ditolak', Donation.validateInput({ ...validInput, method: '' }).errors.method !== undefined);
test('Metode tidak didukung ditolak', Donation.validateInput({ ...validInput, method: 'PAYPAL' }).errors.method !== undefined);
Donation.PAYMENT_METHODS.forEach(method => {
  test('Metode ' + method + ' diterima', Donation.validateInput({ ...validInput, method: method }).valid === true);
});
test('Pesan opsional boleh kosong', Donation.validateInput({ ...validInput, message: '' }).valid === true);
test('Pesan lebih dari 200 karakter ditolak', Donation.validateInput({ ...validInput, message: 'x'.repeat(201) }).errors.message !== undefined);

// ---------------------------------------------------------------------------
// 2. Payload construction
// ---------------------------------------------------------------------------
console.log('\n— Konstruksi Payload Webhook —');
const demoPayload = Donation.buildPayload(validInput, {
  mode: 'demo',
  now: '2026-11-11T10:00:00.000Z',
  transactionId: 'BCA-SIM-TEST'
});
const livePayload = Donation.buildPayload(validInput, {
  mode: 'live',
  now: '2026-11-11T10:00:00.000Z',
  transactionId: 'BCA-SIM-TEST'
});

test('Payload selalu bertipe CREDIT', demoPayload.transaction_type === 'CREDIT');
test('Payload memakai bank yang dipilih', demoPayload.bank === 'BCA');
test('Payload memakai nominal numerik', demoPayload.amount === 500000);
test('Payload memuat nama donatur pada deskripsi', demoPayload.description.indexOf('Ahmad Fauzi') !== -1);
test('Payload memuat pesan/doa pada deskripsi', demoPayload.description.indexOf('Semoga bermanfaat') !== -1);
test('Payload DEMO menandai SIMULASI', demoPayload.description.indexOf('SIMULASI') !== -1);
test('Payload LIVE tidak menandai SIMULASI', livePayload.description.indexOf('SIMULASI') === -1);
test('Payload tidak mengirim field name/message mentah', demoPayload.name === undefined && demoPayload.message === undefined);
test('Payload memiliki transaction_id', typeof demoPayload.transaction_id === 'string' && demoPayload.transaction_id.length > 0);
test('Payload memiliki transaction_date ISO', demoPayload.transaction_date === '2026-11-11T10:00:00.000Z');
test('Payload tidak mengirim account_alias dari pengguna', demoPayload.account_alias === undefined);

// ---------------------------------------------------------------------------
// 3. Status mapping
// ---------------------------------------------------------------------------
console.log('\n— Pemetaan Status Transaksi —');
const successResult = Donation.mapSubmissionResult({
  status: 201,
  data: { success: true, message: 'saved', data: { transaction_id: 'TX-1' } }
});
test('HTTP 201 + success true -> SUCCESS', successResult.status === Donation.STATUS.SUCCESS);
test('SUCCESS menyertakan transaction id', successResult.transactionId === 'TX-1');
test('Pesan SUCCESS berbahasa Indonesia', successResult.message.indexOf('berhasil') !== -1);

const duplicateResult = Donation.mapSubmissionResult({
  status: 409,
  data: { success: false, duplicate: true, message: 'duplicate' }
});
test('HTTP 409 duplikat -> FAILED', duplicateResult.status === Donation.STATUS.FAILED && duplicateResult.duplicate === true);
test('Pesan duplikat berbahasa Indonesia', duplicateResult.message.indexOf('duplikat') !== -1);

const validationResult = Donation.mapSubmissionResult({
  status: 400,
  data: { success: false, errors: ['Nominal tidak valid', 'Bank tidak didukung'] }
});
test('HTTP 400 validasi -> FAILED', validationResult.status === Donation.STATUS.FAILED);
test('FAILED menyertakan pesan validasi', validationResult.message.indexOf('Nominal tidak valid') !== -1);

const englishValidationResult = Donation.mapSubmissionResult({
  status: 400,
  data: { success: false, errors: ['Amount must be a positive numeric value greater than zero'] }
});
test('Pesan validasi backend Inggris diterjemahkan', englishValidationResult.message.indexOf('Nominal harus berupa angka') !== -1);

const unauthorizedResult = Donation.mapSubmissionResult({
  status: 401,
  data: { success: false, error: 'UNAUTHORIZED', message: 'Unauthorized: Invalid or missing webhook secret key' }
});
test('Pesan UNAUTHORIZED berbahasa Indonesia', unauthorizedResult.message.indexOf('Akses backend ditolak') !== -1);

const falseResult = Donation.mapSubmissionResult({
  status: 200,
  data: { success: false, message: 'ditolak' }
});
test('success false -> FAILED', falseResult.status === Donation.STATUS.FAILED);

const emptyResult = Donation.mapSubmissionResult(null);
test('Respons kosong -> FAILED (tidak pernah SUCCESS)', emptyResult.status === Donation.STATUS.FAILED);

test('Pesan error jaringan diterjemahkan ke Bahasa Indonesia', Donation.localizeSubmissionError(new Error('Failed to fetch')).indexOf('Gagal menghubungi backend') !== -1);
test('Pesan konfigurasi LIVE tetap Bahasa Indonesia', Donation.localizeSubmissionError(new Error('Mode LIVE membutuhkan URL Backend Netlify.')).indexOf('Mode LIVE membutuhkan') !== -1);

// ---------------------------------------------------------------------------
// 4. LIVE confirmation rule
// ---------------------------------------------------------------------------
console.log('\n— Aturan Konfirmasi LIVE —');
test('Mode LIVE wajib konfirmasi eksplisit', Donation.requiresLiveConfirmation('live') === true);
test('Mode DEMO tidak wajib konfirmasi eksplisit', Donation.requiresLiveConfirmation('demo') === false);
test('Mode tidak dikenal tidak dianggap LIVE', Donation.requiresLiveConfirmation('production') === false);

// ---------------------------------------------------------------------------
// 5. Formatting helpers
// ---------------------------------------------------------------------------
console.log('\n— Format Angka —');
test('formatIDR memformat ribuan', Donation.formatIDR(500000) === 'Rp 500.000');
test('formatAmountInput memformat input', Donation.formatAmountInput('500000') === '500.000');
test('parseAmount membaca format Rupiah', Donation.parseAmount('Rp 1.250.000') === 1250000);

console.log('\n======================================================');
console.log(`🏁 DONATION UI SUMMARY: ${pass} PASSED, ${fail} FAILED`);
console.log('======================================================\n');

if (fail > 0) process.exitCode = 1;
