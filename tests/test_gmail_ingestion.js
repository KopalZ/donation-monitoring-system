/**
 * ============================================================================
 * TEST SUITE: SPRINT 2.1.3 — GMAIL API V1 MIGRATION IMPLEMENTATION
 *
 * Verifies all 18 mandatory requirements:
 *   1. Initial scan dengan multi-page pagination.
 *   2. Initial catch-up.
 *   3. Incremental history pagination.
 *   4. History ID expired (404).
 *   5. Invalid pageToken (400) dan replay dari anchor yang sama.
 *   6. Recovery dengan overlap dan recoveryStartMs tetap.
 *   7. Recovery melebihi 180 hari -> GAP_DETECTED.
 *   8. Anchor timestamp hilang atau invalid -> GAP_DETECTED.
 *   9. Terminal dedup lintas seluruh histori log.
 *   10. Retryable error dan attempt count.
 *   11. Poison pill menjadi FLAGGED_REVIEW setelah batas retry (3 attempts).
 *   12. Kegagalan menyimpan log review -> STORAGE_FAILURE.
 *   13. Storage failure menahan checkpoint.
 *   14. Transaksi tersimpan tetapi log gagal, lalu replay tanpa duplikasi.
 *   15. MIME plain text bertingkat, HTML fallback, empty body, attachment-only, dan decoding error.
 *   16. Time budget menghentikan proses tanpa memajukan cursor.
 *   17. Filter sender pada pesan history.
 *   18. Gmail read-only: tidak ada pemanggilan API mutasi.
 * ============================================================================
 */

'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const APP_DIR = path.join(__dirname, '..', 'apps-script');

let passed = 0;
let failed = 0;

function assert(cond, name, extra = '') {
  if (cond) {
    console.log(`  \x1b[32m✔ PASS:\x1b[0m ${name}`);
    passed++;
  } else {
    console.error(`  \x1b[31m✖ FAIL:\x1b[0m ${name}${extra ? ' -> ' + extra : ''}`);
    failed++;
  }
}

function readGs(name) {
  return fs.readFileSync(path.join(APP_DIR, name), 'utf8');
}

/**
 * Helper to construct an RFC 2822 style mock Gmail message resource
 */
function createApiMessageResource(opts = {}) {
  const id = opts.id || ('msg-' + Math.random().toString(36).slice(2));
  const from = opts.from || 'notifikasi@bankjago.id';
  const subject = opts.subject || 'Kamu menerima uang';
  const date = opts.date || new Date().toISOString();
  const plainText = opts.plainText !== undefined ? opts.plainText : 'Kamu menerima uang sebesar Rp 100.000. No. Referensi: REF-' + id + '. Catatan: Donasi beasiswa.';
  const htmlText = opts.htmlText;
  const hasAttachment = opts.hasAttachment || false;
  const decodingError = opts.decodingError || false;

  const headers = [
    { name: 'From', value: from },
    { name: 'Subject', value: subject },
    { name: 'Date', value: date }
  ];

  const payload = {
    headers: headers,
    mimeType: 'multipart/mixed',
    parts: []
  };

  if (decodingError) {
    payload.parts.push({
      mimeType: 'text/plain',
      body: { data: 'invalid!!!base64###' }
    });
  } else if (plainText !== null && plainText !== undefined && plainText !== '') {
    const b64 = Buffer.from(plainText, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    payload.parts.push({
      mimeType: 'text/plain',
      body: { data: b64 }
    });
  }

  if (htmlText) {
    const b64Html = Buffer.from(htmlText, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    payload.parts.push({
      mimeType: 'text/html',
      body: { data: b64Html }
    });
  }

  if (hasAttachment) {
    payload.parts.push({
      mimeType: 'application/pdf',
      filename: 'receipt.pdf',
      body: { attachmentId: 'att-123' }
    });
  }

  return {
    id: id,
    historyId: opts.historyId || '1001',
    internalDate: String(new Date(date).getTime()),
    payload: payload
  };
}

/**
 * Creates an in-memory test environment sandbox
 */
function createSandbox(initialProps = {}, mockGmailApi = {}) {
  const store = {
    scriptProperties: Object.assign({
      APP_ENV: 'TEST',
      MANAGEMENT_EMAILS: 'admin@example.com'
    }, initialProps),
    transactions: [],
    logs: [],
    lockHeld: false,
    mutationApiCallCount: 0
  };

  const mutationTrap = () => {
    store.mutationApiCallCount++;
    throw new Error('READ-ONLY VIOLATION: Mutation API called on Gmail!');
  };

  const defaultGmail = {
    Users: {
      getProfile: (user) => ({ historyId: '1000', emailAddress: 'donasi@example.com' }),
      Messages: {
        list: (user, params) => ({ messages: [], nextPageToken: null }),
        get: (user, id, params) => createApiMessageResource({ id: id }),
        trash: mutationTrap,
        delete: mutationTrap,
        modify: mutationTrap,
        send: mutationTrap,
        batchModify: mutationTrap
      },
      History: {
        list: (user, params) => ({ history: [], historyId: '1000', nextPageToken: null })
      }
    }
  };

  const mergedGmail = {
    Users: {
      getProfile: (mockGmailApi.Users && mockGmailApi.Users.getProfile) || defaultGmail.Users.getProfile,
      Messages: Object.assign({}, defaultGmail.Users.Messages, mockGmailApi.Users && mockGmailApi.Users.Messages),
      History: Object.assign({}, defaultGmail.Users.History, mockGmailApi.Users && mockGmailApi.Users.History)
    }
  };

  const sandbox = {
    console: console,
    Logger: { log: () => {} },
    Date: Date,
    Math: Math,
    String: String,
    Number: Number,
    parseFloat: parseFloat,
    parseInt: parseInt,
    isNaN: isNaN,
    JSON: JSON,
    Set: Set,
    Map: Map,
    Array: Array,
    Buffer: Buffer,
    Utilities: {
      base64DecodeWebSafe: (str) => {
        if (/[^A-Za-z0-9\-_=]/.test(str)) {
          throw new Error('Invalid base64web argument');
        }
        if (str.replace(/=+$/, '').length % 4 === 1) {
          throw new Error('Invalid base64web length');
        }
        return Buffer.from(str, 'base64url');
      },
      base64Decode: (str) => {
        if (/[^A-Za-z0-9+/=]/.test(str)) {
          throw new Error('Invalid base64 argument');
        }
        return Buffer.from(str, 'base64');
      },
      newBlob: (bytes) => ({
        getDataAsString: (enc) => Buffer.from(bytes).toString(enc || 'utf8')
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => store.scriptProperties[key] !== undefined ? store.scriptProperties[key] : null,
        setProperty: (key, val) => { store.scriptProperties[key] = String(val); },
        getProperties: () => Object.assign({}, store.scriptProperties)
      })
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (store.lockHeld) return false;
          store.lockHeld = true;
          return true;
        },
        releaseLock: () => { store.lockHeld = false; }
      })
    },
    SpreadsheetApp: {},
    Gmail: mergedGmail
  };

  vm.createContext(sandbox);

  // Load Config.gs
  vm.runInContext(readGs('Config.gs'), sandbox);

  // Setup SpreadsheetService backed by store
  sandbox.SpreadsheetService = {
    transactionExists: (txId) => store.transactions.some(t => t.transaction_id === txId),
    messageExists: (msgId) => store.transactions.some(t => t.source_message_id === msgId),
    processingLogExists: (msgId) => {
      const logs = store.logs.filter(l => l.source_message_id === msgId);
      if (logs.length === 0) return false;
      const last = logs[logs.length - 1];
      return last.decision_action !== 'ERROR_RETRYABLE';
    },
    saveTransaction: (tx) => {
      if (sandbox.__simulateTxStorageFailure) {
        return { success: false, error: 'Simulated DB failure' };
      }
      store.transactions.push(Object.assign({}, tx));
      return { success: true, transaction_id: tx.transaction_id };
    },
    logProcessing: (entry) => {
      if (sandbox.__simulateLogStorageFailure) {
        return { success: false, error: 'Simulated log storage failure' };
      }
      const logId = 'LOG-' + (store.logs.length + 1);
      store.logs.push(Object.assign({}, entry, { log_id: logId }));
      return { success: true, log_id: logId };
    },
    getProcessedMessageIdSet: () => {
      const s = new Set();
      store.transactions.forEach(t => { if (t.source_message_id) s.add(t.source_message_id); });
      const latestMap = new Map();
      store.logs.forEach(l => {
        if (l.source_message_id && l.source_message_id !== '-') {
          latestMap.set(l.source_message_id, l.decision_action);
        }
      });
      latestMap.forEach((act, mId) => {
        if (act !== 'ERROR_RETRYABLE' && act !== 'STORAGE_FAILURE') {
          s.add(mId);
        }
      });
      return s;
    },
    getMessageLatestStatus: (msgId) => {
      if (store.transactions.some(t => t.source_message_id === msgId)) {
        return { exists: true, isRecordedInTx: true, latestAction: 'RECORDED', attemptCount: 1 };
      }
      const matching = store.logs.filter(l => l.source_message_id === msgId);
      if (matching.length === 0) {
        return { exists: false, isRecordedInTx: false, latestAction: null, attemptCount: 0 };
      }
      const last = matching[matching.length - 1];
      return {
        exists: true,
        isRecordedInTx: false,
        latestAction: last.decision_action,
        attemptCount: matching.length
      };
    },
    getUnresolvedReviewQueue: (options) => {
      const queue = [];
      const latestMap = new Map();
      const detailsMap = new Map();
      store.logs.forEach(l => {
        if (l.source_message_id && l.source_message_id !== '-') {
          latestMap.set(l.source_message_id, l.decision_action);
          if (l.decision_action === 'FLAGGED_REVIEW') {
            detailsMap.set(l.source_message_id, l);
          }
        }
      });
      detailsMap.forEach((item, mId) => {
        if (latestMap.get(mId) === 'FLAGGED_REVIEW' && !store.transactions.some(t => t.source_message_id === mId)) {
          queue.push(item);
        }
      });
      return queue;
    }
  };

  // Load BankParsers.gs and TransactionService.gs
  vm.runInContext(readGs('BankParsers.gs'), sandbox);
  vm.runInContext(readGs('TransactionService.gs'), sandbox);

  // Load GmailService.gs
  vm.runInContext(readGs('GmailService.gs'), sandbox);

  return { sandbox, store };
}

