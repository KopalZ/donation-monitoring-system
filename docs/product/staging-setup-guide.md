# PANDUAN PENYEDIAAN LINGKUNGAN STAGING (STAGING SETUP GUIDE)
**Platform Donasi, Rekonsiliasi Finansial & Transparansi Beasiswa IKA UPI**  
*Versi: 1.0.0-staging-preflight | Milestone 3.5*

---

## 1. PENDAHULUAN & PRINSIP ISOLASI

Panduan ini mengatur tata cara penyediaan sumber daya (*resource provisioning*) dan konfigurasi lingkungan **STAGING** yang terisolasi secara mutlak dari lingkungan produksi dan sandbox pengujian lokal.

### Prinsip Keamanan & Isolasi Lingkungan:
1. **Zero-Trust Multi-Tenancy:** Lingkungan Staging memiliki dokumen database Google Sheets terpisah, deployment Google Apps Script terpisah, Netlify site terpisah, dan Google OAuth Client ID terpisah.
2. **Nol Kredensial Bersama (*No Shared Secrets*):** Tidak ada kredensial produksi atau kredensial pengujian lokal yang boleh digunakan ulang di staging.
3. **Fail-Closed Enforcement:** Ketiadaan variabel `APP_ENV=STAGING` atau properti `SPREADSHEET_ID_STAGING` akan menghentikan sistem secara aman (*fail-closed*).
4. **Deprekasi Mutlak API Warisan:** Pada lingkungan staging, endpoint warisan (`/api/summary`, `/api/transactions`, `/api/verify`) dinonaktifkan secara default (`ENABLE_LEGACY_API=false`, mengembalikan HTTP 410 Gone) untuk memastikan seluruh integrasi staging murni memvalidasi alur Google Sign-In dan RBAC V2.

---

## 2. ARSITEKTUR SUMBER DAYA STAGING

```
                                  [ Google Cloud Console ]
                                             |
                         Google OAuth 2.0 Web Client ID (Staging)
                                             |
[ Pengguna / QA Tester ]                     v
          |                         +-------------------+
          +========================>|   Browser Client  |
          |  (HTTPS Cookies Only)   |  (Frontend HTML)  |
          |                         +-------------------+
          |                                   |
          | (Google ID Token)                 | (__Host-session Cookie)
          v                                   v
+-------------------------------------------------------+
|              Netlify Staging Environment              |
|               (Site: ika-donasi-staging)              |
|                                                       |
|  NODE_ENV=staging                                     |
|  SESSION_SECRET=<32-byte-hex>                         |
|  WEBHOOK_INGESTION_SECRET=<32-byte-hex>               |
|  ENABLE_LEGACY_API=false                              |
|                                                       |
|  +--------------------+       +--------------------+  |
|  |    auth-gateway    |       |     api-proxy      |  |
|  | (/api/auth/google) |       |   (/api/v2/*)      |  |
|  +--------------------+       +--------------------+  |
|            |                            |             |
|            +--------------+-------------+             |
|                           | (POST JSON + gateway_secret)|
+---------------------------|---------------------------+
                            |
                            v (HTTPS)
+-------------------------------------------------------+
|             Google Apps Script Deployment             |
|             (Web App Exec: Execute as Me)             |
|                                                       |
|  Script Properties:                                   |
|    APP_ENV = STAGING                                  |
|    SPREADSHEET_ID_STAGING = <id-spreadsheet-staging>  |
|    WEBHOOK_SECRET_KEY = <32-byte-hex>                 |
|    INITIAL_ADMIN_ALLOWLIST = <email-operator>         |
+-------------------------------------------------------+
                            |
                            v (Google Sheets API)
+-------------------------------------------------------+
|          Dokumen Google Sheets Khusus Staging         |
|                     (11 Tab Skema)                    |
+-------------------------------------------------------+
```

---

## 3. DAFTAR VARIABEL KONFIGURASI STAGING

> [!CAUTION]
> Jangan pernah menggunakan nilai rahasia di bawah ini secara mentah. Seluruh rahasia wajib digenerasi menggunakan generator kriptografis berentropi tinggi (`openssl rand -hex 32`).

### 3.1 Netlify Environment Variables (Staging Site)
Konfigurasikan pada menu **Site configuration > Environment variables** di Netlify Staging:

