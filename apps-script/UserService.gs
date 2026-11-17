/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * UserService.gs - Identity, RBAC & User Management Foundation (Milestone 3.1.1)
 * 
 * Handles user identity lifecycle, Google Identity sub mapping, role-based
 * access control (RBAC), session revocation via token_version, self-escalation
 * prevention, and operator bootstrap allowlist verification.
 * ============================================================================
 */

var UserService = (function() {

  /**
   * Helper to normalize and validate email addresses
   */
  function normalizeEmail(email) {
    if (!email || typeof email !== 'string') return null;
    var trimmed = email.trim().toLowerCase();
    var emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    if (!emailRegex.test(trimmed)) return null;
    return trimmed;
  }

  /**
   * Helper to validate role enum
   */
  function isValidRole(role) {
    if (!role || typeof role !== 'string') return false;
    var upper = role.trim().toUpperCase();
    return (
      upper === CONFIG.ROLES.DONOR ||
      upper === CONFIG.ROLES.ADMIN ||
      upper === CONFIG.ROLES.TREASURER ||
      upper === CONFIG.ROLES.EXECUTIVE
    );
  }

  /**
   * Helper to validate account status enum
   */
  function isValidAccountStatus(status) {
    if (!status || typeof status !== 'string') return false;
    var upper = status.trim().toUpperCase();
    return (
      upper === CONFIG.ACCOUNT_STATUS.ACTIVE ||
      upper === CONFIG.ACCOUNT_STATUS.SUSPENDED ||
      upper === CONFIG.ACCOUNT_STATUS.INACTIVE
    );
  }

  /**
   * Helper to acquire script lock with fail-closed timeout
   */
  function acquireScriptLock(timeoutMs) {
    var timeout = (typeof timeoutMs === 'number' && timeoutMs > 0) ? timeoutMs : 15000;
    if (typeof LockService !== 'undefined' && LockService.getScriptLock) {
      try {
        var lock = LockService.getScriptLock();
        var hasLock = lock.tryLock(timeout);
        return { lock: lock, hasLock: hasLock };
      } catch (err) {
        Logger.log('LockService acquisition error: ' + err.message);
        return { lock: null, hasLock: false, error: err.message };
      }
    }
    return { lock: null, hasLock: true }; // Fallback for environments without LockService
  }

  /**
   * Retrieve active roles for a given user ID
   * Returns array of role records, with ergonomic helper methods.
   */
  function getActiveUserRoles(userId, env) {
    if (!userId) return [];
    var ss = getTargetSpreadsheet(env);
    var sheet = ss.getSheetByName(CONFIG.SHEETS.USER_ROLES);
    if (!sheet || sheet.getLastRow() <= 1) return [];

    var cols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.USER_ROLES);
    var data = sheet.getRange(2, 1, sheet.getLastRow() - 1, cols.length).getValues();

    var userIdIdx = cols.indexOf('user_id');
    var statusIdx = cols.indexOf('status');
    var roleIdx = cols.indexOf('role');

    var activeRoles = [];

    for (var i = 0; i < data.length; i++) {
      var row = data[i];
      var rUserId = String(row[userIdIdx]).trim();
      var rStatus = String(row[statusIdx]).trim().toUpperCase();

      if (rUserId === String(userId).trim() && rStatus === CONFIG.ROLE_STATUS.ACTIVE) {
        var record = { _rowNumber: i + 2 };
        for (var c = 0; c < cols.length; c++) {
          record[cols[c]] = row[c];
        }
        activeRoles.push(record);
      }
    }

    // Enhance returned array with ergonomic helpers
    activeRoles.includesRole = function(roleName) {
      if (!roleName) return false;
      var target = String(roleName).trim().toUpperCase();
      for (var j = 0; j < activeRoles.length; j++) {
        if (String(activeRoles[j].role).trim().toUpperCase() === target) {
          return true;
        }
      }
      return false;
    };

    var origIncludes = activeRoles.includes;
    activeRoles.includes = function(item, fromIndex) {
      if (typeof item === 'string') {
        var targetStr = item.trim().toUpperCase();
        for (var k = 0; k < activeRoles.length; k++) {
          if (String(activeRoles[k].role).trim().toUpperCase() === targetStr) {
            return true;
          }
        }
      }
      return origIncludes ? origIncludes.apply(this, arguments) : false;
    };

    return activeRoles;
  }

  /**
   * Find user by User ID (Column 1)
   */
  function getUserById(userId, env) {
    if (!userId) return null;
    var user = SpreadsheetService.findRecordById(CONFIG.SHEETS.USERS, String(userId).trim(), env);
    if (!user) return null;

    var activeRoles = getActiveUserRoles(user.user_id, env);
    user.roles = activeRoles.map(function(r) { return r.role; });
    user.role_records = activeRoles;
    return user;
  }

  /**
   * Find user by Google Sub ID (Column 2)
   * Primary stable identifier for Google Identity Services.
   */
  function getUserByGoogleSub(googleSub, env) {
    if (!googleSub) return null;
    var user = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.USERS, 2, String(googleSub).trim(), env);
    if (!user) return null;

    var activeRoles = getActiveUserRoles(user.user_id, env);
    user.roles = activeRoles.map(function(r) { return r.role; });
    user.role_records = activeRoles;
    return user;
  }

  /**
   * Find user by Normalized Email (Column 3)
   */
  function getUserByEmail(email, env) {
    var normEmail = normalizeEmail(email);
    if (!normEmail) return null;

    var user = SpreadsheetService.findRecordByIndex(CONFIG.SHEETS.USERS, 3, normEmail, env);
    if (!user) return null;

    var activeRoles = getActiveUserRoles(user.user_id, env);
    user.roles = activeRoles.map(function(r) { return r.role; });
    user.role_records = activeRoles;
    return user;
  }

  /**
   * Create a new user with default DONOR role.
   * Atomic operation under LockService protection.
   */
  function createUser(userData, env) {
    if (!userData || typeof userData !== 'object') {
      return { success: false, statusCode: 400, error: 'INVALID_INPUT', message: 'Payload data user tidak valid.' };
    }

    var googleSub = String(userData.google_sub || '').trim();
    if (!googleSub) {
      return { success: false, statusCode: 400, error: 'MISSING_GOOGLE_SUB', message: 'Parameter google_sub wajib diisi.' };
    }

    var normEmail = normalizeEmail(userData.email);
    if (!normEmail) {
      return { success: false, statusCode: 400, error: 'INVALID_EMAIL', message: 'Format alamat email tidak valid.' };
    }

    var lockInfo = acquireScriptLock(15000);
    if (!lockInfo.hasLock) {
      return {
        success: false,
        statusCode: 429,
        error: 'LOCK_TIMEOUT',
        message: 'Sistem sedang memproses pendaftaran lain. Silakan coba beberapa saat lagi.'
      };
    }

    try {
      // 1. Verify uniqueness of google_sub
      var existingSub = getUserByGoogleSub(googleSub, env);
      if (existingSub) {
        return {
          success: false,
          statusCode: 409,
          error: 'DUPLICATE_GOOGLE_SUB',
          message: 'Pengguna dengan akun Google ini sudah terdaftar.'
        };
      }

      // 2. Verify email uniqueness across active records
      var existingEmail = getUserByEmail(normEmail, env);
      if (existingEmail) {
        return {
          success: false,
          statusCode: 409,
          error: 'DUPLICATE_EMAIL',
          message: 'Alamat email sudah terdaftar pada akun lain.'
        };
      }

      // 3. Prepare records
      var nowMs = Date.now();
      var nowIso = new Date(nowMs).toISOString();
      var randSuffix = Math.floor(1000 + Math.random() * 9000);
      var userId = 'USR-' + nowMs + '-' + randSuffix;
      var roleId = 'ROL-' + nowMs + '-' + randSuffix;

      var displayName = String(userData.display_name || '').trim();
      if (!displayName) {
        displayName = normEmail.split('@')[0];
      }

      var userRecord = {
        user_id: userId,
        google_sub: googleSub,
        email: normEmail,
        display_name: displayName,
        photo_url: String(userData.photo_url || '').trim(),
        account_status: CONFIG.ACCOUNT_STATUS.ACTIVE,
        token_version: 1,
        created_at: nowIso,
        updated_at: nowIso,
        last_login_at: nowIso
      };

      var roleRecord = {
        user_role_id: roleId,
        user_id: userId,
        role: CONFIG.ROLES.DONOR,
        assigned_by: 'SYSTEM',
        assigned_at: nowIso,
        status: CONFIG.ROLE_STATUS.ACTIVE,
        created_at: nowIso,
        updated_at: nowIso
      };

      // 4. Atomic writes to Users and UserRoles tabs
      SpreadsheetService.appendRecord(CONFIG.SHEETS.USERS, userRecord, env);
      SpreadsheetService.appendRecord(CONFIG.SHEETS.USER_ROLES, roleRecord, env);

      // 5. Audit Logging
      SpreadsheetService.logAudit({
        action: CONFIG.AUDIT_ACTIONS.CREATE_USER,
        actor_user_id: userData.created_by || 'SYSTEM',
        entity_type: 'Users',
        entity_id: userId,
        reason: 'Pendaftaran akun pengguna baru via Google Identity',
        after_state: {
          user_id: userId,
          google_sub: googleSub,
          email: normEmail,
          account_status: CONFIG.ACCOUNT_STATUS.ACTIVE,
          token_version: 1,
          role: CONFIG.ROLES.DONOR
        }
      }, {}, env);

      SpreadsheetService.logAudit({
        action: CONFIG.AUDIT_ACTIONS.ASSIGN_ROLE,
        actor_user_id: 'SYSTEM',
        entity_type: 'UserRoles',
        entity_id: roleId,
        reason: 'Penetapan role awal DONOR secara otomatis',
        after_state: {
          user_role_id: roleId,
          user_id: userId,
          role: CONFIG.ROLES.DONOR,
          status: CONFIG.ROLE_STATUS.ACTIVE
        }
      }, {}, env);

      userRecord.roles = [CONFIG.ROLES.DONOR];
      userRecord.role_records = [roleRecord];

      return {
        success: true,
        statusCode: 201,
        user: userRecord,
        role: roleRecord
      };
    } finally {
      if (lockInfo.lock && lockInfo.hasLock) {
        lockInfo.lock.releaseLock();
      }
    }
  }

  /**
   * Update last login timestamp for user
   */
  function updateUserLastLogin(userId, env) {
    if (!userId) {
      return { success: false, statusCode: 400, error: 'MISSING_USER_ID', message: 'Parameter user_id wajib diisi.' };
    }

    var lockInfo = acquireScriptLock(10000);
    if (!lockInfo.hasLock) {
      return { success: false, statusCode: 429, error: 'LOCK_TIMEOUT', message: 'Sistem sedang sibuk.' };
    }

    try {
      var user = getUserById(userId, env);
      if (!user) {
        return { success: false, statusCode: 404, error: 'USER_NOT_FOUND', message: 'Pengguna tidak ditemukan.' };
      }

      var nowIso = new Date().toISOString();
      SpreadsheetService.updateRecordById(CONFIG.SHEETS.USERS, userId, {
        last_login_at: nowIso,
        updated_at: nowIso
      }, env);

      return {
        success: true,
        statusCode: 200,
        user_id: userId,
        last_login_at: nowIso
      };
    } finally {
      if (lockInfo.lock && lockInfo.hasLock) {
        lockInfo.lock.releaseLock();
      }
    }
  }

  /**
   * Assign a role to a user.
   * Enforces role validation, duplicate active role prevention,
   * self-escalation protection, and token_version increment.
   */
  function assignUserRole(userId, role, assignedBy, env) {
    if (!userId) {
      return { success: false, statusCode: 400, error: 'MISSING_USER_ID', message: 'Parameter user_id wajib diisi.' };
    }

    var targetRole = String(role || '').trim().toUpperCase();
    if (!isValidRole(targetRole)) {
      return { success: false, statusCode: 400, error: 'INVALID_ROLE', message: 'Role tidak valid. Pilihan: DONOR, ADMIN, TREASURER, EXECUTIVE.' };
    }

    // Self-escalation check: an actor cannot grant ADMIN or TREASURER to themselves
    if (assignedBy && String(assignedBy).trim() === String(userId).trim()) {
      if (targetRole === CONFIG.ROLES.ADMIN || targetRole === CONFIG.ROLES.TREASURER) {
        return {
          success: false,
          statusCode: 403,
          error: 'SELF_ESCALATION_FORBIDDEN',
          message: 'Pengguna dilarang memberikan hak akses ADMIN atau TREASURER kepada diri sendiri.'
        };
      }
    }

    var lockInfo = acquireScriptLock(15000);
    if (!lockInfo.hasLock) {
      return { success: false, statusCode: 429, error: 'LOCK_TIMEOUT', message: 'Sistem sedang sibuk.' };
    }

    try {
      var user = getUserById(userId, env);
      if (!user) {
        return { success: false, statusCode: 404, error: 'USER_NOT_FOUND', message: 'Pengguna tidak ditemukan.' };
      }

      if (user.account_status === CONFIG.ACCOUNT_STATUS.SUSPENDED) {
        return {
          success: false,
          statusCode: 403,
          error: 'USER_SUSPENDED',
          message: 'Tidak dapat menetapkan role pada akun yang sedang disuspend.'
        };
      }

      // Check duplicate active role
      var activeRoles = getActiveUserRoles(userId, env);
      for (var i = 0; i < activeRoles.length; i++) {
        if (activeRoles[i].role === targetRole) {
          return {
            success: false,
            statusCode: 409,
            error: 'ROLE_ALREADY_ASSIGNED',
            message: 'Role ' + targetRole + ' sudah aktif untuk pengguna ini.'
          };
        }
      }

      var nowMs = Date.now();
      var nowIso = new Date(nowMs).toISOString();
      var roleId = 'ROL-' + nowMs + '-' + Math.floor(1000 + Math.random() * 9000);

      var newRoleRecord = {
        user_role_id: roleId,
        user_id: userId,
        role: targetRole,
        assigned_by: assignedBy || 'SYSTEM',
        assigned_at: nowIso,
        status: CONFIG.ROLE_STATUS.ACTIVE,
        created_at: nowIso,
        updated_at: nowIso
      };

      // Append new role
      SpreadsheetService.appendRecord(CONFIG.SHEETS.USER_ROLES, newRoleRecord, env);

      // Increment token_version on role assignment to invalidate obsolete JWT sessions
      var currentVersion = Number(user.token_version) || 1;
      var newVersion = currentVersion + 1;
      SpreadsheetService.updateRecordById(CONFIG.SHEETS.USERS, userId, {
        token_version: newVersion,
        updated_at: nowIso
      }, env);

      // Audit Log
      SpreadsheetService.logAudit({
        action: CONFIG.AUDIT_ACTIONS.ASSIGN_ROLE,
        actor_user_id: assignedBy || 'SYSTEM',
        entity_type: 'UserRoles',
        entity_id: roleId,
        reason: 'Penetapan role ' + targetRole + ' kepada pengguna ' + userId,
        after_state: {
          user_role_id: roleId,
          user_id: userId,
          role: targetRole,
          token_version: newVersion
        }
      }, {}, env);

      return {
        success: true,
        statusCode: 200,
        user_role_id: roleId,
        user_id: userId,
        role: targetRole,
        token_version: newVersion
      };
    } finally {
      if (lockInfo.lock && lockInfo.hasLock) {
        lockInfo.lock.releaseLock();
      }
    }
  }

  /**
   * Revoke an active user role.
   * Increments token_version and logs REVOKE_ROLE audit.
   */
  function revokeUserRole(userId, role, assignedBy, env) {
    if (!userId) {
      return { success: false, statusCode: 400, error: 'MISSING_USER_ID', message: 'Parameter user_id wajib diisi.' };
    }

    var targetRole = String(role || '').trim().toUpperCase();
    if (!isValidRole(targetRole)) {
      return { success: false, statusCode: 400, error: 'INVALID_ROLE', message: 'Role tidak valid.' };
    }

    var lockInfo = acquireScriptLock(15000);
    if (!lockInfo.hasLock) {
      return { success: false, statusCode: 429, error: 'LOCK_TIMEOUT', message: 'Sistem sedang sibuk.' };
    }

    try {
      var user = getUserById(userId, env);
      if (!user) {
        return { success: false, statusCode: 404, error: 'USER_NOT_FOUND', message: 'Pengguna tidak ditemukan.' };
      }

      var activeRoles = getActiveUserRoles(userId, env);
      var targetRoleRecord = null;
      for (var i = 0; i < activeRoles.length; i++) {
        if (activeRoles[i].role === targetRole) {
          targetRoleRecord = activeRoles[i];
          break;
        }
      }

      if (!targetRoleRecord) {
        return {
          success: false,
          statusCode: 404,
          error: 'ACTIVE_ROLE_NOT_FOUND',
          message: 'Role aktif ' + targetRole + ' tidak ditemukan untuk pengguna ini.'
        };
      }

      var nowIso = new Date().toISOString();

      // Update role status to REVOKED
      SpreadsheetService.updateRecordById(CONFIG.SHEETS.USER_ROLES, targetRoleRecord.user_role_id, {
        status: CONFIG.ROLE_STATUS.REVOKED,
        updated_at: nowIso
      }, env);

      // Increment token_version to invalidate current JWT session
      var currentVersion = Number(user.token_version) || 1;
      var newVersion = currentVersion + 1;
      SpreadsheetService.updateRecordById(CONFIG.SHEETS.USERS, userId, {
        token_version: newVersion,
        updated_at: nowIso
      }, env);

      // Audit Log
      SpreadsheetService.logAudit({
        action: CONFIG.AUDIT_ACTIONS.REVOKE_ROLE,
        actor_user_id: assignedBy || 'SYSTEM',
        entity_type: 'UserRoles',
        entity_id: targetRoleRecord.user_role_id,
        reason: 'Pencabutan role ' + targetRole + ' dari pengguna ' + userId,
        before_state: { status: CONFIG.ROLE_STATUS.ACTIVE },
        after_state: {
          user_role_id: targetRoleRecord.user_role_id,
          status: CONFIG.ROLE_STATUS.REVOKED,
          token_version: newVersion
        }
      }, {}, env);

      return {
        success: true,
        statusCode: 200,
        user_role_id: targetRoleRecord.user_role_id,
        user_id: userId,
        role: targetRole,
        token_version: newVersion
      };
    } finally {
      if (lockInfo.lock && lockInfo.hasLock) {
        lockInfo.lock.releaseLock();
      }
    }
  }

  /**
   * Update user account status (ACTIVE, SUSPENDED, INACTIVE).
   * Automatically increments token_version on suspension and logs audit.
   */
  function updateUserStatus(userId, status, actorUserId, env) {
    if (!userId) {
      return { success: false, statusCode: 400, error: 'MISSING_USER_ID', message: 'Parameter user_id wajib diisi.' };
    }

    var targetStatus = String(status || '').trim().toUpperCase();
    if (!isValidAccountStatus(targetStatus)) {
      return { success: false, statusCode: 400, error: 'INVALID_STATUS', message: 'Status akun tidak valid. Pilihan: ACTIVE, SUSPENDED, INACTIVE.' };
    }

    var lockInfo = acquireScriptLock(15000);
    if (!lockInfo.hasLock) {
      return { success: false, statusCode: 429, error: 'LOCK_TIMEOUT', message: 'Sistem sedang sibuk.' };
    }

    try {
      var user = getUserById(userId, env);
      if (!user) {
        return { success: false, statusCode: 404, error: 'USER_NOT_FOUND', message: 'Pengguna tidak ditemukan.' };
      }

      if (user.account_status === targetStatus) {
        return {
          success: true,
          statusCode: 200,
          user_id: userId,
          account_status: targetStatus,
          token_version: Number(user.token_version) || 1,
          unchanged: true
        };
      }

      var nowIso = new Date().toISOString();
      var currentVersion = Number(user.token_version) || 1;
      // Increment token_version whenever account is suspended or state changes
      var newVersion = currentVersion + 1;

      SpreadsheetService.updateRecordById(CONFIG.SHEETS.USERS, userId, {
        account_status: targetStatus,
        token_version: newVersion,
        updated_at: nowIso
      }, env);

      var auditAction = CONFIG.AUDIT_ACTIONS.UPDATE_USER_STATUS;
      if (targetStatus === CONFIG.ACCOUNT_STATUS.SUSPENDED) {
        auditAction = CONFIG.AUDIT_ACTIONS.SUSPEND_USER;
      } else if (targetStatus === CONFIG.ACCOUNT_STATUS.ACTIVE) {
        auditAction = CONFIG.AUDIT_ACTIONS.ACTIVATE_USER;
      }

      SpreadsheetService.logAudit({
        action: auditAction,
        actor_user_id: actorUserId || 'SYSTEM',
        entity_type: 'Users',
        entity_id: userId,
        reason: 'Pembaruan status akun menjadi ' + targetStatus,
        before_state: {
          account_status: user.account_status,
          token_version: currentVersion
        },
        after_state: {
          account_status: targetStatus,
          token_version: newVersion
        }
      }, {}, env);

      return {
        success: true,
        statusCode: 200,
        user_id: userId,
        account_status: targetStatus,
        token_version: newVersion
      };
    } finally {
      if (lockInfo.lock && lockInfo.hasLock) {
        lockInfo.lock.releaseLock();
      }
    }
  }

  /**
   * Revoke active user session(s) by incrementing token_version.
   * Milestone 3.3A Update: Server-side invalidation during logout or manual revocation.
   * Invalidates all existing JWT sessions issued under previous token_version.
   */
  function revokeUserSession(userId, reason, env) {
    if (!userId) {
      return { success: false, statusCode: 400, error: 'MISSING_USER_ID', message: 'Parameter user_id wajib diisi.' };
    }

    var lockInfo = acquireScriptLock(15000);
    if (!lockInfo.hasLock) {
      return { success: false, statusCode: 429, error: 'LOCK_TIMEOUT', message: 'Sistem sedang sibuk. Silakan coba lagi.' };
    }

    try {
      var user = getUserById(userId, env);
      if (!user) {
        return { success: false, statusCode: 404, error: 'USER_NOT_FOUND', message: 'Pengguna tidak ditemukan.' };
      }

      var nowIso = new Date().toISOString();
      var currentVersion = Number(user.token_version) || 1;
      var newVersion = currentVersion + 1;

      SpreadsheetService.updateRecordById(CONFIG.SHEETS.USERS, userId, {
        token_version: newVersion,
        updated_at: nowIso
      }, env);

      SpreadsheetService.logAudit({
        action: CONFIG.AUDIT_ACTIONS.REVOKE_SESSION || 'REVOKE_SESSION',
        actor_user_id: userId,
        entity_type: 'Users',
        entity_id: userId,
        reason: reason || 'Pencabutan sesi aktif pengguna (logout)',
        before_state: {
          token_version: currentVersion
        },
        after_state: {
          token_version: newVersion
        }
      }, {}, env);

      return {
        success: true,
        statusCode: 200,
        user_id: userId,
        token_version: newVersion,
        message: 'Sesi pengguna berhasil dicabut.'
      };
    } finally {
      if (lockInfo.lock && lockInfo.hasLock) {
        lockInfo.lock.releaseLock();
      }
    }
  }

  /**
   * Secure Bootstrap Helper for Initial Administrator
   * Requires explicit operator action and validates against INITIAL_ADMIN_ALLOWLIST.
   * Does NOT execute automatically. Rejects if active ADMIN already exists.
   */
  function bootstrapInitialAdmin(userData, operatorUserId, env) {
    if (!userData || typeof userData !== 'object') {
      return { success: false, statusCode: 400, error: 'INVALID_INPUT', message: 'Payload data bootstrap tidak valid.' };
    }

    var normEmail = normalizeEmail(userData.email);
    if (!normEmail) {
      return { success: false, statusCode: 400, error: 'INVALID_EMAIL', message: 'Format email administrator tidak valid.' };
    }

    var googleSub = String(userData.google_sub || '').trim();
    if (!googleSub) {
      return { success: false, statusCode: 400, error: 'MISSING_GOOGLE_SUB', message: 'Parameter google_sub wajib disertakan.' };
    }

    // 1. Check Allowlist in ScriptProperties
    var rawAllowlist = getConfigProperty(CONFIG.PROP_KEYS.INITIAL_ADMIN_ALLOWLIST);
    if (!rawAllowlist) {
      return {
        success: false,
        statusCode: 403,
        error: 'BOOTSTRAP_ALLOWLIST_EMPTY',
        message: 'Script property INITIAL_ADMIN_ALLOWLIST belum disetel. Operator wajib menyetel allowlist terlebih dahulu.'
      };
    }

    var allowedEmails = rawAllowlist.split(',').map(function(item) {
      return item.trim().toLowerCase();
    }).filter(Boolean);

    if (allowedEmails.indexOf(normEmail) === -1) {
      return {
        success: false,
        statusCode: 403,
        error: 'EMAIL_NOT_IN_BOOTSTRAP_ALLOWLIST',
        message: 'Email ' + normEmail + ' tidak terdaftar dalam allowlist bootstrap operator.'
      };
    }

    var lockInfo = acquireScriptLock(15000);
    if (!lockInfo.hasLock) {
      return { success: false, statusCode: 429, error: 'LOCK_TIMEOUT', message: 'Sistem sedang sibuk.' };
    }

    try {
      // 2. Reject if an active ADMIN already exists
      var ss = getTargetSpreadsheet(env);
      var roleSheet = ss.getSheetByName(CONFIG.SHEETS.USER_ROLES);
      var activeAdminExists = false;

      if (roleSheet && roleSheet.getLastRow() > 1) {
        var cols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.USER_ROLES);
        var roleIdx = cols.indexOf('role');
        var statusIdx = cols.indexOf('status');
        var rows = roleSheet.getRange(2, 1, roleSheet.getLastRow() - 1, cols.length).getValues();

        for (var i = 0; i < rows.length; i++) {
          if (rows[i][roleIdx] === CONFIG.ROLES.ADMIN && rows[i][statusIdx] === CONFIG.ROLE_STATUS.ACTIVE) {
            activeAdminExists = true;
            break;
          }
        }
      }

      if (activeAdminExists) {
        return {
          success: false,
          statusCode: 409,
          error: 'ADMIN_ALREADY_EXISTS',
          message: 'Sistem sudah memiliki Administrator aktif. Gunakan fungsi delegasi role reguler oleh administrator yang ada.'
        };
      }

      // 3. Find or Create User
      var user = getUserByGoogleSub(googleSub, env) || getUserByEmail(normEmail, env);
      if (!user) {
        var createRes = createUser({
          google_sub: googleSub,
          email: normEmail,
          display_name: userData.display_name || normEmail.split('@')[0],
          photo_url: userData.photo_url || '',
          created_by: operatorUserId || 'BOOTSTRAP_OPERATOR'
        }, env);

        if (!createRes.success) {
          return createRes;
        }
        user = createRes.user;
      }

      // 4. Assign ADMIN Role (assignedBy = BOOTSTRAP_OPERATOR to avoid self-escalation block)
      var assignRes = assignUserRole(user.user_id, CONFIG.ROLES.ADMIN, operatorUserId || 'BOOTSTRAP_OPERATOR', env);
      if (!assignRes.success) {
        return assignRes;
      }

      // 5. Critical Audit Log
      SpreadsheetService.logAudit({
        action: CONFIG.AUDIT_ACTIONS.ASSIGN_ROLE,
        actor_user_id: operatorUserId || 'BOOTSTRAP_OPERATOR',
        entity_type: 'UserRoles',
        entity_id: assignRes.user_role_id,
        reason: 'Bootstrap Initial Administrator untuk email ' + normEmail,
        after_state: {
          user_id: user.user_id,
          email: normEmail,
          role: CONFIG.ROLES.ADMIN,
          bootstrapped: true
        }
      }, { isCritical: true }, env);

      return {
        success: true,
        statusCode: 200,
        user_id: user.user_id,
        email: normEmail,
        role: CONFIG.ROLES.ADMIN,
        user_role_id: assignRes.user_role_id
      };
    } finally {
      if (lockInfo.lock && lockInfo.hasLock) {
        lockInfo.lock.releaseLock();
      }
    }
  }

  // Public API
  return {
    normalizeEmail: normalizeEmail,
    isValidRole: isValidRole,
    isValidAccountStatus: isValidAccountStatus,
    getUserById: getUserById,
    getUserByGoogleSub: getUserByGoogleSub,
    getUserByEmail: getUserByEmail,
    getActiveUserRoles: getActiveUserRoles,
    createUser: createUser,
    updateUserLastLogin: updateUserLastLogin,
    assignUserRole: assignUserRole,
    revokeUserRole: revokeUserRole,
    updateUserStatus: updateUserStatus,
    revokeUserSession: revokeUserSession,
    bootstrapInitialAdmin: bootstrapInitialAdmin
  };

})();
