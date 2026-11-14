# 🗺️ Rencana Implementasi Bertahap (Product & Portfolio Roadmap)
**Donation Monitoring & Transparency Platform — Beasiswa IKA UPI**  
*Tujuan: Tugas Kuliah Manajemen Data (Semester 5) & Portofolio Profesional Data Engineering / Full-Stack*  
*Versi: 2.3.0-portfolio | Status: Phase 1 Selesai — Menunggu Persetujuan Rencana Phase 2*

---

## 1. Fokus & Prinsip Pengembangan Proyek

Proyek ini difokuskan sebagai **aplikasi fungsional dunia nyata (production-grade prototype)** yang menjadi tugas kuliah mata kuliah Manajemen Data sekaligus portofolio profesional di bidang Data Engineering dan Data Analytics. 

Eksperimen akademis, penulisan artikel ilmiah, dan pengujian model Machine Learning/NLP dikembangkan secara terpisah di luar repositori ini.

### Prinsip Utama Pengembangan:
1. **Fungsionalitas & Keandalan Riil**: Sistem dapat didemonstrasikan secara langsung dengan alur transaksi ujung-ke-ujung (*end-to-end*).
2. **Kualitas Data Engineering**: Normalisasi data, penanganan konkurensi dengan `LockService`, deduplikasi persisten, jejak audit, dan pemodelan data tabular multi-entitas yang rapi.
3. **Kualitas Data Analytics**: Agregasi metrik performa donasi, visualisasi tren penerimaan dana, sebaran bank, dan rasio audit kas transparan.
4. **Google Sheets sebagai Database Utama**: Mempertahankan Google Sheets sebagai basis data operasional berbiaya nol yang mudah diinspeksi oleh pengguna awam/bendahara. Tidak melakukan migrasi ke PostgreSQL pada fase ini.
5. **Abstraksi Bersih Tanpa Overengineering**: Menerapkan pemisahan fungsi (*Service & Data Access Layer*) secara pragmatis agar kode mudah dipelihara dan dipahami oleh reviewer portofolio.
6. **Preservasi 100% Fitur Eksisting**: Pipeline pemrosesan mutasi 6 bank dan 132 automated tests yang sudah lulus wajib dipertahankan tanpa gangguan.
7. **Kejujuran Teknis**: Fitur hanya diklaim berfungsi setelah diimplementasikan dan diverifikasi dengan pengujian otomatis.

---

## 2. Ikhtisar Tahapan Pengembangan (Product Milestones)

```text
┌─────────────────────────┐     ┌─────────────────────────┐     ┌─────────────────────────┐
│         PHASE 1         │     │         PHASE 2         │     │         PHASE 3         │
│ Foundation, Audit &     │────►│ Backend Data Foundation │────►│ Google Sign-In &        │
│ Portfolio Architecture  │     │ & Multi-Tab Sheets DB   │     │ Server-Side RBAC Engine │
│      (SELESAI)          │     │ (Pragmatic Services)    │     │ (Admin/Treas/Exec/Donor)│
└─────────────────────────┘     └─────────────────────────┘     └─────────────────────────┘
                                                                             │
                                                                             ▼
┌─────────────────────────┐     ┌─────────────────────────┐     ┌─────────────────────────┐
│         PHASE 6         │     │         PHASE 5         │     │         PHASE 4         │
│ Executive Portal & BI   │◄────│ Management Portal &     │◄────│ Donor Portal &          │
│ Cash Flow Analytics     │     │ Reconciliation Matcher  │     │ Dual-Channel Payments   │
│ (Looker Studio Ready)   │     │ (Buku Besar & Audit)    │     │ (Manual Code & Gateway) │
└─────────────────────────┘     └─────────────────────────┘     └─────────────────────────┘
```

---

## 3. Rincian Milestone Pengembangan

### 🟢 Phase 1: Foundation, Audit & Portfolio Architecture (SELESAI)
* **Hasil**:
  - Audit repositori dan verifikasi kelulusan 132 automated tests.
  - Perancangan ERD multi-entitas (Users, Donors, Programs, Donations, Payments, Bank Transactions, Audit Logs).
  - Spesifikasi kebutuhan produk (PRD) untuk 3 portal (Donor, Management, Executive).
  - Kontrak API yang terstandarisasi.
  - Tinjauan keamanan finansial (eliminasi shared-secret, proteksi klaim akun tamu, fail-closed policy).
  - Seluruh dokumentasi tersimpan rapi di folder `docs/product/` sebagai artefak portofolio profesional.

---

