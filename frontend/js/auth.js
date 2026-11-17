/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * auth.js - Frontend Authentication & RBAC Session Manager (Milestone 3.3B)
 * 
 * Manages Google Identity Services (GIS), session cookie lifecycle,
 * client-side auth states, and server-verified role-based permissions.
 * Strictly avoids storing JWTs or secrets in localStorage/sessionStorage.
 * ============================================================================
 */

const Auth = (function() {
  // Public Configuration
  const GOOGLE_CLIENT_ID_PLACEHOLDER = 'YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com';
  
  function getGoogleClientId() {
    if (typeof window !== 'undefined' && window.GOOGLE_CLIENT_ID) {
      return String(window.GOOGLE_CLIENT_ID).trim();
    }
    const meta = typeof document !== 'undefined' ? document.querySelector('meta[name="google-signin-client_id"]') : null;
    if (meta && meta.content) {
      return String(meta.content).trim();
    }
    return GOOGLE_CLIENT_ID_PLACEHOLDER;
  }

  // Canonical Roles & Permissions Matrix matching backend rbac.js
  const ROLES = {
    DONOR: 'DONOR',
    TREASURER: 'TREASURER',
    EXECUTIVE: 'EXECUTIVE',
    ADMIN: 'ADMIN'
  };

  const PERMISSIONS = {
    // Donor permissions
    VIEW_OWN_PROFILE: [ROLES.DONOR, ROLES.TREASURER, ROLES.EXECUTIVE, ROLES.ADMIN],
    VIEW_PUBLIC_CATALOG: [ROLES.DONOR, ROLES.TREASURER, ROLES.EXECUTIVE, ROLES.ADMIN],
    CREATE_DONATION: [ROLES.DONOR, ROLES.TREASURER, ROLES.EXECUTIVE, ROLES.ADMIN],

    // Executive / Leadership analytics (View-Only)
    VIEW_FINANCIAL_SUMMARY: [ROLES.TREASURER, ROLES.EXECUTIVE, ROLES.ADMIN],
    VIEW_AUDIT_LOGS: [ROLES.EXECUTIVE, ROLES.ADMIN],

    // Financial Management / Operations (Treasurer & Admin)
    VIEW_TRANSACTIONS: [ROLES.TREASURER, ROLES.ADMIN],
    RECONCILE_MUTATION: [ROLES.TREASURER, ROLES.ADMIN],
    REFUND_PAYMENT: [ROLES.TREASURER, ROLES.ADMIN],

    // System Administration & Management (Admin Only)
    MANAGE_PROGRAMS: [ROLES.ADMIN],
    MANAGE_USERS: [ROLES.ADMIN],
    ASSIGN_ROLES: [ROLES.ADMIN],
    SUSPEND_USERS: [ROLES.ADMIN]
  };

  const AUTH_STATES = {
    LOADING: 'loading',
    AUTHENTICATED: 'authenticated',
    UNAUTHENTICATED: 'unauthenticated',
    ERROR: 'error'
  };

  let currentUser = null;
  let currentState = AUTH_STATES.LOADING;
  let lastError = null;
  let stateListeners = [];

  function subscribe(fn) {
    if (typeof fn === 'function') {
      stateListeners.push(fn);
    }
    return () => {
      stateListeners = stateListeners.filter(l => l !== fn);
    };
  }

  function notify() {
    for (let i = 0; i < stateListeners.length; i++) {
      try {
        stateListeners[i](currentState, currentUser, lastError);
      } catch (err) {
        console.error('Auth listener error:', err);
      }
    }
  }

  function setState(newState, user = null, error = null) {
    currentState = newState;
    currentUser = user;
    lastError = error;
    notify();
  }

  /**
   * Check active session against /api/auth/me
   */
  async function checkSession() {
    setState(AUTH_STATES.LOADING, currentUser, null);

    try {
      const response = await fetch('/api/auth/me', {
        method: 'GET',
        credentials: 'include',
        headers: {
          'Accept': 'application/json'
        }
      });

      let json = {};
      try {
        json = await response.json();
      } catch (e) {
        json = {};
      }

      if (response.ok && json.success && json.user) {
        // Authenticated with verified server-side identity & roles
        setState(AUTH_STATES.AUTHENTICATED, json.user, null);
        return { authenticated: true, user: json.user };
      }

      if (response.status === 403 && json.error === 'ACCOUNT_DISABLED') {
        const errorMsg = json.message || 'Akun Anda dinonaktifkan atau ditangguhkan.';
        setState(AUTH_STATES.ERROR, null, errorMsg);
        return { authenticated: false, error: 'ACCOUNT_DISABLED', message: errorMsg };
      }

      if (response.status === 401 && json.error === 'SESSION_REVOKED') {
        const errorMsg = json.message || 'Sesi telah kedaluwarsa atau dicabut oleh administrator.';
        setState(AUTH_STATES.UNAUTHENTICATED, null, errorMsg);
        return { authenticated: false, error: 'SESSION_REVOKED', message: errorMsg };
      }

      // Default unauthenticated / no active session
      setState(AUTH_STATES.UNAUTHENTICATED, null, null);
      return { authenticated: false, user: null };
    } catch (networkErr) {
      const msg = 'Gagal memeriksa sesi: ' + (networkErr.message || 'Jaringan tidak dapat diakses.');
      setState(AUTH_STATES.ERROR, null, msg);
      return { authenticated: false, error: 'NETWORK_ERROR', message: msg };
    }
  }

  /**
   * Exchange Google ID Token with backend for __Host-session cookie
   */
  async function loginWithGoogleCredential(idToken) {
    if (!idToken || typeof idToken !== 'string') {
      const errorMsg = 'Google ID token tidak valid.';
      setState(AUTH_STATES.ERROR, null, errorMsg);
      return { success: false, error: 'INVALID_TOKEN', message: errorMsg };
    }

    setState(AUTH_STATES.LOADING, null, null);

    try {
      const response = await fetch('/api/auth/google', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest'
        },
        body: JSON.stringify({ credential: idToken })
      });

      let json = {};
      try {
        json = await response.json();
      } catch (e) {
        json = {};
      }

      if (response.ok && json.success && json.user) {
        // Session cookie is automatically stored by browser via HttpOnly header
        setState(AUTH_STATES.AUTHENTICATED, json.user, null);
        return { success: true, user: json.user };
      }

      const errorMsg = json.message || `Autentikasi gagal (HTTP ${response.status}).`;
      setState(AUTH_STATES.ERROR, null, errorMsg);
      return {
        success: false,
        error: json.error || 'AUTH_FAILED',
        message: errorMsg,
        statusCode: response.status
      };
    } catch (err) {
      const msg = 'Gagal menghubungi server autentikasi: ' + (err.message || 'Periksa koneksi Anda.');
      setState(AUTH_STATES.ERROR, null, msg);
      return { success: false, error: 'NETWORK_ERROR', message: msg };
    }
  }

  /**
   * Log out and perform server-side session revocation
   */
  async function logout() {
    setState(AUTH_STATES.LOADING, currentUser, null);

    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest'
        }
      });

      let json = {};
      try {
        json = await response.json();
      } catch (e) {
        json = {};
      }

      if (response.ok && json.success) {
        // Successfully revoked on server and cookie cleared
        setState(AUTH_STATES.UNAUTHENTICATED, null, null);
        return { success: true, message: json.message || 'Berhasil keluar.' };
      }

      // If server revocation failed, do NOT pretend logout was fully successful
      const errorMsg = json.message || 'Gagal mencabut sesi di server.';
      setState(AUTH_STATES.ERROR, currentUser, errorMsg);
      return {
        success: false,
        error: json.error || 'REVOCATION_FAILED',
        message: errorMsg
      };
    } catch (err) {
      const msg = 'Gagal menghubungi server untuk logout: ' + err.message;
      setState(AUTH_STATES.ERROR, currentUser, msg);
      return { success: false, error: 'NETWORK_ERROR', message: msg };
    }
  }

  /**
   * Permission & Role Validation Helpers
   */
  function getUser() {
    return currentUser;
  }

  function getState() {
    return currentState;
  }

  function getLastError() {
    return lastError;
  }

  function getRoles() {
    if (!currentUser || !Array.isArray(currentUser.roles)) return [];
    return currentUser.roles;
  }

  function hasRole(roleName) {
    if (!roleName) return false;
    const target = String(roleName).trim().toUpperCase();
    return getRoles().some(r => String(r).trim().toUpperCase() === target);
  }

  function hasAnyRole(rolesArray) {
    if (!Array.isArray(rolesArray) || rolesArray.length === 0) return false;
    const normalized = rolesArray.map(r => String(r).trim().toUpperCase());
    return getRoles().some(r => normalized.includes(String(r).trim().toUpperCase()));
  }

  function hasPermission(permissionName) {
    if (!permissionName) return false;
    const allowedRoles = PERMISSIONS[permissionName];
    if (!allowedRoles || !Array.isArray(allowedRoles)) return false;
    return hasAnyRole(allowedRoles);
  }

  /**
   * Initialize Google Identity Services (GIS) Web SDK
   */
  function initGoogleIdentityServices(containerId = 'googleSignInBtnContainer') {
    const clientId = getGoogleClientId();
    const container = typeof document !== 'undefined' ? document.getElementById(containerId) : null;

    if (!container) return;

    if (clientId === GOOGLE_CLIENT_ID_PLACEHOLDER || clientId.includes('YOUR_GOOGLE_CLIENT_ID')) {
      container.innerHTML = `
        <div class="auth-config-notice">
          <span class="notice-icon">ℹ️</span>
          <div class="notice-text">
            <strong>Google Sign-In Konfigurasi:</strong><br>
            Google Client ID belum diatur. Setel meta tag <code>&lt;meta name="google-signin-client_id" content="..."&gt;</code> atau <code>window.GOOGLE_CLIENT_ID</code> untuk mengaktifkan tombol Google Sign-In asli.
          </div>
        </div>
      `;
      return;
    }

    if (typeof window !== 'undefined' && window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: async (response) => {
            if (response && response.credential) {
              await loginWithGoogleCredential(response.credential);
            }
          },
          auto_select: false,
          cancel_on_tap_outside: true
        });

        container.innerHTML = '';
        window.google.accounts.id.renderButton(container, {
          theme: 'outline',
          size: 'large',
          text: 'signin_with',
          shape: 'rectangular',
          logo_alignment: 'left',
          width: 250
        });
      } catch (gisErr) {
        console.warn('GIS render error:', gisErr);
        container.innerHTML = `<button class="btn-outline btn-google-fallback" onclick="Auth.promptMockLogin()">Login Google (Manual)</button>`;
      }
    } else {
      // GIS SDK not loaded or blocked
      container.innerHTML = `
        <button class="btn-outline btn-google-fallback" id="btnGoogleFallback" title="Google Identity Services SDK">
          <span>G</span> Masuk dengan Akun Google
        </button>
      `;
    }
  }

  /**
   * Fetch public runtime auth configuration from backend gateway (Milestone 3.5.2)
   * Safely retrieves public Google Client ID without exposing server secrets.
   */
  async function fetchAuthConfig() {
    try {
      const res = await fetch('/api/auth/config', {
        method: 'GET',
        headers: { 'Accept': 'application/json' }
      });
      if (res.ok) {
        const json = await res.json();
        if (json && json.success && json.configured && json.google_client_id) {
          if (typeof window !== 'undefined') {
            window.GOOGLE_CLIENT_ID = json.google_client_id;
          }
          return json.google_client_id;
        }
      }
    } catch (e) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('Failed to fetch runtime auth config:', e.message);
      }
    }
    return null;
  }

  /**
   * Initialize Auth System on App Load
   * Google Client ID is resolved from (in priority order):
   *   1. window.GOOGLE_CLIENT_ID
   *   2. <meta name="google-signin-client_id">
   *   3. Runtime config from GET /api/auth/config (preferred for production;
   *      no manual meta tag or hardcoded client id required)
   */
  async function init() {
    const existing = getGoogleClientId();
    const isPlaceholder = !existing ||
      existing === GOOGLE_CLIENT_ID_PLACEHOLDER ||
      existing.includes('YOUR_GOOGLE_CLIENT_ID');
    if (isPlaceholder) {
      try {
        await fetchAuthConfig();
      } catch (e) {
        // fetchAuthConfig already handles its own errors; keep init resilient
      }
    }
    // Always render (GIS button when a client id is available, otherwise the
    // configuration notice) so the Login Gate is never left blank.
    initGoogleIdentityServices();
    const sessionRes = await checkSession();
    return sessionRes;
  }

  // In Node.js testing environments, export isolated _testHooks
  if (typeof module !== 'undefined' && module.exports) {
    module.exports._testHooks = {
      setCurrentUserForTesting(mockUser) {
        setState(mockUser ? AUTH_STATES.AUTHENTICATED : AUTH_STATES.UNAUTHENTICATED, mockUser, null);
      },
      resetStateForTesting() {
        setState(AUTH_STATES.UNAUTHENTICATED, null, null);
      }
    };
  }

  return {
    ROLES,
    PERMISSIONS,
    AUTH_STATES,
    getGoogleClientId,
    fetchAuthConfig,
    init,
    checkSession,
    loginWithGoogleCredential,
    logout,
    getUser,
    getState,
    getLastError,
    getRoles,
    hasRole,
    hasAnyRole,
    hasPermission,
    subscribe,
    initGoogleIdentityServices
  };
})();

// In browser, attach pure public API to global window (zero testing hooks in production)
if (typeof window !== 'undefined') {
  window.Auth = Auth;
}

// In Node.js testing environment, export public Auth API
if (typeof module !== 'undefined' && module.exports) {
  module.exports.Auth = Auth;
}
