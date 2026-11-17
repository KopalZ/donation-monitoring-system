# ADR-003: Architecture Decision Record — Authentication, Session Management & RBAC Foundation

**Status:** APPROVED (Milestone 3.1.1, Extended in Milestone 3.2, 3.2.1, 3.3A)  
**Date:** 2026-11-14  
**Context:** Platform Donasi, Rekonsiliasi Finansial & Transparansi Beasiswa IKA UPI  
**Deciders:** Senior Software Architect, Application Security Engineer  

---

## 1. Context and Problem Statement

Platform Donasi Beasiswa IKA UPI bertransisi dari fase prototipe (Milestone 1–2) menuju fase multi-user (Milestone 3). Sistem saat ini hanya mengandalkan kunci bersama (*shared-secret*) `DASHBOARD_SECRET` yang disimpan pada `localStorage` peramban client, tanpa identitas pengguna individu dan tanpa Role-Based Access Control (RBAC).

Tujuan ADR ini adalah merumuskan arsitektur autentikasi dan otorisasi yang aman, realistis, dan tahan uji, yang memadukan Google Identity Services (GIS), Netlify Functions sebagai Backend-for-Frontend (BFF) Gateway, dan Google Apps Script / Google Sheets sebagai business logic dan basis data.

---

## 2. Decision Summary

1. **Authentication Authority**: Netlify Functions bertindak sebagai Authentication & Session Gateway (BFF).
2. **Identity Provider**: Google Identity Services (GIS) Web SDK dengan verifikasi Google ID Token secara kriptografis menggunakan public key Google (JWKS).
3. **Session Mechanism**: Signed Stateless JWT yang disimpan di dalam cookie `HttpOnly; Secure; SameSite=Lax`.
4. **Data Store**: Google Sheets dengan dua tab baru: `Users` dan `UserRoles`.
5. **Gateway-to-Backend Protocol**: Netlify gateway memvalidasi sesi dan meneruskan identitas terverifikasi (`actor_user_id`, `actor_roles`) ke Google Apps Script menggunakan kredensial server-to-server (`WEBHOOK_SECRET_KEY`) secara eksklusif melalui HTTP POST JSON payload body (`gateway_secret`), bukan melalui query parameter URL dan bukan melalui HTTP request header kustom (yang tidak terekspos secara konsisten pada Google Apps Script Web App runtime).

---

## 3. Detailed Architectural Decisions

### 3.1 JWT Session Invalidation & Revocation Architecture

#### Keterbatasan Fundamental JWT Stateless
Token JWT yang telah ditandatangani bersifat *self-contained* dan valid secara matematis hingga timestamp `exp` tercapai. Sistem **TIDAK MENGKLAIM** pembatalan instan (*instant global revocation*) tanpa pemeriksaan status basis data.

#### Mekanisme Validasi Status & `token_version`
1. **Payload Sesi Internal**:
   ```json
   {
     "sub": "USR-20261114-1234",
     "email": "user@example.com",
     "roles": ["DONOR"],
     "token_version": 1,
     "iat": 1763125200,
     "exp": 1763132400
   }
   ```
2. **Durasi Umur Sesi (Short-Lived JWT)**:
   - Masa berlaku JWT sesi dibatasi pendek: **15–30 menit**.
   - Ini memastikan bahwa jika akun dibekukan tanpa pemeriksaan online, jendela risiko maksimum adalah sisa waktu hingga token kedaluwarsa.
3. **Pemeriksaan Akun & Otorisasi Bertingkat**:
   - **Operasi Non-Kritis / Baca Agregat**: Cukup memvalidasi tanda tangan kriptografis JWT dan masa berlaku (`exp`).
   - **Operasi Sensitif & Modifikasi Finansial (Rekonsiliasi Mutasi, Perubahan Role, Penyaluran)**:
     Gateway **WAJIB** melakukan pengecekan status terkini ke basis data `Users`:
     - Jika `account_status === 'SUSPENDED'`: Langsung tolak dengan `HTTP 403 Forbidden: Account suspended`.
     - Jika `token_version` di database lebih tinggi daripada `token_version` di token: Tolak dengan `HTTP 401 Unauthorized: Session revoked`.
