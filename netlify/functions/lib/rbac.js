/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * rbac.js - Role-Based Access Control & Permission Matrix (Milestone 3.2.1)
 * 
 * Formulates authorization invariants, access matrices, and role validation.
 * Ensures roles are always verified from server-side database state, never from
 * client request headers or client-provided parameters.
 * ============================================================================
 */

const { parseCookies } = require('./security');
const { verifySessionJwt } = require('./jwt-session');
const { AppsScriptClient } = require('./apps-script-client');

// Approved Canonical Roles
const ROLES = {
  DONOR: 'DONOR',
  TREASURER: 'TREASURER',
  EXECUTIVE: 'EXECUTIVE',
  ADMIN: 'ADMIN'
};

// Access Control Matrix: Mapping permissions to authorized roles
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

/**
 * Validates whether an array of user roles has the required permission
 */
function hasPermission(userRoles, permission) {
  if (!Array.isArray(userRoles) || userRoles.length === 0) return false;
  const allowed = Array.isArray(permission) ? permission : PERMISSIONS[permission];
  if (!allowed || !Array.isArray(allowed)) return false;

  for (let i = 0; i < userRoles.length; i++) {
    const role = String(userRoles[i] || '').trim().toUpperCase();
    if (allowed.includes(role)) {
      return true;
    }
  }
  return false;
}

/**
 * Validates whether user has at least one of the specified roles
 */
function hasAnyRole(userRoles, requiredRoles) {
  if (!Array.isArray(userRoles) || userRoles.length === 0) return false;
  if (!Array.isArray(requiredRoles) || requiredRoles.length === 0) return false;

  const normalizedRequired = requiredRoles.map(r => String(r).trim().toUpperCase());
  for (let i = 0; i < userRoles.length; i++) {
    const role = String(userRoles[i] || '').trim().toUpperCase();
    if (normalizedRequired.includes(role)) {
      return true;
    }
  }
  return false;
}

/**
 * Middleware helper for protected Netlify endpoints
 * Performs two-tier verification:
 * 1. Cryptographic session verification
 * 2. Real-time online database status & role authorization
 */
async function authorizeSession(event, options = {}, deps = {}) {
  const sessionSecret = deps.sessionSecret || process.env.SESSION_SECRET;
  const appsScript = deps.appsScriptClient || new AppsScriptClient();

  if (!sessionSecret) {
    return {
      authorized: false,
      statusCode: 503,
      error: 'CONFIG_MISSING',
      message: 'SESSION_SECRET belum dikonfigurasi di gateway server.'
    };
  }

  // 1. Extract session token from cookie
  const cookies = parseCookies(event);
  const token = cookies['__Host-session'] || cookies['session'];
  if (!token) {
    return {
      authorized: false,
      statusCode: 401,
      error: 'UNAUTHORIZED',
      message: 'Sesi autentikasi tidak ditemukan. Silakan login terlebih dahulu.'
    };
  }

  // 2. Verify JWT signature and expiration
  const jwtRes = verifySessionJwt(token, sessionSecret);
  if (!jwtRes.valid) {
    return {
      authorized: false,
      statusCode: 401,
      error: jwtRes.error,
      message: jwtRes.message
    };
  }

  const sessionPayload = jwtRes.payload;

  // 3. Online status, token_version & server-side roles check
  const statusRes = await appsScript.getUserStatus(sessionPayload.sub);
  if (!statusRes || !statusRes.success || !statusRes.user_id) {
    return {
      authorized: false,
      statusCode: 401,
      error: 'SESSION_INVALID',
      message: 'Akun pengguna tidak ditemukan di sistem.'
    };
  }

  // 4. Verify account status
  const accountStatus = String(statusRes.account_status || '').toUpperCase();
  if (accountStatus === 'SUSPENDED' || accountStatus === 'INACTIVE') {
    return {
      authorized: false,
      statusCode: 403,
      error: 'ACCOUNT_DISABLED',
      message: 'Akun Anda sedang dinonaktifkan atau ditangguhkan oleh pengelola.'
    };
  }

  // 5. Verify token_version
  const dbVersion = Number(statusRes.token_version) || 1;
  const sessionVersion = Number(sessionPayload.token_version) || 1;
  if (dbVersion !== sessionVersion) {
    return {
      authorized: false,
      statusCode: 401,
      error: 'SESSION_REVOKED',
      message: 'Sesi Anda telah kedaluwarsa atau dicabut oleh administrator.'
    };
  }

  const serverRoles = Array.isArray(statusRes.roles) ? statusRes.roles : [];

  // 6. Role Authorization Check
  if (options.requiredRoles && options.requiredRoles.length > 0) {
    if (!hasAnyRole(serverRoles, options.requiredRoles)) {
      return {
        authorized: false,
        statusCode: 403,
        error: 'FORBIDDEN',
        message: 'Akses ditolak: Anda tidak memiliki role yang diizinkan untuk operasi ini.'
      };
    }
  }

  // 7. Permission Authorization Check
  if (options.requiredPermission) {
    if (!hasPermission(serverRoles, options.requiredPermission)) {
      const permLabel = typeof options.requiredPermission === 'string'
        ? options.requiredPermission
        : Object.keys(PERMISSIONS).find(k => PERMISSIONS[k] === options.requiredPermission) || 'REQUIRED_PERMISSION';
      return {
        authorized: false,
        statusCode: 403,
        error: 'FORBIDDEN',
        message: `Akses ditolak: Anda tidak memiliki izin (${permLabel}) untuk operasi ini.`
      };
    }
  }

  return {
    authorized: true,
    user: {
      user_id: statusRes.user_id,
      email: statusRes.email,
      display_name: statusRes.display_name,
      photo_url: statusRes.photo_url || '',
      account_status: statusRes.account_status,
      token_version: dbVersion,
      roles: serverRoles
    },
    session: sessionPayload
  };
}

module.exports = {
  ROLES,
  PERMISSIONS,
  hasPermission,
  hasAnyRole,
  authorizeSession
};
