# 🔍 Audit Sistem Saat Ini (Current System Audit)
**Platform Monitoring & Transparansi Beasiswa IKA UPI**  
*Tanggal Audit: 14 November 2026*  
*Status Pemeriksaan: Phase 1 — Foundation & Architecture Readiness*

---

## 1. Ringkasan Eksekutif Repositori

Sistem saat ini merupakan purwarupa operasional (*operational monitoring prototype*) yang dibangun untuk mengotomasi deteksi donasi beasiswa yang masuk melalui rekening bank tanpa konfirmasi manual donatur.

### Hasil Verifikasi Pengujian Otomatis Aktual (Automated Tests)
Berdasarkan eksekusi langsung perintah `npm test` pada repositori saat ini, hasil aktual pengujian adalah sebagai berikut:

```
> node tests/run_tests.js && node tests/test_deduplication.js && node tests/test_full_pipeline.js && node tests/verify_real_fixtures.js && node tests/test_donation_ui.js

======================================================
1. tests/run_tests.js            : 35 PASSED, 0 FAILED
2. tests/test_deduplication.js   :  6 PASSED, 0 FAILED
3. tests/test_full_pipeline.js   : 38 PASSED, 0 FAILED
4. tests/verify_real_fixtures.js :  0 REAL FIXTURES (6 Bank berstatus EXPERIMENTAL)
5. tests/test_donation_ui.js     : 53 PASSED, 0 FAILED
======================================================
TOTAL PENGUJIAN OTOMATIS: 132 TESTS PASSED, 0 FAILED
```
*Catatan Verifikasi:* Klaim 132 test **terbukti akurat** dan seluruh assertion berjalan dengan sukses tanpa kegagalan.

---

## 2. Struktur Repositori & Pemetaan Komponen

```text
donation-monitoring-system/
├── frontend/                     # UI Dashboard Eksisting (Vanilla JS)
│   ├── index.html                # Single-page dashboard (Overview, Donation, Ledger, Simulator, Settings)
│   ├── css/style.css             # Tema visual finansial perbankan
│   └── js/
│       ├── api.js                # Data access layer (Dual Mode: Live Apps Script / Local Simulation)
│       ├── app.js                # UI orchestration, state management, modal rekonsiliasi, CSV export
│       ├── charts.js             # Visualisasi Chart.js (Doughnut bank & Line harian)
│       ├── donation.js           # Formulir donasi/simulasi donatur dengan live confirmation guard
│       ├── mockData.js           # Data seed dan konfigurasi bank
│       └── simulator.js          # Webhook tester & sandbox parser email (11 template)
├── apps-script/                  # Backend Google Apps Script (V8 runtime)
│   ├── Config.gs                 # Master config, enum, isolated environments (TEST vs PROD)
│   ├── BankParsers.gs            # Modular parser 6 bank (BCA, Mandiri, BNI, BRI, BSI, Bank Jago)
│   ├── SpreadsheetService.gs     # Abstraksi database Sheets 4-tab & agregasi
│   ├── TransactionService.gs     # Validasi input, normalisasi, deduplikasi 2 lapis, logging
│   ├── GmailService.gs           # Pemindaian inbox Gmail & manajemen label persistent
│   ├── NotificationService.gs    # Template notifikasi email pengurus via MailApp
│   ├── WebhookService.gs         # Webhook handler & autentikasi secret key
│   ├── Code.gs                   # Entry point doGet, doPost, scheduled triggers
│   └── appsscript.json           # Manifest Apps Script (OAuth scopes & V8 runtime)
├── netlify/                      # Serverless Proxy Gateway
│   └── functions/
│       ├── api-proxy.js          # Proxy GET/POST untuk dasbor (Anti-CORS & Masking secret)
│       └── webhook-proxy.js      # Proxy POST untuk webhook transaksi
├── tests/                        # Automated test suites & test fixtures
│   ├── sample_bank_emails/       # Fixture email bank (synthetic/ & real/)
│   ├── run_tests.js              # Unit test parser bank & validasi (35 tests)
│   ├── test_deduplication.js     # Uji idempotensi & anti-duplikasi (6 tests)
│   ├── test_full_pipeline.js     # End-to-end integration pipeline (38 tests)
│   ├── verify_real_fixtures.js   # Audit kesiapan fixture asli perbankan
│   └── test_donation_ui.js       # Uji validasi formulir donasi UI (53 tests)
├── netlify.toml                  # Routing, header keamanan (X-Frame-Options, CSP, nosniff)
├── package.json                  # Script test runner Node.js
├── .env.example                  # Template konfigurasi environment
├── .gitignore                    # Berkas yang diabaikan Git
└── README.md                     # Dokumentasi sistem eksisting
```

