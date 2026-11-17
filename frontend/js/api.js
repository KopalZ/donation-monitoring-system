/**
 * api.js - Data Access Layer with Dual-Mode (Live Apps Script / Local Simulation)
 */

const API = (function() {
  const STORAGE_KEY_CONFIG = 'upi_donation_config';
  const STORAGE_KEY_DATA = 'upi_donation_local_txs';

  // In-memory / LocalStorage transactions for Demo Mode
  let localTransactions = [];

  function loadLocalTransactions() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY_DATA);
      if (stored) {
        localTransactions = JSON.parse(stored);
      } else {
        localTransactions = [...INITIAL_TRANSACTIONS];
        saveLocalTransactions();
      }
    } catch (e) {
      localTransactions = [...INITIAL_TRANSACTIONS];
    }
  }

  function saveLocalTransactions() {
    try {
      localStorage.setItem(STORAGE_KEY_DATA, JSON.stringify(localTransactions));
    } catch (e) {
      console.warn('LocalStorage save error:', e);
    }
  }

  // Load config
  function getConfig() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_CONFIG);
      if (saved) {
        return JSON.parse(saved);
      }
    } catch (e) {}
    return {
      apiUrl: '',
      secretKey: '',
      mode: 'demo' // 'demo' or 'live'
    };
  }

  function saveConfig(cfg) {
    localStorage.setItem(STORAGE_KEY_CONFIG, JSON.stringify(cfg));
  }

  // Initialize data
  loadLocalTransactions();

  /**
   * Helper: Calculate summary metrics from an array of transactions
   */
  function computeLocalSummary() {
    let totalAccumulated = 0;
    let donationsToday = 0;
    let totalIncomingCount = 0;
    const bankBreakdown = { BRI: 0, JAGO: 0, BCA: 0, MANDIRI: 0, BNI: 0, BSI: 0, OTHER: 0 };
    const statusCounts = { UNVERIFIED: 0, VERIFIED: 0, NEEDS_REVIEW: 0, REJECTED: 0 };
    const dailyTotals = {};
    const monthlyTotals = {};

    const todayStr = new Date().toISOString().split('T')[0];

    localTransactions.forEach(tx => {
      const isCredit = tx.transaction_type === 'CREDIT';
      const amt = Number(tx.amount) || 0;
      const txDate = tx.transaction_date ? tx.transaction_date.split('T')[0] : todayStr;
      const txMonth = txDate.substring(0, 7);

      if (statusCounts[tx.verification_status] !== undefined) {
        statusCounts[tx.verification_status]++;
      }

      if (isCredit && tx.verification_status !== 'REJECTED') {
        totalAccumulated += amt;
        totalIncomingCount++;

        if (txDate === todayStr) {
          donationsToday += amt;
        }

        let b = (tx.bank || '').toUpperCase();
        if (b.includes('JAGO')) b = 'JAGO';
        if (bankBreakdown[b] !== undefined) {
          bankBreakdown[b] += amt;
        } else {
          bankBreakdown.OTHER += amt;
        }

        dailyTotals[txDate] = (dailyTotals[txDate] || 0) + amt;
        monthlyTotals[txMonth] = (monthlyTotals[txMonth] || 0) + amt;
      }
    });

    return {
      organization: 'Pengelola Beasiswa Ikatan Alumni UPI',
      environment: 'TEST (Sandbox Uji Rekening Pribadi)',
      timestamp: new Date().toISOString(),
      mode: 'demo',
      kpi: {
        total_accumulated_donations: totalAccumulated,
        donations_today: donationsToday,
        total_incoming_transactions: totalIncomingCount,
        status_counts: statusCounts
      },
      donations_by_bank: bankBreakdown,
      daily_totals: dailyTotals,
      monthly_totals: monthlyTotals,
      recent_transactions: localTransactions.slice(0, 15),
      bank_configurations: typeof BANK_READINESS_CONFIG !== 'undefined' ? BANK_READINESS_CONFIG : []
    };
  }

  /**
   * LIVE mode helpers. LIVE uses secure V2 RBAC endpoints with session cookies.
   */
  function isLiveMode(config) {
    return config.mode === 'live';
  }

  function liveBase(config) {
    let base = String(config.apiUrl || '').trim().replace(/\/+$/, '');
    base = base.replace(/\/api(\/v2)?(\/[^/]*)?$/, '');
    base = base.replace(/\/webhook\/bank$/, '');
    return base;
  }

  function liveEndpoint(config, path, params) {
    const base = liveBase(config) || (typeof window !== 'undefined' ? window.location.origin : '');
    const url = new URL(path, base || 'http://localhost');
    Object.keys(params || {}).forEach(key => {
      if (params[key] !== undefined && params[key] !== '' && params[key] !== 'ALL') {
        url.searchParams.set(key, params[key]);
      }
    });
    return url.toString();
  }

  async function readJsonResponse(resp) {
    if (!resp) return {};
    if (typeof resp.text === 'function') {
      const text = await resp.text();
      if (!text) return {};
      try {
        return JSON.parse(text);
      } catch (e) {
        throw new Error(`Respons backend bukan JSON (HTTP ${resp.status}).`);
      }
    }
    if (typeof resp.json === 'function') {
      return await resp.json();
    }
    return {};
  }

  function liveErrorMessage(json, status) {
    if (status === 401) {
      return (json && json.message) || 'Sesi login Anda telah kedaluwarsa atau belum masuk. Silakan login kembali.';
    }
    if (status === 403) {
      return (json && json.message) || 'Akses ditolak (HTTP 403): Role Anda tidak memiliki izin untuk fitur ini.';
    }
    if (json && json.message) return json.message;
    if (json && json.errors && json.errors.length) return json.errors.join('; ');
    if (json && json.error) return json.error;
    return `Backend LIVE gagal (HTTP ${status}).`;
  }

  function deriveWebhookStatus(httpStatus, data) {
    if (httpStatus && httpStatus !== 200) return httpStatus;
    if (data && data.success && !data.duplicate) return 201;
    if (data && data.duplicate) return 409;
    if (data && data.error === 'UNAUTHORIZED') return 401;
    if (data && data.success === false) return 400;
    return httpStatus || 200;
  }

  /**
   * Fetch Dashboard Summary (V2 RBAC /api/v2/summary)
   */
  async function fetchSummary() {
    const config = getConfig();
    if (!isLiveMode(config)) {
      return computeLocalSummary();
    }

    // V2 RBAC Endpoint with credentials: 'include' (no DASHBOARD_SECRET)
    const url = liveEndpoint(config, '/api/v2/summary');

    const resp = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      headers: {
        'Accept': 'application/json'
      }
    });
    const json = await readJsonResponse(resp);

    if (!resp.ok || !json.success || !json.data) {
      if (resp.status === 401 && typeof Auth !== 'undefined' && Auth.checkSession) {
        Auth.checkSession();
      }
      throw new Error(liveErrorMessage(json, resp.status));
    }

    json.data.mode = 'live';
    return json.data;
  }

  /**
   * Fetch Transactions List with filters (V2 RBAC /api/v2/transactions)
   */
  async function fetchTransactions(filters = {}) {
    const config = getConfig();
    if (!isLiveMode(config)) {
      // Local simulation filter (DEMO only)
      let results = [...localTransactions];
      if (filters.bank && filters.bank !== 'ALL') {
        results = results.filter(t => {
          const b = (t.bank || '').toUpperCase();
          const f = filters.bank.toUpperCase();
          if (f === 'JAGO') return b.includes('JAGO');
          return b === f;
        });
      }
      if (filters.status && filters.status !== 'ALL') {
        results = results.filter(t => t.verification_status === filters.status);
      }
      if (filters.search) {
        const q = filters.search.toLowerCase();
        results = results.filter(t =>
          (t.transaction_id && t.transaction_id.toLowerCase().includes(q)) ||
          (t.description && t.description.toLowerCase().includes(q)) ||
          (t.bank && t.bank.toLowerCase().includes(q)) ||
          (t.account_alias && t.account_alias.toLowerCase().includes(q))
        );
      }
      return results;
    }

    // V2 RBAC Endpoint with credentials: 'include'
    const url = liveEndpoint(config, '/api/v2/transactions', {
      bank: filters.bank,
      status: filters.status
    });

    const resp = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      headers: {
        'Accept': 'application/json'
      }
    });
    const json = await readJsonResponse(resp);

    if (!resp.ok || !json.success || !Array.isArray(json.data)) {
      if (resp.status === 401 && typeof Auth !== 'undefined' && Auth.checkSession) {
        Auth.checkSession();
      }
      throw new Error(liveErrorMessage(json, resp.status));
    }

    let txList = json.data;
    if (filters.search) {
      const q = filters.search.toLowerCase();
      txList = txList.filter(t =>
        (t.transaction_id && t.transaction_id.toLowerCase().includes(q)) ||
        (t.description && t.description.toLowerCase().includes(q)) ||
        (t.bank && t.bank.toLowerCase().includes(q)) ||
        (t.account_alias && t.account_alias.toLowerCase().includes(q))
      );
    }
    return txList;
  }

  /**
   * Submit Webhook Transaction
   */
  async function submitWebhookTransaction(payload) {
    const config = getConfig();
    if (!isLiveMode(config)) {
      return simulateLocalWebhook(payload);
    }

    requireLiveConfig(config);
    const url = liveEndpoint(config, '/webhook/bank');

    const resp = await fetch(url, {
      method: 'POST',
      headers: liveHeaders(config),
      body: JSON.stringify(payload)
    });
    const data = await readJsonResponse(resp);
    return { status: deriveWebhookStatus(resp.status, data), data: data };
  }

  /**
   * Local Simulation Engine for Webhook POST
   */
  function simulateLocalWebhook(payload) {
    // 1. Validation
    const errors = [];
    const allowedBanks = ['BRI', 'JAGO', 'BANK JAGO', 'BCA', 'MANDIRI', 'BNI', 'BSI'];

    if (!payload.bank) {
      errors.push('Bank name is required');
    } else if (!allowedBanks.includes(payload.bank.toUpperCase())) {
      errors.push(`Unsupported bank: ${payload.bank}. Allowed: ${allowedBanks.join(', ')}`);
    }

    const amt = Number(payload.amount);
    if (isNaN(amt) || amt <= 0) {
      errors.push('Amount must be a positive numeric value greater than zero');
    }

    const type = (payload.transaction_type || '').toUpperCase();
    if (type !== 'CREDIT' && type !== 'DEBIT') {
      errors.push('Transaction type must be either CREDIT or DEBIT');
    }

    if (errors.length > 0) {
      return {
        status: 400,
        data: { success: false, error: 'VALIDATION_FAILED', errors: errors }
      };
    }

    // 2. Deduplication check
    const existing = localTransactions.find(t => t.transaction_id === payload.transaction_id);
    if (existing) {
      return {
        status: 409,
        data: {
          success: false,
          duplicate: true,
          message: 'Transaction already recorded (Deduplication Check: ID exists).',
          transaction_id: payload.transaction_id
        }
      };
    }

    // 3. Insert new transaction
    const newTx = {
      transaction_id: payload.transaction_id || `${payload.bank}-${Date.now().toString().slice(-6)}`,
      bank: payload.bank,
      transaction_date: payload.transaction_date || new Date().toISOString(),
      received_at: new Date().toISOString(),
      transaction_type: type,
      amount: amt,
      description: payload.description || 'Donasi Beasiswa IKA UPI',
      account_alias: `${payload.bank}-MOCK881`,
      source: 'WEBHOOK_SIMULATION',
      verification_status: 'UNVERIFIED',
      processing_status: 'PROCESSED',
      source_message_id: `wh_sim_${Date.now()}`
    };

    localTransactions.unshift(newTx);
    saveLocalTransactions();

    return {
      status: 201,
      data: {
        success: true,
        message: 'Transaction successfully processed and saved.',
        data: newTx
      }
    };
  }

  /**
   * Create Midtrans Donation Order via BFF
   */
  async function createDonationOrder(payload) {
    const config = getConfig();
    if (!isLiveMode(config)) {
      // Local simulation for demo mode
      const orderId = 'INV-SIM-' + Date.now();
      const grossAmount = Number(payload.amount) || 50000;
      return {
        success: true,
        order_id: orderId,
        gross_amount: grossAmount,
        snap_token: 'mock-snap-token-' + orderId,
        redirect_url: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/mock-snap-token-' + orderId,
        is_mock: true,
        message: 'Order simulasi lokal berhasil dibuat.'
      };
    }

    const endpoint = liveEndpoint(config, '/api/donations/order');
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(payload)
    });
    return await readJsonResponse(resp);
  }

  /**
   * Check Donation Payment Status via BFF
   */
  async function checkDonationStatus(orderId) {
    const config = getConfig();
    if (!isLiveMode(config)) {
      // Local simulation check
      const localTx = localTransactions.find(t => t.transaction_id === orderId || t.source_message_id === orderId);
      if (localTx) {
        return {
          success: true,
          order_id: orderId,
          payment_status: 'SUCCESS',
          donation_status: 'PAID'
        };
      }
      return {
        success: true,
        order_id: orderId,
        payment_status: 'PENDING',
        donation_status: 'PENDING'
      };
    }

    const endpoint = liveEndpoint(config, `/api/donations/status?order_id=${encodeURIComponent(orderId)}`);
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers: { 'Accept': 'application/json' }
    });
    return await readJsonResponse(resp);
  }

  /**
   * Update Verification Status (Reconciliation via /api/v2/verify)
   */
  async function updateStatus(txId, newStatus) {
    const config = getConfig();
    if (isLiveMode(config)) {
      const url = liveEndpoint(config, '/api/v2/verify');

      const resp = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'Accept': 'application/json'
        },
        body: JSON.stringify({ transaction_id: txId, new_status: newStatus })
      });
      const json = await readJsonResponse(resp);
      if (!resp.ok || json.success === false) {
        if (resp.status === 401 && typeof Auth !== 'undefined' && Auth.checkSession) {
          Auth.checkSession();
        }
        throw new Error(liveErrorMessage(json, resp.status));
      }
      return json;
    }

    // Local update (DEMO only)
    const tx = localTransactions.find(t => t.transaction_id === txId);
    if (tx) {
      tx.verification_status = newStatus;
      saveLocalTransactions();
      return { success: true, transaction_id: txId, new_status: newStatus };
    }
    return { success: false, message: 'Transaction not found' };
  }

  /**
   * Reset local simulation data to defaults
   */
  function resetLocalData() {
    localTransactions = [...INITIAL_TRANSACTIONS];
    saveLocalTransactions();
    return localTransactions;
  }

  return {
    getConfig,
    saveConfig,
    fetchSummary,
    fetchTransactions,
    submitWebhookTransaction,
    createDonationOrder,
    checkDonationStatus,
    updateStatus,
    resetLocalData
  };
})();

if (typeof window !== 'undefined') {
  window.API = API;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { API };
}

