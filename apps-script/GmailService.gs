/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * GmailService.gs - Advanced Gmail Service v1 Ingestion Engine (Sprint 2.1.3)
 *
 * READ-ONLY CONTRACT:
 *   This service strictly interacts with Gmail via read-only APIs:
 *   - Gmail.Users.getProfile('me')
 *   - Gmail.Users.Messages.list('me', ...)
 *   - Gmail.Users.Messages.get('me', ...)
 *   - Gmail.Users.History.list('me', ...)
 *   It NEVER marks messages as read, archives, deletes, labels, or sends emails.
 *   Deduplication and state rely entirely on the spreadsheet database
 *   (source_message_id in Transactions & Processing Logs) and Script Properties.
 * ============================================================================
 */

var GmailService = (function() {

  /**
   * Helper: Convert a raw JavaScript byte array (signed -128..127 from Apps Script
   * Advanced Service or unsigned 0..255) into a UTF-8 string without implicit coercion.
   */
  function decodeByteArrayToUtf8(byteArr) {
    if (!Array.isArray(byteArr)) {
      throw new Error('Invalid byte array payload: expected Array');
    }
    if (byteArr.length === 0) return '';

    var signedBytes = [];
    var unsignedBytes = [];
    for (var i = 0; i < byteArr.length; i++) {
      var val = byteArr[i];
      if (typeof val !== 'number' || isNaN(val) || !isFinite(val) || Math.floor(val) !== val || val < -128 || val > 255) {
        throw new Error('Invalid byte value in MIME body array at index ' + i);
      }
      signedBytes.push(val > 127 ? val - 256 : val);
      unsignedBytes.push(val < 0 ? val + 256 : val);
    }

    if (typeof Utilities !== 'undefined' && typeof Utilities.newBlob === 'function') {
      return Utilities.newBlob(signedBytes).getDataAsString('UTF-8');
    }
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(unsignedBytes).toString('utf8');
    }
    throw new Error('No UTF-8 byte array decoder available in environment');
  }

  /**
   * Helper: Decode Base64/Base64URL string to UTF-8 text (Format-Agnostic, RFC 4648 §5 & RFC 2045)
   * Handles both standard Base64 (+, /) and WebSafe Base64URL (-, _) with optional padding (=),
   * stripping whitespace and hidden zero-width unicode formatting.
   */
  function decodeBase64Url(str) {
    if (str === null || str === undefined) return '';
    if (Array.isArray(str)) {
      throw new Error('Invalid Base64 payload: expected string, got Array');
    }
    if (typeof str !== 'string') {
      throw new Error('Invalid Base64 payload type: ' + typeof str);
    }
    // 1. Strip ASCII whitespace and zero-width formatting (\u200B-\u200D, \uFEFF)
    var cleanStr = str.replace(/[\s\u200B-\u200D\uFEFF]+/g, '');
    if (cleanStr.length === 0) return '';

    // 2. Format-agnostic normalization: convert standard Base64 (+, /) to Base64URL (-, _), preserving '=' padding
    var normalized = cleanStr.replace(/\+/g, '-').replace(/\//g, '_');

    // 3. Validation: RFC 4648 §5 allows A-Z, a-z, 0-9, '-', '_', and '=' padding
    if (/[^A-Za-z0-9\-_=]/.test(normalized)) {
      throw new Error('Invalid Base64 characters in payload');
    }
    // A Base64 quantum cannot be 1 character (unpadded length % 4 === 1 is invalid)
    if (normalized.replace(/=+$/, '').length % 4 === 1) {
      throw new Error('Invalid Base64 payload length');
    }

    // 4. Native Google Apps Script WebSafe Base64 decoder (requires '=' padding to multiple of 4)
    if (typeof Utilities !== 'undefined' && typeof Utilities.base64DecodeWebSafe === 'function') {
      var paddedWebSafe = normalized;
      while (paddedWebSafe.length % 4) {
        paddedWebSafe += '=';
      }
      var decodedBytesWebSafe = Utilities.base64DecodeWebSafe(paddedWebSafe);
      return Utilities.newBlob(decodedBytesWebSafe).getDataAsString('UTF-8');
    }

    // 5. Legacy fallback for environments that only provide standard base64Decode
    if (typeof Utilities !== 'undefined' && typeof Utilities.base64Decode === 'function') {
      var stdB64 = normalized.replace(/-/g, '+').replace(/_/g, '/');
      while (stdB64.length % 4) {
        stdB64 += '=';
      }
      var decodedBytesStd = Utilities.base64Decode(stdB64);
      return Utilities.newBlob(decodedBytesStd).getDataAsString('UTF-8');
    }

    // 6. Node.js fallback for unit test runner environment
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(normalized, 'base64url').toString('utf8');
    }

    throw new Error('No Base64 decoder available in environment');
  }

  /**
   * Helper: Decode Quoted-Printable string to UTF-8 text (RFC 2045 §6.7)
   * Handles soft line breaks (=\r\n, =\n, =\r), =XX hex octets, and multi-byte UTF-8 sequences.
   */
  function decodeQuotedPrintable(str) {
    if (str === null || str === undefined) return '';
    var input = String(str);
    if (!input) return '';

    // 1. Remove soft line breaks: '=' followed immediately by CRLF, LF, or CR
    var unsoft = input.replace(/=(?:\r\n|\n|\r)/g, '');

    // 2. Decode octets into a byte sequence to preserve multi-byte UTF-8 characters (e.g. =E2=80=94, =C2=A0)
    var bytes = [];
    var i = 0;
    while (i < unsoft.length) {
      if (unsoft[i] === '=' && i + 2 < unsoft.length && /^[0-9A-Fa-f]{2}$/.test(unsoft.slice(i + 1, i + 3))) {
        bytes.push(parseInt(unsoft.slice(i + 1, i + 3), 16));
        i += 3;
      } else {
        var code = unsoft.charCodeAt(i);
        if (code < 0x80) {
          bytes.push(code);
        } else if (code < 0x800) {
          bytes.push(0xc0 | (code >> 6));
          bytes.push(0x80 | (code & 0x3f));
        } else if (code < 0xd800 || code >= 0xe000) {
          bytes.push(0xe0 | (code >> 12));
          bytes.push(0x80 | ((code >> 6) & 0x3f));
          bytes.push(0x80 | (code & 0x3f));
        } else {
          // Surrogate pair
          i++;
          var nextCode = unsoft.charCodeAt(i);
          var cp = 0x10000 + (((code & 0x3ff) << 10) | (nextCode & 0x3ff));
          bytes.push(0xf0 | (cp >> 18));
          bytes.push(0x80 | ((cp >> 12) & 0x3f));
          bytes.push(0x80 | ((cp >> 6) & 0x3f));
          bytes.push(0x80 | (cp & 0x3f));
        }
        i++;
      }
    }

    return decodeByteArrayToUtf8(bytes);
  }

  /**
   * Helper: Determine if a string structurally matches Base64/Base64URL encoding
   */
  function isStructurallyBase64(str) {
    if (!str) return false;
    // Word-separating spaces or tabs mean raw natural text, not Base64
    if (/[ \t]/.test(str)) return false;
    var clean = str.replace(/[\r\n\s\u200B-\u200D\uFEFF]+/g, '');
    if (!clean) return false;
    // Must contain strictly Base64 characters (+, /, -, _, =, A-Z, a-z, 0-9)
    if (/[^A-Za-z0-9\-_=+/]/.test(clean)) return false;
    // Padding '=' can only be at the end, at most 2 characters
    if (/=.+=/.test(clean) || /=[^=]/.test(clean)) return false;
    // An unpadded Base64 quantum cannot be 1 character
    if (clean.replace(/=+$/, '').length % 4 === 1) return false;
    return true;
  }

  /**
   * Helper: Find a header value by name (case-insensitive) in a headers array
   */
  function getMimeHeaderValue(headers, headerName) {
    if (!headers || !Array.isArray(headers)) return null;
    var target = String(headerName || '').toLowerCase();
    for (var i = 0; i < headers.length; i++) {
      var h = headers[i];
      if (h && String(h.name || '').toLowerCase() === target) {
        return String(h.value || '').trim();
      }
    }
    return null;
  }

  /**
   * Helper: Decode a MIME message part's body data based on its Content-Transfer-Encoding header.
   * Explicitly handles byte[] arrays (Apps Script Advanced Gmail Service) and Base64URL strings.
   */
  function decodePartContent(part, mimeType) {
    if (!part || !part.body || part.body.data === undefined || part.body.data === null) {
      return '';
    }
    var rawPayload = part.body.data;
    var encHeader = getMimeHeaderValue(part.headers, 'Content-Transfer-Encoding');
    var enc = encHeader ? encHeader.toLowerCase().split(';')[0].trim() : '';

    var isSupportedEnc = (enc === '' || enc === 'base64' || enc === 'quoted-printable' || enc === '7bit' || enc === '8bit');
    if (!isSupportedEnc) {
      throw new Error('Unsupported Content-Transfer-Encoding: ' + enc);
    }

    // 1. Explicit Byte Array handling (Apps Script Advanced Gmail Service deserializes format:"byte" to byte[])
    if (Array.isArray(rawPayload)) {
      if (rawPayload.length === 0) return '';
      var decodedFromBytes = decodeByteArrayToUtf8(rawPayload);
      if (enc === 'quoted-printable') {
        return decodeQuotedPrintable(decodedFromBytes);
      }
      // For base64, 7bit, 8bit, or absent CTE, Apps Script already unwrapped the transport Base64URL layer
      return decodedFromBytes;
    }

    // 2. Reject non-string, non-array payload types explicitly (no silent coercion)
    if (typeof rawPayload !== 'string') {
      throw new Error('Unsupported MIME body.data payload type: ' + typeof rawPayload);
    }

    var rawData = rawPayload;
    if (!rawData) return '';

    // 3. Explicit Base64 encoding (String container)
    if (enc === 'base64') {
      return decodeBase64Url(rawData);
    }

    // 4. Explicit Quoted-Printable encoding (String container)
    if (enc === 'quoted-printable') {
      var textForQp = rawData;
      if (isStructurallyBase64(rawData)) {
        textForQp = decodeBase64Url(rawData);
      }
      return decodeQuotedPrintable(textForQp);
    }

    // 5. Explicit 7bit or 8bit encoding (treat as plain text; unwrap Base64URL transport container if present)
    if (enc === '7bit' || enc === '8bit') {
      if (isStructurallyBase64(rawData)) {
        return decodeBase64Url(rawData);
      }
      return rawData;
    }

    // 6. Fallback if Content-Transfer-Encoding is absent (RFC 2045 default / structural fallback)
    if (/[ \t]/.test(rawData)) {
      if (/=(?:[0-9A-Fa-f]{2}|\r?\n)/.test(rawData)) {
        return decodeQuotedPrintable(rawData);
      }
      return rawData;
    }
    return decodeBase64Url(rawData);
  }

  /**
   * Helper: Recursive MIME traversal to extract plain text, HTML fallback, and attachment indicators
   */
  function extractMimeContent(payload) {
    var result = {
      plainText: '',
      htmlText: '',
      hasAttachments: false,
      decodingError: null
    };
    if (!payload) return result;

    try {
      function traverse(part) {
        if (!part) return;
        var mimeType = String(part.mimeType || '').toLowerCase();
        var filename = String(part.filename || '').trim();

        if (filename || (part.body && part.body.attachmentId)) {
          result.hasAttachments = true;
        }

        if (mimeType === 'text/plain' && part.body && part.body.data) {
          try {
            var decoded = decodePartContent(part, mimeType);
            if (!result.plainText) {
              result.plainText = decoded;
            } else {
              result.plainText += '\n' + decoded;
            }
          } catch (decErr) {
            result.decodingError = decErr.message || String(decErr);
          }
        } else if (mimeType === 'text/html' && part.body && part.body.data) {
          try {
            var decodedHtml = decodePartContent(part, mimeType);
            if (!result.htmlText) {
              result.htmlText = decodedHtml;
            } else {
              result.htmlText += '\n' + decodedHtml;
            }
          } catch (decErr) {
            result.decodingError = decErr.message || String(decErr);
          }
        }

        if (part.parts && Array.isArray(part.parts)) {
          for (var i = 0; i < part.parts.length; i++) {
            traverse(part.parts[i]);
          }
        }
      }

      traverse(payload);
    } catch (e) {
      result.decodingError = e.message || String(e);
    }

    return result;
  }

  /**
   * Helper: Decode a single HTML numeric code point safely (handles BMP and supplementary planes)
   */
  function decodeHtmlCodePoint(cp) {
    if (isNaN(cp) || cp <= 0 || cp > 0x10FFFF) return '';
    if (cp === 160) return ' ';
    if (cp <= 0xFFFF) return String.fromCharCode(cp);
    var offset = cp - 0x10000;
    return String.fromCharCode(0xD800 + (offset >> 10), 0xDC00 + (offset & 0x3FF));
  }

  /**
   * Helper: Decode standard named and numeric HTML entities in a single pass
   */
  function decodeHtmlEntities(text) {
    if (!text) return '';
    var NAMED = {
      nbsp: ' ',
      amp: '&',
      lt: '<',
      gt: '>',
      quot: '"',
      apos: "'"
    };
    return String(text).replace(/&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);/g, function(full, entity) {
      if (entity.charAt(0) === '#') {
        if (entity.charAt(1) === 'x' || entity.charAt(1) === 'X') {
          return decodeHtmlCodePoint(parseInt(entity.slice(2), 16));
        }
        return decodeHtmlCodePoint(parseInt(entity.slice(1), 10));
      }
      var lower = entity.toLowerCase();
      return Object.prototype.hasOwnProperty.call(NAMED, lower) ? NAMED[lower] : full;
    });
  }

  /**
   * Helper: Normalize HTML email fallback content into clean line-structured text
   * Preserves table row/block boundaries without merging adjacent labels and values.
   */
  function normalizeHtmlToText(html) {
    if (html === null || html === undefined) return '';
    var text = String(html);
    if (!text) return '';

    // 1. Strip non-visible metadata, style/script blocks, and HTML comments
    text = text
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, ' ');

    // 2. Collapse source-formatting newlines/tabs in HTML so 76-col wrapping or
    //    multi-line <td> indentation does not split inline table cells abnormally
    text = text.replace(/[\r\n\t]+/g, ' ');

    // 3. Convert line/block/row elements to newline separators and cell boundaries to spaces
    text = text
      .replace(/<br\b[^>]*\/?>/gi, '\n')
      .replace(/<\/?(?:tr|p|div|li|h[1-6]|blockquote|section|article|header|footer|table|thead|tbody|tfoot)\b[^>]*>/gi, '\n')
      .replace(/<hr\b[^>]*\/?>/gi, '\n')
      .replace(/<\/?(?:td|th)\b[^>]*>/gi, ' ');

    // 4. Strip all remaining HTML tags
    text = text.replace(/<[^>]+>/g, '');

    // 5. Decode HTML entities (&nbsp;, &amp;, &lt;, &gt;, &quot;, numeric entities)
    text = decodeHtmlEntities(text);

    // 6. Normalize horizontal whitespace per line and drop empty lines
    var rawLines = text.split('\n');
    var cleanLines = [];
    for (var i = 0; i < rawLines.length; i++) {
      var line = rawLines[i].replace(/[\u00A0\s]+/g, ' ').trim();
      if (line.length > 0) {
        cleanLines.push(line);
      }
    }
    return cleanLines.join('\n');
  }

  /**
   * Helper: Extract standard headers (From, Subject, Date) from Gmail message payload
   */
  function extractHeaders(payload) {
    var headers = {};
    if (payload && payload.headers && Array.isArray(payload.headers)) {
      for (var i = 0; i < payload.headers.length; i++) {
        var h = payload.headers[i];
        if (h && h.name) {
          headers[h.name.toLowerCase()] = h.value || '';
        }
      }
    }
    return {
      from: headers['from'] || '',
      to: headers['to'] || '',
      subject: headers['subject'] || '',
      date: headers['date'] || ''
    };
  }

  /**
   * Helper: Check if sender belongs to authorized bank domain list
   */
  function isAllowedSender(sender) {
    if (!sender) return false;
    var s = String(sender).toLowerCase();
    var allowed = (CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.ALLOWED_SENDER_DOMAINS) || [
      'jago.com', 'bankjago.id', 'bri.co.id', 'bca.co.id', 'klikbca.com',
      'bankmandiri.co.id', 'bni.co.id', 'bankbsi.co.id', 'bsi.co.id'
    ];
    for (var i = 0; i < allowed.length; i++) {
      var domain = allowed[i];
      if (s.indexOf('@' + domain) !== -1 || s.indexOf('.' + domain) !== -1 || s.indexOf(domain) !== -1) {
        return true;
      }
    }
    return false;
  }

  /**
   * Helper: Process an individual Gmail API message resource
   */
  function processSingleApiMessage(apiMsg, env, processedSet) {
    var msgId = apiMsg.id;
    if (!msgId) {
      return {
        status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.IGNORED,
        reason: 'MISSING_MESSAGE_ID'
      };
    }

    // 1. Fast in-memory deduplication check
    if (processedSet && processedSet.has(msgId)) {
      return {
        status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.RECORDED,
        reason: 'DUPLICATE_ALREADY_PROCESSED',
        duplicate: true
      };
    }

    // 2. Persistent status check & attempt tracking
    var statusInfo = SpreadsheetService.getMessageLatestStatus(msgId, env);
    if (statusInfo.isRecordedInTx) {
      if (processedSet) processedSet.add(msgId);
      return {
        status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.RECORDED,
        reason: 'ALREADY_RECORDED_IN_TRANSACTIONS',
        duplicate: true
      };
    }

    var attemptCount = statusInfo.attemptCount || 0;
    var maxRetries = (CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.MAX_RETRY_ATTEMPTS) || 3;

    var payload = apiMsg.payload || {};
    var headers = extractHeaders(payload);
    var sender = headers.from;
    var subject = headers.subject;

    // 3. Sender domain allowlist verification
    if (!isAllowedSender(sender)) {
      var ignoreLog = SpreadsheetService.logProcessing({
        environment: env,
        source_message_id: msgId,
        bank_detected: 'UNKNOWN',
        subject_sanitized: maskSensitiveText(subject, 100),
        email_classification: CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION,
        decision_action: CONFIG.LOG_ACTION.IGNORED,
        reason: 'Sender not in allowed bank domains: ' + maskSensitiveText(sender, 50),
        execution_time_ms: 0
      }, env);
      if (!ignoreLog || !ignoreLog.success) {
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE,
          reason: 'Failed to write IGNORED log to Processing Logs'
        };
      }
      if (processedSet) processedSet.add(msgId);
      return {
        status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.IGNORED,
        reason: 'SENDER_NOT_ALLOWED'
      };
    }

    // 4. MIME content extraction & decoding
    var mime = extractMimeContent(payload);
    if (mime.decodingError) {
      attemptCount++;
      if (attemptCount >= maxRetries) {
        // Poison pill threshold exceeded -> Quarantine to FLAGGED_REVIEW
        var qLog = SpreadsheetService.logProcessing({
          environment: env,
          source_message_id: msgId,
          bank_detected: 'UNKNOWN',
          subject_sanitized: maskSensitiveText(subject, 100),
          email_classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
          decision_action: CONFIG.LOG_ACTION.FLAGGED_REVIEW,
          reason: 'POISON_PILL: Base64 decoding failed after ' + attemptCount + ' retries: ' + mime.decodingError,
          execution_time_ms: 0
        }, env);
        if (!qLog || !qLog.success) {
          return {
            status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE,
            reason: 'Failed to store FLAGGED_REVIEW log'
          };
        }
        if (processedSet) processedSet.add(msgId);
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.FLAGGED_REVIEW,
          reason: 'DECODING_POISON_PILL_QUARANTINED'
        };
      } else {
        var errLog = SpreadsheetService.logProcessing({
          environment: env,
          source_message_id: msgId,
          bank_detected: 'UNKNOWN',
          subject_sanitized: maskSensitiveText(subject, 100),
          email_classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
          decision_action: CONFIG.LOG_ACTION.ERROR_RETRYABLE,
          reason: 'ERROR_RETRYABLE: Decoding failed (attempt ' + attemptCount + '): ' + mime.decodingError,
          execution_time_ms: 0
        }, env);
        if (!errLog || !errLog.success) {
          return {
            status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE,
            reason: 'Failed to store ERROR_RETRYABLE log'
          };
        }
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.ERROR_RETRYABLE,
          reason: 'DECODING_ERROR'
        };
      }
    }

    var body = (mime.plainText && mime.plainText.trim().length > 0)
      ? mime.plainText
      : normalizeHtmlToText(mime.htmlText);
    if (!body || body.trim().length === 0) {
      // Empty body or attachment-only from verified bank domain
      var emptyReason = mime.hasAttachments ? 'EMPTY_BODY_ATTACHMENT_ONLY' : 'EMPTY_BODY_NO_CONTENT';
      var reviewLog = SpreadsheetService.logProcessing({
        environment: env,
        source_message_id: msgId,
        bank_detected: 'UNKNOWN',
        subject_sanitized: maskSensitiveText(subject, 100),
        email_classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
        decision_action: CONFIG.LOG_ACTION.FLAGGED_REVIEW,
        reason: emptyReason + ': Bank notification without extractable body text',
        execution_time_ms: 0
      }, env);
      if (!reviewLog || !reviewLog.success) {
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE,
          reason: 'Failed to store FLAGGED_REVIEW for empty body'
        };
      }
      if (processedSet) processedSet.add(msgId);
      return {
        status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.FLAGGED_REVIEW,
        reason: emptyReason
      };
    }

    // 5. Parse email using BankParsers router
    try {
      var parsed = BankParsers.parseBankEmail(sender, subject, body);

      // Case A: Non-transaction email (Promo, OTP, security alert)
      if (parsed.classification === CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION) {
        var ntLog = SpreadsheetService.logProcessing({
          environment: env,
          source_message_id: msgId,
          bank_detected: parsed.bank || 'UNKNOWN',
          subject_sanitized: maskSensitiveText(subject, 100),
          email_classification: CONFIG.EMAIL_CLASSIFICATION.NON_TRANSACTION,
          decision_action: CONFIG.LOG_ACTION.IGNORED,
          reason: maskSensitiveText(parsed.reason || 'Non-transaction email', 200),
          execution_time_ms: 0
        }, env);
        if (!ntLog || !ntLog.success) {
          return {
            status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE,
            reason: 'Failed to write IGNORED log'
          };
        }
        if (processedSet) processedSet.add(msgId);
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.IGNORED,
          reason: parsed.reason || 'NON_TRANSACTION'
        };
      }

      // Case B: Transaction Failed at bank level
      if (parsed.classification === CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_FAILED) {
        var tfLog = SpreadsheetService.logProcessing({
          environment: env,
          source_message_id: msgId,
          bank_detected: parsed.bank || 'UNKNOWN',
          subject_sanitized: maskSensitiveText(subject, 100),
          email_classification: CONFIG.EMAIL_CLASSIFICATION.TRANSACTION_FAILED,
          decision_action: CONFIG.LOG_ACTION.REJECTED,
          reason: maskSensitiveText(parsed.reason || 'Transaction failed according to bank', 200),
          execution_time_ms: 0
        }, env);
        if (!tfLog || !tfLog.success) {
          return {
            status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE,
            reason: 'Failed to write REJECTED log'
          };
        }
        if (processedSet) processedSet.add(msgId);
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.REJECTED,
          reason: parsed.reason || 'TRANSACTION_FAILED_AT_BANK'
        };
      }

      // Case C: Unrecognized Format
      if (parsed.classification === CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT ||
          parsed.status === CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW) {
        var ufLog = SpreadsheetService.logProcessing({
          environment: env,
          source_message_id: msgId,
          bank_detected: parsed.bank || 'UNKNOWN',
          subject_sanitized: maskSensitiveText(subject, 100),
          email_classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
          decision_action: CONFIG.LOG_ACTION.FLAGGED_REVIEW,
          reason: maskSensitiveText(parsed.reason || 'Unregistered email structure format', 200),
          execution_time_ms: 0
        }, env);
        if (!ufLog || !ufLog.success) {
          return {
            status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE,
            reason: 'Failed to write FLAGGED_REVIEW log'
          };
        }
        if (processedSet) processedSet.add(msgId);
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.FLAGGED_REVIEW,
          reason: parsed.reason || 'UNRECOGNIZED_FORMAT'
        };
      }

      // Case D: Valid Transaction (CREDIT or DEBIT)
      var txPayload = {
        transaction_id: parsed.transaction_id,
        bank: parsed.bank,
        transaction_date: parsed.transaction_date,
        received_at: headers.date ? new Date(headers.date).toISOString() : new Date().toISOString(),
        transaction_type: parsed.transaction_type,
        transaction_category: parsed.transaction_category,
        amount: parsed.amount,
        description: parsed.description,
        account_alias: parsed.account_alias,
        source: CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO,
        verification_status: CONFIG.VERIFICATION_STATUS.UNVERIFIED,
        source_message_id: msgId
      };

      var txProcessResult = TransactionService.processTransaction(txPayload, CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO, env);
      if (txProcessResult && txProcessResult.success) {
        if (processedSet) processedSet.add(msgId);
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.RECORDED,
          transaction_id: parsed.transaction_id,
          reason: 'TRANSACTION_RECORDED_SUCCESSFULLY'
        };
      } else {
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE,
          reason: 'Failed to record transaction in TransactionService: ' + JSON.stringify(txProcessResult && txProcessResult.errors)
        };
      }

    } catch (parseEx) {
      attemptCount++;
      var safeEx = maskSensitiveText(parseEx.message || String(parseEx), 150);
      if (attemptCount >= maxRetries) {
        // Quarantine poison pill
        var qLog2 = SpreadsheetService.logProcessing({
          environment: env,
          source_message_id: msgId,
          bank_detected: 'UNKNOWN',
          subject_sanitized: maskSensitiveText(subject, 100),
          email_classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
          decision_action: CONFIG.LOG_ACTION.FLAGGED_REVIEW,
          reason: 'POISON_PILL: Parser exception after ' + attemptCount + ' retries: ' + safeEx,
          execution_time_ms: 0
        }, env);
        if (!qLog2 || !qLog2.success) {
          return {
            status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE,
            reason: 'Failed to store FLAGGED_REVIEW poison pill'
          };
        }
        if (processedSet) processedSet.add(msgId);
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.FLAGGED_REVIEW,
          reason: 'PARSING_POISON_PILL_QUARANTINED'
        };
      } else {
        var errLog2 = SpreadsheetService.logProcessing({
          environment: env,
          source_message_id: msgId,
          bank_detected: 'UNKNOWN',
          subject_sanitized: maskSensitiveText(subject, 100),
          email_classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
          decision_action: CONFIG.LOG_ACTION.ERROR_RETRYABLE,
          reason: 'ERROR_RETRYABLE: Parser exception (attempt ' + attemptCount + '): ' + safeEx,
          execution_time_ms: 0
        }, env);
        if (!errLog2 || !errLog2.success) {
          return {
            status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE,
            reason: 'Failed to store ERROR_RETRYABLE log'
          };
        }
        return {
          status: CONFIG.GMAIL_INGESTION.RESULT_STATUS.ERROR_RETRYABLE,
          reason: 'PARSER_EXCEPTION'
        };
      }
    }
  }

  /**
   * Legacy Fallback: Only invoked if Advanced Gmail Service v1 (Gmail.Users)
   * is not loaded in the runtime environment (e.g. legacy test sandboxes).
   */
  function processBankEmailsLegacyGmailApp(options) {
    var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV;
    var results = { processed: 0, duplicates: 0, needs_review: 0, errors: 0 };
    var query = CONFIG.GMAIL_QUERY;
    var maxThreads = CONFIG.GMAIL_MAX_THREADS || 20;

    var threads = GmailApp.search(query, 0, maxThreads);
    for (var i = 0; i < threads.length; i++) {
      var msgs = threads[i].getMessages();
      for (var j = 0; j < msgs.length; j++) {
        var m = msgs[j];
        var mId = (typeof m.getId === 'function') ? m.getId() : 'msg-legacy-' + i;
        if (SpreadsheetService.messageExists(mId, env) ||
            (typeof SpreadsheetService.processingLogExists === 'function' && SpreadsheetService.processingLogExists(mId, env))) {
          results.duplicates++;
          continue;
        }
        var sender = (typeof m.getFrom === 'function') ? m.getFrom() : '';
        var subject = (typeof m.getSubject === 'function') ? m.getSubject() : '';
        var body = (typeof m.getPlainBody === 'function') ? m.getPlainBody() : '';
        var parsed = BankParsers.parseBankEmail(sender, subject, body);

        if (parsed.classification === CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT ||
            parsed.status === CONFIG.VERIFICATION_STATUS.NEEDS_REVIEW) {
          SpreadsheetService.logProcessing({
            environment: env,
            source_message_id: mId,
            bank_detected: parsed.bank || 'UNKNOWN',
            subject_sanitized: maskSensitiveText(subject, 100),
            email_classification: CONFIG.EMAIL_CLASSIFICATION.UNRECOGNIZED_FORMAT,
            decision_action: CONFIG.LOG_ACTION.FLAGGED_REVIEW,
            reason: maskSensitiveText(parsed.reason || 'Format struktur pesan belum terdaftar', 200),
            execution_time_ms: 0
          }, env);
          results.needs_review++;
          continue;
        }

        var txPayload = {
          transaction_id: parsed.transaction_id,
          bank: parsed.bank,
          transaction_date: parsed.transaction_date,
          amount: parsed.amount,
          description: parsed.description,
          account_alias: parsed.account_alias,
          source_message_id: mId,
          transaction_type: parsed.transaction_type,
          transaction_category: parsed.transaction_category
        };
        var res = TransactionService.processTransaction(txPayload, CONFIG.TRANSACTION_SOURCE.GMAIL_AUTO, env);
        if (res && res.success) {
          results.processed++;
        }
      }
    }
    return results;
  }

  /**
   * Main routine: Advanced Gmail Service v1 Ingestion State Machine
   */
  function processBankEmails(options) {
    options = options || {};

    // Backward-compatibility fallback if only GmailApp is present in the environment (e.g. legacy test harnesses)
    if (typeof Gmail === 'undefined' || !Gmail.Users) {
      if (typeof GmailApp !== 'undefined' && typeof GmailApp.search === 'function') {
        return processBankEmailsLegacyGmailApp(options);
      }
    }
    var env = getConfigProperty(CONFIG.PROP_KEYS.APP_ENV) || CONFIG.DEFAULT_ENV;
    var startTime = Date.now();
    var maxExecutionMs = (options.maxExecutionMs !== undefined)
      ? options.maxExecutionMs
      : ((CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.MAX_EXECUTION_MS) || 240000);
    var lockTimeoutMs = options.lockTimeoutMs !== undefined ? options.lockTimeoutMs : 15000;

    var results = {
      success: true,
      phase: '',
      processed: 0,
      duplicates: 0,
      ignored_non_tx: 0,
      failed_tx: 0,
      needs_review: 0,
      errors: 0,
      storage_failures: 0,
      has_unprocessed: false,
      gap_detected: false,
      time_budget_exceeded: false
    };

    // 1. Acquire concurrency lock
    var lock = (typeof LockService !== 'undefined' && typeof LockService.getScriptLock === 'function')
      ? LockService.getScriptLock()
      : null;
    var hasLock = false;

    try {
      if (lock) {
        hasLock = lock.tryLock(lockTimeoutMs);
        if (!hasLock) {
          Logger.log('Gmail Ingestion dibatalkan: Gagal mendapatkan ScriptLock dalam ' + lockTimeoutMs + 'ms');
          results.success = false;
          results.reason = 'LOCK_TIMEOUT';
          return results;
        }
      }

      // Check recovery status circuit breaker
      var currentRecoveryStatus = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_STATUS) || CONFIG.GMAIL_INGESTION.RECOVERY_STATUS.NORMAL;
      if (currentRecoveryStatus === CONFIG.GMAIL_INGESTION.RECOVERY_STATUS.GAP_DETECTED) {
        Logger.log('[AUDIT_ALERT] GAP_DETECTED: Ingestion suspended until administrator verifies historical transactions.');
        results.gap_detected = true;
        results.has_unprocessed = true;
        results.reason = 'GAP_DETECTED_CIRCUIT_BREAKER_ACTIVE';
        return results;
      }

      // Load persistent deduplication set
      var processedSet = SpreadsheetService.getProcessedMessageIdSet(env);

      // Determine active synchronization phase
      var committedHistoryId = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_COMMITTED_HISTORY_ID);
      var currentPhase = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_SYNC_PHASE);

      if (!committedHistoryId && !currentPhase) {
        currentPhase = CONFIG.GMAIL_INGESTION.SYNC_PHASE.INITIAL_SCAN;
        setConfigProperty(CONFIG.PROP_KEYS.GMAIL_SYNC_PHASE, currentPhase);
      } else if (!currentPhase) {
        currentPhase = CONFIG.GMAIL_INGESTION.SYNC_PHASE.INCREMENTAL_SYNC;
        setConfigProperty(CONFIG.PROP_KEYS.GMAIL_SYNC_PHASE, currentPhase);
      }

      results.phase = currentPhase;

      // =========================================================================
      // PHASE 1: INITIAL_SCAN
      // =========================================================================
      if (currentPhase === CONFIG.GMAIL_INGESTION.SYNC_PHASE.INITIAL_SCAN) {
        var initialAnchorHistoryId = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_INITIAL_ANCHOR_HISTORY_ID);
        if (!initialAnchorHistoryId) {
          var profile = Gmail.Users.getProfile('me');
          initialAnchorHistoryId = String(profile.historyId || '');
          setConfigProperty(CONFIG.PROP_KEYS.GMAIL_INITIAL_ANCHOR_HISTORY_ID, initialAnchorHistoryId);
        }

        var pageToken = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN);
        var pagePhase = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_PHASE);
        if (pagePhase !== CONFIG.GMAIL_INGESTION.SYNC_PHASE.INITIAL_SCAN) {
          pageToken = '';
        }

        var baseQuery = (CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.BASE_QUERY) || CONFIG.GMAIL_QUERY;
        var hasMorePages = true;

        while (hasMorePages) {
          if (Date.now() - startTime >= maxExecutionMs) {
            results.time_budget_exceeded = true;
            results.has_unprocessed = true;
            break;
          }

          var listRes;
          try {
            listRes = Gmail.Users.Messages.list('me', {
              q: baseQuery,
              pageToken: pageToken || undefined,
              maxResults: (CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.MAX_MESSAGE_RESULTS) || 100
            });
          } catch (listErr) {
            var errMsg = String(listErr && listErr.message ? listErr.message : listErr);
            if (errMsg.indexOf('400') !== -1 || errMsg.toLowerCase().indexOf('invalid page token') !== -1) {
              Logger.log('[AUDIT_ALERT] PAGE_TOKEN_INVALIDATED during INITIAL_SCAN. Resetting token and restarting from anchor.');
              pageToken = '';
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');
              continue;
            }
            throw listErr;
          }

          var messages = (listRes && listRes.messages) ? listRes.messages : [];
          for (var i = 0; i < messages.length; i++) {
            if (Date.now() - startTime >= maxExecutionMs) {
              results.time_budget_exceeded = true;
              results.has_unprocessed = true;
              break;
            }

            var fullMsg = Gmail.Users.Messages.get('me', messages[i].id, { format: 'full' });
            var msgRes = processSingleApiMessage(fullMsg, env, processedSet);

            if (msgRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.RECORDED) {
              if (msgRes.duplicate) results.duplicates++; else results.processed++;
            } else if (msgRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.IGNORED) {
              results.ignored_non_tx++;
            } else if (msgRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.REJECTED) {
              results.failed_tx++;
            } else if (msgRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.FLAGGED_REVIEW) {
              results.needs_review++;
            } else if (msgRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.ERROR_RETRYABLE) {
              results.errors++;
            } else if (msgRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE) {
              results.storage_failures++;
            }
          }

          if (results.time_budget_exceeded || results.errors > 0 || results.storage_failures > 0) {
            results.has_unprocessed = true;
            if (listRes.nextPageToken) {
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, listRes.nextPageToken);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_PHASE, CONFIG.GMAIL_INGESTION.SYNC_PHASE.INITIAL_SCAN);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_ANCHOR, baseQuery);
            }
            break;
          }

          if (listRes.nextPageToken) {
            pageToken = listRes.nextPageToken;
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, pageToken);
          } else {
            hasMorePages = false;
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');
            // Transition to INITIAL_CATCHUP
            currentPhase = CONFIG.GMAIL_INGESTION.SYNC_PHASE.INITIAL_CATCHUP;
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_SYNC_PHASE, currentPhase);
          }
        }
      }

      // =========================================================================
      // PHASE 2: INITIAL_CATCHUP
      // =========================================================================
      if (currentPhase === CONFIG.GMAIL_INGESTION.SYNC_PHASE.INITIAL_CATCHUP && !results.has_unprocessed) {
        var anchorHistoryId = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_INITIAL_ANCHOR_HISTORY_ID);
        var catchupToken = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN);
        var catchupPhase = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_PHASE);
        if (catchupPhase !== CONFIG.GMAIL_INGESTION.SYNC_PHASE.INITIAL_CATCHUP) {
          catchupToken = '';
        }

        var catchupMore = true;
        var latestHistoryCursor = anchorHistoryId;

        while (catchupMore) {
          if (Date.now() - startTime >= maxExecutionMs) {
            results.time_budget_exceeded = true;
            results.has_unprocessed = true;
            break;
          }

          var histRes;
          try {
            histRes = Gmail.Users.History.list('me', {
              startHistoryId: anchorHistoryId,
              pageToken: catchupToken || undefined,
              maxResults: (CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.MAX_HISTORY_RESULTS) || 500,
              historyTypes: ['messageAdded']
            });
          } catch (histErr) {
            var hMsg = String(histErr && histErr.message ? histErr.message : histErr);
            if (hMsg.indexOf('400') !== -1 || hMsg.toLowerCase().indexOf('invalid page token') !== -1) {
              Logger.log('[AUDIT_ALERT] PAGE_TOKEN_INVALIDATED during INITIAL_CATCHUP. Restarting from anchor.');
              catchupToken = '';
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');
              continue;
            }
            throw histErr;
          }

          if (histRes && histRes.historyId) {
            latestHistoryCursor = histRes.historyId;
          }

          var historyRecords = (histRes && histRes.history) ? histRes.history : [];
          for (var h = 0; h < historyRecords.length; h++) {
            var addedList = historyRecords[h].messagesAdded || [];
            for (var m = 0; m < addedList.length; m++) {
              if (Date.now() - startTime >= maxExecutionMs) {
                results.time_budget_exceeded = true;
                results.has_unprocessed = true;
                break;
              }
              var cMsg = addedList[m].message;
              if (cMsg && cMsg.id) {
                var cFullMsg = Gmail.Users.Messages.get('me', cMsg.id, { format: 'full' });
                var cRes = processSingleApiMessage(cFullMsg, env, processedSet);
                if (cRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.RECORDED) {
                  if (cRes.duplicate) results.duplicates++; else results.processed++;
                } else if (cRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.IGNORED) {
                  results.ignored_non_tx++;
                } else if (cRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.REJECTED) {
                  results.failed_tx++;
                } else if (cRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.FLAGGED_REVIEW) {
                  results.needs_review++;
                } else if (cRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.ERROR_RETRYABLE) {
                  results.errors++;
                } else if (cRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE) {
                  results.storage_failures++;
                }
              }
            }
            if (results.time_budget_exceeded) break;
          }

          if (results.time_budget_exceeded || results.errors > 0 || results.storage_failures > 0) {
            results.has_unprocessed = true;
            if (histRes.nextPageToken) {
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, histRes.nextPageToken);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_PHASE, CONFIG.GMAIL_INGESTION.SYNC_PHASE.INITIAL_CATCHUP);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_ANCHOR, anchorHistoryId);
            }
            break;
          }

          if (histRes.nextPageToken) {
            catchupToken = histRes.nextPageToken;
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, catchupToken);
          } else {
            catchupMore = false;
            // Catch-up complete: advance committed history ID & watermark
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_COMMITTED_HISTORY_ID, String(latestHistoryCursor));
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_LAST_SUCCESSFUL_SYNC_TIMESTAMP, new Date().toISOString());
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_INITIAL_ANCHOR_HISTORY_ID, '');
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');
            currentPhase = CONFIG.GMAIL_INGESTION.SYNC_PHASE.INCREMENTAL_SYNC;
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_SYNC_PHASE, currentPhase);
          }
        }
      }

      // =========================================================================
      // PHASE 3: INCREMENTAL_SYNC
      // =========================================================================
      if (currentPhase === CONFIG.GMAIL_INGESTION.SYNC_PHASE.INCREMENTAL_SYNC && !results.has_unprocessed) {
        var startHistoryId = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_COMMITTED_HISTORY_ID);
        var incToken = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN);
        var incPhase = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_PHASE);
        if (incPhase !== CONFIG.GMAIL_INGESTION.SYNC_PHASE.INCREMENTAL_SYNC) {
          incToken = '';
        }

        var incMore = true;
        var latestIncHistoryId = startHistoryId;

        while (incMore) {
          if (Date.now() - startTime >= maxExecutionMs) {
            results.time_budget_exceeded = true;
            results.has_unprocessed = true;
            break;
          }

          var incHistRes;
          try {
            incHistRes = Gmail.Users.History.list('me', {
              startHistoryId: startHistoryId,
              pageToken: incToken || undefined,
              maxResults: (CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.MAX_HISTORY_RESULTS) || 500,
              historyTypes: ['messageAdded']
            });
          } catch (incHistErr) {
            var incMsg = String(incHistErr && incHistErr.message ? incHistErr.message : incHistErr);

            // Handle HTTP 404 (History ID Expired) -> Initiate RECOVERY_SCAN
            if (incMsg.indexOf('404') !== -1 || incMsg.toLowerCase().indexOf('historyid') !== -1 || incMsg.toLowerCase().indexOf('not found') !== -1) {
              Logger.log('[AUDIT_ALERT] History ID expired (HTTP 404). Transitioning to RECOVERY_SCAN.');

              var lastSyncTs = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_LAST_SUCCESSFUL_SYNC_TIMESTAMP);
              var lastSyncDate = lastSyncTs ? new Date(lastSyncTs) : null;
              var maxLookbackDays = (CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.MAX_RECOVERY_LOOKBACK_DAYS) || 180;

              if (!lastSyncDate || isNaN(lastSyncDate.getTime()) || (Date.now() - lastSyncDate.getTime()) > (maxLookbackDays * 86400000)) {
                Logger.log('[AUDIT_ALERT] GAP_DETECTED: Last successful sync timestamp is missing, invalid, or exceeds ' + maxLookbackDays + ' days.');
                setConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_STATUS, CONFIG.GMAIL_INGESTION.RECOVERY_STATUS.GAP_DETECTED);
                results.gap_detected = true;
                results.has_unprocessed = true;
                return results;
              }

              // Compute recovery boundary
              var overlapMs = (CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.RECOVERY_OVERLAP_MS) || (2 * 60 * 60 * 1000);
              var recoveryAnchorMs = Math.max(0, lastSyncDate.getTime() - overlapMs);
              var recoveryStartMs = Date.now();

              var recProfile = Gmail.Users.getProfile('me');
              var recoveryAnchorHistoryId = String(recProfile.historyId || '');

              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_START_MS, String(recoveryStartMs));
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_ANCHOR_MS, String(recoveryAnchorMs));
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_ANCHOR_HISTORY_ID, recoveryAnchorHistoryId);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_STATUS, CONFIG.GMAIL_INGESTION.RECOVERY_STATUS.IN_RECOVERY);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_SYNC_PHASE, CONFIG.GMAIL_INGESTION.SYNC_PHASE.RECOVERY_SCAN);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');

              currentPhase = CONFIG.GMAIL_INGESTION.SYNC_PHASE.RECOVERY_SCAN;
              results.phase = currentPhase;
              break; // Proceed to recovery scan
            }

            // Handle HTTP 400 (Invalid pageToken) -> restart from startHistoryId
            if (incMsg.indexOf('400') !== -1 || incMsg.toLowerCase().indexOf('invalid page token') !== -1) {
              Logger.log('[AUDIT_ALERT] PAGE_TOKEN_INVALIDATED during INCREMENTAL_SYNC. Restarting from anchor: ' + startHistoryId);
              incToken = '';
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');
              continue;
            }

            throw incHistErr;
          }

          if (currentPhase === CONFIG.GMAIL_INGESTION.SYNC_PHASE.RECOVERY_SCAN) {
            break;
          }

          if (incHistRes && incHistRes.historyId) {
            latestIncHistoryId = incHistRes.historyId;
          }

          var incRecords = (incHistRes && incHistRes.history) ? incHistRes.history : [];
          for (var ih = 0; ih < incRecords.length; ih++) {
            var incAdded = incRecords[ih].messagesAdded || [];
            for (var im = 0; im < incAdded.length; im++) {
              if (Date.now() - startTime >= maxExecutionMs) {
                results.time_budget_exceeded = true;
                results.has_unprocessed = true;
                break;
              }
              var iMsg = incAdded[im].message;
              if (iMsg && iMsg.id) {
                var iFullMsg = Gmail.Users.Messages.get('me', iMsg.id, { format: 'full' });
                var iRes = processSingleApiMessage(iFullMsg, env, processedSet);
                if (iRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.RECORDED) {
                  if (iRes.duplicate) results.duplicates++; else results.processed++;
                } else if (iRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.IGNORED) {
                  results.ignored_non_tx++;
                } else if (iRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.REJECTED) {
                  results.failed_tx++;
                } else if (iRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.FLAGGED_REVIEW) {
                  results.needs_review++;
                } else if (iRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.ERROR_RETRYABLE) {
                  results.errors++;
                } else if (iRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE) {
                  results.storage_failures++;
                }
              }
            }
            if (results.time_budget_exceeded) break;
          }

          if (results.time_budget_exceeded || results.errors > 0 || results.storage_failures > 0) {
            results.has_unprocessed = true;
            if (incHistRes.nextPageToken) {
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, incHistRes.nextPageToken);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_PHASE, CONFIG.GMAIL_INGESTION.SYNC_PHASE.INCREMENTAL_SYNC);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_ANCHOR, startHistoryId);
            }
            break;
          }

          if (incHistRes.nextPageToken) {
            incToken = incHistRes.nextPageToken;
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, incToken);
          } else {
            incMore = false;
            // All pages completed with 0 errors -> advance committed history ID & sync timestamp
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_COMMITTED_HISTORY_ID, String(latestIncHistoryId));
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_LAST_SUCCESSFUL_SYNC_TIMESTAMP, new Date().toISOString());
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');
          }
        }
      }

      // =========================================================================
      // PHASE 4: RECOVERY_SCAN
      // =========================================================================
      if (currentPhase === CONFIG.GMAIL_INGESTION.SYNC_PHASE.RECOVERY_SCAN && !results.has_unprocessed) {
        var recAnchorMs = parseInt(getConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_ANCHOR_MS), 10);
        var recStartMs = parseInt(getConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_START_MS), 10);

        if (!recAnchorMs || !recStartMs || isNaN(recAnchorMs) || isNaN(recStartMs)) {
          Logger.log('[AUDIT_ALERT] GAP_DETECTED: Recovery anchor parameters missing or corrupt.');
          setConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_STATUS, CONFIG.GMAIL_INGESTION.RECOVERY_STATUS.GAP_DETECTED);
          results.gap_detected = true;
          results.has_unprocessed = true;
          return results;
        }

        var startSec = Math.floor(recAnchorMs / 1000);
        var endSec = Math.floor(recStartMs / 1000) + 1;
        var recoveryQuery = 'after:' + startSec + ' before:' + endSec + ' ' +
          ((CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.BASE_QUERY) || CONFIG.GMAIL_QUERY);

        var recToken = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN);
        var recPhase = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_PHASE);
        if (recPhase !== CONFIG.GMAIL_INGESTION.SYNC_PHASE.RECOVERY_SCAN) {
          recToken = '';
        }

        var recMore = true;
        while (recMore) {
          if (Date.now() - startTime >= maxExecutionMs) {
            results.time_budget_exceeded = true;
            results.has_unprocessed = true;
            break;
          }

          var recListRes;
          try {
            recListRes = Gmail.Users.Messages.list('me', {
              q: recoveryQuery,
              pageToken: recToken || undefined,
              maxResults: (CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.MAX_MESSAGE_RESULTS) || 100
            });
          } catch (rErr) {
            var rMsg = String(rErr && rErr.message ? rErr.message : rErr);
            if (rMsg.indexOf('400') !== -1 || rMsg.toLowerCase().indexOf('invalid page token') !== -1) {
              Logger.log('[AUDIT_ALERT] PAGE_TOKEN_INVALIDATED during RECOVERY_SCAN. Restarting from anchor.');
              recToken = '';
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');
              continue;
            }
            throw rErr;
          }

          var recMessages = (recListRes && recListRes.messages) ? recListRes.messages : [];
          for (var ri = 0; ri < recMessages.length; ri++) {
            if (Date.now() - startTime >= maxExecutionMs) {
              results.time_budget_exceeded = true;
              results.has_unprocessed = true;
              break;
            }

            var rFullMsg = Gmail.Users.Messages.get('me', recMessages[ri].id, { format: 'full' });
            var rRes = processSingleApiMessage(rFullMsg, env, processedSet);

            if (rRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.RECORDED) {
              if (rRes.duplicate) results.duplicates++; else results.processed++;
            } else if (rRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.IGNORED) {
              results.ignored_non_tx++;
            } else if (rRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.REJECTED) {
              results.failed_tx++;
            } else if (rRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.FLAGGED_REVIEW) {
              results.needs_review++;
            } else if (rRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.ERROR_RETRYABLE) {
              results.errors++;
            } else if (rRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE) {
              results.storage_failures++;
            }
          }

          if (results.time_budget_exceeded || results.errors > 0 || results.storage_failures > 0) {
            results.has_unprocessed = true;
            if (recListRes.nextPageToken) {
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, recListRes.nextPageToken);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_PHASE, CONFIG.GMAIL_INGESTION.SYNC_PHASE.RECOVERY_SCAN);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_ANCHOR, recoveryQuery);
            }
            break;
          }

          if (recListRes.nextPageToken) {
            recToken = recListRes.nextPageToken;
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, recToken);
          } else {
            recMore = false;
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');
            currentPhase = CONFIG.GMAIL_INGESTION.SYNC_PHASE.RECOVERY_CATCHUP;
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_SYNC_PHASE, currentPhase);
          }
        }
      }

      // =========================================================================
      // PHASE 5: RECOVERY_CATCHUP
      // =========================================================================
      if (currentPhase === CONFIG.GMAIL_INGESTION.SYNC_PHASE.RECOVERY_CATCHUP && !results.has_unprocessed) {
        var recAnchorHistId = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_ANCHOR_HISTORY_ID);
        var rCatchupToken = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN);
        var rCatchupPhase = getConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_PHASE);
        if (rCatchupPhase !== CONFIG.GMAIL_INGESTION.SYNC_PHASE.RECOVERY_CATCHUP) {
          rCatchupToken = '';
        }

        var rCatchupMore = true;
        var rLatestHistoryCursor = recAnchorHistId;

        while (rCatchupMore) {
          if (Date.now() - startTime >= maxExecutionMs) {
            results.time_budget_exceeded = true;
            results.has_unprocessed = true;
            break;
          }

          var rHistRes;
          try {
            rHistRes = Gmail.Users.History.list('me', {
              startHistoryId: recAnchorHistId,
              pageToken: rCatchupToken || undefined,
              maxResults: (CONFIG.GMAIL_INGESTION && CONFIG.GMAIL_INGESTION.MAX_HISTORY_RESULTS) || 500,
              historyTypes: ['messageAdded']
            });
          } catch (rHistErr) {
            var rhMsg = String(rHistErr && rHistErr.message ? rHistErr.message : rHistErr);
            if (rhMsg.indexOf('400') !== -1 || rhMsg.toLowerCase().indexOf('invalid page token') !== -1) {
              Logger.log('[AUDIT_ALERT] PAGE_TOKEN_INVALIDATED during RECOVERY_CATCHUP. Restarting from anchor.');
              rCatchupToken = '';
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');
              continue;
            }
            throw rHistErr;
          }

          if (rHistRes && rHistRes.historyId) {
            rLatestHistoryCursor = rHistRes.historyId;
          }

          var rHistRecords = (rHistRes && rHistRes.history) ? rHistRes.history : [];
          for (var rhi = 0; rhi < rHistRecords.length; rhi++) {
            var rAdded = rHistRecords[rhi].messagesAdded || [];
            for (var rmi = 0; rmi < rAdded.length; rmi++) {
              if (Date.now() - startTime >= maxExecutionMs) {
                results.time_budget_exceeded = true;
                results.has_unprocessed = true;
                break;
              }
              var rMsgItem = rAdded[rmi].message;
              if (rMsgItem && rMsgItem.id) {
                var rItemFull = Gmail.Users.Messages.get('me', rMsgItem.id, { format: 'full' });
                var rItemRes = processSingleApiMessage(rItemFull, env, processedSet);
                if (rItemRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.RECORDED) {
                  if (rItemRes.duplicate) results.duplicates++; else results.processed++;
                } else if (rItemRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.IGNORED) {
                  results.ignored_non_tx++;
                } else if (rItemRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.REJECTED) {
                  results.failed_tx++;
                } else if (rItemRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.FLAGGED_REVIEW) {
                  results.needs_review++;
                } else if (rItemRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.ERROR_RETRYABLE) {
                  results.errors++;
                } else if (rItemRes.status === CONFIG.GMAIL_INGESTION.RESULT_STATUS.STORAGE_FAILURE) {
                  results.storage_failures++;
                }
              }
            }
            if (results.time_budget_exceeded) break;
          }

          if (results.time_budget_exceeded || results.errors > 0 || results.storage_failures > 0) {
            results.has_unprocessed = true;
            if (rHistRes.nextPageToken) {
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, rHistRes.nextPageToken);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_PHASE, CONFIG.GMAIL_INGESTION.SYNC_PHASE.RECOVERY_CATCHUP);
              setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN_ANCHOR, recAnchorHistId);
            }
            break;
          }

          if (rHistRes.nextPageToken) {
            rCatchupToken = rHistRes.nextPageToken;
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, rCatchupToken);
          } else {
            rCatchupMore = false;
            // Recovery fully completed
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_COMMITTED_HISTORY_ID, String(rLatestHistoryCursor));
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_LAST_SUCCESSFUL_SYNC_TIMESTAMP, new Date().toISOString());
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_STATUS, CONFIG.GMAIL_INGESTION.RECOVERY_STATUS.NORMAL);
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_ANCHOR_HISTORY_ID, '');
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_START_MS, '');
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_RECOVERY_ANCHOR_MS, '');
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_PAGE_TOKEN, '');
            setConfigProperty(CONFIG.PROP_KEYS.GMAIL_SYNC_PHASE, CONFIG.GMAIL_INGESTION.SYNC_PHASE.INCREMENTAL_SYNC);
          }
        }
      }

    } catch (e) {
      Logger.log('Error fatal pada Gmail Ingestion: ' + (e.message || String(e)));
      results.success = false;
      results.error = e.message || String(e);
      results.has_unprocessed = true;
    } finally {
      if (hasLock && lock) {
        try {
          lock.releaseLock();
        } catch (lErr) {
          Logger.log('Warning releaseLock: ' + lErr.message);
        }
      }
    }

    return results;
  }

  return {
    processBankEmails: processBankEmails,
    processSingleApiMessage: processSingleApiMessage,
    extractMimeContent: extractMimeContent,
    normalizeHtmlToText: normalizeHtmlToText,
    decodeByteArrayToUtf8: decodeByteArrayToUtf8,
    decodeBase64Url: decodeBase64Url,
    decodeQuotedPrintable: decodeQuotedPrintable,
    decodePartContent: decodePartContent,
    extractHeaders: extractHeaders,
    isAllowedSender: isAllowedSender
  };
})();
