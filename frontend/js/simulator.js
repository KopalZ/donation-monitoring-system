/**
 * simulator.js - Interactive Webhook & Email Parsing Testing Console
 */

const Simulator = (function() {

  // Preset Webhook Payloads
  const PRESETS = {
    jago_500k: {
      bank: "Bank Jago",
      transaction_id: "JAGO-SIM-" + Math.floor(1000 + Math.random() * 9000),
      transaction_type: "CREDIT",
      amount: 500000,
      description: "DONASI BANTUAN PENDIDIKAN VIA BANK JAGO (SIMULASI)",
      transaction_date: new Date().toISOString()
    },
    bri_300k: {
      bank: "BRI",
      transaction_id: "BRI-SIM-" + Math.floor(1000 + Math.random() * 9000),
      transaction_type: "CREDIT",
      amount: 300000,
      description: "DONASI RUTIN BANTUAN PENDIDIKAN DARI HENDRA (BRI)",
      transaction_date: new Date().toISOString()
    },
    bca_500k: {
      bank: "BCA",
      transaction_id: "BCA-SIM-" + Math.floor(1000 + Math.random() * 9000),
      transaction_type: "CREDIT",
      amount: 500000,
      description: "DONASI DANA PENDIDIKAN KOMUNITAS PEDULI",
      transaction_date: new Date().toISOString()
    },
    mandiri_1250k: {
      bank: "Mandiri",
      transaction_id: "MDR-SIM-" + Math.floor(1000 + Math.random() * 9000),
      transaction_type: "CREDIT",
      amount: 1250000,
      description: "INFAQ BEASISWA PENDIDIKAN DARI AHMAD FAUZI",
      transaction_date: new Date().toISOString()
    },
    bni_750k: {
      bank: "BNI",
      transaction_id: "BNI-SIM-" + Math.floor(1000 + Math.random() * 9000),
      transaction_type: "CREDIT",
      amount: 750000,
      description: "BANTUAN UKT PELAJAR & MAHASISWA TINGKAT AKHIR",
      transaction_date: new Date().toISOString()
    },
    bsi_2000k: {
      bank: "BSI",
      transaction_id: "BSI-SIM-" + Math.floor(1000 + Math.random() * 9000),
      transaction_type: "CREDIT",
      amount: 2000000,
      description: "WAKAF TUNAI DAN BEASISWA ABADI ALUMNI",
      transaction_date: new Date().toISOString()
    },
    duplicate_test: {
      bank: "Bank Jago",
      transaction_id: "JAGO-20261110-001",
      transaction_type: "CREDIT",
      amount: 500000,
      description: "SIMULASI UJI DEDUPLIKASI IDEMPOTENSI",
      transaction_date: new Date().toISOString()
    },
    invalid_amount: {
      bank: "Bank Jago",
      transaction_id: "JAGO-INV-999",
      transaction_type: "CREDIT",
      amount: -100000,
      description: "UJI VALIDASI NOMINAL NEGATIF",
      transaction_date: new Date().toISOString()
    },
    unsupported_bank: {
      bank: "BANK_OVERSEAS_XYZ",
      transaction_id: "XYZ-999",
      transaction_type: "CREDIT",
      amount: 500000,
      description: "UJI VALIDASI BANK TIDAK DIDUKUNG",
      transaction_date: new Date().toISOString()
    }
  };

  // Sample Email Templates
  const EMAIL_TEMPLATES = {
    bca_credit: {
      sender: "e-rate@bca.co.id",
      subject: "Transaksi Rekening Tabungan BCA",
      body: `Yth. Pengelola Donasi Pendidikan,

Terima kasih telah menggunakan fasilitas e-Banking BCA.
Berikut rincian transaksi rekening Anda:

Nomor Rekening      : 1480-992-881
Nama Rekening       : PENGELOLA DONASI PENDIDIKAN
Tanggal & Waktu     : 10/11/2026 14:25:10 WIB
Jenis Transaksi     : CR (Dana Masuk)
Nominal             : Rp 500.000,00
Keterangan / Berita : DONASI BANTUAN PENDIDIKAN KOMUNITAS
Saldo Akhir         : Rp 45.500.000,00

PT Bank Central Asia Tbk`
    },
    mandiri_credit: {
      sender: "noreply@bankmandiri.co.id",
      subject: "Pemberitahuan Transaksi Rekening Mandiri",
      body: `Kepada Yth. PENGELOLA DONASI PENDIDIKAN,

Pemberitahuan transaksi pada rekening Bank Mandiri Anda:

Nomor Rekening    : 131-00-1928374-5
Waktu Transaksi   : 10-11-2026 15:10:22 WIB
Tipe Transaksi    : Kredit (CR)
Nominal           : IDR 1.250.000,00
Uraian / Catatan  : INFAQ BEASISWA DARI AHMAD FAUZI
Nomor Referensi   : MANDIRI-TRX-20261110-8841

Terima kasih telah menggunakan layanan Mandiri.`
    },
    bni_credit: {
      sender: "notifikasi@bni.co.id",
      subject: "Notifikasi Transaksi Rekening BNI",
      body: `Yth. Nasabah BNI,

Kami informasikan adanya transaksi pada rekening BNI Anda dengan rincian sbb:

No. Rekening     : 023-8819-201
Nama             : PENGELOLA DONASI PENDIDIKAN
Tgl/Jam          : 10 Nov 2026 16:45:00 WIB
Jenis Mutasi     : Transfer Masuk (CR)
Jumlah           : Rp 750.000,00
Berita Transaksi : BANTUAN BIAYA PENDIDIKAN PELAJAR
No. Transaksi    : BNI-20261110-0921

PT Bank Negara Indonesia (Persero) Tbk.`
    },
    jago_credit: {
      sender: "notifikasi@bankjago.id",
      subject: "Kamu menerima uang Rp 500.000 dari KOMUNITAS PEDULI",
      body: `[SYNTHETIC]
Hai Pengelola Donasi Pendidikan,

Kabar baik! Ada uang masuk ke Kantong Utama kamu:

Jumlah Uang      : Rp 500.000
Dari             : KOMUNITAS PEDULI PENDIDIKAN
Kantong Tujuan   : Kantong Utama (1021-9920-881)
Waktu Transaksi  : 10/11/2026 14:15:00 WIB
Catatan          : Donasi Beasiswa Pendidikan Periode November
No. Referensi    : JAGO-TRX-20261110-8841

PT Bank Jago Tbk berizin dan diawasi oleh OJK.`
    },
    jago_debit: {
      sender: "notifikasi@bankjago.id",
      subject: "Transfer penyaluran bantuan pendidikan berhasil",
      body: `[SYNTHETIC]
Hai Pengelola Donasi Pendidikan,

Transfer uang kamu telah berhasil diproses:

Tipe Transaksi   : Uang Keluar (Debit)
Jumlah Uang      : Rp 1.500.000
Dari Kantong     : Kantong Pendidikan (1021-9920-881)
Waktu Transaksi  : 10/11/2026 10:30:00 WIB
Catatan          : Penyaluran Bantuan SPP Pelajar Semester 5
ID Transaksi     : JAGO-OUT-20261110-1030

PT Bank Jago Tbk`
    },
    jago_failed: {
      sender: "notifikasi@bankjago.id",
      subject: "Transaksi gagal diproses",
      body: `[SYNTHETIC]
Hai Pengelola Donasi Pendidikan,

Status Transaksi : Gagal
Jumlah           : Rp 500.000
Alasan           : Saldo kamu tidak cukup atau rekening tujuan tidak aktif
Waktu Transaksi  : 10/11/2026 11:00:00 WIB

Silakan periksa saldo dan coba kembali.
PT Bank Jago Tbk`
    },
    bri_credit: {
      sender: "brimo@bri.co.id",
      subject: "Notifikasi Transaksi BRImo",
      body: `[SYNTHETIC]
Halo Pengelola Donasi Pendidikan,

Transaksi rekening BRI Anda telah berhasil:

No. Rekening : 0012-01-098765-50-2
Waktu        : 10/11/2026 17:30:15 WIB
Tipe         : Transaksi Masuk (Credit)
Nominal      : Rp 300.000,00
Keterangan   : DONASI BULANAN BANTUAN PENDIDIKAN DARI HENDRA
No. Ref      : BRI-8829102931

Bank BRI melayani dengan setulus hati.`
    },
    bri_failed: {
      sender: "brimo@bri.co.id",
      subject: "Transaksi gagal diproses",
      body: `[SYNTHETIC]
Halo Pengelola Donasi Pendidikan,

Status Transaksi : Gagal
Jenis Mutasi     : Transfer
Nominal          : Rp 750.000,00
Keterangan       : Transaksi tidak dapat diproses karena gangguan jaringan bank tujuan
Waktu            : 10/11/2026 12:45:00 WIB

Bank BRI melayani dengan setulus hati.`
    },
    bsi_credit: {
      sender: "notifikasi@bsi.co.id",
      subject: "Notifikasi Transaksi BSI Mobile",
      body: `Assalamu'alaikum Wr. Wb.
Yth. PENGELOLA DONASI PENDIDIKAN,

Transaksi rekening BSI Anda telah berhasil diproses:

No. Rekening : 7192837465
Waktu        : 10/11/2026 18:05:00 WIB
Mutasi       : Dana Masuk / Inflow (CR)
Nominal      : Rp 2.000.000,00
Berita       : WAKAF TUNAI DAN BANTUAN PENDIDIKAN
No. Ref      : BSI-TRX-20261110-3321

Wassalamu'alaikum Wr. Wb.
PT Bank Syariah Indonesia Tbk`
    },
    bca_debit: {
      sender: "e-rate@bca.co.id",
      subject: "Transaksi Rekening Tabungan BCA (Debit)",
      body: `Yth. Pengelola Donasi Pendidikan,

Berikut rincian transaksi rekening Anda:
Nomor Rekening      : 1480-992-881
Nama Rekening       : PENGELOLA DONASI PENDIDIKAN
Tanggal & Waktu     : 10/11/2026 11:00:00 WIB
Jenis Transaksi     : DB (Dana Keluar)
Nominal             : Rp 1.500.000,00
Keterangan / Berita : PENYALURAN BANTUAN PENDIDIKAN PENERIMA B
Saldo Akhir         : Rp 44.000.000,00

PT Bank Central Asia Tbk`
    },
    unknown_format: {
      sender: "promo@merchant.com",
      subject: "Promo Diskon Spesial Hari Pahlawan 50%",
      body: `Halo Nasabah Terhormat,

Nikmati cashback hingga Rp 100.000 untuk transaksi belanja di merchant favorit Anda akhir pekan ini! Gunakan kartu debit Anda sekarang juga. Promo berlaku hingga akhir bulan.

Salam hangat,
Customer Relations`
    }
  };

  /**
   * Client-side Parser Engine (Mirror of BankParsers.gs for live testing)
   */
  function clientParseIndonesianAmount(str) {
    if (!str) return 0;
    let clean = String(str).replace(/^(Rp\.?|IDR)\s*/i, '').trim();
    if (clean.includes('.') && clean.includes(',')) {
      if (clean.indexOf('.') < clean.indexOf(',')) {
        clean = clean.replace(/\./g, '').replace(',', '.');
      } else {
        clean = clean.replace(/,/g, '');
      }
    } else if (clean.includes('.') && !clean.includes(',')) {
      const parts = clean.split('.');
      if (parts.length > 2 || (parts[1] && parts[1].length === 3)) {
        clean = clean.replace(/\./g, '');
      }
    } else if (clean.includes(',') && !clean.includes('.')) {
      const parts = clean.split(',');
      if (parts[1] && parts[1].length === 3) {
        clean = clean.replace(/,/g, '');
      } else {
        clean = clean.replace(',', '.');
      }
    }
    const num = parseFloat(clean);
    return isNaN(num) ? 0 : num;
  }

  function clientParseBankEmail(sender, subject, body) {
    const s = (sender || '').toLowerCase();
    const sub = (subject || '').toLowerCase();
    const b = (body || '').toLowerCase();

    let bank = 'UNKNOWN';
    if (s.includes('jago') || sub.includes('jago') || b.includes('bank jago') || b.includes('kantong')) bank = 'Bank Jago';
    else if (s.includes('bri') || sub.includes('bri') || b.includes('bank rakyat indonesia') || sub.includes('brimo')) bank = 'BRI';
    else if (s.includes('bca') || sub.includes('bca') || b.includes('bank central asia')) bank = 'BCA';
    else if (s.includes('mandiri') || sub.includes('mandiri') || b.includes('bank mandiri')) bank = 'Mandiri';
    else if (s.includes('bni') || sub.includes('bni') || b.includes('bank negara indonesia')) bank = 'BNI';
    else if (s.includes('bsi') || sub.includes('bsi') || b.includes('bank syariah indonesia')) bank = 'BSI';

    if (bank === 'UNKNOWN') {
      return {
        bank: 'UNKNOWN',
        status: 'NEEDS_REVIEW',
        reason: 'Pengirim atau format notifikasi bank tidak dikenali. Ditandai NEEDS_REVIEW agar tidak menciptakan data fiktif.'
      };
    }

    // Check Non-transaction
    if (/(promo|diskon|cashback|voucher|kode otp|verifikasi)/i.test(sub) && !/(rincian|nominal|mutasi|uang masuk|jumlah)/i.test(b)) {
      return {
        bank: bank,
        status: 'IGNORED',
        classification: 'NON_TRANSACTION',
        reason: 'Email non-transaksi (promo/keamanan/info akun). Diabaikan dan tidak dimasukkan ke dalam pembukuan donasi.'
      };
    }

    // Check Failed Transaction
    if (/(status\s*transaksi\s*[:]\s*(?:gagal|dibatalkan)|transaksi\s*gagal|saldo\s*kamu\s*tidak\s*cukup)/i.test(b) || /transaksi\s*gagal/i.test(sub)) {
      return {
        bank: bank,
        status: 'FAILED',
        classification: 'TRANSACTION_FAILED',
        reason: 'Transaksi berstatus GAGAL menurut mutasi bank. Ditolak dan tidak dihitung sebagai kredit donasi.'
      };
    }

    // Determine Credit vs Debit
    let isCredit = /CR|Dana Masuk|Kredit|Masuk|Inflow|Transfer Masuk/i.test(body);
    let isDebit = /DB|Dana Keluar|Debet|Keluar|Outflow|Transfer Keluar/i.test(body);

    const typeMatch = body.match(/(?:Jenis\s*Transaksi|Tipe\s*Transaksi|Jenis\s*Mutasi|Mutasi|Tipe)\s*[:]\s*([^\r\n]+)/i);
    if (typeMatch) {
      if (/CR|Masuk|Kredit|Inflow/i.test(typeMatch[1])) { isCredit = true; isDebit = false; }
      else if (/DB|Keluar|Debet|Debit|Outflow/i.test(typeMatch[1])) { isDebit = true; isCredit = false; }
    }

    const txType = isDebit ? 'DEBIT' : 'CREDIT';

    // Amount
    const amtMatch = body.match(/(?:Nominal|Jumlah)\s*[:]\s*([^\r\n]+)/i);
    const amount = amtMatch ? clientParseIndonesianAmount(amtMatch[1]) : 0;

    // Account
    const accMatch = body.match(/(?:Nomor\s*Rekening|No\.?\s*Rekening|Rekening\s*Tujuan\/Asal)\s*[:]\s*([^\r\n]+)/i);
    const rawAcc = accMatch ? accMatch[1].trim() : '';
    const digits = rawAcc.replace(/[^0-9]/g, '');
    const maskedAcc = digits.length > 4 ? `${bank}-${digits.substring(0, 4)}***${digits.substring(digits.length - 3)}` : `${bank}-ACC`;

    // Date
    const dateMatch = body.match(/(?:Tanggal\s*(?:&|dan)?\s*Waktu|Waktu\s*Transaksi|Tgl\/Jam|Waktu|Tanggal)\s*[:]\s*([^\r\n]+)/i);
    const rawDate = dateMatch ? dateMatch[1].trim() : new Date().toISOString();

    // Description
    const descMatch = body.match(/(?:Keterangan\s*\/\s*Berita|Berita\s*Transaksi|Uraian\s*\/\s*Catatan|Keterangan|Berita|Catatan)\s*[:]\s*([^\r\n]+)/i);
    const description = descMatch ? descMatch[1].trim() : `Donasi Rekening ${bank}`;

    if (amount <= 0) {
      return {
        bank: bank,
        status: 'NEEDS_REVIEW',
        reason: 'Tidak berhasil menemukan nilai nominal valid dari teks notifikasi. Ditandai NEEDS_REVIEW.'
      };
    }

    return {
      bank: bank,
      transaction_id: `${bank}-SIM-${Math.floor(1000 + Math.random() * 9000)}`,
      transaction_date: rawDate,
      transaction_type: txType,
      amount: amount,
      description: description,
      account_alias: maskedAcc,
      status: 'UNVERIFIED',
      processing_status: 'PROCESSED'
    };
  }

  return {
    PRESETS,
    EMAIL_TEMPLATES,
    clientParseBankEmail
  };
})();