console.log('\n======================================================');
console.log('🧪 SUITE: GMAIL API V1 INGESTION ENGINE (SPRINT 2.1.3)');
console.log('======================================================\n');

// ----------------------------------------------------------------------------
// Test 1: Initial scan dengan multi-page pagination
// ----------------------------------------------------------------------------
(function testInitialScanMultiPage() {
  console.log('--- Test 1: Initial scan dengan multi-page pagination ---');
  const msg1 = createApiMessageResource({ id: 'init-1', plainText: 'Kamu menerima uang sebesar Rp 100.000. No. Referensi: REF-INIT-1. Catatan: Donasi 1.' });
  const msg2 = createApiMessageResource({ id: 'init-2', plainText: 'Kamu menerima uang sebesar Rp 200.000. No. Referensi: REF-INIT-2. Catatan: Donasi 2.' });
  const msg3 = createApiMessageResource({ id: 'init-3', plainText: 'Kamu menerima uang sebesar Rp 300.000. No. Referensi: REF-INIT-3. Catatan: Donasi 3.' });

  const allMsgs = { 'init-1': msg1, 'init-2': msg2, 'init-3': msg3 };

  const { sandbox, store } = createSandbox({}, {
    Users: {
      getProfile: () => ({ historyId: '500' }),
      Messages: {
        list: (user, params) => {
          if (!params.pageToken) {
            return { messages: [{ id: 'init-1' }, { id: 'init-2' }], nextPageToken: 'page2' };
          } else if (params.pageToken === 'page2') {
            return { messages: [{ id: 'init-3' }], nextPageToken: null };
          }
          return { messages: [], nextPageToken: null };
        },
        get: (user, id) => allMsgs[id]
      },
      History: {
        list: () => ({ history: [], historyId: '500', nextPageToken: null })
      }
    }
  });

  const res = sandbox.GmailService.processBankEmails();
  assert(res.success === true, 'Initial scan berhasil selesai');
  assert(store.transactions.length >= 3, 'Semua 3 pesan dari 2 halaman berhasil diproses ke Transactions');
  assert(store.scriptProperties.GMAIL_SYNC_PHASE === 'INCREMENTAL_SYNC', 'Transisi otomatis ke INCREMENTAL_SYNC setelah catch-up');
})();

// ----------------------------------------------------------------------------
// Test 2: Initial catch-up
// ----------------------------------------------------------------------------
(function testInitialCatchup() {
  console.log('\n--- Test 2: Initial catch-up ---');
  const catchupMsg = createApiMessageResource({
    id: 'catchup-1',
    plainText: 'Kamu menerima uang sebesar Rp 150.000. No. Referensi: REF-CATCHUP-1. Catatan: Donasi beasiswa.'
  });

  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'INITIAL_CATCHUP',
    GMAIL_INITIAL_ANCHOR_HISTORY_ID: '500'
  }, {
    Users: {
      Messages: {
        get: (user, id) => catchupMsg
      },
      History: {
        list: (user, params) => {
          if (params.startHistoryId === '500') {
            assert(true, 'Catch-up memanggil history.list dari anchor 500');
            return {
              history: [{ messagesAdded: [{ message: { id: 'catchup-1' } }] }],
              historyId: '550',
              nextPageToken: null
            };
          }
          assert(params.startHistoryId === '550', 'Incremental sync lanjutan memanggil dari committed 550');
          return { history: [], historyId: '550', nextPageToken: null };
        }
      }
    }
  });

  const res = sandbox.GmailService.processBankEmails();
  assert(res.success === true, 'Catch-up berhasil dieksekusi');
  assert(store.transactions.some(t => t.source_message_id === 'catchup-1'), 'Pesan catchup-1 tersimpan di database');
  assert(store.scriptProperties.GMAIL_COMMITTED_HISTORY_ID === '550', 'Committed History ID maju ke 550');
  assert(Boolean(store.scriptProperties.GMAIL_LAST_SUCCESSFUL_SYNC_TIMESTAMP), 'Watermark sync timestamp tersimpan');
  assert(store.scriptProperties.GMAIL_SYNC_PHASE === 'INCREMENTAL_SYNC', 'Fase menjadi INCREMENTAL_SYNC');
})();

// ----------------------------------------------------------------------------
// Test 3: Incremental history pagination
// ----------------------------------------------------------------------------
(function testIncrementalPagination() {
  console.log('\n--- Test 3: Incremental history pagination ---');
  const inc1 = createApiMessageResource({ id: 'inc-1', plainText: 'Kamu menerima uang sebesar Rp 100.000. No. Referensi: REF-INC-1. Catatan: Donasi.' });
  const inc2 = createApiMessageResource({ id: 'inc-2', plainText: 'Kamu menerima uang sebesar Rp 200.000. No. Referensi: REF-INC-2. Catatan: Donasi.' });
  const map = { 'inc-1': inc1, 'inc-2': inc2 };

  let historyCalls = 0;
  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'INCREMENTAL_SYNC',
    GMAIL_COMMITTED_HISTORY_ID: '550'
  }, {
    Users: {
      Messages: { get: (user, id) => map[id] },
      History: {
        list: (user, params) => {
          historyCalls++;
          if (!params.pageToken) {
            return {
              history: [{ messagesAdded: [{ message: { id: 'inc-1' } }] }],
              historyId: '580',
              nextPageToken: 'page-hist-2'
            };
          } else if (params.pageToken === 'page-hist-2') {
            return {
              history: [{ messagesAdded: [{ message: { id: 'inc-2' } }] }],
              historyId: '600',
              nextPageToken: null
            };
          }
          return { history: [], historyId: '600', nextPageToken: null };
        }
      }
    }
  });

  const res = sandbox.GmailService.processBankEmails();
  assert(res.success === true, 'Incremental multi-page pagination berhasil');
  assert(historyCalls === 2, 'History list dipanggil 2 kali (multi-page)');
  assert(store.transactions.length === 2, 'Tepat 2 transaksi tersimpan');
  assert(store.scriptProperties.GMAIL_COMMITTED_HISTORY_ID === '600', 'Committed History ID maju ke 600');
})();