### 🟡 Phase 2: Backend Data Foundation & Multi-Tab Sheets DB (TAHAP BERIKUTNYA)
* **Fokus**: Membangun fondasi data multi-tabel pada Google Sheets dan service layer untuk entitas program beasiswa, profil donatur, pesanan donasi, pembayaran, dan log audit.
* **Tujuan Utama Portofolio**: Membuktikan kemampuan pemodelan basis data relasional di atas Google Sheets, penanganan konkurensi menggunakan `LockService`, integritas data, pola *compensating transactions*, dan unit testing komprehensif.
* **Keputusan Desain & Batasan Tab**:
  - **Jumlah Tab Phase 2**: Tepat **9 tab** di Google Sheets.
    - 4 Tab Eksisting (100% Intact): `Transactions`, `Bank Configuration`, `Daily Summary`, `Processing Logs`.
    - 5 Tab Baru: `ScholarshipPrograms`, `Donors`, `Donations`, `Payments`, `AuditLogs`.
    - Tab `Users` dan `UserRoles` **secara resmi ditunda ke Phase 3** saat Google Sign-In & RBAC diimplementasikan agar tidak membuat tab kosong yang belum diperlukan.
* **Tugas Spesifik**:
  1. Perluas `SpreadsheetService.gs`:
     - Skema kolom untuk 5 tab baru (`ScholarshipPrograms`, `Donors`, `Donations`, `Payments`, `AuditLogs`).
     - Fungsi inisialisasi `setupExtendedDatabase(env)` yang aman (*non-destructive*) dengan pola `if (!sheet) { insertSheet() }`.
     - Fungsi pencatatan audit log `logAudit(actor, action, entityType, entityId, reason, beforeState, afterState)`.
  2. Implementasikan `ProgramService.gs`:
     - Manajemen program beasiswa (tambah, perbarui, ambil daftar program aktif).
     - *Single source of truth* untuk dana terverifikasi per program: `getProgramVerifiedTotal(programId)` yang mencegah penghitungan ganda antara mutasi bank dan donasi.
  3. Implementasikan `DonationOrderService.gs`:
     - Generator kode unik integer (1–999) dengan **penguncian 48 jam** untuk `PENDING`/`EXPIRED`/`CANCELLED` dan **30 hari** untuk `PAID`/`PARTIAL`/`REFUNDED`.
     - **Kriteria Penerimaan Deteksi Tabrakan Lintas-Nominal (*Cross-Nominal Collision*, T-2)**:
       Generator wajib memastikan tidak ada dua pesanan aktif/retained dengan `total_amount` ($A_{\text{new}} + c_{\text{candidate}} = A_{\text{existing}} + c_{\text{existing}}$) yang identik dalam jendela retensi yang relevan. Sistem dilarang hanya memeriksa keunikan pasangan $(A, c)$, dan tidak boleh mengklaim kode unik tiga digit menjamin keunikan total transfer tanpa pemeriksaan total nominal tersebut.
     - Operasi atomik `createDonationOrder()` dengan perlindungan `LockService.getScriptLock(15000)` dan pola *Compensating Transactions* (jika simpan `Payments` gagal, status `Donations` dibatalkan menjadi `CANCELLED` dan error dilempar sehingga klien tidak pernah menerima sukses parsial).
     - Validasi matriks transisi status ketat (*state transition validation*) untuk `donations.status` dan `payments.status`, menolak regresi status (HTTP 400).
  4. Proteksi Privasi & Pembaruan Routing di `Code.gs`:
     - Rute publik `GET ?action=programs` dan `GET ?action=program_detail` strictly Zero-PII (hanya menampilkan nama donatur atau *Anonim*, tanpa email, telepon, atau NIM).
     - Rute pendaftaran `POST ?action=create_donation` hanya memproses reservasi donasi tanpa hak manipulasi transaksi lain.
  5. Buat Automated Test Suite Baru:
     - `tests/test_phase2_backend.js` yang memvalidasi inisialisasi 5 tab baru, generator kode unik (termasuk *grace period*), validasi transisi status, konsistensi atomik *compensating transaction*, dan isolasi data publik.
* **Kriteria Keberhasilan (Exit Criteria)**:
  - 5 tab baru terinisialisasi rapi dengan header dan format Rupiah tanpa mengganggu 4 tab eksisting.
  - Pesanan donasi berhasil dibuat dengan kode unik aman dan tercatat di `Donors`, `Donations`, `Payments`, dan `AuditLogs`.
  - Transisi status ilegal berhasil ditolak dengan pesan error yang jelas.
  - Total dana per program terhitung konsisten tanpa duplikasi.
  - Seluruh test suite (282 test eksisting + 98 test Milestone 2.3, 2.4, 2.4.1 & 2.4.2 = 380 tests) lulus 100% (0 fail).

---

### 🟡 Phase 3: Google Sign-In & Server-Side RBAC Engine
* **Fokus**: Menggantikan otentikasi shared-secret dengan login Google resmi (Google Identity Services) dan otorisasi berbasis peran (Admin, Treasurer, Executive, Donor).
* **Tujuan Utama Portofolio**: Menunjukkan penerapan standar autentikasi industri (OAuth 2.0 / JWT), perlindungan sesi peramban, dan keamanan *role-based access control*.
* **Tugas Spesifik**:
  1. Buat endpoint otentikasi `/api/auth/google` pada Netlify Functions:
     - Verifikasi Google ID Token kriptografis menggunakan public keys Google.
     - Pencocokan email dengan daftar di tab `Users`.
     - Penerbitan sesi internal berupa JWT bertanda tangan backend.
  2. Implementasikan middleware proteksi hak akses:
     - `Admin`: Hak kelola program, pengguna, dan audit log.
     - `Treasurer`: Hak rekonsiliasi finansial dan pencocokan mutasi.
     - `Executive`: Hak akses analitik read-only murni.
     - `Donor`: Hak melihat donasi pribadi.
  3. Hubungkan antarmuka Login Google di frontend menggunakan pustaka resmi Google Identity Services (GIS).