| Nama Variabel | Tipe / Format | Keterangan & Batasan | Contoh Placeholder |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | String | Wajib bernilai `staging`. Mengaktifkan flag cookie `__Host-session` (Secure, SameSite=Lax). | `staging` |
| `APPS_SCRIPT_URL` | HTTPS URL | URL deployment Google Apps Script Web App Staging (akhiran `/exec`). | `https://script.google.com/macros/s/AKfycbxXXXXXXXXXXXXXXXXXXXXXXXXXXXXX/exec` |
| `WEBHOOK_SECRET_KEY` | String (32B Hex) | Kredensial internal Netlify -> Apps Script (`gateway_secret`). **Wajib sama persis** dengan di Apps Script. | `CHANGE_ME_STAGING_UPSTREAM_SECRET_32_BYTES_HEX` |
| `SESSION_SECRET` | String (32B Hex) | Kunci kriptografis untuk menandatangani JWT sesi (HS256). Hanya diketahui oleh Netlify. | `CHANGE_ME_STAGING_SESSION_SECRET_32_BYTES_HEX` |
| `WEBHOOK_INGESTION_SECRET` | String (32B Hex) | Kredensial penyerapan webhook bank simulasi (`POST /webhook/bank`). Wajib disetel di staging. | `CHANGE_ME_STAGING_INGESTION_SECRET_32_BYTES_HEX` |
| `GOOGLE_CLIENT_ID` | String | OAuth 2.0 Web Client ID khusus staging dari Google Cloud Console. Diteruskan ke frontend secara aman via `GET /api/auth/config`. | `staging-client-id-xyz.apps.googleusercontent.com` |
| `URL` | HTTPS URL | Domain staging utama untuk validasi CORS dan proteksi CSRF origin. | `https://ika-donasi-staging.netlify.app` |
| `ALLOWED_ORIGINS` | Comma-delimited | Daftar asal yang diizinkan untuk staging. | `https://ika-donasi-staging.netlify.app` |
| `ENABLE_LEGACY_API` | Boolean String | Default `false`. Mematikan seluruh endpoint warisan (`summary`, `transactions`, `verify`). | `false` |

### 3.2 Google Apps Script — Script Properties (Staging Project)
Konfigurasikan pada **Project Settings > Script Properties** di editor Apps Script:

| Kunci Properti | Tipe / Format | Keterangan & Batasan | Contoh Placeholder |
| :--- | :--- | :--- | :--- |
| `APP_ENV` | String | **Wajib eksplisit `STAGING`**. Sistem akan melempar error jika kosong atau tidak valid. | `STAGING` |
| `SPREADSHEET_ID_STAGING` | String (Sheet ID) | ID dokumen Google Sheets khusus staging. | `1a2b3c4d5e6f7g8h9i0j_STAGING_SPREADSHEET_ID` |
| `WEBHOOK_SECRET_KEY` | String (32B Hex) | Kredensial verifikasi internal. **Wajib identik** dengan `WEBHOOK_SECRET_KEY` di Netlify. | `CHANGE_ME_STAGING_UPSTREAM_SECRET_32_BYTES_HEX` |
| `TIMEZONE` | String | Zona waktu operasional rekonsiliasi. | `Asia/Jakarta` |
| `MANAGEMENT_EMAILS` | Comma-delimited | Kosongkan (`""`) pada staging. `NotificationService` menerapkan *server-side fail-closed guard* yang menolak pengiriman email operasional di luar `PRODUCTION` (`ENVIRONMENT_PROHIBITED`). | `""` |
| `INITIAL_ADMIN_ALLOWLIST` | Comma-delimited | Daftar email operator staging yang berhak menerima peran `ADMIN` pertama kali. | `operator-qa@ikaupi.org` |

---

## 4. PROSEDUR PENYEDIAAN SUMBER DAYA & URUTAN DEPLOYMENT

Penyediaan wajib dilakukan dengan urutan linier berikut. Setiap langkah memiliki pos pemeriksaan (*checkpoint*) yang harus diverifikasi sebelum melangkah ke tahap selanjutnya.

### Langkah 1: Pembuatan Dokumen Google Sheets Staging
1. Buat dokumen spreadsheet baru di Google Drive organisasi:  
   Nama: `[STAGING] Database Donasi & Beasiswa IKA UPI`.
2. Salin ID Spreadsheet dari bilah alamat URL browser:  
   `https://docs.google.com/spreadsheets/d/<SPREADSHEET_ID_STAGING>/edit`.