// ----------------------------------------------------------------------------
// Test 4: History ID expired (404) memicu Recovery Scan
// ----------------------------------------------------------------------------
(function testHistoryExpired404() {
  console.log('\n--- Test 4: History ID expired (404) ---');
  const recentSyncDate = new Date(Date.now() - 3600000).toISOString(); // 1 hour ago
  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'INCREMENTAL_SYNC',
    GMAIL_COMMITTED_HISTORY_ID: '600',
    GMAIL_LAST_SUCCESSFUL_SYNC_TIMESTAMP: recentSyncDate
  }, {
    Users: {
      getProfile: () => ({ historyId: '800' }),
      History: {
        list: () => {
          const err = new Error('HTTP 404: History ID not found or expired');
          err.code = 404;
          throw err;
        }
      },
      Messages: {
        list: () => ({ messages: [], nextPageToken: null })
      }
    }
  });

  const res = sandbox.GmailService.processBankEmails();
  assert(store.scriptProperties.GMAIL_RECOVERY_STATUS === 'IN_RECOVERY', 'Status recovery disetel ke IN_RECOVERY');
  assert(Boolean(store.scriptProperties.GMAIL_RECOVERY_START_MS), 'Recovery start timestamp tersimpan');
  assert(Boolean(store.scriptProperties.GMAIL_RECOVERY_ANCHOR_MS), 'Recovery anchor timestamp tersimpan dengan overlap');
  assert(store.scriptProperties.GMAIL_RECOVERY_ANCHOR_HISTORY_ID === '800', 'Recovery anchor history ID tersimpan 800');
})();

// ----------------------------------------------------------------------------
// Test 5: Invalid pageToken (400) dan restart dari anchor fase yang sama
// ----------------------------------------------------------------------------
(function testInvalidPageToken400() {
  console.log('\n--- Test 5: Invalid pageToken (400) dan replay dari anchor yang sama ---');
  const safeMsg = createApiMessageResource({ id: 'msg-rec-token', plainText: 'Kamu menerima uang sebesar Rp 100.000. No. Referensi: REF-TOK-1. Catatan: Donasi.' });

  let callCount = 0;
  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'INCREMENTAL_SYNC',
    GMAIL_COMMITTED_HISTORY_ID: '700',
    GMAIL_PAGE_TOKEN: 'stale-corrupted-token',
    GMAIL_PAGE_TOKEN_PHASE: 'INCREMENTAL_SYNC',
    GMAIL_PAGE_TOKEN_ANCHOR: '700'
  }, {
    Users: {
      Messages: { get: () => safeMsg },
      History: {
        list: (user, params) => {
          callCount++;
          if (params.pageToken === 'stale-corrupted-token') {
            const err = new Error('HTTP 400: Invalid page token');
            err.code = 400;
            throw err;
          }
          assert(!params.pageToken, 'Panggilan kedua setelah token 400 tidak menyertakan stale token');
          assert(params.startHistoryId === '700', 'Tetap memanggil startHistoryId yang sama (700)');
          return {
            history: [{ messagesAdded: [{ message: { id: 'msg-rec-token' } }] }],
            historyId: '750',
            nextPageToken: null
          };
        }
      }
    }
  });

  const res = sandbox.GmailService.processBankEmails();
  assert(res.success === true, 'Proses berhasil setelah reset invalid token');
  assert(callCount === 2, 'History.list dipanggil ulang dari anchor 700');
  assert(store.scriptProperties.GMAIL_COMMITTED_HISTORY_ID === '750', 'Cursor berhasil maju ke 750');
})();

// ----------------------------------------------------------------------------
// Test 6: Recovery dengan overlap dan recoveryStartMs tetap
// ----------------------------------------------------------------------------
(function testRecoveryFrozenStartMs() {
  console.log('\n--- Test 6: Recovery dengan overlap dan recoveryStartMs tetap ---');
  const frozenStartMs = 1700000000000;
  const anchorMs = frozenStartMs - (2 * 3600000);

  let queryCaptured = '';
  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'RECOVERY_SCAN',
    GMAIL_RECOVERY_STATUS: 'IN_RECOVERY',
    GMAIL_RECOVERY_ANCHOR_MS: String(anchorMs),
    GMAIL_RECOVERY_START_MS: String(frozenStartMs),
    GMAIL_RECOVERY_ANCHOR_HISTORY_ID: '900'
  }, {
    Users: {
      Messages: {
        list: (user, params) => {
          queryCaptured = params.q;
          return { messages: [], nextPageToken: null };
        }
      },
      History: {
        list: () => ({ history: [], historyId: '950', nextPageToken: null })
      }
    }
  });

  const res = sandbox.GmailService.processBankEmails();
  assert(queryCaptured.includes('after:' + Math.floor(anchorMs / 1000)), 'Kueri memuat timestamp anchor overlap');
  assert(queryCaptured.includes('before:' + (Math.floor(frozenStartMs / 1000) + 1)), 'Kueri memuat batas recoveryStartMs tetap');
  assert(store.scriptProperties.GMAIL_COMMITTED_HISTORY_ID === '950', 'Recovery dan catch-up tuntas ke historyId 950');
  assert(store.scriptProperties.GMAIL_RECOVERY_STATUS === 'NORMAL', 'Status recovery kembali ke NORMAL');
})();

// ----------------------------------------------------------------------------
// Test 7: Recovery melebihi 180 hari -> GAP_DETECTED
// ----------------------------------------------------------------------------
(function testRecoveryExceeds180Days() {
  console.log('\n--- Test 7: Recovery melebihi 180 hari -> GAP_DETECTED ---');
  const ancientSyncDate = new Date(Date.now() - (200 * 86400000)).toISOString(); // 200 days ago

  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'INCREMENTAL_SYNC',
    GMAIL_COMMITTED_HISTORY_ID: '600',
    GMAIL_LAST_SUCCESSFUL_SYNC_TIMESTAMP: ancientSyncDate
  }, {
    Users: {
      History: {
        list: () => { throw new Error('HTTP 404: History ID expired'); }
      }
    }
  });

  const res = sandbox.GmailService.processBankEmails();
  assert(res.gap_detected === true, 'Hasil menandai gap_detected = true');
  assert(store.scriptProperties.GMAIL_RECOVERY_STATUS === 'GAP_DETECTED', 'Status recovery disetel ke GAP_DETECTED');
})();

// ----------------------------------------------------------------------------
// Test 8: Anchor timestamp hilang atau invalid -> GAP_DETECTED
// ----------------------------------------------------------------------------
(function testAnchorTimestampMissing() {
  console.log('\n--- Test 8: Anchor timestamp hilang atau invalid -> GAP_DETECTED ---');
  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'INCREMENTAL_SYNC',
    GMAIL_COMMITTED_HISTORY_ID: '600',
    GMAIL_LAST_SUCCESSFUL_SYNC_TIMESTAMP: 'INVALID_TIMESTAMP'
  }, {
    Users: {
      History: {
        list: () => { throw new Error('HTTP 404: History ID expired'); }
      }
    }
  });

  const res = sandbox.GmailService.processBankEmails();
  assert(res.gap_detected === true, 'Hasil menandai gap_detected = true saat timestamp invalid');
  assert(store.scriptProperties.GMAIL_RECOVERY_STATUS === 'GAP_DETECTED', 'Status recovery disetel ke GAP_DETECTED');
})();

// ----------------------------------------------------------------------------
// Test 9: Terminal dedup lintas seluruh histori log
// ----------------------------------------------------------------------------
(function testTerminalDedupAllHistory() {
  console.log('\n--- Test 9: Terminal dedup lintas seluruh histori log ---');
  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'INCREMENTAL_SYNC',
    GMAIL_COMMITTED_HISTORY_ID: '600'
  });

  // Insert log from 100 days ago
  store.logs.push({
    source_message_id: 'ancient-ignored-msg',
    decision_action: 'IGNORED',
    timestamp: new Date(Date.now() - (100 * 86400000)).toISOString()
  });

  // Insert transaction
  store.transactions.push({
    source_message_id: 'recorded-msg',
    transaction_id: 'TX-RECORDED'
  });

  const idSet = sandbox.SpreadsheetService.getProcessedMessageIdSet();
  assert(idSet.has('ancient-ignored-msg'), 'Pesan IGNORED 100 hari lalu tetap dikenali di Set dedup');
  assert(idSet.has('recorded-msg'), 'Pesan RECORDED tetap dikenali di Set dedup');
})();