---

## 3. Identifikasi Entry Points & Integrasi Eksternal

### A. Frontend Entry Points
* **Dashboard Utama (`frontend/index.html`)**: Memuat 5 tampilan tab:
  1. `#section-overview`: Kartu KPI eksekutif, grafik tren, ringkasan mutasi terbaru.
  2. `#section-donation`: Formulir donasi interaktif donatur (validasi nominal, metode transfer, pesan/doa).
  3. `#section-transactions`: Buku besar transaksi tabular, filter per bank/status, pencarian, dan rekonsiliasi.
  4. `#section-simulator`: Mesin simulasi webhook bank dan pengujian regex email.
  5. `#section-settings`: Konfigurasi endpoint backend, secret key, dan tabel kesiapan parser.
* **Komunikasi Backend (`frontend/js/api.js`)**:
  - Mengarahkan request ke Netlify Proxy (`/api/summary`, `/api/transactions`, `/api/verify`) jika mode `live`.
  - Menggunakan `localStorage` (`upi_donation_local_txs`) jika mode `demo`.

### B. Backend Entry Points (`apps-script/Code.gs`)
* `doGet(e)`:
  - `?action=ping`: Health check publik (status server, versi, timestamp).
  - `?action=public_stats`: Data agregat publik (tanpa data pribadi/rekening, tidak memerlukan secret).
  - `?action=summary`: Metrik KPI, rincian donasi per bank, tren harian (mewajibkan `WEBHOOK_SECRET_KEY`).
  - `?action=transactions`: Daftar transaksi dengan pagination & filter bank/status (mewajibkan `WEBHOOK_SECRET_KEY`).
* `doPost(e)`:
  - `?action=webhook` (default): Penerimaan notifikasi mutasi transaksi (mewajibkan `WEBHOOK_SECRET_KEY`).
  - `?action=verify` / `update_status`: Perubahan status rekonsiliasi oleh bendahara (mewajibkan `WEBHOOK_SECRET_KEY`).
  - `?action=test_parser`: Pengujian teks email mentah ke modul parser.
* `scheduledEmailCheck()`:
  - Time-driven trigger (berjalan otomatis setiap 10 menit via `ScriptApp.newTrigger`).
  - Menjalankan `GmailService.processBankEmails()` untuk memindai email notifikasi transaksi baru.

### C. Integrasi Eksternal
1. **GmailApp / Gmail API**: Pemindaian pesan masuk dengan query filter pengirim dan subjek perbankan.
2. **SpreadsheetApp**: Penyimpanan persisten multi-tab ke Google Spreadsheet.
3. **MailApp**: Pengiriman email ringkasan donasi masuk kepada jajaran pengurus (`MANAGEMENT_EMAILS`).
4. **Netlify Functions**: Bertindak sebagai *Reverse Proxy* untuk melindungi kredensial backend dan menyelesaikan kendala *Cross-Origin Resource Sharing (CORS)*.

---

## 4. Struktur Penyimpanan Data (Google Sheets Saat Ini)

Spreadsheet saat ini diinisialisasi melalui `SpreadsheetService.setupDatabase()` ke dalam 4 tab:

1. **Tab `Transactions` (Buku Besar Transaksi)**:
   - Kolom: `transaction_id`, `bank`, `transaction_date`, `received_at`, `transaction_type`, `amount`, `description`, `account_alias`, `source`, `verification_status`, `processing_status`, `source_message_id`.
2. **Tab `Bank Configuration` (Metadata Parser)**:
   - Kolom: `bank_name`, `sender_email`, `enabled`, `parser_version`, `parser_readiness`, `real_fixture_count`, `last_verified_at`.
3. **Tab `Daily Summary` (Agregasi Harian)**:
   - Kolom: `date`, `transaction_count`, `total_incoming`, `total_outgoing`, `net_amount`.
4. **Tab `Processing Logs` (Audit Trail Pemrosesan Email)**:
   - Kolom: `log_id`, `timestamp`, `environment`, `source_message_id`, `bank_detected`, `subject_sanitized`, `email_classification`, `decision_action`, `reason`, `execution_time_ms`.

---

## 5. Alur Pemrosesan Transaksi (End-to-End Pipeline)

