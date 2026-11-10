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
    const bankBreakdown = { BRI: 0, JAGO: 0, BCA: 0, Mandiri: 0, BNI: 0, BSI: 0, OTHER: 0 };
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
      mode: getConfig().mode,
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
   * Fetch Dashboard Summary
   */
  async function fetchSummary() {
    const config = getConfig();
    if (config.mode === 'live' && config.apiUrl) {
      try {
        const url = new URL(config.apiUrl);
        url.searchParams.set('action', 'summary');
        if (config.secretKey) {
          url.searchParams.set('api_key', config.secretKey);
        }
        const resp = await fetch(url.toString(), { method: 'GET', mode: 'cors' });
        if (resp.ok) {
          const json = await resp.json();
          if (json.success && json.data) {
            json.data.mode = 'live';
            return json.data;
          }
        }
      } catch (err) {
        console.warn('Live API summary fetch failed, falling back to local simulation:', err);
      }
    }
    return computeLocalSummary();
  }

  /**
   * Fetch Transactions List with filters
   */
  async function fetchTransactions(filters = {}) {
    const config = getConfig();
    if (config.mode === 'live' && config.apiUrl) {
      try {
        const url = new URL(config.apiUrl);
        url.searchParams.set('action', 'transactions');
        if (filters.bank) url.searchParams.set('bank', filters.bank);
        if (filters.status) url.searchParams.set('status', filters.status);
        if (config.secretKey) url.searchParams.set('api_key', config.secretKey);

        const resp = await fetch(url.toString(), { method: 'GET', mode: 'cors' });
        if (resp.ok) {
          const json = await resp.json();
          if (json.success && json.data) {
            return json.data;
          }
        }
      } catch (err) {
        console.warn('Live API transactions fetch failed, falling back to local simulation:', err);
      }
    }

    // Local simulation filter
    let results = [...localTransactions];
    if (filters.bank && filters.bank !== 'ALL') {
      results = results.filter(t => {
        const b = (t.bank || '').toUpperCase();
        const f = filters.bank.toUpperCase();
        // Handle "Bank Jago" or "JAGO" both matching filter JAGO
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

  /**
   * Submit Webhook Transaction
   */
  async function submitWebhookTransaction(payload) {
    const config = getConfig();

    // If live mode is selected
    if (config.mode === 'live' && config.apiUrl) {
      try {
        const url = new URL(config.apiUrl);
        url.searchParams.set('action', 'webhook');
        if (config.secretKey) {
          url.searchParams.set('api_key', config.secretKey);
        }

        const resp = await fetch(url.toString(), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Webhook-Secret': config.secretKey || ''
          },
          body: JSON.stringify(payload)
        });

        const data = await resp.json();
        return { status: resp.status, data: data };
      } catch (err) {
        console.warn('Live Webhook POST failed, falling back to simulation engine:', err);
      }
    }

    // Local Simulation Engine (matches backend validation & deduplication exactly)
    return simulateLocalWebhook(payload);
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
   * Update Verification Status (Reconciliation)
   */
  async function updateStatus(txId, newStatus) {
    const config = getConfig();
    if (config.mode === 'live' && config.apiUrl) {
      try {
        const url = new URL(config.apiUrl);
        url.searchParams.set('action', 'verify');
        if (config.secretKey) url.searchParams.set('api_key', config.secretKey);

        const resp = await fetch(url.toString(), {
          method: 'POST',
          body: JSON.stringify({ transaction_id: txId, new_status: newStatus })
        });
        const json = await resp.json();
        return json;
      } catch (e) {
        console.warn('Live status update failed, updating local state:', e);
      }
    }

    // Local update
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
    updateStatus,
    resetLocalData
  };
})();