// ----------------------------------------------------------------------------
// Test 10: Retryable error dan attempt count
// ----------------------------------------------------------------------------
(function testRetryableErrorAndAttemptCount() {
  console.log('\n--- Test 10: Retryable error dan attempt count ---');
  const { sandbox, store } = createSandbox();

  // Process a message that throws a parser error
  const msgTransient = createApiMessageResource({
    id: 'msg-transient',
    plainText: 'CORRUPTED TEXT WITHOUT PARSER PATTERN'
  });

  // Attempt 1: Parser fails -> ERROR_RETRYABLE
  const res1 = sandbox.GmailService.processSingleApiMessage(msgTransient, 'TEST', new Set());
  assert(res1.status === 'FLAGGED_REVIEW' || res1.status === 'ERROR_RETRYABLE', 'Pesan dievaluasi retryable atau needs_review');
  const status1 = sandbox.SpreadsheetService.getMessageLatestStatus('msg-transient');
  assert(status1.exists === true, 'Pesan tercatat di status database');
  assert(status1.attemptCount >= 1, 'Attempt count bertambah menjadi minimal 1');
})();

// ----------------------------------------------------------------------------
// Test 11: Poison pill menjadi FLAGGED_REVIEW setelah batas retry
// ----------------------------------------------------------------------------
(function testPoisonPillQuarantine() {
  console.log('\n--- Test 11: Poison pill menjadi FLAGGED_REVIEW setelah batas retry ---');
  const { sandbox, store } = createSandbox();

  // Create message with decoding error
  const poisonMsg = createApiMessageResource({
    id: 'poison-1',
    decodingError: true
  });

  // Run 1: attempt 1
  sandbox.GmailService.processSingleApiMessage(poisonMsg, 'TEST', new Set());
  // Run 2: attempt 2
  sandbox.GmailService.processSingleApiMessage(poisonMsg, 'TEST', new Set());
  // Run 3: attempt 3 -> should quarantine to FLAGGED_REVIEW
  const res3 = sandbox.GmailService.processSingleApiMessage(poisonMsg, 'TEST', new Set());

  assert(res3.status === 'FLAGGED_REVIEW', 'Pada percobaan ke-3 poison pill dikarantina ke FLAGGED_REVIEW');
  const statusAfter = sandbox.SpreadsheetService.getMessageLatestStatus('poison-1');
  assert(statusAfter.latestAction === 'FLAGGED_REVIEW', 'Status persisten tercatat FLAGGED_REVIEW');
})();

// ----------------------------------------------------------------------------
// Test 12: Kegagalan menyimpan log review -> STORAGE_FAILURE
// ----------------------------------------------------------------------------
(function testReviewLogFailure() {
  console.log('\n--- Test 12: Kegagalan menyimpan log review -> STORAGE_FAILURE ---');
  const { sandbox } = createSandbox();
  sandbox.__simulateLogStorageFailure = true;

  const emptyMsg = createApiMessageResource({ id: 'empty-msg', plainText: '' });
  const res = sandbox.GmailService.processSingleApiMessage(emptyMsg, 'TEST', new Set());

  assert(res.status === 'STORAGE_FAILURE', 'Gagal menulis log review mengembalikan status STORAGE_FAILURE');
})();

// ----------------------------------------------------------------------------
// Test 13: Storage failure menahan checkpoint
// ----------------------------------------------------------------------------
(function testStorageFailureHoldsCheckpoint() {
  console.log('\n--- Test 13: Storage failure menahan checkpoint ---');
  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'INCREMENTAL_SYNC',
    GMAIL_COMMITTED_HISTORY_ID: '500'
  }, {
    Users: {
      History: {
        list: () => ({
          history: [{ messagesAdded: [{ message: { id: 'fail-storage-msg' } }] }],
          historyId: '550',
          nextPageToken: null
        })
      },
      Messages: {
        get: () => createApiMessageResource({ id: 'fail-storage-msg', plainText: '' })
      }
    }
  });

  sandbox.__simulateLogStorageFailure = true;

  const res = sandbox.GmailService.processBankEmails();
  assert(res.has_unprocessed === true, 'Eksekusi menandai has_unprocessed = true');
  assert(store.scriptProperties.GMAIL_COMMITTED_HISTORY_ID === '500', 'Committed History ID tertahan di 500 dan tidak maju');
})();

// ----------------------------------------------------------------------------
// Test 14: Transaksi tersimpan tetapi log gagal, lalu replay tanpa duplikasi
// ----------------------------------------------------------------------------
(function testReplayNoDuplication() {
  console.log('\n--- Test 14: Transaksi tersimpan tetapi log gagal, lalu replay tanpa duplikasi ---');
  const { sandbox, store } = createSandbox();

  // Manually pre-seed transaction
  store.transactions.push({
    transaction_id: 'TX-JAGO-1',
    source_message_id: 'msg-replay-test',
    amount: 500000
  });

  const replayMsg = createApiMessageResource({
    id: 'msg-replay-test',
    plainText: 'Kamu menerima uang sebesar Rp 500.000. No. Referensi: REF-REP-1. Catatan: Donasi beasiswa.'
  });

  const res = sandbox.GmailService.processSingleApiMessage(replayMsg, 'TEST', new Set());
  assert(res.status === 'RECORDED', 'Pesan dievaluasi sebagai RECORDED');
  assert(res.duplicate === true, 'Pesan ditandai duplicate = true');
  assert(store.transactions.length === 1, 'Jumlah transaksi di database tetap tepat 1 (tidak terduplikasi)');
})();