4. **Perilaku Pencabutan Role (Role Revocation)**:
   - Saat role pengguna dicabut atau diubah oleh Administrator di `UserRoles`, fungsi `revokeUserRole` / `assignUserRole` secara otomatis **menaikkan `token_version` pengguna sebesar +1** di tab `Users`.
   - Hal ini memaksa pengguna untuk memperbarui sesi (*re-authenticate*) pada panggilan API berikutnya.

---

### 3.2 XSS, CSRF & Frontend Security Safeguards

#### Batasan `HttpOnly` Cookie
Atribut `HttpOnly` melindungi token dari pembacaan langsung via JavaScript (`document.cookie`), sehingga token tidak dapat dicuri oleh script injeksi XSS. **Namun, `HttpOnly` TIDAK mencegah peramban mengeksekusi permintaan terotentikasi (*Confused Deputy*) jika aplikasi rentan terhadap CSRF atau XSS.**

#### Kebijakan Proteksi Lintas-Situs (CSRF Mitigation)
1. **Atribut Cookie**:
   - `SameSite=Lax`: Mencegah peramban mengirimkan cookie pada permintaan lintas-situs tipe POST/PUT/DELETE yang diinisiasi oleh situs ketiga.
   - `Secure`: Cookie hanya dikirim melalui koneksi terenkripsi HTTPS.
   - `Path=/`: Berlaku untuk seluruh endpoint aplikasi Netlify.
2. **Custom Request Header Defense**:
   - Seluruh panggilan API dari frontend wajib menyertakan header kustom:
     ```http
     X-Requested-With: XMLHttpRequest
     ```
   - Sesuai spesifikasi browser, situs pihak ketiga **tidak dapat menyetel header HTTP kustom** pada form submission lintas domain tanpa melewati preflight CORS.
3. **Validasi Origin & Referer pada Gateway**:
   - Netlify Function memverifikasi header `Origin` atau `Referer` pada setiap request mutasi (POST/PUT/DELETE).
   - Hanya origin terdaftar dalam daftar izin ketat (*strict allowlist*) yang diproses.

#### Persyaratan Rendering Frontend yang Aman (Anti-XSS)
- Frontend dilarang keras menggunakan `element.innerHTML = userInput` untuk data profil donatur, pesan doa, nama pengguna, atau keterangan transaksi.
- Seluruh rendering data dinamis wajib menggunakan `element.textContent = ...` atau fungsi sanitasi kontekstual.
- Menetapkan Content Security Policy (CSP) pada `netlify.toml` yang melarang `unsafe-eval` dan membatasi sumber script hanya ke domain internal dan `accounts.google.com`.

---

### 3.3 Gateway-to-Apps-Script Trust Boundary & Anti-Spoofing

```text
[ Browser / Public Client ]
             │
             │ Mengirim cookie sesi (__Host-session); DILARANG mengirim X-User-*
             ▼
┌─────────────────────────────────────────────────────────────┐
│                    NETLIFY API GATEWAY                      │
│ 1. Hapus/Strip seluruh header incoming:                     │
│    - X-User-Id, X-User-Email, X-User-Roles, api_key         │
│ 2. Verifikasi session cookie secara kriptografis (HS256)    │
│ 3. Verifikasi token_version dan status ke Apps Script       │
│ 4. Lampirkan gateway_secret via POST JSON Body:             │
│    - { action: "...", gateway_secret: WEBHOOK_SECRET_KEY }  │
└──────────────────────────────┬──────────────────────────────┘
                               │
                               │ HTTPS POST JSON Body (No URL Query Leak)
                               ▼
┌─────────────────────────────────────────────────────────────┐
│                 GOOGLE APPS SCRIPT BACKEND                  │
│ 1. Periksa payload.gateway_secret === WEBHOOK_SECRET_KEY    │
│    -> Jika salah/kosong: TOLAK 401 UNAUTHORIZED             │
│ 2. Jalankan aksi internal (auth_get_user_by_sub, dll.)      │
│ 3. Catat aksi ke tab AuditLogs jika ada mutasi identitas    │
└─────────────────────────────────────────────────────────────┘
```

