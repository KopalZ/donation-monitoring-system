/**
 * app.js - Main Application Controller & UI Orchestration
 */

document.addEventListener('DOMContentLoaded', () => {
  App.init();
});

const App = (function() {
  let currentTransactions = [];
  let currentSummary = null;
  let activeTab = 'overview'; // 'overview', 'transactions', 'simulator', 'settings'
  let publicDonorMode = false; // true while an unauthenticated visitor continues as public donor (donation view only)

  // Format IDR helper
  function formatIDR(amount) {
    const num = Math.round(Number(amount) || 0);
    return 'Rp ' + num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  // Normalize bank name into its CSS class suffix (e.g. "Bank Jago" -> "jago")
  function getBankClass(bank) {
    const b = (bank || '').toUpperCase();
    if (b.includes('JAGO')) return 'jago';
    if (b.includes('BRI')) return 'bri';
    if (b.includes('BCA')) return 'bca';
    if (b.includes('MANDIRI')) return 'mandiri';
    if (b.includes('BNI')) return 'bni';
    if (b.includes('BSI')) return 'bsi';
    return 'other';
  }

  // Format date helper
  function formatDateWIB(isoStr) {
    if (!isoStr) return '-';
    try {
      const d = new Date(isoStr);
      return d.toLocaleDateString('id-ID', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      }) + ' WIB';
    } catch (e) {
      return isoStr;
    }
  }

  function showToast(message, type = 'info') {
    const container = document.getElementById('toastContainer');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type} slide-in`;
    
    let icon = 'ℹ️';
    if (type === 'success') icon = '✅';
    if (type === 'error') icon = '❌';
    if (type === 'warning') icon = '⚠️';

    toast.innerHTML = `
      <span class="toast-icon">${icon}</span>
      <span class="toast-message">${message}</span>
      <button class="toast-close" onclick="this.parentElement.remove()">✕</button>
    `;

    container.appendChild(toast);
    setTimeout(() => {
      toast.classList.add('fade-out');
      setTimeout(() => toast.remove(), 400);
    }, 4500);
  }

  /**
   * Initialize Application
   */
  async function init() {
    setupNavigation();
    setupFilters();
    setupSimulatorUI();
    setupSettingsUI();
    setupAuth();
    if (typeof Donation !== 'undefined' && typeof Donation.init === 'function') {
      Donation.init();
    }
    startLiveClock();

    await refreshDashboard();
  }

  /**
   * Setup Auth integration and event listeners
   */
  function setupAuth() {
    if (typeof Auth === 'undefined') return;

    // Setup logout button listener
    const logoutBtn = document.getElementById('btnAuthLogout');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        await handleLogout();
      });
    }

    // Subscribe to Auth state changes
    Auth.subscribe((state, user, error) => {
      renderAuthUI(state, user, error);
      updateNavVisibility();

      // After a successful login, reload dashboard data for the revealed view
      if (state === 'authenticated') {
        refreshDashboard();
      }

      // If user became unauthenticated or role changed, check if activeTab is still allowed
      const isLive = API.getConfig().mode === 'live';
      if (isLive) {
        if (activeTab === 'overview' && !Auth.hasPermission('VIEW_FINANCIAL_SUMMARY')) {
          showForbiddenView('VIEW_FINANCIAL_SUMMARY', 'Ringkasan Keuangan Internal');
        } else if (activeTab === 'transactions' && !Auth.hasPermission('VIEW_TRANSACTIONS')) {
          showForbiddenView('VIEW_TRANSACTIONS', 'Daftar Mutasi Transaksi');
        }
      }
    });

    // Lock the chrome immediately (before session check resolves) so
    // internal views never flash for unauthenticated visitors.
    applyAuthGate('loading');

    // Initialize Auth session check
    Auth.init().then(() => {
      renderAuthUI(Auth.getState(), Auth.getUser(), null);
      updateNavVisibility();
      Auth.initGoogleIdentityServices('googleSignInBtnContainer');
    }).catch(err => {
      console.warn('Auth init failed:', err.message);
      renderAuthUI(Auth.getState(), Auth.getUser(), null);
      Auth.initGoogleIdentityServices('googleSignInBtnContainer');
    });
  }

  /**
   * Live Clock WIB
   */
  function startLiveClock() {
    const clockEl = document.getElementById('liveClock');
    if (!clockEl) return;
    function tick() {
      const now = new Date();
      const timeStr = now.toLocaleTimeString('id-ID', { hour12: false }) + ' WIB';
      clockEl.textContent = timeStr;
    }
    tick();
    setInterval(tick, 1000);
  }

  /**
   * Authentication Gate
   * While the user is unauthenticated, the sidebar, topbar and all internal
   * views are hidden (via body.gate-locked) and only the Login Gate is shown.
   * Visitors may continue as "Donatur Publik" to reach the donation form only.
   */
  function applyAuthGate(state) {
    const isAuthenticated = state === 'authenticated';
    const body = document.body;
    if (body && body.classList && typeof body.classList.add === 'function') {
      if (isAuthenticated) {
        body.classList.remove('gate-locked');
      } else {
        body.classList.add('gate-locked');
      }
    }

    const loginSection = document.getElementById('section-login');
    const banner = document.getElementById('publicDonorBanner');

    if (isAuthenticated) {
      publicDonorMode = false;
      if (loginSection) loginSection.classList.add('hidden');
      if (banner) banner.classList.add('hidden');
      const activeSection = document.getElementById(`section-${activeTab}`);
      if (activeSection) activeSection.classList.remove('hidden');
      return;
    }

    // Unauthenticated / loading / error: hide every internal view first
    const sections = document.querySelectorAll('.view-section');
    if (sections && sections.length) {
      for (let i = 0; i < sections.length; i++) {
        if (sections[i] && sections[i].classList) sections[i].classList.add('hidden');
      }
    }
    const forbiddenSec = document.getElementById('section-forbidden');
    if (forbiddenSec) forbiddenSec.classList.add('hidden');

    if (publicDonorMode) {
      const donationSec = document.getElementById('section-donation');
      if (donationSec) donationSec.classList.remove('hidden');
      if (banner) banner.classList.remove('hidden');
      if (loginSection) loginSection.classList.add('hidden');
    } else {
      if (banner) banner.classList.add('hidden');
      if (loginSection) loginSection.classList.remove('hidden');
    }
  }

  function showLoginGate() {
    publicDonorMode = false;
    applyAuthGate('unauthenticated');
  }

  function enterPublicDonorMode() {
    publicDonorMode = true;
    switchTab('donation');
    applyAuthGate('unauthenticated');
    showToast('Mode Donatur Publik — Anda dapat berdonasi tanpa login.', 'info');
  }

  function exitPublicDonorMode() {
    showLoginGate();
  }

  /**
   * Navigation Tab Switcher
   */
  function setupNavigation() {
    const navButtons = document.querySelectorAll('.nav-item');
    navButtons.forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        const tab = btn.dataset.tab;
        switchTab(tab);
      });
    });

    // Mobile menu toggle
    const mobileMenuBtn = document.getElementById('mobileMenuBtn');
    const sidebar = document.querySelector('.sidebar');
    if (mobileMenuBtn && sidebar) {
      mobileMenuBtn.addEventListener('click', () => {
        sidebar.classList.toggle('open');
      });
    }
  }

  function switchTab(tabId) {
    const isLive = API.getConfig().mode === 'live';

    // Unauthenticated visitors may only open the public donation view;
    // everything else returns to the Login Gate.
    const loggedOut = typeof Auth !== 'undefined' && Auth.getState() !== 'authenticated';
    if (loggedOut) {
      if (tabId === 'donation') {
        publicDonorMode = true;
      } else {
        showLoginGate();
        return;
      }
    }

    // Enforce RBAC in LIVE mode
    if (isLive && typeof Auth !== 'undefined') {
      if (tabId === 'overview' && !Auth.hasPermission('VIEW_FINANCIAL_SUMMARY')) {
        activeTab = tabId;
        updateNavActiveTab(tabId);
        showForbiddenView('VIEW_FINANCIAL_SUMMARY', 'Ringkasan Keuangan Internal (Butuh Role: EXECUTIVE, TREASURER, atau ADMIN)');
        const sidebar = document.querySelector('.sidebar');
        if (sidebar) sidebar.classList.remove('open');
        return;
      }
      if (tabId === 'transactions' && !Auth.hasPermission('VIEW_TRANSACTIONS')) {
        activeTab = tabId;
        updateNavActiveTab(tabId);
        showForbiddenView('VIEW_TRANSACTIONS', 'Daftar Mutasi Transaksi Bank (Butuh Role: TREASURER atau ADMIN)');
        const sidebar = document.querySelector('.sidebar');
        if (sidebar) sidebar.classList.remove('open');
        return;
      }
    }

    activeTab = tabId;
    updateNavActiveTab(tabId);

    // Hide forbidden section
    const forbiddenSec = document.getElementById('section-forbidden');
    if (forbiddenSec) forbiddenSec.classList.add('hidden');

    // Update active section
    document.querySelectorAll('.view-section').forEach(sec => {
      if (sec.id === `section-${tabId}`) sec.classList.remove('hidden');
      else sec.classList.add('hidden');
    });

    // Close mobile menu if open
    const sidebar = document.querySelector('.sidebar');
    if (sidebar) sidebar.classList.remove('open');

    // Trigger specific tab refreshes
    if (tabId === 'transactions') {
      applyFilters();
    } else if (tabId === 'overview') {
      refreshDashboard();
    } else if (tabId === 'donation') {
      if (typeof Donation !== 'undefined' && typeof Donation.refreshModeBanner === 'function') {
        Donation.refreshModeBanner();
        Donation.renderHistory();
      }
    }
  }

  function updateNavActiveTab(tabId) {
    document.querySelectorAll('.nav-item').forEach(b => {
      if (b.dataset.tab === tabId) b.classList.add('active');
      else b.classList.remove('active');
    });
  }

  /**
   * Display 403 Forbidden Access Denied View
   */
  function showForbiddenView(requiredPermission, featureName) {
    // Unauthenticated visitors must never see internal 403 content;
    // they belong on the Login Gate.
    if (typeof Auth !== 'undefined' && Auth.getState() !== 'authenticated') {
      showLoginGate();
      return;
    }
    document.querySelectorAll('.view-section').forEach(sec => sec.classList.add('hidden'));
    const forbiddenSec = document.getElementById('section-forbidden');
    if (forbiddenSec) {
      forbiddenSec.classList.remove('hidden');
    }

    const msgEl = document.getElementById('forbiddenMessage');
    if (msgEl) {
      msgEl.textContent = `Anda tidak memiliki izin (${requiredPermission}) untuk mengakses fitur ${featureName || 'ini'}.`;
    }

    const roleEl = document.getElementById('forbiddenUserRole');
    if (roleEl) {
      const roles = (typeof Auth !== 'undefined' && Auth.getRoles()) || [];
      roleEl.textContent = roles.length > 0 ? roles.join(', ') : 'Belum Login / Pengguna Publik';
    }
  }

  /**
   * Navigate user to their highest allowed default tab
   */
  function navigateToAllowedTab() {
    if (typeof Auth !== 'undefined' && Auth.hasPermission('VIEW_FINANCIAL_SUMMARY')) {
      switchTab('overview');
    } else {
      switchTab('donation');
    }
  }

  /**
   * Update nav items visibility or active indicators based on permissions
   */
  function updateNavVisibility() {
    const isLive = API.getConfig().mode === 'live';
    const navButtons = document.querySelectorAll('.nav-item');

    navButtons.forEach(btn => {
      const perm = btn.dataset.permission;
      if (!perm || !isLive || typeof Auth === 'undefined') {
        btn.classList.remove('nav-item-restricted');
        return;
      }

      const hasPerm = Auth.hasPermission(perm);
      if (hasPerm) {
        btn.classList.remove('nav-item-restricted');
      } else {
        btn.classList.add('nav-item-restricted');
      }
    });
  }

  /**
   * Render Auth Topbar Widget
   */
  function renderAuthUI(state, user, error) {
    const loadingEl = document.getElementById('authLoadingIndicator');
    const unauthEl = document.getElementById('authUnauthenticated');
    const authEl = document.getElementById('authAuthenticated');
    const errorEl = document.getElementById('authErrorMessage');
    const nameEl = document.getElementById('userDisplayName');
    const badgesEl = document.getElementById('userRolesBadges');
    const avatarImg = document.getElementById('userAvatarImg');
    const avatarFallback = document.getElementById('userAvatarFallback');

    if (!unauthEl || !authEl) return;

    if (state === 'loading') {
      if (loadingEl) loadingEl.classList.remove('hidden');
      unauthEl.classList.add('hidden');
      authEl.classList.add('hidden');
      if (errorEl) errorEl.classList.add('hidden');
      applyAuthGate(state);
      return;
    }

    if (loadingEl) loadingEl.classList.add('hidden');

    if (state === 'authenticated' && user) {
      unauthEl.classList.add('hidden');
      authEl.classList.remove('hidden');
      if (errorEl) errorEl.classList.add('hidden');

      if (nameEl) {
        nameEl.textContent = user.display_name || user.name || user.email || 'Pengguna';
      }

      if (badgesEl) {
        const roles = Array.isArray(user.roles) ? user.roles : [];
        badgesEl.innerHTML = roles.map(r => {
          const roleUpper = escapeHtml(String(r).toUpperCase());
          return `<span class="role-badge role-${roleUpper.toLowerCase()}">${roleUpper}</span>`;
        }).join(' ');
      }

      const avatarSrc = user.photo_url || user.picture;
      if (avatarSrc && avatarImg) {
        avatarImg.src = avatarSrc;
        avatarImg.classList.remove('hidden');
        if (avatarFallback) avatarFallback.classList.add('hidden');
      } else if (avatarFallback) {
        const initial = (user.display_name || user.name || user.email || 'U').charAt(0).toUpperCase();
        avatarFallback.textContent = initial;
        avatarFallback.classList.remove('hidden');
        if (avatarImg) avatarImg.classList.add('hidden');
      }
      applyAuthGate(state);
    } else {
      // unauthenticated or error
      authEl.classList.add('hidden');
      unauthEl.classList.remove('hidden');

      if (error && errorEl) {
        errorEl.textContent = error;
        errorEl.classList.remove('hidden');
      } else if (errorEl) {
        errorEl.classList.add('hidden');
      }
      applyAuthGate(state);
    }
  }

  /**
   * Handle user logout with server-side session revocation
   */
  async function handleLogout() {
    if (typeof Auth === 'undefined') return;

    const logoutBtn = document.getElementById('btnLogout') || document.getElementById('btnAuthLogout');
    if (logoutBtn) {
      logoutBtn.disabled = true;
      logoutBtn.textContent = 'Keluar...';
    }

    try {
      const res = await Auth.logout();
      if (res && res.success) {
        showToast('Berhasil keluar dari sistem.', 'success');
        // Re-render the Google Sign-In button on the gate and return to it
        if (typeof Auth.initGoogleIdentityServices === 'function') {
          Auth.initGoogleIdentityServices('googleSignInBtnContainer');
        }
        showLoginGate();
      } else {
        const msg = (res && res.message) ? res.message : 'Pencabutan sesi di server gagal.';
        showToast(`Logout gagal: ${msg}`, 'error');
      }
    } catch (err) {
      showToast(`Logout gagal: ${err.message}`, 'error');
    } finally {
      if (logoutBtn) {
        logoutBtn.disabled = false;
        logoutBtn.innerHTML = '<span class="logout-icon">🚪</span> Keluar';
      }
    }
  }

  /**
   * Refresh all dashboard metrics & render charts
   */
  async function refreshDashboard() {
    const isLive = API.getConfig().mode === 'live';

    // Never fetch internal executive data for an unauthenticated visitor
    if (typeof Auth !== 'undefined' && Auth.getState() !== 'authenticated') {
      return;
    }

    // In LIVE mode, verify permission before fetching internal summary
    if (isLive && typeof Auth !== 'undefined' && !Auth.hasPermission('VIEW_FINANCIAL_SUMMARY')) {
      if (activeTab === 'overview') {
        showForbiddenView('VIEW_FINANCIAL_SUMMARY', 'Ringkasan Keuangan Internal');
      }
      return;
    }

    const refreshBtn = document.getElementById('btnRefresh');
    if (refreshBtn) refreshBtn.classList.add('spinning');

    try {
      currentSummary = await API.fetchSummary();
      
      // Transactions only fetched if user has permission
      const canViewTx = !isLive || (typeof Auth !== 'undefined' && Auth.hasPermission('VIEW_TRANSACTIONS'));
      if (canViewTx) {
        currentTransactions = await API.fetchTransactions();
      } else {
        currentTransactions = [];
      }

      renderKPIs(currentSummary);
      DashboardCharts.renderBankChart(currentSummary.donations_by_bank);
      DashboardCharts.renderTrendChart(currentSummary.daily_totals);
      renderRecentTransactions(currentSummary.recent_transactions);
      renderModeBadge(currentSummary.mode);

      // Also render full transactions if user is on that tab
      if (activeTab === 'transactions' && canViewTx) {
        renderTransactionsTable(currentTransactions);
      }
    } catch (err) {
      console.error('Refresh error:', err);
      renderConnectionError(err);
    } finally {
      if (refreshBtn) refreshBtn.classList.remove('spinning');
    }
  }

  /**
   * Render Mode Badge (Live vs Demo)
   */
  function renderModeBadge(mode) {
    const badge = document.getElementById('modeIndicatorBadge');
    if (!badge) return;
    if (mode === 'live') {
      badge.className = 'status-pill status-live';
      badge.innerHTML = '<span class="pulse-dot"></span> Live Backend Terhubung';
    } else if (mode === 'error') {
      badge.className = 'status-pill status-error';
      badge.innerHTML = '<span class="pulse-dot error"></span> Koneksi Backend Gagal';
    } else {
      badge.className = 'status-pill status-demo';
      badge.innerHTML = '<span class="pulse-dot demo"></span> Mode Simulasi / Demo';
    }
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * LIVE connection failure: never leave stale demo data visible.
   */
  function renderConnectionError(err) {
    const message = (err && err.message) ? err.message : 'Tidak dapat terhubung ke backend LIVE.';
    const safeMessage = escapeHtml(message);

    renderModeBadge('error');

    const placeholders = {
      kpiTotalAccumulated: '—',
      kpiDonationsToday: '—',
      kpiIncomingCount: '—',
      kpiUnverifiedCount: '—',
      kpiVerifiedCount: '—'
    };
    Object.keys(placeholders).forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = placeholders[id];
    });

    const recentBody = document.getElementById('recentTransactionsBody');
    if (recentBody) {
      recentBody.innerHTML = `<tr><td colspan="6" class="empty-state">Koneksi backend LIVE gagal: ${safeMessage}<br><br>Data demo/localStorage tidak ditampilkan.</td></tr>`;
    }

    const fullBody = document.getElementById('fullTransactionsBody');
    if (fullBody) {
      fullBody.innerHTML = `<tr><td colspan="8" class="empty-state">Koneksi backend LIVE gagal: ${safeMessage}<br><br>Data demo/localStorage tidak ditampilkan.</td></tr>`;
    }

    const counter = document.getElementById('tableRowCount');
    if (counter) counter.textContent = 'Menampilkan 0 transaksi';

    if (typeof DashboardCharts !== 'undefined' && DashboardCharts.clear) {
      DashboardCharts.clear();
    }

    showToast('Koneksi backend LIVE gagal: ' + message, 'error');
  }

  /**
   * Render Top KPI Cards
   */
  function renderKPIs(summary) {
    if (!summary || !summary.kpi) return;

    const totalEl = document.getElementById('kpiTotalAccumulated');
    const todayEl = document.getElementById('kpiDonationsToday');
    const countEl = document.getElementById('kpiIncomingCount');
    const unverifiedEl = document.getElementById('kpiUnverifiedCount');
    const verifiedEl = document.getElementById('kpiVerifiedCount');

    if (totalEl) totalEl.textContent = formatIDR(summary.kpi.total_accumulated_donations);
    if (todayEl) todayEl.textContent = formatIDR(summary.kpi.donations_today);
    if (countEl) countEl.textContent = summary.kpi.total_incoming_transactions + ' Transaksi';

    const unverifiedCount = summary.kpi.status_counts.UNVERIFIED || 0;
    const verifiedCount = summary.kpi.status_counts.VERIFIED || 0;
    const reviewCount = summary.kpi.status_counts.NEEDS_REVIEW || 0;

    if (unverifiedEl) unverifiedEl.textContent = `${unverifiedCount} Menunggu Rekonsiliasi`;
    if (verifiedEl) verifiedEl.textContent = `${verifiedCount} Terverifikasi (${reviewCount} Perlu Review)`;
  }

  /**
   * Render Recent Transactions on Overview tab
   */
  function renderRecentTransactions(transactions) {
    const tbody = document.getElementById('recentTransactionsBody');
    if (!tbody) return;

    if (!transactions || transactions.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="empty-state">Belum ada transaksi donasi yang tercatat.</td></tr>`;
      return;
    }

    const isLive = API.getConfig().mode === 'live';
    const canReconcile = !isLive || (typeof Auth !== 'undefined' && Auth.hasPermission('RECONCILE_MUTATION'));

    tbody.innerHTML = transactions.slice(0, 7).map(tx => {
      const isCredit = tx.transaction_type === 'CREDIT';
      const amtClass = isCredit ? 'text-credit' : 'text-debit';
      const amtSign = isCredit ? '+ ' : '- ';
      const safeId = escapeHtml(tx.transaction_id || '-');
      const safeStatus = escapeHtml(tx.verification_status || '');
      const safeBank = escapeHtml(tx.bank || 'Bank');
      const safeDesc = escapeHtml(tx.description || '-');
      const safeAcc = escapeHtml(tx.account_alias || '-');

      const actionBtn = canReconcile
        ? `<button class="btn-action-small" onclick="App.openReconcileModal('${safeId}', '${safeStatus}')" title="Ubah status rekonsiliasi">⚙️ Rekonsiliasi</button>`
        : `<button class="btn-action-small btn-disabled" disabled title="Terkunci: Membutuhkan role TREASURER atau ADMIN">🔒 Terkunci</button>`;

      return `
        <tr>
          <td>
            <div class="bank-pill bank-${getBankClass(tx.bank)}">
              ${safeBank}
            </div>
          </td>
          <td>
            <div class="tx-id">${safeId}</div>
            <div class="tx-date">${formatDateWIB(tx.transaction_date)}</div>
          </td>
          <td>
            <div class="tx-desc">${safeDesc}</div>
            <div class="tx-acc">${safeAcc}</div>
          </td>
          <td class="text-right">
            <span class="tx-amount ${amtClass}">${amtSign}${formatIDR(tx.amount)}</span>
          </td>
          <td>
            ${renderStatusBadge(tx.verification_status)}
          </td>
          <td class="text-center">
            ${actionBtn}
          </td>
        </tr>
      `;
    }).join('');
  }

  /**
   * Status Badges
   */
  function renderStatusBadge(status) {
    switch (status) {
      case 'VERIFIED':
        return '<span class="badge badge-verified">✅ Terverifikasi</span>';
      case 'UNVERIFIED':
        return '<span class="badge badge-unverified">⏳ Belum Rekonsiliasi</span>';
      case 'NEEDS_REVIEW':
        return '<span class="badge badge-review">⚠️ Perlu Review</span>';
      case 'REJECTED':
        return '<span class="badge badge-rejected">❌ Ditolak / Batal</span>';
      default:
        return `<span class="badge">${status}</span>`;
    }
  }

  /**
   * Full Ledger Table Setup & Filters
   */
  function setupFilters() {
    const bankFilter = document.getElementById('filterBank');
    const statusFilter = document.getElementById('filterStatus');
    const searchInput = document.getElementById('filterSearch');
    const dateRangeFilter = document.getElementById('filterDateRange');
    const exportBtn = document.getElementById('btnExportCSV');

    if (bankFilter) bankFilter.addEventListener('change', applyFilters);
    if (statusFilter) statusFilter.addEventListener('change', applyFilters);
    if (dateRangeFilter) dateRangeFilter.addEventListener('change', applyFilters);
    if (searchInput) {
      searchInput.addEventListener('input', debounce(applyFilters, 300));
    }

    if (exportBtn) {
      exportBtn.addEventListener('click', exportToCSV);
    }
  }

  function debounce(func, wait) {
    let timeout;
    return function(...args) {
      clearTimeout(timeout);
      timeout = setTimeout(() => func.apply(this, args), wait);
    };
  }

  async function applyFilters() {
    const bank = document.getElementById('filterBank')?.value || 'ALL';
    const status = document.getElementById('filterStatus')?.value || 'ALL';
    const search = document.getElementById('filterSearch')?.value || '';
    const dateRange = document.getElementById('filterDateRange')?.value || 'ALL';

    let transactions;
    try {
      transactions = await API.fetchTransactions({
        bank,
        status,
        search
      });
    } catch (err) {
      renderConnectionError(err);
      return;
    }

    // Client-side search fallback (LIVE backend may not support free-text search).
    let filtered = transactions;
    if (search) {
      const q = search.toLowerCase();
      filtered = filtered.filter(tx =>
        (tx.transaction_id && tx.transaction_id.toLowerCase().includes(q)) ||
        (tx.description && tx.description.toLowerCase().includes(q)) ||
        (tx.bank && tx.bank.toLowerCase().includes(q)) ||
        (tx.account_alias && tx.account_alias.toLowerCase().includes(q))
      );
    }

    // Date range filter
    if (dateRange !== 'ALL') {
      const now = new Date();
      filtered = filtered.filter(tx => {
        const txDate = new Date(tx.transaction_date);
        if (isNaN(txDate.getTime())) return true;
        const diffDays = (now - txDate) / (1000 * 60 * 60 * 24);

        if (dateRange === 'TODAY') return diffDays <= 1;
        if (dateRange === '7DAYS') return diffDays <= 7;
        if (dateRange === '30DAYS') return diffDays <= 30;
        return true;
      });
    }

    renderTransactionsTable(filtered);
  }

  function renderTransactionsTable(transactions) {
    const tbody = document.getElementById('fullTransactionsBody');
    const counter = document.getElementById('tableRowCount');
    if (counter) counter.textContent = `Menampilkan ${transactions.length} transaksi`;

    if (!tbody) return;

    if (!transactions || transactions.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="empty-state">Tidak ada transaksi yang cocok dengan kriteria filter.</td></tr>`;
      return;
    }

    const isLive = API.getConfig().mode === 'live';
    const canReconcile = !isLive || (typeof Auth !== 'undefined' && Auth.hasPermission('RECONCILE_MUTATION'));

    tbody.innerHTML = transactions.map(tx => {
      const isCredit = tx.transaction_type === 'CREDIT';
      const amtClass = isCredit ? 'text-credit' : 'text-debit';
      const amtSign = isCredit ? '+ ' : '- ';
      const safeId = escapeHtml(tx.transaction_id || '-');
      const safeStatus = escapeHtml(tx.verification_status || '');
      const safeBank = escapeHtml(tx.bank || 'Bank');
      const safeDesc = escapeHtml(tx.description || '-');
      const safeAcc = escapeHtml(tx.account_alias || '-');
      const safeSource = escapeHtml(tx.source || 'GMAIL_AUTO');

      const actionBtn = canReconcile
        ? `<button class="btn-icon" onclick="App.openReconcileModal('${safeId}', '${safeStatus}')" title="Ubah Status Rekonsiliasi">✏️</button>`
        : `<button class="btn-icon btn-disabled" disabled title="Terkunci: Membutuhkan role TREASURER atau ADMIN">🔒</button>`;

      return `
        <tr>
          <td>
            <div class="bank-pill bank-${getBankClass(tx.bank)}">
              ${safeBank}
            </div>
          </td>
          <td>
            <span class="mono-code">${safeId}</span>
          </td>
          <td>${formatDateWIB(tx.transaction_date)}</td>
          <td>
            <div class="tx-desc">${safeDesc}</div>
            <div class="tx-acc">${safeAcc}</div>
          </td>
          <td>
            <span class="source-tag">${safeSource}</span>
          </td>
          <td class="text-right">
            <span class="tx-amount ${amtClass}">${amtSign}${formatIDR(tx.amount)}</span>
          </td>
          <td>${renderStatusBadge(tx.verification_status)}</td>
          <td class="text-center">
            <div class="action-btn-group">
              ${actionBtn}
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  /**
   * Export to CSV
   */
  async function exportToCSV() {
    let transactions;
    try {
      transactions = await API.fetchTransactions();
    } catch (err) {
      showToast('Gagal mengekspor CSV: ' + err.message, 'error');
      return;
    }
    if (!transactions || transactions.length === 0) {
      showToast('Tidak ada data transaksi untuk diekspor', 'warning');
      return;
    }

    const headers = [
      'Transaction ID',
      'Bank',
      'Tanggal Transaksi',
      'Tipe Transaksi',
      'Nominal (IDR)',
      'Keterangan',
      'Rekening / Alias',
      'Sumber',
      'Status Verifikasi'
    ];

    const rows = transactions.map(t => [
      `"${t.transaction_id}"`,
      `"${t.bank}"`,
      `"${t.transaction_date}"`,
      `"${t.transaction_type}"`,
      t.amount,
      `"${(t.description || '').replace(/"/g, '""')}"`,
      `"${t.account_alias}"`,
      `"${t.source}"`,
      `"${t.verification_status}"`
    ]);

    const csvContent = 'data:text/csv;charset=utf-8,\uFEFF' + [headers.join(','), ...rows.map(e => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `donasi_beasiswa_upi_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    showToast('Laporan CSV donasi berhasil diunduh', 'success');
  }

  /**
   * Modal: Reconcile / Change Status
   */
  function openReconcileModal(txId, currentStatus) {
    const isLive = API.getConfig().mode === 'live';
    if (isLive && typeof Auth !== 'undefined' && !Auth.hasPermission('RECONCILE_MUTATION')) {
      showToast('Akses ditolak: Hanya Bendahara (TREASURER) atau Admin yang dapat merekonsiliasi transaksi.', 'error');
      return;
    }

    const modal = document.getElementById('reconcileModal');
    if (!modal) return;

    const idEl = document.getElementById('modalTxId');
    if (idEl) idEl.textContent = txId;

    const statusEl = document.getElementById('modalCurrentStatus');
    if (statusEl) statusEl.innerHTML = renderStatusBadge(currentStatus);

    const selectEl = document.getElementById('selectNewStatus');
    if (selectEl) selectEl.value = currentStatus;

    modal.dataset.txId = txId;
    modal.classList.add('active');
  }

  function closeReconcileModal() {
    const modal = document.getElementById('reconcileModal');
    if (modal) modal.classList.remove('active');
  }

  async function saveReconciliation() {
    const modal = document.getElementById('reconcileModal');
    if (!modal) return;

    const txId = modal.dataset.txId;
    const newStatus = document.getElementById('selectNewStatus').value;

    try {
      const res = await API.updateStatus(txId, newStatus);
      if (res.success) {
        showToast(`Status transaksi ${txId} berhasil diperbarui menjadi ${newStatus}`, 'success');
        closeReconcileModal();
        await refreshDashboard();
        if (activeTab === 'transactions') applyFilters();
      } else {
        showToast('Gagal memperbarui status: ' + (res.message || 'Error'), 'error');
      }
    } catch (err) {
      showToast('Gagal memperbarui status: ' + err.message, 'error');
    }
  }

  /**
   * Simulator UI Handlers
   */
  function setupSimulatorUI() {
    // 1. Webhook Presets
    const presetButtons = document.querySelectorAll('.btn-preset');
    const jsonEditor = document.getElementById('webhookJsonEditor');
    const sendWebhookBtn = document.getElementById('btnSendWebhook');
    const webhookResponseBox = document.getElementById('webhookResponseBox');

    presetButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        presetButtons.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        const key = btn.dataset.preset;
        if (Simulator.PRESETS[key] && jsonEditor) {
          jsonEditor.value = JSON.stringify(Simulator.PRESETS[key], null, 2);
        }
      });
    });

    // Default preset
    if (jsonEditor && !jsonEditor.value) {
      jsonEditor.value = JSON.stringify(Simulator.PRESETS.bca_500k, null, 2);
    }

    if (sendWebhookBtn) {
      sendWebhookBtn.addEventListener('click', async () => {
        sendWebhookBtn.disabled = true;
        sendWebhookBtn.textContent = 'Mengirim Webhook...';

        try {
          const payload = JSON.parse(jsonEditor.value);

          // Safety: in LIVE mode, never send a real CREDIT without explicit approval.
          if (API.getConfig().mode === 'live' && String(payload.transaction_type || '').toUpperCase() === 'CREDIT') {
            const approved = window.confirm('Mode LIVE: payload ini akan mengirim transaksi CREDIT nyata ke backend. Lanjutkan?');
            if (!approved) {
              showToast('Pengiriman transaksi LIVE dibatalkan.', 'info');
              return;
            }
          }

          const startTime = performance.now();
          const response = await API.submitWebhookTransaction(payload);
          const duration = Math.round(performance.now() - startTime);

          if (webhookResponseBox) {
            const statusClass = response.status === 201 ? 'status-201' : (response.status === 409 ? 'status-409' : 'status-400');
            webhookResponseBox.innerHTML = `
              <div class="response-header">
                <span class="response-status ${statusClass}">HTTP ${response.status}</span>
                <span class="response-time">⏱️ ${duration} ms</span>
              </div>
              <pre class="response-json">${JSON.stringify(response.data, null, 2)}</pre>
            `;
          }

          if (response.status === 201) {
            showToast('✅ Webhook donasi berhasil diproses & disimpan!', 'success');
            await refreshDashboard();
          } else if (response.status === 409) {
            showToast('⚠️ Terdeteksi duplikat! Transaksi tidak disimpan ulang.', 'warning');
          } else {
            showToast('❌ Validasi gagal: ' + JSON.stringify(response.data.errors || response.data.message), 'error');
          }
        } catch (err) {
          if (webhookResponseBox) {
            webhookResponseBox.innerHTML = `<div class="response-error">Error: ${escapeHtml(err.message)}</div>`;
          }
          showToast('Gagal mengirim webhook: ' + err.message, 'error');
        } finally {
          sendWebhookBtn.disabled = false;
          sendWebhookBtn.textContent = '🚀 Kirim Webhook Transaksi';
        }
      });
    }

    // 2. Email Parser Sandbox
    const emailTemplateSelect = document.getElementById('selectEmailTemplate');
    const emailSenderInput = document.getElementById('inputEmailSender');
    const emailSubjectInput = document.getElementById('inputEmailSubject');
    const emailBodyInput = document.getElementById('inputEmailBody');
    const btnTestParser = document.getElementById('btnTestEmailParser');
    const parserResultBox = document.getElementById('parserResultBox');

    function loadSelectedTemplate(key) {
      const tmpl = Simulator.EMAIL_TEMPLATES[key];
      if (tmpl) {
        if (emailSenderInput) emailSenderInput.value = tmpl.sender;
        if (emailSubjectInput) emailSubjectInput.value = tmpl.subject;
        if (emailBodyInput) emailBodyInput.value = tmpl.body;
      }
    }

    if (emailTemplateSelect) {
      emailTemplateSelect.addEventListener('change', (e) => {
        loadSelectedTemplate(e.target.value);
      });
      // Load default
      loadSelectedTemplate('bca_credit');
    }

    if (btnTestParser) {
      btnTestParser.addEventListener('click', () => {
        const sender = emailSenderInput ? emailSenderInput.value : '';
        const subject = emailSubjectInput ? emailSubjectInput.value : '';
        const body = emailBodyInput ? emailBodyInput.value : '';

        const parsed = Simulator.clientParseBankEmail(sender, subject, body);

        if (parserResultBox) {
          if (parsed.status === 'NEEDS_REVIEW') {
            parserResultBox.innerHTML = `
              <div class="alert-review">
                <div class="alert-review-title">⚠️ FORMAT TIDAK DIKENALI / AMBIGU (NEEDS_REVIEW)</div>
                <div class="alert-review-desc">${parsed.reason}</div>
                <div class="alert-review-note">Sistem menandai transaksi ini sebagai <strong>NEEDS_REVIEW</strong> dan tidak menciptakan transaksi dengan data tebakan.</div>
              </div>
            `;
          } else {
            const isCredit = parsed.transaction_type === 'CREDIT';
            parserResultBox.innerHTML = `
              <div class="parsed-card">
                <div class="parsed-card-header">
                  <div class="bank-pill bank-${getBankClass(parsed.bank)}">${parsed.bank}</div>
                  <span class="badge badge-${isCredit ? 'credit' : 'debit'}">${parsed.transaction_type}</span>
                </div>
                <div class="parsed-grid">
                  <div class="parsed-item">
                    <label>Nominal Ekstraksi:</label>
                    <div class="parsed-val-strong ${isCredit ? 'text-credit' : 'text-debit'}">${formatIDR(parsed.amount)}</div>
                  </div>
                  <div class="parsed-item">
                    <label>Rekening (Masked):</label>
                    <div class="parsed-val mono">${parsed.account_alias}</div>
                  </div>
                  <div class="parsed-item">
                    <label>Waktu Transaksi:</label>
                    <div class="parsed-val">${parsed.transaction_date}</div>
                  </div>
                  <div class="parsed-item">
                    <label>Status Awal:</label>
                    <div class="parsed-val"><span class="badge badge-unverified">UNVERIFIED</span></div>
                  </div>
                  <div class="parsed-item full-width">
                    <label>Keterangan / Berita:</label>
                    <div class="parsed-val">${parsed.description}</div>
                  </div>
                </div>
              </div>
            `;
          }
        }
      });
    }
  }

  /**
   * Settings UI Handlers
   */
  function setupSettingsUI() {
    const config = API.getConfig();
    const apiUrlInput = document.getElementById('inputApiUrl');
    const secretKeyInput = document.getElementById('inputSecretKey');
    const modeSelect = document.getElementById('selectAppMode');
    const btnSaveSettings = document.getElementById('btnSaveSettings');
    const btnResetData = document.getElementById('btnResetData');

    if (apiUrlInput) apiUrlInput.value = config.apiUrl || '';
    if (secretKeyInput) secretKeyInput.value = config.secretKey || '';
    if (modeSelect) modeSelect.value = config.mode || 'demo';

    if (btnSaveSettings) {
      btnSaveSettings.addEventListener('click', () => {
        const newCfg = {
          apiUrl: apiUrlInput ? apiUrlInput.value.trim() : '',
          secretKey: secretKeyInput ? secretKeyInput.value.trim() : '',
          mode: modeSelect ? modeSelect.value : 'demo'
        };
        if (newCfg.mode === 'live' && !newCfg.apiUrl) {
          showToast('Mode LIVE membutuhkan URL Backend Netlify.', 'error');
          return;
        }
        API.saveConfig(newCfg);
        showToast('Pengaturan integrasi berhasil disimpan!', 'success');
        if (typeof Donation !== 'undefined' && typeof Donation.refreshModeBanner === 'function') {
          Donation.refreshModeBanner();
        }
        refreshDashboard();
      });
    }

    if (btnResetData) {
      btnResetData.addEventListener('click', () => {
        if (confirm('Kembalikan seluruh data transaksi simulasi ke data awal?')) {
          API.resetLocalData();
          showToast('Data simulasi berhasil di-reset.', 'info');
          refreshDashboard();
          if (activeTab === 'transactions') applyFilters();
        }
      });
    }
  }

  return {
    init,
    refreshDashboard,
    openReconcileModal,
    closeReconcileModal,
    saveReconciliation,
    switchTab,
    handleLogout,
    navigateToAllowedTab,
    renderAuthUI,
    enterPublicDonorMode,
    exitPublicDonorMode,
    showLoginGate,
    updateNavVisibility,
    showForbiddenView,
    getActiveTab: () => activeTab
  };
})();

if (typeof window !== 'undefined') {
  window.App = App;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = App;
}