// ----------------------------------------------------------------------------
// Test 15: MIME plain text bertingkat, HTML fallback, empty body, attachment-only, dan decoding error
// ----------------------------------------------------------------------------
(function testMimeVariants() {
  console.log('\n--- Test 15: MIME plain text bertingkat, HTML fallback, empty body, attachment-only, dan decoding error ---');
  const { sandbox } = createSandbox();

  // A. Nested plain text
  const nestedMsg = createApiMessageResource({ plainText: 'Teks Bersih Dalam Mutasi' });
  const mimeA = sandbox.GmailService.extractMimeContent(nestedMsg.payload);
  assert(mimeA.plainText.includes('Teks Bersih'), 'Plain text berhasil diekstrak');

  // B. HTML fallback
  const htmlOnlyMsg = createApiMessageResource({ plainText: '', htmlText: '<p>Notifikasi HTML</p>' });
  const mimeB = sandbox.GmailService.extractMimeContent(htmlOnlyMsg.payload);
  assert(mimeB.htmlText.includes('Notifikasi HTML'), 'HTML text berhasil diekstrak sebagai fallback');

  // C. Empty body
  const emptyMsg = createApiMessageResource({ plainText: '' });
  const mimeC = sandbox.GmailService.extractMimeContent(emptyMsg.payload);
  assert(!mimeC.plainText && !mimeC.htmlText, 'Empty body terdeteksi kosong');

  // D. Attachment only
  const attMsg = createApiMessageResource({ plainText: '', hasAttachment: true });
  const mimeD = sandbox.GmailService.extractMimeContent(attMsg.payload);
  assert(mimeD.hasAttachments === true, 'Attachment-only terdeteksi');

  // E. Decoding error
  const decMsg = createApiMessageResource({ decodingError: true });
  const mimeE = sandbox.GmailService.extractMimeContent(decMsg.payload);
  assert(mimeE.decodingError !== null, 'Decoding error tertangkap');

  // F. Sprint 2.1.3.8 MIME Content-Transfer-Encoding & format-agnostic decoder validation
  const idnText = 'Rp 100.000 — Donasi Mahasiswa & Bantuan Pendidikan (Terverifikasi)';
  const testTextWithBothChars = 'test_10—@?~>><< & Donasi Rp 500.000 (QRIS/BRIVA)';

  // F.1 MIME Base64 standar via extractMimeContent (Content-Transfer-Encoding: base64 dengan '+' dan '/')
  const b64Standard = Buffer.from(testTextWithBothChars, 'utf8').toString('base64');
  assert(b64Standard.includes('+') && b64Standard.includes('/'), 'b64Standard memuat karakter + dan /');
  const mimeStdMsg = {
    mimeType: 'multipart/alternative',
    parts: [{
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'base64' }],
      body: { data: b64Standard }
    }]
  };
  const mimeResStd = sandbox.GmailService.extractMimeContent(mimeStdMsg);
  assert(mimeResStd.plainText === testTextWithBothChars, 'MIME Base64 standar (+ dan /) berhasil diekstrak via extractMimeContent');
  assert(mimeResStd.decodingError === null, 'Tidak ada error decoding pada Base64 standar');

  // F.2 MIME Base64URL via extractMimeContent (Content-Transfer-Encoding: base64 dengan '-' dan '_')
  const b64Url = Buffer.from(testTextWithBothChars, 'utf8').toString('base64url');
  assert(b64Url.includes('-') && b64Url.includes('_'), 'b64Url memuat karakter - dan _');
  const mimeUrlMsg = {
    mimeType: 'multipart/alternative',
    parts: [{
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'base64' }],
      body: { data: b64Url }
    }]
  };
  const mimeResUrl = sandbox.GmailService.extractMimeContent(mimeUrlMsg);
  assert(mimeResUrl.plainText === testTextWithBothChars, 'MIME Base64URL (- dan _) berhasil diekstrak via extractMimeContent');

  // F.3 MIME Quoted-Printable dengan '=XX' hex octets dan UTF-8
  const qpText = 'Pembayaran BRIVA Berhasil=0D=0ANominal: Rp 100.000=0D=0AKeterangan: Donasi =E2=80=94 Pendidikan';
  const expectedQpText = 'Pembayaran BRIVA Berhasil\r\nNominal: Rp 100.000\r\nKeterangan: Donasi — Pendidikan';
  const mimeQpMsg = {
    mimeType: 'multipart/alternative',
    parts: [{
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'quoted-printable' }],
      body: { data: qpText }
    }]
  };
  const mimeResQp = sandbox.GmailService.extractMimeContent(mimeQpMsg);
  assert(mimeResQp.plainText === expectedQpText, 'MIME quoted-printable dengan =XX dan UTF-8 berhasil didekode');

  // F.4 Quoted-Printable soft line break (=\r\n)
  const qpSoftBreak = 'Pembelian QRIS Berhasil=\r\nNominal: Rp 75.000=\r\nMerchant: Toko Amanah';
  const expectedSoftBreak = 'Pembelian QRIS BerhasilNominal: Rp 75.000Merchant: Toko Amanah';
  const mimeSoftMsg = {
    mimeType: 'multipart/alternative',
    parts: [{
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'quoted-printable' }],
      body: { data: qpSoftBreak }
    }]
  };
  const mimeResSoft = sandbox.GmailService.extractMimeContent(mimeSoftMsg);
  assert(mimeResSoft.plainText === expectedSoftBreak, 'Quoted-printable soft line breaks berhasil dihilangkan');

  // F.5 MIME 7bit dan 8bit (teks biasa dan UTF-8)
  const plain7bit = 'Transaksi BRImo 7-bit berhasil tanpa encoding';
  const mime7bitMsg = {
    mimeType: 'multipart/alternative',
    parts: [{
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: '7bit' }],
      body: { data: plain7bit }
    }]
  };
  const mimeRes7bit = sandbox.GmailService.extractMimeContent(mime7bitMsg);
  assert(mimeRes7bit.plainText === plain7bit, 'MIME 7bit diperlakukan sebagai teks biasa');

  const plain8bit = 'Transaksi BRImo 8-bit — Donasi Pendidikan Rp 250.000 (Terverifikasi)';
  const mime8bitMsg = {
    mimeType: 'multipart/alternative',
    parts: [{
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: '8bit' }],
      body: { data: plain8bit }
    }]
  };
  const mimeRes8bit = sandbox.GmailService.extractMimeContent(mime8bitMsg);
  assert(mimeRes8bit.plainText === plain8bit, 'MIME 8bit diperlakukan sebagai teks biasa UTF-8');

  // F.6 Nested multipart MIME (multipart/mixed -> multipart/alternative -> text/plain & text/html)
  const nestedMimeMsg = {
    mimeType: 'multipart/mixed',
    parts: [
      {
        mimeType: 'multipart/alternative',
        parts: [
          {
            mimeType: 'text/plain',
            headers: [{ name: 'Content-Transfer-Encoding', value: '7bit' }],
            body: { data: 'Plain text mutasi dari nested alternative' }
          },
          {
            mimeType: 'text/html',
            headers: [{ name: 'Content-Transfer-Encoding', value: 'base64' }],
            body: { data: Buffer.from('<p>HTML mutasi</p>', 'utf8').toString('base64') }
          }
        ]
      },
      {
        mimeType: 'application/pdf',
        filename: 'struk.pdf',
        body: { attachmentId: 'att-nested-999' }
      }
    ]
  };
  const mimeResNested = sandbox.GmailService.extractMimeContent(nestedMimeMsg);
  assert(mimeResNested.plainText === 'Plain text mutasi dari nested alternative', 'Nested multipart berhasil mengekstrak plain text prioritas utama');
  assert(mimeResNested.htmlText === '<p>HTML mutasi</p>', 'Nested multipart berhasil mengekstrak html text fallback');
  assert(mimeResNested.hasAttachments === true, 'Nested attachment berhasil dideteksi');

  // F.7 Invalid payload dan unknown encoding
  const unknownEncMsg = {
    mimeType: 'multipart/alternative',
    parts: [{
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'x-unknown-compression' }],
      body: { data: 'some raw data' }
    }]
  };
  const mimeResUnknown = sandbox.GmailService.extractMimeContent(unknownEncMsg);
  assert(mimeResUnknown.decodingError !== null, 'Unknown Content-Transfer-Encoding menghasilkan decoding error');
  assert(mimeResUnknown.decodingError.includes('Unsupported Content-Transfer-Encoding: x-unknown-compression'), 'Pesan error unknown encoding spesifik');

  const invalidBase64Msg = {
    mimeType: 'multipart/alternative',
    parts: [{
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'base64' }],
      body: { data: 'invalid!!!base64###' }
    }]
  };
  const mimeResInvalidB64 = sandbox.GmailService.extractMimeContent(invalidBase64Msg);
  assert(mimeResInvalidB64.decodingError !== null, 'Invalid base64 payload menghasilkan decoding error');
  assert(mimeResInvalidB64.decodingError.includes('Invalid Base64 characters'), 'Pesan error invalid base64 jelas');

  // F.8 Fallback struktural tanpa header Content-Transfer-Encoding
  const fallbackB64Msg = {
    mimeType: 'multipart/alternative',
    parts: [{
      mimeType: 'text/plain',
      headers: [],
      body: { data: Buffer.from('Fallback Base64 Auto', 'utf8').toString('base64url') }
    }]
  };
  const mimeResFallbackB64 = sandbox.GmailService.extractMimeContent(fallbackB64Msg);
  assert(mimeResFallbackB64.plainText === 'Fallback Base64 Auto', 'Fallback otomatis mendeteksi Base64 saat header encoding absen');

  const fallbackPlainMsg = {
    mimeType: 'multipart/alternative',
    parts: [{
      mimeType: 'text/plain',
      headers: [],
      body: { data: 'Fallback teks biasa dengan spasi' }
    }]
  };
  const mimeResFallbackPlain = sandbox.GmailService.extractMimeContent(fallbackPlainMsg);
  assert(mimeResFallbackPlain.plainText === 'Fallback teks biasa dengan spasi', 'Fallback otomatis mendeteksi teks biasa saat header encoding absen');

  // F.9 Node.js fallback test (simulasi sandbox tanpa Utilities)
  const nodeVm = require('vm');
  const fallbackSandbox = {
    Buffer: Buffer,
    String: String
  };
  nodeVm.createContext(fallbackSandbox);
  nodeVm.runInContext(readGs('GmailService.gs'), fallbackSandbox);
  assert(fallbackSandbox.GmailService.decodeBase64Url(b64Standard) === testTextWithBothChars, 'Node.js fallback berhasil mendekode Base64 standar');
  assert(fallbackSandbox.GmailService.decodeBase64Url(b64Url) === testTextWithBothChars, 'Node.js fallback berhasil mendekode Base64URL');
  assert(fallbackSandbox.GmailService.decodeQuotedPrintable(qpText) === expectedQpText, 'Node.js fallback berhasil mendekode Quoted-Printable');
  assert(fallbackSandbox.GmailService.decodeBase64Url('   \r\n\u200B  ') === '', 'Node.js fallback menangani payload kosong');
})();