#### Realitas Teknis Apps Script Web App & Solusi Kredensial Body:
1. **Audit Keterbatasan Header Apps Script**:
   - Google Apps Script Web App pada event handler `doPost(e)` dan `doGet(e)` **TIDAK mengekspos header HTTP umum** (`e.headers` tidak tersedia secara konsisten pada runtime produksi Google Cloud).
   - Memaksakan pembacaan header kustom di Apps Script menyebabkan request gagal tanpa autentikasi.
2. **Eliminasi Kredensial dari URL Query String**:
   - Menaruh secret pada query parameter URL (`?api_key=...`) sangat berisiko karena terekspos di browser history, log akses proksi CDN, dan server logs.
   - Solusi resmi Milestone 3.2: Seluruh panggilan internal gateway-to-backend menggunakan **HTTP POST dengan payload JSON terenkripsi TLS (HTTPS)**, di mana kredensial dikirimkan pada field `gateway_secret`:
     ```json
     {
       "action": "auth_get_user_by_sub",
       "gateway_secret": "<WEBHOOK_SECRET_KEY>",
       "google_sub": "1234567890"
     }
     ```
3. **Header Stripping & Anti-Spoofing**:
   - Netlify Functions menghapus semua header `X-User-*` yang dikirim dari browser client sebelum memproses permintaan. Identitas pengguna hanya boleh diturunkan dari sesi JWT terverifikasi atau token Google terverifikasi.
4. **Server-to-Server Mutual Authorization**:
   - Apps Script hanya memproses aksi `auth_*` jika `gateway_secret` cocok dengan `ScriptProperties.WEBHOOK_SECRET_KEY`. Request publik langsung ditolak dengan `401 UNAUTHORIZED`.

---

### 3.4 Google OAuth & Identity Token Validation

#### Daftar Asal Resmi (Strict Authorized Origins)
Google Identity Services menolak pola wildcard (seperti `https://*.netlify.app`). Origin wajib didaftarkan secara eksplisit pada Google Cloud Console OAuth 2.0 Client:
1. **Produksi Resmi**: `https://donasi.ikaupi.org`
2. **Staging / Preview Netlify**: `https://ika-donasi-staging.netlify.app`
3. **Development Lokal**: `http://localhost:8888` (Netlify Dev CLI)

#### Konfigurasi `URL` dan `ALLOWED_ORIGINS` (SEC-06)
- `URL` **wajib** diisi origin situs Netlify yang sedang aktif (staging: `https://ika-donasi-staging.netlify.app`, produksi: `https://donasi.ikaupi.org`). Nilai ini dipercaya oleh gateway sebagai same-origin default.
- `ALLOWED_ORIGINS` berisi daftar origin tambahan yang dipisahkan koma (tanpa wildcard, tanpa trailing slash). Contoh staging:
  ```
  ALLOWED_ORIGINS=https://donasi.ikaupi.org,https://ika-donasi-staging.netlify.app,http://localhost:8888,http://localhost:3000
  ```
- Origin di luar allowlist ditolak dengan `403 INVALID_ORIGIN`. Tidak ada fallback wildcard `*`.

#### Persyaratan Validasi Google ID Token di Gateway:
Setiap token Google ID Token (`id_token`) diverifikasi dengan 5 kriteria wajib:
1. **Tanda Tangan Digital**: Terverifikasi terhadap sertifikat publik Google (`https://www.googleapis.com/oauth2/v3/certs`) via JWKS caching.
2. **Issuer (`iss`)**: Wajib bernilai `https://accounts.google.com` atau `accounts.google.com`.
3. **Audience (`aud`)**: Wajib bernilai persis sama dengan `process.env.GOOGLE_CLIENT_ID`.
4. **Masa Berlaku (`exp`)**: Wajib bernilai `exp > Math.floor(Date.now() / 1000)`.
5. **Verifikasi Kepemilikan Email (`email_verified`)**: Wajib bernilai `true`. Akun Google dengan email belum diverifikasi langsung ditolak untuk mencegah *account takeover*.

---

### 3.5 Direct Apps Script Access & Endpoint Partitioning

