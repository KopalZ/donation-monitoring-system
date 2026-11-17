/**
 * ============================================================================
 * DONATION MONITORING & TRANSPARENCY SYSTEM
 * Pengelola Beasiswa Ikatan Alumni UPI (IKA UPI)
 * 
 * NotificationService.gs - Management & Executive Alert Notifications
 * ============================================================================
 */

var NotificationService = (function() {

  /**
   * Helper: Format number to Indonesian Rupiah (e.g. Rp 500.000)
   */
  function formatRupiah(amount) {
    var num = Math.round(Number(amount) || 0);
    return 'Rp ' + num.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  /**
   * Helper: Format ISO date string into friendly Indonesian date & time
   */
  function formatIndonesianDateTime(isoString) {
    if (!isoString) return '-';
    try {
      var d = new Date(isoString);
      var options = {
        timeZone: CONFIG.DEFAULTS.TIMEZONE,
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      };
      return d.toLocaleDateString('id-ID', options) + ' WIB';
    } catch (e) {
      return isoString;
    }
  }

  /**
   * Send notification to management when an incoming donation is detected
   * Strict Environment Guard (Milestone 3.5.2):
   * - Operational emails are strictly restricted to PRODUCTION.
   * - TEST and STAGING environments MUST NEVER send real emails.
   * - Missing, empty, or unrecognized APP_ENV fails closed.
   */
  function notifyIncomingDonation(tx, explicitEnv) {
    // 1. Strict Server-Side Environment Guard
    var rawEnv = explicitEnv || getConfigProperty(CONFIG.PROP_KEYS.APP_ENV);
    if (!rawEnv || typeof rawEnv !== 'string' || rawEnv.trim() === '') {
      Logger.log('Notification skipped: APP_ENV is missing or empty (fail-closed).');
      return { success: false, reason: 'FAIL_CLOSED_MISSING_ENV' };
    }

    var currentEnv = rawEnv.trim().toUpperCase();
    if (!CONFIG.ENVIRONMENTS[currentEnv]) {
      Logger.log('Notification skipped: Unknown APP_ENV "' + rawEnv + '" (fail-closed).');
      return { success: false, reason: 'FAIL_CLOSED_INVALID_ENV', environment: currentEnv };
    }

    if (currentEnv !== CONFIG.ENVIRONMENTS.PRODUCTION) {
      Logger.log('Notification skipped: Email delivery is strictly disabled in ' + currentEnv + ' environment. Only PRODUCTION may send operational emails.');
      return { success: false, reason: 'ENVIRONMENT_PROHIBITED', environment: currentEnv };
    }

    // 2. Additional Safeguard: Check MANAGEMENT_EMAILS
    var recipients = getConfigProperty(CONFIG.PROP_KEYS.MANAGEMENT_EMAILS);
    if (!recipients || typeof recipients !== 'string' || recipients.trim() === '') {
      Logger.log('Notification skipped: MANAGEMENT_EMAILS is empty.');
      return { success: false, reason: 'MANAGEMENT_EMAILS not configured' };
    }

    var nominalFormatted = formatRupiah(tx.amount);
    var waktuFormatted = formatIndonesianDateTime(tx.transaction_date);
    var safeDescription = maskSensitiveText(tx.description || 'Donasi Beasiswa', 200);
    var safeAccount = maskSensitiveText(tx.account_alias || '-', 60);

    var subject = '🔔 [DONASI BARU] ' + tx.bank + ' - ' + nominalFormatted + ' (' + safeDescription + ')';

    // Plain text version
    var plainBody = 
      'DONASI BARU DITERIMA\n' +
      'Pengelola Beasiswa Ikatan Alumni UPI\n' +
      '------------------------------------------------------------\n' +
      'Bank                : ' + tx.bank + '\n' +
      'Nominal             : ' + nominalFormatted + '\n' +
      'Keterangan          : ' + safeDescription + '\n' +
      'Waktu Transaksi     : ' + waktuFormatted + '\n' +
      'Rekening Tujuan     : ' + safeAccount + '\n' +
      'ID Transaksi        : ' + (tx.transaction_id || '-') + '\n' +
      'Status Verifikasi   : Belum Direkonsiliasi (UNVERIFIED)\n' +
      'Sumber Data         : ' + (tx.source || 'GMAIL_AUTO') + '\n' +
      '------------------------------------------------------------\n' +
      'CATATAN PENTING KEPADA BENDAHARA & PENGURUS:\n' +
      'Pemberitahuan ini dibuat secara otomatis dari notifikasi email perbankan.\n' +
      'Status transaksi saat ini adalah BELUM DIREKONSILIASI.\n' +
      'Bendahara tetap bertanggung jawab melakukan pencocokan berkala dengan\n' +
      'mutasi rekening koran resmi bank sebelum dana dialokasikan untuk beasiswa.\n\n' +
      'Sistem Monitoring Donasi IKA UPI\n';

    // HTML formatted version
    var htmlBody = 
      '<div style="font-family: -apple-system, BlinkMacSystemFont, \'Segoe UI\', Roboto, Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05);">' +
        // Header
        '<div style="background: linear-gradient(135deg, #00529C 0%, #003B70 100%); padding: 24px 28px; color: #ffffff;">' +
          '<div style="font-size: 12px; font-weight: 600; letter-spacing: 1px; text-transform: uppercase; opacity: 0.85;">Pengelola Beasiswa Ikatan Alumni UPI</div>' +
          '<h2 style="margin: 8px 0 0 0; font-size: 22px; font-weight: 700;">🔔 Donasi Baru Terdeteksi</h2>' +
        '</div>' +

        // Disclaimer Banner
        '<div style="background-color: #FEF3C7; border-left: 4px solid #F59E0B; padding: 14px 20px; margin: 20px 24px 10px 24px; border-radius: 4px;">' +
          '<div style="font-size: 13px; font-weight: 600; color: #92400E; margin-bottom: 2px;">⚠️ STATUS: BELUM DIREKONSILIASI (UNVERIFIED)</div>' +
          '<div style="font-size: 12px; color: #78350F; line-height: 1.4;">Data ini ditarik otomatis dari notifikasi email perbankan. Bendahara wajib mencocokkan dengan mutasi resmi rekening sebelum dana disahkan.</div>' +
        '</div>' +

        // Details Table
        '<div style="padding: 10px 24px 24px 24px;">' +
          '<table style="width: 100%; border-collapse: collapse; font-size: 14px; color: #334155;">' +
            '<tr style="border-bottom: 1px solid #f1f5f9;">' +
              '<td style="padding: 10px 0; color: #64748B; width: 38%;">Bank Penerima</td>' +
              '<td style="padding: 10px 0; font-weight: 600; color: #0F172A;">' + tx.bank + '</td>' +
            '</tr>' +
            '<tr style="border-bottom: 1px solid #f1f5f9;">' +
              '<td style="padding: 10px 0; color: #64748B;">Nominal Donasi</td>' +
              '<td style="padding: 10px 0; font-size: 18px; font-weight: 700; color: #059669;">' + nominalFormatted + '</td>' +
            '</tr>' +
            '<tr style="border-bottom: 1px solid #f1f5f9;">' +
              '<td style="padding: 10px 0; color: #64748B;">Keterangan / Berita</td>' +
              '<td style="padding: 10px 0; font-weight: 500; color: #0F172A;">' + safeDescription + '</td>' +
            '</tr>' +
            '<tr style="border-bottom: 1px solid #f1f5f9;">' +
              '<td style="padding: 10px 0; color: #64748B;">Waktu Transaksi</td>' +
              '<td style="padding: 10px 0; color: #0F172A;">' + waktuFormatted + '</td>' +
            '</tr>' +
            '<tr style="border-bottom: 1px solid #f1f5f9;">' +
              '<td style="padding: 10px 0; color: #64748B;">Rekening Tujuan</td>' +
              '<td style="padding: 10px 0; font-family: monospace; color: #0F172A;">' + safeAccount + '</td>' +
            '</tr>' +
            '<tr style="border-bottom: 1px solid #f1f5f9;">' +
              '<td style="padding: 10px 0; color: #64748B;">ID Transaksi</td>' +
              '<td style="padding: 10px 0; font-family: monospace; font-size: 12px; color: #475569;">' + (tx.transaction_id || '-') + '</td>' +
            '</tr>' +
            '<tr>' +
              '<td style="padding: 10px 0; color: #64748B;">Sumber Data</td>' +
              '<td style="padding: 10px 0; color: #0F172A;"><span style="display: inline-block; background-color: #E2E8F0; padding: 2px 8px; border-radius: 4px; font-size: 12px;">' + (tx.source || 'GMAIL_AUTO') + '</span></td>' +
            '</tr>' +
          '</table>' +
        '</div>' +

        // Footer
        '<div style="background-color: #F8FAFC; padding: 16px 24px; border-top: 1px solid #E2E8F0; font-size: 12px; color: #64748B; text-align: center;">' +
          'Sistem Monitoring & Transparansi Donasi — Tim IT Beasiswa IKA UPI<br>' +
          'Laporan ini dikirim secara otomatis tanpa memperlihatkan akses rekening perbankan.' +
        '</div>' +
      '</div>';

    try {
      MailApp.sendEmail({
        to: recipients,
        subject: subject,
        body: plainBody,
        htmlBody: htmlBody,
        name: 'Donasi IKA UPI Notifier'
      });
      Logger.log('Notification email sent for: ' + tx.transaction_id + ' to ' + recipients);
      return { success: true };
    } catch (err) {
      Logger.log('Error sending notification email: ' + err.message);
      return { success: false, error: err.message };
    }
  }

  /**
   * Experimental test-notification path (Milestone 3.5.4).
   *
   * Separate from operational notifications and opt-in by design:
   * - APP_ENV must be TEST or STAGING (PRODUCTION is prohibited here; operational
   *   notifications use notifyIncomingDonation instead).
   * - ENABLE_TEST_EMAIL_NOTIFICATIONS must be explicitly 'true'.
   * - TEST_NOTIFICATION_EMAIL must be configured and is the ONLY recipient.
   * - There is deliberately no recipient parameter: callers cannot override it.
   * - Body contains masked summary fields only.
   */
  function notifyTestTransactionSummary(tx, explicitEnv) {
    var rawEnv = explicitEnv || getConfigProperty(CONFIG.PROP_KEYS.APP_ENV);
    if (!rawEnv || typeof rawEnv !== 'string' || rawEnv.trim() === '') {
      Logger.log('Test notification skipped: APP_ENV is missing or empty (fail-closed).');
      return { success: false, reason: 'FAIL_CLOSED_MISSING_ENV' };
    }

    var currentEnv = rawEnv.trim().toUpperCase();
    if (!CONFIG.ENVIRONMENTS[currentEnv]) {
      Logger.log('Test notification skipped: Unknown APP_ENV "' + rawEnv + '" (fail-closed).');
      return { success: false, reason: 'FAIL_CLOSED_INVALID_ENV', environment: currentEnv };
    }

    if (currentEnv === CONFIG.ENVIRONMENTS.PRODUCTION) {
      Logger.log('Test notification skipped: test path is not allowed in PRODUCTION.');
      return { success: false, reason: 'ENVIRONMENT_PROHIBITED', environment: currentEnv };
    }

    if (currentEnv !== CONFIG.ENVIRONMENTS.TEST && currentEnv !== CONFIG.ENVIRONMENTS.STAGING) {
      Logger.log('Test notification skipped: environment not eligible.');
      return { success: false, reason: 'ENVIRONMENT_PROHIBITED', environment: currentEnv };
    }

    var enabledRaw = getConfigProperty(CONFIG.PROP_KEYS.ENABLE_TEST_EMAIL_NOTIFICATIONS);
    var enabled = String(enabledRaw === null || enabledRaw === undefined ? '' : enabledRaw).trim().toLowerCase();
    if (enabled !== 'true') {
      Logger.log('Test notification skipped: ENABLE_TEST_EMAIL_NOTIFICATIONS is not explicitly true.');
      return { success: false, reason: 'TEST_NOTIFICATIONS_DISABLED', environment: currentEnv };
    }

    var recipient = getConfigProperty(CONFIG.PROP_KEYS.TEST_NOTIFICATION_EMAIL);
    recipient = recipient ? String(recipient).trim() : '';
    if (!recipient) {
      Logger.log('Test notification skipped: TEST_NOTIFICATION_EMAIL is empty.');
      return { success: false, reason: 'TEST_NOTIFICATION_EMAIL not configured', environment: currentEnv };
    }
    // Single, fixed recipient only. Reject comma/semicolon lists to avoid
    // accidentally emailing multiple addresses.
    if (/[,;]/.test(recipient)) {
      Logger.log('Test notification skipped: TEST_NOTIFICATION_EMAIL must contain exactly one address.');
      return { success: false, reason: 'TEST_NOTIFICATION_EMAIL must be a single address', environment: currentEnv };
    }

    var safeBank = maskSensitiveText(tx.bank || 'UNKNOWN', 40);
    var safeDescription = maskSensitiveText(tx.description || '-', 160);
    var safeAccount = maskSensitiveText(tx.account_alias || '-', 60);
    var nominalFormatted = formatRupiah(tx.amount);
    var waktuFormatted = formatIndonesianDateTime(tx.transaction_date);

    var subject = '[TEST ' + currentEnv + '] Ringkasan Transaksi ' + safeBank + ' - ' + nominalFormatted;
    var plainBody =
      'RINGKASAN UJI NOTIFIKASI TRANSAKSI (EXPERIMENTAL)\n' +
      'Pengelola Beasiswa Ikatan Alumni UPI\n' +
      '------------------------------------------------------------\n' +
      'Lingkungan          : ' + currentEnv + '\n' +
      'Bank                : ' + safeBank + '\n' +
      'Tipe Transaksi      : ' + (tx.transaction_type || '-') + '\n' +
      'Kategori            : ' + (tx.transaction_category || '-') + '\n' +
      'Nominal             : ' + nominalFormatted + '\n' +
      'Keterangan (masked) : ' + safeDescription + '\n' +
      'Waktu Transaksi     : ' + waktuFormatted + '\n' +
      'Rekening (masked)   : ' + safeAccount + '\n' +
      'ID Transaksi        : ' + (tx.transaction_id || '-') + '\n' +
      '------------------------------------------------------------\n' +
      'Email ini hanya dikirim ke TEST_NOTIFICATION_EMAIL pada lingkungan uji.\n' +
      'Tidak ada data rekening lengkap, OTP, PIN, atau kredensial dalam pesan ini.\n\n' +
      'Sistem Monitoring Donasi IKA UPI\n';

    var htmlBody =
      '<div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;">' +
        '<div style="background: #00529C; color: #ffffff; padding: 18px 22px;">' +
          '<div style="font-size: 11px; letter-spacing: 1px; text-transform: uppercase; opacity: 0.85;">Pengelola Beasiswa IKA UPI</div>' +
          '<h2 style="margin: 6px 0 0 0; font-size: 19px;">[TEST ' + currentEnv + '] Ringkasan Transaksi</h2>' +
        '</div>' +
        '<div style="background-color: #FEF3C7; border-left: 4px solid #F59E0B; padding: 12px 18px; margin: 16px 20px; border-radius: 4px; font-size: 12px; color: #78350F;">' +
          'Notifikasi uji eksperimental. Bukan pemberitahuan donasi resmi. Data ditampilkan dalam bentuk termasking.' +
        '</div>' +
        '<table style="width: 100%; border-collapse: collapse; font-size: 13px; color: #334155; margin: 0 20px 18px 20px;">' +
          '<tr><td style="padding: 6px 0; color: #64748B; width: 42%;">Bank</td><td style="padding: 6px 0; font-weight: 600;">' + safeBank + '</td></tr>' +
          '<tr><td style="padding: 6px 0; color: #64748B;">Tipe</td><td style="padding: 6px 0;">' + (tx.transaction_type || '-') + '</td></tr>' +
          '<tr><td style="padding: 6px 0; color: #64748B;">Kategori</td><td style="padding: 6px 0;">' + (tx.transaction_category || '-') + '</td></tr>' +
          '<tr><td style="padding: 6px 0; color: #64748B;">Nominal</td><td style="padding: 6px 0; font-weight: 700; color: #059669;">' + nominalFormatted + '</td></tr>' +
          '<tr><td style="padding: 6px 0; color: #64748B;">Keterangan (masked)</td><td style="padding: 6px 0;">' + safeDescription + '</td></tr>' +
          '<tr><td style="padding: 6px 0; color: #64748B;">Waktu</td><td style="padding: 6px 0;">' + waktuFormatted + '</td></tr>' +
          '<tr><td style="padding: 6px 0; color: #64748B;">Rekening (masked)</td><td style="padding: 6px 0; font-family: monospace;">' + safeAccount + '</td></tr>' +
          '<tr><td style="padding: 6px 0; color: #64748B;">ID Transaksi</td><td style="padding: 6px 0; font-family: monospace; font-size: 12px;">' + (tx.transaction_id || '-') + '</td></tr>' +
        '</table>' +
        '<div style="background-color: #F8FAFC; padding: 12px 20px; border-top: 1px solid #E2E8F0; font-size: 11px; color: #64748B; text-align: center;">' +
          'Dikirim hanya ke TEST_NOTIFICATION_EMAIL pada lingkungan uji.' +
        '</div>' +
      '</div>';

    try {
      MailApp.sendEmail({
        to: recipient,
        subject: subject,
        body: plainBody,
        htmlBody: htmlBody,
        name: 'Donasi IKA UPI Test Notifier'
      });
      Logger.log('Test notification sent for: ' + tx.transaction_id + ' to configured TEST_NOTIFICATION_EMAIL');
      return { success: true, recipient: recipient, environment: currentEnv };
    } catch (err) {
      Logger.log('Error sending test notification email: ' + err.message);
      return { success: false, error: err.message };
    }
  }

  return {
    notifyIncomingDonation: notifyIncomingDonation,
    notifyTestTransactionSummary: notifyTestTransactionSummary,
    formatRupiah: formatRupiah,
    formatIndonesianDateTime: formatIndonesianDateTime
  };
})();

