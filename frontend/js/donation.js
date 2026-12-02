/**
 * donation.js - Donation Simulation UI (Form, Confirmation, Status & History)
 *
 * Alur:
 *   1. Validasi input pengguna (nama, nominal, metode, pesan).
 *   2. Tampilkan modal konfirmasi.
 *   3. Mode DEMO/TEST  -> simpan ke simulator lokal (bukan uang nyata).
 *      Mode LIVE       -> wajib centang konfirmasi sebelum mengirim CREDIT.
 *   4. Status PENDING hanya berubah menjadi SUCCESS setelah backend merespons 201.
 */

const Donation = (function() {

  const MIN_AMOUNT = 10000;
  const MAX_AMOUNT = 1000000000;
  const MAX_NAME_LENGTH = 80;
  const MAX_MESSAGE_LENGTH = 200;
  const HISTORY_LIMIT = 25;
  const STORAGE_KEY_HISTORY = 'upi_donation_sim_history';

  const PAYMENT_METHODS = ['BCA', 'MANDIRI', 'BNI', 'BRI', 'BSI', 'JAGO', 'MIDTRANS'];
  const PAYMENT_LABELS = {
    BCA: 'BCA',
    MANDIRI: 'Mandiri',
    BNI: 'BNI',
    BRI: 'BRI',
    BSI: 'BSI',
    JAGO: 'Bank Jago',
    MIDTRANS: 'Midtrans Sandbox (QRIS, GoPay, VA, Kartu Kredit)'
  };

  const STATUS = {
    PENDING: 'PENDING',
    SUCCESS: 'SUCCESS',
    FAILED: 'FAILED'
  };

  let pendingInput = null;
  let activeSnapOrder = null;
  let isSubmitting = false;
  let initialized = false;
  let activeChannel = 'BANK';
  let selectedBank = 'BCA';
  let selectedProgramId = '';
  let selectedProgramTitle = '';
  let availableBankChannels = [];
  let lastAttemptContext = null;

  function computeAttemptFingerprint(input) {
    const data = input || {};
    const isAnon = Boolean(data.isAnonymous || data.is_anonymous);
    const amount = parseAmount(data.amount);
    return JSON.stringify([
      String(data.programId || data.program_id || selectedProgramId || '').trim(),
      String(data.method || '').trim().toUpperCase(),
      isNaN(amount) ? 0 : amount,
      isAnon ? '' : String(data.name || '').trim(),
      isAnon,
      String(data.email || '').trim(),
      String(data.phone || '').trim(),
      String(data.message || '').trim()
    ]);
  }

  function generateIdempotencyKey() {
    const rand = Math.random().toString(16).slice(2, 10);
    return 'idem-' + Date.now() + '-' + rand;
  }

  function getOrCreateIdempotencyKey(input) {
    const fp = computeAttemptFingerprint(input);
    if (lastAttemptContext && !lastAttemptContext.completed && lastAttemptContext.fingerprint === fp) {
      return lastAttemptContext.idempotencyKey;
    }
    const newKey = generateIdempotencyKey();
    lastAttemptContext = {
      fingerprint: fp,
      idempotencyKey: newKey,
      completed: false
    };
    return newKey;
  }

  function markAttemptCompleted() {
    if (lastAttemptContext) {
      lastAttemptContext.completed = true;
    }
  }

  function resetIdempotencyContext() {
    lastAttemptContext = null;
  }

  function getSelectedProgramId() {
    return selectedProgramId;
  }

  function getSelectedProgramTitle() {
    return selectedProgramTitle;
  }

  function renderSelectedProgramBanner() {
    if (typeof document === 'undefined') return;
    const banner = document.getElementById('selectedProgramBanner');
    const label = document.getElementById('selectedProgramLabel');
    const hiddenEl = document.getElementById('donationProgramId');
    const selectEl = document.getElementById('programSelect');

    if (hiddenEl) hiddenEl.value = selectedProgramId || '';
    if (selectEl && selectedProgramId) {
      const hasOption = Array.from(selectEl.options || []).some(opt => opt.value === selectedProgramId);
      if (!hasOption && typeof document.createElement === 'function') {
        const opt = document.createElement('option');
        opt.value = selectedProgramId;
        opt.textContent = selectedProgramTitle ? `${selectedProgramTitle} (${selectedProgramId})` : selectedProgramId;
        selectEl.appendChild(opt);
      }
      selectEl.value = selectedProgramId;
    } else if (selectEl && !selectedProgramId) {
      selectEl.value = '';
    }

    if (banner && label) {
      if (selectedProgramId) {
        label.textContent = selectedProgramTitle ? `${selectedProgramTitle} (${selectedProgramId})` : selectedProgramId;
        if (banner.classList) banner.classList.remove('hidden');
      } else {
        label.textContent = '-';
        if (banner.classList) banner.classList.add('hidden');
      }
    }
  }

  function setSelectedProgram(programId, programTitle) {
    selectedProgramId = String(programId || '').trim();
    selectedProgramTitle = String(programTitle || '').trim();
    renderSelectedProgramBanner();
  }

  function populateProgramSelect(programs) {
    if (typeof document === 'undefined') return;
    const selectEl = document.getElementById('programSelect');
    if (!selectEl || !Array.isArray(programs)) return;

    const currentVal = selectedProgramId || selectEl.value || '';
    selectEl.innerHTML = '<option value="">-- Pilih Program Bantuan --</option>';

    programs.forEach(prog => {
      if (!prog || !prog.id) return;
      const opt = document.createElement('option');
      opt.value = String(prog.id).trim();
      opt.textContent = prog.title ? `${prog.title} (${prog.id})` : String(prog.id);
      selectEl.appendChild(opt);
    });

    if (currentVal) {
      const match = programs.find(p => String(p.id).trim() === currentVal);
      if (match) {
        selectedProgramId = String(match.id).trim();
        selectedProgramTitle = String(match.title || '').trim();
      }
    }
    renderSelectedProgramBanner();
  }

  function getActiveChannel() {
    return activeChannel;
  }

  function getSelectedBank() {
    return selectedBank;
  }

  function getAvailableBankChannels() {
    return availableBankChannels.slice();
  }

  function renderAvailableBankChannels(channels) {
    const normalized = Array.isArray(channels)
      ? channels
          .filter(c => c && c.channel_code)
          .map(c => ({
            channel_code: String(c.channel_code).trim().toUpperCase(),
            bank_name: String(c.bank_name || c.channel_code).trim()
          }))
      : [];
    availableBankChannels = normalized;

    if (typeof document === 'undefined') return normalized;
    const bankSelect = document.getElementById('bankSelect');
    const unavailableNotice = document.getElementById('bankChannelUnavailableNotice');

    if (bankSelect) {
      if (normalized.length > 0) {
        bankSelect.innerHTML = normalized.map(ch =>
          `<option value="${escapeHtml(ch.channel_code)}">${escapeHtml(ch.bank_name)}</option>`
        ).join('');
        bankSelect.disabled = false;
        const stillExists = normalized.some(ch => ch.channel_code === selectedBank);
        selectedBank = stillExists ? selectedBank : normalized[0].channel_code;
        bankSelect.value = selectedBank;
      } else {
        bankSelect.innerHTML = '<option value="">Belum ada kanal Transfer Bank aktif</option>';
        bankSelect.value = '';
        bankSelect.disabled = true;
      }
    }

    if (activeChannel === 'BANK') {
      const methodInput = document.getElementById('paymentMethod');
      if (methodInput) {
        methodInput.value = normalized.length > 0 ? selectedBank : '';
      }
    }

    if (unavailableNotice) {
      unavailableNotice.style.display = normalized.length > 0 ? 'none' : 'block';
    }

    return normalized;
  }

  async function loadAvailableBankChannels() {
    if (typeof API === 'undefined' || typeof API.fetchAvailableBankChannels !== 'function') {
      return renderAvailableBankChannels([]);
    }
    try {
      const res = await API.fetchAvailableBankChannels();
      const list = (res && res.success && Array.isArray(res.data)) ? res.data : [];
      return renderAvailableBankChannels(list);
    } catch (e) {
      return renderAvailableBankChannels([]);
    }
  }

  function setSelectedBank(bank) {
    selectedBank = bank || 'BCA';
    if (typeof document !== 'undefined') {
      const bankSelect = document.getElementById('bankSelect');
      if (bankSelect) bankSelect.value = selectedBank;
      if (activeChannel === 'BANK') {
        const methodInput = document.getElementById('paymentMethod');
        if (methodInput) methodInput.value = selectedBank;
      }
    }
  }

  function setActiveChannel(channel) {
    activeChannel = channel === 'MIDTRANS' ? 'MIDTRANS' : 'BANK';

    if (typeof document !== 'undefined') {
      const tabBtnBank = document.getElementById('tabBtnBank');
      const tabBtnMidtrans = document.getElementById('tabBtnMidtrans');
      const tabContentBank = document.getElementById('tabContentBank');
      const tabContentMidtrans = document.getElementById('tabContentMidtrans');
      const bankSelect = document.getElementById('bankSelect');
      const methodInput = document.getElementById('paymentMethod');

      if (activeChannel === 'MIDTRANS') {
        if (tabBtnMidtrans) {
          tabBtnMidtrans.classList.add('active');
          tabBtnMidtrans.setAttribute('aria-selected', 'true');
        }
        if (tabBtnBank) {
          tabBtnBank.classList.remove('active');
          tabBtnBank.setAttribute('aria-selected', 'false');
        }
        if (tabContentMidtrans) tabContentMidtrans.style.display = 'block';
        if (tabContentBank) tabContentBank.style.display = 'none';
        if (methodInput) methodInput.value = 'MIDTRANS';
      } else {
        if (tabBtnBank) {
          tabBtnBank.classList.add('active');
          tabBtnBank.setAttribute('aria-selected', 'true');
        }
        if (tabBtnMidtrans) {
          tabBtnMidtrans.classList.remove('active');
          tabBtnMidtrans.setAttribute('aria-selected', 'false');
        }
        if (tabContentBank) tabContentBank.style.display = 'block';
        if (tabContentMidtrans) tabContentMidtrans.style.display = 'none';
        const currentBank = (bankSelect && bankSelect.value) ? bankSelect.value : (selectedBank || 'BCA');
        selectedBank = currentBank;
        if (methodInput) methodInput.value = currentBank;
      }
    }

    clearFieldError('method');
  }

  /* -------------------------------------------------------------------------
   * Pure helpers (dapat diuji tanpa DOM)
   * ---------------------------------------------------------------------- */

  function formatIDR(amount) {
    const num = Math.round(Number(amount) || 0);
    return 'Rp ' + num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  function parseAmount(value) {
    if (value === null || value === undefined) return NaN;
    const raw = String(value).trim();
    if (!raw) return NaN;
    const digits = raw.replace(/[^\d]/g, '');
    if (!digits) return NaN;
    const parsed = parseInt(digits, 10);
    return raw.indexOf('-') !== -1 ? -parsed : parsed;
  }

  function formatAmountInput(value) {
    const digits = String(value === null || value === undefined ? '' : value)
      .replace(/[^\d]/g, '')
      .replace(/^0+(?=\d)/, '');
    if (!digits) return '';
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  function validateInput(input, options) {
    const data = input || {};
    const opts = options || {};
    const errors = {};
    const isAnonymous = Boolean(data.isAnonymous || data.is_anonymous);

    const name = String(data.name || '').trim();
    if (!isAnonymous) {
      if (!name) {
        errors.name = 'Nama donatur wajib diisi.';
      } else if (name.length < 2) {
        errors.name = 'Nama donatur minimal 2 karakter.';
      } else if (name.length > MAX_NAME_LENGTH) {
        errors.name = 'Nama donatur maksimal ' + MAX_NAME_LENGTH + ' karakter.';
      }
    } else if (name.length > MAX_NAME_LENGTH) {
      errors.name = 'Nama donatur maksimal ' + MAX_NAME_LENGTH + ' karakter.';
    }

    const programId = String(data.programId !== undefined ? data.programId : (data.program_id !== undefined ? data.program_id : '')).trim();
    if (opts.requireProgram && (!programId || !/^[a-zA-Z0-9_-]{1,64}$/.test(programId))) {
      errors.programId = 'Program bantuan wajib dipilih.';
    } else if (programId && !/^[a-zA-Z0-9_-]{1,64}$/.test(programId)) {
      errors.programId = 'Format Program ID tidak valid.';
    }

    const amount = parseAmount(data.amount);
    if (isNaN(amount)) {
      errors.amount = 'Nominal donasi wajib diisi.';
    } else if (amount <= 0) {
      errors.amount = 'Nominal donasi harus lebih besar dari 0.';
    } else if (amount < MIN_AMOUNT) {
      errors.amount = 'Nominal donasi minimal ' + formatIDR(MIN_AMOUNT) + '.';
    } else if (amount > MAX_AMOUNT) {
      errors.amount = 'Nominal donasi maksimal ' + formatIDR(MAX_AMOUNT) + '.';
    }

    const method = String(data.method || '').trim().toUpperCase();
    if (!method) {
      errors.method = opts.requireAvailableBankChannel
        ? 'Kanal Transfer Bank belum tersedia. Silakan pilih metode Midtrans Sandbox.'
        : 'Metode pembayaran wajib dipilih.';
    } else if (PAYMENT_METHODS.indexOf(method) === -1) {
      errors.method = 'Metode pembayaran tidak didukung.';
    } else if (opts.requireAvailableBankChannel && method !== 'MIDTRANS') {
      const isBankAvailable = availableBankChannels.some(ch => ch.channel_code === method);
      if (!isBankAvailable) {
        errors.method = 'Kanal Transfer Bank belum tersedia. Silakan pilih kanal aktif atau gunakan Midtrans Sandbox.';
      }
    }

    const message = String(data.message || '').trim();
    if (message.length > MAX_MESSAGE_LENGTH) {
      errors.message = 'Pesan / doa maksimal ' + MAX_MESSAGE_LENGTH + ' karakter.';
    }

    return {
      valid: Object.keys(errors).length === 0,
      errors: errors,
      normalized: {
        name: isAnonymous ? 'Anonim' : name,
        amount: amount,
        method: method,
        message: message,
        isAnonymous: isAnonymous,
        is_anonymous: isAnonymous,
        programId: programId,
        email: String(data.email || '').trim(),
        phone: String(data.phone || '').trim()
      }
    };
  }

  /**
   * Membangun payload webhook dari input formulir.
   * Tidak pernah mengirim DEBIT dan tidak menerima JSON mentah dari pengguna.
   */
  function buildPayload(input, options) {
    const data = input || {};
    const opts = options || {};
    const mode = opts.mode === 'live' ? 'live' : 'demo';
    const method = String(data.method || '').trim().toUpperCase();
    const name = String(data.name || '').trim();
    const message = String(data.message || '').trim();
    const parsedAmount = parseAmount(data.amount);
    const amount = isNaN(parsedAmount) ? 0 : parsedAmount;

    const nowDate = opts.now ? new Date(opts.now) : new Date();
    const nowMs = isNaN(nowDate.getTime()) ? Date.now() : nowDate.getTime();
    const transactionId = opts.transactionId ||
      (method + '-SIM-' + nowMs + '-' + Math.floor(100 + Math.random() * 900));

    let description = 'Donasi dari ' + name;
    if (message) description += ' - ' + message;
    if (mode === 'demo') description += ' (SIMULASI)';

    return {
      bank: method,
      transaction_id: transactionId,
      transaction_type: 'CREDIT',
      amount: amount,
      description: description,
      transaction_date: nowDate.toISOString()
    };
  }

  function translateBackendErrors(errors) {
    if (!Array.isArray(errors)) return '';

    return errors.map(function(error) {
      const text = String(error || '');
      if (/Bank name is required/i.test(text)) return 'Nama bank wajib diisi.';
      if (/Unsupported bank/i.test(text)) return 'Bank tidak didukung.';
      if (/Amount must be a positive/i.test(text)) return 'Nominal harus berupa angka lebih besar dari 0.';
      if (/Transaction type must be/i.test(text)) return 'Tipe transaksi tidak valid.';
      return text;
    }).join(' ');
  }

  /**
   * Menerjemahkan respons API menjadi status UI.
   * SUCCESS hanya jika HTTP 201 + success true + bukan duplikat.
   * Pesan yang ditampilkan selalu berbahasa Indonesia.
   */
  function mapSubmissionResult(response) {
    const httpStatus = response ? response.status : 0;
    const data = (response && response.data) ? response.data : {};

    if (httpStatus === 201 && data.success === true && !data.duplicate) {
      const tx = data.data || {};
      return {
        status: STATUS.SUCCESS,
        transactionId: tx.transaction_id || data.transaction_id || null,
        message: 'Transaksi berhasil diproses dan disimpan.'
      };
    }

    if (httpStatus === 409 || data.duplicate === true) {
      return {
        status: STATUS.FAILED,
        duplicate: true,
        message: 'Transaksi terdeteksi duplikat dan tidak disimpan ulang.'
      };
    }

    let message = translateBackendErrors(data.errors);
    if (!message && data.error === 'UNAUTHORIZED') {
      message = 'Akses backend ditolak. Periksa Secret Key pada menu Integrasi & Panduan.';
    }
    if (!message && data.error === 'VALIDATION_FAILED') {
      message = 'Validasi backend gagal. Periksa kembali data donasi.';
    }
    if (!message) message = 'Transaksi gagal diproses oleh backend.';

    return { status: STATUS.FAILED, message: message };
  }

  function requiresLiveConfirmation(mode) {
    return mode === 'live';
  }

  function localizeSubmissionError(err) {
    const raw = (err && err.message) ? String(err.message) : '';
    if (!raw) return 'Gagal memproses donasi. Silakan coba lagi.';
    if (/Mode LIVE membutuhkan/i.test(raw)) return raw;
    if (/Respons backend bukan JSON/i.test(raw)) return raw;
    if (/Backend LIVE gagal/i.test(raw)) return raw;
    if (/Failed to fetch|NetworkError|Load failed/i.test(raw)) {
      return 'Gagal menghubungi backend. Periksa koneksi dan konfigurasi mode LIVE.';
    }
    return 'Gagal memproses donasi. Periksa konfigurasi backend dan coba lagi.';
  }

  /* -------------------------------------------------------------------------
   * DOM helpers
   * ---------------------------------------------------------------------- */

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatDateTime(isoString) {
    if (!isoString) return '-';
    try {
      const d = new Date(isoString);
      if (isNaN(d.getTime())) return String(isoString);
      return d.toLocaleString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }) + ' WIB';
    } catch (e) {
      return String(isoString);
    }
  }

  function showToast(message, type) {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = 'toast toast-' + (type || 'info') + ' slide-in';

    let icon = 'ℹ️';
    if (type === 'success') icon = '✅';
    if (type === 'error') icon = '❌';
    if (type === 'warning') icon = '⚠️';

    const iconEl = document.createElement('span');
    iconEl.className = 'toast-icon';
    iconEl.textContent = icon;

    const messageEl = document.createElement('span');
    messageEl.className = 'toast-message';
    messageEl.textContent = String(message == null ? '' : message);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'toast-close';
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => toast.remove());

    toast.appendChild(iconEl);
    toast.appendChild(messageEl);
    toast.appendChild(closeBtn);
    container.appendChild(toast);

    setTimeout(() => {
      toast.classList.add('fade-out');
      setTimeout(() => toast.remove(), 400);
    }, 4500);
  }

  function getMode() {
    try {
      const config = API.getConfig();
      return config && config.mode === 'live' ? 'live' : 'demo';
    } catch (e) {
      return 'demo';
    }
  }

  function loadHistory() {
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(STORAGE_KEY_HISTORY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function saveHistory(list) {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(STORAGE_KEY_HISTORY, JSON.stringify(list.slice(0, HISTORY_LIMIT)));
    } catch (e) {
      // Riwayat bersifat opsional; kegagalan penyimpanan tidak boleh menggagalkan donasi.
    }
  }

  function setFieldError(field, message) {
    if (typeof document === 'undefined') return;
    const errorMap = {
      name: 'errorDonorName',
      amount: 'errorDonationAmount',
      method: 'errorPaymentMethod',
      message: 'errorDonationMessage',
      programId: 'errorDonationProgram'
    };
    const inputMap = {
      name: 'donorName',
      amount: 'donationAmount',
      method: 'paymentMethod',
      message: 'donationMessage',
      programId: 'programSelect'
    };

    const errorEl = document.getElementById(errorMap[field]);
    if (errorEl) errorEl.textContent = message || '';

    const inputEl = document.getElementById(inputMap[field]);
    if (inputEl) {
      if (message) inputEl.classList.add('input-invalid');
      else inputEl.classList.remove('input-invalid');
    }
  }

  function clearFieldError(field) {
    setFieldError(field, '');
  }

  function clearFieldErrors() {
    ['name', 'amount', 'method', 'message', 'programId'].forEach(clearFieldError);
  }

  function readFormInput() {
    let method = 'BCA';
    if (typeof document !== 'undefined') {
      const methodEl = document.getElementById('paymentMethod');
      if (methodEl && methodEl.value) {
        method = methodEl.value;
      } else if (activeChannel === 'MIDTRANS') {
        method = 'MIDTRANS';
      } else {
        const bankSelect = document.getElementById('bankSelect');
        method = (bankSelect && bankSelect.value) ? bankSelect.value : (selectedBank || 'BCA');
      }
    } else {
      method = activeChannel === 'MIDTRANS' ? 'MIDTRANS' : (selectedBank || 'BCA');
    }

    let programId = selectedProgramId || '';
    if (typeof document !== 'undefined') {
      const selectEl = document.getElementById('programSelect');
      const hiddenEl = document.getElementById('donationProgramId');
      if (selectEl && selectEl.value) programId = String(selectEl.value).trim();
      else if (hiddenEl && hiddenEl.value) programId = String(hiddenEl.value).trim();
    }

    const isAnonymous = Boolean(typeof document !== 'undefined' && document.getElementById('donorAnonymous') && document.getElementById('donorAnonymous').checked);

    return {
      name: (typeof document !== 'undefined' && document.getElementById('donorName')) ? document.getElementById('donorName').value : '',
      amount: (typeof document !== 'undefined' && document.getElementById('donationAmount')) ? document.getElementById('donationAmount').value : '',
      method: method,
      message: (typeof document !== 'undefined' && document.getElementById('donationMessage')) ? document.getElementById('donationMessage').value : '',
      email: (typeof document !== 'undefined' && document.getElementById('donorEmail')) ? document.getElementById('donorEmail').value : '',
      phone: (typeof document !== 'undefined' && document.getElementById('donorPhone')) ? document.getElementById('donorPhone').value : '',
      programId: programId,
      isAnonymous: isAnonymous
    };
  }

  function updateAmountPreview() {
    if (typeof document === 'undefined') return;
    const input = document.getElementById('donationAmount');
    const preview = document.getElementById('amountPreview');
    if (!input || !preview) return;

    const amount = parseAmount(input.value);
    const valid = !isNaN(amount) && amount > 0;
    preview.innerHTML = 'Nominal: <strong>' + (valid ? formatIDR(amount) : 'Rp 0') + '</strong>';
  }

  function updateMessageCounter() {
    if (typeof document === 'undefined') return;
    const input = document.getElementById('donationMessage');
    const counter = document.getElementById('messageCounter');
    if (!input || !counter) return;
    counter.textContent = input.value.length + ' / ' + MAX_MESSAGE_LENGTH;
  }

  function resetForm() {
    const form = (typeof document !== 'undefined') ? document.getElementById('donationForm') : null;
    if (form) form.reset();

    const amountInput = (typeof document !== 'undefined') ? document.getElementById('donationAmount') : null;
    if (amountInput) amountInput.value = '';

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.quick-amount-btn').forEach(btn => btn.classList.remove('active'));
      const bankSelect = document.getElementById('bankSelect');
      if (bankSelect) bankSelect.value = 'BCA';
    }

    selectedBank = 'BCA';
    setActiveChannel('BANK');
    renderSelectedProgramBanner();
    resetIdempotencyContext();

    updateAmountPreview();
    updateMessageCounter();
    clearFieldErrors();
  }

  /* -------------------------------------------------------------------------
   * Mode banner
   * ---------------------------------------------------------------------- */

  function refreshModeBanner() {
    const banner = document.getElementById('donationModeBanner');
    if (!banner) return;

    const mode = getMode();
    const isLive = mode === 'live';

    banner.className = 'donation-mode-banner ' + (isLive ? 'mode-live' : 'mode-demo');

    const icon = banner.querySelector('.donation-mode-icon');
    if (icon) icon.textContent = isLive ? '🔴' : '🧪';

    const title = document.getElementById('donationModeTitle');
    if (title) {
      title.textContent = isLive
        ? 'Mode LIVE — Transaksi Nyata'
        : 'Mode DEMO / TEST — Simulasi';
    }

    const desc = document.getElementById('donationModeDesc');
    if (desc) {
      desc.textContent = isLive
        ? 'Transaksi akan dikirim sebagai CREDIT ke backend LIVE dan dicatat pada Google Sheets. Konfirmasi eksplisit diperlukan sebelum pengiriman.'
        : 'Transaksi hanya disimulasikan di browser ini dan tidak memindahkan uang nyata.';
    }

    const label = document.getElementById('donateNowLabel');
    if (label) {
      label.textContent = isLive
        ? '💝 Donasi Sekarang (LIVE)'
        : '💝 Donasi Sekarang (Simulasi)';
    }

    const disclaimer = document.getElementById('donationDisclaimer');
    if (disclaimer) {
      disclaimer.textContent = isLive
        ? 'Mode LIVE: pastikan Anda memiliki persetujuan sebelum mengirim transaksi CREDIT nyata.'
        : 'Mode DEMO/TEST: transaksi ini bukan uang nyata dan hanya menguji alur sistem.';
    }
  }

  /* -------------------------------------------------------------------------
   * Status panel & history
   * ---------------------------------------------------------------------- */

  function renderStatus(status, entry, message) {
    if (typeof document === 'undefined') return;
    const panel = document.getElementById('donationStatusPanel');
    if (!panel) return;

    const mode = entry && entry.mode ? entry.mode : getMode();
    let className = 'status-idle';
    let icon = '🕓';
    let title = 'Belum ada transaksi';
    let desc = 'Status akan muncul setelah Anda menekan tombol Donasi Sekarang.';

    if (status === STATUS.PENDING) {
      className = 'status-pending';
      icon = '⏳';
      title = 'Menunggu Konfirmasi Backend (PENDING)';
      desc = message || 'Transaksi sedang dikirim dan menunggu respons backend.';
    } else if (status === STATUS.SUCCESS) {
      className = 'status-success';
      icon = '✅';
      title = mode === 'live'
        ? 'Donasi Berhasil (SUCCESS)'
        : 'Simulasi Berhasil (SUCCESS)';
      desc = mode === 'live'
        ? 'Transaksi telah dikonfirmasi oleh backend LIVE dan dicatat pada Google Sheets.'
        : 'Transaksi berhasil disimpan pada simulasi lokal. Ini bukan transaksi uang nyata.';
    } else if (status === STATUS.FAILED) {
      className = 'status-failed';
      icon = '❌';
      title = 'Donasi Gagal (FAILED)';
      desc = message || 'Transaksi gagal diproses.';
    }

    let details = '';
    if (entry) {
      let bankInstructionHtml = '';
      if (entry.bankInstruction && entry.bankInstruction.destination_account) {
        const bi = entry.bankInstruction;
        const acct = bi.destination_account;
        bankInstructionHtml = `
          <div><span>Kanal Bank</span><strong>${escapeHtml(acct.bank_name || bi.channel_code || '-')}</strong></div>
          <div><span>No. Rekening Tujuan</span><strong class="mono-code">${escapeHtml(acct.account_number || '-')}</strong></div>
          <div><span>Atas Nama</span><strong>${escapeHtml(acct.account_holder || '-')}</strong></div>
          <div><span>Nominal Donasi</span><strong>${formatIDR(bi.base_amount)}</strong></div>
          <div><span>Kode Unik</span><strong class="mono-code">${escapeHtml(String(bi.unique_code || 0))}</strong></div>
          <div><span>Total Transfer Tepat</span><strong>${formatIDR(bi.total_amount)}</strong></div>
          <div><span>Batas Waktu</span><strong>${escapeHtml(formatDateTime(bi.expires_at))}</strong></div>
        `;
      }
      details = `
        <div class="donation-status-details">
          <div><span>Nama Donatur</span><strong>${escapeHtml(entry.name || '-')}</strong></div>
          <div><span>Nominal</span><strong>${formatIDR(entry.amount)}</strong></div>
          <div><span>Metode</span><strong>${escapeHtml(PAYMENT_LABELS[entry.method] || entry.method || '-')}</strong></div>
          <div><span>ID Transaksi</span><strong class="mono-code">${escapeHtml(entry.transaction_id || entry.id || '-')}</strong></div>
          ${bankInstructionHtml}
          <div><span>Waktu</span><strong>${escapeHtml(formatDateTime(entry.timestamp))}</strong></div>
        </div>
      `;
    }

    panel.className = 'donation-status-panel ' + className;
    panel.innerHTML = `
      <div class="donation-status-icon">${icon}</div>
      <div class="donation-status-content">
        <div class="donation-status-title">${escapeHtml(title)}</div>
        <div class="donation-status-desc">${escapeHtml(desc)}</div>
        ${details}
      </div>
    `;
  }

  function renderHistory() {
    if (typeof document === 'undefined') return;
    const list = document.getElementById('donationHistoryList');
    if (!list) return;

    const history = loadHistory();
    if (!history.length) {
      list.innerHTML = '<div class="empty-state">Belum ada riwayat simulasi donasi.</div>';
      return;
    }

    list.innerHTML = history.map(item => {
      const status = item.status === STATUS.SUCCESS
        ? STATUS.SUCCESS
        : (item.status === STATUS.FAILED ? STATUS.FAILED : STATUS.PENDING);
      const mode = item.mode === 'live' ? 'live' : 'demo';

      return `
        <div class="history-item">
          <div class="history-item-top">
            <div class="history-name">${escapeHtml(item.name || '-')}</div>
            <div class="history-amount">${formatIDR(item.amount)}</div>
          </div>
          <div class="history-meta">
            <span class="sim-status sim-status-${status.toLowerCase()}">${status}</span>
            <span class="mode-tag ${mode}">${mode === 'live' ? 'LIVE' : 'DEMO/TEST'}</span>
            <span>${escapeHtml(PAYMENT_LABELS[item.method] || item.method || '-')}</span>
            <span>${escapeHtml(formatDateTime(item.timestamp))}</span>
          </div>
          ${item.message ? `<div class="history-note">“${escapeHtml(item.message)}”</div>` : ''}
          ${item.note ? `<div class="history-note">${escapeHtml(item.note)}</div>` : ''}
          <div class="history-id">ID: ${escapeHtml(item.transaction_id || item.id || '-')}</div>
        </div>
      `;
    }).join('');
  }

  /* -------------------------------------------------------------------------
   * Confirmation modal & submission
   * ---------------------------------------------------------------------- */

  function setPendingInput(input) {
    pendingInput = input;
  }

  function getPendingInput() {
    return pendingInput;
  }

  function openConfirmModal(input) {
    pendingInput = input;
    if (typeof document === 'undefined') return;
    const mode = getMode();
    const isLive = requiresLiveConfirmation(mode);

    const nameEl = document.getElementById('confirmName');
    const amountEl = document.getElementById('confirmAmount');
    const methodEl = document.getElementById('confirmMethod');
    const messageEl = document.getElementById('confirmMessage');
    const modeEl = document.getElementById('confirmMode');

    if (nameEl) nameEl.textContent = (input.isAnonymous || input.is_anonymous) ? 'Anonim' : input.name;
    if (amountEl) amountEl.textContent = formatIDR(input.amount);
    if (methodEl) methodEl.textContent = PAYMENT_LABELS[input.method] || input.method;
    if (messageEl) messageEl.textContent = input.message || '—';
    if (modeEl) {
      modeEl.textContent = isLive
        ? 'LIVE (transaksi nyata)'
        : 'DEMO / TEST (simulasi)';
    }

    const demoNote = document.getElementById('confirmDemoNote');
    const liveNote = document.getElementById('confirmLiveNote');
    if (demoNote) demoNote.style.display = isLive ? 'none' : 'block';
    if (liveNote) liveNote.style.display = isLive ? 'block' : 'none';

    const checkbox = document.getElementById('confirmLiveCheckbox');
    if (checkbox) checkbox.checked = false;

    const confirmBtn = document.getElementById('btnConfirmDonation');
    if (confirmBtn) {
      confirmBtn.disabled = isLive;
      confirmBtn.textContent = 'Konfirmasi Donasi';
    }

    const modal = document.getElementById('donationConfirmModal');
    if (modal) modal.classList.add('active');
  }

  function closeConfirmModal(force) {
    if (isSubmitting && !force) return;

    if (typeof document !== 'undefined') {
      const modal = document.getElementById('donationConfirmModal');
      if (modal) modal.classList.remove('active');
    }

    if (!isSubmitting) pendingInput = null;
  }

  function handleSubmit(event) {
    if (event) event.preventDefault();

    if (isSubmitting) {
      showToast('Transaksi sebelumnya masih diproses. Mohon tunggu.', 'warning');
      return;
    }

    clearFieldErrors();

    const validation = validateInput(readFormInput(), {
      requireProgram: true,
      requireAvailableBankChannel: true
    });
    if (!validation.valid) {
      Object.keys(validation.errors).forEach(field => {
        setFieldError(field, validation.errors[field]);
      });

      const firstField = Object.keys(validation.errors)[0];
      const focusMap = {
        programId: 'programSelect',
        name: 'donorName',
        amount: 'donationAmount',
        method: 'paymentMethod',
        message: 'donationMessage'
      };
      const focusEl = document.getElementById(focusMap[firstField]);
      if (focusEl && focusEl.focus) focusEl.focus();

      showToast(validation.errors[firstField], 'warning');
      return;
    }

    pendingInput = validation.normalized;
    openConfirmModal(validation.normalized);
  }

  async function confirmDonation() {
    if (!pendingInput || isSubmitting) return;

    const mode = getMode();

    if (requiresLiveConfirmation(mode)) {
      const checkbox = document.getElementById('confirmLiveCheckbox');
      const liveNote = document.getElementById('confirmLiveNote');
      const liveNoteHidden = liveNote && liveNote.style.display === 'none';

      if (!checkbox || !checkbox.checked) {
        if (liveNoteHidden) openConfirmModal(pendingInput);
        showToast('Centang pernyataan konfirmasi sebelum mengirim transaksi LIVE.', 'warning');
        return;
      }
    }

    const input = pendingInput;
    const payload = buildPayload(input, { mode: mode });
    const isAnon = Boolean(input.isAnonymous || input.is_anonymous);
    const displayDonorName = isAnon ? 'Anonim' : input.name;

    isSubmitting = true;
    const confirmBtn = (typeof document !== 'undefined') ? document.getElementById('btnConfirmDonation') : null;
    const donateBtn = (typeof document !== 'undefined') ? document.getElementById('btnDonateNow') : null;
    if (confirmBtn) {
      confirmBtn.disabled = true;
      confirmBtn.textContent = 'Memproses...';
    }
    if (donateBtn) donateBtn.disabled = true;
    closeConfirmModal(true);

    const entry = {
      id: payload.transaction_id,
      transaction_id: payload.transaction_id,
      name: displayDonorName,
      amount: input.amount,
      method: input.method,
      message: input.message,
      mode: mode,
      status: STATUS.PENDING,
      timestamp: new Date().toISOString(),
      note: 'Menunggu konfirmasi backend...'
    };

    const history = loadHistory();
    history.unshift(entry);
    saveHistory(history);
    renderHistory();

    renderStatus(
      STATUS.PENDING,
      entry,
      'Transaksi sedang dikirim ke ' + (mode === 'live' ? 'backend LIVE' : 'simulator lokal') + '.'
    );

    // ── MIDTRANS PAYMENT GATEWAY FLOW ──────────────────────────────────────
    if (input.method === 'MIDTRANS') {
      const idempotencyKey = getOrCreateIdempotencyKey(input);
      try {
        const resolvedProgramId = String(input.programId || selectedProgramId || '').trim();
        const orderPayload = {
          donor_name: isAnon ? 'Anonim' : input.name,
          amount: input.amount,
          donor_email: input.email || '',
          donor_phone: input.phone || '',
          message_doa: input.message || '',
          is_anonymous: isAnon,
          program_id: resolvedProgramId,
          idempotency_key: idempotencyKey,
          payment_method: 'PAYMENT_GATEWAY',
          channel_code: 'MIDTRANS'
        };

        const response = await API.createDonationOrder(orderPayload);
        if (!response || !response.success) {
          const errCode = String((response && response.error) || '').toUpperCase();
          const errStatus = Number(response && response.statusCode) || 0;
          const retryable = errStatus >= 500 || errStatus === 429 || errCode === 'LOCK_TIMEOUT' || errCode === 'BAD_GATEWAY';
          if (!retryable) {
            markAttemptCompleted();
          }
          throw new Error(response?.message || 'Gagal membuat pesanan donasi di backend.');
        }

        markAttemptCompleted();
        entry.transaction_id = response.order_id;
        entry.id = response.order_id;
        entry.note = 'Pesanan dibuat. Menunggu pembayaran di Snap...';
        saveHistory(history);
        renderHistory();
        renderStatus(STATUS.PENDING, entry, 'Pesanan dibuat (' + response.order_id + '). Silakan selesaikan pembayaran.');

        activeSnapOrder = response;

        // Open real Snap.js or Mock Snap Sandbox Simulator
        if (typeof window !== 'undefined' && window.snap && typeof window.snap.pay === 'function' && !response.is_mock) {
          window.snap.pay(response.snap_token, {
            onSuccess: function(result) {
              handleSnapCallback('success', response.order_id, result);
            },
            onPending: function(result) {
              handleSnapCallback('pending', response.order_id, result);
            },
            onError: function(result) {
              handleSnapCallback('error', response.order_id, result);
            },
            onClose: function() {
              handleSnapCallback('close', response.order_id);
            }
          });
        } else {
          openSnapModal(response);
        }
        return;
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('Donation Midtrans submit error:', err);
        }
        // Network/timeout errors keep lastAttemptContext.completed = false so retry reuses idempotencyKey
        const failureMessage = localizeSubmissionError(err);
        entry.status = STATUS.FAILED;
        entry.note = failureMessage;
        saveHistory(history);
        renderHistory();
        renderStatus(STATUS.FAILED, entry, failureMessage);
        showToast('Donasi gagal: ' + failureMessage, 'error');
        return;
      } finally {
        isSubmitting = false;
        if (confirmBtn) {
          confirmBtn.disabled = false;
          confirmBtn.textContent = 'Konfirmasi Donasi';
        }
        if (donateBtn) donateBtn.disabled = false;
        pendingInput = null;
      }
    }

    // ── MANUAL BANK TRANSFER ORDER FLOW (Sprint 3.3.2b) ────────────────────
    // Public donor form MUST NOT call /webhook/bank and never marks PAID/SUCCESS.
    const bankIdempotencyKey = getOrCreateIdempotencyKey(input);
    try {
      if (typeof API === 'undefined' || typeof API.createBankTransferOrder !== 'function') {
        markAttemptCompleted();
        throw new Error('Kanal Transfer Bank belum tersedia saat ini. Silakan pilih metode Midtrans.');
      }

      const resolvedProgramId = String(input.programId || selectedProgramId || '').trim();
      const bankOrderPayload = {
        program_id: resolvedProgramId,
        amount: input.amount,
        channel_code: String(input.method || selectedBank || '').trim().toUpperCase(),
        donor_name: isAnon ? 'Anonim' : input.name,
        donor_email: input.email || '',
        donor_phone: input.phone || '',
        message_doa: input.message || '',
        is_anonymous: isAnon,
        idempotency_key: bankIdempotencyKey
      };

      const bankRes = await API.createBankTransferOrder(bankOrderPayload);
      if (!bankRes || !bankRes.success || !bankRes.destination_account) {
        const errCode = String((bankRes && bankRes.error) || '').toUpperCase();
        const errStatus = Number(bankRes && bankRes.statusCode) || 0;
        const retryable = errStatus >= 500 || errStatus === 429 || errCode === 'LOCK_TIMEOUT' || errCode === 'BAD_GATEWAY';
        if (!retryable) {
          markAttemptCompleted();
        }
        throw new Error((bankRes && bankRes.message) || 'Kanal Transfer Bank belum tersedia.');
      }

      markAttemptCompleted();
      entry.transaction_id = bankRes.order_id;
      entry.id = bankRes.order_id;
      entry.amount = Number(bankRes.total_amount) || input.amount;
      entry.bankInstruction = {
        order_id: bankRes.order_id,
        base_amount: bankRes.base_amount,
        unique_code: bankRes.unique_code,
        total_amount: bankRes.total_amount,
        channel_code: bankRes.channel_code,
        destination_account: bankRes.destination_account,
        payment_status: bankRes.payment_status || 'INITIATED',
        donation_status: bankRes.donation_status || 'PENDING',
        expires_at: bankRes.expires_at || ''
      };
      entry.note = 'Menunggu transfer tepat ' + formatIDR(bankRes.total_amount) + ' sebelum ' + formatDateTime(bankRes.expires_at) + '.';
      saveHistory(history);
      renderHistory();
      renderStatus(
        STATUS.PENDING,
        entry,
        'Pesanan dibuat (' + bankRes.order_id + '). Silakan transfer tepat ' + formatIDR(bankRes.total_amount) + ' ke rekening tujuan di bawah ini.'
      );
      showToast('Pesanan Transfer Bank dibuat (' + bankRes.order_id + '). Status: PENDING.', 'info');
      return;
    } catch (bankErr) {
      const bankErrMsg = (bankErr && bankErr.message) ? String(bankErr.message) : 'Kanal Transfer Bank belum tersedia.';
      entry.status = STATUS.FAILED;
      entry.note = bankErrMsg;
      saveHistory(history);
      renderHistory();
      renderStatus(STATUS.FAILED, entry, bankErrMsg);
      showToast(bankErrMsg, 'warning');
      return;
    } finally {
      isSubmitting = false;
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Konfirmasi Donasi';
      }
      if (donateBtn) donateBtn.disabled = false;
      pendingInput = null;
    }
  }

  function clearHistory() {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm('Hapus seluruh riwayat simulasi donasi?')) return;
    }

    try {
      localStorage.removeItem(STORAGE_KEY_HISTORY);
    } catch (e) {
      // Abaikan kegagalan localStorage.
    }

    renderHistory();
    showToast('Riwayat simulasi donasi dihapus.', 'info');
  }

  /* -------------------------------------------------------------------------
   * Initialization
   * ---------------------------------------------------------------------- */

  function init() {
    if (initialized) return;

    const form = document.getElementById('donationForm');
    if (!form) return;
    initialized = true;

    form.addEventListener('submit', handleSubmit);

    const amountInput = document.getElementById('donationAmount');
    if (amountInput) {
      amountInput.addEventListener('input', () => {
        amountInput.value = formatAmountInput(amountInput.value);
        const amount = parseAmount(amountInput.value);

        document.querySelectorAll('.quick-amount-btn').forEach(btn => {
          const matches = !isNaN(amount) && Number(btn.dataset.amount) === amount;
          btn.classList.toggle('active', matches);
        });

        updateAmountPreview();
        clearFieldError('amount');
      });
    }

    document.querySelectorAll('.quick-amount-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const amount = Number(btn.dataset.amount);
        if (amountInput) amountInput.value = formatAmountInput(amount);

        document.querySelectorAll('.quick-amount-btn').forEach(other => {
          other.classList.toggle('active', other === btn);
        });

        updateAmountPreview();
        clearFieldError('amount');
      });
    });

    const nameInput = document.getElementById('donorName');
    if (nameInput) nameInput.addEventListener('input', () => clearFieldError('name'));

    const tabBtnBank = document.getElementById('tabBtnBank');
    if (tabBtnBank) {
      tabBtnBank.addEventListener('click', () => setActiveChannel('BANK'));
    }

    const tabBtnMidtrans = document.getElementById('tabBtnMidtrans');
    if (tabBtnMidtrans) {
      tabBtnMidtrans.addEventListener('click', () => setActiveChannel('MIDTRANS'));
    }

    const bankSelect = document.getElementById('bankSelect');
    if (bankSelect) {
      bankSelect.addEventListener('change', () => {
        selectedBank = bankSelect.value;
        if (activeChannel === 'BANK') {
          const methodInput = document.getElementById('paymentMethod');
          if (methodInput) methodInput.value = bankSelect.value;
          clearFieldError('method');
        }
      });
    }

    const methodInput = document.getElementById('paymentMethod');
    if (methodInput) methodInput.addEventListener('change', () => clearFieldError('method'));

    setActiveChannel('BANK');

    const messageInput = document.getElementById('donationMessage');
    if (messageInput) {
      messageInput.addEventListener('input', () => {
        updateMessageCounter();
        clearFieldError('message');
      });
    }

    const checkbox = document.getElementById('confirmLiveCheckbox');
    if (checkbox) {
      checkbox.addEventListener('change', () => {
        const confirmBtn = document.getElementById('btnConfirmDonation');
        if (confirmBtn) confirmBtn.disabled = !checkbox.checked;
      });
    }

    const clearBtn = document.getElementById('btnClearHistory');
    if (clearBtn) clearBtn.addEventListener('click', clearHistory);

    const programSelect = document.getElementById('programSelect');
    if (programSelect) {
      programSelect.addEventListener('change', () => {
        const val = String(programSelect.value || '').trim();
        const selectedOpt = programSelect.options && programSelect.selectedIndex >= 0
          ? programSelect.options[programSelect.selectedIndex]
          : null;
        const rawTitle = selectedOpt && val ? selectedOpt.textContent.replace(/\s*\([^)]+\)\s*$/, '').trim() : '';
        setSelectedProgram(val, rawTitle);
        clearFieldError('programId');
      });
    }

    const anonCheckbox = document.getElementById('donorAnonymous');
    if (anonCheckbox) {
      anonCheckbox.addEventListener('change', () => {
        clearFieldError('name');
      });
    }

    refreshModeBanner();
    renderSelectedProgramBanner();
    renderAvailableBankChannels([]);
    loadAvailableBankChannels();
    renderHistory();
  }

  /* -------------------------------------------------------------------------
   * Midtrans Snap Modal & Status Verification
   * ---------------------------------------------------------------------- */

  function openSnapModal(order) {
    activeSnapOrder = order;
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('midtransSnapModal');
    if (!modal) return;
    const amtEl = document.getElementById('snapModalAmount');
    const orderEl = document.getElementById('snapModalOrderId');
    const tokEl = document.getElementById('snapModalToken');
    if (amtEl) amtEl.textContent = formatIDR(order.gross_amount);
    if (orderEl) orderEl.textContent = 'Order ID: ' + (order.order_id || '-');
    if (tokEl) tokEl.textContent = order.snap_token || '-';
    modal.style.display = 'flex';
  }

  function closeSnapModal() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById('midtransSnapModal');
    if (modal) modal.style.display = 'none';
  }

  async function simulateSnapAction(actionType) {
    if (!activeSnapOrder) return;
    const orderId = activeSnapOrder.order_id;
    const grossAmount = activeSnapOrder.gross_amount;
    closeSnapModal();

    const history = loadHistory();
    const entry = history.find(e => e.transaction_id === orderId) || {
      transaction_id: orderId,
      amount: grossAmount,
      method: 'MIDTRANS'
    };

    renderStatus(
      STATUS.PENDING,
      entry,
      'Memproses simulasi Midtrans (' + actionType.toUpperCase() + ')...'
    );

    // If settlement in demo mode, update local transactions so dashboard reflects it
    const mode = getMode();
    if (mode !== 'live' && actionType === 'settlement') {
      const localTx = {
        transaction_id: orderId,
        bank: 'MIDTRANS',
        transaction_date: new Date().toISOString(),
        received_at: new Date().toISOString(),
        transaction_type: 'CREDIT',
        transaction_category: 'DONATION',
        amount: grossAmount,
        description: 'Donasi Bantuan Pendidikan (Midtrans Sandbox)',
        account_alias: 'MIDTRANS-GATEWAY',
        source: 'MIDTRANS_WEBHOOK',
        verification_status: 'VERIFIED',
        processing_status: 'PROCESSED',
        source_message_id: orderId
      };
      if (typeof API.recordLocalDemoTransaction === 'function') {
        await API.recordLocalDemoTransaction(localTx);
      } else if (typeof API.submitWebhookTransaction === 'function') {
        await API.submitWebhookTransaction(localTx);
      }
    }

    await handleSnapCallback(actionType, orderId);
  }

  async function handleSnapCallback(type, orderId, result) {
    closeSnapModal();
    const history = loadHistory();
    const entry = history.find(e => e.transaction_id === orderId) || {
      transaction_id: orderId,
      amount: activeSnapOrder?.gross_amount || 0,
      method: 'MIDTRANS'
    };

    // Callback from frontend is NEVER trusted as final confirmation
    renderStatus(
      STATUS.PENDING,
      entry,
      'Callback Midtrans diterima (' + type.toUpperCase() + '). Memverifikasi status ke backend...'
    );

    await verifyBackendPaymentStatus(orderId, entry, history, 1);
  }

  async function verifyBackendPaymentStatus(orderId, entry, history, attempt) {
    try {
      const statusRes = await API.checkDonationStatus(orderId);
      const isConfirmed = statusRes && statusRes.success &&
        (statusRes.payment_status === 'SUCCESS' || statusRes.donation_status === 'PAID');
      const isRejected = statusRes && statusRes.success &&
        (statusRes.payment_status === 'FAILED' || statusRes.payment_status === 'EXPIRED');

      if (isConfirmed) {
        entry.status = STATUS.SUCCESS;
        entry.note = 'Pembayaran terverifikasi BERHASIL oleh backend.';
        saveHistory(history);
        renderHistory();
        renderStatus(STATUS.SUCCESS, entry, 'Pembayaran terverifikasi BERHASIL oleh backend.');
        showToast('Donasi berhasil dikonfirmasi oleh sistem!', 'success');
        resetForm();
        if (typeof App !== 'undefined' && typeof App.refreshDashboard === 'function') {
          App.refreshDashboard();
        }
        return;
      } else if (isRejected) {
        entry.status = STATUS.FAILED;
        entry.note = 'Status pembayaran: ' + statusRes.payment_status;
        saveHistory(history);
        renderHistory();
        renderStatus(STATUS.FAILED, entry, 'Pembayaran ditolak / kadaluwarsa (' + statusRes.payment_status + ').');
        showToast('Pembayaran: ' + statusRes.payment_status, 'error');
        return;
      }

      // If still PENDING
      if (attempt < 3) {
        setTimeout(function() {
          verifyBackendPaymentStatus(orderId, entry, history, attempt + 1);
        }, 1500);
      } else {
        entry.status = STATUS.PENDING;
        entry.note = 'Menunggu konfirmasi webhook pembayaran.';
        saveHistory(history);
        renderHistory();
        renderStatus(STATUS.PENDING, entry, 'Status: PENDING. Backend akan memperbarui jika mutasi sudah dikonfirmasi.');
        showToast('Status saat ini: PENDING. Menunggu penyelesaian pembayaran.', 'info');
      }
    } catch (err) {
      entry.status = STATUS.PENDING;
      entry.note = 'Menunggu verifikasi: ' + err.message;
      saveHistory(history);
      renderHistory();
    }
  }

  return {
    init,
    refreshModeBanner,
    renderHistory,
    setPendingInput,
    getPendingInput,
    openConfirmModal,
    closeConfirmModal,
    confirmDonation,
    openSnapModal,
    closeSnapModal,
    simulateSnapAction,
    handleSnapCallback,
    verifyBackendPaymentStatus,
    getActiveChannel,
    setActiveChannel,
    getSelectedBank,
    setSelectedBank,
    getAvailableBankChannels,
    renderAvailableBankChannels,
    loadAvailableBankChannels,
    setSelectedProgram,
    getSelectedProgramId,
    getSelectedProgramTitle,
    populateProgramSelect,
    renderSelectedProgramBanner,
    getOrCreateIdempotencyKey,
    resetIdempotencyContext,
    readFormInput,
    resetForm,
    // Pure helpers for automated tests
    formatIDR,
    parseAmount,
    formatAmountInput,
    validateInput,
    buildPayload,
    mapSubmissionResult,
    requiresLiveConfirmation,
    localizeSubmissionError,
    STATUS,
    PAYMENT_METHODS
  };
})();

if (typeof window !== 'undefined') {
  window.Donation = Donation;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Donation;
}
