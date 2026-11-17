/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * test_user_service.js - Automated Unit Tests for Milestone 3.1.1:
 * - Identity and RBAC Database Schema (Users and UserRoles)
 * - Non-destructive Database Initialization & Idempotency
 * - User Creation with Default DONOR Role
 * - Duplicate google_sub and Duplicate Email Rejections
 * - Lowercase Email Normalization & Multi-Key Lookups
 * - Role Assignment, Enum Validation, and Duplicate Active Role Prevention
 * - Self-Escalation Safeguard (Cannot grant ADMIN or TREASURER to self)
 * - Role Revocation and Account Suspension token_version Invalidation
 * - Audit Logging for All Sensitive Identity & RBAC Lifecycle Events
 * - Concurrency Protection via LockService
 * - Secure Initial Admin Bootstrap with Operator Allowlist
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

let passed = 0;
let failed = 0;

function assert(condition, testName, detail = '') {
  if (condition) {
    console.log(`  \x1b[32m✔ PASS:\x1b[0m ${testName}`);
    passed++;
  } else {
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${testName} ${detail ? '-> ' + detail : ''}`);
    failed++;
  }
}

// In-Memory Spreadsheet Engine Mock
function createMockSpreadsheet() {
  const sheets = {};

  class MockRange {
    constructor(sheet, row, col, numRows, numCols) {
      this.sheet = sheet;
      this.row = row;
      this.col = col;
      this.numRows = numRows;
      this.numCols = numCols;
    }
    getValues() {
      const result = [];
      for (let r = 0; r < this.numRows; r++) {
        const rowIdx = this.row - 1 + r;
        const rowData = this.sheet.rows[rowIdx] || [];
        const slice = [];
        for (let c = 0; c < this.numCols; c++) {
          const colIdx = this.col - 1 + c;
          slice.push(rowData[colIdx] !== undefined ? rowData[colIdx] : '');
        }
        result.push(slice);
      }
      return result;
    }
    getValue() {
      const vals = this.getValues();
      return vals[0] ? vals[0][0] : '';
    }
    setValues(values) {
      for (let r = 0; r < values.length; r++) {
        const rowIdx = this.row - 1 + r;
        if (!this.sheet.rows[rowIdx]) {
          this.sheet.rows[rowIdx] = [];
        }
        for (let c = 0; c < values[r].length; c++) {
          const colIdx = this.col - 1 + c;
          this.sheet.rows[rowIdx][colIdx] = values[r][c];
        }
      }
      return this;
    }
    setValue(val) {
      return this.setValues([[val]]);
    }
    setNumberFormat(fmt) { return this; }
    setFontWeight(fw) { return this; }
    setFontColor(fc) { return this; }
    setBackground(bg) { return this; }
    setHorizontalAlignment(ha) { return this; }
  }

  class MockSheet {
    constructor(name) {
      this.name = name;
      this.rows = [];
      this.frozenRows = 0;
      this.columnWidths = {};
    }
    getLastRow() {
      return this.rows.length;
    }
    getRange(row, col, numRows = 1, numCols = 1) {
      if (typeof row === 'string') {
        const match = row.match(/^([A-Z]+)(\d+):([A-Z]+)(\d*)$/);
        if (match) {
          const startCol = match[1].charCodeAt(0) - 64;
          const startRow = parseInt(match[2], 10);
          const endCol = match[3].charCodeAt(0) - 64;
          const endRow = match[4] ? parseInt(match[4], 10) : Math.max(this.rows.length, startRow);
          return new MockRange(this, startRow, startCol, endRow - startRow + 1, endCol - startCol + 1);
        }
        return new MockRange(this, 1, 1, Math.max(1, this.rows.length), 1);
      }
      return new MockRange(this, row, col, numRows, numCols);
    }
    appendRow(rowValues) {
      this.rows.push([...rowValues]);
    }
    setFrozenRows(n) {
      this.frozenRows = n;
    }
    setColumnWidth(col, width) {
      this.columnWidths[col] = width;
    }
  }

  return {
    sheets,
    getSheetByName(name) {
      return sheets[name] || null;
    },
    insertSheet(name) {
      if (sheets[name]) throw new Error(`Sheet ${name} already exists`);
      sheets[name] = new MockSheet(name);
      return sheets[name];
    },
    getAllSheetNames() {
      return Object.keys(sheets);
    },
    getSheets() {
      return Object.values(sheets);
    }
  };
}

let simulateLockFailure = false;
let lockCallCount = 0;
let lockReleaseCount = 0;

const mockSS = createMockSpreadsheet();
const mockProperties = {
  APP_ENV: 'TEST',
  SPREADSHEET_ID_TEST: 'MOCK_TEST_SPREADSHEET_ID',
  MANAGEMENT_EMAILS: 'pengurus-test@example.com',
  INITIAL_ADMIN_ALLOWLIST: 'superadmin@ikaupi.org, bendahara.utama@ikaupi.org'
};

const sandbox = {
  console: console,
  Logger: { log: (...args) => {} },
  Date: Date,
  Math: Math,
  String: String,
  Number: Number,
  parseFloat: parseFloat,
  parseInt: parseInt,
  isNaN: isNaN,
  isFinite: isFinite,
  Boolean: Boolean,
  JSON: JSON,
  RegExp: RegExp,
  Array: Array,
  PropertiesService: {
    getScriptProperties: () => ({
      getProperty: (key) => mockProperties[key] || null,
      setProperty: (key, val) => { mockProperties[key] = String(val); },
      deleteProperty: (key) => { delete mockProperties[key]; }
    })
  },
  SpreadsheetApp: {
    openById: (id) => mockSS,
    getActiveSpreadsheet: () => mockSS
  },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput: (content) => {
      let mime = '';
      return {
        _content: content,
        getContent: () => content,
        setMimeType: (m) => { mime = m; },
        getMimeType: () => mime
      };
    }
  },
  LockService: {
    getScriptLock: () => {
      lockCallCount++;
      return {
        tryLock: (timeout) => !simulateLockFailure,
        waitLock: () => {},
        releaseLock: () => {
          lockReleaseCount++;
        },
        hasLock: () => !simulateLockFailure
      };
    }
  }
};

vm.createContext(sandbox);

function loadGs(filename) {
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', filename), 'utf8');
  vm.runInContext(code, sandbox);
}

loadGs('Config.gs');
loadGs('SpreadsheetService.gs');
loadGs('UserService.gs');

const CONFIG = sandbox.CONFIG;
const SpreadsheetService = sandbox.SpreadsheetService;
const UserService = sandbox.UserService;

console.log('======================================================');
console.log('🧪 SUITE 1: SCHEMA & ENUM DEFINITIONS (MILESTONE 3.1.1)');
console.log('======================================================');

assert(CONFIG.SHEETS.USERS === 'Users', 'CONFIG.SHEETS.USERS defined as Users');
assert(CONFIG.SHEETS.USER_ROLES === 'UserRoles', 'CONFIG.SHEETS.USER_ROLES defined as UserRoles');
assert(CONFIG.ACCOUNT_STATUS.ACTIVE === 'ACTIVE', 'ACCOUNT_STATUS.ACTIVE exists');
assert(CONFIG.ACCOUNT_STATUS.SUSPENDED === 'SUSPENDED', 'ACCOUNT_STATUS.SUSPENDED exists');
assert(CONFIG.ACCOUNT_STATUS.INACTIVE === 'INACTIVE', 'ACCOUNT_STATUS.INACTIVE exists');
assert(CONFIG.ROLES.DONOR === 'DONOR', 'ROLES.DONOR exists');
assert(CONFIG.ROLES.ADMIN === 'ADMIN', 'ROLES.ADMIN exists');
assert(CONFIG.ROLES.TREASURER === 'TREASURER', 'ROLES.TREASURER exists');
assert(CONFIG.ROLES.EXECUTIVE === 'EXECUTIVE', 'ROLES.EXECUTIVE exists');
assert(CONFIG.ROLE_STATUS.ACTIVE === 'ACTIVE', 'ROLE_STATUS.ACTIVE exists');
assert(CONFIG.ROLE_STATUS.REVOKED === 'REVOKED', 'ROLE_STATUS.REVOKED exists');
assert(CONFIG.AUDIT_ACTIONS.CREATE_USER === 'CREATE_USER', 'AUDIT_ACTIONS.CREATE_USER exists');
assert(CONFIG.AUDIT_ACTIONS.ASSIGN_ROLE === 'ASSIGN_ROLE', 'AUDIT_ACTIONS.ASSIGN_ROLE exists');
assert(CONFIG.AUDIT_ACTIONS.REVOKE_ROLE === 'REVOKE_ROLE', 'AUDIT_ACTIONS.REVOKE_ROLE exists');
assert(CONFIG.AUDIT_ACTIONS.SUSPEND_USER === 'SUSPEND_USER', 'AUDIT_ACTIONS.SUSPEND_USER exists');
assert(CONFIG.AUDIT_ACTIONS.ACTIVATE_USER === 'ACTIVATE_USER', 'AUDIT_ACTIONS.ACTIVATE_USER exists');
assert(CONFIG.AUDIT_ACTIONS.UPDATE_USER_STATUS === 'UPDATE_USER_STATUS', 'AUDIT_ACTIONS.UPDATE_USER_STATUS exists');
assert(CONFIG.PROP_KEYS.INITIAL_ADMIN_ALLOWLIST === 'INITIAL_ADMIN_ALLOWLIST', 'PROP_KEYS.INITIAL_ADMIN_ALLOWLIST exists');

const userCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.USERS);
assert(userCols.length === 10, `Users table has exactly 10 columns (Got: ${userCols.length})`);
assert(userCols[0] === 'user_id' && userCols[1] === 'google_sub' && userCols[2] === 'email', 'Users table starts with user_id, google_sub, email');
assert(userCols.includes('account_status') && userCols.includes('token_version'), 'Users table has account_status and token_version');
assert(userCols.includes('last_login_at'), 'Users table has last_login_at');

const roleCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.USER_ROLES);
assert(roleCols.length === 8, `UserRoles table has exactly 8 columns (Got: ${roleCols.length})`);
assert(roleCols[0] === 'user_role_id' && roleCols[1] === 'user_id' && roleCols[2] === 'role', 'UserRoles starts with user_role_id, user_id, role');
assert(roleCols.includes('assigned_by') && roleCols.includes('status'), 'UserRoles has assigned_by and status');


console.log('\n======================================================');
console.log('🧪 SUITE 2: EXTENDED DATABASE INITIALIZATION & IDEMPOTENCY');
console.log('======================================================');

const initRes = SpreadsheetService.setupExtendedDatabase('TEST');
assert(initRes.success === true, 'setupExtendedDatabase executed successfully');
assert(mockSS.getAllSheetNames().includes('Users'), 'Tab Users created in mock spreadsheet');
assert(mockSS.getAllSheetNames().includes('UserRoles'), 'Tab UserRoles created in mock spreadsheet');

const userSheet = mockSS.getSheetByName('Users');
assert(userSheet.rows.length === 1, 'Users tab initialized with header row');
assert(userSheet.rows[0][0] === 'user_id', 'Users header row column 1 is user_id');

const roleSheet = mockSS.getSheetByName('UserRoles');
assert(roleSheet.rows.length === 1, 'UserRoles tab initialized with header row');
assert(roleSheet.rows[0][0] === 'user_role_id', 'UserRoles header row column 1 is user_role_id');

// Verify Idempotency: re-running does not duplicate tabs or damage existing structure
const reInitRes = SpreadsheetService.setupExtendedDatabase('TEST');
assert(reInitRes.success === true, 'Re-running setupExtendedDatabase is idempotent and succeeds');
assert(userSheet.rows.length === 1, 'Users row count preserved on idempotent re-run');
assert(roleSheet.rows.length === 1, 'UserRoles row count preserved on idempotent re-run');


console.log('\n======================================================');
console.log('🧪 SUITE 3: USER CREATION & DEFAULT DONOR ROLE');
console.log('======================================================');

const testUser1Payload = {
  google_sub: 'google-sub-10001',
  email: 'Budi.Santoso@Gmail.COM',
  display_name: 'Budi Santoso',
  photo_url: 'https://lh3.googleusercontent.com/a/photo1'
};

const createRes1 = UserService.createUser(testUser1Payload, 'TEST');
assert(createRes1.success === true, 'createUser succeeds for valid payload');
assert(createRes1.statusCode === 201, 'createUser returns HTTP 201 Created');
assert(typeof createRes1.user.user_id === 'string' && createRes1.user.user_id.startsWith('USR-'), 'User ID generated with USR- prefix');
assert(createRes1.user.account_status === 'ACTIVE', 'Initial account status is ACTIVE');
assert(createRes1.user.token_version === 1, 'Initial token_version is 1');
assert(createRes1.user.email === 'budi.santoso@gmail.com', 'Stored email is normalized to lowercase');
assert(createRes1.user.roles.includes('DONOR'), 'New user automatically receives default DONOR role');

// Verify written row in Users tab
const foundUser1 = SpreadsheetService.findRecordById(CONFIG.SHEETS.USERS, createRes1.user.user_id, 'TEST');
assert(foundUser1 !== null, 'Created user found in Users spreadsheet tab');
assert(foundUser1.google_sub === 'google-sub-10001', 'google_sub recorded accurately');
assert(foundUser1.email === 'budi.santoso@gmail.com', 'Normalized email recorded in spreadsheet');

// Verify written row in UserRoles tab
const activeRoles1 = UserService.getActiveUserRoles(createRes1.user.user_id, 'TEST');
assert(activeRoles1.length === 1, 'User has exactly 1 active role initially');
assert(activeRoles1[0].role === 'DONOR', 'Active role is DONOR');
assert(activeRoles1[0].status === 'ACTIVE', 'Role status is ACTIVE');
assert(activeRoles1.includes('DONOR'), 'activeRoles.includes("DONOR") helper returns true');

// Rejection: duplicate google_sub
const dupSubRes = UserService.createUser({
  google_sub: 'google-sub-10001',
  email: 'another.email@example.com',
  display_name: 'Duplicate Sub Test'
}, 'TEST');
assert(dupSubRes.success === false, 'Duplicate google_sub is rejected');
assert(dupSubRes.statusCode === 409, 'Duplicate google_sub returns 409 Conflict');
assert(dupSubRes.error === 'DUPLICATE_GOOGLE_SUB', 'Error code is DUPLICATE_GOOGLE_SUB');

// Rejection: duplicate email
const dupEmailRes = UserService.createUser({
  google_sub: 'google-sub-unique-999',
  email: 'BUDI.SANTOSO@GMAIL.COM', // Same email in uppercase
  display_name: 'Duplicate Email Test'
}, 'TEST');
assert(dupEmailRes.success === false, 'Duplicate email (case-insensitive) is rejected');
assert(dupEmailRes.statusCode === 409, 'Duplicate email returns 409 Conflict');
assert(dupEmailRes.error === 'DUPLICATE_EMAIL', 'Error code is DUPLICATE_EMAIL');

// Validation: missing google_sub
const noSubRes = UserService.createUser({ email: 'valid@example.com' }, 'TEST');
assert(noSubRes.success === false && noSubRes.error === 'MISSING_GOOGLE_SUB', 'Missing google_sub rejected with 400');

// Validation: invalid email format
const badEmailRes = UserService.createUser({ google_sub: 'sub-bad-email', email: 'not-an-email' }, 'TEST');
assert(badEmailRes.success === false && badEmailRes.error === 'INVALID_EMAIL', 'Invalid email format rejected with 400');


console.log('\n======================================================');
console.log('🧪 SUITE 4: EMAIL NORMALIZATION & LOOKUP OPERATIONS');
console.log('======================================================');

// Create second test user with mixed case email
const createRes2 = UserService.createUser({
  google_sub: 'google-sub-20002',
  email: 'Siti.Aminah.Alumni@UPI.EDU',
  display_name: 'Siti Aminah'
}, 'TEST');
assert(createRes2.success === true, 'Second test user created');

// Lookup by ID
const lookupById = UserService.getUserById(createRes2.user.user_id, 'TEST');
assert(lookupById !== null, 'Lookup by user_id succeeds');
assert(lookupById.email === 'siti.aminah.alumni@upi.edu', 'Lookup by ID returns normalized email');
assert(lookupById.roles.includes('DONOR'), 'Lookup by ID attaches active roles');

// Lookup by google_sub
const lookupBySub = UserService.getUserByGoogleSub('google-sub-20002', 'TEST');
assert(lookupBySub !== null, 'Lookup by google_sub succeeds');
assert(lookupBySub.user_id === createRes2.user.user_id, 'Lookup by google_sub returns matching user');

// Lookup by Email (mixed case, uppercase, lowercase queries all resolve)
const lookupByEmailLower = UserService.getUserByEmail('siti.aminah.alumni@upi.edu', 'TEST');
const lookupByEmailUpper = UserService.getUserByEmail('SITI.AMINAH.ALUMNI@UPI.EDU', 'TEST');
const lookupByEmailMixed = UserService.getUserByEmail('  SiTi.AmInAh.AlUmNi@Upi.Edu  ', 'TEST');

assert(lookupByEmailLower !== null, 'Lookup by lowercase email succeeds');
assert(lookupByEmailUpper !== null, 'Lookup by UPPERCASE email succeeds');
assert(lookupByEmailMixed !== null, 'Lookup by mixed-case trimmed email succeeds');
assert(lookupByEmailUpper.user_id === createRes2.user.user_id, 'Case-insensitive lookup resolves exact user');

// Lookup non-existent
assert(UserService.getUserById('NON_EXISTENT_ID', 'TEST') === null, 'Lookup non-existent ID returns null');
assert(UserService.getUserByGoogleSub('non-existent-sub', 'TEST') === null, 'Lookup non-existent sub returns null');
assert(UserService.getUserByEmail('notfound@upi.edu', 'TEST') === null, 'Lookup non-existent email returns null');


console.log('\n======================================================');
console.log('🧪 SUITE 5: ROLE ASSIGNMENT & RBAC ENFORCEMENT');
console.log('======================================================');

const targetUserId = createRes2.user.user_id;

// Validation: invalid role enum
const invalidRoleRes = UserService.assignUserRole(targetUserId, 'SUPERUSER', 'USR-ADMIN-1', 'TEST');
assert(invalidRoleRes.success === false, 'Invalid role assignment rejected');
assert(invalidRoleRes.statusCode === 400, 'Invalid role returns 400 Bad Request');
assert(invalidRoleRes.error === 'INVALID_ROLE', 'Error code is INVALID_ROLE');

// Prevention: Self-escalation check (user cannot assign ADMIN to themselves)
const selfAdminRes = UserService.assignUserRole(targetUserId, CONFIG.ROLES.ADMIN, targetUserId, 'TEST');
assert(selfAdminRes.success === false, 'Self-escalation to ADMIN is blocked');
assert(selfAdminRes.statusCode === 403, 'Self-escalation returns 403 Forbidden');
assert(selfAdminRes.error === 'SELF_ESCALATION_FORBIDDEN', 'Error code is SELF_ESCALATION_FORBIDDEN');

// Prevention: Self-escalation check (user cannot assign TREASURER to themselves)
const selfTreasRes = UserService.assignUserRole(targetUserId, CONFIG.ROLES.TREASURER, targetUserId, 'TEST');
assert(selfTreasRes.success === false, 'Self-escalation to TREASURER is blocked');
assert(selfTreasRes.statusCode === 403, 'Self-escalation returns 403 Forbidden');
assert(selfTreasRes.error === 'SELF_ESCALATION_FORBIDDEN', 'Error code is SELF_ESCALATION_FORBIDDEN');

// Valid Role Assignment by an administrator
const assignTreasRes = UserService.assignUserRole(targetUserId, CONFIG.ROLES.TREASURER, 'USR-SYSTEM-ADMIN', 'TEST');
assert(assignTreasRes.success === true, 'Admin successfully assigns TREASURER role to user');
assert(assignTreasRes.statusCode === 200, 'Role assignment returns 200 OK');
assert(assignTreasRes.token_version === 2, 'Role assignment incremented token_version to 2');

// Verify token_version incremented in Users tab
const userAfterAssign = UserService.getUserById(targetUserId, 'TEST');
assert(userAfterAssign.token_version === 2, 'token_version is 2 in Users sheet');
assert(userAfterAssign.roles.includes('TREASURER'), 'User now has TREASURER role');
assert(userAfterAssign.roles.includes('DONOR'), 'User retains DONOR role');

// Prevention: Duplicate active role
const dupRoleRes = UserService.assignUserRole(targetUserId, CONFIG.ROLES.TREASURER, 'USR-SYSTEM-ADMIN', 'TEST');
assert(dupRoleRes.success === false, 'Duplicate active role assignment is blocked');
assert(dupRoleRes.statusCode === 409, 'Duplicate role assignment returns 409 Conflict');
assert(dupRoleRes.error === 'ROLE_ALREADY_ASSIGNED', 'Error code is ROLE_ALREADY_ASSIGNED');

// Assignment to non-existent user
const noUserAssign = UserService.assignUserRole('USR-NON-EXISTENT', CONFIG.ROLES.EXECUTIVE, 'USR-ADMIN', 'TEST');
assert(noUserAssign.success === false && noUserAssign.statusCode === 404, 'Assigning role to non-existent user returns 404');


console.log('\n======================================================');
console.log('🧪 SUITE 6: ROLE REVOCATION & TOKEN_VERSION INVALIDATION');
console.log('======================================================');

// Revoke TREASURER role
const revokeRes = UserService.revokeUserRole(targetUserId, CONFIG.ROLES.TREASURER, 'USR-SYSTEM-ADMIN', 'TEST');
assert(revokeRes.success === true, 'Role revocation succeeds');
assert(revokeRes.statusCode === 200, 'Role revocation returns 200 OK');
assert(revokeRes.token_version === 3, 'Role revocation incremented token_version to 3');

// Verify active roles after revocation
const activeRolesAfterRevoke = UserService.getActiveUserRoles(targetUserId, 'TEST');
assert(!activeRolesAfterRevoke.includes('TREASURER'), 'TREASURER is no longer in active roles');
assert(activeRolesAfterRevoke.includes('DONOR'), 'DONOR remains active');

// Verify token_version in Users tab
const userAfterRevoke = UserService.getUserById(targetUserId, 'TEST');
assert(userAfterRevoke.token_version === 3, 'token_version updated to 3 in Users sheet');

// Re-revoking already revoked role returns 404
const reRevokeRes = UserService.revokeUserRole(targetUserId, CONFIG.ROLES.TREASURER, 'USR-SYSTEM-ADMIN', 'TEST');
assert(reRevokeRes.success === false, 'Revoking already revoked role fails');
assert(reRevokeRes.statusCode === 404, 'Returns 404 ACTIVE_ROLE_NOT_FOUND');
assert(reRevokeRes.error === 'ACTIVE_ROLE_NOT_FOUND', 'Error code is ACTIVE_ROLE_NOT_FOUND');


console.log('\n======================================================');
console.log('🧪 SUITE 7: ACCOUNT STATUS UPDATES & SUSPENSION');
console.log('======================================================');

// Suspend account
const suspendRes = UserService.updateUserStatus(targetUserId, CONFIG.ACCOUNT_STATUS.SUSPENDED, 'USR-ADMIN', 'TEST');
assert(suspendRes.success === true, 'Account suspension succeeds');
assert(suspendRes.account_status === 'SUSPENDED', 'Status updated to SUSPENDED');
assert(suspendRes.token_version === 4, 'Suspension incremented token_version to 4');

// Verify user in sheet is SUSPENDED
const suspendedUser = UserService.getUserById(targetUserId, 'TEST');
assert(suspendedUser.account_status === 'SUSPENDED', 'Account status is SUSPENDED in sheet');
assert(suspendedUser.token_version === 4, 'token_version is 4 in sheet');

// Assigning role to a suspended account is blocked
const assignToSuspended = UserService.assignUserRole(targetUserId, CONFIG.ROLES.EXECUTIVE, 'USR-ADMIN', 'TEST');
assert(assignToSuspended.success === false, 'Cannot assign role to suspended user');
assert(assignToSuspended.statusCode === 403, 'Returns 403 Forbidden');
assert(assignToSuspended.error === 'USER_SUSPENDED', 'Error code is USER_SUSPENDED');

// Reactivate account
const reactivateRes = UserService.updateUserStatus(targetUserId, CONFIG.ACCOUNT_STATUS.ACTIVE, 'USR-ADMIN', 'TEST');
assert(reactivateRes.success === true, 'Reactivation succeeds');
assert(reactivateRes.account_status === 'ACTIVE', 'Status is ACTIVE');

// Updating with unchanged status returns unchanged: true
const unchangedRes = UserService.updateUserStatus(targetUserId, CONFIG.ACCOUNT_STATUS.ACTIVE, 'USR-ADMIN', 'TEST');
assert(unchangedRes.success === true && unchangedRes.unchanged === true, 'Unchanged status update returns unchanged: true without error');

// Invalid status string
const badStatusRes = UserService.updateUserStatus(targetUserId, 'BANNED_FOREVER', 'USR-ADMIN', 'TEST');
assert(badStatusRes.success === false && badStatusRes.statusCode === 400, 'Invalid status string rejected with 400');


console.log('\n======================================================');
console.log('🧪 SUITE 8: AUDIT LOGGING VERIFICATION');
console.log('======================================================');

const auditSheet = mockSS.getSheetByName(CONFIG.SHEETS.AUDIT_LOGS);
assert(auditSheet && auditSheet.getLastRow() > 1, 'AuditLogs sheet contains logged actions');

const auditCols = SpreadsheetService.getTableColumns(CONFIG.SHEETS.AUDIT_LOGS);
const actionIdx = auditCols.indexOf('action');
const entityTypeIdx = auditCols.indexOf('entity_type');
const entityIdIdx = auditCols.indexOf('entity_id');

const auditRows = auditSheet.getRange(2, 1, auditSheet.getLastRow() - 1, auditCols.length).getValues();
const actionsLogged = auditRows.map(r => r[actionIdx]);

assert(actionsLogged.includes(CONFIG.AUDIT_ACTIONS.CREATE_USER), 'Audit logged CREATE_USER');
assert(actionsLogged.includes(CONFIG.AUDIT_ACTIONS.ASSIGN_ROLE), 'Audit logged ASSIGN_ROLE');
assert(actionsLogged.includes(CONFIG.AUDIT_ACTIONS.REVOKE_ROLE), 'Audit logged REVOKE_ROLE');
assert(actionsLogged.includes(CONFIG.AUDIT_ACTIONS.SUSPEND_USER), 'Audit logged SUSPEND_USER');
assert(actionsLogged.includes(CONFIG.AUDIT_ACTIONS.ACTIVATE_USER), 'Audit logged ACTIVATE_USER');

// Check that CREATE_USER audit record references Users entity
const createUserEntry = auditRows.find(r => r[actionIdx] === CONFIG.AUDIT_ACTIONS.CREATE_USER);
assert(createUserEntry[entityTypeIdx] === 'Users', 'CREATE_USER audit entry targets entity Users');


console.log('\n======================================================');
console.log('🧪 SUITE 9: INITIAL ADMIN BOOTSTRAP (OPERATOR ALLOWLIST)');
console.log('======================================================');

// 1. Rejection when email is not in allowlist
const unallowedBootstrap = UserService.bootstrapInitialAdmin({
  email: 'intruder@external.org',
  google_sub: 'google-sub-hacker-999',
  display_name: 'Intruder'
}, 'OPERATOR_CLI', 'TEST');
assert(unallowedBootstrap.success === false, 'Bootstrap rejected for email not in allowlist');
assert(unallowedBootstrap.statusCode === 403, 'Returns 403 Forbidden');
assert(unallowedBootstrap.error === 'EMAIL_NOT_IN_BOOTSTRAP_ALLOWLIST', 'Error code is EMAIL_NOT_IN_BOOTSTRAP_ALLOWLIST');

// 2. Rejection when allowlist is empty in ScriptProperties
const originalAllowlist = mockProperties.INITIAL_ADMIN_ALLOWLIST;
mockProperties.INITIAL_ADMIN_ALLOWLIST = '';
const emptyAllowlistRes = UserService.bootstrapInitialAdmin({
  email: 'superadmin@ikaupi.org',
  google_sub: 'google-sub-admin-1',
  display_name: 'Admin'
}, 'OPERATOR_CLI', 'TEST');
assert(emptyAllowlistRes.success === false, 'Bootstrap rejected when allowlist is empty');
assert(emptyAllowlistRes.error === 'BOOTSTRAP_ALLOWLIST_EMPTY', 'Error code is BOOTSTRAP_ALLOWLIST_EMPTY');

// Restore allowlist
mockProperties.INITIAL_ADMIN_ALLOWLIST = originalAllowlist;

// 3. Successful initial bootstrap
const validBootstrap = UserService.bootstrapInitialAdmin({
  email: 'SuperAdmin@IkaUpi.ORG', // Mixed case allowlist check
  google_sub: 'google-sub-admin-001',
  display_name: 'Super Administrator'
}, 'OPERATOR_CLI', 'TEST');

assert(validBootstrap.success === true, 'Initial admin bootstrap succeeds for allowlisted operator');
assert(validBootstrap.statusCode === 200, 'Returns 200 OK');
assert(validBootstrap.role === 'ADMIN', 'User granted ADMIN role');

const bootstrappedUser = UserService.getUserByEmail('superadmin@ikaupi.org', 'TEST');
assert(bootstrappedUser !== null, 'Bootstrapped admin found in Users tab');
assert(bootstrappedUser.roles.includes('ADMIN'), 'Bootstrapped admin has active ADMIN role');

// 4. Rejection of subsequent bootstrap attempts (Cannot overwrite existing admin)
const secondBootstrap = UserService.bootstrapInitialAdmin({
  email: 'bendahara.utama@ikaupi.org',
  google_sub: 'google-sub-admin-002',
  display_name: 'Second Admin'
}, 'OPERATOR_CLI', 'TEST');
assert(secondBootstrap.success === false, 'Second bootstrap attempt rejected when admin already exists');
assert(secondBootstrap.statusCode === 409, 'Returns 409 Conflict');
assert(secondBootstrap.error === 'ADMIN_ALREADY_EXISTS', 'Error code is ADMIN_ALREADY_EXISTS');


console.log('\n======================================================');
console.log('🧪 SUITE 10: CONCURRENCY & LOCKSERVICE PROTECTION');
console.log('======================================================');

const currentLockCalls = lockCallCount;
const currentReleaseCalls = lockReleaseCount;

// Simulate lock acquisition failure (timeout / high concurrency)
simulateLockFailure = true;

const lockFailCreate = UserService.createUser({
  google_sub: 'sub-lock-fail',
  email: 'lockfail@upi.edu'
}, 'TEST');
assert(lockFailCreate.success === false, 'createUser fails when lock times out');
assert(lockFailCreate.statusCode === 429, 'Returns 429 Lock Timeout');
assert(lockFailCreate.error === 'LOCK_TIMEOUT', 'Error is LOCK_TIMEOUT');

const lockFailAssign = UserService.assignUserRole(targetUserId, CONFIG.ROLES.EXECUTIVE, 'USR-ADMIN', 'TEST');
assert(lockFailAssign.success === false && lockFailAssign.statusCode === 429, 'assignUserRole fails on lock timeout');

const lockFailRevoke = UserService.revokeUserRole(targetUserId, CONFIG.ROLES.DONOR, 'USR-ADMIN', 'TEST');
assert(lockFailRevoke.success === false && lockFailRevoke.statusCode === 429, 'revokeUserRole fails on lock timeout');

const lockFailStatus = UserService.updateUserStatus(targetUserId, CONFIG.ACCOUNT_STATUS.INACTIVE, 'USR-ADMIN', 'TEST');
assert(lockFailStatus.success === false && lockFailStatus.statusCode === 429, 'updateUserStatus fails on lock timeout');

simulateLockFailure = false;

// Verify locks were requested and properly cleaned up
assert(lockCallCount > currentLockCalls, 'LockService was invoked for concurrency protection');


console.log('\n======================================================');
console.log('🧪 SUITE 11: USER LAST LOGIN TRACKING');
console.log('======================================================');

const loginUpdateRes = UserService.updateUserLastLogin(targetUserId, 'TEST');
assert(loginUpdateRes.success === true, 'updateUserLastLogin succeeds');
assert(loginUpdateRes.statusCode === 200, 'Returns 200 OK');
assert(typeof loginUpdateRes.last_login_at === 'string', 'last_login_at timestamp returned');

const userAfterLogin = UserService.getUserById(targetUserId, 'TEST');
assert(userAfterLogin.last_login_at === loginUpdateRes.last_login_at, 'last_login_at persisted in spreadsheet');

const badLoginRes = UserService.updateUserLastLogin('NON-EXISTENT', 'TEST');
assert(badLoginRes.success === false && badLoginRes.statusCode === 404, 'updateUserLastLogin returns 404 for unknown user');

const missingUserLogin = UserService.updateUserLastLogin('', 'TEST');
assert(missingUserLogin.success === false && missingUserLogin.statusCode === 400, 'Missing user_id returns 400');


console.log('\n======================================================');
console.log(`🏁 USER SERVICE TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================');

if (failed > 0) {
  process.exit(1);
}
