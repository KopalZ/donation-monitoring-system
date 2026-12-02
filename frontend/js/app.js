/**
 * app.js - Main Application Controller & UI Orchestration
 */

document.addEventListener('DOMContentLoaded', () => {
  App.init();
});

const App = (function() {
  let currentTransactions = [];
  let currentSummary = null;
  let activeTab = 'home'; // Public default: 'home', 'programs', 'program-detail', 'transparency', 'donation', 'check-status'
  let viewingLoginGate = false;
  let publicDonorMode = false; // true while an unauthenticated visitor opens donation form from login gate
  let currentPrograms = [];
  let selectedDetailProgram = null;
  const PUBLIC_TABS = ['home', 'programs', 'program-detail', 'transparency', 'donation', 'check-status'];
  const MANAGER_TABS = ['overview', 'transactions', 'reconciliation', 'simulator', 'settings'];
  let activeManualReconDetail = null;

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

      // After an explicit login from the login gate, move to allowed dashboard tab
      if (state === 'authenticated') {
        if (viewingLoginGate) {
          viewingLoginGate = false;
          navigateToAllowedTab();
        } else if (activeTab === 'overview' || activeTab === 'transactions') {
          refreshDashboard();
        }
      } else if (state === 'unauthenticated' && MANAGER_TABS.indexOf(activeTab) !== -1) {
        activeTab = 'home';
        viewingLoginGate = false;
        applyAuthGate('unauthenticated');
      }

      // If user is authenticated and role changed, verify if activeTab is still allowed in LIVE mode
      const isLive = API.getConfig().mode === 'live';
      if (isLive && state === 'authenticated') {
        if (activeTab === 'overview' && !Auth.hasPermission('VIEW_FINANCIAL_SUMMARY')) {
          showForbiddenView('VIEW_FINANCIAL_SUMMARY', 'Ringkasan Keuangan Internal');
        } else if (activeTab === 'transactions' && !Auth.hasPermission('VIEW_TRANSACTIONS')) {
          showForbiddenView('VIEW_TRANSACTIONS', 'Daftar Mutasi Transaksi');
        } else if (activeTab === 'reconciliation' && !Auth.hasPermission('RECONCILE_MUTATION')) {
          showForbiddenView('RECONCILE_MUTATION', 'Antrean Rekonsiliasi Manual');
        }
      }
    });

    // Keep public views accessible immediately while Auth.init resolves in background
    applyAuthGate('unauthenticated');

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
   * Dual-Persona View & Authentication Gate
   * Public tabs (home, programs, transparency, donation, check-status) remain
   * accessible without login. Manager tabs require authenticated session.
   */
  function applyAuthGate(state) {
    const isAuthenticated = state === 'authenticated';
    const body = document.body;
    if (body && body.classList && typeof body.classList.remove === 'function') {
      body.classList.remove('gate-locked');
    }

    const loginSection = document.getElementById('section-login');
    const banner = document.getElementById('publicDonorBanner');
    const forbiddenSec = document.getElementById('section-forbidden');

    if (isAuthenticated) {
      publicDonorMode = false;
      if (banner) banner.classList.add('hidden');
      if (!viewingLoginGate) {
        if (loginSection) loginSection.classList.add('hidden');
        const activeSection = document.getElementById(`section-${activeTab}`);
        if (activeSection) activeSection.classList.remove('hidden');
      }
      return;
    }

    // Unauthenticated / loading / error: allow public sections, protect manager sections
    const sections = document.querySelectorAll('.view-section');
    if (sections && sections.length) {
      for (let i = 0; i < sections.length; i++) {
        if (sections[i] && sections[i].classList) sections[i].classList.add('hidden');
      }
    }
    if (forbiddenSec) forbiddenSec.classList.add('hidden');

    if (viewingLoginGate || MANAGER_TABS.indexOf(activeTab) !== -1) {
      if (banner) banner.classList.add('hidden');
      if (loginSection) loginSection.classList.remove('hidden');
      return;
    }

    const targetTab = PUBLIC_TABS.indexOf(activeTab) !== -1 ? activeTab : 'home';
    activeTab = targetTab;
    updateNavActiveTab(targetTab);
    const activePublicSec = document.getElementById(`section-${targetTab}`);
    if (activePublicSec) activePublicSec.classList.remove('hidden');

    if (banner) {
      if (targetTab === 'donation') banner.classList.remove('hidden');
      else banner.classList.add('hidden');
    }
  }

  function showLoginGate() {
    viewingLoginGate = true;
    publicDonorMode = false;
    document.querySelectorAll('.view-section').forEach(sec => {
      if (sec && sec.classList) sec.classList.add('hidden');
    });
    const forbiddenSec = document.getElementById('section-forbidden');
    if (forbiddenSec) forbiddenSec.classList.add('hidden');
    const loginSection = document.getElementById('section-login');
    if (loginSection) loginSection.classList.remove('hidden');
    const sidebar = document.querySelector('.sidebar');
    if (sidebar) sidebar.classList.remove('open');
    if (typeof Auth !== 'undefined' && typeof Auth.initGoogleIdentityServices === 'function') {
      Auth.initGoogleIdentityServices('googleSignInBtnContainer');
    }
  }

  function enterPublicDonorMode() {
    publicDonorMode = true;
    viewingLoginGate = false;
    switchTab('donation');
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
    const isPublicTab = PUBLIC_TABS.indexOf(tabId) !== -1;

    // Manager views require authentication; public views never force login.
    const loggedOut = typeof Auth !== 'undefined' && Auth.getState() !== 'authenticated';
    if (loggedOut && !isPublicTab) {
      showLoginGate();
      return;
    }

    // Enforce RBAC in LIVE mode for authenticated users accessing manager routes
    if (isLive && !isPublicTab && typeof Auth !== 'undefined') {
      if (tabId === 'overview' && !Auth.hasPermission('VIEW_FINANCIAL_SUMMARY')) {
        activeTab = tabId;
        viewingLoginGate = false;
        updateNavActiveTab(tabId);
        showForbiddenView('VIEW_FINANCIAL_SUMMARY', 'Ringkasan Keuangan Internal (Butuh Role: EXECUTIVE, TREASURER, atau ADMIN)');
        const sidebar = document.querySelector('.sidebar');
        if (sidebar) sidebar.classList.remove('open');
        return;
      }
      if (tabId === 'transactions' && !Auth.hasPermission('VIEW_TRANSACTIONS')) {
        activeTab = tabId;
        viewingLoginGate = false;
        updateNavActiveTab(tabId);
        showForbiddenView('VIEW_TRANSACTIONS', 'Daftar Mutasi Transaksi Bank (Butuh Role: TREASURER atau ADMIN)');
        const sidebar = document.querySelector('.sidebar');
        if (sidebar) sidebar.classList.remove('open');
        return;
      }
      if (tabId === 'reconciliation' && !Auth.hasPermission('RECONCILE_MUTATION')) {
        activeTab = tabId;
        viewingLoginGate = false;
        updateNavActiveTab(tabId);
        showForbiddenView('RECONCILE_MUTATION', 'Antrean Rekonsiliasi Manual (Butuh Role: TREASURER atau ADMIN)');
        const sidebar = document.querySelector('.sidebar');
        if (sidebar) sidebar.classList.remove('open');
        return;
      }
    }

    viewingLoginGate = false;
    activeTab = tabId;
    updateNavActiveTab(tabId);

    // Hide forbidden and login sections
    const forbiddenSec = document.getElementById('section-forbidden');
    if (forbiddenSec) forbiddenSec.classList.add('hidden');
    const loginSec = document.getElementById('section-login');
    if (loginSec) loginSec.classList.add('hidden');

    // Update active section
    document.querySelectorAll('.view-section').forEach(sec => {
      if (sec.id === `section-${tabId}`) sec.classList.remove('hidden');
      else sec.classList.add('hidden');
    });

    // Show public donor banner when unauthenticated visitor opens donation tab
    const banner = document.getElementById('publicDonorBanner');
    if (banner) {
      if (tabId === 'donation' && loggedOut) banner.classList.remove('hidden');
      else banner.classList.add('hidden');
    }

    // Close mobile menu if open
    const sidebar = document.querySelector('.sidebar');
    if (sidebar) sidebar.classList.remove('open');

    // Trigger specific tab refreshes
    if (tabId === 'programs') {
      loadProgramsCatalog();
    } else if (tabId === 'transparency') {
      loadPublicTransparency();
    } else if (tabId === 'transactions') {
      applyFilters();
    } else if (tabId === 'reconciliation') {
      loadReconciliationQueue();
    } else if (tabId === 'overview') {
      refreshDashboard();
    } else if (tabId === 'donation') {
      if (typeof Donation !== 'undefined' && typeof Donation.refreshModeBanner === 'function') {
        Donation.refreshModeBanner();
        if (typeof Donation.renderSelectedProgramBanner === 'function') {
          Donation.renderSelectedProgramBanner();
        }
        Donation.renderHistory();
      }
    }
  }

  function updateNavActiveTab(tabId) {
    const navTarget = tabId === 'program-detail' ? 'programs' : tabId;
    document.querySelectorAll('.nav-item').forEach(b => {
      if (b.dataset.tab === navTarget) b.classList.add('active');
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
        currentSummary = null;
        currentTransactions = [];
        if (typeof DashboardCharts !== 'undefined' && DashboardCharts.clear) {
          DashboardCharts.clear();
        }
        viewingLoginGate = false;
        showToast('Berhasil keluar dari portal pengelola.', 'success');
        if (typeof Auth.initGoogleIdentityServices === 'function') {
          Auth.initGoogleIdentityServices('googleSignInBtnContainer');
        }
        // Return cleanly to public landing page so logout never blocks public access
        switchTab('home');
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
    link.setAttribute('download', `donasi_pendidikan_${new Date().toISOString().split('T')[0]}.csv`);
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

    const txRecord = (currentTransactions || []).find(t => t.transaction_id === txId) ||
      ((currentSummary && Array.isArray(currentSummary.recent_transactions))
        ? currentSummary.recent_transactions.find(t => t.transaction_id === txId)
        : null);
    const isGmailAuto = Boolean(txRecord && String(txRecord.source || '').toUpperCase() === 'GMAIL_AUTO');

    const idEl = document.getElementById('modalTxId');
    if (idEl) idEl.textContent = txId;

    const statusEl = document.getElementById('modalCurrentStatus');
    if (statusEl) statusEl.innerHTML = renderStatusBadge(currentStatus);

    const selectEl = document.getElementById('selectNewStatus');
    if (selectEl) {
      const verifiedOpt = selectEl.querySelector ? selectEl.querySelector('option[value="VERIFIED"]') : null;
      if (verifiedOpt) {
        verifiedOpt.disabled = isGmailAuto;
      }
      selectEl.value = (isGmailAuto && currentStatus === 'UNVERIFIED') ? 'NEEDS_REVIEW' : currentStatus;
    }
    if (isGmailAuto) {
      showToast('Transaksi GMAIL_AUTO harus dipadankan dengan payment_id melalui menu Review Queue Rekonsiliasi untuk status VERIFIED.', 'info');
    }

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

  /**
   * Public Programs Catalog Loader (GET /api/programs)
   * Strictly renders loading, empty, or error states without fabricating data.
   */
  async function loadProgramsCatalog() {
    const statusEl = document.getElementById('programsStatusBanner');
    const emptyEl = document.getElementById('programsEmptyState');
    const gridEl = document.getElementById('programsCatalogGrid');

    if (statusEl) {
      statusEl.className = 'transparency-notice notice-loading';
      statusEl.textContent = 'Memuat daftar program bantuan pendidikan dari server...';
    }
    if (emptyEl && emptyEl.classList) emptyEl.classList.add('hidden');
    if (gridEl) gridEl.innerHTML = '';

    if (typeof API === 'undefined' || typeof API.fetchPrograms !== 'function') {
      if (statusEl) {
        statusEl.className = 'transparency-notice notice-error';
        statusEl.textContent = 'Layanan katalog program belum siap di browser ini.';
      }
      return;
    }

    try {
      const programs = await API.fetchPrograms();
      currentPrograms = Array.isArray(programs) ? programs : [];

      if (typeof Donation !== 'undefined' && typeof Donation.populateProgramSelect === 'function') {
        Donation.populateProgramSelect(currentPrograms);
      }

      if (currentPrograms.length === 0) {
        if (statusEl) {
          statusEl.className = 'transparency-notice';
          statusEl.textContent = 'Belum ada program bantuan pendidikan yang aktif saat ini.';
        }
        if (emptyEl && emptyEl.classList) emptyEl.classList.remove('hidden');
        return;
      }

      if (statusEl) {
        statusEl.className = 'transparency-notice notice-success';
        statusEl.textContent = `Menampilkan ${currentPrograms.length} program bantuan pendidikan aktif.`;
      }

      if (gridEl) {
        gridEl.innerHTML = currentPrograms.map(prog => {
          const safeId = escapeHtml(prog.id || '');
          const safeTitle = escapeHtml(prog.title || 'Program Bantuan');
          const safeCategory = escapeHtml(prog.category || 'Pendidikan');
          const rawDesc = String(prog.description || '');
          const shortDesc = escapeHtml(rawDesc.length > 120 ? rawDesc.slice(0, 117) + '...' : rawDesc);
          const targetAmt = Number(prog.target_amount) || 0;
          const collectedAmt = Number(prog.collected_amount) || 0;
          const pct = Math.max(0, Math.min(100, Number(prog.progress_percentage) || 0));

          return `
            <article class="card program-card" data-program-id="${safeId}">
              <div class="program-card-top">
                <span class="badge badge-unverified">${safeCategory}</span>
                <span class="badge badge-verified">Aktif</span>
              </div>
              <h4 class="program-card-title">${safeTitle}</h4>
              <p class="program-card-desc">${shortDesc || 'Tidak ada deskripsi singkat.'}</p>
              <div class="program-card-progress">
                <div class="program-card-amounts">
                  <span>Terkumpul: <strong>${formatIDR(collectedAmt)}</strong></span>
                  <span>Target: <strong>${formatIDR(targetAmt)}</strong></span>
                </div>
                <div class="progress-track">
                  <div class="progress-fill" style="width: ${pct}%;"></div>
                </div>
                <div class="program-card-pct">${pct.toFixed(1)}% tercapai</div>
              </div>
              <div class="program-card-actions">
                <button type="button" class="btn-outline" onclick="App.openProgramDetail('${safeId}')">Lihat Detail</button>
                <button type="button" class="btn-primary" onclick="App.selectProgramAndDonate('${safeId}', '${safeTitle.replace(/'/g, '&#39;')}')">💝 Donasi</button>
              </div>
            </article>
          `;
        }).join('');
      }
    } catch (err) {
      currentPrograms = [];
      if (gridEl) gridEl.innerHTML = '';
      if (emptyEl && emptyEl.classList) emptyEl.classList.add('hidden');
      if (statusEl) {
        statusEl.className = 'transparency-notice notice-error';
        statusEl.textContent = `Gagal memuat daftar program (${err.message || 'backend belum terjangkau'}). Halaman ini tidak menampilkan data simulasi sebagai katalog nyata.`;
      }
    }
  }

  function openProgramDetail(programId) {
    switchTab('program-detail');
    return loadProgramDetail(programId);
  }

  /**
   * Public Program Detail Loader (GET /api/program_detail?id=...)
   */
  async function loadProgramDetail(programId) {
    const statusEl = document.getElementById('programDetailStatusBanner');
    const contentEl = document.getElementById('programDetailContent');
    const titleEl = document.getElementById('detailProgramTitle');
    const descEl = document.getElementById('detailProgramDescription');
    const catEl = document.getElementById('detailProgramCategory');
    const badgeStatusEl = document.getElementById('detailProgramStatus');
    const codeEl = document.getElementById('detailProgramCode');
    const collectedEl = document.getElementById('detailCollectedAmount');
    const targetEl = document.getElementById('detailTargetAmount');
    const pctEl = document.getElementById('detailProgressPercent');
    const fillEl = document.getElementById('detailProgressBarFill');
    const periodEl = document.getElementById('detailProgramPeriod');
    const donorsEl = document.getElementById('detailRecentDonorsList');

    selectedDetailProgram = null;
    if (contentEl && contentEl.classList) contentEl.classList.add('hidden');
    if (statusEl) {
      statusEl.className = 'transparency-notice notice-loading';
      if (statusEl.classList) statusEl.classList.remove('hidden');
      statusEl.textContent = 'Memuat detail program bantuan...';
    }

    if (typeof API === 'undefined' || typeof API.fetchProgramDetail !== 'function') {
      if (statusEl) {
        statusEl.className = 'transparency-notice notice-error';
        statusEl.textContent = 'Layanan detail program belum siap di browser ini.';
      }
      return;
    }

    try {
      const detail = await API.fetchProgramDetail(programId);
      selectedDetailProgram = detail;

      const pct = Math.max(0, Math.min(100, Number(detail.progress_percentage) || 0));
      if (titleEl) titleEl.textContent = detail.title || '-';
      if (descEl) descEl.textContent = detail.description || '-';
      if (catEl) catEl.textContent = detail.category || 'Pendidikan';
      if (badgeStatusEl) badgeStatusEl.textContent = detail.is_active ? 'Aktif' : 'Tidak Aktif';
      if (codeEl) codeEl.textContent = detail.code ? `${detail.id} • ${detail.code}` : (detail.id || '-');
      if (collectedEl) collectedEl.textContent = formatIDR(detail.collected_amount || 0);
      if (targetEl) targetEl.textContent = formatIDR(detail.target_amount || 0);
      if (pctEl) pctEl.textContent = `${pct.toFixed(1)}%`;
      if (fillEl && fillEl.style) fillEl.style.width = `${pct}%`;
      if (periodEl) {
        const start = detail.start_date ? String(detail.start_date).split('T')[0] : '-';
        const end = detail.end_date ? String(detail.end_date).split('T')[0] : '-';
        periodEl.textContent = `Periode Program: ${start} s/d ${end}`;
      }

      if (donorsEl) {
        const donors = Array.isArray(detail.recent_donors) ? detail.recent_donors : [];
        if (donors.length === 0) {
          donorsEl.innerHTML = '<div class="empty-state">Belum ada donasi terkonfirmasi untuk program ini.</div>';
        } else {
          donorsEl.innerHTML = donors.map(d => {
            const safeName = escapeHtml(d.display_name || 'Anonim');
            const safeTime = escapeHtml(d.time_ago || '');
            const safeDoa = d.message_doa ? `<div class="donor-doa">“${escapeHtml(d.message_doa)}”</div>` : '';
            const alumniBadge = d.is_alumni ? '<span class="badge badge-unverified" style="font-size:10px;">Alumni</span>' : '';
            return `
              <div class="donor-item">
                <div class="donor-item-top">
                  <div class="donor-name-wrap"><strong>${safeName}</strong> ${alumniBadge}</div>
                  <div class="donor-amount">${formatIDR(d.amount || 0)}</div>
                </div>
                <div class="donor-time">${safeTime}</div>
                ${safeDoa}
              </div>
            `;
          }).join('');
        }
      }

      if (statusEl && statusEl.classList) statusEl.classList.add('hidden');
      if (contentEl && contentEl.classList) contentEl.classList.remove('hidden');
    } catch (err) {
      selectedDetailProgram = null;
      if (contentEl && contentEl.classList) contentEl.classList.add('hidden');
      if (statusEl) {
        statusEl.className = 'transparency-notice notice-error';
        if (statusEl.classList) statusEl.classList.remove('hidden');
        statusEl.textContent = `Gagal memuat detail program (${err.message || 'program tidak ditemukan'}).`;
      }
    }
  }

  function selectProgramAndDonate(programId, programTitle) {
    if (typeof Donation !== 'undefined' && typeof Donation.setSelectedProgram === 'function') {
      Donation.setSelectedProgram(programId, programTitle);
    }
    switchTab('donation');
  }

  function donateToSelectedProgram() {
    if (!selectedDetailProgram || !selectedDetailProgram.id) {
      showToast('Pilih program bantuan terlebih dahulu.', 'warning');
      return;
    }
    selectProgramAndDonate(selectedDetailProgram.id, selectedDetailProgram.title || '');
  }

  /**
   * Public Transparency Dashboard Loader (/api/public_stats)
   * Strictly refuses to render synthetic/mock numbers on error or offline state.
   */
  async function loadPublicTransparency() {
    const noticeEl = document.getElementById('publicTransparencyNotice');
    const metaEl = document.getElementById('publicStatsMeta');
    const totalEl = document.getElementById('pubTotalAccumulated');
    const todayEl = document.getElementById('pubDonationsToday');
    const countEl = document.getElementById('pubIncomingCount');
    const ratioEl = document.getElementById('pubVerifiedRatio');
    const emptyChartEl = document.getElementById('publicChartEmptyState');
    const chartWrapperEl = document.getElementById('publicChartWrapper');

    const resetPlaceholders = () => {
      if (totalEl) totalEl.textContent = '—';
      if (todayEl) todayEl.textContent = '—';
      if (countEl) countEl.textContent = '—';
      if (ratioEl) ratioEl.textContent = '—';
      if (metaEl) metaEl.textContent = 'Pembaruan terakhir: Belum tersedia';
      if (chartWrapperEl && chartWrapperEl.classList) chartWrapperEl.classList.add('hidden');
      if (emptyChartEl && emptyChartEl.classList) emptyChartEl.classList.remove('hidden');
      if (typeof DashboardCharts !== 'undefined' && typeof DashboardCharts.clearPublic === 'function') {
        DashboardCharts.clearPublic();
      }
    };

    if (noticeEl) {
      noticeEl.className = 'transparency-notice notice-loading';
      noticeEl.textContent = 'Memuat data statistik publik nyata dari backend...';
    }
    resetPlaceholders();

    if (typeof API === 'undefined' || typeof API.fetchPublicStats !== 'function') {
      if (noticeEl) {
        noticeEl.className = 'transparency-notice notice-error';
        noticeEl.textContent = 'Layanan statistik publik belum siap di browser ini.';
      }
      return;
    }

    try {
      const stats = await API.fetchPublicStats();
      if (totalEl) totalEl.textContent = formatIDR(stats.total_accumulated_donations || 0);
      if (todayEl) todayEl.textContent = formatIDR(stats.donations_today || 0);
      if (countEl) countEl.textContent = `${Number(stats.total_incoming_transactions) || 0} Transaksi`;
      if (ratioEl) ratioEl.textContent = escapeHtml(stats.verified_ratio || '0 / 0');
      if (metaEl) {
        const updatedText = stats.updated_at ? formatDateWIB(stats.updated_at) : '-';
        metaEl.textContent = `Pembaruan terakhir: ${updatedText} • Lingkungan: ${stats.environment || '-'}`;
      }
      if (noticeEl) {
        noticeEl.className = 'transparency-notice notice-success';
        noticeEl.textContent = 'Data statistik publik berhasil dimuat langsung dari layanan /api/public_stats.';
      }
      if (emptyChartEl && emptyChartEl.classList) emptyChartEl.classList.add('hidden');
      if (chartWrapperEl && chartWrapperEl.classList) chartWrapperEl.classList.remove('hidden');
      if (typeof DashboardCharts !== 'undefined' && typeof DashboardCharts.renderPublicBankChart === 'function') {
        DashboardCharts.renderPublicBankChart(stats.donations_by_bank || {});
      }
    } catch (err) {
      resetPlaceholders();
      if (noticeEl) {
        noticeEl.className = 'transparency-notice notice-error';
        noticeEl.textContent = `Data transparansi publik belum tersedia (${err.message || 'backend belum terhubung'}). Halaman ini tidak menampilkan data simulasi sebagai data nyata.`;
      }
    }
  }

  /**
   * Public Order Status Lookup (reuses existing API.checkDonationStatus)
   */
  async function checkPublicDonationStatus() {
    const inputEl = document.getElementById('checkOrderIdInput');
    const resultEl = document.getElementById('checkStatusResultBox');
    const orderId = inputEl ? String(inputEl.value || '').trim() : '';

    if (!orderId) {
      if (resultEl) {
        resultEl.className = 'check-status-result empty-state';
        resultEl.textContent = 'Silakan masukkan Order ID terlebih dahulu.';
      }
      return;
    }

    if (resultEl) {
      resultEl.className = 'check-status-result';
      resultEl.innerHTML = 'Memeriksa status transaksi...';
    }

    try {
      const res = await API.checkDonationStatus(orderId);
      if (!res || res.success === false) {
        if (resultEl) {
          resultEl.innerHTML = `<div class="alert-review"><div class="alert-review-title">Status Tidak Ditemukan</div><div class="alert-review-desc">${escapeHtml((res && res.message) || 'Order ID tidak ditemukan atau belum tercatat.')}</div></div>`;
        }
        return;
      }

      if (resultEl) {
        resultEl.innerHTML = `
          <div class="parsed-card" style="margin-top: 12px;">
            <div class="parsed-grid">
              <div class="parsed-item">
                <label>Order ID</label>
                <div class="parsed-val mono">${escapeHtml(res.order_id || orderId)}</div>
              </div>
              <div class="parsed-item">
                <label>Status Pembayaran</label>
                <div class="parsed-val-strong">${escapeHtml(res.payment_status || 'PENDING')}</div>
              </div>
              <div class="parsed-item">
                <label>Status Donasi</label>
                <div class="parsed-val">${escapeHtml(res.donation_status || 'PENDING')}</div>
              </div>
            </div>
          </div>
        `;
      }
    } catch (err) {
      if (resultEl) {
        resultEl.innerHTML = `<div class="alert-review"><div class="alert-review-title">Gagal Memeriksa Status</div><div class="alert-review-desc">${escapeHtml(err.message || 'Layanan status belum terjangkau.')}</div></div>`;
      }
    }
  }

  /**
   * Manual Reconciliation Review Queue UI (TREASURER / ADMIN)
   */
  async function loadReconciliationQueue() {
    const tbody = document.getElementById('reconQueueBody');
    const filterEl = document.getElementById('reconQueueStatusFilter');
    const statusFilter = filterEl ? filterEl.value : 'ALL';
    if (!tbody) return;

    const isLive = API.getConfig().mode === 'live';
    if (isLive && typeof Auth !== 'undefined' && !Auth.hasPermission('RECONCILE_MUTATION')) {
      showForbiddenView('RECONCILE_MUTATION', 'Antrean Rekonsiliasi Manual');
      return;
    }

    tbody.innerHTML = '<tr><td colspan="7" class="empty-state">Memuat antrean rekonsiliasi manual...</td></tr>';

    try {
      const items = await API.fetchReconciliationQueue({ status: statusFilter, limit: 50 });
      if (!items || items.length === 0) {
        tbody.innerHTML = '<tr><td colspan="7" class="empty-state">Tidak ada transaksi NEEDS_REVIEW atau AMBIGUOUS dalam antrean.</td></tr>';
        return;
      }

      tbody.innerHTML = items.map(item => {
        const safeId = escapeHtml(item.transaction_id || '-');
        const safeBank = escapeHtml(item.bank || '-');
        const safeReviewStatus = escapeHtml(item.review_status || item.verification_status || 'NEEDS_REVIEW');
        const safeReason = escapeHtml(item.reason_message || '-');
        const badgeCls = safeReviewStatus === 'AMBIGUOUS' ? 'badge-rejected' : 'badge-review';

        return `
          <tr>
            <td><div class="bank-pill bank-${getBankClass(item.bank)}">${safeBank}</div></td>
            <td><span class="mono-code">${safeId}</span></td>
            <td>${formatDateWIB(item.transaction_date)}</td>
            <td class="text-right"><span class="tx-amount text-credit">+ ${formatIDR(item.amount)}</span></td>
            <td><span class="badge ${badgeCls}">${safeReviewStatus}</span></td>
            <td><div class="tx-desc">${safeReason}</div></td>
            <td class="text-center">
              <button type="button" class="btn-action-small" onclick="App.openManualReconDetail('${safeId}')">
                🔍 Tinjau &amp; Putuskan
              </button>
            </td>
          </tr>
        `;
      }).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-state">Gagal memuat antrean: ${escapeHtml(err.message)}</td></tr>`;
      showToast('Gagal memuat antrean rekonsiliasi: ' + err.message, 'error');
    }
  }

  async function openManualReconDetail(transactionId) {
    const panel = document.getElementById('manualReconDetailPanel');
    const summaryEl = document.getElementById('manualReconTxSummary');
    const candListEl = document.getElementById('manualReconCandidateList');
    const reasonEl = document.getElementById('manualReconReason');
    const proofEl = document.getElementById('manualReconProofRef');
    const periodGroupEl = document.getElementById('manualReconPeriodExceptionGroup');
    const allowPeriodEl = document.getElementById('manualReconAllowPeriodEx');
    const periodReasonEl = document.getElementById('manualReconPeriodExReason');

    if (!panel || !summaryEl || !candListEl) return;

    const isLive = API.getConfig().mode === 'live';
    if (isLive && typeof Auth !== 'undefined' && !Auth.hasPermission('RECONCILE_MUTATION')) {
      showToast('Akses ditolak: Hanya Bendahara (TREASURER) atau Admin.', 'error');
      return;
    }

    try {
      const detail = await API.fetchReconciliationDetail(transactionId);
      activeManualReconDetail = detail;
      const tx = detail.transaction || {};
      const candidates = Array.isArray(detail.candidates) ? detail.candidates : [];

      summaryEl.innerHTML = `
        <div class="parsed-grid">
          <div class="parsed-item">
            <label>ID Transaksi</label>
            <div class="parsed-val mono">${escapeHtml(tx.transaction_id || '-')}</div>
          </div>
          <div class="parsed-item">
            <label>Bank &amp; Alias Rekening</label>
            <div class="parsed-val">${escapeHtml(tx.bank || '-')} • ${escapeHtml(tx.account_alias || '-')}</div>
          </div>
          <div class="parsed-item">
            <label>Nominal</label>
            <div class="parsed-val-strong">${formatIDR(tx.amount)}</div>
          </div>
          <div class="parsed-item">
            <label>Tanggal Transaksi</label>
            <div class="parsed-val">${formatDateWIB(tx.transaction_date)}</div>
          </div>
          <div class="parsed-item">
            <label>Status Review</label>
            <div class="parsed-val">${escapeHtml(tx.review_status || tx.verification_status || '-')}</div>
          </div>
          <div class="parsed-item">
            <label>Alasan Review</label>
            <div class="parsed-val">${escapeHtml(tx.reason_message || '-')}</div>
          </div>
        </div>
      `;

      const needsPeriodException = candidates.some(c => c.requires_period_exception);
      if (periodGroupEl) {
        periodGroupEl.style.display = needsPeriodException ? 'block' : 'none';
      }
      if (allowPeriodEl) allowPeriodEl.checked = false;
      if (periodReasonEl) periodReasonEl.value = '';
      if (reasonEl) reasonEl.value = '';
      if (proofEl) proofEl.value = '';

      if (candidates.length === 0) {
        candListEl.innerHTML = '<div class="empty-state" style="padding: 12px;">Tidak ditemukan kandidat payment MANUAL_BANK_TRANSFER yang cocok. Anda masih dapat menolak transaksi (REJECT) dengan alasan tercatat.</div>';
      } else {
        candListEl.innerHTML = candidates.map((c, idx) => {
          const safePayId = escapeHtml(c.payment_id || '');
          const safePayNum = escapeHtml(c.payment_number || safePayId);
          const safeChannel = escapeHtml(c.channel_code || '-');
          const safeProg = escapeHtml(c.program_id || '-');
          const safeEligMsg = escapeHtml(c.eligibility_message || '');
          const checkedAttr = (candidates.length === 1 && c.eligible_for_manual_match) ? 'checked' : (idx === 0 ? 'checked' : '');
          const disabledAttr = c.eligible_for_manual_match ? '' : 'disabled';

          return `
            <label style="display:block; border:1px solid #E2E8F0; border-radius:8px; padding:10px 12px; margin-bottom:8px; background:${c.eligible_for_manual_match ? '#F8FAFC' : '#FEF2F2'}; cursor:pointer;">
              <input type="radio" name="manualReconCandidate" value="${safePayId}" ${checkedAttr} ${disabledAttr} style="margin-right:8px;">
              <strong>${safePayNum}</strong> (${safePayId}) — ${safeChannel} • ${formatIDR(c.amount)} • Kode Unik: ${escapeHtml(String(c.unique_code || '-'))} • Program: ${safeProg}
              <div style="font-size:12px; color:#475569; margin-top:4px;">
                Status Payment: ${escapeHtml(c.status || '-')} | Status Donasi: ${escapeHtml(c.donation_status || '-')} | ${safeEligMsg}
              </div>
            </label>
          `;
        }).join('');
      }

      panel.classList.remove('hidden');
    } catch (err) {
      showToast('Gagal memuat detail transaksi: ' + err.message, 'error');
    }
  }

  function closeManualReconDetail() {
    const panel = document.getElementById('manualReconDetailPanel');
    if (panel) panel.classList.add('hidden');
    activeManualReconDetail = null;
  }

  async function submitManualReconciliation(decision) {
    const cleanDecision = String(decision || '').trim().toUpperCase();
    if (cleanDecision !== 'MATCH' && cleanDecision !== 'REJECT') return;

    const txId = activeManualReconDetail && activeManualReconDetail.transaction
      ? activeManualReconDetail.transaction.transaction_id
      : '';
    if (!txId) {
      showToast('Pilih transaksi dari antrean terlebih dahulu.', 'warning');
      return;
    }

    const reasonEl = document.getElementById('manualReconReason');
    const proofEl = document.getElementById('manualReconProofRef');
    const allowPeriodEl = document.getElementById('manualReconAllowPeriodEx');
    const periodReasonEl = document.getElementById('manualReconPeriodExReason');

    const reason = reasonEl ? String(reasonEl.value || '').trim() : '';
    if (!reason) {
      showToast('Alasan keputusan wajib diisi sebelum mengirim konfirmasi.', 'error');
      return;
    }

    let selectedPaymentId = '';
    if (cleanDecision === 'MATCH') {
      const checkedRadio = typeof document !== 'undefined'
        ? document.querySelector('input[name="manualReconCandidate"]:checked')
        : null;
      selectedPaymentId = checkedRadio ? String(checkedRadio.value || '').trim() : '';
      if (!selectedPaymentId) {
        showToast('Pilih satu kandidat payment yang valid untuk keputusan MATCH.', 'error');
        return;
      }
    }

    const confirmText = cleanDecision === 'MATCH'
      ? `Konfirmasi MATCH transaksi ${txId} dengan payment ${selectedPaymentId}? Keputusan ini akan mencatat AuditLogs dan memperbarui status donasi menjadi PAID.`
      : `Konfirmasi REJECT transaksi ${txId}? Keputusan ini akan mencatat AuditLogs dan menandai transaksi REJECTED.`;

    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm(confirmText)) {
        return;
      }
    }

    try {
      const res = await API.resolveManualReconciliation({
        transaction_id: txId,
        decision: cleanDecision,
        payment_id: selectedPaymentId,
        reason,
        proof_reference: proofEl ? String(proofEl.value || '').trim() : '',
        allow_period_exception: Boolean(allowPeriodEl && allowPeriodEl.checked),
        period_exception_reason: periodReasonEl ? String(periodReasonEl.value || '').trim() : ''
      });

      if (res && res.success) {
        showToast(`Keputusan manual ${cleanDecision} untuk ${txId} berhasil disimpan.`, 'success');
        closeManualReconDetail();
        await loadReconciliationQueue();
        await refreshDashboard();
      } else {
        showToast((res && res.message) || 'Resolusi manual gagal.', 'error');
      }
    } catch (err) {
      showToast('Resolusi manual gagal: ' + err.message, 'error');
    }
  }

  return {
    init,
    refreshDashboard,
    loadProgramsCatalog,
    openProgramDetail,
    loadProgramDetail,
    selectProgramAndDonate,
    donateToSelectedProgram,
    loadPublicTransparency,
    checkPublicDonationStatus,
    openReconcileModal,
    closeReconcileModal,
    saveReconciliation,
    loadReconciliationQueue,
    openManualReconDetail,
    closeManualReconDetail,
    submitManualReconciliation,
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

