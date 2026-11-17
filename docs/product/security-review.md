# 🛡️ Tinjauan Keamanan & Privasi Sistem (Security Review)
**Platform Donasi & Transparansi Beasiswa Ikatan Alumni UPI**  
*Versi: 2.2.0-validated | Phase 1 — Pre-Phase 2 Design Validation*

---

## 1. Ikhtisar Penilaian Keamanan Sistem

Tinjauan ini mengevaluasi postur keamanan sistem saat ini dan mengidentifikasi langkah perbaikan (*hardening*) sebelum platform dibuka untuk melayani transaksi publik berskala besar.

| Parameter Evaluasi | Status Saat Ini | Tingkat Risiko | Rekomendasi Mitigasi |
|---|:---:|:---:|---|
| **Hardcoded Personal Email** | Ditemukan di Config/README | Rendah | Pindahkan ke Script Properties / Environment Variable |
| **Kredensial & Secrets** | Aman (Fail-Closed) | Rendah | Pertahankan pola fail-closed, rotasi berkala |
| **Shared-Secret Authentication** | Deprecated di V1; Terisolasi di V2 | Rendah | Gunakan V2 RBAC API; migrasikan frontend ke V2 (M-3.3B) |
| **Penyimpanan di LocalStorage** | Legacy Only; Cookie di V2 | Rendah | Gunakan HttpOnly Secure __Host-session Cookie |
| **Klaim Akun Tamu (Guest Claim)** | Rawan Spoofing jika Naif | Tinggi | Wajib verifikasi kriptografis Google ID Token (`email_verified: true`) |
| **Tabrakan Kode Unik Transfer** | Rentan jika Kode Tunggal | Sedang | Wajib verifikasi multi-atribut (Nominal + Waktu + Kanal + Identitas) |
| **Paparan Data Pribadi (PII)** | Terproteksi Baik | Rendah | Pertahankan penyamaran rekening & flag anonimitas |
| **Validasi & Integritas Webhook** | Terlindungi | Rendah | Tambahkan HMAC SHA512 Signature untuk Payment Gateway |
| **Pencegahan Transaksi Ganda** | Sangat Kuat | Sangat Rendah| Pertahankan deduplikasi 2 lapis |
| **Validasi Input Pengguna** | Kuat | Rendah | Pertahankan sanitasi angka dan panjang karakter |
| **Otorisasi Sisi Server (RBAC)** | Terimplementasi di V2 & Revokasi | Rendah | Selesaikan UI integration di frontend pada Milestone 3.3B |
| **Isolasi Lingkungan (APP_ENV)** | Strict Fail-Closed | Sangat Rendah | Wajib eksplisit di Script Properties; nol silent fallback (M-3.4.3) |
| **Circuit Breaker Legacy API** | Terpasang (HTTP 410) | Sangat Rendah | Default nonaktif di staging/prod; forbidden di production (M-3.4.3) |
| **Pemisahan Kredensial Webhook** | Terisolasi & Wajib | Sangat Rendah | WEBHOOK_INGESTION_SECRET wajib di staging/prod (M-3.4.3) |
| **Proteksi Email Non-Produksi** | Fail-Closed Server-Side | Sangat Rendah | NotificationService menolak kirim email selain PRODUCTION (M-3.5.2) |
| **Eliminasi Secrets dari URL** | Tereliminasi Total | Sangat Rendah | Seluruh panggilan proxy->Apps Script gunakan POST JSON body (M-3.5.2) |
| **Resolusi Client ID Dinamis** | Endpoint Publik Aman | Sangat Rendah | GET /api/auth/config hanya mengekspos client ID tanpa server secrets (M-3.5.2) |

---

## 2. Analisis Mendalam Risiko & Solusi Mitigasi

### 2.1 Analisis Tabrakan Kode Unik & Birthday Paradox
* **Analisis Celah Matematis**:
  Kode unik 3 digit integer $c \in [1, 999]$ menyediakan **tepat 999 permutasi unik**.
  Berdasarkan aproksimasi Birthday Problem:
  $$P(\text{collision}) \approx 1 - e^{-\frac{k(k-1)}{2N}}$$
  Untuk $N = 999$:
  - Probabilitas tabrakan mencapai **$\ge 50\%$ saat terdapat 38 transaksi** dengan nominal pokok yang sama dalam jendela waktu yang bersamaan.
  - Probabilitas tabrakan mencapai **$\ge 10\%$ saat terdapat hanya 15 transaksi** dengan nominal pokok yang sama.
