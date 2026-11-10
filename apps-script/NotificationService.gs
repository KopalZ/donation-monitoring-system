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
   */
  function notifyIncomingDonation(tx) {
    var recipients = getConfigProperty(CONFIG.PROP_KEYS.MANAGEMENT_EMAILS);
    if (!recipients) {
      Logger.log('Notification skipped: MANAGEMENT_EMAILS is empty.');
      return { success: false, reason: 'MANAGEMENT_EMAILS not configured' };
    }

    var nominalFormatted = formatRupiah(tx.amount);
    var waktuFormatted = formatIndonesianDateTime(tx.transaction_date);

    var subject = '🔔 [DONASI BARU] ' + tx.bank + ' - ' + nominalFormatted + ' (' + (tx.description || 'Donasi Beasiswa') + ')';

    // Plain text version
    var plainBody = 
      'DONASI BARU DITERIMA\n' +
      'Pengelola Beasiswa Ikatan Alumni UPI\n' +
      '------------------------------------------------------------\n' +
      'Bank                : ' + tx.bank + '\n' +
      'Nominal             : ' + nominalFormatted + '\n' +
      'Keterangan          : ' + (tx.description || '-') + '\n' +
      'Waktu Transaksi     : ' + waktuFormatted + '\n' +
      'Rekening Tujuan     : ' + (tx.account_alias || '-') + '\n' +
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
              '<td style="padding: 10px 0; font-weight: 500; color: #0F172A;">' + (tx.description || '-') + '</td>' +
            '</tr>' +
            '<tr style="border-bottom: 1px solid #f1f5f9;">' +
              '<td style="padding: 10px 0; color: #64748B;">Waktu Transaksi</td>' +
              '<td style="padding: 10px 0; color: #0F172A;">' + waktuFormatted + '</td>' +
            '</tr>' +
            '<tr style="border-bottom: 1px solid #f1f5f9;">' +
              '<td style="padding: 10px 0; color: #64748B;">Rekening Tujuan</td>' +
              '<td style="padding: 10px 0; font-family: monospace; color: #0F172A;">' + (tx.account_alias || '-') + '</td>' +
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

  return {
    notifyIncomingDonation: notifyIncomingDonation,
    formatRupiah: formatRupiah,
    formatIndonesianDateTime: formatIndonesianDateTime
  };
})();

