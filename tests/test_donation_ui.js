/**
 * test_donation_ui.js
 * Regression tests for the donation simulation UI logic (frontend/js/donation.js).
 *
 * These tests cover validation, payload construction, status mapping, the
 * explicit LIVE confirmation rule, and the Sprint 1.2 dual-payment flow separation.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sandbox = {
  console,
  setTimeout: (fn, delay) => setTimeout(fn, Math.min(delay || 0, 5)),
  clearTimeout,
  Date,
  localStorage: {
    _data: {},
    getItem(k) { return this._data[k] || null; },
    setItem(k, v) { this._data[k] = String(v); },
    removeItem(k) { delete this._data[k]; },
    clear() { this._data = {}; }
  }
};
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

async function runSuite() {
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
  test('Nominal di bawah minimum ditolak (999)', Donation.validateInput({ ...validInput, amount: '999' }).errors.amount !== undefined);
  test('Nominal Rp 9.999 ditolak (MIN_AMOUNT Rp 10.000)', Donation.validateInput({ ...validInput, amount: '9999' }).errors.amount !== undefined);
  test('Nominal Rp 10.000 diterima', Donation.validateInput({ ...validInput, amount: '10000' }).valid === true);
  test('Program ID kosong ditolak saat requireProgram=true',
    Donation.validateInput({ ...validInput, programId: '' }, { requireProgram: true }).errors.programId !== undefined);
  test('Program ID valid diterima saat requireProgram=true',
    Donation.validateInput({ ...validInput, programId: 'PRG-001' }, { requireProgram: true }).valid === true);
  test('Donasi anonim boleh tanpa nama dan dinormalisasi menjadi Anonim',
    Donation.validateInput({ ...validInput, name: '', isAnonymous: true }).valid === true &&
    Donation.validateInput({ ...validInput, name: '', isAnonymous: true }).normalized.name === 'Anonim');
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

  // ---------------------------------------------------------------------------
  // 6. Dual-Payment Flow Separation & Tab Synchronization (Sprint 1.2)
  // ---------------------------------------------------------------------------
  console.log('\n— Pemisahan Dual Payment Flow & Sinkronisasi Tab —');

  // Requirement 1: Default payment method adalah Transfer Bank (BCA), bukan Midtrans
  test('Default payment channel adalah BANK (Transfer Bank)', Donation.getActiveChannel() === 'BANK');
  test('Default selected bank adalah BCA', Donation.getSelectedBank() === 'BCA');
  test('Form input default menghasilkan method BCA (bukan MIDTRANS)', Donation.readFormInput().method === 'BCA');
  test('Default input method tidak sama dengan MIDTRANS', Donation.readFormInput().method !== 'MIDTRANS');

  // Requirement 2: Tab switching & method synchronization without stale values
  Donation.setActiveChannel('MIDTRANS');
  test('Beralih ke tab Midtrans mengubah activeChannel ke MIDTRANS', Donation.getActiveChannel() === 'MIDTRANS');
  test('Beralih ke tab Midtrans mengubah method form ke MIDTRANS', Donation.readFormInput().method === 'MIDTRANS');

  Donation.setActiveChannel('BANK');
  test('Beralih kembali ke tab BANK mengubah activeChannel ke BANK', Donation.getActiveChannel() === 'BANK');
  test('Beralih kembali ke tab BANK memulihkan bank yang dipilih (BCA)', Donation.readFormInput().method === 'BCA');

  Donation.setSelectedBank('MANDIRI');
  test('Memilih bank lain (MANDIRI) mengupdate selectedBank', Donation.getSelectedBank() === 'MANDIRI');
  test('Form input membaca bank yang baru dipilih (MANDIRI)', Donation.readFormInput().method === 'MANDIRI');

  Donation.setActiveChannel('MIDTRANS');
  test('Beralih ke Midtrans setelah memilih MANDIRI menghasilkan method MIDTRANS', Donation.readFormInput().method === 'MIDTRANS');

  Donation.setActiveChannel('BANK');
  test('Beralih kembali ke BANK tetap mengingat bank sebelumnya (MANDIRI)', Donation.getSelectedBank() === 'MANDIRI' && Donation.readFormInput().method === 'MANDIRI');

  // Requirement 3: Reset form mengembalikan ke default (BANK, BCA)
  Donation.setActiveChannel('MIDTRANS');
  Donation.setSelectedBank('BRI');
  Donation.resetForm();
  test('Reset form mengembalikan channel ke BANK', Donation.getActiveChannel() === 'BANK');
  test('Reset form mengembalikan bank ke default (BCA)', Donation.getSelectedBank() === 'BCA');
  test('Reset form menghasilkan input method BCA', Donation.readFormInput().method === 'BCA');

  // Requirement 4: Submit Transfer Bank memanggil endpoint webhook simulasi dan TIDAK memanggil createDonationOrder
  let bankWebhookCalls = [];
  let midtransOrderCalls = [];

  sandbox.API = {
    getConfig: () => ({ mode: 'demo' }),
    submitWebhookTransaction: async (payload) => {
      bankWebhookCalls.push(payload);
      return {
        status: 201,
        data: { success: true, transaction_id: payload.transaction_id }
      };
    },
    createDonationOrder: async (orderPayload) => {
      midtransOrderCalls.push(orderPayload);
      return {
        success: true,
        order_id: 'ORDER-MIDTRANS-TEST-001',
        snap_token: 'fake-snap-token-123',
        gross_amount: orderPayload.amount,
        is_mock: true
      };
    },
    checkDonationStatus: async (orderId) => {
      return {
        success: true,
        order_id: orderId,
        payment_status: 'SUCCESS',
        donation_status: 'PAID'
      };
    }
  };

  Donation.resetForm();
  Donation.setSelectedBank('BNI');
  Donation.setPendingInput({
    name: 'Siti Aminah',
    amount: 200000,
    method: 'BNI',
    message: 'Bantuan kuliah'
  });

  await Donation.confirmDonation();
  test('Submit Transfer Bank pada form publik TIDAK memanggil API.submitWebhookTransaction (/webhook/bank)', bankWebhookCalls.length === 0);
  test('Submit Transfer Bank TIDAK memanggil API.createDonationOrder', midtransOrderCalls.length === 0);

  // Requirement 5: Submit Midtrans memanggil createDonationOrder dan TIDAK memanggil simulasi bank langsung
  bankWebhookCalls = [];
  midtransOrderCalls = [];

  Donation.setActiveChannel('MIDTRANS');
  Donation.setPendingInput({
    name: 'Budi Santoso',
    amount: 350000,
    method: 'MIDTRANS',
    message: 'Donasi Midtrans'
  });

  await Donation.confirmDonation();
  test('Submit Midtrans memanggil API.createDonationOrder', midtransOrderCalls.length === 1);
  test('Submit Midtrans TIDAK langsung memanggil API.submitWebhookTransaction (tidak ada mutasi bank langsung)', bankWebhookCalls.length === 0);
  test('Payload order Midtrans memuat nominal yang benar (350000)', midtransOrderCalls[0] && midtransOrderCalls[0].amount === 350000);
  test('Payload order Midtrans memuat channel_code MIDTRANS', midtransOrderCalls[0] && midtransOrderCalls[0].channel_code === 'MIDTRANS');
  test('Payload order Midtrans memuat payment_method PAYMENT_GATEWAY', midtransOrderCalls[0] && midtransOrderCalls[0].payment_method === 'PAYMENT_GATEWAY');

  // Requirement 6: Order Midtrans berstatus PENDING sebelum settlement
  test('Pending input direset setelah submit order Midtrans', Donation.getPendingInput() === null);

  // Requirement 7: Simulasi settlement via Snap modal mencatat tepat 1 mutasi ke ledger demo
  let settlementWebhookCalls = [];
  sandbox.API.submitWebhookTransaction = async (payload) => {
    settlementWebhookCalls.push(payload);
    return { status: 201, data: { success: true, transaction_id: payload.transaction_id } };
  };

  await Donation.simulateSnapAction('settlement');
  test('Simulasi settlement Midtrans mencatat tepat 1 mutasi gateway ke ledger demo', settlementWebhookCalls.length === 1);
  test('Mutasi gateway settlement bertipe CREDIT dan dari MIDTRANS_WEBHOOK', settlementWebhookCalls[0] && settlementWebhookCalls[0].transaction_type === 'CREDIT' && settlementWebhookCalls[0].source === 'MIDTRANS_WEBHOOK');
  test('Mutasi gateway settlement memiliki account_alias MIDTRANS-GATEWAY', settlementWebhookCalls[0] && settlementWebhookCalls[0].account_alias === 'MIDTRANS-GATEWAY');

  // Requirement 8: Simulasi aksi pending Snap TIDAK memicu pencatatan mutasi ke ledger
  settlementWebhookCalls = [];
  await Donation.simulateSnapAction('pending');
  test('Simulasi pending Midtrans TIDAK memicu pencatatan mutasi ke ledger', settlementWebhookCalls.length === 0);

  // Requirement 9 (Sprint 3.2): Selected program_id handed off cleanly without hardcoded PRG-001
  midtransOrderCalls = [];
  Donation.setSelectedProgram('PRG-002', 'Bantuan Biaya Kuliah');
  test('setSelectedProgram menyimpan program_id PRG-002', Donation.getSelectedProgramId() === 'PRG-002');
  Donation.setActiveChannel('MIDTRANS');
  Donation.setPendingInput({
    name: 'Dewi Lestari',
    amount: 250000,
    method: 'MIDTRANS',
    message: 'Dukungan kuliah'
  });
  await Donation.confirmDonation();
  test('Submit Midtrans mengirim program_id terpilih PRG-002 (bukan hardcode PRG-001)',
    midtransOrderCalls.length === 1 && midtransOrderCalls[0].program_id === 'PRG-002');
  test('donation.js tidak lagi memiliki hardcode PRG-001', !code.includes("'PRG-001'") && !code.includes('"PRG-001"'));

  // Requirement 10 (Sprint 3.3.1): Idempotency Key stability across retries & freshness on new submission + Anonymous
  console.log('\n— Sprint 3.3.1: Idempotency Key Stability & Anonymous Order —');
  Donation.resetForm();
  Donation.setSelectedProgram('PRG-002', 'Bantuan Biaya Kuliah');
  Donation.setActiveChannel('MIDTRANS');

  let attemptCount = 0;
  const capturedOrderPayloads = [];
  sandbox.API.createDonationOrder = async (orderPayload) => {
    attemptCount++;
    capturedOrderPayloads.push(orderPayload);
    if (attemptCount === 1) {
      throw new Error('Failed to fetch (simulated timeout)');
    }
    return {
      success: true,
      order_id: 'INV-IDEM-' + attemptCount,
      snap_token: 'mock-snap-' + attemptCount,
      gross_amount: orderPayload.amount,
      is_mock: true
    };
  };

  const anonInput = {
    name: 'Rahasia Donatur',
    isAnonymous: true,
    amount: 50000,
    method: 'MIDTRANS',
    message: 'Doa tulus',
    programId: 'PRG-002'
  };

  // Attempt 1 (network timeout)
  Donation.setPendingInput(anonInput);
  await Donation.confirmDonation();
  // Attempt 2 (retry same payload)
  Donation.setPendingInput(anonInput);
  await Donation.confirmDonation();
  // Attempt 3 (intentional new submission with same payload after previous succeeded)
  Donation.setPendingInput(anonInput);
  await Donation.confirmDonation();

  test('3 percobaan createDonationOrder terekam', capturedOrderPayloads.length === 3);
  test('Donasi anonim mengirim is_anonymous: true dan donor_name "Anonim"',
    capturedOrderPayloads[0].is_anonymous === true && capturedOrderPayloads[0].donor_name === 'Anonim');
  test('Retry setelah timeout memakai idempotency_key yang SAMA',
    Boolean(capturedOrderPayloads[0].idempotency_key) &&
    capturedOrderPayloads[0].idempotency_key === capturedOrderPayloads[1].idempotency_key);
  test('Submit baru setelah order sebelumnya sukses memakai idempotency_key BERBEDA',
    Boolean(capturedOrderPayloads[2].idempotency_key) &&
    capturedOrderPayloads[2].idempotency_key !== capturedOrderPayloads[1].idempotency_key);

  // Requirement 11 (Sprint 3.3.2b): Bank Transfer channel availability & /api/donations/bank-order flow
  console.log('\n— Sprint 3.3.2b: Manual Bank Transfer UI & Channel Availability —');
  Donation.renderAvailableBankChannels([]);
  test('Saat tidak ada rekening aktif, daftar kanal bank kosong dan validateInput(..., requireAvailableBankChannel=true) menolak bank',
    Donation.getAvailableBankChannels().length === 0 &&
    Donation.validateInput({ name: 'Budi', amount: 50000, method: 'BRI', programId: 'PRG-001' }, { requireProgram: true, requireAvailableBankChannel: true }).valid === false);

  Donation.renderAvailableBankChannels([{ channel_code: 'BRI', bank_name: 'BRI' }]);
  test('Saat BRI aktif dari backend, hanya BRI yang terdaftar dan lolos validasi',
    Donation.getAvailableBankChannels().length === 1 &&
    Donation.getAvailableBankChannels()[0].channel_code === 'BRI' &&
    Donation.validateInput({ name: 'Budi', amount: 50000, method: 'BRI', programId: 'PRG-001' }, { requireProgram: true, requireAvailableBankChannel: true }).valid === true &&
    Donation.validateInput({ name: 'Budi', amount: 50000, method: 'BCA', programId: 'PRG-001' }, { requireProgram: true, requireAvailableBankChannel: true }).valid === false);

  let bankOrderCalls = [];
  bankWebhookCalls = [];
  midtransOrderCalls = [];
  sandbox.API.createBankTransferOrder = async (payload) => {
    bankOrderCalls.push(payload);
    return {
      success: true,
      order_id: 'INV/20261125/90001',
      base_amount: payload.amount,
      unique_code: 321,
      total_amount: payload.amount + 321,
      channel_code: payload.channel_code,
      destination_account: {
        channel_code: 'BRI',
        bank_name: 'BRI',
        account_number: 'UNIT-TEST-DEST-001',
        account_holder: 'Unit Test Org'
      },
      donation_status: 'PENDING',
      payment_status: 'INITIATED',
      expires_at: '2026-11-26T10:00:00.000Z'
    };
  };

  Donation.resetForm();
  Donation.renderAvailableBankChannels([{ channel_code: 'BRI', bank_name: 'BRI' }]);
  Donation.setSelectedBank('BRI');
  Donation.setPendingInput({
    name: 'Budi Bank',
    amount: 50000,
    method: 'BRI',
    programId: 'PRG-001',
    message: 'Dukungan pendidikan'
  });
  await Donation.confirmDonation();
  test('Submit Transfer Bank memanggil API.createBankTransferOrder (bukan /webhook/bank dan bukan Midtrans)',
    bankOrderCalls.length === 1 && bankWebhookCalls.length === 0 && midtransOrderCalls.length === 0);
  test('Payload Bank Transfer tidak pernah mengandung gateway_secret',
    bankOrderCalls[0] && bankOrderCalls[0].gateway_secret === undefined && bankOrderCalls[0].channel_code === 'BRI');

  console.log('\n======================================================');
  console.log(`🏁 DONATION UI SUMMARY: ${pass} PASSED, ${fail} FAILED`);
  console.log('======================================================\n');

  if (fail > 0) process.exitCode = 1;
}

runSuite().catch(err => {
  console.error('\x1b[31mFatal test suite error:\x1b[0m', err);
  process.exitCode = 1;
});