3. Catat ID tersebut sebagai `SPREADSHEET_ID_STAGING`.
4. *Checkpoint:* Pastikan dokumen kosong dan hanya memiliki satu tab awal (`Sheet1`).

### Langkah 2: Pembuatan Proyek Google Apps Script Staging
1. Buat proyek Apps Script mandiri (*standalone*) baru di Google Drive:  
   Nama: `[STAGING] Backend Donasi IKA UPI`.
2. Salin seluruh berkas kode dari repositori lokal ke dalam editor Apps Script:
   - `Config.gs`
   - `Code.gs`
   - `SpreadsheetService.gs`
   - `UserService.gs`
   - `WebhookService.gs`
   - `TransactionService.gs`
   - `DonationOrderService.gs`
   - `ProgramService.gs`
   - `BankParsers.gs`
3. Buka **Project Settings (ikon gerigi) > Script Properties**, lalu tambahkan:
   - `APP_ENV` = `STAGING`
   - `SPREADSHEET_ID_STAGING` = `<ID_DARI_LANGKAH_1>`
   - `WEBHOOK_SECRET_KEY` = `<HASIL_GENERATE_HEX_32_BYTE>`
   - `INITIAL_ADMIN_ALLOWLIST` = `<EMAIL_OPERATOR_STAGING>`
   - `TIMEZONE` = `Asia/Jakarta`
4. *Checkpoint:* Simpan Script Properties dan pastikan tidak ada kesalahan sintaks.

### Langkah 3: Inisialisasi Skema Database 11 Tab
1. Pada editor Apps Script, buat fungsi bantuan eksekusi inisialisasi sementara:
   ```javascript
   function initStagingDatabase() {
     var res = SpreadsheetService.setupExtendedDatabase('STAGING');
     Logger.log(JSON.stringify(res));
   }
   ```
2. Pilih fungsi `initStagingDatabase` dan klik **Run**. Berikan izin otorisasi akses Google Sheets saat diminta (*OAuth consent*).
3. Buka dokumen spreadsheet staging dari Langkah 1.
4. *Checkpoint:* Verifikasi bahwa tepat **11 tab** telah terbuat dengan header kolom lengkap:
   `Transactions`, `Bank Configuration`, `Daily Summary`, `Processing Logs`, `ScholarshipPrograms`, `Donors`, `Donations`, `Payments`, `AuditLogs`, `Users`, `UserRoles`.
5. Tab `ScholarshipPrograms` memuat 3 program beasiswa awal (BEASISWA-UKT-2026, BEASISWA-YATIM-2026, BEASISWA-PRESTASI-2026).

### Langkah 4: Deployment Google Apps Script sebagai Web App
1. Klik tombol **Deploy > New deployment**.
2. Pilih tipe: **Web app**.
   - Description: `Staging Deployment v1.0`
   - Execute as: **Me (akun pemilik proyek)**
   - Who has access: **Anyone** *(Wajib agar serverless function Netlify dapat memanggil endpoint API)*.
3. Klik **Deploy**.
4. Salin **Web app URL** (format: `https://script.google.com/macros/s/AKfycbx.../exec`).
5. *Checkpoint:* URL deployment siap digunakan sebagai `APPS_SCRIPT_URL`.