* **Kriteria Keberhasilan**:
  - Pengguna luar yang tidak terdaftar otomatis ditolak aksesnya (HTTP 403 Forbidden).
  - Pengelola yang terdaftar dapat login dengan akun Google mereka dan menerima token sesi sesuai perannya.

---

### 🟡 Phase 4: Donor Portal & Dual-Channel Payments
* **Fokus**: Membangun portal donasi publik yang ramah pengguna, responsif, dan mendukung transfer bank manual ber-kode unik maupun simulasi/sandbox payment gateway.
* **Tujuan Utama Portofolio**: Membuktikan kemampuan membangun antarmuka web modern, alur transaksi e-commerce/fintech, dan penanganan status pembayaran asinkron.
* **Tugas Spesifik**:
  1. Katalog & Halaman Program Beasiswa Interaktif: Menampilkan progress bar capaian donasi (hanya menghitung donasi terverifikasi sah).
  2. Formulir Donasi Cerdas: Dukungan donatur tamu (*guest*), alumni UPI (fakultas & tahun lulus), dan opsi anonim (*Anonim*).
  3. Dual-Channel Payment Checkout:
     - Manual Bank Transfer: Generator kode unik (1–999) dan batas waktu 24 jam.
     - Payment Gateway (QRIS/VA Sandbox): Mock adapter siap pakai untuk demonstrasi langsung.
  4. Riwayat Donasi & Unduh Bukti Donasi Digital (E-Receipt).
  5. Fitur klaim donasi akun tamu secara aman berbasis Google Sign-In terverifikasi.
* **Kriteria Keberhasilan**:
  - Pengunjung dapat berdonasi secara mulus, menerima instruksi transfer yang jelas, dan melihat status transaksi berubah secara real-time.

---

### 🟡 Phase 5: Management Portal & Reconciliation Matcher
* **Fokus**: Portal operasional bagi Admin dan Bendahara untuk mengelola beasiswa dan merekonsiliasi mutasi bank secara semi-otomatis.
* **Tujuan Utama Portofolio**: Menunjukkan kemampuan integrasi data keuangan, algoritma pencocokan multi-atribut, dan perancangan antarmuka operasional bisnis (*back-office tooling*).
* **Tugas Spesifik**:
  1. Antarmuka Buku Besar Mutasi Bank dengan filter multidimensi (Bank, Status, Rentang Tanggal).
  2. Mesin Rekonsiliasi Multi-Atribut:
     - Algoritma pencocokan mutasi bank dengan tagihan donasi berdasarkan Nominal, Jendela Waktu, Kanal Bank, dan Identitas.
     - Tiga zona keputusan: `AUTO_MATCH` (otomatis sah jika kandidat tunggal), `AMBIGUOUS_MATCH` (rekomendasi kandidat untuk konfirmasi bendahara 1-klik), dan `MANUAL_REVIEW`.
  3. Modul Manajemen Program Beasiswa oleh Admin (CRUD).
  4. Ekspor laporan keuangan ke format CSV/Excel.
  5. Pencatatan seluruh aksi intervensi manual ke tab `AuditLogs`.
* **Kriteria Keberhasilan**:
  - Bendahara dapat merekonsiliasi mutasi bank dengan donasi yang tertunda dalam hitungan detik tanpa membuka spreadsheet secara langsung.

---

### 🟡 Phase 6: Executive Portal & BI Cash Flow Analytics
* **Fokus**: Portal pemantauan tingkat tinggi bagi Pimpinan (Ketua, CEO, Dewan Pengawas) dan konektor visualisasi Business Intelligence.
* **Tujuan Utama Portofolio**: Menunjukkan keahlian *Data Analytics*, pemodelan KPI eksekutif, dan pembuatan dasbor analitik bisnis yang siap dipresentasikan.
* **Tugas Spesifik**:
  1. Dasbor Eksekutif Read-Only:
     - Pacing pencapaian target tahunan beasiswa.
     - Sebaran donatur: Alumni UPI vs Masyarakat Umum.
     - Kontribusi alumni per fakultas (FPMIPA, FIP, FPTK, dll.).
     - Rasio audit kas (*Audit Completion Rate*).
  2. Template Laporan Finansial Resmi & Panduan Konektor Google Looker Studio untuk demonstrasi pelaporan tingkat pimpinan.
* **Kriteria Keberhasilan**:
  - Dasbor menyajikan wawasan analitik yang jelas dan bermakna bagi pengambil keputusan dengan waktu pemuatan responsif.