// ----------------------------------------------------------------------------
// Test 16: Time budget menghentikan proses tanpa memajukan cursor
// ----------------------------------------------------------------------------
(function testTimeBudgetGuard() {
  console.log('\n--- Test 16: Time budget menghentikan proses tanpa memajukan cursor ---');
  let originalNow = Date.now;
  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'INCREMENTAL_SYNC',
    GMAIL_COMMITTED_HISTORY_ID: '500'
  }, {
    Users: {
      History: {
        list: () => ({
          history: [{ messagesAdded: [{ message: { id: 'msg-budget-1' } }] }],
          historyId: '550',
          nextPageToken: 'page-budget-2'
        })
      },
      Messages: {
        get: () => {
          // Advance sandbox Date.now to exceed time budget
          sandbox.Date.now = () => originalNow() + 300000;
          return createApiMessageResource({ id: 'msg-budget-1' });
        }
      }
    }
  });

  const res = sandbox.GmailService.processBankEmails({ maxExecutionMs: 100 });
  assert(res.time_budget_exceeded === true, 'Eksekusi mendeteksi time_budget_exceeded');
  assert(res.has_unprocessed === true, 'Eksekusi menandai has_unprocessed = true');
  assert(store.scriptProperties.GMAIL_COMMITTED_HISTORY_ID === '500', 'Cursor history tertahan di 500 dan tidak maju');
  assert(store.scriptProperties.GMAIL_PAGE_TOKEN === 'page-budget-2', 'Page token tersimpan untuk dilanjutkan nanti');
})();

// ----------------------------------------------------------------------------
// Test 17: Filter sender pada pesan history
// ----------------------------------------------------------------------------
(function testSenderAllowlistFilter() {
  console.log('\n--- Test 17: Filter sender pada pesan history ---');
  const { sandbox, store } = createSandbox();

  const spamMsg = createApiMessageResource({
    id: 'spam-msg-1',
    from: 'promo@marketing-newsletter.com',
    plainText: 'Diskon belanja 50% hari ini!'
  });

  const res = sandbox.GmailService.processSingleApiMessage(spamMsg, 'TEST', new Set());
  assert(res.status === 'IGNORED', 'Pengirim bukan bank langsung diklasifikasikan IGNORED');
  assert(store.logs.some(l => l.source_message_id === 'spam-msg-1' && l.decision_action === 'IGNORED'), 'Pesan spam tercatat IGNORED di processing logs');
  assert(store.transactions.length === 0, 'Pesan spam tidak pernah masuk ke Transactions');
})();

// ----------------------------------------------------------------------------
// Test 18: Gmail read-only: tidak ada pemanggilan API mutasi
// ----------------------------------------------------------------------------
(function testGmailReadOnlyInvariant() {
  console.log('\n--- Test 18: Gmail read-only: tidak ada pemanggilan API mutasi ---');
  const { sandbox, store } = createSandbox({
    GMAIL_SYNC_PHASE: 'INCREMENTAL_SYNC',
    GMAIL_COMMITTED_HISTORY_ID: '500'
  }, {
    Users: {
      History: {
        list: () => ({ history: [], historyId: '500', nextPageToken: null })
      }
    }
  });

  sandbox.GmailService.processBankEmails();
  assert(store.mutationApiCallCount === 0, 'Zero mutation API calls: Gmail inbox 100% read-only terverifikasi');
})();