### Langkah 5: Pembuatan Google OAuth 2.0 Client ID Khusus Staging
1. Masuk ke [Google Cloud Console](https://console.cloud.google.com/).
2. Buat proyek baru atau pilih proyek staging: `ika-upi-donation-staging`.
3. Buka **APIs & Services > Credentials > Create Credentials > OAuth client ID**.
4. Pilih Application type: **Web application**.
   - Name: `Donasi IKA UPI Staging Web Client`
   - Authorized JavaScript origins:  
     `https://ika-donasi-staging.netlify.app`
   - Authorized redirect URIs:  
     *(Kosongkan atau biarkan kosong; Google Identity Services menggunakan mode JavaScript callback via origin, bukan alur redirect)*
5. Simpan dan salin **Client ID** yang dihasilkan.
6. *Checkpoint:* Catat Client ID sebagai `GOOGLE_CLIENT_ID` khusus staging.

### Langkah 6: Konfigurasi & Deployment Netlify Staging Site
1. Di dasbor Netlify, buat situs baru terpisah: `ika-donasi-staging`.
2. Hubungkan ke repositori Git pada cabang yang ditugaskan untuk staging (misal: `staging` atau deploy context terisolasi).
3. Masuk ke **Site configuration > Environment variables**, lalu masukkan seluruh 9 variabel lingkungan sesuai Bagian 3.1.
4. Lakukan pemicuan build dan deploy.
5. *Catatan Konfigurasi Frontend:* Frontend SPA secara otomatis mengambil `GOOGLE_CLIENT_ID` secara dinamis pada saat runtime melalui endpoint `GET /api/auth/config`. Tidak diperlukan modifikasi manual atau injeksi build-time ke `frontend/index.html`.
6. *Checkpoint:* Kunjungi `https://ika-donasi-staging.netlify.app/api/ping` dan pastikan mengembalikan `{"success":true,"message":"pong"}` (HTTP 200 OK), serta periksa `https://ika-donasi-staging.netlify.app/api/auth/config` mengembalikan `{"success":true,"configured":true,"google_client_id":"..."}`.

### Langkah 7: Bootstrapping Administrator Staging Awal
1. Buka antarmuka staging di peramban: `https://ika-donasi-staging.netlify.app`.
2. Lakukan login menggunakan akun Google yang email-nya telah terdaftar pada `INITIAL_ADMIN_ALLOWLIST`.
3. Akun pertama otomatis tercatat sebagai `DONOR`.
4. Jalankan bootstrap awal melalui Apps Script editor secara aman:
   ```javascript
   function bootstrapStagingAdmin() {
     var res = UserService.bootstrapInitialAdmin({
       email: 'operator-qa@ikaupi.org',
       google_sub: 'SUB_DARI_TAB_USERS',
       display_name: 'Staging Administrator'
     }, 'OPERATOR_PROVISIONING', 'STAGING');
     Logger.log(JSON.stringify(res));
   }
   ```
5. *Checkpoint:* Pengguna kini memiliki peran `ADMIN` di tab `UserRoles` dan antarmuka web menampilkan badge `ADMIN`.

---

## 5. PROSEDUR ROLLBACK & PEMADAMAN DARURAT

Jika terjadi anomali kritis, kebocoran data, atau kegagalan otorisasi selama uji integrasi staging:

> [!NOTE]
> Perubahan konfigurasi Environment Variables pada penyedia serverless (Netlify) memerlukan pemicuan *trigger redeploy* atau daur ulang kontainer (*container recycling*), dengan estimasi waktu propagasi 30–90 detik melintasi edge node global. Pemadaman sub-detik instan tidak terjadi pada perubahan konfigurasi statis. Untuk pemadaman instan di sisi database, lakukan perubahan kunci di Apps Script Script Properties secara langsung.

### Skenario A: Pemadaman Akses API Segera (*Immediate Circuit Breaker*)
1. Masuk ke dasbor Netlify Staging > **Environment variables**.
2. Ubah `ENABLE_LEGACY_API` menjadi `false` (jika sempat diaktifkan).
3. Ubah `SESSION_SECRET` menjadi nilai acak baru. Seluruh sesi login aktif akan langsung kedaluwarsa dan ditolak seketika (*instant mass revocation*).
4. Pemicu ulang redeploy (*Trigger deploy*). Estimasi propagasi tuntas: 30–90 detik.

### Skenario B: Pemutusan Total Komunikasi ke Database
1. Di dasbor Netlify Staging, ubah `APPS_SCRIPT_URL` menjadi URL kosong atau URL placeholder palsu.
2. Di editor Apps Script Staging, ubah `WEBHOOK_SECRET_KEY` menjadi nilai acak baru. Seluruh permintaan dari proxy Netlify akan langsung ditolak dengan HTTP 401 Unauthorized secara seketika (*zero propagation delay* di sisi Apps Script).

### Skenario C: Reset Database Staging (Pembersihan Data Uji)
1. Buka editor Apps Script Staging.
2. Jalankan fungsi bantuan pembersihan data:
   `SpreadsheetService.setupExtendedDatabase('STAGING');`
3. Hapus baris data uji pada tab `Transactions`, `Donations`, `Payments`, dan `AuditLogs` secara terkontrol tanpa menghapus header skema.

---

## 6. GENERASI KREDENSIAL KRIPTOGRAFIS MANDIRI

Jalankan perintah berikut di terminal lokal aman (PowerShell / Bash) untuk menghasilkan nilai rahasia acak:

```bash
# Generate WEBHOOK_SECRET_KEY (32 bytes hex = 64 characters)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Generate SESSION_SECRET (32 bytes hex = 64 characters)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Generate WEBHOOK_INGESTION_SECRET (32 bytes hex = 64 characters)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
*Aturan:* Ketiga rahasia tersebut **WAJIB MEMILIKI NILAI YANG BERBEDA SATU SAMA LAIN**.

---

## 7. MATRIKS PENGUJIAN INTEGRASI STAGING (15 SKENARIO)

Setelah seluruh sumber daya staging disiapkan dan dideploy secara manual, lakukan pengujian end-to-end terstruktur sesuai matriks 15 skenario berikut. Catat bukti verifikasi objektif untuk setiap langkah:

| ID | Skenario Pengujian | Aksi / Payload / Perintah | Perilaku yang Diharapkan | Bukti Verifikasi Objektif |
| :--- | :--- | :--- | :--- | :--- |
| **TC-01** | **Google OAuth Sign-In** | Klik tombol Google Sign-In di frontend staging (`https://ika-donasi-staging.netlify.app`), autentikasi akun Google. | Frontend menerima Google ID token, mengirimkan POST ke `/api/auth/google`, respons HTTP 200 OK dengan profil pengguna. | Response JSON memuat `user.email`, `user.role`, status `AUTHENTICATED`. |
| **TC-02** | **Session Cookie Issuance** | Periksa DevTools > Application > Storage > Cookies setelah login sukses. | Header `Set-Cookie` memuat `__Host-session=<JWT>`. Atribut: `HttpOnly=true`, `Secure=true`, `SameSite=Lax`, `Path=/`, tidak ada atribut `Domain`. | Nilai cookie tidak dapat dibaca dari `document.cookie` di Console; flag HttpOnly & Secure tercentang. |
| **TC-03** | **Session Validation** | Panggil `GET /api/auth/me` dengan cookie sesi aktif. | Mengembalikan HTTP 200 OK dengan payload pengguna valid (`google_sub`, `email`, `role`, `status`). | Response JSON memuat data sesi yang cocok dengan identitas pengguna terautentikasi. |
| **TC-04** | **Session Revocation & Logout** | Panggil `POST /api/auth/logout` dengan header `X-Requested-With: XMLHttpRequest` dan cookie sesi. | Mengembalikan HTTP 200 OK. Server mencatat revocation / bumping token_version. Cookie `__Host-session` dihapus (`Max-Age=0`). Panggilan lanjutan `GET /api/auth/me` mengembalikan HTTP 401 Unauthorized. | Respon 200, cookie kosong, panggilan `/api/auth/me` berikutnya mengembalikan 401. |
| **TC-05** | **RBAC Enforcement** | Coba akses endpoint V2 dengan berbagai role: <br>1. DONOR ke `GET /api/v2/summary`<br>2. DONOR ke `POST /api/v2/verify`<br>3. TREASURER ke `GET /api/v2/summary`<br>4. TREASURER ke `POST /api/v2/verify` | 1. DONOR: HTTP 403 Forbidden (`INSUFFICIENT_PERMISSIONS`)<br>2. DONOR: HTTP 403 Forbidden (`INSUFFICIENT_PERMISSIONS`)<br>3. TREASURER: HTTP 200 OK (diizinkan)<br>4. TREASURER: HTTP 200 OK (diizinkan) | Response code 403 dengan error code `INSUFFICIENT_PERMISSIONS` saat DONOR mengakses ringkasan finansial maupun verifikasi; HTTP 200 OK untuk TREASURER. |
| **TC-06** | **CSRF Protection** | Panggil `POST /api/v2/verify` atau `POST /api/auth/logout` **tanpa** header `X-Requested-With: XMLHttpRequest`. | Ditolak dengan HTTP 403 Forbidden dan error code `CSRF_HEADER_MISSING`. | Mutasi state gagal dieksekusi pada backend jika header proteksi CSRF dihilangkan. |
| **TC-07** | **CORS Origin Protection** | Kirim permintaan fetch dengan origin pihak ketiga `Origin: https://malicious-site.example.com` ke `/api/v2/transactions`. | Ditolak atau header CORS tidak mencantumkan domain pihak ketiga (`Access-Control-Allow-Origin` hanya mencocokkan origin yang diizinkan). | Header respons tidak mengizinkan origin pihak ketiga; peramban memblokir respons. |
| **TC-08** | **Public Catalog & Stats** | Akses halaman utama publik staging tanpa sesi / cookie autentikasi. | Public stats dan katalog program beasiswa aktif ditampilkan (`/api/public_stats`, program beasiswa). | HTTP 200 OK, data ringkasan publik tampil tanpa meminta otorisasi. |
| **TC-09** | **Donation Order Creation** | Kirim reservasi komitmen donasi melalui API backend Apps Script: `POST /exec` dengan `{ action: 'create_donation', program_id: 'BEASISWA-UKT-2026', donor_name: 'Donatur QA Staging', donor_email: 'donor-qa@example.com', amount: 100000 }`. *(Catatan: Pembuatan donasi diuji via direct Apps Script API, bukan form UI yang masih dalam perancangan)*. | Mengembalikan respons JSON aplikasi dengan `statusCode: 201`, `unique_code` (3 digit), dan instruksi transfer. *(Catatan transport: Google Apps Script ContentService mengembalikan HTTP 200 pada lapisan jaringan Google dengan status aplikasi di dalam JSON body)*. Data tercatat di tab `Donations` staging. | Baris baru masuk ke tab `Donations` di Google Sheets Staging dengan status `PENDING`. |
| **TC-10** | **Transaction Reconciliation** | Sebagai pengguna dengan role `TREASURER`, lakukan verifikasi mutasi transaksi donasi di UI rekonsiliasi. | Mengembalikan HTTP 200 OK. Status transaksi diperbarui menjadi `VERIFIED`, status donasi menjadi `PAID`, tercatat di `AuditLogs`. | Status donasi dan pembayaran terupdate di spreadsheet staging, log audit mencatat email bendahara. |
| **TC-11** | **Duplicate Ingestion Prevention** | Kirimkan payload webhook yang identik sebanyak dua kali berturut-turut. | Pengiriman ke-1: Status aplikasi 201 (`PROCESSED`). Pengiriman ke-2: Status aplikasi 409 (`DUPLICATE`). *(Jika melalui Netlify proxy, HTTP status adalah 201 dan 409; jika direct Apps Script, transport jaringan adalah HTTP 200 dengan payload `statusCode: 201/409`)*. | Tab `Processing Logs` mencatat `DUPLICATE` untuk payload kedua; tidak ada duplikasi mutasi di tab `Transactions`. |
| **TC-12** | **Webhook Bank Ingestion** | Kirim POST ke `/webhook/bank` dengan header `X-Webhook-Secret: <WEBHOOK_INGESTION_SECRET>` dan payload simulasi mutasi kredit bank. | Proxy Netlify meneruskan via POST JSON body (`gateway_secret`). Mengembalikan HTTP 201 Created (atau transport HTTP 200 dengan payload `statusCode: 201` jika direct Apps Script). Transaksi berhasil diekstrak dan masuk ke tab `Transactions` staging. | Mutasi kredit baru muncul di tab `Transactions` dengan status `PROCESSED`. |
| **TC-13** | **Spreadsheet Database Isolation** | Periksa dokumen Google Sheets Produksi dan dokumen Google Sheets Test setelah TC-09, TC-10, TC-12. | Dokumen Produksi dan Test **TETAP KOSONG / TIDAK BERUBAH SAMA SEKALI**. Seluruh baris data baru hanya berada di dokumen Staging. | Riwayat revisi dokumen Sheets Produksi dan Test membuktikan 0 mutasi data selama pengujian staging. |
| **TC-14** | **Environment Isolation Enforcement** | Lakukan pemanggilan langsung ke endpoint Apps Script dengan memanipulasi parameter `env=PRODUCTION` atau `env=TEST`. | Permintaan ditolak dengan error `FAIL_CLOSED: Cross-environment access rejected`. Apps Script hanya melayani `APP_ENV=STAGING`. (Pada direct call Apps Script, transport jaringan adalah HTTP 200 dengan JSON body `{ success: false, statusCode: 403, error: "Cross-environment access rejected" }`). | Apps Script log mencatat penolakan cross-environment dan eksekusi berhenti seketika. |
| **TC-15** | **Legacy API Fail-Closed Rejection** | Kirim permintaan ke legacy endpoint: `GET /api/summary`, `GET /api/transactions`, `POST /api/verify` di staging. | Ditolak secara mutlak dengan HTTP 410 Gone (`LEGACY_API_DISABLED`). | Response body mengonfirmasi API warisan telah dimatikan dan tidak ada data yang bocor melalui rute lama. |

