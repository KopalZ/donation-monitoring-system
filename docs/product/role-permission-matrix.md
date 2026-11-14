# 🔐 Matriks Peran & Hak Akses (Role & Permission Matrix)
**Platform Donasi & Transparansi Beasiswa Ikatan Alumni UPI**  
*Phase 1 — Foundation & Architecture Readiness*

---

## 1. Arsitektur Autentikasi Google Sign-In & Sesi Mandiri

Sistem mengadopsi standar industri **Google Identity Services (GIS)** di frontend yang dipadukan dengan **verifikasi kriptografis ID Token di backend** dan pembuatan sesi internal.

```text
┌──────────────┐                  ┌─────────────────────┐                  ┌────────────────────┐
│ CLIENT (GIS) │                  │ BACKEND AUTH SERVER │                  │ DATABASE & STORAGE │
└──────┬───────┘                  └──────────┬──────────┘                  └─────────┬──────────┘
       │                                     │                                       │
       │ 1. User clicks "Sign in with Google"│                                       │
       │    GIS popup / One Tap              │                                       │
       │                                     │                                       │
       │ 2. Returns Google ID Token (JWT)    │                                       │
       ├────────────────────────────────────►│                                       │
       │    POST /api/auth/google            │                                       │
       │    { id_token: "eyJhbGciOi..." }    │ 3. Verifikasi Google ID Token:        │
       │                                     │    - Cek signature via Google JWKS    │
       │                                     │    - Cek iss: accounts.google.com     │
       │                                     │    - Cek aud: GOOGLE_CLIENT_ID        │
       │                                     │    - Cek exp: belum expired           │
       │                                     │    - Cek email_verified == true       │
       │                                     │                                       │
       │                                     │ 4. Cari email di database             │
       │                                     ├──────────────────────────────────────►│
       │                                     │    SELECT * FROM users JOIN roles...  │
       │                                     │                                       │
       │                                     │ 5. Evaluasi Hak Akses:                │
       │                                     │    A. Pengguna terdaftar di 'users':  │
       │                                     │       Ambil daftar role resmi.        │
       │                                     │    B. Pengguna tidak terdaftar:       │
       │                                     │       - Jika akses Management/Exec:   │
       │                                     │         REJECT 403 (Forbidden).       │
       │                                     │       - Jika akses Donor Portal:      │
       │                                     │         Auto-register sebagai DONOR.  │
       │                                     │                                       │
       │                                     │ 6. Terbitkan Session Token Internal:  │
       │                                     │    - JWT ditandatangani backend       │
       │                                     │    - Masa berlaku terbatas (2-8 jam)  │
       │                                     │    - Berisi { uid, roles, exp }       │
       │                                     │                                       │
       │ 7. Return Sesi & Profil Pengguna    │                                       │
       │◄────────────────────────────────────┤                                       │
       │    HTTP 200 OK + Set-Cookie / Token │                                       │
       │                                     │                                       │
```

### Prinsip Keamanan Wajib:
1. **Zero Client Trust**: Hak akses (*roles*) **TIDAK PERNAH** ditentukan oleh peramban, LocalStorage, atau parameter kiriman frontend. Role selalu di-query secara langsung dari tabel database oleh backend.
2. **Penolakan Akun Tak Terdaftar (Fail-Closed)**: Siapa pun yang memiliki akun Google dapat login, tetapi **hanya email yang telah didaftarkan oleh Admin** pada tabel `users` dan `user_roles` yang dapat membuka *Management Portal* dan *Executive Portal*. Pengguna luar otomatis menerima respons `HTTP 403 Forbidden: Akun Anda tidak memiliki otorisasi pengelola beasiswa`.
3. **Session Revocation**: Token sesi internal dapat dicabut sewaktu-waktu oleh Admin dengan mengubah status pengguna pada tabel `users` menjadi `SUSPENDED`.

---

## 2. Definisi Peran (Role Definitions)

| Role | Deskripsi Singkat | Target Pengguna | Portal Tujuan |
|---|---|---|---|
| **Admin** | Administrator Sistem & Program Beasiswa | Tim IT Beasiswa IKA UPI | Management Portal |
| **Treasurer** | Bendahara & Otoritas Finansial | Bendahara Organisasi & Tim Verifikasi Keuangan | Management Portal |
| **Executive** | Pemantau Eksekutif (Read-Only) | Ketua IKA UPI, Direktur Beasiswa, Dewan Pengawas | Executive Portal |
| **Donor** | Donatur Terdaftar (Alumni & Publik) | Donatur yang masuk menggunakan akun Google | Donor Portal |
| **Public / Guest** | Pengunjung Umum Tanpa Login | Masyarakat umum, calon donatur | Donor Portal (Public Area) |