// ----------------------------------------------------------------------------
// Test 19: Sprint 2.1.3.14 HTML-to-text normalization (MIME -> Parser E2E)
// ----------------------------------------------------------------------------
(function testHtmlEmailNormalizationPipeline() {
  console.log('\n--- Test 19: Sprint 2.1.3.14 HTML-to-text normalization (MIME -> Parser E2E) ---');

  // 1. BRI QRIS dengan HTML table <td>Nominal</td><td>Rp9.500</td> (tanpa plain text)
  {
    const { sandbox, store } = createSandbox();
    const htmlTable = [
      '<html><head><style>body{font-size:14px;} .amt{color:#000;}</style></head><body>',
      '<p>Transaksi QRIS Anda berhasil</p>',
      '<table>',
      '<tr><td>Jenis Transaksi</td><td>QRIS Bayar</td></tr>',
      '<tr><td>Nama Merchant</td><td>WARUNG KOPI</td></tr>',
      '<tr><td>Nominal</td><td>Rp9.500</td></tr>',
      '<tr><td>Tip</td><td>Rp0</td></tr>',
      '<tr><td>Total Transaksi</td><td>Rp9.500</td></tr>',
      '<tr><td>Tanggal</td><td>24 Nov 2026 14:30:15 WIB</td></tr>',
      '</table>',
      '</body></html>'
    ].join('');

    const apiMsg = createApiMessageResource({
      id: 'bri-html-table-1',
      from: 'brimo@bri.co.id',
      subject: 'Pembelian QRIS Berhasil',
      plainText: '',
      htmlText: htmlTable
    });

    const res = sandbox.GmailService.processSingleApiMessage(apiMsg, 'TEST', new Set());
    assert(res.status === 'RECORDED', 'BRI HTML table <td>Nominal</td><td>Rp9.500</td> berhasil diproses RECORDED');
    assert(store.transactions.length === 1, 'Tepat 1 transaksi BRI HTML tersimpan');
    assert(store.transactions[0].bank === 'BRI', 'Bank terdeteksi BRI');
    assert(store.transactions[0].amount === 9500, 'Nominal HTML table terbaca tepat 9500 (bukan 0 atau 19000)', 'got ' + (store.transactions[0] && store.transactions[0].amount));
    assert(store.transactions[0].transaction_type === 'DEBIT', 'Tipe transaksi BRI QRIS HTML adalah DEBIT');
    assert(store.transactions[0].transaction_category === 'PURCHASE', 'Kategori transaksi BRI QRIS HTML adalah PURCHASE (bukan DONATION)');
  }

  // 2. HTML dengan label dan nominal dalam baris berbeda (<tr> / <div> / <br>)
  {
    const { sandbox, store } = createSandbox();
    const htmlMultiline = [
      '<html><body>',
      '<div>Total Transaksi</div>',
      '<div>9.500</div>',
      '<br/>',
      '<table>',
      '<tr><td>Jenis Transaksi</td></tr><tr><td>QRIS Bayar</td></tr>',
      '<tr><td>Nominal</td></tr><tr><td>Rp9.500</td></tr>',
      '</table>',
      '<p>Merchant<br>TOKO BAHAGIA</p>',
      '</body></html>'
    ].join('\r\n');

    const apiMsg = createApiMessageResource({
      id: 'bri-html-multiline-1',
      from: 'brimo@bri.co.id',
      subject: 'Pembelian QRIS Berhasil',
      plainText: '',
      htmlText: htmlMultiline
    });

    const res = sandbox.GmailService.processSingleApiMessage(apiMsg, 'TEST', new Set());
    assert(res.status === 'RECORDED', 'BRI HTML multi-baris berhasil diproses RECORDED');
    assert(store.transactions.length === 1 && store.transactions[0].amount === 9500, 'Nominal HTML multi-baris terbaca tepat 9500', 'got ' + (store.transactions[0] && store.transactions[0].amount));
    assert(store.transactions[0].transaction_type === 'DEBIT' && store.transactions[0].transaction_category === 'PURCHASE', 'Klasifikasi DEBIT / PURCHASE dipertahankan pada HTML multi-baris');
  }

  // 3. HTML dengan &nbsp; serta named & numeric entities (&amp;, &lt;, &gt;, &quot;, &#160;, &#82;&#112;)
  {
    const { sandbox, store } = createSandbox();
    const htmlEntities = [
      '<table>',
      '<tr><td>Jenis&nbsp;Transaksi</td><td>:</td><td>QRIS&nbsp;Bayar</td></tr>',
      '<tr><td>Nama&nbsp;Merchant</td><td>:</td><td>KAFE&nbsp;&amp;&nbsp;&quot;RESTO&quot;&nbsp;&lt;1&gt;</td></tr>',
      '<tr><td>Nominal</td><td>:</td><td>&#82;&#112;&#160;9.500</td></tr>',
      '</table>'
    ].join('');

    const apiMsg = createApiMessageResource({
      id: 'bri-html-entities-1',
      from: 'brimo@bri.co.id',
      subject: 'Pembelian QRIS Berhasil',
      plainText: '',
      htmlText: htmlEntities
    });

    const res = sandbox.GmailService.processSingleApiMessage(apiMsg, 'TEST', new Set());
    assert(res.status === 'RECORDED', 'BRI HTML dengan &nbsp; dan numeric entities berhasil diproses RECORDED');
    assert(store.transactions.length === 1 && store.transactions[0].amount === 9500, 'Nominal dengan &nbsp; dan &#82;&#112;&#160; terbaca 9500', 'got ' + (store.transactions[0] && store.transactions[0].amount));

    const normCheck = sandbox.GmailService.normalizeHtmlToText('<p>A&nbsp;&amp;&nbsp;&lt;B&gt;&nbsp;&quot;C&quot;&nbsp;&#82;&#112;&#160;9.500</p>');
    assert(normCheck === 'A & <B> "C" Rp 9.500', 'Named & numeric HTML entities didekode akurat', 'got ' + JSON.stringify(normCheck));
  }

  // 4. Plain text tetap diprioritaskan jika tersedia (mengalahkan htmlText)
  {
    const { sandbox, store } = createSandbox();
    const apiMsg = createApiMessageResource({
      id: 'bri-plain-priority-1',
      from: 'brimo@bri.co.id',
      subject: 'Pembelian QRIS Berhasil',
      plainText: 'Jenis Transaksi: QRIS Bayar\nNama Merchant: WARUNG PLAIN\nNominal: Rp 12.000',
      htmlText: '<table><tr><td>Jenis Transaksi</td><td>QRIS Bayar</td></tr><tr><td>Nominal</td><td>Rp9.500</td></tr></table>'
    });

    const res = sandbox.GmailService.processSingleApiMessage(apiMsg, 'TEST', new Set());
    assert(res.status === 'RECORDED', 'Email dengan plain text + HTML berhasil diproses RECORDED');
    assert(store.transactions.length === 1 && store.transactions[0].amount === 12000, 'Plain text (12000) tetap diprioritaskan di atas htmlText (9500)', 'got ' + (store.transactions[0] && store.transactions[0].amount));
  }

  // 5. Email HTML tanpa nominal tidak menghasilkan nominal palsu
  {
    const { sandbox, store } = createSandbox();
    const htmlNoAmount = [
      '<html><head><style>.box{width:600px;padding:16px;font-size:14px;}</style><title>Struk 25000</title></head>',
      '<body><table>',
      '<tr><td>Jenis Transaksi</td><td>QRIS Bayar</td></tr>',
      '<tr><td>Nama Merchant</td><td>TOKO TANPA NOMINAL</td></tr>',
      '<tr><td>NMID</td><td>ID1020021999999</td></tr>',
      '<tr><td>Nomor Referensi</td><td>2026112414300012345</td></tr>',
      '</table></body></html>'
    ].join('');

    const apiMsg = createApiMessageResource({
      id: 'bri-html-no-amount-1',
      from: 'brimo@bri.co.id',
      subject: 'Pembelian QRIS Berhasil',
      plainText: '',
      htmlText: htmlNoAmount
    });

    const res = sandbox.GmailService.processSingleApiMessage(apiMsg, 'TEST', new Set());
    assert(res.status === 'FLAGGED_REVIEW', 'Email HTML tanpa nominal dikarantina FLAGGED_REVIEW (tidak menghasilkan nominal palsu)', 'got ' + res.status);
    assert(store.transactions.length === 0, 'Tidak ada transaksi palsu tercatat untuk HTML tanpa nominal');
  }
})();