* **Risiko Tabrakan Lintas-Nominal (*Cross-Nominal Collision*)**:
  Tabrakan tidak hanya terbatas pada donasi bernominal pokok sama. Dua donasi dengan nominal pokok berbeda dapat menghasilkan total tagihan yang identik (contoh: Donasi A Rp 100.000 + kode 250 = Rp 100.250; Donasi B Rp 100.200 + kode 050 = Rp 100.250).
* **Solusi Pengamanan**:
  - Kode unik tidak diperlakukan sebagai kunci identitas unik (*unique identifier*), melainkan sebagai atribut pembantu dalam algoritma pencocokan multi-atribut.
  - **Tiga Zona Keputusan Rekonsiliasi**:
    1. `AUTO_MATCH` hanya dieksekusi jika skor keyakinan $S \ge 0.95$ dan **hanya ada satu kandidat pembayaran tunggal**.
    2. Jika terjadi tabrakan kode unik (terdapat $\ge 2$ kandidat dengan nominal identik), transaksi **otomatis dialihkan ke zona `AMBIGUOUS_MATCH`**.
    3. Dana tidak akan dikreditkan ke reservasi donasi mana pun sampai Bendahara memvalidasi bukti transfer manual.

### 2.2 Risiko Keamanan Penggabungan Akun Tamu (*Guest Claiming Spoofing*)
* **Analisis Celah**: Pada sistem donasi publik, siapa pun dapat memasukkan alamat email orang lain (misal: `rektor@upi.edu`, `alumni_sukses@gmail.com`). Jika platform secara otomatis menggabungkan riwayat donasi masa lalu hanya berdasarkan kecocokan teks string email formulir, maka:
  1. Donatur palsu dapat mengklaim donasi yang bukan miliknya.
  2. Donatur palsu dapat melihat riwayat nominal dan program donasi milik korban (pelanggaran privasi finansial).
* **Solusi Pengamanan**:
  - Sistem **DILARANG KERAS** melakukan *account linking* otomatis hanya berdasarkan kesamaan string email formulir donasi tamu.
  - Penautan akun ke entitas `donors` **HANYA DAPAT DILAKUKAN** setelah pengguna membuktikan kepemilikan email secara kriptografis:
    - Melalui **Google ID Token** yang ditandatangani oleh Google OAuth Server, di mana payload memuat klaim `email_verified == true`.
    - Untuk donatur tanpa akun Google: Melalui **Magic Link satu kali pakai** berumur 15 menit dengan token hash kriptografis yang dikirimkan langsung ke kotak masuk email terkait.

### 2.3 Hardcoded Personal Email
* **Temuan**: Alamat email pengembang lama `[REDACTED_DEVELOPER_EMAIL]` sempat ditemukan tertulis secara eksplisit (*hardcoded*) pada lokasi kode bawaan:
  1. `apps-script/Config.gs` (baris 185) sebagai fallback default `MANAGEMENT_EMAILS`.
  2. `README.md` (baris 247) dalam teks panduan.
  3. `dist/apps-script/Code.gs` (baris 212) dalam bundel lama.
  4. `tests/test_full_pipeline.js` (baris 225) pada pengujian integrasi.
* **Mitigasi**:
  - Nilai default di kode sumber dikosongkan (`''`) sebagai kebijakan fail-safe mandatory Script Properties.
  - Alamat email penerima asli dikonfigurasi secara eksklusif melalui *Script Properties (`MANAGEMENT_EMAILS`)*.