---

## 3. Matriks Hak Akses (Access Control Matrix)

Keterangan simbol:
- ✅ **FULL**: Akses baca, tulis, perbarui, dan hapus.
- 👁️ **READ**: Hak akses hanya melihat / membaca data.
- ✍️ **CREATE/UPDATE**: Hak akses membuat atau mengubah data spesifik.
- ❌ **DENIED**: Dilarang keras (Server mengembalikan HTTP 401 atau 403).

| Modul / Kemampuan Sistem | Public / Guest | Donor | Executive | Treasurer | Admin |
|---|:---:|:---:|:---:|:---:|:---:|
| **Katalog Program Beasiswa Publik** | 👁️ READ | 👁️ READ | 👁️ READ | 👁️ READ | ✅ FULL |
| **Manajemen Program (Tambah/Edit/Tutup)** | ❌ DENIED | ❌ DENIED | ❌ DENIED | ❌ DENIED | ✅ FULL |
| **Melakukan Donasi (Checkout)** | ✍️ CREATE | ✍️ CREATE | ❌ DENIED | ❌ DENIED | ❌ DENIED |
| **Melihat Riwayat Donasi Pribadi** | ❌ DENIED | 👁️ READ (Milik Sendiri) | ❌ DENIED | ❌ DENIED | ❌ DENIED |
| **Unduh Bukti Donasi Pribadi (E-Receipt)**| ❌ DENIED | 👁️ READ (Milik Sendiri) | ❌ DENIED | ❌ DENIED | ❌ DENIED |
| **Klaim Donasi Masa Lalu (via Email)** | ❌ DENIED | ✍️ UPDATE (Milik Sendiri) | ❌ DENIED | ❌ DENIED | ❌ DENIED |
| **Dashboard Metrik Agregat Publik** | 👁️ READ | 👁️ READ | 👁️ READ | 👁️ READ | 👁️ READ |
| **Dashboard Analitik Eksekutif (Mendalam)**| ❌ DENIED | ❌ DENIED | 👁️ READ | 👁️ READ | 👁️ READ |
| **Melihat Buku Besar Mutasi Bank Mentah** | ❌ DENIED | ❌ DENIED | ❌ DENIED | 👁️ READ | 👁️ READ |
| **Rekonsiliasi Mutasi Bank (Verifikasi/Tolak)**| ❌ DENIED | ❌ DENIED | ❌ DENIED | ✍️ UPDATE | ✍️ UPDATE |
| **Pencocokan Mutasi Bank ke Donasi Manual**| ❌ DENIED | ❌ DENIED | ❌ DENIED | ✍️ UPDATE | ✍️ UPDATE |
| **Ekspor Laporan Finansial (CSV/Excel)** | ❌ DENIED | ❌ DENIED | 👁️ READ | 👁️ READ | ✅ FULL |
| **Konfigurasi Akun Pengelola & Role** | ❌ DENIED | ❌ DENIED | ❌ DENIED | ❌ DENIED | ✅ FULL |
| **Konfigurasi Whitelist Bank & Parser** | ❌ DENIED | ❌ DENIED | ❌ DENIED | 👁️ READ | ✅ FULL |
| **Melihat Audit Trail & Processing Logs** | ❌ DENIED | ❌ DENIED | 👁️ READ | 👁️ READ | ✅ FULL |

---

## 4. Mekanisme Proteksi di Setiap Layer

### Layer 1: Frontend Route & UI Guards
* Navigasi UI menampilkan menu berdasarkan role yang ada pada sesi pengguna.
* Jika pengguna dengan role `Executive` membuka halaman rekonsiliasi, tombol tindakan "Verifikasi" dan "Tolak" disembunyikan secara visual.

### Layer 2: API Gateway & Function Middleware
* Setiap pemanggilan API terlindungi menyertakan header `Authorization: Bearer <session_token>`.
* Middleware gateway membaca token sesi, memvalidasi signature kriptografis dan masa berlaku token.

### Layer 3: Backend Business Logic Enforcement
* Sebelum mengeksekusi operasi (misal: `SpreadsheetService.updateTransactionStatus`), backend memeriksa:
  ```javascript
  if (!user.roles.includes('treasurer') && !user.roles.includes('admin')) {
    return createJsonResponse({ error: 'FORBIDDEN', message: 'Hanya Bendahara yang berhak mengubah status transaksi' }, 403);
  }
  ```
* Perlindungan ini menjamin integritas data tetap aman meskipun peramban pengguna dimanipulasi melalui Developer Console.