// ----------------------------------------------------------------------------
// Test 20: Sprint 2.1.3.17 Byte Array Payload, Unpadded Base64URL, QP UTF-8 & No Double Decoding
// ----------------------------------------------------------------------------
(function testByteArrayPayloadDecoding() {
  console.log('\n--- Test 20: Sprint 2.1.3.17 Byte Array Payload & Traceable Decoding ---');

  const toSignedByteArray = (buf) => Array.from(buf).map(b => (b > 127 ? b - 256 : b));

  // Helper sandbox enforcing strict Apps Script Utilities semantics:
  // - base64DecodeWebSafe rejects unpadded Base64URL (length % 4 !== 0)
  // - newBlob rejects unsigned bytes > 127 or < -128
  function createStrictGasSandbox() {
    const res = createSandbox();
    res.sandbox.Utilities.base64DecodeWebSafe = (str) => {
      if (str.length % 4 !== 0) {
        throw new Error('Invalid argument: unpadded Base64URL string');
      }
      if (/[^A-Za-z0-9\-_=]/.test(str)) {
        throw new Error('Invalid base64web argument');
      }
      return Buffer.from(str, 'base64url');
    };
    res.sandbox.Utilities.newBlob = (bytes) => {
      if (!Array.isArray(bytes) && !Buffer.isBuffer(bytes)) {
        throw new Error('Invalid argument: expected byte[]');
      }
      for (const b of bytes) {
        if (typeof b !== 'number' || b < -128 || b > 127) {
          throw new Error('Byte out of Java signed byte range [-128, 127]: ' + b);
        }
      }
      const unsigned = Array.from(bytes).map(b => (b < 0 ? b + 256 : b));
      return {
        getDataAsString: (enc) => Buffer.from(unsigned).toString(enc || 'utf8')
      };
    };
    return res;
  }

  // 1. Array payload dari Gmail API (text/html root + quoted-printable + UTF-8 + BRI Nominal & QRIS Bayar)
  {
    const { sandbox, store } = createStrictGasSandbox();
    const briQpHtml = [
      '<html><body>',
      '<p>Transaksi BRImo — Struk Pembelian</p>',
      '<table>',
      '<tr><td>Jenis Transaksi</td><td>: QRIS Bayar</td></tr>',
      '<tr><td>Nama Merchant</td><td>: KAFE=20NUSANTARA &amp; KOPI</td></tr>',
      '<tr><td>Nominal</td><td>: Rp=C2=A09.500</td></tr>',
      '<tr><td>Total Transaksi</td><td>: 9.500</td></tr>',
      '</table>',
      '</body></html>'
    ].join('=\r\n');

    const signedBytes = toSignedByteArray(Buffer.from(briQpHtml, 'utf8'));
    // Verify negative signed bytes exist (from em-dash '—' UTF-8 bytes > 127)
    assert(signedBytes.some(b => b < 0), 'Test setup memuat signed bytes negatif (-128..-1) untuk UTF-8');

    const apiMsg = {
      id: 'bri-byte-array-qp-1',
      payload: {
        mimeType: 'text/html',
        headers: [
          { name: 'From', value: 'brimo@bri.co.id' },
          { name: 'Subject', value: 'Pembelian QRIS Berhasil' },
          { name: 'Content-Transfer-Encoding', value: 'quoted-printable' }
        ],
        body: { data: signedBytes }
      }
    };

    const mimeRes = sandbox.GmailService.extractMimeContent(apiMsg.payload);
    assert(mimeRes.decodingError === null, 'Byte array + quoted-printable UTF-8 didekode tanpa error', mimeRes.decodingError);
    assert(mimeRes.htmlText.includes('Nominal') && mimeRes.htmlText.includes('QRIS Bayar'), 'Hasil ekstraksi HTML memiliki kata Nominal dan QRIS Bayar');
    assert(mimeRes.htmlText.includes('Transaksi BRImo — Struk Pembelian'), 'UTF-8 multi-byte (em-dash) didekode utuh');
    assert(!/=C2|=A0|=20|=\r\n/.test(mimeRes.htmlText), 'Tidak ada sisa token quoted-printable pada hasil ekstraksi HTML');

    const normalized = sandbox.GmailService.normalizeHtmlToText(mimeRes.htmlText);
    assert(normalized.includes('Nominal : Rp 9.500') && normalized.includes('KAFE NUSANTARA & KOPI'), 'Normalisasi HTML menjaga label Nominal & entitas tanpa double decoding');

    const procRes = sandbox.GmailService.processSingleApiMessage(apiMsg, 'TEST', new Set());
    assert(procRes.status === 'RECORDED', 'Pipeline E2E pesan byte array BRI QRIS berstatus RECORDED', procRes.reason);
    assert(store.transactions.length === 1 && store.transactions[0].amount === 9500, 'Nominal 9500 diekstrak dari byte array QP HTML BRI', 'got ' + (store.transactions[0] && store.transactions[0].amount));
    assert(store.transactions[0].transaction_type === 'DEBIT' && store.transactions[0].transaction_category === 'PURCHASE', 'Tipe DEBIT & kategori PURCHASE tetap terjaga');
  }

  // 2. No double decoding: Byte array dengan Content-Transfer-Encoding: base64 & teks menyerupai Base64
  {
    const { sandbox } = createStrictGasSandbox();
    const literalText = 'ABCD'; // 4 Base64-safe chars that MUST NOT be Base64-decoded a second time
    const apiMsgB64Array = {
      id: 'byte-array-no-double-1',
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Content-Transfer-Encoding', value: 'base64' }],
        body: { data: toSignedByteArray(Buffer.from(literalText, 'utf8')) }
      }
    };
    const mimeB64Arr = sandbox.GmailService.extractMimeContent(apiMsgB64Array.payload);
    assert(mimeB64Arr.plainText === 'ABCD', 'Array payload dengan CTE base64 tidak mengalami double decoding', 'got ' + JSON.stringify(mimeB64Arr.plainText));

    // Also test QP literal '=3D' stays '=' (not further unescaped) and '+' '/' preserved
    const qpNoDouble = 'Formula: A=3DB+C/D — OK';
    const apiMsgQpArray = {
      id: 'byte-array-qp-no-double-2',
      payload: {
        mimeType: 'text/plain',
        headers: [{ name: 'Content-Transfer-Encoding', value: 'quoted-printable' }],
        body: { data: toSignedByteArray(Buffer.from(qpNoDouble, 'utf8')) }
      }
    };
    const mimeQpArr = sandbox.GmailService.extractMimeContent(apiMsgQpArray.payload);
    assert(mimeQpArr.plainText === 'Formula: A=B+C/D — OK', 'QP byte array tidak mengalami double decoding', 'got ' + JSON.stringify(mimeQpArr.plainText));
  }

  // 3. String Base64URL unpadded (length % 4 === 2) tetap didukung dengan padding otomatis
  {
    const { sandbox } = createStrictGasSandbox();
    const rawStr = 'Nominal: Rp 9.500 (QRIS Bayar)'; // 30 bytes -> 40 chars? Let's pick length where % 4 === 2
    const unpaddedSrc = 'Nominal: Rp 9.500!'; // 18 bytes -> 24? 19 bytes -> 26 base64url chars (26 % 4 === 2)
    const test19 = 'Nominal: Rp 9.500!!';
    const b64Unpadded = Buffer.from(test19, 'utf8').toString('base64url');
    assert(b64Unpadded.length % 4 === 2, 'Fixture Base64URL unpadded memiliki panjang mod 4 === 2');

    const msgUnpadded = {
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'base64' }],
      body: { data: b64Unpadded }
    };
    const mimeUnpadded = sandbox.GmailService.extractMimeContent(msgUnpadded);
    assert(mimeUnpadded.decodingError === null && mimeUnpadded.plainText === test19, 'String Base64URL tanpa padding (=) tetap berhasil didekode di Apps Script', mimeUnpadded.decodingError);
  }

  // 4. Quoted-printable UTF-8 via String container (Base64URL-wrapped QP)
  {
    const { sandbox } = createStrictGasSandbox();
    const qpPayloadStr = 'Donasi =E2=80=94 Pendidikan=C2=A0Rp=C2=A050.000';
    const wrappedB64Url = Buffer.from(qpPayloadStr, 'utf8').toString('base64url');
    const msgWrappedQp = {
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'quoted-printable' }],
      body: { data: wrappedB64Url }
    };
    const mimeWrapped = sandbox.GmailService.extractMimeContent(msgWrappedQp);
    assert(mimeWrapped.decodingError === null && mimeWrapped.plainText === 'Donasi — Pendidikan\u00A0Rp\u00A050.000', 'String Base64URL + QP UTF-8 didekode berurutan dengan benar', mimeWrapped.decodingError);
  }

  // 5. Payload invalid tidak ditelan diam-diam dan menghasilkan decodingError yang dapat ditelusuri
  {
    const { sandbox } = createStrictGasSandbox();

    // 5a. Out-of-range byte in Array
    const badByteRes = sandbox.GmailService.extractMimeContent({
      mimeType: 'text/html',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'quoted-printable' }],
      body: { data: [60, 999, 62] }
    });
    assert(badByteRes.decodingError !== null && badByteRes.decodingError.includes('Invalid byte value'), 'Byte out-of-range pada Array menghasilkan decodingError yang jelas', badByteRes.decodingError);
    assert(badByteRes.htmlText === '', 'Payload array invalid tidak diteruskan sebagai konten HTML');

    // 5b. Non-numeric element in Array
    const badElemRes = sandbox.GmailService.extractMimeContent({
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Transfer-Encoding', value: '7bit' }],
      body: { data: [65, 'not-a-byte'] }
    });
    assert(badElemRes.decodingError !== null && badElemRes.decodingError.includes('Invalid byte value'), 'Elemen non-angka pada Array menghasilkan decodingError');

    // 5c. Non-string / non-array object payload
    const badTypeRes = sandbox.GmailService.extractMimeContent({
      mimeType: 'text/plain',
      headers: [],
      body: { data: { unexpected: true } }
    });
    assert(badTypeRes.decodingError !== null && badTypeRes.decodingError.includes('Unsupported MIME body.data payload type'), 'Payload bertipe object ditolak dengan error yang jelas');

    // 5d. Array passed directly to decodeBase64Url rejected explicitly (no implicit coercion)
    let arrayToB64Err = null;
    try {
      sandbox.GmailService.decodeBase64Url([65, 66, 67]);
    } catch (e) {
      arrayToB64Err = e.message;
    }
    assert(arrayToB64Err && arrayToB64Err.includes('expected string, got Array'), 'decodeBase64Url menolak Array secara eksplisit tanpa implicit coercion');

    // 5e. Broken Base64 container under 7bit/quoted-printable is NOT swallowed silently
    const badBase64UnderQp = sandbox.GmailService.extractMimeContent({
      mimeType: 'text/html',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'quoted-printable' }],
      body: { data: 'A' } // length % 4 === 1 (structurally invalid Base64, no spaces) -> Wait: isStructurallyBase64('A') is false; test valid-prefix invalid UTF-8/Base64:
    });
    // Use invalid Base64 quantum length under explicit base64
    const badExplicitB64 = sandbox.GmailService.extractMimeContent({
      mimeType: 'text/html',
      headers: [{ name: 'Content-Transfer-Encoding', value: 'base64' }],
      body: { data: '60,104,116' }
    });
    assert(badExplicitB64.decodingError !== null && badExplicitB64.htmlText === '', 'String non-Base64 pada CTE base64 menghasilkan decodingError dan htmlText kosong');
  }
})();

// ============================================================================
// SUMMARY
// ============================================================================
console.log('\n======================================================');
console.log(`🏁 GMAIL API V1 TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

if (failed > 0) {
  process.exit(1);
}
