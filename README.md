# 🎓 Sistem Monitoring & Transparansi Donasi — Beasiswa IKA UPI

> **Solusi Pemantauan Finansial Real-Time & Transparansi Donasi Beasiswa Alumni Universitas Pendidikan Indonesia (IKA UPI)**  
> Mengintegrasikan parsing otomatis email notifikasi 6 bank nasional (BCA, Mandiri, BNI, BRI, BSI, Bank Jago), Google Sheets sebagai database transparan, dan Dashboard Eksekutif Netlify tanpa mengekspos kredensial perbankan.

---

## 📑 Daftar Isi

1. [Ringkasan Proyek](#1-ringkasan-proyek)
2. [Arsitektur & Alur Data (Data Pipeline)](#2-arsitektur--alur-data-data-pipeline)
3. [Teknologi yang Digunakan (Tech Stack)](#3-teknologi-yang-digunakan-tech-stack)
4. [Struktur Direktori Proyek](#4-struktur-direktori-proyek)
5. [Panduan Setup Google Sheets](#5-panduan-setup-google-sheets)
6. [Panduan Otorisasi Gmail & Google Workspace](#6-panduan-otorisasi-gmail--google-workspace)
7. [Panduan Deployment Google Apps Script](#7-panduan-deployment-google-apps-script)
8. [Konfigurasi Trigger Otomatis (Time-Driven Trigger)](#8-konfigurasi-trigger-otomatis-time-driven-trigger)
9. [Panduan Deployment ke Netlify](#9-panduan-deployment-ke-netlify)
10. [Pengujian Webhook & Simulator Interaktif](#10-pengujian-webhook--simulator-interaktif)
11. [Troubleshooting & Solusi Masalah Umum](#11-troubleshooting--solusi-masalah-umum)
12. [Prinsip Keamanan Finansial & Batasan Sistem](#12-prinsip-keamanan-finansial--batasan-sistem)
13. [Roadmap Pengembangan Masa Depan](#13-roadmap-pengembangan-masa-depan)

---

## 1. Ringkasan Proyek

Pengelola Beasiswa Ikatan Alumni Universitas Pendidikan Indonesia (IKA UPI) menerima amanah donasi dan infaq pendidikan dari ribuan alumni melalui berbagai kanal perbankan utama Indonesia:
- **Bank Central Asia (BCA)**
- **Bank Mandiri**
- **Bank Negara Indonesia (BNI)**
- **Bank Rakyat Indonesia (BRI)**
- **Bank Syariah Indonesia (BSI)**
- **Bank Jago**

### Masalah Operasional yang Diselesaikan
* **Tanpa Konfirmasi Pembayaran**: Sebagian besar donatur langsung mentransfer dana tanpa mengirimkan bukti transfer manual ke admin.
* **Bottleneck Bendahara**: Hanya Bendahara yang memegang akses rekening bank (mobile banking/token). Pimpinan organisasi, dewan pengawas, dan divisi beasiswa harus terus-menerus menanyakan mutasi rekening.
* **Keterlambatan Pelaporan**: Data donasi terlambat direkapitulasi sehingga mahasiswa penerima beasiswa terhambat proses verifikasinya.

### Solusi Sistem
Sistem ini membaca email notifikasi transaksi resmi dari bank ke inbox Gmail lembaga, mengekstrak data nominal donasi, mendeteksi jenis mutasi (Kredit/Debet), melakukan deduplikasi persisten, mencatatnya ke Google Sheets secara otomatis, memberi notifikasi email instan kepada pengurus, dan menyajikannya dalam **Dashboard Interaktif Netlify** berstandar keamanan tinggi tanpa pernah memberikan akses akun bank kepada pihak luar.

---

## 2. Arsitektur & Alur Data (Data Pipeline)

```text
┌────────────────────────────────────────────────────────────────┐
│               SUMBER NOTIFIKASI PERBANKAN                      │
│     (BCA, Mandiri, BNI, BRI, BSI, Bank Jago, atau Webhook)    │
└───────────────────────────────┬────────────────────────────────┘
                                │
                                ▼
┌────────────────────────────────────────────────────────────────┐
│                          GMAIL INBOX                           │
│           (Akun Google Workspace Resmi Beasiswa IKA UPI)       │
└───────────────────────────────┬────────────────────────────────┘
                                │ (Trigger setiap 10 menit)
                                ▼
┌────────────────────────────────────────────────────────────────┐
│                      GOOGLE APPS SCRIPT                        │
│ 1. Identifikasi Bank Pengirim (Whitelist sender & subject)     │
│ 2. Ekstraksi Data (parseBCAEmail, parseMandiriEmail, dll)      │
│ 3. Deteksi Kredit (Masuk) vs Debet (Penyaluran Beasiswa)       │
│ 4. Normalisasi Mata Uang (IDR) & Format Tanggal ISO            │
│ 5. Validasi & Deduplikasi Persisten (Cek ID & MessageId)       │
│ 6. Penanganan Unknown Format -> Tandai NEEDS_REVIEW            │
└───────────────┬────────────────────────────────┬───────────────┘
                │                                │
                ▼                                ▼
┌───────────────────────────────┐ ┌──────────────────────────────┐
│        GOOGLE SHEETS          │ │    NOTIFIKASI PENGURUS       │
│ • Tab Transactions            │ │ • Email otomatis ke CEO &    │
│ • Tab Bank Configuration      │ │   Bendahara                  │
│ • Tab Daily Summary           │ │ • Status: UNVERIFIED         │
└───────────────┬───────────────┘ │   (Wajib Rekonsiliasi)       │
                │                 └──────────────────────────────┘
                ▼
┌────────────────────────────────────────────────────────────────┐
│                     NETLIFY DASHBOARD                          │
│ 1. Executive KPI Cards (Total Terkumpul, Hari Ini, Audit)      │
│ 2. Grafik Tren Donasi & Sebaran Bank (Chart.js)                │
│ 3. Buku Besar Transaksi & Filter Interaktif (Bank, Status)     │
│ 4. Alat Rekonsiliasi Status Transaksi                          │
│ 5. Fitur Ekspor Laporan Finansial CSV                          │
│ 6. Simulator Webhook & Sandbox Parser Email                    │
└────────────────────────────────────────────────────────────────┘
```

---

## 3. Teknologi yang Digunakan (Tech Stack)

* **Frontend Dashboard**:
  - HTML5 Semantik, CSS3 Modern (CSS Custom Properties, Glassmorphism, Responsive Grid/Flexbox).
  - JavaScript ES6+ (Native Modules, Fetch API, LocalStorage State Management).
  - **Chart.js v4.4** untuk visualisasi analitik eksekutif.
  - Tipografi bersih berstandar perbankan menggunakan font **Inter**.
* **Backend Serverless**:
  - **Google Apps Script (GAS)**: `doGet(e)` dan `doPost(e)` Web App.
  - Integrasi native `GmailApp` dan `SpreadsheetApp`.
  - Notifikasi email otomatis via `MailApp`.
  - Keamanan konfigurasi dengan `PropertiesService`.
* **Database & Penyimpanan**:
  - **Google Sheets** (Spreadsheet multi-tab terstruktur sebagai database relasional ringan).
* **Hosting & Proxy**:
  - **Netlify**: Deployment statis dengan **Netlify Serverless Functions** (`api-proxy.js` & `webhook-proxy.js`) untuk perlindungan token dan mengatasi CORS.

---

## 4. Struktur Direktori Proyek

```text
donation-monitoring-system/
├── frontend/                     # Frontend Web Dashboard (Netlify Publish Dir)
│   ├── index.html                # Tampilan Dashboard Utama, Simulator, & Buku Besar
│   ├── css/
│   │   └── style.css             # Desain Antarmuka Finansial Modern (Biru-Hijau)
│   ├── js/
│   │   ├── mockData.js           # Dataset Awal untuk Pengujian & Demo Cepat
│   │   ├── api.js                # Layer Komunikasi Data (Dual-Mode: Live / Demo)
│   │   ├── charts.js             # Visualisasi Chart.js (Doughnut Bank & Tren Harian)
│   │   ├── simulator.js          # Mesin Uji Coba Webhook & Parser Email
│   │   └── app.js                # Kontroller Utama, Filter, Modal Rekonsiliasi, CSV
│   └── assets/                   # Asset Logo & Ikon
├── apps-script/                  # Backend Google Apps Script Source Code
│   ├── Config.gs                 # Konfigurasi Global, Whitelist Bank, Enum Status
│   ├── SpreadsheetService.gs     # Operasi CRUD Database Sheets & Agregasi Finansial
│   ├── BankParsers.gs            # Parser Spesifik 6 Bank (BCA, Mandiri, BNI, BRI, BSI, Bank Jago)
│   ├── ProgramService.gs         # Katalog Program Beasiswa & Daftar Donatur Terfilter
│   ├── DonationOrderService.gs   # Inisialisasi Order Donasi & Kode Pembayaran Unik
│   ├── TransactionService.gs     # Validasi Input, Normalisasi, & Deduplikasi
│   ├── GmailService.gs           # Pemindaian Inbox Gmail & Manajemen Label
│   ├── NotificationService.gs    # Template Email Notifikasi Pengurus
│   ├── WebhookService.gs         # Handler POST Webhook Bank & Autentikasi
│   ├── Code.gs                   # Entry Point doGet, doPost, & Triggers
│   └── appsscript.json           # Manifest Google Apps Script & OAuth Scopes
├── netlify/                      # Konfigurasi Serverless Netlify
│   └── functions/
│       ├── api-proxy.js          # Proxy GET Dashboard (Anti-CORS & Secret Masking)
│       └── webhook-proxy.js      # Proxy POST Webhook Bank
├── tests/                        # Test Suite Otomatis & Sampel Data (8 Runner, 396 Tests)
│   ├── sample_bank_emails/       # Fixture Email Transaksi (Sintetis & Template)
│   ├── sample_transactions.json  # Data Riwayat Transaksi Acuan
│   ├── run_tests.js              # Unit Test Parser & Validasi (35 Test Cases)
│   ├── test_deduplication.js     # Uji Idempotensi & Anti-Duplikasi (6 Test Cases)
│   ├── test_full_pipeline.js     # Integrasi Pipeline End-to-End (38 Test Cases)
│   ├── verify_real_fixtures.js   # Audit Kesiapan Parser Fixture Asli (6 Bank Checks, informatif)
│   ├── test_donation_ui.js       # Pengujian UI Donasi & Validasi Input (53 Test Cases)
│   ├── test_milestone_2_1.js     # Extended Schema & Service Layer (118 Test Cases)
│   ├── test_program_service.js   # Katalog Program & Privasi Donatur (32 Test Cases)
│   └── test_donation_order_service.js # Order Donasi & Financial Fail-Closed (114 Test Cases)
├── docs/                         # Dokumentasi Arsitektur, Skema Data & Keamanan
│   └── product/                  # Data Model, Roadmap, Role Matrix, Security Review
├── netlify.toml                  # Konfigurasi Build & Header Keamanan Netlify
├── package.json                  # Script Pengujian Otomatis Node.js
├── .env.example                  # Template Variabel Lingkungan
├── .gitignore                    # Berkas yang Diabaikan Git
└── README.md                     # Panduan Lengkap dalam Bahasa Indonesia
```

---

## 5. Panduan Setup Google Sheets

Sistem membutuhkan satu file Google Spreadsheet **TEST** yang berfungsi sebagai basis data. Jangan gunakan spreadsheet produksi untuk demonstrasi.

### Langkah Inisialisasi:
1. Buat Google Spreadsheet baru di Google Drive Anda (beri nama misalnya: `Database Donasi Beasiswa IKA UPI - TEST`).
2. Salin **Spreadsheet ID** dari URL browser:
   `https://docs.google.com/spreadsheets/d/`**`1XXXXXXXXXXXXXXXXXXXXXXXXXXXXX`**`/edit`
3. Simpan ID tersebut di Script Properties sebagai `SPREADSHEET_ID_TEST` dan set `APP_ENV=TEST`. TEST tidak memiliki fallback ke spreadsheet produksi.
4. Sistem menyediakan fungsi inisialisasi otomatis (`setupSpreadsheet()`) di `Code.gs` yang akan membuat dan memformat 4 tab berikut secara otomatis:

### Struktur Tab & Kolom:

#### Tab 1: `Transactions`
Menampung seluruh riwayat transaksi perbankan.
| Kolom | Nama Field | Tipe Data | Keterangan |
|---|---|---|---|
| A | `transaction_id` | String | ID unik (contoh: `BCA-20261110-001`) |
| B | `bank` | String | Bank asal (`BCA`, `Mandiri`, `BNI`, `BRI`, `BSI`, `Bank Jago`) |
| C | `transaction_date` | ISO Date | Waktu transaksi dilakukan menurut bank |
| D | `received_at` | ISO Date | Waktu transaksi dicatat oleh sistem |
| E | `transaction_type` | Enum | `CREDIT` (Dana Masuk) atau `DEBIT` (Penyaluran) |
| F | `amount` | Number (IDR) | Nilai nominal rupiah |
| G | `description` | String | Berita acara atau keterangan transfer donatur |
| H | `account_alias` | String | Nomor rekening disamarkan (contoh: `BCA-1480***881`) |
| I | `source` | Enum | `GMAIL_AUTO`, `WEBHOOK_SIMULATION`, `BANK_API` |
| J | `verification_status`| Enum | `UNVERIFIED`, `VERIFIED`, `NEEDS_REVIEW`, `REJECTED` |
| K | `processing_status` | Enum | `PROCESSED`, `DUPLICATE`, `FAILED`, `NEEDS_REVIEW` |
| L | `source_message_id` | String | ID Pesan Gmail unik untuk mencegah duplikasi |

#### Tab 2: `Bank Configuration`
Daftar pengirim resmi dan status parser perbankan.
| Kolom | Nama Field | Contoh Nilai |
|---|---|---|
| A | `bank_name` | `BCA`, `Mandiri`, `BNI`, `BRI`, `BSI`, `Bank Jago` |
| B | `sender_email` | `e-rate@bca.co.id, informasi@klikbca.com` |
| C | `enabled` | `TRUE` |
| D | `parser_version` | `1.0.0` |

#### Tab 3: `Daily Summary`
Agregasi harian untuk kecepatan rendering grafik tanpa membebani pembacaan tabel transaksi besar.
| Kolom | Nama Field | Keterangan |
|---|---|---|
| A | `date` | Format `YYYY-MM-DD` |
| B | `transaction_count` | Jumlah frekuensi transaksi pada tanggal tersebut |
| C | `total_incoming` | Total dana donasi masuk (Kredit) dalam Rupiah |
| D | `total_outgoing` | Total dana keluar/penyaluran (Debet) dalam Rupiah |
| E | `net_amount` | Selisih kas bersih harian (`incoming - outgoing`) |

#### Tab 4: `Processing Logs`
Audit trail pemrosesan email tanpa menyimpan data pribadi mentah.

### Struktur Tab Relasional Program & Donasi (Milestone 2.1 Extended Database)
Dibuat otomatis melalui fungsi `setupExtendedDatabase()`:

#### Tab 5: `ScholarshipPrograms`
Daftar program beasiswa, target nominal, periode, dan status (`ACTIVE`, `COMPLETED`, `ARCHIVED`).
Kolom: `id`, `name`, `slug`, `category`, `description`, `target_amount`, `start_date`, `end_date`, `is_active`, `status`, `created_at`, `updated_at`.

#### Tab 6: `Donors`
Profil donatur terenkapsulasi dengan privasi dan dukungan status anonim.
Kolom: `id`, `user_id`, `full_name`, `email`, `phone`, `is_alumni`, `alumni_faculty`, `alumni_graduation_year`, `student_id_number`, `is_anonymous`, `claim_status`, `created_at`, `updated_at`.

#### Tab 7: `Donations`
Catatan transaksi donasi dengan penelusuran status, kode unik, dan nilai aktual diterima serta refund.
Kolom: `id`, `donation_number`, `idempotency_key`, `donor_id`, `program_id`, `target_amount`, `unique_code`, `total_amount`, `actual_received_amount`, `refunded_amount`, `paid_at`, `refunded_at`, `message_doa`, `is_message_public`, `message_moderation_status`, `is_anonymous`, `status`, `created_at`, `updated_at`.

#### Tab 8: `Payments`
Lifecycle pembayaran, metode transfer, masa berlaku kode unik, dan status rekonsiliasi.
Kolom: `id`, `donation_id`, `payment_number`, `idempotency_key`, `method_type`, `channel_code`, `amount`, `paid_amount`, `refunded_amount`, `status`, `external_reference_id`, `payment_instruction_url`, `reconciliation_decision`, `match_confidence_score`, `expires_at`, `grace_period_expires_at`, `paid_at`, `refunded_at`, `created_at`, `updated_at`.

#### Tab 9: `AuditLogs`
Audit trail akuntabilitas finansial dan pencatatan kompensasi idempotensi.
Kolom: `log_id`, `timestamp`, `event_type`, `entity_type`, `entity_id`, `actor_type`, `actor_id`, `previous_state`, `new_state`, `reason`, `ip_address`, `user_agent`.

---

## 6. Panduan Otorisasi Gmail & Google Workspace

Agar Google Apps Script dapat memindai email notifikasi transaksi perbankan:

1. Pastikan akun Google yang digunakan adalah akun resmi organisasi yang didaftarkan untuk menerima e-statement atau notifikasi transaksi dari bank.
2. Saat pertama kali menjalankan fungsi di Google Apps Script (misalnya saat mengeksekusi `setupSpreadsheet` atau `scheduledEmailCheck`), Google akan memunculkan dialog **Authorization Required**.
3. Klik **Review Permissions** -> Pilih akun Google Anda.
4. Klik **Advanced** -> Klik **Go to Donation Monitoring System (unsafe)** (karena skrip ini adalah skrip internal buatan sendiri yang belum diverifikasi Google Public Marketplace).
5. Klik **Allow** untuk memberikan izin akses:
   - Membaca dan mengelola pesan Gmail (`https://mail.google.com/`)
   - Membaca dan menulis ke Google Spreadsheet (`https://www.googleapis.com/auth/spreadsheets`)
   - Mengirim notifikasi email atas nama akun (`https://www.googleapis.com/auth/script.send_mail`)

---

## 7. Panduan Deployment Google Apps Script

1. Buka [script.google.com](https://script.google.com/) dan buat proyek baru bernama **"Donation Monitoring System IKA UPI"**.
2. Buat berkas-berkas skrip sesuai dengan folder `apps-script/`:
   - `Config.gs`
   - `SpreadsheetService.gs`
   - `BankParsers.gs`
   - `ProgramService.gs`
   - `DonationOrderService.gs`
   - `NotificationService.gs`
   - `TransactionService.gs`
   - `GmailService.gs`
   - `WebhookService.gs`
   - `Code.gs`
   *(Catatan: Buka Project Settings -> centang **Show "appsscript.json" manifest file in editor**, lalu salin isi `apps-script/appsscript.json` untuk konfigurasi zona waktu Asia/Jakarta dan scope OAuth yang dibutuhkan).*
3. Buka menu **Project Settings** (ikon gerigi di bilah kiri) -> Gulir ke bawah ke bagian **Script Properties**.
4. Tambahkan properti konfigurasi berikut:
   - `APP_ENV`: `TEST` untuk demonstrasi. Jangan set `PRODUCTION` selama pengujian.
   - `SPREADSHEET_ID_TEST`: ID Spreadsheet TEST yang Anda buat di Langkah 5. Wajib diisi; TEST tidak akan fallback ke spreadsheet produksi.
   - `MANAGEMENT_EMAILS`: Email penerima notifikasi pengurus (pisahkan dengan koma jika lebih dari satu). **Konfigurasi ini WAJIB diisi di Script Properties** (contoh: `pengurus@domain-organisasi.ac.id`). Default pada kode sengaja dikosongkan (`''`) demi keamanan (*fail-safe*) agar sistem tidak pernah mengirimkan email ke alamat yang belum dikonfirmasi.
   - `WEBHOOK_SECRET_KEY`: String acak panjang. Tidak ada default secret di kode; semua endpoint baca dan webhook akan menolak akses jika properti ini kosong.
5. Jalankan fungsi inisialisasi:
   - Di editor kode, pilih fungsi `setupSpreadsheet` pada dropdown fungsi atas, lalu klik tombol **Run**. Ini akan membuat tab dasar (`Transactions`, `Bank Configuration`, `Daily Summary`, `Processing Logs`).
   - Selanjutnya, jalankan fungsi `setupExtendedDatabase` untuk membuat 5 tab relasional Milestone 2 (`ScholarshipPrograms`, `Donors`, `Donations`, `Payments`, `AuditLogs`) lengkap dengan validasi skema dan header berwarna.
   - Buka Spreadsheet Anda, pastikan kesembilan tab telah terbuat rapi lengkap dengan pewarnaan header dan format mata uang Rupiah.
   - Untuk memverifikasi pengiriman notifikasi email tanpa menulis transaksi ke spreadsheet, pilih fungsi `sendTestNotificationEmail` lalu klik **Run**. Periksa inbox penerima pada `MANAGEMENT_EMAILS` dan log eksekusi Apps Script.
6. Publikasikan sebagai Web App:
   - Klik tombol **Deploy** di pojok kanan atas -> Pilih **New deployment**.
   - Klik ikon gerigi di samping *Select type* -> Pilih **Web app**.
   - Isi konfigurasi:
     * **Description**: `Donation Monitoring API v1.0`
     * **Execute as**: `Me (email Anda)`
     * **Who has access**: `Anyone` (agar Netlify dapat memanggil Web App). Endpoint `summary`, `transactions`, dan `webhook` tetap mewajibkan `WEBHOOK_SECRET_KEY`; hanya `public_stats` dan `ping` yang publik.
   - Klik **Deploy**.
   - Salin **Web App URL** (berakhir dengan `/exec`).

---

## 8. Konfigurasi Trigger Otomatis (Time-Driven Trigger)

Sistem menggunakan trigger berbasis waktu untuk memeriksa email bank yang masuk secara otomatis tanpa perlu membuka aplikasi:

### Cara 1: Menggunakan Fungsi Otomatis (Direkomendasikan)
Di editor Apps Script, pilih fungsi `setupInitialTriggers` pada dropdown, lalu klik **Run**. Skrip akan otomatis mendaftarkan trigger terjadwal setiap 10 menit.

### Cara 2: Pengaturan Manual melalui Antarmuka Google Apps Script
1. Klik ikon jam (**Triggers**) pada bilah navigasi kiri editor Apps Script.
2. Klik tombol **+ Add Trigger** di pojok kanan bawah.
3. Atur parameter berikut:
   - **Choose which function to run**: `scheduledEmailCheck`
   - **Choose which deployment should run**: `Head`
   - **Select event source**: `Time-driven`
   - **Select type of time based trigger**: `Minutes timer`
   - **Select minute interval**: `Every 10 minutes` (atau 5 menit sesuai kebutuhan organisasi)
4. Klik **Save**. Sistem kini aktif bekerja 24/7 di latar belakang.

---

## 9. Panduan Deployment ke Netlify

Frontend dirancang siap deploy langsung ke Netlify dalam hitungan menit:

### Cara Cepat (Netlify CLI):
```powershell
# Pasang Netlify CLI jika belum terpasang
npm install -g netlify-cli

# Login dan deploy
netlify login
netlify init
netlify deploy --prod
```

### Cara Deployment via Git Repository (GitHub / GitLab):
1. Push repositori ini ke akun GitHub Anda:
   ```powershell
   git init
   git add .
   git commit -m "feat: inisialisasi sistem monitoring donasi beasiswa ika upi"
   git remote add origin https://github.com/USERNAME/REPO-NAME.git
   git push -u origin main
   ```
2. Buka [Netlify Dashboard](https://app.netlify.com/) -> Klik **Add new site** -> **Import an existing project**.
3. Pilih repositori GitHub Anda.
4. Netlify akan otomatis membaca konfigurasi dari berkas `netlify.toml`:
   - **Publish directory**: `frontend`
   - **Functions directory**: `netlify/functions`
5. Masuk ke **Site configuration** -> **Environment variables**, tambahkan variabel berikut:
   - `APPS_SCRIPT_URL`: Masukkan URL Web App Google Apps Script Anda (`https://script.google.com/macros/s/.../exec`).
   - `DASHBOARD_SECRET`: Token acak untuk autentikasi browser -> Netlify Functions. Nilai ini yang dimasukkan pada menu **Integrasi & Panduan** di dashboard.
   - `WEBHOOK_SECRET_KEY`: Token acak untuk autentikasi Netlify Functions -> Apps Script. Harus sama dengan Script Properties. Sebaiknya berbeda dari `DASHBOARD_SECRET`.
   - `URL`: URL situs Netlify Anda (opsional, untuk membatasi CORS ke origin dashboard).
6. Klik **Deploy Site**.
7. Buka dashboard hasil deploy, masuk ke tab **Integrasi & Panduan**, lalu isi:
   - **URL Backend**: root URL situs Netlify, misalnya `https://nama-situs.netlify.app` (bukan URL Apps Script dan bukan `/api/...`).
   - **Secret Key Backend**: nilai `DASHBOARD_SECRET`.
   - **Mode Aplikasi**: `Live`.
8. Endpoint publik `public_stats` hanya mengembalikan agregat tanpa data pribadi. Endpoint `summary`, `transactions`, `verify`, dan webhook mewajibkan secret.

---

## 10. Pengujian Webhook & Simulator Interaktif

Aplikasi ini menyertakan antarmuka pengujian komprehensif pada tab **"Simulator & Webhook"** di dashboard untuk memverifikasi seluruh komponen tanpa perlu menunggu transaksi bank asli:

### 1. Pengujian Webhook Bank (`POST /webhook/bank`)
Pada tab Simulator, Anda dapat memilih beberapa skenario siap pakai:
* **Preset Bank (BCA, Mandiri, BNI, BRI, BSI, Bank Jago)**: Mengirimkan donasi simulasi masuk. Perhatikan respons instan berstatus `HTTP 201 Created` dan data langsung muncul di Buku Besar.
* **Uji Idempotensi / Duplikasi**: Mengirimkan transaksi dengan ID yang sama. Sistem akan menolak penyimpan ganda dengan respons `HTTP 409 Conflict: Transaction already recorded`.
* **Uji Validasi Nominal**: Mengirimkan nominal negatif atau string. Sistem merespons `HTTP 400 Bad Request: Amount must be a positive numeric value`.

#### Contoh Uji via Terminal (cURL / PowerShell):
```powershell
curl -X POST "https://URL-NETLIFY-ANDA/webhook/bank" `
  -H "Content-Type: application/json" `
  -H "X-Webhook-Secret: GANTI_DENGAN_SECRET_ANDA" `
  -d '{
    "bank": "BCA",
    "transaction_id": "BCA-MANUAL-001",
    "transaction_type": "CREDIT",
    "amount": 500000,
    "description": "DONASI BEASISWA ALUMNI ILKOM UPI",
    "transaction_date": "2026-11-10T19:30:00"
  }'
```

### 2. Sandbox Ekstraksi Email Notifikasi
Pada panel kanan tab Simulator, Anda dapat memilih sampel email atau menempel teks email bank apa pun:
* Pilih template **BCA**, **Mandiri**, **BNI**, **BRI**, **BSI**, atau **Bank Jago** -> Klik **Uji Ekstraksi Notifikasi Email**.
* Sistem mengekstrak secara cerdas: nama bank, jenis mutasi (Kredit/Debet), nominal rupiah, nomor rekening yang disamarkan, waktu transaksi, dan keterangan.
* Pilih template **Format Tidak Dikenal** -> Sistem menandai status sebagai `NEEDS_REVIEW` secara aman tanpa merekayasa data fiktif!

### 3. Menjalankan Seluruh Unit Test di Lingkungan Lokal
Jalankan pengujian Node.js yang memvalidasi 396 kasus uji:
```powershell
npm test
```
* **Runner 1 (`run_tests.js`)**: Parser Notifikasi 6 Bank & Format Debet/Unknown (35 Test)
* **Runner 2 (`test_deduplication.js`)**: Anti-Duplikasi & Idempotensi Data Transaksi (6 Test)
* **Runner 3 (`test_full_pipeline.js`)**: Integrasi Pipeline End-to-End & Email Notifikasi (38 Test)
* **Runner 4 (`verify_real_fixtures.js`)**: Audit Kesiapan Fixture Bank Riil (6 Bank Checks, informatif)
* **Runner 5 (`test_donation_ui.js`)**: Pengujian UI Donasi & Validasi Formulir Frontend (53 Test)
* **Runner 6 (`test_milestone_2_1.js`)**: Skema Database Relasional, Status Transition & Locking (118 Test)
* **Runner 7 (`test_program_service.js`)**: Katalog Publik, Slug Routing, Privasi Anonim & Agregasi SSOT (32 Test)
* **Runner 8 (`test_donation_order_service.js`)**: Inisialisasi Order Donasi, Idempotency, Compensating Actions, Fail-Closed Financial Validation, & Parity Invariant (114 Test)

---

## 11. Troubleshooting & Solusi Masalah Umum

### 1. Email Notifikasi Bank Masuk tetapi Tidak Muncul di Dashboard
* **Penyebab**: Email bank belum terbaca, masuk ke folder Spam, atau subjek tidak cocok dengan filter pencarian.
* **Solusi**:
  1. Periksa folder Spam di Gmail, tandai "Bukan Spam".
  2. Buka `Config.gs` dan sesuaikan variabel `GMAIL_QUERY` agar mencakup alamat pengirim khusus bank Anda.
  3. Jalankan fungsi `scheduledEmailCheck` secara manual di editor Apps Script dan periksa log eksekusi pada menu **Executions**.

### 2. Error CORS saat Mengakses Google Apps Script dari Frontend
* **Penyebab**: Browser memblokir permintaan lintas domain langsung ke domain Google.
* **Solusi**: Gunakan Netlify Proxy yang telah disediakan (`/api/summary` dan `/webhook/bank`) atau pastikan Web App Apps Script disetel dengan hak akses *Who has access: Anyone*.

### 3. Notifikasi Email Tidak Terkirim ke Manajemen
* **Penyebab**: Kuota harian email Google Workspace habis atau nilai `MANAGEMENT_EMAILS` di Script Properties belum diatur.
* **Solusi**:
  1. Periksa Script Properties di Apps Script dan pastikan `MANAGEMENT_EMAILS` telah terisi alamat email yang valid.
  2. Pastikan akun tidak melebihi kuota 100 email/hari (akun Gmail gratis) atau 1.500 email/hari (Google Workspace).

### 4. Transaksi Terdeteksi sebagai `NEEDS_REVIEW`
* **Penyebab**: Format email notifikasi bank mengalami perubahan tata letak atau terdapat format nominal yang belum terdaftar.
* **Solusi**: Buka tab **Buku Besar Transaksi**, temukan baris berstatus `NEEDS_REVIEW`, lalu cocokkan secara manual dengan mutasi rekening. Bendahara dapat mengubah status menjadi `VERIFIED` atau `REJECTED` melalui tombol rekonsiliasi.

---

## 12. Prinsip Keamanan Finansial & Batasan Sistem

Sistem ini dirancang dengan prinsip kehati-hatian finansial (*financial prudence*):

1. **Prinsip Read-Only Pasif**: Sistem tidak pernah meminta, menerima, maupun menyimpan kata sandi internet banking, PIN transaksi, OTP, atau kunci token bank apa pun.
2. **Penyensoran Rekening (Data Masking)**: Nomor rekening bank pendonor maupun rekening penampung organisasi disamarkan (contoh: `1480***881`) agar tidak terekspos di dashboard publik.
3. **Pemisahan Notifikasi vs Mutasi Sah**:
   * Status awal seluruh notifikasi otomatis adalah `UNVERIFIED` (Belum Direkonsiliasi).
   * Notifikasi email berfungsi sebagai **peringatan operasional instan** agar pengurus mengetahui adanya dana masuk tanpa harus mengganggu Bendahara.
   * **Pengesahan finansial final** tetap merupakan hak dan tanggung jawab eksklusif Bendahara dengan melakukan pencocokan berkala terhadap rekening koran resmi bank.
4. **Perlindungan Data Publik**: Hanya endpoint `?action=public_stats` (dan `ping`) yang dapat diakses tanpa autentikasi; endpoint ini hanya menyajikan agregat tanpa riwayat transaksi, deskripsi, atau alias rekening. Endpoint `summary` dan `transactions` mewajibkan `WEBHOOK_SECRET_KEY`.
5. **Dua Lapis Secret**: Browser hanya memegang `DASHBOARD_SECRET`; `WEBHOOK_SECRET_KEY` (Apps Script) tidak pernah dikirim ke browser. Netlify Functions memvalidasi `DASHBOARD_SECRET` lalu menyuntikkan `WEBHOOK_SECRET_KEY` ke Apps Script.
6. **Fail Closed**: Tidak ada secret default di source code. Jika secret kosong, endpoint transaksi, dashboard, dan webhook menolak akses.
7. **Isolasi Environment**: `APP_ENV=TEST` hanya boleh memakai `SPREADSHEET_ID_TEST`; tidak ada fallback ke spreadsheet produksi.
8. **Mode LIVE**: Jika backend gagal, dashboard menampilkan status koneksi gagal dan tidak menampilkan data demo/localStorage.

### Keterbukaan Batasan Sistem & Status Kesiapan (Honesty Disclosures)

1. **Parser Notifikasi Bank Berstatus EXPERIMENTAL (`real_fixture_count = 0`)**:
   Seluruh parser untuk 6 bank nasional (BCA, Mandiri, BNI, BRI, BSI, Bank Jago) saat ini berstatus **EXPERIMENTAL**. Pengujian otomatis dilakukan menggunakan fixture email sintetis dan template. Sistem belum pernah diuji menggunakan sampel email mutasi bank asli yang tersanitasi dari transaksi nyata (`real_fixture_count == 0`). Sebelum digunakan di lingkungan produksi penuh, pengurus wajib mengumpulkan fixture nyata yang disanitasi dan memverifikasi ketepatan parser.
2. **Tidak Ada Payment Gateway Pihak Ketiga Riil**:
   Sistem tidak terhubung dengan payment gateway otomatis komersial (seperti Midtrans, Xendit, atau Doku). Alur donasi mengandalkan **Transfer Bank Manual** yang dilengkapi kode transfer unik (3 digit) dan verifikasi pencocokan mutasi rekening oleh bendahara atau simulasi webhook.
3. **Autentikasi Personal & RBAC Belum Production-Ready (Fase 3)**:
   Akses dashboard saat ini diamankan menggunakan token rahasia bersama (`DASHBOARD_SECRET`) pada layer Netlify Functions proxy. Autentikasi personal berbasis Google Identity Services (GIS), session cookie `HttpOnly`, serta kontrol akses berbasis peran (RBAC: Admin, Auditor, Bendahara, Publik) dirancang pada roadmap Fase 3.
4. **Metodologi Pengujian Sandbox**:
   Seluruh 396 pengujian otomatis dijalankan pada lingkungan **Node.js VM mock sandbox** (`mockSpreadsheet`, `mockLockService`, `mockMailApp`). Sistem belum pernah diuji secara live end-to-end langsung pada runtime Google Apps Script dan Google Sheets nyata dalam lingkungan produksi.
5. **Kebijakan Finansial Fail-Closed & Rekomendasi Migrasi Data Historis**:
   Sesuai prinsip fail-closed (Milestone 2.4.2), baris data donasi yang memiliki nilai `refunded_amount` kosong (`""`), `null`, atau format tidak valid akan otomatis menghasilkan kontribusi bersih Rp 0 demi mencegah penggelembungan dana terkumpul. Jika Anda menggunakan spreadsheet lama yang memiliki sel kosong pada kolom refund, lakukan pengisian manual nilai `0` pada seluruh baris kosong di kolom `refunded_amount` tab `Donations`.

---

## 13. Roadmap Pengembangan Masa Depan

* [ ] **Integrasi SNAP BI (Standar Nasional Open API Pembayaran)**: Menghubungkan langsung dengan API mutasi resmi perbankan nasional jika organisasi telah mendapatkan izin resmi kerja sama korporasi dari perbankan.
* [ ] **Integrasi Notifikasi WhatsApp Bot**: Mengirimkan ringkasan donasi harian ke grup WhatsApp Pengurus Beasiswa IKA UPI menggunakan WhatsApp Business API.
* [ ] **Pemberian Tanda Terima Otomatis (E-Receipt PDF)**: Menghasilkan bukti penerimaan donasi berstempel digital untuk donatur yang mencantumkan nomor kontak/email pada berita transfer.
* [ ] **Modul Alokasi Beasiswa**: Menghubungkan dana donasi masuk langsung dengan pengajuan bantuan SPP/UKT mahasiswa UPI yang telah diverifikasi kelayakannya.

---

**Pengelola Beasiswa Ikatan Alumni Universitas Pendidikan Indonesia (IKA UPI)**  
*Mewujudkan transparansi amanah alumni demi masa depan pendidikan generasi bangsa.*