### Alur Notifikasi Email Bank:
1. Bank mengirim email notifikasi transaksi ke email lembaga.
2. Time-driven trigger Apps Script memicu `scheduledEmailCheck()` setiap 10 menit.
3. `GmailService.processBankEmails()` membaca email unread yang sesuai query filter.
4. **Deduplikasi Tahap 1**: Memeriksa apakah `source_message_id` (Gmail Message ID) sudah ada di sheet. Jika ada, ditandai `DUPLICATE`, dilabeli `Duplicate`, dan dilewati.
5. **Klasifikasi Kontekstual (`BankParsers.parseBankEmail`)**:
   - Jika `NON_TRANSACTION` (promo/keamanan/OTP): Dicatat ke `Processing Logs` (aksi: `IGNORED`), dilabeli `Non-Transaction`. Tidak masuk tabel donasi.
   - Jika `TRANSACTION_FAILED`: Dicatat ke `Processing Logs` (aksi: `REJECTED`), dilabeli `Failed-Transactions`. Tidak masuk tabel donasi.
   - Jika `UNRECOGNIZED_FORMAT`: Dicatat ke `Transactions` dengan status `NEEDS_REVIEW`, dilabeli `Needs-Review`.
   - Jika `TRANSACTION_SUCCESS`: Lanjut ke validasi mutasi.
6. **Validasi & Normalisasi (`TransactionService.processTransaction`)**:
   - Validasi nama bank masuk daftar whitelist (`BRI`, `JAGO`, `BCA`, `MANDIRI`, `BNI`, `BSI`).
   - Validasi nominal angka positif (> 0) dan tipe mutasi (`CREDIT` / `DEBIT`).
   - Normalisasi nominal Rupiah dan tanggal ke format ISO 8601 (+07:00).
   - Penyamaran nomor rekening (`maskAccountNumber`).
7. **Deduplikasi Tahap 2**: Memeriksa `transaction_id` di tab `Transactions`.
8. **Penyimpanan & Notifikasi**:
   - Transaksi disimpan ke tab `Transactions`.
   - Tab `Daily Summary` diperbarui secara inkremental.
   - Log audit dicatat di tab `Processing Logs` (aksi: `RECORDED`).
   - Jika tipe mutasi adalah `CREDIT`, email notifikasi otomatis dikirim ke `MANAGEMENT_EMAILS`. Email transaksi `DEBIT` tidak memicu notifikasi.
   - Pesan Gmail ditandai read dan diberi label `Donasi-IKA-UPI/Processed`.

---

## 6. Evaluasi Autentikasi, Otorisasi, dan Keamanan Saat Ini

| Area | Kondisi Saat Ini | Catatan Kritis untuk Platform Baru |
|---|---|---|
| **Autentikasi Pengelola** | Menggunakan static shared-secret (`DASHBOARD_SECRET` & `WEBHOOK_SECRET_KEY`). | **Tidak ada akun pengguna individual**. Tidak ada sistem login berbasis identitas (Google Sign-In belum ada). |
| **Otorisasi (RBAC)** | Tidak ada pembagian hak akses (*single-tier*). Siapa pun yang memiliki secret key dapat memverifikasi/menolak transaksi. | Perlu pemisahan tegas antara peran **Admin**, **Treasurer**, **Executive**, dan **Donor**. |
| **Penyimpanan Kredensial** | Secret disimpan di `localStorage` peramban pengguna. | Sangat rentan terhadap XSS dan tidak aman untuk kontrol akses perbankan multi-pengguna. |
| **Data Pribadi (PII)** | Rekening sudah disamarkan (`BCA-1480***881`), endpoint `public_stats` bersih dari data pribadi. | Terdapat alamat email pribadi pengembang yang masih tertulis sebagai nilai *hardcoded default* di kode sumber. |
| **Isolasi Lingkungan** | Terisolasi ketat di sisi server antara `TEST` dan `PRODUCTION`. | Sudah sangat baik dan wajib dipertahankan untuk database platform baru. |

---

## 7. Kesimpulan Kesiapan (Readiness Verdict)

1. **Komponen yang Sangat Solid & Layak Dipertahankan**:
   - Pipeline pemrosesan mutasi 6 bank, regex normalisasi IDR, deduplikasi dua tingkat, dan pencatatan audit log tanpa PII.
   - Pola keamanan fail-closed pada endpoint proxy Netlify.
2. **Kelemahan Utama yang Menjadi Fokus Fase Selanjutnya**:
   - Belum memiliki sistem identitas pengguna (Google Sign-In).
   - Skema data masih berupa tabel spreadsheet datar (*flat table*), belum mendukung entitas program beasiswa, donatur terdaftar, relasi donasi multi-pembayaran, dan pencocokan transfer manual vs payment gateway.
   - Perlu refactoring arsitektur antarmuka menjadi **3 Portal Terpisah**: Donor Portal, Management Portal, dan Executive Portal.