### 2.4 Transisi dari Shared-Secret ke Google Sign-In & RBAC (Lihat ADR-003)
* **Kelemahan Model Lama**: Menggunakan satu kunci bersama (`DASHBOARD_SECRET`) di `localStorage`, rentan terhadap pencurian via XSS.
* **Solusi Arsitektur Baru (Milestone 3.1 & 3.2)**:
  - Mengadopsi Google Identity Services (GIS) untuk autentikasi personal berbasis akun Google (`sub` sebagai identitas stabil).
  - Verifikasi token Google dilakukan secara server-side di Netlify Functions menggunakan `google-auth-library` (tanda tangan RSA, audience, issuer, expiry, dan `email_verified: true`).
  - Penyimpanan sesi di peramban dialihkan ke **`HttpOnly; Secure; SameSite=Lax; Path=/` Cookie (`__Host-session`)** dipadukan dengan custom header `X-Requested-With: XMLHttpRequest` untuk pertahanan CSRF.
  - Otorisasi terpusat di server (*Server-side RBAC*) dengan penolakan ketat (*fail-closed*) terhadap akun yang disuspend atau tidak terdaftar.
  - Pengendalian sesi dan pencabutan akses menggunakan `token_version` dan pemeriksaan `account_status` pada operasi sensitif.
  - Komunikasi server-to-server Netlify ↔ Apps Script menggunakan HTTP POST JSON body (`gateway_secret`), mengeliminasi transmisi secret pada query string URL. Detail lengkap diatur pada [ADR-003: Auth & RBAC Foundation](file:///d:/Kuliah/Semester%205/Managemen%20Data/Donasi/docs/product/adr-003-auth-and-rbac.md).

### 2.5 Integritas Webhook Payment Gateway
* Seluruh notifikasi callback dari penyedia gerbang pembayaran (Midtrans/Xendit) diverifikasi keasliannya menggunakan tanda tangan digital berbasis hash (*HMAC SHA512*) yang dihitung dari kombinasi `order_id + status_code + gross_amount + server_key`.
* Panggilan webhook dengan tanda tangan tidak valid langsung ditolak dengan kode `HTTP 401 Unauthorized`.

### 2.6 Penanganan Transaksi Ganda (Idempotency)
* Mempertahankan deduplikasi 2 lapis yang telah terbukti 100% lulus uji:
  - Lapisan 1: Pengecekan persisten `source_message_id` (Gmail Message ID).
  - Lapisan 2: Pengecekan persisten `transaction_id`.
  - Mencegah *double-crediting* dan pengiriman notifikasi berulang.

### 2.7 Integrasi API Finansial V2 & Pencabutan Sesi Sisi Server (Milestone 3.3A)
* **Pemberlakuan RBAC pada Endpoint Bisnis**:
  - `/api/v2/summary`: Mewajibkan permission `VIEW_FINANCIAL_SUMMARY` (Role `TREASURER`, `EXECUTIVE`, `ADMIN`). Pengguna `DONOR` ditolak dengan `HTTP 403 Forbidden`.
  - `/api/v2/transactions`: Mewajibkan permission `VIEW_TRANSACTIONS` (Role `TREASURER`, `ADMIN`). `EXECUTIVE` dan `DONOR` ditolak dengan `HTTP 403 Forbidden`.
  - `/api/v2/verify`: Mewajibkan permission `RECONCILE_MUTATION` (Role `TREASURER`, `ADMIN`). `POST` method only, wajib lolos verifikasi CSRF dan batas ukuran 64KB.
* **Server-Side Session Revocation on Logout**:
  - Handler logout `POST /api/auth/logout` memanggil aksi internal Apps Script `auth_revoke_session`.
  - Apps Script mengeksekusi `UserService.revokeUserSession`, menginkremen `token_version` pengguna di Google Sheets.
  - Mitigasi Multi-Device: Setiap JWT lama yang dicuri langsung ditolak (`HTTP 401 SESSION_REVOKED`) di seluruh perangkat.
  - Fail-closed: Jika pencabutan server gagal, logout tidak diklaim berhasil (mengembalikan `HTTP 502`).
* **Deprecasi Endpoint Legacy**:
  - `/api/summary`, `/api/transactions`, `/api/verify` diberi label deprecated melalui header `X-API-Deprecation`.
  - Jalur legacy dipertahankan strictly untuk backward-compatibility hingga frontend cutover pada Milestone 3.3B.
* **Keterbatasan Pengujian Mock & Rencana Pengujian Staging**:
  - Seluruh pengujian saat ini divalidasi via Node.js in-memory VM mocks untuk Google Apps Script & Netlify Lambda.
  - Staging belum dinyatakan operasional sampai uji integrasi nyata (*real staging integration testing*) selesai dilaksanakan.

### 2.8 Isolasi Lingkungan & Fail-Closed Configuration (Milestone 3.4.1 & 3.4.3)
* **Validasi Ketat `APP_ENV`**:
  - `APP_ENV` wajib didefinisikan secara eksplisit di Script Properties Google Apps Script (`TEST`, `STAGING`, `PRODUCTION`).
  - Nilai kosong, hilang, whitespace, atau tidak dikenal langsung ditolak (*fail-closed*). Seluruh fallback otomatis ke default ditiadakan.
* **Isolasi Mutlak Database Spreadsheet**:
  - Penolakan permintaan lintas lingkungan (*cross-environment request rejection*): Lingkungan `TEST` dilarang mengakses `STAGING` atau `PRODUCTION`; `STAGING` dilarang mengakses `TEST` atau `PRODUCTION`; `PRODUCTION` dilarang mengakses `TEST` atau `STAGING`.
  - Penghapusan fallback spreadsheet aktif: `SpreadsheetApp.getActiveSpreadsheet()` dieliminasi dari seluruh jalur akses database untuk mencegah kontaminasi spreadsheet secara diam-diam.
  - Dokumen spreadsheet staging terisolasi: `SPREADSHEET_ID_STAGING` wajib diatur eksplisit pada `APP_ENV=STAGING`. Fallback ke `SPREADSHEET_ID_TEST` ditiadakan.

### 2.9 Fail-Closed Circuit Breaker Legacy API & Pemisahan Rahasia Webhook
* **Sakelar Legacy API (`ENABLE_LEGACY_API`)**:
  - Pada lingkungan `staging` dan `production` (`NODE_ENV=staging/production`), endpoint warisan (`/api/summary`, `/api/transactions`, `/api/verify`) secara default otomatis dinonaktifkan (*fail-closed*, mengembalikan `HTTP 410 Gone: LEGACY_API_DISABLED`).
  - Pada lingkungan `production`, endpoint warisan dilarang secara absolut.
  - Hanya nilai eksplisit `"true"` atau `"1"` yang dapat mengaktifkannya pada lingkungan pengembangan/uji lokal (*local development/test*).
  - Nilai malformed, tidak dikenal, atau salah ketik diperlakukan sebagai nonaktif (*fail-closed*).
* **Pemisahan Kredensial Webhook Bank (`WEBHOOK_INGESTION_SECRET`)**:
  - Kredensial penyerapan webhook bank (`WEBHOOK_INGESTION_SECRET`) dipisahkan secara tegas dari `DASHBOARD_SECRET` dan kredensial gateway internal (`WEBHOOK_SECRET_KEY`).
  - Pada lingkungan staging dan production, `WEBHOOK_INGESTION_SECRET` wajib dikonfigurasi secara eksplisit. Fallback ke `DASHBOARD_SECRET` ditiadakan.
  - Kredensial internal `WEBHOOK_SECRET_KEY` tetap terlindung dan tidak pernah dipaparkan ke frontend, log peramban, maupun badan respon API.

### 2.10 Remediasi Kesiapan Staging & Eliminasi Kredensial URL (Milestone 3.5.2)
* **Pencegahan Pengiriman Email Non-Produksi (SEC-01)**:
  - `NotificationService.notifyIncomingDonation` menerapkan *server-side environment guard* ketat.
  - Pengiriman email hanya diizinkan jika `APP_ENV === 'PRODUCTION'`.
  - Pada lingkungan `TEST`, `STAGING`, atau saat `APP_ENV` tidak valid/kosong, fungsi mengembalikan `{ success: false, reason: 'ENVIRONMENT_PROHIBITED', environment: currentEnv }` tanpa memanggil `MailApp.sendEmail` atau `GmailApp`.
  - Mengeliminasi risiko pengiriman email uji coba ke alamat email donatur nyata atau manajemen saat simulasi di lingkungan staging.
* **Eliminasi Total Kredensial Rahasia dari URL Query String (SEC-02)**:
  - Seluruh transmisi rahasia `gateway_secret` / `api_key` dari Netlify Functions ke Google Apps Script Web App dialihkan sepenuhnya ke badan permintaan HTTP POST JSON (`payload.gateway_secret`).
  - Pemanggilan `targetUrl.searchParams.set('api_key', ...)` dieliminasi secara total (0 kejadian tersisa di repositori) pada `api-proxy.js` (`v2/summary`, `v2/transactions`, `v2/verify`, fallback legacy) dan `webhook-proxy.js`.
  - Di sisi Apps Script (`Code.gs` dan `WebhookService.gs`), handler `doPost` memproses aksi `summary`, `transactions`, `verify`, dan penyerapan webhook dengan memvalidasi `payload.gateway_secret` secara terenkripsi via TLS tanpa meninggalkan jejak rahasia pada access log, browser history, atau referer headers.
* **Penyediaan Client ID Dinamis Tanpa Kebocoran Rahasia Server (SEC-03)**:
  - Disediakan endpoint publik aman `GET /api/auth/config` pada Netlify Function `auth-gateway.js`.
  - Endpoint hanya mengembalikan `{ success: true, configured: boolean, google_client_id: string }`.
  - Dilindungi dari metode non-GET (`HTTP 405 Method Not Allowed`), dan secara ketat tidak pernah memaparkan `SESSION_SECRET`, `WEBHOOK_SECRET_KEY`, atau rahasia server lainnya.
  - Memungkinkan frontend web static memuat konfigurasi Google Identity Services tanpa injeksi build-time atau hardcoded string.
* **Penjajaran Rute Webhook Bank (SEC-04)**:
  - Rute penyerapan webhook perbankan disinkronkan ke `POST /webhook/bank` melalui aturan pengalihan Netlify (`/webhook/bank -> /.netlify/functions/webhook-proxy`).
  - Request wajib menyertakan `X-Webhook-Secret` yang cocok dengan `WEBHOOK_INGESTION_SECRET`.
* **Klarifikasi Pengujian Komitmen Donasi (SEC-05)**:
  - Pembuatan order donasi (`create_donation`) saat ini terisolasi dan diuji sebagai integrasi direct backend Apps Script API, bukan melalui form UI frontend yang masih dalam tahap perancangan antarmuka pengguna.
* **Penegakan Invarian RBAC Ringkasan Finansial (SEC-06)**:
  - Ditegaskan bahwa peran `DONOR` secara ketat **dilarang** mengakses data ringkasan finansial (`GET /api/v2/summary`), dengan server mengembalikan `HTTP 403 Forbidden` (`INSUFFICIENT_PERMISSIONS`).
  - Hanya peran `TREASURER`, `EXECUTIVE`, dan `ADMIN` yang diizinkan melihat ringkasan keuangan operasional.

  - Item wajib uji di staging lingkungan nyata:
    1. Pengiriman cookie `__Host-session` pada HTTPS origin nyata (`https://ika-donasi-staging.netlify.app`).
    2. Latensi inter-service Netlify Functions ↔ Apps Script Web App live URL saat pemeriksaan `token_version` online.
    3. Perilaku popup/redirect Google Identity Services SDK pada domain produksi terverifikasi.
  - **Remediasi Domain SEC-06 (Milestone 3.5.4)**:
    - Referensi staging diselaraskan menjadi `https://ika-donasi-staging.netlify.app` di `docs/product/adr-003-auth-and-rbac.md`, `docs/product/staging-setup-guide.md`, `.env.example`, dan `netlify/functions/lib/security.js`.
    - Domain produksi `https://donasi.ikaupi.org` tidak diubah.
    - `ALLOWED_ORIGINS` wajib berisi origin eksplisit (tanpa wildcard). `URL` wajib diisi origin situs Netlify aktif. Fallback CORS tidak lagi memakai `*`; request tanpa Origin memakai `URL` atau origin produksi tepercaya.