| Kategori Endpoint | Daftar Aksi / Endpoint | Otorisasi yang Berlaku |
|---|---|---|
| **Publik Terbuka** | `ping`, `public_stats`, `programs`, `program_detail`, `create_donation` | Dapat diakses publik baik via Netlify maupun langsung ke Web App Apps Script. Hanya mengembalikan data agregat tersanitasi atau membuat order berstatus awal `PENDING`. |
| **Internal Server-to-Server** | `summary`, `transactions`, `verify`, `sync_user`, `assign_role`, `revoke_role`, `suspend_user` | **Wajib** memverifikasi `X-Webhook-Secret`. Panggilan langsung dari publik tanpa secret ditolak dengan `401 UNAUTHORIZED`. |
| **Webhook Perbankan** | `webhook` (`POST /webhook/bank`) | Memeriksa signature perbankan / preshared webhook secret. |

---

### 3.6 V2 Financial API Endpoints & Server-Side Session Revocation (Milestone 3.3A)

#### 1. V2 RBAC Protected Endpoints (`netlify/functions/api-proxy.js`)
Menggantikan model *all-or-nothing shared secret* dengan otorisasi berbasis identitas, session cookie (`__Host-session`), dan permission granular:
- **`GET /api/v2/summary`**: Mewajibkan permission `VIEW_FINANCIAL_SUMMARY` (Role: `TREASURER`, `EXECUTIVE`, `ADMIN`). Pengguna dengan role `DONOR` ditolak dengan `HTTP 403 Forbidden`.
- **`GET /api/v2/transactions`**: Mewajibkan permission `VIEW_TRANSACTIONS` (Role: `TREASURER`, `ADMIN`). `EXECUTIVE` dan `DONOR` ditolak dengan `HTTP 403 Forbidden`.
- **`POST /api/v2/verify`**: Mewajibkan permission `RECONCILE_MUTATION` (Role: `TREASURER`, `ADMIN`). Request wajib melewati proteksi CSRF (`validateCsrf`), batas ukuran payload 64KB (`validatePayloadSize`), serta meneruskan `actor_user_id` ke ledger rekonsiliasi.

#### 2. Server-Side Session Revocation pada Logout
Pada endpoint `POST /api/auth/logout`:
1. Identitas pengguna (`sub`) diekstraksi dari token JWT yang terverifikasi (bukan dari parameter body klien).
2. Gateway memanggil aksi internal Apps Script `auth_revoke_session` dengan autentikasi `gateway_secret` di POST JSON body.
3. Fungsi `UserService.revokeUserSession` menginkremen `token_version` pengguna sebesar +1 secara atomik dengan `LockService` di sheet `Users`, serta mencatat audit log `REVOKE_SESSION`.
4. **Konsekuensi Keamanan (Multi-Device Invalidation)**:
   Karena sistem menggunakan `token_version` skalar per-user, proses logout pada satu perangkat secara sengaja mencabut seluruh sesi aktif pengguna di semua perangkat. Ini adalah mitigasi *fail-closed* yang memastikan bahwa token JWT yang dicuri sebelum logout akan langsung ditolak (`HTTP 401 SESSION_REVOKED`) pada panggilan berikutnya ke `/api/auth/me` maupun `/api/v2/*`.
5. Cookie klien dibersihkan menggunakan atribut RFC 6265bis yang konsisten (`Path=/`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Max-Age=0`).

#### 3. Deprecated Legacy API Compatibility
- Endpoint legacy (`/api/summary`, `/api/transactions`, `/api/verify`) dipertahankan untuk backward compatibility dengan frontend existing hingga Milestone 3.3B selesai.
- Seluruh respons legacy menyertakan header `X-API-Deprecation: Warning: This endpoint uses legacy DASHBOARD_SECRET without RBAC. Please migrate to /api/v2/* with RBAC session cookies.`

---

## 4. References & Success Criteria

- Milestone 3.1.1: Pembuatan basis data `Users` & `UserRoles` serta `UserService.gs`.
- Milestone 3.2 & 3.2.1: Implementasi endpoint auth di Netlify Functions & Security Review.
- Milestone 3.3A: Integrasi RBAC pada API Finansial (/api/v2/*) & Server-Side Revocation saat logout.
- Milestone 3.3B: Integrasi Google Sign-In & Role-Based UI pada Frontend.
- Milestone 3.5.2: Eliminasi total rahasia pada URL query string (`api_key`) pada seluruh rute upstream Netlify -> Apps Script; penyediaan konfigurasi Client ID dinamis via `GET /api/auth/config`; pencegahan email non-produksi fail-closed.
